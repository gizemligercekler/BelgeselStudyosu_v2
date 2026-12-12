#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
v4.7.5 Isolated Verification Suite — Zero-Transition-Black Engine (0 live LLM calls, 100% under tempfile.TemporaryDirectory()):
  a) Spoken-heading alignment shifting a chapter to the next scene clears stale `is_chapter_start`
     on the old scene; total `chapter_start` transitions == exact Chapter 2+ count (no double flags).
  b) `select_scene_transition` and `compute_zero_drift_transition_plan` NEVER pick `fadeblack`
     on any scene boundary; chapter transitions use `"fade"` (`0.75s`, `reason="chapter_start"`),
     and `plan_transition_audio_bridges` still schedules `CHAPTER_BRIDGE` SFX at `-18 dB`.
  c) Real `ffmpeg`: synthetic clip with `0.35s` black head & `0.35s` black tail is trimmed by
     `detect_video_black_edges` + `prepare_video_scene` to exact `l_frames` (0 black edges),
     while another clip with a `0.35s` dark moment in the MIDDLE returns `(0.0, 0.0)` and is
     untouched with exact `l_frames`.
  d) Real `ffmpeg` 3-scene pipeline (image -> chapter transition -> video with black edges) produces
     a merged MP4 with ZERO transition black dips under `blackdetect=d=0.12:pix_th=0.15`.
