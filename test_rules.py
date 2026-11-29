"""Rules every happiness test uses, besides the overall fit (Model lab, Nov 2026).

No region gets clearly worse: a change can raise the overall fit while pushing one part of the world further from
its surveys (working hours did, for Latin America). So each world region's average gap from its surveys is
measured, after matching the simulation's spread to the surveys' each year, and a change fails if any region's gap
widens by more than REGION_SLACK points (on the 0-10 scale).
"""
import json, math, os

HERE = os.path.dirname(os.path.abspath(__file__))
REGION_SLACK = 0.15
MIN_COUNTRIES = 5


def region_of(r):
    """Eight world regions, each with enough surveyed countries to mean something."""
    reg, sub = r.get("region"), r.get("subregion") or ""
    if sub == "Latin America and the Caribbean":
        return "Latin America and the Caribbean"
    if sub == "Sub-Saharan Africa":
        return "Sub-Saharan Africa"
    if sub in ("Northern Africa", "Western Asia"):
        return "North Africa and the Middle East"
    if sub == "Southern Asia":
        return "South Asia"
    if sub in ("Eastern Asia", "South-eastern Asia"):
        return "East and Southeast Asia"
    if sub in ("Eastern Europe", "Central Asia"):
        return "Eastern Europe and Central Asia"
    if reg == "Europe":
        return "Western Europe"
    if sub in ("Northern America", "Australia and New Zealand"):
        return "North America and Oceania"
    return None


def regions():
    nat = json.load(open(os.path.join(HERE, "engine", "sim_data", "world", "nations.json")))
    rows = nat.get("nations", nat) if isinstance(nat, dict) else nat
    return {(r.get("code") or r.get("iso3")): region_of(r) for r in rows}


def region_gaps(run, happy, years, region):
    """Each region's average (simulated - survey), with the simulation's spread matched to the surveys' each year."""
    acc = {}
    for y in years:
        pts = [(run[y][c], happy[c][y], region.get(c)) for c in run[y] if y in happy.get(c, {})]
        if len(pts) < 20:
            continue
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        mx, my = sum(xs) / len(xs), sum(ys) / len(ys)
        sx = math.sqrt(sum((x - mx) ** 2 for x in xs) / len(xs)) or 1
        sy = math.sqrt(sum((v - my) ** 2 for v in ys) / len(ys)) or 1
        for x, v, g in pts:
            if g:
                a = acc.setdefault(g, [0.0, 0])
                a[0] += my + sy * (x - mx) / sx - v; a[1] += 1
    n = {g: a[1] / max(1, len(years)) for g, a in acc.items()}
    return {g: round(a[0] / a[1], 3) for g, a in acc.items() if n[g] >= MIN_COUNTRIES}


def no_region_worse(now, with_):
    """(passed, regions that got worse)."""
    worse = {g: (now[g], with_.get(g)) for g in now if g in with_ and abs(with_[g]) > abs(now[g]) + REGION_SLACK}
    return not worse, worse
