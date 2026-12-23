#!/usr/bin/env python3
"""
Nightly Data Updater
Downloads and processes asteroid/comet data once per day at 2:00 AM
"""
import hashlib
import logging
import os
import pickle
import signal
import sys
import tempfile
import time
import traceback
from datetime import datetime
from ftplib import FTP, FTP_TLS
from pathlib import Path

from data_paths import (
    COMET_ELEMENTS_PATH,
    DATA_DIR,
    MPCORB_PATH,
    dataset_version_path,
    ensure_data_dirs,
    read_dataset_version,
)

# Setup logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [NIGHTLY-UPDATE] %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S'
)
logger = logging.getLogger(__name__)

# Configuration
UPDATE_HOUR = int(os.environ.get('ASCII_SKY_UPDATE_HOUR', '2'))  # 2:00 AM default
CHECK_INTERVAL_SECONDS = max(30, int(os.environ.get('ASCII_SKY_UPDATE_CHECK_SECONDS', '1800')))
# One host decides which source data is valid (publishes its version and drops
# positions computed from older data); worker hosts follow it.
DATASET_AUTHORITY = os.environ.get('ASCII_SKY_DATASET_AUTHORITY', 'true').strip().lower() in ('1', 'true', 'yes', 'on')
RETENTION_DAYS = int(os.environ.get('ASCII_SKY_RETENTION_DAYS', '60'))

# Track last update date
LAST_UPDATE_FILE = Path('cache/last_data_update.txt')

# Graceful shutdown flag
_shutdown_requested = False


def _signal_handler(signum, _frame):
    """Handler für graceful shutdown bei SIGTERM/SIGINT"""
    global _shutdown_requested
    logger.info(f"Received signal {signum}, shutting down gracefully...")
    _shutdown_requested = True


def _wait_for_shutdown(seconds):
    """Interruptible update-loop delay."""
    deadline = time.monotonic() + seconds
    while not _shutdown_requested and time.monotonic() < deadline:
        time.sleep(max(0.0, min(0.25, deadline - time.monotonic())))


def env_flag(name, default=False):
    """Parse common truthy/falsey env flag values."""
    value = os.environ.get(name)
    if value is None:
        return default
    return value.strip().lower() in ('1', 'true', 'yes', 'on')


def get_env_value(*names, default=None):
    """Return the first non-empty environment value from the provided names."""
    for name in names:
        value = os.environ.get(name)
        if value is not None and value != '':
            return value
    return default


def ftp_download_enabled():
    """FTP is enabled by default and can be disabled per host via FTP_DISABLED=true."""
    return not env_flag('FTP_DISABLED', default=False)


def download_file_from_ftp(remote_name, local_path):
    """Download a single file from the configured FTP/FTPS server."""
    ftp_host = get_env_value('FTP_SERVER', 'FTP_HOST')
    ftp_user = get_env_value('FTP_USER', 'FTP_USERNAME', default='anonymous')
    ftp_password = get_env_value('FTP_PASSWD', 'FTP_PASSWORD', default='')
    ftp_port = int(get_env_value('FTP_PORT', default='21'))
    ftp_scheme = get_env_value('FTP_SCHEME', default='ftp').strip().lower()
    ftp_upload = get_env_value('FTP_UPLOAD', default='').strip().strip('/')

    if not ftp_host:
        raise RuntimeError("FTP download is enabled, but FTP_SERVER is not configured")

    remote_path = f"{ftp_upload}/{remote_name}" if ftp_upload else remote_name
    local_target = Path(local_path)
    local_target.parent.mkdir(parents=True, exist_ok=True)
    temp_target = local_target.with_suffix(local_target.suffix + '.part')

    ftp_class = FTP_TLS if ftp_scheme == 'ftps' else FTP
    logger.info(f"Downloading {remote_name} from {ftp_scheme}://{ftp_host}:{ftp_port}/{remote_path}")

    with ftp_class() as ftp:
        ftp.connect(ftp_host, ftp_port, timeout=300)
        ftp.login(ftp_user, ftp_password)
        if ftp_scheme == 'ftps':
            ftp.prot_p()
        with temp_target.open('wb') as out_file:
            ftp.retrbinary(f"RETR {remote_path}", out_file.write)

    temp_target.replace(local_target)
    logger.info(f"✓ Downloaded {remote_name} to {local_target}")
    return local_target


def get_last_update_date():
    """Get the date of the last successful update"""
    if LAST_UPDATE_FILE.exists():
        try:
            with open(LAST_UPDATE_FILE, 'r') as f:
                date_str = f.read().strip()
                return datetime.fromisoformat(date_str).date()
        except Exception:
            pass
    return None


def set_last_update_date(date):
    """Record the date of successful update"""
    LAST_UPDATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    with open(LAST_UPDATE_FILE, 'w') as f:
        f.write(date.isoformat())


