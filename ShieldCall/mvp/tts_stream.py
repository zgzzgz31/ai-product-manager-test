#!/usr/bin/env python3
"""
流式 Edge Neural TTS 合成辅助脚本：
直接将微软神经语音 MP3 分片实时写入 stdout，供 server.mjs 边收边转发给浏览器，
大幅压低首声延迟（TTFA），并由服务端同步落盘缓存。
"""
import asyncio
import sys
import edge_tts


async def main() -> None:
    if len(sys.argv) < 2:
        sys.exit(1)
    voice = sys.argv[1]
    rate = sys.argv[2] if len(sys.argv) > 2 else "+6%"
    text = sys.stdin.buffer.read().decode("utf-8", errors="ignore").strip()
    if not text:
        sys.exit(1)

    comm = edge_tts.Communicate(text=text, voice=voice, rate=rate)
    out = sys.stdout.buffer
    async for chunk in comm.stream():
        if chunk.get("type") == "audio":
            data = chunk.get("data")
            if data:
                out.write(data)
                out.flush()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as exc:
        sys.stderr.write(f"edge_tts error: {exc}\n")
        sys.exit(1)
