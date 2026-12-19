"""Model lab: the candidates still marked "next", each through the same three rounds as every variable before them.

  women's legal freedoms  World Bank Women, Business and the Law index (SG.LAW.INDX): fewer freedoms, more stress
  family ties             average household size (Our World in Data / UN), if it can be downloaded
  wealth concentration    share of wealth held by the richest 10% (World Inequality Database, via Our World in Data)
  disasters               people displaced by floods, storms, droughts and earthquakes, per person (IDMC, via OWID)
  climate                 people affected by droughts, floods and storms (EM-DAT via OWID), and food insecurity (FAO)
Each is tried pushing either way (a sign the test picks on half the countries), then:
  1. unseen countries: strength chosen on half the countries, scored on the other half (then swapped)
  2. real ups and downs: each country's year-to-year changes in the surveys, 2015-2023
  3. no region gets worse: no world region's average gap from its surveys widens by more than 0.15
Nothing in the live world changes. Results: backtest/next_items_test.*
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
PEOPLE = int(os.environ.get("NEXT_TEST_PEOPLE", "600000"))
STRENGTHS = [-0.1, -0.04, 0.04, 0.1]
LIVE_ISO = getattr(WK, "ISOLATION", 0.0)


def main():
    t0 = time.time()
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"Next-items test on {torch.cuda.get_device_name(0) if dev.type == 'cuda' else 'the CPU'}")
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

    from migration_drivers_test import wb_years
    def zmap(series):
        vs = {c: series[c] for c in codes if c in series}
        if len(vs) < 40:
            return None
        m = sum(vs.values()) / len(vs); sd = math.sqrt(sum((v - m) ** 2 for v in vs.values()) / len(vs)) or 1
        return {c: max(-2.5, min(2.5, (v - m) / sd)) for c, v in vs.items()}
    def lat(series):            # each country's latest figure 2012-2024
        return {c: ys[max(ys)] for c, ys in series.items() if ys}
    def try_owid(slugs):
        for s in slugs:
            try:
                d = B.owid(s)
                if d:
                    print(f"    {s}: {len(d)} countries"); return d
            except Exception as e:
                print(f"    {s} didn't download ({e})")
        return {}
    FORMS, SKIPPED = {}, {}
    try:
        wl = wb_years("SG.LAW.INDX"); z = zmap({c: 100 - v for c, v in lat(wl).items()})
        if z: FORMS["women's legal freedoms (fewer)"] = z
        else: SKIPPED["women's legal freedoms"] = "too few countries"
    except Exception as e:
        SKIPPED["women's legal freedoms"] = f"didn't download ({e})"
    z = zmap(lat(try_owid(["average-household-size", "household-size", "mean-household-size"])))
    if z: FORMS["family ties (larger households)"] = z
    else: SKIPPED["family ties"] = "no household-size data could be downloaded"
    z = zmap(lat(try_owid(["wealth-share-richest-10-percent", "wealth-share-richest"])))
    if z: FORMS["wealth held by the richest 10%"] = z
    else: SKIPPED["wealth concentration"] = "no wealth data could be downloaded"
    dis = try_owid(["internally-displaced-persons-from-disasters", "internal-displacements-from-disasters"])
    if dis:
        per = {}
        for c, ys in dis.items():
            p = latest_row.get(c, {}).get("pop")
            if p:
                per[c] = math.log1p(sum(ys.values()) / len(ys) / p * 1e4)     # per 10,000 people, averaged over the years
        z = zmap(per)
        if z: FORMS["disasters (people displaced)"] = z
    if "disasters (people displaced)" not in FORMS:
        SKIPPED["disasters"] = "no disaster data could be downloaded"
    # weather and climate (Dec 18, 2026): people affected by droughts, floods and storms (EM-DAT, via Our World in Data),
    # per person, averaged over the years; and how many go short of food (FAO, moderate or severe food insecurity)
    aff = try_owid(["total-affected-by-natural-disasters"])
    if aff:
        per = {}
        for c, ys in aff.items():
            p = latest_row.get(c, {}).get("pop")
            if p:
                per[c] = math.log1p(sum(ys.values()) / 13 / p * 1e4)       # per 10,000 people a year (years with none count as none)
        z = zmap(per)
        if z: FORMS["climate: people hit by droughts, floods and storms"] = z
    else:
        SKIPPED["climate disasters"] = "no data"
    z = zmap(lat(try_owid(["share-of-population-with-moderate-or-severe-food-insecurity"])))
    if z: FORMS["climate: food insecurity"] = z
    else: SKIPPED["food insecurity"] = "no data"
    FORMS = {k: (lambda zz: (lambda c, y: zz.get(c, 0.0)))(v) for k, v in FORMS.items()}
    for k, v in SKIPPED.items():
        print(f"  skipped {k}: {v}")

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
                    f = dict(f, dens=max(-1.0, f["dens"] - fx["pandemic_dens"]))   # (real unemployment already includes the pandemic's job losses: before Dec 14, 2026 another +0.15 was added on top)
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
    no_iso = None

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
    res = dict(skipped=SKIPPED, people=PEOPLE, now=dict(match=level(base, set(codes)), changes=changes(base), regions=g0), forms={})
    print(f"\nAs it is: match {res['now']['match']}, ups and downs {res['now']['changes']}")
    print("  gap from the surveys by region (simulated minus survey): " + ", ".join(f"{g} {v:+.2f}" for g, v in sorted(g0.items())))
    for f in FORMS:
        folds = []
        for tune, test in ((halves[0], halves[1]), (halves[1], halves[0])):
            pick = max([None] + [(f, s) for s in STRENGTHS], key=lambda o: level(runs[o] if o else base, tune) or -9)
            run = runs[pick] if pick else base
            folds.append(dict(chosen=pick[1] if pick else 0, unseen_now=level(base, test), unseen_with=level(run, test), changes_with=changes(run), regions=gaps(run)))
        r1 = all(x["chosen"] and x["unseen_with"] > x["unseen_now"] for x in folds) and len({x["chosen"] > 0 for x in folds}) == 1   # both halves agree which way it pushes
        r2 = all(x["chosen"] and x["changes_with"] >= res["now"]["changes"] - 0.02 for x in folds)
        worse = {}
        for x in folds:
            ok, w = T.no_region_worse(g0, x["regions"]); worse.update(w)
        r3 = all(x["chosen"] for x in folds) and not worse
        verdict = "adopt" if r1 and r2 and r3 else "don't adopt"
        res["forms"][f] = dict(folds=folds, round1=r1, round2=r2, round3=r3, worse=worse, verdict=verdict,
                               strength=folds[0]["chosen"] if verdict == "adopt" else None)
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
    json.dump(res, open(os.path.join(B.OUT_DIR, "next_items_test.json"), "w"), indent=1)
    lines = ["# Next-items test", "", f"As it is: match {res['now']['match']}, ups and downs {res['now']['changes']}.", ""]
    lines += [f"- {f}: {v['verdict']}" + (f" (strength {v['strength']})" if v['strength'] else "") for f, v in res["forms"].items()]
    if no_iso:
        pass
    lines += [f"- {k}: not tested ({v})" for k, v in SKIPPED.items()]
    open(os.path.join(B.OUT_DIR, "next_items_test.md"), "w").write("\n".join(lines) + "\n")
    print(f"\nDone in {time.time() - t0:.0f}s. Results are in the backtest folder.")


if __name__ == "__main__":
    main()
