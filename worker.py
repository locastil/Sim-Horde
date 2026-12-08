"""
Sim Horde worker
================
Lends this computer's GPU to the Sim Horde. It joins the coordinator, receives the county data
(kept in memory only), then loops: get a job, run it, send back the county numbers.

A job is only data: a set of behavior weights (each checked against the published ranges), a
random seed and a population size. This program never downloads or runs code it's sent.

    start_sim_horde.bat                 (Windows: double-click)
    python worker.py --name "Your name"
    python worker.py --once          # one job, then stop
"""
import argparse
import gzip
import hashlib
import json
import math
import os
import platform
import shutil
import sys
import tempfile
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
CONFIG = os.path.join(HERE, "worker_config.json")
STOP = os.path.join(HERE, "worker_stop.flag")
PIECES = os.path.join(HERE, "pieces")        # detailed pieces of the world this device keeps from month to month
DIRECTORY = "https://raw.githubusercontent.com/locastil/Sim-Horde/main/coordinator.json"
VERSION = "0.3"
_h = hashlib.sha256()
for _f in ("sim_kernel.py", "world_kernel.py"):
    _h.update(open(os.path.join(HERE, _f), "rb").read())
KERNEL_SHA = _h.hexdigest()


def say(msg):
    print(time.strftime("%H:%M:%S"), msg, flush=True)


SCENARIO_KEYS = {"p": ("stress", "irr", "leave", "kind"), "f": ("pov", "dens", "unemp", "ineq", "young", "net"), "nb": ("stress", "irr", "leave", "kind")}


def check_scenario(p, WK):
    """Someone's scenario: only numbers, known names and sane sizes (each month is also checked like a world piece)."""
    try:
        assert isinstance(p.get("nations"), list) and isinstance(p.get("events"), list) and len(p["events"]) <= 12
        assert isinstance(p.get("months"), int) and 1 <= p["months"] <= 60 and isinstance(p.get("warm"), int) and 0 <= p["warm"] <= 3
        assert isinstance(p.get("effects"), dict)
        for fx in p["effects"].values():
            assert set(fx) <= {"p", "f", "nb", "calm"}
            for part, keys in SCENARIO_KEYS.items():
                for k, v in (fx.get(part) or {}).items():
                    assert k in keys and isinstance(v, (int, float)) and abs(v) <= 3
        codes = {n["code"] for n in p["nations"]}
        for e in p["events"]:
            assert e["type"] in p["effects"] and isinstance(e["strength"], (int, float)) and 0 < e["strength"] <= 2
            assert isinstance(e["start"], int) and isinstance(e["months"], int) and set(e["where"]) <= codes
        for n in p["nations"]:
            assert set(n.get("base") or {}) <= set(SCENARIO_KEYS["p"]) and all(abs(v) <= 10 for v in n["base"].values())
    except Exception:
        return "not a scenario this app can run"
    first = dict(nations=[dict(code=n["code"], agents=n["agents"], feat=n["feat"], pressure=n["base"]) for n in p["nations"]],
                 theta=p.get("theta"), days=p.get("days"), seed=p.get("seed"), state=None)
    return WK.check_world_job(first)


def run_scenario(p, WK, dev, tell):
    """Run the world month by month with the events switched on and off at their times; send back, for
    every month, each country's happiness and how many people want to leave."""
    nat = p["nations"]
    idx = {n["code"]: i for i, n in enumerate(nat)}
    clamp = lambda d: {k: max(-9.5, min(9.5, round(v, 4))) for k, v in d.items()}
    job = lambda feat, pres, seed, state: dict(nations=[dict(code=n["code"], agents=n["agents"], feat=feat[i], pressure=pres[i]) for i, n in enumerate(nat)],
                                               theta=p["theta"], days=p["days"], seed=seed, state=state)
    state, months, last = None, [], 0
    for w in range(p["warm"]):                                      # quiet months first, so everyone settles in
        r = WK.run_shard(job([n["feat"] for n in nat], [n["base"] for n in nat], p["seed"] * 7919 + w, state), dev)
        state = r["state"]
    months.append({c: [v["happy"], v["leave"]] for c, v in r["nations"].items()})
    for m in range(1, p["months"] + 1):
        feat = [dict(n["feat"]) for n in nat]
        pres = [dict(n["base"]) for n in nat]
        for e in p["events"]:
            if not (e["start"] <= m < e["start"] + e["months"]):
                continue
            fx, s = p["effects"][e["type"]], e["strength"]
            for c in e["where"]:
                i = idx[c]
                if fx.get("calm"):
                    pres[i] = {k: min(v, 0.0) for k, v in pres[i].items()}
                for k, v in (fx.get("p") or {}).items():
                    pres[i][k] = pres[i].get(k, 0.0) + v * s
                for k, v in (fx.get("f") or {}).items():
                    feat[i][k] = feat[i].get(k, 0.0) + v * s
                for b in nat[i].get("b") or []:
                    j = idx.get(b)
                    if j is not None and b not in e["where"]:
                        for k, v in (fx.get("nb") or {}).items():
                            pres[j][k] = pres[j].get(k, 0.0) + v * s
        jb = job([clamp(f) for f in feat], [clamp(q) for q in pres], p["seed"] * 1009 + m, state)
        err = WK.check_world_job(jb)
        if err:
            raise ValueError(err)
        r = WK.run_shard(jb, dev)
        state = r["state"]
        months.append({c: [v["happy"], v["leave"]] for c, v in r["nations"].items()})
        if time.time() - last > 10:
            tell(m); last = time.time()
    return dict(months=months)


