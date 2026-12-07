#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Belgesel Studyosu v2 — Gorsel Kisisel Medya Arsiv Yoneticisi (review_ui.py)
---------------------------------------------------------------------------
Harici ek Python paketi gerektirmez (standart http.server tabanli).
Varsayilan adres: http://127.0.0.1:8765

Ozellikler:
- Sekme 1 (Arsivim & Kalite Kontrol):
  * Galeri, Range destekli (206 Partial Content) video oynatma, arama ve filtreler.
  * Kalite rozetleri (keep / review / reject), Kurtar & Onayla, Kalitesiz Isaretle.
  * Guvenli tekil kopya silme (POST /api/items/<id>/delete), _ELENENLER karantina
    (POST /api/quarantine-rejected), onayli toplu kalici silme (POST /api/delete-rejected)
    ve tek tikla geri alma (POST /api/undo). Orijinal yedek klasore ASLA dokunmaz.
- Sekme 2 (Tarama & Bakim Araclari):
  * Gercek Windows klasor secici (POST /api/pick-folder — tkinter.filedialog).
  * 3 hazir islem karti (Tara & Tasnif Et, --fix-names, --audit-quality) + Durdur.
  * Canli islem izleyici (GET /api/job-status — 1.5 sn polling, model, klasor,
    ilerleme cubugu, ETA ve son 40 satir canli log).
"""

from __future__ import annotations

import argparse
from collections import deque
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hashlib
import json
import mimetypes
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import threading
import time
import traceback
import urllib.parse
import webbrowser
from typing import Any, Deque, Dict, List, Optional, Tuple

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
        except Exception:
            pass

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from index_library import (  # noqa: E402
    CATEGORIES,
    CATEGORY_SET,
    DEFAULT_COLAB_VISION_MODEL,
    DEFAULT_IMAGE_DHASH_THRESHOLD,
    DEFAULT_LIBRARY_PATH,
    DEFAULT_UNDO_LOG_PATH,
    DEFAULT_VIDEO_DHASH_THRESHOLD,
    DEFAULT_VIDEO_DURATION_TOLERANCE_SEC,
    DEFAULT_VISION_CONFIG_PATH,
    DUPLICATE_QUARANTINE_DIR_NAME,
    FALLBACK_VISION_MODEL,
    MEDIA_FILTERS,
    PRIMARY_VISION_MODEL,
    QUARANTINE_DIR_NAME,
    SCAN_SCOPES,
    VISION_PROVIDERS,
    _cleanup_empty_archive_dirs,
    find_duplicates,
    generate_duplicate_thumbnail_jpeg,
    is_original_file,
    load_library,
    load_undo_log,
    load_vision_config,
    normalize_ollama_base_url,
    preview_delete_rejected,
    quarantine_duplicates,
    resolve_unique_dest_path,
    retry_win_file_op,
    run_delete_rejected,
    run_move_rejected,
    run_undo,
    safe_delete_item,
    sanitize_clean_name,
    save_library,
    save_undo_log,
    save_vision_config,
    summarize_library_folders,
    test_ollama_connection,
    utc_now_iso,
    verdict_from_quality_score,
)

MIME_BY_EXT = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
    ".mkv": "video/x-matroska",
    ".avi": "video/x-msvideo",
    ".m4v": "video/x-m4v",
}

LIBRARY_LOCK = threading.RLock()
TK_DIALOG_LOCK = threading.Lock()
MAX_MEDIA_CHUNK_BYTES = 2 * 1024 * 1024  # 2 MB ust sinir: Windows dosya kilidini soket yazmadan once kapatir


def _log_ui_op_start(route: str, detail: str) -> float:
    print(f"[UI-ISLEM] POST {route} -> {detail}", flush=True)
    return time.perf_counter()


def _log_ui_op_ok(t0: float, detail: str) -> None:
    elapsed_ms = int(round((time.perf_counter() - t0) * 1000.0))
    print(f"[UI-ISLEM] OK ({elapsed_ms} ms) -> {detail}", flush=True)


def _log_ui_op_err(method: str, route: str, message: str, exc: Optional[BaseException] = None) -> None:
    if exc is not None:
        print(
            f"[UI-HATA] {method} {route} -> {type(exc).__name__}: {exc}",
            flush=True,
        )
        traceback.print_exception(type(exc), exc, exc.__traceback__, file=sys.stderr)
        sys.stderr.flush()
    else:
        print(f"[UI-HATA] {method} {route} -> {message}", flush=True)


def _is_benign_socket_error(exc: Optional[BaseException]) -> bool:
    if exc is None:
        return False
    if isinstance(exc, (ConnectionAbortedError, ConnectionResetError, BrokenPipeError, TimeoutError)):
        return True
    if isinstance(exc, OSError) and getattr(exc, "winerror", None) in (10053, 10054, 10060):
        return True
    return False


class QuietThreadingHTTPServer(ThreadingHTTPServer):
    """
    Tarayicinin video/resim istegini erken iptal etmesiyle olusan WinError 10053/10054,
    ConnectionAbortedError, ConnectionResetError ve BrokenPipeError istisnalarini sessizce yoksayar;
    gercek sunucu hatalarini loglamaya devam eder.
    """

    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 64

    def handle_error(self, request: Any, client_address: Any) -> None:
        exc = sys.exc_info()[1]
        if _is_benign_socket_error(exc):
            return
        _log_ui_op_err("HTTP", str(client_address), str(exc or "Bilinmeyen soket hatasi"), exc=exc)

RE_BATCH_PROGRESS = re.compile(
    r"\[(?:Kalite|Tarama)\s+\d+-(\d+)/(\d+)\s*\|\s*%([0-9.]+)\s*\|\s*Kalan\s+([^\]]+)\]"
)
RE_FILE_PROGRESS = re.compile(
    r"^\[(\d+)/(\d+)\s*\|\s*%([0-9.]+)(?:\s*\|\s*Kalan\s+([^\]]+))?\]\s*(.*)$"
)
RE_AUTOSAVE_PROGRESS = re.compile(
    r"\[Otomatik Kayit\]\s+(\d+)/(\d+)\s+tamamlandi.*?Kalan\s+([^)]+)\)"
)
RE_TOTAL_HINT = re.compile(r"(?:Toplam Kayit|Bulunan medya dosyasi)\s*:\s*(\d+)")
RE_MODEL_HEADER = re.compile(r"Aktif model / Yedek model\s*:\s*([^\s/|]+)")
RE_MODEL_INLINE = re.compile(r"Model:\s*([^\s|)]+)")
RE_MODEL_SWITCH = re.compile(r"\[Model Yedekleme\].*?->\s*([^\s]+)\s+modeline")
RE_COLAB_FALLBACK = re.compile(r"\[Colab -> Gemini Yedek\].*?Gemini\s*\(([^)]+)\)")
RE_FOLDER_HEADER = re.compile(r"Incelenen(?: kaynak)? klasor(?:\(ler\))?\s*:\s*(.+)")


def _parse_tag_input(val: Any) -> List[str]:
    if isinstance(val, list):
        raw = [str(x).strip() for x in val]
    elif isinstance(val, str):
        raw = [x.strip() for x in val.split(",")]
    else:
        raw = []
    out: List[str] = []
    seen = set()
    for t in raw:
        if not t:
            continue
        low = t.lower()
        if low not in seen:
            seen.add(low)
            out.append(t[:60])
    return out


def _pick_folder_native(title: str = "Klasor Secin") -> Tuple[bool, str, str]:
    """
    Windows'ta gercek klasor secme penceresini (tkinter.filedialog.askdirectory) acar.
    Donus: (ok, secilen_yol, hata_mesaji)
    """
    try:
        import tkinter as tk
        from tkinter import filedialog
    except Exception as exc:
        return False, "", f"Klasor secici (tkinter) kullanilamiyor: {exc}. Yolu kutuya yapistirabilirsiniz."

    with TK_DIALOG_LOCK:
        root = None
        try:
            root = tk.Tk()
            root.withdraw()
            try:
                root.attributes("-topmost", True)
            except Exception:
                pass
            selected = filedialog.askdirectory(title=title, mustexist=False)
            return True, str(selected or "").strip(), ""
        except Exception as exc:
            return False, "", f"Klasor secme penceresi acilamadi: {exc}"
        finally:
            if root is not None:
                try:
                    root.destroy()
                except Exception:
                    pass


class JobManager:
    """Arka planda index_library.py alt surecini tek-is kilidiyle yonetir ve canli ilerleme cikartir."""

    def __init__(self, library_path: Path, undo_log_path: Path) -> None:
        self.library_path = library_path
        self.undo_log_path = undo_log_path
        self._lock = threading.Lock()
        self._proc: Optional[subprocess.Popen] = None
        self._stop_requested = False

        self.running = False
        self.status = "idle"  # idle | running | completed | stopped | failed
        self.job_type = ""
        self.job_title = ""
        self.model = ""
        self.folder = ""
        self.started_at: Optional[str] = None
        self.finished_at: Optional[str] = None
        self.exit_code: Optional[int] = None
        self.progress_done = 0
        self.progress_total = 0
        self.progress_percent = 0.0
        self.eta = ""
        self.last_item = ""
        self.logs: Deque[str] = deque(maxlen=80)

    def get_status(self) -> Dict[str, Any]:
        with self._lock:
            return {
                "ok": True,
                "running": self.running,
                "status": self.status,
                "jobType": self.job_type,
                "jobTitle": self.job_title,
                "model": self.model,
                "folder": self.folder,
                "startedAt": self.started_at,
                "finishedAt": self.finished_at,
                "exitCode": self.exit_code,
                "progressDone": self.progress_done,
                "progressTotal": self.progress_total,
                "progressPercent": round(self.progress_percent, 1),
                "eta": self.eta,
                "lastItem": self.last_item,
                "logs": list(self.logs)[-40:],
            }

    def start_job(self, job_type: str, params: Dict[str, Any]) -> Tuple[bool, str, int]:
        jtype = str(job_type or "").strip().lower()
        script_path = SCRIPT_DIR / "index_library.py"
        if not script_path.is_file():
            return False, f"index_library.py bulunamadi: {script_path}", 500

        cmd: List[str] = [
            sys.executable,
            "-u",
            str(script_path),
            "--library",
            str(self.library_path),
            "--undo-log",
            str(self.undo_log_path),
        ]

        saved_cfg = load_vision_config()
        provider = str(params.get("provider") or saved_cfg.get("provider") or "colab").strip().lower()
        if provider not in VISION_PROVIDERS:
            provider = "colab"
        colab_url = normalize_ollama_base_url(str(params.get("colabUrl") or saved_cfg.get("colabUrl") or ""))
        colab_model = str(params.get("colabModel") or saved_cfg.get("colabModel") or DEFAULT_COLAB_VISION_MODEL).strip() or DEFAULT_COLAB_VISION_MODEL

        title = ""
        init_model = ""
        init_folder = ""

        if jtype == "scan":
            source = str(params.get("source") or "").strip().strip('"').strip("'")
            mode = str(params.get("mode") or "index").strip().lower()
            dest = str(params.get("dest") or "").strip().strip('"').strip("'")
            model = str(params.get("model") or saved_cfg.get("geminiModel") or PRIMARY_VISION_MODEL).strip() or PRIMARY_VISION_MODEL
            media_filter = str(params.get("mediaFilter") or "all").strip().lower()
            if media_filter not in MEDIA_FILTERS:
                media_filter = "all"
            scan_scope = str(params.get("scanScope") or "new_only").strip().lower()
            if scan_scope not in SCAN_SCOPES:
                scan_scope = "new_only"
            organize_files = bool(params.get("organizeFiles", True))
            raw_limit = params.get("limit")

            if not source or not Path(source).exists():
                return False, f"Gecerli bir kaynak klasor secin (bulunamadi: {source or '-'}).", 400
            if mode not in ("index", "copy", "move"):
                return False, f"Gecersiz tarama modu: {mode}", 400
            if mode == "copy" and not dest:
                return False, "'copy' modu icin hedef klasor belirtmelisiniz.", 400
            if mode == "move" and not dest and not organize_files:
                return False, "'move' modu icin hedef klasor secin veya yerinde kategori tasimayi acin.", 400
            if provider == "colab" and not colab_url:
                return False, "Colab / Ollama Vision icin yukaridaki Vision Saglayici alanina Sunucu URL girin.", 400

            cmd.extend([
                "--source", source,
                "--mode", mode,
                "--model", model,
                "--provider", provider,
                "--colab-model", colab_model,
                "--media-filter", media_filter,
                "--scan-scope", scan_scope,
            ])
            if colab_url:
                cmd.extend(["--colab-url", colab_url])
            if organize_files:
                cmd.append("--organize-files")
            if mode in ("copy", "move") and dest:
                cmd.extend(["--dest", dest])
            if raw_limit not in (None, "", 0, "0"):
                try:
                    lim_val = int(raw_limit)
                    if lim_val > 0:
                        cmd.extend(["--limit", str(lim_val)])
                except ValueError:
                    return False, "Limit degeri pozitif tam sayi olmalidir.", 400

            mode_tr = {
                "index": "Yerinde Duzenle" if organize_files else "Sadece Indeksle",
                "copy": "Kopyala",
                "move": "Tasi",
            }[mode]
            kind_tr = {"all": "Tumu", "video": "Videolar", "image": "Resimler"}[media_filter]
            scope_tr = "Tamamini Yeniden Tara" if scan_scope == "rescan_all" else "Yeni/Kayitsiz"
            title = f"Tarama & Tasnif ({kind_tr} · {scope_tr} · {mode_tr})"
            init_model = colab_model if provider in ("colab", "colab_then_gemini") else model
            init_folder = f"{source} -> {dest}" if dest else source

        elif jtype == "fix-names":
            cmd.append("--fix-names")
            title = "Eski/Anlamsiz Isimleri Basliktan Duzelt (--fix-names)"
            init_model = "Sifir API (Yerel)"
            init_folder = str(self.library_path.parent)

        elif jtype == "audit-quality":
            model = str(params.get("model") or saved_cfg.get("geminiModel") or PRIMARY_VISION_MODEL).strip() or PRIMARY_VISION_MODEL
            if provider == "colab" and not colab_url:
                return False, "Colab / Ollama Kalite Denetimi icin Sunucu URL girin.", 400
            cmd.extend([
                "--audit-quality",
                "--model", model,
                "--provider", provider,
                "--colab-model", colab_model,
            ])
            if colab_url:
                cmd.extend(["--colab-url", colab_url])
            title = "2 Katmanli Kalite Denetimi (--audit-quality)"
            init_model = colab_model if provider in ("colab", "colab_then_gemini") else model
            init_folder = str(self.library_path.parent)

        else:
            return False, f"Bilinmeyen islem turu: {jtype}", 400

        with self._lock:
            if self.running:
                return False, f"Zaten aktif bir islem calisiyor: {self.job_title}", 409

            env = os.environ.copy()
            env["PYTHONIOENCODING"] = "utf-8"
            env["PYTHONUTF8"] = "1"
            env["PYTHONUNBUFFERED"] = "1"

            try:
                proc = subprocess.Popen(
                    cmd,
                    cwd=str(SCRIPT_DIR),
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    bufsize=1,
                    env=env,
                )
            except Exception as exc:
                return False, f"Alt surec baslatilamadi: {exc}", 500

            self._proc = proc
            self._stop_requested = False
            self.running = True
            self.status = "running"
            self.job_type = jtype
            self.job_title = title
            self.model = init_model
            self.folder = init_folder
            self.started_at = utc_now_iso()
            self.finished_at = None
            self.exit_code = None
            self.progress_done = 0
            self.progress_total = 0
            self.progress_percent = 0.0
            self.eta = "hesaplaniyor..."
            self.last_item = "-"
            self.logs.clear()
            self.logs.append(f"[Baslatildi] {title}")

        t = threading.Thread(target=self._reader_loop, args=(proc,), daemon=True)
        t.start()
        return True, "Islem baslatildi.", 200

    def stop_job(self) -> Dict[str, Any]:
        with self._lock:
            proc = self._proc
            if not self.running or proc is None:
                return {"ok": True, "stopped": False, "message": "Aktif calisan islem yok."}
            self._stop_requested = True
            self.logs.append("[Durdurma Istegi] Kullanici tarafindan durduruluyor...")

        try:
            proc.terminate()
            try:
                proc.wait(timeout=3.0)
            except subprocess.TimeoutExpired:
                proc.kill()
        except Exception:
            pass
        return {"ok": True, "stopped": True, "message": "Islem durduruldu."}

    def _parse_line_locked(self, line: str) -> None:
        m_cf = RE_COLAB_FALLBACK.search(line)
        if m_cf:
            self.model = f"Gemini Yedek ({m_cf.group(1).strip()})"
        else:
            m_sw = RE_MODEL_SWITCH.search(line)
            if m_sw:
                self.model = m_sw.group(1).strip()
            else:
                m_mh = RE_MODEL_HEADER.search(line)
                if m_mh:
                    self.model = m_mh.group(1).strip()
                else:
                    m_mi = RE_MODEL_INLINE.search(line)
                    if m_mi:
                        self.model = m_mi.group(1).strip()

        m_fh = RE_FOLDER_HEADER.search(line)
        if m_fh:
            self.folder = m_fh.group(1).strip()

        m_tot = RE_TOTAL_HINT.search(line)
        if m_tot and self.progress_total == 0:
            try:
                self.progress_total = int(m_tot.group(1))
            except ValueError:
                pass

        m_auto = RE_AUTOSAVE_PROGRESS.search(line)
        if m_auto:
            done_v = int(m_auto.group(1))
            tot_v = max(1, int(m_auto.group(2)))
            self.progress_done = done_v
            self.progress_total = tot_v
            self.progress_percent = min(100.0, (done_v / tot_v) * 100.0)
            self.eta = m_auto.group(3).strip()
            return

        m_file = RE_FILE_PROGRESS.search(line)
        if m_file:
            self.progress_done = int(m_file.group(1))
            self.progress_total = max(1, int(m_file.group(2)))
            self.progress_percent = min(100.0, float(m_file.group(3)))
            if m_file.group(4):
                self.eta = m_file.group(4).strip()
            tail = (m_file.group(5) or "").strip()
            if tail:
                self.last_item = tail[:160]
            return

        m_batch = RE_BATCH_PROGRESS.search(line)
        if m_batch:
            tot_v = max(1, int(m_batch.group(2)))
            self.progress_total = tot_v
            self.progress_percent = min(100.0, float(m_batch.group(3)))
            self.eta = m_batch.group(4).strip()

    def _reader_loop(self, proc: subprocess.Popen) -> None:
        try:
            if proc.stdout is not None:
                for raw_line in proc.stdout:
                    line = raw_line.rstrip("\r\n")
                    if not line:
                        continue
                    with self._lock:
                        self.logs.append(line)
                        self._parse_line_locked(line)
        except Exception as exc:
            with self._lock:
                self.logs.append(f"[Log Okuma Hatasi] {exc}")
        finally:
            code = proc.wait()
            with self._lock:
                self.exit_code = code
                self.finished_at = utc_now_iso()
                self.running = False
                if self._stop_requested:
                    self.status = "stopped"
                    self.eta = "Durduruldu"
                    self.logs.append("[Durduruldu] Islem kullanici tarafindan sonlandirildi.")
                elif code == 0:
                    self.status = "completed"
                    if self.progress_total > 0:
                        self.progress_done = self.progress_total
                    self.progress_percent = 100.0
                    self.eta = "Tamamlandi"
                    self.logs.append("[Tamamlandi] Islem basariyla sona erdi.")
                else:
                    self.status = "failed"
                    self.eta = f"Hata (kod {code})"
                    self.logs.append(f"[Hata] Islem kod {code} ile sonlandi.")
                if self._proc is proc:
                    self._proc = None


def _rename_item_on_disk(
    item: Dict[str, Any],
    new_clean_name: str,
    new_category: str,
    undo_log_path: Path,
) -> Tuple[bool, str]:
    """
    Mevcut dosyayi diskte yeni kategori / temiz isimle gunceller ve undo_log.json'a kaydeder.
    Not: Dosya mevcut konumda degilse hata dondurur.
    """
    current_path = Path(str(item.get("path") or ""))
    if not current_path.is_file():
        raise FileNotFoundError(f"Dosya diskte bulunamadi: {current_path}")

    safe_clean = sanitize_clean_name(new_clean_name, fallback=current_path.stem)
    safe_cat = new_category if new_category in CATEGORY_SET else "Diger"
    ext = current_path.suffix or str(item.get("extension") or "")

    parent = current_path.parent
    if parent.name in CATEGORY_SET:
        base_root = parent.parent
        target_dir = base_root / safe_cat
        target_path = resolve_unique_dest_path(base_root, safe_cat, safe_clean, ext)
    else:
        target_dir = parent
        target_path = target_dir / f"{safe_clean}{ext.lower()}"
        if target_path.resolve() != current_path.resolve() and target_path.exists():
            idx = 2
            while True:
                cand = target_dir / f"{safe_clean}_{idx:02d}{ext.lower()}"
                if not cand.exists():
                    target_path = cand
                    break
                idx += 1

    if target_path.resolve() == current_path.resolve():
        return False, "Dosya adi ve klasoru zaten ayni."

    target_path.parent.mkdir(parents=True, exist_ok=True)
    old_resolved = current_path.resolve()
    retry_win_file_op(lambda: shutil.move(str(old_resolved), str(target_path)), max_retries=6, delay_sec=0.15)
    new_resolved = target_path.resolve()

    undo_entries = load_undo_log(undo_log_path)
    undo_entries.append({
        "id": str(item.get("id") or ""),
        "action": "move",
        "from": str(old_resolved),
        "to": str(new_resolved),
        "timestamp": utc_now_iso(),
    })
    save_undo_log(undo_log_path, undo_entries)

    item["path"] = str(new_resolved)
    item["filename"] = new_resolved.name
    return True, str(new_resolved)


def build_html() -> str:
    categories_json = json.dumps(CATEGORIES, ensure_ascii=False)
    primary_model_json = json.dumps(PRIMARY_VISION_MODEL)
    fallback_model_json = json.dumps(FALLBACK_VISION_MODEL)
    default_colab_model_json = json.dumps(DEFAULT_COLAB_VISION_MODEL)
    return f"""<!DOCTYPE html>
