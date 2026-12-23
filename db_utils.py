"""
PostgreSQL database utilities for AsciiSky astronomical data caching.
Provides efficient storage and retrieval of asteroid orbital data and computed positions.
Multi-host compatible.
"""
import hashlib
import json
import logging
import os
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any

import psycopg
from psycopg.pq import TransactionStatus
from psycopg.rows import dict_row

try:
    # Optional import; used only for cache versioning of sunpath data.
    from api.computation import SUNPATH_VERSION as CURRENT_SUNPATH_VERSION
except Exception:  # pragma: no cover - defensive fallback if computation import fails
    CURRENT_SUNPATH_VERSION = None

# Logger setup
logger = logging.getLogger(__name__)

# PostgreSQL configuration from environment
POSTGRES_HOST = os.environ.get('POSTGRES_HOST', '127.0.0.1')
POSTGRES_PORT = int(os.environ.get('POSTGRES_PORT', '5432'))
POSTGRES_DB = os.environ.get('POSTGRES_DB', 'asciisky')
POSTGRES_USER = os.environ.get('POSTGRES_USER', 'asciisky')
POSTGRES_PASSWORD = os.environ.get('POSTGRES_PASSWORD', 'changeme')
if os.environ.get("ASCII_SKY_ENV", "development").lower() in {"production", "prod"} and POSTGRES_PASSWORD == 'changeme':
    raise RuntimeError("POSTGRES_PASSWORD still uses the default; set it in production")


def database_target() -> str:
    """Non-sensitive configured database target for diagnostics."""
    return f"{POSTGRES_HOST}:{POSTGRES_PORT}/{POSTGRES_DB} user={POSTGRES_USER}"


def database_identity() -> str:
    """Return the actual PostgreSQL server identity reached by this process."""
    conn = get_db_connection()
    try:
        with conn.cursor() as cursor:
            cursor.execute("""
                SELECT current_database() AS database,
                       inet_server_addr()::text AS server_addr,
                       inet_server_port() AS server_port,
                       pg_postmaster_start_time()::text AS server_started
            """)
            row = cursor.fetchone()
        conn.commit()
        return (
            f"{row['server_addr']}:{row['server_port']}/{row['database']} "
            f"started={row['server_started']}"
        )
    except Exception:
        conn.rollback()
        raise

# Thread-local storage for database connections
_thread_local = threading.local()

def _connection_usable(conn) -> bool:
    """Whether a cached connection can still be used.

    A connection the server dropped while it sat idle (PostgreSQL restarted,
    terminated by an administrator) is neither ``closed`` nor ``broken`` until
    the next statement fails on it.  An idle connection is therefore probed
    with one round trip; one inside a transaction is left alone, its caller
    owns the transaction.
    """
    if conn is None or conn.closed or conn.broken:
        return False
    if conn.info.transaction_status != TransactionStatus.IDLE:
        return True
    try:
        conn.execute("SELECT 1")
        conn.rollback()
        return True
    except psycopg.Error:
        try:
            conn.close()
        except Exception:
            pass
        return False


def get_db_connection():
    """Get thread-local PostgreSQL connection, reconnecting when it was lost."""
    if not _connection_usable(getattr(_thread_local, 'connection', None)):
        _thread_local.connection = psycopg.connect(
            host=POSTGRES_HOST,
            port=POSTGRES_PORT,
            dbname=POSTGRES_DB,
            user=POSTGRES_USER,
            password=POSTGRES_PASSWORD,
            row_factory=dict_row,
            autocommit=False
        )
    return _thread_local.connection

@contextmanager
def db_transaction():
    """Context manager for PostgreSQL transactions."""
    conn = get_db_connection()
    try:
        yield conn
        conn.commit()
    except Exception as e:
        conn.rollback()
        raise e


def _json_default(value):
    """Serialize numpy scalars and datetimes that computations may return."""
    if hasattr(value, 'item'):
        return value.item()
    if isinstance(value, datetime):
        return value.isoformat()
    raise TypeError(f"Object of type {type(value).__name__} is not JSON serializable")


def _encode_cache(data) -> bytes:
    """Encode a cache payload as JSON (never pickle: a row must not run code when read)."""
    return json.dumps(data, default=_json_default, separators=(',', ':')).encode('utf-8')


