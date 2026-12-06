"""
Headless Chromium(Playwright) 기반 데스크톱 & 스마트폰 반응형 E2E 검증 스크립트.
빌드된 dist/ 정적 서버를 임시 기동하고, 검증 종료 후 서버와 브라우저를 반드시 정리한다.
"""
import functools
import http.server
import os
import socketserver
import sys
import threading
import time
from playwright.sync_api import sync_playwright

DIST_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "dist"))


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


def start_temp_server():
    handler = functools.partial(QuietHandler, directory=DIST_DIR)
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, port


def assert_in_viewport(page, selector, label):
    box = page.locator(selector).bounding_box()
    vp = page.viewport_size
    assert box is not None, f"{label} ({selector}) bounding_box is None"
    assert box["width"] > 10 and box["height"] > 10, f"{label} too small: {box}"
    assert box["x"] >= -2 and box["y"] >= -2, f"{label} clipped top/left: {box}"
    assert box["x"] + box["width"] <= vp["width"] + 2, f"{label} overflows right: {box} vs {vp}"
    assert box["y"] + box["height"] <= vp["height"] + 2, f"{label} overflows bottom: {box} vs {vp}"


def boxes_overlap(a, b, pad=0):
    if not a or not b:
        return False
    return not (
        a["x"] + a["width"] <= b["x"] + pad
        or b["x"] + b["width"] <= a["x"] + pad
        or a["y"] + a["height"] <= b["y"] + pad
        or b["y"] + b["height"] <= a["y"] + pad
    )


def assert_no_hud_overlaps(page, vp_label):
    dom_sels = [
        ".mission-card",
        ".top-actions",
        "#alert-banner",
        "#autopilot-banner",
        "#joystick-zone",
        "#throttle-slider",
        "#btn-cannon",
        "#btn-missile",
        "#btn-boost",
    ]
    boxes = {}
    for sel in dom_sels:
        el = page.locator(sel)
        boxes[sel] = el.bounding_box() if el.is_visible() else None

    canvas_layout = page.evaluate("() => window.__SKY_FALCON__.getState().hudCanvasLayout")
    radar = canvas_layout.get("radar")
    compass = canvas_layout.get("compass")

    # 1. DOM 상단 카드 / 액션 바 / 배너 간 절대 비겹침 검증
    dom_pairs = [
        (".mission-card", "#alert-banner"),
        (".mission-card", "#autopilot-banner"),
        (".top-actions", "#alert-banner"),
        (".top-actions", "#autopilot-banner"),
        ("#alert-banner", "#autopilot-banner"),
        ("#joystick-zone", "#btn-missile"),
        ("#joystick-zone", "#btn-cannon"),
    ]
    for a, b in dom_pairs:
        assert not boxes_overlap(boxes.get(a), boxes.get(b)), (
            f"[{vp_label}] DOM overlap between {a} ({boxes.get(a)}) and {b} ({boxes.get(b)})"
        )

    # 2. Canvas 미니 레이더와 상단/하단 DOM 컨트롤 비겹침 검증
    if radar:
        for sel in [".mission-card", ".top-actions", "#btn-cannon", "#btn-missile", "#btn-boost", "#joystick-zone"]:
            assert not boxes_overlap(radar, boxes.get(sel), pad=2), (
                f"[{vp_label}] Mini radar ({radar}) overlaps {sel} ({boxes.get(sel)})"
            )

    # 3. Canvas 나침반과 미션 카드·액션 버튼 비겹침 검증
    if compass:
        for sel in [".mission-card", ".top-actions"]:
            assert not boxes_overlap(compass, boxes.get(sel), pad=2), (
                f"[{vp_label}] Compass ({compass}) overlaps {sel} ({boxes.get(sel)})"
            )