def _data_refresh_reason():
    """Return why locally available source data needs to be processed."""
    max_age_seconds = 49 * 3600
    datasets = (
        ('asteroid', Path(MPCORB_PATH), Path(DATA_DIR) / 'asteroid_dataframe.pkl'),
        ('comet', Path(COMET_ELEMENTS_PATH), Path(DATA_DIR) / 'comet_dataframe.pkl'),
    )

    for name, source_file, dataframe_file in datasets:
        if not dataframe_file.exists():
            return f"{name} DataFrame is missing"
        if time.time() - dataframe_file.stat().st_mtime > max_age_seconds:
            return f"{name} DataFrame is stale"
        if source_file.exists() and source_file.stat().st_mtime > dataframe_file.stat().st_mtime:
            return f"{source_file.name} is newer than {dataframe_file.name}"
        version = read_dataset_version(name, DATA_DIR)
        if version is None:
            return f"{name} dataset has no recorded version"
        try:
            from db_utils import get_dataset_version
            published = get_dataset_version(name)
        except Exception as e:
            logger.warning(f"Could not read the published {name} version: {e}")
            continue
        if published != version and (DATASET_AUTHORITY or published is not None):
            return f"{name} data is not the published version"

    return None


def should_update_now():
    """Check if new data is available or the scheduled update is due."""
    refresh_reason = _data_refresh_reason()
    if refresh_reason:
        logger.info(f"Data refresh needed: {refresh_reason}")
        return True

    now = datetime.now()
    today = now.date()

    # Check if already updated today
    last_update = get_last_update_date()
    if last_update == today:
        return False

    # Check if it's the right hour (2 AM by default)
    if now.hour != UPDATE_HOUR:
        return False

    return True


def cleanup_old_cached_positions():
    """Delete cached positions older than the configured retention window."""
    try:
        from db_utils import cleanup_cached_positions

        deleted = cleanup_cached_positions(RETENTION_DAYS)
        logger.info(
            f"✓ Cleaned up {deleted} cached position rows older than {RETENTION_DAYS} days"
        )
        return True
    except Exception as e:
        logger.error(f"✗ Error cleaning up cached positions: {e}")
        logger.error(traceback.format_exc())
        return False


def _source_version(path: Path) -> str:
    """SHA-256 of the source data itself (of the content for a .gz file)."""
    if path.suffix == '.gz':
        import gzip
        opener = gzip.open
    else:
        opener = open
    digest = hashlib.sha256()
    with opener(path, 'rb') as f:
        while chunk := f.read(1 << 20):
            digest.update(chunk)
    return digest.hexdigest()


def _record_dataset_version(kind: str, version: str, changed: bool) -> None:
    """Label the stored dataframe; the authority also publishes the version."""
    target = dataset_version_path(kind, DATA_DIR)
    temporary = target.with_name(f".{target.name}.tmp")
    temporary.write_text(version, encoding='ascii')
    temporary.replace(target)
    if not DATASET_AUTHORITY:
        return
    from db_utils import publish_dataset_version

    deleted = publish_dataset_version(kind, version, force_invalidate=changed)
    if deleted is not None:
        logger.info(f"✓ Published {kind} dataset {version[:12]}, invalidated {deleted} cached position rows")


def _file_sha256(path: Path) -> bytes:
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').digest()


def _content_changed(dataframe_file: Path, candidate_file: Path) -> bool:
    """Compare serialized source datasets without loading either into RAM."""
    if not dataframe_file.exists():
        return True
    if dataframe_file.stat().st_size != candidate_file.stat().st_size:
        return True
    return _file_sha256(dataframe_file) != _file_sha256(candidate_file)


def _store_dataframe_if_changed(df, filename: str) -> bool:
    """Atomically replace a changed dataframe; return whether it changed.

    The dataframe is pickled straight to disk because an in-memory pickle adds
    about 1 GB at peak for MPCORB. An unchanged dataframe still gets a fresh
    mtime: it records that the source was processed and keeps the file within
    the readers' age limit.
    """
    dataframe_file = Path(DATA_DIR) / filename
    fd, temporary_path = tempfile.mkstemp(prefix=f".{filename}-", suffix=".tmp", dir=DATA_DIR)
    candidate_file = Path(temporary_path)
    try:
        with os.fdopen(fd, 'wb') as f:
            pickle.dump(df, f)
            f.flush()
            os.fsync(f.fileno())
        if _content_changed(dataframe_file, candidate_file):
            candidate_file.replace(dataframe_file)
            return True
        os.utime(dataframe_file)
        return False
    finally:
        candidate_file.unlink(missing_ok=True)