def _decode_cache(raw) -> Any | None:
    """Decode a JSON cache payload; rows in the former pickle format count as a miss."""
    try:
        return json.loads(bytes(raw).decode('utf-8'))
    except (UnicodeDecodeError, ValueError):
        logger.info("Ignoring a cache row in the former binary format; it will be recomputed")
        return None

# ===== Asteroid Functions =====

def get_asteroid_dataframe(max_age_seconds: int = 49 * 3600) -> bytes | None:
    """Retrieve cached asteroid DataFrame from FILESYSTEM (not PostgreSQL)."""
    from data_paths import DATA_DIR

    cache_file = os.path.join(DATA_DIR, 'asteroid_dataframe.pkl')

    # Check if file exists and is recent enough
    if not os.path.exists(cache_file):
        return None

    file_age = time.time() - os.path.getmtime(cache_file)
    if file_age > max_age_seconds:
        logger.warning(f"Asteroid DataFrame cache too old ({file_age / 3600:.1f}h > {max_age_seconds / 3600:.1f}h)")
        return None

    with open(cache_file, 'rb') as f:
        df_pickle = f.read()

    logger.info(f"Loaded asteroid DataFrame from filesystem: {len(df_pickle) / 1024 / 1024:.1f} MB")
    return df_pickle

def _store_positions(
    object_type: str,
    object_id: int,
    location_key: str,
    time_bucket: str,
    observer_lat: float,
    observer_lon: float,
    observer_elevation: float,
    position_data: list[dict],
) -> None:
    """Store one immutable position bucket for a supported minor-body type."""
    with db_transaction() as conn:
        cursor = conn.cursor()
        serialized_data = _encode_cache(position_data)

        cursor.execute("""
            INSERT INTO cached_positions (
                object_type, object_id, location_key, time_bucket,
                observer_lat, observer_lon, observer_elevation,
                computed_at, position_data
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (object_type, location_key, time_bucket)
            DO UPDATE SET
                observer_lat = EXCLUDED.observer_lat,
                observer_lon = EXCLUDED.observer_lon,
                observer_elevation = EXCLUDED.observer_elevation,
                computed_at = EXCLUDED.computed_at,
                position_data = EXCLUDED.position_data
        """, (
            object_type, object_id, location_key, time_bucket,
            observer_lat, observer_lon, observer_elevation,
            datetime.now(timezone.utc), serialized_data
        ))

def _get_positions(object_type: str, location_key: str, time_bucket: str) -> list[dict] | None:
    """Retrieve an immutable minor-body position bucket, including ``[]``."""
    conn = get_db_connection()
    try:
        cursor = conn.cursor()

        # Positions for a specific time_bucket are immutable - no TTL needed!
        cursor.execute("""
            SELECT position_data FROM cached_positions
            WHERE object_type = %s
              AND location_key = %s
              AND time_bucket = %s
            ORDER BY computed_at DESC LIMIT 1
        """, (object_type, location_key, time_bucket))

        row = cursor.fetchone()
        if row and row['position_data']:
            data = _decode_cache(row['position_data'])
            return data if isinstance(data, list) else None
        return None
    except Exception:
        conn.rollback()
        raise
    finally:
        if not conn.closed:
            conn.commit()


def store_asteroid_positions(
    asteroid_id: int, location_key: str, time_bucket: str,
    observer_lat: float, observer_lon: float, observer_elevation: float,
    position_data: list[dict],
) -> None:
    _store_positions(
        "asteroid", asteroid_id, location_key, time_bucket,
        observer_lat, observer_lon, observer_elevation, position_data,
    )


def get_asteroid_positions(location_key: str, time_bucket: str) -> list[dict] | None:
    return _get_positions("asteroid", location_key, time_bucket)


def find_nearby_location_key(object_type: str, lat: float, lon: float, time_bucket: str) -> str | None:
    """Key of the nearest location with this bucket that counts as the same site."""
    from cache_utils import distance_km, same_site

    conn = get_db_connection()
    try:
        cursor = conn.cursor()
        cursor.execute("""
            SELECT location_key, observer_lat, observer_lon FROM cached_positions
            WHERE object_type = %s AND time_bucket = %s
        """, (object_type, time_bucket))
        rows = cursor.fetchall()
    except Exception:
        conn.rollback()
        raise
    finally:
        if not conn.closed:
            conn.commit()
    rows.sort(key=lambda row: distance_km(lat, lon, row['observer_lat'], row['observer_lon']))
    for row in rows:
        if same_site(lat, lon, row['observer_lat'], row['observer_lon']):
            return row['location_key']
    return None

