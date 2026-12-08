#!/usr/bin/env python3
"""
API-less Pexels Browser (Playwright) Search & HD Download helper for BelgeselStudyosu_v2.

Modes (JSON stdout):
  Search:
    python pexels_browser.py --mode search --type video|photo --query "ancient stone temple ruins" --limit 8
  Download:
    python pexels_browser.py --mode download --url "<url>" --id "<pexels_id>" --type video|photo --out "<target_path>"

Safety & Reliability:
  - Uses Playwright + local Chrome (channel="chrome") with fallback to bundled Chromium.
  - Strict landscape (16:9 / width >= height) filtering.
  - Disk cache (30 min TTL) + polite inter-request pacing.
  - Detects Cloudflare / access verification immediately without attempting to bypass/solve it,
    returning structured JSON (`blocked: true`) so the studio falls back cleanly to Pixabay/Wikimedia.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import time
import urllib.parse
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

SCRIPT_DIR = Path(__file__).resolve().parent
CACHE_DIR = SCRIPT_DIR / ".cache"
SEARCH_CACHE_FILE = CACHE_DIR / "pexels_search_cache.json"
RATE_LIMIT_FILE = CACHE_DIR / "pexels_last_req.txt"
CACHE_TTL_SEC = 30 * 60
MIN_REQUEST_INTERVAL_SEC = 0.8
MIN_VALID_MEDIA_BYTES = 50_000

DEFAULT_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

CLOUDFLARE_MARKERS = (
    "just a moment",
    "attention required",
    "verify you are human",
    "checking your browser",
    "cf-turnstile",
    "challenge-platform",
    "cloudflare ray id",
    "enable javascript and cookies to continue",
)


def emit_json(payload: Dict[str, Any], exit_code: int = 0) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    sys.exit(exit_code)


def normalize_query(query: str) -> str:
    return re.sub(r"\s+", " ", (query or "").strip())


def looks_like_cloudflare_block(title: str = "", html_snippet: str = "", status: int = 200) -> bool:
    combined = f"{title}\n{html_snippet[:6000]}".lower()
    if any(marker in combined for marker in CLOUDFLARE_MARKERS):
        return True
    if status in (403, 429, 503) and ("cloudflare" in combined or "captcha" in combined or len(html_snippet) < 4000):
        return True
    return False


def polite_rate_limit_wait() -> None:
    try:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        now = time.time()
        if RATE_LIMIT_FILE.exists():
            raw = RATE_LIMIT_FILE.read_text(encoding="utf-8").strip()
            last_ts = float(raw) if raw else 0.0
            elapsed = now - last_ts
            if 0 < elapsed < MIN_REQUEST_INTERVAL_SEC:
                time.sleep(MIN_REQUEST_INTERVAL_SEC - elapsed)
        RATE_LIMIT_FILE.write_text(f"{time.time():.3f}", encoding="utf-8")
    except Exception:
        pass


def load_search_cache(cache_key: str) -> Optional[List[Dict[str, Any]]]:
    try:
        if not SEARCH_CACHE_FILE.exists():
            return None
        data = json.loads(SEARCH_CACHE_FILE.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return None
        entry = data.get(cache_key)
        if not isinstance(entry, dict):
            return None
        ts = float(entry.get("ts", 0))
        if time.time() - ts > CACHE_TTL_SEC:
            return None
        results = entry.get("results")
        if isinstance(results, list) and len(results) > 0:
            return results
    except Exception:
        return None
    return None


def save_search_cache(cache_key: str, results: List[Dict[str, Any]]) -> None:
    if not results:
        return
    try:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        data: Dict[str, Any] = {}
        if SEARCH_CACHE_FILE.exists():
            try:
                loaded = json.loads(SEARCH_CACHE_FILE.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    data = loaded
            except Exception:
                data = {}
        now = time.time()
        # Prune expired entries and cap cache size to 120 entries
        fresh = {
            k: v
            for k, v in data.items()
            if isinstance(v, dict) and now - float(v.get("ts", 0)) <= CACHE_TTL_SEC
        }
        fresh[cache_key] = {"ts": now, "results": results}
        if len(fresh) > 120:
            oldest_keys = sorted(fresh.keys(), key=lambda k: float(fresh[k].get("ts", 0)))[: len(fresh) - 120]
            for k in oldest_keys:
                fresh.pop(k, None)
        SEARCH_CACHE_FILE.write_text(json.dumps(fresh, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


def launch_browser(playwright: Any):
    launch_args = [
        "--disable-blink-features=AutomationControlled",
        "--no-sandbox",
        "--disable-dev-shm-usage",
    ]
    # Prefer locally installed Chrome first, fall back to Playwright Chromium
    for channel in ("chrome", "msedge", None):
        try:
            kwargs: Dict[str, Any] = {"headless": True, "args": launch_args}
            if channel:
                kwargs["channel"] = channel
            return playwright.chromium.launch(**kwargs)
        except Exception:
            continue
    raise RuntimeError("Playwright tarayıcısı başlatılamadı (Chrome veya Chromium bulunamadı).")


def create_context(browser: Any):
    return browser.new_context(
        viewport={"width": 1366, "height": 860},
        locale="en-US",
        user_agent=DEFAULT_UA,
        extra_http_headers={
            "Accept-Language": "en-US,en;q=0.9",
        },
    )


def slug_to_title(slug_or_url: str, fallback: str) -> str:
    m = re.search(r"/(?:video|photo)/([^/?#]+)", slug_or_url or "")
    if m:
        slug = re.sub(r"-\d+$", "", m.group(1)).replace("-", " ").strip()
        if slug:
            return slug[0].upper() + slug[1:]
    return fallback


def pick_best_video_file(video_files: List[Dict[str, Any]]) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
    mp4s = []
    for f in video_files or []:
        if not isinstance(f, dict):
            continue
        link = str(f.get("link") or f.get("url") or "").strip()
        if not link:
            continue
        ft = str(f.get("file_type") or f.get("mime_type") or "").lower()
        if ft and "mp4" not in ft and not link.lower().split("?")[0].endswith(".mp4"):
            continue
        w = int(f.get("width") or 0)
        h = int(f.get("height") or 0)
        if w > 0 and h > 0 and w < h:
            continue
        mp4s.append({"link": link, "width": w, "height": h})

    if not mp4s:
        return None, None

    def hd_score(item: Dict[str, Any]) -> float:
        w = item["width"]
        if 1280 <= w <= 2048:
            return 10_000 - abs(1920 - w)
        return float(w)

    sorted_hd = sorted(mp4s, key=hd_score, reverse=True)
    best = sorted_hd[0]
    preview_candidates = [x for x in mp4s if 480 <= x["width"] <= 1280]
    preview = sorted(preview_candidates, key=lambda x: x["width"])[0] if preview_candidates else best
    return best, preview


def extract_media_items_from_json(
    obj: Any,
    media_type: str,
    query: str,
    out: Dict[str, Dict[str, Any]],
) -> None:
    """Recursively walks Pexels Next.js / v3 API JSON payloads to extract landscape media objects."""
    if isinstance(obj, list):
        for el in obj:
            extract_media_items_from_json(el, media_type, query, out)
        return
    if not isinstance(obj, dict):
        return

    # Pexels v3 API wraps items as {"id": "...", "type": "video"|"photo", "attributes": {...}}
    attrs = obj.get("attributes") if isinstance(obj.get("attributes"), dict) else obj
    item_type = str(obj.get("type") or attrs.get("type") or "").lower()

    if media_type == "video":
        video_obj = attrs.get("video") if isinstance(attrs.get("video"), dict) else None
        raw_id = attrs.get("id") or obj.get("id")
        vfiles = attrs.get("video_files") or (video_obj.get("video_files") if video_obj else None)
        if raw_id and (isinstance(vfiles, list) or item_type == "video" or video_obj is not None):
            pid = re.sub(r"\D+", "", str(raw_id))
            if pid:
                width = int(attrs.get("width") or (video_obj.get("width") if video_obj else 0) or 0)
                height = int(attrs.get("height") or (video_obj.get("height") if video_obj else 0) or 0)
                if width > 0 and height > 0 and width < height:
                    return
                best_f, prev_f = pick_best_video_file(vfiles if isinstance(vfiles, list) else [])
                # Also inspect direct video src field in Pexels v3 attributes
                direct_src = ""
                if video_obj:
                    direct_src = str(video_obj.get("src") or video_obj.get("hd") or video_obj.get("sd") or "").strip()
                if not best_f and direct_src:
                    best_f = {"link": direct_src, "width": width or 1920, "height": height or 1080}
                    prev_f = best_f

                img_obj = attrs.get("image") if isinstance(attrs.get("image"), dict) else None
                thumb = (
                    (img_obj.get("medium") or img_obj.get("large") or img_obj.get("small") if img_obj else None)
                    or (attrs.get("image") if isinstance(attrs.get("image"), str) else None)
                    or attrs.get("thumbnail")
                    or (
                        attrs.get("video_pictures")[0].get("picture")
                        if isinstance(attrs.get("video_pictures"), list)
                        and attrs.get("video_pictures")
                        and isinstance(attrs.get("video_pictures")[0], dict)
                        else ""
                    )
                    or ""
                )
                slug = str(attrs.get("slug") or "")
                raw_url = str(attrs.get("url") or "")
                page_url = (
                    raw_url
                    if raw_url.startswith("http")
                    else f"https://www.pexels.com/video/{slug}-{pid}/"
                    if slug
                    else f"https://www.pexels.com/video/{pid}/"
                )
                title = (
                    str(attrs.get("title") or attrs.get("alt") or attrs.get("description") or "").strip()
                    or slug_to_title(page_url, f"{query} (Pexels #{pid})")
                )
                user_obj = attrs.get("user") if isinstance(attrs.get("user"), dict) else {}
                author = str(
                    user_obj.get("name")
                    or f"{user_obj.get('first_name', '')} {user_obj.get('last_name', '')}".strip()
                    or "Pexels"
                ).strip() or "Pexels"
                duration = attrs.get("duration") or (video_obj.get("duration") if video_obj else None)
                try:
                    dur_val = float(duration) if duration is not None else None
                except Exception:
                    dur_val = None

                dl_url = (
                    best_f["link"]
                    if best_f
                    else f"https://www.pexels.com/download/video/{pid}/"
                )
                preview_url = prev_f["link"] if prev_f else dl_url
                final_w = (best_f["width"] if best_f and best_f["width"] > 0 else width) or 1920
                final_h = (best_f["height"] if best_f and best_f["height"] > 0 else height) or 1080
                if final_w < final_h:
                    return

                existing = out.get(pid)
                # Prefer records with direct mp4 stream URL over download redirect
                if existing and "videos.pexels.com" in existing.get("downloadUrl", "") and "videos.pexels.com" not in dl_url:
                    return
                out[pid] = {
                    "id": pid,
                    "title": title,
                    "thumbnail": str(thumb or ""),
                    "previewUrl": preview_url,
                    "downloadUrl": dl_url,
                    "pageUrl": page_url,
                    "width": final_w,
                    "height": final_h,
                    "duration": round(dur_val, 2) if dur_val and dur_val > 0 else None,
                    "author": author,
                }
                return

    else:
        # Photo extraction
        raw_id = attrs.get("id") or obj.get("id")
        img_src = attrs.get("src") if isinstance(attrs.get("src"), dict) else None
        img_obj = attrs.get("image") if isinstance(attrs.get("image"), dict) else None
        has_photo_signal = (
            item_type == "photo"
            or img_src is not None
            or (img_obj is not None and not attrs.get("video") and not attrs.get("video_files"))
        )
        if raw_id and has_photo_signal:
            pid = re.sub(r"\D+", "", str(raw_id))
            if pid:
                width = int(attrs.get("width") or 0)
                height = int(attrs.get("height") or 0)
                if width > 0 and height > 0 and width < height:
                    return
                dl = ""
                thumb = ""
                if img_src:
                    dl = str(img_src.get("large2x") or img_src.get("original") or img_src.get("large") or "")
                    thumb = str(img_src.get("medium") or img_src.get("large") or dl)
                elif img_obj:
                    dl = str(img_obj.get("large") or img_obj.get("download_link") or img_obj.get("medium") or "")
                    thumb = str(img_obj.get("medium") or img_obj.get("small") or dl)
                if not dl:
                    dl = f"https://images.pexels.com/photos/{pid}/pexels-photo-{pid}.jpeg?auto=compress&cs=tinysrgb&w=1920"
                if not thumb:
                    thumb = f"https://images.pexels.com/photos/{pid}/pexels-photo-{pid}.jpeg?auto=compress&cs=tinysrgb&w=800"
                slug = str(attrs.get("slug") or "")
                raw_url = str(attrs.get("url") or "")
                page_url = (
                    raw_url
                    if raw_url.startswith("http")
                    else f"https://www.pexels.com/photo/{slug}-{pid}/"
                    if slug
                    else f"https://www.pexels.com/photo/{pid}/"
                )
                title = (
                    str(attrs.get("alt") or attrs.get("title") or attrs.get("description") or "").strip()
                    or slug_to_title(page_url, f"{query} (Pexels #{pid})")
                )
                user_obj = attrs.get("user") if isinstance(attrs.get("user"), dict) else {}
                author = str(
                    attrs.get("photographer")
                    or user_obj.get("name")
                    or f"{user_obj.get('first_name', '')} {user_obj.get('last_name', '')}".strip()
                    or "Pexels"
                ).strip() or "Pexels"
                out[pid] = {
                    "id": pid,
                    "title": title,
                    "thumbnail": thumb,
                    "previewUrl": thumb,
                    "downloadUrl": dl,
                    "pageUrl": page_url,
                    "width": width or 1920,
                    "height": height or 1280,
                    "duration": None,
                    "author": author,
                }
                return

    for val in obj.values():
        if isinstance(val, (dict, list)):
            extract_media_items_from_json(val, media_type, query, out)


def extract_items_from_dom(page: Any, media_type: str, query: str) -> List[Dict[str, Any]]:
    raw_items = page.evaluate(
        """(mediaType) => {
            const out = [];
            const seen = new Set();
            const selector = mediaType === 'video' ? 'a[href*="/video/"]' : 'a[href*="/photo/"]';
            const links = Array.from(document.querySelectorAll(selector));
            for (const a of links) {
                const href = a.getAttribute('href') || '';
                const m = href.match(/\\/(?:video|photo)\\/(?:[^/?#]*-)?(\\d+)\\/?/);
                if (!m) continue;
                const id = m[1];
                if (seen.has(id)) continue;
                const article = a.closest('article') || a.parentElement;
                const img = (article && article.querySelector('img')) || a.querySelector('img');
                const video = article && article.querySelector('video');
                const source = video && video.querySelector('source');
                const rect = (img || video || a).getBoundingClientRect();
                const natW = (img && img.naturalWidth) || 0;
                const natH = (img && img.naturalHeight) || 0;
                const w = natW || Math.round(rect.width) || 0;
                const h = natH || Math.round(rect.height) || 0;
                // Skip strictly portrait items when dimensions are visible
                if (w > 20 && h > 20 && w < h * 0.98) continue;
                const thumb = (img && (img.currentSrc || img.src)) || (video && video.poster) || '';
                const videoSrc = (source && source.src) || (video && video.src) || '';
                const alt = (img && img.alt) || a.getAttribute('title') || a.getAttribute('aria-label') || '';
                const textContent = (article && article.innerText) || '';
                const durMatch = textContent.match(/\\b(\\d{1,2}):(\\d{2})\\b/);
                let durationSec = null;
                if (durMatch) {
                    durationSec = parseInt(durMatch[1], 10) * 60 + parseInt(durMatch[2], 10);
                }
                seen.add(id);
                out.push({
                    id,
                    href: href.startsWith('http') ? href : ('https://www.pexels.com' + href),
                    alt,
                    thumb,
                    videoSrc,
                    width: w,
                    height: h,
                    durationSec,
                });
                if (out.length >= 24) break;
            }
            return out;
        }""",
        media_type,
    )

    items: List[Dict[str, Any]] = []
    for row in raw_items or []:
        pid = str(row.get("id") or "").strip()
        if not pid:
            continue
        page_url = str(row.get("href") or "")
        title = str(row.get("alt") or "").strip() or slug_to_title(page_url, f"{query} (Pexels #{pid})")
        thumb = str(row.get("thumb") or "").strip()
        if media_type == "video":
            dl_url = str(row.get("videoSrc") or "").strip() or f"https://www.pexels.com/download/video/{pid}/"
            preview_url = str(row.get("videoSrc") or "").strip() or dl_url
            w = int(row.get("width") or 0)
            h = int(row.get("height") or 0)
            if w < 640 or h < 360:
                w, h = 1920, 1080
        else:
            dl_url = f"https://images.pexels.com/photos/{pid}/pexels-photo-{pid}.jpeg?auto=compress&cs=tinysrgb&w=1920"
            preview_url = thumb or f"https://images.pexels.com/photos/{pid}/pexels-photo-{pid}.jpeg?auto=compress&cs=tinysrgb&w=800"
            thumb = preview_url
            w = int(row.get("width") or 0)
            h = int(row.get("height") or 0)
            if w < 640 or h < 360:
                w, h = 1920, 1280
        items.append(
            {
                "id": pid,
                "title": title,
                "thumbnail": thumb,
                "previewUrl": preview_url,
                "downloadUrl": dl_url,
                "pageUrl": page_url,
                "width": w,
                "height": h,
                "duration": row.get("durationSec"),
                "author": "Pexels",
            }
        )
    return items


def run_search(
    media_type: str, query: str, limit: int, timeout_sec: int, use_cache: bool, page_num: int = 1
) -> Dict[str, Any]:
    clean_q = normalize_query(query)
    if not clean_q:
        return {"ok": False, "blocked": False, "error": "Arama sorgusu boş.", "results": []}

    safe_page = max(1, int(page_num or 1))
    cache_key = hashlib.sha1(f"{media_type}:{clean_q.lower()}:p{safe_page}".encode("utf-8")).hexdigest()
    if use_cache:
        cached = load_search_cache(cache_key)
        if cached:
            return {
                "ok": True,
                "cached": True,
                "blocked": False,
                "query": clean_q,
                "type": media_type,
                "page": safe_page,
                "results": cached[:limit],
            }

    from playwright.sync_api import sync_playwright

    polite_rate_limit_wait()

    path_prefix = "videos/" if media_type == "video" else ""
    encoded_q = urllib.parse.quote(clean_q)
    page_qs = f"&page={safe_page}" if safe_page > 1 else ""
    search_url = f"https://www.pexels.com/search/{path_prefix}{encoded_q}/?orientation=landscape{page_qs}"

    captured_json_payloads: List[Any] = []
    nav_status = 200

    with sync_playwright() as p:
        browser = launch_browser(p)
        try:
            context = create_context(browser)
            page = context.new_page()
            page.set_default_timeout(timeout_sec * 1000)

            def on_response(resp: Any) -> None:
                try:
                    u = resp.url.lower()
                    if "pexels.com" not in u:
                        return
                    ct = (resp.headers.get("content-type") or "").lower()
                    if "application/json" not in ct:
                        return
                    if any(k in u for k in ("/api/v3/search", "/search/", "videos", "photos", "media")):
                        if resp.status == 200:
                            captured_json_payloads.append(resp.json())
                except Exception:
                    pass

            page.on("response", on_response)

            resp = page.goto(search_url, wait_until="domcontentloaded", timeout=timeout_sec * 1000)
            if resp is not None:
                nav_status = resp.status

            title = page.title() or ""
            html_head = page.content()[:8000]
            if looks_like_cloudflare_block(title, html_head, nav_status):
                return {
                    "ok": False,
                    "blocked": True,
                    "status": nav_status,
                    "warning": (
                        "Pexels tarayıcı isteği Cloudflare / erişim doğrulamasıyla karşılaştı; "
                        "Pixabay/Wikimedia yedeğine ve 'Pexels'te Ara' bağlantısına geçiliyor."
                    ),
                    "results": [],
                }

            # Wait briefly for results grid to hydrate
            target_sel = 'a[href*="/video/"]' if media_type == "video" else 'a[href*="/photo/"]'
            try:
                page.wait_for_selector(target_sel, timeout=min(8000, timeout_sec * 1000))
            except Exception:
                # Re-check if Cloudflare appeared after initial load
                title_after = page.title() or ""
                html_after = page.content()[:8000]
                if looks_like_cloudflare_block(title_after, html_after, nav_status):
                    return {
                        "ok": False,
                        "blocked": True,
                        "status": nav_status,
                        "warning": (
                            "Pexels erişim doğrulaması nedeniyle sonuçlar çekilemedi; "
                            "Pixabay/Wikimedia yedeği kullanılıyor."
                        ),
                        "results": [],
                    }

            # Parse embedded __NEXT_DATA__ if present
            try:
                next_data_raw = page.evaluate(
                    "() => { const el = document.getElementById('__NEXT_DATA__'); return el ? el.textContent : null; }"
                )
                if next_data_raw:
                    captured_json_payloads.append(json.loads(next_data_raw))
            except Exception:
                pass

            by_id: Dict[str, Dict[str, Any]] = {}
            for payload in captured_json_payloads:
                extract_media_items_from_json(payload, media_type, clean_q, by_id)

            # Enrich/fallback from live DOM cards
            dom_items = extract_items_from_dom(page, media_type, clean_q)
            for item in dom_items:
                pid = item["id"]
                if pid not in by_id:
                    by_id[pid] = item
                else:
                    if not by_id[pid].get("thumbnail") and item.get("thumbnail"):
                        by_id[pid]["thumbnail"] = item["thumbnail"]
                    if by_id[pid].get("duration") is None and item.get("duration") is not None:
                        by_id[pid]["duration"] = item["duration"]

            results = list(by_id.values())
            # Strictly enforce landscape aspect ratio
            results = [r for r in results if int(r.get("width") or 1920) >= int(r.get("height") or 1080)]

            if results:
                save_search_cache(cache_key, results)

            return {
                "ok": True,
                "cached": False,
                "blocked": False,
                "query": clean_q,
                "type": media_type,
                "results": results[:limit],
            }
        finally:
            browser.close()


def validate_media_bytes(data: bytes, media_type: str, content_type: str) -> Tuple[bool, str]:
    size = len(data)
    if size < MIN_VALID_MEDIA_BYTES:
        return False, f"İndirilen dosya çok küçük ({size} bayt < 50 KB) — geçerli medya değil."
    head = data[:512]
    head_lower = head.lstrip().lower()
    if (
        head_lower.startswith(b"<!doctype")
        or head_lower.startswith(b"<html")
        or head_lower.startswith(b"<head")
        or head_lower.startswith(b"<?xml")
        or b"cloudflare" in head_lower
        or "text/html" in (content_type or "").lower()
    ):
        return False, "Medya yerine HTML/Cloudflare sayfası döndü."

    if media_type == "video":
        # MP4/MOV ('ftyp' in first 32 bytes) or WebM/MKV (EBML 0x1A45DFA3)
        has_ftyp = b"ftyp" in data[:32]
        has_ebml = data[:4] == b"\x1a\x45\xdf\xa3"
        if not (has_ftyp or has_ebml):
            return False, "Dosya başlığı geçerli bir MP4/WebM videosu değil."
    else:
        is_jpeg = data[:3] == b"\xff\xd8\xff"
        is_png = data[:8] == b"\x89PNG\r\n\x1a\n"
        is_webp = data[:4] == b"RIFF" and data[8:12] == b"WEBP"
        if not (is_jpeg or is_png or is_webp):
            return False, "Dosya başlığı geçerli bir JPG/PNG/WebP görseli değil."

    return True, "ok"


def resolve_video_stream_from_page(page: Any, pexels_id: str, timeout_sec: int) -> Tuple[Optional[str], bool]:
    """Visits the Pexels video page cleanly to read the direct HD MP4 URL if needed."""
    video_page_url = f"https://www.pexels.com/video/{pexels_id}/"
    captured: List[Any] = []

    def on_resp(r: Any) -> None:
        try:
            ct = (r.headers.get("content-type") or "").lower()
            if "application/json" in ct and "pexels.com" in r.url.lower() and r.status == 200:
                captured.append(r.json())
        except Exception:
            pass

    page.on("response", on_resp)
    resp = page.goto(video_page_url, wait_until="domcontentloaded", timeout=timeout_sec * 1000)
    status = resp.status if resp else 200
    if looks_like_cloudflare_block(page.title() or "", page.content()[:6000], status):
        return None, True

    try:
        page.wait_for_selector("video, #__NEXT_DATA__", timeout=6000)
    except Exception:
        pass

    try:
        nd = page.evaluate("() => { const el = document.getElementById('__NEXT_DATA__'); return el ? el.textContent : null; }")
        if nd:
            captured.append(json.loads(nd))
    except Exception:
        pass

    by_id: Dict[str, Dict[str, Any]] = {}
    for payload in captured:
        extract_media_items_from_json(payload, "video", pexels_id, by_id)
    if pexels_id in by_id and "videos.pexels.com" in by_id[pexels_id].get("downloadUrl", ""):
        return by_id[pexels_id]["downloadUrl"], False

    # Check direct <video> / <source> DOM element
    try:
        dom_src = page.evaluate(
            """() => {
                const s = document.querySelector('video source[src*=".mp4"], video[src*=".mp4"]');
                return s ? (s.getAttribute('src') || s.src) : '';
            }"""
        )
        if dom_src and str(dom_src).startswith("http"):
            return str(dom_src), False
    except Exception:
        pass

    return None, False


def run_download(
    media_type: str,
    url: str,
    pexels_id: str,
    out_path: str,
    timeout_sec: int,
) -> Dict[str, Any]:
    if not out_path:
        return {"ok": False, "blocked": False, "error": "Hedef dosya yolu (--out) boş."}

    clean_id = re.sub(r"\D+", "", pexels_id or "")
    if not clean_id and url:
        m = re.search(r"/(?:video|photo)/(?:[^/?#]*-)?(\d+)", url)
        if m:
            clean_id = m.group(1)

    target = Path(out_path).resolve()
    target.parent.mkdir(parents=True, exist_ok=True)

    candidate_urls: List[str] = []
    if url and url.startswith("http"):
        candidate_urls.append(url)
    if clean_id:
        if media_type == "video":
            dl_ep = f"https://www.pexels.com/download/video/{clean_id}/"
            if dl_ep not in candidate_urls:
                candidate_urls.append(dl_ep)
        else:
            img_cdn = f"https://images.pexels.com/photos/{clean_id}/pexels-photo-{clean_id}.jpeg?auto=compress&cs=tinysrgb&w=1920"
            if img_cdn not in candidate_urls:
                candidate_urls.append(img_cdn)
            dl_ep = f"https://www.pexels.com/download/photo/{clean_id}/"
            if dl_ep not in candidate_urls:
                candidate_urls.append(dl_ep)

    if not candidate_urls:
        return {"ok": False, "blocked": False, "error": "İndirme için geçerli --url veya --id gereklidir."}

    from playwright.sync_api import sync_playwright

    polite_rate_limit_wait()

    last_error = "Medya indirilemedi."
    was_blocked = False

    with sync_playwright() as p:
        browser = launch_browser(p)
        try:
            context = create_context(browser)
            req_headers = {
                "Referer": "https://www.pexels.com/",
                "Accept": "*/*",
            }

            def try_fetch_url(u: str) -> Optional[Dict[str, Any]]:
                nonlocal last_error, was_blocked
                try:
                    resp = context.request.get(
                        u,
                        headers=req_headers,
                        timeout=timeout_sec * 1000,
                        max_redirects=6,
                    )
                    ct = resp.headers.get("content-type", "")
                    body = resp.body()
                    if resp.status >= 400:
                        snippet = body[:2000].decode("utf-8", errors="ignore")
                        if looks_like_cloudflare_block("", snippet, resp.status):
                            was_blocked = True
                            last_error = f"Pexels indirme erişim doğrulaması döndürdü (HTTP {resp.status})."
                        else:
                            last_error = f"Pexels indirme hatası (HTTP {resp.status})."
                        return None
                    valid, reason = validate_media_bytes(body, media_type, ct)
                    if not valid:
                        snippet = body[:2000].decode("utf-8", errors="ignore")
                        if looks_like_cloudflare_block("", snippet, resp.status):
                            was_blocked = True
                        last_error = reason
                        return None
                    target.write_bytes(body)
                    return {
                        "ok": True,
                        "blocked": False,
                        "path": str(target),
                        "sizeBytes": len(body),
                        "contentType": ct or ("video/mp4" if media_type == "video" else "image/jpeg"),
                        "sourceUrl": u,
                    }
                except Exception as exc:
                    last_error = str(exc)
                    return None

            for cand_url in candidate_urls:
                res = try_fetch_url(cand_url)
                if res:
                    return res

            # If video direct/download URL failed and we have an ID, try resolving HD stream from video page
            if media_type == "video" and clean_id and not was_blocked:
                page = context.new_page()
                page.set_default_timeout(timeout_sec * 1000)
                stream_url, blocked_now = resolve_video_stream_from_page(page, clean_id, min(timeout_sec, 20))
                if blocked_now:
                    was_blocked = True
                    last_error = "Pexels video sayfası erişim doğrulaması döndürdü."
                elif stream_url and stream_url not in candidate_urls:
                    res = try_fetch_url(stream_url)
                    if res:
                        return res

        finally:
            browser.close()

    if target.exists() and target.stat().st_size < MIN_VALID_MEDIA_BYTES:
        try:
            target.unlink()
        except Exception:
            pass

    return {
        "ok": False,
        "blocked": was_blocked,
        "error": last_error,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="API-less Pexels Playwright search & download helper")
    parser.add_argument("--mode", required=True, choices=["search", "download"])
    parser.add_argument("--type", required=True, choices=["video", "photo"])
    parser.add_argument("--query", default="")
    parser.add_argument("--limit", type=int, default=8)
    parser.add_argument("--page", type=int, default=1)
    parser.add_argument("--url", default="")
    parser.add_argument("--id", default="")
    parser.add_argument("--out", default="")
    parser.add_argument("--timeout", type=int, default=20)
    parser.add_argument("--no-cache", action="store_true")
    args = parser.parse_args()

    try:
        if args.mode == "search":
            limit = max(1, min(30, int(args.limit)))
            page_num = max(1, int(args.page))
            timeout_sec = max(8, min(30, int(args.timeout)))
            result = run_search(
                args.type, args.query, limit, timeout_sec, use_cache=not args.no_cache, page_num=page_num
            )
            emit_json(result, exit_code=0)
        else:
            timeout_sec = max(15, min(90, int(args.timeout if args.timeout != 20 else 45)))
            result = run_download(args.type, args.url, args.id, args.out, timeout_sec)
            emit_json(result, exit_code=0 if result.get("ok") else 1)
    except Exception as exc:
        emit_json(
            {
                "ok": False,
                "blocked": False,
                "error": f"Pexels tarayıcı hatası: {exc}",
                "results": [],
            },
            exit_code=1,
        )


if __name__ == "__main__":
    main()