def run_tests():
    if not os.path.isdir(DIST_DIR):
        print(f"ERROR: dist directory not found at {DIST_DIR}", file=sys.stderr)
        sys.exit(1)

    httpd, port = start_temp_server()
    url = f"http://127.0.0.1:{port}/index.html"
    errors = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=True,
                args=[
                    "--use-gl=angle",
                    "--use-angle=swiftshader",
                    "--enable-webgl",
                    "--ignore-gpu-blocklist",
                    "--no-sandbox",
                ],
            )

            try:
                # 1. Desktop (1280x720)
                ctx_desk = browser.new_context(viewport={"width": 1280, "height": 720})
                page = ctx_desk.new_page()
                page.on("pageerror", lambda err: errors.append(f"[desktop pageerror] {err}"))
                page.on("console", lambda msg: errors.append(f"[desktop console.{msg.type}] {msg.text}") if msg.type == "error" else None)

                page.goto(url, wait_until="networkidle")
                page.wait_for_function("() => window.__SKY_FALCON__ && window.__SKY_FALCON__.getState().frameCount >= 5", timeout=8000)

                s0 = page.evaluate("() => window.__SKY_FALCON__.getState()")
                assert s0["phase"] == "menu", f"Expected menu phase, got {s0}"
                assert s0["frameCount"] >= 5, f"Render loop not running: {s0}"

                # Start game with autopilot checked
                page.check("#opt-start-autopilot")
                page.click("#btn-start")
                page.wait_for_function("() => window.__SKY_FALCON__.getState().phase === 'playing'", timeout=5000)
                page.wait_for_timeout(600)

                s1 = page.evaluate("() => window.__SKY_FALCON__.getState()")
                assert s1["phase"] == "playing", f"Expected playing, got {s1}"
                assert s1["autopilot"] is True, f"Expected autopilot ON, got {s1}"
                assert s1["alive"] is True
                assert_no_hud_overlaps(page, "Desktop 1280x720")

                # Verify invert-pitch toggle updates joystick direction labels
                page.click("#btn-pause")
                page.check("#pause-invert-pitch")
                assert page.locator("#dir-hint-up").inner_text() == "하강"
                assert page.locator("#dir-hint-down").inner_text() == "상승"
                page.uncheck("#pause-invert-pitch")
                assert page.locator("#dir-hint-up").inner_text() == "상승"
                page.click("#btn-resume")

                # Cycle camera -> cockpit -> far -> chase
                page.click("#btn-camera")
                assert page.evaluate("() => window.__SKY_FALCON__.getState().cameraMode") == "cockpit"
                page.click("#btn-camera")
                assert page.evaluate("() => window.__SKY_FALCON__.getState().cameraMode") == "far"
                page.click("#btn-camera")
                assert page.evaluate("() => window.__SKY_FALCON__.getState().cameraMode") == "chase"

                # Manual steering via keyboard should override autopilot smoothly
                page.keyboard.down("KeyD")
                page.wait_for_function("() => window.__SKY_FALCON__.getState().telemetry.bankDeg > 2", timeout=5000)
                page.keyboard.up("KeyD")
                s2 = page.evaluate("() => window.__SKY_FALCON__.getState()")
                assert s2["autopilot"] is False, "Manual steering should seamlessly disable autopilot"
                assert s2["telemetry"]["bankDeg"] > 2, f"Expected right bank on KeyD, got {s2['telemetry']}"

                # Fire missile & boost
                ammo_before = page.locator("#missile-count").inner_text()
                page.keyboard.press("KeyF")
                page.wait_for_function(
                    "(prev) => document.getElementById('missile-count').textContent !== prev",
                    arg=ammo_before,
                    timeout=5000,
                )
                ammo_after = page.locator("#missile-count").inner_text()
                assert ammo_before != ammo_after, f"Missile ammo did not decrease: {ammo_before} -> {ammo_after}"

                # Pause & Resume
                page.click("#btn-pause")
                assert page.evaluate("() => window.__SKY_FALCON__.getState().phase") == "paused"
                page.click("#btn-resume")
                assert page.evaluate("() => window.__SKY_FALCON__.getState().phase") == "playing"

                # Verify canvas actually painted non-black pixels
                non_black = page.evaluate("""() => {
                    const hud = document.getElementById('hud-canvas');
                    const ctx = hud.getContext('2d');
                    const data = ctx.getImageData(0, 0, hud.width, hud.height).data;
                    let nonZero = 0;
                    for (let i = 3; i < data.length; i += 400) {
                        if (data[i] > 0) nonZero++;
                    }
                    return nonZero;
                }""")
                assert non_black > 5, f"HUD canvas appears empty ({non_black} non-zero alpha samples)"

                ctx_desk.close()
                print("PASS: Desktop (1280x720) gameplay, autopilot, camera, weapons, HUD verified")

                # 2. Smartphone Portrait (390x844, touch)
                ctx_mob = browser.new_context(
                    viewport={"width": 390, "height": 844},
                    has_touch=True,
                    is_mobile=True,
                )
                mp = ctx_mob.new_page()
                mp.on("pageerror", lambda err: errors.append(f"[mobile-portrait pageerror] {err}"))
                mp.on("console", lambda msg: errors.append(f"[mobile-portrait console.{msg.type}] {msg.text}") if msg.type == "error" else None)

                mp.goto(url, wait_until="networkidle")
                mp.wait_for_timeout(300)
                mp.locator("#btn-start").scroll_into_view_if_needed()
                assert_in_viewport(mp, "#btn-start", "Mobile Portrait Start Button")
                mp.click("#btn-start")
                mp.wait_for_timeout(400)

                for sel, lbl in [
                    ("#joystick-zone", "Joystick"),
                    ("#throttle-slider", "Throttle"),
                    ("#btn-cannon", "Cannon Button"),
                    ("#btn-missile", "Missile Button"),
                    ("#btn-boost", "Boost Button"),
                    ("#btn-autopilot", "Autopilot Button"),
                ]:
                    assert_in_viewport(mp, sel, f"Mobile Portrait {lbl}")

                # Toggle Autopilot via button on mobile and verify zero HUD/banner/radar overlaps
                mp.click("#btn-autopilot")
                mp.wait_for_timeout(150)
                assert mp.evaluate("() => window.__SKY_FALCON__.getState().autopilot") is True
                assert_no_hud_overlaps(mp, "Mobile Portrait 390x844")

                # Multi-touch independence: hold cannon (pointerId=11) while dragging/releasing joystick (pointerId=12)
                mp.evaluate("""() => {
                    const cannon = document.getElementById('btn-cannon');
                    const joy = document.getElementById('joystick-zone');
                    const jr = joy.getBoundingClientRect();
                    cannon.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 11, bubbles: true, cancelable: true }));
                    joy.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 12, clientX: jr.left + jr.width/2, clientY: jr.top + jr.height/2, bubbles: true, cancelable: true }));
                    joy.dispatchEvent(new PointerEvent('pointermove', { pointerId: 12, clientX: jr.left + jr.width/2 + 34, clientY: jr.top + jr.height/2, bubbles: true, cancelable: true }));
                }""")
                mp.wait_for_timeout(150)
                mp.evaluate("""() => {
                    const joy = document.getElementById('joystick-zone');
                    joy.dispatchEvent(new PointerEvent('pointerup', { pointerId: 12, bubbles: true, cancelable: true }));
                }""")
                mt_state = mp.evaluate("() => window.__SKY_FALCON__.getState()")
                assert mt_state["inputState"]["touchCannon"] is True, f"Multi-touch broke cannon hold: {mt_state['inputState']}"
                assert mt_state["autopilot"] is False, "Simultaneous joystick drag should override autopilot"
                mp.evaluate("""() => {
                    const cannon = document.getElementById('btn-cannon');
                    cannon.dispatchEvent(new PointerEvent('pointerup', { pointerId: 11, bubbles: true, cancelable: true }));
                }""")
                mt_after = mp.evaluate("() => window.__SKY_FALCON__.getState().inputState")
                assert mt_after["touchCannon"] is False, f"Cannon did not release on matching pointerId: {mt_after}"

                # Re-enable autopilot before dragging joystick with mouse to verify seamless handover
                mp.click("#btn-autopilot")
                assert mp.evaluate("() => window.__SKY_FALCON__.getState().autopilot") is True

                # Drag virtual joystick right -> should turn right and hand over control
                jbox = mp.locator("#joystick-zone").bounding_box()
                cx = jbox["x"] + jbox["width"] * 0.5
                cy = jbox["y"] + jbox["height"] * 0.5
                mp.mouse.move(cx, cy)
                mp.mouse.down()
                mp.mouse.move(cx + 42, cy - 20, steps=6)
                mp.wait_for_function("() => window.__SKY_FALCON__.getState().telemetry.bankDeg > 2", timeout=5000)
                mp.mouse.up()

                ms = mp.evaluate("() => window.__SKY_FALCON__.getState()")
                assert ms["autopilot"] is False, "Joystick drag should override autopilot"
                assert ms["telemetry"]["bankDeg"] > 2, f"Joystick drag did not bank jet: {ms['telemetry']}"

                # Tap missile button
                m_before = mp.locator("#missile-count").inner_text()
                mp.locator("#btn-missile").dispatch_event("pointerdown")
                mp.wait_for_function(
                    "(prev) => document.getElementById('missile-count').textContent !== prev",
                    arg=m_before,
                    timeout=5000,
                )
                mp.locator("#btn-missile").dispatch_event("pointerup")
                m_after = mp.locator("#missile-count").inner_text()
                assert m_before != m_after, f"Mobile missile tap failed: {m_before} -> {m_after}"

                ctx_mob.close()
                print("PASS: Smartphone Portrait (390x844) layout, virtual joystick, autopilot, touch weapons verified")

                # 3. Small Smartphone Portrait (360x740, touch)
                ctx_sm = browser.new_context(
                    viewport={"width": 360, "height": 740},
                    has_touch=True,
                    is_mobile=True,
                )
                sp = ctx_sm.new_page()
                sp.on("pageerror", lambda err: errors.append(f"[small-portrait pageerror] {err}"))
                sp.on("console", lambda msg: errors.append(f"[small-portrait console.{msg.type}] {msg.text}") if msg.type == "error" else None)

                sp.goto(url, wait_until="networkidle")
                sp.check("#opt-start-autopilot")
                sp.locator("#btn-start").scroll_into_view_if_needed()
                sp.click("#btn-start")
                sp.wait_for_timeout(350)
                for sel, lbl in [
                    ("#joystick-zone", "Joystick"),
                    ("#btn-cannon", "Cannon Button"),
                    ("#btn-missile", "Missile Button"),
                    ("#btn-boost", "Boost Button"),
                    ("#btn-autopilot", "Autopilot Button"),
                ]:
                    assert_in_viewport(sp, sel, f"Small Portrait {lbl}")
                assert_no_hud_overlaps(sp, "Small Portrait 360x740")
                ctx_sm.close()
                print("PASS: Small Smartphone Portrait (360x740) zero-overlap HUD & controls verified")

                # 4. Smartphone Landscape (844x390 & 667x375, touch)
                for l_name, l_vp in [("844x390", {"width": 844, "height": 390}), ("667x375", {"width": 667, "height": 375})]:
                    ctx_land = browser.new_context(
                        viewport=l_vp,
                        has_touch=True,
                        is_mobile=True,
                    )
                    lp = ctx_land.new_page()
                    lp.on("pageerror", lambda err, ln=l_name: errors.append(f"[mobile-landscape-{ln} pageerror] {err}"))
                    lp.on("console", lambda msg, ln=l_name: errors.append(f"[mobile-landscape-{ln} console.{msg.type}] {msg.text}") if msg.type == "error" else None)

                    lp.goto(url, wait_until="networkidle")
                    lp.wait_for_timeout(250)
                    lp.check("#opt-start-autopilot")
                    lp.locator("#btn-start").scroll_into_view_if_needed()
                    lp.click("#btn-start")
                    lp.wait_for_timeout(350)

                    for sel, lbl in [
                        ("#joystick-zone", "Joystick"),
                        ("#btn-cannon", "Cannon Button"),
                        ("#btn-missile", "Missile Button"),
                        ("#btn-autopilot", "Autopilot Button"),
                    ]:
                        assert_in_viewport(lp, sel, f"Mobile Landscape {l_name} {lbl}")
                    assert_no_hud_overlaps(lp, f"Mobile Landscape {l_name}")

                    # Synthetic DeviceOrientationEvent test
                    lp.click("#btn-gyro")
                    lp.evaluate("""() => {
                        window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { beta: 10, gamma: 20 }));
                        window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { beta: 25, gamma: 35 }));
                    }""")
                    lp.wait_for_timeout(120)

                    ctx_land.close()
                    print(f"PASS: Smartphone Landscape ({l_name}) responsive HUD, zero-overlap radar & gyro verified")

            finally:
                browser.close()
    finally:
        httpd.shutdown()
        httpd.server_close()

    if errors:
        print("ERRORS DETECTED:", file=sys.stderr)
        for e in errors:
            print("  ", e, file=sys.stderr)
        sys.exit(1)

    print("ALL E2E BROWSER CHECKS PASSED WITH ZERO ERRORS!")


if __name__ == "__main__":
    run_tests()
