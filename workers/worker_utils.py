"""
Worker Utilities - Gemeinsame Funktionen für alle Worker
=========================================================

Zentrale Sammlung von wiederverwendbaren Funktionen für:
- Database Readiness Checks
- Lock Management
- Time Bucket Handling
- Error Handling
"""

import logging
import threading
import time
from datetime import datetime
from typing import Any

import pika

logger = logging.getLogger(__name__)


def wait_for_database(worker_id: str, check_both: bool = True) -> bool:
    """
    Warte bis Daten in PostgreSQL vorhanden sind.

    Args:
        worker_id: Worker-ID für Logging
        check_both: Wenn True, prüfe Asteroid UND Comet DataFrames
                   Wenn False, prüfe nur was verfügbar ist

    Returns:
        True wenn Datenbank bereit, False bei Timeout
    """
    from db_utils import get_asteroid_dataframe, get_comet_dataframe

    logger.info(f"[{worker_id}] Checking if database has data...")

    max_wait = 600  # 10 Minuten
    check_interval = 30  # Alle 30 Sekunden prüfen
    waited = 0

    while waited < max_wait:
        try:
            asteroid_df = get_asteroid_dataframe()
            comet_df = get_comet_dataframe()

            if check_both:
                # Beide DataFrames müssen vorhanden sein
                if asteroid_df is not None and comet_df is not None:
                    logger.info(f"[{worker_id}] ✅ Database has data - starting worker")
                    return True
            else:
                # Mindestens einer muss vorhanden sein
                if asteroid_df is not None or comet_df is not None:
                    logger.info(f"[{worker_id}] ✅ Database has data - starting worker")
                    return True

            if waited == 0:
                logger.info(f"[{worker_id}] ⏳ Waiting for data_updater to populate database...")
            waited += check_interval
            time.sleep(check_interval)

        except Exception as e:
            if waited == 0:
                logger.warning(f"[{worker_id}] Database not ready: {e}")
                logger.info(f"[{worker_id}] ⏳ Waiting for database...")
            waited += check_interval
            time.sleep(check_interval)

    logger.error(f"[{worker_id}] ❌ Timeout waiting for database data after {max_wait}s")
    return False


class StaleDatasetError(RuntimeError):
    """This host's source data is not the version the main host published."""


def position_time_bucket(dt: datetime, bucket_hours: int = 1) -> str:
    """Return the canonical asteroid/comet position bucket."""
    from cache_utils import time_bucket_utc
    return time_bucket_utc(dt, bucket_hours)


def precompute_task_key(task: dict[str, Any]) -> str:
    """Return the canonical persistent claim/message key for a precompute task.

    Legacy on-demand messages still in a queue carry ``object_type`` instead
    of ``kind``; the fallback lets the worker release their claim before it
    dead-letters them.
    """
    from cache_utils import normalize_location, time_bucket_utc

    location = task['location']
    lat, lon, elevation = normalize_location(
        location['latitude'], location['longitude'], location.get('elevation', 0)
    )
    kind = task.get('kind') or task['object_type']
    dt = datetime.fromisoformat(task['time_bucket'].replace('Z', '+00:00'))
    bucket_hours = int(task.get('bucket_hours', 1))
    if kind == 'sunpath':
        return f"{kind}_{lat:.4f}_{lon:.4f}_{elevation:.0f}_{dt.isoformat()}"
    bucket = time_bucket_utc(dt, bucket_hours)
    return f"{kind}_{lat:.4f}_{lon:.4f}_{elevation:.0f}_{bucket}_{bucket_hours}h"


def setup_rabbitmq_connection(rabbitmq_url: str, heartbeat: int = 0) -> pika.BlockingConnection | None:
    """
    Erstelle RabbitMQ-Verbindung mit optimierten Einstellungen.

    Args:
        rabbitmq_url: RabbitMQ Connection URL
        heartbeat: Heartbeat Interval (0 = disabled für lange Berechnungen)

    Returns:
        RabbitMQ Connection oder None bei Fehler
    """
    try:
        params = pika.URLParameters(rabbitmq_url)
        params.heartbeat = heartbeat
        params.blocked_connection_timeout = 0

        connection = pika.BlockingConnection(params)
        return connection

    except Exception as e:
        logger.error(f"Failed to connect to RabbitMQ: {e}")
        return None


