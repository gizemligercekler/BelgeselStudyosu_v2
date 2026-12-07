#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Belgesel Studyosu v2 — Bagimsiz Kisisel Medya Tasnif & Indeksleme Uygulamasi (index_library.py)
-----------------------------------------------------------------------------------------------
Ozellikler:
- Ozyinelemeli tarama (resim + video)
- Sifir API maliyetli SHA-256 kopya (duplicate) tespiti + onceki local_library.json resume
- FFprobe ile gercek cozunurluk, yon (landscape/portrait/square), sure ve FPS analizi
- Ultra-ekonomik Gemini Flash Vision analizi:
  * Resimler: max 512px JPEG onizleme
  * Videolar: %15, %50, %85 noktalarindan yatay 3'lu serit JPEG (tile=3x1)
  * Coklu API anahtari rotasyonu (--api-key, GEMINI_API_KEY, belgeselci/.env, api_keys.txt)
- 3 guvenli tasnif modu: index (dokunmaz) | copy (kopyalar) | move (tasir + undo_log.json)
- --undo ile tek komutta tum tasinan dosyalari eski konum ve adlarina geri alma
"""

from __future__ import annotations

import argparse
import base64
from contextlib import nullcontext
from datetime import datetime, timezone
import hashlib
import io
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple, Union
import urllib.error
import urllib.parse
import urllib.request

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
        except Exception:
            pass

SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_LIBRARY_PATH = SCRIPT_DIR / "local_library.json"
DEFAULT_UNDO_LOG_PATH = SCRIPT_DIR / "undo_log.json"
DEFAULT_API_KEYS_FILE = SCRIPT_DIR / "api_keys.txt"
DEFAULT_VISION_CONFIG_PATH = SCRIPT_DIR / "vision_config.json"
BELGESELCI_ENV_FILE = SCRIPT_DIR.parent / "belgeselci" / ".env"

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"}
VIDEO_EXTS = {".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"}
ALL_MEDIA_EXTS = IMAGE_EXTS | VIDEO_EXTS

CATEGORIES: List[str] = [
    "Antik_Mimari",
    "El_Yazmalari_ve_Metinler",
    "Dinler_Tarihi",
    "Bilim_ve_Astronomi",
    "Savas_ve_Tarih",
    "Col_ve_Doga",
    "Deniz_ve_Sehir",
    "Harita_ve_Arsiv",
    "Insan_ve_Portre",
    "Soyut_ve_Atmosfer",
    "Diger",
]
CATEGORY_SET = set(CATEGORIES)

PRIMARY_VISION_MODEL = "gemini-3.1-flash-lite"
FALLBACK_VISION_MODEL = "gemini-4-hydrogen"
DEFAULT_COLAB_VISION_MODEL = "qwen4:latest"
VISION_PROVIDERS = ("colab", "colab_then_gemini", "gemini")
MEDIA_FILTERS = ("all", "video", "image")
SCAN_SCOPES = ("new_only", "rescan_all")
DEFAULT_BATCH_SIZE = 8
DEFAULT_KEY_MIN_INTERVAL_SEC = 3.5
DEFAULT_KEY_COOLDOWN_SEC = 60.0
MIN_QUALITY_WIDTH = 1000
MIN_QUALITY_HEIGHT = 560
MIN_QUALITY_ASPECT = 1.2
MIN_QUALITY_VIDEO_SEC = 2.0
QUARANTINE_DIR_NAME = "_ELENENLER"
DUPLICATE_QUARANTINE_DIR_NAME = "_quarantine_duplicates"
QUARANTINE_DIR_NAMES = {QUARANTINE_DIR_NAME, DUPLICATE_QUARANTINE_DIR_NAME}
DEFAULT_IMAGE_DHASH_THRESHOLD = 3
DEFAULT_IMAGE_ASPECT_TOLERANCE = 0.04
DEFAULT_IMAGE_MIN_COSINE = 0.97
DEFAULT_IMAGE_MAX_MAD = 10.0 / 255.0
DEFAULT_VIDEO_DHASH_THRESHOLD = 3
DEFAULT_VIDEO_DURATION_TOLERANCE_SEC = 0.35
DEFAULT_VIDEO_MIN_COSINE = 0.96
DEFAULT_VIDEO_MAX_MAD = 12.0 / 255.0
DEFAULT_VIDEO_ASPECT_TOLERANCE = 0.05
MIN_VISUAL_FRAME_LUMA = 14.0
MAX_VISUAL_FRAME_LUMA = 242.0
MIN_VISUAL_FRAME_STDDEV = 12.0

TR_MAP = str.maketrans({
    "ç": "c", "ğ": "g", "ı": "i", "İ": "i", "ö": "o", "ş": "s", "ü": "u",
    "Ç": "c", "Ğ": "g", "I": "i", "Ö": "o", "Ş": "s", "Ü": "u",
})

PLACEHOLDER_KEYS = {
    "",
    "MY_GEMINI_API_KEY",
    "YOUR_GEMINI_API_KEY",
    "YOUR_API_KEY",
    "REPLACE_ME",
}

CLEAN_NAME_RULE = (
    "clean_name alaninda eski dosya adini (yeni_teori, kur02, dilmun02, taslarin_sessizligi gibi "
    "soyut, kisa veya sayisal adlari) ASLA kopyalama! clean_name mutlaka gorselin icinde FIZIKSEL "
    "olarak ne gorundugunu anlatan 3-6 kelimelik net, betimleyici Turkce/ASCII ad olsun "
    "(ornek: mitra_kabartmasi_ve_yeralti_tapinagi, mesaleli_yeralti_tunelinde_yuruyenler). "
    "Eski dosya adini sadece gercek bir tarihi kisi/mekan adiysa (ornek: Darwin, Zerzevan, San Clemente) "
    "tamamlayici baglam olarak kullan."
)

QUALITY_RULES_PROMPT = (
    "KALITE HAKEMI KURALLARI (16:9 1080p sinematik belgesel yayini icin):\n"
    "- quality_score: 1 ile 10 arasi tam sayi.\n"
    "  * 1-4 (reject): Cizgi film / anime / 3D oyun grafigi, bozuk YZ artefakti (bozuk el/yuz/yamuk mimari), "
    "stok filigrani / ekran yazisi / kanal logosu veya agir bulaniklik varsa KESINLIKLE 1-4 ver.\n"
    "  * 5-6 (review): Orta kalite, hafif kusur veya insan gozuyle kontrol gerektiriyor.\n"
    "  * 7-10 (keep): Temiz, net, sinematik, belgeselde dogrudan kullanilabilir profesyonel kalite.\n"
    "- quality_verdict: puana gore tam biri -> 'reject' (1-4), 'review' (5-6), 'keep' (7-10)\n"
    "- quality_reasons: 1-3 adet kisa Turkce sebep listesi (ornek: ['Stok filigrani var'], ['Cizgi film tarzi'], ['Net sinematik cekim'])"
)

VISION_PROMPT = (
    "Sen bir belgesel arsiv uzmani ve sanat yonetmenisin. Verilen gorseli (veya videodan %15, %50, %85 noktalarindan "
    "alinmis temsili kareleri) analiz et ve YALNIZCA gecerli bir JSON nesnesi don (markdown, dusunce metni veya aciklama ekleme).\n"
    "Gerekli JSON alanlari:\n"
    f"- clean_name: kucuk harf ASCII dosya adi (sadece a-z, 0-9, _; en fazla 55 karakter, ornek: gobeklitepe_t_dikilitas_akbaba_kabartma). SERT KURAL: {CLEAN_NAME_RULE}\n"
    "- title_tr: kisa, aciklayici, gorselde fiziksel olarak goruneni anlatan Turkce baslik (3-8 kelime)\n"
    f"- category: su listeden TAM BIRI -> {', '.join(CATEGORIES)}\n"
    "- era: tahmini tarihsel donem veya atmosfer (ornek: 'Neolitik Cag', 'Roma Donemi', 'Orta Cag', 'Modern', 'Belirsiz')\n"
    "- origin_guess: 'real' (gercek cekim/fotograf/arsiv) veya 'ai' (yapay zeka uretimi/dijital cizim)\n"
    "- tags_en: 10-15 adet spesifik Ingilizce belgesel arama etiketi (liste; konu, mekan, obje, atmosfer, donem, kamera acisi)\n"
    "- tags_tr: 10-15 adet spesifik Turkce belgesel arama etiketi (liste; konu, mekan, obje, atmosfer, donem, sahne detayi)\n"
    "- description_tr: 1 net Turkce cumlelik gorsel/video aciklamasi\n"
    f"{QUALITY_RULES_PROMPT}\n"
)

QUALITY_SINGLE_PROMPT = (
    "Sen bir belgesel sanat yonetmenisin. Verilen gorselin veya video karelerinin YALNIZCA belgesel yayin kalitesini "
    "degerlendir ve YALNIZCA gecerli bir JSON nesnesi don (markdown veya aciklama ekleme).\n"
    f"{QUALITY_RULES_PROMPT}\n"
)

BATCH_VISION_PROMPT = (
    "Sen bir belgesel arsiv uzmani ve sanat yonetmenisin. Yukarida 'ITEM #0', 'ITEM #1', ... seklinde siralanmis "
    "tum gorselleri (veya videodan %15, %50, %85 noktalarindan alinmis 3'lu kare seritlerini) analiz et "
    "ve YALNIZCA gecerli bir JSON DIZISI (array) don (markdown/aciklama ekleme).\n"
    "Her eleman icin gerekli JSON alanlari:\n"
    "- index: ilgili gorselin tam sayi indeksi (0, 1, 2, ...)\n"
    f"- clean_name: kucuk harf ASCII dosya adi (sadece a-z, 0-9, _; en fazla 55 karakter). SERT KURAL: {CLEAN_NAME_RULE}\n"
    "- title_tr: kisa, aciklayici, gorselde fiziksel olarak goruneni anlatan Turkce baslik (3-8 kelime)\n"
    f"- category: su listeden TAM BIRI -> {', '.join(CATEGORIES)}\n"
    "- era: tahmini tarihsel donem veya atmosfer (ornek: 'Roma Donemi', 'Orta Cag', 'Modern', 'Belirsiz')\n"
    "- origin_guess: 'real' (gercek cekim/fotograf/arsiv) veya 'ai' (yapay zeka uretimi/dijital cizim)\n"
    "- tags_en: 10-15 adet spesifik Ingilizce arama etiketi (liste)\n"
    "- tags_tr: 10-15 adet spesifik Turkce arama etiketi (liste)\n"
    "- description_tr: 1-2 cumlelik net Turkce gorsel aciklamasi\n"
    f"{QUALITY_RULES_PROMPT}\n"
    "ONEMLI: Verilen her ITEM #i icin dizide tam olarak bir sonuc nesnesi bulunmalidir.\n"
)

QUALITY_AUDIT_BATCH_PROMPT = (
    "Sen bir belgesel sanat yonetmenisin. Yukarida 'ITEM #0', 'ITEM #1', ... seklinde siralanmis "
    "tum gorsellerin YALNIZCA belgesel yayin kalitesini degerlendir ve gecerli bir JSON DIZISI (array) don.\n"
    "Her eleman icin gerekli JSON alanlari:\n"
    "- index: ilgili gorselin tam sayi indeksi (0, 1, 2, ...)\n"
    f"{QUALITY_RULES_PROMPT}\n"
    "ONEMLI: Verilen her ITEM #i icin dizide tam olarak bir sonuc nesnesi bulunmalidir.\n"
)


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def atomic_write_json(target_path: Path, data: Any) -> None:
    target_path = Path(target_path)
    target_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = target_path.with_name(
        f"{target_path.name}.{os.getpid()}.{threading.get_ident()}.tmp"
    )
    try:
        text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
        with open(tmp_path, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        retry_win_file_op(
            lambda: os.replace(tmp_path, target_path),
            max_retries=5,
            delay_sec=0.15,
        )
    except Exception:
        try:
            if tmp_path.exists():
                tmp_path.unlink()
        except OSError:
            pass
        raise


def load_library(library_path: Path = DEFAULT_LIBRARY_PATH) -> Dict[str, Any]:
    path = Path(library_path)
    if not path.is_file():
        return {"schemaVersion": "1.0", "updatedAt": utc_now_iso(), "items": []}
    raw = path.read_text(encoding="utf-8-sig")
    data = json.loads(raw) if raw.strip() else {}
    if not isinstance(data, dict):
        return {"schemaVersion": "1.0", "updatedAt": utc_now_iso(), "items": []}
    items = data.get("items")
    if not isinstance(items, list):
        items = []
    return {
        "schemaVersion": str(data.get("schemaVersion") or "1.0"),
        "updatedAt": str(data.get("updatedAt") or utc_now_iso()),
        "items": items,
    }


def save_library(library_path: Path, library_data: Dict[str, Any]) -> None:
    library_data["updatedAt"] = utc_now_iso()
    atomic_write_json(library_path, library_data)


def load_undo_log(undo_log_path: Path = DEFAULT_UNDO_LOG_PATH) -> List[Dict[str, Any]]:
    path = Path(undo_log_path)
    if not path.is_file():
        return []
    try:
        raw = path.read_text(encoding="utf-8-sig")
        data = json.loads(raw) if raw.strip() else []
        if isinstance(data, dict) and isinstance(data.get("entries"), list):
            return data["entries"]
        if isinstance(data, list):
            return data
    except Exception:
        pass
    return []


def save_undo_log(undo_log_path: Path, entries: List[Dict[str, Any]]) -> None:
    payload = {
        "schemaVersion": "1.0",
        "updatedAt": utc_now_iso(),
        "entries": entries,
    }
    atomic_write_json(undo_log_path, payload)


def normalize_ollama_base_url(raw_url: str) -> str:
    url = str(raw_url or "").strip().rstrip("/")
    if not url:
        return ""
    for suffix in ("/api/chat", "/api/generate", "/api/tags", "/v1/chat/completions", "/v1/models", "/v1"):
        if url.lower().endswith(suffix):
            url = url[: -len(suffix)].rstrip("/")
    return url


def load_vision_config(config_path: Path = DEFAULT_VISION_CONFIG_PATH) -> Dict[str, Any]:
    defaults: Dict[str, Any] = {
        "provider": "colab",
        "colabUrl": "",
        "colabModel": DEFAULT_COLAB_VISION_MODEL,
        "geminiModel": PRIMARY_VISION_MODEL,
    }
    path = Path(config_path)
    if not path.is_file():
        return defaults
    try:
        raw = path.read_text(encoding="utf-8-sig")
        data = json.loads(raw) if raw.strip() else {}
        if not isinstance(data, dict):
            return defaults
        provider = str(data.get("provider") or defaults["provider"]).strip().lower()
        if provider not in VISION_PROVIDERS:
            provider = defaults["provider"]
        return {
            "provider": provider,
            "colabUrl": normalize_ollama_base_url(str(data.get("colabUrl") or "")),
            "colabModel": str(data.get("colabModel") or DEFAULT_COLAB_VISION_MODEL).strip() or DEFAULT_COLAB_VISION_MODEL,
            "geminiModel": str(data.get("geminiModel") or PRIMARY_VISION_MODEL).strip() or PRIMARY_VISION_MODEL,
        }
    except Exception:
        return defaults


def save_vision_config(config: Dict[str, Any], config_path: Path = DEFAULT_VISION_CONFIG_PATH) -> Dict[str, Any]:
    provider = str(config.get("provider") or "colab").strip().lower()
    if provider not in VISION_PROVIDERS:
        provider = "colab"
    clean = {
        "provider": provider,
        "colabUrl": normalize_ollama_base_url(str(config.get("colabUrl") or "")),
        "colabModel": str(config.get("colabModel") or DEFAULT_COLAB_VISION_MODEL).strip() or DEFAULT_COLAB_VISION_MODEL,
        "geminiModel": str(config.get("geminiModel") or PRIMARY_VISION_MODEL).strip() or PRIMARY_VISION_MODEL,
        "updatedAt": utc_now_iso(),
    }
    atomic_write_json(config_path, clean)
    return clean


def check_ffmpeg_tools() -> Tuple[str, str]:
    ffmpeg_bin = shutil.which("ffmpeg")
    ffprobe_bin = shutil.which("ffprobe")
    if not ffmpeg_bin or not ffprobe_bin:
        raise RuntimeError(
            "FFmpeg veya FFprobe bulunamadi! Windows: 'winget install Gyan.FFmpeg', macOS: 'brew install ffmpeg'."
        )
    return ffmpeg_bin, ffprobe_bin


def compute_sha256(file_path: Path) -> str:
    h = hashlib.sha256()
    with open(file_path, "rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def sanitize_clean_name(raw: str, fallback: str = "medya") -> str:
    text = str(raw or "").strip().translate(TR_MAP).lower()
    text = re.sub(r"[^a-z0-9\s_-]+", "", text)
    text = re.sub(r"[\s-]+", "_", text)
    text = re.sub(r"_+", "_", text).strip("_")
    if not text:
        fb = str(fallback or "medya").strip().translate(TR_MAP).lower()
        fb = re.sub(r"[^a-z0-9]+", "_", fb).strip("_")
        text = fb or "medya"
    return text[:55].rstrip("_") or "medya"


def classify_orientation(width: int, height: int) -> str:
    if width <= 0 or height <= 0:
        return "landscape"
    ratio = width / float(height)
    if ratio > 1.05:
        return "landscape"
    if ratio < 0.95:
        return "portrait"
    return "square"


def _parse_fps(raw_rate: str) -> Optional[float]:
    val = str(raw_rate or "").strip()
    if not val or val in ("0/0", "N/A"):
        return None
    if "/" in val:
        parts = val.split("/", 1)
        try:
            num = float(parts[0])
            den = float(parts[1])
            if den > 0 and num > 0:
                return round(num / den, 3)
        except ValueError:
            return None
        return None
    try:
        f = float(val)
        return round(f, 3) if f > 0 else None
    except ValueError:
        return None


def probe_media_metadata(file_path: Path, media_kind: str, ffprobe_bin: Optional[str] = None) -> Dict[str, Any]:
    ffprobe = ffprobe_bin or shutil.which("ffprobe") or "ffprobe"
    cmd = [
        ffprobe,
        "-v", "error",
        "-show_streams",
        "-show_format",
        "-of", "json",
        str(file_path),
    ]
    proc = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=30,
    )
    width = 0
    height = 0
    duration_sec: Optional[float] = None
    fps: Optional[float] = None

    if proc.returncode == 0 and proc.stdout.strip():
        try:
            info = json.loads(proc.stdout)
            streams = info.get("streams") if isinstance(info.get("streams"), list) else []
            v_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
            if v_stream:
                width = int(v_stream.get("width") or 0)
                height = int(v_stream.get("height") or 0)
                # Rotation tag / side_data check (e.g. mobile vertical video rotated 90/270 deg)
                rot = 0
                tags = v_stream.get("tags") if isinstance(v_stream.get("tags"), dict) else {}
                if "rotate" in tags:
                    try:
                        rot = int(float(tags["rotate"])) % 360
                    except ValueError:
                        rot = 0
                side_data = v_stream.get("side_data_list") if isinstance(v_stream.get("side_data_list"), list) else []
                for sd in side_data:
                    if isinstance(sd, dict) and "rotation" in sd:
                        try:
                            rot = int(float(sd["rotation"])) % 360
                        except ValueError:
                            pass
                if abs(rot) in (90, 270) and width > 0 and height > 0:
                    width, height = height, width

                if media_kind == "video":
                    fps = _parse_fps(str(v_stream.get("avg_frame_rate") or "")) or _parse_fps(
                        str(v_stream.get("r_frame_rate") or "")
                    )
                    if v_stream.get("duration") not in (None, "N/A"):
                        try:
                            d = float(v_stream["duration"])
                            if d > 0:
                                duration_sec = round(d, 2)
                        except ValueError:
                            pass

            fmt = info.get("format") if isinstance(info.get("format"), dict) else {}
            if media_kind == "video" and duration_sec is None and fmt.get("duration") not in (None, "N/A"):
                try:
                    d = float(fmt["duration"])
                    if d > 0:
                        duration_sec = round(d, 2)
                except ValueError:
                    pass
        except Exception:
            pass

    return {
        "width": width,
        "height": height,
        "orientation": classify_orientation(width, height),
        "durationSec": duration_sec,
        "fps": fps,
    }


def extract_image_preview_jpeg(
    file_path: Path,
    max_width: int = 512,
    ffmpeg_bin: Optional[str] = None,
) -> bytes:
    """Resmi FFmpeg ile en fazla 512px genisliginde ekonomik JPEG onizlemeye cevirir."""
    ffmpeg = ffmpeg_bin or shutil.which("ffmpeg") or "ffmpeg"
    with tempfile.TemporaryDirectory(prefix="ml_img_") as tmp_dir:
        out_jpg = Path(tmp_dir) / "preview.jpg"
        cmd = [
            ffmpeg,
            "-y",
            "-hide_banner",
            "-loglevel", "error",
            "-i", str(file_path),
            "-vf", f"scale='min({max_width},iw)':-2",
            "-frames:v", "1",
            "-q:v", "4",
            str(out_jpg),
        ]
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=30,
        )
        if proc.returncode != 0 or not out_jpg.is_file() or out_jpg.stat().st_size == 0:
            raise RuntimeError(f"Resim onizlemesi uretilemedi ({file_path.name}): {proc.stderr.strip()[:200]}")
        return out_jpg.read_bytes()


def extract_video_contact_sheet_jpeg(
    file_path: Path,
    duration_sec: Optional[float],
    tile_width: int = 426,
    tile_height: int = 240,
    ffmpeg_bin: Optional[str] = None,
) -> bytes:
    """
    Videonun %15, %50 ve %85 noktalarindan 3 kare alip tek bir yatay 3'lu serit JPEG (tile=3x1) uretir.
    """
    ffmpeg = ffmpeg_bin or shutil.which("ffmpeg") or "ffmpeg"
    dur = float(duration_sec) if (duration_sec and duration_sec > 0.2) else 3.0
    t1 = max(0.0, round(dur * 0.15, 3))
    t2 = max(0.0, round(dur * 0.50, 3))
    t3 = max(0.0, min(max(0.0, dur - 0.1), round(dur * 0.85, 3)))

    with tempfile.TemporaryDirectory(prefix="ml_vid_") as tmp_dir:
        out_jpg = Path(tmp_dir) / "strip_3x1.jpg"
        scale_pad = (
            f"scale={tile_width}:{tile_height}:force_original_aspect_ratio=decrease,"
            f"pad={tile_width}:{tile_height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1"
        )
        fc = (
            f"[0:v]{scale_pad}[v0];"
            f"[1:v]{scale_pad}[v1];"
            f"[2:v]{scale_pad}[v2];"
            "[v0][v1][v2]concat=n=3:v=1:a=0,tile=3x1[out]"
        )
        cmd = [
            ffmpeg,
            "-y",
            "-hide_banner",
            "-loglevel", "error",
            "-ss", f"{t1:.3f}", "-i", str(file_path),
            "-ss", f"{t2:.3f}", "-i", str(file_path),
            "-ss", f"{t3:.3f}", "-i", str(file_path),
            "-filter_complex", fc,
            "-map", "[out]",
            "-frames:v", "1",
            "-q:v", "4",
            str(out_jpg),
        ]
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=45,
        )
        if proc.returncode != 0 or not out_jpg.is_file() or out_jpg.stat().st_size == 0:
            # Yedek: cok kisa veya seek sorunu olan videoda ilk 3 kareden tek geciste tile=3x1
            fallback_cmd = [
                ffmpeg,
                "-y",
                "-hide_banner",
                "-loglevel", "error",
                "-i", str(file_path),
                "-vf", f"fps=1/{max(0.5, dur / 3.0):.3f},{scale_pad},tile=3x1",
                "-frames:v", "1",
                "-q:v", "4",
                str(out_jpg),
            ]
            proc2 = subprocess.run(
                fallback_cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=45,
            )
            if proc2.returncode != 0 or not out_jpg.is_file() or out_jpg.stat().st_size == 0:
                raise RuntimeError(
                    f"Video 3'lu serit uretilemedi ({file_path.name}): {(proc.stderr or proc2.stderr).strip()[:220]}"
                )
        return out_jpg.read_bytes()


def extract_video_frames_jpeg(
    file_path: Path,
    duration_sec: Optional[float],
    max_width: int = 640,
    ffmpeg_bin: Optional[str] = None,
) -> List[bytes]:
    """
    Colab / Ollama Vision icin videonun %15, %50 ve %85 anlarindan 2-3 adet ayri JPEG kare
    (maks 640px genislik) cikarir. Qwen 4 videonun konusunu ve hareketini ayri karelerde net gorur.
    """
    ffmpeg = ffmpeg_bin or shutil.which("ffmpeg") or "ffmpeg"
    dur = float(duration_sec) if (duration_sec and duration_sec > 0.25) else 0.0
    if dur >= 1.5:
        timestamps = [
            max(0.0, round(dur * 0.15, 3)),
            max(0.0, round(dur * 0.50, 3)),
            max(0.0, min(max(0.0, dur - 0.1), round(dur * 0.85, 3))),
        ]
    elif dur > 0.25:
        timestamps = [
            max(0.0, round(dur * 0.20, 3)),
            max(0.0, min(max(0.0, dur - 0.08), round(dur * 0.75, 3))),
        ]
    else:
        timestamps = [0.0]

    frames: List[bytes] = []
    with tempfile.TemporaryDirectory(prefix="ml_vframes_") as tmp_dir:
        tmp_root = Path(tmp_dir)
        for i, ts in enumerate(timestamps):
            out_jpg = tmp_root / f"frame_{i}.jpg"
            cmd = [
                ffmpeg,
                "-y",
                "-hide_banner",
                "-loglevel", "error",
            ]
            if ts > 0.0:
                cmd.extend(["-ss", f"{ts:.3f}"])
            cmd.extend([
                "-i", str(file_path),
                "-vf", f"scale='min({max_width},iw)':-2",
                "-frames:v", "1",
                "-q:v", "4",
                str(out_jpg),
            ])
            proc = subprocess.run(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=30,
            )
            if proc.returncode == 0 and out_jpg.is_file() and out_jpg.stat().st_size > 0:
                frames.append(out_jpg.read_bytes())

        if not frames:
            out_jpg = tmp_root / "fallback_0.jpg"
            fallback_cmd = [
                ffmpeg,
                "-y",
                "-hide_banner",
                "-loglevel", "error",
                "-i", str(file_path),
                "-vf", f"scale='min({max_width},iw)':-2",
                "-frames:v", "1",
                "-q:v", "4",
                str(out_jpg),
            ]
            proc2 = subprocess.run(
                fallback_cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=30,
            )
            if proc2.returncode == 0 and out_jpg.is_file() and out_jpg.stat().st_size > 0:
                frames.append(out_jpg.read_bytes())
            else:
                raise RuntimeError(
                    f"Video temsili kareleri cikarilamadi ({file_path.name}): {proc2.stderr.strip()[:200]}"
                )

    return frames


def mask_api_key(key: str) -> str:
    """API anahtarini terminale guvenle yazdirmak icin maskeler (ornek: AQ.Ab...1234)."""
    k = str(key or "").strip()
    if len(k) >= 10:
        return f"{k[:5]}...{k[-4:]}"
    if len(k) >= 4:
        return f"{k[:2]}...{k[-1:]}"
    return "***"


def parse_api_keys_file(keys_file: Path) -> List[str]:
    """
    api_keys.txt dosyasini UTF-8-SIG ile satir satir okur:
    - Bos satirlar ile '#' veya '//' ile baslayan tum satirlari inaktif sayip atlar.
    - Satir ici bosluklari temizler, yinelenen anahtarlari tekillestirir.
    """
    path = Path(keys_file)
    if not path.is_file():
        return []

    found: List[str] = []
    try:
        for raw_line in path.read_text(encoding="utf-8-sig", errors="replace").splitlines():
            stripped = raw_line.strip()
            if not stripped or stripped.startswith("#") or stripped.startswith("//"):
                continue
            # Satir sonu yorumu varsa ayir (ornek: "AQ.Ab... # hesap 1")
            before_comment = re.split(r"\s+(?:#|//)", stripped, maxsplit=1)[0].strip()
            cleaned = re.sub(r"\s+", "", before_comment.strip('"').strip("'"))
            if not cleaned or cleaned in PLACEHOLDER_KEYS:
                continue
            if cleaned not in found:
                found.append(cleaned)
    except OSError:
        return []
    return found


def discover_api_keys_with_source(
    cli_key: Optional[str] = None,
    keys_file: Path = DEFAULT_API_KEYS_FILE,
    env_file: Path = BELGESELCI_ENV_FILE,
) -> Tuple[List[str], str]:
    """
    Oncelik sirasina gore aktif Gemini API anahtarlarini ve kaynak etiketini doner:
      1. --api-key CLI parametresi
      2. media-library/api_keys.txt (en az 1 aktif anahtar varsa)
      3. GEMINI_API_KEY ortam degiskeni
      4. belgeselci/.env icindeki GEMINI_API_KEY
    """
    def _clean_single(val: Optional[str]) -> Optional[str]:
        if not val:
            return None
        k = re.sub(r"\s+", "", val.strip().strip('"').strip("'"))
        if not k or k in PLACEHOLDER_KEYS:
            return None
        return k

    # 1. --api-key CLI parametresi
    cli_cleaned = _clean_single(cli_key)
    if cli_cleaned:
        return [cli_cleaned], "--api-key"

    # 2. media-library/api_keys.txt (env ve .env'den ONCE)
    file_keys = parse_api_keys_file(keys_file)
    if file_keys:
        return file_keys, Path(keys_file).name

    # 3. GEMINI_API_KEY ortam degiskeni
    env_cleaned = _clean_single(os.environ.get("GEMINI_API_KEY"))
    if env_cleaned:
        return [env_cleaned], "GEMINI_API_KEY env"

    # 4. belgeselci/.env icindeki GEMINI_API_KEY
    if Path(env_file).is_file():
        try:
            for line in Path(env_file).read_text(encoding="utf-8-sig", errors="replace").splitlines():
                stripped = line.strip()
                if not stripped or stripped.startswith("#") or stripped.startswith("//"):
                    continue
                if stripped.startswith("GEMINI_API_KEY="):
                    val = _clean_single(stripped.split("=", 1)[1])
                    if val:
                        return [val], "belgeselci/.env"
        except OSError:
            pass

    return [], "yok"


def discover_api_keys(
    cli_key: Optional[str] = None,
    keys_file: Path = DEFAULT_API_KEYS_FILE,
    env_file: Path = BELGESELCI_ENV_FILE,
) -> List[str]:
    keys, _source = discover_api_keys_with_source(
        cli_key=cli_key,
        keys_file=keys_file,
        env_file=env_file,
    )
    return keys


def _strip_think_and_fences(raw_text: str) -> str:
    text = str(raw_text or "").strip()
    # Qwen / reasoning modellerinden gelebilecek <think>...</think> bloklarini temizle
    text = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE).strip()
    # Kapanmamis <think> blogu varsa ilk JSON baslangicina kadar atla
    if re.search(r"<think>", text, flags=re.IGNORECASE):
        text = re.sub(r"<think>[\s\S]*?(?=[{\[])", "", text, flags=re.IGNORECASE).strip()
    # Markdown kod citlerini temizle
    fence_match = re.search(r"```(?:json)?\s*([\s\S]*?)\s*```", text, flags=re.IGNORECASE)
    if fence_match:
        text = fence_match.group(1).strip()
    elif text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
        text = re.sub(r"\s*```$", "", text).strip()
    return text


def _extract_json_from_text(raw_text: str) -> Dict[str, Any]:
    text = _strip_think_and_fences(raw_text)
    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end > start:
        text = text[start : end + 1]
    parsed = json.loads(text)
    if not isinstance(parsed, dict):
        raise ValueError("Vision yaniti JSON nesnesi degil.")
    return parsed


def _clean_tag_list(raw: Any, max_items: int = 18) -> List[str]:
    if isinstance(raw, str):
        items = [x.strip() for x in raw.split(",")]
    elif isinstance(raw, list):
        items = [str(x).strip() for x in raw]
    else:
        items = []
    out: List[str] = []
    seen = set()
    for item in items:
        if not item:
            continue
        low = item.lower()
        if low in seen:
            continue
        seen.add(low)
        out.append(item[:60])
        if len(out) >= max_items:
            break
    return out


def _clean_name_word_count(clean_name: str) -> int:
    return len([w for w in str(clean_name or "").split("_") if w])


def ensure_descriptive_clean_name(
    raw_clean_name: str,
    title_tr: str,
    orig_stem: str,
    min_underscores: int = 1,
) -> str:
    """
    Gemini'nin eski/soyut dosya adini kopyalamasini veya cok kisa ad uretmesini engeller.
    clean_name eski dosya kokune esitse veya yeterince betimleyici degilse (ve title_tr
    daha aciklayiciysa) title_tr'den temiz ASCII clean_name (max 55 karakter) turetir.
    """
    clean_name = sanitize_clean_name(raw_clean_name, fallback=orig_stem)
    orig_clean = sanitize_clean_name(orig_stem, fallback="") if orig_stem else ""
    title_clean = sanitize_clean_name(title_tr, fallback="") if title_tr else ""

    curr_words = _clean_name_word_count(clean_name)
    title_words = _clean_name_word_count(title_clean)

    copied_original = bool(orig_clean) and clean_name == orig_clean
    too_short = clean_name.count("_") < min_underscores

    if (copied_original or too_short) and title_words >= 2 and title_clean != clean_name:
        if copied_original or title_words > curr_words or len(title_clean) > len(clean_name):
            return title_clean

    return clean_name


def verdict_from_quality_score(score: int) -> str:
    if score <= 4:
        return "reject"
    if score <= 6:
        return "review"
    return "keep"


def normalize_quality_fields(raw: Dict[str, Any], default_score: int = 8) -> Dict[str, Any]:
    raw_score = raw.get("quality_score") if raw.get("quality_score") is not None else raw.get("qualityScore")
    try:
        score = int(round(float(raw_score))) if raw_score is not None else default_score
    except (TypeError, ValueError):
        score = default_score
    score = max(1, min(10, score))

    raw_verdict = str(raw.get("quality_verdict") or raw.get("qualityVerdict") or "").strip().lower()
    if raw_verdict in ("keep", "review", "reject"):
        # Puanla karar tutarli olsun
        if raw_verdict == "reject" and score > 4:
            score = 4
        elif raw_verdict == "review" and (score < 5 or score > 6):
            score = 5
        elif raw_verdict == "keep" and score < 7:
            score = 7
        verdict = raw_verdict
    else:
        verdict = verdict_from_quality_score(score)

    reasons = _clean_tag_list(raw.get("quality_reasons") or raw.get("qualityReasons"), max_items=6)
    return {
        "quality_score": score,
        "quality_verdict": verdict,
        "quality_reasons": reasons,
    }


def evaluate_technical_quality(meta: Dict[str, Any], media_kind: str) -> Dict[str, Any]:
    """
    Katman 1 — Sifir API maliyetli teknik kalite denetimi:
    width < 1000, height < 560, orientation == 'portrait' (aspect < 1.2) veya video < 2.0 sn
    ise dogrudan qualityScore <= 3, qualityVerdict = 'reject' doner.
    """
    width = int(meta.get("width") or 0)
    height = int(meta.get("height") or 0)
    orientation = str(meta.get("orientation") or "").strip().lower()
    duration_sec = meta.get("durationSec")
    reasons: List[str] = []

    if width > 0 and width < MIN_QUALITY_WIDTH:
        reasons.append(f"Dusuk genislik ({width}px < {MIN_QUALITY_WIDTH}px)")
    elif width <= 0:
        reasons.append("Cozunurluk okunamadi")

    if height > 0 and height < MIN_QUALITY_HEIGHT:
        reasons.append(f"Dusuk yukseklik ({height}px < {MIN_QUALITY_HEIGHT}px)")

    aspect = (width / float(height)) if (width > 0 and height > 0) else 0.0
    if orientation == "portrait" or (aspect > 0 and aspect < MIN_QUALITY_ASPECT):
        reasons.append(f"Dikey / dar oran ({width}x{height}, oran {aspect:.2f} < {MIN_QUALITY_ASPECT})")

    if media_kind == "video" and duration_sec is not None:
        try:
            d = float(duration_sec)
            if d < MIN_QUALITY_VIDEO_SEC:
                reasons.append(f"Cok kisa video ({d:.2f}s < {MIN_QUALITY_VIDEO_SEC}s)")
        except (TypeError, ValueError):
            pass

    if reasons:
        score = max(1, min(3, 4 - len(reasons)))
        return {
            "passed": False,
            "qualityScore": score,
            "qualityVerdict": "reject",
            "qualityReasons": reasons,
        }

    return {
        "passed": True,
        "qualityScore": None,
        "qualityVerdict": None,
        "qualityReasons": [],
    }


def normalize_vision_result(raw: Dict[str, Any], fallback_stem: str) -> Dict[str, Any]:
    raw_cn = str(raw.get("clean_name") or raw.get("cleanName") or "")
    initial_clean = sanitize_clean_name(raw_cn, fallback=fallback_stem)
    title_tr = str(raw.get("title_tr") or raw.get("titleTr") or initial_clean.replace("_", " ").title()).strip()[:120]
    clean_name = ensure_descriptive_clean_name(
        raw_clean_name=raw_cn,
        title_tr=title_tr,
        orig_stem=fallback_stem,
        min_underscores=1,
    )

    raw_cat = str(raw.get("category") or "Diger").strip()
    category = raw_cat if raw_cat in CATEGORY_SET else "Diger"
    if category == "Diger" and raw_cat:
        norm_raw = raw_cat.translate(TR_MAP).lower().replace(" ", "_")
        for c in CATEGORIES:
            if c.lower() == norm_raw:
                category = c
                break

    era = str(raw.get("era") or "Belirsiz").strip()[:80] or "Belirsiz"
    raw_origin = str(raw.get("origin_guess") or raw.get("originGuess") or "real").strip().lower()
    origin_guess = "ai" if raw_origin in ("ai", "yz", "generated", "synthetic") else "real"

    tags_en = _clean_tag_list(raw.get("tags_en") or raw.get("tagsEn"), max_items=18)
    tags_tr = _clean_tag_list(raw.get("tags_tr") or raw.get("tagsTr"), max_items=18)
    extra_keywords = _clean_tag_list(raw.get("keywords") or raw.get("tags"), max_items=18)
    if extra_keywords:
        if len(tags_tr) < 10:
            tags_tr = _clean_tag_list(tags_tr + extra_keywords, max_items=18)
        if len(tags_en) < 10:
            tags_en = _clean_tag_list(tags_en + extra_keywords, max_items=18)
    description_tr = str(raw.get("description_tr") or raw.get("descriptionTr") or "").strip()[:500]
    quality = normalize_quality_fields(raw, default_score=8)

    return {
        "clean_name": clean_name,
        "title_tr": title_tr,
        "category": category,
        "era": era,
        "origin_guess": origin_guess,
        "tags_en": tags_en,
        "tags_tr": tags_tr,
        "description_tr": description_tr,
        "quality_score": quality["quality_score"],
        "quality_verdict": quality["quality_verdict"],
        "quality_reasons": quality["quality_reasons"],
    }


def _extract_batch_json_from_text(raw_text: str, expected_count: int) -> Dict[int, Dict[str, Any]]:
    """
    Toplu Gemini Vision yanitindan JSON dizisini cikarir ve {index: dict} eslemesi doner.
    Eksik veya hatali elemanlari atlar (cagiran taraf eksik indeksleri tekli yedekle tamamlar).
    """
    text = _strip_think_and_fences(raw_text)

    parsed: Any = None
    try:
        parsed = json.loads(text)
    except Exception:
        arr_start = text.find("[")
        arr_end = text.rfind("]")
        if arr_start >= 0 and arr_end > arr_start:
            parsed = json.loads(text[arr_start : arr_end + 1])
        else:
            obj_start = text.find("{")
            obj_end = text.rfind("}")
            if obj_start >= 0 and obj_end > obj_start:
                parsed = json.loads(text[obj_start : obj_end + 1])

    if isinstance(parsed, dict):
        for key in ("items", "results", "data"):
            if isinstance(parsed.get(key), list):
                parsed = parsed[key]
                break
        else:
            parsed = [parsed]

    if not isinstance(parsed, list):
        raise ValueError("Gemini toplu yaniti JSON dizisi degil.")

    mapped: Dict[int, Dict[str, Any]] = {}
    fallback_pos = 0
    for entry in parsed:
        if not isinstance(entry, dict):
            continue
        raw_idx = entry.get("index")
        idx_val: Optional[int] = None
        if raw_idx is not None:
            try:
                cand = int(raw_idx)
                if 0 <= cand < expected_count:
                    idx_val = cand
            except (TypeError, ValueError):
                idx_val = None
        if idx_val is None and fallback_pos < expected_count:
            while fallback_pos in mapped and fallback_pos < expected_count:
                fallback_pos += 1
            if fallback_pos < expected_count:
                idx_val = fallback_pos
                fallback_pos += 1
        if idx_val is not None and idx_val not in mapped:
            mapped[idx_val] = entry

    return mapped


def _call_gemini_sdk_parts(api_key: str, model: str, parts: List[Tuple[str, Any]]) -> str:
    from google import genai
    from google.genai import types

    client = genai.Client(api_key=api_key)
    contents: List[Any] = []
    for kind, val in parts:
        if kind == "jpeg":
            contents.append(types.Part.from_bytes(data=val, mime_type="image/jpeg"))
        else:
            contents.append(str(val))

    response = client.models.generate_content(
        model=model,
        contents=contents,
        config=types.GenerateContentConfig(
            temperature=0.2,
            response_mime_type="application/json",
        ),
    )
    return str(response.text or "")


def _call_gemini_rest_parts(api_key: str, model: str, parts: List[Tuple[str, Any]]) -> str:
    url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/"
        f"{urllib.parse.quote(model, safe='')}:generateContent?key={urllib.parse.quote(api_key, safe='')}"
    )
    rest_parts: List[Dict[str, Any]] = []
    for kind, val in parts:
        if kind == "jpeg":
            rest_parts.append({
                "inline_data": {
                    "mime_type": "image/jpeg",
                    "data": base64.b64encode(val).decode("ascii"),
                }
            })
        else:
            rest_parts.append({"text": str(val)})

    payload = {
        "contents": [{"parts": rest_parts}],
        "generationConfig": {
            "temperature": 0.2,
            "responseMimeType": "application/json",
        },
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=90) as resp:
        body = json.loads(resp.read().decode("utf-8"))
    candidates = body.get("candidates") or []
    if not candidates:
        raise RuntimeError(f"Gemini bos yanit dondu: {body}")
    resp_parts = candidates[0].get("content", {}).get("parts", [])
    return "".join(str(p.get("text") or "") for p in resp_parts if isinstance(p, dict))


def _call_gemini_sdk(api_key: str, model: str, prompt: str, jpeg_bytes: bytes) -> str:
    return _call_gemini_sdk_parts(api_key, model, [("jpeg", jpeg_bytes), ("text", prompt)])


def _call_gemini_rest(api_key: str, model: str, prompt: str, jpeg_bytes: bytes) -> str:
    return _call_gemini_rest_parts(api_key, model, [("jpeg", jpeg_bytes), ("text", prompt)])


def _is_quota_or_rate_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    if isinstance(exc, urllib.error.HTTPError) and exc.code in (429, 503):
        return True
    return any(
        tok in msg
        for tok in ("429", "quota", "resource_exhausted", "rate limit", "too many requests", "503", "overloaded")
    )


def _is_model_not_found_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    if isinstance(exc, urllib.error.HTTPError) and exc.code == 404:
        return True
    return any(
        tok in msg
        for tok in (
            "404",
            "not_found",
            "model not found",
            "is not found",
            "not supported for generatecontent",
            "unsupported model",
        )
    )


class ApiKeyPool:
    """
    Akilli Round-Robin Gemini API anahtar havuzu:
    - Her istekte siradaki aktif anahtara doner (round-robin).
    - Ayni anahtara art arda en az min_interval_sec (varsayilan 3.5 sn) nefes birakir.
    - 429 alindiginda once 60 sn gecici soguma (cooldown) uygular (RPM).
    - Yalnizca soguma sonrasi tekrar ardisik 2 kez daha 429 alirsa (toplam 3 ardisik 429)
      gunluk kota (RPD) dolmus kabul edip oturum boyunca tukendi isaretler.
    """

    def __init__(
        self,
        keys: List[str],
        min_interval_sec: float = DEFAULT_KEY_MIN_INTERVAL_SEC,
        cooldown_sec: float = DEFAULT_KEY_COOLDOWN_SEC,
        rpd_consecutive_limit: int = 3,
        now_fn: Callable[[], float] = time.monotonic,
        sleep_fn: Callable[[float], None] = time.sleep,
    ) -> None:
        if not keys:
            raise ValueError("En az 1 API anahtari gereklidir.")
        self.keys = list(keys)
        self.min_interval_sec = max(0.0, float(min_interval_sec))
        self.cooldown_sec = max(0.0, float(cooldown_sec))
        self.rpd_consecutive_limit = max(2, int(rpd_consecutive_limit))
        self._now = now_fn
        self._sleep = sleep_fn
        self._cursor = 0
        self._last_used: List[float] = [-1e9] * len(self.keys)
        self._cooldown_until: List[float] = [0.0] * len(self.keys)
        self._consecutive_429: List[int] = [0] * len(self.keys)
        self.exhausted: set[int] = set()

    def active_count(self) -> int:
        return len(self.keys) - len(self.exhausted)

    def acquire(self) -> Tuple[int, str]:
        if len(self.exhausted) >= len(self.keys):
            raise RuntimeError("Tum aktif API anahtarlarinin gunluk kotasi (RPD) tukendi.")

        now = self._now()
        n = len(self.keys)

        # 1. Round-robin sirayla hemen hazir bir anahtar ara
        for offset in range(n):
            idx = (self._cursor + offset) % n
            if idx in self.exhausted:
                continue
            ready_at = max(self._cooldown_until[idx], self._last_used[idx] + self.min_interval_sec)
            if now >= ready_at:
                self._last_used[idx] = now
                self._cursor = (idx + 1) % n
                return idx, self.keys[idx]

        # 2. Hemen hazir yoksa en erken acilacak anahtari bekle
        best_idx = -1
        best_ready_at = float("inf")
        for offset in range(n):
            idx = (self._cursor + offset) % n
            if idx in self.exhausted:
                continue
            ready_at = max(self._cooldown_until[idx], self._last_used[idx] + self.min_interval_sec)
            if ready_at < best_ready_at:
                best_ready_at = ready_at
                best_idx = idx

        if best_idx < 0:
            raise RuntimeError("Tum aktif API anahtarlarinin gunluk kotasi (RPD) tukendi.")

        wait_s = max(0.0, best_ready_at - now)
        if wait_s > 0.0:
            if wait_s >= 2.0:
                print(
                    f"  [Bekleme] Tum anahtarlar dinleniyor; Key #{best_idx + 1} icin {wait_s:.1f} sn bekleniyor...",
                    flush=True,
                )
            self._sleep(wait_s)

        self._last_used[best_idx] = self._now()
        self._cursor = (best_idx + 1) % n
        return best_idx, self.keys[best_idx]

    def record_success(self, idx: int) -> None:
        if 0 <= idx < len(self.keys):
            self._consecutive_429[idx] = 0
            self._cooldown_until[idx] = 0.0

    def record_rate_limit(self, idx: int) -> bool:
        """
        429/kota hatasini isler.
        Donus: True ise anahtar kalici tukendi (RPD) isaretlendi; False ise gecici cooldown kondu (RPM).
        """
        if not (0 <= idx < len(self.keys)):
            return False

        self._consecutive_429[idx] += 1
        now = self._now()
        next_hint = self._peek_next_available_label(exclude_idx=idx)

        if self._consecutive_429[idx] >= self.rpd_consecutive_limit:
            self.exhausted.add(idx)
            suffix = f" -> {next_hint} ile devam..." if next_hint else " (baska aktif anahtar kalmadi)"
            print(
                f"  [Kota Doldu] Key #{idx + 1} ({mask_api_key(self.keys[idx])}) gunluk kotasi tukendi{suffix}",
                flush=True,
            )
            return True

        self._cooldown_until[idx] = now + self.cooldown_sec
        suffix = f" -> {next_hint} ile devam..." if next_hint else ""
        print(
            f"  [Bekleme] Key #{idx + 1} ({mask_api_key(self.keys[idx])}) hiz limitine takildi "
            f"({int(round(self.cooldown_sec))} sn dinlenecek){suffix}",
            flush=True,
        )
        return False

    def reset_for_model_switch(self) -> None:
        """Yedek modele gecildiginde anahtarlarin gecici bekleme ve onceki model limitlerini sifirlar."""
        self._cooldown_until = [0.0] * len(self.keys)
        self._consecutive_429 = [0] * len(self.keys)
        self.exhausted.clear()

    def _peek_next_available_label(self, exclude_idx: int) -> str:
        n = len(self.keys)
        for offset in range(n):
            cand = (self._cursor + offset) % n
            if cand != exclude_idx and cand not in self.exhausted:
                return f"Key #{cand + 1}"
        return ""

    def peek_next_key_display(self) -> str:
        n = len(self.keys)
        for offset in range(n):
            cand = (self._cursor + offset) % n
            if cand not in self.exhausted:
                return f"Key #{cand + 1}: {mask_api_key(self.keys[cand])}"
        return "Anahtar yok"


def format_eta_tr(seconds: Optional[float]) -> str:
    if seconds is None or seconds < 0 or seconds != seconds:
        return "hesaplaniyor..."
    sec_int = int(round(seconds))
    if sec_int < 60:
        return f"~{max(1, sec_int)} sn"
    mins, secs = divmod(sec_int, 60)
    if mins < 60:
        return f"~{mins} dk {secs} sn" if secs else f"~{mins} dk"
    hrs, mins = divmod(mins, 60)
    return f"~{hrs} sa {mins} dk" if mins else f"~{hrs} sa"


def _extract_archive_root(file_path_str: str) -> str:
    if not file_path_str:
        return ""
    p = Path(file_path_str)
    parent = p.parent
    if parent.name in CATEGORY_SET:
        parent = parent.parent
    if parent.name in QUARANTINE_DIR_NAMES:
        parent = parent.parent
    return str(parent)


def summarize_library_folders(items: List[Dict[str, Any]]) -> Dict[str, Any]:
    active_roots: Dict[str, int] = {}
    original_roots: Dict[str, int] = {}
    total_bytes = 0
    for it in items:
        if not isinstance(it, dict):
            continue
        p_str = str(it.get("path") or it.get("filePath") or "").strip()
        o_str = str(it.get("originalPath") or "").strip()
        sz = it.get("sizeBytes") or it.get("fileSizeBytes") or 0
        try:
            total_bytes += max(0, int(sz))
        except (TypeError, ValueError):
            pass
        if p_str:
            r = _extract_archive_root(p_str)
            if r:
                active_roots[r] = active_roots.get(r, 0) + 1
        if o_str:
            oroot = str(Path(o_str).parent)
            if oroot:
                original_roots[oroot] = original_roots.get(oroot, 0) + 1

    sorted_active = sorted(active_roots.items(), key=lambda kv: (-kv[1], kv[0]))
    sorted_orig = sorted(original_roots.items(), key=lambda kv: (-kv[1], kv[0]))
    return {
        "activeFolders": [{"path": k, "count": v} for k, v in sorted_active],
        "sourceFolders": [{"path": k, "count": v} for k, v in sorted_orig[:12]],
        "totalBytes": total_bytes,
    }


def is_original_file(item: Dict[str, Any]) -> bool:
    """
    Orijinal yedek klasor korumasi:
    path == originalPath (veya originalPath eksik) ise True doner -> ASLA silinmez/tasinmaz.
    """
    curr_str = str(item.get("path") or item.get("filePath") or "").strip()
    orig_str = str(item.get("originalPath") or "").strip()
    if not curr_str or not orig_str:
        return True
    try:
        return Path(curr_str).resolve() == Path(orig_str).resolve()
    except OSError:
        return curr_str.lower() == orig_str.lower()


def retry_win_file_op(
    op_fn: Callable[[], Any],
    max_retries: int = 5,
    delay_sec: float = 0.15,
) -> Any:
    """
    Windows dosya kilidi (WinError 5 / 32 / 33 veya PermissionError) gecici hatalarina karsi
    kisa araliklarla (100-250 ms) en fazla 5 kez tekrar dener; asla asili kalmaz.
    """
    attempts = max(1, int(max_retries))
    last_exc: Optional[BaseException] = None
    for attempt in range(attempts):
        try:
            return op_fn()
        except (PermissionError, OSError) as exc:
            winerr = getattr(exc, "winerror", None)
            is_lock = isinstance(exc, PermissionError) or winerr in (5, 32, 33)
            if not is_lock or attempt >= attempts - 1:
                raise
            last_exc = exc
            wait_s = min(0.25, max(0.10, delay_sec + attempt * 0.03))
            time.sleep(wait_s)
    if last_exc is not None:
        raise last_exc


def _cleanup_empty_archive_dirs(file_path: Path) -> None:
    try:
        parent = file_path.parent
        if parent.is_dir() and parent.name in CATEGORY_SET and not any(parent.iterdir()):
            retry_win_file_op(parent.rmdir, max_retries=3, delay_sec=0.1)
            grand = parent.parent
            if grand.is_dir() and grand.name in QUARANTINE_DIR_NAMES and not any(grand.iterdir()):
                retry_win_file_op(grand.rmdir, max_retries=3, delay_sec=0.1)
        elif parent.is_dir() and parent.name in QUARANTINE_DIR_NAMES and not any(parent.iterdir()):
            retry_win_file_op(parent.rmdir, max_retries=3, delay_sec=0.1)
    except OSError:
        pass


def safe_delete_item(
    library_path: Path,
    item_id: str,
    *,
    library_lock: Optional[Any] = None,
    on_library_saved: Optional[Callable[[Optional[Dict[str, Any]]], None]] = None,
    step_logger: Optional[Callable[[str], None]] = None,
) -> Dict[str, Any]:
    """
    Yalnizca tasnif edilmis (path != originalPath) tek bir dosyayi diskten (hizli os.remove,
    send2trash olmadan) ve local_library.json'dan siler.
    Orijinal yedek klasordeki dosyaya ASLA dokunmaz.
    Disk silme adimi library_lock DISINDA calisir; adim loglari ve kesin try/except/finally saglar.
    """
    lock_ctx = library_lock if library_lock is not None else nullcontext()
    t0 = time.perf_counter()
    step = "init"
    file_label = item_id

    def _log_step(step_name: str, detail: str = "") -> None:
        if step_logger is None:
            return
        elapsed_ms = int(round((time.perf_counter() - t0) * 1000.0))
        suffix = f" ({detail})" if detail else ""
        try:
            step_logger(f"[UI-ADIM] safe_delete_item dosya={file_label} step={step_name} +{elapsed_ms}ms{suffix}")
        except Exception:
            pass

    try:
        # Adim 1 (kisa kilit): kaydi bul ve orijinal dosya guvenlik kilidini dogrula
        step = "lookup"
        with lock_ctx:
            library = load_library(library_path)
            items: List[Dict[str, Any]] = library["items"]
            target_item = next(
                (it for it in items if isinstance(it, dict) and str(it.get("id") or "") == item_id),
                None,
            )
            if target_item is None:
                _log_step("not_found")
                return {"ok": False, "error": f"Kayit bulunamadi: {item_id}", "status": 404, "step": step}

            curr_path = Path(str(target_item.get("path") or target_item.get("filePath") or ""))
            file_label = str(target_item.get("filename") or curr_path.name or item_id)
            if is_original_file(target_item):
                _log_step("blocked_original")
                return {
                    "ok": False,
                    "error": "Guvenlik kilidi: Bu dosya orijinal kaynak klasorundedir (kopya degildir). Orijinal dosyalar silinemez.",
                    "status": 400,
                    "filename": file_label,
                    "step": "original_guard",
                }
            cached_size = int(target_item.get("sizeBytes") or target_item.get("fileSizeBytes") or 0)
        _log_step("lookup_ok")

        # Adim 2 (KILIT DISINDA): hizli os.remove + Windows kilit yeniden denemesi
        step = "stat"
        freed_bytes = 0
        file_deleted = False
        if curr_path.is_file():
            try:
                freed_bytes = curr_path.stat().st_size
            except OSError:
                freed_bytes = cached_size
            step = "unlink"
            _log_step("unlink_start", f"{freed_bytes} B")
            try:
                retry_win_file_op(lambda: os.remove(curr_path), max_retries=5, delay_sec=0.15)
            except (PermissionError, OSError) as exc:
                _log_step("unlink_locked", f"{type(exc).__name__}: {exc}")
                return {
                    "ok": False,
                    "error": f"Dosya baska bir islem tarafindan kilitli, silinemedi ({exc}). Bir saniye sonra tekrar deneyin.",
                    "status": 409,
                    "filename": file_label,
                    "step": step,
                    "exc": exc,
                }
            file_deleted = True
            _log_step("unlink_ok", f"{freed_bytes} B")

            step = "cleanup_dirs"
            _cleanup_empty_archive_dirs(curr_path)
            _log_step("cleanup_dirs_ok")
        else:
            _log_step("file_already_missing")

        # Adim 3 (kisa kilit): kaydi local_library.json'dan cikar ve atomik kaydet
        step = "save_library"
        with lock_ctx:
            lib_save = load_library(library_path)
            items_save: List[Dict[str, Any]] = lib_save["items"]
            idx = next(
                (i for i, it in enumerate(items_save) if isinstance(it, dict) and str(it.get("id") or "") == item_id),
                -1,
            )
            if idx >= 0:
                items_save.pop(idx)
                save_library(library_path, lib_save)
                if on_library_saved is not None:
                    on_library_saved(lib_save)
            elif on_library_saved is not None:
                on_library_saved(None)
        _log_step("save_ok")

        step = "done"
        return {
            "ok": True,
            "status": 200,
            "deletedId": item_id,
            "deletedPath": str(curr_path),
            "filename": file_label,
            "fileDeleted": file_deleted,
            "freedBytes": freed_bytes,
            "step": step,
        }
    except Exception as exc:
        _log_step("error", f"at={step} {type(exc).__name__}: {exc}")
        return {
            "ok": False,
            "error": f"Silme hatasi ({step}): {exc}",
            "status": 500,
            "filename": file_label,
            "step": step,
            "exc": exc,
        }
    finally:
        if step != "done":
            _log_step("finally_exit", f"last_step={step}")


def preview_delete_rejected(library_path: Path) -> Dict[str, Any]:
    """Kalici silinecek (reject + path != originalPath) kayitlarin onizleme ozetini dondurur."""
    library = load_library(library_path)
    items: List[Dict[str, Any]] = library["items"]
    deletable_count = 0
    deletable_bytes = 0
    skipped_original = 0
    folders_map: Dict[str, int] = {}

    for it in items:
        if not isinstance(it, dict):
            continue
        if str(it.get("qualityVerdict") or "").strip().lower() != "reject":
            continue
        if is_original_file(it):
            skipped_original += 1
            continue
        p_str = str(it.get("path") or it.get("filePath") or "").strip()
        p = Path(p_str) if p_str else None
        sz = 0
        if p and p.is_file():
            try:
                sz = p.stat().st_size
            except OSError:
                sz = int(it.get("sizeBytes") or it.get("fileSizeBytes") or 0)
        else:
            sz = int(it.get("sizeBytes") or it.get("fileSizeBytes") or 0)
        deletable_count += 1
        deletable_bytes += max(0, sz)
        if p_str:
            root_dir = _extract_archive_root(p_str)
            if root_dir:
                folders_map[root_dir] = folders_map.get(root_dir, 0) + 1

    return {
        "deletableCount": deletable_count,
        "deletableBytes": deletable_bytes,
        "skippedOriginal": skipped_original,
        "folders": [{"path": k, "count": v} for k, v in sorted(folders_map.items(), key=lambda kv: (-kv[1], kv[0]))],
    }


def run_delete_rejected(library_path: Path = DEFAULT_LIBRARY_PATH) -> Dict[str, Any]:
    """
    Yalnizca path != originalPath olan 'reject' dosyalari diskten ve local_library.json'dan kalici siler.
    Orijinal yedek klasordeki dosyalara ASLA dokunmaz. Bos kalan kategori/_ELENENLER klasorlerini temizler.
    """
    library = load_library(library_path)
    items: List[Dict[str, Any]] = library["items"]
    if not items:
        return {"deletedCount": 0, "freedBytes": 0, "skippedOriginal": 0, "folders": []}

    kept_items: List[Dict[str, Any]] = []
    deleted_count = 0
    freed_bytes = 0
    skipped_original = 0
    locked_errors = 0
    folders_touched: set[str] = set()

    for it in items:
        if not isinstance(it, dict):
            continue
        if str(it.get("qualityVerdict") or "").strip().lower() != "reject":
            kept_items.append(it)
            continue
        if is_original_file(it):
            skipped_original += 1
            kept_items.append(it)
            continue

        p_str = str(it.get("path") or it.get("filePath") or "").strip()
        if p_str:
            p = Path(p_str)
            if p.is_file():
                try:
                    sz = p.stat().st_size
                except OSError:
                    sz = 0
                try:
                    retry_win_file_op(p.unlink, max_retries=6, delay_sec=0.15)
                except (PermissionError, OSError):
                    locked_errors += 1
                    kept_items.append(it)
                    continue
                freed_bytes += sz
                _cleanup_empty_archive_dirs(p)
            root_dir = _extract_archive_root(p_str)
            if root_dir:
                folders_touched.add(root_dir)
        deleted_count += 1

    if deleted_count > 0:
        library["items"] = kept_items
        save_library(library_path, library)

    return {
        "deletedCount": deleted_count,
        "freedBytes": freed_bytes,
        "skippedOriginal": skipped_original,
        "lockedErrors": locked_errors,
        "folders": sorted(folders_touched),
    }


def _resolve_model_chain(model_name: Optional[str] = None) -> List[str]:
    primary = (model_name or PRIMARY_VISION_MODEL).strip() or PRIMARY_VISION_MODEL
    secondary = FALLBACK_VISION_MODEL if primary != FALLBACK_VISION_MODEL else PRIMARY_VISION_MODEL
    if secondary == primary:
        return [primary]
    return [primary, secondary]


def _has_google_genai_sdk() -> bool:
    try:
        import google.genai as _check  # noqa: F401
        return True
    except Exception:
        return False


def _invoke_gemini_with_pool(
    parts: List[Tuple[str, Any]],
    key_pool: ApiKeyPool,
    model_name: Optional[str] = None,
    label: str = "gorsel",
) -> str:
    models_to_try = _resolve_model_chain(model_name)
    use_sdk = _has_google_genai_sdk()
    last_err: Optional[Exception] = None
    model_idx = 0
    consecutive_model_quota_errors = 0

    max_attempts = max(len(key_pool.keys) * len(models_to_try) * 3, 8)
    for _ in range(max_attempts):
        if key_pool.active_count() <= 0:
            if model_idx + 1 < len(models_to_try):
                prev_model = models_to_try[model_idx]
                model_idx += 1
                next_model = models_to_try[model_idx]
                consecutive_model_quota_errors = 0
                key_pool.reset_for_model_switch()
                print(
                    f"  [Model Yedekleme] {prev_model} tum anahtarlarda kota/limit verdi -> "
                    f"{next_model} modeline geciliyor...",
                    flush=True,
                )
            else:
                break

        key_idx, api_key = key_pool.acquire()
        model = models_to_try[min(model_idx, len(models_to_try) - 1)]

        try:
            if use_sdk:
                raw_text = _call_gemini_sdk_parts(api_key, model, parts)
            else:
                raw_text = _call_gemini_rest_parts(api_key, model, parts)
            key_pool.record_success(key_idx)
            consecutive_model_quota_errors = 0
            return raw_text
        except Exception as exc:
            last_err = exc
            if _is_model_not_found_error(exc):
                if model_idx + 1 < len(models_to_try):
                    next_model = models_to_try[model_idx + 1]
                    print(
                        f"  [Model Yedekleme] {model} bulunamadi (404/NOT_FOUND) -> "
                        f"{next_model} modeline geciliyor...",
                        flush=True,
                    )
                    model_idx += 1
                    consecutive_model_quota_errors = 0
                    key_pool.reset_for_model_switch()
                    continue
                break

            if _is_quota_or_rate_error(exc):
                key_pool.record_rate_limit(key_idx)
                consecutive_model_quota_errors += 1
                if (
                    consecutive_model_quota_errors >= len(key_pool.keys)
                    and model_idx + 1 < len(models_to_try)
                ):
                    next_model = models_to_try[model_idx + 1]
                    print(
                        f"  [Model Yedekleme] {model} mevcut tum anahtarlarda kota/servis hatasi verdi -> "
                        f"{next_model} modeline geciliyor...",
                        flush=True,
                    )
                    model_idx += 1
                    consecutive_model_quota_errors = 0
                    key_pool.reset_for_model_switch()
                continue

            if model_idx + 1 < len(models_to_try):
                next_model = models_to_try[model_idx + 1]
                print(
                    f"  [Model Yedekleme] {model} hatasi ({str(exc)[:100]}) -> {next_model} modeline geciliyor...",
                    flush=True,
                )
                model_idx += 1
                consecutive_model_quota_errors = 0
                continue
            break

    raise RuntimeError(f"Gemini Vision analizi basarisiz ({label}): {last_err}")


def test_ollama_connection(base_url: str, timeout: float = 15.0) -> Dict[str, Any]:
    """
    Colab / Ollama sunucu baglantisini test eder ve yuklu modelleri ceker.
    Once /api/tags (Ollama native), olmazsa /v1/models (OpenAI uyumlu) ucunu dener.
    """
    base = normalize_ollama_base_url(base_url)
    if not base:
        return {"ok": False, "baseUrl": "", "models": [], "error": "Sunucu URL bos olamaz."}

    started = time.monotonic()
    headers = {
        "Accept": "application/json",
        "User-Agent": "BelgeselStudyosu-MediaLibrary/2.0",
    }

    last_err = ""
    # 1. Native Ollama /api/tags
    try:
        req = urllib.request.Request(f"{base}/api/tags", headers=headers, method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = json.loads(resp.read().decode("utf-8", errors="replace"))
        models_raw = body.get("models") if isinstance(body, dict) else []
        models: List[str] = []
        if isinstance(models_raw, list):
            for entry in models_raw:
                if isinstance(entry, dict):
                    name = str(entry.get("name") or entry.get("model") or "").strip()
                    if name and name not in models:
                        models.append(name)
        latency_ms = int(round((time.monotonic() - started) * 1000))
        return {
            "ok": True,
            "baseUrl": base,
            "backend": "ollama",
            "models": models,
            "latencyMs": latency_ms,
        }
    except Exception as exc:
        last_err = str(exc)

    # 2. OpenAI-compatible /v1/models fallback
    try:
        req2 = urllib.request.Request(f"{base}/v1/models", headers=headers, method="GET")
        with urllib.request.urlopen(req2, timeout=timeout) as resp2:
            body2 = json.loads(resp2.read().decode("utf-8", errors="replace"))
        data_raw = body2.get("data") if isinstance(body2, dict) else []
        models2: List[str] = []
        if isinstance(data_raw, list):
            for entry in data_raw:
                if isinstance(entry, dict):
                    mid = str(entry.get("id") or "").strip()
                    if mid and mid not in models2:
                        models2.append(mid)
        latency_ms = int(round((time.monotonic() - started) * 1000))
        return {
            "ok": True,
            "baseUrl": base,
            "backend": "openai",
            "models": models2,
            "latencyMs": latency_ms,
        }
    except Exception as exc2:
        return {
            "ok": False,
            "baseUrl": base,
            "models": [],
            "error": f"Sunucuya baglanilamadi ({last_err or exc2})",
        }


def _call_ollama_native_chat_vision(
    base_url: str,
    model: str,
    prompt: str,
    raw_b64_images: List[str],
    timeout: float = 180.0,
) -> str:
    """
    Ollama native /api/chat ucuna stream=True, think=False ve data: oneki OLMADAN saf base64
    images dizisi ile istek atar. NDJSON akisini satir satir okur (Cloudflare 524 korumasi).
    """
    url = f"{base_url}/api/chat"
    payload = {
        "model": model,
        "stream": True,
        "think": False,
        "options": {"temperature": 0.2},
        "messages": [
            {
                "role": "user",
                "content": prompt,
                "images": raw_b64_images,
            }
        ],
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Accept": "application/x-ndjson, application/json",
            "User-Agent": "BelgeselStudyosu-MediaLibrary/2.0",
        },
        method="POST",
    )
    chunks: List[str] = []
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        for raw_line in resp:
            line = raw_line.decode("utf-8", errors="replace").strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(obj, dict):
                continue
            if obj.get("error"):
                raise RuntimeError(f"Ollama hata dondurdu: {obj['error']}")
            msg = obj.get("message")
            if isinstance(msg, dict):
                part = msg.get("content")
                if isinstance(part, str) and part:
                    chunks.append(part)
            elif isinstance(obj.get("response"), str) and obj.get("response"):
                chunks.append(obj["response"])
            if obj.get("done") is True:
                break
    text = "".join(chunks).strip()
    if not text:
        raise RuntimeError("Ollama /api/chat bos yanit dondurdu.")
    return text


def _call_openai_compat_vision(
    base_url: str,
    model: str,
    prompt: str,
    raw_b64_images: List[str],
    timeout: float = 180.0,
) -> str:
    """
    /api/chat 404 verdiginde OpenAI uyumlu /v1/chat/completions multimodal image_url yedegine duser.
    """
    url = f"{base_url}/v1/chat/completions"
    content_parts: List[Dict[str, Any]] = [{"type": "text", "text": prompt}]
    for b64 in raw_b64_images:
        content_parts.append({
            "type": "image_url",
            "image_url": {"url": f"data:image/jpeg;base64,{b64}"},
        })
    payload = {
        "model": model,
        "stream": True,
        "temperature": 0.2,
        "messages": [{"role": "user", "content": content_parts}],
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Accept": "text/event-stream, application/json",
            "User-Agent": "BelgeselStudyosu-MediaLibrary/2.0",
        },
        method="POST",
    )
    chunks: List[str] = []
    raw_body_lines: List[str] = []
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        ctype = str(resp.headers.get("Content-Type") or "").lower()
        if "application/json" in ctype and "event-stream" not in ctype:
            obj = json.loads(resp.read().decode("utf-8", errors="replace"))
            choices = obj.get("choices") or []
            if choices and isinstance(choices[0], dict):
                msg = choices[0].get("message") or {}
                txt = str(msg.get("content") or "").strip()
                if txt:
                    return txt
            raise RuntimeError(f"OpenAI uyumlu yanit bos: {obj}")

        for raw_line in resp:
            line = raw_line.decode("utf-8", errors="replace").strip()
            if not line:
                continue
            raw_body_lines.append(line)
            if line.startswith("data:"):
                data_str = line[5:].strip()
                if data_str == "[DONE]":
                    break
                try:
                    obj = json.loads(data_str)
                except json.JSONDecodeError:
                    continue
                choices = obj.get("choices") if isinstance(obj, dict) else None
                if isinstance(choices, list) and choices:
                    delta = choices[0].get("delta") if isinstance(choices[0], dict) else None
                    if isinstance(delta, dict) and isinstance(delta.get("content"), str):
                        chunks.append(delta["content"])
                    else:
                        msg = choices[0].get("message") if isinstance(choices[0], dict) else None
                        if isinstance(msg, dict) and isinstance(msg.get("content"), str):
                            chunks.append(msg["content"])

    text = "".join(chunks).strip()
    if not text and raw_body_lines:
        try:
            obj = json.loads("\n".join(raw_body_lines))
            choices = obj.get("choices") or []
            if choices and isinstance(choices[0], dict):
                msg = choices[0].get("message") or {}
                text = str(msg.get("content") or "").strip()
        except Exception:
            pass
    if not text:
        raise RuntimeError("OpenAI /v1/chat/completions bos yanit dondurdu.")
    return text


def call_ollama_vision(
    base_url: str,
    model: str,
    prompt: str,
    image_bytes_list: List[bytes],
    timeout: float = 180.0,
) -> str:
    """
    Colab / Ollama Vision cagrisi:
    1) Native {base}/api/chat (stream=true, think=false, images=[saf_base64_jpeg])
    2) /api/chat 404 donerse {base}/v1/chat/completions multimodal image_url yedegi
    """
    base = normalize_ollama_base_url(base_url)
    if not base:
        raise RuntimeError("Colab / Ollama sunucu URL belirtilmedi.")
    selected_model = str(model or DEFAULT_COLAB_VISION_MODEL).strip() or DEFAULT_COLAB_VISION_MODEL
    if not image_bytes_list:
        raise ValueError("Vision analizi icin en az bir JPEG gorsel gereklidir.")

    # DIKKAT: Ollama native images alani 'data:image/jpeg;base64,' oneki OLMADAN saf base64 ister
    raw_b64_images = [base64.b64encode(img).decode("ascii") for img in image_bytes_list]

    try:
        return _call_ollama_native_chat_vision(
            base_url=base,
            model=selected_model,
            prompt=prompt,
            raw_b64_images=raw_b64_images,
            timeout=timeout,
        )
    except urllib.error.HTTPError as http_err:
        if http_err.code == 404:
            print(
                f"  [Ollama Yedek] {base}/api/chat 404 dondu -> /v1/chat/completions multimodal ucuna geciliyor...",
                flush=True,
            )
            return _call_openai_compat_vision(
                base_url=base,
                model=selected_model,
                prompt=prompt,
                raw_b64_images=raw_b64_images,
                timeout=timeout,
            )
        err_body = ""
        try:
            err_body = http_err.read().decode("utf-8", errors="replace")[:260]
        except Exception:
            pass
        raise RuntimeError(f"Ollama Vision HTTP {http_err.code}: {err_body or http_err.reason}") from http_err


def analyze_with_colab_vision(
    image_bytes_list: List[bytes],
    media_kind: str,
    filename_hint: str,
    meta: Dict[str, Any],
    colab_url: str,
    model_name: str = DEFAULT_COLAB_VISION_MODEL,
) -> Dict[str, Any]:
    frame_desc = (
        f"VIDEO ({len(image_bytes_list)} ayri temsili kare: %15, %50, %85 anlari)"
        if media_kind == "video"
        else "RESIM"
    )
    dur_part = f" | Sure: {meta.get('durationSec')} sn" if meta.get("durationSec") else ""
    context_line = (
        f"Dosya turu: {frame_desc} | "
        f"Mevcut dosya adi ipucu: {filename_hint} | "
        f"Boyut: {meta.get('width', 0)}x{meta.get('height', 0)} ({meta.get('orientation', 'landscape')}){dur_part}"
    )
    full_prompt = f"{VISION_PROMPT}\nBaglam: {context_line}"
    raw_text = call_ollama_vision(
        base_url=colab_url,
        model=model_name,
        prompt=full_prompt,
        image_bytes_list=image_bytes_list,
    )
    parsed = _extract_json_from_text(raw_text)
    return normalize_vision_result(parsed, Path(filename_hint).stem)


def analyze_quality_with_colab_vision(
    image_bytes_list: List[bytes],
    media_kind: str,
    filename_hint: str,
    meta: Dict[str, Any],
    colab_url: str,
    model_name: str = DEFAULT_COLAB_VISION_MODEL,
) -> Dict[str, Any]:
    frame_desc = f"VIDEO ({len(image_bytes_list)} temsili kare)" if media_kind == "video" else "RESIM"
    context_line = (
        f"Dosya: {filename_hint} | Tur: {frame_desc} | "
        f"Boyut: {meta.get('width', 0)}x{meta.get('height', 0)} ({meta.get('orientation', 'landscape')})"
    )
    raw_text = call_ollama_vision(
        base_url=colab_url,
        model=model_name,
        prompt=f"{QUALITY_SINGLE_PROMPT}\nBaglam: {context_line}",
        image_bytes_list=image_bytes_list,
    )
    parsed = _extract_json_from_text(raw_text)
    return normalize_quality_fields(parsed, default_score=7)


def analyze_with_gemini_vision(
    jpeg_bytes: bytes,
    media_kind: str,
    filename_hint: str,
    meta: Dict[str, Any],
    api_keys: List[str],
    key_index_ref: Optional[List[int]] = None,
    exhausted_key_indices: Optional[set[int]] = None,
    key_pool: Optional[ApiKeyPool] = None,
    model_name: Optional[str] = None,
) -> Dict[str, Any]:
    if key_pool is None:
        if not api_keys:
            raise RuntimeError(
                "Gemini API anahtari bulunamadi! --api-key, media-library/api_keys.txt, "
                "GEMINI_API_KEY env veya belgeselci/.env icine bir anahtar ekleyin."
            )
        pool = ApiKeyPool(api_keys, min_interval_sec=0.0, cooldown_sec=1.0)
        if key_index_ref:
            pool._cursor = key_index_ref[0] % len(api_keys)
        if exhausted_key_indices:
            pool.exhausted.update(exhausted_key_indices)
    else:
        pool = key_pool

    context_line = (
        f"Dosya turu: {'VIDEO (3 kare yatay serit: %15, %50, %85)' if media_kind == 'video' else 'RESIM'} | "
        f"Mevcut dosya adi ipucu: {filename_hint} | "
        f"Boyut: {meta.get('width', 0)}x{meta.get('height', 0)} ({meta.get('orientation', 'landscape')})"
    )
    full_prompt = f"{VISION_PROMPT}\nBaglam: {context_line}"
    parts: List[Tuple[str, Any]] = [("jpeg", jpeg_bytes), ("text", full_prompt)]

    try:
        raw_text = _invoke_gemini_with_pool(parts, pool, model_name=model_name, label=filename_hint)
        parsed = _extract_json_from_text(raw_text)
        return normalize_vision_result(parsed, Path(filename_hint).stem)
    finally:
        if key_pool is None:
            if key_index_ref is not None:
                key_index_ref[0] = pool._cursor
            if exhausted_key_indices is not None:
                exhausted_key_indices.clear()
                exhausted_key_indices.update(pool.exhausted)


def analyze_batch_with_gemini_vision(
    batch_items: List[Dict[str, Any]],
    key_pool: ApiKeyPool,
    model_name: Optional[str] = None,
) -> Dict[int, Dict[str, Any]]:
    """
    batch_size adet gorseli (resim veya 3'lu video seridi) TEK bir Gemini Vision isteginde analiz eder.
    Donus: {batch_index: normalized_vision_dict}
    """
    if not batch_items:
        return {}

    parts: List[Tuple[str, Any]] = []
    for idx, item in enumerate(batch_items):
        meta = item["meta"]
        kind_label = "VIDEO (3 kare yatay serit: %15, %50, %85)" if item["mediaKind"] == "video" else "RESIM"
        header = (
            f"ITEM #{idx} | eski_ad: {item['filePath'].name} | tur: {kind_label} | "
            f"boyut: {meta.get('width', 0)}x{meta.get('height', 0)} ({meta.get('orientation', 'landscape')})"
        )
        parts.append(("text", header))
        parts.append(("jpeg", item["previewJpeg"]))

    parts.append(("text", f"{BATCH_VISION_PROMPT}\nToplam oge sayisi: {len(batch_items)} (index 0..{len(batch_items) - 1})."))

    raw_text = _invoke_gemini_with_pool(
        parts,
        key_pool,
        model_name=model_name,
        label=f"{len(batch_items)}'li toplu grup",
    )
    raw_mapped = _extract_batch_json_from_text(raw_text, expected_count=len(batch_items))

    normalized: Dict[int, Dict[str, Any]] = {}
    for idx, raw_entry in raw_mapped.items():
        if 0 <= idx < len(batch_items):
            normalized[idx] = normalize_vision_result(raw_entry, batch_items[idx]["filePath"].stem)
    return normalized


def analyze_quality_batch_with_gemini(
    batch_items: List[Dict[str, Any]],
    key_pool: ApiKeyPool,
    model_name: Optional[str] = None,
) -> Dict[int, Dict[str, Any]]:
    """
    Katman 2 Kalite Hakemi: Mevcut arsiv kayitlari icin 8'li toplu Vision kalite puanlamasi yapar.
    Donus: {batch_index: {quality_score, quality_verdict, quality_reasons}}
    """
    if not batch_items:
        return {}

    parts: List[Tuple[str, Any]] = []
    for idx, item in enumerate(batch_items):
        meta = item["meta"]
        kind_label = "VIDEO (3 kare yatay serit: %15, %50, %85)" if item["mediaKind"] == "video" else "RESIM"
        header = (
            f"ITEM #{idx} | dosya: {item['filePath'].name} | tur: {kind_label} | "
            f"boyut: {meta.get('width', 0)}x{meta.get('height', 0)} ({meta.get('orientation', 'landscape')})"
        )
        parts.append(("text", header))
        parts.append(("jpeg", item["previewJpeg"]))

    parts.append((
        "text",
        f"{QUALITY_AUDIT_BATCH_PROMPT}\nToplam oge sayisi: {len(batch_items)} (index 0..{len(batch_items) - 1}).",
    ))

    raw_text = _invoke_gemini_with_pool(
        parts,
        key_pool,
        model_name=model_name,
        label=f"{len(batch_items)}'li kalite denetimi",
    )
    raw_mapped = _extract_batch_json_from_text(raw_text, expected_count=len(batch_items))

    out: Dict[int, Dict[str, Any]] = {}
    for idx, raw_entry in raw_mapped.items():
        if 0 <= idx < len(batch_items):
            out[idx] = normalize_quality_fields(raw_entry, default_score=7)
    return out


def scan_media_files(
    sources: List[Path],
    dest_to_exclude: Optional[Path] = None,
    media_filter: str = "all",
) -> List[Tuple[Path, str]]:
    """Kaynak klasorlerdeki resim ve/veya videolari ozyinelemeli tarar (_ELENENLER haric)."""
    found: List[Tuple[Path, str]] = []
    seen_real: set[str] = set()
    exclude_resolved = dest_to_exclude.resolve() if dest_to_exclude else None
    mfilter = str(media_filter or "all").strip().lower()
    if mfilter not in MEDIA_FILTERS:
        mfilter = "all"

    def _allowed(kind: str) -> bool:
        return mfilter == "all" or mfilter == kind

    for src in sources:
        src_path = Path(src).resolve()
        if not src_path.exists():
            print(f"[UYARI] Kaynak bulunamadi, atlaniyor: {src_path}", flush=True)
            continue

        if src_path.is_file():
            ext = src_path.suffix.lower()
            if ext in ALL_MEDIA_EXTS:
                kind = "image" if ext in IMAGE_EXTS else "video"
                if _allowed(kind):
                    key = str(src_path).lower()
                    if key not in seen_real:
                        seen_real.add(key)
                        found.append((src_path, kind))
            continue

        # Hedef klasor kaynagin kendisi veya ust klasoru ise dislama yapma (yerinde tarama / tasnif)
        effective_exclude: Optional[Path] = exclude_resolved
        if effective_exclude is not None:
            try:
                if effective_exclude == src_path or effective_exclude in src_path.parents:
                    effective_exclude = None
            except Exception:
                pass

        for root_dir, dirnames, filenames in os.walk(src_path):
            current_dir = Path(root_dir).resolve()
            if current_dir.name in QUARANTINE_DIR_NAMES:
                dirnames[:] = []
                continue
            # Hedef klasor kaynagin alt klasoruyse sonsuz donguyu engelle
            if effective_exclude is not None:
                try:
                    if current_dir == effective_exclude or effective_exclude in current_dir.parents:
                        dirnames[:] = []
                        continue
                except Exception:
                    pass
            dirnames[:] = sorted(
                d for d in dirnames if not d.startswith(".") and d not in QUARANTINE_DIR_NAMES
            )
            for fname in sorted(filenames):
                fp = current_dir / fname
                ext = fp.suffix.lower()
                if ext not in ALL_MEDIA_EXTS:
                    continue
                kind = "image" if ext in IMAGE_EXTS else "video"
                if not _allowed(kind):
                    continue
                key = str(fp).lower()
                if key in seen_real:
                    continue
                seen_real.add(key)
                found.append((fp, kind))

    return found


def resolve_unique_dest_path(
    dest_root: Path,
    category: str,
    clean_name: str,
    ext: str,
    current_path: Optional[Path] = None,
) -> Path:
    cat = category if category in CATEGORY_SET else "Diger"
    base_name = sanitize_clean_name(clean_name, fallback="medya")
    clean_ext = ext.lower() if ext.startswith(".") else f".{ext.lower()}"
    cat_dir = Path(dest_root) / cat
    cat_dir.mkdir(parents=True, exist_ok=True)
    curr_resolved = current_path.resolve() if current_path is not None else None

    candidate = cat_dir / f"{base_name}{clean_ext}"
    if not candidate.exists() or (curr_resolved is not None and candidate.resolve() == curr_resolved):
        return candidate

    for n in range(2, 10000):
        candidate = cat_dir / f"{base_name}_{n:02d}{clean_ext}"
        if not candidate.exists() or (curr_resolved is not None and candidate.resolve() == curr_resolved):
            return candidate
    raise RuntimeError(f"Hedef dosya adi cakismasi cozulemedi: {cat_dir / base_name}")


def _infer_organize_root(file_path: Path, sources: List[Path], dest_path: Optional[Path]) -> Path:
    if dest_path is not None:
        return dest_path
    resolved = file_path.resolve()
    # Dosya zaten bilinen bir kategori alt klasorundeyse (orn: yeni_kategoriler/Diger/x.mp4) ust arsiv kokunu kullan
    if resolved.parent.name in CATEGORY_SET:
        return resolved.parent.parent
    for src in sources:
        src_p = Path(src).resolve()
        if src_p.is_dir():
            try:
                if resolved.parent == src_p or src_p in resolved.parents:
                    return src_p
            except Exception:
                pass
    return resolved.parent


def run_undo(
    undo_log_path: Path = DEFAULT_UNDO_LOG_PATH,
    library_path: Path = DEFAULT_LIBRARY_PATH,
) -> Tuple[int, int]:
    """
    undo_log.json icindeki tum move islemlerini ters sirada geri alir ve
    local_library.json icindeki dosya yollarini eski haline gunceller.
    Donus: (geri_alinan_sayisi, atlanan_sayisi)
    """
    entries = load_undo_log(undo_log_path)
    if not entries:
        print("Geri alinacak kayit bulunamadi (undo_log.json bos veya mevcut degil).", flush=True)
        return 0, 0

    library = load_library(library_path)
    items_by_id = {str(it.get("id") or ""): it for it in library["items"] if isinstance(it, dict)}
    items_by_path = {
        str(Path(it["path"]).resolve()).lower(): it
        for it in library["items"]
        if isinstance(it, dict) and it.get("path")
    }

    restored = 0
    skipped = 0
    remaining: List[Dict[str, Any]] = []
    touched_dirs: List[Path] = []

    for entry in reversed(entries):
        if not isinstance(entry, dict) or entry.get("action") != "move":
            continue
        src_orig = Path(str(entry.get("from") or ""))
        dst_curr = Path(str(entry.get("to") or ""))
        item_id = str(entry.get("id") or "")

        if not dst_curr.exists():
            print(f"  [ATLA] Tasinan dosya su an yerinde yok: {dst_curr}", flush=True)
            skipped += 1
            remaining.append(entry)
            continue

        if src_orig.exists() and src_orig.resolve() != dst_curr.resolve():
            print(f"  [ATLA] Eski konumda baska bir dosya var: {src_orig}", flush=True)
            skipped += 1
            remaining.append(entry)
            continue

        src_orig.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(dst_curr), str(src_orig))
        touched_dirs.append(dst_curr.parent)
        restored += 1
        print(f"  [GERI ALINDI] {dst_curr.name} -> {src_orig}", flush=True)

        # local_library.json yolunu eski haline dondur (veya duplikasyon karantinasindan cikarilani geri ekle)
        item = items_by_id.get(item_id) or items_by_path.get(str(dst_curr.resolve()).lower())
        if item is not None:
            item["path"] = str(src_orig.resolve())
            item["filename"] = src_orig.name
        elif isinstance(entry.get("removedItem"), dict):
            restored_item = dict(entry["removedItem"])
            restored_item["path"] = str(src_orig.resolve())
            restored_item["filename"] = src_orig.name
            library["items"].append(restored_item)
            r_id = str(restored_item.get("id") or "")
            if r_id:
                items_by_id[r_id] = restored_item
            items_by_path[str(src_orig.resolve()).lower()] = restored_item

    # Bosalan hedef kategori ve karantina klasorlerini nazikce temizle
    for d in touched_dirs:
        try:
            if d.is_dir() and not any(d.iterdir()):
                d.rmdir()
                if d.parent.name in QUARANTINE_DIR_NAMES and not any(d.parent.iterdir()):
                    d.parent.rmdir()
        except OSError:
            pass

    if library["items"]:
        save_library(library_path, library)

    remaining.reverse()
    save_undo_log(undo_log_path, remaining)
    print(
        f"\nGeri alma tamamlandi: {restored} dosya eski yerine donduruldu, {skipped} kayit atlandi.",
        flush=True,
    )
    return restored, skipped


def process_library(
    sources: List[Path],
    mode: str = "index",
    dest: Optional[Path] = None,
    library_path: Path = DEFAULT_LIBRARY_PATH,
    undo_log_path: Path = DEFAULT_UNDO_LOG_PATH,
    api_key: Optional[str] = None,
    limit: int = 0,
    dry_run: bool = False,
    batch_size: int = DEFAULT_BATCH_SIZE,
    model_name: str = PRIMARY_VISION_MODEL,
    provider: str = "gemini",
    colab_url: Optional[str] = None,
    colab_model: str = DEFAULT_COLAB_VISION_MODEL,
    media_filter: str = "all",
    scan_scope: str = "new_only",
    organize_files: Optional[bool] = None,
    key_pool: Optional[ApiKeyPool] = None,
    analyzer_fn: Optional[Callable[[bytes, str, str, Dict[str, Any]], Dict[str, Any]]] = None,
    batch_analyzer_fn: Optional[Callable[[List[Dict[str, Any]]], Dict[int, Dict[str, Any]]]] = None,
) -> Dict[str, Any]:
    """
    Ana tarama, duplicate tespiti, FFprobe + onizleme/coklu kare cikarimi,
    Colab/Ollama Vision (Qwen 4 · 1 dosya/istek akisli) veya Gemini Vision analizi ve
    guvenli kategori tasima / akilli isimlendirme motoru.
    """
    mode = (mode or "index").strip().lower()
    if mode not in ("index", "copy", "move"):
        raise ValueError(f"Gecersiz mod: {mode!r} (index | copy | move olmali)")

    selected_provider = str(provider or "gemini").strip().lower()
    if selected_provider not in VISION_PROVIDERS:
        raise ValueError(f"Gecersiz Vision saglayici: {provider!r} (colab | colab_then_gemini | gemini olmali)")

    mfilter = str(media_filter or "all").strip().lower()
    if mfilter not in MEDIA_FILTERS:
        mfilter = "all"

    sscope = str(scan_scope or "new_only").strip().lower()
    if sscope not in SCAN_SCOPES:
        sscope = "new_only"

    should_organize_in_place = bool(organize_files) if organize_files is not None else False
    if mode == "copy" and dest is None:
        raise ValueError("'copy' modu icin --dest <hedef_klasor> belirtilmelidir.")
    if mode == "move" and dest is None and not should_organize_in_place:
        raise ValueError("'move' modu icin --dest <hedef_klasor> veya --organize-files belirtilmelidir.")

    resolved_colab_url = normalize_ollama_base_url(colab_url or "")
    if not resolved_colab_url and selected_provider in ("colab", "colab_then_gemini"):
        resolved_colab_url = load_vision_config().get("colabUrl", "")
    selected_colab_model = str(colab_model or DEFAULT_COLAB_VISION_MODEL).strip() or DEFAULT_COLAB_VISION_MODEL

    use_colab = selected_provider in ("colab", "colab_then_gemini")
    # Colab Vision: dosya bazli (1 dosya/istek -> sifir JSON karismasi, sifir Cloudflare 524)
    effective_batch_size = 1 if use_colab else max(1, min(10, int(batch_size or DEFAULT_BATCH_SIZE)))
    selected_gemini_model = (model_name or PRIMARY_VISION_MODEL).strip() or PRIMARY_VISION_MODEL
    display_model = selected_colab_model if use_colab else selected_gemini_model
    ffmpeg_bin, ffprobe_bin = check_ffmpeg_tools()

    if not dry_run and use_colab and analyzer_fn is None and batch_analyzer_fn is None:
        if not resolved_colab_url:
            if selected_provider == "colab":
                raise RuntimeError(
                    "Colab / Ollama Vision icin Sunucu URL belirtilmedi! "
                    "--colab-url verin veya arayuzdeki Vision Saglayici ayarlarindan kaydedin."
                )
            print(
                "[Uyari] Colab Sunucu URL bos; 'Önce Colab, Hata Olursa Gemini' modu dogrudan Gemini'ye gececek.",
                flush=True,
            )

    api_keys: List[str] = []
    api_key_source = "yok"
    active_pool = key_pool
    if not dry_run and analyzer_fn is None and batch_analyzer_fn is None and active_pool is None:
        if selected_provider in ("gemini", "colab_then_gemini"):
            api_keys, api_key_source = discover_api_keys_with_source(cli_key=api_key)
            if api_keys:
                active_pool = ApiKeyPool(api_keys)
            elif selected_provider == "gemini" or not resolved_colab_url:
                raise RuntimeError(
                    "Gemini API anahtari bulunamadi! --api-key verin, media-library/api_keys.txt olusturun, "
                    "GEMINI_API_KEY env tanimlayin veya belgeselci/.env icine yazin."
                )
    elif active_pool is not None:
        api_keys = active_pool.keys
        api_key_source = "key_pool"

    library = load_library(library_path)
    items: List[Dict[str, Any]] = library["items"]
    existing_by_sha: Dict[str, Dict[str, Any]] = {
        str(it["sha256"]): it
        for it in items
        if isinstance(it, dict) and it.get("sha256")
    }
    need_undo_log = (mode == "move") or (mode == "index" and should_organize_in_place)
    undo_entries = load_undo_log(undo_log_path) if need_undo_log else []

    dest_path = Path(dest).resolve() if dest else None
    all_files = scan_media_files(sources, dest_to_exclude=dest_path, media_filter=mfilter)

    stats: Dict[str, Any] = {
        "scanned": len(all_files),
        "processed": 0,
        "updatedExisting": 0,
        "skippedExisting": 0,
        "duplicates": 0,
        "errors": 0,
        "batchCalls": 0,
        "singleFallbacks": 0,
        "colabCalls": 0,
        "colabFallbackToGemini": 0,
        "previewBytesTotal": 0,
        "dryRun": dry_run,
        "mode": mode,
        "provider": selected_provider,
        "model": display_model,
        "mediaFilter": mfilter,
        "scanScope": sscope,
        "organizeFiles": should_organize_in_place,
        "batchSize": effective_batch_size,
        "itemsDetails": [],
    }

    model_chain = _resolve_model_chain(selected_gemini_model)
    fallback_model = (
        selected_gemini_model
        if selected_provider == "colab_then_gemini"
        else (model_chain[1] if len(model_chain) > 1 else selected_gemini_model)
    )
    src_display_str = ", ".join(str(Path(s).resolve()) for s in sources)
    dest_display_str = (
        str(dest_path)
        if dest_path
        else ("Yerinde kategori tasima + akilli isimlendirme" if should_organize_in_place else "Yok (sadece indeksleme)")
    )
    provider_label = {
        "colab": f"Colab / Ollama Vision ({resolved_colab_url or '-'})",
        "colab_then_gemini": f"Once Colab ({resolved_colab_url or '-'}), Hata Olursa Gemini",
        "gemini": "Gemini API",
    }[selected_provider]
    filter_label = {"all": "Tumu (Resim + Video)", "video": "Sadece Videolar", "image": "Sadece Resimler"}[mfilter]
    scope_label = {
        "new_only": "Yalnizca Kayitsiz / Yeni Dosyalar",
        "rescan_all": "Secili Turun Tamamini Yeniden Tara & Zenginlestir",
    }[sscope]

    print("=" * 72, flush=True)
    print(f"Medya Kutuphanesi Tarayici | Mod: {mode.upper()}{' (DRY-RUN)' if dry_run else ''}", flush=True)
    print(f"Vision Saglayici           : {provider_label}", flush=True)
    print(f"Medya Turu / Tarama Modu   : {filter_label} | {scope_label}", flush=True)
    print(f"Incelenen kaynak klasor    : {src_display_str}", flush=True)
    print(f"Hedef klasor               : {dest_display_str}", flush=True)
    print(f"Bulunan medya dosyasi      : {len(all_files)} adet", flush=True)
    print(f"Mevcut kutuphane kaydi     : {len(existing_by_sha)} adet", flush=True)
    if api_keys:
        print(
            f"Gemini API anahtari        : {api_key_source}: {len(api_keys)} aktif anahtar yuklendi "
            f"(Key #1: {mask_api_key(api_keys[0])})",
            flush=True,
        )
    if not dry_run:
        if use_colab:
            print(
                f"Aktif model / Yedek model  : {selected_colab_model} / "
                f"{fallback_model if selected_provider == 'colab_then_gemini' else 'Yok'} | Akisli 1 dosya/istek",
                flush=True,
            )
        else:
            print(
                f"Aktif model / Yedek model  : {selected_gemini_model} / {fallback_model} | Toplu Grup={effective_batch_size} dosya/istek",
                flush=True,
            )
    print("=" * 72, flush=True)

    run_started_at = time.monotonic()
    total_work_target = min(limit, len(all_files)) if limit > 0 else len(all_files)
    seen_sha_this_run: Dict[str, Path] = {}
    pending_batch: List[Dict[str, Any]] = []

    def _commit_analyzed_item(entry: Dict[str, Any], vision: Dict[str, Any]) -> None:
        file_path: Path = entry["filePath"]
        media_kind: str = entry["mediaKind"]
        sha: str = entry["sha256"]
        meta: Dict[str, Any] = entry["meta"]
        size_bytes: int = entry["sizeBytes"]
        idx_num: int = entry["scanIndex"]
        existing_rec: Optional[Dict[str, Any]] = entry.get("existingRecord")

        old_name = file_path.name
        item_id = str(existing_rec.get("id") or f"ml_{sha[:12]}") if existing_rec else f"ml_{sha[:12]}"
        final_path = file_path.resolve()
        original_path = (
            Path(str(existing_rec.get("originalPath") or final_path))
            if existing_rec
            else file_path.resolve()
        )

        try:
            if entry.get("skipDiskOrganize"):
                pass
            elif mode == "copy" and dest_path is not None:
                target = resolve_unique_dest_path(
                    dest_path, vision["category"], vision["clean_name"], file_path.suffix
                )
                if target.resolve() != final_path:
                    shutil.copy2(file_path, target)
                final_path = target.resolve()
            elif mode == "move" or (mode == "index" and should_organize_in_place):
                org_root = _infer_organize_root(file_path, sources, dest_path)
                target = resolve_unique_dest_path(
                    org_root,
                    vision["category"],
                    vision["clean_name"],
                    file_path.suffix,
                    current_path=final_path,
                )
                if target.resolve() != final_path:
                    old_resolved = final_path
                    target.parent.mkdir(parents=True, exist_ok=True)
                    retry_win_file_op(
                        lambda s=str(old_resolved), t=str(target): shutil.move(s, t),
                        max_retries=6,
                        delay_sec=0.15,
                    )
                    final_path = target.resolve()
                    _cleanup_empty_archive_dirs(old_resolved)
                    undo_entries.append({
                        "id": item_id,
                        "action": "move",
                        "from": str(old_resolved),
                        "to": str(final_path),
                        "timestamp": utc_now_iso(),
                    })
                    save_undo_log(undo_log_path, undo_entries)
        except Exception as e:
            stats["errors"] += 1
            print(f"[{idx_num}/{len(all_files)}] [HATA] Dosya duzenleme ({mode}): {file_path.name} -> {e}", flush=True)
            return

        q_score = int(vision.get("quality_score") or 8)
        q_verdict = str(vision.get("quality_verdict") or verdict_from_quality_score(q_score))
        q_reasons = list(vision.get("quality_reasons") or [])
        is_rejected = q_verdict == "reject"

        record_fields: Dict[str, Any] = {
            "id": item_id,
            "sha256": sha,
            "mediaKind": media_kind,
            "path": str(final_path),
            "originalPath": str(original_path),
            "filename": final_path.name,
            "extension": final_path.suffix.lower(),
            "sizeBytes": size_bytes,
            "width": meta["width"],
            "height": meta["height"],
            "orientation": meta["orientation"],
            "durationSec": meta["durationSec"],
            "fps": meta["fps"],
            "cleanName": vision["clean_name"],
            "titleTr": vision["title_tr"],
            "category": vision["category"],
            "era": vision["era"],
            "originGuess": vision["origin_guess"],
            "tagsEn": vision["tags_en"],
            "tagsTr": vision["tags_tr"],
            "descriptionTr": vision["description_tr"],
            "qualityScore": q_score,
            "qualityVerdict": q_verdict,
            "qualityReasons": q_reasons,
            "reviewed": bool(existing_rec.get("reviewed", False)) if existing_rec else False,
            "excluded": is_rejected,
            "duplicatePaths": list(existing_rec.get("duplicatePaths") or []) if existing_rec else [],
            "indexedAt": utc_now_iso(),
        }

        if existing_rec is not None:
            existing_rec.update(record_fields)
            existing_by_sha[sha] = existing_rec
            stats["updatedExisting"] += 1
        else:
            items.append(record_fields)
            existing_by_sha[sha] = record_fields

        # Her dosya islendikten hemen sonra local_library.json atomik olarak kaydedilir (resume korumasi)
        save_library(library_path, library)
        stats["processed"] += 1

        pct = (stats["processed"] / max(1, total_work_target)) * 100.0
        elapsed_now = max(0.001, time.monotonic() - run_started_at)
        rem_items = max(0, total_work_target - stats["processed"])
        eta_now = (elapsed_now / stats["processed"]) * rem_items if stats["processed"] > 0 else None
        q_tag = f"{q_verdict.upper()} {q_score}/10"
        reason_suffix = f" | {', '.join(q_reasons)}" if (q_verdict != "keep" and q_reasons) else ""
        rename_display = (
            f"{old_name} -> {vision['category']}/{final_path.name}"
            if old_name != final_path.name or file_path.parent.name != vision["category"]
            else f"{vision['category']}/{final_path.name}"
        )
        print(
            f"[{stats['processed']}/{total_work_target} | %{pct:.1f} | Kalan {format_eta_tr(eta_now)}] "
            f"[{q_tag}] {rename_display} | {vision['title_tr']} ({vision['origin_guess']} | "
            f"{meta['width']}x{meta['height']}){reason_suffix}",
            flush=True,
        )

    def _analyze_single_entry(entry: Dict[str, Any]) -> Dict[str, Any]:
        if analyzer_fn is not None:
            return normalize_vision_result(
                analyzer_fn(
                    entry["previewJpeg"],
                    entry["mediaKind"],
                    entry["filePath"].name,
                    entry["meta"],
                ),
                entry["filePath"].stem,
            )

        if use_colab and resolved_colab_url:
            colab_images: List[bytes] = entry.get("colabFrames") or [entry["previewJpeg"]]
            try:
                stats["colabCalls"] += 1
                return analyze_with_colab_vision(
                    image_bytes_list=colab_images,
                    media_kind=entry["mediaKind"],
                    filename_hint=entry["filePath"].name,
                    meta=entry["meta"],
                    colab_url=resolved_colab_url,
                    model_name=selected_colab_model,
                )
            except Exception as colab_exc:
                if selected_provider == "colab_then_gemini" and active_pool is not None:
                    stats["colabFallbackToGemini"] += 1
                    print(
                        f"  [Colab -> Gemini Yedek] {entry['filePath'].name} icin Colab hatasi "
                        f"({str(colab_exc)[:120]}) -> Gemini ({selected_gemini_model}) deneniyor...",
                        flush=True,
                    )
                else:
                    raise

        if active_pool is not None:
            gemini_jpeg = entry.get("geminiPreviewJpeg") or entry["previewJpeg"]
            return analyze_with_gemini_vision(
                gemini_jpeg,
                entry["mediaKind"],
                entry["filePath"].name,
                entry["meta"],
                api_keys=active_pool.keys,
                key_pool=active_pool,
                model_name=selected_gemini_model,
            )

        raise RuntimeError("Aktif bir Vision saglayicisi (Colab URL veya Gemini API anahtari) bulunamadi.")

    def _flush_batch(batch: List[Dict[str, Any]]) -> None:
        if not batch:
            return

        results_by_idx: Dict[int, Dict[str, Any]] = {}
        b_start = stats["processed"] + 1
        b_end = min(total_work_target, stats["processed"] + len(batch))
        b_pct = (stats["processed"] / max(1, total_work_target)) * 100.0
        elapsed = max(0.001, time.monotonic() - run_started_at)
        eta_sec = (elapsed / stats["processed"]) * max(0, total_work_target - stats["processed"]) if stats["processed"] > 0 else None
        eta_str = format_eta_tr(eta_sec)
        key_hint = (
            f"Colab: {selected_colab_model}"
            if use_colab
            else (active_pool.peek_next_key_display() if active_pool is not None else "Yerel/Test")
        )

        # 1. Toplu analiz denemesi (yalnizca Gemini veya ozel batch_analyzer_fn modunda)
        if batch_analyzer_fn is not None:
            stats["batchCalls"] += 1
            print(
                f"\n[Tarama {b_start}-{b_end}/{total_work_target} | %{b_pct:.1f} | Kalan {eta_str}] "
                f"{len(batch)} dosya gonderiliyor (Model: {display_model} | {key_hint})...",
                flush=True,
            )
            try:
                raw_map = batch_analyzer_fn(batch) or {}
                for b_idx, raw_val in raw_map.items():
                    i_idx = int(b_idx)
                    if 0 <= i_idx < len(batch) and isinstance(raw_val, dict):
                        results_by_idx[i_idx] = normalize_vision_result(
                            raw_val, batch[i_idx]["filePath"].stem
                        )
            except Exception as exc:
                print(
                    f"  [Uyari] Toplu analiz basarisiz ({exc}); eksik dosyalar tek tek deneniyor...",
                    flush=True,
                )
        elif (not use_colab) and analyzer_fn is None and active_pool is not None and (len(batch) > 1 or effective_batch_size > 1):
            stats["batchCalls"] += 1
            print(
                f"\n[Tarama {b_start}-{b_end}/{total_work_target} | %{b_pct:.1f} | Kalan {eta_str}] "
                f"{len(batch)} dosya gonderiliyor (Model: {selected_gemini_model} | {key_hint})...",
                flush=True,
            )
            try:
                results_by_idx = analyze_batch_with_gemini_vision(
                    batch,
                    key_pool=active_pool,
                    model_name=selected_gemini_model,
                )
            except Exception as exc:
                print(
                    f"  [Uyari] Toplu istek hatasi ({str(exc)[:140]}); eksik dosyalar tekli yedekle tamamlanacak...",
                    flush=True,
                )

        # 2. Tekli islem (Colab 1 dosya/istek) veya Gemini eksik oge yedegi
        for b_idx, entry in enumerate(batch):
            vision = results_by_idx.get(b_idx)
            if vision is None:
                if (not use_colab) and (batch_analyzer_fn is not None or (analyzer_fn is None and len(batch) > 1)):
                    stats["singleFallbacks"] += 1
                try:
                    vision = _analyze_single_entry(entry)
                except Exception as exc:
                    stats["errors"] += 1
                    print(
                        f"[{entry['scanIndex']}/{len(all_files)}] [HATA] Vision: {entry['filePath'].name} -> {exc}",
                        flush=True,
                    )
                    continue

            _commit_analyzed_item(entry, vision)

        k_cnt = sum(1 for x in items if isinstance(x, dict) and x.get("qualityVerdict") == "keep")
        r_cnt = sum(1 for x in items if isinstance(x, dict) and x.get("qualityVerdict") == "review")
        rj_cnt = sum(1 for x in items if isinstance(x, dict) and x.get("qualityVerdict") == "reject")
        elapsed_after = max(0.001, time.monotonic() - run_started_at)
        eta_after = (
            (elapsed_after / stats["processed"]) * max(0, total_work_target - stats["processed"])
            if stats["processed"] > 0
            else None
        )
        print(
            f"[Otomatik Kayit] {stats['processed']}/{total_work_target} tamamlandi "
            f"(Keep: {k_cnt} | Review: {r_cnt} | Reject: {rj_cnt} | Kalan {format_eta_tr(eta_after)})",
            flush=True,
        )

    for idx, (file_path, media_kind) in enumerate(all_files, start=1):
        if limit > 0 and (stats["processed"] + len(pending_batch)) >= limit:
            print(f"\n[--limit {limit}] sinirina ulasildi, tarama tamamlaniyor...", flush=True)
            break

        try:
            sha = compute_sha256(file_path)
        except OSError as e:
            stats["errors"] += 1
            print(f"[{idx}/{len(all_files)}] [HATA] Okunamadi: {file_path} ({e})", flush=True)
            continue

        # 1. Ayni taramada birebir kopya (duplicate) yakalandi mi?
        if sha in seen_sha_this_run:
            stats["duplicates"] += 1
            if sha in existing_by_sha:
                fp_str = str(file_path.resolve())
                dup_list = existing_by_sha[sha].setdefault("duplicatePaths", [])
                if fp_str not in dup_list:
                    dup_list.append(fp_str)
            print(
                f"[{idx}/{len(all_files)}] [DUPLICATE ATLANDI] {file_path.name} == {seen_sha_this_run[sha].name}",
                flush=True,
            )
            continue
        seen_sha_this_run[sha] = file_path

        # 2. Daha once local_library.json icinde islenmis mi?
        existing_record: Optional[Dict[str, Any]] = existing_by_sha.get(sha)
        if existing_record is not None and sscope == "new_only":
            stats["skippedExisting"] += 1
            fp_str = str(file_path.resolve())
            if fp_str != existing_record.get("path") and fp_str != existing_record.get("originalPath"):
                dup_list = existing_record.setdefault("duplicatePaths", [])
                if fp_str not in dup_list:
                    dup_list.append(fp_str)
            print(
                f"[{idx}/{len(all_files)}] [ATLANDI - Kutuphanede Var] {file_path.name} -> {existing_record.get('cleanName')}",
                flush=True,
            )
            continue

        # 3. FFprobe teknik analiz + Katman 1 Sifir-API Teknik Kalite Elemesi
        try:
            meta = probe_media_metadata(file_path, media_kind, ffprobe_bin=ffprobe_bin)
        except Exception as e:
            stats["errors"] += 1
            print(f"[{idx}/{len(all_files)}] [HATA] FFprobe: {file_path.name} -> {e}", flush=True)
            continue

        size_bytes = file_path.stat().st_size
        tech_quality = evaluate_technical_quality(meta, media_kind)

        # Katman 1 elendiyse API harcamadan (dry-run degilse) reject + excluded=True olarak kaydet (diskte tasima yapma)
        if not dry_run and not tech_quality["passed"]:
            fallback_clean = sanitize_clean_name(file_path.stem, fallback="medya")
            preserved_cat = (
                str(existing_record.get("category") or "")
                if existing_record
                else (file_path.parent.name if file_path.parent.name in CATEGORY_SET else "Diger")
            ) or "Diger"
            tech_vision = {
                "clean_name": fallback_clean,
                "title_tr": fallback_clean.replace("_", " ").title(),
                "category": preserved_cat,
                "era": str(existing_record.get("era") or "Belirsiz") if existing_record else "Belirsiz",
                "origin_guess": str(existing_record.get("originGuess") or "real") if existing_record else "real",
                "tags_en": list(existing_record.get("tagsEn") or []) if existing_record else [],
                "tags_tr": list(existing_record.get("tagsTr") or []) if existing_record else [],
                "description_tr": "; ".join(tech_quality["qualityReasons"]),
                "quality_score": tech_quality["qualityScore"],
                "quality_verdict": "reject",
                "quality_reasons": tech_quality["qualityReasons"],
            }
            _commit_analyzed_item(
                {
                    "scanIndex": idx,
                    "filePath": file_path,
                    "mediaKind": media_kind,
                    "sha256": sha,
                    "meta": meta,
                    "sizeBytes": size_bytes,
                    "existingRecord": existing_record,
                    "skipDiskOrganize": True,
                },
                tech_vision,
            )
            print(
                f"  [Katman 1 Eledi - 0 API] {file_path.name}: {', '.join(tech_quality['qualityReasons'])}",
                flush=True,
            )
            continue

        # Onizleme / coklu kare cikarimi
        colab_frames: List[bytes] = []
        gemini_preview_jpeg: Optional[bytes] = None
        try:
            if use_colab:
                if media_kind == "image":
                    preview_jpeg = extract_image_preview_jpeg(file_path, max_width=640, ffmpeg_bin=ffmpeg_bin)
                    colab_frames = [preview_jpeg]
                    gemini_preview_jpeg = preview_jpeg
                else:
                    colab_frames = extract_video_frames_jpeg(
                        file_path, meta.get("durationSec"), max_width=640, ffmpeg_bin=ffmpeg_bin
                    )
                    preview_jpeg = colab_frames[0]
                    if selected_provider == "colab_then_gemini":
                        try:
                            gemini_preview_jpeg = extract_video_contact_sheet_jpeg(
                                file_path, meta.get("durationSec"), ffmpeg_bin=ffmpeg_bin
                            )
                        except Exception:
                            gemini_preview_jpeg = preview_jpeg
                stats["previewBytesTotal"] += sum(len(f) for f in colab_frames)
            else:
                if media_kind == "image":
                    preview_jpeg = extract_image_preview_jpeg(file_path, max_width=512, ffmpeg_bin=ffmpeg_bin)
                else:
                    preview_jpeg = extract_video_contact_sheet_jpeg(
                        file_path, meta.get("durationSec"), ffmpeg_bin=ffmpeg_bin
                    )
                gemini_preview_jpeg = preview_jpeg
                stats["previewBytesTotal"] += len(preview_jpeg)
        except Exception as e:
            stats["errors"] += 1
            print(f"[{idx}/{len(all_files)}] [HATA] FFmpeg onizleme: {file_path.name} -> {e}", flush=True)
            continue

        # 4. Dry-run kontrolu (API harcamaz, dosya tasimaz)
        if dry_run:
            stats["processed"] += 1
            dur_txt = f", {meta['durationSec']}s" if meta.get("durationSec") else ""
            fps_txt = f", {meta['fps']}fps" if meta.get("fps") else ""
            frame_info = f"{len(colab_frames)} kare, " if colab_frames else ""
            total_prev_kb = (sum(len(f) for f in colab_frames) if colab_frames else len(preview_jpeg)) / 1024.0
            print(
                f"[{idx}/{len(all_files)}] [DRY-RUN OK] {media_kind.upper():5s} | {file_path.name} | "
                f"{meta['width']}x{meta['height']} ({meta['orientation']}{dur_txt}{fps_txt}) | "
                f"Onizleme: {frame_info}{total_prev_kb:.1f} KB",
                flush=True,
            )
            stats["itemsDetails"].append({
                "path": str(file_path),
                "mediaKind": media_kind,
                "sha256": sha,
                "previewBytes": len(preview_jpeg),
                **meta,
            })
            continue

        pending_batch.append({
            "scanIndex": idx,
            "filePath": file_path,
            "mediaKind": media_kind,
            "sha256": sha,
            "meta": meta,
            "sizeBytes": size_bytes,
            "previewJpeg": preview_jpeg,
            "geminiPreviewJpeg": gemini_preview_jpeg,
            "colabFrames": colab_frames,
            "existingRecord": existing_record,
        })

        if len(pending_batch) >= effective_batch_size:
            _flush_batch(pending_batch)
            pending_batch = []

    # Kalan yarim grubu isle
    if not dry_run and pending_batch:
        _flush_batch(pending_batch)
        pending_batch = []

    if not dry_run and (stats["skippedExisting"] > 0 or not Path(library_path).exists()):
        save_library(library_path, library)

    print("\n" + "=" * 72, flush=True)
    print(
        f"OZET | Taranan: {stats['scanned']} | Islenen: {stats['processed']} "
        f"(Guncellenen: {stats['updatedExisting']}) | "
        f"Mevcut Atlanan: {stats['skippedExisting']} | Duplicate: {stats['duplicates']} | "
        f"Colab Istek: {stats['colabCalls']} | Toplu Istek: {stats['batchCalls']} | Hata: {stats['errors']}",
        flush=True,
    )
    if not dry_run:
        print(f"Kutuphane: {library_path}", flush=True)
    print("=" * 72, flush=True)
    return stats


def _resolve_unique_sibling_path(parent_dir: Path, clean_name: str, ext: str, current_path: Path) -> Path:
    base = sanitize_clean_name(clean_name, fallback=current_path.stem)
    clean_ext = ext.lower() if ext.startswith(".") else f".{ext.lower()}"
    candidate = parent_dir / f"{base}{clean_ext}"
    if candidate.resolve() == current_path.resolve() or not candidate.exists():
        return candidate
    for n in range(2, 10000):
        candidate = parent_dir / f"{base}_{n:02d}{clean_ext}"
        if candidate.resolve() == current_path.resolve() or not candidate.exists():
            return candidate
    raise RuntimeError(f"Hedef dosya adi cakismasi cozulemedi: {parent_dir / base}")


def run_fix_names(
    library_path: Path = DEFAULT_LIBRARY_PATH,
    undo_log_path: Path = DEFAULT_UNDO_LOG_PATH,
) -> Dict[str, Any]:
    """
    Sifir API maliyetiyle local_library.json kayitlarini tarar:
    - cleanName eski dosya kokune esitse VEYA 2 kelimeden kisaysa ('_' sayisi < 2)
      ve titleTr en az 2 kelimelik daha aciklayici bir baslik iceriyorsa,
      titleTr'den temiz ASCII cleanName uretir.
    - Dosya diskte mevcutsa ve orijinal klasorden farkli (kopyalanmis/tasinmis) bir
      hedef klasordeyse dosyayi cakisma korumali (_02, _03) yeniden adlandirir,
      degisikligi undo_log.json'a kaydeder ve local_library.json'i atomik gunceller.
    """
    library = load_library(library_path)
    items: List[Dict[str, Any]] = library["items"]
    if not items:
        print("Duzeltilecek kutuphane kaydi bulunamadi (local_library.json bos veya yok).", flush=True)
        return {"checked": 0, "fixedMetadata": 0, "renamedOnDisk": 0, "changes": []}

    undo_entries = load_undo_log(undo_log_path)
    undo_dirty = False
    lib_dirty = False
    fixed_meta = 0
    renamed_disk = 0
    changes: List[Tuple[str, str, bool]] = []

    for item in items:
        if not isinstance(item, dict):
            continue

        curr_path_str = str(item.get("path") or item.get("filePath") or "").strip()
        orig_path_str = str(item.get("originalPath") or "").strip()
        curr_path = Path(curr_path_str) if curr_path_str else None
        orig_path = Path(orig_path_str) if orig_path_str else None

        curr_clean = sanitize_clean_name(
            str(item.get("cleanName") or (curr_path.stem if curr_path else "")),
            fallback="",
        )
        orig_stem = orig_path.stem if orig_path else (curr_path.stem if curr_path else "")
        orig_clean = sanitize_clean_name(orig_stem, fallback="")
        title_tr = str(item.get("titleTr") or "").strip()
        title_clean = sanitize_clean_name(title_tr, fallback="")

        title_words = _clean_name_word_count(title_clean)
        curr_words = _clean_name_word_count(curr_clean)

        matches_orig = bool(orig_clean) and curr_clean == orig_clean
        too_short = curr_clean.count("_") < 2
        if not (matches_orig or too_short):
            continue
        if title_words < 2 or not title_clean or title_clean == curr_clean:
            continue
        if not matches_orig and title_words <= curr_words:
            continue

        old_label = curr_path.name if curr_path else curr_clean
        new_clean = title_clean
        did_disk_rename = False

        # Orijinal klasordeki dosyaya ASLA dokunma; sadece kopyalanmis/tasinmis (path != originalPath) dosyalari yeniden adlandir
        if curr_path is not None and curr_path.is_file():
            is_different_from_original = True
            if orig_path is not None:
                try:
                    is_different_from_original = curr_path.resolve() != orig_path.resolve()
                except OSError:
                    is_different_from_original = str(curr_path).lower() != str(orig_path).lower()

            if is_different_from_original:
                ext = curr_path.suffix.lower() or str(item.get("extension") or ".jpg")
                target = _resolve_unique_sibling_path(curr_path.parent, new_clean, ext, curr_path)
                old_resolved = curr_path.resolve()
                if target.resolve() != old_resolved:
                    shutil.move(str(old_resolved), str(target))
                    new_resolved = target.resolve()
                    undo_entries.append({
                        "id": str(item.get("id") or ""),
                        "action": "move",
                        "from": str(old_resolved),
                        "to": str(new_resolved),
                        "timestamp": utc_now_iso(),
                    })
                    undo_dirty = True
                    item["path"] = str(new_resolved)
                    item["filename"] = new_resolved.name
                    did_disk_rename = True
                    renamed_disk += 1
                    new_label = new_resolved.name
                else:
                    new_label = curr_path.name
            else:
                new_label = new_clean
        else:
            new_label = new_clean

        item["cleanName"] = new_clean
        lib_dirty = True
        fixed_meta += 1
        changes.append((old_label, new_label, did_disk_rename))

    if undo_dirty:
        save_undo_log(undo_log_path, undo_entries)
    if lib_dirty:
        save_library(library_path, library)

    print("=" * 72, flush=True)
    print("Sifir-API Dosya Ismi Duzeltici (--fix-names)", flush=True)
    print(f"Taranan kayit        : {len(items)} adet", flush=True)
    print(f"Duzeltilen kayit     : {fixed_meta} adet (Diskte yeniden adlandirilan: {renamed_disk})", flush=True)
    if changes:
        print("\nOrnek degisiklikler:", flush=True)
        for old_n, new_n, on_disk in changes[:20]:
            tag = "[DISK+JSON]" if on_disk else "[JSON]"
            print(f"  {tag:11s} {old_n} -> {new_n}", flush=True)
        if len(changes) > 20:
            print(f"  ... ve {len(changes) - 20} dosya daha.", flush=True)
    else:
        print("Tum dosya adlari zaten yeterince betimleyici; degisiklik gerekmedi.", flush=True)
    print("=" * 72, flush=True)

    return {
        "checked": len(items),
        "fixedMetadata": fixed_meta,
        "renamedOnDisk": renamed_disk,
        "changes": changes,
    }


def run_audit_quality(
    library_path: Path = DEFAULT_LIBRARY_PATH,
    model_name: str = PRIMARY_VISION_MODEL,
    batch_size: int = DEFAULT_BATCH_SIZE,
    api_key: Optional[str] = None,
    provider: str = "gemini",
    colab_url: Optional[str] = None,
    colab_model: str = DEFAULT_COLAB_VISION_MODEL,
    key_pool: Optional[ApiKeyPool] = None,
    quality_batch_fn: Optional[Callable[[List[Dict[str, Any]]], Dict[int, Dict[str, Any]]]] = None,
) -> Dict[str, Any]:
    """
    2 Katmanli Belgesel Kalite Hakemi (--audit-quality):
      - Katman 1 (0 API): width < 1000, height < 560, portrait/dar oran (< 1.2) veya video < 2.0 sn -> reject + excluded=True
      - Katman 2 (Colab Qwen 4 Vision veya 8'li batch Gemini Vision): Henuz puanlanmamis diger kayitlari sanat yonetmeni gozuyle puanlar (1-10)
    """
    library = load_library(library_path)
    items: List[Dict[str, Any]] = library["items"]
    if not items:
        print("Denetlenecek kayit bulunamadi (local_library.json bos veya yok).", flush=True)
        return {"checked": 0, "tier1Rejected": 0, "tier2Audited": 0, "keep": 0, "review": 0, "reject": 0, "errors": 0}

    selected_provider = str(provider or "gemini").strip().lower()
    if selected_provider not in VISION_PROVIDERS:
        selected_provider = "gemini"
    resolved_colab_url = normalize_ollama_base_url(colab_url or "")
    if not resolved_colab_url and selected_provider in ("colab", "colab_then_gemini"):
        resolved_colab_url = load_vision_config().get("colabUrl", "")
    selected_colab_model = str(colab_model or DEFAULT_COLAB_VISION_MODEL).strip() or DEFAULT_COLAB_VISION_MODEL
    use_colab = selected_provider in ("colab", "colab_then_gemini")

    effective_batch = 1 if use_colab else max(1, min(10, int(batch_size or DEFAULT_BATCH_SIZE)))
    selected_model = (model_name or PRIMARY_VISION_MODEL).strip() or PRIMARY_VISION_MODEL
    display_model = selected_colab_model if use_colab else selected_model
    model_chain = _resolve_model_chain(selected_model)
    fallback_model = (
        selected_model
        if selected_provider == "colab_then_gemini"
        else (model_chain[1] if len(model_chain) > 1 else selected_model)
    )
    folder_info = summarize_library_folders(items)
    inspected_folders = ", ".join(f["path"] for f in folder_info["activeFolders"][:4]) or str(library_path.parent)
    if len(folder_info["activeFolders"]) > 4:
        inspected_folders += f" (+{len(folder_info['activeFolders']) - 4} klasor)"

    tier1_rejected = 0
    tier2_candidates: List[Dict[str, Any]] = []
    lib_dirty = False

    print("=" * 72, flush=True)
    print(f"2 Katmanli Kalite Denetimi (--audit-quality) | Toplam Kayit: {len(items)}", flush=True)
    print(f"Incelenen klasor(ler)      : {inspected_folders}", flush=True)
    print(f"Aktif model / Yedek model  : {display_model} / {fallback_model}", flush=True)
    print("=" * 72, flush=True)

    # Katman 1: Sifir Maliyetli Teknik Eleme
    for item in items:
        if not isinstance(item, dict):
            continue
        # Kullanicinin elle onaylayip kurtardigi kayitlari ezme
        if item.get("reviewed") and item.get("qualityVerdict") in ("keep", "review", "reject"):
            continue

        media_kind = str(item.get("mediaKind") or "image")
        meta = {
            "width": item.get("width"),
            "height": item.get("height"),
            "orientation": item.get("orientation"),
            "durationSec": item.get("durationSec"),
        }
        tech = evaluate_technical_quality(meta, media_kind)
        if not tech["passed"]:
            item["qualityScore"] = tech["qualityScore"]
            item["qualityVerdict"] = "reject"
            item["qualityReasons"] = tech["qualityReasons"]
            item["excluded"] = True
            tier1_rejected += 1
            lib_dirty = True
            print(
                f"  [Katman 1 - REJECT {tech['qualityScore']}/10] {item.get('filename') or item.get('cleanName')} "
                f"| {', '.join(tech['qualityReasons'])}",
                flush=True,
            )
            continue

        if item.get("qualityVerdict") not in ("keep", "review", "reject"):
            fp = Path(str(item.get("path") or ""))
            if fp.is_file():
                tier2_candidates.append({"item": item, "filePath": fp, "mediaKind": media_kind, "meta": meta})

    if lib_dirty:
        save_library(library_path, library)

    # Katman 2: Vision Sanat Yonetmeni (Colab 1'li akisli veya Gemini 8'li batch)
    tier2_audited = 0
    errors = 0
    total_items = len(items)
    total_tier2 = len(tier2_candidates)
    already_scored_base = max(0, total_items - total_tier2)
    audit_started_at = time.monotonic()

    if tier2_candidates:
        ffmpeg_bin, _ffprobe_bin = check_ffmpeg_tools()
        active_pool = key_pool
        if quality_batch_fn is None and active_pool is None:
            if selected_provider in ("gemini", "colab_then_gemini"):
                api_keys, src_label = discover_api_keys_with_source(cli_key=api_key)
                if api_keys:
                    active_pool = ApiKeyPool(api_keys)
                elif selected_provider == "gemini" or not resolved_colab_url:
                    raise RuntimeError(
                        "Katman 2 kalite denetimi icin Gemini API anahtari bulunamadi! "
                        "media-library/api_keys.txt veya --api-key kullanin."
                    )
            elif selected_provider == "colab" and not resolved_colab_url:
                raise RuntimeError("Colab / Ollama kalite denetimi icin Sunucu URL belirtilmelidir.")

            if use_colab:
                print(
                    f"Katman 2 Vision Denetimi   : {total_tier2} puanlanmamis kayit | "
                    f"Saglayici: {selected_provider} ({resolved_colab_url}) | Model: {selected_colab_model}",
                    flush=True,
                )
            elif active_pool is not None:
                print(
                    f"Katman 2 Vision Denetimi   : {total_tier2} puanlanmamis kayit | "
                    f"Aktif anahtar: {len(active_pool.keys)} | Model: {selected_model} (Yedek: {fallback_model})",
                    flush=True,
                )

        prepared_batch: List[Dict[str, Any]] = []

        def _flush_quality_batch(batch: List[Dict[str, Any]]) -> None:
            nonlocal tier2_audited, errors
            if not batch:
                return

            g_start = already_scored_base + tier2_audited + 1
            g_end = min(total_items, already_scored_base + tier2_audited + len(batch))
            g_pct = ((already_scored_base + tier2_audited) / max(1, total_items)) * 100.0
            elapsed = max(0.001, time.monotonic() - audit_started_at)
            remaining_t2 = max(0, total_tier2 - tier2_audited)
            eta_sec = (elapsed / tier2_audited) * remaining_t2 if tier2_audited > 0 else None
            key_hint = (
                f"Colab: {selected_colab_model}"
                if use_colab
                else (active_pool.peek_next_key_display() if active_pool is not None else "Yerel/Test")
            )
            if not use_colab:
                print(
                    f"\n[Kalite {g_start}-{g_end}/{total_items} | %{g_pct:.1f} | Kalan {format_eta_tr(eta_sec)}] "
                    f"{len(batch)} dosya gonderiliyor (Model: {selected_model} | {key_hint})...",
                    flush=True,
                )

            q_map: Dict[int, Dict[str, Any]] = {}
            try:
                if quality_batch_fn is not None:
                    raw_map = quality_batch_fn(batch) or {}
                    for k, v in raw_map.items():
                        if isinstance(v, dict):
                            q_map[int(k)] = normalize_quality_fields(v, default_score=7)
                elif (not use_colab) and active_pool is not None:
                    q_map = analyze_quality_batch_with_gemini(
                        batch, key_pool=active_pool, model_name=selected_model
                    )
            except Exception as exc:
                print(f"  [Uyari] Toplu kalite denetimi hatasi ({str(exc)[:140]}), tekli yedek deneniyor...", flush=True)

            for b_idx, entry in enumerate(batch):
                res_q = q_map.get(b_idx)
                if res_q is None and quality_batch_fn is None:
                    if use_colab and resolved_colab_url:
                        try:
                            res_q = analyze_quality_with_colab_vision(
                                image_bytes_list=entry.get("colabFrames") or [entry["previewJpeg"]],
                                media_kind=entry["mediaKind"],
                                filename_hint=entry["filePath"].name,
                                meta=entry["meta"],
                                colab_url=resolved_colab_url,
                                model_name=selected_colab_model,
                            )
                        except Exception as colab_exc:
                            if selected_provider == "colab_then_gemini" and active_pool is not None:
                                print(
                                    f"  [Colab -> Gemini Yedek] Kalite denetimi ({entry['filePath'].name}): {str(colab_exc)[:110]}",
                                    flush=True,
                                )
                            else:
                                errors += 1
                                print(f"  [HATA] Colab kalite puanlanamadi ({entry['filePath'].name}): {colab_exc}", flush=True)
                                continue

                    if res_q is None and active_pool is not None:
                        try:
                            single_map = analyze_quality_batch_with_gemini(
                                [entry], key_pool=active_pool, model_name=selected_model
                            )
                            res_q = single_map.get(0)
                        except Exception as exc:
                            errors += 1
                            print(f"  [HATA] Kalite puanlanamadi ({entry['filePath'].name}): {exc}", flush=True)
                            continue

                if res_q is None:
                    errors += 1
                    continue

                rec = entry["item"]
                rec["qualityScore"] = res_q["quality_score"]
                rec["qualityVerdict"] = res_q["quality_verdict"]
                rec["qualityReasons"] = res_q["quality_reasons"]
                if res_q["quality_verdict"] == "reject":
                    rec["excluded"] = True
                tier2_audited += 1
                save_library(library_path, library)

                curr_done = already_scored_base + tier2_audited
                curr_pct = (curr_done / max(1, total_items)) * 100.0
                elapsed_item = max(0.001, time.monotonic() - audit_started_at)
                rem_item = max(0, total_tier2 - tier2_audited)
                eta_item = (elapsed_item / tier2_audited) * rem_item if tier2_audited > 0 else None
                fname = rec.get("filename") or rec.get("cleanName") or entry["filePath"].name
                verdict_up = res_q["quality_verdict"].upper()
                reasons_str = ", ".join(res_q["quality_reasons"])
                reason_tail = f" | {reasons_str}" if (verdict_up != "KEEP" and reasons_str) else ""
                print(
                    f"[{curr_done}/{total_items} | %{curr_pct:.1f} | Kalan {format_eta_tr(eta_item)}] "
                    f"[{verdict_up} {res_q['quality_score']}/10] {fname}{reason_tail}",
                    flush=True,
                )

            curr_done_after = already_scored_base + tier2_audited
            keep_now = sum(1 for x in items if isinstance(x, dict) and x.get("qualityVerdict") == "keep")
            review_now = sum(1 for x in items if isinstance(x, dict) and x.get("qualityVerdict") == "review")
            reject_now = sum(1 for x in items if isinstance(x, dict) and x.get("qualityVerdict") == "reject")
            elapsed_after = max(0.001, time.monotonic() - audit_started_at)
            rem_after = max(0, total_tier2 - tier2_audited)
            eta_after = (elapsed_after / tier2_audited) * rem_after if tier2_audited > 0 else None
            print(
                f"[Otomatik Kayit] {curr_done_after}/{total_items} tamamlandi "
                f"(Keep: {keep_now} | Review: {review_now} | Reject: {reject_now} | Kalan {format_eta_tr(eta_after)})",
                flush=True,
            )

        for cand in tier2_candidates:
            try:
                if use_colab:
                    if cand["mediaKind"] == "image":
                        prev = extract_image_preview_jpeg(cand["filePath"], max_width=640, ffmpeg_bin=ffmpeg_bin)
                        cand["colabFrames"] = [prev]
                        cand["previewJpeg"] = prev
                    else:
                        frames = extract_video_frames_jpeg(
                            cand["filePath"], cand["meta"].get("durationSec"), max_width=640, ffmpeg_bin=ffmpeg_bin
                        )
                        cand["colabFrames"] = frames
                        cand["previewJpeg"] = frames[0]
                else:
                    if cand["mediaKind"] == "image":
                        prev = extract_image_preview_jpeg(cand["filePath"], max_width=512, ffmpeg_bin=ffmpeg_bin)
                    else:
                        prev = extract_video_contact_sheet_jpeg(
                            cand["filePath"], cand["meta"].get("durationSec"), ffmpeg_bin=ffmpeg_bin
                        )
                    cand["previewJpeg"] = prev
                prepared_batch.append(cand)
            except Exception as exc:
                errors += 1
                print(f"  [HATA] Onizleme alinamadi ({cand['filePath'].name}): {exc}", flush=True)
                continue

            if len(prepared_batch) >= effective_batch:
                _flush_quality_batch(prepared_batch)
                prepared_batch = []

        if prepared_batch:
            _flush_quality_batch(prepared_batch)

    keep_cnt = sum(1 for x in items if isinstance(x, dict) and x.get("qualityVerdict") == "keep")
    review_cnt = sum(1 for x in items if isinstance(x, dict) and x.get("qualityVerdict") == "review")
    reject_cnt = sum(1 for x in items if isinstance(x, dict) and x.get("qualityVerdict") == "reject")

    print("\n" + "=" * 72, flush=True)
    print(
        f"KALITE OZETI | Katman 1 Elenen: {tier1_rejected} | Katman 2 Puanlanan: {tier2_audited} | "
        f"KEEP: {keep_cnt} | REVIEW: {review_cnt} | REJECT: {reject_cnt} | Hata: {errors}",
        flush=True,
    )
    print("=" * 72, flush=True)
    return {
        "checked": len(items),
        "tier1Rejected": tier1_rejected,
        "tier2Audited": tier2_audited,
        "keep": keep_cnt,
        "review": review_cnt,
        "reject": reject_cnt,
        "errors": errors,
    }


def run_move_rejected(
    library_path: Path = DEFAULT_LIBRARY_PATH,
    undo_log_path: Path = DEFAULT_UNDO_LOG_PATH,
) -> Dict[str, Any]:
    """
    Kalite hakemi tarafindan 'reject' edilen dosyalari ASLA kalici silmeden, yalnizca
    duzenli hedef klasordeki (path != originalPath) kopyalanmis/tasinmis dosyalari
    <hedef_kok>/_ELENENLER/<kategori>/ karantina klasorune tasir ve undo_log.json'a yazar.
    """
    library = load_library(library_path)
    items: List[Dict[str, Any]] = library["items"]
    if not items:
        print("Tasinacak elenmis kayit bulunamadi (local_library.json bos veya yok).", flush=True)
        return {"movedCount": 0, "skippedOriginal": 0, "skippedAlreadyQuarantined": 0, "changes": []}

    undo_entries = load_undo_log(undo_log_path)
    moved_count = 0
    skipped_original = 0
    skipped_already = 0
    changes: List[Tuple[str, str]] = []
    undo_dirty = False
    lib_dirty = False

    for item in items:
        if not isinstance(item, dict):
            continue
        if str(item.get("qualityVerdict") or "").strip().lower() != "reject":
            continue

        curr_path_str = str(item.get("path") or item.get("filePath") or "").strip()
        orig_path_str = str(item.get("originalPath") or "").strip()
        if not curr_path_str:
            continue
        curr_path = Path(curr_path_str)
        if not curr_path.is_file():
            continue

        # Zaten _ELENENLER icindeyse atla
        if QUARANTINE_DIR_NAME in curr_path.parts:
            skipped_already += 1
            continue

        # Orijinal klasordeki dosyaya ASLA dokunma (sadece kopyalanmis/tasinmis duzenli dosyalar)
        if orig_path_str:
            try:
                if curr_path.resolve() == Path(orig_path_str).resolve():
                    skipped_original += 1
                    continue
            except OSError:
                if curr_path_str.lower() == orig_path_str.lower():
                    skipped_original += 1
                    continue

        cat = str(item.get("category") or "Diger").strip()
        safe_cat = cat if cat in CATEGORY_SET else "Diger"

        if curr_path.parent.name in CATEGORY_SET:
            dest_root = curr_path.parent.parent
        else:
            dest_root = curr_path.parent

        quarantine_root = dest_root / QUARANTINE_DIR_NAME
        target = resolve_unique_dest_path(
            quarantine_root,
            safe_cat,
            curr_path.stem,
            curr_path.suffix,
        )

        old_resolved = curr_path.resolve()
        target.parent.mkdir(parents=True, exist_ok=True)
        retry_win_file_op(lambda s=str(old_resolved), t=str(target): shutil.move(s, t), max_retries=6, delay_sec=0.15)
        new_resolved = target.resolve()

        # Bosalan eski kategori klasorunu temizle
        try:
            if old_resolved.parent.name in CATEGORY_SET and not any(old_resolved.parent.iterdir()):
                old_resolved.parent.rmdir()
        except OSError:
            pass

        undo_entries.append({
            "id": str(item.get("id") or ""),
            "action": "move",
            "from": str(old_resolved),
            "to": str(new_resolved),
            "timestamp": utc_now_iso(),
        })
        undo_dirty = True

        item["path"] = str(new_resolved)
        item["filename"] = new_resolved.name
        item["excluded"] = True
        lib_dirty = True
        moved_count += 1
        changes.append((old_resolved.name, str(new_resolved)))

    if undo_dirty:
        save_undo_log(undo_log_path, undo_entries)
    if lib_dirty:
        save_library(library_path, library)

    print("=" * 72, flush=True)
    print(f"Guvenli Karantina (--move-rejected -> {QUARANTINE_DIR_NAME}/)", flush=True)
    print(
        f"Karantinaya tasinan  : {moved_count} dosya | "
        f"Orijinal oldugu icin korunan: {skipped_original} | Zaten karantinada: {skipped_already}",
        flush=True,
    )
    for old_n, new_p in changes[:15]:
        print(f"  [KARANTINA] {old_n} -> {new_p}", flush=True)
    if len(changes) > 15:
        print(f"  ... ve {len(changes) - 15} dosya daha.", flush=True)
    if moved_count > 0:
        print("Not: Istediginiz zaman '--undo' (veya menude 'geri') ile hepsini geri alabilirsiniz.", flush=True)
    print("=" * 72, flush=True)

    return {
        "movedCount": moved_count,
        "skippedOriginal": skipped_original,
        "skippedAlreadyQuarantined": skipped_already,
        "changes": changes,
    }


# =============================================================================
# 0-AI 3 KATMANLI DUPLIKASYON (KOPYA & IKIZ) TARAMA VE GUVENLI KARANTINA MOTORU
# =============================================================================

_QUALITY_VERDICT_RANK = {
    "keep": 3,
    "review": 2,
    "": 1,
    "reject": 0,
}

_MATCH_TYPE_LABELS_TR = {
    "exact": "Kesin Kopya",
    "visual_image": "Gorsel Ikiz",
    "visual_video": "Video Ikiz",
}


def _hamming_distance_64(h1: int, h2: int) -> int:
    xor_val = (int(h1) ^ int(h2)) & ((1 << 64) - 1)
    if hasattr(xor_val, "bit_count"):
        return xor_val.bit_count()
    return bin(xor_val).count("1")


def compute_pil_visual_signature(img: Any) -> Dict[str, Any]:
    """
    Tek bir Pillow goruntusunden 0-AI gorsel imza uretir:
    - 64-bit dHash (9x8 gri tonlama)
    - 32x32 RGB vektoru (renkli piksel korelasyonu, Pearson r ve MAD icin)
    - Dusuk entropi / asiri karanlik / asiri parlak / tek-renk kare tespiti (false-positive korumasi)
    """
    from PIL import Image, ImageOps, ImageStat

    work = img
    try:
        work = ImageOps.exif_transpose(img)
    except Exception:
        work = img

    resampling = getattr(Image, "Resampling", Image)
    lanczos = getattr(resampling, "LANCZOS", getattr(Image, "BICUBIC", 3))

    # 1) 64-bit dHash
    gray9x8 = work.convert("L").resize((9, 8), lanczos)
    g_pixels = gray9x8.tobytes()
    bits = 0
    for row in range(8):
        row_off = row * 9
        for col in range(8):
            bits = (bits << 1) | (1 if g_pixels[row_off + col] > g_pixels[row_off + col + 1] else 0)

    # 2) 32x32 RGB signature + luma/channel variance stats
    rgb32 = work.convert("RGB").resize((32, 32), lanczos)
    gray32 = rgb32.convert("L")
    luma_stat = ImageStat.Stat(gray32)
    rgb_stat = ImageStat.Stat(rgb32)

    mean_luma = float(luma_stat.mean[0]) if luma_stat.mean else 0.0
    std_luma = float(luma_stat.stddev[0]) if luma_stat.stddev else 0.0
    max_channel_std = max((float(s) for s in rgb_stat.stddev), default=0.0)

    is_low_entropy = (
        mean_luma < MIN_VISUAL_FRAME_LUMA
        or mean_luma > MAX_VISUAL_FRAME_LUMA
        or max(std_luma, max_channel_std) < MIN_VISUAL_FRAME_STDDEV
    )

    rgb_bytes = rgb32.tobytes()  # 32 * 32 * 3 = 3072 uint8 values
    n_vals = len(rgb_bytes)
    rgb_sum = 0
    rgb_sq_sum = 0
    for v in rgb_bytes:
        rgb_sum += v
        rgb_sq_sum += v * v
    rgb_norm = math.sqrt(float(rgb_sq_sum))
    rgb_mean = float(rgb_sum) / float(n_vals) if n_vals > 0 else 0.0
    centered_sq = max(0.0, float(rgb_sq_sum) - float(n_vals) * rgb_mean * rgb_mean)
    centered_norm = math.sqrt(centered_sq)

    return {
        "dhash": bits,
        "rgbBytes": rgb_bytes,
        "rgbNorm": rgb_norm,
        "rgbMean": rgb_mean,
        "centeredNorm": centered_norm,
        "meanLuma": round(mean_luma, 2),
        "stdLuma": round(std_luma, 2),
        "maxChannelStd": round(max_channel_std, 2),
        "isLowEntropy": is_low_entropy,
    }


def compare_visual_signatures(
    sig_a: Dict[str, Any],
    sig_b: Dict[str, Any],
) -> Tuple[int, float, float, float]:
    """
    Iki 32x32 RGB + dHash imzasini karsilastirir.
    Donus: (hamming_dist, cosine_sim, pearson_r, mad_norm)
      - mad_norm: [0.0, 1.0] araliginda ortalama mutlak piksel farki (orn. 10/255 ~= 0.0392)
    """
    h_dist = _hamming_distance_64(int(sig_a["dhash"]), int(sig_b["dhash"]))
    bytes_a: bytes = sig_a["rgbBytes"]
    bytes_b: bytes = sig_b["rgbBytes"]
    n_vals = min(len(bytes_a), len(bytes_b))
    if n_vals <= 0:
        return h_dist, 0.0, 0.0, 1.0

    dot_ab = 0
    abs_diff = 0
    for a, b in zip(bytes_a, bytes_b):
        dot_ab += a * b
        abs_diff += a - b if a >= b else b - a

    norm_a = float(sig_a["rgbNorm"])
    norm_b = float(sig_b["rgbNorm"])
    denom = norm_a * norm_b
    cos_sim = (float(dot_ab) / denom) if denom > 1e-9 else 0.0

    c_norm_a = float(sig_a["centeredNorm"])
    c_norm_b = float(sig_b["centeredNorm"])
    c_denom = c_norm_a * c_norm_b
    if c_denom > 1e-9:
        mean_a = float(sig_a["rgbMean"])
        mean_b = float(sig_b["rgbMean"])
        cov_ab = float(dot_ab) - float(n_vals) * mean_a * mean_b
        pearson_r = cov_ab / c_denom
    else:
        pearson_r = 0.0

    mad_norm = float(abs_diff) / (float(n_vals) * 255.0)
    return h_dist, cos_sim, pearson_r, mad_norm


def compute_pil_dhash(img: Any) -> int:
    """
    Pillow goruntusunden 9x8 gri tonlamali 64-bit dHash (perceptual difference hash) uretir.
    """
    return int(compute_pil_visual_signature(img)["dhash"])


def compute_image_info_and_signature(file_path: Path) -> Tuple[int, int, Optional[Dict[str, Any]]]:
    """
    Tek acista goruntunun gercek (EXIF duzeltmeli) cozunurlugunu ve tam gorsel imzasini dondurur.
    """
    from PIL import Image, ImageOps

    try:
        with Image.open(file_path) as raw_img:
            try:
                img = ImageOps.exif_transpose(raw_img)
            except Exception:
                img = raw_img
            width, height = img.size
            sig = compute_pil_visual_signature(img)
            return int(width or 0), int(height or 0), sig
    except Exception:
        return 0, 0, None


def compute_image_info_and_dhash(file_path: Path) -> Tuple[int, int, Optional[int]]:
    """
    Geriye uyumlu sarmalayici: goruntu cozunurlugu ve 64-bit dHash dondurur.
    """
    width, height, sig = compute_image_info_and_signature(file_path)
    return width, height, (int(sig["dhash"]) if sig is not None else None)


def extract_video_multi_frame_signatures(
    file_path: Path,
    duration_sec: Optional[float],
    ffmpeg_bin: Optional[str] = None,
) -> Optional[List[Dict[str, Any]]]:
    """
    Videonun 3 ayri zaman noktasindan kare cikarip her biri icin dHash + 32x32 RGB imzasi uretir:
      - duration >= 1.5 sn -> %20, %50, %80
      - duration < 1.5 sn  -> %25, %50, %75
    3 karenin tamami basariyla cikarilamazsa None doner.
    """
    from PIL import Image

    ffmpeg = ffmpeg_bin or shutil.which("ffmpeg") or "ffmpeg"
    dur = float(duration_sec) if (duration_sec is not None and duration_sec > 0.1) else 0.0
    if dur <= 0.0:
        return None

    fractions = (0.25, 0.50, 0.75) if dur < 1.5 else (0.20, 0.50, 0.80)
    scale_filter = "scale='min(160,iw)':-2:flags=lanczos"

    def _extract_frame_png(seek_ts: float) -> bytes:
        cmd = [ffmpeg, "-hide_banner", "-loglevel", "error"]
        if seek_ts > 0.0:
            cmd.extend(["-ss", f"{seek_ts:.3f}"])
        cmd.extend([
            "-i", str(file_path),
            "-vf", scale_filter,
            "-frames:v", "1",
            "-f", "image2pipe",
            "-vcodec", "png",
            "pipe:1",
        ])
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=30,
        )
        if proc.returncode == 0 and proc.stdout:
            return proc.stdout
        return b""

    sigs: List[Dict[str, Any]] = []
    for frac in fractions:
        ts = max(0.0, min(max(0.0, dur - 0.05), round(dur * frac, 3)))
        raw_png = _extract_frame_png(ts)
        if not raw_png and ts > 0.0:
            # Bazi kisa/hasarli GOP videolarinda yavas seek (-ss -i sonrasi) yedegi
            cmd_slow = [
                ffmpeg, "-hide_banner", "-loglevel", "error",
                "-i", str(file_path),
                "-ss", f"{ts:.3f}",
                "-vf", scale_filter,
                "-frames:v", "1",
                "-f", "image2pipe",
                "-vcodec", "png",
                "pipe:1",
            ]
            proc = subprocess.run(cmd_slow, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
            if proc.returncode == 0 and proc.stdout:
                raw_png = proc.stdout
        if not raw_png:
            return None
        try:
            with Image.open(io.BytesIO(raw_png)) as img:
                sigs.append(compute_pil_visual_signature(img))
        except Exception:
            return None

    return sigs if len(sigs) == 3 else None


def extract_video_mid_frame_dhash(
    file_path: Path,
    duration_sec: Optional[float],
    ffmpeg_bin: Optional[str] = None,
) -> Optional[int]:
    """
    Geriye uyumlu sarmalayici: videonun %50 orta karesinin 64-bit dHash degerini doner.
    """
    sigs = extract_video_multi_frame_signatures(file_path, duration_sec, ffmpeg_bin=ffmpeg_bin)
    if sigs and len(sigs) >= 2:
        return int(sigs[1]["dhash"])
    return None


def generate_duplicate_thumbnail_jpeg(
    file_path: Path,
    media_kind: str,
    duration_sec: Optional[float] = None,
    max_width: int = 240,
    max_height: int = 160,
    ffmpeg_bin: Optional[str] = None,
) -> bytes:
    """
    Duplikasyon sonuclari onizlemesi icin hafif JPEG thumbnail uretir (Windows dosya kilidi birakmaz).
    """
    from PIL import Image, ImageOps

    fp = Path(file_path)
    if media_kind == "image":
        resampling = getattr(Image, "Resampling", Image)
        lanczos = getattr(resampling, "LANCZOS", getattr(Image, "BICUBIC", 3))
        with Image.open(fp) as raw_img:
            try:
                img = ImageOps.exif_transpose(raw_img)
            except Exception:
                img = raw_img
            if img.mode not in ("RGB", "L"):
                img = img.convert("RGB")
            elif img.mode == "L":
                img = img.convert("RGB")
            img.thumbnail((max_width, max_height), lanczos)
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=80, optimize=True)
            return buf.getvalue()

    ffmpeg = ffmpeg_bin or shutil.which("ffmpeg") or "ffmpeg"
    dur = float(duration_sec) if (duration_sec is not None and duration_sec > 0.1) else 0.0
    mid_ts = max(0.0, round(dur * 0.50, 3)) if dur > 0.0 else 0.0
    scale_filter = f"scale='min({max_width},iw)':'min({max_height},ih)':force_original_aspect_ratio=decrease"

    def _run_thumb(seek_ts: Optional[float]) -> bytes:
        cmd = [ffmpeg, "-hide_banner", "-loglevel", "error"]
        if seek_ts is not None and seek_ts > 0.0:
            cmd.extend(["-ss", f"{seek_ts:.3f}"])
        cmd.extend([
            "-i", str(fp),
            "-vf", scale_filter,
            "-frames:v", "1",
            "-f", "image2pipe",
            "-vcodec", "mjpeg",
            "-q:v", "5",
            "pipe:1",
        ])
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=30,
        )
        if proc.returncode == 0 and proc.stdout:
            return proc.stdout
        return b""

    raw_jpg = _run_thumb(mid_ts if mid_ts > 0.0 else None)
    if not raw_jpg and mid_ts > 0.0:
        raw_jpg = _run_thumb(None)
    if not raw_jpg:
        raise RuntimeError(f"Video onizleme karesi cikarilamadi: {fp.name}")
    return raw_jpg


def _duplicate_winner_sort_key(rec: Dict[str, Any]) -> Tuple[int, int, int, int, int, str]:
    """
    Akilli 'En Iyiyi Tut' (Keep Winner) siralama anahtari (kucuk deger = daha yuksek oncelik):
    1) qualityVerdict: KEEP > REVIEW > (belirsiz/indekssiz) > REJECT
    2) En yuksek cozunurluk (width * height)
    3) Daha buyuk dosya boyutu (sizeBytes)
    4) Daha zengin etiket sayisi (tagsTr + tagsEn)
    5) Katalogda indeksli olma durumu
    6) Deterministik yol siralamasi
    """
    verdict = str(rec.get("qualityVerdict") or "").strip().lower()
    v_rank = _QUALITY_VERDICT_RANK.get(verdict, 1)
    width = max(0, int(rec.get("width") or 0))
    height = max(0, int(rec.get("height") or 0))
    resolution = width * height
    size_bytes = max(0, int(rec.get("sizeBytes") or 0))
    tag_count = max(0, int(rec.get("tagCount") or 0))
    is_indexed = 1 if rec.get("isIndexed") else 0
    path_key = str(rec.get("path") or "").lower()
    return (-v_rank, -resolution, -size_bytes, -tag_count, -is_indexed, path_key)


def _describe_winner_reason(winner: Dict[str, Any], others: List[Dict[str, Any]]) -> str:
    if not others:
        return "Ana dosya"
    w_v = str(winner.get("qualityVerdict") or "").strip().lower()
    w_rank = _QUALITY_VERDICT_RANK.get(w_v, 1)
    if any(_QUALITY_VERDICT_RANK.get(str(o.get("qualityVerdict") or "").strip().lower(), 1) < w_rank for o in others):
        if w_v:
            return f"Kalite onceligi ({w_v.upper()})"
    w_res = int(winner.get("resolution") or 0)
    if w_res > 0 and any(int(o.get("resolution") or 0) < w_res for o in others):
        return f"En yuksek cozunurluk ({winner.get('width', 0)}x{winner.get('height', 0)})"
    w_sz = int(winner.get("sizeBytes") or 0)
    if any(int(o.get("sizeBytes") or 0) < w_sz for o in others):
        return "Daha buyuk dosya boyutu"
    w_tags = int(winner.get("tagCount") or 0)
    if any(int(o.get("tagCount") or 0) < w_tags for o in others):
        return f"Daha zengin etiket ({w_tags})"
    if winner.get("isIndexed") and any(not o.get("isIndexed") for o in others):
        return "Katalogda kayitli ana kopya"
    return "Secilen ana dosya"


def _dhash_band_specs(threshold: int) -> List[Tuple[int, int]]:
    """
    Guvercin yuvasi ilkesi (Pigeonhole Principle):
    64-bit dHash'i (threshold + 1) ayrik banda boler.
    Hamming mesafesi <= threshold olan iki hash EN AZ BIR bandda birebir eslesir.
    """
    num_bands = max(1, min(8, int(threshold) + 1))
    base_width = 64 // num_bands
    extra = 64 % num_bands
    specs: List[Tuple[int, int]] = []
    shift = 0
    for i in range(num_bands):
        width = base_width + (1 if i < extra else 0)
        mask = (1 << width) - 1
        specs.append((shift, mask))
        shift += width
    return specs


def find_duplicates(
    target_dirs: Optional[Sequence[Union[str, Path]]] = None,
    library_path: Path = DEFAULT_LIBRARY_PATH,
    image_hamming_threshold: int = DEFAULT_IMAGE_DHASH_THRESHOLD,
    video_hamming_threshold: int = DEFAULT_VIDEO_DHASH_THRESHOLD,
    video_duration_tolerance_sec: float = DEFAULT_VIDEO_DURATION_TOLERANCE_SEC,
    progress_cb: Optional[Callable[[Dict[str, Any]], None]] = None,
) -> Dict[str, Any]:
    """
    3 Katmanli Sifir-False-Positive 0-AI Duplikasyon Tarama Motoru:
      - Katman 1 (exact): SHA-256 birebir ayni bayt kopyalari (resim + video)
      - Katman 2 (visual_image): Dusuk-entropi korumasi + En-boy orani (<=0.04) + dHash (<=3)
                                 + 32x32 RGB piksel korelasyonu (cos>=0.97, MAD<=10/255)
      - Katman 3 (visual_video): Yakin sureli (+-0.35 sn) videolarin 3 ayri karesi (%20/%50/%80 veya
                                 <1.5 sn icin %25/%50/%75) — 3/3 karenin tamaminda dusuk-entropi degil,
                                 dHash<=3, cos>=0.96 ve MAD<=12/255!
    Her grupta Keep Winner kuraliyla (KEEP > REVIEW > REJECT, cozunurluk, boyut, etiket) 1 ana dosya secer.
    """
    t0 = time.monotonic()

    def _emit(stage: str, message: str, done: int = 0, total: int = 0) -> None:
        if progress_cb is not None:
            pct = round((done / float(total)) * 100.0, 1) if total > 0 else 0.0
            try:
                progress_cb({
                    "stage": stage,
                    "message": message,
                    "done": done,
                    "total": total,
                    "percent": pct,
                })
            except Exception:
                pass

    lib_path = Path(library_path)
    library = load_library(lib_path) if lib_path.is_file() else {"items": []}
    lib_items: List[Dict[str, Any]] = [it for it in library.get("items", []) if isinstance(it, dict)]

    # Katalog indeksini dosya yoluna gore haritala (verdict, etiketler, cozunurluk/sure onbellegi icin)
    lib_by_path: Dict[str, Dict[str, Any]] = {}
    for it in lib_items:
        p_str = str(it.get("path") or it.get("filePath") or "").strip()
        if not p_str:
            continue
        try:
            key = str(Path(p_str).resolve()).lower()
        except OSError:
            key = p_str.lower()
        lib_by_path[key] = it

    # Taranacak kaynak klasorleri belirle
    scan_roots: List[Path] = []
    if target_dirs:
        for td in target_dirs:
            raw = str(td or "").strip()
            if not raw:
                continue
            p = Path(raw).resolve()
            if p.exists():
                scan_roots.append(p)
    else:
        folders_summary = summarize_library_folders(lib_items)
        for af in folders_summary.get("activeFolders", []):
            af_path = Path(str(af.get("path") or "")).resolve()
            if af_path.is_dir():
                scan_roots.append(af_path)

    _emit("discover", "Medya dosyalari taranıyor...", 0, 0)
    discovered: List[Tuple[Path, str]] = []
    seen_paths: set[str] = set()

    if scan_roots:
        for fp, kind in scan_media_files(scan_roots, media_filter="all"):
            key = str(fp.resolve()).lower()
            if key not in seen_paths:
                seen_paths.add(key)
                discovered.append((fp.resolve(), kind))
    elif not target_dirs:
        # Katalogdaki mevcut dosyalari yedek kaynak olarak tara
        for it in lib_items:
            p_str = str(it.get("path") or it.get("filePath") or "").strip()
            if not p_str:
                continue
            fp = Path(p_str)
            if not fp.is_file():
                continue
            if any(part in QUARANTINE_DIR_NAMES for part in fp.parts):
                continue
            ext = fp.suffix.lower()
            if ext not in ALL_MEDIA_EXTS:
                continue
            kind = "image" if ext in IMAGE_EXTS else "video"
            key = str(fp.resolve()).lower()
            if key not in seen_paths:
                seen_paths.add(key)
                discovered.append((fp.resolve(), kind))

    total_files = len(discovered)
    inferred_root = str(scan_roots[0]) if scan_roots else ""
    if not inferred_root and discovered:
        inferred_root = _extract_archive_root(str(discovered[0][0]))

    if total_files == 0:
        return {
            "ok": True,
            "scannedCount": 0,
            "imageCount": 0,
            "videoCount": 0,
            "groupCount": 0,
            "exactGroupCount": 0,
            "visualImageGroupCount": 0,
            "visualVideoGroupCount": 0,
            "duplicateFileCount": 0,
            "reclaimableBytes": 0,
            "elapsedSec": round(time.monotonic() - t0, 2),
            "scannedFolders": [str(p) for p in scan_roots],
            "inferredArchiveRoot": inferred_root,
            "thresholds": {
                "imageHamming": int(image_hamming_threshold),
                "videoHamming": int(video_hamming_threshold),
                "videoDurationToleranceSec": float(video_duration_tolerance_sec),
            },
            "groups": [],
        }

    ffmpeg_bin = shutil.which("ffmpeg")
    ffprobe_bin = shutil.which("ffprobe")

    # Katman 1 + Katman 2 on hazirlik: SHA-256, boyut, cozunurluk/sure ve resim dHash
    records: List[Dict[str, Any]] = []
    image_count = 0
    video_count = 0

    for idx, (fp, kind) in enumerate(discovered, start=1):
        if idx == 1 or idx % 25 == 0 or idx == total_files:
            _emit(
                "hash",
                f"Katman 1 & 2 (SHA-256 + Resim dHash): {idx}/{total_files} · {fp.name}",
                idx,
                total_files,
            )
        try:
            size_bytes = fp.stat().st_size
        except OSError:
            continue
        try:
            sha256_hex = compute_sha256(fp)
        except OSError:
            continue

        path_str = str(fp)
        cat_item = lib_by_path.get(path_str.lower())
        is_indexed = cat_item is not None

        width = 0
        height = 0
        duration_sec: Optional[float] = None
        dhash_int: Optional[int] = None
        visual_sig: Optional[Dict[str, Any]] = None

        if kind == "image":
            image_count += 1
            width, height, visual_sig = compute_image_info_and_signature(fp)
            if visual_sig is not None:
                dhash_int = int(visual_sig["dhash"])
            if (width <= 0 or height <= 0) and cat_item is not None:
                width = int(cat_item.get("width") or 0)
                height = int(cat_item.get("height") or 0)
        else:
            video_count += 1
            reused_probe = False
            if (
                cat_item is not None
                and str(cat_item.get("sha256") or "") == sha256_hex
                and int(cat_item.get("width") or 0) > 0
                and int(cat_item.get("height") or 0) > 0
                and cat_item.get("durationSec") is not None
            ):
                width = int(cat_item.get("width") or 0)
                height = int(cat_item.get("height") or 0)
                try:
                    duration_sec = float(cat_item["durationSec"])
                    reused_probe = True
                except (TypeError, ValueError):
                    reused_probe = False
            if not reused_probe and ffprobe_bin:
                meta = probe_media_metadata(fp, "video", ffprobe_bin=ffprobe_bin)
                width = int(meta.get("width") or 0)
                height = int(meta.get("height") or 0)
                duration_sec = meta.get("durationSec")

        tags_tr = cat_item.get("tagsTr") if isinstance(cat_item, dict) and isinstance(cat_item.get("tagsTr"), list) else []
        tags_en = cat_item.get("tagsEn") if isinstance(cat_item, dict) and isinstance(cat_item.get("tagsEn"), list) else []
        verdict = str(cat_item.get("qualityVerdict") or "").strip().lower() if isinstance(cat_item, dict) else ""
        q_score = cat_item.get("qualityScore") if isinstance(cat_item, dict) else None

        records.append({
            "path": path_str,
            "filename": fp.name,
            "folder": str(fp.parent),
            "mediaKind": kind,
            "sizeBytes": int(size_bytes),
            "width": int(width),
            "height": int(height),
            "resolution": int(width) * int(height),
            "aspectRatio": (float(width) / float(height)) if (width > 0 and height > 0) else None,
            "durationSec": round(float(duration_sec), 2) if duration_sec is not None else None,
            "sha256": sha256_hex,
            "dhash": dhash_int,
            "dhashHex": f"{dhash_int:016x}" if dhash_int is not None else "",
            "_visualSig": visual_sig,
            "_videoFrameSigs": None,
            "id": str(cat_item.get("id") or "") if isinstance(cat_item, dict) else "",
            "titleTr": str(cat_item.get("titleTr") or "") if isinstance(cat_item, dict) else "",
            "category": str(cat_item.get("category") or "") if isinstance(cat_item, dict) else "",
            "qualityVerdict": verdict,
            "qualityScore": q_score,
            "tagCount": len(tags_tr) + len(tags_en),
            "isIndexed": is_indexed,
        })

    n = len(records)
    if n < 2:
        return {
            "ok": True,
            "scannedCount": n,
            "imageCount": image_count,
            "videoCount": video_count,
            "groupCount": 0,
            "exactGroupCount": 0,
            "visualImageGroupCount": 0,
            "visualVideoGroupCount": 0,
            "duplicateFileCount": 0,
            "reclaimableBytes": 0,
            "elapsedSec": round(time.monotonic() - t0, 2),
            "scannedFolders": [str(p) for p in scan_roots],
            "inferredArchiveRoot": inferred_root,
            "thresholds": {
                "imageHamming": int(image_hamming_threshold),
                "videoHamming": int(video_hamming_threshold),
                "videoDurationToleranceSec": float(video_duration_tolerance_sec),
            },
            "groups": [],
        }

    # Disjoint Set Union (Union-Find) — her dosya yalnizca tek bir grupta yer alir
    parent_uf = list(range(n))

    def uf_find(x: int) -> int:
        while parent_uf[x] != x:
            parent_uf[x] = parent_uf[parent_uf[x]]
            x = parent_uf[x]
        return x

    def uf_union(a: int, b: int) -> None:
        ra, rb = uf_find(a), uf_find(b)
        if ra != rb:
            parent_uf[rb] = ra

    evidence_logs: List[str] = []
    skipped_low_entropy_images = 0
    skipped_low_entropy_videos = 0

    def _log_dup_evidence(line: str) -> None:
        evidence_logs.append(line)
        print(line, flush=True)

    # --- KATMAN 1: KESIN KOPYA (SHA-256) ---
    sha_buckets: Dict[str, List[int]] = {}
    for i, rec in enumerate(records):
        sha_buckets.setdefault(rec["sha256"], []).append(i)

    # Her benzersiz SHA-256 icin tek temsilci sec (Katman 2 ve 3'te tekrar isi onler)
    exact_reps: List[int] = []
    for sha_hex, idxs in sha_buckets.items():
        rep = idxs[0]
        rec_a = records[rep]
        for other in idxs[1:]:
            uf_union(rep, other)
            rec_b = records[other]
            dur_str = "0.00s" if rec_a["mediaKind"] == "video" else "n/a"
            _log_dup_evidence(
                f"[DUP-KATMAN1] {rec_a['filename']} == {rec_b['filename']} "
                f"(dHash=0, mad=0.0000, cos=1.0000, sureFarki={dur_str}, sha256={sha_hex[:12]})"
            )
        exact_reps.append(rep)

    # --- KATMAN 2: GORSEL IKIZ (RESIMLER · En-boy <=0.04 + dHash <=3 + 32x32 RGB cos>=0.97 & MAD<=10/255) ---
    img_reps: List[int] = []
    for i in exact_reps:
        if records[i]["mediaKind"] != "image":
            continue
        sig = records[i].get("_visualSig")
        if sig is None:
            continue
        if sig.get("isLowEntropy"):
            skipped_low_entropy_images += 1
            continue
        img_reps.append(i)

    _emit(
        "visual_image",
        f"Katman 2: {len(img_reps)} benzersiz resim dHash + 32x32 RGB korelasyonu ile karsilastiriliyor...",
        0,
        len(img_reps),
    )

    if len(img_reps) >= 2:
        img_thresh = max(0, int(image_hamming_threshold))
        band_specs = _dhash_band_specs(img_thresh)
        buckets: List[Dict[int, List[int]]] = [{} for _ in band_specs]

        for pos, rep_idx in enumerate(img_reps):
            rec_a = records[rep_idx]
            sig_a = rec_a["_visualSig"]
            h_val = int(sig_a["dhash"])
            ar_a = rec_a.get("aspectRatio")
            checked: set[int] = set()
            for b_i, (shift, mask) in enumerate(band_specs):
                key = (h_val >> shift) & mask
                cand_list = buckets[b_i].get(key)
                if cand_list:
                    for other_idx in cand_list:
                        if other_idx in checked:
                            continue
                        checked.add(other_idx)
                        rec_b = records[other_idx]
                        sig_b = rec_b["_visualSig"]

                        # 1) Ayni en-boy orani kontrolu (<= 0.04)
                        ar_b = rec_b.get("aspectRatio")
                        ar_diff = abs(float(ar_a) - float(ar_b)) if (ar_a is not None and ar_b is not None) else 0.0
                        if ar_a is not None and ar_b is not None and ar_diff > DEFAULT_IMAGE_ASPECT_TOLERANCE:
                            continue

                        # 2) Hizli dHash on filtresi (<= img_thresh, varsayilan 3)
                        h_dist = _hamming_distance_64(h_val, int(sig_b["dhash"]))
                        if h_dist > img_thresh:
                            continue

                        # 3) 32x32 RGB piksel korelasyonu + Pearson r + MAD dogrulamasi
                        _, cos_sim, pearson_r, mad_norm = compare_visual_signatures(sig_a, sig_b)
                        min_cos = 0.98 if h_dist >= 3 else DEFAULT_IMAGE_MIN_COSINE
                        min_pearson = 0.94 if h_dist >= 3 else 0.90
                        max_mad = (8.0 / 255.0) if h_dist >= 3 else DEFAULT_IMAGE_MAX_MAD
                        if cos_sim < min_cos or pearson_r < min_pearson or mad_norm > max_mad:
                            continue

                        uf_union(rep_idx, other_idx)
                        _log_dup_evidence(
                            f"[DUP-KATMAN2] {rec_a['filename']} == {rec_b['filename']} "
                            f"(dHash={h_dist}, mad={mad_norm:.4f} [{mad_norm * 255.0:.1f}/255], "
                            f"cos={cos_sim:.4f}, pearson={pearson_r:.4f}, arFarki={ar_diff:.4f}, sureFarki=n/a)"
                        )
                buckets[b_i].setdefault(key, []).append(rep_idx)
            if pos + 1 == len(img_reps) or (pos + 1) % 250 == 0:
                _emit("visual_image", f"Katman 2: {pos + 1}/{len(img_reps)} resim karsilastirildi", pos + 1, len(img_reps))

    # --- KATMAN 3: VIDEO IKIZ (SURE +-0.35 sn + 3 KARE %20/%50/%80 dHash<=3 + RGB cos>=0.96 & MAD<=12/255) ---
    vid_reps = [
        i for i in exact_reps
        if records[i]["mediaKind"] == "video" and records[i]["durationSec"] is not None and float(records[i]["durationSec"]) > 0
    ]
    vid_reps.sort(key=lambda i: float(records[i]["durationSec"]))

    # Yalnizca baska bir videoya +-tolerance sn yakinliginda olan videolardan 3 kare cikar
    vid_tol = max(0.0, float(video_duration_tolerance_sec))
    vid_thresh = max(0, int(video_hamming_threshold))
    candidate_vid_indices: set[int] = set()
    for pos in range(len(vid_reps)):
        idx_i = vid_reps[pos]
        d_i = float(records[idx_i]["durationSec"])
        ar_i = records[idx_i].get("aspectRatio")
        j = pos + 1
        while j < len(vid_reps) and (float(records[vid_reps[j]]["durationSec"]) - d_i) <= vid_tol:
            idx_j = vid_reps[j]
            ar_j = records[idx_j].get("aspectRatio")
            if ar_i is not None and ar_j is not None and abs(float(ar_i) - float(ar_j)) > DEFAULT_VIDEO_ASPECT_TOLERANCE:
                j += 1
                continue
            candidate_vid_indices.add(idx_i)
            candidate_vid_indices.add(idx_j)
            j += 1

    ordered_vid_cands = [i for i in vid_reps if i in candidate_vid_indices]
    if ordered_vid_cands and ffmpeg_bin:
        total_vc = len(ordered_vid_cands)
        for v_pos, rep_idx in enumerate(ordered_vid_cands, start=1):
            rec = records[rep_idx]
            _emit(
                "visual_video",
                f"Katman 3 (Video 3-kare imza %20/%50/%80): {v_pos}/{total_vc} · {rec['filename']}",
                v_pos,
                total_vc,
            )
            frame_sigs = extract_video_multi_frame_signatures(
                Path(rec["path"]),
                rec["durationSec"],
                ffmpeg_bin=ffmpeg_bin,
            )
            if frame_sigs is not None and len(frame_sigs) == 3:
                has_low_entropy_frame = any(bool(fs.get("isLowEntropy")) for fs in frame_sigs)
                if has_low_entropy_frame:
                    skipped_low_entropy_videos += 1
                mid_h = int(frame_sigs[1]["dhash"])
                for m_idx in sha_buckets.get(rec["sha256"], [rep_idx]):
                    records[m_idx]["dhash"] = mid_h
                    records[m_idx]["dhashHex"] = f"{mid_h:016x}"
                    records[m_idx]["_videoFrameSigs"] = frame_sigs

        # Sliding window ile sure +-0.35 sn icindeki videolari 3/3 kareyle karsilastir
        for pos in range(len(ordered_vid_cands)):
            idx_a = ordered_vid_cands[pos]
            rec_a = records[idx_a]
            sigs_a = rec_a.get("_videoFrameSigs")
            if not sigs_a or len(sigs_a) != 3:
                continue
            if any(bool(fs.get("isLowEntropy")) for fs in sigs_a):
                continue
            d_a = float(rec_a["durationSec"])
            ar_a = rec_a.get("aspectRatio")
            j = pos + 1
            while j < len(ordered_vid_cands):
                idx_b = ordered_vid_cands[j]
                rec_b = records[idx_b]
                dur_diff = abs(float(rec_b["durationSec"]) - d_a)
                if dur_diff > vid_tol:
                    break
                j += 1

                sigs_b = rec_b.get("_videoFrameSigs")
                if not sigs_b or len(sigs_b) != 3:
                    continue
                if any(bool(fs.get("isLowEntropy")) for fs in sigs_b):
                    continue

                ar_b = rec_b.get("aspectRatio")
                if ar_a is not None and ar_b is not None and abs(float(ar_a) - float(ar_b)) > DEFAULT_VIDEO_ASPECT_TOLERANCE:
                    continue

                # 3/3 karenin TAMAMI gecmek zorunda
                frame_dhashes: List[int] = []
                frame_cosines: List[float] = []
                frame_pearsons: List[float] = []
                frame_mads: List[float] = []
                all_frames_match = True
                for k in range(3):
                    h_k, cos_k, pr_k, mad_k = compare_visual_signatures(sigs_a[k], sigs_b[k])
                    if (
                        h_k > vid_thresh
                        or cos_k < DEFAULT_VIDEO_MIN_COSINE
                        or pr_k < 0.88
                        or mad_k > DEFAULT_VIDEO_MAX_MAD
                    ):
                        all_frames_match = False
                        break
                    frame_dhashes.append(h_k)
                    frame_cosines.append(cos_k)
                    frame_pearsons.append(pr_k)
                    frame_mads.append(mad_k)

                if all_frames_match:
                    uf_union(idx_a, idx_b)
                    max_mad = max(frame_mads)
                    min_cos = min(frame_cosines)
                    min_pr = min(frame_pearsons)
                    _log_dup_evidence(
                        f"[DUP-KATMAN3] {rec_a['filename']} == {rec_b['filename']} "
                        f"(dHash={frame_dhashes}, mad={max_mad:.4f} [{max_mad * 255.0:.1f}/255], "
                        f"cos={min_cos:.4f}, pearson={min_pr:.4f}, sureFarki={dur_diff:.2f}s)"
                    )

    if skipped_low_entropy_images > 0 or skipped_low_entropy_videos > 0:
        print(
            f"[DUP-KORUMA] Dusuk entropili / karanlik kare korumasi: "
            f"{skipped_low_entropy_images} resim, {skipped_low_entropy_videos} video yalnizca SHA-256 ile denetlendi.",
            flush=True,
        )

    # Bilesenleri gruplara cevir
    components: Dict[int, List[int]] = {}
    for i in range(n):
        root = uf_find(i)
        components.setdefault(root, []).append(i)

    groups: List[Dict[str, Any]] = []
    exact_group_count = 0
    visual_image_group_count = 0
    visual_video_group_count = 0
    duplicate_file_count = 0
    total_reclaimable_bytes = 0

    for member_indices in components.values():
        if len(member_indices) < 2:
            continue
        members = [records[i] for i in member_indices]
        unique_shas = {m["sha256"] for m in members}
        media_kind = members[0]["mediaKind"]

        if len(unique_shas) == 1:
            match_type = "exact"
            exact_group_count += 1
        elif media_kind == "image":
            match_type = "visual_image"
            visual_image_group_count += 1
        else:
            match_type = "visual_video"
            visual_video_group_count += 1

        members.sort(key=_duplicate_winner_sort_key)
        winner = members[0]
        others = members[1:]
        winner_reason = _describe_winner_reason(winner, others)
        winner_dhash = winner.get("dhash")
        winner_sha = winner.get("sha256")

        group_items: List[Dict[str, Any]] = []
        max_hamming = 0
        group_reclaimable = 0

        for m_i, m in enumerate(members):
            is_winner = (m_i == 0)
            if m["sha256"] == winner_sha:
                h_dist = 0
            elif winner_dhash is not None and m.get("dhash") is not None:
                h_dist = _hamming_distance_64(int(winner_dhash), int(m["dhash"]))
            else:
                h_dist = 0
            if h_dist > max_hamming:
                max_hamming = h_dist
            if not is_winner:
                group_reclaimable += int(m["sizeBytes"])

            group_items.append({
                "path": m["path"],
                "filename": m["filename"],
                "folder": m["folder"],
                "mediaKind": m["mediaKind"],
                "sizeBytes": m["sizeBytes"],
                "width": m["width"],
                "height": m["height"],
                "resolution": m["resolution"],
                "durationSec": m["durationSec"],
                "sha256": m["sha256"],
                "dhashHex": m["dhashHex"],
                "hammingDistance": h_dist,
                "id": m["id"],
                "titleTr": m["titleTr"],
                "category": m["category"],
                "qualityVerdict": m["qualityVerdict"],
                "qualityScore": m["qualityScore"],
                "tagCount": m["tagCount"],
                "isIndexed": m["isIndexed"],
                "isWinner": is_winner,
                "recommendedAction": "keep" if is_winner else "quarantine",
                "winnerReason": winner_reason if is_winner else "",
            })

        duplicate_file_count += len(others)
        total_reclaimable_bytes += group_reclaimable

        groups.append({
            "matchType": match_type,
            "matchTypeLabelTr": _MATCH_TYPE_LABELS_TR.get(match_type, match_type),
            "mediaKind": media_kind,
            "fileCount": len(group_items),
            "candidateCount": len(others),
            "reclaimableBytes": group_reclaimable,
            "maxHammingDistance": max_hamming,
            "winnerPath": winner["path"],
            "winnerReason": winner_reason,
            "items": group_items,
        })

    # Gruplari sirala: exact -> visual_image -> visual_video, kendi icinde kazanilan alan buyukten kucuge
    type_order = {"exact": 0, "visual_image": 1, "visual_video": 2}
    groups.sort(key=lambda g: (type_order.get(g["matchType"], 9), -int(g["reclaimableBytes"]), g["winnerPath"].lower()))
    for idx, grp in enumerate(groups, start=1):
        grp["groupId"] = f"dup_{idx:03d}"

    _emit("done", f"Tarama tamamlandi: {len(groups)} kopya grubu ({duplicate_file_count} fazlalik dosya).", total_files, total_files)

    return {
        "ok": True,
        "scannedCount": n,
        "imageCount": image_count,
        "videoCount": video_count,
        "groupCount": len(groups),
        "exactGroupCount": exact_group_count,
        "visualImageGroupCount": visual_image_group_count,
        "visualVideoGroupCount": visual_video_group_count,
        "duplicateFileCount": duplicate_file_count,
        "reclaimableBytes": total_reclaimable_bytes,
        "elapsedSec": round(time.monotonic() - t0, 2),
        "scannedFolders": [str(p) for p in scan_roots],
        "inferredArchiveRoot": inferred_root,
        "thresholds": {
            "imageHamming": int(image_hamming_threshold),
            "imageAspectTolerance": DEFAULT_IMAGE_ASPECT_TOLERANCE,
            "imageMinCosine": DEFAULT_IMAGE_MIN_COSINE,
            "imageMaxMad": round(DEFAULT_IMAGE_MAX_MAD, 4),
            "videoHamming": int(video_hamming_threshold),
            "videoDurationToleranceSec": float(video_duration_tolerance_sec),
            "videoMinCosine": DEFAULT_VIDEO_MIN_COSINE,
            "videoMaxMad": round(DEFAULT_VIDEO_MAX_MAD, 4),
            "videoFrames": 3,
        },
        "skippedLowEntropy": {
            "images": skipped_low_entropy_images,
            "videos": skipped_low_entropy_videos,
        },
        "evidenceLogs": evidence_logs,
        "groups": groups,
    }


def _resolve_unique_quarantine_file(quarantine_dir: Path, source_path: Path) -> Path:
    """
    _quarantine_duplicates/ icinde orijinal dosya adini koruyarak cakismasiz hedef yol uretir.
    """
    q_dir = Path(quarantine_dir)
    q_dir.mkdir(parents=True, exist_ok=True)
    stem = source_path.stem or "kopya"
    ext = source_path.suffix.lower()
    src_resolved = source_path.resolve()

    candidate = q_dir / f"{stem}{ext}"
    if not candidate.exists() or candidate.resolve() == src_resolved:
        return candidate

    for n in range(2, 100000):
        candidate = q_dir / f"{stem}_{n:02d}{ext}"
        if not candidate.exists() or candidate.resolve() == src_resolved:
            return candidate
    raise RuntimeError(f"Karantina hedef dosya adi cakismasi cozulemedi: {q_dir / source_path.name}")


def quarantine_duplicates(
    file_paths: Sequence[Union[str, Path]],
    archive_root: Optional[Union[str, Path]] = None,
    library_path: Path = DEFAULT_LIBRARY_PATH,
    undo_log_path: Path = DEFAULT_UNDO_LOG_PATH,
) -> Dict[str, Any]:
    """
    Onaylanan kopya/ikiz dosyalari ASLA kalici silmeden arsiv kokundeki _quarantine_duplicates/
    klasorune cakismasiz tasir, her tasimayi undo_log.json'a kaydeder ve tasinan kopyalari
    local_library.json'dan atomik olarak cikarir.
    """
    lib_path = Path(library_path)
    undo_path = Path(undo_log_path)

    # Girdi yollarini tekillestir
    unique_paths: List[Path] = []
    seen_in: set[str] = set()
    for raw in file_paths or []:
        s = str(raw or "").strip()
        if not s:
            continue
        p = Path(s)
        try:
            key = str(p.resolve()).lower()
        except OSError:
            key = s.lower()
        if key not in seen_in:
            seen_in.add(key)
            unique_paths.append(p)

    explicit_root = Path(archive_root).resolve() if (archive_root and str(archive_root).strip()) else None

    lib_exists = lib_path.is_file()
    library = load_library(lib_path) if lib_exists else {"schemaVersion": "1.0", "updatedAt": utc_now_iso(), "items": []}
    items: List[Dict[str, Any]] = library["items"]

    # Katalog indeksini normalize yola gore haritala
    item_idx_by_path: Dict[str, List[int]] = {}
    for idx, it in enumerate(items):
        if not isinstance(it, dict):
            continue
        p_str = str(it.get("path") or it.get("filePath") or "").strip()
        if not p_str:
            continue
        try:
            k = str(Path(p_str).resolve()).lower()
        except OSError:
            k = p_str.lower()
        item_idx_by_path.setdefault(k, []).append(idx)

    undo_entries = load_undo_log(undo_path)
    moved_records: List[Dict[str, Any]] = []
    errors: List[Dict[str, str]] = []
    indices_to_remove: set[int] = set()
    freed_bytes = 0
    skipped_missing = 0
    skipped_already = 0
    quarantine_dirs_used: List[str] = []

    for curr_path in unique_paths:
        if not curr_path.is_file():
            skipped_missing += 1
            continue

        old_resolved = curr_path.resolve()
        if DUPLICATE_QUARANTINE_DIR_NAME in old_resolved.parts:
            skipped_already += 1
            continue

        if explicit_root is not None:
            dest_root = explicit_root
        else:
            inferred = _extract_archive_root(str(old_resolved))
            dest_root = Path(inferred).resolve() if inferred else old_resolved.parent

        q_dir = dest_root / DUPLICATE_QUARANTINE_DIR_NAME
        target = _resolve_unique_quarantine_file(q_dir, old_resolved)

        try:
            file_sz = old_resolved.stat().st_size
        except OSError:
            file_sz = 0

        try:
            retry_win_file_op(
                lambda s=str(old_resolved), t=str(target): shutil.move(s, t),
                max_retries=6,
                delay_sec=0.15,
            )
        except Exception as exc:
            errors.append({"path": str(old_resolved), "error": str(exc)})
            continue

        new_resolved = target.resolve()
        _cleanup_empty_archive_dirs(old_resolved)

        old_key = str(old_resolved).lower()
        matched_indices = item_idx_by_path.get(old_key, [])
        removed_item: Optional[Dict[str, Any]] = None
        removed_item_id = ""
        for m_idx in matched_indices:
            indices_to_remove.add(m_idx)
            if removed_item is None and isinstance(items[m_idx], dict):
                removed_item = dict(items[m_idx])
                removed_item_id = str(removed_item.get("id") or "")

        undo_entry: Dict[str, Any] = {
            "id": removed_item_id,
            "action": "move",
            "reason": "duplicate_quarantine",
            "from": str(old_resolved),
            "to": str(new_resolved),
            "timestamp": utc_now_iso(),
        }
        if removed_item is not None:
            undo_entry["removedItem"] = removed_item
        undo_entries.append(undo_entry)

        freed_bytes += max(0, int(file_sz))
        q_dir_str = str(q_dir)
        if q_dir_str not in quarantine_dirs_used:
            quarantine_dirs_used.append(q_dir_str)
        moved_records.append({
            "from": str(old_resolved),
            "to": str(new_resolved),
            "sizeBytes": int(file_sz),
            "removedItemId": removed_item_id,
        })

    removed_lib_count = 0
    if indices_to_remove:
        library["items"] = [it for i, it in enumerate(items) if i not in indices_to_remove]
        removed_lib_count = len(indices_to_remove)
        save_library(lib_path, library)

    if moved_records:
        save_undo_log(undo_path, undo_entries)

    primary_q_dir = quarantine_dirs_used[0] if quarantine_dirs_used else (
        str(explicit_root / DUPLICATE_QUARANTINE_DIR_NAME) if explicit_root else DUPLICATE_QUARANTINE_DIR_NAME
    )

    return {
        "ok": True,
        "quarantineDir": primary_q_dir,
        "quarantineDirs": quarantine_dirs_used,
        "movedCount": len(moved_records),
        "removedFromLibraryCount": removed_lib_count,
        "freedBytes": freed_bytes,
        "skippedMissing": skipped_missing,
        "skippedAlreadyQuarantined": skipped_already,
        "errors": errors,
        "moved": moved_records,
    }


def build_arg_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        prog="index_library.py",
        description="Belgesel Studyosu v2 — Kisisel Medya Arsivi Tarama, Toplu Vision Analizi ve Guvenli Tasnif Araci",
    )
    ap.add_argument(
        "--source",
        nargs="+",
        action="extend",
        default=[],
        help="Taranacak bir veya birden fazla kaynak klasor (veya dosya) yolu.",
    )
    ap.add_argument(
        "--mode",
        choices=["index", "copy", "move"],
        default="index",
        help="Tasnif modu: index (orijinallere dokunmaz), copy (kopyalar), move (tasir + undo_log.json).",
    )
    ap.add_argument(
        "--dest",
        type=str,
        default=None,
        help="copy veya move modu icin hedef duzenli arsiv klasoru.",
    )
    ap.add_argument(
        "--api-key",
        type=str,
        default=None,
        help="Opsiyonel Gemini API anahtari (yoksa api_keys.txt, env veya belgeselci/.env okunur).",
    )
    ap.add_argument(
        "--model",
        type=str,
        default=PRIMARY_VISION_MODEL,
        help=f"Gemini Vision modeli (varsayilan: {PRIMARY_VISION_MODEL}, yedek: {FALLBACK_VISION_MODEL}).",
    )
    ap.add_argument(
        "--provider",
        choices=list(VISION_PROVIDERS),
        default="gemini",
        help="Vision saglayici: colab (Ollama/Qwen 4), colab_then_gemini veya gemini (varsayilan: gemini).",
    )
    ap.add_argument(
        "--colab-url",
        type=str,
        default=None,
        help="Colab / Ollama Vision sunucu URL (ornek: https://xxxx.trycloudflare.com).",
    )
    ap.add_argument(
        "--colab-model",
        type=str,
        default=DEFAULT_COLAB_VISION_MODEL,
        help=f"Colab / Ollama Vision model adi (varsayilan: {DEFAULT_COLAB_VISION_MODEL}).",
    )
    ap.add_argument(
        "--media-filter",
        choices=list(MEDIA_FILTERS),
        default="all",
        help="Taranacak medya turu: all (Resim+Video), video (Sadece Videolar), image (Sadece Resimler).",
    )
    ap.add_argument(
        "--scan-scope",
        choices=list(SCAN_SCOPES),
        default="new_only",
        help="Tarama modu: new_only (sadece kayitsiz/yeni dosyalar) veya rescan_all (secili turun tamamini yeniden tara).",
    )
    ap.add_argument(
        "--organize-files",
        action="store_true",
        help="Dosyalari AI'in onerdigi temiz ada yeniden adlandirir ve dogru kategori alt klasorune guvenle tasir (cakismada _02, _03).",
    )
    ap.add_argument(
        "--batch-size",
        type=int,
        default=DEFAULT_BATCH_SIZE,
        help=f"Tek Gemini isteginde analiz edilecek dosya sayisi (1-10, varsayilan: {DEFAULT_BATCH_SIZE}).",
    )
    ap.add_argument(
        "--limit",
        type=int,
        default=0,
        help="Bu oturumda islenecek maksimum yeni dosya sayisi (0 = sinirsiz).",
    )
    ap.add_argument(
        "--dry-run",
        action="store_true",
        help="API harcamadan ve dosya tasimadan tarama, duplicate, ffprobe ve onizleme cikarimini test eder.",
    )
    ap.add_argument(
        "--undo",
        action="store_true",
        help="undo_log.json kayitlarina gore tasinan tum dosyalari eski konum ve adlarina geri alir.",
    )
    ap.add_argument(
        "--fix-names",
        action="store_true",
        help="Sifir API maliyetiyle eski/anlamsiz dosya adlarini titleTr basliklarindan duzeltir.",
    )
    ap.add_argument(
        "--audit-quality",
        action="store_true",
        help="2 katmanli kalite denetimi calistirir (Katman 1 teknik + Katman 2 8'li Vision hakemi).",
    )
    ap.add_argument(
        "--move-rejected",
        action="store_true",
        help="Elenen (reject) kopyalanmis/tasinmis dosyalari geri alinabilir sekilde _ELENENLER/ klasorune tasir.",
    )
    ap.add_argument(
        "--find-duplicates",
        action="store_true",
        help="0-AI 3 katmanli (SHA-256 + Resim dHash + Video orta kare dHash) duplikasyon taramasi yapar.",
    )
    ap.add_argument(
        "--quarantine-duplicates",
        action="store_true",
        help="0-AI duplikasyon taramasi yapip bulunan fazlaliklari _quarantine_duplicates/ klasorune guvenle tasir.",
    )
    ap.add_argument(
        "--library",
        type=str,
        default=str(DEFAULT_LIBRARY_PATH),
        help="local_library.json yolu (varsayilan: media-library/local_library.json).",
    )
    ap.add_argument(
        "--undo-log",
        type=str,
        default=str(DEFAULT_UNDO_LOG_PATH),
        help="undo_log.json yolu (varsayilan: media-library/undo_log.json).",
    )
    return ap


def _clean_dragged_path(raw: str) -> str:
    return str(raw or "").strip().strip('"').strip("'").strip()


def run_interactive_menu() -> None:
    print("=" * 74, flush=True)
    print("  Belgesel Studyosu v2 — Kisisel Medya Arsivi Tarama ve Tasnif Asistani", flush=True)
    print("=" * 74, flush=True)
    print("  Ipucu: Gorsel web arayuzu icin 'arsiv_yoneticisi.bat' dosyasini kullanabilirsiniz.", flush=True)
    print("  Istediginiz zaman iptal etmek icin Ctrl+C tuslarina basabilirsiniz.\n", flush=True)
    print("  ANA MENU (1-7):", flush=True)
    print("    [1] Yeni Klasor Tara ve Etiketle (Sadece Indeksle - Orijinale Dokunmaz)", flush=True)
    print("    [2] Yeni Klasor Tara ve Temiz Isimlerle Kopyala (Onerilen - Guvenli Yedek)", flush=True)
    print("    [3] Yeni Klasor Tara ve Temiz Isimlerle Tasi (Geri Alinabilir)", flush=True)
    print("    [4] Eski/Anlamsiz Dosya Isimlerini Basliktan Duzelt (--fix-names)", flush=True)
    print("    [5] 2 Katmanli Kalite Denetimi Yap (--audit-quality)", flush=True)
    print("    [6] Elenenleri _ELENENLER Karantinasina Tasi (--move-rejected)", flush=True)
    print("    [7] Son Tasima / Karantina Islemini Geri Al (--undo)\n", flush=True)

    try:
        def _prompt_model() -> str:
            print("\n  Yapay Zeka Modeli Secimi:", flush=True)
            print("    [1] Gemini 3.1 Flash Lite — En hizli & ucretsiz anahtarlarda kanitlanmis [Varsayilan: Enter]", flush=True)
            print("    [2] Gemini 4 Hydrogen — En akilli (yeni nesil analiz)", flush=True)
            while True:
                mc = input("    Model seciminiz [Enter=1]: ").strip() or "1"
                if mc == "1":
                    return PRIMARY_VISION_MODEL
                if mc == "2":
                    return FALLBACK_VISION_MODEL
                print("    -> Lutfen sadece 1 veya 2 yazip Enter'a basin.", flush=True)

        choice = ""
        pre_dragged_sources: List[Path] = []
        while True:
            raw_choice = input("  Seciminiz (1-7) veya dogrudan klasor surukleyip Enter'a basin [Enter=2]: ").strip()
            if not raw_choice:
                choice = "2"
                break
            low = raw_choice.lower()
            if low in ("1", "2", "3", "4", "5", "6", "7"):
                choice = low
                break
            if low in ("geri", "undo"):
                choice = "7"
                break
            if low in ("duzelt", "fix-names"):
                choice = "4"
                break
            if low in ("kalite", "audit-quality"):
                choice = "5"
                break
            if low in ("karantina", "move-rejected"):
                choice = "6"
                break
            # Kullanici dogrudan klasor suruklediyse kabul et
            cand_parts = [_clean_dragged_path(p) for p in raw_choice.split(";") if _clean_dragged_path(p)]
            if cand_parts and all(Path(p).exists() for p in cand_parts):
                pre_dragged_sources = [Path(p) for p in cand_parts]
                choice = "2"
                break
            print("  -> Lutfen 1 ile 7 arasinda bir secim yapin veya gecerli bir klasor surukleyin.", flush=True)

        if choice == "4":
            run_fix_names(DEFAULT_LIBRARY_PATH, DEFAULT_UNDO_LOG_PATH)
            return
        if choice == "5":
            selected_model = _prompt_model()
            run_audit_quality(DEFAULT_LIBRARY_PATH, model_name=selected_model, batch_size=DEFAULT_BATCH_SIZE)
            return
        if choice == "6":
            run_move_rejected(DEFAULT_LIBRARY_PATH, DEFAULT_UNDO_LOG_PATH)
            return
        if choice == "7":
            run_undo(DEFAULT_UNDO_LOG_PATH, DEFAULT_LIBRARY_PATH)
            return

        mode_map = {
            "1": ("index", "Sadece Tara ve Etiketle (orijinallere dokunulmaz)"),
            "2": ("copy", "Temiz Isimlerle Yeni Klasore Kopyala"),
            "3": ("move", "Temiz Isimlerle Yeni Klasore Tasi (geri alinabilir)"),
        }
        mode, mode_label = mode_map[choice]

        # ADIM 1: KAYNAK KLASOR
        sources: List[Path] = pre_dragged_sources
        while not sources:
            raw_input = input(
                "\n[1/3] Video ve resimlerinizin oldugu KAYNAK klasoru bu pencereye SURUKLEYIP BIRAKIN\n"
                "      ve Enter'a basin: "
            ).strip()
            if not raw_input:
                print("  -> Bos biraktiniz. Lutfen bir klasoru bu pencereye surukleyip birakin.", flush=True)
                continue
            parts = [_clean_dragged_path(p) for p in raw_input.split(";") if _clean_dragged_path(p)]
            valid_paths = [Path(p) for p in parts if Path(p).exists()]
            missing_paths = [p for p in parts if not Path(p).exists()]
            if missing_paths or not valid_paths:
                print(f"  -> Klasor bulunamadi: {', '.join(missing_paths or [raw_input])}", flush=True)
                continue
            sources = valid_paths

        dest: Optional[Path] = None
        if mode in ("copy", "move"):
            while True:
                raw_dest = _clean_dragged_path(
                    input("\n      HEDEF duzenli klasoru surukleyip birakin (veya yeni yol yazin): ")
                )
                if not raw_dest:
                    print("  -> Hedef klasor bos birakilamaz. Lutfen bir klasor yolu girin.", flush=True)
                    continue
                dest = Path(raw_dest)
                break

        # ADIM 2: YAPAY ZEKA MODELI
        print("\n[2/3] Hangi Yapay Zeka modeli kullanilsin?", flush=True)
        selected_model = _prompt_model()

        # ADIM 3: KAC DOSYA TARANSIN?
        limit = 0
        while True:
            raw_limit = input(
                "\n[3/3] Kac yeni dosya analiz edilsin? "
                "(Denemek icin 10 veya 24 yazin; HEPSI icin sadece Enter'a basin): "
            ).strip()
            if raw_limit == "":
                limit = 0
                break
            if raw_limit.isdigit() and int(raw_limit) > 0:
                limit = int(raw_limit)
                break
            print("  -> Lutfen pozitif bir sayi yazin veya hepsi icin bos birakip Enter'a basin.", flush=True)

        # BASLANGIC OZETI
        src_display = ", ".join(str(s) for s in sources)
        dest_suffix = f" -> Hedef: {dest}" if dest else ""
        limit_display = f"Ilk {limit} yeni dosya" if limit > 0 else "Tum yeni dosyalar"
        print("\n" + "-" * 74, flush=True)
        print(f"  Kaynak : {src_display}", flush=True)
        print(f"  Islem  : {mode_label}{dest_suffix}", flush=True)
        print(f"  Ayar   : {selected_model} | {DEFAULT_BATCH_SIZE}'li toplu analiz | {limit_display}", flush=True)
        print("-" * 74, flush=True)
        input("Baslamak icin Enter'a basin (Iptal: Ctrl+C)...")

        process_library(
            sources=sources,
            mode=mode,
            dest=dest,
            library_path=DEFAULT_LIBRARY_PATH,
            undo_log_path=DEFAULT_UNDO_LOG_PATH,
            limit=limit,
            dry_run=False,
            batch_size=DEFAULT_BATCH_SIZE,
            model_name=selected_model,
        )

        print(
            "\nTamamlandi! Sonuclari gormek ve duzenlemek icin 'arsiv_yoneticisi.bat' "
            "dosyasina cift tiklayin (zaten aciksa tarayicida Yenile'ye basin).",
            flush=True,
        )
    except KeyboardInterrupt:
        print("\nIslem iptal edildi. O ana kadar islenen kayitlar guvenle kaydedildi.", flush=True)


def main(argv: Optional[List[str]] = None) -> None:
    raw_argv = sys.argv[1:] if argv is None else argv
    if len(raw_argv) == 0:
        run_interactive_menu()
        return

    parser = build_arg_parser()
    args = parser.parse_args(raw_argv)

    library_path = Path(args.library)
    undo_log_path = Path(args.undo_log)

    if args.undo:
        run_undo(undo_log_path=undo_log_path, library_path=library_path)
        return

    if args.fix_names:
        run_fix_names(library_path=library_path, undo_log_path=undo_log_path)
        return

    if args.audit_quality:
        run_audit_quality(
            library_path=library_path,
            model_name=str(args.model or PRIMARY_VISION_MODEL),
            batch_size=max(1, min(10, int(args.batch_size or DEFAULT_BATCH_SIZE))),
            api_key=args.api_key,
            provider=str(args.provider or "gemini"),
            colab_url=args.colab_url,
            colab_model=str(args.colab_model or DEFAULT_COLAB_VISION_MODEL),
        )
        return

    if args.move_rejected:
        run_move_rejected(library_path=library_path, undo_log_path=undo_log_path)
        return

    if args.find_duplicates or args.quarantine_duplicates:
        target_dirs = [Path(s) for s in args.source] if args.source else None
        report = find_duplicates(
            target_dirs=target_dirs,
            library_path=library_path,
        )
        print("=" * 72, flush=True)
        print("0-AI 3 Katmanli Duplikasyon Tarama Ozeti", flush=True)
        print(
            f"Taranan: {report['scannedCount']} dosya ({report['imageCount']} resim, {report['videoCount']} video) | "
            f"Sure: {report['elapsedSec']} sn",
            flush=True,
        )
        print(
            f"Kopya Grubu: {report['groupCount']} "
            f"(Kesin: {report['exactGroupCount']}, Gorsel Ikiz: {report['visualImageGroupCount']}, Video Ikiz: {report['visualVideoGroupCount']})",
            flush=True,
        )
        mb = report["reclaimableBytes"] / (1024 * 1024) if report["reclaimableBytes"] else 0.0
        print(f"Karantina Adayi: {report['duplicateFileCount']} dosya (~{mb:.2f} MB tasarruf)", flush=True)
        for grp in report["groups"][:20]:
            print(f"  [{grp['matchTypeLabelTr']}] {grp['fileCount']} dosya (Hamming<={grp['maxHammingDistance']}):", flush=True)
            for it in grp["items"]:
                tag = "TUT" if it["isWinner"] else "KARANTINA"
                print(
                    f"    - [{tag}] {it['filename']} ({it['width']}x{it['height']}, {it['sizeBytes']} B) -> {it['path']}",
                    flush=True,
                )
        if args.quarantine_duplicates and report["duplicateFileCount"] > 0:
            cand_paths = [
                it["path"]
                for grp in report["groups"]
                for it in grp["items"]
                if not it["isWinner"]
            ]
            q_res = quarantine_duplicates(
                cand_paths,
                archive_root=report.get("inferredArchiveRoot") or None,
                library_path=library_path,
                undo_log_path=undo_log_path,
            )
            q_mb = q_res["freedBytes"] / (1024 * 1024) if q_res["freedBytes"] else 0.0
            print(
                f"Karantina Tamamlandi -> {q_res['quarantineDir']}: "
                f"{q_res['movedCount']} dosya tasindi (~{q_mb:.2f} MB), "
                f"{q_res['removedFromLibraryCount']} kayit local_library.json'dan cikarildi.",
                flush=True,
            )
        print("=" * 72, flush=True)
        return

    if not args.source:
        parser.error("--source ile en az bir kaynak klasor belirtin (veya etkilesimli menu icin argumansiz calistirin).")

    process_library(
        sources=[Path(s) for s in args.source],
        mode=args.mode,
        dest=Path(args.dest) if args.dest else None,
        library_path=library_path,
        undo_log_path=undo_log_path,
        api_key=args.api_key,
        limit=max(0, int(args.limit or 0)),
        dry_run=bool(args.dry_run),
        batch_size=max(1, min(10, int(args.batch_size or DEFAULT_BATCH_SIZE))),
        model_name=str(args.model or PRIMARY_VISION_MODEL),
        provider=str(args.provider or "gemini"),
        colab_url=args.colab_url,
        colab_model=str(args.colab_model or DEFAULT_COLAB_VISION_MODEL),
        media_filter=str(args.media_filter or "all"),
        scan_scope=str(args.scan_scope or "new_only"),
        organize_files=bool(args.organize_files),
    )


if __name__ == "__main__":
    main()
