import asyncio
import base64
import json
import sys
import edge_tts

# Ensure UTF-8 stdio on Windows
try:
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

stdout_lock = asyncio.Lock()


async def send_json(obj):
    line = json.dumps(obj, ensure_ascii=False)
    async with stdout_lock:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


async def handle_request(req):
    req_id = req.get("id")
    text = str(req.get("text") or "").strip()
    voice = str(req.get("voice") or "zh-CN-XiaoxiaoNeural").strip()
    rate = str(req.get("rate") or "+4%").strip()
    pitch = str(req.get("pitch") or "+0Hz").strip()

    if not text:
        await send_json({"id": req_id, "ok": False, "error": "empty_text"})
        return

    try:
        comm = edge_tts.Communicate(text=text, voice=voice, rate=rate, pitch=pitch)
        audio_bytes = bytearray()
        async for chunk in comm.stream():
            if chunk.get("type") == "audio" and chunk.get("data"):
                audio_bytes.extend(chunk["data"])
        if not audio_bytes:
            await send_json({"id": req_id, "ok": False, "error": "empty_audio"})
            return
        await send_json(
            {
                "id": req_id,
                "ok": True,
                "audioBase64": base64.b64encode(bytes(audio_bytes)).decode("ascii"),
                "bytes": len(audio_bytes),
            }
        )
    except Exception as exc:
        await send_json({"id": req_id, "ok": False, "error": str(exc)})


async def main():
    loop = asyncio.get_running_loop()
    await send_json({"ready": True})

    while True:
        line = await loop.run_in_executor(None, sys.stdin.readline)
        if not line:
            break
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            continue
        # Run syntheses concurrently so multi-sentence prefetch executes in parallel!
        asyncio.create_task(handle_request(req))


if __name__ == "__main__":
    asyncio.run(main())
