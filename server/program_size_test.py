"""Program size test: is each spotlight program's effect on happiness about the size the research says?

Like policy_size_test.py: each program (see PROGRAMS in world_engine.py) is switched on in every sovereign country at
once, everything else held still for a year (the same people, conditions and random draws, no events), and the
difference in each country's happiness is the program's own effect (population-weighted, 0-10 survey scale).

What the research says, for a whole country (each program reaches only part of it):
  - cash: transfers to the poorest fifth. Recipients' well-being +0.1 to +0.3 standard deviations (Haushofer &
    Shapiro 2016; Egger et al. 2022). Life satisfaction's spread is about 2 points, so +0.2 to +0.6 for those reached,
    a fifth of the people: +0.04 to +0.12 for the country.
  - mental: lay-counsellor talk therapy (Friendship Bench, Chibanda et al. 2016) roughly halves depression for those
    treated; reaching 2-5% of adults, at +0.5 to +1.5 points of life satisfaction each: +0.01 to +0.075.
  - philanthropy: +0.3 years of healthy life. Across countries, a year of healthy life expectancy goes with about
    +0.03 to +0.05 points (World Happiness Report's model), so +0.01 to +0.015, plus a little less stress.
  - debt: no direct estimate of happiness from debt relief; checked only that it is no bigger than cash transfers.
  - observers: no effect on happiness by design (they change elections); not run here.
Runs on the RTX 5070; nothing in the live world changes. Results: backtest/program_size_test.json"""
import copy, json, os, sys, time
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
os.environ.setdefault("SHAPE_GPU", "5070")
import happiness_shape_test as S    # noqa: E402
import world_engine as WE           # noqa: E402
import policy_size_test as PS       # noqa: E402

EXPECTED = dict(cash=(0.04, 0.12), mental=(0.01, 0.075), philanthropy=(0.01, 0.015))


def run(dev, W, snap, states, kind, t0):
    W.w["nations"] = N = copy.deepcopy(snap)
    if kind:
        for c, n in N.items():
            if c not in WE.TERRITORIES:
                n["program"] = dict(kind=kind, months=WE.PROGRAMS[kind]["months"], since=W.w["epoch"])
    W.grow(months=0, usual=True)
    st, keep = dict(states), {}
    for m in range(PS.MONTHS):
        for i, codes in enumerate(W.w["shards"]):
            payload = dict(nations=[dict(code=c, agents=N[c]["agents"], feat=W.drive(c, N[c]["feat"]), pressure=W.pressure(N[c])) for c in codes],
                           theta=W.theta, days=WE.EPOCH_DAYS, seed=7 * 1_000_003 + m * 1009 + i, state=st[i])
            r = S.WK.run_shard(payload, dev)
            st[i] = r["state"]
            if m >= PS.MONTHS - 3:
                for c, v in r["nations"].items():
                    keep.setdefault(c, []).append(v["happy"])
    print(f"    {kind or 'no program'}: done ({time.time() - t0:.0f}s)", flush=True)
    return {c: (sum(v) / len(v), N[c]["pop"]) for c, v in keep.items() if c not in WE.TERRITORIES}


def main():
    t0 = time.time()
    dev = S.pick_device()
    kinds = [k for k in WE.PROGRAMS if WE.PROGRAMS[k]["fx"]]
    print(f"Program size test: {kinds}, {PS.MONTHS} months each, everything else held still\n", flush=True)
    W, snap, states = PS.settle(dev)
    base = run(dev, W, snap, states, None, t0)
    res, lines = {}, []
    for k in kinds:
        r = run(dev, W, snap, states, k, t0)
        cs = [c for c in r if c in base]
        w = sum(base[c][1] for c in cs)
        eff = sum((r[c][0] - base[c][0]) * base[c][1] for c in cs) / w
        v = dict(effect=round(eff, 4), spread=round(max(abs(r[c][0] - base[c][0]) for c in cs), 3))
        if k in EXPECTED:
            lo, hi = EXPECTED[k]
            v["expected"] = [lo, hi]
            v["verdict"] = "about right" if lo * WE.TRAJECTORY * 0.5 <= eff <= hi * 1.5 else ("too small" if eff < lo else "too big")
        res[k] = v
    if "debt" in res and "cash" in res:
        res["debt"]["verdict"] = "plausible" if abs(res["debt"]["effect"]) <= max(0.12, abs(res["cash"]["effect"])) else "too big next to cash"
    for k, v in res.items():
        lines.append(f"  {k:13} {v['effect']:+.3f} points on average (largest in one country {v['spread']:.2f})"
                     + (f"; research says {v['expected'][0]:+.3f} to {v['expected'][1]:+.3f}" if "expected" in v else "") + f"  -> {v.get('verdict')}")
    print("\n".join(lines))
    json.dump(dict(months=PS.MONTHS, trajectory=WE.TRAJECTORY, results=res), open(os.path.join(HERE, "backtest", "program_size_test.json"), "w"), indent=1)
    print(f"\nDone in {(time.time() - t0) / 60:.0f} minutes.")


if __name__ == "__main__":
    main()
