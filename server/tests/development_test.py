"""
Development and global investment: the real rules, and a history test (Dec 17, 2026).

Part 1, what the data says (World Bank, every country, 1995-2024):
  - catching up: how a country's growth in income per person depends on how poor it is, how stable it is (the
    Worldwide Governance Indicators' political stability), how many young people are in secondary school, how open
    it is to trade, and how much foreign direct investment flows in;
  - investment: what draws foreign direct investment (income level, stability, recent growth, openness, size).
  Fitted on 2000-2012 only, in three 4-year periods, with a term for each period (world booms and busts).

Part 2, the history test: every country starts from its real 2012, then runs to 2024 year by year
  A. as the simulation does today: each country grows at its own usual pace (its real 2007-2012 growth, the way the
     world's starting pace is set),
  B. with the fitted rules: growth from catching up, stability, school, trade and the investment the model draws,
  and both are compared with each country's real income per person in 2016, 2020 and 2024 (error in log income;
  the same world shocks are given to both, since the simulation has its own).
Writes backtest/development_test.json and .md. Needs internet (World Bank API). A few minutes; no graphics card.
"""
import json, math, os, sys, time, urllib.request
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "backtest"); CACHE = os.path.join(OUT, "cache"); os.makedirs(CACHE, exist_ok=True)
IND = dict(gdp="NY.GDP.PCAP.PP.KD", fdi="BX.KLT.DINV.WD.GD.ZS", trade="NE.TRD.GNFS.ZS", school="SE.SEC.ENRR",
           stab="PV.EST", pop="SP.POP.TOTL")
Y0, Y1 = 1995, 2024

def fetch(url, what, tries=6):
    for k in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "SimHorde/1.0 (development test)"})
            return json.loads(urllib.request.urlopen(req, timeout=60).read())
        except Exception as e:
            print(f"  {what}: {e}; trying again in {10 * (k + 1)} s", flush=True)
            if k == tries - 1: raise
            time.sleep(10 * (k + 1))

def wb(code):
    """One World Bank series for every country, 1995-2024, a year at a time (small requests: the whole series at once
    stalled or came back 502 from the World Bank's server); each year is kept as it arrives, so a stop loses nothing."""
    f = os.path.join(CACHE, f"wb_{code}_{Y0}_{Y1}.json")
    if os.path.exists(f): return json.load(open(f))
    out = {}
    for y in range(Y0, Y1 + 1):
        fy = os.path.join(CACHE, f"wb_{code}_{y}.json")
        if os.path.exists(fy):
            rows = json.load(open(fy))
        else:
            # political stability is in the Worldwide Governance Indicators (source 3), not the main development
            # indicators: asked for without its source, the World Bank answers with a message and no data
            src = "&source=3" if code == "PV.EST" else ""
            d = fetch(f"https://api.worldbank.org/v2/country/all/indicator/{code}?format=json&per_page=400&date={y}{src}", f"{code} {y}")
            if len(d) < 2:                        # no data that year (the governance indicators skip 1997, 1999, 2001)
                print(f"  {code} {y}: none ({json.dumps(d)[:120]})", flush=True); d = [None, []]
            rows = [[r.get("countryiso3code") or (r.get("country") or {}).get("id"), r["value"]] for r in (d[1] or []) if r.get("value") is not None]
            json.dump(rows, open(fy, "w"))
        for iso, v in rows:
            if iso: out.setdefault(iso, {})[str(y)] = v
        print(f"  {code}: {y}", flush=True)
    json.dump(out, open(f, "w")); return out

def get(D, k, iso, y):
    v = D[k].get(iso, {}).get(str(y)); return None if v is None else float(v)

def near(D, k, iso, y, back=3):                   # the value in year y, or the nearest of the few years before (school, stability are patchy)
    for d in range(0, back + 1):
        for yy in (y - d, y + d) if d else (y,):
            v = get(D, k, iso, yy)
            if v is not None: return v
    return None

def mean(D, k, iso, a, b):
    vs = [get(D, k, iso, y) for y in range(a, b)]; vs = [v for v in vs if v is not None]
    return sum(vs) / len(vs) if vs else None

def ols(X, y):
    X = np.asarray(X, float); y = np.asarray(y, float)
    b, *_ = np.linalg.lstsq(X, y, rcond=None); r = y - X @ b
    n, p = X.shape; s2 = r @ r / max(1, n - p); se = np.sqrt(np.diag(s2 * np.linalg.pinv(X.T @ X)))
    r2 = 1 - (r @ r) / ((y - y.mean()) @ (y - y.mean())); return b, se, r2, n

