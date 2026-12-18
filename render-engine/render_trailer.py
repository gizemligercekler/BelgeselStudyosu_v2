#!/usr/bin/env python3
"""
BelgeselStudyosu v5.2.10 — Isolated 60-Second Cinematic Trailer Renderer.

Reads `projects/<slug>/trailer_plan.json` and produces
`projects/<slug>/output/trailer_60s_1080p.mp4` at 1920x1080 @ 30fps CFR
without ever altering `timeline.json`, source media, or `belgesel_1080p.mp4`.

Standards preserved:
  - Encoder auto-probe (`h264_nvenc` / `h264_qsv` -> safe `libx264` CPU fallback)
  - Source videos ALWAYS stripped of audio (`-an`)
  - Flat 2D sharp typography for `trailer_title_card.html` (Playwright if available,
    safe FFmpeg `drawtext` fallback otherwise — zero 3D tilt, zero blur)
  - Narrator spoken audio slices (`atrim` + `afade`) + project BGM ducking + `-14.0 LUFS` loudnorm
  - Project-branded CTA end card (`v5.2.6-posfix` style, zero hardcoded channel names)
  - Windows pipe/stdin anti-deadlock (`stdin=DEVNULL`, `CREATE_NO_WINDOW`)
"""

from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
MOTION_DIR = REPO_ROOT / "motion-engine"
TITLE_CARD_TEMPLATE = MOTION_DIR / "templates" / "trailer_title_card.html"
IMAGE_EXTS = frozenset({".png", ".jpg", ".jpeg", ".webp", ".bmp"})
VIDEO_EXTS = frozenset({".mp4", ".mov", ".webm", ".m4v", ".mkv"})
WIDTH = 1920
HEIGHT = 1080
FPS = 30


def emit_progress(phase: int, pct: float, label: str, eta_sec: int | None = None) -> None:
    eta_val = 0 if eta_sec is None else max(0, int(eta_sec))
    clean_label = str(label or "").replace("\n", " ").strip()
    print(
        f"[PROGRESS] phase={phase} pct={min(100.0, max(0.0, float(pct))):.1f} label={clean_label} eta={eta_val}",
        flush=True,
    )


def _subprocess_win_kwargs() -> dict[str, Any]:
    if sys.platform != "win32":
        return {}
    below_normal = getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0x00004000)
    create_no_window = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    return {"creationflags": below_normal | create_no_window}


