"""Install the optional CPU speech engine into the project's private .asr directory."""
import hashlib
import pathlib
import shutil
import subprocess
import sys
import tarfile
import urllib.request
import venv

ROOT = pathlib.Path(__file__).resolve().parent / ".asr"
MODEL = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17"
SHA256 = "7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e"


def install():
    ROOT.mkdir(exist_ok=True)
    python = ROOT / "venv" / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
    if not python.exists():
        venv.create(ROOT / "venv", with_pip=True)
    subprocess.run([str(python), "-m", "pip", "install", "--only-binary=:all:",
                    "sherpa-onnx==2.0.4", "numpy==2.5.5"], check=True)
    archive = ROOT / "model.tar.bz2"
    if not archive.exists():
        url = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/" + MODEL + ".tar.bz2"
        partial = archive.with_suffix(".part")
        urllib.request.urlretrieve(url, partial)
        partial.replace(archive)
    with archive.open("rb") as src:
        if hashlib.file_digest(src, "sha256").hexdigest() != SHA256:
            raise RuntimeError("模型压缩包校验失败，请移走 .asr/model.tar.bz2 后重试")
    dest = ROOT / MODEL
    dest.mkdir(exist_ok=True)
    with tarfile.open(archive, "r:bz2") as bundle:
        for name in ("model.int8.onnx", "tokens.txt", "LICENSE", "test_wavs/zh.wav"):
            out = dest / name
            out.parent.mkdir(exist_ok=True)
            with bundle.extractfile(MODEL + "/" + name) as src, out.open("wb") as dst:
                shutil.copyfileobj(src, dst)
    subprocess.run([str(python), str(ROOT.parent / "asr_worker.py"), "--check"], check=True)


if __name__ == "__main__":
    install()