def call(server, path, body, timeout=60, raw=False):
    body = dict(body, kernel=KERNEL_SHA, version=VERSION)
    req = urllib.request.Request(server.rstrip("/") + path, data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json", "User-Agent": f"SimHordeWorker/{VERSION}"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = r.read()
            return r.status, (data if raw else json.loads(data or b"{}"))
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"{}")
        except Exception:
            return e.code, {"error": str(e)}
    except (urllib.error.URLError, OSError) as e:
        return 0, {"error": str(getattr(e, "reason", e))}


def hand_in(server, path, body, timeout):
    """Hands in finished work; if the server is restarting, keeps trying for up to 5 minutes so the work isn't lost."""
    t0 = time.time()
    while True:
        code, r = call(server, path, body, timeout=timeout)
        if not transient(code) or time.time() - t0 > 300:
            return code, r
        say(f"  (the server isn't answering; holding the finished piece and trying again in 10 s)")
        time.sleep(10)


def offline_wait(n, why):
    """The world's server (or this PC's internet) is down: wait and try again instead of giving up."""
    secs = min(15 * 2 ** n, 300)
    if n == 0:
        say("The world's server isn't answering right now. Sim Horde will keep trying and start on its own "
            "when it's back. You can leave this window open.")
    say(f"  ({why}; trying again in {secs // 60} min {secs % 60} s)" if secs >= 60 else f"  ({why}; trying again in {secs} s)")
    time.sleep(secs)


def transient(code):
    return code == 0 or code >= 500 or code == 429


def find_server():
    """The coordinator's current address is published in this project's repo."""
    n = 0
    while True:
        try:
            with urllib.request.urlopen(urllib.request.Request(DIRECTORY, headers={"User-Agent": f"SimHordeWorker/{VERSION}"}), timeout=20) as r:
                return json.loads(r.read())["server"]
        except Exception as e:
            offline_wait(n, f"couldn't look up the server: {e}")
            n += 1


def pick_device(torch, pref, strict=True):
    if pref and not pref.startswith(("cuda", "cpu")) and torch.cuda.is_available():
        # a name, e.g. --device 5070: the first GPU whose name contains it
        for i in range(torch.cuda.device_count()):
            if pref.lower() in torch.cuda.get_device_name(i).lower():
                return torch.device(f"cuda:{i}")
        found = ", ".join(torch.cuda.get_device_name(i) for i in range(torch.cuda.device_count()))
        if strict:
            sys.exit(f"No GPU named like '{pref}' found: {found}")
        say(f"Your usual card ({pref}) isn't connected right now, so using the one with the most memory. Found: {found}")
        pref = None
    if pref:
        return torch.device(pref)
    if not torch.cuda.is_available():
        say("No NVIDIA GPU found by PyTorch, so this will run on the CPU (slow).")
        return torch.device("cpu")
    best = max(range(torch.cuda.device_count()), key=lambda i: torch.cuda.get_device_properties(i).total_memory)
    return torch.device(f"cuda:{best}")


def gpu_info(torch, dev):
    if dev.type == "cuda":
        p = torch.cuda.get_device_properties(dev)
        return p.name, round(p.total_memory / 2**30, 1)
    return f"CPU ({platform.processor() or platform.machine()})", 0.0


