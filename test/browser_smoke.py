#!/usr/bin/env python3
"""
Skyfield browser smoke test (Playwright).

Starts the zero-dependency server, opens the game in headless Chromium, and
plays with real keyboard, mouse and touch input: walking, sprinting, taking
off, climbing, gliding, diving, singing, collecting a light, landing, changing
the mood and wind, opening photo mode and (on GPU) the phone layout.

Usage:
    python test/browser_smoke.py              # auto: Metal on macOS, else software
    python test/browser_smoke.py --software   # force SwiftShader (CI / any OS)
    CHROME=/path/to/chrome python test/browser_smoke.py

Needs: pip install playwright && playwright install chromium
"""
import argparse
import asyncio
import math
import os
import platform
import re
import subprocess
import sys
import time
from pathlib import Path

from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent
IPHONE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"
)
METAL_ARGS = ["--use-gl=angle", "--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"]
SOFTWARE_ARGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]


class Report:
    def __init__(self):
        self.failures = []
        self.passed = 0

    def check(self, condition, message):
        if condition:
            self.passed += 1
            print(f"    ok   {message}")
        else:
            self.failures.append(message)
            print(f"    FAIL {message}")
        return bool(condition)


async def get_state(page):
    return await page.evaluate("() => (window.Skyfield && window.Skyfield.getState) ? window.Skyfield.getState() : null")


async def wait_for(page, predicate, timeout=90.0, interval=0.2, label="condition"):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        last = await get_state(page)
        if last is not None and predicate(last):
            return last
        await asyncio.sleep(interval)
    raise TimeoutError(f"Timed out waiting for {label}; last state: {str(last)[:300]}")


async def hold(page, keys, seconds):
    for key in keys:
        await page.keyboard.down(key)
    try:
        await asyncio.sleep(seconds)
    finally:
        for key in reversed(keys):
            await page.keyboard.up(key)


