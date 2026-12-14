"""
Kind of government by country (Regimes of the World, V-Dem, via Our World in Data, CC BY), saved to
world/regimes.json. restart_background.bat runs this, so the running world can take the real kind of government for
the countries it started without (Dec 5-14, 2026 the download read nothing; see world_engine.regime_fix).
"""
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from world_data import fetch_regime

if __name__ == "__main__":
    try:
        got = fetch_regime()
    except Exception as e:
        print(f"Kind of government: the download failed ({e}); nothing changed")
        sys.exit(0)
    if len(got) < 100:
        print(f"Kind of government: only {len(got)} countries came back; nothing changed")
        sys.exit(0)
    out = os.path.join(HERE, "regimes.json")
    with open(out + ".tmp", "w") as f:
        json.dump(dict(source="Regimes of the World (V-Dem), via Our World in Data, CC BY", fetched=time.strftime("%Y-%m-%d"),
                       regime={k: list(v) for k, v in got.items()}), f)
    os.replace(out + ".tmp", out)
    print(f"Kind of government: {len(got)} countries")
