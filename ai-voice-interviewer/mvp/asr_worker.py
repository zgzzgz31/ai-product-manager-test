"""Local Chinese recognition. PCM only travels over stdin, never into a recording file."""
import base64
import json
import sys
import wave

import numpy as np
import sherpa_onnx
from setup_asr import ROOT, MODEL

folder = ROOT / MODEL
engine = sherpa_onnx.OfflineRecognizer.from_sense_voice(
    model=str(folder / "model.int8.onnx"), tokens=str(folder / "tokens.txt"),
    language="zh", use_itn=True, num_threads=3, provider="cpu",
)


def decode(pcm):
    audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
    pieces = []
    while audio.size:
        # Keep context on short answers. Split long ones at a locally quiet boundary.
        end = audio.size
        if end > 25 * 16000:
            region = audio[18 * 16000:24 * 16000].reshape(-1, 1280)
            end = 18 * 16000 + int(np.argmin(np.mean(region ** 2, axis=1))) * 1280 + 640
        data, audio = audio[:end], audio[end:]
        if data.size < 1600 or np.max(np.abs(data)) < 0.004:
            continue
        stream = engine.create_stream()
        stream.accept_waveform(16000, data)
        engine.decode_stream(stream)
        pieces.append(stream.result.text.strip())
    return "".join(pieces).strip()


def main():
    if "--check" in sys.argv:
        with wave.open(str(folder / "test_wavs/zh.wav")) as source:
            text = decode(source.readframes(source.getnframes()))
        if not text:
            raise RuntimeError("Chinese speech self-test failed")
        print("ASR OK", text)
        return
    print('{"ready":true}', flush=True)
    for line in sys.stdin.buffer:
        try:
            print(json.dumps({"text": decode(base64.b64decode(line.strip(), validate=True))}), flush=True)
        except Exception:
            print('{"error":true}', flush=True)
        finally:
            del line


if __name__ == "__main__":
    main()
