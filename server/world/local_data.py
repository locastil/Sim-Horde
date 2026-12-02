"""
Happiness and living conditions as close to the ground as the world's open data goes: towns, cities, council
areas and neighbourhoods, for running the world town by town at the finest level of detail.

Downloads (no keys needed) and writes world/local.json (plus world/local_cache/ for the big raw files):

  Conditions, worldwide (every town of 5,000+, about 49,000 of them, from the site's own town list):
  * GDP per person (PPP) for each town's ~9 km cell, downscaled to 43,501 districts: Kummu, Kosonen & Masoumzadeh
    Sayyar (2025), "Downscaled gridded global dataset for GDP per capita PPP over 1990-2022", Scientific Data 12:178,
    https://doi.org/10.5281/zenodo.10976733 (CC BY 4.0). Latest year in the file.
  * Relative wealth of each 2.4 km neighbourhood, for about 100 low- and middle-income countries: Meta Data for Good
    and UC Berkeley, Relative Wealth Index (Chi et al. 2022, PNAS 119(3) e2113658119),
    https://data.humdata.org/dataset/relative-wealth-index (CC BY-NC 4.0). Each town gets the average of the
    neighbourhoods within about 5 km; the neighbourhoods themselves are kept in world/local_cache/rwi_cells.npz.

  Happiness as people themselves report it, where it is measured this finely (kept apart as "measured": a
  yardstick and a starting point, never a check the running world is pulled back to):
  * United Kingdom, every local authority: life satisfaction, happiness, worthwhile and anxiety (0-10), Office for
    National Statistics, Annual Population Survey, https://www.ons.gov.uk/datasets/wellbeing-local-authority
    (Open Government Licence).
  * 83 European cities: share satisfied with living in their city, Eurostat urb_percep (Perception Survey on the
    Quality of Life in European Cities), https://ec.europa.eu/eurostat/web/cities (CC BY 4.0).
  * United States, every census tract (~84,000 neighbourhoods): frequent mental distress, depression, loneliness
    and lack of social and emotional support (% of adults), CDC PLACES (model-based, BRFSS), public domain,
    https://data.cdc.gov/d/yjkw-uj5s; tract centres from the Census Bureau's Gazetteer files.

Nothing here identifies a person, and no race or ethnicity is collected. Each source is fetched on its own; one that
fails is reported and skipped, the rest still get written.

Run on the coordinator PC (needs internet):  python world/local_data.py      (or update_local.bat)
Needs numpy; the GDP grid also needs rasterio (update_local.bat installs it if missing).
"""
import csv
import io
import json
import math
import os
import re
import sys
import time
import urllib.parse
import urllib.request
import zipfile

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "local.json")
CACHE = os.path.join(HERE, "local_cache")
WEB_GEO = os.path.join(os.path.dirname(HERE), "web", "geo")
UA = {"User-Agent": "SimHorde/1.0 (local data; https://sim-horde.org)"}

TOWNS_URL = "https://sim-horde.org/geo/towns.json"
ZENODO_GDP = "https://zenodo.org/api/records/10976734/versions/latest"
HDX_RWI = "https://data.humdata.org/api/3/action/package_show?id=relative-wealth-index"
ONS_LA = "https://api.beta.ons.gov.uk/v1/datasets/wellbeing-local-authority"
EUROSTAT = "https://ec.europa.eu/eurostat/api/dissemination"
PLACES_TRACT = "https://data.cdc.gov/api/views/yjkw-uj5s/rows.csv?accessType=DOWNLOAD"
GAZ_TRACTS = "https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2020_Gazetteer/2020_Gaz_tracts_national.zip"


# ------------------------------------------------------------------ helpers
def get(url, timeout=300):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout) as r:
        return r.read()


def cached(name, url, max_age_days=60):
    """A raw download kept in world/local_cache/, fetched again only when older than max_age_days."""
    os.makedirs(CACHE, exist_ok=True)
    p = os.path.join(CACHE, name)
    if os.path.exists(p) and time.time() - os.path.getmtime(p) < max_age_days * 86400:
        return p
    print(f"    downloading {name} ...", flush=True)
    tmp = p + ".part"
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=600) as r, open(tmp, "wb") as f:
        while True:
            b = r.read(1 << 20)
            if not b:
                break
            f.write(b)
    os.replace(tmp, p)
    return p


def num(v):
    try:
        x = float(v)
        return x if math.isfinite(x) else None
    except (TypeError, ValueError):
        return None


