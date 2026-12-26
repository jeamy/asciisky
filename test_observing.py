"""The observing endpoints' computations and the browser's astronomy (no database, no network)."""
import json
import math
from datetime import datetime, timedelta, timezone

import pytest
from skyfield.api import Star, wgs84

from api import observing
from api.computation import eph, ts
from test_frontend import JS, ROOT, needs_node, run_node

VIENNA = (48.2, 16.37, 200)


def utc(*args):
    return datetime(*args, tzinfo=timezone.utc)


def test_night_runs_from_noon_to_noon_with_its_twilight():
    night = observing.compute_night(*VIENNA, utc(2026, 12, 27, 2))
    assert night["start"] == "2026-12-26T11:00:00Z" and night["end"] == "2026-12-27T11:00:00Z"
    order = ["sunset", "civil_dusk", "nautical_dusk", "astronomical_dusk",
             "astronomical_dawn", "nautical_dawn", "civil_dawn", "sunrise"]
    times = [night["twilight"][k] for k in order]
    assert times == sorted(times)
    assert times[0].startswith("2026-12-26T15:0") and times[-1].startswith("2026-12-27T06:4")
    jupiter = night["bodies"]["jupiter"]
    assert len(jupiter["altitude"]) == len(jupiter["azimuth"]) == 145
    # The evening and the following morning belong to the same night.
    assert observing.compute_night(*VIENNA, utc(2026, 12, 26, 20)) is night


def test_night_without_sunset():
    night = observing.compute_night(78, 15, 0, utc(2026, 6, 21, 12))
    assert night["twilight"] == {} and night["darkest"] == 4


def test_events_of_2027():
    events = observing.compute_events(*VIENNA, utc(2027, 1, 1))["events"]
    assert [e["time"] for e in events] == sorted(e["time"] for e in events)

    def days(kind, *bodies):
        return [e["time"][:10] for e in events if e["type"] == kind and (not bodies or e["bodies"] == list(bodies))]

    assert days("opposition", "mars") == ["2027-02-19"]
    assert days("opposition", "jupiter") == ["2027-02-11"]
    solar = [e for e in events if e["type"] == "solar_eclipse"]
    assert [e["time"][:10] for e in solar] == ["2027-08-02"]  # partial in Vienna, total in Spain
    assert solar[0]["kind"] == "partial" and 0.4 < solar[0]["magnitude"] < 0.7
    assert solar[0]["begin"] < solar[0]["time"] < solar[0]["finish"]
    luxor = observing.compute_events(25.7, 32.6, 80, utc(2027, 1, 1))["events"]
    assert next(e for e in luxor if e["type"] == "solar_eclipse")["kind"] == "total"
    assert all("visible" in e for e in events if e["type"] == "lunar_eclipse")
    assert len(days("full_moon")) in (12, 13)


def test_close_approaches_as_seen_from_here():
    events = observing.compute_events(*VIENNA, utc(2027, 1, 1))["events"]
    meetings = [e for e in events if e["type"] == "conjunction"]
    assert meetings and all("visible" in e for e in meetings)
    assert any(e["visible"] for e in meetings)
    observer = eph["earth"] + wgs84.latlon(*VIENNA[:2], elevation_m=VIENNA[2])
    for e in meetings:
        if not e["visible"]:
            assert "best" not in e
            continue
        assert e["begin"] <= e["best"] <= e["finish"]
        when = datetime.fromisoformat(e["best"].replace("Z", "+00:00"))
        assert abs(when - datetime.fromisoformat(e["time"].replace("Z", "+00:00"))) <= timedelta(days=1)
        at = observer.at(ts.from_datetime(when))
        a, b = (at.observe(observing.CELESTIAL_BODIES[n]).apparent() for n in e["bodies"])
        assert a.separation_from(b).degrees == pytest.approx(e["best_angle"], abs=0.06)
        assert min(a.altaz()[0].degrees, b.altaz()[0].degrees) >= 4.9
        assert at.observe(eph["sun"]).apparent().altaz()[0].degrees < -5.9


TLE = [
    "ISS (ZARYA)",
    "1 25544U 98067A   26359.70258256  .00006352  00000+0  11918-3 0  9998",
    "2 25544  51.6324  72.1812 0006646 167.1757 192.9402 15.49996160601442",
]


def test_passes_are_lit_and_in_the_dark(monkeypatch):
    monkeypatch.setattr(observing, "_load_tle", lambda number: TLE if number == 25544 else None)
    monkeypatch.setattr(observing, "_pass_cache", observing._Cache(4))
    result = observing.compute_passes(*VIENNA, now=utc(2026, 12, 26, 12))
    assert result["unavailable"] == ["Tiangong", "Hubble"]
    assert result["passes"]
    for p in result["passes"]:
        assert p["name"] == "ISS" and p["rise"] <= p["start"] <= p["top"] <= p["end"]
        assert p["max_altitude"] >= observing.PASS_MIN_ALTITUDE - 1
        assert any(lit for *_, lit in p["track"])
        t = ts.from_datetime(datetime.fromisoformat(p["top"].replace("Z", "+00:00")))
        sun = (eph["earth"] + wgs84.latlon(*VIENNA[:2])).at(t).observe(eph["sun"]).apparent().altaz()[0]
        assert sun.degrees < -5.5


