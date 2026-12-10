"""Speaks lines with Kokoro, a small open text-to-speech model that runs locally.

Reads JSON from stdin: {"voice": "af_heart", "speed": 1.0, "lines": [{"text": ..., "out": "x.wav"}]}
and writes one 24 kHz wav per line. narrate.ts runs it with:

    uv run --python 3.12 --with kokoro --with soundfile python -I scripts/demo-video/speak.py
"""
import json
import sys

import numpy as np
import soundfile as sf
from kokoro import KPipeline

job = json.load(sys.stdin)
voice = job.get("voice", "af_heart")
pipeline = KPipeline(lang_code=voice[0])  # a = American English, b = British English
for line in job["lines"]:
    audio = [chunk.audio.numpy() for chunk in pipeline(line["text"], voice=voice, speed=job.get("speed", 1.0))]
    sf.write(line["out"], np.concatenate(audio), 24000)
    print(line["out"], file=sys.stderr)
