"""Ties abroad: do migrants head where people from their own country already live?

The simulation sends each country's leavers to places weighted by how strongly each place draws migrants in
general (its diaspora of all origins, and how rich, happy and big it is) and by distance (a neighbour, the same
region, or farther). This test asks whether adding each country's OWN ties abroad (where its emigrants already
live) puts the new migrants in the right places more often.

Real data: UN DESA International Migrant Stock 2024 (destination by origin), for 2000, 2010 and 2020.
Where a country's new emigrants went in a decade = the rise in its emigrants living in each destination.
Inputs come from the start of each decade only, so the test can't see the answer.

Each rule gives, for each country of origin, a share of its new emigrants to each destination. Score: how much
of that matches the real shares (the overlap, 0 to 1), averaged over origins weighted by how many left.
The strength of the ties is chosen on half the origins and scored on the other half, then the halves swapped.
Nothing in the live world changes.
"""
import json, math, os, random, sys

HERE = os.path.dirname(os.path.abspath(__file__))
C = os.path.join(HERE, "backtest", "cache")

base = json.load(open(os.path.join(HERE, "world", "base_nations.json"), encoding="utf-8"))["nations"]
stock = json.load(open(os.path.join(HERE, "world", "migrant_stock_pairs.json"), encoding="utf-8"))["years"]
pop = json.load(open(os.path.join(C, "wb_SP.POP.TOTL_1995_2024.json")))
gdp = json.load(open(os.path.join(C, "wb_NY.GDP.PCAP.PP.KD_1995_2024.json")))
hap_rows = json.load(open(os.path.join(C, "happiness.json")))[1:]
nm = json.load(open(os.path.join(C, "wb_netmig_2012.json")))[1]

N = {}
for n in base:
    try:
        num = int(n["num"])
    except (TypeError, ValueError):
        continue
    b = n["borders"]
    b = json.loads(b.replace("'", '"')) if isinstance(b, str) else (b or [])
    N[n["iso3"]] = dict(num=num, region=n["region"], borders=set(b))
by_num = {v["num"]: k for k, v in N.items()}
hap = {}
for e, c, y, v in hap_rows:
    if c in N and (c not in hap or int(y) < hap[c][0]):
        hap[c] = (int(y), float(v))                  # the earliest survey (2011 or so): nearest to the decades' start
netmig = {d["countryiso3code"]: d["value"] for d in nm if d.get("countryiso3code") in N and d.get("value") is not None}


def val(series, c, y):
    s = series.get(c) or {}
    for k in (str(y), str(y + 1), str(y + 2)):
        if s.get(k) is not None:
            return float(s[k])
    return None


def matrix(y):
    S = {}
    for d, o, m in stock[str(y)]:
        if d in by_num and o in by_num:
            S[(by_num[d], by_num[o])] = float(m)
    return S


def model_pull(y0):
    """How strongly each place draws migrants in general, as in the engine's migrate()."""
    P = {}
    for c in N:
        p, g = val(pop, c, y0), val(gdp, c, y0)
        if not p or not g:
            continue
        h = hap.get(c, (0, 5.5))[1]
        P[c] = max(0.0, netmig.get(c) or 0.0) / 1000 + 0.02 * p / 1e6 * g / 10000 * math.exp(0.5 * (h - 5.5))
    return P


def norm(w):
    t = sum(w.values())
    return {k: v / t for k, v in w.items()} if t > 0 else {}


def overlap(a, b):
    return sum(min(a.get(k, 0.0), v) for k, v in b.items())


def decade(y0, y1):
    S0, S1, P = matrix(y0), matrix(y1), model_pull(y0)
    cases = []
    for o in N:
        if o not in P:
            continue
        real = {d: max(0.0, S1.get((d, o), 0.0) - S0.get((d, o), 0.0)) for d in N if d != o}
        left = sum(real.values())
        if left < 20000:
            continue
        prox = lambda d: 1.0 if d in N[o]["borders"] else 0.45 if N[d]["region"] == N[o]["region"] else 0.15
        cur = norm({d: P[d] * prox(d) for d in P if d != o})
        ties = norm({d: S0.get((d, o), 0.0) for d in N if d != o})
        cases.append(dict(o=o, w=left, real=norm(real), cur=cur, ties=ties))
    return cases


def score(cases, a):
    tw = sum(c["w"] for c in cases)
    s = 0.0
    for c in cases:
        mix = {}
        for k, v in c["cur"].items():
            mix[k] = mix.get(k, 0.0) + (1 - a) * v
        for k, v in c["ties"].items():
            mix[k] = mix.get(k, 0.0) + a * v
        s += c["w"] * overlap(mix, c["real"])
    return s / tw


A = [i / 20 for i in range(21)]
out = {}
for y0, y1 in ((2000, 2010), (2010, 2020)):
    cases = decade(y0, y1)
    rnd = random.Random(7)
    order = sorted(cases, key=lambda c: c["o"]); rnd.shuffle(order)
    half = [order[0::2], order[1::2]]
    res = []
    for pick, check in ((0, 1), (1, 0)):
        best = max(A, key=lambda a: score(half[pick], a))
        res.append(dict(chosen=best, now=round(score(half[check], 0.0), 3), with_ties=round(score(half[check], best), 3)))
    out[f"{y0}-{y1}"] = dict(origins=len(cases), halves=res,
                             all_now=round(score(cases, 0.0), 3), all_ties_only=round(score(cases, 1.0), 3))
    print(y0, y1, json.dumps(out[f"{y0}-{y1}"]))
os.makedirs(os.path.join(HERE, "backtest"), exist_ok=True)
json.dump(out, open(os.path.join(HERE, "backtest", "ties_test.json"), "w"), indent=1)
