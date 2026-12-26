"""What a night offers: darkness, tracks of the bodies, events of the year, satellite passes."""
from __future__ import annotations

import logging
import math
import threading
import time as time_module
from collections import OrderedDict
from datetime import datetime, timedelta, timezone

import numpy as np
import requests
from skyfield import almanac, eclipselib
from skyfield.api import EarthSatellite, wgs84
from skyfield.searchlib import find_maxima, find_minima

from api.computation import CELESTIAL_BODIES, _body_magnitude, eph, moon_phase_name, ts
from data_paths import DATA_CACHE_DIR
from timezone_utils import get_tzinfo

logger = logging.getLogger(__name__)

NIGHT_STEP_MINUTES = 10
SUN_RADIUS_KM = 695700.0
MOON_RADIUS_KM = 1737.4
EVENT_DAYS = 366


class _Cache:
    """A small LRU; one computation at a time, so a burst cannot pile up work."""

    def __init__(self, size: int):
        self.size = size
        self.entries: OrderedDict = OrderedDict()
        self.lock = threading.Lock()

    def get(self, key, compute, ttl: float | None = None):
        with self.lock:
            hit = self.entries.get(key)
            if hit and (hit[1] is None or hit[1] > time_module.monotonic()):
                self.entries.move_to_end(key)
                return hit[0]
            value = compute()
            self.entries[key] = (value, None if ttl is None else time_module.monotonic() + ttl)
            while len(self.entries) > self.size:
                self.entries.popitem(last=False)
            return value


_night_cache = _Cache(256)
_event_cache = _Cache(8)
_solar_cache = _Cache(128)
_pass_cache = _Cache(128)