"""

from __future__ import annotations

from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import render_v2  # noqa: E402

BLACKDETECT_RE = re.compile(
    r"black_start:(?P<start>\d+(?:\.\d+)?)\s+black_end:(?P<end>\d+(?:\.\d+)?)\s+black_duration:(?P<dur>\d+(?:\.\d+)?)"
)


def _run_ffmpeg_checked(cmd: list[str]) -> str:
    safe_cmd = render_v2.ensure_ffmpeg_nostdin(cmd)
    proc = subprocess.run(
        safe_cmd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=60,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"FFmpeg failed ({proc.returncode}): {proc.stderr[-600:]}")
    return proc.stderr


def _detect_all_black_segments(ffmpeg_bin: str, mp4_path: Path, d: float = 0.12, pix_th: float = 0.15) -> list[tuple[float, float, float]]:
    stderr = _run_ffmpeg_checked([
        ffmpeg_bin,
        "-hide_banner",
        "-nostats",
        "-i", str(mp4_path),
        "-vf", f"blackdetect=d={d:.2f}:pix_th={pix_th:.2f}",
        "-an",
        "-f", "null",
        "-",
    ])
    out: list[tuple[float, float, float]] = []
    for m in BLACKDETECT_RE.finditer(stderr):
        out.append((float(m.group("start")), float(m.group("end")), float(m.group("dur"))))
    return out


def _probe_frame_count(ffprobe_bin: str, mp4_path: Path) -> int:
    proc = subprocess.run(
        [
            ffprobe_bin,
            "-v", "error",
            "-count_frames",
            "-select_streams", "v:0",
            "-show_entries", "stream=nb_read_frames",
            "-of", "default=noprint_wrappers=1:nokey=1",
            str(mp4_path),
        ],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        timeout=30,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"ffprobe failed for {mp4_path}")
    return int(proc.stdout.strip())


def _make_bright_image(ffmpeg_bin: str, out_png: Path, color: str = "0xD6A85A") -> None:
    _run_ffmpeg_checked([
        ffmpeg_bin,
        "-y", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", f"color=c={color}:s=1920x1080:d=1",
        "-frames:v", "1",
        str(out_png),
    ])


def _make_video_with_black_edges(
    ffmpeg_bin: str,
    out_mp4: Path,
    head_black_sec: float = 0.35,
    mid_bright_sec: float = 3.50,
    tail_black_sec: float = 0.35,
    fps: int = 30,
) -> None:
    fc = (
        f"[0:v]fps={fps},format=yuv420p,setsar=1[v0];"
        f"[1:v]fps={fps},format=yuv420p,setsar=1[v1];"
        f"[2:v]fps={fps},format=yuv420p,setsar=1[v2];"
        f"[v0][v1][v2]concat=n=3:v=1:a=0,format=yuv420p[vout]"
    )
    _run_ffmpeg_checked([
        ffmpeg_bin,
        "-y", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", f"color=c=black:s=640x360:r={fps}:d={head_black_sec:.3f}",
        "-f", "lavfi", "-i", f"color=c=0x4A90D9:s=640x360:r={fps}:d={mid_bright_sec:.3f}",
        "-f", "lavfi", "-i", f"color=c=black:s=640x360:r={fps}:d={tail_black_sec:.3f}",
        "-filter_complex", fc,
        "-map", "[vout]",
        "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-pix_fmt", "yuv420p",
        "-an",
        str(out_mp4),
    ])


def _make_video_with_mid_dark_moment(
    ffmpeg_bin: str,
    out_mp4: Path,
    pre_sec: float = 2.0,
    dark_sec: float = 0.35,
    post_sec: float = 2.0,
    fps: int = 30,
) -> None:
    fc = (
        f"[0:v]fps={fps},format=yuv420p,setsar=1[v0];"
        f"[1:v]fps={fps},format=yuv420p,setsar=1[v1];"
        f"[2:v]fps={fps},format=yuv420p,setsar=1[v2];"
        f"[v0][v1][v2]concat=n=3:v=1:a=0,format=yuv420p[vout]"
    )
    _run_ffmpeg_checked([
        ffmpeg_bin,
        "-y", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", f"color=c=0xC88A4B:s=640x360:r={fps}:d={pre_sec:.3f}",
        "-f", "lavfi", "-i", f"color=c=black:s=640x360:r={fps}:d={dark_sec:.3f}",
        "-f", "lavfi", "-i", f"color=c=0x5A9E6F:s=640x360:r={fps}:d={post_sec:.3f}",
        "-filter_complex", fc,
        "-map", "[vout]",
        "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-pix_fmt", "yuv420p",
        "-an",
        str(out_mp4),
    ])


class TestV475ZeroTransitionBlack(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.ffmpeg_bin = shutil.which("ffmpeg")
        cls.ffprobe_bin = shutil.which("ffprobe")
        if not cls.ffmpeg_bin or not cls.ffprobe_bin:
            raise RuntimeError("ffmpeg/ffprobe are required for v4.7.5 real-FFmpeg tests")

    def test_a_spoken_heading_shift_clears_stale_chapter_start_flags(self) -> None:
        """
        When spoken-heading alignment shifts Chapter 2 from Scene #2 (raw t=10.0s) to Scene #3
        (spoken around t=16.5s), stale is_chapter_start on Scene #2 MUST be cleared so total
        chapter_start flags == exact number of Chapter 2+ chapters (no double chapter starts).
        """
        scenes = [
            {"durationSec": 10.0, "startSec": 0.0, "endSec": 10.0, "mediaType": "ai_image"},
            {"durationSec": 6.0, "startSec": 10.0, "endSec": 16.0, "mediaType": "ai_image"},
            {"durationSec": 10.0, "startSec": 16.0, "endSec": 26.0, "mediaType": "ai_image"},
            {"durationSec": 8.0, "startSec": 26.0, "endSec": 34.0, "mediaType": "ai_image"},
            {"durationSec": 8.0, "startSec": 34.0, "endSec": 42.0, "mediaType": "ai_image"},
        ]
        # Raw chapter 2 says startSec=10.0 (initially mapped to scene index 1 by resolve_scene_chapter_flags),
        # but the actual spoken words for Chapter 2 occur at 16.6s (scene index 2 boundary at 16.0s)!
        # Chapter 3 starts at 26.0s (initially scene index 3), spoken at 34.5s (shifts to scene index 4).
        chapter_titles = [
            {"startSec": 0.0, "eyebrow": "BÖLÜM 1", "title": "Açılış"},
            {"startSec": 10.0, "eyebrow": "BÖLÜM 2", "title": "Taş Tapınakların Sırrı"},
            {"startSec": 26.0, "eyebrow": "BÖLÜM 3", "title": "Gökyüzü ve İnanç"},
        ]
        transcript_words = [
            {"word": "sona", "start": 15.2, "end": 15.6},
            {"word": "erer.", "start": 15.65, "end": 16.0},
            {"word": "Taş", "start": 16.4, "end": 16.8},
            {"word": "Tapınakların", "start": 16.85, "end": 17.5},
            {"word": "Sırrı", "start": 17.55, "end": 18.1},
            {"word": "tarihi", "start": 33.0, "end": 33.5},
            {"word": "anlatır.", "start": 33.55, "end": 34.0},
            {"word": "Gökyüzü", "start": 34.4, "end": 34.9},
            {"word": "ve", "start": 34.95, "end": 35.15},
            {"word": "İnanç", "start": 35.2, "end": 35.8},
        ]

        plan = render_v2.compute_zero_drift_transition_plan(
            scenes=scenes,
            fps=30,
            chapter_titles=chapter_titles,
            chapter_pause_sec=3.0,
            transcript_words_or_segments=transcript_words,
            audio_path=None,
        )

        enriched = plan["enriched_scenes"]
        marked_indices = [i for i, sc in enumerate(enriched) if sc.get("is_chapter_start") is True]
        expected_chapter_two_plus = len(chapter_titles) - 1  # 2 (Bölüm 2 & Bölüm 3)

        self.assertEqual(
            len(marked_indices),
            expected_chapter_two_plus,
            f"Expected exactly {expected_chapter_two_plus} chapter_start flags, got {marked_indices}",
        )
        # Old raw positions (index 1 and index 3) must NOT remain marked True
        self.assertFalse(enriched[0].get("is_chapter_start"))
        self.assertFalse(enriched[1].get("is_chapter_start"), "Stale Chapter 2 flag on Scene #2 must be cleared!")
        self.assertTrue(enriched[2].get("is_chapter_start"), "Shifted Chapter 2 must be on Scene #3!")
        self.assertFalse(enriched[3].get("is_chapter_start"), "Stale Chapter 3 flag on Scene #4 must be cleared!")
        self.assertTrue(enriched[4].get("is_chapter_start"), "Shifted Chapter 3 must be on Scene #5!")

        # Transitions must have exact same count of chapter_start and ZERO fadeblack
        ch_transitions = [tr for tr in plan["transitions"] if tr.get("reason") == "chapter_start"]
        self.assertEqual(len(ch_transitions), expected_chapter_two_plus)
        self.assertEqual(plan["counts"]["fadeblack"], 0)
        self.assertEqual(plan["drift_frames"], 0)

    def test_b_no_fadeblack_and_chapter_bridge_sfx_preserved(self) -> None:
        """
        select_scene_transition & transition plan never emit fadeblack; chapter starts use
        fade (0.75s, reason='chapter_start') and still trigger CHAPTER_BRIDGE SFX at -18 dB.
        """
        prev_sc = {"durationSec": 6.0, "mediaType": "ai_image", "chapter": "BÖLÜM 1"}
        ch_sc = {"durationSec": 6.0, "mediaType": "ai_image", "is_chapter_start": True}
        spec = render_v2.select_scene_transition(prev_sc, ch_sc)
        self.assertEqual(spec["transition"], "fade")
        self.assertEqual(spec["reason"], "chapter_start")
        self.assertAlmostEqual(spec["duration"], 0.75, places=2)

        scenes = [
            {"durationSec": 5.0, "mediaType": "ai_image"},
            {"durationSec": 5.0, "mediaType": "ai_image", "is_chapter_start": True},
            {"durationSec": 5.0, "mediaType": "motion_graphic", "motionSpec": {"template": "route_map"}},
            {"durationSec": 5.0, "mediaType": "ai_image"},
        ]
        plan = render_v2.compute_zero_drift_transition_plan(scenes=scenes, fps=30)
        self.assertEqual(plan["counts"]["fadeblack"], 0)
        self.assertTrue(all(tr["transition"] != "fadeblack" for tr in plan["transitions"]))
        ch_tr = [tr for tr in plan["transitions"] if tr["reason"] == "chapter_start"]
        self.assertEqual(len(ch_tr), 1)
        self.assertEqual(ch_tr[0]["transition"], "fade")
        self.assertAlmostEqual(ch_tr[0]["requested_duration"], 0.75, places=2)

        with tempfile.TemporaryDirectory() as td:
            sfx_root = Path(td)
            (sfx_root / "whoosh_reveal").mkdir(parents=True)
            (sfx_root / "page_turn").mkdir(parents=True)
            (sfx_root / "whoosh_reveal" / "whoosh_01.wav").write_bytes(b"RIFF....WAVEfmt ")
            (sfx_root / "page_turn" / "paper_01.wav").write_bytes(b"RIFF....WAVEfmt ")

            bridges = render_v2.plan_transition_audio_bridges(
                transitions=plan["transitions"],
                sfx_library_dir=sfx_root,
                existing_sfx_times=[],
                ffprobe_bin=None,
            )
            ch_bridges = [b for b in bridges if b.get("bridgeRole") == "chapter"]
            ed_bridges = [b for b in bridges if b.get("bridgeRole") == "editorial"]
            self.assertEqual(len(ch_bridges), 1, "Chapter fade transition must still plan CHAPTER_BRIDGE SFX")
            self.assertEqual(ch_bridges[0]["effectiveDb"], render_v2.CHAPTER_BRIDGE_DB)
            self.assertEqual(ch_bridges[0]["categoryId"], "whoosh_reveal")
            self.assertEqual(len(ed_bridges), 1)
            self.assertEqual(ed_bridges[0]["effectiveDb"], render_v2.EDITORIAL_BRIDGE_DB)

    def test_c_real_ffmpeg_black_edge_trimmer_and_mid_dark_preservation(self) -> None:
        """
        Real ffmpeg test:
          1) Clip with 0.35s black head & 0.35s black tail -> detect_video_black_edges trims both,
             prepare_video_scene outputs exact l_frames with 0 black frames.
          2) Clip with 0.35s dark moment in the MIDDLE -> detect_video_black_edges returns (0.0, 0.0),
             prepare_video_scene preserves the mid-clip dark scene and exact l_frames.
        """
        assert self.ffmpeg_bin and self.ffprobe_bin
        fps = 30
        with tempfile.TemporaryDirectory(prefix="v475_edges_") as td:
            root = Path(td)
            edge_clip = root / "black_edges.mp4"
            mid_clip = root / "mid_dark.mp4"
            _make_video_with_black_edges(self.ffmpeg_bin, edge_clip, 0.35, 3.50, 0.35, fps=fps)
            _make_video_with_mid_dark_moment(self.ffmpeg_bin, mid_clip, 2.00, 0.35, 2.00, fps=fps)

            # 1) Detect black edges on clip with black head & tail
            h_trim, t_trim = render_v2.detect_video_black_edges(
                video_path=edge_clip,
                ffmpeg_bin=self.ffmpeg_bin,
                ffprobe_bin=self.ffprobe_bin,
            )
            self.assertGreaterEqual(h_trim, 0.35, f"Expected head trim >= 0.35s, got {h_trim}")
            self.assertLessEqual(h_trim, 0.65, f"Head trim must not exceed 0.65s, got {h_trim}")
            self.assertGreaterEqual(t_trim, 0.35, f"Expected tail trim >= 0.35s, got {t_trim}")
            self.assertLessEqual(t_trim, 0.65, f"Tail trim must not exceed 0.65s, got {t_trim}")

            # Run prepare_video_scene and verify exact frame count & ZERO black frames
            target_frames = 120  # 4.0s @ 30fps
            prep_edge_out = root / "prep_edge.mp4"
            sm_edge = {
                "scene_num": 1,
                "label": "EdgeClip",
                "media_type": "stock_video",
                "video_fit_mode": "auto",
                "video_clips": [{"path": edge_clip}],
                "l_frames": target_frames,
                "chapter_pause_frames": 0,
                "prepared_video_path": prep_edge_out,
            }
            render_v2.prepare_video_scene(
                scene_meta=sm_edge,
                ffmpeg_bin=self.ffmpeg_bin,
                ffprobe_bin=self.ffprobe_bin,
                fps=fps,
                zoom_speed=0.04,
                threads_per_worker=2,
            )
            self.assertEqual(
                _probe_frame_count(self.ffprobe_bin, prep_edge_out),
                target_frames,
                "Prepared clip frame count must match l_frames exactly (0.0000s Zero-Drift)",
            )
            edge_blacks = _detect_all_black_segments(self.ffmpeg_bin, prep_edge_out, d=0.10, pix_th=0.15)
            self.assertEqual(
                edge_blacks,
                [],
                f"Prepared clip after auto-trim must have 0 black frames, found {edge_blacks}",
            )

            # 2) Clip with 0.35s dark moment in the MIDDLE must NOT be trimmed
            h_mid, t_mid = render_v2.detect_video_black_edges(
                video_path=mid_clip,
                ffmpeg_bin=self.ffmpeg_bin,
                ffprobe_bin=self.ffprobe_bin,
            )
            self.assertEqual((h_mid, t_mid), (0.0, 0.0), f"Mid-clip dark moment must NEVER be trimmed, got {(h_mid, t_mid)}")

            prep_mid_out = root / "prep_mid.mp4"
            sm_mid = {
                "scene_num": 2,
                "label": "MidDarkClip",
                "media_type": "ai_video",
                "video_fit_mode": "auto",
                "video_clips": [{"path": mid_clip}],
                "l_frames": 120,
                "chapter_pause_frames": 0,
                "prepared_video_path": prep_mid_out,
            }
            render_v2.prepare_video_scene(
                scene_meta=sm_mid,
                ffmpeg_bin=self.ffmpeg_bin,
                ffprobe_bin=self.ffprobe_bin,
                fps=fps,
                zoom_speed=0.04,
                threads_per_worker=2,
            )
            self.assertEqual(_probe_frame_count(self.ffprobe_bin, prep_mid_out), 120)
            mid_blacks = _detect_all_black_segments(self.ffmpeg_bin, prep_mid_out, d=0.12, pix_th=0.15)
            self.assertEqual(len(mid_blacks), 1, f"Mid-clip dark moment must remain preserved, found {mid_blacks}")
            self.assertGreater(mid_blacks[0][0], 1.5, "Mid-clip dark moment must stay near the middle (~2.0s)")

    def test_d_real_ffmpeg_3scene_merge_has_zero_transition_black_dips(self) -> None:
        """
        Real ffmpeg 3-scene merge (bright image -> chapter transition fade 0.75s -> bright image
        -> standard fade 0.55s -> video clip with black head/tail auto-trimmed) produces
        0 black dips under blackdetect=d=0.12:pix_th=0.15 across all transitions.
        """
        assert self.ffmpeg_bin and self.ffprobe_bin
        fps = 30
        with tempfile.TemporaryDirectory(prefix="v475_3scene_") as td:
            root = Path(td)
            img1 = root / "s1.png"
            img2 = root / "s2.png"
            vid3_raw = root / "s3_raw.mp4"
            _make_bright_image(self.ffmpeg_bin, img1, "0xD99B26")
            _make_bright_image(self.ffmpeg_bin, img2, "0x3B82F6")
            _make_video_with_black_edges(self.ffmpeg_bin, vid3_raw, 0.35, 3.60, 0.35, fps=fps)

            scenes = [
                {"durationSec": 3.5, "mediaType": "ai_image"},
                {"durationSec": 3.5, "mediaType": "ai_image", "is_chapter_start": True},
                {"durationSec": 3.5, "mediaType": "stock_video"},
            ]
            plan = render_v2.compute_zero_drift_transition_plan(scenes=scenes, fps=fps)
            self.assertEqual(plan["drift_frames"], 0)
            self.assertEqual(plan["counts"]["fadeblack"], 0)
            self.assertEqual(plan["transitions"][0]["transition"], "fade")
            self.assertEqual(plan["transitions"][0]["reason"], "chapter_start")

            # Prepare video scene #3 using v4.7.5 auto black-edge trimmer
            sp3 = plan["scene_plans"][2]
            prep3 = root / "prep_s3.mp4"
            sm3 = {
                "scene_num": 3,
                "label": "Scene 3 Video",
                "media_type": "stock_video",
                "video_fit_mode": "auto",
                "video_clips": [{"path": vid3_raw}],
                "l_frames": sp3["l_frames"],
                "chapter_pause_frames": 0,
                "prepared_video_path": prep3,
            }
            render_v2.prepare_video_scene(
                scene_meta=sm3,
                ffmpeg_bin=self.ffmpeg_bin,
                ffprobe_bin=self.ffprobe_bin,
                fps=fps,
                zoom_speed=0.04,
                threads_per_worker=2,
            )

            # Render all 3 bodies + 2 transitions via render_segment_job and concat
            enc_args = ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "20", "-pix_fmt", "yuv420p"]
            metas = [
                {"is_video": False, "img_path": img1, "prepared_video_path": None, **plan["scene_plans"][0]},
                {"is_video": False, "img_path": img2, "prepared_video_path": None, **plan["scene_plans"][1]},
                {"is_video": True, "img_path": None, "prepared_video_path": prep3, **plan["scene_plans"][2]},
            ]
            seg_files: list[Path] = []
            seg_idx = 0
            for i, sm in enumerate(metas):
                body_f = sm["timeline_f"] - sm["head_f"]
                if body_f > 0:
                    out_p = root / f"seg_{seg_idx:03d}_body.mp4"
                    seg_idx += 1
                    seg_files.append(out_p)
                    render_v2.render_segment_job(
                        job={
                            "kind": "body",
                            "scene_num": i + 1,
                            "label": f"S{i + 1}",
                            "media_type": "stock_video" if sm["is_video"] else "ai_image",
                            "camera_motion": "zoom_in",
                            "a_is_video": sm["is_video"],
                            "a_img_path": sm["img_path"],
                            "a_video_path": sm["prepared_video_path"],
                            "a_start_f": sm["head_f"],
                            "a_total_frames": sm["l_frames"],
                            "a_camera_motion": "zoom_in",
                            "a_pose0": (1.0, 0.5, 0.5),
                            "a_pose1": (1.05, 0.5, 0.5),
                            "frames": body_f,
                            "t0_sec": 0.0,
                            "rel_sub_ass": None,
                            "rel_kinetic_ass": None,
                            "rel_chap_ass": None,
                            "out_path": out_p,
                        },
                        ffmpeg_bin=self.ffmpeg_bin,
                        base_dir=root,
                        fps=fps,
                        enc_args=enc_args,
                        threads_per_worker=2,
                    )
                if i < 2 and plan["transitions"][i]["frames"] > 0:
                    tr = plan["transitions"][i]
                    sm_next = metas[i + 1]
                    out_xf = root / f"seg_{seg_idx:03d}_xf.mp4"
                    seg_idx += 1
                    seg_files.append(out_xf)
                    render_v2.render_segment_job(
                        job={
                            "kind": "dissolve",
                            "transition": tr["transition"],
                            "scene_num": i + 1,
                            "label": f"S{i + 1}->S{i + 2}",
                            "a_is_video": sm["is_video"],
                            "a_img_path": sm["img_path"],
                            "a_video_path": sm["prepared_video_path"],
                            "a_start_f": sm["timeline_f"],
                            "a_total_frames": sm["l_frames"],
                            "a_camera_motion": "zoom_in",
                            "a_pose0": (1.04, 0.5, 0.5),
                            "a_pose1": (1.05, 0.5, 0.5),
                            "b_is_video": sm_next["is_video"],
                            "b_img_path": sm_next["img_path"],
                            "b_video_path": sm_next["prepared_video_path"],
                            "b_start_f": 0,
                            "b_total_frames": sm_next["l_frames"],
                            "b_camera_motion": "zoom_in",
                            "b_pose0": (1.0, 0.5, 0.5),
                            "b_pose1": (1.01, 0.5, 0.5),
                            "frames": tr["frames"],
                            "t0_sec": 0.0,
                            "rel_sub_ass": None,
                            "rel_kinetic_ass": None,
                            "rel_chap_ass": None,
                            "out_path": out_xf,
                        },
                        ffmpeg_bin=self.ffmpeg_bin,
                        base_dir=root,
                        fps=fps,
                        enc_args=enc_args,
                        threads_per_worker=2,
                    )

            concat_txt = root / "concat.txt"
            concat_txt.write_text(
                "\n".join(f"file '{p.as_posix()}'" for p in seg_files) + "\n",
                encoding="utf-8",
            )
            merged_mp4 = root / "merged_3scene.mp4"
            _run_ffmpeg_checked([
                self.ffmpeg_bin,
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "concat", "-safe", "0",
                "-i", str(concat_txt),
                "-c:v", "copy",
                "-an",
                str(merged_mp4),
            ])

            self.assertEqual(
                _probe_frame_count(self.ffprobe_bin, merged_mp4),
                plan["expected_total_frames"],
                "3-scene merged MP4 must have exact planned frame count (0.0000s Zero-Drift)",
            )
            blacks = _detect_all_black_segments(self.ffmpeg_bin, merged_mp4, d=0.12, pix_th=0.15)
            self.assertEqual(
                blacks,
                [],
                f"3-scene merged MP4 must have ZERO transition black dips, found {blacks}",
            )


if __name__ == "__main__":
    unittest.main(verbosity=2)
