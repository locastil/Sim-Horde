"""Loneliness test: should hardship wear away people's connections?

In the live world, simulated connection follows only how people's meetings go (kind ones build it, rude ones
wear it down), so every US county ends up about equally connected, and the county check against the CDC's
loneliness figures scores near zero (-0.08). Real loneliness tracks hardship: unemployment (+0.62), poverty
(+0.47) and housing costs (+0.34) across county groups. The candidate: out of work and poor, people's ties wear
thin. In each simulated person's day, the level their connection settles toward is lowered by a strength times
their place's poverty and unemployment (and raised where those are below average).

Round 1, US counties: the county groups the live world runs at its finest level, on their real conditions. The
strength is chosen on the counties of half the states and scored on the other half, then the halves swap. Score:
how well simulated connection lines up (inversely) with real loneliness, by rank.
Round 2, does it break what works: at the strengths round 1 chose, nothing that already works may get worse
(by more than 0.02): national happiness against the surveys, 2015-2023, and its year-to-year ups and downs;
county mental distress against the CDC's figures.
The test patches a copy of the simulation kernel in memory; nothing in the live world or the volunteers' apps
changes. Results: backtest/loneliness_test.*
"""
import json, math, os, random, sys, time, types
import torch

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import backtest as B                # noqa: E402
import world_kernel as WK           # noqa: E402
import world_engine as WE           # noqa: E402

STRENGTHS = [0.03, 0.06, 0.12]
YEARS = list(range(2015, 2024))
PEOPLE = int(os.environ.get("LONELY_TEST_PEOPLE", "600000"))
COUNTY_PEOPLE = int(os.environ.get("LONELY_TEST_COUNTY_PEOPLE", "400000"))

OLD = "0.45 + 0.05 * got_kind - 0.12 * got_rude - conn"
NEW = "0.45 + 0.05 * got_kind - 0.12 * got_rude - ISO * (F[\"pov\"][nat] + F[\"unemp\"][nat]) - conn"


def patched_kernel():
    src = open(WK.__file__, encoding="utf-8").read()
    if OLD not in src:
        raise SystemExit("The kernel has changed since this test was written; nothing was run.")
    mod = types.ModuleType("world_kernel_iso")
    mod.__dict__["__file__"] = WK.__file__
    mod.__dict__["ISO"] = 0.0
    exec(compile(src.replace(OLD, NEW), WK.__file__, "exec"), mod.__dict__)
    return mod


def rank(v):
    o = sorted(range(len(v)), key=lambda i: v[i]); r = [0] * len(v)
    for j, i in enumerate(o):
        r[i] = j
    return r


