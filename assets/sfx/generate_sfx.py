#!/usr/bin/env python3
"""
BelgeselStudyosu v2 — Royalty-Free Local Documentary SFX Generator.

Synthesizes 5 clean, warm, unobtrusive documentary SFX WAV files
(48000 Hz, Stereo, 16-bit signed PCM) using Python's standard library only:
  1. chapter_whoosh.wav   (~1.20s) - Soft deep chapter transition air whoosh
  2. marker_highlight.wav (~0.70s) - Soft felt highlighter brushing archive paper
  3. chart_tick.wav       (~0.25s) - Crisp, delicate data/chronology tick
  4. map_chime.wav        (~1.00s) - Warm cinematic map stop harmonic chime
  5. scene_swell.wav      (~1.40s) - Subtle low-pass documentary transition breath

Users can replace any generated .wav file with their own custom sound at any time.
"""

from __future__ import annotations

import math
import random
import struct
import sys
import wave
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

SAMPLE_RATE = 48000
CHANNELS = 2
SAMPLE_WIDTH = 2  # 16-bit PCM
SFX_DIR = Path(__file__).resolve().parent


def clamp(v: float, lo: float = -1.0, hi: float = 1.0) -> float:
    return lo if v < lo else hi if v > hi else v


def soft_clip(x: float) -> float:
    return math.tanh(x)


