"""Nearby locations share positions; workers only compute with the published data."""
import gzip
import json
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

import cache_utils
import db_utils
import nightly_data_updater
import precompute_coordinator
from api.cache_interpolation import load_nearest_bucket
from workers import unified_worker

worker_utils = unified_worker.worker_utils

KLAGENFURT = (46.623943, 14.3075976)


def test_same_site_covers_gps_jitter_but_not_another_town_or_time_zone():
    lat, lon = KLAGENFURT
    assert cache_utils.same_site(lat, lon, lat + 0.02, lon + 0.02)
    assert not cache_utils.same_site(lat, lon, 46.7632, 14.8416)
    # Across the date line, but one kilometre apart: distance wraps.
    assert cache_utils.distance_km(0, 179.995, 0, -179.995) == pytest.approx(1.11, abs=0.01)
    # Kehl and Strasbourg: 5 km apart, different zones.
    assert cache_utils.distance_km(48.573, 7.80, 48.573, 7.815) < 5
    assert not cache_utils.same_site(48.573, 7.78, 48.573, 7.815)


def test_nearby_bucket_replaces_a_missing_exact_one():
    stored = {("near", "20260101T10"): [{"name": "Ceres"}]}
    asked = []

    def nearby(lat, lon, bucket):
        asked.append((lat, lon, bucket))
        return "near"

    result = load_nearest_bucket(46.6, 14.3, 440, datetime(2026, 1, 1, 10, 5, tzinfo=timezone.utc), 1,
                                 lambda key, bucket: stored.get((key, bucket)), nearby)
    assert result == [{"name": "Ceres"}]
    assert asked == [(46.6, 14.3, "20260101T10")]


def test_exact_bucket_needs_no_nearby_search():
    result = load_nearest_bucket(46.6, 14.3, 440, datetime(2026, 1, 1, 10, 5, tzinfo=timezone.utc), 1,
                                 lambda *_args: [], lambda *_args: pytest.fail("searched"))
    assert result == []


def test_nearby_key_is_the_closest_row(monkeypatch):
    rows = [
        {"location_key": "far", "observer_lat": 48.2, "observer_lon": 16.3},
        {"location_key": "close", "observer_lat": 46.64, "observer_lon": 14.31},
        {"location_key": "closest", "observer_lat": 46.624, "observer_lon": 14.308},
    ]
    cursor = SimpleNamespace(execute=lambda *_args: None, fetchall=lambda: list(rows))
    connection = SimpleNamespace(cursor=lambda: cursor, commit=lambda: None, rollback=lambda: None, closed=False)
    monkeypatch.setattr(db_utils, "get_db_connection", lambda: connection)
    assert db_utils.find_nearby_location_key("comet", *KLAGENFURT, "20260101T10") == "closest"
    del rows[1:]
    assert db_utils.find_nearby_location_key("comet", *KLAGENFURT, "20260101T10") is None


def test_coordinator_plans_one_location_per_area(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("ASCII_SKY_PRECOMPUTE_LOCATIONS", raising=False)
    lat, lon = KLAGENFURT
    monkeypatch.setattr(precompute_coordinator.settings, "get_location",
                        lambda: {"latitude": lat, "longitude": lon, "name": "home"})
    monkeypatch.setattr(precompute_coordinator, "get_all_user_locations", lambda: [
        {"latitude": lat + 0.01, "longitude": lon, "elevation": 0, "name": "next door"},
        {"latitude": 48.2082, "longitude": 16.3738, "elevation": 171, "name": "Wien"},
    ])
    assert [loc["name"] for loc in precompute_coordinator.get_target_locations()] == ["home", "Wien"]


def test_source_version_ignores_the_gzip_wrapper(tmp_path):
    plain, packed = tmp_path / "a.txt", tmp_path / "a.gz"
    plain.write_bytes(b"orbits")
    packed.write_bytes(gzip.compress(b"orbits", mtime=5))
    assert nightly_data_updater._source_version(plain) == nightly_data_updater._source_version(packed)


@pytest.mark.parametrize(("published", "loaded", "stale"), [
    (None, None, False), ("v2", "v2", False), ("v2", "v1", True), ("v2", None, True),
])
def test_only_the_published_version_is_current(monkeypatch, published, loaded, stale):
    resources = object.__new__(worker_utils.SharedSkyfieldResources)
    resources.dataset_versions = {"comet": loaded}
    monkeypatch.setattr(db_utils, "get_dataset_version", lambda _kind: published)
    if stale:
        with pytest.raises(worker_utils.StaleDatasetError):
            resources.require_current_dataset("comet")
    else:
        resources.require_current_dataset("comet")


def test_stale_worker_hands_the_task_back_and_stores_nothing(monkeypatch):
    from contextlib import nullcontext

    worker = object.__new__(unified_worker.UnifiedWorker)
    worker.metrics = SimpleNamespace(tasks_processed=0, tasks_failed=0)
    worker._task_state_lock = nullcontext()
    worker._current_task = worker._last_task = None
    worker.ts = worker.eph = worker.loader = None

    def stale(_kind):
        raise worker_utils.StaleDatasetError("old")

    worker.shared_resources = SimpleNamespace(
        get_resources=lambda: (None,) * 5, require_current_dataset=stale)
    pauses, calls = [], []
    worker._wait_for_shutdown = pauses.append
    channel = SimpleNamespace(
        is_open=True,
        basic_nack=lambda delivery_tag, requeue: calls.append((delivery_tag, requeue)),
        basic_ack=lambda **_kwargs: pytest.fail("acked"),
        basic_publish=lambda **_kwargs: pytest.fail("dead-lettered"),
    )
    monkeypatch.setattr(unified_worker, "computation_lock", lambda _key: nullcontext())
    monkeypatch.setattr(unified_worker, "get_comet_positions", lambda *_args: None)
    monkeypatch.setattr(unified_worker, "store_comet_positions", lambda *_args: pytest.fail("stored"))
    task = {"kind": "comets", "location": {"latitude": 46.6, "longitude": 14.3},
            "time_bucket": "2026-01-01T10:00:00+00:00"}
    worker.callback(channel, SimpleNamespace(delivery_tag=7, redelivered=True), None, json.dumps(task))
    assert calls == [(7, True)]
    assert pauses == [unified_worker.STALE_DATASET_PAUSE_SECONDS]
    assert worker.metrics.tasks_failed == 0
