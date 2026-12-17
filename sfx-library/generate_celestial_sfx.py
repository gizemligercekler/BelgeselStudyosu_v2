#!/usr/bin/env python3
"""
Belgesel Stüdyosu v5.2.3 — Gökten Gelen Ses / Uhrevi Gökyüzü Yankısı Üretici
(`sfx-library/generate_celestial_sfx.py`)

Sıfır Python bağımlılığı (yalnızca standart kütüphane + FFmpeg).
8–10 saniyelik, yumuşak katmanlı eterik koro/rüzgâr tınlaması + derin gökyüzü yankısı
içeren, düşük geçiren filtreli (keskin elektronik bip sesi olmayan), stereo broadcast
kalitesinde `celestial_sky_echo.mp3` dosyası üretir.

Kullanım:
  python sfx-library/generate_celestial_sfx.py
  python sfx-library/generate_celestial_sfx.py --output /gecici/celestial_sky_echo.mp3 --duration 9.0
"""

from __future__ import annotations

import argparse
from pathlib import Path
import shutil
import subprocess
import sys


DEFAULT_DURATION_SEC = 9.0
DEFAULT_REL_OUTPUT = Path("celestial_voice") / "celestial_sky_echo.mp3"


def resolve_ffmpeg_bin(explicit_bin: str | None = None) -> str:
    if explicit_bin:
        return explicit_bin
    found = shutil.which("ffmpeg")
    if found:
        return found
    raise FileNotFoundError(
        "FFmpeg bulunamadı. Lütfen FFmpeg'in PATH üzerinde kurulu olduğundan emin olun."
    )


def build_celestial_sfx_ffmpeg_command(
    ffmpeg_bin: str,
    output_path: Path,
    duration_sec: float = DEFAULT_DURATION_SEC,
) -> list[str]:
    """
    Yumuşak, keskin bip içermeyen, derin gökyüzü yankılı stereo uhrevi ses tasarımı:
      - Katman 1 (Derin hava / yüksek gökyüzü rüzgârı): pembe gürültü -> band-pass + low-pass (90..620 Hz)
      - Katman 2 (Eterik koro / armonik ped): çok yumuşak detuned düşük harmonikler (D3 146.83 Hz,
        A3 220.00 Hz, E4 329.63 Hz, F#4 369.99 Hz) -> düşük geçiren filtre + yavaş tremolo + aecho yankısı
      - Katman 3 (Hayaletimsi nefes tınlaması): yüksek pembe gürültü -> 750–1500 Hz dar nefes bandı + uzun yankı
      - Toplam miks: lowpass=1850Hz (sıfır keskin elektronik bip/tiz), stereo genişletme, yumuşak 2.0s fade-in / 2.6s fade-out.
    """
    dur = max(6.0, min(14.0, float(duration_sec)))
    fade_in = min(2.2, dur * 0.24)
    fade_out = min(2.8, dur * 0.30)
    fade_out_start = max(fade_in + 0.5, dur - fade_out)

    # Pure FFmpeg lavfi filtergraph (no external files, 100% deterministic, warm low-passed ethereal timbre)
    filter_complex = ";".join(
        [
            # Layer 1: Deep celestial air / distant high-altitude wind bed
            f"anoisesrc=color=pink:amplitude=0.16:sample_rate=48000:duration={dur:.2f}:seed=52301,"
            "highpass=f=75,lowpass=f=540,"
            "aecho=0.75:0.70:110|240:0.42|0.28,"
            "tremolo=f=0.18:d=0.35,"
            "volume=0.55[air]",

            # Layer 2a/2b: Soft detuned choir-like harmonic swell (warm low-passed fundamentals, zero harsh tones)
            f"aevalsrc="
            "0.24*sin(2*PI*146.83*t)+0.20*sin(2*PI*147.25*t+0.7)"
            "+0.18*sin(2*PI*220.00*t+1.3)+0.15*sin(2*PI*219.45*t+2.1)"
            "+0.12*sin(2*PI*293.66*t+0.4)+0.10*sin(2*PI*329.63*t+1.9)"
            "|0.24*sin(2*PI*146.55*t+0.5)+0.20*sin(2*PI*147.05*t+1.6)"
            "+0.18*sin(2*PI*220.42*t+0.9)+0.15*sin(2*PI*219.85*t+2.6)"
            "+0.12*sin(2*PI*294.10*t+1.1)+0.10*sin(2*PI*329.10*t+0.2)"
            f":s=48000:d={dur:.2f},"
            "highpass=f=110,lowpass=f=980,"
            "tremolo=f=0.28:d=0.45,"
            "aecho=0.80:0.78:180|360|540:0.45|0.34|0.22,"
            "volume=0.42[choir]",

            # Layer 3: Ghostly breathy shimmer band (heavily filtered pink noise, soft distant sky halo)
            f"anoisesrc=color=pink:amplitude=0.12:sample_rate=48000:duration={dur:.2f}:seed=52309,"
            "bandpass=f=920:width_type=h:width=480,"
            "lowpass=f=1500,"
            "tremolo=f=0.22:d=0.55,"
            "aecho=0.82:0.76:220|450:0.46|0.30,"
            "volume=0.32[halo]",

            # Mix all 3 layers -> stereo broadcast polish (soft lowpass <= 1850Hz, zero sharp beep, smooth fades)
            "[air][choir][halo]amix=inputs=3:duration=longest:dropout_transition=0:normalize=0,"
            "highpass=f=65,lowpass=f=1850,"
            "equalizer=f=320:width_type=o:width=1.4:g=2.5,"
            "equalizer=f=2400:width_type=o:width=1.5:g=-6.0,"
            f"afade=t=in:st=0:d={fade_in:.2f}:curve=qsin,"
            f"afade=t=out:st={fade_out_start:.2f}:d={fade_out:.2f}:curve=qsin,"
            "alimiter=limit=0.85:attack=10:release=120[out]",
        ]
    )

    return [
        ffmpeg_bin,
        "-nostdin",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-filter_complex",
        filter_complex,
        "-map",
        "[out]",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "192k",
        "-ar",
        "48000",
        "-ac",
        "2",
        str(output_path),
    ]