def main():
    isos = [n["iso3"] for n in json.load(open(os.path.join(HERE, "world", "base_nations.json")))["nations"]]
    print("Downloading six World Bank series (kept for next time)...", flush=True)
    # political stability can wait: without it (the World Bank's service down) the test runs on the other five
    NO_STAB = os.environ.get("DEV_NO_STAB") == "1"
    D = {k: ({} if (k == "stab" and NO_STAB) else wb(c)) for k, c in IND.items()}
    if NO_STAB:
        for iso in D["gdp"]: D["stab"][iso] = {str(y): 0.0 for y in range(Y0, Y1 + 1)}
        print("Without political stability this time (its coefficient shows as zero).", flush=True)
    print("Downloaded:", {k: len(v) for k, v in D.items()})
    # ---------------- part 1: fit on 2000-2012
    def row(iso, a, b):
        g0, g1 = get(D, "gdp", iso, a), get(D, "gdp", iso, b)
        if not g0 or not g1: return None
        st, sc, tr = near(D, "stab", iso, a), near(D, "school", iso, a), near(D, "trade", iso, a)
        fd, pp = mean(D, "fdi", iso, a, b), get(D, "pop", iso, a)
        if None in (st, sc, tr, fd, pp) or tr <= 0: return None
        growth = 100 * (math.log(g1 / g0)) / (b - a)
        return dict(iso=iso, a=a, g=growth, y0=math.log(g0), stab=st, school=min(130, sc) / 100, trade=math.log(tr),
                    fdi=max(-5.0, min(20.0, fd)), pop=math.log(pp), past=None)
    periods = [(2000, 2004), (2004, 2008), (2008, 2012)]
    rows = []
    for a, b in periods:
        for iso in isos:
            r = row(iso, a, b)
            if r:
                p0 = get(D, "gdp", iso, a - 4)
                r["past"] = 100 * math.log(get(D, "gdp", iso, a) / p0) / 4 if p0 else None
                rows.append(r)
    # growth: catching up and its conditions (with a term for each period)
    def Xg(r, k):
        return [r["y0"], r["stab"], r["school"], r["trade"], r["fdi"]] + [1.0 if k == j else 0.0 for j in range(len(periods))]
    pidx = {a: j for j, (a, _) in enumerate(periods)}
    Xs = [Xg(r, pidx[r["a"]]) for r in rows]; ys = [r["g"] for r in rows]
    bg, seg, r2g, ng = ols(Xs, ys)
    names = ["log income", "stability", "secondary school", "log trade", "investment inflow (% GDP)"]
    # investment: what draws it
    fr = [r for r in rows if r["past"] is not None]
    Xf = [[r["y0"], r["stab"], r["past"], r["trade"], r["pop"]] + [1.0 if pidx[r["a"]] == j else 0.0 for j in range(len(periods))] for r in fr]
    bf, sef, r2f, nf = ols(Xf, [r["fdi"] for r in fr])
    fnames = ["log income", "stability", "recent growth", "log trade", "log population"]
    # ---------------- part 2: history test 2012 -> 2024
    world = np.mean(bg[len(names):])               # the average period term: the world's usual pace (shocks aside)
    real_world = {}                                 # the world's real growth year by year (median across countries), given to both
    for y in range(2013, 2025):
        gs = [100 * math.log(get(D, "gdp", i, y) / get(D, "gdp", i, y - 1)) for i in isos if get(D, "gdp", i, y) and get(D, "gdp", i, y - 1)]
        real_world[y] = float(np.median(gs))
    base_world = float(np.mean([real_world[y] for y in range(2013, 2025)]))
    res = {"A": [], "B": []}; per = []
    for iso in isos:
        g12 = get(D, "gdp", iso, 2012); g07 = get(D, "gdp", iso, 2007)
        st, sc, tr, pp = near(D, "stab", iso, 2012), near(D, "school", iso, 2012), near(D, "trade", iso, 2012), get(D, "pop", iso, 2012)
        reals = {y: get(D, "gdp", iso, y) for y in (2016, 2020, 2024)}
        if None in (g12, g07, st, sc, tr, pp) or tr <= 0 or not all(reals.values()): continue
        usual = 100 * math.log(g12 / g07) / 5
        ya, yb, past = math.log(g12), math.log(g12), usual
        out = {"A": {}, "B": {}}
        for y in range(2013, 2025):
            shock = real_world[y] - base_world
            fdi = float(bf @ np.array([yb, st, past, math.log(tr), math.log(pp)] + [1 / len(periods)] * len(periods)))
            fdi = max(-2.0, min(15.0, fdi))
            gB = float(bg[:len(names)] @ np.array([yb, st, min(130, sc) / 100, math.log(tr), fdi])) + world
            ya += (usual + shock) / 100; yb += (gB + shock) / 100; past = 0.75 * past + 0.25 * (gB + shock)
            if y in reals: out["A"][y] = ya; out["B"][y] = yb
        for m in "AB":
            res[m].append([out[m][y] - math.log(reals[y]) for y in (2016, 2020, 2024)])
        per.append(dict(iso=iso, real=round(100 * math.log(reals[2024] / g12) / 12, 2), A=round(usual, 2),
                        B=round(100 * (out["B"][2024] - math.log(g12)) / 12, 2)))
    # ---------------- part 3: the engine's way (C): each country's usual pace pulled toward the rule by r a year,
    # the rule centred so the world's average pace stays what it is (only who grows faster or slower changes)
    st0 = {}
    for iso in isos:
        g12 = get(D, "gdp", iso, 2012); g07 = get(D, "gdp", iso, 2007)
        st, sc, tr, pp = near(D, "stab", iso, 2012), near(D, "school", iso, 2012), near(D, "trade", iso, 2012), get(D, "pop", iso, 2012)
        reals = {y: get(D, "gdp", iso, y) for y in (2016, 2020, 2024)}
        if None in (g12, g07, st, sc, tr, pp) or tr <= 0 or not all(reals.values()): continue
        st0[iso] = dict(g12=g12, u=100 * math.log(g12 / g07) / 5, st=st, sc=sc, tr=tr, pp=pp, reals=reals)
    u_mean = float(np.mean([v["u"] for v in st0.values()]))
    C = {}
    for r in (0.05, 0.1, 0.2, 0.35, 0.5, 1.0):
        S = {i: dict(y=math.log(v["g12"]), u=v["u"], past=v["u"]) for i, v in st0.items()}
        errs = {i: [] for i in S}
        for y in range(2013, 2025):
            shock = real_world[y] - base_world
            rule = {}
            for i, v in st0.items():
                fdi = float(bf @ np.array([S[i]["y"], v["st"], S[i]["past"], math.log(v["tr"]), math.log(v["pp"])] + [1 / len(periods)] * len(periods)))
                fdi = max(-2.0, min(15.0, fdi))
                rule[i] = float(bg[:len(names)] @ np.array([S[i]["y"], v["st"], min(130, v["sc"]) / 100, math.log(v["tr"]), fdi]))
            rm = float(np.mean(list(rule.values())))
            for i, v in st0.items():
                S[i]["u"] += r * (rule[i] - rm + u_mean - S[i]["u"])
                S[i]["y"] += (S[i]["u"] + shock) / 100
                S[i]["past"] = 0.75 * S[i]["past"] + 0.25 * (S[i]["u"] + shock)
                if y in v["reals"]: errs[i].append(S[i]["y"] - math.log(v["reals"][y]))
        C[str(r)] = [round(float(np.sqrt(np.mean([e[k] ** 2 for e in errs.values()]))), 3) for k in range(3)]
    print("C (pull rate a year: rmse 2016/2020/2024):", C, flush=True)
    def rmse(m, k): return float(np.sqrt(np.mean([r[k] ** 2 for r in res[m]])))
    test = {m: {str(y): round(rmse(m, k), 3) for k, y in enumerate((2016, 2020, 2024))} for m in "AB"}
    # do poor countries catch up in reality, and in each version? (slope of 2012-24 growth on 2012 log income)
    doc = dict(
        fit_growth=dict(n=ng, r2=round(r2g, 3), coef={nm: [round(float(b), 3), round(float(s), 3)] for nm, b, s in zip(names, bg, seg)},
                        period_terms=[round(float(x), 2) for x in bg[len(names):]]),
        fit_investment=dict(n=nf, r2=round(r2f, 3), period_terms=[round(float(x), 3) for x in bf[len(fnames):]], coef={nm: [round(float(b), 3), round(float(s), 3)] for nm, b, s in zip(fnames, bf, sef)}),
        test=dict(countries=len(per), rmse_log_income=test, engine_way_C=C, note="A: each country's own usual pace (today's simulation). B: the fitted rules."),
        countries=sorted(per, key=lambda r: r["iso"]))
    json.dump(doc, open(os.path.join(OUT, "development_test.json"), "w"), indent=1)
    L = ["# Development and investment: fit (2000-2012) and history test (2012-2024)", "",
         f"Growth fit: {ng} country-periods, R2 {r2g:.2f}. Coefficients (percentage points of growth a year, with standard errors):"]
    L += [f"- {nm}: {b:+.3f} ({s:.3f})" for nm, b, s in zip(names, bg, seg)]
    L += ["", f"Investment fit: {nf} country-periods, R2 {r2f:.2f}. Coefficients (% of GDP):"]
    L += [f"- {nm}: {b:+.3f} ({s:.3f})" for nm, b, s in zip(fnames, bf, sef)]
    L += ["", f"History test, {len(per)} countries, error in log income per person (lower is better):", "",
          "| | 2016 | 2020 | 2024 |", "|---|---|---|---|"]
    L += [f"| {'A, usual pace (today)' if m == 'A' else 'B, fitted rules'} | " + " | ".join(str(test[m][str(y)]) for y in (2016, 2020, 2024)) + " |" for m in "AB"]
    open(os.path.join(OUT, "development_test.md"), "w").write("\n".join(L) + "\n")
    print("\n".join(L))

if __name__ == "__main__":
    main()