def norm(s):
    s = s.lower()
    for a, b in (("ä", "a"), ("ö", "o"), ("ü", "u"), ("é", "e"), ("è", "e"), ("á", "a"), ("í", "i"), ("ó", "o"), ("ú", "u"),
                 ("ñ", "n"), ("ç", "c"), ("ş", "s"), ("ł", "l"), ("ø", "o"), ("å", "a"), ("ß", "ss"), ("ã", "a"), ("õ", "o")):
        s = s.replace(a, b)
    s = re.sub(r"\(.*?\)", " ", s)
    s = re.sub(r"\b(city of|city|county of|greater|metropolitan|municipality|borough of|royal borough of)\b", " ", s)
    return " ".join(re.sub(r"[^a-z ]", " ", s).split())


# ------------------------------------------------------------------ towns and their countries
def load_towns():
    p = os.path.join(WEB_GEO, "towns.json")
    d = json.load(open(p, encoding="utf-8")) if os.path.exists(p) else json.loads(get(TOWNS_URL))
    return [dict(name=t[0], lat=t[1], lon=t[2], pop=t[3]) for t in d["towns"]]


def country_finder():
    """Which country a point is in, from the site's country outlines (outlines across the 180° line unwrapped)."""
    d = json.load(open(os.path.join(WEB_GEO, "countries_low.json"), encoding="utf-8"))
    q = d["q"]
    try:
        iso = json.load(open(os.path.join(HERE, "base_nations.json"), encoding="utf-8"))
    except (OSError, ValueError):
        iso = {}
    num2iso = {str(n["num"]).zfill(3): n["iso3"] for n in (iso.get("nations") or []) if n.get("num") and n.get("iso3")}
    polys = []
    for name, rings in d["f"]:
        for flat in rings:
            x = y = 0
            pts = []
            for i in range(0, len(flat), 2):
                x += flat[i]; y += flat[i + 1]; pts.append((x / q, y / q))
            if len(pts) < 3:
                continue
            xs = np.array([p[0] for p in pts]); ys = np.array([p[1] for p in pts])
            if np.any(np.abs(np.diff(xs)) > 180):
                xs = np.degrees(np.unwrap(np.radians(xs)))
                if abs(xs[-1] - xs[0]) > 180:
                    xs = np.array([p[0] for p in pts])
            polys.append((name, xs, ys, xs.min(), xs.max(), ys.min(), ys.max()))

    def inside(x, y, xs, ys):
        xj, yj = np.roll(xs, 1), np.roll(ys, 1)
        m = (ys > y) != (yj > y)
        with np.errstate(divide="ignore", invalid="ignore"):
            cx = (xj - xs) * (y - ys) / (yj - ys) + xs
        return bool(np.count_nonzero(m & (x < cx)) % 2)

    def find(lon, lat):
        for name, xs, ys, a, b, c, e in polys:
            if lat < c or lat > e:
                continue
            for xx in (lon, lon + 360, lon - 360):
                if a <= xx <= b and inside(xx, lat, xs, ys):
                    return num2iso.get(name, name)
        return None
    return find


# ------------------------------------------------------------------ conditions
def gdp_grid(towns):
    """GDP per person (PPP, 2017 $) at each town, from the downscaled district grid (latest year)."""
    meta = json.loads(get(ZENODO_GDP))
    rid = meta.get("id") or meta.get("recid")
    fl = meta.get("files") or []
    if isinstance(fl, dict):                                    # newer Zenodo: {"entries": {name: {...}}}
        fl = list((fl.get("entries") or {}).values())
    files = {}
    for f in fl:
        k = f.get("key") or f.get("filename")
        if k:                                                   # the plain download address works for every layout
            files[k] = f"https://zenodo.org/records/{rid}/files/{urllib.parse.quote(k)}?download=1"
    if not files:
        raise RuntimeError(f"the Zenodo record lists no files (keys: {', '.join(meta)})")
    # the district grid at full detail (named rast_adm2_gdp_pc_... in the first version, rast_adm2_gdp_perCapita_... since)
    pick = [k for k in files if k.endswith(".tif") and "adm2" in k and re.search(r"gdp_?(pc|percapita)", k, re.I)
            and not re.search(r"30arcmin|_cv_|_sd_", k, re.I)]
    key = min(pick, key=len) if pick else None
    if not key:
        raise RuntimeError("no district GDP-per-person grid in the Zenodo record; files: " + ", ".join(files))
    path = cached(key, files[key])
    import rasterio
    with rasterio.open(path) as src:
        band = src.count                                      # bands run 1990..2022: the last is the latest year
        year = 1990 + band - 1
        vals = [v[0] for v in src.sample([(t["lon"], t["lat"]) for t in towns], indexes=band)]
        nod = src.nodata
    n = 0
    for t, v in zip(towns, vals):
        v = float(v)
        if math.isfinite(v) and v > 0 and (nod is None or v != nod):
            t["gdp_pc"] = round(v); n += 1
    print(f"  GDP per person: {n} of {len(towns)} towns ({key}, year {year})", flush=True)
    return dict(name="GDP per person (PPP, 2017 international $), downscaled to districts", year=year,
                cite="Kummu, Kosonen & Masoumzadeh Sayyar (2025), Scientific Data 12:178; doi:10.5281/zenodo.10976733 (CC BY 4.0)")