def main():
    t0 = time.time()
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"Loneliness test on {torch.cuda.get_device_name(0) if dev.type == 'cuda' else 'the CPU'}")
    K = patched_kernel()

    # ---------------------------------------------------------------- round 1: US counties
    W = WE.World.__new__(WE.World)
    W.engine_dir = os.path.join(HERE, "engine")
    W.w = json.load(open(os.path.join(HERE, "world_state", "world.json"), encoding="utf-8"))
    W.counties = W.load_counties()
    theta = W.load_theta()
    lvl = str(max(int(k) for k in (W.w.get("county_regions") or {"3": {}})))
    groups = (W.w.get("county_regions") or {}).get(lvl) or {}
    if not groups or not W.counties:
        raise SystemExit("No US county groups in this world (run get_regional_data.bat and let the world reach its finest level).")
    C = W.counties
    def gavg(fs, k):
        xs = [(C[f][k], C[f]["pop"]) for f in fs if f in C and C[f].get(k) is not None]
        return sum(v * p for v, p in xs) / sum(p for _, p in xs) if xs else None
    G = []
    for code, fs in groups.items():
        lon, mh = gavg(fs, "t_loneliness"), gavg(fs, "t_mhlth")
        pop = sum(C[f]["pop"] for f in fs if f in C)
        st = sorted({C[f]["st"] for f in fs if f in C})
        if pop > 0 and st:
            G.append(dict(code=code, fs=fs, lonely=lon, mhlth=mh, pop=pop, st=st[0], feat=W.county_feat(fs)))
    tot = sum(g["pop"] for g in G)
    for g in G:
        g["agents"] = int(max(60, min(480_000, round(g["pop"] / tot * COUNTY_PEOPLE))))
    print(f"  {len(G)} county groups, {sum(1 for g in G if g['lonely'] is not None)} with loneliness figures")

    def run_counties(iso):
        K.ISO = iso
        job = lambda seed, state: dict(nations=[dict(code=g["code"], agents=g["agents"], feat={k: round(v, 4) for k, v in g["feat"].items()},
                                                      pressure=dict(stress=0.0, irr=0.0, leave=0.0, kind=0.0)) for g in G],
                                       theta=theta, days=30, seed=seed, state=state)
        state, acc = None, {}
        for m in range(9):
            r = K.run_shard(job(500 + m, state), dev); state = r["state"]
            if m >= 3:
                for c, v in r["nations"].items():
                    a = acc.setdefault(c, [0.0, 0.0]); a[0] += v["conn"] / 6; a[1] += v["stress"] / 6
        print(f"  counties, strength {iso}: done ({time.time() - t0:.0f}s)", flush=True)
        return acc

    county_runs = {s: run_counties(s) for s in [0.0] + STRENGTHS}

    def lonely_score(run, states=None):
        xs = [(run[g["code"]][0], g["lonely"]) for g in G if g["lonely"] is not None and (states is None or g["st"] in states)]
        if len(xs) < 20:
            return None
        return round(-B.corr(rank([x for x, _ in xs]), rank([y for _, y in xs])), 3)   # higher = connection tracks loneliness better

    def distress_score(run):
        xs = [(run[g["code"]][1], g["mhlth"]) for g in G if g["mhlth"] is not None]
        return round(B.corr(rank([x for x, _ in xs]), rank([y for _, y in xs])), 3)

    states = sorted({g["st"] for g in G}); rnd = random.Random(7); rnd.shuffle(states)
    halves = [set(states[0::2]), set(states[1::2])]
    res = dict(county_groups=len(G), now=dict(lonely=lonely_score(county_runs[0.0]), distress=distress_score(county_runs[0.0])),
               settings={str(s): dict(lonely=lonely_score(county_runs[s]), distress=distress_score(county_runs[s])) for s in STRENGTHS})
    print(f"\nAs it is: connection vs loneliness {res['now']['lonely']}, county distress {res['now']['distress']}")
    for s in STRENGTHS:
        print(f"  strength {s}: loneliness {res['settings'][str(s)]['lonely']}, distress {res['settings'][str(s)]['distress']}")
    print("\nRound 1, counties in states it never saw:")
    folds = []
    for tune, test in ((halves[0], halves[1]), (halves[1], halves[0])):
        pick = max([0.0] + STRENGTHS, key=lambda s: lonely_score(county_runs[s], tune) or -9)
        f = dict(chosen=pick, unseen_now=lonely_score(county_runs[0.0], test), unseen_with=lonely_score(county_runs[pick], test))
        folds.append(f); print(f"  chose {pick}: {f['unseen_now']} -> {f['unseen_with']}")
    r1 = all(f["chosen"] and f["unseen_with"] > f["unseen_now"] for f in folds)

    # ---------------------------------------------------------------- round 2: does it break what works
    picks = sorted({f["chosen"] for f in folds if f["chosen"]})
    r2, world = False, {}
    if r1:
        print("\nRound 2, the world 2015-2023 (and county distress) at the chosen strengths:")
        wb, happy = B.world_bank(), B.happiness()
        wb.pop("_missing", None)
        th, _ = B.theta()
        fx = dict(B.DEFAULT_FX)
        try:
            fx.update(json.load(open(os.path.join(B.OUT_DIR, "event_effects.json"))).get("effects", {}))
        except (OSError, ValueError):
            pass
        nat = json.load(open(os.path.join(HERE, "engine", "sim_data", "world", "nations.json")))
        nat = nat.get("nations", nat)
        rows = nat if isinstance(nat, list) else list(nat.values())
        key = lambda r: r.get("code") or r.get("iso3")
        codes = [key(r) for r in rows if r.get("pop")]
        latest_row = {key(r): r for r in rows}
        pop15 = {c: B.value(wb.get(c, {}).get("pop"), 2015, latest_row[c]["pop"]) for c in codes}
        tp = sum(pop15.values())
        agents = {c: int(max(60, min(480_000, round(pop15[c] / tp * PEOPLE)))) for c in codes}
        hv = {}
        try:
            hv = json.load(open(os.path.join(HERE, "world", "happiness_vars.json")))
        except (OSError, ValueError):
            pass
        push = {c: sum(b * float(hv.get(k, {}).get(c, 0.0)) for k, b in WE.HAPPY_PUSH.items()) for c in codes}
        cache = {}
        def feats(c, y):
            if (c, y) not in cache:
                s, L = wb.get(c, {}), latest_row[c]
                cache[(c, y)] = WK.features(dict(gdp=B.value(s.get("gdp"), y, L.get("gdp") or 8000), urban=B.value(s.get("urban"), y, L.get("urban") or 55),
                                                 unemp=B.value(s.get("unemp"), y, L.get("unemp") or 6), gini=B.value(s.get("gini"), y, L.get("gini") or 36),
                                                 young=B.value(s.get("young"), y, L.get("young") or 64), net=B.value(s.get("net"), y, L.get("net") or 50)))
            return cache[(c, y)]
        def run_world(iso):
            K.ISO = iso
            def job(year, month, state, seed):
                ns = []
                for c in codes:
                    f = dict(feats(c, year))
                    p, pand = B.pressure(c, year, month, B.value(wb.get(c, {}).get("infl"), year, None), fx)
                    p["stress"] += push[c]
                    if pand:
                        f = dict(f, dens=max(-1.0, f["dens"] - fx["pandemic_dens"]), unemp=min(1.5, f["unemp"] + 0.15))
                    ns.append(dict(code=c, agents=agents[c], feat={k: round(v, 4) for k, v in f.items()},
                                   pressure={k: round(max(-9.5, min(9.5, v)), 4) for k, v in p.items()}))
                return dict(nations=ns, theta=th, days=30, seed=seed, state=state)
            state = None
            for w_ in range(3):
                state = K.run_shard(job(YEARS[0], 1, state, 900 + w_), dev)["state"]
            out = {}
            for y in YEARS:
                acc = {c: 0.0 for c in codes}
                for m in range(1, 13):
                    r = K.run_shard(job(y, m, state, y * 100 + m), dev); state = r["state"]
                    for c, v in r["nations"].items():
                        acc[c] += v["happy"] / 12
                out[y] = acc
            print(f"  world, strength {iso}: done ({time.time() - t0:.0f}s)", flush=True)
            return out
        def level(run):
            rs = [B.corr([run[y][c] for c in codes if y in happy.get(c, {})], [happy[c][y] for c in codes if y in happy.get(c, {})]) for y in YEARS]
            rs = [r for r in rs if r is not None]
            return round(sum(rs) / len(rs), 3)
        def changes(run):
            xs, ys = [], []
            for c in codes:
                yrs = [y for y in YEARS if y in happy.get(c, {})]
                if len(yrs) < 4:
                    continue
                ms = sum(run[y][c] for y in yrs) / len(yrs); mr = sum(happy[c][y] for y in yrs) / len(yrs)
                for y in yrs:
                    xs.append(run[y][c] - ms); ys.append(happy[c][y] - mr)
            return round(B.corr(xs, ys), 3)
        runs = {s: run_world(s) for s in [0.0] + picks}
        world = {str(s): dict(match=level(runs[s]), changes=changes(runs[s]), distress=distress_score(county_runs[s])) for s in runs}
        base = world["0.0"]
        print(f"  as it is: happiness match {base['match']}, ups and downs {base['changes']}, county distress {base['distress']}")
        ok = []
        for s in picks:
            v = world[str(s)]
            fine = v["match"] >= base["match"] - 0.02 and v["changes"] >= base["changes"] - 0.02 and v["distress"] >= base["distress"] - 0.02
            ok.append(fine)
            print(f"  strength {s}: happiness match {v['match']}, ups and downs {v['changes']}, county distress {v['distress']}: {'fine' if fine else 'worse'}")
        r2 = all(ok)
    else:
        print("\nRound 1 failed, so round 2 wasn't run.")
    best = max(picks, default=None) if r1 and r2 else None
    verdict = "adopt" if r1 and r2 else "don't adopt"
    res.update(round1=dict(passed=r1, folds=folds), round2=dict(passed=r2, world=world), verdict=verdict, strength=best)
    print(f"\nRound 1 {'passed' if r1 else 'failed'}, round 2 {'passed' if r2 else ('failed' if r1 else 'not run')}: {verdict}" + (f" (strength {best})" if best else ""))
    json.dump(res, open(os.path.join(B.OUT_DIR, "loneliness_test.json"), "w"), indent=1)
    open(os.path.join(B.OUT_DIR, "loneliness_test.md"), "w").write(
        f"# Loneliness test\n\nAs it is: connection vs loneliness {res['now']['lonely']}, county distress {res['now']['distress']}.\n\n"
        f"- Round 1 (counties in states it never saw): {'passed' if r1 else 'failed'}\n- Round 2 (nothing that works gets worse): "
        f"{'passed' if r2 else ('failed' if r1 else 'not run')}\n- Verdict: {verdict}" + (f", strength {best}" if best else "") + "\n")
    print(f"\nDone in {time.time() - t0:.0f}s. Results are in the backtest folder.")


if __name__ == "__main__":
    main()