def _calendar_tt_jd(year, month, day):
    """Convert a TT calendar date (fractional day allowed) to Julian date."""
    import numpy as np

    year = np.asarray(year, dtype=np.int64)
    month = np.asarray(month, dtype=np.int64)
    day = np.asarray(day, dtype=float)
    whole_day = np.floor(day).astype(np.int64)
    fraction = day - whole_day
    a = (14 - month) // 12
    y = year + 4800 - a
    m = month + 12 * a - 3
    jdn = whole_day + (153 * m + 2) // 5 + 365 * y + y // 4 - y // 100 + y // 400 - 32045
    return jdn.astype(float) - 0.5 + fraction


def update_asteroid_data():
    """Download and process asteroid data"""
    logger.info("Updating asteroid data...")
    try:
        import gzip
        from pathlib import Path

        import pandas as pd
        from skyfield.data import mpc

        import bright_asteroids

        # Download latest data
        ensure_data_dirs()
        mpcorb_file = Path(MPCORB_PATH)
        if ftp_download_enabled():
            download_file_from_ftp('MPCORB.DAT.gz', mpcorb_file)
        elif bright_asteroids.download_mpcorb_file():
            logger.info("✓ Downloaded latest MPCORB.DAT")
        else:
            logger.warning("✗ Failed to download asteroid data via HTTP")
            # Fallback: use existing file if it is newer than the current asteroid_dataframe.pkl
            pkl_path = Path(DATA_DIR) / 'asteroid_dataframe.pkl'
            if mpcorb_file.exists():
                pkl_mtime = pkl_path.stat().st_mtime if pkl_path.exists() else 0
                if mpcorb_file.stat().st_mtime > pkl_mtime:
                    logger.info(
                        f"✓ Falling back to existing {mpcorb_file} "
                        f"(newer than current asteroid_dataframe.pkl)"
                    )
                else:
                    logger.error("✗ Existing MPCORB file is not newer than current pkl – skipping")
                    return False
            else:
                logger.error("✗ No MPCORB file available – skipping asteroid update")
                return False

        # Load and parse
        version = _source_version(mpcorb_file)
        with gzip.open(mpcorb_file, 'rb') as f:
            df = mpc.load_mpcorb_dataframe(f)

        logger.info(f"✓ Loaded {len(df)} asteroids from MPCORB.DAT")

        # Convert types
        numeric_cols = [
            'magnitude_H', 'magnitude_G', 'mean_anomaly_degrees', 'argument_of_perihelion_degrees',
            'longitude_of_ascending_node_degrees', 'inclination_degrees', 'eccentricity',
            'mean_daily_motion_degrees', 'semimajor_axis_au'
        ]
        for col in numeric_cols:
            if col in df.columns:
                df[col] = pd.to_numeric(df[col], errors='coerce')

        df['magnitude_G'] = df['magnitude_G'].fillna(0.15)
        # MPC parser output can contain header/meta rows (for example "ORBIT").
        # The tolerant decoder records NaN for those rows; numeric H/orbit
        # filtering removes them before computation.
        df['epoch_tt'] = bright_asteroids._packed_mpc_epochs_tt(
            df['epoch_packed'].to_numpy()
        )

        # Store only changed source data; unchanged nightly downloads must not
        # invalidate every computed bucket.
        changed = _store_dataframe_if_changed(df, 'asteroid_dataframe.pkl')
        if changed:
            logger.info("✓ Stored changed asteroid DataFrame")
        else:
            logger.info("✓ Asteroid dataset unchanged; keeping computed position cache")
        _record_dataset_version('asteroid', version, changed)

        logger.info(f"✓ Asteroid dataset holds {len(df)} asteroids")
        return True

    except Exception as e:
        logger.error(f"✗ Error updating asteroid data: {e}")
        logger.error(traceback.format_exc())
        return False