def smoothstep(edge0: float, edge1: float, x: float) -> float:
    if edge1 <= edge0:
        return 1.0 if x >= edge1 else 0.0
    t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def write_stereo_wav(path: Path, left: list[float], right: list[float], target_peak: float = 0.72) -> None:
    n = min(len(left), len(right))
    peak = 0.0
    for i in range(n):
        a = abs(left[i])
        b = abs(right[i])
        if a > peak:
            peak = a
        if b > peak:
            peak = b

    gain = (target_peak / peak) if peak > 1e-6 else 1.0

    # Gentle 4ms fade-in / 8ms fade-out safety de-click guard
    fade_in = min(int(0.004 * SAMPLE_RATE), n // 4)
    fade_out = min(int(0.008 * SAMPLE_RATE), n // 4)

    frames = bytearray(n * 4)
    offset = 0
    for i in range(n):
        env = 1.0
        if i < fade_in and fade_in > 0:
            env *= i / fade_in
        if i >= n - fade_out and fade_out > 0:
            env *= (n - 1 - i) / fade_out

        sl = soft_clip(left[i] * gain * env)
        sr = soft_clip(right[i] * gain * env)
        il = int(round(clamp(sl) * 32767.0))
        ir = int(round(clamp(sr) * 32767.0))
        struct.pack_into("<hh", frames, offset, il, ir)
        offset += 4

    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(CHANNELS)
        wf.setsampwidth(SAMPLE_WIDTH)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(bytes(frames))


class OnePoleLP:
    def __init__(self) -> None:
        self.y = 0.0

    def process(self, x: float, cutoff_hz: float) -> float:
        rc = 1.0 / (2.0 * math.pi * max(20.0, cutoff_hz))
        dt = 1.0 / SAMPLE_RATE
        alpha = dt / (rc + dt)
        self.y += alpha * (x - self.y)
        return self.y


class OnePoleHP:
    def __init__(self) -> None:
        self.prev_x = 0.0
        self.y = 0.0

    def process(self, x: float, cutoff_hz: float) -> float:
        rc = 1.0 / (2.0 * math.pi * max(20.0, cutoff_hz))
        dt = 1.0 / SAMPLE_RATE
        alpha = rc / (rc + dt)
        self.y = alpha * (self.y + x - self.prev_x)
        self.prev_x = x
        return self.y


def generate_chapter_whoosh(duration_sec: float = 1.20) -> tuple[list[float], list[float]]:
    """Soft deep documentary chapter transition air whoosh with subtle L->R stereo drift."""
    rng_l = random.Random(101)
    rng_r = random.Random(202)
    n = int(round(duration_sec * SAMPLE_RATE))
    left = [0.0] * n
    right = [0.0] * n

    lp1_l, lp2_l = OnePoleLP(), OnePoleLP()
    lp1_r, lp2_r = OnePoleLP(), OnePoleLP()
    hp_l, hp_r = OnePoleHP(), OnePoleHP()

    phase_sub = 0.0
    for i in range(n):
        t = i / SAMPLE_RATE
        u = t / duration_sec

        # Bell-shaped air swell peaking around 42%
        swell = math.sin(math.pi * (u ** 0.78)) ** 1.65
        cutoff = 110.0 + 620.0 * (math.sin(math.pi * (u ** 0.85)) ** 1.5)

        nl = rng_l.uniform(-1.0, 1.0)
        nr = rng_r.uniform(-1.0, 1.0)
        # Mild stereo correlation for warm center body
        in_l = 0.72 * nl + 0.28 * nr
        in_r = 0.72 * nr + 0.28 * nl

        air_l = hp_l.process(lp2_l.process(lp1_l.process(in_l, cutoff), cutoff * 1.15), 48.0)
        air_r = hp_r.process(lp2_r.process(lp1_r.process(in_r, cutoff), cutoff * 1.15), 48.0)

        # Warm cinematic sub-bass cushion (54Hz -> 72Hz -> 48Hz)
        sub_freq = 52.0 + 22.0 * math.sin(math.pi * u)
        phase_sub += 2.0 * math.pi * sub_freq / SAMPLE_RATE
        sub = 0.28 * math.sin(phase_sub) * (swell ** 1.2)

        # Gentle stereo pan from slight-left to slight-right
        pan = -0.22 + 0.44 * u
        pan_l = math.cos((pan + 1.0) * math.pi * 0.25)
        pan_r = math.sin((pan + 1.0) * math.pi * 0.25)

        left[i] = (air_l * 1.35 * pan_l + sub) * swell
        right[i] = (air_r * 1.35 * pan_r + sub) * swell

    return left, right


def generate_marker_highlight(duration_sec: float = 0.70) -> tuple[list[float], list[float]]:
    """Realistic soft felt-tip highlighter brushing textured archive paper (L -> R sweep)."""
    rng_l = random.Random(303)
    rng_r = random.Random(404)
    n = int(round(duration_sec * SAMPLE_RATE))
    left = [0.0] * n
    right = [0.0] * n

    hp_l, lp1_l, lp2_l = OnePoleHP(), OnePoleLP(), OnePoleLP()
    hp_r, lp1_r, lp2_r = OnePoleHP(), OnePoleLP(), OnePoleLP()

    for i in range(n):
        t = i / SAMPLE_RATE
        u = t / duration_sec

        # Paper touch attack (45ms) + steady felt glide + clean lift-off (130ms)
        attack = smoothstep(0.0, 0.045, t)
        release = 1.0 - smoothstep(duration_sec - 0.13, duration_sec, t)
        # Subtle fibrous paper grain modulation
        fiber = 0.86 + 0.14 * math.sin(2.0 * math.pi * 31.0 * t + 0.7 * math.sin(2.0 * math.pi * 11.0 * t))
        env = attack * release * fiber

        nl = rng_l.uniform(-1.0, 1.0)
        nr = rng_r.uniform(-1.0, 1.0)
        in_l = 0.65 * nl + 0.35 * nr
        in_r = 0.65 * nr + 0.35 * nl

        # Bandpass window centered on warm felt-on-paper friction (1.1 kHz .. 3.4 kHz)
        lo_cut = 1050.0 + 350.0 * u
        hi_cut = 3200.0 + 500.0 * math.sin(math.pi * u)

        sig_l = lp2_l.process(lp1_l.process(hp_l.process(in_l, lo_cut), hi_cut), hi_cut)
        sig_r = lp2_r.process(lp1_r.process(hp_r.process(in_r, lo_cut), hi_cut), hi_cut)

        # Subtle soft woody felt squeak harmonic at very low volume
        felt_tone = 0.035 * math.sin(2.0 * math.pi * (920.0 + 140.0 * u) * t) * (1.0 - 0.4 * u)

        # Pan gently left -> right following highlighter stroke
        pan = -0.35 + 0.70 * u
        gl = math.cos((pan + 1.0) * math.pi * 0.25)
        gr = math.sin((pan + 1.0) * math.pi * 0.25)

        left[i] = (sig_l * 2.2 + felt_tone) * env * gl
        right[i] = (sig_r * 2.2 + felt_tone) * env * gr

    return left, right


def generate_chart_tick(duration_sec: float = 0.25) -> tuple[list[float], list[float]]:
    """Delicate, clean documentary data/chronology tick without harsh digital clicks."""
    rng = random.Random(505)
    n = int(round(duration_sec * SAMPLE_RATE))
    left = [0.0] * n
    right = [0.0] * n
    lp = OnePoleLP()

    for i in range(n):
        t = i / SAMPLE_RATE
        attack = smoothstep(0.0, 0.0025, t)

        # Warm marimba/wood-like body + subtle glassy overtone
        body = math.sin(2.0 * math.pi * 520.0 * t) * math.exp(-t / 0.042)
        ping_l = math.sin(2.0 * math.pi * 1318.5 * t) * math.exp(-t / 0.018)
        ping_r = math.sin(2.0 * math.pi * 1324.0 * t) * math.exp(-t / 0.019)
        shimmer = math.sin(2.0 * math.pi * 2637.0 * t) * math.exp(-t / 0.010)
        tap_noise = lp.process(rng.uniform(-1.0, 1.0), 2400.0) * math.exp(-t / 0.006)

        left[i] = attack * (0.52 * body + 0.36 * ping_l + 0.14 * shimmer + 0.12 * tap_noise)
        right[i] = attack * (0.52 * body + 0.36 * ping_r + 0.14 * shimmer + 0.12 * tap_noise)

    return left, right


def generate_map_chime(duration_sec: float = 1.00) -> tuple[list[float], list[float]]:
    """Warm cinematic map pin harmonic chime (D5 + A5 + soft D4 body with stereo shimmer)."""
    n = int(round(duration_sec * SAMPLE_RATE))
    left = [0.0] * n
    right = [0.0] * n

    for i in range(n):
        t = i / SAMPLE_RATE
        attack = smoothstep(0.0, 0.014, t)
        tail = 1.0 - smoothstep(duration_sec - 0.14, duration_sec, t)

        # Warm fundamental D4 (293.66 Hz), hero D5 (587.33 Hz), fifth A5 (880 Hz), gentle octave D6 (1174.66 Hz)
        f_sub = 0.26 * math.sin(2.0 * math.pi * 293.66 * t) * math.exp(-t / 0.36)
        f_main_l = 0.50 * math.sin(2.0 * math.pi * 587.33 * t) * math.exp(-t / 0.30)
        f_main_r = 0.50 * math.sin(2.0 * math.pi * 588.45 * t) * math.exp(-t / 0.30)
        f_fifth_l = 0.24 * math.sin(2.0 * math.pi * 880.00 * t) * math.exp(-t / 0.22)
        f_fifth_r = 0.24 * math.sin(2.0 * math.pi * 878.80 * t) * math.exp(-t / 0.22)
        f_high = 0.10 * math.sin(2.0 * math.pi * 1174.66 * t) * math.exp(-t / 0.12)

        left[i] = attack * tail * (f_sub + f_main_l + f_fifth_l + f_high)
        right[i] = attack * tail * (f_sub + f_main_r + f_fifth_r + f_high)

    return left, right


def generate_scene_swell(duration_sec: float = 1.40) -> tuple[list[float], list[float]]:
    """Ultra-soft cinematic low-pass breath & subtle warm harmonic pad for scene dissolves."""
    rng_l = random.Random(707)
    rng_r = random.Random(808)
    n = int(round(duration_sec * SAMPLE_RATE))
    left = [0.0] * n
    right = [0.0] * n

    lp1_l, lp2_l = OnePoleLP(), OnePoleLP()
    lp1_r, lp2_r = OnePoleLP(), OnePoleLP()
    hp_l, hp_r = OnePoleHP(), OnePoleHP()

    for i in range(n):
        t = i / SAMPLE_RATE
        u = t / duration_sec

        # Smooth inhale/exhale curve peaking softly around 46%
        env = math.sin(math.pi * (u ** 0.88)) ** 1.9
        cutoff = 95.0 + 360.0 * env

        nl = rng_l.uniform(-1.0, 1.0)
        nr = rng_r.uniform(-1.0, 1.0)
        in_l = 0.68 * nl + 0.32 * nr
        in_r = 0.68 * nr + 0.32 * nl

        breath_l = hp_l.process(lp2_l.process(lp1_l.process(in_l, cutoff), cutoff), 42.0)
        breath_r = hp_r.process(lp2_r.process(lp1_r.process(in_r, cutoff), cutoff), 42.0)

        # Barely-there warm harmonic bed (C3 130.81 Hz + G3 196.00 Hz)
        pad_l = (
            0.16 * math.sin(2.0 * math.pi * 130.81 * t)
            + 0.09 * math.sin(2.0 * math.pi * 196.00 * t)
        )
        pad_r = (
            0.16 * math.sin(2.0 * math.pi * 131.15 * t + 0.4)
            + 0.09 * math.sin(2.0 * math.pi * 195.65 * t + 0.7)
        )

        left[i] = (breath_l * 1.45 + pad_l) * env
        right[i] = (breath_r * 1.45 + pad_r) * env

    return left, right


def main() -> int:
    SFX_DIR.mkdir(parents=True, exist_ok=True)
    jobs = [
        ("chapter_whoosh.wav", generate_chapter_whoosh, 0.72),
        ("marker_highlight.wav", generate_marker_highlight, 0.62),
        ("chart_tick.wav", generate_chart_tick, 0.68),
        ("map_chime.wav", generate_map_chime, 0.70),
        ("scene_swell.wav", generate_scene_swell, 0.58),
    ]

    for filename, fn, peak in jobs:
        out_path = SFX_DIR / filename
        left, right = fn()
        write_stereo_wav(out_path, left, right, target_peak=peak)
        dur = len(left) / SAMPLE_RATE
        size_kb = out_path.stat().st_size / 1024.0
        print(f"[OK] {filename}: {dur:.2f}s, {SAMPLE_RATE}Hz stereo 16-bit PCM ({size_kb:.1f} KB)")

    return 0


if __name__ == "__main__":
    sys.exit(main())