<html lang="tr">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Belgesel Studyosu v2 — Kisisel Medya Arsiv Yoneticisi</title>
<style>
  :root {{
    --bg: #0B0F17;
    --panel: #121826;
    --panel-2: #1A2234;
    --border: #26324A;
    --text: #E2E8F0;
    --muted: #94A3B8;
    --dim: #64748B;
    --accent: #D99B26;
    --ok: #34D399;
    --warn: #FBBF24;
    --danger: #F87171;
    --info: #38BDF8;
  }}
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--bg);
    color: var(--text);
    font-size: 13px;
  }}
  header {{
    position: sticky;
    top: 0;
    z-index: 30;
    background: rgba(11, 15, 23, 0.96);
    backdrop-filter: blur(10px);
    border-bottom: 1px solid var(--border);
    padding: 12px 20px 10px;
  }}
  .top-row {{
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }}
  .brand {{
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }}
  h1 {{
    margin: 0;
    font-size: 17px;
    font-weight: 700;
    letter-spacing: 0.01em;
  }}
  h1 span {{ color: var(--accent); }}
  .stats {{
    display: flex;
    flex-wrap: wrap;
    gap: 7px;
    font-size: 12px;
    color: var(--muted);
  }}
  .stat-pill {{
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 4px 9px;
  }}
  .stat-pill b {{ color: var(--text); }}
  .stat-pill.s-keep {{ border-color: rgba(52,211,153,0.45); color: #A7F3D0; }}
  .stat-pill.s-review {{ border-color: rgba(251,191,36,0.45); color: #FDE68A; }}
  .stat-pill.s-reject {{ border-color: rgba(248,113,113,0.45); color: #FCA5A5; }}
  .folder-strip {{
    margin-top: 8px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--muted);
  }}
  .folder-chip {{
    background: var(--panel-2);
    border: 1px solid var(--border);
    border-radius: 5px;
    padding: 3px 8px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    color: #CBD5E1;
    max-width: 480px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }}
  .tabs-bar {{
    margin-top: 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    border-top: 1px solid rgba(38,50,74,0.65);
    padding-top: 10px;
  }}
  .tabs {{
    display: flex;
    gap: 8px;
  }}
  .tab-btn {{
    background: var(--panel);
    border: 1px solid var(--border);
    color: var(--muted);
    padding: 8px 16px;
    border-radius: 8px;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }}
  .tab-btn.active {{
    background: rgba(217,155,38,0.16);
    border-color: var(--accent);
    color: #FDE68A;
  }}
  .live-dot {{
    width: 8px;
    height: 8px;
    border-radius: 999px;
    background: var(--ok);
    display: none;
    box-shadow: 0 0 8px var(--ok);
    animation: pulse 1.2s infinite;
  }}
  .live-dot.on {{ display: inline-block; }}
  @keyframes pulse {{
    0%, 100% {{ opacity: 1; transform: scale(1); }}
    50% {{ opacity: 0.45; transform: scale(0.85); }}
  }}
  .mini-job-pill {{
    display: none;
    align-items: center;
    gap: 8px;
    padding: 5px 11px;
    border-radius: 999px;
    background: rgba(52,211,153,0.14);
    border: 1px solid rgba(52,211,153,0.45);
    color: #A7F3D0;
    font-size: 11px;
    cursor: pointer;
  }}
  .mini-job-pill.show {{ display: inline-flex; }}

  main {{
    max-width: 1480px;
    margin: 16px auto 52px;
    padding: 0 20px;
  }}
  .tab-panel {{ display: none; }}
  .tab-panel.active {{ display: block; }}

  .toolbar-box {{
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px;
    margin-bottom: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }}
  .filters, .bulk-bar {{
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }}
  .bulk-bar {{
    padding-top: 8px;
    border-top: 1px solid rgba(38,50,74,0.75);
  }}
  input[type="text"], input[type="number"], select, textarea {{
    background: var(--bg);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 7px 10px;
    font-size: 12px;
    font-family: inherit;
    outline: none;
  }}
  input:focus, select:focus, textarea:focus {{ border-color: var(--accent); }}
  .search-input {{ min-width: 240px; flex: 1; }}
  label.check-pill {{
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 6px 10px;
    cursor: pointer;
    user-select: none;
    color: var(--muted);
  }}

  button {{
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 7px 11px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    background: var(--panel-2);
    color: var(--text);
  }}
  button:hover:not(:disabled) {{ filter: brightness(1.12); }}
  button:disabled {{ opacity: 0.45; cursor: not-allowed; }}
  button.primary {{ background: var(--accent); color: #0B0F17; border-color: var(--accent); }}
  button.disk {{ background: rgba(56,189,248,0.14); border-color: rgba(56,189,248,0.45); color: #BAE6FD; }}
  button.keep-btn {{ background: rgba(16,185,129,0.16); border-color: rgba(52,211,153,0.5); color: #6EE7B7; }}
  button.reject-btn {{ background: rgba(239,68,68,0.16); border-color: rgba(248,113,113,0.5); color: #FCA5A5; }}
  button.quarantine-btn {{ background: rgba(245,158,11,0.16); border-color: rgba(251,191,36,0.55); color: #FDE68A; }}
  button.delete-btn {{ background: rgba(220,38,38,0.22); border-color: rgba(248,113,113,0.65); color: #FECACA; }}
  button.undo-btn {{ background: rgba(99,102,241,0.18); border-color: rgba(129,140,248,0.5); color: #C7D2FE; }}
  button.danger {{ background: rgba(248,113,113,0.12); border-color: rgba(248,113,113,0.4); color: #FCA5A5; margin-left: auto; }}

  .banner {{
    margin-bottom: 14px;
    padding: 10px 14px;
    border-radius: 8px;
    font-size: 12px;
    background: rgba(52,211,153,0.12);
    border: 1px solid rgba(52,211,153,0.45);
    color: #A7F3D0;
    display: none;
  }}
  .banner.show {{ display: block; }}
  .banner.err {{
    background: rgba(248,113,113,0.12);
    border-color: rgba(248,113,113,0.45);
    color: #FCA5A5;
  }}

  .toast-stack {{
    position: fixed;
    right: 20px;
    bottom: 20px;
    z-index: 9999;
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-width: 440px;
    pointer-events: none;
  }}
  .toast {{
    pointer-events: auto;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
    padding: 11px 14px;
    border-radius: 10px;
    font-size: 12.5px;
    line-height: 1.4;
    background: rgba(18, 24, 38, 0.97);
    border: 1px solid rgba(52, 211, 153, 0.55);
    color: #A7F3D0;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
    backdrop-filter: blur(8px);
    animation: toastIn 0.18s ease-out;
  }}
  .toast.err {{
    background: rgba(42, 16, 22, 0.97);
    border-color: rgba(248, 113, 113, 0.75);
    color: #FECACA;
  }}
  .toast-close {{
    background: transparent;
    border: none;
    color: inherit;
    opacity: 0.75;
    cursor: pointer;
    padding: 0 3px;
    font-size: 14px;
    line-height: 1;
  }}
  .toast-close:hover {{ opacity: 1; }}
  @keyframes toastIn {{
    from {{ opacity: 0; transform: translateY(8px); }}
    to {{ opacity: 1; transform: translateY(0); }}
  }}

  .grid {{
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(365px, 1fr));
    gap: 16px;
  }}
  .card {{
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }}
  .card.reviewed {{ border-color: rgba(52,211,153,0.35); }}
  .card.excluded {{ opacity: 0.64; border-color: rgba(248,113,113,0.4); }}
  .media-box {{
    position: relative;
    width: 100%;
    aspect-ratio: 16 / 9;
    background: #05070B;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
  }}
  .media-box img, .media-box video {{
    width: 100%;
    height: 100%;
    object-fit: contain;
  }}
  .video-hint {{
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: linear-gradient(180deg, rgba(5,7,11,0.18), rgba(5,7,11,0.52));
    cursor: pointer;
    z-index: 2;
    transition: opacity 0.2s ease;
  }}
  .video-hint.hidden {{ display: none; }}
  .video-hint-pill {{
    background: rgba(11,15,23,0.88);
    border: 1px solid rgba(217,155,38,0.65);
    color: #FDE68A;
    padding: 7px 14px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 600;
    box-shadow: 0 6px 18px rgba(0,0,0,0.45);
  }}
  .pager-bar {{
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 8px 12px;
    margin: 12px 0;
    font-size: 12px;
    color: var(--muted);
  }}
  .pager-controls {{
    display: flex;
    align-items: center;
    gap: 8px;
  }}
  .pager-info {{
    font-weight: 600;
    color: var(--text);
  }}
  .badges, .badges-bottom {{
    position: absolute;
    left: 8px;
    right: 8px;
    display: flex;
    justify-content: space-between;
    pointer-events: none;
    gap: 6px;
  }}
  .badges {{ top: 8px; }}
  .badges-bottom {{ bottom: 8px; align-items: center; }}
  .badge {{
    background: rgba(11,15,23,0.84);
    border: 1px solid rgba(255,255,255,0.14);
    border-radius: 4px;
    padding: 2px 7px;
    font-size: 11px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    color: #E2E8F0;
  }}
  .badge.ai {{ border-color: rgba(217,155,38,0.5); color: #FDE68A; }}
  .badge.real {{ border-color: rgba(56,189,248,0.5); color: #BAE6FD; }}
  .badge.q-keep {{ background: rgba(16,185,129,0.24); border-color: rgba(52,211,153,0.65); color: #6EE7B7; }}
  .badge.q-review {{ background: rgba(245,158,11,0.24); border-color: rgba(251,191,36,0.65); color: #FDE68A; }}
  .badge.q-reject {{ background: rgba(239,68,68,0.26); border-color: rgba(248,113,113,0.7); color: #FCA5A5; }}
  .badge.q-none {{ background: rgba(100,116,139,0.24); border-color: rgba(148,163,184,0.4); color: #CBD5E1; }}
  .badge.orig-lock {{ background: rgba(56,189,248,0.18); border-color: rgba(56,189,248,0.5); color: #BAE6FD; }}

  .card-body {{
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }}
  .path-line {{
    font-size: 11px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    color: var(--dim);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }}
  .reasons-row {{ display: flex; flex-wrap: wrap; gap: 5px; }}
  .reason-chip {{
    font-size: 10px;
    padding: 2px 7px;
    border-radius: 999px;
    background: rgba(248,113,113,0.12);
    border: 1px solid rgba(248,113,113,0.35);
    color: #FCA5A5;
  }}
  .reason-chip.warn {{
    background: rgba(251,191,36,0.12);
    border-color: rgba(251,191,36,0.35);
    color: #FDE68A;
  }}
  .quality-actions {{
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
  }}
  .field-row {{
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 8px;
    min-width: 0;
    max-width: 100%;
    box-sizing: border-box;
  }}
  .field {{
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
    max-width: 100%;
    box-sizing: border-box;
  }}
  .field select,
  .field input[type="text"],
  .field input[type="number"],
  .field textarea {{
    width: 100%;
    min-width: 0;
    max-width: 100%;
    box-sizing: border-box;
    text-overflow: ellipsis;
  }}
  .field label {{
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--dim);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }}
  .actions {{
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 4px;
    padding-top: 8px;
    border-top: 1px solid var(--border);
  }}
  .status-msg {{ font-size: 11px; min-height: 15px; color: var(--ok); }}
  .status-msg.err {{ color: var(--danger); }}
  .empty {{
    text-align: center;
    padding: 48px 20px;
    color: var(--muted);
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
  }}

  /* Sekme 2: Tarama & Bakim Araclari */
  .vision-panel {{
    background: linear-gradient(180deg, rgba(217,155,38,0.08), rgba(18,24,38,0.98));
    border: 1px solid rgba(217,155,38,0.45);
    border-radius: 12px;
    padding: 15px 16px;
    margin-bottom: 16px;
    display: flex;
    flex-direction: column;
    gap: 11px;
  }}
  .vision-panel-head {{
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }}
  .vision-panel-head h2 {{
    margin: 0;
    font-size: 15px;
    color: #FDE68A;
  }}
  .vision-grid {{
    display: grid;
    grid-template-columns: minmax(220px, 1.1fr) minmax(240px, 1.4fr) minmax(170px, 0.9fr) auto;
    gap: 10px;
    align-items: end;
  }}
  @media (max-width: 980px) {{
    .vision-grid {{ grid-template-columns: 1fr; }}
  }}
  .vision-status-row {{
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    font-size: 11.5px;
    color: var(--muted);
  }}
  .model-chip {{
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 3px 9px;
    font-size: 11px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    color: #BAE6FD;
    cursor: pointer;
  }}
  .model-chip:hover {{ border-color: var(--accent); color: #FDE68A; }}
  .model-chip.active {{
    background: rgba(217,155,38,0.18);
    border-color: var(--accent);
    color: #FDE68A;
  }}
  .header-vision-pill {{
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 10px;
    border-radius: 999px;
    background: rgba(217,155,38,0.12);
    border: 1px solid rgba(217,155,38,0.45);
    color: #FDE68A;
    font-size: 11px;
    cursor: pointer;
  }}
  .tools-grid {{
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr));
    gap: 16px;
    margin-bottom: 18px;
  }}
  .tool-card {{
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
    max-width: 100%;
    box-sizing: border-box;
    overflow: hidden;
  }}
  .tool-card .field-row {{
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
    gap: 8px;
    min-width: 0;
    max-width: 100%;
    box-sizing: border-box;
  }}
  .tool-card .field,
  .tool-card .picker-row,
  .tool-card label.check-pill {{
    min-width: 0;
    max-width: 100%;
    box-sizing: border-box;
  }}
  .tool-card select,
  .tool-card input[type="text"],
  .tool-card input[type="number"],
  .tool-card textarea {{
    width: 100%;
    min-width: 0;
    max-width: 100%;
    box-sizing: border-box;
    text-overflow: ellipsis;
  }}
  .tool-card h2 {{
    margin: 0;
    font-size: 15px;
    color: var(--text);
  }}
  .tool-desc {{
    margin: 0;
    font-size: 12px;
    color: var(--muted);
    line-height: 1.45;
  }}
  .picker-row {{
    display: flex;
    gap: 6px;
    align-items: center;
    min-width: 0;
    max-width: 100%;
  }}
  .picker-row input {{ flex: 1; min-width: 0; max-width: 100%; box-sizing: border-box; }}
  .picker-row button {{ flex-shrink: 0; }}
  .tool-footer {{
    margin-top: auto;
    padding-top: 6px;
    display: flex;
    justify-content: flex-end;
  }}

  .monitor-card {{
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }}
  .monitor-head {{
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
  }}
  .monitor-meta {{
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    font-size: 12px;
  }}
  .meta-pill {{
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 5px 10px;
    color: var(--muted);
  }}
  .meta-pill b {{ color: var(--text); }}
  .progress-wrap {{
    width: 100%;
    height: 22px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 999px;
    overflow: hidden;
    position: relative;
  }}
  .progress-fill {{
    height: 100%;
    width: 0%;
    background: linear-gradient(90deg, #D99B26, #34D399);
    transition: width 0.35s ease;
  }}
  .progress-label {{
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    font-weight: 700;
    color: #F8FAFC;
    text-shadow: 0 1px 2px rgba(0,0,0,0.85);
  }}
  .log-box {{
    background: #060910;
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 10px 12px;
    height: 280px;
    overflow-y: auto;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px;
    line-height: 1.5;
    color: #CBD5E1;
    white-space: pre-wrap;
    word-break: break-word;
  }}

  /* Onay Modali */
  .modal-backdrop {{
    position: fixed;
    inset: 0;
    background: rgba(5, 8, 15, 0.78);
    display: none;
    align-items: center;
    justify-content: center;
    z-index: 100;
    padding: 16px;
  }}
  .modal-backdrop.show {{ display: flex; }}
  .modal {{
    background: var(--panel);
    border: 1px solid rgba(248,113,113,0.55);
    border-radius: 12px;
    max-width: 560px;
    width: 100%;
    padding: 18px 20px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }}
  .modal h3 {{ margin: 0; font-size: 16px; color: #FECACA; }}
  .modal-list {{
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 10px 12px;
    font-size: 12px;
    color: #CBD5E1;
    line-height: 1.55;
  }}
  .modal-actions {{
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }}

  /* 0-AI Duplikasyon Sonuc Paneli */
  .dup-panel {{
    background: var(--panel);
    border: 1px solid rgba(56,189,248,0.45);
    border-radius: 12px;
    padding: 16px;
    margin-bottom: 18px;
    display: none;
    flex-direction: column;
    gap: 14px;
  }}
  .dup-panel.show {{ display: flex; }}
  .dup-head {{
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
  }}
  .dup-head h2 {{ margin: 0; font-size: 15px; color: #BAE6FD; }}
  .dup-summary-row {{
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    font-size: 12px;
  }}
  .dup-actions-bar {{
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 10px;
  }}
  .dup-quarantine-cta {{
    background: rgba(239,68,68,0.18);
    border: 1px solid rgba(248,113,113,0.65);
    color: #FECACA;
    font-weight: 700;
    padding: 8px 14px;
    font-size: 12.5px;
  }}
  .dup-quarantine-cta:hover:not(:disabled) {{
    background: rgba(239,68,68,0.28);
    border-color: #F87171;
  }}
  .dup-groups-list {{
    display: flex;
    flex-direction: column;
    gap: 12px;
    max-height: 680px;
    overflow-y: auto;
    padding-right: 4px;
  }}
  .dup-group {{
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }}
  .dup-group-head {{
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 12px;
  }}
  .dup-type-badge {{
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 9px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
    border: 1px solid transparent;
  }}
  .dup-type-exact {{
    background: rgba(168,85,247,0.16);
    border-color: rgba(192,132,252,0.55);
    color: #E9D5FF;
  }}
  .dup-type-visual_image {{
    background: rgba(245,158,11,0.16);
    border-color: rgba(251,191,36,0.55);
    color: #FDE68A;
  }}
  .dup-type-visual_video {{
    background: rgba(14,165,233,0.16);
    border-color: rgba(56,189,248,0.55);
    color: #BAE6FD;
  }}
  .dup-members-row {{
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(245px, 1fr));
    gap: 10px;
  }}
  .dup-member {{
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 9px;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    transition: border-color 0.15s ease, opacity 0.15s ease;
  }}
  .dup-member.keep {{
    border-color: rgba(52,211,153,0.65);
    box-shadow: inset 0 0 0 1px rgba(52,211,153,0.18);
  }}
  .dup-member.quarantine {{
    border-color: rgba(248,113,113,0.62);
    box-shadow: inset 0 0 0 1px rgba(248,113,113,0.15);
  }}
  .dup-thumb-wrap {{
    position: relative;
    height: 126px;
    background: #070B12;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
  }}
  .dup-thumb-wrap img {{
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }}
  .dup-status-badge {{
    position: absolute;
    top: 7px;
    left: 7px;
    padding: 3px 8px;
    border-radius: 999px;
    font-size: 10.5px;
    font-weight: 700;
    backdrop-filter: blur(4px);
  }}
  .dup-status-badge.keep {{
    background: rgba(16,185,129,0.88);
    color: #ECFDF5;
    border: 1px solid rgba(110,231,183,0.85);
  }}
  .dup-status-badge.quarantine {{
    background: rgba(220,38,38,0.88);
    color: #FEF2F2;
    border: 1px solid rgba(252,165,165,0.85);
  }}
  .dup-kind-pill {{
    position: absolute;
    bottom: 6px;
    right: 6px;
    padding: 2px 7px;
    border-radius: 6px;
    font-size: 10px;
    font-weight: 600;
    background: rgba(11,15,23,0.84);
    color: #E2E8F0;
    border: 1px solid rgba(148,163,184,0.35);
  }}
  .dup-member-body {{
    padding: 9px 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 11.5px;
    flex: 1;
  }}
  .dup-fname {{
    font-weight: 700;
    color: var(--text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }}
  .dup-folder {{
    font-size: 10.5px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }}
  .dup-meta-tags {{
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    font-size: 10.5px;
  }}
  .dup-chip {{
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 5px;
    padding: 2px 6px;
    color: #CBD5E1;
  }}
  .dup-member-controls {{
    margin-top: auto;
    padding-top: 6px;
    border-top: 1px solid rgba(148,163,184,0.14);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }}
  .dup-toggle-label {{
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    cursor: pointer;
    color: var(--text);
    user-select: none;
  }}
  .dup-mini-btn {{
    padding: 3px 7px;
    font-size: 10.5px;
    border-radius: 6px;
  }}
</style>
</head>
<body>
<header>
  <div class="top-row">
    <div class="brand">
      <h1>Belgesel Studyosu · <span>Kisisel Medya Arsiv Yoneticisi</span></h1>
      <div id="miniJobPill" class="mini-job-pill" onclick="switchTab('tools')">
        <span class="live-dot on"></span>
        <span id="miniJobText">Islem suruyor...</span>
      </div>
    </div>
    <div class="stats" id="statsBar">Yukleniyor...</div>
  </div>
  <div class="folder-strip" id="folderStrip">Arsiv klasorleri okunuyor...</div>
  <div class="tabs-bar">
    <div class="tabs">
      <button type="button" id="tabBtnGallery" class="tab-btn active" onclick="switchTab('gallery')">
        &#x1F5BC;&#xFE0F; Arsivim &amp; Kalite Kontrol
      </button>
      <button type="button" id="tabBtnTools" class="tab-btn" onclick="switchTab('tools')">
        &#x2699;&#xFE0F; Tarama &amp; Bakim Araclari
        <span id="toolsLiveDot" class="live-dot"></span>
      </button>
    </div>
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
      <button type="button" id="headerVisionPill" class="header-vision-pill" onclick="switchTab('tools')" title="Vision saglayici ayarlarini ac">
        &#x1F9E0; Vision: <span id="headerVisionLabel">Colab (qwen4:latest)</span>
      </button>
      <button type="button" onclick="loadItems()">Listeyi Yenile</button>
    </div>
  </div>
</header>

<main>
  <div id="topBanner" class="banner"></div>

  <!-- SEKME 1: ARSIVIM & KALITE KONTROL -->
  <section id="tabGallery" class="tab-panel active">
    <div class="toolbar-box">
      <div class="filters">
        <input id="fSearch" class="search-input" type="text" placeholder="Baslik, etiket, donem, sebep veya dosya adi ara..." />
        <select id="fCategory"><option value="">Tum Kategoriler</option></select>
        <select id="fKind">
          <option value="">Tum Turler</option>
          <option value="image">Resim</option>
          <option value="video">Video</option>
        </select>
        <select id="fOrient">
          <option value="">Tum Yonler</option>
          <option value="landscape">Yatay (16:9)</option>
          <option value="portrait">Dikey</option>
          <option value="square">Kare</option>
        </select>
        <select id="fOrigin">
          <option value="">Koken (Tumu)</option>
          <option value="real">Gercek (real)</option>
          <option value="ai">Yapay Zeka (ai)</option>
        </select>
        <select id="fQuality">
          <option value="">Kalite (Tumu)</option>
          <option value="keep">&#x2705; Keep (Onayli)</option>
          <option value="review">&#x26A0;&#xFE0F; Review (Incele)</option>
          <option value="reject">&#x274C; Reject (Elenen)</option>
        </select>
        <select id="fPageSize" title="Sayfa basina kart sayisi">
          <option value="24">24 / sayfa</option>
          <option value="48" selected>48 / sayfa</option>
          <option value="96">96 / sayfa</option>
        </select>
        <label class="check-pill"><input id="fUnreviewed" type="checkbox" /> Sadece Incelenmemisler</label>
        <label class="check-pill"><input id="fExcluded" type="checkbox" /> Gizlenenleri Goster</label>
      </div>
      <div class="bulk-bar">
        <button type="button" class="quarantine-btn" id="btnQuarantine" onclick="quarantineRejected()">
          &#x1F4E6; Elenenleri _ELENENLER Karantinasina Tasi (Geri Alinabilir)
        </button>
        <button type="button" class="delete-btn" id="btnDeleteRejected" onclick="openDeleteRejectedModal()">
          &#x1F5D1;&#xFE0F; Elenenleri Kalici Sil (Diskten Temizle)
        </button>
        <button type="button" class="undo-btn" id="btnUndo" onclick="runUndoAction()">
          &#x21A9;&#xFE0F; Son Tasima / Karantinayi Geri Al
        </button>
      </div>
    </div>
    <div id="pagerTop" class="pager-bar" style="display:none;"></div>
    <div id="grid" class="grid"></div>
    <div id="pagerBottom" class="pager-bar" style="display:none;"></div>
  </section>

  <!-- SEKME 2: TARAMA & BAKIM ARACLARI -->
  <section id="tabTools" class="tab-panel">
    <!-- Vision Saglayici Ayar Blogu -->
    <div class="vision-panel">
      <div class="vision-panel-head">
        <div>
          <h2>&#x1F9E0; Vision Saglayici (Colab Qwen 4 / Gemini API)</h2>
          <div style="font-size:11.5px;color:var(--muted);margin-top:2px;">
            Colab / Ollama Vision: <code>/api/chat</code> (<code>stream: true</code>, <code>think: false</code>, saf base64) · videolar icin 2–3 temsili kare (%15/%50/%85, maks 640px) · dosya bazli atomik kayit.
          </div>
        </div>
        <span id="vpTestBadge" class="badge q-none">Baglanti bekleniyor</span>
      </div>
      <div class="vision-grid">
        <div class="field">
          <label>Vision Saglayici</label>
          <select id="vpProvider" onchange="onVisionConfigChanged()">
            <option value="colab">Colab / Ollama Vision (Qwen 4 · Onerilen)</option>
            <option value="colab_then_gemini">Once Colab, Hata Olursa Gemini</option>
            <option value="gemini">Gemini API (api_keys.txt)</option>
          </select>
        </div>
        <div class="field" id="vpUrlWrap">
          <label>Sunucu URL (Cloudflare / Ollama)</label>
          <input type="text" id="vpColabUrl" placeholder="https://xxxx.trycloudflare.com" onchange="onVisionConfigChanged()" />
        </div>
        <div class="field" id="vpModelWrap">
          <label>Colab Model Adi</label>
          <input type="text" id="vpColabModel" list="vpModelList" value="qwen4:latest" placeholder="qwen4:latest" onchange="onVisionConfigChanged()" />
          <datalist id="vpModelList">
            <option value="qwen4:latest"></option>
            <option value="qwen4:35b-a3b"></option>
            <option value="qwen3.8:27b"></option>
            <option value="gemma4:31b"></option>
          </datalist>
        </div>
        <div style="display:flex;gap:6px;">
          <button type="button" id="btnTestVision" class="disk" onclick="testColabVision()">&#x1F50C; Baglantiyi Test Et &amp; Modelleri Cek</button>
        </div>
      </div>
      <div class="vision-status-row" id="vpStatusRow">
        <span id="vpStatusText">Tercihler tarayicida (localStorage) ve yerel vision_config.json dosyasinda otomatik saklanir.</span>
        <span id="vpModelChips" style="display:inline-flex;flex-wrap:wrap;gap:5px;"></span>
      </div>
    </div>

    <div class="tools-grid">
      <!-- Kart 1: Yeni Klasor Tara & Tasnif Et -->
      <div class="tool-card">
        <h2>1. Klasor / Arsiv Tara, Etiketle &amp; Tasnif Et</h2>
        <p class="tool-desc">Secili Vision saglayicisiyla (Colab Qwen 4 veya Gemini) videolari ve resimleri analiz eder, 10–15 TR/EN etiket uretir ve her dosya sonrasi <code>local_library.json</code> dosyasini atomik kaydeder.</p>
        <div class="field">
          <label>Kaynak Klasor (Orn: yeni_kategoriler veya HamMedya)</label>
          <div class="picker-row">
            <input type="text" id="tScanSource" placeholder="Orn: C:\\Users\\...\\yeni_kategoriler" />
            <button type="button" class="disk" onclick="pickFolderInto('tScanSource', 'Kaynak Medya Klasorunu Secin')">&#x1F4C1; Gozat</button>
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <label>Medya Turu</label>
            <select id="tScanMediaFilter">
              <option value="all" selected>Tumu (Resim + Video)</option>
              <option value="video">&#x1F3AC; Sadece Videolar</option>
              <option value="image">&#x1F5BC;&#xFE0F; Sadece Resimler</option>
            </select>
          </div>
          <div class="field">
            <label>Tarama Modu</label>
            <select id="tScanScope">
              <option value="new_only" selected>Yalnizca Kayitsiz / Yeni Dosyalar (Kok klasor + indekssizler)</option>
              <option value="rescan_all">&#x1F504; Secili Turun Tamamini Yeniden Tara &amp; Zenginlestir</option>
            </select>
          </div>
        </div>
        <label class="check-pill" style="color:var(--text);font-size:12px;">
          <input id="tScanOrganize" type="checkbox" checked onchange="toggleDestField()" />
          <span>Videolari/dosyalari AI'in onerdigi temiz ada yeniden adlandir ve dogru kategori klasorune tasi (cakismada _02, _03)</span>
        </label>
        <div class="field-row">
          <div class="field">
            <label>Dosya Yerlesimi</label>
            <select id="tScanMode" onchange="toggleDestField()">
              <option value="index" selected>Yerinde Tara &amp; Kategoriye Duzenle (Kaynak ici)</option>
              <option value="copy">Yeni Klasore Kopyala (Yedek Korunur)</option>
              <option value="move">Yeni Klasore Tasi (Geri Alinabilir)</option>
            </select>
          </div>
          <div class="field">
            <label>Gemini Yedek Modeli</label>
            <select id="tScanModel" onchange="onVisionConfigChanged()">
              <option value={primary_model_json}>Gemini 3.1 Flash Lite (Hizli)</option>
              <option value={fallback_model_json}>Gemini 4 Hydrogen (En Akilli)</option>
            </select>
          </div>
        </div>
        <div class="field" id="tScanDestWrap">
          <label>Hedef Duzenli Klasor</label>
          <div class="picker-row">
            <input type="text" id="tScanDest" placeholder="Orn: D:\\DuzenliArsiv" />
            <button type="button" class="disk" onclick="pickFolderInto('tScanDest', 'Hedef Duzenli Arsiv Klasorunu Secin')">&#x1F4C1; Gozat</button>
          </div>
        </div>
        <div class="field">
          <label>Dosya Limiti (Opsiyonel — Hepsi icin bos birakin)</label>
          <input type="number" id="tScanLimit" min="0" placeholder="Bos = secili kapsamdaki tum dosyalar" />
        </div>
        <div class="tool-footer">
          <button type="button" class="primary job-start-btn" onclick="startScanJob()">&#x25B6;&#xFE0F; Taramayi Baslat</button>
        </div>
      </div>

      <!-- Kart 2: Eski Isimleri Duzelt -->
      <div class="tool-card">
        <h2>2. Eski / Anlamsiz Isimleri Basliktan Duzelt</h2>
        <p class="tool-desc">Sifir API maliyetiyle <code>--fix-names</code> calistirir: kisa veya anlamsiz dosya adlarini mevcut Turkce basliklardan (titleTr) betimleyici ASCII isimlere donusturur ve <code>undo_log.json</code>'a kaydeder.</p>
        <div class="meta-pill">Maliyet: <b>0 API istegi (Aninda)</b></div>
        <div class="meta-pill">Guvenlik: <b>Yalnizca tasnif edilmis kopyalari yeniden adlandirir</b></div>
        <div class="tool-footer">
          <button type="button" class="primary job-start-btn" onclick="startFixNamesJob()">&#x25B6;&#xFE0F; Isimleri Duzelt</button>
        </div>
      </div>

      <!-- Kart 3: 2 Katmanli Kalite Denetimi -->
      <div class="tool-card">
        <h2>3. 2 Katmanli Kalite Denetimi</h2>
        <p class="tool-desc"><code>--audit-quality</code> calistirir: Katman 1 (0 API) dusuk cozunurluk/dikey/kisa videolari eler; Katman 2 (8'li Vision) filigran, cizgi film, bulaniklik ve YZ bozulmalarini puanlar.</p>
        <div class="field">
          <label>Kalite Hakemi Modeli</label>
          <select id="tAuditModel">
            <option value={primary_model_json}>Gemini 3.1 Flash Lite (Hizli &amp; Kanitlanmis)</option>
            <option value={fallback_model_json}>Gemini 4 Hydrogen (En Akilli)</option>
          </select>
        </div>
        <div class="meta-pill">Yedekleme: <b>404 veya tum anahtar kotasinda otomatik diger modele gecer</b></div>
        <div class="tool-footer">
          <button type="button" class="primary job-start-btn" onclick="startAuditJob()">&#x25B6;&#xFE0F; Kalite Denetimini Baslat</button>
        </div>
      </div>

      <!-- Kart 4: 0-AI Kopya / Duplikasyon Tara -->
      <div class="tool-card">
        <h2>4. &#x1F50D; 0-AI Kopya / Duplikasyon Tara</h2>
        <p class="tool-desc">Yapay zeka veya API kullanmadan 3 katmanli tarama yapar: <b>Katman 1</b> SHA-256 Kesin Kopya, <b>Katman 2</b> Resim En-Boy (&le;0.04) + dHash (&le;3) + 32&times;32 RGB Histogram/Korelasyon (&ge;0.97, MAD &le;10/255), <b>Katman 3</b> Video Sure (&plusmn;0.35 sn) + 3 Kare (%20/%50/%80) dHash (&le;3) + RGB Korelasyon (&ge;0.96, MAD &le;12/255) &amp; Karanlik Kare Korumasi.</p>
        <div class="field">
          <label>Taranacak Arsiv Klasoru (Bos = aktif kutuphane klasoru)</label>
          <div class="picker-row">
            <input type="text" id="tDupFolder" placeholder="Bos birakirsaniz aktif arsiv klasoru taranir..." />
            <button type="button" class="disk" onclick="pickFolderInto('tDupFolder', 'Duplikasyon Taranacak Arsiv Klasorunu Secin')">&#x1F4C1; Gozat</button>
          </div>
        </div>
        <div class="meta-pill">Maliyet: <b>0 AI &middot; 0 API (Aninda Yerel Tarama)</b></div>
        <div class="meta-pill">Guvenlik: <b>Kalici silmez &rarr; <code>_quarantine_duplicates/</code> + <code>undo_log.json</code></b></div>
        <div class="tool-footer">
          <button type="button" id="btnDupScan" class="primary" onclick="startDuplicateScan()">&#x1F50D; 0-AI Kopya / Duplikasyon Tara</button>
        </div>
      </div>
    </div>

    <!-- 0-AI Duplikasyon Sonuc Ekrani -->
    <div id="dupResultsPanel" class="dup-panel">
      <div class="dup-head">
        <h2>&#x1F50D; 0-AI Duplikasyon Tarama Sonuclari</h2>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" id="btnDupResetSmart" onclick="resetDuplicateSmartSelection()" style="display:none;">&#x2728; Akilli Secime Don</button>
          <button type="button" onclick="closeDuplicatePanel()">Kapat</button>
        </div>
      </div>
      <div id="dupProgressWrap" style="display:none;flex-direction:column;gap:6px;">
        <div id="dupProgressMsg" style="font-size:12px;color:#BAE6FD;">Tarama hazirlaniyor...</div>
        <div class="progress-wrap">
          <div id="dupProgressFill" class="progress-fill"></div>
          <div id="dupProgressText" class="progress-label">0%</div>
        </div>
      </div>
      <div id="dupSummaryRow" class="dup-summary-row"></div>
      <div id="dupActionsBar" class="dup-actions-bar" style="display:none;">
        <span id="dupSelectionHint" style="font-size:12px;color:var(--muted);">Her grupta yesil rozetli ana dosya korunur, kirmizi rozetli kopyalar karantinaya tasinir.</span>
        <button type="button" id="btnDupQuarantineAll" class="dup-quarantine-cta" onclick="quarantineSelectedDuplicates()">
          &#x1F9F9; Tum Kopyalari Guvenli Karantinaya Al (0 dosya &middot; 0.0 MB tasarruf)
        </button>
      </div>
      <div id="dupGroupsList" class="dup-groups-list"></div>
    </div>

    <!-- Canli Islem Izleyici -->
    <div class="monitor-card">
      <div class="monitor-head">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <h2 style="margin:0;font-size:15px;">Canli Islem Izleyici</h2>
          <span id="jobStatusBadge" class="badge q-none">HAZIR</span>
        </div>
        <button type="button" id="btnStopJob" class="delete-btn" onclick="stopActiveJob()" disabled>&#x23F9;&#xFE0F; Durdur</button>
      </div>
      <div class="monitor-meta">
        <span class="meta-pill">Gorev: <b id="jmTitle">-</b></span>
        <span class="meta-pill">Aktif Model: <b id="jmModel">-</b></span>
        <span class="meta-pill">Incelenen Klasor: <b id="jmFolder">-</b></span>
        <span class="meta-pill">Tahmini Kalan (ETA): <b id="jmEta">-</b></span>
        <span class="meta-pill" style="flex:1 1 100%;">Son Islenen: <b id="jmLastItem">-</b></span>
      </div>
      <div class="progress-wrap">
        <div id="jmProgressFill" class="progress-fill"></div>
        <div id="jmProgressText" class="progress-label">0 / 0 | %0.0</div>
      </div>
      <div id="jmLogs" class="log-box">Henuz bir islem baslatilmadi. Yukaridaki kartlardan bir islem secip Baslat'a basin.</div>
    </div>
  </section>
</main>

<!-- Kalici Silme Onay Modali -->
<div id="deleteModal" class="modal-backdrop">
  <div class="modal">
    <h3>&#x26A0;&#xFE0F; Elenen Dosyalari Kalici Silme Onayi</h3>
    <div id="deleteModalBody" class="modal-list">Hesaplaniyor...</div>
    <div class="modal-actions">
      <button type="button" onclick="closeDeleteModal()">Vazgec</button>
      <button type="button" id="btnConfirmDeleteRejected" class="delete-btn" onclick="confirmDeleteRejected()">Evet, Diskten Kalici Sil</button>
    </div>
  </div>
</div>

<div id="toastStack" class="toast-stack" aria-live="polite"></div>

<script>
const CATEGORIES = {categories_json};
const DEFAULT_COLAB_MODEL = {default_colab_model_json};
const VISION_CFG_STORAGE_KEY = 'ml_vision_config_v1';
const catSelect = document.getElementById('fCategory');
for (const c of CATEGORIES) {{
  const opt = document.createElement('option');
  opt.value = c;
  opt.textContent = c;
  catSelect.appendChild(opt);
}}

let searchTimer = null;
let wasJobRunning = false;
let currentPage = 1;
let totalPages = 1;

for (const id of ['fCategory', 'fKind', 'fOrient', 'fOrigin', 'fQuality', 'fPageSize', 'fUnreviewed', 'fExcluded']) {{
  document.getElementById(id).addEventListener('change', () => {{
    currentPage = 1;
    loadItems();
  }});
}}
document.getElementById('fSearch').addEventListener('input', () => {{
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {{
    currentPage = 1;
    loadItems();
  }}, 220);
}});

function sleepMs(ms) {{
  return new Promise(resolve => setTimeout(resolve, ms));
}}

function releaseVideoLocks(rootEl) {{
  const scope = rootEl || document;
  const videos = scope.querySelectorAll('video');
  for (const v of videos) {{
    try {{
      const currSrc = v.getAttribute('src');
      if (currSrc && !v.dataset.mediaSrc) {{
        v.dataset.mediaSrc = currSrc;
      }}
      v.pause();
      v.removeAttribute('src');
      v.querySelectorAll('source').forEach(s => s.remove());
      v.load();
    }} catch (_) {{}}
  }}
}}

function restoreVideoSrc(rootEl, forcedUrl) {{
  const scope = rootEl || document;
  const videos = scope.querySelectorAll('video');
  for (const v of videos) {{
    try {{
      const nextSrc = forcedUrl || v.dataset.mediaSrc;
      if (nextSrc && !v.getAttribute('src')) {{
        v.setAttribute('src', nextSrc);
        v.dataset.mediaSrc = nextSrc;
      }}
      const box = v.closest('.media-box');
      const hint = box ? box.querySelector('.video-hint') : null;
      if (hint) hint.classList.remove('hidden');
    }} catch (_) {{}}
  }}
}}

function playCardVideo(overlayEl) {{
  const box = overlayEl.closest('.media-box');
  if (!box) return;
  const v = box.querySelector('video');
  overlayEl.classList.add('hidden');
  if (v) {{
    if (!v.getAttribute('src') && v.dataset.mediaSrc) {{
      v.setAttribute('src', v.dataset.mediaSrc);
    }}
    v.play().catch(() => {{}});
  }}
}}

function renderPager(page, pages, filteredCount, pageSize) {{
  const html = `
    <div class="pager-controls">
      <button type="button" onclick="goToPage(${{page - 1}})" ${{page <= 1 ? 'disabled' : ''}}>&#x25C0; Onceki</button>
      <span class="pager-info">Sayfa ${{page}} / ${{pages}}</span>
      <button type="button" onclick="goToPage(${{page + 1}})" ${{page >= pages ? 'disabled' : ''}}>Sonraki &#x25B6;</button>
    </div>
    <div>Toplam <b>${{filteredCount}}</b> kayit (${{pageSize}} / sayfa)</div>
  `;
  for (const id of ['pagerTop', 'pagerBottom']) {{
    const el = document.getElementById(id);
    if (!el) continue;
    if (filteredCount <= 0) {{
      el.style.display = 'none';
      el.innerHTML = '';
    }} else {{
      el.style.display = 'flex';
      el.innerHTML = html;
    }}
  }}
}}

function goToPage(nextPage) {{
  const clamped = Math.max(1, Math.min(totalPages, nextPage));
  if (clamped === currentPage) return;
  releaseVideoLocks(document);
  currentPage = clamped;
  loadItems();
  window.scrollTo({{ top: 0, behavior: 'smooth' }});
}}

function esc(s) {{
  return String(s ?? '').replace(/[&<>"']/g, m => ({{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}}[m]));
}}

function formatBytes(bytes) {{
  const b = Number(bytes || 0);
  if (b <= 0) return '0 MB';
  if (b >= 1024 * 1024 * 1024) return (b / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  return (b / (1024 * 1024)).toFixed(1) + ' MB';
}}

function switchTab(name) {{
  const isGallery = name === 'gallery';
  document.getElementById('tabGallery').classList.toggle('active', isGallery);
  document.getElementById('tabTools').classList.toggle('active', !isGallery);
  document.getElementById('tabBtnGallery').classList.toggle('active', isGallery);
  document.getElementById('tabBtnTools').classList.toggle('active', !isGallery);
}}

function toggleDestField() {{
  const mode = document.getElementById('tScanMode').value;
  document.getElementById('tScanDestWrap').style.display = mode === 'index' ? 'none' : 'flex';
}}
toggleDestField();

function getVisionConfigFromUI() {{
  return {{
    provider: document.getElementById('vpProvider').value || 'colab',
    colabUrl: document.getElementById('vpColabUrl').value.trim(),
    colabModel: document.getElementById('vpColabModel').value.trim() || DEFAULT_COLAB_MODEL,
    geminiModel: document.getElementById('tScanModel').value,
  }};
}}

function updateVisionUiState() {{
  const cfg = getVisionConfigFromUI();
  const isGeminiOnly = cfg.provider === 'gemini';
  document.getElementById('vpUrlWrap').style.opacity = isGeminiOnly ? '0.45' : '1';
  document.getElementById('vpModelWrap').style.opacity = isGeminiOnly ? '0.45' : '1';
  const lbl = cfg.provider === 'gemini'
    ? `Gemini (${{cfg.geminiModel}})`
    : (cfg.provider === 'colab_then_gemini'
        ? `Colab (${{cfg.colabModel}}) -> Gemini`
        : `Colab (${{cfg.colabModel}})`);
  const pillLbl = document.getElementById('headerVisionLabel');
  if (pillLbl) pillLbl.textContent = lbl;
}}

async function onVisionConfigChanged() {{
  const cfg = getVisionConfigFromUI();
  updateVisionUiState();
  try {{
    localStorage.setItem(VISION_CFG_STORAGE_KEY, JSON.stringify(cfg));
  }} catch (_) {{}}
  try {{
    await fetch('/api/vision-config', {{
      method: 'POST',
      headers: {{ 'Content-Type': 'application/json' }},
      body: JSON.stringify(cfg),
    }});
  }} catch (_) {{}}
}}

async function loadVisionConfigInit() {{
  let cfg = {{ provider: 'colab', colabUrl: '', colabModel: DEFAULT_COLAB_MODEL }};
  try {{
    const localRaw = localStorage.getItem(VISION_CFG_STORAGE_KEY);
    if (localRaw) {{
      const parsed = JSON.parse(localRaw);
      if (parsed && typeof parsed === 'object') cfg = {{ ...cfg, ...parsed }};
    }}
  }} catch (_) {{}}
  try {{
    const res = await fetch('/api/vision-config');
    const data = await res.json();
    if (res.ok && data && data.ok && data.config) {{
      const srv = data.config;
      if (!cfg.colabUrl && srv.colabUrl) cfg.colabUrl = srv.colabUrl;
      if (srv.provider) cfg.provider = srv.provider;
      if (srv.colabModel) cfg.colabModel = srv.colabModel;
      if (srv.geminiModel) cfg.geminiModel = srv.geminiModel;
    }}
  }} catch (_) {{}}
  document.getElementById('vpProvider').value = cfg.provider || 'colab';
  document.getElementById('vpColabUrl').value = cfg.colabUrl || '';
  document.getElementById('vpColabModel').value = cfg.colabModel || DEFAULT_COLAB_MODEL;
  if (cfg.geminiModel && document.getElementById('tScanModel')) {{
    document.getElementById('tScanModel').value = cfg.geminiModel;
  }}
  updateVisionUiState();
}}

function selectColabModelChip(name) {{
  document.getElementById('vpColabModel').value = name;
  onVisionConfigChanged();
  for (const el of document.querySelectorAll('#vpModelChips .model-chip')) {{
    el.classList.toggle('active', el.dataset.model === name);
  }}
}}

async function testColabVision() {{
  const cfg = getVisionConfigFromUI();
  const badge = document.getElementById('vpTestBadge');
  const statusText = document.getElementById('vpStatusText');
  const chipsEl = document.getElementById('vpModelChips');
  const btn = document.getElementById('btnTestVision');
  if (!cfg.colabUrl) {{
    badge.className = 'badge q-reject';
    badge.textContent = 'URL Bos';
    statusText.textContent = 'Lutfen once Colab / Ollama Sunucu URL adresini girin (orn: https://xxxx.trycloudflare.com).';
    return;
  }}
  btn.disabled = true;
  badge.className = 'badge q-review';
  badge.textContent = 'Test ediliyor...';
  statusText.textContent = 'Sunucuya baglaniliyor ve yuklu modeller cekiliyor...';
  chipsEl.innerHTML = '';
  try {{
    const res = await fetch('/api/vision/test-connection', {{
      method: 'POST',
      headers: {{ 'Content-Type': 'application/json' }},
      body: JSON.stringify({{ colabUrl: cfg.colabUrl }}),
    }});
    const data = await res.json();
    if (!res.ok || !data.ok) {{
      badge.className = 'badge q-reject';
      badge.textContent = 'Baglanti Hatasi';
      statusText.textContent = data.error || 'Sunucuya ulasilamadi.';
      return;
    }}
    const models = Array.isArray(data.models) ? data.models : [];
    badge.className = 'badge q-keep';
    badge.textContent = `Bagli (${{data.latencyMs || 0}} ms · ${{models.length}} model)`;
    statusText.textContent = models.length
      ? `Sunucu aktif (${{data.backend || 'ollama'}}). Kullanmak istediginiz modele tiklayin:`
      : `Sunucu aktif (${{data.backend || 'ollama'}}), ancak yuklu model listesi bos dondu.`;

    const dl = document.getElementById('vpModelList');
    if (dl && models.length) {{
      dl.innerHTML = models.map(m => `<option value="${{esc(m)}}"></option>`).join('');
    }}
    if (models.length && !models.includes(cfg.colabModel)) {{
      const preferred = models.find(m => /qwen4|qwen3\\.8|gemma4/i.test(m)) || models[0];
      document.getElementById('vpColabModel').value = preferred;
    }}
    const activeModel = document.getElementById('vpColabModel').value.trim();
    chipsEl.innerHTML = models.map(m =>
      `<span class="model-chip ${{m === activeModel ? 'active' : ''}}" data-model="${{esc(m)}}" onclick="selectColabModelChip('${{esc(m)}}')">${{esc(m)}}</span>`
    ).join('');
    await onVisionConfigChanged();
  }} catch (err) {{
    badge.className = 'badge q-reject';
    badge.textContent = 'Hata';
    statusText.textContent = 'Test istegi basarisiz: ' + err.message;
  }} finally {{
    btn.disabled = false;
  }}
}}

function showToast(msg, isErr) {{
  const stack = document.getElementById('toastStack');
  if (!stack) return;
  const toast = document.createElement('div');
  toast.className = 'toast' + (isErr ? ' err' : '');
  const textSpan = document.createElement('span');
  textSpan.textContent = msg;
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'toast-close';
  closeBtn.title = 'Kapat';
  closeBtn.textContent = '\u00d7';
  const removeToast = () => {{
    if (toast.isConnected) toast.remove();
  }};
  closeBtn.addEventListener('click', removeToast);
  toast.appendChild(textSpan);
  toast.appendChild(closeBtn);
  stack.appendChild(toast);
  while (stack.children.length > 4) {{
    stack.firstElementChild.remove();
  }}
  setTimeout(removeToast, isErr ? 9000 : 4500);
}}

function showBanner(msg, isErr) {{
  const el = document.getElementById('topBanner');
  if (el) {{
    el.textContent = msg;
    el.className = 'banner show' + (isErr ? ' err' : '');
  }}
  showToast(msg, Boolean(isErr));
}}

let activeLoadAbort = null;
const busyCardIds = new Set();
let lastStats = null;
let lastFolders = null;
let lastFilteredCount = 0;
let lastPageSize = 48;
const currentItemsById = new Map();

async function fetchJsonWithTimeout(url, options = {{}}, timeoutMs = 15000) {{
  const controller = new AbortController();
  const externalSignal = options.signal;
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {{
    if (externalSignal.aborted) {{
      controller.abort();
    }} else {{
      externalSignal.addEventListener('abort', onExternalAbort, {{ once: true }});
    }}
  }}
  const timerId = setTimeout(() => {{
    timedOut = true;
    controller.abort();
  }}, timeoutMs);
  try {{
    const res = await fetch(url, {{ ...options, signal: controller.signal }});
    const text = await res.text();
    let data = {{}};
    if (text && text.trim()) {{
      try {{
        data = JSON.parse(text);
      }} catch (_) {{
        throw new Error(`Sunucu gecersiz yanit dondurdu (HTTP ${{res.status}}).`);
      }}
    }}
    return {{ res, data }};
  }} catch (err) {{
    if (err && err.name === 'AbortError') {{
      if (timedOut) {{
        throw new Error(`Istek zaman asimina ugradi (${{Math.round(timeoutMs / 1000)}} sn). Sunucu terminalini kontrol edin veya tekrar deneyin.`);
      }}
      throw err;
    }}
    throw err;
  }} finally {{
    clearTimeout(timerId);
    if (externalSignal) {{
      externalSignal.removeEventListener('abort', onExternalAbort);
    }}
  }}
}}

function setCardButtonsDisabled(card, disabled) {{
  if (!card) return;
  const btns = card.querySelectorAll('.quality-actions button, .actions button');
  for (const b of btns) {{
    b.disabled = Boolean(disabled);
  }}
}}

function renderStatsAndPager() {{
  const s = lastStats || {{}};
  const f = lastFolders || {{}};
  const shownCount = document.querySelectorAll('#grid article.card').length;
  document.getElementById('statsBar').innerHTML = `
    <span class="stat-pill">Toplam: <b>${{s.total || 0}}</b> (${{formatBytes(f.totalBytes)}})</span>
    <span class="stat-pill">Resim: <b>${{s.images || 0}}</b> · Video: <b>${{s.videos || 0}}</b></span>
    <span class="stat-pill s-keep">&#x2705; Keep: <b>${{s.keep || 0}}</b></span>
    <span class="stat-pill s-review">&#x26A0;&#xFE0F; Review: <b>${{s.review || 0}}</b></span>
    <span class="stat-pill s-reject">&#x274C; Reject: <b>${{s.reject || 0}}</b></span>
    <span class="stat-pill">Gosterilen: <b>${{shownCount}} / ${{Math.max(0, lastFilteredCount)}}</b></span>
  `;
  totalPages = Math.max(1, Math.ceil(Math.max(0, lastFilteredCount) / Math.max(1, lastPageSize)));
  currentPage = Math.min(currentPage, totalPages);
  renderPager(currentPage, totalPages, Math.max(0, lastFilteredCount), lastPageSize);
}}

function itemMatchesActiveFilters(item) {{
  if (!item) return false;
  const fQuality = document.getElementById('fQuality').value;
  const fUnrev = document.getElementById('fUnreviewed').checked;
  let fIncExcl = document.getElementById('fExcluded').checked;
  if (fQuality === 'reject') fIncExcl = true;
  if (!fIncExcl && item.excluded) return false;
  if (fQuality && String(item.qualityVerdict || '').toLowerCase() !== fQuality) return false;
  if (fUnrev && item.reviewed) return false;
  return true;
}}

function updateCardDomInPlace(card, item) {{
  if (!card || !item) return;
  card.classList.toggle('reviewed', Boolean(item.reviewed));
  card.classList.toggle('excluded', Boolean(item.excluded));
  const qm = qualityMeta(item);
  const qBadge = card.querySelector('.badges-bottom .badge');
  if (qBadge) {{
    qBadge.className = 'badge ' + qm.cls;
    qBadge.textContent = qm.label;
  }}
  const reasonsRow = card.querySelector('.reasons-row');
  const reasons = Array.isArray(item.qualityReasons) ? item.qualityReasons : [];
  if (reasons.length === 0) {{
    if (reasonsRow) reasonsRow.remove();
  }} else {{
    const reasonChipCls = item.qualityVerdict === 'review' ? 'reason-chip warn' : 'reason-chip';
    const html = reasons.map(r => `<span class="${{reasonChipCls}}">${{esc(r)}}</span>`).join('');
    if (reasonsRow) {{
      reasonsRow.innerHTML = html;
    }} else {{
      const pathLine = card.querySelector('.path-line');
      if (pathLine) {{
        const div = document.createElement('div');
        div.className = 'reasons-row';
        div.innerHTML = html;
        pathLine.insertAdjacentElement('afterend', div);
      }}
    }}
  }}
  const exclBtn = card.querySelector('.actions button.danger');
  if (exclBtn) {{
    exclBtn.textContent = item.excluded ? 'Geri Al' : 'Gizle / Cikar';
    exclBtn.setAttribute('onclick', `toggleExclude('${{esc(item.id)}}', ${{item.excluded ? 'false' : 'true'}}, this)`);
  }}
}}

function applyCardMutationInPlace(id, kind, updatedItem, freedBytes) {{
  const prevItem = currentItemsById.get(id);
  const card = document.querySelector(`article[data-id="${{CSS.escape(id)}}"]`);

  if (lastStats && prevItem) {{
    const prevVerdict = String(prevItem.qualityVerdict || '').toLowerCase();
    if (kind === 'delete') {{
      lastStats.total = Math.max(0, (lastStats.total || 0) - 1);
      if (prevItem.mediaKind === 'video') lastStats.videos = Math.max(0, (lastStats.videos || 0) - 1);
      else lastStats.images = Math.max(0, (lastStats.images || 0) - 1);
      if (prevVerdict === 'keep' || prevVerdict === 'review' || prevVerdict === 'reject') {{
        lastStats[prevVerdict] = Math.max(0, (lastStats[prevVerdict] || 0) - 1);
      }}
      if (prevItem.excluded) lastStats.excluded = Math.max(0, (lastStats.excluded || 0) - 1);
      if (prevItem.reviewed) lastStats.reviewed = Math.max(0, (lastStats.reviewed || 0) - 1);
      if (lastFolders && Number(freedBytes) > 0) {{
        lastFolders.totalBytes = Math.max(0, (lastFolders.totalBytes || 0) - Number(freedBytes));
      }}
    }} else if (updatedItem) {{
      const nextVerdict = String(updatedItem.qualityVerdict || '').toLowerCase();
      if (prevVerdict !== nextVerdict) {{
        if (prevVerdict === 'keep' || prevVerdict === 'review' || prevVerdict === 'reject') {{
          lastStats[prevVerdict] = Math.max(0, (lastStats[prevVerdict] || 0) - 1);
        }}
        if (nextVerdict === 'keep' || nextVerdict === 'review' || nextVerdict === 'reject') {{
          lastStats[nextVerdict] = (lastStats[nextVerdict] || 0) + 1;
        }}
      }}
      if (!prevItem.reviewed && updatedItem.reviewed) lastStats.reviewed = (lastStats.reviewed || 0) + 1;
      if (Boolean(prevItem.excluded) !== Boolean(updatedItem.excluded)) {{
        lastStats.excluded = Math.max(0, (lastStats.excluded || 0) + (updatedItem.excluded ? 1 : -1));
      }}
    }}
  }}

  if (kind === 'delete' || (updatedItem && !itemMatchesActiveFilters(updatedItem))) {{
    currentItemsById.delete(id);
    if (card) {{
      releaseVideoLocks(card);
      card.remove();
    }}
    lastFilteredCount = Math.max(0, lastFilteredCount - 1);
    renderStatsAndPager();
    const grid = document.getElementById('grid');
    const remainingCards = grid.querySelectorAll('article.card').length;
    if (remainingCards === 0) {{
      if (lastFilteredCount > 0) {{
        loadItems();
      }} else {{
        grid.innerHTML = '<div class="empty">Bu filtrelere uygun medya kaydi bulunamadi.</div>';
      }}
    }}
  }} else if (updatedItem) {{
    const merged = {{ ...(prevItem || {{}}), ...updatedItem }};
    currentItemsById.set(id, merged);
    updateCardDomInPlace(card, merged);
    renderStatsAndPager();
  }}
}}

function qualityMeta(item) {{
  const v = String(item.qualityVerdict || '').toLowerCase();
  const sc = Number.isFinite(Number(item.qualityScore)) ? Number(item.qualityScore) : null;
  if (v === 'keep') return {{ cls: 'q-keep', label: `${{sc !== null ? sc + '/10 · ' : ''}}KEEP` }};
  if (v === 'review') return {{ cls: 'q-review', label: `${{sc !== null ? sc + '/10 · ' : ''}}REVIEW` }};
  if (v === 'reject') return {{ cls: 'q-reject', label: `${{sc !== null ? sc + '/10 · ' : ''}}REJECT` }};
  return {{ cls: 'q-none', label: 'PUANSIZ' }};
}}

async function loadItems() {{
  if (activeLoadAbort) {{
    try {{ activeLoadAbort.abort(); }} catch (_) {{}}
  }}
  const reqAbort = new AbortController();
  activeLoadAbort = reqAbort;

  releaseVideoLocks(document);
  const params = new URLSearchParams();
  const q = document.getElementById('fSearch').value.trim();
  const cat = document.getElementById('fCategory').value;
  const kind = document.getElementById('fKind').value;
  const orient = document.getElementById('fOrient').value;
  const origin = document.getElementById('fOrigin').value;
  const quality = document.getElementById('fQuality').value;
  const pageSize = parseInt(document.getElementById('fPageSize').value || '48', 10) || 48;
  params.set('page', String(currentPage));
  params.set('pageSize', String(pageSize));
  if (q) params.set('q', q);
  if (cat) params.set('category', cat);
  if (kind) params.set('mediaKind', kind);
  if (orient) params.set('orientation', orient);
  if (origin) params.set('originGuess', origin);
  if (quality) params.set('quality', quality);
  if (document.getElementById('fUnreviewed').checked) params.set('unreviewed', '1');
  if (document.getElementById('fExcluded').checked) params.set('includeExcluded', '1');

  let data;
  try {{
    const out = await fetchJsonWithTimeout('/api/items?' + params.toString(), {{ signal: reqAbort.signal }}, 15000);
    if (activeLoadAbort !== reqAbort) return;
    if (!out.res.ok || !out.data.ok) {{
      throw new Error(out.data.error || `Liste alinamadi (HTTP ${{out.res.status}})`);
    }}
    data = out.data;
  }} catch (err) {{
    if (err && err.name === 'AbortError') return;
    showBanner('Liste yukleme hatasi: ' + err.message, true);
    return;
  }}

  const s = data.stats || {{}};
  const f = data.folders || {{}};
  lastStats = {{ ...s }};
  lastFolders = {{ ...f }};
  lastFilteredCount = Number(data.filteredCount || 0);
  lastPageSize = Number(data.pageSize || pageSize);
  currentPage = Number(data.page || 1);
  totalPages = Math.max(1, Number(data.totalPages || 1));

  const activeFolders = f.activeFolders || [];
  const folderStrip = document.getElementById('folderStrip');
  if (activeFolders.length === 0) {{
    folderStrip.innerHTML = '<span>Kutuphane henuz bos. "Tarama &amp; Bakim Araclari" sekmesinden bir klasor tarayin.</span>';
  }} else {{
    const chips = activeFolders.slice(0, 4).map(
      x => `<span class="folder-chip" title="${{esc(x.path)}}">&#x1F4C2; ${{esc(x.path)}} (${{x.count}})</span>`
    ).join('');
    const more = activeFolders.length > 4 ? `<span class="folder-chip">+${{activeFolders.length - 4}} klasor daha</span>` : '';
    folderStrip.innerHTML = `<span>Arsiv Klasorleri:</span> ${{chips}} ${{more}}`;
    const dupInput = document.getElementById('tDupFolder');
    if (dupInput && !dupInput.value.trim() && activeFolders[0] && activeFolders[0].path) {{
      dupInput.value = activeFolders[0].path;
    }}
  }}

  currentItemsById.clear();
  const grid = document.getElementById('grid');
  if (!data.items || data.items.length === 0) {{
    grid.innerHTML = '<div class="empty">Bu filtrelere uygun medya kaydi bulunamadi.</div>';
    renderStatsAndPager();
    return;
  }}

  for (const item of data.items) {{
    currentItemsById.set(item.id, item);
  }}

  grid.innerHTML = data.items.map(item => {{
    const mediaVer = encodeURIComponent(item.filename || item.id);
    const mediaUrl = `/media/${{encodeURIComponent(item.id)}}?v=${{mediaVer}}`;
    const mediaEl = item.mediaKind === 'video'
      ? `<video controls preload="none" src="${{mediaUrl}}" onplay="const h=this.parentElement.querySelector('.video-hint');if(h)h.classList.add('hidden');"></video>
         <div class="video-hint" onclick="playCardVideo(this)"><span class="video-hint-pill">&#x1F3AC; Video — Oynatmak icin tiklayin</span></div>`
      : `<img loading="lazy" decoding="async" src="${{mediaUrl}}" alt="${{esc(item.titleTr)}}" />`;
    const durTag = item.durationSec ? ` · ${{item.durationSec}}s` : '';
    const catOptions = CATEGORIES.map(c => `<option value="${{esc(c)}}" ${{c === item.category ? 'selected' : ''}}>${{esc(c)}}</option>`).join('');
    const cardCls = `card ${{item.reviewed ? 'reviewed' : ''}} ${{item.excluded ? 'excluded' : ''}}`;
    const qm = qualityMeta(item);
    const reasons = Array.isArray(item.qualityReasons) ? item.qualityReasons : [];
    const reasonChipCls = item.qualityVerdict === 'review' ? 'reason-chip warn' : 'reason-chip';
    const reasonsHtml = reasons.length
      ? `<div class="reasons-row">${{reasons.map(r => `<span class="${{reasonChipCls}}">${{esc(r)}}</span>`).join('')}}</div>`
      : '';
    const isOrig = Boolean(item.isOriginal);
    const deleteBtnHtml = isOrig
      ? `<span class="badge orig-lock" title="Orijinal kaynak klasorundeki dosya guvenlik icin silinemez">Orijinal Korunuyor</span>`
      : `<button type="button" class="delete-btn" onclick="deleteSingleCopy('${{esc(item.id)}}', '${{esc(item.filename || item.cleanName)}}', this)">&#x1F5D1;&#xFE0F; Kopyayi Sil</button>`;

    return `
      <article class="${{cardCls}}" data-id="${{esc(item.id)}}">
        <div class="media-box">
          ${{mediaEl}}
          <div class="badges">
            <span class="badge">${{item.mediaKind === 'video' ? 'VIDEO' : 'RESIM'}} · ${{item.width || 0}}x${{item.height || 0}}${{durTag}}</span>
            <span class="badge ${{item.originGuess === 'ai' ? 'ai' : 'real'}}">${{item.originGuess === 'ai' ? 'YZ' : 'GERCEK'}}${{item.reviewed ? ' · OK' : ''}}</span>
          </div>
          <div class="badges-bottom">
            <span class="badge ${{qm.cls}}">${{esc(qm.label)}}</span>
          </div>
        </div>
        <div class="card-body">
          <div class="path-line" title="${{esc(item.path)}}">${{esc(item.path)}}</div>
          ${{reasonsHtml}}
          <div class="quality-actions">
            <button type="button" class="keep-btn" onclick="setQuality('${{esc(item.id)}}', 'keep', ${{Number(item.qualityScore) || 0}}, this)">Kurtar &amp; Onayla</button>
            <button type="button" class="reject-btn" onclick="setQuality('${{esc(item.id)}}', 'reject', ${{Number(item.qualityScore) || 0}}, this)">Kalitesiz Isaretle (Ele)</button>
            ${{deleteBtnHtml}}
          </div>
          <div class="field">
            <label>Baslik (TR)</label>
            <input type="text" class="in-titleTr" value="${{esc(item.titleTr)}}" />
          </div>
          <div class="field-row">
            <div class="field">
              <label>Temiz Dosya Adi</label>
              <input type="text" class="in-cleanName" value="${{esc(item.cleanName)}}" />
            </div>
            <div class="field">
              <label>Kategori</label>
              <select class="in-category">${{catOptions}}</select>
            </div>
          </div>
          <div class="field-row">
            <div class="field">
              <label>Donem (Era)</label>
              <input type="text" class="in-era" value="${{esc(item.era)}}" />
            </div>
            <div class="field">
              <label>Koken</label>
              <select class="in-originGuess">
                <option value="real" ${{item.originGuess !== 'ai' ? 'selected' : ''}}>Gercek (real)</option>
                <option value="ai" ${{item.originGuess === 'ai' ? 'selected' : ''}}>Yapay Zeka (ai)</option>
              </select>
            </div>
          </div>
          <div class="field">
            <label>Etiketler (TR - virgulle)</label>
            <input type="text" class="in-tagsTr" value="${{esc((item.tagsTr || []).join(', '))}}" />
          </div>
          <div class="field">
            <label>Etiketler (EN - virgulle)</label>
            <input type="text" class="in-tagsEn" value="${{esc((item.tagsEn || []).join(', '))}}" />
          </div>
          <div class="field">
            <label>Aciklama (TR)</label>
            <textarea rows="2" class="in-descriptionTr">${{esc(item.descriptionTr || '')}}</textarea>
          </div>
          <div class="actions">
            <button type="button" class="primary" onclick="saveCard('${{esc(item.id)}}', false)">Kaydet</button>
            <button type="button" class="disk" onclick="saveCard('${{esc(item.id)}}', true)">Diskte Adi/Kategoriyi Guncelle</button>
            <button type="button" class="danger" onclick="toggleExclude('${{esc(item.id)}}', ${{item.excluded ? 'false' : 'true'}}, this)">
              ${{item.excluded ? 'Geri Al' : 'Gizle / Cikar'}}
            </button>
          </div>
          <div class="status-msg"></div>
        </div>
      </article>
    `;
  }}).join('');
  renderStatsAndPager();
}}

async function setQuality(id, verdict, currentScore, btnEl) {{
  if (busyCardIds.has(id)) return;
  busyCardIds.add(id);
  const card = document.querySelector(`article[data-id="${{CSS.escape(id)}}"]`);
  const origLabel = btnEl ? btnEl.textContent : '';
  setCardButtonsDisabled(card, true);
  if (btnEl) {{
    btnEl.textContent = verdict === 'keep' ? 'Onaylaniyor...' : 'Eleniyor...';
  }}
  const payload = verdict === 'keep'
    ? {{
        qualityVerdict: 'keep',
        qualityScore: Math.max(8, Number.isFinite(currentScore) ? currentScore : 8),
        qualityReasons: [],
        excluded: false,
        reviewed: true,
      }}
    : {{
        qualityVerdict: 'reject',
        qualityScore: 2,
        qualityReasons: ['manuel_kalitesiz'],
        excluded: true,
        reviewed: true,
      }};
  try {{
    const {{ res, data }} = await fetchJsonWithTimeout(
      '/api/items/' + encodeURIComponent(id),
      {{
        method: 'POST',
        headers: {{ 'Content-Type': 'application/json' }},
        body: JSON.stringify(payload),
      }},
      15000
    );
    if (!res.ok || !data.ok) throw new Error(data.error || `Kalite guncelleme hatasi (HTTP ${{res.status}})`);
    showBanner(
      verdict === 'keep'
        ? 'Kayit kurtarildi ve onaylandi (keep, aktif).'
        : 'Kayit kalitesiz (reject) olarak isaretlendi ve gizlendi.',
      false
    );
    applyCardMutationInPlace(id, 'update', data.item || payload, 0);
  }} catch (err) {{
    showBanner('Hata: ' + err.message, true);
  }} finally {{
    busyCardIds.delete(id);
    if (card && card.isConnected) {{
      setCardButtonsDisabled(card, false);
      if (btnEl) btnEl.textContent = origLabel || (verdict === 'keep' ? 'Kurtar & Onayla' : 'Kalitesiz Isaretle (Ele)');
    }}
  }}
}}

async function deleteSingleCopy(id, filename, btnEl) {{
  if (busyCardIds.has(id) || (btnEl && btnEl.disabled)) return;
  if (!confirm(`"${{filename}}" dosyasinin tasnif edilmis KOPYASI diskten ve kutuphaneden kalici olarak silinecek.\\n(Orijinal yedek klasorunuze dokunulmaz.)\\nDevam edilsin mi?`)) {{
    return;
  }}
  busyCardIds.add(id);
  const card = document.querySelector(`article[data-id="${{CSS.escape(id)}}"]`);
  const statusEl = card ? card.querySelector('.status-msg') : null;
  const origLabel = btnEl ? btnEl.textContent : '';
  setCardButtonsDisabled(card, true);
  if (btnEl) {{
    btnEl.disabled = true;
    btnEl.textContent = 'Siliniyor...';
  }}
  if (statusEl) {{
    statusEl.className = 'status-msg';
    statusEl.textContent = 'Video/dosya baglantisi kapatilip siliniyor...';
  }}
  try {{
    if (card) {{
      releaseVideoLocks(card);
    }}
    await sleepMs(100);
    const {{ res, data }} = await fetchJsonWithTimeout(
      '/api/items/' + encodeURIComponent(id) + '/delete',
      {{
        method: 'POST',
        headers: {{ 'Content-Type': 'application/json' }},
        body: '{{}}',
      }},
      15000
    );
    if (!res.ok || !data.ok) throw new Error(data.error || `Silme hatasi (HTTP ${{res.status}})`);
    showBanner(`Silindi: ${{filename}} (${{formatBytes(data.freedBytes)}} bosaltildi).`, false);
    applyCardMutationInPlace(id, 'delete', null, data.freedBytes || 0);
  }} catch (err) {{
    const errMsg = (err && err.message) ? err.message : String(err || 'Bilinmeyen silme hatasi');
    showBanner(`Silme hatasi (${{filename}}): ${{errMsg}}`, true);
    if (statusEl && statusEl.isConnected) {{
      statusEl.className = 'status-msg err';
      statusEl.textContent = 'Silme hatasi: ' + errMsg;
    }}
    if (card && card.isConnected) {{
      restoreVideoSrc(card);
    }}
  }} finally {{
    busyCardIds.delete(id);
    if (card && card.isConnected) {{
      setCardButtonsDisabled(card, false);
      if (btnEl) {{
        btnEl.disabled = false;
        btnEl.textContent = origLabel || 'Kopyayi Sil';
      }}
    }}
  }}
}}

async function quarantineRejected() {{
  if (!confirm('Tasnif edilmis klasordeki tum "reject" (elenen) dosyalar _ELENENLER altina tasinacak. Hicbir dosya silinmez ve tek tikla geri alinabilir. Devam edilsin mi?')) {{
    return;
  }}
  const btn = document.getElementById('btnQuarantine');
  btn.disabled = true;
  try {{
    releaseVideoLocks(document);
    await sleepMs(100);
    const {{ res, data }} = await fetchJsonWithTimeout(
      '/api/quarantine-rejected',
      {{
        method: 'POST',
        headers: {{ 'Content-Type': 'application/json' }},
        body: '{{}}',
      }},
      30000
    );
    if (!res.ok || !data.ok) throw new Error(data.error || 'Karantina hatasi');
    showBanner(
      `_ELENENLER karantina tamamlandi — Tasinan: ${{data.movedCount ?? data.moved ?? 0}}, Zaten karantinada: ${{data.skippedAlreadyQuarantined ?? data.alreadyQuarantined ?? 0}}, Orijinal (korundu): ${{data.skippedOriginal || 0}}`,
      false
    );
    loadItems();
  }} catch (err) {{
    showBanner('Karantina hatasi: ' + err.message, true);
  }} finally {{
    btn.disabled = false;
  }}
}}

async function openDeleteRejectedModal() {{
  const modal = document.getElementById('deleteModal');
  const body = document.getElementById('deleteModalBody');
  const confirmBtn = document.getElementById('btnConfirmDeleteRejected');
  body.textContent = 'Silinecek dosyalar hesaplaniyor...';
  confirmBtn.disabled = true;
  modal.classList.add('show');

  try {{
    const {{ res, data }} = await fetchJsonWithTimeout(
      '/api/delete-rejected',
      {{
        method: 'POST',
        headers: {{ 'Content-Type': 'application/json' }},
        body: JSON.stringify({{ dryRun: true }}),
      }},
      15000
    );
    if (!res.ok || !data.ok) throw new Error(data.error || 'Onizleme hatasi');

    const cnt = data.deletableCount || 0;
    const sz = formatBytes(data.deletableBytes || 0);
    const skipped = data.skippedOriginal || 0;
    const folders = (data.folders || []).map(x => `<li><code>${{esc(x.path)}}</code> (${{x.count}} dosya)</li>`).join('');

    if (cnt === 0) {{
      body.innerHTML = `
        <p style="margin:0;">Silinebilecek (tasnif edilmis kopya) <b>reject</b> dosya bulunamadi.</p>
        ${{skipped > 0 ? `<p style="margin:8px 0 0;color:#BAE6FD;">Not: ${{skipped}} adet elenen kayit orijinal klasorde oldugu icin guvenlik nedeniyle korunuyor.</p>` : ''}}
      `;
      confirmBtn.disabled = true;
    }} else {{
      body.innerHTML = `
        <p style="margin:0 0 8px;"><b>${{cnt}} adet</b> elenmis kopya dosya (<b>${{sz}}</b>) diskten ve kutuphaneden <b>KALICI</b> olarak silinecek:</p>
        <ul style="margin:0 0 8px 18px;padding:0;">${{folders}}</ul>
        <p style="margin:0;color:#BAE6FD;">Guvenlik garantisi: Yalnizca tasnif edilmis kopyalar silinir. Orijinal yedek klasorunuzdeki <b>${{skipped}}</b> dosya kesinlikle korunur.</p>
      `;
      confirmBtn.disabled = false;
    }}
  }} catch (err) {{
    body.textContent = 'Hata: ' + err.message;
  }}
}}

function closeDeleteModal() {{
  document.getElementById('deleteModal').classList.remove('show');
}}

async function confirmDeleteRejected() {{
  const confirmBtn = document.getElementById('btnConfirmDeleteRejected');
  if (confirmBtn.disabled) return;
  confirmBtn.disabled = true;
  const prevTxt = confirmBtn.textContent;
  confirmBtn.textContent = 'Siliniyor...';
  try {{
    releaseVideoLocks(document);
    await sleepMs(100);
    const {{ res, data }} = await fetchJsonWithTimeout(
      '/api/delete-rejected',
      {{
        method: 'POST',
        headers: {{ 'Content-Type': 'application/json' }},
        body: JSON.stringify({{ dryRun: false }}),
      }},
      30000
    );
    if (!res.ok || !data.ok) throw new Error(data.error || 'Toplu silme hatasi');
    closeDeleteModal();
    const lockNote = data.lockedErrors ? `, Kilitli atlanan: ${{data.lockedErrors}}` : '';
    showBanner(
      `Kalici temizlik tamamlandi — Silinen: ${{data.deletedCount || 0}} dosya (${{formatBytes(data.freedBytes)}}), Orijinal korunan: ${{data.skippedOriginal || 0}}${{lockNote}}.`,
      false
    );
    loadItems();
  }} catch (err) {{
    showBanner('Toplu silme hatasi: ' + err.message, true);
  }} finally {{
    confirmBtn.disabled = false;
    confirmBtn.textContent = prevTxt;
  }}
}}

async function runUndoAction() {{
  if (!confirm('undo_log.json kayitlarina gore son tasima / karantina islemleri eski klasor ve isimlerine geri alinacak. Devam edilsin mi?')) {{
    return;
  }}
  const btn = document.getElementById('btnUndo');
  btn.disabled = true;
  try {{
    releaseVideoLocks(document);
    await sleepMs(100);
    const {{ res, data }} = await fetchJsonWithTimeout(
      '/api/undo',
      {{
        method: 'POST',
        headers: {{ 'Content-Type': 'application/json' }},
        body: '{{}}',
      }},
      30000
    );
    if (!res.ok || !data.ok) throw new Error(data.error || 'Geri alma hatasi');
    showBanner(`Geri alma tamamlandi — Eski yerine donen: ${{data.restored || 0}} dosya, Atlanan: ${{data.skipped || 0}}.`, false);
    loadItems();
  }} catch (err) {{
    showBanner('Geri alma hatasi: ' + err.message, true);
  }} finally {{
    btn.disabled = false;
  }}
}}

async function saveCard(id, renameOnDisk) {{
  if (busyCardIds.has(id)) return;
  const card = document.querySelector(`article[data-id="${{CSS.escape(id)}}"]`);
  if (!card) return;
  busyCardIds.add(id);
  setCardButtonsDisabled(card, true);
  const statusEl = card.querySelector('.status-msg');
  statusEl.className = 'status-msg';
  statusEl.textContent = 'Kaydediliyor...';

  const payload = {{
    titleTr: card.querySelector('.in-titleTr').value.trim(),
    cleanName: card.querySelector('.in-cleanName').value.trim(),
    category: card.querySelector('.in-category').value,
    era: card.querySelector('.in-era').value.trim(),
    originGuess: card.querySelector('.in-originGuess').value,
    tagsTr: card.querySelector('.in-tagsTr').value,
    tagsEn: card.querySelector('.in-tagsEn').value,
    descriptionTr: card.querySelector('.in-descriptionTr').value.trim(),
    reviewed: true,
    renameOnDisk: Boolean(renameOnDisk),
  }};

  try {{
    if (renameOnDisk) {{
      releaseVideoLocks(card);
      await sleepMs(100);
    }}
    const {{ res, data }} = await fetchJsonWithTimeout(
      '/api/items/' + encodeURIComponent(id),
      {{
        method: 'POST',
        headers: {{ 'Content-Type': 'application/json' }},
        body: JSON.stringify(payload),
      }},
      15000
    );
    if (!res.ok || !data.ok) throw new Error(data.error || `Kayit hatasi (HTTP ${{res.status}})`);
    card.classList.add('reviewed');
    if (data.item) {{
      currentItemsById.set(id, {{ ...(currentItemsById.get(id) || {{}}), ...data.item }});
      card.querySelector('.in-cleanName').value = data.item.cleanName || '';
      const pathEl = card.querySelector('.path-line');
      if (pathEl && data.item.path) {{
        pathEl.textContent = data.item.path;
        pathEl.title = data.item.path;
      }}
      if (renameOnDisk) {{
        const freshVer = encodeURIComponent(data.item.filename || Date.now());
        restoreVideoSrc(card, `/media/${{encodeURIComponent(id)}}?v=${{freshVer}}`);
      }}
    }}
    statusEl.textContent = data.renamedOnDisk
      ? 'Kaydedildi ve diskte guncellendi (undo_log.json kaydedildi).'
      : 'Kaydedildi ve incelendi olarak isaretlendi.';
  }} catch (err) {{
    statusEl.className = 'status-msg err';
    statusEl.textContent = 'Hata: ' + err.message;
    showBanner('Kayit hatasi: ' + err.message, true);
    if (renameOnDisk && card && card.isConnected) {{
      restoreVideoSrc(card);
    }}
  }} finally {{
    busyCardIds.delete(id);
    if (card && card.isConnected) {{
      setCardButtonsDisabled(card, false);
    }}
  }}
}}

async function toggleExclude(id, nextExcluded, btnEl) {{
  if (busyCardIds.has(id)) return;
  busyCardIds.add(id);
  const card = document.querySelector(`article[data-id="${{CSS.escape(id)}}"]`);
  setCardButtonsDisabled(card, true);
  try {{
    const {{ res, data }} = await fetchJsonWithTimeout(
      '/api/items/' + encodeURIComponent(id),
      {{
        method: 'POST',
        headers: {{ 'Content-Type': 'application/json' }},
        body: JSON.stringify({{ excluded: nextExcluded }}),
      }},
      15000
    );
    if (!res.ok || !data.ok) throw new Error(data.error || `Guncelleme hatasi (HTTP ${{res.status}})`);
    applyCardMutationInPlace(id, 'update', data.item || {{ excluded: nextExcluded }}, 0);
  }} catch (err) {{
    showBanner('Hata: ' + err.message, true);
  }} finally {{
    busyCardIds.delete(id);
    if (card && card.isConnected) {{
      setCardButtonsDisabled(card, false);
    }}
  }}
}}

// === SEKME 2: KLASOR SECICI & CANLI ISLEM YONETICISI ===
async function pickFolderInto(inputId, title) {{
  try {{
    const res = await fetch('/api/pick-folder', {{
      method: 'POST',
      headers: {{ 'Content-Type': 'application/json' }},
      body: JSON.stringify({{ title }}),
    }});
    const data = await res.json();
    if (!res.ok || !data.ok) {{
      showBanner(data.error || 'Klasor secici acilamadi. Yolu elle yapistirabilirsiniz.', true);
      return;
    }}
    if (!data.cancelled && data.path) {{
      document.getElementById(inputId).value = data.path;
    }}
  }} catch (err) {{
    showBanner('Klasor secici hatasi: ' + err.message, true);
  }}
}}

async function startJob(payload) {{
  try {{
    const res = await fetch('/api/jobs/start', {{
      method: 'POST',
      headers: {{ 'Content-Type': 'application/json' }},
      body: JSON.stringify(payload),
    }});
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Islem baslatilamadi');
    showBanner('Islem arka planda baslatildi. Canli ilerleme asagida guncelleniyor.', false);
    pollJobStatus();
  }} catch (err) {{
    showBanner('Islem baslatma hatasi: ' + err.message, true);
  }}
}}

function startScanJob() {{
  const vcfg = getVisionConfigFromUI();
  onVisionConfigChanged();
  startJob({{
    type: 'scan',
    source: document.getElementById('tScanSource').value.trim(),
    mode: document.getElementById('tScanMode').value,
    dest: document.getElementById('tScanDest').value.trim(),
    model: document.getElementById('tScanModel').value,
    limit: document.getElementById('tScanLimit').value.trim(),
    mediaFilter: document.getElementById('tScanMediaFilter').value,
    scanScope: document.getElementById('tScanScope').value,
    organizeFiles: document.getElementById('tScanOrganize').checked,
    provider: vcfg.provider,
    colabUrl: vcfg.colabUrl,
    colabModel: vcfg.colabModel,
  }});
}}

function startFixNamesJob() {{
  startJob({{ type: 'fix-names' }});
}}

function startAuditJob() {{
  const vcfg = getVisionConfigFromUI();
  onVisionConfigChanged();
  startJob({{
    type: 'audit-quality',
    model: document.getElementById('tAuditModel').value,
    provider: vcfg.provider,
    colabUrl: vcfg.colabUrl,
    colabModel: vcfg.colabModel,
  }});
}}

async function stopActiveJob() {{
  const btn = document.getElementById('btnStopJob');
  btn.disabled = true;
  try {{
    await fetch('/api/jobs/stop', {{
      method: 'POST',
      headers: {{ 'Content-Type': 'application/json' }},
      body: '{{}}',
    }});
    pollJobStatus();
  }} catch (err) {{
    showBanner('Durdurma hatasi: ' + err.message, true);
  }}
}}

async function pollJobStatus() {{
  try {{
    const res = await fetch('/api/job-status');
    const st = await res.json();
    if (!st || !st.ok) return;

    const running = Boolean(st.running);
    document.getElementById('toolsLiveDot').classList.toggle('on', running);
    document.getElementById('miniJobPill').classList.toggle('show', running);
    if (running) {{
      document.getElementById('miniJobText').textContent =
        `${{st.jobTitle || 'Islem'}} · ${{st.progressDone || 0}}/${{st.progressTotal || 0}} (%${{(st.progressPercent || 0).toFixed(1)}})`;
    }}

    for (const b of document.querySelectorAll('.job-start-btn')) {{
      b.disabled = running;
    }}
    document.getElementById('btnStopJob').disabled = !running;

    const badge = document.getElementById('jobStatusBadge');
    const statusMap = {{
      idle: ['HAZIR', 'q-none'],
      running: ['CALISIYOR', 'q-review'],
      completed: ['TAMAMLANDI', 'q-keep'],
      stopped: ['DURDURULDU', 'q-none'],
      failed: ['HATA', 'q-reject'],
    }};
    const [stLabel, stCls] = statusMap[st.status] || ['HAZIR', 'q-none'];
    badge.textContent = stLabel;
    badge.className = 'badge ' + stCls;

    document.getElementById('jmTitle').textContent = st.jobTitle || '-';
    document.getElementById('jmModel').textContent = st.model || '-';
    document.getElementById('jmFolder').textContent = st.folder || '-';
    document.getElementById('jmEta').textContent = st.eta || '-';
    const lastEl = document.getElementById('jmLastItem');
    if (lastEl) lastEl.textContent = st.lastItem || '-';

    const pct = Math.max(0, Math.min(100, Number(st.progressPercent || 0)));
    document.getElementById('jmProgressFill').style.width = pct + '%';
    document.getElementById('jmProgressText').textContent =
      `${{st.progressDone || 0}} / ${{st.progressTotal || 0}} | %${{pct.toFixed(1)}}`;

    const logBox = document.getElementById('jmLogs');
    if (Array.isArray(st.logs) && st.logs.length > 0) {{
      const nearBottom = (logBox.scrollHeight - logBox.scrollTop - logBox.clientHeight) < 48;
      logBox.textContent = st.logs.join('\\n');
      if (nearBottom || running) {{
        logBox.scrollTop = logBox.scrollHeight;
      }}
    }}

    if (wasJobRunning && !running) {{
      loadItems();
      if (st.status === 'completed') {{
        showBanner(`Islem tamamlandi: ${{st.jobTitle}}. Galeri otomatik yenilendi.`, false);
      }}
    }}
    wasJobRunning = running;
  }} catch (_) {{
    // Sunucu gecici mesgul olabilir
  }}
}}

// === 0-AI DUPLIKASYON TARAMA & GUVENLI KARANTINA ===
let dupScanData = null;
let dupSelectedPaths = new Set();
let dupPollTimer = null;

function closeDuplicatePanel() {{
  document.getElementById('dupResultsPanel').classList.remove('show');
}}

function formatBytesPrecise(bytes) {{
  const b = Number(bytes || 0);
  if (b <= 0) return '0.0 MB';
  if (b >= 1024 * 1024 * 1024) return (b / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  if (b >= 1024 * 1024) return (b / (1024 * 1024)).toFixed(1) + ' MB';
  return (b / 1024).toFixed(0) + ' KB';
}}

function initSmartDuplicateSelection(data) {{
  dupSelectedPaths = new Set();
  if (!data || !Array.isArray(data.groups)) return;
  for (const grp of data.groups) {{
    for (const it of (grp.items || [])) {{
      if (!it.isWinner && it.path) {{
        dupSelectedPaths.add(it.path);
      }}
    }}
  }}
}}

function resetDuplicateSmartSelection() {{
  if (!dupScanData) return;
  initSmartDuplicateSelection(dupScanData);
  renderDuplicateResults();
}}

function toggleDuplicateSelection(idxGroup, idxItem) {{
  if (!dupScanData || !dupScanData.groups || !dupScanData.groups[idxGroup]) return;
  const item = (dupScanData.groups[idxGroup].items || [])[idxItem];
  if (!item || !item.path) return;
  if (dupSelectedPaths.has(item.path)) {{
    dupSelectedPaths.delete(item.path);
  }} else {{
    dupSelectedPaths.add(item.path);
  }}
  renderDuplicateResults();
}}

function makeDuplicateWinner(idxGroup, idxItem) {{
  if (!dupScanData || !dupScanData.groups || !dupScanData.groups[idxGroup]) return;
  const items = dupScanData.groups[idxGroup].items || [];
  const chosen = items[idxItem];
  if (!chosen || !chosen.path) return;
  for (const it of items) {{
    if (!it.path) continue;
    if (it.path === chosen.path) {{
      dupSelectedPaths.delete(it.path);
    }} else {{
      dupSelectedPaths.add(it.path);
    }}
  }}
  renderDuplicateResults();
}}

function updateDupCtaButton() {{
  const btn = document.getElementById('btnDupQuarantineAll');
  const bar = document.getElementById('dupActionsBar');
  if (!btn || !bar) return;
  if (!dupScanData || !Array.isArray(dupScanData.groups) || dupScanData.groups.length === 0) {{
    bar.style.display = 'none';
    return;
  }}
  let selCount = 0;
  let selBytes = 0;
  for (const grp of dupScanData.groups) {{
    for (const it of (grp.items || [])) {{
      if (dupSelectedPaths.has(it.path)) {{
        selCount += 1;
        selBytes += Number(it.sizeBytes || 0);
      }}
    }}
  }}
  bar.style.display = 'flex';
  btn.disabled = selCount <= 0;
  btn.textContent = `\\uD83E\\uDDF9 Tum Kopyalari Guvenli Karantinaya Al (${{selCount}} dosya \\u00B7 ${{formatBytesPrecise(selBytes)}} tasarruf)`;
}}

function renderDuplicateResults() {{
  const summaryRow = document.getElementById('dupSummaryRow');
  const listEl = document.getElementById('dupGroupsList');
  const resetBtn = document.getElementById('btnDupResetSmart');
  if (!dupScanData) return;

  const d = dupScanData;
  const groups = Array.isArray(d.groups) ? d.groups : [];
  resetBtn.style.display = groups.length > 0 ? 'inline-block' : 'none';

  summaryRow.innerHTML = `
    <span class="meta-pill">Taranan: <b>${{d.scannedCount || 0}}</b> dosya (${{d.imageCount || 0}} resim &middot; ${{d.videoCount || 0}} video)</span>
    <span class="meta-pill">Kopya Grubu: <b>${{groups.length}}</b></span>
    <span class="meta-pill">Kesin Kopya: <b>${{d.exactGroupCount || 0}}</b></span>
    <span class="meta-pill">Gorsel Ikiz: <b>${{d.visualImageGroupCount || 0}}</b></span>
    <span class="meta-pill">Video Ikiz: <b>${{d.visualVideoGroupCount || 0}}</b></span>
    <span class="meta-pill">Sure: <b>${{d.elapsedSec || 0}} sn</b></span>
  `;

  updateDupCtaButton();

  if (groups.length === 0) {{
    listEl.innerHTML = '<div class="empty" style="padding:26px;">Harika! Secili arsivde kesin kopya veya gorsel ikiz bulunamadi.</div>';
    return;
  }}

  listEl.innerHTML = groups.map((grp, gIdx) => {{
    const mType = grp.matchType || 'exact';
    const typeLabelMap = {{
      exact: 'Kesin Kopya (SHA-256)',
      visual_image: 'Gorsel Ikiz (Resim dHash)',
      visual_video: 'Video Ikiz (Sure + Orta Kare)',
    }};
    const typeLabel = typeLabelMap[mType] || grp.matchTypeLabelTr || mType;
    const grpItems = grp.items || [];
    const grpSelCount = grpItems.filter(it => dupSelectedPaths.has(it.path)).length;
    const grpSelBytes = grpItems.reduce((acc, it) => acc + (dupSelectedPaths.has(it.path) ? Number(it.sizeBytes || 0) : 0), 0);
    const distNote = mType === 'exact' ? 'Birebir ayni bayt' : `Maks Hamming: ${{grp.maxHammingDistance ?? 0}}`;

    const membersHtml = grpItems.map((it, iIdx) => {{
      const isQuarantine = dupSelectedPaths.has(it.path);
      const stateCls = isQuarantine ? 'quarantine' : 'keep';
      const badgeTxt = isQuarantine ? '&#x1F4E6; Karantinaya Alinacak' : '&#x2705; Tutulacak';
      const resTxt = (it.width && it.height) ? `${{it.width}}&times;${{it.height}}` : 'Cozunurluk yok';
      const durTxt = it.durationSec ? ` &middot; ${{it.durationSec}}s` : '';
      const kindTxt = it.mediaKind === 'video' ? `&#x1F3AC; Video${{durTxt}}` : '&#x1F5BC;&#xFE0F; Resim';
      const verdictTxt = it.qualityVerdict ? String(it.qualityVerdict).toUpperCase() : '';
      const verdictChip = verdictTxt ? `<span class="dup-chip">${{esc(verdictTxt)}}</span>` : '';
      const tagsChip = it.tagCount > 0 ? `<span class="dup-chip">${{it.tagCount}} etiket</span>` : '';
      const distChip = it.isWinner && it.winnerReason
        ? `<span class="dup-chip" style="color:#A7F3D0;">${{esc(it.winnerReason)}}</span>`
        : (mType !== 'exact' ? `<span class="dup-chip">dHash: ${{it.hammingDistance ?? 0}}</span>` : '');
      const thumbSrc = it.thumbUrl || '';

      return `
        <div class="dup-member ${{stateCls}}">
          <div class="dup-thumb-wrap">
            ${{thumbSrc ? `<img loading="lazy" decoding="async" src="${{esc(thumbSrc)}}" alt="${{esc(it.filename)}}" />` : '<span style="color:var(--muted);font-size:11px;">Onizleme yok</span>'}}
            <span class="dup-status-badge ${{stateCls}}">${{badgeTxt}}</span>
            <span class="dup-kind-pill">${{kindTxt}}</span>
          </div>
          <div class="dup-member-body">
            <div class="dup-fname" title="${{esc(it.filename)}}">${{esc(it.filename)}}</div>
            <div class="dup-folder" title="${{esc(it.path)}}">${{esc(it.folder || it.path)}}</div>
            <div class="dup-meta-tags">
              <span class="dup-chip">${{resTxt}}</span>
              <span class="dup-chip">${{formatBytesPrecise(it.sizeBytes)}}</span>
              ${{verdictChip}}
              ${{tagsChip}}
              ${{distChip}}
            </div>
            <div class="dup-member-controls">
              <label class="dup-toggle-label">
                <input type="checkbox" ${{isQuarantine ? 'checked' : ''}} onchange="toggleDuplicateSelection(${{gIdx}}, ${{iIdx}})" />
                <span>${{isQuarantine ? 'Karantinaya al' : 'Korunuyor'}}</span>
              </label>
              ${{isQuarantine ? `<button type="button" class="dup-mini-btn keep-btn" onclick="makeDuplicateWinner(${{gIdx}}, ${{iIdx}})">Bunu Tut</button>` : ''}}
            </div>
          </div>
        </div>
      `;
    }}).join('');

    return `
      <div class="dup-group">
        <div class="dup-group-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="dup-type-badge dup-type-${{esc(mType)}}">${{esc(typeLabel)}}</span>
            <span><b>${{grpItems.length}} dosya</b> &middot; ${{distNote}}</span>
          </div>
          <div style="color:var(--muted);">
            Secili karantina: <b style="color:#FECACA;">${{grpSelCount}} dosya (${{formatBytesPrecise(grpSelBytes)}})</b>
          </div>
        </div>
        <div class="dup-members-row">${{membersHtml}}</div>
      </div>
    `;
  }}).join('');
}}

async function pollDuplicateProgress() {{
  try {{
    const res = await fetch('/api/duplicates/status');
    const st = await res.json();
    if (!st || !st.ok) return;
    const msgEl = document.getElementById('dupProgressMsg');
    const fillEl = document.getElementById('dupProgressFill');
    const txtEl = document.getElementById('dupProgressText');
    if (msgEl && st.message) msgEl.textContent = st.message;
    const pct = Math.max(0, Math.min(100, Number(st.percent || 0)));
    if (fillEl) fillEl.style.width = pct + '%';
    if (txtEl) txtEl.textContent = st.total > 0 ? `${{st.done || 0}} / ${{st.total}} | %${{pct.toFixed(1)}}` : `%${{pct.toFixed(1)}}`;
  }} catch (_) {{}}
}}

async function startDuplicateScan() {{
  const btn = document.getElementById('btnDupScan');
  const panel = document.getElementById('dupResultsPanel');
  const progWrap = document.getElementById('dupProgressWrap');
  const listEl = document.getElementById('dupGroupsList');
  const summaryRow = document.getElementById('dupSummaryRow');
  const actionsBar = document.getElementById('dupActionsBar');
  const folderVal = (document.getElementById('tDupFolder')?.value || '').trim();

  btn.disabled = true;
  panel.classList.add('show');
  progWrap.style.display = 'flex';
  document.getElementById('dupProgressMsg').textContent = '0-AI 3 katmanli duplikasyon taramasi baslatiliyor...';
  document.getElementById('dupProgressFill').style.width = '5%';
  document.getElementById('dupProgressText').textContent = 'Taranıyor...';
  summaryRow.innerHTML = '';
  actionsBar.style.display = 'none';
  listEl.innerHTML = '';
  panel.scrollIntoView({{ behavior: 'smooth', block: 'nearest' }});

  clearInterval(dupPollTimer);
  dupPollTimer = setInterval(pollDuplicateProgress, 500);

  try {{
    const res = await fetch('/api/duplicates/scan', {{
      method: 'POST',
      headers: {{ 'Content-Type': 'application/json' }},
      body: JSON.stringify({{ folder: folderVal }}),
    }});
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Duplikasyon taramasi basarisiz.');
    dupScanData = data;
    initSmartDuplicateSelection(data);
    renderDuplicateResults();
    if (data.groupCount > 0) {{
      showBanner(
        `0-AI Duplikasyon taramasi tamamlandi: ${{data.groupCount}} grup, ${{data.duplicateFileCount}} fazlalik dosya (${{formatBytesPrecise(data.reclaimableBytes)}} tasarruf).`,
        false
      );
    }} else {{
      showBanner(`0-AI Duplikasyon taramasi tamamlandi (${{data.scannedCount || 0}} dosya): Kopya veya ikiz bulunamadi.`, false);
    }}
  }} catch (err) {{
    showBanner('Duplikasyon tarama hatasi: ' + err.message, true);
    listEl.innerHTML = `<div class="empty" style="color:#FECACA;">Hata: ${{esc(err.message)}}</div>`;
  }} finally {{
    clearInterval(dupPollTimer);
    dupPollTimer = null;
    progWrap.style.display = 'none';
    btn.disabled = false;
  }}
}}

async function quarantineSelectedDuplicates() {{
  if (!dupScanData || dupSelectedPaths.size === 0) return;

  // Kullanici bir gruptaki TUM dosyalari secmisse nazik uyari ver
  const allSelectedGroups = (dupScanData.groups || []).filter(grp => {{
    const items = grp.items || [];
    return items.length > 0 && items.every(it => dupSelectedPaths.has(it.path));
  }});
  const pathsToMove = Array.from(dupSelectedPaths);
  const confirmMsg = allSelectedGroups.length > 0
    ? `Uyari: ${{allSelectedGroups.length}} grupta TUM dosyalar karantinaya isaretli! Yine de ${{pathsToMove.length}} dosya _quarantine_duplicates/ klasorune tasinsin mi? (Kalici silinmez, geri alinabilir.)`
    : `${{pathsToMove.length}} kopya dosya arsiv kokundeki _quarantine_duplicates/ klasorune guvenle tasinacak ve local_library.json guncellenecek. Devam edilsin mi?`;

  if (!confirm(confirmMsg)) return;

  const btn = document.getElementById('btnDupQuarantineAll');
  const prevTxt = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Karantinaya tasiniyor...';

  try {{
    releaseVideoLocks(document);
    await sleepMs(100);
    const archiveRoot = dupScanData.inferredArchiveRoot || (document.getElementById('tDupFolder')?.value || '').trim();
    const {{ res, data }} = await fetchJsonWithTimeout(
      '/api/duplicates/quarantine',
      {{
        method: 'POST',
        headers: {{ 'Content-Type': 'application/json' }},
        body: JSON.stringify({{
          paths: pathsToMove,
          archiveRoot: archiveRoot,
        }}),
      }},
      30000
    );
    if (!res.ok || !data.ok) throw new Error(data.error || 'Karantina islemi basarisiz.');

    const movedSet = new Set((data.moved || []).map(m => String(m.from || '').toLowerCase()));
    if (dupScanData && Array.isArray(dupScanData.groups)) {{
      dupScanData.groups = dupScanData.groups
        .map(grp => ({{
          ...grp,
          items: (grp.items || []).filter(it => !movedSet.has(String(it.path || '').toLowerCase())),
        }}))
        .filter(grp => (grp.items || []).length >= 2);
      dupScanData.groupCount = dupScanData.groups.length;
      dupScanData.exactGroupCount = dupScanData.groups.filter(g => g.matchType === 'exact').length;
      dupScanData.visualImageGroupCount = dupScanData.groups.filter(g => g.matchType === 'visual_image').length;
      dupScanData.visualVideoGroupCount = dupScanData.groups.filter(g => g.matchType === 'visual_video').length;
    }}
    for (const p of Array.from(dupSelectedPaths)) {{
      if (movedSet.has(String(p).toLowerCase())) dupSelectedPaths.delete(p);
    }}
    renderDuplicateResults();

    const errNote = (data.errors && data.errors.length > 0) ? ` (${{data.errors.length}} hata)` : '';
    showBanner(
      `Guvenli karantina tamamlandi: ${{data.movedCount || 0}} kopya _quarantine_duplicates/ klasorune tasindi (${{formatBytesPrecise(data.freedBytes)}} tasarruf, ${{data.removedFromLibraryCount || 0}} katalog kaydi temizlendi)${{errNote}}.`,
      false
    );
    loadItems();
  }} catch (err) {{
    showBanner('Duplikasyon karantina hatasi: ' + err.message, true);
    btn.textContent = prevTxt;
    updateDupCtaButton();
  }}
}}

loadVisionConfigInit();
loadItems();
pollJobStatus();
setInterval(pollJobStatus, 1500);
</script>
</body>
</html>
"""


def create_review_server(
    host: str = "127.0.0.1",
    port: int = 8765,
    library_path: Path = DEFAULT_LIBRARY_PATH,
    undo_log_path: Path = DEFAULT_UNDO_LOG_PATH,
) -> ThreadingHTTPServer:
    lib_path = Path(library_path)
    undo_path = Path(undo_log_path)
    html_bytes = build_html().encode("utf-8")
    job_manager = JobManager(lib_path, undo_path)

    # Lightweight mtime/size-based library cache so /media/<id> & /api/items NEVER hammer LIBRARY_LOCK
    lib_cache_lock = threading.Lock()
    lib_cache: Dict[str, Any] = {
        "sig": None,
        "lib": None,
        "by_id": {},
    }
    in_flight_delete_lock = threading.Lock()
    in_flight_delete_ids: set[str] = set()

    def _stat_lib_sig() -> Optional[Tuple[int, int]]:
        try:
            st = lib_path.stat()
            return (st.st_mtime_ns, st.st_size)
        except OSError:
            return None

    def _refresh_lib_cache(lib_data: Dict[str, Any]) -> None:
        items_list = lib_data.get("items") if isinstance(lib_data, dict) else []
        if not isinstance(items_list, list):
            items_list = []
        by_id: Dict[str, Dict[str, Any]] = {}
        for it in items_list:
            if isinstance(it, dict):
                iid = str(it.get("id") or "")
                if iid:
                    by_id[iid] = it
        sig = _stat_lib_sig()
        with lib_cache_lock:
            lib_cache["sig"] = sig
            lib_cache["lib"] = lib_data
            lib_cache["by_id"] = by_id

    def _invalidate_lib_cache(updated_lib: Optional[Dict[str, Any]] = None) -> None:
        if updated_lib is not None:
            _refresh_lib_cache(updated_lib)
            return
        with lib_cache_lock:
            lib_cache["sig"] = None
            lib_cache["lib"] = None
            lib_cache["by_id"] = {}

    def _get_cached_library() -> Dict[str, Any]:
        sig = _stat_lib_sig()
        with lib_cache_lock:
            if lib_cache["lib"] is not None and lib_cache["sig"] == sig:
                return lib_cache["lib"]
        with LIBRARY_LOCK:
            lib_data = load_library(lib_path)
        _refresh_lib_cache(lib_data)
        return lib_data

    def _get_item_snapshot_by_id(item_id: str) -> Optional[Dict[str, Any]]:
        sig = _stat_lib_sig()
        with lib_cache_lock:
            if lib_cache["lib"] is not None and lib_cache["sig"] == sig:
                found = lib_cache["by_id"].get(item_id)
                return dict(found) if found is not None else None
        _get_cached_library()
        with lib_cache_lock:
            found = lib_cache["by_id"].get(item_id)
            return dict(found) if found is not None else None

    dup_lock = threading.Lock()
    dup_state: Dict[str, Any] = {
        "running": False,
        "stage": "idle",
        "message": "",
        "done": 0,
        "total": 0,
        "percent": 0.0,
    }
    dup_thumb_registry: Dict[str, Tuple[Path, str, Optional[float]]] = {}
    dup_thumb_cache: Dict[str, bytes] = {}

    class ReviewRequestHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        timeout = 15

        def log_message(self, fmt: str, *args: Any) -> None:
            return

        def _safe_write(self, data: bytes) -> bool:
            try:
                self.wfile.write(data)
                return True
            except OSError as exc:
                self.close_connection = True
                if _is_benign_socket_error(exc):
                    return False
                raise

        def _send_json(
            self,
            payload: Dict[str, Any],
            status: int = 200,
            *,
            already_logged: bool = False,
        ) -> None:
            if status >= 400 and not already_logged:
                err_txt = str(payload.get("error") or payload.get("message") or f"HTTP {status}")
                _log_ui_op_err(self.command or "HTTP", self.path or "/", f"HTTP {status}: {err_txt}")
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.close_connection = True
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self._safe_write(body)

        def _send_bytes(
            self,
            data: bytes,
            content_type: str,
            *,
            status: int = 200,
            cache_control: str = "no-store",
            head_only: bool = False,
        ) -> None:
            self.close_connection = True
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", cache_control)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Connection", "close")
            self.end_headers()
            if not head_only and data:
                self._safe_write(data)

        def _read_optional_json_body(self, max_bytes: int = 2 * 1024 * 1024) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
            try:
                content_len = int(self.headers.get("Content-Length") or "0")
            except ValueError:
                content_len = 0
            if content_len <= 0:
                return {}, None
            if content_len > max_bytes:
                return None, "Gecersiz istek boyutu."
            try:
                raw = self.rfile.read(content_len).decode("utf-8")
                if not raw.strip():
                    return {}, None
                parsed = json.loads(raw)
                if not isinstance(parsed, dict):
                    return None, "JSON nesnesi bekleniyordu."
                return parsed, None
            except Exception as exc:
                return None, f"Gecersiz JSON: {exc}"

        def _serve_media_by_id(self, item_id: str, head_only: bool = False) -> None:
            target_item = _get_item_snapshot_by_id(item_id)
            if not target_item:
                self._send_json({"ok": False, "error": "Kayit bulunamadi."}, status=404)
                return

            file_path = Path(str(target_item.get("path") or ""))
            try:
                st = file_path.stat()
            except OSError:
                self._send_json({"ok": False, "error": f"Dosya diskte yok: {file_path}"}, status=404)
                return
            if not file_path.is_file():
                self._send_json({"ok": False, "error": f"Dosya diskte yok: {file_path}"}, status=404)
                return

            file_size = st.st_size
            ext = file_path.suffix.lower()
            mime = MIME_BY_EXT.get(ext) or mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"

            range_header = self.headers.get("Range")
            if range_header and range_header.startswith("bytes="):
                if file_size <= 0:
                    self.close_connection = True
                    self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    self.send_header("Content-Range", "bytes */0")
                    self.send_header("Content-Length", "0")
                    self.send_header("Connection", "close")
                    self.end_headers()
                    return
                m = re.match(r"bytes=(\d*)-(\d*)", range_header.strip())
                if m:
                    s_raw, e_raw = m.group(1), m.group(2)
                    if s_raw == "" and e_raw:
                        suffix_len = int(e_raw)
                        start = max(0, file_size - suffix_len)
                        end = file_size - 1
                    else:
                        start = int(s_raw) if s_raw else 0
                        end = int(e_raw) if e_raw else file_size - 1
                    end = min(end, file_size - 1)
                    if start > end or start >= file_size:
                        self.close_connection = True
                        self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                        self.send_header("Content-Range", f"bytes */{file_size}")
                        self.send_header("Content-Length", "0")
                        self.send_header("Connection", "close")
                        self.end_headers()
                        return

                    # Her Range yanitini en fazla MAX_MEDIA_CHUNK_BYTES (2 MB) ile sinirla;
                    # tarayici sonraki araligi otomatik ister. Dosyayi RAM'e okuyup taniticiyi
                    # sokete yazmadan ONCE hemen kapat (Windows'ta dosya asla kilitli kalmaz).
                    end = min(end, start + MAX_MEDIA_CHUNK_BYTES - 1)
                    chunk_len = end - start + 1

                    if head_only:
                        self.close_connection = True
                        self.send_response(HTTPStatus.PARTIAL_CONTENT)
                        self.send_header("Content-Type", mime)
                        self.send_header("Accept-Ranges", "bytes")
                        self.send_header("Cache-Control", "private, max-age=3600")
                        self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
                        self.send_header("Content-Length", str(chunk_len))
                        self.send_header("Connection", "close")
                        self.end_headers()
                        return

                    try:
                        with file_path.open("rb") as fh:
                            fh.seek(start)
                            mem_chunk = fh.read(chunk_len)
                    except FileNotFoundError:
                        self._send_json({"ok": False, "error": "Dosya artik diskte yok."}, status=404)
                        return

                    actual_len = len(mem_chunk)
                    if actual_len <= 0:
                        self._send_json({"ok": False, "error": "Dosya okunamadi."}, status=404)
                        return
                    self.close_connection = True
                    self.send_response(HTTPStatus.PARTIAL_CONTENT)
                    self.send_header("Content-Type", mime)
                    self.send_header("Accept-Ranges", "bytes")
                    self.send_header("Cache-Control", "private, max-age=3600")
                    self.send_header("Content-Range", f"bytes {start}-{start + actual_len - 1}/{file_size}")
                    self.send_header("Content-Length", str(actual_len))
                    self.send_header("Connection", "close")
                    self.end_headers()
                    self._safe_write(mem_chunk)
                    return

            # Range yoksa: <= 2 MB dosyalari tek seferde RAM'e okuyup dosya taniticisini
            # sokete yazmadan ONCE hemen kapat.
            if not head_only and file_size <= MAX_MEDIA_CHUNK_BYTES:
                try:
                    with file_path.open("rb") as fh:
                        payload_bytes = fh.read()
                except FileNotFoundError:
                    self._send_json({"ok": False, "error": "Dosya artik diskte yok."}, status=404)
                    return
                self.close_connection = True
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", mime)
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Cache-Control", "private, max-age=3600")
                self.send_header("Content-Length", str(len(payload_bytes)))
                self.send_header("Connection", "close")
                self.end_headers()
                if payload_bytes:
                    self._safe_write(payload_bytes)
                return

            # Buyuk dosyalarda (200 OK, Range yok): her 2 MB parca icin dosyayi ac, oku ve
            # sokete yazmadan ONCE hemen kapat (dosya taniticisi asla soket yazarken acik kalmaz).
            self.close_connection = True
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", mime)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Cache-Control", "private, max-age=3600")
            self.send_header("Content-Length", str(file_size))
            self.send_header("Connection", "close")
            self.end_headers()
            if not head_only and file_size > 0:
                offset = 0
                while offset < file_size:
                    to_read = min(MAX_MEDIA_CHUNK_BYTES, file_size - offset)
                    try:
                        with file_path.open("rb") as fh:
                            fh.seek(offset)
                            buf = fh.read(to_read)
                    except FileNotFoundError:
                        return
                    if not buf:
                        break
                    if not self._safe_write(buf):
                        break
                    offset += len(buf)

        def do_HEAD(self) -> None:
            try:
                parsed = urllib.parse.urlparse(self.path)
                if parsed.path == "/favicon.ico":
                    self.close_connection = True
                    self.send_response(HTTPStatus.NO_CONTENT)
                    self.send_header("Content-Length", "0")
                    self.send_header("Connection", "close")
                    self.end_headers()
                    return
                if parsed.path.startswith("/media/"):
                    item_id = urllib.parse.unquote(parsed.path[len("/media/") :]).strip("/")
                    self._serve_media_by_id(item_id, head_only=True)
                    return
                self.close_connection = True
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Length", "0")
                self.send_header("Connection", "close")
                self.end_headers()
            except Exception as exc:
                if _is_benign_socket_error(exc):
                    self.close_connection = True
                    return
                _log_ui_op_err("HEAD", self.path or "/", str(exc), exc=exc)
                self.close_connection = True

        def do_GET(self) -> None:
            try:
                self._dispatch_GET()
            except Exception as exc:
                if _is_benign_socket_error(exc):
                    self.close_connection = True
                    return
                _log_ui_op_err("GET", self.path or "/", str(exc), exc=exc)
                try:
                    self._send_json({"ok": False, "error": f"Sunucu hatasi: {exc}"}, status=500, already_logged=True)
                except Exception:
                    self.close_connection = True

        def _dispatch_GET(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            route = parsed.path

            if route in ("/", "/index.html"):
                self._send_bytes(html_bytes, "text/html; charset=utf-8", cache_control="no-cache")
                return

            if route == "/favicon.ico":
                self.close_connection = True
                self.send_response(HTTPStatus.NO_CONTENT)
                self.send_header("Content-Length", "0")
                self.send_header("Connection", "close")
                self.end_headers()
                return

            if route == "/api/job-status":
                self._send_json(job_manager.get_status())
                return

            if route == "/api/vision-config":
                self._send_json({"ok": True, "config": load_vision_config(DEFAULT_VISION_CONFIG_PATH)})
                return

            if route == "/api/duplicates/status":
                with dup_lock:
                    snap = dict(dup_state)
                self._send_json({"ok": True, **snap})
                return

            if route == "/api/duplicates/thumb":
                qs = urllib.parse.parse_qs(parsed.query)
                token = (qs.get("token", [""])[0] or "").strip()
                with dup_lock:
                    cached_bytes = dup_thumb_cache.get(token)
                    reg_entry = dup_thumb_registry.get(token)
                if cached_bytes is not None:
                    self._send_bytes(cached_bytes, "image/jpeg", cache_control="private, max-age=600")
                    return
                if not reg_entry:
                    self._send_json({"ok": False, "error": "Onizleme kaydi bulunamadi."}, status=404)
                    return
                fp, m_kind, m_dur = reg_entry
                if not fp.is_file():
                    self._send_json({"ok": False, "error": "Dosya diskte yok."}, status=404)
                    return
                try:
                    thumb_bytes = generate_duplicate_thumbnail_jpeg(fp, m_kind, duration_sec=m_dur)
                    with dup_lock:
                        if len(dup_thumb_cache) >= 400:
                            dup_thumb_cache.clear()
                        dup_thumb_cache[token] = thumb_bytes
                    self._send_bytes(thumb_bytes, "image/jpeg", cache_control="private, max-age=600")
                except Exception as exc:
                    _log_ui_op_err("GET", route, str(exc), exc=exc)
                    self._send_json({"ok": False, "error": f"Onizleme uretilemedi: {exc}"}, status=500, already_logged=True)
                return

            if route == "/api/items":
                qs = urllib.parse.parse_qs(parsed.query)
                f_cat = (qs.get("category", [""])[0] or "").strip()
                f_kind = (qs.get("mediaKind", [""])[0] or "").strip().lower()
                f_orient = (qs.get("orientation", [""])[0] or "").strip().lower()
                f_origin = (qs.get("originGuess", [""])[0] or "").strip().lower()
                f_quality = (qs.get("quality", [""])[0] or "").strip().lower()
                f_unrev = (qs.get("unreviewed", [""])[0] or "").strip() in ("1", "true", "yes")
                f_inc_excl = (qs.get("includeExcluded", [""])[0] or "").strip() in ("1", "true", "yes")
                if f_quality == "reject":
                    f_inc_excl = True
                f_q = (qs.get("q", [""])[0] or "").strip().lower()
                try:
                    req_page = max(1, int((qs.get("page", ["1"])[0] or "1").strip()))
                except ValueError:
                    req_page = 1
                try:
                    req_page_size = int((qs.get("pageSize", ["48"])[0] or "48").strip())
                except ValueError:
                    req_page_size = 48
                page_size = max(1, min(200, req_page_size))

                lib = _get_cached_library()
                all_items: List[Dict[str, Any]] = list(lib.get("items") or [])

                stats = {
                    "total": len(all_items),
                    "images": sum(1 for x in all_items if isinstance(x, dict) and x.get("mediaKind") == "image"),
                    "videos": sum(1 for x in all_items if isinstance(x, dict) and x.get("mediaKind") == "video"),
                    "reviewed": sum(1 for x in all_items if isinstance(x, dict) and x.get("reviewed")),
                    "excluded": sum(1 for x in all_items if isinstance(x, dict) and x.get("excluded")),
                    "keep": sum(1 for x in all_items if isinstance(x, dict) and str(x.get("qualityVerdict") or "").lower() == "keep"),
                    "review": sum(1 for x in all_items if isinstance(x, dict) and str(x.get("qualityVerdict") or "").lower() == "review"),
                    "reject": sum(1 for x in all_items if isinstance(x, dict) and str(x.get("qualityVerdict") or "").lower() == "reject"),
                }
                folders_info = summarize_library_folders(all_items)

                filtered: List[Dict[str, Any]] = []
                for it in all_items:
                    if not isinstance(it, dict):
                        continue
                    if not f_inc_excl and it.get("excluded"):
                        continue
                    if f_cat and it.get("category") != f_cat:
                        continue
                    if f_kind and it.get("mediaKind") != f_kind:
                        continue
                    if f_orient and it.get("orientation") != f_orient:
                        continue
                    if f_origin and it.get("originGuess") != f_origin:
                        continue
                    if f_quality:
                        item_verdict = str(it.get("qualityVerdict") or "").strip().lower()
                        if item_verdict != f_quality:
                            continue
                    if f_unrev and it.get("reviewed"):
                        continue
                    if f_q:
                        haystack = " ".join([
                            str(it.get("titleTr") or ""),
                            str(it.get("cleanName") or ""),
                            str(it.get("filename") or ""),
                            str(it.get("category") or ""),
                            str(it.get("era") or ""),
                            str(it.get("descriptionTr") or ""),
                            str(it.get("qualityVerdict") or ""),
                            " ".join(it.get("qualityReasons") or []),
                            " ".join(it.get("tagsTr") or []),
                            " ".join(it.get("tagsEn") or []),
                        ]).lower()
                        if f_q not in haystack:
                            continue
                    view_item = dict(it)
                    view_item["isOriginal"] = is_original_file(it)
                    filtered.append(view_item)

                filtered_count = len(filtered)
                total_pages = max(1, (filtered_count + page_size - 1) // page_size)
                curr_page = min(req_page, total_pages)
                start_i = (curr_page - 1) * page_size
                end_i = start_i + page_size
                paged_items = filtered[start_i:end_i]

                self._send_json({
                    "ok": True,
                    "categories": CATEGORIES,
                    "totalCount": len(all_items),
                    "filteredCount": filtered_count,
                    "page": curr_page,
                    "pageSize": page_size,
                    "totalPages": total_pages,
                    "stats": stats,
                    "folders": folders_info,
                    "items": paged_items,
                })
                return

            if route.startswith("/media/"):
                item_id = urllib.parse.unquote(route[len("/media/") :]).strip("/")
                self._serve_media_by_id(item_id, head_only=False)
                return

            self._send_json({"ok": False, "error": "Not found"}, status=404)

        def do_POST(self) -> None:
            try:
                self._dispatch_POST()
            except Exception as exc:
                if _is_benign_socket_error(exc):
                    self.close_connection = True
                    return
                _log_ui_op_err("POST", self.path or "/", str(exc), exc=exc)
                try:
                    self._send_json({"ok": False, "error": f"Sunucu hatasi: {exc}"}, status=500, already_logged=True)
                except Exception:
                    self.close_connection = True

        def _dispatch_POST(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            route = parsed.path

            if route == "/api/vision-config":
                body, err = self._read_optional_json_body()
                if err or body is None:
                    self._send_json({"ok": False, "error": err or "Gecersiz istek."}, status=400)
                    return
                try:
                    saved = save_vision_config(body, DEFAULT_VISION_CONFIG_PATH)
                    self._send_json({"ok": True, "config": saved})
                except Exception as exc:
                    _log_ui_op_err("POST", route, str(exc), exc=exc)
                    self._send_json({"ok": False, "error": f"Vision ayari kaydedilemedi: {exc}"}, status=500, already_logged=True)
                return

            if route == "/api/vision/test-connection":
                body, err = self._read_optional_json_body()
                if err or body is None:
                    self._send_json({"ok": False, "error": err or "Gecersiz istek."}, status=400)
                    return
                raw_url = str(body.get("colabUrl") or body.get("url") or "").strip()
                result = test_ollama_connection(raw_url)
                self._send_json(result, status=200 if result.get("ok") else 502)
                return

            if route == "/api/pick-folder":
                body, err = self._read_optional_json_body()
                if err:
                    self._send_json({"ok": False, "error": err}, status=400)
                    return
                title = str((body or {}).get("title") or "Klasor Secin")
                ok, selected_path, pick_err = _pick_folder_native(title=title)
                if not ok:
                    self._send_json({"ok": False, "error": pick_err}, status=500)
                    return
                self._send_json({
                    "ok": True,
                    "path": selected_path,
                    "cancelled": not bool(selected_path),
                })
                return

            if route == "/api/jobs/start":
                body, err = self._read_optional_json_body()
                if err or body is None:
                    self._send_json({"ok": False, "error": err or "Gecersiz istek."}, status=400)
                    return
                t0 = _log_ui_op_start(route, f"gorev={body.get('type') or ''}")
                ok, msg, code = job_manager.start_job(str(body.get("type") or ""), body)
                if ok:
                    _log_ui_op_ok(t0, f"gorev={body.get('type') or ''}")
                self._send_json({"ok": ok, "message": msg, "error": None if ok else msg, "job": job_manager.get_status()}, status=code)
                return

            if route == "/api/jobs/stop":
                _body, _err = self._read_optional_json_body()
                t0 = _log_ui_op_start(route, "gorev=durdur")
                res = job_manager.stop_job()
                res["job"] = job_manager.get_status()
                _log_ui_op_ok(t0, "gorev=durdur")
                self._send_json(res)
                return

            if route == "/api/duplicates/scan":
                body, err = self._read_optional_json_body()
                if err or body is None:
                    self._send_json({"ok": False, "error": err or "Gecersiz istek."}, status=400)
                    return

                raw_folder = str(body.get("folder") or "").strip()
                raw_folders = body.get("folders")
                target_dirs: Optional[List[Path]] = None
                if isinstance(raw_folders, list) and raw_folders:
                    target_dirs = [Path(str(x).strip()) for x in raw_folders if str(x).strip()]
                elif raw_folder:
                    target_dirs = [Path(raw_folder)]

                if target_dirs:
                    missing_dirs = [str(p) for p in target_dirs if not p.exists()]
                    if missing_dirs:
                        self._send_json(
                            {"ok": False, "error": f"Klasor bulunamadi: {', '.join(missing_dirs)}"},
                            status=400,
                        )
                        return

                with dup_lock:
                    if dup_state.get("running"):
                        self._send_json(
                            {"ok": False, "error": "Zaten devam eden bir duplikasyon taramasi var."},
                            status=409,
                        )
                        return
                    dup_state.update({
                        "running": True,
                        "stage": "starting",
                        "message": "0-AI duplikasyon taramasi baslatiliyor...",
                        "done": 0,
                        "total": 0,
                        "percent": 0.0,
                    })

                def _on_dup_progress(info: Dict[str, Any]) -> None:
                    with dup_lock:
                        dup_state.update({
                            "running": True,
                            "stage": str(info.get("stage") or ""),
                            "message": str(info.get("message") or ""),
                            "done": int(info.get("done") or 0),
                            "total": int(info.get("total") or 0),
                            "percent": float(info.get("percent") or 0.0),
                        })

                try:
                    img_thresh = int(body.get("imageHamming", DEFAULT_IMAGE_DHASH_THRESHOLD))
                except (TypeError, ValueError):
                    img_thresh = DEFAULT_IMAGE_DHASH_THRESHOLD
                try:
                    vid_thresh = int(body.get("videoHamming", DEFAULT_VIDEO_DHASH_THRESHOLD))
                except (TypeError, ValueError):
                    vid_thresh = DEFAULT_VIDEO_DHASH_THRESHOLD
                try:
                    vid_tol = float(body.get("videoDurationToleranceSec", DEFAULT_VIDEO_DURATION_TOLERANCE_SEC))
                except (TypeError, ValueError):
                    vid_tol = DEFAULT_VIDEO_DURATION_TOLERANCE_SEC

                t0 = _log_ui_op_start(route, f"klasor={raw_folder or 'arsiv'}")
                try:
                    report = find_duplicates(
                        target_dirs=target_dirs,
                        library_path=lib_path,
                        image_hamming_threshold=max(0, min(16, img_thresh)),
                        video_hamming_threshold=max(0, min(16, vid_thresh)),
                        video_duration_tolerance_sec=max(0.0, min(5.0, vid_tol)),
                        progress_cb=_on_dup_progress,
                    )
                    new_registry: Dict[str, Tuple[Path, str, Optional[float]]] = {}
                    for grp in report.get("groups", []):
                        for it in grp.get("items", []):
                            p_str = str(it.get("path") or "")
                            if not p_str:
                                continue
                            tok = hashlib.sha1(p_str.encode("utf-8", errors="ignore")).hexdigest()[:16]
                            new_registry[tok] = (Path(p_str), str(it.get("mediaKind") or "image"), it.get("durationSec"))
                            it["thumbUrl"] = f"/api/duplicates/thumb?token={tok}"

                    with dup_lock:
                        dup_thumb_registry.clear()
                        dup_thumb_registry.update(new_registry)
                        dup_thumb_cache.clear()
                        dup_state.update({
                            "running": False,
                            "stage": "done",
                            "message": f"Tamamlandi: {report.get('groupCount', 0)} grup bulundu.",
                            "done": int(report.get("scannedCount") or 0),
                            "total": int(report.get("scannedCount") or 0),
                            "percent": 100.0,
                        })
                    _log_ui_op_ok(t0, f"duplikasyon gruplari={report.get('groupCount', 0)}")
                    self._send_json(report)
                except Exception as exc:
                    with dup_lock:
                        dup_state.update({
                            "running": False,
                            "stage": "error",
                            "message": f"Hata: {exc}",
                        })
                    _log_ui_op_err("POST", route, str(exc), exc=exc)
                    self._send_json({"ok": False, "error": f"Duplikasyon tarama hatasi: {exc}"}, status=500, already_logged=True)
                return

            if route == "/api/duplicates/quarantine":
                body, err = self._read_optional_json_body()
                if err or body is None:
                    self._send_json({"ok": False, "error": err or "Gecersiz istek."}, status=400)
                    return
                paths = body.get("paths")
                if not isinstance(paths, list) or not paths:
                    self._send_json({"ok": False, "error": "Karantinaya alinacak en az bir dosya yolu gerekli."}, status=400)
                    return
                archive_root = str(body.get("archiveRoot") or "").strip() or None
                t0 = _log_ui_op_start(route, f"dosya_sayisi={len(paths)} (karantina)")
                try:
                    with LIBRARY_LOCK:
                        summary = quarantine_duplicates(
                            file_paths=[str(p) for p in paths if str(p or "").strip()],
                            archive_root=archive_root,
                            library_path=lib_path,
                            undo_log_path=undo_path,
                        )
                    _invalidate_lib_cache()
                    _log_ui_op_ok(t0, f"tasinan={summary.get('movedCount', 0)}")
                    self._send_json(summary)
                except Exception as exc:
                    _log_ui_op_err("POST", route, str(exc), exc=exc)
                    self._send_json({"ok": False, "error": f"Duplikasyon karantina hatasi: {exc}"}, status=500, already_logged=True)
                return

            if route == "/api/quarantine-rejected":
                _body, _err = self._read_optional_json_body()
                t0 = _log_ui_op_start(route, "islem=karantina (_ELENENLER)")
                try:
                    with LIBRARY_LOCK:
                        summary = run_move_rejected(lib_path, undo_path)
                    _invalidate_lib_cache()
                    _log_ui_op_ok(t0, f"tasinan={summary.get('movedCount', 0)}")
                    self._send_json({
                        "ok": True,
                        "quarantineDir": QUARANTINE_DIR_NAME,
                        "moved": summary.get("movedCount", 0),
                        "alreadyQuarantined": summary.get("skippedAlreadyQuarantined", 0),
                        **summary,
                    })
                except Exception as exc:
                    _log_ui_op_err("POST", route, str(exc), exc=exc)
                    self._send_json({"ok": False, "error": f"Karantina hatasi: {exc}"}, status=500, already_logged=True)
                return

            if route == "/api/delete-rejected":
                body, err = self._read_optional_json_body()
                if err:
                    self._send_json({"ok": False, "error": err}, status=400)
                    return
                is_dry = bool((body or {}).get("dryRun"))
                t0 = _log_ui_op_start(route, f"islem={'onizleme' if is_dry else 'toplu_sil'}")
                try:
                    with LIBRARY_LOCK:
                        if is_dry:
                            prev = preview_delete_rejected(lib_path)
                            _log_ui_op_ok(t0, f"onizleme silinecek={prev.get('deletableCount', 0)}")
                            self._send_json({"ok": True, "dryRun": True, **prev})
                            return
                        summary = run_delete_rejected(lib_path)
                    _invalidate_lib_cache()
                    _log_ui_op_ok(t0, f"silinen={summary.get('deletedCount', 0)} kilitli={summary.get('lockedErrors', 0)}")
                    self._send_json({"ok": True, "dryRun": False, **summary})
                except Exception as exc:
                    _log_ui_op_err("POST", route, str(exc), exc=exc)
                    self._send_json({"ok": False, "error": f"Toplu silme hatasi: {exc}"}, status=500, already_logged=True)
                return

            if route == "/api/undo":
                _body, _err = self._read_optional_json_body()
                t0 = _log_ui_op_start(route, "islem=geri_al")
                try:
                    with LIBRARY_LOCK:
                        restored, skipped = run_undo(undo_path, lib_path)
                    _invalidate_lib_cache()
                    _log_ui_op_ok(t0, f"geri_alinan={restored} atlanan={skipped}")
                    self._send_json({"ok": True, "restored": restored, "skipped": skipped})
                except Exception as exc:
                    _log_ui_op_err("POST", route, str(exc), exc=exc)
                    self._send_json({"ok": False, "error": f"Geri alma hatasi: {exc}"}, status=500, already_logged=True)
                return

            if route.startswith("/api/items/") and route.endswith("/delete"):
                _body, _err = self._read_optional_json_body()
                raw_id = route[len("/api/items/") : -len("/delete")].strip("/")
                item_id = urllib.parse.unquote(raw_id)

                with in_flight_delete_lock:
                    if item_id in in_flight_delete_ids:
                        _log_ui_op_err("POST", route, f"id={item_id} -> silme islemi zaten devam ediyor (409)")
                        self._send_json(
                            {"ok": False, "error": "Bu dosya icin silme islemi zaten devam ediyor."},
                            status=409,
                            already_logged=True,
                        )
                        return
                    in_flight_delete_ids.add(item_id)

                snap = _get_item_snapshot_by_id(item_id)
                file_label = str((snap or {}).get("filename") or item_id)
                t0 = _log_ui_op_start(route, f"dosya={file_label}")
                result_logged = False
                try:
                    result = safe_delete_item(
                        lib_path,
                        item_id,
                        library_lock=LIBRARY_LOCK,
                        on_library_saved=_invalidate_lib_cache,
                        step_logger=lambda msg: print(msg, flush=True),
                    )
                    file_label = str(result.get("filename") or file_label)
                    status_code = int(result.get("status") or (200 if result.get("ok") else 500))
                    if result.get("ok"):
                        freed_bytes = int(result.get("freedBytes") or 0)
                        _log_ui_op_ok(t0, f"dosya={file_label} (silindi, {freed_bytes} B)")
                        result_logged = True
                        self._send_json(
                            {
                                "ok": True,
                                "deletedId": result.get("deletedId", item_id),
                                "deletedPath": result.get("deletedPath", ""),
                                "fileDeleted": bool(result.get("fileDeleted", False)),
                                "freedBytes": freed_bytes,
                            },
                            status=200,
                        )
                    else:
                        err_msg = str(result.get("error") or f"Silme hatasi (HTTP {status_code})")
                        step_name = str(result.get("step") or "unknown")
                        exc_obj = result.get("exc") if isinstance(result.get("exc"), BaseException) else None
                        _log_ui_op_err("POST", route, f"dosya={file_label} [step={step_name}] -> {err_msg}", exc=exc_obj)
                        result_logged = True
                        self._send_json(
                            {"ok": False, "error": err_msg},
                            status=status_code,
                            already_logged=True,
                        )
                except BaseException as exc:
                    if not result_logged:
                        _log_ui_op_err(
                            "POST",
                            route,
                            f"dosya={file_label} [beklenmeyen]: {exc}",
                            exc=exc if isinstance(exc, Exception) else None,
                        )
                        result_logged = True
                    if isinstance(exc, Exception):
                        if not _is_benign_socket_error(exc):
                            try:
                                self._send_json({"ok": False, "error": f"Silme hatasi: {exc}"}, status=500, already_logged=True)
                            except Exception:
                                self.close_connection = True
                    else:
                        raise
                finally:
                    if not result_logged:
                        _log_ui_op_err("POST", route, f"dosya={file_label} -> islem tamamlanmadan sonlandi")
                    with in_flight_delete_lock:
                        in_flight_delete_ids.discard(item_id)
                return

            if not route.startswith("/api/items/"):
                self._send_json({"ok": False, "error": "Not found"}, status=404)
                return

            item_id = urllib.parse.unquote(route[len("/api/items/") :]).strip("/")
            body, err = self._read_optional_json_body()
            if err or body is None or not body:
                self._send_json({"ok": False, "error": err or "Gecersiz istek boyutu."}, status=400)
                return

            qv_req = str(body.get("qualityVerdict") or "").strip().lower()
            action_tag = (
                "kurtar"
                if qv_req == "keep"
                else ("ele" if qv_req == "reject" else ("disk_guncelle" if body.get("renameOnDisk") else "guncelle"))
            )
            snap = _get_item_snapshot_by_id(item_id)
            file_label = str((snap or {}).get("filename") or item_id)
            t0 = _log_ui_op_start(route, f"islem={action_tag} dosya={file_label}")

            try:
                with LIBRARY_LOCK:
                    lib = load_library(lib_path)
                    target_item = next(
                        (it for it in lib["items"] if isinstance(it, dict) and str(it.get("id") or "") == item_id),
                        None,
                    )
                    if target_item is None:
                        self._send_json({"ok": False, "error": f"Kayit bulunamadi: {item_id}"}, status=404)
                        return

                    file_label = str(target_item.get("filename") or item_id)

                    if "titleTr" in body:
                        target_item["titleTr"] = str(body["titleTr"] or "").strip()[:120]
                    if "cleanName" in body:
                        target_item["cleanName"] = sanitize_clean_name(
                            str(body["cleanName"] or ""), fallback=str(target_item.get("cleanName") or "medya")
                        )
                    if "category" in body:
                        cat = str(body["category"] or "Diger").strip()
                        target_item["category"] = cat if cat in CATEGORY_SET else "Diger"
                    if "era" in body:
                        target_item["era"] = str(body["era"] or "Belirsiz").strip()[:80]
                    if "originGuess" in body:
                        og = str(body["originGuess"] or "real").strip().lower()
                        target_item["originGuess"] = "ai" if og == "ai" else "real"
                    if "tagsTr" in body:
                        target_item["tagsTr"] = _parse_tag_input(body["tagsTr"])
                    if "tagsEn" in body:
                        target_item["tagsEn"] = _parse_tag_input(body["tagsEn"])
                    if "descriptionTr" in body:
                        target_item["descriptionTr"] = str(body["descriptionTr"] or "").strip()[:500]
                    if "reviewed" in body:
                        target_item["reviewed"] = bool(body["reviewed"])
                    if "excluded" in body:
                        target_item["excluded"] = bool(body["excluded"])
                    if "qualityScore" in body:
                        try:
                            q_score = max(1, min(10, int(round(float(body["qualityScore"])))))
                        except (TypeError, ValueError):
                            q_score = 5
                        target_item["qualityScore"] = q_score
                        if "qualityVerdict" not in body:
                            target_item["qualityVerdict"] = verdict_from_quality_score(q_score)
                    if "qualityVerdict" in body:
                        qv = str(body["qualityVerdict"] or "").strip().lower()
                        if qv in ("keep", "review", "reject"):
                            target_item["qualityVerdict"] = qv
                            if "qualityScore" not in body:
                                target_item["qualityScore"] = 8 if qv == "keep" else (5 if qv == "review" else 2)
                    if "qualityReasons" in body:
                        target_item["qualityReasons"] = _parse_tag_input(body["qualityReasons"])[:8]

                    renamed_on_disk = False
                    new_disk_path: Optional[str] = None
                    if body.get("renameOnDisk") is True:
                        try:
                            renamed_on_disk, info = _rename_item_on_disk(
                                target_item,
                                str(target_item.get("cleanName") or "medya"),
                                str(target_item.get("category") or "Diger"),
                                undo_path,
                            )
                            if renamed_on_disk:
                                new_disk_path = info
                        except PermissionError as exc:
                            _log_ui_op_err("POST", route, f"dosya={file_label} kilitli: {exc}", exc=exc)
                            self._send_json(
                                {"ok": False, "error": f"Dosya baska bir islem tarafindan kilitli, tasinamadi ({exc})."},
                                status=409,
                                already_logged=True,
                            )
                            return
                        except Exception as exc:
                            _log_ui_op_err("POST", route, f"dosya={file_label}: {exc}", exc=exc)
                            self._send_json(
                                {"ok": False, "error": f"Disk guncelleme hatasi: {exc}"},
                                status=500,
                                already_logged=True,
                            )
                            return

                    save_library(lib_path, lib)
                    _invalidate_lib_cache(lib)
                    saved_copy = dict(target_item)

                _log_ui_op_ok(t0, f"islem={action_tag} dosya={file_label}")
                self._send_json({
                    "ok": True,
                    "item": saved_copy,
                    "renamedOnDisk": renamed_on_disk,
                    "newPath": new_disk_path,
                })
            except Exception as exc:
                _log_ui_op_err("POST", route, f"dosya={file_label}: {exc}", exc=exc)
                self._send_json({"ok": False, "error": f"Guncelleme hatasi: {exc}"}, status=500, already_logged=True)

    return QuietThreadingHTTPServer((host, port), ReviewRequestHandler)


def main(argv: Optional[List[str]] = None) -> None:
    ap = argparse.ArgumentParser(
        prog="review_ui.py",
        description="Belgesel Studyosu v2 — Gorsel Kisisel Medya Arsiv Yoneticisi (http.server)",
    )
    ap.add_argument("--host", type=str, default="127.0.0.1", help="Dinleme adresi (varsayilan: 127.0.0.1)")
    ap.add_argument("--port", type=int, default=8765, help="Port numarasi (varsayilan: 8765)")
    ap.add_argument("--library", type=str, default=str(DEFAULT_LIBRARY_PATH), help="local_library.json yolu")
    ap.add_argument("--undo-log", type=str, default=str(DEFAULT_UNDO_LOG_PATH), help="undo_log.json yolu")
    ap.add_argument("--open", action="store_true", help="Baslatinca tarayicida otomatik ac")
    args = ap.parse_args(argv)

    server = create_review_server(
        host=args.host,
        port=args.port,
        library_path=Path(args.library),
        undo_log_path=Path(args.undo_log),
    )
    url = f"http://{args.host}:{args.port}"
    print("=" * 72, flush=True)
    print(f"Kisisel Medya Arsiv Yoneticisi calisiyor: {url}", flush=True)
    print(f"Kutuphane: {Path(args.library).resolve()}", flush=True)
    print("Durdurmak icin Ctrl+C tuslarina basin.", flush=True)
    print("=" * 72, flush=True)

    if args.open:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nArsiv Yoneticisi kapatildi.", flush=True)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
