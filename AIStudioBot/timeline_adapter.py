import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

from parser import TR_MAP

HEDEF_KLASORLER = {
    "ai_image": "media/images",
    "ai_video": "media/ai_video",
    "motion_backdrop": "media/images",
}

GECERLI_UZANTILAR = {
    "ai_image": {".jpg", ".jpeg", ".png", ".webp"},
    "ai_video": {".mp4", ".mov", ".webm", ".mkv"},
    "motion_backdrop": {".jpg", ".jpeg", ".png", ".webp"},
}

# 10 KB altindaki bozuk / bos dosyalari hazir sayma
MIN_GECERLI_MEDYA_BAYT = 10_000

RESIMLI_MOTION_SABLONLARI = {
    "living_photo",
    "annotated_photo",
    "parallax_stage",
    "split_compare",
    "custom_html",
}


def timeline_yukle(timeline_yolu: Path) -> Dict[str, Any]:
    """
    BelgeselStudyosu v2 timeline.json dosyasini UTF-8 / UTF-8-BOM (utf-8-sig)
    uyumlu olarak okur ve dict olarak doner.
    """
    yol = Path(timeline_yolu)
    if not yol.exists():
        raise FileNotFoundError(f"timeline.json bulunamadi: {yol}")
    metin = yol.read_text(encoding="utf-8-sig")
    veri = json.loads(metin)
    if not isinstance(veri, dict):
        raise ValueError(f"Gecersiz timeline.json yapisi (nesne bekleniyordu): {yol}")
    return veri


def sahne_dosya_tabani(order_num: int, title: str, hane: int = 2) -> str:
    """
    Standart dosya tabani uretir (ornek: 04_Baslik).
    parser.py icindeki TR_MAP donusumuyle birebir uyumludur.
    """
    temiz = (title or "").translate(TR_MAP)
    temiz = re.sub(r"[^A-Za-z0-9\s_-]", "", temiz)
    temiz = re.sub(r"\s+", "_", temiz.strip())
    temiz = re.sub(r"_+", "_", temiz).strip("_")
    if not temiz:
        temiz = "Sahne"
    return f"{str(int(order_num)).zfill(max(2, hane))}_{temiz[:55]}"


def sure_bicimle(start_sec: float, end_sec: float) -> str:
    """Saniye araligini MM:SS - MM:SS formatina cevirir."""
    def _fmt(sn: float) -> str:
        toplam = max(0, int(round(sn)))
        dk, s = divmod(toplam, 60)
        saat, dk = divmod(dk, 60)
        if saat > 0:
            return f"{saat:02d}:{dk:02d}:{s:02d}"
        return f"{dk:02d}:{s:02d}"

    return f"{_fmt(start_sec)} - {_fmt(end_sec)}"


def _normalize_goreli_yol(yol_str: str) -> str:
    temiz = str(yol_str or "").strip().replace("\\", "/")
    while temiz.startswith("./"):
        temiz = temiz[2:]
    return temiz.lstrip("/")


def _aday_dosyayi_coz(project_dir: Path, yol_degeri: str, hedef_klasor: str) -> Optional[Path]:
    if not yol_degeri:
        return None
    temiz = _normalize_goreli_yol(yol_degeri)
    if not temiz:
        return None

    adaylar = [project_dir / temiz]
    if "/" not in temiz and hedef_klasor:
        adaylar.append(project_dir / hedef_klasor / temiz)

    for aday in adaylar:
        try:
            if aday.is_file() and aday.stat().st_size > MIN_GECERLI_MEDYA_BAYT:
                return aday
        except OSError:
            continue
    return None


def _motion_spec_al(sahne: Dict[str, Any]) -> Dict[str, Any]:
    ms = sahne.get("motionSpec")
    return ms if isinstance(ms, dict) else {}


def _motion_spec_verisi_al(sahne: Dict[str, Any]) -> Dict[str, Any]:
    ms = _motion_spec_al(sahne)
    data = ms.get("data")
    return data if isinstance(data, dict) else {}


def _motion_sahnesi_ai_arkaplan_istiyor_mu(sahne: Dict[str, Any]) -> bool:
    media_type = str(sahne.get("mediaType") or "").strip().lower()
    if media_type != "motion_graphic":
        return False
    ms = _motion_spec_al(sahne)
    ms_data = _motion_spec_verisi_al(sahne)
    if ms_data.get("needsAiBackdrop") is True:
        return True
    tpl = str(ms.get("template") or "").strip().lower()
    # living_photo scenes with visualPrompt & missing imagePath can also opt-in via needsAiBackdrop=True
    return tpl in RESIMLI_MOTION_SABLONLARI and ms_data.get("needsAiBackdrop") is True