def start_server():
    proc = subprocess.Popen(
        ["node", "server.js", "--port", "0"],
        cwd=ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        line = proc.stdout.readline()
        match = re.search(r"http://127\.0\.0\.1:(\d+)/", line)
        if match:
            return proc, f"http://127.0.0.1:{match.group(1)}"
    proc.terminate()
    raise RuntimeError("server.js did not report a listening URL")


def make_browser_args(software):
    if software:
        return SOFTWARE_ARGS
    return METAL_ARGS if platform.system() == "Darwin" else []


async def desktop_playthrough(browser, base, report, software, shots):
    mode = "software" if software else "gpu"
    viewport = {"width": 480, "height": 270} if software else {"width": 1280, "height": 720}
    quality = "minimal" if software else "medium"
    context = await browser.new_context(viewport=viewport)
    page = await context.new_page()
    console_errors = []
    page.on("console", lambda m: console_errors.append(m.text[:300]) if m.type == "error" else None)
    page.on("pageerror", lambda e: console_errors.append(f"pageerror: {e}"))
    url = f"{base}/?test=1&quality={quality}&seed=371&mute=1"
    print(f"  [desktop/{mode}] {url} ({viewport['width']}x{viewport['height']})")
    await page.goto(url, wait_until="domcontentloaded")
    st = await wait_for(page, lambda s: s.get("ready") and s.get("started"), timeout=120, label="game start")
    await asyncio.sleep(0.6)
    st = await get_state(page)
    report.check(st["seed"] == 371 and st["quality"] == quality and st["mood"] == "golden", "starts on seed 371 in golden hour at the requested quality")
    report.check(st["hudVisible"] and not st["veilVisible"] and st["started"], "loading veil is gone and the HUD is showing")
    report.check(st["stats"]["chunks"] > 0 and st["stats"]["blades"] > 0 and st["stats"]["pending"] == 0, "terrain chunks and grass are fully streamed")
    report.check(st["errors"] == [], "no runtime errors after start")
    report.check(st["renderScale"] == 1 and st["settings"]["music"] == 0.7, "test mode keeps render scale fixed and piano volume defaults to 70%")
    report.check((st.get("audio") or {}).get("ctxState") == "none", "audio stays silent in the muted test start")
    await page.screenshot(path=str(shots / f"desktop-{mode}-01-start.png"))

    # ---- Walking -----------------------------------------------------
    start = st["player"]
    await page.keyboard.down("w")
    await asyncio.sleep(2.4)
    walked = await get_state(page)
    splats_walking = await page.evaluate("() => Array.from(Skyfield.game.interaction.active).reduce((a, b) => a + b, 0)")
    walk_label = await page.inner_text("#stateLabel")
    await page.keyboard.up("w")
    dist = math.hypot(walked["player"]["x"] - start["x"], walked["player"]["z"] - start["z"])
    report.check(dist > 2.2, f"holding W walks across the field ({dist:.1f} m)")
    report.check(walked["player"]["grounded"] and walked["player"]["speed"] > 2.2, "traveller is grounded and moving under their own power")
    report.check(walk_label in ("WALKING", "RUNNING"), f"HUD reports on-foot state ({walk_label.title()})")
    report.check(splats_walking >= 1, "footsteps leave persistent splats in the grass field")
    report.check(len(walked["hint"]) > 8, "contextual hint is showing")
    await asyncio.sleep(0.3)

    # ---- Sprinting ---------------------------------------------------
    await page.keyboard.down("Shift")
    await page.keyboard.down("w")
    await asyncio.sleep(1.6)
    ran = await get_state(page)
    run_label = await page.inner_text("#stateLabel")
    await page.keyboard.up("Shift")
    await page.keyboard.up("w")
    report.check(ran["player"]["grounded"] and ran["player"]["speed"] > 5.4, f"Shift sprints ({ran['player']['speed']:.1f} m/s)")
    report.check(run_label == "RUNNING", "HUD switches to Running while sprinting")
    await asyncio.sleep(0.3)

    # ---- Jump and take off -------------------------------------------
    await page.keyboard.down("w")
    await page.keyboard.down("Space")
    await asyncio.sleep(0.35)
    early = await get_state(page)
    report.check(not early["player"]["grounded"], "Space jumps off the ground")
    await asyncio.sleep(1.7)
    flying = await get_state(page)
    hint_flying = flying["hint"].lower()
    report.check(flying["player"]["flying"] and not flying["player"]["grounded"], "holding Space after the jump takes wing")
    report.check(flying["player"]["altitude"] > 1.2, f"traveller climbs above the hills ({flying['player']['altitude']:.1f} m up)")
    report.check(flying["player"]["energy"] < 99, f"climbing spends energy ({flying['player']['energy']:.1f})")
    report.check("glide" in hint_flying, "flight hint explains rising, diving and gliding")
    await page.screenshot(path=str(shots / f"desktop-{mode}-02-flying.png"))

    # ---- Keep climbing ------------------------------------------------
    before_climb_energy = flying["player"]["energy"]
    before_climb_y = flying["player"]["y"]
    await asyncio.sleep(1.3)
    climbed = await get_state(page)
    report.check(climbed["player"]["flying"] and climbed["player"]["y"] > before_climb_y + 1.0, "continued holding climbs higher")
    report.check(climbed["player"]["energy"] < before_climb_energy - 8, "continued climbing keeps draining energy")

    # ---- Glide --------------------------------------------------------
    await page.keyboard.up("Space")
    glide_energy = climbed["player"]["energy"]
    glide_lights = climbed["player"]["lights"]
    # Poll rather than sleeping a fixed time: software renderers can advance
    # the simulation slower than wall-clock time.
    glided = None
    for _ in range(70):
        await asyncio.sleep(0.2)
        candidate = await get_state(page)
        if not candidate["player"]["flying"] or candidate["player"]["vy"] < 0.45:
            glided = candidate
            break
    if glided is None:
        glided = await get_state(page)
    energy_delta = glided["player"]["energy"] - glide_energy
    lights_gained = glided["player"]["lights"] - glide_lights
    report.check(glided["player"]["flying"] and not glided["player"]["grounded"], "releasing Space keeps the traveller gliding")
    report.check(-5.0 < glided["player"]["vy"] < 0.6, f"glide settles into a gentle sink ({glided['player']['vy']:.2f} m/s)")
    report.check(lights_gained > 0 or abs(energy_delta) < 1.2, "gliding does not spend energy (motes may refill it)")
    await page.screenshot(path=str(shots / f"desktop-{mode}-03-glide.png"))

    # ---- Dive ---------------------------------------------------------
    await page.keyboard.down("Shift")
    dived = None
    for _ in range(40):
        await asyncio.sleep(0.2)
        candidate = await get_state(page)
        if not candidate["player"]["flying"] or candidate["player"]["vy"] < -5.0:
            dived = candidate
            break
    if dived is None:
        dived = await get_state(page)
    await page.keyboard.up("Shift")
    report.check(dived["player"]["flying"] and dived["player"]["vy"] < -4.0, f"Shift dives ({dived['player']['vy']:.1f} m/s down)")
    report.check(dived["player"]["speed"] > 13.0, f"diving is fast ({dived['player']['speed']:.1f} m/s)")
    await page.keyboard.up("w")
    await asyncio.sleep(0.3)

    # ---- Singing to the field -----------------------------------------
    before_sing = await page.evaluate("() => ({ count: Skyfield.game._singCount, active: Array.from(Skyfield.game.interaction.active).reduce((a, b) => a + b, 0) })")
    await page.keyboard.press("e")
    await asyncio.sleep(0.45)
    after_sing = await page.evaluate("() => ({ count: Skyfield.game._singCount, active: Array.from(Skyfield.game.interaction.active).reduce((a, b) => a + b, 0) })")
    report.check(after_sing["count"] == before_sing["count"] + 1 and after_sing["active"] >= 8, "E sings to the field and sends a ring of grass splats")

    # ---- Collect a light mote -----------------------------------------
    before_mote = await get_state(page)
    placed = await page.evaluate(
        """() => {
          const g = Skyfield.game;
          const m = g.motes.motes[0];
          if (!m) return false;
          const p = g.player;
          p.x = m.x; p.z = m.z; p.y = m.y - 1.0;
          p.grounded = false; p.flying = true; p.airTime = 1; p.jumpTime = 1;
          p.vx = 0; p.vy = 0; p.vz = 0; p.energy = 40;
          return true;
        }"""
    )
    report.check(bool(placed), "a light mote is present near the traveller")
    if placed:
        await asyncio.sleep(0.7)
        after_mote = await get_state(page)
        report.check(after_mote["player"]["lights"] == before_mote["player"]["lights"] + 1, "flying through a light mote gathers it")
        report.check(after_mote["player"]["energy"] > 55, f"the mote refills wing energy ({after_mote['player']['energy']:.0f})")
        report.check("light" in (await page.inner_text("#lightsLabel")).lower(), "HUD light counter updates")

    # ---- Land ---------------------------------------------------------
    await page.keyboard.down("Shift")
    landed = None
    for _ in range(120):
        await asyncio.sleep(0.25)
        candidate = await get_state(page)
        if candidate["player"]["grounded"]:
            landed = candidate
            break
    await page.keyboard.up("Shift")
    report.check(landed is not None and not landed["player"]["flying"], "diving back down lands the traveller")
    if landed:
        landed_energy = landed["player"]["energy"]
        await asyncio.sleep(0.7)
        recovered = await get_state(page)
        report.check(recovered["player"]["grounded"] and recovered["player"]["altitude"] == 0, "traveller stands on the terrain after landing")
        report.check(recovered["player"]["energy"] >= landed_energy, "wing energy recovers on the ground")

    # ---- Procedural piano, mute toggle --------------------------------
    await page.keyboard.press("m")
    audio_state = None
    for _ in range(60):
        await asyncio.sleep(0.15)
        audio_state = await get_state(page)
        info = audio_state.get("audio") or {}
        if info.get("ctxState") == "running" and info.get("notes", 0) >= 2:
            break
    info = (audio_state or {}).get("audio") or {}
    report.check(info.get("ctxState") == "running", f"unmuting with M starts the AudioContext ({info.get('ctxState')})")
    report.check(info.get("notes", 0) >= 2, f"the generative piano schedules notes ({info.get('notes')})")
    report.check(info.get("family") == "warm" and info.get("chord") is not None, f"golden hour plays the warm progression ({info.get('chord')})")
    report.check(abs(info.get("musicVolume", 0) - 0.7) < 1e-6, "the piano bus starts at 70% volume")
    report.check(audio_state is not None and not audio_state["muted"], "M toggles sound back on")

    # ---- Settings panel: mood, wind, music, quality ------------------
    await page.click("#settingsBtn")
    await asyncio.sleep(0.7)
    opened = await get_state(page)
    report.check(opened["settingsOpen"], "gear button opens the settings panel")
    await page.screenshot(path=str(shots / f"desktop-{mode}-04-settings.png"))
    await page.click(".mood-option[data-mood='dusk']")
    await asyncio.sleep(0.4)
    mood = await get_state(page)
    report.check(mood["mood"] == "dusk", "choosing Dusk starts a mood transition")
    report.check("DUSK" in (await page.inner_text("#moodLabel")).upper(), "mood chip reflects the new mood")
    await page.focus("input[data-setting='wind']")
    for _ in range(5):
        await page.keyboard.press("ArrowRight")
    await asyncio.sleep(0.3)
    wind = await get_state(page)
    report.check(wind["settings"]["wind"] > 1.1, f"wind slider changes the world ({wind['settings']['wind']:.2f})")
    report.check(math.isclose(await page.evaluate("() => Skyfield.game.interaction.params.strength"), wind["settings"]["strength"], rel_tol=1e-6), "interaction parameters stay in sync with the settings")
    report.check((await page.inner_text("output[data-out='music']")) == "70%", "settings panel shows the piano music slider at 70%")
    await page.focus("input[data-setting='music']")
    for _ in range(2):
        await page.keyboard.press("ArrowLeft")
    await asyncio.sleep(0.3)
    volume = await get_state(page)
    report.check(abs(volume["settings"]["music"] - 0.6) < 1e-6, f"music slider changes the setting ({volume['settings']['music']:.2f})")
    report.check(abs((volume.get("audio") or {}).get("musicVolume", 0) - 0.6) < 1e-6, "audio engine follows the music slider")
    report.check((await page.inner_text("output[data-out='music']")) == "60%", "music readout reflects the new volume")
    await page.keyboard.press("Escape")
    await asyncio.sleep(0.7)
    closed = await get_state(page)
    report.check(not closed["settingsOpen"], "Escape closes the settings panel")
    await asyncio.sleep(2.2)

    # ---- Mood chip cycles the sky -------------------------------------
    await page.click("#moodChip")
    await asyncio.sleep(0.4)
    cycled = await get_state(page)
    report.check(cycled["mood"] == "night", f"mood chip cycles to the next mood ({cycled['mood']})")

    # ---- Night fireflies ----------------------------------------------
    await page.evaluate("Skyfield.setMood('night', true)")
    night = None
    for _ in range(40):
        await asyncio.sleep(0.2)
        night = await get_state(page)
        nw = night.get("weather") or {}
        if nw.get("fireflies", 0) > 0.9 and nw.get("firefliesVisible"):
            break
    nw = (night or {}).get("weather") or {}
    report.check(nw.get("fireflies", 0) > 0.9 and nw.get("firefliesVisible"), f"night wakes fireflies over the grass ({nw.get('fireflies')})")
    report.check(nw.get("fireflyCount", 0) > 0 and not nw.get("rainVisible"), "fireflies are quality-scaled and stay off in dry weather")
    na = (night or {}).get("audio") or {}
    report.check(na.get("family") == "night" or na.get("pendingFamily") == "night", f"piano queues the night progression family ({na.get('family')} -> {na.get('pendingFamily')})")
    await page.screenshot(path=str(shots / f"desktop-{mode}-05b-night-fireflies.png"))

    # ---- Storm rain, lightning and thunder ----------------------------
    await page.evaluate("Skyfield.setMood('storm', true)")
    storm = None
    for _ in range(40):
        await asyncio.sleep(0.2)
        storm = await get_state(page)
        sw = storm.get("weather") or {}
        if storm["mood"] == "storm" and sw.get("rain", 0) > 0.9 and sw.get("rainVisible"):
            break
    sw = (storm or {}).get("weather") or {}
    report.check(sw.get("rain", 0) > 0.9 and sw.get("rainVisible"), f"storm turns on the rain curtain ({sw.get('rain')})")
    report.check(sw.get("rainCount", 0) > 0 and not sw.get("firefliesVisible"), "rain is quality-scaled and fireflies stay away")
    report.check((storm or {}).get("audio", {}).get("family") == "storm" or (storm or {}).get("audio", {}).get("pendingFamily") == "storm", "piano queues the storm progression family")
    strikes_before = sw.get("strikes", 0)
    thunder_before = ((storm or {}).get("audio") or {}).get("thunder", 0)
    strike = await page.evaluate("Skyfield.lightning()")
    await asyncio.sleep(0.05)
    lit = await get_state(page)
    lw = lit.get("weather") or {}
    report.check(bool(strike) and strike.get("distance", 0) > 100, f"lightning strikes in the distance ({round((strike or {}).get('distance', 0))} m away)")
    report.check(lw.get("strikes") == strikes_before + 1 and lw.get("flash", 0) > 0.2, f"the strike flashes the sky ({lw.get('flash')})")
    report.check((lit.get("audio") or {}).get("thunder", 0) == thunder_before + 1, "thunder is scheduled with the flash")
    await page.screenshot(path=str(shots / f"desktop-{mode}-05c-storm.png"))
    faded = None
    for _ in range(60):
        await asyncio.sleep(0.2)
        candidate = await get_state(page)
        if (candidate.get("weather") or {}).get("flash", 0) < 0.05:
            faded = candidate
            break
    report.check(faded is not None, "the lightning flash fades quickly")
    await page.screenshot(path=str(shots / f"desktop-{mode}-05d-storm-calm.png"))

    # ---- Photo mode ---------------------------------------------------
    await page.keyboard.press("p")
    await asyncio.sleep(0.6)
    photo = await get_state(page)
    photo_class = await page.evaluate("() => document.body.classList.contains('photo')")
    report.check(photo["photo"] and photo_class, "P enters photo mode")
    await page.screenshot(path=str(shots / f"desktop-{mode}-05-photo.png"))
    await page.keyboard.press("p")
    await asyncio.sleep(0.6)
    report.check(not (await get_state(page))["photo"], "P leaves photo mode again")

    # ---- Clean console ------------------------------------------------
    final = await get_state(page)
    report.check(final["errors"] == [], "debug error list is empty")
    report.check(console_errors == [], "browser console has no errors" + (f" ({console_errors[:1]})" if console_errors else ""))
    await context.close()


async def mobile_playthrough(browser, base, report, software, shots):
    quality = "minimal" if software else "low"
    context = await browser.new_context(
        viewport={"width": 390, "height": 844},
        has_touch=True,
        is_mobile=True,
        device_scale_factor=2,
        user_agent=IPHONE_UA,
    )
    page = await context.new_page()
    errors = []
    page.on("console", lambda m: errors.append(m.text[:300]) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    print(f"  [phone] {base}/?test=1&quality={quality}&seed=371&mute=1")
    await page.goto(f"{base}/?test=1&quality={quality}&seed=371&mute=1", wait_until="domcontentloaded")
    st = await wait_for(page, lambda s: s.get("ready") and s.get("started"), timeout=120, label="phone start")
    await asyncio.sleep(0.6)
    report.check(st["touchUI"], "phone layout activates touch controls")
    report.check(st["quality"] == quality, f"phone session uses the {quality} preset")
    rects = await page.evaluate(
        """() => {
          const rect = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, opacity: +cs.opacity, display: cs.display }; };
          return { vw: innerWidth, vh: innerHeight, stick: rect('#stick'), knob: rect('#knob'), fly: rect('#flyButton'), dive: rect('#diveButton'), card: rect('.flight-card'), hint: rect('#hint'), top: rect('.hud-top'), touch: rect('#touch') };
        }"""
    )
    report.check(rects["touch"]["display"] != "none", "touch layer is visible")
    inside = lambda r: r is not None and r["left"] >= -1 and r["top"] >= -1 and r["right"] <= rects["vw"] + 1 and r["bottom"] <= rects["vh"] + 1 and r["width"] > 0 and r["height"] > 0
    report.check(all(inside(rects[k]) for k in ("stick", "fly", "dive", "card", "hint", "top")), "HUD, hints and touch controls stay inside the phone viewport")
    report.check(rects["stick"]["right"] <= rects["dive"]["left"] and rects["dive"]["right"] <= rects["fly"]["left"] and rects["fly"]["right"] <= rects["vw"], "joystick and flight buttons do not overlap")
    report.check(rects["hint"]["bottom"] <= rects["stick"]["top"] + 1 and rects["card"]["bottom"] <= rects["hint"]["top"], "flight card, hint and controls stack without overlapping")
    await page.screenshot(path=str(shots / f"phone-{quality}-01-start.png"))

    # Joystick drag with a pointer (mouse events drive the same pointer handlers).
    box = await page.locator("#stick").bounding_box()
    cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    start = st["player"]
    await page.mouse.move(cx, cy)
    await page.mouse.down()
    await page.mouse.move(cx, cy - 38, steps=4)
    await asyncio.sleep(2.0)
    walked = await get_state(page)
    await page.mouse.up()
    moved = math.hypot(walked["player"]["x"] - start["x"], walked["player"]["z"] - start["z"])
    report.check(moved > 1.2, f"dragging the joystick walks the traveller ({moved:.1f} m)")
    await asyncio.sleep(0.4)

    # Hold the Fly button: jump, then take wing.
    box = await page.locator("#flyButton").bounding_box()
    fx, fy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    await page.mouse.move(fx, fy)
    await page.mouse.down()
    await asyncio.sleep(1.9)
    airborne = await get_state(page)
    await page.mouse.up()
    report.check(airborne["player"]["flying"] and not airborne["player"]["grounded"], "holding Fly jumps and takes wing on touch")
    report.check(airborne["player"]["altitude"] > 0.8 and airborne["player"]["energy"] < 99, "phone traveller climbs and spends energy")
    hint = airborne["hint"].lower()
    report.check("fly" in hint or "glide" in hint, "phone hint describes the flight controls")
    await page.screenshot(path=str(shots / f"phone-{quality}-02-flying.png"))
    await asyncio.sleep(0.8)
    still = await get_state(page)
    report.check(still["player"]["flying"], "releasing Fly lets the traveller glide")
    report.check(still["errors"] == [] and errors == [], "no errors during the phone session" + (f" ({errors[:1]})" if errors else ""))
    await context.close()


async def persistence_playthrough(browser, base, report, shots):
    context = await browser.new_context(viewport={"width": 1280, "height": 720})
    page = await context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    await page.goto(f"{base}/?mute=1", wait_until="domcontentloaded")
    await page.wait_for_selector("#intro:not([hidden])", timeout=60000)
    await page.click("#beginBtn")
    await asyncio.sleep(1.4)
    st = await get_state(page)
    report.check(st["started"] and st["seed"] == 371 and st["mood"] == "golden", "a fresh visit starts on the default seed in golden hour")
    await hold(page, ["w"], 1.8)
    await asyncio.sleep(3.0)
    saved = await page.evaluate("() => JSON.parse(localStorage.getItem('skyfield.journey.v1') || 'null')")
    report.check(saved is not None and saved["seed"] == 371 and saved["version"] == 1, "journey is written to localStorage while walking")
    if saved:
        moved = math.hypot(saved["x"] - st["player"]["x"], saved["z"] - st["player"]["z"])
        report.check(moved > 2.0, f"saved position follows the traveller ({moved:.1f} m from spawn)")
        await page.reload(wait_until="domcontentloaded")
        await page.wait_for_selector("#intro:not([hidden])", timeout=60000)
        meta = await page.inner_text("#introMeta")
        report.check("Seed 371" in meta, "reloading restores the journey's seed")
        await page.click("#beginBtn")
        await asyncio.sleep(1.4)
        restored = await get_state(page)
        report.check(restored["restoredJourney"], "traveller is restored from the saved journey")
        d = math.hypot(restored["player"]["x"] - saved["x"], restored["player"]["z"] - saved["z"])
        report.check(d < 1.5, f"restored position matches the save ({d:.2f} m off)")
        await page.screenshot(path=str(shots / "desktop-gpu-06-restored.png"))
    report.check(errors == [], "no page errors during save and restore")
    await context.close()


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--software", action="store_true", help="force SwiftShader software rendering (slower; used in CI)")
    parser.add_argument("--gpu", action="store_true", help="force the hardware GPU path")
    parser.add_argument("--url", default="", help="use an already running server instead of starting one")
    parser.add_argument("--chrome", default=os.environ.get("CHROME", ""), help="path to a Chromium/Chrome executable")
    parser.add_argument("--headed", action="store_true", help="show the browser window")
    args = parser.parse_args()

    system = platform.system()
    software = args.software or (system != "Darwin" and not args.gpu)
    if args.gpu:
        software = False
    shots = ROOT / "test" / "artifacts"
    shots.mkdir(parents=True, exist_ok=True)

    server = None
    base = args.url.rstrip("/")
    if not base:
        server, base = start_server()
    report = Report()
    print(f"Skyfield browser smoke test — base {base}, mode {'software (SwiftShader)' if software else 'hardware GPU'}")
    try:
        async with async_playwright() as play:
            launch = {"headless": not args.headed, "args": make_browser_args(software)}
            if args.chrome:
                launch["executable_path"] = args.chrome
            browser = await play.chromium.launch(**launch)
            try:
                await desktop_playthrough(browser, base, report, software, shots)
                await mobile_playthrough(browser, base, report, software, shots)
                if not software:
                    await persistence_playthrough(browser, base, report, shots)
                else:
                    print("  [save] skipped in software mode (default quality is too heavy for SwiftShader)")
            finally:
                await browser.close()
    finally:
        if server is not None:
            server.terminate()
            try:
                server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server.kill()

    print(f"\n{report.passed} checks passed, {len(report.failures)} failed. Screenshots in {shots}")
    if report.failures:
        for failure in report.failures:
            print(f"  - {failure}")
        sys.exit(1)
    print("browser smoke test passed")


if __name__ == "__main__":
    asyncio.run(main())
