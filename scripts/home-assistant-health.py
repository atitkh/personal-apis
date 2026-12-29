#!/usr/bin/env python3
"""Sends the phone's health values from Home Assistant to the hub (POST /hub/health): steps, distance and floors by the hour, everything else by
the day. Run every hour or so; it works out the last days again each time, and the hub replaces what it has.

- Counters start again at midnight. An hour is what they grew by, never less than nothing.
- A sensor keeps its last value for weeks (energy, heart rate). Only a value that changed counts, on the day it changed.
- Days are cut in Home Assistant's time zone; the hours are sent in UTC and the hub cuts them where Atit was.

Config: the one of home-assistant-source.py, with the same token.
--all also brings over the long-term statistics since the first ones, once (home-assistant-statistics.mjs, needs node 22 or newer).
Prints counts only, never a value.
"""
import json
import subprocess
import sys
import urllib.parse
from datetime import datetime, time, timedelta, timezone
from importlib import import_module
from pathlib import Path
from zoneinfo import ZoneInfo

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python3 -I leaves it out
source = import_module("home-assistant-source")  # the config path, curl() and the times

FIRST = datetime(2026, 10, 7, tzinfo=timezone.utc)  # the phone sent no health values before
DAYS = 2  # full days before today
BATCH = 1000
# sensor.<device>_<name>: measure
HOURS = {"health_steps": "steps", "walking_running_distance": "distance", "flights_climbed": "floors"}
COUNTERS = ["active_energy", "resting_energy", "exercise_time"]  # the highest of the day is the day
RANGES = ["heart_rate"]  # lowest and highest
LATEST = ["sleep_duration", "core_sleep", "deep_sleep", "rem_sleep", "awake", "in_bed", "resting_heart_rate", "heart_rate_variability",
          "blood_oxygen", "respiratory_rate", "weight"]
SENSORS = [*HOURS, *COUNTERS, *RANGES, *LATEST]


def number(s):
    try:
        v = float(s)
    except (TypeError, ValueError):
        return None
    return v if v == v and abs(v) != float("inf") else None


def changes(rows):
    """Rows (time, value) whose value is not the one before. The first is what was there already."""
    last = rows[0][1] if rows else None
    for t, v in rows[1:]:
        if v != last:
            yield t, v
        last = v


def growth(rows, zone):
    """What a counter grew by at each change. A little less on the same day is a correction, not a new start."""
    if not rows:
        return
    top, day = rows[0][1], rows[0][0].astimezone(zone).date()
    for t, v in changes(rows):
        today = t.astimezone(zone).date()
        if v < top and (today != day or v < top / 2):
            yield t, v
            top = v
        elif v > top:
            yield t, v - top
            top = v
        day = today


def spread(rows):
    """The new values in hourly (time, lowest, highest) rows, where the value from before is still one of the two."""
    carried = None
    out = []
    before = None
    for t, low, high in rows:
        if low == high:
            known = low == carried or (carried is None and (before is None or before[0] <= low <= before[1]))
            if not known:
                out.append((t, low))
            carried = low
        else:
            out += [(t, v) for v in (low, high) if v != carried]
            carried = None
        before = (low, high)
    return out


def hours_of(measure, unit, rows, zone):
    out = {}
    for t, amount in growth(rows, zone):
        at = t.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
        out[at] = out.get(at, 0) + amount
    return [{"at": source.iso(at), "measure": measure, "value": round(v, 5), "unit": unit} for at, v in out.items()]


def days_of(measure, unit, new, zone):
    by_date = {}
    for t, v in new:
        by_date.setdefault(t.astimezone(zone).date().isoformat(), []).append(v)
    out = []
    for date, values in by_date.items():
        d = {"date": date, "measure": measure, "value": max(values) if measure in COUNTERS else values[-1], "unit": unit}
        if measure in RANGES:
            d.update(low=min(values), high=max(values))
        out.append(d)
    return out


def recent(base, token, prefix, since, now):
    """Sensor name: (unit, rows) from the history. The first row is the state at `since`."""
    query = urllib.parse.urlencode({"filter_entity_id": ",".join(prefix + s for s in SENSORS), "end_time": source.iso(now), "significant_changes_only": "0"})
    out = {}
    for rows in source.curl(f"{base}/api/history/period/{urllib.parse.quote(source.iso(since))}?{query}", token):
        if rows:
            unit = next((u for r in rows if (u := (r.get("attributes") or {}).get("unit_of_measurement"))), None)
            values = [(source.when(r["last_updated"]), number(r["state"])) for r in rows]
            out[rows[0]["entity_id"][len(prefix):]] = (unit, [(t, v) for t, v in values if v is not None])
    return out


def statistics(base, token, prefix, until):
    """Sensor name: hourly rows { start, state, min, max } from the first ones to `until`."""
    asked = {"url": base, "token": token, "start": source.iso(FIRST), "end": source.iso(until), "ids": [prefix + s for s in SENSORS]}
    r = subprocess.run(["node", str(Path(__file__).with_name("home-assistant-statistics.mjs"))], input=json.dumps(asked), capture_output=True, text=True)
    if r.returncode:
        raise SystemExit(r.stderr.strip()[:200] or "statistics: failed")
    return {k[len(prefix):]: [{**x, "at": datetime.fromtimestamp(x["start"] / 1000, timezone.utc)} for x in v] for k, v in json.loads(r.stdout).items()}


def read(cfg, ha, everything):
    base = (ha.get("url") or ha.get("base_url")).rstrip("/")
    prefix = f"sensor.{cfg['device']}_"
    zone = ZoneInfo(source.curl(f"{base}/api/config", ha["token"])["time_zone"])
    now = datetime.now(timezone.utc)
    since = datetime.combine(now.astimezone(zone).date() - timedelta(days=DAYS), time(), zone)

    hours, days = [], []
    history = recent(base, ha["token"], prefix, since, now)
    if everything:
        for name, rows in statistics(base, ha["token"], prefix, since).items():
            unit = history.get(name, (None,))[0]
            states = [(x["at"], x["state"]) for x in rows if x["state"] is not None]
            if name in HOURS:
                hours += hours_of(HOURS[name], unit, states, zone)
            elif states:
                days += days_of(name, unit, changes(states), zone)
            else:
                days += days_of(name, unit, spread([(x["at"], x["min"], x["max"]) for x in rows if x["min"] is not None]), zone)
    for name, (unit, rows) in history.items():
        if name in HOURS:
            hours += hours_of(HOURS[name], unit, rows, zone)
        else:
            days += days_of(name, unit, changes(rows), zone)
    return hours, days


def main():
    cfg = json.loads(source.CONFIG.read_text())
    ha = json.loads(Path(cfg["home_assistant"]).expanduser().read_text())
    hours, days = read(cfg, ha, "--all" in sys.argv)
    total = {"stored": 0, "unchanged": 0, "rejected": 0}
    for field, rows in (("hours", hours), ("days", days)):
        for i in range(0, len(rows), BATCH):
            out = source.curl(f"{cfg['hub'].rstrip('/')}/hub/health", cfg["token"], {field: rows[i:i + BATCH]})
            for k in total:
                total[k] += out[k]
    print(f"{len(hours)} hours and {len(days)} days read:", ", ".join(f"{v} {k}" for k, v in total.items()))


if __name__ == "__main__":
    main()