def check_job(job, RANGES):
    """Refuse anything that isn't exactly the kind of job the published code runs."""
    p = job.get("payload") or {}
    th = p.get("theta")
    if job.get("kind") != "calibrate" or not isinstance(th, dict) or set(th) - set(RANGES):
        return None, "unknown job type or weight names"
    clean = {}
    for k, v in th.items():
        lo, hi = RANGES[k]
        if not isinstance(v, (int, float)) or not math.isfinite(v) or not (lo - 1e-9 <= v <= hi + 1e-9):
            return None, f"weight {k} out of range"
        clean[k] = float(v)
    if p.get("meet", "classic") not in ("classic", "social"):
        return None, "unknown way of meeting"
    agents, seed, mina = p.get("agents"), p.get("seed"), p.get("min_agents", 250)
    if not (isinstance(agents, int) and 10_000 <= agents <= 5_000_000):
        return None, "population size out of range"
    if not (isinstance(seed, int) and 0 < seed < 2**31) or not (isinstance(mina, int) and 50 <= mina <= 5000):
        return None, "bad seed or county minimum"
    return dict(theta=clean, seed=seed, agents=agents, min_agents=mina, meet=p.get("meet", "classic")), None


def load_from_coordinator(server, key):
    """County data comes from the coordinator and lives only in memory: the folder it's unpacked
    into for loading is deleted right after."""
    n = 0
    while True:
        code, pack = call(server, "/api/v1/data", dict(key=key), timeout=180, raw=True)
        if not transient(code):
            break
        offline_wait(n, f"getting the county data: {pack.get('error', code) if isinstance(pack, dict) else code}")
        n += 1
    if code != 200:
        sys.exit(f"Couldn't get the county data: {pack.get('error', code) if isinstance(pack, dict) else code}")
    files = json.loads(gzip.decompress(pack))
    tmp = tempfile.mkdtemp(prefix="simhorde_")
    try:
        for rel, text in files.items():
            if ".." in rel or rel.startswith(("/", "\\")):
                continue
            p = os.path.join(tmp, rel)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            open(p, "w", encoding="utf8").write(text)
        os.environ["SIM_HORDE_DATA_ROOT"] = tmp
        import sim_kernel as K
        names = sorted(K.COUNTIES, key=lambda n: -K.COUNTIES[n][1])
        data = K.load_data(names, True)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    return K, data


