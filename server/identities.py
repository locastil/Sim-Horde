"""
People with identities: the simulated people up close, each with a lasting self.

Every simulated person is a few numbers in the kernel (a temperament, stress, irritation, connection). This gives the
ones you meet on the globe a life around those numbers: an age, work, a household, a home town. The details are
invented, drawn at random from the real make-up of where they are (age structure, the kinds of work people do,
household sizes, how many are out of work), the same way every time for the same spot, so a person stays who they
are. Their mood, stress and connection are not invented: they are one of the simulation's own people, read from the
live world each month.

Nothing here identifies anyone real. There are no names; a person is a code, a home town and a few facts, and the
site labels them as simulated and invented.

Used by the coordinator (/api/v1/people) and by talk.py, which lets these people do the talking.
Data: world/identity_data.json (identity_data() below fetches it once: World Bank age structure and employment by
sector), world/family.json (household size, living alone), world/local.json (town names).
"""
import base64, json, math, os, random, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "world", "identity_data.json")
UA = {"User-Agent": "SimHorde/1.0 (identities; https://sim-horde.org)"}
CELL = 24                     # spots are 1/24 of a degree (2.5 arc-minutes, the population grid's own cells)

JOBS = {"agri": ["farmer", "farm worker", "fisher", "herder", "fruit picker", "rice grower"],
        "ind": ["factory worker", "builder", "electrician", "mechanic", "welder", "machine operator", "plumber", "carpenter", "miner", "textile worker"],
        "srv": ["nurse", "teacher", "shopkeeper", "bus driver", "taxi driver", "cook", "office clerk", "cleaner", "security guard",
                "software developer", "accountant", "hairdresser", "delivery rider", "salesperson", "waiter", "call-centre worker",
                "doctor", "pharmacist", "market trader", "warehouse worker", "care worker", "bank teller", "librarian", "police officer"]}


def identity_data():
    """Age structure and work by sector for every country (World Bank), fetched once and kept for 90 days."""
    if os.path.exists(DATA) and time.time() - os.path.getmtime(DATA) < 90 * 86400:
        return json.load(open(DATA, encoding="utf-8"))
    out = {}
    for key, ind in (("kids", "SP.POP.0014.TO.ZS"), ("old", "SP.POP.65UP.TO.ZS"), ("agri", "SL.AGR.EMPL.ZS"),
                     ("ind", "SL.IND.EMPL.ZS"), ("srv", "SL.SRV.EMPL.ZS")):
        try:
            req = urllib.request.Request(f"https://api.worldbank.org/v2/country/all/indicator/{ind}?format=json&per_page=20000&mrnev=1", headers=UA)
            d = json.loads(urllib.request.urlopen(req, timeout=120).read())
            for r in d[1] or []:
                if r.get("value") is not None and r.get("countryiso3code"):
                    out.setdefault(r["countryiso3code"], {})[key] = r["value"]
        except Exception as e:
            print(f"(identity data, {ind}: {e})", flush=True)
    if out:
        with open(DATA, "w", encoding="utf-8") as f:
            json.dump(out, f)
    return out


