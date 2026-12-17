#!/usr/bin/env python3
"""Local oFono call-state experiment. No audio capture, synthesis, or SCO control."""
import argparse
import json
import time
import urllib.request
import uuid


class LocalAPI:
    def __init__(self, server):
        self.base = server.rstrip("/")
        self.client = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def request(self, path, payload=None):
        data = None if payload is None else json.dumps(payload).encode()
        req = urllib.request.Request(self.base + path, data=data, headers={"Content-Type": "application/json"})
        with self.client.open(req, timeout=2) as response:
            result = json.load(response)
        if not result.get("ok"):
            raise RuntimeError(result.get("error", "Local API failed"))
        return result

    def route(self, phone, preview=True):
        return self.request("/api/triage", {"phone": phone, "preview": preview})["data"]["action"]

    def event(self, name, call_id, phone="", simulated=False):
        result = self.request("/api/signal", {"from": "caller", "peer": "local-bridge",
            "callId": call_id, "type": name, "payload": {"phone": phone, "simulated": simulated}})
        print(name, "owner pages reached:", result.get("recipientCount", 0))
        return result.get("recipientCount", 0)


def observe(api, control, delay):
    import dbus
    from dbus.mainloop.glib import DBusGMainLoop
    from gi.repository import GLib

    DBusGMainLoop(set_as_default=True)
    bus = dbus.SystemBus()
    manager = dbus.Interface(bus.get_object("org.ofono", "/"), "org.ofono.Manager")
    calls, modems = {}, {}

    def notify(record, kind):
        try:
            api.event(kind, record["id"], record["phone"])
        except Exception as exc:
            print("Dashboard unavailable:", exc)

    def removed(path):
        record = calls.pop(str(path), None)
        if not record:
            return
        record["watch"].remove()
        if record["active"]:
            notify(record, "hfp_ended")

    def added(modem, path, properties):
        key = str(path)
        if key in calls or str(properties.get("State")) != "incoming":
            return
        call = dbus.Interface(bus.get_object("org.ofono", path), "org.ofono.VoiceCall")
        record = calls[key] = {"id": uuid.uuid4().hex, "modem": modem, "active": False,
                              "phone": str(properties.get("LineIdentification", "")) or "未知号码"}

        def changed(prop, value):
            if str(prop) != "State" or calls.get(key) is not record:
                return
            if str(value) == "active" and not record["active"]:
                record["active"] = True
                notify(record, "hfp_answered")
            elif str(value) == "disconnected":
                removed(path)

        record["watch"] = call.connect_to_signal("PropertyChanged", changed)
        if not control or record["phone"] == "未知号码":
            return
        try:
            action = api.route(record["phone"], preview=False)
        except Exception as exc:
            print("No call control, triage unavailable:", exc)
            return

        def attempt():
            if calls.get(key) is not record or record["active"] or len(calls) != 1:
                return False
            try:
                if str(call.GetProperties().get("State")) == "incoming":
                    if action == "ai_answer":
                        call.Answer()
                    elif action == "auto_reject_blacklist":
                        call.Hangup()
            except Exception as exc:
                print("oFono action failed:", exc)
            return False

        GLib.timeout_add(max(1, int(1000 * delay)), attempt)

    def attach(path, props):
        key = str(path)
        iface = "org.ofono.VoiceCallManager"
        if key in modems or iface not in props.get("Interfaces", []):
            return
        vcm = dbus.Interface(bus.get_object("org.ofono", path), iface)
        modems[key] = [vcm.connect_to_signal("CallAdded", lambda cp, pr: added(key, cp, pr)),
                       vcm.connect_to_signal("CallRemoved", removed)]

    def detach(path):
        for handle in modems.pop(str(path), []):
            handle.remove()
        for key, record in list(calls.items()):
            if record["modem"] == str(path):
                removed(key)

    manager.connect_to_signal("ModemAdded", attach)
    manager.connect_to_signal("ModemRemoved", detach)
    for path, props in manager.GetModems():
        attach(path, props)
    print("oFono modems:", len(modems), "control:", control, "media: NOT CONNECTED")
    GLib.MainLoop().run()


def main():
    parser = argparse.ArgumentParser(description="Call state only. No phone audio or takeover.")
    parser.add_argument("--server", default="http://127.0.0.1:8765")
    parser.add_argument("--delay", type=float, default=1.5)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Health and routing preview only (default)")
    mode.add_argument("--simulate", action="store_true", help="Send two demo events to a local dashboard")
    mode.add_argument("--observe", action="store_true", help="Observe oFono call state, do not answer or reject")
    mode.add_argument("--enable-control", action="store_true", help="LAB ONLY: operates calls on attached modems, no audio")
    args = parser.parse_args()
    api = LocalAPI(args.server)
    api.request("/api/health")
    if args.simulate:
        call_id = uuid.uuid4().hex
        if not api.event("hfp_answered", call_id, "010-0000-0699", True):
            raise SystemExit("Open the owner page first.")
        try:
            time.sleep(max(2, args.delay))
        finally:
            api.event("hfp_ended", call_id, simulated=True)
    elif args.observe or args.enable_control:
        observe(api, args.enable_control, args.delay)
    else:
        for phone in ("138-0013-8000", "010-0000-0699", "010-0000-0700"):
            print("Preview:", phone, api.route(phone))
        print("HTTP protocol check only. No Bluetooth, call control or audio tested.")


if __name__ == "__main__":
    main()
