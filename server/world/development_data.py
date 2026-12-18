"""
Development and investment rules for the running world (world/development.json), from the history test
(development_test.py, Dec 18, 2026; World Bank data in backtest/cache). Each country's latest real income per person
(PPP), secondary school enrolment, trade (% of GDP) and population, plus the fitted rules. Political stability is
left out: it made the 2012-2024 test worse. Run once; the engine reads the file (see DEVELOPMENT in world_engine.py).
"""
import json, os
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE)
C = os.path.join(ROOT, "backtest", "cache")
def series(code):
    d = json.load(open(os.path.join(C, f"wb_{code}_1995_2024.json")))
    out = {}
    for iso, v in d.items():
        ys = sorted((int(y), x) for y, x in v.items() if x is not None)
        if ys: out[iso] = ys[-1]
    return out
ppp, sch, trd, pop = (series(c) for c in ("NY.GDP.PCAP.PP.KD", "SE.SEC.ENRR", "NE.TRD.GNFS.ZS", "SP.POP.TOTL"))
T = json.load(open(os.path.join(ROOT, "backtest", "development_test.json")))
g, f = T["fit_growth"]["coef"], T["fit_investment"]["coef"]
import math, numpy as np
# a missing school or trade figure: what countries at the same income have (a straight line on log income)
def line(S):
    xs = [(math.log(ppp[i][1]), S[i][1]) for i in S if i in ppp and S[i][1] > 0]
    b = np.polyfit([x for x, _ in xs], [y for _, y in xs], 1)
    return lambda x: float(np.polyval(b, x))
fs, ft = line(sch), line(trd)
countries = {}
for iso in ppp:
    x = math.log(ppp[iso][1]); est = []
    s_ = sch[iso][1] if iso in sch else (est.append("school") or max(5.0, fs(x)))
    t_ = trd[iso][1] if iso in trd and trd[iso][1] > 0 else (est.append("trade") or max(10.0, ft(x)))
    countries[iso] = dict(ppp=round(ppp[iso][1], 1), ppp_year=ppp[iso][0], school=round(s_, 1),
                          trade=round(t_, 1), pop=pop.get(iso, (0, None))[1], **({"estimated": est} if est else {}))
doc = dict(source="World Bank WDI (NY.GDP.PCAP.PP.KD, SE.SEC.ENRR, NE.TRD.GNFS.ZS, BX.KLT.DINV.WD.GD.ZS, SP.POP.TOTL)",
           growth=dict(log_income=g["log income"][0], school=g["secondary school"][0], log_trade=g["log trade"][0],
                       fdi=g["investment inflow (% GDP)"][0]),
           investment=dict(log_income=f["log income"][0], recent_growth=f["recent growth"][0], log_trade=f["log trade"][0],
                           log_pop=f["log population"][0], const=sum(T["fit_investment"]["period_terms"]) / len(T["fit_investment"]["period_terms"])),
           test=T["test"].get("engine_way_C"), countries=countries,
           school_line=[float(v) for v in np.polyfit([math.log(ppp[i][1]) for i in sch if i in ppp and sch[i][1] > 0], [sch[i][1] for i in sch if i in ppp and sch[i][1] > 0], 1)])
json.dump(doc, open(os.path.join(HERE, "development.json"), "w"), indent=1)
print(len(countries), "countries; growth rule", doc["growth"], "investment", doc["investment"])
