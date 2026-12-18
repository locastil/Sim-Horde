"""Development and investment in the engine (Dec 18, 2026): the engine's own develop() (see DEVELOPMENT) on a copy of
the live world's countries, 20 years of months with the monthly growth step, with and without it. Checks: the world's
average pace stays the same, poorer countries catch up, no country runs away, and what a helper's spotlight adds.
Nothing in the live world changes."""
import copy, json, math, os, random, sys, types
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
sys.modules.setdefault("torch", types.ModuleType("torch")); sys.modules.setdefault("world_kernel", types.ModuleType("world_kernel"))
import world_engine as WE
W0 = json.load(open(os.path.join(HERE, "data", "world_state", "world.json")))
class Fake: pass
def run(on, lit=(), years=20, seed=3):
    WE.DEVELOPMENT["on"] = on
    f = Fake(); f.engine_dir = os.path.join(HERE, "engine"); f._devdata = None
    f.raw_nations = types.MethodType(WE.World.raw_nations, f)
    N = copy.deepcopy(W0["nations"]); live = [n for n in N.values() if n.get("life") and n.get("econ")]
    for n in live: n["spotlight"] = n["code"] in lit
    rnd = random.Random(seed); m = 1 - (1 - WE.DEVELOPMENT["pull"]) ** (1 / 12)
    start = {n["code"]: n["life"]["gdp"] for n in live}
    for _ in range(years * 12):
        t = WE.World.develop(f, live)
        for n in live:
            ec = n["econ"]
            if n["code"] in t:
                ec["usual"] = max(-1.0, min(8.0, ec["usual"] + m * (t[n["code"]][0] - ec["usual"]))); ec["fdi"] = t[n["code"]][1]
            g = ec["growth"] + 0.08 * (ec["usual"] - ec["growth"]) + WE.SWING * rnd.gauss(0, 0.3)
            ec["growth"] = max(-20, min(15, g))
            n["life"]["gdp"] *= (1 + (g - n["life"].get("natinc", 1.0)) / 100) ** (1 / 12)
    return live, start
import numpy as np
out = {}
for name, on in (("without", False), ("with", True)):
    live, start = run(on)
    x = [math.log(start[n["code"]]) for n in live]
    y = [100 * math.log(n["life"]["gdp"] / start[n["code"]]) / 20 for n in live]
    w = [n["pop"] for n in live]
    out[name] = dict(mean_growth=round(float(np.mean(y)), 2), pop_weighted=round(float(np.average(y, weights=w)), 2),
                     mean_usual=round(float(np.mean([n["econ"]["usual"] for n in live])), 2),
                     income_spread_sd_log=[round(float(np.std(x)), 2), round(float(np.std([math.log(n["life"]["gdp"]) for n in live])), 2)],
                     catch_up_slope=round(float(np.polyfit(x, y, 1)[0]), 2),
                     usual_range=[round(min(n["econ"]["usual"] for n in live), 2), round(max(n["econ"]["usual"] for n in live), 2)],
                     fdi_median=round(float(np.median([n["econ"].get("fdi", 0) for n in live])), 2) if on else None,
                     sample={c: round(100 * math.log(n["life"]["gdp"] / start[c]) / 20, 2) for n in live for c in [n["code"]] if c in ("USA", "CHN", "IND", "NGA", "ETH", "DEU", "BRA", "HTI")})
# a helper's spotlight held on Nigeria for 20 years vs not (the most a spotlight could ever do)
a, s = run(True); b, _ = run(True, lit=("NGA",))
ga = [n for n in a if n["code"] == "NGA"][0]["life"]["gdp"]; gb = [n for n in b if n["code"] == "NGA"][0]["life"]["gdp"]
out["spotlight_NGA_20y_extra_income_pct"] = round(100 * (gb / ga - 1), 1)
print(json.dumps(out, indent=1))
json.dump(out, open(os.path.join(HERE, "backtest", "development_engine_check.json"), "w"), indent=1)
