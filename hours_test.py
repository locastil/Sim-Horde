"""Fair hours test: working hours again, in three forms, under the new rule that no region may get worse.

Working hours passed the variables test on the overall fit, then in the live world pushed Latin America further
from its surveys (Colombia works some of the longest hours in the data, and its people say they're happy). So
every candidate now faces three rounds:
  1. unseen countries: strength chosen on half the countries, scored on the other half (then swapped)
  2. real ups and downs: each country's year-to-year changes in the surveys, 2015-2023
  3. no region gets worse: no world region's average gap from its surveys widens by more than 0.15 (test_rules.py)
Forms of working hours:
  all countries: as before
  rich countries only: long hours weigh where shorter hours are the norm (income per person 25,000+)
  above the region's normal: Colombia compared with Latin America, not with Germany
And a check of isolation and hardship (live since Nov 2026) against round 3: the world run with and without it.
Nothing in the live world changes. Results: backtest/hours_test.*
"""
import json, math, os, random, sys, time
import torch

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import backtest as B                # noqa: E402
import world_kernel as WK           # noqa: E402
import test_rules as T              # noqa: E402
from migration_test import latest   # noqa: E402

YEARS = list(range(2015, 2024))
PEOPLE = int(os.environ.get("HOURS_TEST_PEOPLE", "600000"))
STRENGTHS = [0.03, 0.05, 0.1]
LIVE_ISO = getattr(WK, "ISOLATION", 0.0)