# ===== Sunpath Functions =====

def store_sunpath_year(location_key: str, year_bucket: str,
                        observer_lat: float, observer_lon: float, observer_elevation: float,
                        sunpath_data: dict[str, Any]) -> None:
    """Store yearly sunpath data in PostgreSQL cached_positions.

    Uses object_type='sunpath' and the year (as string) as time_bucket, so the
    combination (object_type, location_key, time_bucket) stays unique just like
    for asteroid/comet buckets.
    """
    with db_transaction() as conn:
        cursor = conn.cursor()
        serialized_data = _encode_cache(sunpath_data)

        cursor.execute("""
            INSERT INTO cached_positions (
                object_type, object_id, location_key, time_bucket,
                observer_lat, observer_lon, observer_elevation,
                computed_at, position_data
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (object_type, location_key, time_bucket)
            DO UPDATE SET
                observer_lat = EXCLUDED.observer_lat,
                observer_lon = EXCLUDED.observer_lon,
                observer_elevation = EXCLUDED.observer_elevation,
                computed_at = EXCLUDED.computed_at,
                position_data = EXCLUDED.position_data
        """, (
            'sunpath', 0, location_key, year_bucket,
            observer_lat, observer_lon, observer_elevation,
            datetime.now(timezone.utc), serialized_data
        ))


def get_sunpath_year(location_key: str, year_bucket: str,
                      max_age_seconds: int = None) -> dict[str, Any] | None:
    """Retrieve cached yearly sunpath data from PostgreSQL.

    Sunpath for a given (location, year) is effectively immutable, so max_age_seconds
    is optional and normally unused. If provided and the cached entry is older than
    max_age_seconds, the function returns None to force a recomputation.
    """
    conn = get_db_connection()
    try:
        cursor = conn.cursor()

        cursor.execute("""
            SELECT position_data, computed_at
            FROM cached_positions
            WHERE object_type = 'sunpath'
              AND location_key = %s
              AND time_bucket = %s
            ORDER BY computed_at DESC
            LIMIT 1
        """, (location_key, year_bucket))

        row = cursor.fetchone()
        if not row or not row.get('position_data'):
            return None

        if max_age_seconds is not None:
            age = (datetime.now(timezone.utc) - row['computed_at']).total_seconds()
            if age > max_age_seconds:
                return None

        data = _decode_cache(row['position_data'])
        if data is None:
            return None

        # Optional schema/version guard: invalidate old cached sunpath data when
        # the computation logic changes and SUNPATH_VERSION is bumped.
        if CURRENT_SUNPATH_VERSION is not None:
            try:
                version = data.get("version") if isinstance(data, dict) else None
            except Exception:
                version = None

            if version is None or version < CURRENT_SUNPATH_VERSION:
                return None

        return data
    except Exception:
        conn.rollback()
        raise
    finally:
        if not conn.closed:
            conn.commit()

# ===== Comet Functions =====

def get_comet_dataframe(max_age_seconds: int = 49 * 3600) -> bytes | None:
    """Retrieve cached comet DataFrame from FILESYSTEM (not PostgreSQL)."""
    from data_paths import DATA_DIR

    cache_file = os.path.join(DATA_DIR, 'comet_dataframe.pkl')

    # Check if file exists and is recent enough
    if not os.path.exists(cache_file):
        return None

    file_age = time.time() - os.path.getmtime(cache_file)
    if file_age > max_age_seconds:
        logger.warning(f"Comet DataFrame cache too old ({file_age / 3600:.1f}h > {max_age_seconds / 3600:.1f}h)")
        return None

    with open(cache_file, 'rb') as f:
        df_pickle = f.read()

    logger.info(f"Loaded comet DataFrame from filesystem: {len(df_pickle) / 1024 / 1024:.1f} MB")
    return df_pickle

def store_comet_positions(
    comet_id: int, location_key: str, time_bucket: str,
    observer_lat: float, observer_lon: float, observer_elevation: float,
    position_data: list[dict],
) -> None:
    _store_positions(
        "comet", comet_id, location_key, time_bucket,
        observer_lat, observer_lon, observer_elevation, position_data,
    )


def get_comet_positions(location_key: str, time_bucket: str) -> list[dict] | None:
    return _get_positions("comet", location_key, time_bucket)

