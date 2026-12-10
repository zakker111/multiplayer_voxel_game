#!/usr/bin/env python3
"""Deterministic Dev Mode tank playthrough on the `?devtest=1` hook.

Builds at the workshop, boards as driver, reads the hull bar, fires both guns
inside and outside their arcs, applies each armour source, and wrecks the tank
for the at-range debris view. Prints raw evidence and saves screenshots.
"""
import base64, io, json, time, urllib.request

WD = "http://127.0.0.1:4444"
URL = "http://127.0.0.1:5174/?mode=dev&devtest=1"
SESFILE = "/tmp/dev-tank-session"
SHOTS = "/tmp/tank-play"
sleep = lambda ms: time.sleep(ms / 1000)

def call(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(WD + path, data=data, method=method,
                                 headers={"Content-Type": "application/json"} if data else {})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())

def new_session():
    v = call("POST", "/session", {"capabilities": {"alwaysMatch": {
        "browserName": "firefox", "moz:firefoxOptions": {"args": ["-headless"]}}}})
    return v["value"]["sessionId"]

SES = None

def js(script):
    return call("POST", f"/session/{SES}/execute/sync", {"script": script, "args": []}).get("value")

def shot(name):
    b64 = call("GET", f"/session/{SES}/screenshot")["value"]
    open(f"{SHOTS}/{name}.png", "wb").write(base64.b64decode(b64))
    print("SHOT", f"{SHOTS}/{name}.png", flush=True)

def dev(expr):
    return js(f"return window.__voxelDev.{expr};")

def hud():
    return js("return document.body.innerText;")

def hull_bar():
    return js("""const e=document.querySelector('[aria-label=\\"Vehicle hull\\"]');
        return e ? {now:Number(e.getAttribute('aria-valuenow')), max:Number(e.getAttribute('aria-valuemax'))} : null;""")

def hud_line():
    t = hud()
    for line in t.split("\n"):
        if line.startswith("TANK "):
            return line
    return None

def snap(tag):
    s = dev("snapshot()")
    t = s.get("tank") or {}
    out = {
        "tag": tag, "seat": s.get("seat"), "hp": t.get("hp"), "wreck": t.get("wreck"),
        "cannon": t.get("cannonRounds"), "mg": t.get("mgRounds"),
        "turretYaw": t.get("turretYaw"), "turretPitch": t.get("turretPitch"),
        "mgYaw": t.get("mgYaw"), "mgPitch": t.get("mgPitch"),
        "hullBar": hull_bar(), "hud": hud_line(),
    }
    print(json.dumps(out), flush=True)
    return s

def main():
    global SES
    SES = new_session()
    open(SESFILE, "w").write(SES)
    call("POST", f"/session/{SES}/url", {"url": URL})
    for _ in range(60):
        try:
            if js("return !!window.__voxelDev"):
                break
        except Exception:
            pass
        sleep(500)
    else:
        raise SystemExit("devtest hook did not install")
    for _ in range(30):
        if js("return /Workshop \\d+m away/.test(document.body.innerText)"):
            break
        sleep(500)
    sleep(800)
    print("HOOK READY", flush=True)

    print("SPEC", json.dumps(dev("snapshot().spec")), flush=True)
    s = dev("build()")
    print("BUILD", json.dumps({"hp": s["tank"]["hp"], "cannon": s["tank"]["cannonRounds"],
          "mg": s["tank"]["mgRounds"], "stock": dev("workshop().stock")}), flush=True)

    dev("seat('driver')")
    sleep(600)
    snap("driver-boarded")
    shot("dev-driver-boarded")

    # ---- cannon, debris at range ----
    dev("aim(window.__voxelDev.snapshot().tank.yaw, -0.03)")
    dev("fire()")
    sleep(1200)
    snap("cannon-1")
    shot("dev-cannon-debris")

    # ---- cooldown: a second shot inside 3 s must not spend a round ----
    before = dev("snapshot()")["tank"]["cannonRounds"]
    dev("fire()")
    print("COOLDOWN", json.dumps({"before": before, "afterImmediate": dev("snapshot()")["tank"]["cannonRounds"]}), flush=True)
    sleep(3200)
    dev("fire()")
    print("CANNON_AFTER_3S", dev("snapshot()")["tank"]["cannonRounds"], flush=True)

    # ---- cannon arc and pitch clamps ----
    s = snap("driver")
    hull = s["tank"]["yaw"]
    spec = s["spec"]["cannon"]
    for label, yaw in (("right", hull + 2.0), ("left", hull - 2.0)):
        a = dev(f"aim({yaw}, 0)")
        print("ARC_CANNON", label, json.dumps({"asked": yaw, "got": a["yaw"], "limit": hull + (spec["arc"] / 2 if label == "right" else -spec["arc"] / 2)}), flush=True)
    for label, pitch in (("up", 1.3), ("down", -1.3)):
        a = dev(f"aim({hull}, {pitch})")
        print("PITCH_CANNON", label, json.dumps({"asked": pitch, "got": a["pitch"]}), flush=True)

    dev("aim(window.__voxelDev.snapshot().tank.yaw + 0.6, 0)")
    snap("cannon-arc")

    # ---- armour rules ----
    for source, raw in (("smallArms", 60), ("grenade", 120), ("mortar", 90), ("cannon", 300)):
        s = dev(f"damage('{source}', {raw})")
        print("ARMOUR", source, raw, "->", s["tank"]["hp"], flush=True)
    sleep(400)
    snap("hull-510")
    shot("dev-hull-510")

    # ---- MG seat, wider arc ----
    dev("seat('passenger')")
    sleep(500)
    s = snap("passenger-boarded")
    hull = s["tank"]["yaw"]
    spec = s["spec"]["mg"]
    a = dev(f"aim({hull + 2.0}, 0)")
    print("ARC_MG", json.dumps({"asked": hull + 2.0, "got": a["yaw"], "limit": hull + spec["arc"] / 2}), flush=True)
    for label, pitch in (("up", 1.3), ("down", -1.3)):
        a = dev(f"aim({hull}, {pitch})")
        print("PITCH_MG", label, json.dumps({"asked": pitch, "got": a["pitch"], "min": spec["minPitch"], "max": spec["maxPitch"]}), flush=True)
    dev("fire()")
    sleep(300)
    print("MG_AMMO", dev("snapshot()")["tank"]["mgRounds"], flush=True)
    shot("dev-mg-seat")
    snap("mg-fired")

    # ---- wreck and at-range debris ----
    dev("seat('driver')")
    sleep(300)
    for _ in range(2):
        s = dev("damage('cannon', 300)")
        print("WRECK_HIT", json.dumps({"hp": s["tank"]["hp"], "wreck": s["tank"]["wreck"]}), flush=True)
    sleep(600)
    snap("wrecked")
    dev("viewWreck(28)")
    sleep(900)
    shot("dev-wreck-range")
    print("WRECK_VIEW", json.dumps(js("return {seat:window.__voxelDev.snapshot().seat, wreck:window.__voxelDev.snapshot().tank.wreck, player:window.__voxelDev.snapshot().player}")), flush=True)

    print("DONE", flush=True)

if __name__ == "__main__":
    main()
