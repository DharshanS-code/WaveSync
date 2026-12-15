#!/usr/bin/env python3
"""Generate the original WaveSync demo clip (assets/demo-track.wav).

The clip is a short synthesised melody written for this project. It is released
under the same MIT license as WaveSync and contains no third-party audio.
Run: python3 -I scripts/generate-demo.py .
"""
import math
import os
import struct
import sys
import wave

RATE = 22050
DURATION = 12.0
OUTPUT = os.path.join(sys.argv[1] if len(sys.argv) > 1 else '.', 'assets', 'demo-track.wav')

# A short original motif in A minor (frequencies in Hz).
A4, B4, C5, D5, E5, G5, A5 = 440.0, 493.88, 523.25, 587.33, 659.25, 783.99, 880.0
E4, G4, C4, D4, F4 = 329.63, 392.0, 261.63, 293.66, 349.23
MELODY = [
    (0.25, A4, 0.45), (0.75, C5, 0.45), (1.25, E5, 0.45), (1.75, D5, 0.45),
    (2.25, C5, 0.45), (2.75, A4, 0.45), (3.25, B4, 0.45), (3.75, G4, 0.45),
    (4.25, A4, 0.45), (4.75, E5, 0.45), (5.25, G5, 0.45), (5.75, E5, 0.45),
    (6.25, D5, 0.45), (6.75, C5, 0.45), (7.25, B4, 0.45), (7.75, C5, 0.45),
    (8.25, A4, 0.45), (8.75, C5, 0.45), (9.25, E5, 0.45), (9.75, A5, 0.60),
    (10.35, G5, 0.45), (10.85, E5, 0.45), (11.30, A4, 0.55),
]
CHORDS = [
    (0.0, 4.0, (A4 / 2, C4, E4)),
    (4.0, 8.0, (F4, A4 / 2, C5 / 2)),
    (8.0, 12.0, (C4, E4, G4)),
]


def envelope(t, start, length, attack=0.03, release=0.25):
    if t < start or t > start + length + release:
        return 0.0
    local = t - start
    if local < attack:
        return local / attack
    if local > length:
        return max(0.0, 1.0 - (local - length) / release)
    return 1.0


def sample_at(t):
    value = 0.0
    for start, length, notes in CHORDS:
        env = envelope(t, start, length - start, attack=0.6, release=1.4)
        if env:
            for freq in notes:
                value += 0.10 * env * (math.sin(2 * math.pi * freq * t) + 0.3 * math.sin(4 * math.pi * freq * t))
    for start, freq, length in MELODY:
        env = envelope(t, start, length, attack=0.02, release=0.35)
        if env:
            value += 0.28 * env * (math.sin(2 * math.pi * freq * t) + 0.25 * math.sin(4 * math.pi * freq * t) + 0.1 * math.sin(6 * math.pi * freq * t))
    # Soft fade at the very start and end so the clip never clicks.
    fade_in = min(1.0, t / 0.4)
    fade_out = min(1.0, max(0.0, (DURATION - t) / 1.2))
    return max(-1.0, min(1.0, value * fade_in * fade_out))


def main():
    os.makedirs(os.path.dirname(OUTPUT), exist_ok=True)
    total = int(RATE * DURATION)
    frames = bytearray()
    for index in range(total):
        value = sample_at(index / RATE)
        frames += struct.pack('<h', int(value * 32767))
    with wave.open(OUTPUT, 'wb') as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(RATE)
        handle.writeframes(bytes(frames))
    print(f'Wrote {OUTPUT} ({len(frames) + 44} bytes, {DURATION:.0f}s)')


if __name__ == '__main__':
    main()