def rwi(towns):
    """Meta's Relative Wealth Index: every 2.4 km neighbourhood in ~100 countries; each town the average within ~5 km."""
    pkg = json.loads(get(HDX_RWI))["result"]
    lat_all, lon_all, v_all = [], [], []
    seen = 0
    for res in pkg.get("resources", []):
        url, name = res.get("url") or "", (res.get("name") or "").lower()
        if not url:
            continue
        fname = re.sub(r"[^A-Za-z0-9_.-]", "_", os.path.basename(urllib.parse.urlparse(url).path)) or (name + ".bin")
        try:
            p = cached("rwi_" + fname, url, max_age_days=365)
        except Exception as e:
            print(f"    skipped {name}: {e}", flush=True)
            continue
        blobs = []
        if zipfile.is_zipfile(p):
            z = zipfile.ZipFile(p)
            blobs = [z.read(n) for n in z.namelist() if n.lower().endswith(".csv")]
        elif p.lower().endswith(".csv"):
            blobs = [open(p, "rb").read()]
        for b in blobs:
            rows = csv.DictReader(io.StringIO(b.decode("utf-8-sig", "replace")))
            for r in rows:
                la, lo, v = num(r.get("latitude")), num(r.get("longitude")), num(r.get("rwi"))
                if la is not None and lo is not None and v is not None:
                    lat_all.append(la); lon_all.append(lo); v_all.append(v)
            seen += 1
    if not v_all:
        raise RuntimeError("no Relative Wealth Index cells found")
    lat_a, lon_a, v_a = np.array(lat_all, np.float32), np.array(lon_all, np.float32), np.array(v_all, np.float32)
    os.makedirs(CACHE, exist_ok=True)
    np.savez_compressed(os.path.join(CACHE, "rwi_cells.npz"), lat=lat_a, lon=lon_a, rwi=v_a)
    # bucket the neighbourhoods by 0.05° and average around each town (about 5 km)
    S = 20
    keys = (np.floor(lat_a * S).astype(np.int64) + 90 * S) * (360 * S) + (np.floor(lon_a * S).astype(np.int64) + 180 * S)
    order = np.argsort(keys); keys, v_s = keys[order], v_a[order]
    uk, start = np.unique(keys, return_index=True)
    sums = np.add.reduceat(v_s, start); cnt = np.diff(np.append(start, len(v_s)))
    cell = dict(zip(uk.tolist(), zip(sums.tolist(), cnt.tolist())))
    n = 0
    for t in towns:
        r0, c0 = int(math.floor(t["lat"] * S)) + 90 * S, int(math.floor(t["lon"] * S)) + 180 * S
        s = k = 0
        for dr in (-1, 0, 1):
            for dc in (-1, 0, 1):
                hit = cell.get((r0 + dr) * (360 * S) + (c0 + dc))
                if hit:
                    s += hit[0]; k += hit[1]
        if k:
            t["rwi"] = round(s / k, 3); n += 1
    print(f"  Relative Wealth Index: {len(v_a):,} neighbourhoods from {seen} files; {n} towns", flush=True)
    return dict(name="Relative Wealth Index (within-country, about -2 poorest to +2 richest), 2.4 km neighbourhoods",
                cells=int(len(v_a)), cite="Meta Data for Good / UC Berkeley, Chi et al. (2022) PNAS 119(3) e2113658119; HDX (CC BY-NC 4.0)")


# ------------------------------------------------------------------ measured happiness
def town_index(towns, iso):
    ix = {}
    for i, t in enumerate(towns):
        if t.get("iso3") == iso:
            ix.setdefault(norm(t["name"]), i)
    return ix