def declare_computation_queues(channel: pika.channel.Channel) -> None:
    """
    Deklariere alle Standard-Queues für Computation Workers.

    Args:
        channel: RabbitMQ Channel
    """
    channel.queue_declare(queue='computation.dead', durable=True)
    # Precompute Queue
    channel.queue_declare(
        queue='precompute.tasks',
        durable=True,
        arguments={'x-max-priority': 10}
    )

    # Queues for tasks the API publishes on a cache miss (classic, priority + TTL)
    channel.queue_declare(
        queue='asteroid.compute',
        durable=True,
        arguments={
            'x-queue-type': 'classic',
            'x-max-priority': 10,
            'x-message-ttl': 3600000,
        }
    )

    channel.queue_declare(
        queue='comet.compute',
        durable=True,
        arguments={
            'x-queue-type': 'classic',
            'x-max-priority': 10,
            'x-message-ttl': 3600000,
        }
    )

    # Exchange the API publishes to
    channel.exchange_declare(
        exchange='computation.direct',
        exchange_type='direct',
        durable=True
    )

    # Bindings
    channel.queue_bind(
        exchange='computation.direct',
        queue='asteroid.compute',
        routing_key='compute.asteroid'
    )

    channel.queue_bind(
        exchange='computation.direct',
        queue='comet.compute',
        routing_key='compute.comet'
    )

    logger.info("✅ All computation queues and exchanges declared")

class SharedSkyfieldResources:
    """Shared Skyfield Resources für alle Worker-Instanzen (Singleton)"""

    _instance = None
    _initialized = False
    _lock = threading.Lock()

    def __new__(cls):
        if cls._instance is None:
            with cls._lock:
                if cls._instance is None:
                    cls._instance = super().__new__(cls)
        return cls._instance

    def __init__(self):
        if not self._initialized:
            with SharedSkyfieldResources._lock:
                if not self._initialized:
                    self._initialize_resources()
                    SharedSkyfieldResources._initialized = True

    def _initialize_resources(self):
        """Initialisiere Skyfield Resources einmalig mit Memory-Optimierung"""
        try:
            from skyfield.api import Loader

            from data_paths import DATA_DIR, ensure_data_dirs

            logger.info("Initializing shared Skyfield resources...")
            start_time = time.time()

            ensure_data_dirs()
            self.loader = Loader(str(DATA_DIR))
            self.loader.verbose = False

            self.ts = self.loader.timescale()
            self.eph = self.loader('de421.bsp')

            load_time = time.time() - start_time
            logger.info(f"Skyfield resources loaded in {load_time:.2f}s")

            self.asteroid_df = None
            self.comet_df = None
            self._dataframe_mtimes = {}
            self.dataset_versions = {}
            self._reload_dataframes(force=True)

            import psutil
            process = psutil.Process()
            memory_mb = process.memory_info().rss / 1024 / 1024
            logger.info(f"Shared resources initialized - Memory usage: {memory_mb:.1f}MB")

        except Exception as e:
            logger.error(f"Failed to initialize shared resources: {e}")
            raise

    def _reload_dataframes(self, force: bool = False) -> None:
        """Reload source data when the nightly updater atomically replaces it."""
        import pickle

        from data_paths import DATA_DIR, dataset_version_path, read_dataset_version
        from db_utils import get_asteroid_dataframe, get_comet_dataframe

        sources = {
            "asteroid": (DATA_DIR / "asteroid_dataframe.pkl", get_asteroid_dataframe, "asteroid_df"),
            "comet": (DATA_DIR / "comet_dataframe.pkl", get_comet_dataframe, "comet_df"),
        }
        for kind, (path, loader, attribute) in sources.items():
            # Taken before loading: a file replaced meanwhile is read again on the next task.
            mtime = []
            for source in (path, dataset_version_path(kind, DATA_DIR)):
                try:
                    mtime.append(source.stat().st_mtime_ns)
                except FileNotFoundError:
                    mtime.append(None)
            if not force and self._dataframe_mtimes.get(kind) == mtime:
                continue
            try:
                version = read_dataset_version(kind, DATA_DIR)
                payload = loader()
                setattr(self, attribute, pickle.loads(payload) if payload else None)
                self._dataframe_mtimes[kind] = mtime
                self.dataset_versions[kind] = version
                dataframe = getattr(self, attribute)
                logger.info(
                    "Reloaded %s dataframe after source version change (%s rows)",
                    kind,
                    len(dataframe) if dataframe is not None else 0,
                )
            except Exception:
                # Retain the last known-good in-memory dataframe on a partial
                # or corrupt update; the next task will retry the reload.
                logger.exception("Could not reload %s dataframe", kind)

    def require_current_dataset(self, kind: str) -> None:
        """Raise StaleDatasetError unless the loaded data is the published version."""
        from db_utils import get_dataset_version

        published = get_dataset_version(kind)
        loaded = self.dataset_versions.get(kind)
        if published is not None and loaded != published:
            raise StaleDatasetError(
                f"{kind} data {str(loaded)[:12]} is not the published version {published[:12]}"
            )

    def get_resources(self):
        """Return shared resources and refresh dataframes after a file update."""
        self._reload_dataframes()
        return self.loader, self.ts, self.eph, self.asteroid_df, self.comet_df