def test_old_orbits_give_no_passes(monkeypatch):
    monkeypatch.setattr(observing, "_load_tle", lambda number: TLE)
    monkeypatch.setattr(observing, "_pass_cache", observing._Cache(4))
    result = observing.compute_passes(*VIENNA, now=utc(2027, 3, 1))
    assert result["passes"] == [] and "ISS" in result["unavailable"]


def test_orbit_survives_a_failed_renewal(monkeypatch, tmp_path):
    monkeypatch.setattr(observing, "DATA_CACHE_DIR", tmp_path)
    monkeypatch.setattr(observing, "_tle_tried", {})
    path = tmp_path / "satellite_25544.tle"
    path.write_text("\n".join(TLE) + "\n", encoding="ascii")
    old = path.stat().st_mtime - 3 * 86400
    import os
    os.utime(path, (old, old))
    calls = []

    def fail(*args, **kwargs):
        calls.append(args)
        raise OSError("no network")

    monkeypatch.setattr(observing.requests, "get", fail)
    assert observing._load_tle(25544) == TLE
    assert observing._load_tle(25544) == TLE
    assert len(calls) == 2  # both sources once, not again at once
    assert observing._load_tle(48274) is None


def test_orbit_comes_from_the_second_source(monkeypatch, tmp_path):
    monkeypatch.setattr(observing, "DATA_CACHE_DIR", tmp_path / "cache")
    monkeypatch.setattr(observing, "_tle_tried", {})
    monkeypatch.setattr(observing, "_from_satnogs", lambda number: ["x", "1 99999", "2 99999"])  # another satellite
    monkeypatch.setattr(observing, "_from_celestrak", lambda number: list(TLE))
    assert observing._load_tle(25544) == TLE
    assert (tmp_path / "cache" / "satellite_25544.tle").exists()


@needs_node
def test_browser_positions_match_skyfield():
    cases = []
    for i in range(24):
        when = utc(2025, 1, 1) + timedelta(days=41 * i, minutes=617 * i)
        cases.append({"ra": (i * 47.3) % 360, "dec": -80 + (i * 37) % 160, "lat": -60 + (i * 29) % 120,
                      "lon": -180 + (i * 71) % 360, "t": int(when.timestamp() * 1000)})
    out = json.loads(run_node(f"""
        const {{ SkyTransform }} = await import('{(JS / "astro.js").as_uri()}');
        console.log(JSON.stringify({json.dumps(cases)}.map((c) => {{
            const sky = new SkyTransform(c.t, c.lat, c.lon);
            const a = sky.toAltAz(c.ra, c.dec);
            return [a, sky.toRaDec(a.altitude, a.azimuth)];
        }})));
    """))
    for c, (there, back) in zip(cases, out):
        t = ts.from_datetime(datetime.fromtimestamp(c["t"] / 1000, timezone.utc))
        star = Star(ra_hours=c["ra"] / 15, dec_degrees=c["dec"])
        alt, az, _ = (eph["earth"] + wgs84.latlon(c["lat"], c["lon"])).at(t).observe(star).apparent().altaz()
        assert there["altitude"] == pytest.approx(alt.degrees, abs=0.03)
        off = (there["azimuth"] - az.degrees + 180) % 360 - 180
        assert abs(off) * math.cos(math.radians(alt.degrees)) < 0.03
        assert back["dec"] == pytest.approx(c["dec"], abs=1e-6)


@needs_node
def test_jupiter_moons_match_horizons():
    """Distances from Jupiter in its radii, from JPL Horizons for 2026-12-27 00:00 UTC."""
    moons = json.loads(run_node(f"""
        const {{ jupiterMoons }} = await import('{(JS / "astro.js").as_uri()}');
        console.log(JSON.stringify(jupiterMoons(Date.UTC(2026, 11, 27))));
    """))
    expected = {"Io": 0.47, "Europa": 9.31, "Ganymed": 11.78, "Kallisto": -14.43}  # west positive
    for m in moons:
        assert math.copysign(math.hypot(m["x"], m["y"]), m["x"]) == pytest.approx(expected[m["name"]], abs=0.1)