# ===== Cache Maintenance Functions =====

def cleanup_cached_positions(retention_days: int, object_types: list[str] | None = None) -> int:
    """Delete cached position rows older than retention_days.

    Args:
        retention_days: Number of days to keep. Values < 0 are treated as 0.
        object_types: Optional list of object types to restrict the cleanup to.

    Returns:
        Number of deleted rows.
    """
    retention_days = max(int(retention_days), 0)

    with db_transaction() as conn:
        cursor = conn.cursor()

        if object_types:
            cursor.execute("""
                DELETE FROM cached_positions
                WHERE computed_at < NOW() - (%s * INTERVAL '1 day')
                  AND object_type = ANY(%s)
            """, (retention_days, object_types))
        else:
            cursor.execute("""
                DELETE FROM cached_positions
                WHERE computed_at < NOW() - (%s * INTERVAL '1 day')
            """, (retention_days,))

        deleted_rows = cursor.rowcount if cursor.rowcount is not None else 0

    logger.info(
        "Deleted %s cached_positions rows older than %s days%s",
        deleted_rows,
        retention_days,
        f" for {object_types}" if object_types else "",
    )
    return deleted_rows


def invalidate_cached_positions(object_types: list[str]) -> int:
    """Delete cached position rows for the provided object types."""
    if not object_types:
        return 0

    with db_transaction() as conn:
        cursor = conn.cursor()
        cursor.execute("""
            DELETE FROM cached_positions
            WHERE object_type = ANY(%s)
        """, (object_types,))
        deleted_rows = cursor.rowcount if cursor.rowcount is not None else 0

    logger.info("Invalidated %s cached_positions rows for %s", deleted_rows, object_types)
    return deleted_rows


_DATASET_VERSION_QUERY = """
    SELECT message FROM data_updates
    WHERE update_type = %s AND status = 'version'
    ORDER BY id DESC LIMIT 1
"""


def get_dataset_version(kind: str) -> str | None:
    """Version of the source data the main host computes with (None: never published)."""
    conn = get_db_connection()
    try:
        cursor = conn.cursor()
        cursor.execute(_DATASET_VERSION_QUERY, (kind,))
        row = cursor.fetchone()
        return row['message'] if row else None
    except Exception:
        conn.rollback()
        raise
    finally:
        if not conn.closed:
            conn.commit()


def publish_dataset_version(kind: str, version: str, force_invalidate: bool = False) -> int | None:
    """Make ``version`` the one all workers must use.

    In the same transaction the positions computed from the previous version
    are deleted.  Returns the number of deleted rows, None if nothing changed.
    """
    with db_transaction() as conn:
        cursor = conn.cursor()
        cursor.execute(_DATASET_VERSION_QUERY, (kind,))
        row = cursor.fetchone()
        if row and row['message'] == version and not force_invalidate:
            return None
        cursor.execute("""
            INSERT INTO data_updates (update_type, status, message, updated_at)
            VALUES (%s, 'version', %s, NOW())
        """, (kind, version))
        cursor.execute("DELETE FROM cached_positions WHERE object_type = %s", (kind,))
        return cursor.rowcount


def claim_precompute_task(task_key: str, ttl_seconds: int = 86400) -> bool:
    """Atomically reserve a precompute key across coordinator processes.

    Expired claims can be replaced, covering publisher crashes without keeping
    a separate cleanup daemon.
    """
    with db_transaction() as conn:
        cursor = conn.cursor()
        cursor.execute("""
            INSERT INTO precompute_task_claims (task_key, claimed_at, expires_at)
            VALUES (%s, NOW(), NOW() + (%s * INTERVAL '1 second'))
            ON CONFLICT (task_key) DO UPDATE
            SET claimed_at = EXCLUDED.claimed_at,
                expires_at = EXCLUDED.expires_at
            WHERE precompute_task_claims.expires_at <= NOW()
            RETURNING task_key
        """, (task_key, max(1, int(ttl_seconds))))
        return cursor.fetchone() is not None


def release_precompute_task(task_key: str) -> None:
    """Release a persistent precompute publication claim."""
    with db_transaction() as conn:
        cursor = conn.cursor()
        cursor.execute("""
            DELETE FROM precompute_task_claims WHERE task_key = %s
        """, (task_key,))

# ===== User Settings Functions =====