def sahne_medyasi_hazir_mi(
    project_dir: Path,
    sahne: Dict[str, Any],
    hane: int = 2,
    sadece_ready_durumu: bool = False,
) -> Optional[Path]:
    """
    Sahnenin diskte hazir bir medya dosyasina (>10 KB) sahip olup olmadigini kontrol eder.
    Dosya varsa Path doner, yoksa None doner.

    sadece_ready_durumu=True verilirse yalnizca status == "ready" olan sahneler
    hazir kabul edilir.
    """
    is_motion_backdrop = bool(sahne.get("isMotionBackdrop")) or _motion_sahnesi_ai_arkaplan_istiyor_mu(sahne)
    if sadece_ready_durumu and not is_motion_backdrop and str(sahne.get("status") or "").strip().lower() != "ready":
        return None

    proje_koku = Path(project_dir)
    media_type = str(sahne.get("mediaType") or "").strip().lower()
    etkin_tip = "motion_backdrop" if is_motion_backdrop else media_type
    hedef_klasor = sahne.get("hedef_klasor") or HEDEF_KLASORLER.get(etkin_tip, "")
    izinli_uzantilar = GECERLI_UZANTILAR.get(etkin_tip, set())

    # 1. Explicit videoClips / imagePath / filename / motionSpec.data.imagePath kontrolu
    aday_yollar: List[str] = []
    if etkin_tip == "motion_backdrop":
        ms_data = _motion_spec_verisi_al(sahne)
        for anahtar in ("imagePath", "backgroundImage"):
            val = ms_data.get(anahtar)
            if isinstance(val, str) and val.strip():
                aday_yollar.append(val.strip())
        if sahne.get("imagePath"):
            aday_yollar.append(str(sahne["imagePath"]))
    elif media_type == "ai_video":
        klipler = sahne.get("videoClips")
        if isinstance(klipler, list) and klipler:
            ilk = klipler[0]
            if isinstance(ilk, dict) and ilk.get("path"):
                aday_yollar.append(str(ilk["path"]))
        if sahne.get("filename"):
            aday_yollar.append(str(sahne["filename"]))
    else:
        if sahne.get("imagePath"):
            aday_yollar.append(str(sahne["imagePath"]))
        if sahne.get("filename"):
            aday_yollar.append(str(sahne["filename"]))

    for yol_str in aday_yollar:
        bulunan = _aday_dosyayi_coz(proje_koku, yol_str, hedef_klasor)
        if bulunan is not None:
            if not izinli_uzantilar or bulunan.suffix.lower() in izinli_uzantilar:
                return bulunan

    # 2. Hedef klasorde sahne sira onekiyle (ornek: 02_*, 002_*) mevcut >10 KB dosya taramasi
    if hedef_klasor:
        klasor = proje_koku / hedef_klasor
        order_num = sahne.get("orderNumber") or sahne.get("index")
        if order_num is not None and klasor.is_dir():
            try:
                num_int = int(order_num)
                onekler = {
                    str(num_int).zfill(max(2, hane)),
                    f"{num_int:02d}",
                }
                eslesenler: List[Path] = []
                for dosya in sorted(klasor.iterdir()):
                    if not dosya.is_file():
                        continue
                    if izinli_uzantilar and dosya.suffix.lower() not in izinli_uzantilar:
                        continue
                    ad_eslesti = any(
                        dosya.name.startswith(f"{onek}_") or dosya.stem == onek
                        for onek in onekler
                    )
                    if ad_eslesti and dosya.stat().st_size > MIN_GECERLI_MEDYA_BAYT:
                        eslesenler.append(dosya)
                if eslesenler:
                    if etkin_tip == "motion_backdrop":
                        for aday in eslesenler:
                            if "backdrop" in aday.stem.lower() or "motion" in aday.stem.lower():
                                return aday
                    return eslesenler[0]
            except (ValueError, OSError):
                pass

    return None


