"""Technology and happiness (Dec 18, 2026): does a country get happier as technology spreads, beyond what its income
does? Real data: life satisfaction (Gallup World Poll, the World Happiness Report's 3-year averages, via Our World in
Data: backtest/cache/happiness.json), income per person (PPP), internet use, electricity access, mobile phones per 100
people and clean cooking fuel (World Bank, backtest/cache). Each country's change in life satisfaction is fitted on
the change in income and in each technology, plus where it started (countries far above or below their usual drift
back). Fitted on the change from the 2011-12 reports to 2017-18, tested on what happened next (2017-18 to 2024-25):
does knowing the technology improve the forecast? Results: backtest/tech_happiness_test.json and .md.
"""
import json, math, os
import numpy as np
HERE = os.path.dirname(os.path.abspath(__file__)); C = os.path.join(HERE, "backtest", "cache")
def owid(name, col):
    rows = json.load(open(os.path.join(C, name))); h = rows[0]; ci, yi, vi = h.index("code") if "code" in h else 1, h.index("year") if "year" in h else 2, h.index(col)
    out = {}
    for r in rows[1:]:
        try: out.setdefault(r[ci], {})[int(r[yi])] = float(r[vi])
        except (ValueError, IndexError): pass
    return out
hap = owid("happiness.json", "Self-reported life satisfaction")
gdp = owid("owid_gdp-per-capita-worldbank.json", "ny_gdp_pcap_pp_kd")
net = owid("owid_share-of-individuals-using-the-internet.json", "it_net_user_zs")
wb = {k: {iso: {int(y): v for y, v in d.items()} for iso, d in json.load(open(os.path.join(C, f"wb_{k}_2005_2024.json"))).items()}
      for k in ("EG.ELC.ACCS.ZS", "IT.CEL.SETS.P2", "EG.CFT.ACCS.ZS")}
T = dict(internet=net, electricity=wb["EG.ELC.ACCS.ZS"], mobile=wb["IT.CEL.SETS.P2"], cooking=wb["EG.CFT.ACCS.ZS"])
P = dict(A=((2011, 2012), (2009, 2011)), B=((2017, 2018), (2015, 2017)), C=((2024, 2025), (2021, 2023)))   # (report years, data years)
def avg(d, iso, ys):
    v = [d.get(iso, {}).get(y) for y in range(ys[0], ys[1] + 1)]; v = [x for x in v if x is not None]
    return sum(v) / len(v) if v else None
def point(iso, p):
    rep, dat = P[p]
    h, g = avg(hap, iso, rep), avg(gdp, iso, dat)
    t = {k: avg(d, iso, dat) for k, d in T.items()}
    if h is None or not g or None in t.values(): return None
    return dict(h=h, y=math.log(g), **{k: v / 100 for k, v in t.items()})
isos = sorted(set(hap) & set(gdp))
def changes(a, b):
    out = []
    for iso in isos:
        pa, pb = point(iso, a), point(iso, b)
        if pa and pb:
            out.append(dict(iso=iso, dh=pb["h"] - pa["h"], h0=pa["h"], dy=pb["y"] - pa["y"], **{"d_" + k: pb[k] - pa[k] for k in T}, **{k + "0": pa[k] for k in T}))
    return out
fit, test = changes("A", "B"), changes("B", "C")
MODELS = {"0: where it started": [], "1: + income": ["dy"], "2: + income + technology": ["dy", "d_internet", "d_electricity", "d_mobile", "d_cooking"]}
def X(rows, cols): return np.array([[1.0, r["h0"]] + [r[c] for c in cols] for r in rows])
def ols(Xm, y):
    b, *_ = np.linalg.lstsq(Xm, y, rcond=None); e = y - Xm @ b
    s2 = e @ e / max(1, len(y) - Xm.shape[1]); se = np.sqrt(np.diag(s2 * np.linalg.pinv(Xm.T @ Xm)))
    return b, se, 1 - (e @ e) / ((y - y.mean()) @ (y - y.mean()))
res = {}
yf, yt = np.array([r["dh"] for r in fit]), np.array([r["dh"] for r in test])
for name, cols in MODELS.items():
    b, se, r2 = ols(X(fit, cols), yf)
    pred = X(test, cols) @ b
    pred += yt.mean() - pred.mean() if False else 0          # (no peeking at the test years' world-wide change)
    res[name] = dict(fit_r2=round(float(r2), 3), test_rmse=round(float(np.sqrt(np.mean((yt - pred) ** 2))), 4),
                     coef={n: [round(float(v), 3), round(float(s), 3)] for n, v, s in zip(["const", "start"] + cols, b, se)})
# the same rules fitted on both periods together, for the sizes (with a term for each period)
both = fit + test; Xb = np.array([[1.0 if r in fit else 0.0, 1.0 if r in test else 0.0, r["h0"], r["dy"], r["d_internet"], r["d_electricity"], r["d_mobile"], r["d_cooking"]] for r in both])
b, se, r2 = ols(Xb, np.array([r["dh"] for r in both]))
names = ["period 1", "period 2", "start", "income (log)", "internet (share)", "electricity (share)", "mobile (per person)", "clean cooking (share)"]
res["pooled"] = dict(n=len(both), r2=round(float(r2), 3), coef={n: [round(float(v), 3), round(float(s), 3)] for n, v, s in zip(names, b, se)})
res["countries"] = dict(fit=len(fit), test=len(test))
json.dump(res, open(os.path.join(HERE, "backtest", "tech_happiness_test.json"), "w"), indent=1)
print(json.dumps(res, indent=1))