def generate_celestial_sfx(
    output_path: Path | str | None = None,
    duration_sec: float = DEFAULT_DURATION_SEC,
    ffmpeg_bin: str | None = None,
) -> Path:
    script_dir = Path(__file__).resolve().parent
    target_path = Path(output_path) if output_path else (script_dir / DEFAULT_REL_OUTPUT)
    target_path.parent.mkdir(parents=True, exist_ok=True)

    ff = resolve_ffmpeg_bin(ffmpeg_bin)
    cmd = build_celestial_sfx_ffmpeg_command(
        ffmpeg_bin=ff,
        output_path=target_path,
        duration_sec=duration_sec,
    )
    res = subprocess.run(
        cmd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
        timeout=90,
        check=False,
    )
    if res.returncode != 0 or not target_path.is_file() or target_path.stat().st_size <= 0:
        raise RuntimeError(
            f"celestial_sky_echo.mp3 üretilemedi (kod={res.returncode}): {res.stderr.strip()}"
        )
    return target_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Belgesel Stüdyosu v5.2.3 — Gökten Gelen Ses / Uhrevi Yankı (celestial_sky_echo.mp3) üretici"
    )
    parser.add_argument(
        "--output",
        type=str,
        default="",
        help="Çıktı MP3 yolu (varsayılan: sfx-library/celestial_voice/celestial_sky_echo.mp3)",
    )
    parser.add_argument(
        "--duration",
        type=float,
        default=DEFAULT_DURATION_SEC,
        help="Ses süresi (saniye, varsayılan 9.0, aralık 6.0–14.0)",
    )
    parser.add_argument(
        "--ffmpeg",
        type=str,
        default="",
        help="Opsiyonel FFmpeg yürütülebilir dosya yolu",
    )
    args = parser.parse_args(argv)

    try:
        out = generate_celestial_sfx(
            output_path=args.output.strip() or None,
            duration_sec=args.duration,
            ffmpeg_bin=args.ffmpeg.strip() or None,
        )
        print(f"[OK] Uhrevi gökyüzü ses efekti üretildi: {out} ({out.stat().st_size} bayt)")
        return 0
    except Exception as exc:
        print(f"[HATA] {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
