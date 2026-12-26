#!/usr/bin/env python3
"""Build static/data/*.json: the catalogues the browser draws the sky from.

The files are committed; run this only to renew them:

    python scripts/build_sky_data.py [--cache DIR]

Stars and Western figures come from data/ (Hipparcos, constellationship.fab);
the rest is downloaded.  Sources and licences: static/data/SOURCES.md.
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import re
import urllib.request
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
OUT = ROOT / "static" / "data"
STAR_MAG = 6.0
DSO_MAG = 10.0
EPOCH = 2027.0  # proper motion is applied up to here
MW_STEP = 2  # degrees per cell of the Milky Way grid

D3 = "https://raw.githubusercontent.com/ofrohn/d3-celestial/master/data/"
NGC = "https://raw.githubusercontent.com/mattiaverga/OpenNGC/master/database_files/"
SKY = "https://raw.githubusercontent.com/Stellarium/stellarium-skycultures/master/"
CSN = "https://www.pas.rochester.edu/~emamajek/WGSN/IAU-CSN.txt"

# Only cultures whose text and lines are CC BY-SA.
CULTURES = {
    "chinese": ("Chinesisch", "Chinese"),
    "indian": ("Indisch (Mondhäuser)", "Indian (lunar mansions)"),
    "japanese_moon_stations": ("Japanisch (Mondstationen)", "Japanese (moon stations)"),
    "norse": ("Nordisch", "Norse"),
    "sami": ("Samisch", "Sami"),
    "romanian": ("Rumänisch", "Romanian"),
    "hawaiian_starlines": ("Hawaiianisch", "Hawaiian"),
    "maori": ("Maori", "Maori"),
    "boorong": ("Boorong (Australien)", "Boorong (Australia)"),
}

DSO_TYPES = {
    "OCl": "open_cluster", "GCl": "globular_cluster", "Cl+N": "cluster_nebula", "G": "galaxy",
    "GPair": "galaxy", "GTrpl": "galaxy", "GGroup": "galaxy", "PN": "planetary_nebula",
    "HII": "nebula", "EmN": "nebula", "Neb": "nebula", "RfN": "nebula", "SNR": "supernova_remnant",
    "**": "double_star", "*Ass": "star_cloud", "Other": "star_cloud",
}
# German names where a common one exists; otherwise the English name stays.
DSO_DE = {
    "M1": "Krebsnebel", "M6": "Schmetterlingshaufen", "M8": "Lagunennebel", "M11": "Wildentenhaufen",
    "M13": "Herkuleshaufen", "M16": "Adlernebel", "M17": "Omeganebel", "M20": "Trifidnebel",
    "M24": "Sagittariuswolke", "M27": "Hantelnebel", "M31": "Andromedagalaxie", "M33": "Dreiecksgalaxie",
    "M42": "Orionnebel", "M43": "De Mairans Nebel", "M44": "Praesepe (Krippe)", "M45": "Plejaden",
    "M51": "Whirlpool-Galaxie", "M57": "Ringnebel", "M63": "Sonnenblumengalaxie", "M64": "Schwarzaugengalaxie",
    "M76": "Kleiner Hantelnebel", "M81": "Bodes Galaxie", "M82": "Zigarrengalaxie", "M83": "Südliche Feuerradgalaxie",
    "M97": "Eulennebel", "M101": "Feuerradgalaxie", "M104": "Sombrerogalaxie",
    "NGC869": "h Persei (Doppelhaufen)", "NGC884": "χ Persei (Doppelhaufen)", "NGC7000": "Nordamerikanebel",
    "NGC2237": "Rosettennebel", "NGC5139": "Omega Centauri", "NGC104": "47 Tucanae", "NGC3372": "Carinanebel",
    "NGC253": "Sculptor-Galaxie", "NGC6543": "Katzenaugennebel", "NGC7293": "Helixnebel", "NGC2392": "Eskimonebel",
    "NGC6960": "Cirrusnebel (West)", "NGC6992": "Cirrusnebel (Ost)", "NGC2070": "Tarantelnebel",
    "NGC7009": "Saturnnebel", "NGC457": "Eulenhaufen", "NGC4565": "Nadelgalaxie",
    "M7": "Ptolemäus-Haufen",
    "M87": "Virgo A",
    "M99": "Coma-Feuerradgalaxie",
    "ESO56-115": "Große Magellansche Wolke",
    "NGC292": "Kleine Magellansche Wolke",
    "IC2391": "Omikron-Velorum-Haufen",
    "NGC1980": "Unteres Schwert",
    "NGC1981": "Oberes Schwert",
    "NGC3532": "Wunschbrunnen-Haufen",
    "NGC2264": "Weihnachtsbaum-Haufen",
    "IC2944": "Lambda-Centauri-Nebel",
    "NGC1499": "Kaliforniennebel",
    "IC4604": "Rho-Ophiuchi-Nebel",
    "NGC3766": "Perlenhaufen",
    "NGC6087": "S-Normae-Haufen",
    "IC4703": "Adlernebel",
    "NGC2238": "Rosettennebel",
    "NGC2301": "Großer-Vogel-Haufen",
    "NGC4609": "Kohlensack-Haufen",
    "NGC6995": "Cirrusnebel (Ost)",
    "IC5146": "Kokonnebel",
    "NGC2360": "Carolines Haufen",
    "NGC7023": "Irisnebel",
    "NGC6819": "Fuchskopfhaufen",
    "NGC6888": "Sichelnebel",
    "ESO356-004": "Fornax-Zwerggalaxie",
    "NGC3242": "Jupiters Geist",
    "IC5070": "Pelikannebel",
    "NGC3918": "Blauer Planetarischer Nebel",
    "NGC7662": "Blauer Schneeball",
    "ESO351-030": "Sculptor-Zwerggalaxie",
    "NGC3115": "Spindelgalaxie",
    "NGC6946": "Feuerwerksgalaxie",
    "NGC3132": "Südlicher Ringnebel",
    "NGC4631": "Walgalaxie",
    "NGC6818": "Kleiner Edelstein",
    "NGC6826": "Blinkender Planetarischer Nebel",
    "NGC6302": "Käfernebel",
    "NGC4490": "Kokongalaxie",
    "IC405": "Flammensternnebel",
    "NGC1555": "Hinds Nebel",
    "PGC88608": "Sextans-Zwerggalaxie",
    "IC443": "Quallennebel",
    "IC349": "Barnards Merope-Nebel",
    "IC2602": "Südliche Plejaden",
    "NGC1432": "Maia-Nebel",
    "NGC1435": "Merope-Nebel",
    "NGC1909": "Hexenkopfnebel",
    "NGC2024": "Flammennebel",
    "NGC2174": "Affenkopfnebel",
    "NGC2736": "Bleistiftnebel",
    "NGC6188": "Randnebel im Altar",
    "C9": "Höhlennebel",
    "C41": "Hyaden",
    "Mel111": "Coma-Sternhaufen",
}
DSO_EN = {"M24": "Sagittarius Star Cloud", "M44": "Beehive Cluster", "M45": "Pleiades", "M7": "Ptolemy Cluster",
          "M101": "Pinwheel Galaxy",
          "IC2391": "Omicron Velorum Cluster",
          "IC2944": "Lambda Centauri Nebula",
          "IC4604": "Rho Ophiuchi Nebula",
          "NGC6087": "S Normae Cluster",
          "IC443": "Jellyfish Nebula",
          "IC2602": "Southern Pleiades",
          "NGC1909": "Witch Head Nebula",
          "M87": "Virgo A",
}


WESTERN_FIX = {"Phoenix": "Phönix"}


class Source:
    def __init__(self, cache: Path | None):
        self.cache = cache

    def text(self, url: str) -> str:
        path = self.cache / re.sub(r"\W+", "_", url) if self.cache else None
        if path and path.exists():
            return path.read_text(encoding="utf-8")
        with urllib.request.urlopen(url, timeout=60) as resp:
            text = resp.read().decode("utf-8")
        if path:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
        return text


def dump(name: str, value) -> None:
    path = OUT / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"{path.relative_to(ROOT)}: {path.stat().st_size / 1024:.0f} KB")


def hipparcos() -> dict[int, tuple[float, float, float]]:
    """HIP number -> (RA, Dec, magnitude), J2000 axes, positions of EPOCH."""
    stars = {}
    years = EPOCH - 1991.25
    with open(DATA / "hip_main.dat", encoding="latin-1") as f:
        for line in f:
            c = line.split("|")
            try:
                hip, mag, ra, dec = int(c[1]), float(c[5]), float(c[8]), float(c[9])
            except ValueError:
                continue
            pm_ra, pm_dec = (float(v) if v.strip() else 0.0 for v in (c[12], c[13]))
            dec2 = dec + pm_dec * years / 3.6e6
            ra2 = ra + pm_ra * years / 3.6e6 / max(0.01, math.cos(math.radians(dec)))
            stars[hip] = (round(ra2 % 360, 4), round(dec2, 4), mag)
    return stars


def star_names(src: Source) -> tuple[dict[int, str], dict[int, str]]:
    """Proper names (IAU) and designations ("α Lyr") by HIP number."""
    names = {}
    for line in src.text(CSN).splitlines():
        if line[:1] in "#$" or not line.strip():
            continue
        name = line[18:36].strip()
        hip = re.search(r"\s(-?\d+\.\d+)\s+\w\s+(\d+)\s+(?:\d+|_)\s+\d+\.\d+", line)
        if name and hip:
            names.setdefault(int(hip.group(2)), name)
    designations = {}
    for hip, entry in json.loads(src.text(D3 + "starnames.json")).items():
        greek = entry.get("bayer") or entry.get("flam")
        if greek and entry.get("c"):
            designations[int(hip)] = f"{greek} {entry['c']}"
    return names, designations


def split_lines(polylines) -> list[list[int]]:
    """Polylines of HIP numbers as unique segments."""
    seen, out = set(), []
    for line in polylines:
        for a, b in zip(line, line[1:]):
            key = (min(a, b), max(a, b))
            if a != b and key not in seen:
                seen.add(key)
                out.append([a, b])
    return out


def western(src: Source) -> list[dict]:
    props = {}
    for f in json.loads(src.text(D3 + "constellations.json"))["features"]:
        props.setdefault(f["id"], f["properties"])
    figures = []
    for line in (DATA / "constellationship.fab").read_text(encoding="utf-8").splitlines():
        parts = line.split()
        if len(parts) < 4 or line.startswith("#"):
            continue
        ids = [int(v) for v in parts[2:]]
        p = props[parts[0]]
        figures.append({
            "id": parts[0], **{k: p[k].replace("\u2005", " ") for k in ("la", "en")}, "de": WESTERN_FIX.get(p["de"], p["de"].replace("\u2005", " ")), "rank": int(p["rank"]),
            "lines": split_lines([ids[i:i + 2] for i in range(0, len(ids), 2)]),
        })
    return sorted(figures, key=lambda c: c["id"])


def po_table(text: str) -> dict[str, str]:
    table = {}
    for block in text.split("\n\n"):
        parts = re.search(r'^msgid ((?:".*"\n?)+)msgstr ((?:".*"\n?)+)', block + "\n", re.M)
        if not parts:
            continue
        key, value = ("".join(json.loads(s) for s in re.findall(r'^".*"$', p.strip(), re.M)) for p in parts.groups())
        if value:
            table[key] = value
    return table


def culture(src: Source, name: str) -> list[dict]:
    raw = json.loads(src.text(f"{SKY}{name}/index.json"))
    german = po_table(src.text(f"{SKY}{name}/po/de.po"))
    figures = []
    for c in raw["constellations"]:
        lines = [[v for v in line if isinstance(v, int)] for line in c.get("lines", [])]
        segments = split_lines(lines)
        stars = sorted({v for line in lines for v in line})
        if not stars:
            continue
        n = c.get("common_name", {})
        en = n.get("english") or n.get("pronounce") or n.get("native") or c["id"]
        native = n.get("native") or n.get("pronounce") or ""
        entry = {"id": c["id"].split()[-1], "la": native, "de": german.get(en, en), "en": en, "rank": 1, "lines": segments}
        if not segments:
            entry["stars"] = stars
        figures.append(entry)
    return figures


def sexagesimal(text: str) -> float:
    sign = -1 if text.startswith("-") else 1
    d, m, s = (float(v) for v in text.lstrip("+-").split(":"))
    return sign * (d + m / 60 + s / 3600)


def deep_sky(src: Source) -> list[dict]:
    rows = [r for f in ("NGC.csv", "addendum.csv") for r in csv.DictReader(src.text(NGC + f).splitlines(), delimiter=";")]
    out, seen = [], set()
    for r in rows:
        kind = DSO_TYPES.get(r["Type"])
        if not r["RA"] or r["Type"] in ("Dup", "NonEx"):
            continue
        messier = f"M{int(r['M'])}" if r["M"] else None
        mag = next((float(r[k]) for k in ("V-Mag", "B-Mag") if r[k]), None)
        size = float(r["MajAx"]) if r["MajAx"] else None
        common = r["Common names"].split(",")[0].strip()
        if not messier and not (kind and ((mag is not None and mag <= DSO_MAG) or (common and size and size >= 20))):
            continue
        if not messier and kind in ("double_star", "star_cloud"):
            continue
        cat = re.sub(r"^([A-Za-z]+)0*(\d+)", r"\1\2", r["Name"])
        ident = messier or cat
        if ident in seen:
            continue
        seen.add(ident)
        entry = {
            "id": ident, "ra": round(sexagesimal(r["RA"]) * 15, 4), "dec": round(sexagesimal(r["Dec"]), 4),
            "type": kind or "star_cloud", "con": re.sub(r"^Se[12]$", "Ser", r["Const"]),
        }
        if mag is not None:
            entry["mag"] = round(mag, 1)
        if size:
            entry["size"] = round(size, 1)
        if messier and not cat.startswith("M0") and cat != messier:
            entry["cat"] = cat
        en = DSO_EN.get(ident) or common
        de = DSO_DE.get(ident) or en
        if en or de:
            entry["en"], entry["de"] = en or de, de
        out.append(entry)
    order = {e["id"]: e for e in out}
    missing = [i for i in range(1, 111) if f"M{i}" not in order and i != 102]
    if missing:
        raise SystemExit(f"Messier objects missing: {missing}")
    return sorted(out, key=lambda e: (e["id"][0] != "M" or not e["id"][1:].isdigit(), e.get("mag", 99)))


def milky_way(src: Source) -> dict:
    """Brightness 0..5 per cell (rows from Dec +90 down, columns from RA 0 up)."""
    cols, rows = 360 // MW_STEP, 180 // MW_STEP
    ra = (np.arange(cols) + 0.5) * MW_STEP
    dec = 90 - (np.arange(rows) + 0.5) * MW_STEP
    gx, gy = np.meshgrid(ra, dec)
    level = np.zeros(gx.shape, dtype=int)
    for f in json.loads(src.text(D3 + "mw.json"))["features"]:
        inside = np.zeros(gx.shape, dtype=bool)
        for polygon in f["geometry"]["coordinates"]:
            for ring in polygon:
                pts = np.array(ring, dtype=float)
                # Unwrap the longitudes, then test the cell in every turn.
                x = np.degrees(np.unwrap(np.radians(pts[:, 0])))
                y = pts[:, 1]
                if abs(x[-1] - x[0]) > 180:
                    # Goes once around.  Both edges of the band close over the
                    # same pole, so the area beyond the band cancels out.
                    pole = 90.0
                    x = np.concatenate([x, [x[-1], x[0]]])
                    y = np.concatenate([y, [pole, pole]])
                for turn in (-720, -360, 0, 360, 720):
                    px = gx + turn
                    if px.max() < x.min() or px.min() > x.max():
                        continue
                    hit = np.zeros(gx.shape, dtype=bool)
                    x2, y2 = np.roll(x, -1), np.roll(y, -1)
                    for x1i, y1i, x2i, y2i in zip(x, y, x2, y2):
                        if y1i == y2i:
                            continue
                        cross = ((y1i > gy) != (y2i > gy)) & (px < (x2i - x1i) * (gy - y1i) / (y2i - y1i) + x1i)
                        hit ^= cross
                    inside ^= hit
        level[inside] = np.maximum(level[inside], int(f["id"][2:]))
    return {"step": MW_STEP, "cols": cols, "rows": rows, "levels": "".join(str(v) for v in level.ravel())}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, help="keep downloads here")
    src = Source(parser.parse_args().cache)

    hip = hipparcos()
    figures = western(src)
    cultures = {name: culture(src, name) for name in CULTURES}
    used = {v for c in [figures, *cultures.values()] for f in c for v in [*sum(f["lines"], []), *f.get("stars", [])]}
    names, designations = star_names(src)
    keep = sorted((h for h, s in hip.items() if s[2] <= STAR_MAG or h in used or (h in names and s[2] <= 8)), key=lambda h: hip[h][2])
    dump("stars.json", {
        "epoch": EPOCH,
        # [HIP, RA, Dec, magnitude], brightest first
        "stars": [[h, *hip[h]] for h in keep],
        "names": {str(h): names[h] for h in keep if h in names},
        "designations": {str(h): designations[h] for h in keep if h in designations},
    })
    dump("figures/western.json", figures)
    for name, value in cultures.items():
        dump(f"figures/{name}.json", value)
    dump("figures/index.json", [{"id": "western", "de": "Westlich (IAU)", "en": "Western (IAU)"}]
         + [{"id": k, "de": de, "en": en} for k, (de, en) in CULTURES.items()])
    dump("deepsky.json", deep_sky(src))
    dump("milkyway.json", milky_way(src))


if __name__ == "__main__":
    main()
