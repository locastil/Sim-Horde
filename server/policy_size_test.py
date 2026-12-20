"""Policy size test: is each policy's effect on happiness about the size real evidence says?

Each policy (a basic income, and every reform's lasting effect: see REFORM_FX in world_engine.py) is switched on in
every sovereign country at once, at full effect. Everything else is held still for a year: the same people, the same
conditions, the same random draws, and no events (a first version let the world run on, and the slightest change sent
it down a different path of wars and elections: every reform then seemed to move happiness by about 0.15 points, even
ones with almost no effect). The difference in each country's happiness is the policy's simulated effect
(population-weighted, on the 0-10 survey scale). Where real evidence gives a size, it's compared:
  - a basic income of about 15% of average income: Kenya's village-wide cash transfers (Egger, Haushofer, Miguel,
    Niehaus & Walker 2022): +0.09 standard deviations of well-being across whole villages, about +0.1 to +0.3 points
  - income: across and within countries, life satisfaction rises about 0.2-0.5 points per doubling of income
    (Stevenson & Wolfers 2008; Deaton 2008), so +1% of income is worth about +0.003 to +0.007 points
  - unemployment: one point more unemployment lowers a country's average by about 0.02-0.05 points (Di Tella,
    MacCulloch & Oswald 2003), so a job guarantee taking 3 points off is worth about +0.06 to +0.15
Reforms with no size from the evidence are only checked for plausibility: no single reform should move a country's
average by more than a basic income does. Runs on the RTX 5070; nothing in the live world changes.
Results: backtest/policy_size_test.json"""
import copy, json, math, os, shutil, sys, tempfile, time
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
os.environ.setdefault("SHAPE_GPU", "5070")
import happiness_shape_test as S    # noqa: E402
import world_engine as WE           # noqa: E402
MONTHS = int(os.environ.get("POLICY_MONTHS", "12"))
UBI_T = 0.15
# the real-world effect (low, high) in points of the policy as designed, where the evidence gives one (the simulation
# runs every variable at TRAJECTORY strength, so about half of this is what a good fit looks like)
def expected(key):
    fx = WE.REFORM_FX.get(key, {})
    if key == "ubi":
        return (0.1, 0.3)
    if key == "min_wage":                               # direct evidence (Dec 19, 2026): Germany's 2015 minimum wage raised
        return (0.008, 0.017)                           # life satisfaction 0.15 points for those covered (Gulal & Ayaita 2020), 5-11% of adults
    if set(fx) == {"income"}:
        return (fx["income"] * 0.003, fx["income"] * 0.007)
    if key == "job_guarantee":                          # halfway from a typical 6% unemployment toward 3%: 1.5 points
        return (1.5 * 0.02, 1.5 * 0.05)
    return None


def settle(dev):
    """The real world today, through the warm-up (so it's anchored), with its pieces' saved states kept in memory."""
    tmp = tempfile.mkdtemp(prefix="policy_")
    WE.STATE_DIR = tmp
    W = WE.World(os.path.join(HERE, "engine"), target_agents=S.AGENTS, seed=7)
    N = W.w["nations"]
    for m in range(WE.WARMUP):
        for i in range(len(W.w["shards"])):
            sp = W.shard_state_path(i)
            payload = dict(nations=[dict(code=c, agents=N[c]["agents"], feat=W.drive(c, N[c]["feat"]), pressure=W.pressure(N[c])) for c in W.w["shards"][i]],
                           theta=W.theta, days=WE.EPOCH_DAYS, seed=W.w["seed"] * 1_000_003 + W.w["epoch"] * 1009 + i,
                           state=open(sp).read() if os.path.exists(sp) else None)
            W.jobs[i].update(status="done", result=S.WK.run_shard(payload, dev))
        W.advance()
    states = {i: open(W.shard_state_path(i)).read() for i in range(len(W.w["shards"]))}
    shutil.rmtree(tmp, ignore_errors=True)
    return W, copy.deepcopy(W.w["nations"]), states


def run(dev, W, snap, states, policy, t0):
    """Everything else held still: the same people, the same conditions, the same random draws, no events. Only the
    policy differs, so the difference in happiness is the policy's own effect."""
    W.w["nations"] = N = copy.deepcopy(snap)
    if policy:
        for c, n in N.items():
            if c in WE.TERRITORIES:
                continue
            if policy == "ubi":
                n["ubi"] = dict(t=UBI_T, since=W.w["epoch"])
            else:
                n.setdefault("reforms", {})[policy] = W.w["epoch"] - 120
    W.grow(months=0, usual=True)                       # conditions recomputed with the policy in place, nothing else moves
    st, keep = dict(states), {}
    for m in range(MONTHS):
        for i, codes in enumerate(W.w["shards"]):
            payload = dict(nations=[dict(code=c, agents=N[c]["agents"], feat=W.drive(c, N[c]["feat"]), pressure=W.pressure(N[c])) for c in codes],
                           theta=W.theta, days=WE.EPOCH_DAYS, seed=7 * 1_000_003 + m * 1009 + i, state=st[i])
            r = S.WK.run_shard(payload, dev)
            st[i] = r["state"]
            if m >= MONTHS - 3:                         # the last three months, averaged
                for c, v in r["nations"].items():
                    keep.setdefault(c, []).append(v["happy"])
    print(f"    {policy or 'no policy'}: done ({time.time() - t0:.0f}s)", flush=True)
    return {c: (sum(v) / len(v), N[c]["pop"]) for c, v in keep.items() if c not in WE.TERRITORIES}


def main():
    t0 = time.time()
    dev = S.pick_device()
    policies = ["ubi"] + [k for k, _, _ in WE.REFORMS]
    print(f"Policy size test: {len(policies)} policies, {MONTHS} months each, everything else held still, {S.AGENTS:,} simulated people\n", flush=True)
    W, snap, states = settle(dev)
    base = run(dev, W, snap, states, None, t0)
    res = {}
    for p in policies:
        r = run(dev, W, snap, states, p, t0)
        cs = [c for c in r if c in base]
        w = sum(base[c][1] for c in cs)
        eff = sum((r[c][0] - base[c][0]) * base[c][1] for c in cs) / w
        res[p] = dict(effect=round(eff, 4), spread=round(max(abs(r[c][0] - base[c][0]) for c in cs), 3))
    ubi = res["ubi"]["effect"]
    lines = []
    for p, v in res.items():
        exp = expected(p)
        if exp:
            v["expected"] = [round(exp[0], 4), round(exp[1], 4)]
            lo, hi = exp[0] * WE.TRAJECTORY * 0.5, exp[1] * 1.5     # half strength by design, with some room either way
            v["verdict"] = "about right" if lo <= v["effect"] <= hi else ("too small" if v["effect"] < lo else "too big")
        else:
            v["verdict"] = "plausible" if abs(v["effect"]) <= max(0.3, abs(ubi)) else "too big next to a basic income"
        lines.append(f"  {p:15} {v['effect']:+.3f} points on average (largest in one country {v['spread']:.2f})"
                     + (f"; evidence says {v['expected'][0]:+.3f} to {v['expected'][1]:+.3f}" if "expected" in v else "") + f"  -> {v['verdict']}")
    print("\n".join(lines))
    json.dump(dict(months=MONTHS, ubi_t=UBI_T, trajectory=WE.TRAJECTORY, results=res), open(os.path.join(HERE, "backtest", "policy_size_test.json"), "w"), indent=1)
    print(f"\nDone in {(time.time() - t0) / 60:.0f} minutes. Results are in backtest/policy_size_test.json")


if __name__ == "__main__":
    main()
