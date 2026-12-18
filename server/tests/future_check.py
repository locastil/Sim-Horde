"""The future made visible (Dec 18, 2026): FUTURE, ERAS, PROJECTS on a copy of the live world, 10 years of months
(economy as in development_engine_check.py). Counts news, eras, projects and the night-light levels. Nothing live changes."""
import copy, json, math, os, random, sys, types
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
sys.modules.setdefault("torch", types.ModuleType("torch")); sys.modules.setdefault("world_kernel", types.ModuleType("world_kernel"))
import world_engine as WE
W0 = json.load(open(os.path.join(HERE, "data", "world_state", "world.json")))
class Fake: pass
f = Fake(); f.engine_dir = os.path.join(HERE, "engine"); f._devdata = None
f.w = copy.deepcopy(W0); f.w.pop("future", None); f.w.pop("projects", None)
for n in f.w["nations"].values(): n.pop("era", None)
for m in ("raw_nations", "sea_level", "glow", "future_month", "sim_year", "develop"):
    setattr(f, m, types.MethodType(getattr(WE.World, m), f))
live = [n for n in f.w["nations"].values() if n.get("life") and n.get("econ") and n.get("last")]
rnd = random.Random(5); news = []
print("sim year", f.sim_year(), "sea now", round(f.sea_level(f.sim_year()), 2))
e0 = f.w["epoch"]
for i in range(120):
    e = e0 + i; f.w["epoch"] = e
    say = lambda n, k, t: news.append((e, k, n["name"] if n else "", t))
    f.future_month(e, live, say, rnd)
    t = f.develop(live); m = 1 - 0.65 ** (1 / 12)
    for n in live:
        ec = n["econ"]
        if n["code"] in t: ec["usual"] += m * (t[n["code"]][0] - ec["usual"])
        g = ec["growth"] + 0.08 * (ec["usual"] - ec["growth"]) + WE.SWING * rnd.gauss(0, 0.3); ec["growth"] = g
        n["life"]["gdp"] *= (1 + (g - n["life"].get("natinc", 1.0)) / 100) ** (1 / 12)
from collections import Counter
print("news a year by kind:", {k: v / 10 for k, v in Counter(k for _, k, _, _ in news).items()})
print("eras invented:", f.w["future"]["eras"], [x[1] for x in WE.ERAS[:f.w["future"]["eras"]]])
print("countries by era:", sorted(Counter(n["era"] for n in live).items()))
P = f.w["projects"]; print("projects:", len(P), Counter(p["kind"] for p in P), "open", sum(p["state"] for p in P))
gl = sorted((round(f.glow(n), 2), n["code"]) for n in live); print("glow lowest", gl[:6], "highest", gl[-6:], "median", gl[len(gl)//2])
for x in news[:12] + news[-8:]: print(x)