def _find_bin(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    return name


def _run_ffmpeg_quiet(cmd: list[str], timeout_sec: int = 180) -> tuple[int, str]:
    with tempfile.TemporaryFile(mode="w+b") as err_file:
        proc = subprocess.run(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=err_file,
            timeout=timeout_sec,
            **_subprocess_win_kwargs(),
        )
        err_file.seek(0)
        stderr_txt = err_file.read().decode("utf-8", errors="replace")
        return proc.returncode, stderr_txt


def detect_encoder(ffmpeg_bin: str, force_cpu: bool = False) -> dict[str, Any]:
    cpu_cfg = {
        "codec": "libx264",
        "label": "CPU (libx264)",
        "enc_args": [
            "-c:v", "libx264",
            "-preset", "veryfast",
            "-crf", "18",
            "-pix_fmt", "yuv420p",
        ],
        "pix_fmt": "yuv420p",
    }
    if force_cpu:
        return cpu_cfg

    candidates = [
        {
            "codec": "h264_nvenc",
            "label": "NVIDIA NVENC (h264_nvenc)",
            "probe_vf": "format=yuv420p",
            "enc_args": ["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "19", "-b:v", "0", "-pix_fmt", "yuv420p"],
            "pix_fmt": "yuv420p",
        },
        {
            "codec": "h264_qsv",
            "label": "Intel Quick Sync (h264_qsv)",
            "probe_vf": "format=nv12",
            "enc_args": ["-c:v", "h264_qsv", "-preset", "medium", "-global_quality", "20", "-look_ahead", "0", "-pix_fmt", "nv12"],
            "pix_fmt": "nv12",
        },
    ]
    for cand in candidates:
        cmd = [
            ffmpeg_bin, "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", f"color=c=black:s=1280x720:r={FPS}:d=0.1",
            "-vf", cand["probe_vf"],
            *cand["enc_args"],
            "-f", "null", "-",
        ]
        try:
            rc, _ = _run_ffmpeg_quiet(cmd, timeout_sec=15)
            if rc == 0:
                return cand
        except Exception:
            continue
    return cpu_cfg


def _resolve_font_path() -> str | None:
    candidates = [
        "C:/Windows/Fonts/arialbd.ttf",
        "C:/Windows/Fonts/segoeui.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        "/System/Library/Fonts/Helvetica.ttc",
    ]
    for c in candidates:
        if os.path.isfile(c):
            return c
    return None


def _escape_drawtext(text: str) -> str:
    clean = str(text or "").replace("\r", " ").replace("\n", " ").strip()
    clean = clean.replace("\\", "\\\\").replace(":", "\\:").replace("'", "\u2019").replace("%", "\\%")
    return clean


def _probe_duration(ffprobe_bin: str, media_path: Path) -> float:
    try:
        out = subprocess.run(
            [
                ffprobe_bin, "-v", "error",
                "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1",
                str(media_path),
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=20,
            text=True,
            **_subprocess_win_kwargs(),
        )
        val = float((out.stdout or "0").strip())
        return val if math.isfinite(val) and val > 0 else 0.0
    except Exception:
        return 0.0


def _try_render_html_title_card(
    template_path: Path,
    data: dict[str, Any],
    duration_sec: float,
    out_mp4: Path,
    ffmpeg_bin: str,
    enc_cfg: dict[str, Any],
) -> bool:
    if not template_path.is_file():
        return False
    if str(MOTION_DIR) not in sys.path:
        sys.path.insert(0, str(MOTION_DIR))
    try:
        import render_motion  # type: ignore

        if hasattr(render_motion, "render_template_to_mp4"):
            render_motion.render_template_to_mp4(
                template_path=template_path,
                data=data,
                duration_sec=duration_sec,
                out_path=out_mp4,
            )
            if out_mp4.is_file() and out_mp4.stat().st_size > 8000:
                return True
    except Exception:
        pass
    return False


def _render_ffmpeg_title_card(
    ffmpeg_bin: str,
    enc_cfg: dict[str, Any],
    out_mp4: Path,
    duration_sec: float,
    kicker: str,
    headline: str,
    subline: str,
    tone: str = "gold",
) -> None:
    font_path = _resolve_font_path()
    font_arg = f":fontfile='{_escape_drawtext(font_path)}'" if font_path else ""
    accent_hex = "0xE11D48" if tone == "red" else "0xD99B26"
    soft_hex = "0xFDA4AF" if tone == "red" else "0xF5CE75"

    kicker_esc = _escape_drawtext((kicker or "BELGESEL FRAGMANI")[:56])
    headline_esc = _escape_drawtext((headline or "BÜYÜK GİZEM")[:64])
    subline_esc = _escape_drawtext((subline or "")[:92])

    filters = [
        f"drawbox=x=64:y=64:w={WIDTH - 128}:h={HEIGHT - 128}:color=0xFFFFFF@0.12:t=2",
        f"drawbox=x=860:y=562:w=200:h=4:color={accent_hex}@0.95:t=fill",
        f"drawtext=text='{kicker_esc}'{font_arg}:fontsize=26:fontcolor={soft_hex}:x=(w-text_w)/2:y=385",
        f"drawtext=text='{headline_esc}'{font_arg}:fontsize=68:fontcolor=0xFFFFFF:x=(w-text_w)/2:y=455",
    ]
    if subline_esc:
        filters.append(
            f"drawtext=text='{subline_esc}'{font_arg}:fontsize=30:fontcolor=0xCBD5E1:x=(w-text_w)/2:y=600"
        )
    filters.append(f"fade=t=in:st=0:d=0.25,fade=t=out:st={max(0.1, duration_sec - 0.25):.2f}:d=0.25")
    filters.append(f"format={enc_cfg['pix_fmt']}")

    cmd = [
        ffmpeg_bin, "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", f"color=c=0x070B13:s={WIDTH}x{HEIGHT}:r={FPS}:d={duration_sec:.3f}",
        "-vf", ",".join(filters),
        "-r", str(FPS),
        "-t", f"{duration_sec:.3f}",
        "-an",
        *enc_cfg["enc_args"],
        str(out_mp4),
    ]
    rc, err = _run_ffmpeg_quiet(cmd, timeout_sec=120)
    if rc != 0:
        raise RuntimeError(f"Title card FFmpeg hatası: {err[-400:]}")


def _render_cta_end_card(
    ffmpeg_bin: str,
    enc_cfg: dict[str, Any],
    out_mp4: Path,
    duration_sec: float,
    headline: str,
    subline: str,
    channel_name: str | None,
    logo_path: Path | None,
) -> None:
    font_path = _resolve_font_path()
    font_arg = f":fontfile='{_escape_drawtext(font_path)}'" if font_path else ""
    kicker_txt = channel_name.strip() if channel_name and channel_name.strip() else "YENİ BÖLÜM YAYINDA"
    kicker_esc = _escape_drawtext(kicker_txt[:60])
    headline_esc = _escape_drawtext((headline or "Tamamı Şimdi Kanalda")[:64])
    subline_esc = _escape_drawtext((subline or "Abone Ol & Bildirimleri Aç")[:90])

    inputs = [
        "-f", "lavfi", "-i", f"color=c=0x06090F:s={WIDTH}x{HEIGHT}:r={FPS}:d={duration_sec:.3f}",
    ]
    draw_chain = [
        f"drawbox=x=180:y=160:w={WIDTH - 360}:h={HEIGHT - 320}:color=0x0F172A@0.86:t=fill",
        f"drawbox=x=180:y=160:w={WIDTH - 360}:h={HEIGHT - 320}:color=0xD99B26@0.60:t=2",
        f"drawbox=x=710:y=690:w=500:h=72:color=0xE11D48@0.92:t=fill",
        f"drawtext=text='{kicker_esc}'{font_arg}:fontsize=32:fontcolor=0xF5CE75:x=(w-text_w)/2:y=360",
        f"drawtext=text='{headline_esc}'{font_arg}:fontsize=72:fontcolor=0xFFFFFF:x=(w-text_w)/2:y=440",
        f"drawtext=text='{subline_esc}'{font_arg}:fontsize=30:fontcolor=0xFFFFFF:x=(w-text_w)/2:y=710",
        f"fade=t=in:st=0:d=0.35,fade=t=out:st={max(0.1, duration_sec - 0.35):.2f}:d=0.35",
    ]

    if logo_path and logo_path.is_file():
        inputs.extend(["-loop", "1", "-t", f"{duration_sec:.3f}", "-i", str(logo_path)])
        fc = (
            f"[1:v]scale=132:132:force_original_aspect_ratio=decrease[lg];"
            f"[0:v]{','.join(draw_chain)}[bg];"
            f"[bg][lg]overlay=(W-w)/2:200,format={enc_cfg['pix_fmt']}[v]"
        )
        cmd = [
            ffmpeg_bin, "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
            *inputs,
            "-filter_complex", fc,
            "-map", "[v]",
            "-r", str(FPS), "-t", f"{duration_sec:.3f}", "-an",
            *enc_cfg["enc_args"],
            str(out_mp4),
        ]
    else:
        draw_chain.append(f"format={enc_cfg['pix_fmt']}")
        cmd = [
            ffmpeg_bin, "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
            *inputs,
            "-vf", ",".join(draw_chain),
            "-r", str(FPS), "-t", f"{duration_sec:.3f}", "-an",
            *enc_cfg["enc_args"],
            str(out_mp4),
        ]

    rc, err = _run_ffmpeg_quiet(cmd, timeout_sec=120)
    if rc != 0:
        raise RuntimeError(f"CTA bitiş kartı FFmpeg hatası: {err[-400:]}")


def _render_visual_clip(
    ffmpeg_bin: str,
    ffprobe_bin: str,
    enc_cfg: dict[str, Any],
    src_path: Path,
    out_mp4: Path,
    duration_sec: float,
    camera_motion: str = "zoom_in",
) -> None:
    ext = src_path.suffix.lower()
    fade_d = min(0.22, duration_sec * 0.15)
    fade_out_st = max(0.05, duration_sec - fade_d)

    if ext in VIDEO_EXTS:
        src_dur = _probe_duration(ffprobe_bin, src_path)
        in_args = []
        if src_dur > 0.1 and src_dur < duration_sec:
            # Loop safely if short video clip is shorter than target slot
            in_args = ["-stream_loop", "-1"]
        vf = (
            f"scale={WIDTH}:{HEIGHT}:force_original_aspect_ratio=increase,"
            f"crop={WIDTH}:{HEIGHT},fps={FPS},"
            f"fade=t=in:st=0:d={fade_d:.2f},fade=t=out:st={fade_out_st:.2f}:d={fade_d:.2f},"
            f"format={enc_cfg['pix_fmt']}"
        )
        cmd = [
            ffmpeg_bin, "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
            *in_args,
            "-i", str(src_path),
            "-t", f"{duration_sec:.3f}",
            "-vf", vf,
            "-r", str(FPS),
            "-an",
            *enc_cfg["enc_args"],
            str(out_mp4),
        ]
    else:
        total_frames = max(2, int(round(duration_sec * FPS)))
        if "out" in str(camera_motion).lower():
            z_expr = f"max(1.0,1.08-0.08*(on/{total_frames}))"
        else:
            z_expr = f"min(1.10,1.0+0.10*(on/{total_frames}))"
        vf = (
            f"scale=2560:1440:force_original_aspect_ratio=increase,crop=2560:1440,"
            f"zoompan=z='{z_expr}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={total_frames}:s={WIDTH}x{HEIGHT}:fps={FPS},"
            f"fade=t=in:st=0:d={fade_d:.2f},fade=t=out:st={fade_out_st:.2f}:d={fade_d:.2f},"
            f"format={enc_cfg['pix_fmt']}"
        )
        cmd = [
            ffmpeg_bin, "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
            "-loop", "1", "-t", f"{duration_sec:.3f}", "-i", str(src_path),
            "-vf", vf,
            "-r", str(FPS),
            "-t", f"{duration_sec:.3f}",
            "-an",
            *enc_cfg["enc_args"],
            str(out_mp4),
        ]

    rc, err = _run_ffmpeg_quiet(cmd, timeout_sec=180)
    if rc != 0:
        raise RuntimeError(f"Klip render hatası ({src_path.name}): {err[-400:]}")


def _resolve_asset_in_project(project_dir: Path, raw_path: str | None) -> Path | None:
    if not raw_path or not str(raw_path).strip():
        return None
    raw = str(raw_path).strip()
    p = Path(raw)
    if not p.is_absolute():
        cand = (project_dir / p).resolve()
        if cand.is_file():
            return cand
        return None
    cand = p.resolve()
    if cand.is_file():
        return cand
    return None


def render_trailer_from_plan(
    plan_path: Path,
    out_path: Path | None = None,
    force_cpu: bool = False,
) -> Path:
    plan_abs = plan_path.resolve()
    if not plan_abs.is_file():
        raise FileNotFoundError(f"Trailer planı bulunamadı: {plan_abs}")

    plan = json.loads(plan_abs.read_text(encoding="utf-8-sig"))
    project_dir = plan_abs.parent
    items: list[dict[str, Any]] = plan.get("items") or []
    if not items:
        raise ValueError("trailer_plan.json içinde hiç sahne/kart öğesi yok.")

    final_out = out_path.resolve() if out_path else (project_dir / "output" / "trailer_60s_1080p.mp4")
    final_out.parent.mkdir(parents=True, exist_ok=True)

    ffmpeg_bin = _find_bin("ffmpeg")
    ffprobe_bin = _find_bin("ffprobe")
    enc_cfg = detect_encoder(ffmpeg_bin, force_cpu=force_cpu)

    emit_progress(1, 5.0, f"Trailer motoru hazır ({enc_cfg['label']})", eta_sec=35)

    narrator_audio = _resolve_asset_in_project(project_dir, plan.get("audioPath"))
    bgm_audio = _resolve_asset_in_project(project_dir, plan.get("bgmPath"))
    logo_file = _resolve_asset_in_project(project_dir, plan.get("logoPath"))
    channel_name = plan.get("channelName")
    bgm_duck_db = float(plan.get("bgmDuckDb", -24) or -24)

    with tempfile.TemporaryDirectory(prefix="belgesel_trailer_") as tmp_str:
        tmp_dir = Path(tmp_str)
        clip_files: list[Path] = []
        spoken_segments: list[tuple[float, float, float, float]] = []
        # tuple: (timeline_start, timeline_end, src_audio_start, src_audio_end)

        cursor_t = 0.0
        total_items = len(items)

        for idx, item in enumerate(items):
            kind = str(item.get("kind") or "clip").strip().lower()
            dur = max(1.5, float(item.get("durationSec") or 3.5))
            clip_out = tmp_dir / f"seg_{idx:03d}.mp4"
            pct = 8.0 + (idx / max(1, total_items)) * 62.0
            emit_progress(1, pct, f"Trailer parçası hazırlanıyor ({idx + 1}/{total_items})", eta_sec=max(4, total_items - idx))

            if kind == "title_card":
                kicker = str(item.get("kicker") or "BÜYÜK GİZEM")
                headline = str(item.get("headline") or plan.get("projectTitle") or "FRAGMANDA")
                subline = str(item.get("subline") or "")
                tone = "red" if str(item.get("accentTone") or "").lower() == "red" else "gold"
                rendered_html = _try_render_html_title_card(
                    TITLE_CARD_TEMPLATE,
                    {
                        "kicker": kicker,
                        "headline": headline,
                        "subline": subline,
                        "accentTone": tone,
                        "durationSec": dur,
                    },
                    dur,
                    clip_out,
                    ffmpeg_bin,
                    enc_cfg,
                )
                if not rendered_html:
                    _render_ffmpeg_title_card(
                        ffmpeg_bin, enc_cfg, clip_out, dur, kicker, headline, subline, tone
                    )
            elif kind == "cta_end":
                _render_cta_end_card(
                    ffmpeg_bin=ffmpeg_bin,
                    enc_cfg=enc_cfg,
                    out_mp4=clip_out,
                    duration_sec=dur,
                    headline=str(item.get("headline") or plan.get("ctaLabelTr") or "Tamamı Şimdi Kanalda"),
                    subline=str(item.get("subline") or "Abone Ol & Bildirimleri Aç"),
                    channel_name=channel_name if isinstance(channel_name, str) else None,
                    logo_path=logo_file,
                )
            else:
                src_media = _resolve_asset_in_project(project_dir, item.get("mediaPath"))
                if not src_media:
                    # Safe visual fallback card if a clip file is missing
                    _render_ffmpeg_title_card(
                        ffmpeg_bin,
                        enc_cfg,
                        clip_out,
                        dur,
                        str(item.get("actLabel") or "FRAGMAN"),
                        str(item.get("sceneTitle") or plan.get("projectTitle") or "BELGESEL"),
                        str(item.get("hookLineTr") or ""),
                        "gold",
                    )
                else:
                    _render_visual_clip(
                        ffmpeg_bin=ffmpeg_bin,
                        ffprobe_bin=ffprobe_bin,
                        enc_cfg=enc_cfg,
                        src_path=src_media,
                        out_mp4=clip_out,
                        duration_sec=dur,
                        camera_motion=str(item.get("cameraMotion") or "zoom_in"),
                    )

                if narrator_audio and item.get("useAudio"):
                    a_start = max(0.0, float(item.get("audioStartSec") or 0.0))
                    a_end = float(item.get("audioEndSec") or (a_start + dur))
                    if a_end > a_start + 0.3:
                        spoken_segments.append((cursor_t, cursor_t + dur, a_start, a_end))

            clip_files.append(clip_out)
            cursor_t += dur

        total_dur = max(1.5, cursor_t)
        emit_progress(2, 74.0, "Video dilimleri birleştiriliyor", eta_sec=10)

        concat_list = tmp_dir / "concat.txt"
        concat_lines = [f"file '{p.as_posix()}'" for p in clip_files]
        concat_list.write_text("\n".join(concat_lines) + "\n", encoding="utf-8")

        video_only_mp4 = tmp_dir / "trailer_video_only.mp4"
        rc_concat, err_concat = _run_ffmpeg_quiet(
            [
                ffmpeg_bin, "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
                "-f", "concat", "-safe", "0", "-i", str(concat_list),
                "-c", "copy",
                str(video_only_mp4),
            ],
            timeout_sec=120,
        )
        if rc_concat != 0:
            # Re-encode fallback if codecs differed across Playwright vs FFmpeg clips
            rc_reenc, err_reenc = _run_ffmpeg_quiet(
                [
                    ffmpeg_bin, "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
                    "-f", "concat", "-safe", "0", "-i", str(concat_list),
                    "-r", str(FPS),
                    "-vf", f"format={enc_cfg['pix_fmt']}",
                    "-an",
                    *enc_cfg["enc_args"],
                    str(video_only_mp4),
                ],
                timeout_sec=240,
            )
            if rc_reenc != 0:
                raise RuntimeError(f"Trailer video birleştirme hatası: {err_reenc[-400:]}")

        emit_progress(3, 86.0, "Broadcast ses miksajı & -14 LUFS normalizasyon", eta_sec=6)

        # Build clean audio mix: narrator slices + optional ducked BGM -> -14.0 LUFS
        mixed_wav = tmp_dir / "trailer_audio_mix.wav"
        has_speech = bool(narrator_audio and spoken_segments)
        has_bgm = bool(bgm_audio)

        if has_speech or has_bgm:
            aud_inputs: list[str] = ["-f", "lavfi", "-i", f"anullsrc=r=48000:cl=stereo:d={total_dur:.3f}"]
            filter_parts: list[str] = []
            mix_labels: list[str] = ["[0:a]"]
            next_idx = 1

            if has_speech and narrator_audio:
                aud_inputs.extend(["-i", str(narrator_audio)])
                narr_idx = next_idx
                next_idx += 1
                for s_i, (tl_st, tl_en, a_st, a_en) in enumerate(spoken_segments):
                    slice_dur = max(0.3, min(a_en - a_st, tl_en - tl_st))
                    delay_ms = max(0, int(round(tl_st * 1000)))
                    sp_fade = min(0.08, slice_dur * 0.15)
                    lbl = f"[sp{s_i}]"
                    filter_parts.append(
                        f"[{narr_idx}:a]atrim=start={a_st:.3f}:end={a_st + slice_dur:.3f},"
                        f"asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,"
                        f"afade=t=in:st=0:d={sp_fade:.3f},afade=t=out:st={max(0.01, slice_dur - sp_fade):.3f}:d={sp_fade:.3f},"
                        f"adelay={delay_ms}|{delay_ms}{lbl}"
                    )
                    mix_labels.append(lbl)

            if has_bgm and bgm_audio:
                aud_inputs.extend(["-stream_loop", "-1", "-i", str(bgm_audio)])
                bgm_idx = next_idx
                next_idx += 1
                duck_vol_db = max(-28.0, min(-10.0, bgm_duck_db if has_speech else -6.0))
                bgm_fade_out_st = max(0.1, total_dur - 1.8)
                filter_parts.append(
                    f"[{bgm_idx}:a]atrim=duration={total_dur:.3f},asetpts=PTS-STARTPTS,"
                    f"aformat=sample_rates=48000:channel_layouts=stereo,"
                    f"volume={duck_vol_db:.1f}dB,"
                    f"afade=t=in:st=0:d=0.6,afade=t=out:st={bgm_fade_out_st:.2f}:d=1.8[bgm_bed]"
                )
                mix_labels.append("[bgm_bed]")

            filter_parts.append(
                f"{''.join(mix_labels)}amix=inputs={len(mix_labels)}:duration=first:normalize=0,"
                f"loudnorm=I=-14.0:TP=-1.5:LRA=9[aout]"
            )

            rc_aud, err_aud = _run_ffmpeg_quiet(
                [
                    ffmpeg_bin, "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
                    *aud_inputs,
                    "-filter_complex", ";".join(filter_parts),
                    "-map", "[aout]",
                    "-ar", "48000", "-ac", "2",
                    str(mixed_wav),
                ],
                timeout_sec=120,
            )
            if rc_aud != 0:
                raise RuntimeError(f"Trailer ses miksaj hatası: {err_aud[-400:]}")
        else:
            rc_sil, err_sil = _run_ffmpeg_quiet(
                [
                    ffmpeg_bin, "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", f"anullsrc=r=48000:cl=stereo:d={total_dur:.3f}",
                    "-ar", "48000", "-ac", "2",
                    str(mixed_wav),
                ],
                timeout_sec=60,
            )
            if rc_sil != 0:
                raise RuntimeError(f"Sessiz ses izi hatası: {err_sil[-300:]}")

        tmp_final_mp4 = tmp_dir / "trailer_60s_1080p.tmp.mp4"
        rc_mux, err_mux = _run_ffmpeg_quiet(
            [
                ffmpeg_bin, "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
                "-i", str(video_only_mp4),
                "-i", str(mixed_wav),
                "-map", "0:v:0", "-map", "1:a:0",
                "-c:v", "copy",
                "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
                "-movflags", "+faststart",
                "-shortest",
                str(tmp_final_mp4),
            ],
            timeout_sec=120,
        )
        if rc_mux != 0:
            raise RuntimeError(f"Trailer mux hatası: {err_mux[-400:]}")

        shutil.move(str(tmp_final_mp4), str(final_out))

    emit_progress(3, 100.0, "60 sn Sinematik Trailer hazır!", eta_sec=0)
    print(f"TAMAMLANDI! Cikti dosyasi: {final_out}", flush=True)
    return final_out


def main() -> int:
    parser = argparse.ArgumentParser(description="BelgeselStudyosu v5.2.10 — 60s Trailer Renderer")
    parser.add_argument("--plan", required=True, help="trailer_plan.json dosya yolu")
    parser.add_argument("--out", default=None, help="Çıktı MP4 yolu (varsayılan: <proje>/output/trailer_60s_1080p.mp4)")
    parser.add_argument("--cpu", action="store_true", help="GPU yerine CPU libx264 zorla")
    args = parser.parse_args()

    out = render_trailer_from_plan(
        plan_path=Path(args.plan),
        out_path=Path(args.out) if args.out else None,
        force_cpu=bool(args.cpu),
    )
    print(f"OK: {out}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