def get_user_settings(user_id: int) -> dict[str, Any] | None:
    """Retrieve JSONB user settings for a given user_id."""
    conn = get_db_connection()
    try:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT settings FROM user_settings WHERE user_id = %s",
            (user_id,),
        )
        row = cursor.fetchone()
        if not row:
            return None
        settings_obj = row.get("settings")
        if isinstance(settings_obj, dict):
            return settings_obj
        try:
            return json.loads(settings_obj)
        except Exception:
            return None
    except Exception:
        conn.rollback()
        raise
    finally:
        if not conn.closed:
            conn.commit()


def save_user_settings(user_id: int, settings: dict[str, Any]) -> None:
    """Upsert JSONB user settings for a given user_id."""
    with db_transaction() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO user_settings (user_id, settings, last_updated)
            VALUES (%s, %s::jsonb, %s)
            ON CONFLICT (user_id)
            DO UPDATE SET
                settings = EXCLUDED.settings,
                last_updated = EXCLUDED.last_updated
            """,
            (user_id, json.dumps(settings), datetime.now(timezone.utc)),
        )


def get_all_user_locations() -> list[dict[str, Any]]:
    conn = get_db_connection()
    try:
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT
                (settings->'location'->>'latitude')::double precision AS latitude,
                (settings->'location'->>'longitude')::double precision AS longitude,
                CASE WHEN jsonb_typeof(settings->'location'->'elevation') = 'number'
                     THEN (settings->'location'->>'elevation')::double precision END AS elevation,
                settings->'location'->>'name' AS name
            FROM user_settings
            -- Only rows whose coordinates are JSON numbers: one malformed row
            -- must not make the cast fail for every user's location.
            WHERE jsonb_typeof(settings->'location'->'latitude') = 'number'
              AND jsonb_typeof(settings->'location'->'longitude') = 'number'
            """
        )

        locations: list[dict[str, Any]] = []
        for row in cursor.fetchall():
            lat = row.get("latitude")
            lon = row.get("longitude")
            if lat is None or lon is None:
                continue
            elevation = row.get("elevation") if row.get("elevation") is not None else 0.0
            name = row.get("name") or "User Location"
            locations.append(
                {
                    "latitude": float(lat),
                    "longitude": float(lon),
                    "elevation": float(elevation),
                    "name": name,
                }
            )

        return locations
    except Exception:
        conn.rollback()
        raise
    finally:
        if not conn.closed:
            conn.commit()

# ===== Computation Lock Functions =====

def _advisory_lock_id(computation_key: str) -> int:
    """Generate a stable, process-independent advisory lock ID from a string key."""
    h = hashlib.md5(computation_key.encode('utf-8')).digest()
    return int.from_bytes(h[:4], 'big') & 0x7FFFFFFF


@contextmanager
def computation_lock(computation_key: str, wait_seconds: float = 5.0):
    """Acquire a session advisory lock with a bounded database-side wait.

    PostgreSQL advisory locks do not have a TTL.  Task claims provide the
    durable expiry mechanism; this lock solely serializes overlapping worker
    DB operations.  A bounded wait prevents a stalled peer from blocking a
    consumer indefinitely.
    """
    conn = get_db_connection()
    lock_id = _advisory_lock_id(computation_key)

    try:
        cursor = conn.cursor()
        # ``lock_timeout`` applies to the following blocking lock statement.
        # ``SET`` does not accept bind parameters; ``set_config(..., true)``
        # is the equivalent of ``SET LOCAL`` and accepts a parameterized value.
        timeout_ms = max(1, int(wait_seconds * 1000))
        cursor.execute("SELECT set_config('lock_timeout', %s, true)", (f"{timeout_ms}ms",))
        cursor.execute("SELECT pg_advisory_lock(%s)", (lock_id,))

        yield conn
        conn.commit()
    except Exception:
        # On a lost connection the rollback fails too; keep the original error.
        _rollback_quietly(conn)
        raise
    finally:
        if not conn.closed:
            try:
                cursor = conn.cursor()
                cursor.execute("SELECT pg_advisory_unlock(%s)", (lock_id,))
                conn.commit()
            except Exception:
                _rollback_quietly(conn)


def _rollback_quietly(conn) -> None:
    try:
        conn.rollback()
    except psycopg.Error:
        pass

# Advisory locks are explicitly released above and also disappear when a
# thread-local connection is eventually closed.
