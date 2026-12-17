#!/usr/bin/env python3
"""
小米真机 (HyperOS / Android) USB ADB 通话信令与受控接听实验桥接器（Windows / macOS / Linux 通用）。
仅依赖 Python 3 标准库 + 本机 adb，不采用任何运营商呼叫转移或中间虚拟号码。

诚实边界声明：
- `--check`：只读检测真机型号、HyperOS 版本、原生小爱通话包、呼叫转移状态、默认拨号角色与本机蓝牙音频端点。
- `--observe`：安全只读监听真实蜂窝来电状态（RINGING / OFFHOOK / IDLE）及当前音频路由，不自动接听或挂断。
- `--enable-control`：受控实验开关，命中本地分流规则后可通过 ADB 自动接听/挂断真实来电，并接收工作台遥控指令。
- 音频说明：ADB 仅提供通话信令与控制，不传输蜂窝语音 PCM；双向语音需配合系统原生能力或已验证的蓝牙 HFP 音频链路。
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
import uuid

CALL_STATE_NAMES = {0: "IDLE", 1: "RINGING", 2: "OFFHOOK"}
PEER_ID = "xiaomi-adb-bridge"


def find_adb(explicit_path=""):
    candidates = []
    if explicit_path:
        candidates.append(explicit_path)
    which_adb = shutil.which("adb")
    if which_adb:
        candidates.append(which_adb)
    for env_key in ("ANDROID_HOME", "ANDROID_SDK_ROOT"):
        root = os.environ.get(env_key, "")
        if root:
            candidates.append(os.path.join(root, "platform-tools", "adb.exe" if os.name == "nt" else "adb"))
    if os.name == "nt":
        local_app = os.environ.get("LOCALAPPDATA", "")
        if local_app:
            candidates.append(os.path.join(local_app, "Android", "Sdk", "platform-tools", "adb.exe"))
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    return ""


class AdbClient:
    def __init__(self, adb_path, serial=""):
        self.adb = adb_path
        self.serial = serial

    def _base_cmd(self):
        cmd = [self.adb]
        if self.serial:
            cmd.extend(["-s", self.serial])
        return cmd

    def run(self, args, timeout=5.0):
        try:
            proc = subprocess.run(
                self._base_cmd() + list(args),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout,
            )
            return proc.returncode, proc.stdout.strip(), proc.stderr.strip()
        except Exception as exc:
            return -1, "", str(exc)

    def shell(self, *args, timeout=5.0):
        return self.run(["shell", *args], timeout=timeout)

    def list_devices(self):
        code, out, err = self.run(["devices", "-l"], timeout=5.0)
        if code != 0:
            return [], err
        devices = []
        for line in out.splitlines()[1:]:
            line = line.strip()
            if not line:
                continue
            parts = line.split()
            if len(parts) >= 2:
                devices.append({"serial": parts[0], "state": parts[1], "raw": line})
        return devices, ""

    def get_prop(self, name):
        _, out, _ = self.shell("getprop", name, timeout=3.0)
        return out.strip()

    def get_device_info(self):
        brand = self.get_prop("ro.product.brand") or "Unknown"
        market = self.get_prop("ro.product.marketname") or self.get_prop("ro.product.model") or "Android"
        model = self.get_prop("ro.product.model") or market
        android_ver = self.get_prop("ro.build.version.release") or "?"
        sdk = self.get_prop("ro.build.version.sdk") or "?"
        hyperos = self.get_prop("ro.mi.os.version.name") or self.get_prop("ro.miui.ui.version.name") or ""
        os_ver = f"{hyperos} (Android {android_ver} / SDK {sdk})".strip() if hyperos else f"Android {android_ver} (SDK {sdk})"
        label = market if market.lower().startswith(brand.lower()) else f"{brand} {market}".strip()
        return {
            "brand": brand,
            "model": model,
            "marketName": market,
            "deviceModel": label,
            "osVersion": os_ver,
            "androidRelease": android_ver,
            "sdk": sdk,
            "hyperos": hyperos,
        }

    def read_call_snapshot(self):
        """Read current cellular call state, incoming number, forwarding flag, and audio route."""
        _, reg_out, _ = self.shell("dumpsys", "telephony.registry", timeout=3.5)
        states = [int(m) for m in re.findall(r"mCallState=(\d)", reg_out)]
        # Prefer OFFHOOK(2) > RINGING(1) > IDLE(0) across dual-SIM slots
        state = 2 if 2 in states else (1 if 1 in states else 0)

        incoming = ""
        for m in re.finditer(r"mCallIncomingNumber=([^\r\n,]+)", reg_out):
            val = m.group(1).strip()
            if val and val.lower() not in ("null", "none", ""):
                incoming = val
                break

        forwarding_flags = re.findall(r"mCallForwarding=(true|false)", reg_out, flags=re.I)
        call_forwarding = any(f.lower() == "true" for f in forwarding_flags) if forwarding_flags else None

        _, tel_out, _ = self.shell("dumpsys", "telecom", timeout=3.5)
        if not incoming and state in (1, 2):
            m_tel = re.search(r"Handle:\s*tel:([+\d\-*#]+)", tel_out)
            if m_tel:
                incoming = m_tel.group(1).strip()

        route = ""
        # Android 17 / HyperOS 4 format: Entering audio route: AudioRoute[Type=TYPE_EARPIECE, ...
        a17_routes = re.findall(r"AudioRoute\[Type=TYPE_(EARPIECE|SPEAKER|BLUETOOTH[A-Z_]*|WIRED_HEADSET)", tel_out, flags=re.I)
        raw_r = a17_routes[-1].upper() if a17_routes else ""
        if not raw_r:
            m_route = re.search(r"Current audio route(?:\s*is)?:\s*([A-Z_]+)", tel_out, flags=re.I)
            if not m_route:
                m_route = re.search(r"route:\s*(EARPIECE|SPEAKER|BLUETOOTH|WIRED_HEADSET)", tel_out, flags=re.I)
            if m_route:
                raw_r = m_route.group(1).upper()
        if raw_r:
            if raw_r.startswith("BLUETOOTH"):
                route = "蓝牙耳机/HFP"
            else:
                route_map = {
                    "EARPIECE": "手机听筒",
                    "SPEAKER": "免提扬声器",
                    "WIRED_HEADSET": "有线耳机",
                }
                route = route_map.get(raw_r, raw_r)

        carriers = list(dict.fromkeys(re.findall(r"mOperatorAlphaLong=([^,\}\r\n]+)", reg_out)))
        carriers = [c.strip() for c in carriers if c.strip() and c.strip().lower() != "null"]

        return {
            "state": state,
            "stateName": CALL_STATE_NAMES.get(state, "UNKNOWN"),
            "number": incoming,
            "callForwarding": call_forwarding,
            "audioRoute": route,
            "carriers": carriers,
        }

    def answer_call(self):
        for key in ("KEYCODE_HEADSETHOOK", "KEYCODE_CALL"):
            code, out, err = self.shell("input", "keyevent", key, timeout=3.0)
            combined = f"{out} {err}"
            if code == 0 and "SecurityException" not in combined and "INJECT_EVENTS" not in combined:
                return True, f"input keyevent {key}"
        return False, "ADB 按键被拦截（需在手机开发者选项开启「USB 调试（安全设置）」）"

    def end_call(self):
        code, out, err = self.shell("input", "keyevent", "KEYCODE_ENDCALL", timeout=3.0)
        combined = f"{out} {err}"
        if code == 0 and "SecurityException" not in combined and "INJECT_EVENTS" not in combined:
            return True, "input keyevent KEYCODE_ENDCALL"
        return False, "ADB 挂断被拦截（需在手机开发者选项开启「USB 调试（安全设置）」）"

    def toggle_speaker_via_ui(self, want_speaker=True):
        """Best-effort HyperOS InCallUI speakerphone toggle using uiautomator + tap; always verified by dumpsys."""
        snap = self.read_call_snapshot()
        currently_speaker = snap.get("audioRoute") == "免提扬声器"
        if snap.get("audioRoute") == ("免提扬声器" if want_speaker else "手机听筒"):
            return True, f"当前已是 {snap['audioRoute']}"
        if not currently_speaker and not want_speaker:
            return False, "当前路由无法确认为免提，请在手机上切换听筒"
        self.shell("input", "keyevent", "KEYCODE_WAKEUP", timeout=2.0)
        for attempt in range(2):
            if attempt > 0:
                time.sleep(0.6)
            code, _, _ = self.shell("uiautomator", "dump", "/data/local/tmp/shield_ui.xml", timeout=4.0)
            if code != 0:
                continue
            _, xml_text, _ = self.shell("cat", "/data/local/tmp/shield_ui.xml", timeout=3.0)
            patterns = (
                r'<node[^>]+(?:text|content-desc)="[^"]*(?:免提|扬声器|Speaker)[^"]*"[^>]+bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"',
                r'<node[^>]+bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"[^>]+(?:text|content-desc)="[^"]*(?:免提|扬声器|Speaker)[^"]*"',
                r'<node[^>]+resource-id="[^"]*speaker[^"]*"[^>]+bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"',
                r'<node[^>]+bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"[^>]+resource-id="[^"]*speaker[^"]*"',
            )
            m = None
            for pat in patterns:
                m = re.search(pat, xml_text, re.I)
                if m:
                    break
            if not m:
                continue
            x1, y1, x2, y2 = map(int, m.groups())
            cx, cy = (x1 + x2) // 2, (y1 + y2) // 2
            tcode, tout, terr = self.shell("input", "tap", str(cx), str(cy), timeout=3.0)
            if tcode != 0 or "SecurityException" in (tout + terr):
                return False, "点击免提被拦截，请手动点手机上的「免提」"
            time.sleep(0.45)
            after = self.read_call_snapshot()
            return after.get("audioRoute") == ("免提扬声器" if want_speaker else "手机听筒"), f"tap ({cx},{cy}) -> 观测路由={after.get('audioRoute') or '未知'}"
        return False, "通话界面未读到免提按钮，请手动点一下手机屏幕上的「免提」"

    def request_route(self, route_label):
        """Best-effort Telecom route toggle; always verify actual route via dumpsys."""
        want_speaker = "免提" in route_label
        if "免提" in route_label or "听筒" in route_label:
            return self.toggle_speaker_via_ui(want_speaker=want_speaker)
        return False, "蓝牙路由请在手机通话界面或系统蓝牙设置中切换"


class LocalAPI:
    def __init__(self, server):
        self.base = server.rstrip("/")
        self.client = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def request(self, path, payload=None, timeout=3.0):
        data = None if payload is None else json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            self.base + path,
            data=data,
            headers={"Content-Type": "application/json"},
        )
        with self.client.open(req, timeout=timeout) as response:
            result = json.load(response)
        if not result.get("ok"):
            raise RuntimeError(result.get("error", "Local API failed"))
        return result

    def route(self, phone, preview=True):
        return self.request("/api/triage", {"phone": phone, "preview": preview})["data"]

    def event(self, name, call_id, payload):
        result = self.request(
            "/api/signal",
            {
                "from": "caller",
                "peer": PEER_ID,
                "callId": call_id,
                "type": name,
                "payload": payload,
            },
        )
        print(f"[Bridge -> Web] {name} | owners={result.get('recipientCount', 0)}")
        return result.get("recipientCount", 0)


def check_windows_bt_audio():
    if os.name != "nt":
        return []
    try:
        proc = subprocess.run(
            [
                "powershell",
                "-NoProfile",
                "-Command",
                "[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); "
                "Get-PnpDevice -Class AudioEndpoint -Status OK -ErrorAction SilentlyContinue | "
                "Select-Object -ExpandProperty FriendlyName",
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=5.0,
        )
        if proc.returncode != 0:
            return []
        lines = [ln.strip() for ln in proc.stdout.splitlines() if ln.strip()]
        return [ln for ln in lines if re.search(r"hands-free|bluetooth|xiaomi|mi\s|redmi|ag audio", ln, re.I)]
    except Exception:
        return []


def run_check(adb_path, serial, server_url):
    print("=== 灵盾代接 · 小米真机 ADB 环境自检 ===")
    print(f"ADB 路径: {adb_path or '未找到 (请安装 platform-tools 或传入 --adb)'}")

    api_ok = False
    try:
        health = LocalAPI(server_url).request("/api/health")
        api_ok = True
        print(f"本地服务: 在线 ({server_url}) | peers={health.get('peers')}")
    except Exception as exc:
        print(f"本地服务: 未连接 ({server_url} -> {exc})")

    bt_endpoints = check_windows_bt_audio()
    print(f"本机蓝牙 Hands-Free 音频端点: {bt_endpoints if bt_endpoints else '未检测到（如需电脑采集/播回音频，请先将手机蓝牙配对本电脑）'}")

    if not adb_path:
        print("\n[结论] 未检测到 adb，请先安装 Android Platform-Tools 或指定 --adb 路径。")
        return 2

    adb = AdbClient(adb_path, serial)
    devices, err = adb.list_devices()
    if err:
        print(f"ADB 执行异常: {err}")
        return 2
    online = [d for d in devices if d["state"] == "device"]
    unauthorized = [d for d in devices if d["state"] == "unauthorized"]
    if unauthorized:
        print("检测到未授权设备。仅向可信电脑临时授权 USB 调试。")
    if not online:
        print("当前未检测到已授权在线设备。")
        print("\n连接小米真机步骤：")
        print("  1. 小米手机：设置 -> 我的设备 -> 全部参数与信息 -> 连续点击「OS 版本」7 次开启开发者模式")
        print("  2. 设置 -> 更多设置 -> 开发者选项 -> 开启「USB 调试」")
        print("  3. 用数据线连到本电脑，临时授权本电脑，再重新运行本命令。")
        return 1

    if (not serial and len(online) > 1) or (serial and not any(d["serial"] == serial for d in online)):
        print("请用 --serial 指定一台已授权的在线测试机。")
        return 2
    if not serial:
        adb.serial = online[0]["serial"]
    info = adb.get_device_info()
    print(f"\n已连接设备: {info['deviceModel']}")
    print(f"系统版本:   {info['osVersion']}")

    # Check native XiaoAi AI Call packages
    _, pkgs_out, _ = adb.shell("pm", "list", "packages", timeout=5.0)
    ai_pkgs = [
        pkg for pkg in ("com.xiaomi.aiasst.service", "com.miui.voiceassist", "com.android.incallui")
        if f"package:{pkg}" in pkgs_out
    ]
    print(f"系统原生通话/小爱包: {ai_pkgs if ai_pkgs else '未检出标准包名（请人工在手机设置搜索「AI 通话 / 小爱通话」）'}")

    _, role_out, _ = adb.shell("cmd", "role", "get-role-holders", "android.app.role.DIALER", timeout=3.0)
    print(f"当前默认电话应用: {role_out or '无法读取'}")

    snap = adb.read_call_snapshot()
    cf_text = (
        "指示值为 False，不能据此排除所有条件呼转"
        if snap["callForwarding"] is False
        else "开启 (True · 警告：请先关闭运营商呼叫转移！)"
        if snap["callForwarding"] is True
        else "未从 dumpsys 读出，请另行核对运营商侧设置"
    )
    print(f"运营商网络: {' / '.join(snap['carriers']) if snap['carriers'] else '未读出'}")
    print(f"呼叫转移状态: {cf_text}")
    print(f"当前通话状态: {snap['stateName']} | 最近音频路由: {snap['audioRoute'] or '待机/未暴露'}")

    _, auto_ans_val, _ = adb.shell("settings", "get", "system", "com.xiaomi.aiasst.call.autoAnswer", timeout=3.0)
    if not auto_ans_val or auto_ans_val == "null":
        _, auto_ans_val, _ = adb.shell("settings", "get", "global", "com.xiaomi.aiasst.call.autoAnswer", timeout=3.0)
    print(f"原生小爱自动接听开关 (com.xiaomi.aiasst.call.autoAnswer): {auto_ans_val or '未读出'}")

    print("\n下一步建议：")
    print(f"  1. 确认机主工作台已打开 ({server_url})")
    print(f"  2. 只读实时监看真机来电同步（当前立即可跑）：python mvp/bridge-poc/xiaomi_adb_bridge.py --observe")
    print(f"  3. 如需开启 ADB 零呼转自动接听：先在手机打开「USB 调试（安全设置）」，再运行 --enable-control --delay 2.0")
    return 0 if api_ok else 1


def start_sse_command_listener(api, adb, enable_control, stop_event):
    """Maintain loopback-only /api/events?role=bridge SSE connection for status & dashboard commands."""
    url = f"{api.base}/api/events?role=bridge&peer={PEER_ID}"

    def loop():
        while not stop_event.is_set():
            try:
                req = urllib.request.Request(url, headers={"Accept": "text/event-stream"})
                with api.client.open(req, timeout=60) as resp:
                    event_name = ""
                    for raw_line in resp:
                        if stop_event.is_set():
                            break
                        line = raw_line.decode("utf-8", errors="ignore").strip()
                        if line.startswith("event:"):
                            event_name = line[6:].strip()
                        elif line.startswith("data:") and event_name == "signal":
                            try:
                                msg = json.loads(line[5:].strip())
                            except Exception:
                                continue
                            mtype = msg.get("type", "")
                            payload = msg.get("payload") or {}
                            if not enable_control:
                                print(f"[SSE] 收到工作台指令 {mtype}，当前为只读 --observe 模式，已忽略。")
                                continue
                            if mtype == "owner_bridge_hangup":
                                ok, detail = adb.end_call()
                                print(f"[Control] 执行真机挂断: ok={ok} ({detail})")
                            elif mtype == "owner_bridge_takeover":
                                route_req = str(payload.get("route") or "免提扬声器")
                                ok, detail = adb.request_route(route_req)
                                print(f"[Control] 真机接管路由请求({route_req}): ok={ok} ({detail})")
                                snap = adb.read_call_snapshot()
                                if snap.get("audioRoute") and msg.get("callId"):
                                    try:
                                        api.event("hfp_route", msg["callId"], {"route": snap["audioRoute"]})
                                    except Exception:
                                        pass
            except Exception as exc:
                if not stop_event.is_set():
                    print(f"[SSE] 桥接频道重连中... ({exc})")
                    stop_event.wait(2.5)

    t = threading.Thread(target=loop, daemon=True)
    t.start()
    return t


def run_bridge_loop(adb, api, enable_control, delay_sec, hybrid_audio=False, auto_speaker=False):
    info = adb.get_device_info()
    print(f"=== 小米真机桥接已启动 ===")
    print(f"设备: {info['deviceModel']} | 系统: {info['osVersion']}")
    print(f"模式: {'受控自动接听/挂断 (--enable-control)' if enable_control else '安全只读监看 (--observe)'}")
    print(f"音频模式: {'ADB 控呼 + 电脑声学耦合实验 (--hybrid-audio)' if hybrid_audio else '仅信令/控制（不含蜂窝语音 PCM）'}")
    print("按 Ctrl+C 退出。\n")

    stop_event = threading.Event()
    start_sse_command_listener(api, adb, enable_control, stop_event)

    prev_state = 0
    active_call_id = ""
    active_phone = ""
    last_route = ""
    answer_timer = None
    ring_ts = 0.0
    answer_ts = 0.0

    def cancel_answer_timer():
        nonlocal answer_timer
        if answer_timer:
            answer_timer.cancel()
            answer_timer = None

    def mask_num(n):
        digits = re.sub(r"\D", "", str(n or ""))
        if len(digits) == 11:
            return digits[:3] + "****" + digits[-4:]
        return n or "未知号码"

    try:
        while True:
            snap = adb.read_call_snapshot()
            st = snap["state"]
            num = snap["number"] or active_phone or "未知号码(系统未暴露)"
            route = snap["audioRoute"]

            # IDLE -> RINGING
            if st == 1 and prev_state != 1:
                cancel_answer_timer()
                active_call_id = uuid.uuid4().hex
                active_phone = snap["number"] or ""
                last_route = route
                ring_ts = time.time()
                answer_ts = 0.0
                print(f"[Phone] 真机来电振铃: {mask_num(num)} | mCallForwarding={snap['callForwarding']}")
                try:
                    api.event(
                        "hfp_ringing",
                        active_call_id,
                        {
                            "phone": num,
                            "deviceModel": info["deviceModel"],
                            "osVersion": info["osVersion"],
                            "bridgeType": "xiaomi_adb",
                            "controllable": bool(enable_control),
                            "hybridAudio": bool(hybrid_audio),
                            "audioConnected": False,
                            "audioRoute": route,
                        },
                    )
                except Exception as exc:
                    print("[Warn] 上报振铃失败:", exc)

                if enable_control:
                    try:
                        triage = api.route(active_phone or "未知号码", preview=False)
                        action = triage.get("action") or "manual"
                        print(f"[Triage] 分流策略={action} | 理由={triage.get('reason', '')}")
                    except Exception as exc:
                        action = "manual"
                        print("[Warn] 本地分流不可用，保留手机原有来电处理:", exc)

                    if action == "auto_reject_blacklist":
                        ok, detail = adb.end_call()
                        print(f"[Control] 命中黑名单，自动拒接: ok={ok} ({detail})")
                    elif action == "ai_answer":
                        call_token = active_call_id

                        def do_auto_answer():
                            cur = adb.read_call_snapshot()
                            if cur["state"] == 1 and active_call_id == call_token:
                                ok, detail = adb.answer_call()
                                print(f"[Control] {delay_sec:.1f}s 到期，执行真机自动接听: ok={ok} ({detail})")

                        answer_timer = threading.Timer(max(0.2, delay_sec), do_auto_answer)
                        answer_timer.daemon = True
                        answer_timer.start()

            # RINGING/IDLE -> OFFHOOK (confirmed answered!)
            elif st == 2 and prev_state != 2:
                cancel_answer_timer()
                if not active_call_id:
                    active_call_id = uuid.uuid4().hex
                answer_ts = time.time()
                pickup_ms = int((answer_ts - ring_ts) * 1000) if ring_ts else 0
                if enable_control and auto_speaker:
                    time.sleep(0.55)
                    sp_ok, sp_msg = adb.toggle_speaker_via_ui(want_speaker=True)
                    print(f"[Control] 自动开启手机免提: ok={sp_ok} ({sp_msg})")
                    route = adb.read_call_snapshot().get("audioRoute") or route
                last_route = route
                print(f"[Phone] 真机确认接通 (OFFHOOK): {mask_num(num)} | 振铃到接通={pickup_ms}ms | 路由={route or '未知'}")
                try:
                    api.event(
                        "hfp_answered",
                        active_call_id,
                        {
                            "phone": num,
                            "deviceModel": info["deviceModel"],
                            "osVersion": info["osVersion"],
                            "bridgeType": "xiaomi_adb",
                            "controllable": bool(enable_control),
                            "hybridAudio": bool(hybrid_audio),
                            "audioConnected": False,
                            "audioRoute": route,
                        },
                    )
                except Exception as exc:
                    print("[Warn] 上报接通失败:", exc)

            # Audio route change during active call
            elif st == 2 and route and route != last_route and active_call_id:
                last_route = route
                print(f"[Phone] 观测到路由切换 -> {route}")
                try:
                    api.event("hfp_route", active_call_id, {"route": route})
                except Exception:
                    pass

            # RINGING/OFFHOOK -> IDLE (ended)
            elif st == 0 and prev_state != 0:
                cancel_answer_timer()
                if active_call_id:
                    dur_s = round(time.time() - answer_ts, 1) if answer_ts else 0.0
                    reason = f"真机通话已挂断（时长 {dur_s}s）" if prev_state == 2 else "真机未接听/对方已挂断"
                    print(f"[Phone] {reason}: {mask_num(num)}")
                    try:
                        api.event("hfp_ended", active_call_id, {"phone": num, "reason": reason})
                    except Exception as exc:
                        print("[Warn] 上报挂断失败:", exc)
                active_call_id = ""
                active_phone = ""
                last_route = ""
                ring_ts = 0.0
                answer_ts = 0.0

            prev_state = st
            time.sleep(0.35)
    except KeyboardInterrupt:
        print("\n已停止小米真机桥接。")
    finally:
        cancel_answer_timer()
        stop_event.set()


def run_simulate(api, delay_sec):
    call_id = uuid.uuid4().hex
    print("=== 模拟小米真机桥接协议测试（无物理手机）===")
    api.event(
        "hfp_ringing",
        call_id,
        {
            "phone": "010-0000-0815",
            "deviceModel": "小米真机模拟 · ADB 协议测试",
            "osVersion": "HyperOS (模拟)",
            "bridgeType": "xiaomi_adb_sim",
            "controllable": False,
            "audioConnected": False,
            "simulated": True,
        },
    )
    time.sleep(1.2)
    if not api.event(
        "hfp_answered",
        call_id,
        {
            "phone": "010-0000-0815",
            "deviceModel": "小米真机模拟 · ADB 协议测试",
            "osVersion": "HyperOS (模拟)",
            "bridgeType": "xiaomi_adb_sim",
            "controllable": False,
            "audioConnected": False,
            "audioRoute": "手机听筒",
            "simulated": True,
        },
    ):
        raise SystemExit("未检测到机主工作台在线，请先打开 http://localhost:8765/")
    try:
        time.sleep(max(2.0, delay_sec))
        api.event("hfp_route", call_id, {"route": "免提扬声器"})
        time.sleep(1.0)
    finally:
        api.event("hfp_ended", call_id, {"phone": "010-0000-0815", "reason": "模拟桥接通话结束", "simulated": True})


def main():
    parser = argparse.ArgumentParser(description="小米真机 USB ADB 来电状态与受控接听实验桥接器（无呼转，不含蜂窝音频 PCM）")
    parser.add_argument("--server", default="http://127.0.0.1:8765", help="本地灵盾代接服务地址")
    parser.add_argument("--adb", default="", help="手动指定 adb 可执行文件路径")
    parser.add_argument("--serial", default="", help="多台设备时指定 adb 序列号")
    parser.add_argument("--delay", type=float, default=1.5, help="受控模式下自动接听延时（秒）")
    parser.add_argument("--hybrid-audio", action="store_true", help="实验模式：接通后由电脑工作台播报 AI 神经语音并开启电脑麦克风实时对话")
    parser.add_argument("--auto-speaker", action="store_true", help="受控模式下接通后尝试自动点击手机免提按钮（需开启 USB 调试-安全设置）")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="诊断小米真机连接、HyperOS、呼转状态与本机蓝牙端点（默认）")
    mode.add_argument("--simulate", action="store_true", help="发送模拟振铃/接通/切路由/挂断事件测试工作台")
    mode.add_argument("--observe", action="store_true", help="只读实时监看小米真机来电与音频路由")
    mode.add_argument("--enable-control", action="store_true", help="受控实验：启用真机 ADB 自动接听、黑名单拒接与工作台遥控挂断")
    args = parser.parse_args()

    api = LocalAPI(args.server)
    if args.simulate:
        api.request("/api/health")
        run_simulate(api, args.delay)
        return

    adb_path = find_adb(args.adb)
    if not args.observe and not args.enable_control:
        sys.exit(run_check(adb_path, args.serial, args.server))

    if not adb_path:
        raise SystemExit("未找到 adb，请先安装 Android Platform-Tools 或传入 --adb 路径。")

    api.request("/api/health")
    adb = AdbClient(adb_path, args.serial)
    devices, err = adb.list_devices()
    if err:
        raise SystemExit(f"ADB 执行失败: {err}")
    online = [d for d in devices if d["state"] == "device"]
    if not online:
        raise SystemExit("未检测到已授权的在线小米设备，请先运行 --check 查看连接指引。")
    if (not adb.serial and len(online) > 1) or (adb.serial and not any(d["serial"] == adb.serial for d in online)):
        raise SystemExit("请用 --serial 指定一台已授权的在线测试机。")
    if not adb.serial:
        adb.serial = online[0]["serial"]

    run_bridge_loop(adb, api, args.enable_control, args.delay, hybrid_audio=args.hybrid_audio, auto_speaker=args.auto_speaker)


if __name__ == "__main__":
    main()
