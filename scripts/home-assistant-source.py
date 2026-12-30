#!/usr/bin/env python3
"""Sends the phone's positions from Home Assistant to the hub (POST /hub/locations). Run every few minutes; it reads the history since the
last time with some overlap, so nothing is lost while either side is down. The hub ignores what it has already.

Three kinds of points:
- a position the phone reported;
- an address the phone's geocoded location sensor reported, at 100 m. The hub keeps only which saved place it matches, never the text;
- "still on this Wi-Fi": at every other check-in of the phone, the last position with an accuracy of 1000 m and the access point it is on.
  The hub uses these only to see that a stay goes on (services/locationDays.js usable()).

Config (JSON, mode 600), default ~/.config/personal-hub/home-assistant-source.json:
  { "hub": "http://localhost:3000", "token": "loc_...", "device": "atits_iphone", "home_assistant": "~/.config/home-assistant/config.json" }
--all reads everything Home Assistant still keeps again, once, to fill in the past.
Prints counts only, never a position.
"""
import json
import subprocess
import sys
import urllib.parse
from datetime import datetime, timedelta, timezone
from pathlib import Path

ARGS = [a for a in sys.argv[1:] if a != "--all"]
CONFIG = Path(ARGS[0] if ARGS else "~/.config/personal-hub/home-assistant-source.json").expanduser()
STATE = Path("~/.local/state/personal-hub/home-assistant-source.json").expanduser()
OVERLAP = timedelta(hours=3)
KEPT = timedelta(days=11)  # Home Assistant keeps about 10 days
BATCH = 1000
WIFI_ACCURACY = 1000
CHECK_INS = ["ssid", "bssid", "activity", "health_steps", "battery_level", "storage", "pressure", "last_update_trigger"]
MOTION = {"Automotive": "driving", "Walking": "walking", "Running": "running", "Cycling": "cycling", "Stationary": "stationary"}


def curl(url, token, body=None):
    # The token goes in over stdin so that it shows in no process list. Home Assistant's proxy refuses Python's own client.
    args = ["curl", "-sS", "--fail-with-body", "--max-time", "60", "-K", "-", url]
    config = f'header = "Authorization: Bearer {token}"\n'
    if body is not None:
        config += 'header = "Content-Type: application/json"\ndata = ' + json.dumps(json.dumps(body)) + "\n"
    r = subprocess.run(args, input=config, capture_output=True, text=True)
    if r.returncode:
        raise SystemExit(f"{urllib.parse.urlsplit(url).path.split('/period')[0]}: request failed (curl {r.returncode})")
    return json.loads(r.stdout)


def when(s):
    return datetime.fromisoformat(s)


def iso(t):
    return t.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def main():
    cfg = json.loads(CONFIG.read_text())
    ha = json.loads(Path(cfg["home_assistant"]).expanduser().read_text())
    base = (ha.get("url") or ha.get("base_url")).rstrip("/")
    now = datetime.now(timezone.utc)
    last = when(json.loads(STATE.read_text())["until"]) if STATE.exists() and "--all" not in sys.argv else now - KEPT
    since = max(last - OVERLAP, now - KEPT)

    tracker = f"device_tracker.{cfg['device']}"
    sensor = f"sensor.{cfg['device']}_"
    geocoded = sensor + "geocoded_location"
    query = urllib.parse.urlencode({
        "filter_entity_id": ",".join([tracker, geocoded] + [sensor + c for c in CHECK_INS]),
        "end_time": iso(now), "significant_changes_only": "0",
    })
    history = curl(f"{base}/api/history/period/{urllib.parse.quote(iso(since))}?{query}", ha["token"])

    events = []
    addresses = []
    for rows in history:
        entity = rows[0]["entity_id"] if rows else ""
        if entity == geocoded:  # no check-in of its own
            addresses = rows
            continue
        for r in rows:
            events.append((when(r["last_updated"]), entity, r))
    events.sort(key=lambda e: e[0])

    # The phone sends everything at once, but Home Assistant writes the values a moment apart: one check-in
    check_ins = []
    for t, entity, r in events:
        if not check_ins or t - check_ins[-1][0] > timedelta(seconds=5):
            check_ins.append((t, []))
        check_ins[-1][1].append((t, entity, r))

    now_is = {}
    position = None
    points = []
    for t, group in check_ins:
        moved = None
        for at, entity, r in group:
            if entity == tracker:
                a = r.get("attributes") or {}
                if a.get("latitude") is not None and a.get("longitude") is not None:
                    moved = (at, a)
            else:
                v = r["state"]
                now_is[entity[len(sensor):]] = None if v in ("unknown", "unavailable", "Not Connected", "") else v
        if moved:
            position = moved[1]
        # The first rows are the state before `since`, under the time of `since`: known, but no check-in
        if t <= since + timedelta(seconds=1) or position is None:
            continue
        at = moved[0] if moved else t
        p = {"at": iso(at), "lat": position["latitude"], "lon": position["longitude"], "wifi": now_is.get("ssid"), "bssid": now_is.get("bssid")}
        if moved:
            p.update(accuracy=position.get("gps_accuracy"), altitude=position.get("altitude"), motion=MOTION.get(now_is.get("activity")))
        elif p["bssid"]:
            p["accuracy"] = WIFI_ACCURACY
        else:
            continue
        points.append({k: v for k, v in p.items() if v is not None})

    # After the positions: one of the same moment then only learns the address
    for r in addresses:
        t, at = when(r["last_updated"]), (r.get("attributes") or {}).get("Location")
        if t <= since + timedelta(seconds=1) or r["state"] in ("unknown", "unavailable", "") or not (isinstance(at, list) and len(at) == 2):
            continue
        points.append({"at": iso(t), "lat": at[0], "lon": at[1], "accuracy": 100, "address": r["state"][:300]})

    total = {"stored": 0, "duplicates": 0, "rejected": 0}
    for i in range(0, len(points), BATCH):
        out = curl(f"{cfg['hub'].rstrip('/')}/hub/locations", cfg["token"], {"points": points[i:i + BATCH]})
        for k in total:
            total[k] += out[k]
    STATE.parent.mkdir(parents=True, exist_ok=True)
    STATE.write_text(json.dumps({"until": iso(now)}))
    print(f"{len(points)} points read:", ", ".join(f"{v} {k}" for k, v in total.items()))


if __name__ == "__main__":
    main()
