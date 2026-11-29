"""Redistribution test: who gets the gains from growth, and does it matter for happiness?

The live world passes growth on to people through "felt income": in an unequal country most people feel only part
of the gains (in proportion to 1 - Gini), using one World Bank inequality figure, held fixed. That figure mixes
spending and income surveys (India reads as very equal) and can't tell a country made equal by taxes and benefits
from one equal before them. The SWIID gives, year by year for 185 of the simulation's countries, inequality before
and after taxes and transfers (world/swiid.json).

Four versions, on real 2015-2023 conditions:
  1. plain: poverty from average income per person (how the backtest has always run)
  2. live rule: from felt income, shared by the World Bank's inequality figure
  3. after taxes and transfers: felt income shared by that year's SWIID inequality after taxes and benefits, so how
     much a country redistributes decides who feels the gains
  4. as 3, and the model's inequality condition itself from SWIID (comparable across countries)
Three rounds, against the plain version and the live rule: overall fit on both halves of the countries, real
year-to-year ups and downs, and no world region worse (test_rules.py). A version is adopted if it improves the ups
and downs, costs no more than 0.01 of overall fit on either half, and makes no region worse.
Nothing in the live world changes. Results: backtest/redistribution_test.*
"""
import json, math, os, random, sys, time
import torch

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import backtest as B                # noqa: E402
import world_kernel as WK           # noqa: E402
import world_engine as WE           # noqa: E402
import test_rules as T              # noqa: E402

YEARS = list(range(2015, 2024))
PEOPLE = int(os.environ.get("REDIST_TEST_PEOPLE", "600000"))


def main():
    t0 = time.time()
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"Redistribution test on {torch.cuda.get_device_name(0) if dev.type == 'cuda' else 'the CPU'}")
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
    hv = {}
    try:
        hv = json.load(open(os.path.join(HERE, "world", "happiness_vars.json")))
    except (OSError, ValueError):
        pass
    push = {c: sum(b * float(hv.get(k, {}).get(c, 0.0)) for k, b in WE.HAPPY_PUSH.items()) for c in codes}
    region = T.regions()
    S = json.load(open(os.path.join(HERE, "world", "swiid.json")))["countries"]
    print(f"  SWIID: {sum(1 for c in codes if c in S)} of {len(codes)} countries")

    def swiid_disp(c, y):
        d = S.get(c)
        if not d:
            return None
        ys = sorted(int(k) for k in d)
        best = min(ys, key=lambda k: abs(k - y))
        return d[str(best)][1]
    gdp = lambda c, y: B.value(wb.get(c, {}).get("gdp"), y, latest_row[c].get("gdp") or 8000)
    wb_gini = lambda c, y: B.value(wb.get(c, {}).get("gini"), y, latest_row[c].get("gini") or 36)

    def felt(gini_of):
        """Felt income per country and year: 2015 income, then each year's growth shared as the live rule shares it."""
        out = {}
        for c in codes:
            f = gdp(c, YEARS[0]); out[(c, YEARS[0])] = f
            for y in YEARS[1:]:
                g = gdp(c, y) / gdp(c, y - 1) - 1 if gdp(c, y - 1) else 0.0
                share = max(0.4, min(1.3, (1 - (gini_of(c, y) or 36) / 100) / (1 - 0.36)))
                f *= 1 + (g * share if g > 0 else g)
                out[(c, y)] = f
        return out
    VERSIONS = {
        "1. plain": dict(income=lambda c, y: gdp(c, y), gini=wb_gini),
        "2. live rule": dict(income=None, felt=felt(wb_gini), gini=wb_gini),
        "3. after taxes and transfers": dict(income=None, felt=felt(lambda c, y: swiid_disp(c, y) or wb_gini(c, y)), gini=wb_gini),
        "4. as 3, inequality from SWIID": dict(income=None, felt=felt(lambda c, y: swiid_disp(c, y) or wb_gini(c, y)),
                                                 gini=lambda c, y: swiid_disp(c, y) or wb_gini(c, y)),
    }

    def simulate(name, V):
        inc = V["income"] or (lambda c, y: V["felt"][(c, y)])
        cache = {}
        def feats(c, y):
            if (c, y) not in cache:
                s, L = wb.get(c, {}), latest_row[c]
                cache[(c, y)] = WK.features(dict(gdp=inc(c, y), urban=B.value(s.get("urban"), y, L.get("urban") or 55),
                                                 unemp=B.value(s.get("unemp"), y, L.get("unemp") or 6), gini=V["gini"](c, y),
                                                 young=B.value(s.get("young"), y, L.get("young") or 64), net=B.value(s.get("net"), y, L.get("net") or 50)))
            return cache[(c, y)]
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
            state = WK.run_shard(job(YEARS[0], 1, state, 900 + w_), dev)["state"]
        out = {}
        for y in YEARS:
            acc = {c: 0.0 for c in codes}
            for mo in range(1, 13):
                r = WK.run_shard(job(y, mo, state, y * 100 + mo), dev); state = r["state"]
                for c, v in r["nations"].items():
                    acc[c] += v["happy"] / 12
            out[y] = acc
        print(f"  {name}: done ({time.time() - t0:.0f}s)", flush=True)
        return out

    runs = {n: simulate(n, V) for n, V in VERSIONS.items()}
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
    res = {}
    for n, run in runs.items():
        res[n] = dict(match=level(run, set(codes)), halves=[level(run, h) for h in halves], changes=changes(run),
                      regions=T.region_gaps(run, happy, YEARS, region))
    print()
    for n, v in res.items():
        print(f"{n}: match {v['match']} (halves {v['halves'][0]}, {v['halves'][1]}), ups and downs {v['changes']}")
        print("   regions: " + ", ".join(f"{g} {x:+.2f}" for g, x in sorted(v["regions"].items())))
    live = res["2. live rule"]
    verdicts = {}
    for n in ("3. after taxes and transfers", "4. as 3, inequality from SWIID"):
        v = res[n]
        ok_fit = all(a >= b - 0.01 for a, b in zip(v["halves"], live["halves"]))
        ok_changes = v["changes"] >= live["changes"] + 0.005
        ok_regions, worse = T.no_region_worse(live["regions"], v["regions"])
        verdicts[n] = dict(fit=ok_fit, changes=ok_changes, regions=ok_regions, worse=worse, adopt=ok_fit and ok_changes and ok_regions)
        print(f"\n{n} against the live rule: overall fit {'kept' if ok_fit else 'worse'}, ups and downs {'better' if ok_changes else 'not better'}, "
              f"regions {'none worse' if ok_regions else 'worse: ' + ', '.join(f'{g} {a:+.2f} -> {b:+.2f}' for g, (a, b) in worse.items())}: "
              + ("adopt" if verdicts[n]["adopt"] else "don't adopt"))
    pick = next((n for n in ("4. as 3, inequality from SWIID", "3. after taxes and transfers") if verdicts[n]["adopt"]), None)
    verdict = f"adopt {pick}" if pick else "keep the live rule"
    print(f"\nVerdict: {verdict}")
    json.dump(dict(versions=res, verdicts=verdicts, verdict=verdict), open(os.path.join(B.OUT_DIR, "redistribution_test.json"), "w"), indent=1)
    open(os.path.join(B.OUT_DIR, "redistribution_test.md"), "w").write(
        "# Redistribution test\n\n" + "\n".join(f"- {n}: match {v['match']}, ups and downs {v['changes']}" for n, v in res.items()) + f"\n\nVerdict: {verdict}\n")
    print(f"Done in {time.time() - t0:.0f}s. Results are in the backtest folder.")


if __name__ == "__main__":
    main()
