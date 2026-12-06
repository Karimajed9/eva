"""Timing-only Kokoro benchmark.

Prints load time, synthesis time, audio duration, real-time factor, and
leading or trailing silence. It does not print the text or the audio.

From the repository root, with the local weights:

  set EVA_KOKORO_MODEL=C:\\Tools\\kokoro\\kokoro-v1.0.onnx
  set EVA_KOKORO_VOICES=C:\\Tools\\kokoro\\voices-v1.0.bin
  set HF_HUB_OFFLINE=1
  C:\\Tools\\kokoro\\venv\\Scripts\\python.exe speech\\kokoro\\benchmark.py
"""

from __future__ import annotations

import json
import os
import sys
import time

SAMPLE_RATE = 24000
SENTENCES = [
    "Dr. Eva lives in the U.S. and the total is 3.14 today.",
    "The weather is bright and clear across the valley.",
    "Please continue with this longer explanation today.",
]


def silence_ms(pcm: bytes) -> tuple[int, int]:
    import array

    samples = array.array("h")
    samples.frombytes(pcm)
    floor = 400

    def edge(seq) -> int:
        count = 0
        for value in seq:
            if abs(value) > floor:
                break
            count += 1
        return int(count / SAMPLE_RATE * 1000)

    return edge(samples), edge(reversed(samples))


def synthesize(engine, text: str, voice: str) -> dict:
    started = time.perf_counter()
    samples, rate = engine.create(text, voice=voice, speed=1.0, lang="en-us")
    elapsed = int((time.perf_counter() - started) * 1000)
    import numpy as np

    audio = np.clip(np.asarray(samples, dtype=np.float32), -1.0, 1.0)
    pcm = (audio * 32767.0).astype(np.int16).tobytes()
    audio_ms = int(len(pcm) / 2 / rate * 1000)
    lead, tail = silence_ms(pcm)
    rtf = round(elapsed / audio_ms, 3) if audio_ms else None
    return {"elapsedMs": elapsed, "audioMs": audio_ms, "rtf": rtf, "leadSilenceMs": lead, "tailSilenceMs": tail}


def main() -> int:
    model = os.environ.get("EVA_KOKORO_MODEL", r"C:\Tools\kokoro\kokoro-v1.0.onnx")
    voices = os.environ.get("EVA_KOKORO_VOICES", r"C:\Tools\kokoro\voices-v1.0.bin")
    if not os.path.isfile(model) or not os.path.isfile(voices):
        print(json.dumps({"ok": False, "reason": "missing-model"}))
        return 1
    os.environ["HF_HUB_OFFLINE"] = "1"
    started = time.perf_counter()
    from kokoro_onnx import Kokoro

    engine = Kokoro(model, voices)
    load_ms = int((time.perf_counter() - started) * 1000)
    paragraph = " ".join(SENTENCES)
    whole = synthesize(engine, paragraph, "af_heart")
    parts = [synthesize(engine, sentence, "af_heart") for sentence in SENTENCES]
    warm = synthesize(engine, SENTENCES[0], "af_heart")
    print(json.dumps({
        "ok": True,
        "loadMs": load_ms,
        "paragraph": whole,
        "sentences": parts,
        "warmRepeat": warm,
        "sentenceSynthMs": sum(part["elapsedMs"] for part in parts),
        "sentenceAudioMs": sum(part["audioMs"] for part in parts),
    }, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    sys.exit(main())
