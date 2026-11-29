"""Drift test: does the world stay close to reality over ten years, or do countries spiral?

In the live world Brazil, Colombia and South Africa slid steadily from month one: stability falls whenever a
country's people are more stressed than the world's average, which unequal, crime-heavy countries always are, so
their stability only ever fell, to the floor, bringing conflict, crackdowns and recession, which added stress.
The fix being tested judges stability (A), and half of event risk (B), against each country's own usual stress
instead (world_engine.STAB_OWN, EVENT_OWN).

Each version runs a complete copy of the world engine for ten simulated years from today's real figures (today's
conflicts, governments and statistics), in a temporary folder, with the kernel run here on the graphics card: no
volunteers, and nothing in the live world changes. A version passes if, after ten years:
  - no world region's happiness has drifted more than 0.3 points from where it started against its surveys
  - no more than 5% of countries sit at the stability floor
  - countries in armed conflict stay between 20 and 55 (35 today)
  - protests and coups a year stay within half to double their real base rates (24 and 3)
Results: backtest/drift_test.*
"""
import json, math, os, shutil, sys, tempfile, time
import torch

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import world_engine as WE           # noqa: E402
import world_kernel as WK           # noqa: E402
import test_rules as T              # noqa: E402

YEARS = int(os.environ.get("DRIFT_YEARS", "10"))
AGENTS = int(os.environ.get("DRIFT_AGENTS", "300000"))
VERSIONS = {"as it is": dict(STAB_OWN=False, EVENT_OWN=0.0),
            "A: stability against its own normal": dict(STAB_OWN=True, EVENT_OWN=0.0),
            "B: A, and half of event risk too": dict(STAB_OWN=True, EVENT_OWN=0.5)}


def run(name, flags, dev, region, t0):
    for k, v in flags.items():
        setattr(WE, k, v)
    tmp = tempfile.mkdtemp(prefix="drift_")
    WE.STATE_DIR = tmp
    W = WE.World(os.path.join(HERE, "engine"), target_agents=AGENTS, seed=7)
    N = W.w["nations"]
    def month():
        for i in range(len(W.w["shards"])):
            sp = W.shard_state_path(i)
            payload = dict(nations=[dict(code=c, agents=N[c]["agents"], feat=N[c]["feat"], pressure=W.pressure(N[c])) for c in W.w["shards"][i]],
                           theta=W.theta, days=WE.EPOCH_DAYS, seed=W.w["seed"] * 1_000_003 + W.w["epoch"] * 1009 + i,
                           state=open(sp).read() if os.path.exists(sp) else None)
            W.jobs[i].update(status="done", result=WK.run_shard(payload, dev))
        W.advance()
    while W.w["epoch"] < W.w.get("warmup", 0):
        month()
    yearly = []
    counts = dict(PROTEST=0, COUP=0, WAR=0, CONFLICT=0)
    for y in range(YEARS):
        for _ in range(12):
            e_now = W.w["epoch"]
            month()
            for e in W.w["events"]:
                if e[0] == e_now and e[4] in counts:
                    counts[e[4]] += 1
        # each region's average gap from its surveys (displayed happiness, on the scale set at day one)
        g = {}
        for c, n in N.items():
            s = n["stats"].get("happiness"); r = region.get(c)
            if s is not None and r and n.get("last"):
                a = g.setdefault(r, [0.0, 0]); a[0] += W.happiness(n) - s; a[1] += 1
        yearly.append(dict(year=y + 1, regions={r: round(a[0] / a[1], 3) for r, a in g.items() if a[1] >= 5},
                           conflicts=sum(1 for n in N.values() if n["conflict"]),
                           floor=round(sum(1 for n in N.values() if n.get("last") and n["stab"] < 0.05) / max(1, sum(1 for n in N.values() if n.get("last"))), 3)))
        print(f"  {name}: year {y + 1}, {yearly[-1]['conflicts']} in conflict, {yearly[-1]['floor']:.0%} at the stability floor ({time.time() - t0:.0f}s)", flush=True)
    cases = {c: dict(happiness=round(W.happiness(N[c]), 2), survey=N[c]["stats"].get("happiness"), stability=round(N[c]["stab"], 2))
             for c in ("BRA", "COL", "ZAF", "MEX", "USA", "DEU", "IND", "NGA") if c in N}
    drift = {r: round(yearly[-1]["regions"][r] - yearly[0]["regions"][r], 3) for r in yearly[0]["regions"] if r in yearly[-1]["regions"]}
    per_year = {k: round(v / YEARS, 2) for k, v in counts.items()}
    ok = dict(drift=max(abs(v) for v in drift.values()) <= 0.3, floor=yearly[-1]["floor"] <= 0.05,
              conflicts=20 <= yearly[-1]["conflicts"] <= 55,
              rates=12 <= per_year["PROTEST"] <= 48 and 1.5 <= per_year["COUP"] <= 6)
    shutil.rmtree(tmp, ignore_errors=True)          # the temporary world copy
    return dict(yearly=yearly, drift=drift, per_year=per_year, cases=cases, checks=ok, passed=all(ok.values()))


def main():
    t0 = time.time()
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"Drift test on {torch.cuda.get_device_name(0) if dev.type == 'cuda' else 'the CPU'}: {YEARS} years, {AGENTS:,} simulated people")
    region = T.regions()
    out = {}
    for name, flags in VERSIONS.items():
        out[name] = run(name, flags, dev, region, t0)
    print()
    for name, r in out.items():
        print(f"{name}: {'passed' if r['passed'] else 'failed'}")
        print("  regional drift over the years: " + ", ".join(f"{g} {v:+.2f}" for g, v in sorted(r["drift"].items())))
        print(f"  at the stability floor: {r['yearly'][-1]['floor']:.0%}; in conflict: {r['yearly'][-1]['conflicts']}; a year: "
              + ", ".join(f"{k.lower()} {v}" for k, v in r["per_year"].items()))
        print("  " + ", ".join(f"{c} {v['happiness']} (survey {v['survey']})" for c, v in r["cases"].items()))
    adopt = next((n for n in list(VERSIONS)[1:] if out[n]["passed"]), None)
    verdict = f"adopt {adopt}" if adopt else "don't adopt either version"
    print(f"\nVerdict: {verdict}")
    json.dump(dict(years=YEARS, agents=AGENTS, versions=out, verdict=verdict), open(os.path.join(HERE, "backtest", "drift_test.json"), "w"), indent=1)
    open(os.path.join(HERE, "backtest", "drift_test.md"), "w").write(
        "# Drift test\n\n" + "\n".join(f"- {n}: {'passed' if r['passed'] else 'failed'} ({', '.join(k for k, v in r['checks'].items() if not v) or 'all checks'})"
                                       for n, r in out.items()) + f"\n\nVerdict: {verdict}\n")
    print(f"Done in {time.time() - t0:.0f}s. Results are in the backtest folder.")


if __name__ == "__main__":
    main()