def uk_local(towns):
    d = json.loads(get(ONS_LA))
    v = json.loads(get(d["links"]["latest_version"]["href"]))
    url = v["downloads"]["csv"]["href"]
    rows = list(csv.DictReader(io.StringIO(get(url).decode("utf-8-sig", "replace"))))
    k = {c.lower(): c for c in rows[0]}
    col = lambda *ns: next((k[c] for c in k for n in ns if n in c), None)
    c_val, c_time, c_code, c_name = col("v4_"), col("time"), col("administrative-geography", "geography"), col("geography")
    c_meas, c_est = col("measureofwellbeing", "measure-of-wellbeing", "wellbeing"), col("estimate")
    # names: the column right after the geography code column
    cols = list(rows[0])
    names = cols[cols.index(c_code) + 1] if c_code in cols and cols.index(c_code) + 1 < len(cols) else c_name
    latest = max(r[c_time] for r in rows)
    out = {}
    for r in rows:
        if r[c_time] != latest or (c_est and "average" not in r[c_est].lower() and "mean" not in r[c_est].lower()):
            continue
        m = r[c_meas].lower().replace(" ", "_")
        o = out.setdefault(r[c_code], dict(code=r[c_code], name=r[names]))
        o[m] = num(r[c_val])
    ix, n = town_index(towns, "GBR"), 0
    for o in out.values():
        i = ix.get(norm(o["name"]))
        if i is not None:
            o["lat"], o["lon"] = towns[i]["lat"], towns[i]["lon"]; n += 1
            towns[i].setdefault("measured", {}).update({f"uk_{m}": v for m, v in o.items() if m not in ("code", "name", "lat", "lon")})
    print(f"  UK local authorities: {len(out)} ({latest}); {n} placed at a town of the same name", flush=True)
    return list(out.values()), dict(period=latest, cite="Office for National Statistics, Personal well-being estimates by local authority (OGL v3)")


def eu_cities(towns, find):
    data = get(f"{EUROSTAT}/sdmx/2.1/data/urb_percep?format=SDMX-CSV&compressed=false").decode("utf-8-sig", "replace")
    rows = list(csv.DictReader(io.StringIO(data)))
    labels = {}
    for cl in ("INDIC_UR", "CITIES"):
        try:
            x = get(f"{EUROSTAT}/sdmx/2.1/codelist/ESTAT/{cl}?format=TSV&lang=en").decode("utf-8-sig", "replace")
            for line in x.splitlines():
                p = line.split("\t")
                if len(p) >= 2:
                    labels[p[0].strip()] = p[1].strip()
        except Exception:
            pass
    want = [c for c, l in labels.items() if re.search(r"satisfied to live in", l, re.I) and re.search(r"very satisfied|rather satisfied", l, re.I)]
    if not want:                                                # fall back to the indicator codes this survey has used
        want = ["PS3290V", "PS3291V"]
    best = {}
    for r in rows:
        if r.get("indic_ur") not in want or num(r.get("OBS_VALUE")) is None:
            continue
        city, y = r.get("cities"), int(str(r.get("TIME_PERIOD", "0"))[:4] or 0)
        b = best.setdefault(city, {})
        b.setdefault(y, 0.0)
        b[y] += num(r["OBS_VALUE"])
    out, n = [], 0
    by_name = {}
    for i, t in enumerate(towns):
        by_name.setdefault(norm(t["name"]), []).append(i)
    for city, years in best.items():
        y = max(years)
        o = dict(code=city, name=labels.get(city, city), year=y, satisfied_pct=round(years[y], 1))
        cand = by_name.get(norm(o["name"]), [])
        if cand:
            i = max(cand, key=lambda j: towns[j]["pop"])
            o["lat"], o["lon"] = towns[i]["lat"], towns[i]["lon"]; n += 1
            towns[i].setdefault("measured", {})["eu_city_satisfied_pct"] = o["satisfied_pct"]
        out.append(o)
    print(f"  European cities: {len(out)} with satisfaction; {n} placed", flush=True)
    return out, dict(cite="Eurostat urb_percep, Perception Survey on the Quality of Life in European Cities (CC BY 4.0)")