def timeline_sahnelerini_getir(
    data: Dict[str, Any],
    gorev: str = "all",
    project_dir: Optional[Path] = None,
) -> List[Dict[str, Any]]:
    """
    timeline.json verisinden goreve uygun YZ sahnelerini doner:
      - gorev == "images" -> mediaType == "ai_image" + needsAiBackdrop==True olan motion_graphic sahneleri
      - gorev == "videos" -> mediaType == "ai_video"
      - gorev == "all"    -> hem "ai_image" (+ motion backdrop) hem "ai_video"
    """
    gorev_temiz = (gorev or "all").strip().lower()
    if gorev_temiz == "images":
        hedef_tipler = {"ai_image"}
    elif gorev_temiz == "videos":
        hedef_tipler = {"ai_video"}
    elif gorev_temiz == "all":
        hedef_tipler = {"ai_image", "ai_video"}
    else:
        raise ValueError(f"Gecersiz gorev tipi: {gorev!r} (images | videos | all olmali)")

    ham_sahneler = data.get("scenes")
    if not isinstance(ham_sahneler, list):
        return []

    maks_no = max(
        (int(sc.get("orderNumber") or (i + 1)) for i, sc in enumerate(ham_sahneler) if isinstance(sc, dict)),
        default=1,
    )
    hane = max(2, len(str(maks_no)))

    sonuc: List[Dict[str, Any]] = []
    for idx, sc in enumerate(ham_sahneler):
        if not isinstance(sc, dict):
            continue
        media_type = str(sc.get("mediaType") or "").strip().lower()
        is_motion_backdrop = (
            gorev_temiz in {"images", "all"} and _motion_sahnesi_ai_arkaplan_istiyor_mu(sc)
        )
        if media_type not in hedef_tipler and not is_motion_backdrop:
            continue

        order_num = int(sc.get("orderNumber") or (idx + 1))
        scene_id = str(sc.get("id") or f"scene_{order_num}")
        title = str(sc.get("cleanTitle") or sc.get("title") or f"Sahne {order_num}").strip()
        era = str(sc.get("era") or "Belirtilmemis").strip()
        ms = _motion_spec_al(sc)
        ms_data = _motion_spec_verisi_al(sc)
        if is_motion_backdrop:
            prompt_metni = str(
                ms_data.get("visualPrompt")
                or sc.get("imagePrompt")
                or sc.get("prompt")
                or sc.get("matchedExcerpt")
                or title
            ).strip()
        else:
            prompt_metni = str(
                sc.get("imagePrompt")
                or sc.get("prompt")
                or sc.get("videoPrompt")
                or sc.get("matchedExcerpt")
                or title
            ).strip()

        start_sec = float(sc.get("startSec") or 0.0)
        end_sec = float(sc.get("endSec") or start_sec)
        duration_sec = float(sc.get("durationSec") or sc.get("renderDurationSec") or max(0.0, end_sec - start_sec))
        status = str(sc.get("status") or "pending").strip().lower()
        etkin_tip = "motion_backdrop" if is_motion_backdrop else media_type
        hedef_klasor = HEDEF_KLASORLER[etkin_tip]
        temel_taban = sahne_dosya_tabani(order_num, title, hane=hane)
        dosya_tabani = f"{temel_taban}_backdrop" if is_motion_backdrop else temel_taban

        mevcut_dosya: Optional[Path] = None
        if project_dir is not None:
            mevcut_dosya = sahne_medyasi_hazir_mi(project_dir, sc, hane=hane, sadece_ready_durumu=False)

        explicit_img = (
            str(ms_data.get("imagePath") or ms_data.get("backgroundImage") or "").strip()
            if is_motion_backdrop
            else str(sc.get("imagePath") or "")
        )
        senkron_gerekli = (
            (mevcut_dosya is not None and (ms_data.get("needsAiBackdrop") is True or not explicit_img))
            if is_motion_backdrop
            else (mevcut_dosya is not None and status != "ready")
        )

        sonuc.append(
            {
                "id": scene_id,
                "index": idx,
                "orderNumber": order_num,
                "title": title,
                "era": era,
                "prompt": prompt_metni,
                "startSec": start_sec,
                "endSec": end_sec,
                "durationSec": duration_sec,
                "zaman": sure_bicimle(start_sec, end_sec),
                "mediaType": media_type,
                "updateMediaType": etkin_tip,
                "isMotionBackdrop": is_motion_backdrop,
                "motionTemplate": str(ms.get("template") or ""),
                "status": status,
                "hedef_klasor": hedef_klasor,
                "dosya_tabani": dosya_tabani,
                "hane": hane,
                "filename": str(sc.get("filename") or ""),
                "imagePath": explicit_img,
                "videoClips": sc.get("videoClips") if isinstance(sc.get("videoClips"), list) else [],
                "seedImagePath": sc.get("seedImagePath"),
                "mevcut_dosya": mevcut_dosya,
                "hazir": mevcut_dosya is not None,
                "timeline_senkron_gerekli": senkron_gerekli,
            }
        )

    return sonuc