class People:
    def __init__(self, world):
        self.W = world
        self.data = identity_data()
        try:
            self.family = json.load(open(os.path.join(HERE, "world", "family.json"), encoding="utf-8"))["countries"]
        except (OSError, ValueError, KeyError):
            self.family = {}
        self.towns = {}                                  # ISO3 -> {(lat, lon) degree cell: [(name, lat, lon, pop)]}
        try:
            for t in json.load(open(os.path.join(HERE, "world", "local.json"), encoding="utf-8")).get("towns", []):
                name, lat, lon, pop, iso = t[:5]
                if iso and name:
                    self.towns.setdefault(iso, {}).setdefault((math.floor(lat), math.floor(lon)), []).append((name, lat, lon, pop))
        except (OSError, ValueError):
            pass
        self._state = {}                                 # shard -> (epoch, arrays)

    # ---- the simulation's own people
    def arrays(self, i):
        e = self.W.w["epoch"]
        hit = self._state.get(i)
        if hit and hit[0] == e:
            return hit[1]
        import numpy as np
        try:
            b64 = open(self.W.shard_state_path(i)).read()
        except OSError:
            return None
        tag = "f16v1:"
        a = np.frombuffer(base64.b64decode(b64[len(tag):]), dtype="<f2").astype("float32")
        n = len(a) // 4
        arr = dict(trait=a[:n], stress=a[n:2 * n], irr=a[2 * n:3 * n], conn=a[3 * n:])
        self._state[i] = (e, arr)
        return arr

    def agent(self, c, k):
        """Person k (any number) of country c: their temperament, stress, irritation and connection this month."""
        N = self.W.w["nations"]
        for i, shard in enumerate(self.W.w["shards"]):
            if c in shard:
                off = sum(N[x]["agents"] for x in shard[:shard.index(c)])
                arr = self.arrays(i)
                if arr is None:
                    return None
                j = off + k % max(1, N[c]["agents"])
                if j >= len(arr["stress"]):
                    return None
                return {key: float(v[j]) for key, v in arr.items()}
        return None

    def mood(self, c, a):
        """That person's own happiness, by the kernel's rule (with the country's hardship and how hostile run-ins were)."""
        n = self.W.w["nations"][c]
        f = self.W.drive(c, n["feat"])
        p = self.W.pressure(n)
        hostile = 1.0 - (n["last"] or {}).get("civ", 0.88)
        hard = 1.6 * (a["stress"] - 0.5) + 0.7 * a["irr"] + 3.0 * (hostile - 0.12) + 0.9 * f["pov"] + 0.3 * f["unemp"] + 1.2 * p["stress"]
        try:
            import world_kernel as WK
            k = WK.SHAPE.get("k", 0)
            if k > 0 and hard > 0:
                hard = math.log1p(k * hard) / k
        except Exception:
            pass
        happy = 10 / (1 + math.exp(-(0.55 + 1.3 * (a["conn"] - 0.5) - hard)))
        leave = 1 / (1 + math.exp(-(-11.2 + 2.0 * a["stress"] + f["pov"] + p["leave"])))
        return happy, 1 - (1 - leave) ** 365

    # ---- the invented life around them
    def town(self, iso, lat, lon):
        best, bd = None, 1e9
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for name, la, lo, pop in self.towns.get(iso, {}).get((math.floor(lat) + dy, math.floor(lon) + dx), []):
                    d = ((lo - lon) * math.cos(lat * math.pi / 180)) ** 2 + (la - lat) ** 2
                    if d < bd:
                        bd, best = d, name
        return best if bd < 0.6 ** 2 else None

    def person(self, c, lat, lon, k=0):
        N = self.W.w["nations"]
        if c not in N or not N[c].get("last"):
            return None
        r, q = math.floor((90 - lat) * CELL), math.floor((lon + 180) * CELL)
        seed = (r * 100003 + q) * 131 + k
        rnd = random.Random(seed)
        a = self.agent(c, rnd.getrandbits(40))
        if a is None:
            return None
        happy, leave = self.mood(c, a)
        D, fam, life = self.data.get(c, {}), self.family.get(c, {}), N[c].get("life") or {}
        kids, old = D.get("kids", 25.0), D.get("old", 9.0)
        adults = max(1.0, 100 - kids)
        if rnd.random() < old / adults:
            age = 65 + int(rnd.expovariate(1 / 9.0)) % 30
        else:
            span = 47
            age = 18 + int(span * rnd.random() ** (1.0 + kids / 40))      # younger countries: more young adults
        unemp = (life.get("unemp") or 6.0) / 100
        if age >= 65:
            work = "retired" if rnd.random() < 0.8 else None
        elif age < 24 and rnd.random() < 0.4:
            work = "student"
        else:
            work = None
        if work is None:
            if rnd.random() < 0.22:
                work = "looking after the family at home"
            elif rnd.random() < unemp:
                work = "out of work, looking for a job"
            else:
                sh = [D.get("agri", 20.0), D.get("ind", 22.0), D.get("srv", 58.0)]
                sec = rnd.choices(["agri", "ind", "srv"], sh)[0]
                work = rnd.choice(JOBS[sec])
        hh, alone = fam.get("hh_size") or 3.5, (fam.get("alone") or 12.0) / 100
        if age >= 22 and rnd.random() < alone * (1.6 if age >= 65 else 1.0):
            home = "lives alone"
        else:
            others = max(1, round(rnd.expovariate(1 / max(0.6, hh - 1)) + 0.4))
            who = []
            if age >= 25 and rnd.random() < 0.7:
                who.append("partner")
            kids_n = max(0, others - len(who) - (1 if age < 30 and rnd.random() < 0.5 else 0))
            if age < 30 and rnd.random() < 0.5:
                who.append("parents")
            if 25 <= age < 62 and kids_n:
                who.append(f"{kids_n} {'child' if kids_n == 1 else 'children'}")
            elif age >= 62 and kids_n:
                who.append("their grown children" if kids_n > 1 else "a grown child")
            elif kids_n:
                who.append(f"{kids_n} other{'s' if kids_n > 1 else ''}")
            home = "lives with " + (", ".join(who[:-1]) + " and " + who[-1] if len(who) > 1 else who[0] if who else "family")
        how = ("doing well" if happy >= 7.5 else "getting by" if happy >= 5.5 else "struggling" if happy >= 3.5 else "having a very hard time")
        notes = []
        if a["stress"] > 1.0:
            notes.append("under a lot of stress")
        if a["conn"] > 0.62:
            notes.append("close to the people around them")
        elif a["conn"] < 0.38:
            notes.append("often feels alone")
        if a["irr"] > 0.6:
            notes.append("on edge lately")
        if leave > 0.12:
            notes.append("thinking about moving abroad")
        pid = "P" + format(seed & 0xFFFFFFFFFF, "x").upper()[-7:]
        return dict(id=pid, country=N[c]["name"], near=self.town(c, lat, lon), age=age, work=work, home=home,
                    happiness=round(happy, 1), stress=round(a["stress"], 2), connection=round(a["conn"], 2),
                    how=how, notes=notes, month=self.W.date(),
                    note="Simulated. Age, work and home are invented from the real make-up of the area; mood, stress and "
                         "connection are one of the simulation's own people this month.")

    def near(self, num, lat, lon, n=3):
        c = next((code for code, x in self.W.w["nations"].items() if str(x.get("num")) == str(num) or code == num), None)
        if not c:
            return []
        with self.W.lock:
            return [p for p in (self.person(c, lat, lon, k) for k in range(n)) if p]