def update_comet_data():
    """Download and process comet data"""
    logger.info("Updating comet data...")
    try:
        import comets

        ensure_data_dirs()
        comet_file = Path(COMET_ELEMENTS_PATH)
        if ftp_download_enabled():
            download_file_from_ftp('COMET_ELEMENTS.txt', COMET_ELEMENTS_PATH)
        else:
            # No FTP: check if local file is newer than current comet_dataframe.pkl
            pkl_path = Path(DATA_DIR) / 'comet_dataframe.pkl'
            if comet_file.exists():
                pkl_mtime = pkl_path.stat().st_mtime if pkl_path.exists() else 0
                if comet_file.stat().st_mtime > pkl_mtime:
                    logger.info(
                        f"✓ FTP disabled – using existing {comet_file} "
                        f"(newer than current comet_dataframe.pkl)"
                    )
                else:
                    logger.info("FTP disabled – comet file not newer than current pkl, proceeding anyway")
            else:
                logger.info("FTP disabled – comet file not found, comets.py will attempt download")

        # Load from file (comets.py handles direct MPC download when FTP is disabled)
        version = _source_version(comet_file) if comet_file.exists() else None
        df = comets.load_comet_dataframe(use_cache=False)
        if version is None and comet_file.exists():
            version = _source_version(comet_file)  # downloaded just now
        elif version is not None and version != _source_version(comet_file):
            logger.error("✗ Comet file changed while it was read – retrying at the next check")
            return False

        if version is not None and df is not None and not df.empty:
            logger.info(f"✓ Loaded {len(df)} comets from CometEls.txt")

            # Prepare perihelion epochs once during ingestion instead of in
            # every worker/bucket.
            required = {'perihelion_year', 'perihelion_month', 'perihelion_day'}
            if required.issubset(df.columns):
                valid = df[list(required)].notna().all(axis=1)
                df.loc[valid, 'Tp'] = _calendar_tt_jd(
                    df.loc[valid, 'perihelion_year'],
                    df.loc[valid, 'perihelion_month'],
                    df.loc[valid, 'perihelion_day'],
                )

            changed = _store_dataframe_if_changed(df, 'comet_dataframe.pkl')
            if changed:
                logger.info("✓ Stored changed comet DataFrame")
            else:
                logger.info("✓ Comet dataset unchanged; keeping computed position cache")
            _record_dataset_version('comet', version, changed)

            logger.info(f"✓ Comet dataset holds {len(df)} comets")
            return True
        else:
            logger.error("✗ Failed to load comet data")
            return False

    except Exception as e:
        logger.error(f"✗ Error updating comet data: {e}")
        logger.error(traceback.format_exc())
        return False


def perform_nightly_update():
    """Perform the complete nightly update"""
    logger.info("=" * 80)
    logger.info(f"Starting nightly data update at {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
    logger.info("=" * 80)

    success = True

    # Retention-based cleanup for stale cached positions
    if not cleanup_old_cached_positions():
        success = False

    # Update asteroids
    if not update_asteroid_data():
        success = False

    # Update comets
    if not update_comet_data():
        success = False

    if success:
        # Record successful update
        set_last_update_date(datetime.now().date())
        logger.info("=" * 80)
        logger.info("✓ Nightly update completed successfully")
        logger.info("=" * 80)
    else:
        logger.error("=" * 80)
        logger.error("✗ Nightly update completed with errors")
        logger.error("=" * 80)

    return success


def run_update_loop():
    """Main loop: check regularly if an update is needed"""
    # Signal Handler für graceful shutdown
    signal.signal(signal.SIGTERM, _signal_handler)
    signal.signal(signal.SIGINT, _signal_handler)

    logger.info("Nightly Data Updater started")
    logger.info(f"Update time: {UPDATE_HOUR}:00 (local time)")
    logger.info(f"Check interval: {CHECK_INTERVAL_SECONDS}s")
    logger.info("=" * 80)

    while not _shutdown_requested:
        try:
            if should_update_now():
                perform_nightly_update()
            else:
                now = datetime.now()
                last_update = get_last_update_date()
                logger.debug(f"Check at {now.strftime('%H:%M')} - No update needed (last: {last_update})")

            # Wait before next check
            _wait_for_shutdown(CHECK_INTERVAL_SECONDS)

        except KeyboardInterrupt:
            logger.info("Shutting down nightly updater...")
            break
        except Exception as e:
            if _shutdown_requested:
                break
            logger.error(f"Error in update loop: {e}")
            _wait_for_shutdown(CHECK_INTERVAL_SECONDS)

    logger.info("Nightly Data Updater stopped")


def check_initial_data():
    """On startup: update stale data, new source data, or if today's update has not run."""
    try:
        refresh_reason = _data_refresh_reason()
        last_update = get_last_update_date()
        today = datetime.now().date()

        if refresh_reason:
            logger.info("=" * 80)
            logger.info(f"Data refresh needed: {refresh_reason}")
            logger.info("=" * 80)
            perform_nightly_update()
            return True
        elif last_update != today:
            logger.info("=" * 80)
            logger.info(f"Server restart detected – today's update has not run yet (last: {last_update}), updating now")
            logger.info("=" * 80)
            perform_nightly_update()
            return True
        else:
            logger.info(f"Data is current and already updated today ({last_update}) - skipping initial load")
            return False
    except Exception as e:
        logger.warning(f"Could not check database status: {e}")
        logger.info("Performing initial data load to be safe")
        perform_nightly_update()
        return True


if __name__ == "__main__":
    # Allow manual trigger
    if len(sys.argv) > 1 and sys.argv[1] == "--now":
        logger.info("Manual update triggered")
        perform_nightly_update()
    else:
        # Check if initial data load is needed
        check_initial_data()
        # Then start regular update loop
        run_update_loop()