def main():
    ap = argparse.ArgumentParser(description="Lend your GPU to the Sim Horde")
    ap.add_argument("--name", default=None, help="name shown on the leaderboard")
    ap.add_argument("--server", default=None, help="coordinator address (normally found automatically)")
    ap.add_argument("--device", default=None, help="cuda, cuda:1, cpu, or part of a GPU name such as 5070 (default: the GPU with the most memory)")
    ap.add_argument("--invite", default="", help="invite code, if the coordinator asks for one")
    ap.add_argument("--choose-gpu", action="store_true", help="(kept for old shortcuts: the card is now asked at every start)")
    ap.add_argument("--once", action="store_true", help="run a single job, then stop")
    ap.add_argument("--max-agents", type=int, default=0, help="skip jobs bigger than this (for small GPUs)")
    ap.add_argument("--pause", type=float, default=0.0, help="seconds to rest between pieces, so the computer stays smooth to use")
    ap.add_argument("--helper", type=int, default=1, help="helper number, for several helpers on one PC (start_helpers.bat): each keeps its own key")
    a = ap.parse_args()
    global CONFIG, PIECES
    if a.helper > 1:                                  # helper 2, 3...: its own key, so it shows as its own device,
        CONFIG = os.path.join(HERE, f"worker_config_{a.helper}.json")
        PIECES = os.path.join(HERE, f"pieces_{a.helper}")   # and its own pieces (sharing one folder crashed them, Dec 8)

    cfg = json.load(open(CONFIG)) if os.path.exists(CONFIG) else {}
    server = a.server or cfg.get("server") or find_server()
    name = a.name or cfg.get("name")
    if not name:
        print("\nWelcome to the Sim Horde. Type a name for the volunteers list, or just press Enter to stay anonymous.")
        name = (input("Name (Enter for anonymous): ").strip()[:32] if sys.stdin and sys.stdin.isatty() else "") or "Anonymous desktop"

    import torch
    choice = a.device or cfg.get("device")
    multi = torch.cuda.is_available() and torch.cuda.device_count() > 1 and sys.stdin.isatty()
    if multi and not a.device:
        # more than one card (say a laptop GPU and an external one): ask at every start; Enter keeps the last one
        cards = [(torch.cuda.get_device_name(i), torch.cuda.get_device_properties(i).total_memory / 2**30) for i in range(torch.cuda.device_count())]
        last = next((k for k, (nm, _) in enumerate(cards) if choice and choice.lower() in nm.lower()), None)
        best = last if last is not None else max(range(len(cards)), key=lambda i: cards[i][1])
        print("\nThis PC has more than one graphics card. Which one should power the world?")
        for i, (nm, gb) in enumerate(cards):
            print(f"  {i + 1}) {nm} ({gb:.0f} GB){('   <- last time' if last is not None else '   <- most memory') if i == best else ''}")
        while True:
            # the number on the list, or part of the card's name (5070, 4080...); Enter for the marked one
            pick = input(f"Type its number or name, or press Enter for {best + 1}: ").strip()
            if not pick:
                i = best
                break
            if pick.isdigit() and 1 <= int(pick) <= len(cards):
                i = int(pick) - 1
                break
            named = [k for k, (nm, _) in enumerate(cards) if pick.lower() in nm.lower()]
            if len(named) == 1:
                i = named[0]
                break
            print(f"  No single card matches '{pick}'. Type 1 to {len(cards)}, or part of the name, like {cards[0][0].split()[-1]}.")
        choice = f"cuda:{i}"
        cfg["device"] = cards[i][0]                       # remembered by name, so it survives cards being re-ordered
        if os.path.exists(CONFIG):
            json.dump(cfg, open(CONFIG, "w"), indent=1)
        say(f"Using {cards[i][0]}.")
    dev = pick_device(torch, choice, strict=bool(a.device))
    gpu, vram = gpu_info(torch, dev)

    if cfg.get("server") != server or not cfg.get("key"):
        n = 0
        while True:
            code, r = call(server, "/api/v1/workers", dict(name=name, gpu=gpu, vram_gb=vram, invite=a.invite))
            if not transient(code):
                break
            offline_wait(n, f"joining: {r.get('error', code)}")
            n += 1
        if code != 200:
            sys.exit(f"Couldn't join the Sim Horde: {r.get('error', code)}")
        cfg = dict(server=server, key=r["key"], name=r["name"], **({"device": cfg["device"]} if cfg.get("device") else {}))
        json.dump(cfg, open(CONFIG, "w"), indent=1)
        say(f"Joined as '{r['name']}'. Your worker key is saved in worker_config.json (keep it private).")
    key = cfg["key"]
    say("Getting county data from the coordinator...")
    K, data = load_from_coordinator(server, key)
    total = sum(d["pop"] for d in data.values())
    say(f"Working on {gpu}{f' ({vram} GB)' if vram else ''}. Close this window to stop.")
    code, r = call(server, "/api/v1/link/new", dict(key=key), timeout=20)
    if code == 200 and r.get("code"):
        say(f"Kudos: this computer earns kudos you can spend on your own scenarios. To use them on sim-horde.org,"
            f" enter the code {r['code']} on the scenario page (it works for {r.get('hours', 24)} hours; a new one appears each start).")

    idle, done, away = 5, 0, False
    if os.path.exists(STOP):
        os.remove(STOP)
    while not os.path.exists(STOP):
        # the biggest piece of the world this device should take: a GPU takes any; a CPU, phone-sized ones
        cap = None if dev.type == "cuda" else 100_000
        code, r = call(server, "/api/v1/jobs/pop", dict(key=key, gpu=gpu, vram_gb=vram, status="ready", cap=cap, scenarios=True))
        if code in (401, 403, 426):
            sys.exit(f"The coordinator turned this worker away: {r.get('error')}")
        job = r.get("job") if code == 200 else None
        if not job:
            if code != 200:             # the server is restarting (or the internet blinked): keep asking every 10 s
                if not away:
                    say(f"The world's server isn't answering ({r.get('error', code)}); this window keeps trying and carries on by itself")
                away = True
                time.sleep(10)
                continue
            if away:
                say("The world's server is back.")
                away = False
            time.sleep(idle)
            idle = min(idle * 2, 120)
            continue
        if away:
            say("The world's server is back.")
            away = False
        idle = 5
        if a.pause > 0:
            time.sleep(a.pause)
        if job.get("kind") == "scenario":
            import world_kernel as WK
            p = job.get("payload") or {}
            err = check_scenario(p, WK)
            if err:
                say(f"Refused scenario {job.get('id')}: {err}")
                time.sleep(10)
                continue
            people = sum(n["agents"] for n in p["nations"])
            say(f"Scenario {job['id']}: someone's what-if world, {people:,} simulated people, {p['months']} months")
            t0 = time.time()
            try:
                out = run_scenario(p, WK, dev, lambda m: call(server, "/api/v1/scenarios/progress", dict(key=key, id=job["id"], month=m), timeout=20))
            except torch.cuda.OutOfMemoryError:
                torch.cuda.empty_cache()
                say("Ran out of GPU memory on that scenario; it will go to another volunteer.")
                time.sleep(60)
                continue
            code, r = call(server, "/api/v1/scenarios/result", dict(key=key, id=job["id"], out=out), timeout=300)
            if code == 200:
                done += 1
                say(f"Scenario done in {time.time() - t0:.0f}s. {done} piece{'s' if done != 1 else ''} this session.")
            else:
                say(f"Scenario result not accepted: {r.get('error', code)}")
            continue
        if job.get("kind") == "world":
            import world_kernel as WK
            err = WK.check_world_job(job.get("payload"))
            if err:
                say(f"Refused world job {job.get('id')}: {err}")
                time.sleep(10)
                continue
            p = job["payload"]
            piece = p.get("piece") if isinstance(p.get("piece"), str) and p["piece"].replace(".", "").replace("L", "").isdigit() else None
            resumed = False
            if piece and isinstance(p.get("resume"), str):
                # a detailed piece this device ran last month: carry on from its own saved state
                rkey, _, ep = p["resume"].partition("@")
                sp = os.path.join(PIECES, f"{piece}.b64")
                if rkey == piece and os.path.exists(sp) and open(sp + ".epoch").read().strip() == ep:
                    p = dict(p, state=open(sp).read())
                    resumed = True
            people = sum(n["agents"] for n in p["nations"])
            level = f"{p.get('level')} detail, " if p.get("level") else ""
            say(f"World job {job['id']}: {level}{len(p['nations'])} {'regions' if piece else 'nations'}, {people:,} simulated people, {p['days']} days")
            t0 = time.time()
            call(server, "/api/v1/heartbeat", dict(key=key, status="running"), timeout=10)
            try:
                out = WK.run_shard(p, dev)
            except torch.cuda.OutOfMemoryError:
                torch.cuda.empty_cache()
                say("Ran out of GPU memory on that world job; it will go to another volunteer.")
                time.sleep(60)
                continue
            secs = time.time() - t0
            if piece:
                # keep the detailed piece here; only its numbers go back over the network
                os.makedirs(PIECES, exist_ok=True)
                sp = os.path.join(PIECES, f"{piece}.b64")
                open(sp + ".tmp", "w").write(out["state"]); os.replace(sp + ".tmp", sp)
                open(sp + ".epoch", "w").write(job["id"][1:].split(".")[0])
                out = dict(nations=out["nations"], resumed=resumed)
                for f in os.listdir(PIECES):              # forget pieces not run for a few months
                    fp = os.path.join(PIECES, f)
                    try:
                        if time.time() - os.path.getmtime(fp) > 3 * 3600:
                            os.remove(fp)
                    except OSError:
                        pass
            code, r = hand_in(server, "/api/v1/world/result", dict(key=key, job=job["id"], out=out, secs=secs), timeout=300)
            if code == 200:
                done += 1
                adv = f" The world moved on to the next month." if r.get("world_advanced") else ""
                say(f"Done in {secs:.0f}s ({r.get('month')}). {done} piece{'s' if done != 1 else ''} this session.{adv}")
            else:
                say(f"World result not accepted: {r.get('error', code)}")
            if a.once:
                break
            continue
        p, err = check_job(job, K.RANGES)
        if err:
            say(f"Refused job {job.get('id')}: {err}")
            continue
        if a.max_agents and p["agents"] > a.max_agents:
            say(f"Job {job['id']} needs {p['agents']:,} people (over --max-agents); leaving it for a bigger GPU")
            time.sleep(30)
            continue
        scale = max(1, math.ceil(total / p["agents"]))
        say(f"Job {job['id']}: {p['agents']:,} simulated people, {K.BURN + K.MEASURE} days")
        t0 = time.time()
        call(server, "/api/v1/heartbeat", dict(key=key, status="running"), timeout=10)
        try:
            K.MEET["mode"] = p["meet"]
            out = K.run_once(p["theta"], p["seed"], data, scale, dev, p["min_agents"])
        except torch.cuda.OutOfMemoryError:
            torch.cuda.empty_cache()
            say("Ran out of GPU memory on that job; restart with --max-agents 200000")
            time.sleep(30)
            continue
        secs = time.time() - t0
        out = {k: out[k] for k in ("log_rude", "stress", "irr", "leave", "civ")}
        code, r = hand_in(server, f"/api/v1/jobs/{job['id']}/result", dict(key=key, out=out, secs=secs), timeout=120)
        if code == 200:
            done += 1
            note = f" ({r['note']})" if r.get("note") else ""
            say(f"Done in {secs:.0f}s. {done} piece{'s' if done != 1 else ''} this session{note}")
        else:
            say(f"Result not accepted: {r.get('error', code)}")
        if a.once:
            break
    say("Stopped.")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        say("Stopped.")