def us_tracts():
    gz = cached("gaz_tracts.zip", GAZ_TRACTS, max_age_days=365)
    z = zipfile.ZipFile(gz)
    txt = z.read([n for n in z.namelist() if n.endswith(".txt")][0]).decode("utf-8", "replace")
    cen = {}
    lines = txt.splitlines()
    hdr = [h.strip() for h in lines[0].split("\t")]
    gi, la, lo = hdr.index("GEOID"), hdr.index("INTPTLAT"), hdr.index("INTPTLONG")
    for line in lines[1:]:
        p = line.split("\t")
        if len(p) > lo:
            cen[p[gi].strip()] = (num(p[la]), num(p[lo]))
    p = cached("places_tracts.csv", PLACES_TRACT, max_age_days=120)
    rd = csv.DictReader(open(p, encoding="utf-8-sig", newline=""))
    k = {c.lower(): c for c in rd.fieldnames}
    want = {"mhlth": "frequent_mental_distress", "depression": "depression", "loneliness": "loneliness",
            "isolation": "loneliness", "emotionspt": "lack_emotional_support", "foodinsecu": "food_insecurity",
            "housinsecu": "housing_insecurity", "lacktrpt": "lack_transport", "shututility": "utility_shutoff_threat"}
    cols = {}
    for c in rd.fieldnames:
        cl = c.lower()
        for key, nm in want.items():
            if cl.startswith(key) and "crudeprev" in cl and "95ci" not in cl:
                cols[nm] = c
    c_id, c_pop = k.get("tractfips") or k.get("locationname"), k.get("totalpopulation") or k.get("totalpop18plus")
    out = []
    for r in rd:
        g = (r.get(c_id) or "").strip().zfill(11)
        if g not in cen:
            continue
        o = [g, round(cen[g][0], 4), round(cen[g][1], 4), int(num(r.get(c_pop)) or 0)]
        o += [num(r.get(cols[nm])) if nm in cols else None for nm in FIELDS_US]
        out.append(o)
    print(f"  US census tracts: {len(out):,} neighbourhoods; measures: {', '.join(cols)}", flush=True)
    return out, dict(fields=["tract", "lat", "lon", "pop"] + FIELDS_US,
                     cite="CDC PLACES, census tract data (GIS friendly), model-based from BRFSS (public domain); Census Bureau Gazetteer")


FIELDS_US = ["frequent_mental_distress", "depression", "loneliness", "lack_emotional_support", "food_insecurity",
             "housing_insecurity", "lack_transport", "utility_shutoff_threat"]


# ------------------------------------------------------------------ main
def gdp_only():
    """Only the GDP grid again, into the local.json already there (python world/local_data.py gdp)."""
    d = json.load(open(OUT, encoding="utf-8"))
    towns = [dict(name=t[0], lat=t[1], lon=t[2]) for t in d["towns"]]
    d["sources"]["gdp_pc"] = gdp_grid(towns)
    for row, t in zip(d["towns"], towns):
        row[5] = t.get("gdp_pc")
    tmp = OUT + ".part"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, OUT)
    print(f"Updated {OUT}", flush=True)


def main():
    t0 = time.time()
    print("Local data: towns, cities and neighbourhoods", flush=True)
    towns = load_towns()
    find = country_finder()
    for t in towns:
        t["iso3"] = find(t["lon"], t["lat"])
    print(f"  {len(towns):,} towns; {sum(1 for t in towns if t['iso3'])} placed in a country", flush=True)
    sources, extra = {}, {}
    for key, fn in (("gdp_pc", lambda: gdp_grid(towns)), ("rwi", lambda: rwi(towns))):
        try:
            sources[key] = fn()
        except Exception as e:
            print(f"  {key}: skipped ({type(e).__name__}: {e})", flush=True)
    for key, fn in (("uk_local_authorities", lambda: uk_local(towns)), ("eu_cities", lambda: eu_cities(towns, find)),
                    ("us_tracts", us_tracts)):
        try:
            extra[key], sources[key] = fn()
        except Exception as e:
            print(f"  {key}: skipped ({type(e).__name__}: {e})", flush=True)
    out = dict(fetched=time.strftime("%Y-%m-%d"), sources=sources,
               town_fields=["name", "lat", "lon", "pop", "iso3", "gdp_pc", "rwi", "measured"],
               towns=[[t["name"], t["lat"], t["lon"], t["pop"], t.get("iso3"), t.get("gdp_pc"), t.get("rwi"), t.get("measured")]
                      for t in towns], **extra)
    tmp = OUT + ".part"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, OUT)
    print(f"Wrote {OUT} ({os.path.getsize(OUT) / 1e6:.1f} MB) in {time.time() - t0:.0f} s", flush=True)


if __name__ == "__main__":
    gdp_only() if sys.argv[1:] == ["gdp"] else main()