def _iso(t) -> str:
    dt = t if isinstance(t, datetime) else t.utc_datetime()
    return dt.astimezone(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _location_key(lat: float, lon: float, elevation: float) -> tuple:
    return round(lat, 2), round(lon, 2), round(elevation, -2)


# ----- the night -----

_DUSK = {(4, 3): "sunset", (3, 2): "civil_dusk", (2, 1): "nautical_dusk", (1, 0): "astronomical_dusk"}
_DAWN = {(0, 1): "astronomical_dawn", (1, 2): "nautical_dawn", (2, 3): "civil_dawn", (3, 4): "sunrise"}


def night_start(dt_utc: datetime, tz) -> datetime:
    """Local noon before the night of ``dt_utc`` (in the forenoon: yesterday's)."""
    local = dt_utc.astimezone(tz)
    day = local.date() if local.hour >= 12 else local.date() - timedelta(days=1)
    noon = datetime(day.year, day.month, day.day, 12)
    noon = tz.localize(noon) if hasattr(tz, "localize") else noon.replace(tzinfo=tz)
    return noon.astimezone(timezone.utc)


def compute_night(lat: float, lon: float, elevation: float, dt_utc: datetime) -> dict:
    """Noon to noon: twilight, Moon, and altitude/azimuth of every body every ten minutes."""
    lat, lon, elevation = _location_key(lat, lon, elevation)
    start = night_start(dt_utc, get_tzinfo(lat, lon))
    return _night_cache.get((lat, lon, elevation, start), lambda: _compute_night(lat, lon, elevation, start))


def _compute_night(lat, lon, elevation, start) -> dict:
    location = wgs84.latlon(lat, lon, elevation_m=elevation)
    observer = eph["earth"] + location
    end = start + timedelta(days=1)
    t0, t1 = ts.from_datetime(start), ts.from_datetime(end)

    twilight = {}
    f = almanac.dark_twilight_day(eph, location)
    state = int(f(t0))
    for t, new in zip(*almanac.find_discrete(t0, t1, f)):
        name = _DUSK.get((state, int(new))) or _DAWN.get((state, int(new)))
        if name:
            twilight.setdefault(name, _iso(t))
        state = int(new)

    count = 24 * 60 // NIGHT_STEP_MINUTES + 1
    times = ts.from_datetimes([start + timedelta(minutes=NIGHT_STEP_MINUTES * i) for i in range(count)])
    at = observer.at(times)
    midnight = ts.from_datetime(start + timedelta(hours=12))
    phase = float(almanac.moon_phase(eph, midnight).degrees)
    tracks = {}
    for name, body in CELESTIAL_BODIES.items():
        alt, az, _ = at.observe(body).apparent().altaz()
        entry = {
            "altitude": [round(float(v), 2) for v in alt.degrees],
            "azimuth": [round(float(v), 2) for v in az.degrees],
            "magnitude": round(float(_body_magnitude(name, observer.at(midnight).observe(body), phase)), 1),
        }
        rises = almanac.find_discrete(t0, t1, almanac.risings_and_settings(eph, body, location))
        for t, up in zip(*rises):
            entry.setdefault("rise" if up else "set", _iso(t))
        tracks[name] = entry
    return {
        "start": _iso(start),
        "end": _iso(end),
        "step_minutes": NIGHT_STEP_MINUTES,
        "twilight": twilight,
        # Never set or never rise: what the Sun does at local midnight.
        "darkest": int(min(int(v) for v in f(times))),
        "moon": {
            "illuminated": round(0.5 * (1 - math.cos(math.radians(phase))), 3),
            "phase_name": moon_phase_name(phase),
        },
        "bodies": tracks,
    }


# ----- the calendar -----

_PHASES = ("new_moon", "first_quarter", "full_moon", "last_quarter")
_SEASONS = ("march_equinox", "june_solstice", "september_equinox", "december_solstice")
_PLANETS = ("mercury", "venus", "mars", "jupiter", "saturn")
_OUTER = ("mars", "jupiter", "saturn", "uranus", "neptune")


def _separation(a: str, b: str, step: float):
    earth = eph["earth"]
    pa, pb = CELESTIAL_BODIES[a], CELESTIAL_BODIES[b]

    def f(t):
        e = earth.at(t)
        return e.observe(pa).apparent().separation_from(e.observe(pb).apparent()).degrees

    f.step_days = step
    return f


def compute_events(lat: float, lon: float, elevation: float, dt_utc: datetime) -> dict:
    """Events of the year from the day of ``dt_utc``, in order of time."""
    lat, lon, elevation = _location_key(lat, lon, elevation)
    day = dt_utc.astimezone(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    common = _event_cache.get(day, lambda: _common_events(day))
    local = _solar_cache.get((lat, lon, elevation, day), lambda: _local_events(lat, lon, elevation, common))
    events = [e for e in common if e["type"] not in ("lunar_eclipse", "conjunction")] + local
    return {"start": _iso(day), "days": EVENT_DAYS, "events": sorted(events, key=lambda e: e["time"])}


def _common_events(day: datetime) -> list[dict]:
    t0, t1 = ts.from_datetime(day), ts.from_datetime(day + timedelta(days=EVENT_DAYS))
    out = [{"type": _PHASES[int(p)], "time": _iso(t), "bodies": ["moon"]}
           for t, p in zip(*almanac.find_discrete(t0, t1, almanac.moon_phases(eph)))]
    out += [{"type": _SEASONS[int(s)], "time": _iso(t), "bodies": ["sun"]}
            for t, s in zip(*almanac.find_discrete(t0, t1, almanac.seasons(eph)))]

    times, kinds, details = eclipselib.lunar_eclipses(t0, t1, eph)
    for t, kind, magnitude in zip(times, kinds, details["umbral_magnitude"]):
        out.append({"type": "lunar_eclipse", "time": _iso(t), "bodies": ["moon"],
                    "kind": ("penumbral", "partial", "total")[int(kind)], "magnitude": round(max(0.0, float(magnitude)), 2)})

    for name in _OUTER:
        f = almanac.oppositions_conjunctions(eph, CELESTIAL_BODIES[name])
        out += [{"type": "opposition", "time": _iso(t), "bodies": [name]}
                for t, opposite in zip(*almanac.find_discrete(t0, t1, f)) if opposite]

    sun_distance = {name: _separation(name, "sun", 5.0) for name in _PLANETS}
    for name in ("mercury", "venus"):
        for t, angle in zip(*find_maxima(t0, t1, sun_distance[name])):
            if angle > 15:
                out.append({"type": "elongation", "time": _iso(t), "bodies": [name], "angle": round(float(angle), 1),
                            "side": _side_of_sun(name, t)})

    pairs = [(a, b, 3.0, 2.0) for i, a in enumerate(_PLANETS) for b in _PLANETS[i + 1:]]
    pairs += [("moon", name, 1.0, 2.5) for name in _PLANETS]
    for a, b, step, limit in pairs:
        for t, angle in zip(*find_minima(t0, t1, _separation(a, b, step))):
            if angle <= limit and sun_distance[b](t) > 15:
                out.append({"type": "conjunction", "time": _iso(t), "bodies": [a, b], "angle": round(float(angle), 1)})
    return out


def _side_of_sun(name: str, t) -> str:
    """'evening' when the planet stands east of the Sun, otherwise 'morning'."""
    e = eph["earth"].at(t)
    _, planet, _ = e.observe(CELESTIAL_BODIES[name]).apparent().ecliptic_latlon()
    _, sun, _ = e.observe(eph["sun"]).apparent().ecliptic_latlon()
    return "evening" if (planet.degrees - sun.degrees) % 360 < 180 else "morning"


# A close approach counts as seen from here with both bodies this high and the Sun this low.
MEETING_MIN_ALTITUDE = 5.0
MEETING_SUN_ALTITUDE = -6.0
MEETING_MAX_ANGLE = 6.0  # the Moon has moved on when night falls late
MEETING_STEP_MINUTES = 10


def _meeting_from_here(observer, event: dict, middle: datetime) -> dict:
    """When a close approach shows at this place, within a day of the closest moment.

    The best moment weighs a small distance against a low altitude: near the
    horizon a tenth of a degree closer is worth less than a clear view.
    """
    steps = 24 * 60 // MEETING_STEP_MINUTES
    moments = [middle + timedelta(minutes=MEETING_STEP_MINUTES * i) for i in range(-steps, steps + 1)]
    at = observer.at(ts.from_datetimes(moments))
    a, b = (at.observe(CELESTIAL_BODIES[name]).apparent() for name in event["bodies"])
    alt_a, az_a, _ = a.altaz()
    altitude = np.minimum(alt_a.degrees, b.altaz()[0].degrees)
    angle = a.separation_from(b).degrees
    dark = at.observe(eph["sun"]).apparent().altaz()[0].degrees < MEETING_SUN_ALTITUDE
    seen = dark & (altitude >= MEETING_MIN_ALTITUDE) & (angle <= MEETING_MAX_ANGLE)
    if not seen.any():
        return {**event, "visible": False}
    cost = np.where(seen, angle + 0.05 * np.clip(25 - altitude, 0, None), np.inf)
    best = int(np.argmin(cost))
    first = last = best
    while first > 0 and seen[first - 1]:
        first -= 1
    while last < len(seen) - 1 and seen[last + 1]:
        last += 1
    return {
        **event, "visible": True, "best": _iso(moments[best]), "begin": _iso(moments[first]), "finish": _iso(moments[last]),
        "best_angle": round(float(angle[best]), 1), "altitude": round(float(altitude[best])), "azimuth": round(float(az_a.degrees[best])),
    }


def _local_events(lat, lon, elevation, common) -> list[dict]:
    """What depends on the place: close approaches, lunar eclipses and the solar eclipses seen from here."""
    observer = eph["earth"] + wgs84.latlon(lat, lon, elevation_m=elevation)
    out = []
    for event in common:
        middle = datetime.fromisoformat(event["time"].replace("Z", "+00:00"))
        if event["type"] == "conjunction":
            out.append(_meeting_from_here(observer, event, middle))
        elif event["type"] == "lunar_eclipse":
            alt, _, _ = observer.at(ts.from_datetime(middle)).observe(eph["moon"]).apparent().altaz()
            out.append({**event, "visible": bool(alt.degrees > 0), "altitude": round(float(alt.degrees))})
        elif event["type"] == "new_moon":
            t = ts.from_datetimes([middle + timedelta(minutes=2 * i) for i in range(-120, 121)])
            at = observer.at(t)
            sun, moon = at.observe(eph["sun"]).apparent(), at.observe(eph["moon"]).apparent()
            r_sun = np.degrees(np.arcsin(SUN_RADIUS_KM / sun.distance().km))
            r_moon = np.degrees(np.arcsin(MOON_RADIUS_KM / moon.distance().km))
            covered = (r_sun + r_moon - sun.separation_from(moon).degrees) / (2 * r_sun)
            up = np.where(sun.altaz()[0].degrees > 0, covered, -1.0)
            i = int(np.argmax(up))
            if up[i] <= 0:
                continue
            central = sun.separation_from(moon).degrees[i] < abs(r_sun[i] - r_moon[i])
            kind = "partial" if not central else "total" if r_moon[i] > r_sun[i] else "annular"
            seen = np.nonzero(up > 0)[0]
            out.append({
                "type": "solar_eclipse", "time": _iso(t[i]), "bodies": ["sun", "moon"], "kind": kind, "visible": True,
                "magnitude": round(min(1.0, float(up[i])), 2), "begin": _iso(t[int(seen[0])]), "finish": _iso(t[int(seen[-1])]),
            })
    return out


# ----- satellites -----

SATELLITES = {25544: "ISS", 48274: "Tiangong", 20580: "Hubble"}
SATNOGS_URL = "https://db.satnogs.org/api/tle/?norad_cat_id={}&format=json"
CELESTRAK_URL = "https://celestrak.org/NORAD/elements/gp.php?CATNR={}&FORMAT=tle"
TLE_MAX_AGE = 12 * 3600  # both ask for few requests; the orbits stay good for days
TLE_RETRY = 2 * 3600  # after a failure; CelesTrak allows one download in two hours
TLE_USABLE_DAYS = 10
PASS_DAYS = 5
PASS_MIN_ALTITUDE = 10.0
_tle_lock = threading.Lock()
_tle_tried: dict[int, float] = {}


def _from_satnogs(number: int) -> list[str]:
    response = requests.get(SATNOGS_URL.format(number), timeout=8)
    response.raise_for_status()
    entry = response.json()[0]
    return [entry["tle0"].removeprefix("0 "), entry["tle1"], entry["tle2"]]


def _from_celestrak(number: int) -> list[str]:
    # Often slow: the second choice, with patience.
    response = requests.get(CELESTRAK_URL.format(number), timeout=30)
    response.raise_for_status()
    return [line.rstrip() for line in response.text.splitlines() if line.strip()]


def _fetch_tle(number: int) -> list[str] | None:
    for source in (_from_satnogs, _from_celestrak):
        try:
            lines = source(number)
            if len(lines) == 3 and lines[1].startswith(f"1 {number:05d}") and lines[2].startswith(f"2 {number:05d}"):
                return lines
            raise ValueError(f"unexpected answer: {str(lines)[:80]}")
        except Exception as exc:
            logger.warning("Orbit of satellite %s: %s failed: %s", number, source.__name__, exc)
    return None


def _load_tle(number: int) -> list[str] | None:
    """The orbit from the disk cache, renewed twice a day; an old one beats none."""
    path = DATA_CACHE_DIR / f"satellite_{number}.tle"
    with _tle_lock:
        try:
            age = time_module.time() - path.stat().st_mtime
        except OSError:
            age = math.inf
        now = time_module.monotonic()
        if age > TLE_MAX_AGE and now - _tle_tried.get(number, -math.inf) > TLE_RETRY:
            _tle_tried[number] = now
            lines = _fetch_tle(number)
            if lines:
                try:
                    path.parent.mkdir(parents=True, exist_ok=True)
                    partial = path.with_suffix(".part")
                    partial.write_text("\n".join(lines) + "\n", encoding="ascii")
                    partial.replace(path)
                except OSError as exc:
                    logger.warning("Orbit of satellite %s not stored: %s", number, exc)
                    return lines
        try:
            lines = path.read_text(encoding="ascii").splitlines()
        except OSError:
            return None
    return lines if len(lines) == 3 else None


def compute_passes(lat: float, lon: float, elevation: float, now: datetime | None = None) -> dict:
    """Visible passes of the next days: the satellite in sunlight, the observer in the dark."""
    lat, lon, elevation = _location_key(lat, lon, elevation)
    now = now or datetime.now(timezone.utc)
    hour = now.replace(minute=0, second=0, microsecond=0)
    return _pass_cache.get((lat, lon, elevation, hour), lambda: _compute_passes(lat, lon, elevation, hour), ttl=1800)


def _compute_passes(lat, lon, elevation, start) -> dict:
    location = wgs84.latlon(lat, lon, elevation_m=elevation)
    observer = eph["earth"] + location
    t0, t1 = ts.from_datetime(start), ts.from_datetime(start + timedelta(days=PASS_DAYS))
    passes, unavailable = [], []
    for number, name in SATELLITES.items():
        lines = _load_tle(number)
        if not lines:
            unavailable.append(name)
            continue
        satellite = EarthSatellite(lines[1], lines[2], name, ts)
        if abs(t0.tt - satellite.epoch.tt) > TLE_USABLE_DAYS:
            unavailable.append(name)
            continue
        rise = None
        for t, event in zip(*satellite.find_events(location, t0, t1, altitude_degrees=PASS_MIN_ALTITUDE)):
            if event == 0:
                rise = t
            elif event == 2 and rise is not None:
                found = _visible_pass(satellite, location, observer, rise, t)
                if found:
                    passes.append({"name": name, **found})
                rise = None
    return {"passes": sorted(passes, key=lambda p: p["start"]), "unavailable": unavailable, "days": PASS_DAYS}


def _visible_pass(satellite, location, observer, rise, end) -> dict | None:
    first = rise.utc_datetime().replace(microsecond=0)
    seconds = int((end.utc_datetime() - first).total_seconds())
    offsets = list(range(0, seconds + 1, 10))
    t = ts.from_datetimes([first + timedelta(seconds=s) for s in offsets])
    alt, az, _ = (satellite - location).at(t).altaz()
    sun_alt = observer.at(t).observe(eph["sun"]).apparent().altaz()[0].degrees
    lit = satellite.at(t).is_sunlit(eph) & (sun_alt < -6)
    seen = np.nonzero(lit)[0]
    if len(seen) < 3:
        return None
    top = seen[int(np.argmax(alt.degrees[seen]))]
    return {
        "start": _iso(first + timedelta(seconds=offsets[seen[0]])),
        "end": _iso(first + timedelta(seconds=offsets[seen[-1]])),
        "top": _iso(first + timedelta(seconds=offsets[top])),
        "max_altitude": round(float(alt.degrees[top])),
        "rise": _iso(first),
        # [seconds after rise, altitude, azimuth, in sunlight]
        "track": [[s, round(float(a), 1), round(float(z), 1), int(v)]
                  for s, a, z, v in zip(offsets, alt.degrees, az.degrees, lit)],
    }
