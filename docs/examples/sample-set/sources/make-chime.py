"""Writes chime.wav: a two-note chime (C6 then G6), synthesized with no samples and no model.

Usage: python3 make-chime.py <out.wav>. Mono, 48 kHz, 16-bit PCM, 1.2 s.
"""
import math
import struct
import sys
import wave

RATE = 48000
LENGTH_S = 1.2
NOTES = [(1046.50, 0.0), (1567.98, 0.18)]  # frequency in Hz, start in seconds


def sample(t: float) -> float:
    value = 0.0
    for freq, start in NOTES:
        if t < start:
            continue
        u = t - start
        attack = min(1.0, u / 0.004)
        decay = math.exp(-u * 4.5)
        # A bell-like tone: the fundamental with a soft inharmonic partial.
        value += attack * decay * (math.sin(2 * math.pi * freq * u) + 0.3 * math.sin(2 * math.pi * freq * 2.76 * u))
    return value * 0.35


frames = bytearray()
for n in range(int(RATE * LENGTH_S)):
    t = n / RATE
    fade = min(1.0, (LENGTH_S - t) / 0.05)
    frames += struct.pack("<h", int(max(-1.0, min(1.0, sample(t) * fade)) * 32767))
with wave.open(sys.argv[1], "wb") as out:
    out.setnchannels(1)
    out.setsampwidth(2)
    out.setframerate(RATE)
    out.writeframes(bytes(frames))