@needs_node
@pytest.mark.parametrize("geometry", [
    {"mode": "horizon", "cols": 80, "rows": 40, "fovDeg": 360, "centerAz": 130},
    {"mode": "horizon", "cols": 90, "rows": 40, "fovDeg": 73.5, "centerAz": 350, "centerAlt": 40, "aspect": 2},
    {"mode": "planisphere", "cols": 120, "rows": 50, "rotation": 33, "staticRotation": 180, "aspect": 2, "radius": 40},
])
def test_unproject_is_the_inverse_of_project(geometry):
    worst = json.loads(run_node(f"""
        const {{ SkyGeometry }} = await import('{(JS / "skyGrid.js").as_uri()}');
        const geo = new SkyGeometry({json.dumps(geometry)});
        let worst = 0, n = 0;
        for (let row = 0; row < geo.rows; row += 3) for (let col = 1.5; col < geo.cols - 1; col += 4) {{
            const d = geo.unproject(row, col);
            if (!d || Math.abs(d.altitude) > 88) continue;
            const p = geo.projectExact(d.altitude, d.azimuth);
            worst = Math.max(worst, Math.abs(p.row - row), Math.abs(p.col - col)); n++;
        }}
        console.log(JSON.stringify([worst, n]));
    """))
    assert worst[0] < 1e-6 and worst[1] > 100


@needs_node
def test_compass_direction():
    """Phone upright facing north, tilted up, turned east; alpha counts counter-clockwise."""
    out = json.loads(run_node(f"""
        const {{ lookDirection }} = await import('{(JS / "features" / "compass.js").as_uri()}');
        console.log(JSON.stringify([lookDirection(0, 90, 0), lookDirection(0, 120, 0), lookDirection(270, 90, 0)]));
    """))
    north, up, east = out
    assert abs((north["azimuth"] + 180) % 360 - 180) < 1e-6 and abs(north["altitude"]) < 1e-6
    assert up["altitude"] == pytest.approx(30)
    assert east["azimuth"] == pytest.approx(90)


@needs_node
def test_search_finds_names_designations_and_catalogue_numbers():
    out = json.loads(run_node(f"""
        import fs from 'node:fs';
        const {{ buildIndex, searchIndex }} = await import('{(JS / "features" / "searchDialog.js").as_uri()}');
        const read = (n) => JSON.parse(fs.readFileSync('static/data/' + n, 'utf8'));
        const s = read('stars.json');
        const stars = s.stars.map(([hip, ra, dec, magnitude]) => ({{ hip, ra, dec, magnitude, name: s.names[hip], designation: s.designations[hip] }}));
        const deepsky = read('deepsky.json').map((o) => ({{ ...o, messier: /^M\\d/.test(o.id) }}));
        const index = buildIndex({{ bodies: {{ jupiter: {{ name: 'jupiter' }} }}, figures: read('figures/western.json'), catalog: {{ stars, deepsky }} }});
        const first = (q) => searchIndex(index, q)[0]?.title;
        console.log(JSON.stringify(['jup', 'm31', 'ngc 224', 'plejaden', 'alpha lyr', 'grosser bar', 'polaris', 'zzz'].map((q) => first(q) ?? null)));
    """))
    assert out == ["Jupiter", "M31 · Andromedagalaxie", "M31 · Andromedagalaxie", "M45 · Plejaden", "Vega", "Großer Bär", "Polaris", None]


def test_sky_data_is_complete():
    data = ROOT / "static" / "data"
    stars = json.loads((data / "stars.json").read_text(encoding="utf-8"))
    known = {s[0] for s in stars["stars"]}
    magnitudes = [s[3] for s in stars["stars"]]
    assert magnitudes == sorted(magnitudes) and sum(m <= 6 for m in magnitudes) > 5000
    western = json.loads((data / "figures" / "western.json").read_text(encoding="utf-8"))
    assert len(western) == 88
    assert {hip for c in western for line in c["lines"] for hip in line} <= known
    for culture in json.loads((data / "figures" / "index.json").read_text(encoding="utf-8")):
        assert json.loads((data / "figures" / f"{culture['id']}.json").read_text(encoding="utf-8"))
    messier = {o["id"] for o in json.loads((data / "deepsky.json").read_text(encoding="utf-8"))} & {f"M{i}" for i in range(1, 111)}
    assert len(messier) == 109  # M102 is M101 again
    mw = json.loads((data / "milkyway.json").read_text(encoding="utf-8"))
    assert len(mw["levels"]) == mw["cols"] * mw["rows"]
    share = sum(c != "0" for c in mw["levels"]) / len(mw["levels"])
    assert 0.1 < share < 0.35


def test_pages_load_everything_from_one_version():
    from starlette.testclient import TestClient

    import main

    client = TestClient(main.app)
    page = client.get("/")
    assert page.headers["cache-control"] == "no-cache" and '"/static/' not in page.text
    prefix = f"/assets/{main.ASSET_VERSION}/"
    for path in ("js/app.js", "css/themes.css", "data/figures/norse.json", "manifest.webmanifest"):
        assert client.get(prefix + path).status_code == 200, path
    assert client.get(prefix + "../main.py").status_code == 404
    assert client.get("/api/version").json() == {"version": main.ASSET_VERSION}
    assert client.get("/api/night?lat=100&lon=0").status_code == 422