def main():
    t0 = time.time()
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"Fair hours test on {torch.cuda.get_device_name(0) if dev.type == 'cuda' else 'the CPU'}")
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
    tot = sum(pop15.values())
    agents = {c: int(max(60, min(480_000, round(pop15[c] / tot * PEOPLE)))) for c in codes}
    hle = {}
    try:
        hle = json.load(open(os.path.join(HERE, "world", "happiness_vars.json"))).get("life_expectancy", {})
    except (OSError, ValueError):
        pass
    region = T.regions()

    hours = latest(B.owid("annual-working-hours-per-worker"))
    vs = [hours[c] for c in codes if c in hours]
    m = sum(vs) / len(vs); sd = math.sqrt(sum((v - m) ** 2 for v in vs) / len(vs)) or 1
    z = {c: max(-2.5, min(2.5, (hours[c] - m) / sd)) if c in hours else 0.0 for c in codes}
    print(f"  working hours: {len(vs)} countries")
    reg_mean = {}
    for c in codes:
        if c in hours and region.get(c):
            reg_mean.setdefault(region[c], []).append(z[c])
    reg_mean = {g: sum(v) / len(v) for g, v in reg_mean.items()}
    rich = lambda c, y: B.value(wb.get(c, {}).get("gdp"), y, latest_row[c].get("gdp") or 8000) >= 25000
    FORMS = {
        "all countries": lambda c, y: z[c],
        "rich countries only": lambda c, y: z[c] if rich(c, y) else 0.0,
        "above the region's normal": lambda c, y: (z[c] - reg_mean.get(region.get(c), 0.0)) if c in hours else 0.0,
    }

    cache = {}
    def feats(c, y):
        if (c, y) not in cache:
            s, L = wb.get(c, {}), latest_row[c]
            cache[(c, y)] = WK.features(dict(gdp=B.value(s.get("gdp"), y, L.get("gdp") or 8000), urban=B.value(s.get("urban"), y, L.get("urban") or 55),
                                             unemp=B.value(s.get("unemp"), y, L.get("unemp") or 6), gini=B.value(s.get("gini"), y, L.get("gini") or 36),
                                             young=B.value(s.get("young"), y, L.get("young") or 64), net=B.value(s.get("net"), y, L.get("net") or 50)))
        return cache[(c, y)]

    def simulate(form=None, strength=0.0, iso=LIVE_ISO, label="as it is"):
        WK.ISOLATION = iso
        def job(year, month, state, seed):
            ns = []
            for c in codes:
                f = dict(feats(c, year))
                p, pand = B.pressure(c, year, month, B.value(wb.get(c, {}).get("infl"), year, None), fx)
                p["stress"] += 0.1 * float(hle.get(c, 0.0))
                if form:
                    p["stress"] += strength * FORMS[form](c, year)
                if pand:
                    f = dict(f, dens=max(-1.0, f["dens"] - fx["pandemic_dens"]), unemp=min(1.5, f["unemp"] + 0.15))
                ns.append(dict(code=c, agents=agents[c], feat={k: round(v, 4) for k, v in f.items()},
                               pressure={k: round(max(-9.5, min(9.5, v)), 4) for k, v in p.items()}))
            return dict(nations=ns, theta=th, days=30, seed=seed, state=state)
        state = None
        for w_ in range(3):
            state = WK.run_shard(job(YEARS[0], 1, state, 900 + w_), dev)["state"]
        out = {}
        for y in YEARS:
            acc = {c: 0.0 for c in codes}
            for mo in range(1, 13):
                r = WK.run_shard(job(y, mo, state, y * 100 + mo), dev); state = r["state"]
                for c, v in r["nations"].items():
                    acc[c] += v["happy"] / 12
            out[y] = acc
        WK.ISOLATION = LIVE_ISO
        print(f"  {label}: done ({time.time() - t0:.0f}s)", flush=True)
        return out

    base = simulate()
    runs = {(f, s): simulate(f, s, label=f"{f} at {s}") for f in FORMS for s in STRENGTHS}
    no_iso = simulate(iso=0.0, label="without isolation and hardship") if LIVE_ISO else None

    rnd = random.Random(11)
    sh = sorted(codes); rnd.shuffle(sh)
    halves = [set(sh[0::2]), set(sh[1::2])]
    def level(run, group):
        rs = []
        for y in YEARS:
            pts = [(run[y][c], happy[c][y]) for c in group if y in happy.get(c, {})]
            if len(pts) >= 15:
                rs.append(B.corr([p[0] for p in pts], [p[1] for p in pts]))
        rs = [r for r in rs if r is not None]
        return round(sum(rs) / len(rs), 3) if rs else None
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
    gaps = lambda run: T.region_gaps(run, happy, YEARS, region)

    g0 = gaps(base)
    res = dict(people=PEOPLE, now=dict(match=level(base, set(codes)), changes=changes(base), regions=g0), forms={})
    print(f"\nAs it is: match {res['now']['match']}, ups and downs {res['now']['changes']}")
    print("  gap from the surveys by region (simulated minus survey): " + ", ".join(f"{g} {v:+.2f}" for g, v in sorted(g0.items())))
    for f in FORMS:
        folds = []
        for tune, test in ((halves[0], halves[1]), (halves[1], halves[0])):
            pick = max([None] + [(f, s) for s in STRENGTHS], key=lambda o: level(runs[o] if o else base, tune) or -9)
            run = runs[pick] if pick else base
            folds.append(dict(chosen=pick[1] if pick else 0, unseen_now=level(base, test), unseen_with=level(run, test), changes_with=changes(run), regions=gaps(run)))
        r1 = all(x["chosen"] and x["unseen_with"] > x["unseen_now"] for x in folds)
        r2 = all(x["chosen"] and x["changes_with"] >= res["now"]["changes"] - 0.02 for x in folds)
        worse = {}
        for x in folds:
            ok, w = T.no_region_worse(g0, x["regions"]); worse.update(w)
        r3 = all(x["chosen"] for x in folds) and not worse
        verdict = "adopt" if r1 and r2 and r3 else "don't adopt"
        res["forms"][f] = dict(folds=folds, round1=r1, round2=r2, round3=r3, worse=worse, verdict=verdict,
                               strength=max(x["chosen"] for x in folds) if verdict == "adopt" else None)
        print(f"\n{f}:")
        print("  round 1, unseen countries: " + ", ".join(f"{x['unseen_now']} -> {x['unseen_with']} (strength {x['chosen']})" for x in folds) + f": {'passed' if r1 else 'failed'}")
        print("  round 2, ups and downs: " + ", ".join(f"{res['now']['changes']} -> {x['changes_with']}" for x in folds) + f": {'passed' if r2 else 'failed'}")
        print("  round 3, no region worse: " + ("passed" if r3 else ("failed: " + ", ".join(f"{g} {a:+.2f} -> {b:+.2f}" for g, (a, b) in worse.items()) if worse else "nothing chosen")))
        print(f"  verdict: {verdict}" + (f" (strength {res['forms'][f]['strength']})" if verdict == "adopt" else ""))
    if no_iso:
        gi = gaps(no_iso)
        ok, w = T.no_region_worse(gi, g0)
        res["isolation"] = dict(without=dict(match=level(no_iso, set(codes)), changes=changes(no_iso), regions=gi), round3=ok, worse=w)
        print(f"\nIsolation and hardship (live), round 3: {'passed' if ok else 'failed'}")
        print("  without it: " + ", ".join(f"{g} {v:+.2f}" for g, v in sorted(gi.items())))
        if w:
            print("  regions it made worse: " + ", ".join(f"{g} {a:+.2f} -> {b:+.2f}" for g, (a, b) in w.items()))
    json.dump(res, open(os.path.join(B.OUT_DIR, "hours_test.json"), "w"), indent=1)
    lines = ["# Fair hours test", "", f"As it is: match {res['now']['match']}, ups and downs {res['now']['changes']}.", ""]
    lines += [f"- {f}: {v['verdict']}" + (f" (strength {v['strength']})" if v['strength'] else "") for f, v in res["forms"].items()]
    if no_iso:
        lines.append(f"- isolation and hardship, no region worse: {'passed' if res['isolation']['round3'] else 'failed'}")
    open(os.path.join(B.OUT_DIR, "hours_test.md"), "w").write("\n".join(lines) + "\n")
    print(f"\nDone in {time.time() - t0:.0f}s. Results are in the backtest folder.")


if __name__ == "__main__":
    main()