def timeline_sahne_guncelle(
    timeline_yolu: Path,
    scene_id: str,
    goreli_yol: str,
    media_type: str,
    sure_sn: Optional[float] = None,
) -> Dict[str, Any]:
    """
    timeline.json icinde ilgili sahnenin medya alanlarini gunceller ve dosyayi
    atomik olarak (.tmp + os.replace) diske yazar. Diger sahnelere dokunmaz.
    """
    yol = Path(timeline_yolu)
    veri = timeline_yukle(yol)
    sahneler = veri.get("scenes")
    if not isinstance(sahneler, list):
        raise ValueError("timeline.json icinde 'scenes' listesi bulunamadi.")

    hedef_id = str(scene_id).strip()
    temiz_yol = _normalize_goreli_yol(goreli_yol)
    tip = (media_type or "").strip().lower()

    guncellenen: Optional[Dict[str, Any]] = None
    for idx, sc in enumerate(sahneler):
        if not isinstance(sc, dict):
            continue
        order_num = sc.get("orderNumber") or (idx + 1)
        sc_id = str(sc.get("id") or "")
        if (
            sc_id == hedef_id
            or str(order_num) == hedef_id
            or f"scene_{order_num}" == hedef_id
        ):
            if tip == "ai_image":
                sc["filename"] = temiz_yol
                sc["imagePath"] = temiz_yol
                sc["status"] = "ready"
            elif tip == "motion_backdrop":
                ms = sc.get("motionSpec")
                if not isinstance(ms, dict):
                    ms = {"template": "parallax_stage", "data": {}}
                    sc["motionSpec"] = ms
                ms_data = ms.get("data")
                if not isinstance(ms_data, dict):
                    ms_data = {}
                    ms["data"] = ms_data
                ms_data["imagePath"] = temiz_yol
                ms_data["needsAiBackdrop"] = False
            elif tip == "ai_video":
                sc["mediaType"] = "ai_video"
                sc["filename"] = temiz_yol
                klip: Dict[str, Any] = {
                    "path": temiz_yol,
                    "trimStartSec": 0,
                    "speed": 1.0,
                }
                if sure_sn is not None and float(sure_sn) > 0:
                    klip["durationSec"] = round(float(sure_sn), 3)
                sc["videoClips"] = [klip]
                sc["status"] = "ready"
            else:
                raise ValueError(f"Desteklenmeyen media_type: {media_type!r}")
            guncellenen = sc
            break

    if guncellenen is None:
        raise KeyError(f"timeline.json icinde sahne bulunamadi: scene_id={scene_id!r}")

    # Atomik yazma: ayni klasorde gecici .tmp dosyasi olustur -> fsync -> os.replace
    tmp_yolu = yol.with_name(f"{yol.name}.{os.getpid()}.tmp")
    try:
        icerik = json.dumps(veri, ensure_ascii=False, indent=2) + "\n"
        with open(tmp_yolu, "w", encoding="utf-8", newline="\n") as f:
            f.write(icerik)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_yolu, yol)
    except Exception:
        try:
            if tmp_yolu.exists():
                tmp_yolu.unlink()
        except OSError:
            pass
        raise

    return guncellenen


def projeleri_listele(projects_root: Optional[Path] = None) -> List[Path]:
    """
    ../projects/ altindaki timeline.json iceren proje klasorlerini son degistirilme
    tarihine gore (en yeni basta) listeler.
    """
    kok = Path(projects_root) if projects_root else (Path(__file__).resolve().parent.parent / "projects")
    if not kok.is_dir():
        return []

    bulunanlar: List[Path] = []
    for alt in kok.iterdir():
        if not alt.is_dir():
            continue
        tl = alt / "timeline.json"
        if tl.is_file():
            bulunanlar.append(tl)

    bulunanlar.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    return bulunanlar
