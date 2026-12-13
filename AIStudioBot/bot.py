import argparse
import inspect
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

from rich.console import Console
from rich.panel import Panel
from rich.prompt import Prompt

import config
from ai_studio_driver import AIStudioDriver
from fallback_policy import FallbackKararMotoru
from gemini_driver import GeminiDriver
from parser import Sahne, prompt_dosyasini_oku
from timeline_adapter import (
    MIN_GECERLI_MEDYA_BAYT,
    projeleri_listele,
    sahne_medyasi_hazir_mi,
    timeline_sahne_guncelle,
    timeline_sahnelerini_getir,
    timeline_yukle,
)

if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
    except Exception:
        pass
if hasattr(sys.stderr, "reconfigure"):
    try:
        sys.stderr.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
    except Exception:
        pass

console = Console()
CACHE_DOSYASI = Path(__file__).parent / "ceviriler_cache.json"
OTOMATIK_BEKLEME_SN = getattr(config, "OTOMATIK_BEKLEME_SN", 4)
MAKS_ARDISIK_HATA = getattr(config, "MAKS_ARDISIK_HATA", 2)
HAZIRLIK_ZAMAN_ASIMI_SN = float(getattr(config, "HAZIRLIK_ZAMAN_ASIMI_SN", 25))
GORSEL_URETIM_ZAMAN_ASIMI_SN = int(getattr(config, "URETIM_ZAMAN_ASIMI_SN", 120))
VIDEO_URETIM_ZAMAN_ASIMI_SN = int(getattr(config, "VIDEO_URETIM_ZAMAN_ASIMI_SN", 180))
CEVIRI_ZAMAN_ASIMI_SN = 5.0
_ceviri_ardisik_hata = 0


def _canli_log(mesaj: str) -> None:
    print(mesaj, flush=True)


def _nabiz_yaz(etiket: str = "") -> None:
    temiz = str(etiket or "").strip()
    if temiz:
        _canli_log(f"[AIStudioBot] ♥ Nabız · {temiz}")
    else:
        _canli_log("[AIStudioBot] ♥ Nabız")


def _nabizli_bekle(saniye: float, etiket: str = "", aralik_sn: float = 15.0) -> None:
    """
    Kısa beklemelerde tek time.sleep çağrısı yapar; uzun beklemelerde
    donma/sessizlik watchdog'una düzenli nabız satırı gönderir.
    """
    kalan = max(0.0, float(saniye))
    if kalan <= 0.0:
        return
    adim = max(5.0, float(aralik_sn))
    if kalan <= adim:
        time.sleep(kalan)
        return
    while kalan > 0.0:
        parca = min(adim, kalan)
        time.sleep(parca)
        kalan -= parca
        if kalan > 0.0:
            _nabiz_yaz(etiket or "bekleniyor")

try:
    ceviri_onbellegi = (
        json.loads(CACHE_DOSYASI.read_text(encoding="utf-8"))
        if CACHE_DOSYASI.exists()
        else {}
    )
except Exception:
    ceviri_onbellegi = {}


def bip_cal(uyari: bool = False):
    try:
        import winsound
        if uyari:
            winsound.MessageBeep(winsound.MB_ICONHAND)
            time.sleep(0.3)
            winsound.MessageBeep(winsound.MB_ICONHAND)
        else:
            winsound.MessageBeep(winsound.MB_ICONASTERISK)
    except Exception:
        pass


def _cache_kaydet():
    try:
        CACHE_DOSYASI.write_text(
            json.dumps(ceviri_onbellegi, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    except Exception:
        pass


def _google_gtx_cevir(metin: str, timeout_sn: float = CEVIRI_ZAMAN_ASIMI_SN) -> str:
    params = urllib.parse.urlencode({
        "client": "gtx",
        "sl": "en",
        "tl": "tr",
        "dt": "t",
        "q": metin[:1200],
    })
    url = f"https://translate.googleapis.com/translate_a/single?{params}"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=timeout_sn) as resp:
        veri = json.loads(resp.read().decode("utf-8"))
    return "".join(parca[0] for parca in veri[0] if parca and parca[0])


def _mymemory_cevir(metin: str, timeout_sn: float = CEVIRI_ZAMAN_ASIMI_SN) -> str:
    """
    deep_translator.MyMemoryTranslator timeout=None ile sonsuza kadar asili kalabildigi icin
    dogrudan siki timeout=5s urllib cagrisi kullanilir.
    """
    params = urllib.parse.urlencode({
        "q": metin[:450],
        "langpair": "en|tr",
    })
    url = f"https://api.mymemory.translated.net/get?{params}"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=timeout_sn) as resp:
        veri = json.loads(resp.read().decode("utf-8"))
    return str(((veri.get("responseData") or {}).get("translatedText")) or "").strip()


def turkceye_cevir(metin: str, otomatik_mod: bool = False) -> str:
    global _ceviri_ardisik_hata
    if not metin:
        return ""
    if metin in ceviri_onbellegi:
        return ceviri_onbellegi[metin]

    # Ag / rate-limit nedeniyle 3 kez ust uste zaman asimina ugradiysa oturumun kalaninda sessizce atla
    if _ceviri_ardisik_hata >= 3:
        return "(TR onizleme atlandi)"

    timeout_sn = 4.0 if otomatik_mod else CEVIRI_ZAMAN_ASIMI_SN
    try:
        sonuc = _google_gtx_cevir(metin, timeout_sn=timeout_sn)
        if sonuc:
            _ceviri_ardisik_hata = 0
            ceviri_onbellegi[metin] = sonuc
            _cache_kaydet()
            return sonuc
    except Exception:
        pass

    # Otomatik otopilot modunda yedek harici servisi bekleyip zaman kaybetme; sessizce atla
    if not otomatik_mod:
        try:
            sonuc = _mymemory_cevir(metin, timeout_sn=CEVIRI_ZAMAN_ASIMI_SN)
            if sonuc:
                _ceviri_ardisik_hata = 0
                ceviri_onbellegi[metin] = sonuc
                _cache_kaydet()
                return sonuc
        except Exception:
            pass

    _ceviri_ardisik_hata += 1
    return "(TR onizleme atlandi)"


def iki_k_ipuclarini_bul(prompt: str, baslik: str = "") -> List[str]:
    yakalananlar: List[str] = []

    temiz_en = prompt.lower()
    for haric in ("no text", "no printed books", "no printed pages", "no watermark"):
        temiz_en = temiz_en.replace(haric, "")

    en_liste = getattr(config, "IKI_K_IPUCU_EN", getattr(config, "IKI_K_IPUCU_KELIMELERI", []))
    for kelime in en_liste:
        if re.search(rf"(?<!\w){re.escape(kelime.lower())}(?!\w)", temiz_en):
            if kelime not in yakalananlar:
                yakalananlar.append(kelime)

    temiz_tr = baslik.lower()
    tr_liste = getattr(config, "IKI_K_IPUCU_TR", [])
    for kelime in tr_liste:
        if kelime.lower() in temiz_tr:
            if kelime not in yakalananlar:
                yakalananlar.append(kelime)

    return yakalananlar


def sahne_zaten_var_mi(klasor: Path, sahne: Sahne, hane: int) -> Optional[Path]:
    onek = str(sahne.no).zfill(hane)
    if not klasor.exists():
        return None
    for dosya in klasor.iterdir():
        try:
            if (
                dosya.is_file()
                and dosya.stat().st_size > MIN_GECERLI_MEDYA_BAYT
                and (dosya.name.startswith(f"{onek}_") or dosya.stem == onek)
            ):
                return dosya
        except OSError:
            continue
    return None


def sahne_bilgisini_yazdir(
    sahne: Sahne,
    toplam: int,
    aktif_prompt: str,
    detay_coz: str,
    otomatik_mod: bool = False,
) -> List[str]:
    tr_metin = turkceye_cevir(aktif_prompt, otomatik_mod=otomatik_mod)
    yakalananlar = iki_k_ipuclarini_bul(aktif_prompt, sahne.baslik)

    ipucu = ""
    if yakalananlar:
        ozet = ", ".join(yakalananlar[:6])
        ipucu = (
            f"\n\n[bold black on yellow] ⚠️ {detay_coz} ONERISI [/bold black on yellow] "
            f"[bold yellow]Yazi / parsomen / kitap / yakin cekim tespit edildi ({ozet})[/bold yellow]"
        )

    mod_etiketi = " [bold black on green] 🤖 OTOMATIK [/bold black on green]" if otomatik_mod else ""
    icerik = (
        f"[bold cyan]Zaman:[/bold cyan] {sahne.zaman}  |  [bold cyan]Donem:[/bold cyan] {sahne.donem}\n\n"
        f"[bold white]🇬🇧 EN:[/bold white] {aktif_prompt}\n\n"
        f"[bold green]🇹🇷 TR:[/bold green] {tr_metin}"
        f"{ipucu}"
    )

    console.print()
    console.print(
        Panel(
            icerik,
            title=f"[bold magenta]SAHNE {sahne.no} / {toplam}: {sahne.baslik}[/bold magenta]{mod_etiketi}",
            border_style="yellow" if yakalananlar else ("green" if otomatik_mod else "cyan"),
        )
    )
    return yakalananlar


def timeline_sahne_bilgisini_yazdir(
    sahne: Dict[str, Any],
    sira_idx: int,
    toplam: int,
    aktif_prompt: str,
    detay_coz: str,
    otomatik_mod: bool = False,
) -> List[str]:
    tr_metin = turkceye_cevir(aktif_prompt, otomatik_mod=otomatik_mod)
    media_type = sahne["mediaType"]
    is_motion_backdrop = bool(sahne.get("isMotionBackdrop"))
    yakalananlar = (
        iki_k_ipuclarini_bul(aktif_prompt, sahne["title"])
        if (media_type == "ai_image" or is_motion_backdrop)
        else []
    )

    ipucu = ""
    if is_motion_backdrop:
        sablon_notu = f" · {sahne.get('motionTemplate')}" if sahne.get("motionTemplate") else ""
        ipucu = (
            f"\n\n[bold black on yellow] 🖼️ {detay_coz} ARKA PLAN ({sablon_notu.lstrip(' · ') or 'motion_graphic'}) [/bold black on yellow] "
            f"[bold yellow]Animasyon sahnesi icin 2.5D/Ken Burns arka plan gorseli uretiliyor[/bold yellow]"
        )
    elif yakalananlar:
        ozet = ", ".join(yakalananlar[:6])
        ipucu = (
            f"\n\n[bold black on yellow] ⚠️ {detay_coz} ONERISI [/bold black on yellow] "
            f"[bold yellow]Yazi / parsomen / kitap / yakin cekim tespit edildi ({ozet})[/bold yellow]"
        )

    if media_type == "ai_video":
        tip_etiketi = "[bold white on blue] 🎬 YZ VIDEO (Omni 1.2 Flash) [/bold white on blue]"
    elif is_motion_backdrop:
        tip_etiketi = "[bold black on yellow] 🖼️ ANIMASYON ARKA PLANI [/bold black on yellow]"
    else:
        tip_etiketi = "[bold black on cyan] 🖼️ YZ RESIM [/bold black on cyan]"
    mod_etiketi = " [bold black on green] 🤖 OTOMATIK [/bold black on green]" if otomatik_mod else ""

    icerik = (
        f"{tip_etiketi}  [bold cyan]ID:[/bold cyan] {sahne['id']}  |  "
        f"[bold cyan]Zaman:[/bold cyan] {sahne['zaman']} ({sahne['durationSec']:.1f}s)  |  "
        f"[bold cyan]Hedef:[/bold cyan] {sahne['hedef_klasor']}/\n"
        f"[bold cyan]Donem:[/bold cyan] {sahne['era']}\n\n"
        f"[bold white]🇬🇧 EN:[/bold white] {aktif_prompt}\n\n"
        f"[bold green]🇹🇷 TR:[/bold green] {tr_metin}"
        f"{ipucu}"
    )

    border = "magenta" if media_type == "ai_video" else ("yellow" if yakalananlar else ("green" if otomatik_mod else "cyan"))
    console.print()
    console.print(
        Panel(
            icerik,
            title=(
                f"[bold magenta]SAHNE #{sahne['orderNumber']} ({sira_idx}/{toplam}): "
                f"{sahne['title']}[/bold magenta]{mod_etiketi}"
            ),
            border_style=border,
        )
    )
    sys.stdout.flush()
    return yakalananlar


def otomatik_cozunurluk_ayari_sor(normal_coz: str, detay_coz: str) -> str:
    secim = Prompt.ask(
        f"[bold green]Otomatik mod cozunurlugu[/bold green] "
        f"([yellow]A[/yellow]=Akilli [{normal_coz}, yazi/detay varsa {detay_coz}], "
        f"[green]1[/green]=Hepsi {normal_coz}, [cyan]2[/cyan]=Hepsi {detay_coz})",
        default="A",
    ).strip().upper()
    return secim if secim in ("A", "1", "2") else "A"


def otomatik_cozunurluk_hesapla(mod: str, yakalananlar: List[str], normal_coz: str, detay_coz: str) -> str:
    if mod == "2":
        return detay_coz
    if mod == "1":
        return normal_coz
    return detay_coz if yakalananlar else normal_coz


def _resim_surucusu_olustur(platform: str):
    sec = (platform or "aistudio").strip().lower()
    if sec == "gemini":
        return GeminiDriver(config.CHROME_DEBUG_URL), "Gemini Web (Neon Medium)", "2K", "4K"
    return AIStudioDriver(config.CHROME_DEBUG_URL), "AI Studio (Nano Banana 3)", "1K", "2K"


def _surucuyu_temiz_kapat(
    surucu: Any,
    sekmeyi_kapat: bool = True,
    yedek_url: Optional[str] = None,
) -> None:
    """
    Surucunun `kapat()` metodunu temiz sekme kapatma parametreleriyle cagirir.
    Eger birim testindeki hafif mock `kapat()` parametre almiyorsa geriye uyumlu cagirir.
    """
    if surucu is None:
        return
    kapat_fn = getattr(surucu, "kapat", None)
    if kapat_fn is None:
        return
    try:
        sig = inspect.signature(kapat_fn)
        params = sig.parameters
        kwargs: Dict[str, Any] = {}
        if "sekmeyi_kapat" in params:
            kwargs["sekmeyi_kapat"] = sekmeyi_kapat
        if "yedek_url" in params and yedek_url is not None:
            kwargs["yedek_url"] = yedek_url
        if kwargs:
            kapat_fn(**kwargs)
            return
    except (TypeError, ValueError):
        pass
    kapat_fn()


def _klasik_prompts_akisi() -> None:
    prompt_dosyasi = config.PROMPT_DOSYASI
    cikti_klasoru = config.CIKTI_KLASORU

    if not prompt_dosyasi.exists():
        yerel_prompt = Path(__file__).parent / "prompts.txt"
        if yerel_prompt.exists():
            prompt_dosyasi = yerel_prompt
            cikti_klasoru = Path(__file__).parent / "ciktilar"
        else:
            console.print(f"[bold red]HATA:[/bold red] Prompt dosyasi bulunamadi: {config.PROMPT_DOSYASI}")
            sys.exit(1)

    sahneler = prompt_dosyasini_oku(prompt_dosyasi)
    if not sahneler:
        console.print("[bold red]HATA:[/bold red] Prompt dosyasinda hic sahne okunamadi.")
        sys.exit(1)

    cikti_klasoru.mkdir(parents=True, exist_ok=True)
    hane = max(2, len(str(max(s.no for s in sahneler))))

    mevcut_sayi = sum(1 for s in sahneler if sahne_zaten_var_mi(cikti_klasoru, s, hane))
    console.print(f"📄 Toplam sahne: [bold]{len(sahneler)}[/bold] | ✅ Onceden indirilmis: [bold green]{mevcut_sayi}[/bold green]")
    console.print(f"📁 Cikti klasoru: [bold]{cikti_klasoru}[/bold]\n")

    # 1. PLATFORM SECIMI
    platform_secim = Prompt.ask(
        "[bold]Platform sec[/bold] "
        "([cyan]1[/cyan]=AI Studio [Nano Banana 3 -> yedek 2.1 | 1K/2K], "
        "[magenta]2[/magenta]=Gemini Web [Neon Medium | 2K/4K])",
        default="1",
    ).strip()

    baslangic_platform = "gemini" if platform_secim == "2" else "aistudio"
    driver, platform_adi, normal_coz, detay_coz = _resim_surucusu_olustur(baslangic_platform)
    fallback_motoru = FallbackKararMotoru(baslangic_platformu=baslangic_platform)
    gemini_hedef_sayisi = 0
    gemini_uretim_sayaci = 0
    console.print(f"🎯 Secilen platform: [bold]{platform_adi}[/bold] (Normal: {normal_coz} | Yazi/Detay: {detay_coz})\n")

    # 2. BASLANGIC SAHNESI
    baslangic_girdi = Prompt.ask(
        "Kacinci sahneden baslayalim? (Bos birakirsan ilk eksik sahneden baslar)",
        default="",
    ).strip()
    baslangic_no = int(baslangic_girdi) if baslangic_girdi.isdigit() else None

    # 3. CALISMA MODU
    mod_secim = Prompt.ask(
        "[bold]Calisma modu[/bold] ([cyan]M[/cyan]=Manuel onayli, [green]O[/green]=Otomatik indir)",
        default="M",
    ).strip().upper()

    otomatik_mod = (mod_secim == "O")
    otomatik_coz_modu = otomatik_cozunurluk_ayari_sor(normal_coz, detay_coz) if otomatik_mod else "A"

    if otomatik_mod:
        console.print("[bold green]🤖 Otomatik mod aktif! Durdurmak icin istedigin zaman Ctrl+C yapabilirsin.[/bold green]\n")

    console.print(f"[yellow]Acik Chrome'daki {platform_adi} sekmesine baglaniliyor...[/yellow]")
    try:
        driver.baglan()
    except Exception as e:
        console.print(f"[bold red]Baglanti Hatasi:[/bold red] {e}")
        sys.exit(1)

    console.print(f"[bold green]✅ {platform_adi} sekmesine baglanildi![/bold green]")

    indirilen_sayisi = 0
    atlananlar: List[int] = []
    ardisik_hata = 0

    try:
        sahne_idx = 0
        while sahne_idx < len(sahneler):
            sahne = sahneler[sahne_idx]
            if baslangic_no is not None and sahne.no < baslangic_no:
                sahne_idx += 1
                continue

            var_olan = sahne_zaten_var_mi(cikti_klasoru, sahne, hane)
            if var_olan and (baslangic_no is None or otomatik_mod):
                sahne_idx += 1
                continue

            aktif_prompt = sahne.prompt
            yakalananlar = sahne_bilgisini_yazdir(
                sahne, len(sahneler), aktif_prompt, detay_coz=detay_coz, otomatik_mod=otomatik_mod
            )

            if var_olan:
                console.print(f"[yellow]⚠️ Not: Bu sahne klasorde zaten var: {var_olan.name}[/yellow]")

            # ==================== OTOMATIK MOD AKISI ====================
            if otomatik_mod:
                cozunurluk = otomatik_cozunurluk_hesapla(otomatik_coz_modu, yakalananlar, normal_coz, detay_coz)
                _canli_log(
                    f"🤖 [OTOMATIK] Sahne {sahne.no} -> {cozunurluk} hazırlanıyor... (Durdurmak için Ctrl+C)"
                )
                durum, mesaj = "HATA", "Bilinmeyen hata"
                kayit_basarili = False
                ayni_gorsel_hatalari = 0
                for deneme in (1, 2):
                    try:
                        driver.sayfayi_yenile_ve_hazirla(
                            cozunurluk=cozunurluk,
                            hazirlik_zaman_asimi_sn=HAZIRLIK_ZAMAN_ASIMI_SN,
                        )
                        _canli_log(f"🎨 Prompt gönderildi ({cozunurluk}), görsel bekleniyor (maks {GORSEL_URETIM_ZAMAN_ASIMI_SN}s)...")
                        durum, mesaj = driver.prompt_gonder_ve_bekle(
                            aktif_prompt,
                            zaman_asimi_sn=GORSEL_URETIM_ZAMAN_ASIMI_SN,
                        )
                    except Exception as e:
                        durum, mesaj = "HATA", f"Hata olustu: {e}"

                    if durum == "KOTA_DOLDU":
                        break

                    if durum == "BASARILI":
                        hedef_taban = cikti_klasoru / sahne.dosya_adi_tabani(hane)
                        try:
                            kayit_yolu, yontem = driver.son_gorseli_kaydet(hedef_taban)
                            indirilen_sayisi += 1
                            ardisik_hata = 0
                            fallback_motoru.basarili_kaydet()
                            kayit_basarili = True
                            if fallback_motoru.fallback_kullanildi:
                                gemini_uretim_sayaci += 1
                                _canli_log(
                                    f"[AIStudioBot] [Gemini Web] Görsel üretildi ({gemini_uretim_sayaci}/{gemini_hedef_sayisi}): {kayit_yolu.name}"
                                )
                            _canli_log(
                                f"💾 Kaydedildi ({indirilen_sayisi}): {kayit_yolu.name} ({cozunurluk} | {yontem})"
                            )
                            break
                        except Exception as e:
                            durum, mesaj = "HATA", f"Indirme hatasi: {e}"

                    ayni_gorsel_hatalari += 1
                    if deneme == 1:
                        _canli_log(
                            f"⚠️ Sahne {sahne.no} takıldı/başarısız ({mesaj}) — sayfa yenilenip 1 kez tekrar deneniyor..."
                        )
                        try:
                            driver.sayfayi_zorla_yenile()
                        except Exception:
                            pass
                        time.sleep(2.0)

                if not kayit_basarili:
                    gecis_nedeni = fallback_motoru.hata_degerlendir(
                        durum,
                        ayni_gorsel_hata_sayisi=ayni_gorsel_hatalari,
                    )
                    if gecis_nedeni is not None:
                        # 1. Kademe Yedek: AI Studio icinde Nano Banana 3 -> Nano Banana 2.1
                        yedek_model_fn = getattr(driver, "yedek_modele_gec", None)
                        if (
                            callable(yedek_model_fn)
                            and fallback_motoru.aistudio_model_yedegi_mumkun_mu
                            and yedek_model_fn(neden=gecis_nedeni)
                        ):
                            yeni_model_adi = getattr(driver, "aktif_model", "Nano Banana 2.1")
                            fallback_motoru.aistudio_model_yedegine_gec(
                                yeni_model=yeni_model_adi,
                                neden=gecis_nedeni,
                            )
                            platform_adi = f"AI Studio ({yeni_model_adi})"
                            ardisik_hata = 0
                            _canli_log(
                                f"[AIStudioBot] Nano Banana 3 limiti tespit edildi → {yeni_model_adi} yedeğine geçiliyor..."
                            )
                            continue

                        # 2. Kademe Yedek: gemini.google.com/app (Gemini Web)
                        kalan_gorsel = sum(
                            1
                            for s in sahneler[sahne_idx:]
                            if (baslangic_no is None or s.no >= baslangic_no)
                            and sahne_zaten_var_mi(cikti_klasoru, s, hane) is None
                        )
                        kalan_gorsel = max(1, kalan_gorsel)
                        aktif_model_etiket = (
                            getattr(driver, "aktif_model", None)
                            or ("Nano Banana 2.1" if "2.1" in platform_adi else "Nano Banana 3")
                        )
                        _canli_log(
                            f"[AIStudioBot] {aktif_model_etiket} limiti tespit edildi → gemini.google.com yedeğine geçiliyor (kalan: {kalan_gorsel} görsel)..."
                        )
                        _surucuyu_temiz_kapat(
                            driver,
                            sekmeyi_kapat=True,
                            yedek_url=GeminiDriver.GEMINI_APP_URL,
                        )
                        yeni_driver, yeni_platform_adi, yeni_normal, yeni_detay = _resim_surucusu_olustur("gemini")
                        try:
                            yeni_driver.baglan()
                            driver = yeni_driver
                            platform_adi = yeni_platform_adi
                            normal_coz = yeni_normal
                            detay_coz = yeni_detay
                            fallback_motoru.gemini_yedegine_gec(neden=gecis_nedeni)
                            gemini_hedef_sayisi = kalan_gorsel
                            gemini_uretim_sayaci = 0
                            ardisik_hata = 0
                            continue
                        except Exception as fb_err:
                            yeni_driver.kapat()
                            _canli_log(f"[AIStudioBot] [Gemini Web] Yedek geçiş başarısız: {fb_err}")

                if durum == "KOTA_DOLDU":
                    bip_cal(uyari=True)
                    console.print(
                        Panel(
                            f"[bold red]{mesaj}[/bold red]\n\n"
                            f"Bot kotanin doldugunu algiladi ve [bold]Sahne {sahne.no}[/bold] oncesinde kendini guvenle durdurdu.\n"
                            "Diger platformla veya yarin kaldigin yerden devam edebilirsin!",
                            title="[bold red]🛑 KOTA DOLDU - BOT DURDURULDU[/bold red]",
                            border_style="red",
                        )
                    )
                    break

                if not kayit_basarili:
                    ardisik_hata += 1
                    atlananlar.append(sahne.no)
                    _canli_log(
                        f"⚠️ Sahne {sahne.no} 2. denemede de tamamlanamadı ({mesaj}) — atlanıp sıradaki sahneye geçiliyor. "
                        f"(Ardışık hata: {ardisik_hata}/{MAKS_ARDISIK_HATA})"
                    )

                if ardisik_hata >= MAKS_ARDISIK_HATA:
                    bip_cal(uyari=True)
                    console.print(
                        Panel(
                            f"Ust uste [bold]{ardisik_hata}[/bold] sahne basarisiz oldu.\n"
                            "Kota dolmus, oturum kapanmis veya gecici bir engel cikmis olabilir.\n"
                            "Bot kendini guvenle durdurdu!",
                            title="[bold red]🛑 ARDISIK HATA - BOT DURDURULDU[/bold red]",
                            border_style="red",
                        )
                    )
                    break

                _canli_log(f"⏳ Sıradaki sahne için {OTOMATIK_BEKLEME_SN} sn bekleniyor...")
                time.sleep(OTOMATIK_BEKLEME_SN)
                sahne_idx += 1
                continue

            # ==================== MANUEL MOD AKISI ====================
            cozunurluk = None
            while True:
                secim = Prompt.ask(
                    f"[bold]Uretim onayi[/bold] "
                    f"([green]Enter/1[/green]={normal_coz}, [yellow]2[/yellow]={detay_coz}, "
                    f"[bold green]O[/bold green]=Otomatik Moda Gec, "
                    f"[cyan]D[/cyan]=Duzenle, [dim]A[/dim]=Atla, [red]Q[/red]=Cikis)",
                    default="1",
                ).strip().upper()

                if secim in ("", "1"):
                    cozunurluk = normal_coz
                    break
                elif secim == "2":
                    cozunurluk = detay_coz
                    break
                elif secim == "O":
                    otomatik_mod = True
                    otomatik_coz_modu = otomatik_cozunurluk_ayari_sor(normal_coz, detay_coz)
                    cozunurluk = otomatik_cozunurluk_hesapla(otomatik_coz_modu, yakalananlar, normal_coz, detay_coz)
                    console.print(
                        f"[bold green]🤖 Otomatik moda gecildi! Bu sahne ({cozunurluk}) dahil otomatik devam edilecek.[/bold green]"
                    )
                    break
                elif secim == "D":
                    console.print("[cyan]Yeni promptu yapistir (iptal icin bos birak):[/cyan]")
                    yeni = input("> ").strip()
                    if yeni:
                        aktif_prompt = yeni
                        yakalananlar = sahne_bilgisini_yazdir(sahne, len(sahneler), aktif_prompt, detay_coz=detay_coz)
                elif secim == "A":
                    cozunurluk = None
                    break
                elif secim == "Q":
                    console.print("[bold yellow]Bot durduruldu. Gorusmek uzere![/bold yellow]")
                    return
                else:
                    console.print("[red]Gecersiz secim.[/red]")

            if cozunurluk is None:
                console.print(f"[dim]Sahne {sahne.no} atlandi.[/dim]")
                atlananlar.append(sahne.no)
                sahne_idx += 1
                continue

            if otomatik_mod:
                try:
                    driver.sayfayi_yenile_ve_hazirla(cozunurluk=cozunurluk)
                    console.print(f"[yellow]🎨 Prompt gonderildi ({cozunurluk}), gorsel bekleniyor...[/yellow]")
                    durum, mesaj = driver.prompt_gonder_ve_bekle(
                        aktif_prompt,
                        zaman_asimi_sn=config.URETIM_ZAMAN_ASIMI_SN,
                    )
                except Exception as e:
                    durum, mesaj = "HATA", f"Hata olustu: {e}"

                if durum == "KOTA_DOLDU":
                    bip_cal(uyari=True)
                    console.print(f"[bold red]🛑 {mesaj} -> Bot durduruldu.[/bold red]")
                    break
                elif durum == "BASARILI":
                    hedef_taban = cikti_klasoru / sahne.dosya_adi_tabani(hane)
                    kayit_yolu, yontem = driver.son_gorseli_kaydet(hedef_taban)
                    indirilen_sayisi += 1
                    ardisik_hata = 0
                    console.print(f"[bold green]💾 Kaydedildi ({indirilen_sayisi}):[/bold green] {kayit_yolu.name} [dim]({yontem})[/dim]")
                    time.sleep(OTOMATIK_BEKLEME_SN)
                else:
                    ardisik_hata += 1
                    atlananlar.append(sahne.no)
                    console.print(f"[bold red]⚠️ Sahne {sahne.no} uretilemedi:[/bold red] {mesaj}")
                sahne_idx += 1
                continue

            # Manuel uretim ve onay dongusu
            while True:
                console.print(f"\n[yellow]🔄 Yeni sohbet aciliyor ve {cozunurluk} ayari hazirlaniyor...[/yellow]")
                try:
                    driver.sayfayi_yenile_ve_hazirla(cozunurluk=cozunurluk)
                    console.print(f"[yellow]🎨 Prompt gonderildi ({cozunurluk}), gorsel bekleniyor...[/yellow]")
                    durum, mesaj = driver.prompt_gonder_ve_bekle(
                        aktif_prompt,
                        zaman_asimi_sn=config.URETIM_ZAMAN_ASIMI_SN,
                    )
                except Exception as e:
                    durum, mesaj = "HATA", f"Hata olustu: {e}"

                bip_cal(uyari=(durum == "KOTA_DOLDU"))
                if durum == "BASARILI":
                    console.print(f"[bold green]✨ {mesaj}[/bold green] -> Chrome'daki gorsele bakabilirsin!")
                elif durum == "KOTA_DOLDU":
                    console.print(f"[bold red]🛑 KOTA DOLDU: {mesaj}[/bold red]")
                    return
                else:
                    console.print(f"[bold red]⚠️ {mesaj}[/bold red]")

                karar = Prompt.ask(
                    f"[bold]Kararin[/bold] "
                    f"([green]Enter/E[/green]=Begendim Indir, [bold green]O[/bold green]=Indir & Otomatige Gec, "
                    f"[yellow]1[/yellow]={normal_coz} Tekrar, [yellow]2[/yellow]={detay_coz} Tekrar, "
                    f"[cyan]D[/cyan]=Duzenle, [dim]A[/dim]=Atla, [red]Q[/red]=Cikis)",
                    default="E" if durum == "BASARILI" else "1",
                ).strip().upper()

                if karar in ("", "E", "O"):
                    hedef_taban = cikti_klasoru / sahne.dosya_adi_tabani(hane)
                    try:
                        kayit_yolu, yontem = driver.son_gorseli_kaydet(hedef_taban)
                        indirilen_sayisi += 1
                        console.print(
                            f"[bold green]💾 Kaydedildi:[/bold green] {kayit_yolu.name} [dim]({yontem})[/dim]"
                        )
                        if karar == "O":
                            otomatik_mod = True
                            otomatik_coz_modu = otomatik_cozunurluk_ayari_sor(normal_coz, detay_coz)
                            console.print("[bold green]🤖 Otomatik moda gecildi! Siradaki sahneden itibaren otomatik devam ediliyor...[/bold green]")
                        break
                    except Exception as e:
                        console.print(f"[bold red]Indirme hatasi:[/bold red] {e}")
                        console.print("[yellow]Tekrar denemek veya elle indirip 'A' ile gecmek icin secim yapabilirsin.[/yellow]")
                elif karar == "1":
                    cozunurluk = normal_coz
                elif karar == "2":
                    cozunurluk = detay_coz
                elif karar == "D":
                    console.print("[cyan]Yeni promptu yapistir:[/cyan]")
                    yeni = input("> ").strip()
                    if yeni:
                        aktif_prompt = yeni
                        yakalananlar = sahne_bilgisini_yazdir(sahne, len(sahneler), aktif_prompt, detay_coz=detay_coz)
                elif karar == "A":
                    console.print(f"[dim]Sahne {sahne.no} indirilmeden atlandi.[/dim]")
                    atlananlar.append(sahne.no)
                    break
                elif karar == "Q":
                    console.print("[bold yellow]Bot durduruldu. Kaldigin yerden devam edebilirsin![/bold yellow]")
                    return
                else:
                    console.print("[red]Gecersiz secim.[/red]")

            sahne_idx += 1

        else:
            bip_cal()
            console.print("\n[bold green]🎉 Tum sahneler tamamlandi![/bold green]")

    except KeyboardInterrupt:
        console.print("\n[bold yellow]⏹️ Ctrl+C ile durduruldu. Kaldigin yerden devam edebilirsin![/bold yellow]")
    finally:
        console.print(
            Panel(
                f"🎯 Platform: [bold]{platform_adi}[/bold]\n"
                f"✅ Bu oturumda indirilen gorsel: [bold green]{indirilen_sayisi}[/bold green]\n"
                f"⏭️ Atlanan / tekrar bakilacak sahneler: [bold yellow]{atlananlar if atlananlar else 'Yok'}[/bold yellow]",
                title="[bold cyan]Oturum Ozeti[/bold cyan]",
                border_style="cyan",
            )
        )
        driver.kapat()


def _timeline_dosyasi_sec_etkilesimli() -> Optional[Path]:
    projeler = projeleri_listele()
    if projeler:
        console.print("\n[bold cyan]📁 Bulunan Belgesel Projeleri (../projects/):[/bold cyan]")
        for i, tl in enumerate(projeler, start=1):
            proje_adi = tl.parent.name
            ozet = ""
            try:
                veri = timeline_yukle(tl)
                resimler = timeline_sahnelerini_getir(veri, gorev="images", project_dir=tl.parent)
                videolar = timeline_sahnelerini_getir(veri, gorev="videos", project_dir=tl.parent)
                hazir_r = sum(1 for s in resimler if s["hazir"])
                hazir_v = sum(1 for s in videolar if s["hazir"])
                ozet = f"[dim](YZ Resim: {hazir_r}/{len(resimler)} | YZ Video: {hazir_v}/{len(videolar)})[/dim]"
            except Exception:
                ozet = "[red](okunamadi)[/red]"
            console.print(f"  [cyan]{i}[/cyan]) [bold]{proje_adi}[/bold] {ozet}")
        console.print("  [dim]M[/dim]) Ozel timeline.json yolu gir\n")

        secim = Prompt.ask("Proje numarasi veya 'M'", default="1").strip()
        if secim.isdigit():
            idx = int(secim) - 1
            if 0 <= idx < len(projeler):
                return projeler[idx]
        if secim.upper() != "M":
            olasi = Path(secim)
            if olasi.is_file():
                return olasi
    else:
        console.print("[yellow]../projects/ klasorunde henuz timeline.json bulunan bir proje yok.[/yellow]")

    yol_str = Prompt.ask("timeline.json dosyasinin tam yolunu gir (iptal icin bos)").strip().strip('"')
    if not yol_str:
        return None
    yol = Path(yol_str)
    if not yol.is_file():
        console.print(f"[bold red]HATA:[/bold red] Dosya bulunamadi: {yol}")
        return None
    return yol


def mevcut_dosyalari_timeline_ile_senkronla(
    timeline_yolu: Path,
    project_dir: Path,
    sahneler: List[Dict[str, Any]],
) -> List[str]:
    """
    Hedef klasorde zaten mevcut (>10 KB) olup timeline.json'da henuz status='ready'
    isaretlenmemis sahneleri otomatik olarak timeline_sahne_guncelle() ile baglar.
    """
    senkronlananlar: List[str] = []
    for sahne in sahneler:
        mevcut_dosya = sahne.get("mevcut_dosya")
        if mevcut_dosya is None:
            continue
        dosya_yolu = Path(mevcut_dosya)
        if not dosya_yolu.is_file():
            continue
        if sahne.get("timeline_senkron_gerekli") or (
            not sahne.get("isMotionBackdrop") and sahne.get("status") != "ready"
        ):
            goreli_yol = dosya_yolu.relative_to(project_dir).as_posix()
            sure_sn = (
                sahne["durationSec"]
                if sahne.get("mediaType") == "ai_video" and float(sahne.get("durationSec") or 0) > 0
                else None
            )
            guncelle_tipi = sahne.get("updateMediaType") or (
                "motion_backdrop" if sahne.get("isMotionBackdrop") else sahne["mediaType"]
            )
            timeline_sahne_guncelle(
                timeline_yolu=timeline_yolu,
                scene_id=sahne["id"],
                goreli_yol=goreli_yol,
                media_type=guncelle_tipi,
                sure_sn=sure_sn,
            )
            if sahne.get("isMotionBackdrop"):
                sahne["imagePath"] = goreli_yol
            else:
                sahne["status"] = "ready"
            sahne["hazir"] = True
            sahne["timeline_senkron_gerekli"] = False
            senkronlananlar.append(f"#{sahne['orderNumber']} ({dosya_yolu.name})")
    return senkronlananlar


def _timeline_v2_akisi(
    timeline_yolu: Path,
    gorev: str = "all",
    image_platform: str = "aistudio",
    video_model: str = "omni",
    mode: str = "manual",
    etkilesimli: bool = False,
) -> Dict[str, Any]:
    timeline_yolu = Path(timeline_yolu).resolve()
    project_dir = timeline_yolu.parent

    try:
        veri = timeline_yukle(timeline_yolu)
    except Exception as e:
        console.print(f"[bold red]HATA:[/bold red] timeline.json okunamadi: {e}")
        sys.exit(1)

    sahneler = timeline_sahnelerini_getir(veri, gorev=gorev, project_dir=project_dir)
    if not sahneler:
        console.print(
            f"[yellow]Secilen gorev ({gorev}) icin islenecek YZ sahnesi bulunamadi: {timeline_yolu}[/yellow]"
        )
        return {
            "total": 0,
            "ready": 0,
            "missing": 0,
            "generated_images": 0,
            "generated_videos": 0,
            "fallback_used": False,
            "fallback_reason": None,
            "skipped": [],
        }

    # Klasorde zaten mevcut (>10 KB) ama timeline.json'da pending kalan dosyalari otomatik ready yap ve atla
    oto_baglananlar = mevcut_dosyalari_timeline_ile_senkronla(timeline_yolu, project_dir, sahneler)
    if oto_baglananlar:
        ozet_str = ", ".join(oto_baglananlar[:6])
        if len(oto_baglananlar) > 6:
            ozet_str += f" (+{len(oto_baglananlar) - 6})"
        console.print(
            f"[bold green]🔄 Klasorde mevcut {len(oto_baglananlar)} dosya timeline.json icine "
            f"'ready' olarak baglandi (tekrar uretilmeyecek):[/bold green] {ozet_str}"
        )

    resim_sahneleri = [s for s in sahneler if s["mediaType"] == "ai_image" or s.get("isMotionBackdrop")]
    backdrop_sayisi = sum(1 for s in resim_sahneleri if s.get("isMotionBackdrop"))
    video_sahneleri = [s for s in sahneler if s["mediaType"] == "ai_video"]
    hazir_sayisi = sum(1 for s in sahneler if s["hazir"])
    bekleyen_sahneler = [s for s in sahneler if not s["hazir"]]

    backdrop_bilgi = f" (dahil ✨ {backdrop_sayisi} animasyon arka planı)" if backdrop_sayisi > 0 else ""
    console.print(
        f"📁 Proje: [bold]{project_dir.name}[/bold] ({timeline_yolu})\n"
        f"📄 Hedef sahne ({gorev}): [bold]{len(sahneler)}[/bold] "
        f"(🖼️ YZ Resim: {len(resim_sahneleri)}{backdrop_bilgi} | 🎬 YZ Video: {len(video_sahneleri)}) | "
        f"✅ Hazir (atlanacak): [bold green]{hazir_sayisi}[/bold green]"
    )

    if not bekleyen_sahneler:
        console.print("[bold green]🎉 Secilen gorevdeki tum YZ sahneleri zaten hazir![/bold green]")
        _canli_log(f"[AIStudioBot] Özet: {len(sahneler)}/{len(sahneler)} hazır · 0 eksik")
        return {
            "total": len(sahneler),
            "ready": len(sahneler),
            "missing": 0,
            "generated_images": 0,
            "generated_videos": 0,
            "fallback_used": False,
            "fallback_reason": None,
            "skipped": [],
        }

    img_driver = None
    video_driver: Optional[AIStudioDriver] = None
    img_platform_adi = "-"
    normal_coz = "1K"
    detay_coz = "2K"
    video_model_adi = config.OMNI_VIDEO_MODEL_LABEL
    fallback_motoru = FallbackKararMotoru(baslangic_platformu=image_platform)
    gemini_hedef_sayisi = 0
    gemini_uretim_sayaci = 0

    bekleyen_resimler = [s for s in bekleyen_sahneler if s["mediaType"] == "ai_image" or s.get("isMotionBackdrop")]
    bekleyen_videolar = [s for s in bekleyen_sahneler if s["mediaType"] == "ai_video"]
    altin_oncelikli_resim_sayisi = sum(1 for s in bekleyen_resimler if s.get("isGoldenI2vPriority"))
    if altin_oncelikli_resim_sayisi > 0:
        _canli_log(
            f"[AIStudioBot] ⭐ Altın I2V önceliği: video_jobs.json içindeki {altin_oncelikli_resim_sayisi} sahne "
            "görsel kuyruğunun en başına alındı."
        )
    gerekli_resim = len(bekleyen_resimler) > 0
    gerekli_video = len(bekleyen_videolar) > 0

    if gerekli_resim:
        img_driver, img_platform_adi, normal_coz, detay_coz = _resim_surucusu_olustur(image_platform)
        if fallback_motoru.aktif_platform == "gemini":
            gemini_hedef_sayisi = len(bekleyen_resimler)
        console.print(f"🖼️ Resim platformu: [bold]{img_platform_adi}[/bold] (Normal: {normal_coz} | Detay: {detay_coz})")
    if gerekli_video:
        video_driver = AIStudioDriver(debug_url=config.CHROME_DEBUG_URL)
        console.print(
            f"🎬 Video platformu: [bold]AI Studio ({video_model_adi} | "
            f"{config.OMNI_VIDEO_ASPECT_RATIO} {config.OMNI_VIDEO_RESOLUTION})[/bold]"
        )

    otomatik_mod = (mode.strip().lower() == "auto")
    otomatik_coz_modu = "A"
    if otomatik_mod and etkilesimli and gerekli_resim:
        otomatik_coz_modu = otomatik_cozunurluk_ayari_sor(normal_coz, detay_coz)

    if otomatik_mod:
        console.print("[bold green]🤖 Otomatik mod aktif! Durdurmak icin Ctrl+C yapabilirsin.[/bold green]\n")

    # Onemli: Playwright Sync API ayni surecte iki eszamanli sync_playwright().start() oturumuna
    # izin vermez ("Sync API inside the asyncio loop"). Bu yuzden --task all modunda fazlar
    # KESINLIKLE ardisik calisir:
    #   Faz 1 (Resimler): img_driver.baglan() -> tum resimler (kota/limit olursa temizce kapatilip GeminiDriver'a gecilir) -> img_driver.kapat()
    #   Faz 2 (Videolar): video_driver.baglan() -> tum videolar -> video_driver.kapat()
    fazlar: List[tuple[str, List[Dict[str, Any]]]] = []
    if gerekli_resim:
        fazlar.append(("ai_image", bekleyen_resimler))
    if gerekli_video:
        fazlar.append(("ai_video", bekleyen_videolar))

    indirilen_resim = 0
    indirilen_video = 0
    atlananlar: List[str] = []
    baglanti_hatasi = False
    tum_fazlar_tamam = True

    def _aistudio_model_yedegine_gec(neden: str) -> bool:
        """
        AI Studio icinde Nano Banana 3 -> Nano Banana 2.1 guvenli yedek gecisini dener.
        Surucu desteklemiyorsa veya gecis basarisizsa False doner (hemen Gemini Web'e dusulur).
        """
        nonlocal img_platform_adi
        if img_driver is None or not fallback_motoru.aistudio_model_yedegi_mumkun_mu:
            return False
        yedek_model_fn = getattr(img_driver, "yedek_modele_gec", None)
        if not callable(yedek_model_fn):
            return False
        try:
            gecildi = bool(yedek_model_fn(neden=neden))
        except Exception:
            gecildi = False
        if not gecildi:
            return False

        yeni_model_adi = getattr(img_driver, "aktif_model", "Nano Banana 2.1")
        fallback_motoru.aistudio_model_yedegine_gec(yeni_model=yeni_model_adi, neden=neden)
        img_platform_adi = f"AI Studio ({yeni_model_adi})"
        _canli_log(
            f"[AIStudioBot] Nano Banana 3 limiti tespit edildi → {yeni_model_adi} yedeğine geçiliyor..."
        )
        return True

    def _gemini_yedegine_gec(kalan_gorsel_sayisi: int, neden: str) -> bool:
        """
        AIStudioDriver oturumunu (Chrome'u kapatmadan!) temizce kapatip ayni Chrome CDP
        uzerinden gemini.google.com yedege gecer.
        """
        nonlocal img_driver, img_platform_adi, normal_coz, detay_coz
        nonlocal gemini_hedef_sayisi, gemini_uretim_sayaci

        kalan_temiz = max(1, int(kalan_gorsel_sayisi))
        aktif_model_etiket = (
            getattr(img_driver, "aktif_model", None)
            or ("Nano Banana 2.1" if "2.1" in img_platform_adi else "Nano Banana 3")
        )
        _canli_log(
            f"[AIStudioBot] {aktif_model_etiket} limiti tespit edildi → gemini.google.com yedeğine geçiliyor (kalan: {kalan_temiz} görsel)..."
        )
        if neden != "kota_limiti":
            _canli_log(
                f"[AIStudioBot] Sessiz limit / ardışık hata koruması tetiklendi ({neden}) → Gemini Web yedeği devreye alınıyor."
            )

        if img_driver is not None:
            try:
                _surucuyu_temiz_kapat(
                    img_driver,
                    sekmeyi_kapat=True,
                    yedek_url=GeminiDriver.GEMINI_APP_URL,
                )
            except Exception:
                pass

        yeni_driver, yeni_platform_adi, yeni_normal, yeni_detay = _resim_surucusu_olustur("gemini")
        try:
            yeni_driver.baglan()
        except Exception as e:
            try:
                yeni_driver.kapat()
            except Exception:
                pass
            _canli_log(f"[AIStudioBot] [Gemini Web] Yedek geçiş başarısız: {e}")
            return False

        img_driver = yeni_driver
        img_platform_adi = yeni_platform_adi
        normal_coz = yeni_normal
        detay_coz = yeni_detay
        fallback_motoru.gemini_yedegine_gec(neden=neden)
        gemini_hedef_sayisi = kalan_temiz
        gemini_uretim_sayaci = 0
        console.print(f"[bold green]✅ {img_platform_adi} yedeğine geçildi (kalan: {kalan_temiz} görsel)![/bold green]")
        return True

    def _medya_uret_ve_kaydet(sahne: Dict[str, Any], prompt_metni: str, secili_coz: str) -> tuple[str, int]:
        """
        Tek sahne icin hazirlik (25s) -> uretim (gorsel 120s / video 180s) -> kayit akisini calistirir.
        Zaman asimi / gecici takilma olursa sayfayi yenileyip 1 kez tekrar dener, yine olmazsa
        ("HATA", deneme_hata_sayisi) doner.
        Donus: (durum, ayni_gorsel_hata_sayisi) -> durum: "BASARILI" | "KOTA_DOLDU" | "HATA"
        """
        nonlocal indirilen_resim, indirilen_video, gemini_uretim_sayaci
        media_type = sahne["mediaType"]
        hedef_klasor_yolu = project_dir / sahne["hedef_klasor"]
        hedef_klasor_yolu.mkdir(parents=True, exist_ok=True)
        hedef_taban = hedef_klasor_yolu / sahne["dosya_tabani"]
        deneme_hatalari = 0

        for deneme in (1, 2):
            if media_type == "ai_video":
                assert video_driver is not None
                seed_path = None
                if sahne.get("seedImagePath"):
                    aday_seed = project_dir / str(sahne["seedImagePath"])
                    if aday_seed.is_file():
                        seed_path = aday_seed
                hedef_sure_sn = max(
                    config.OMNI_VIDEO_MIN_DURATION_SEC,
                    min(
                        config.OMNI_VIDEO_MAX_DURATION_SEC,
                        int(round(float(sahne.get("durationSec") or config.OMNI_VIDEO_DURATION_SEC))),
                    ),
                )
                omni_timeout = int(getattr(config, "OMNI_VIDEO_TIMEOUT_SEC", VIDEO_URETIM_ZAMAN_ASIMI_SN))
                try:
                    video_driver.video_sayfasini_hazirla(
                        en_boy_orani=config.OMNI_VIDEO_ASPECT_RATIO,
                        cozunurluk=config.OMNI_VIDEO_RESOLUTION,
                        sure_sn=hedef_sure_sn,
                        hazirlik_zaman_asimi_sn=max(30.0, HAZIRLIK_ZAMAN_ASIMI_SN),
                    )
                    _canli_log(
                        f"🎬 Omni 1.2 Flash video promptu gönderildi ({hedef_sure_sn}s), video bekleniyor (maks {omni_timeout}s)..."
                    )
                    _nabiz_yaz(f"Omni video #{sahne['orderNumber']}")
                    durum, mesaj = video_driver.video_prompt_gonder_ve_bekle(
                        prompt=prompt_metni,
                        gorsel_yolu=seed_path,
                        zaman_asimi_sn=omni_timeout,
                    )
                    _nabiz_yaz(f"Omni yanıtı #{sahne['orderNumber']} ({durum})")
                except Exception as e:
                    durum, mesaj = "HATA", f"Video üretim/hazırlık hatası: {e}"

                if durum == "KOTA_DOLDU":
                    _canli_log(f"🛑 {mesaj}")
                    return "KOTA_DOLDU", deneme_hatalari

                if durum == "BASARILI":
                    try:
                        kayit_yolu, yontem = video_driver.son_videoyu_kaydet(hedef_taban.with_suffix(".mp4"))
                        goreli_yol = kayit_yolu.relative_to(project_dir).as_posix()
                        sure_sn = float(hedef_sure_sn)
                        timeline_sahne_guncelle(
                            timeline_yolu=timeline_yolu,
                            scene_id=sahne["id"],
                            goreli_yol=goreli_yol,
                            media_type="ai_video",
                            sure_sn=sure_sn,
                        )
                        indirilen_video += 1
                        _canli_log(
                            f"💾 Video kaydedildi & timeline.json güncellendi: {goreli_yol} ({video_model_adi} | {yontem})"
                        )
                        return "BASARILI", deneme_hatalari
                    except Exception as e:
                        mesaj = f"Video indirme / timeline güncelleme hatası: {e}"

                deneme_hatalari += 1
                if deneme == 1:
                    _canli_log(
                        f"⚠️ Sahne #{sahne['orderNumber']} takıldı/başarısız ({mesaj}) — AI Studio yenilenip 1 kez tekrar deneniyor..."
                    )
                    try:
                        video_driver.sayfayi_zorla_yenile()
                    except Exception as reload_err:
                        _canli_log(f"⚠️ AI Studio yenileme uyarısı: {reload_err}")
                    _nabizli_bekle(2.0, f"Omni yeniden deneme #{sahne['orderNumber']}")
                    continue

                _canli_log(
                    f"⚠️ Sahne #{sahne['orderNumber']} 2. denemede de tamamlanamadı ({mesaj}) — atlanıp sıradaki sahneye geçiliyor."
                )
                return "HATA", deneme_hatalari

            else:
                assert img_driver is not None
                try:
                    img_driver.sayfayi_yenile_ve_hazirla(
                        cozunurluk=secili_coz,
                        hazirlik_zaman_asimi_sn=HAZIRLIK_ZAMAN_ASIMI_SN,
                    )
                    _canli_log(
                        f"🎨 Prompt gönderildi ({secili_coz}), görsel bekleniyor (maks {GORSEL_URETIM_ZAMAN_ASIMI_SN}s)..."
                    )
                    _nabiz_yaz(f"Görsel #{sahne['orderNumber']} ({secili_coz})")
                    durum, mesaj = img_driver.prompt_gonder_ve_bekle(
                        prompt_metni,
                        zaman_asimi_sn=GORSEL_URETIM_ZAMAN_ASIMI_SN,
                    )
                    _nabiz_yaz(f"Görsel yanıtı #{sahne['orderNumber']} ({durum})")
                except Exception as e:
                    durum, mesaj = "HATA", f"Görsel üretim/hazırlık hatası: {e}"

                if durum == "KOTA_DOLDU":
                    _canli_log(f"🛑 {mesaj}")
                    return "KOTA_DOLDU", deneme_hatalari

                if durum == "BASARILI":
                    try:
                        kayit_yolu, yontem = img_driver.son_gorseli_kaydet(hedef_taban)
                        goreli_yol = kayit_yolu.relative_to(project_dir).as_posix()
                        guncelle_tipi = "motion_backdrop" if sahne.get("isMotionBackdrop") else "ai_image"
                        timeline_sahne_guncelle(
                            timeline_yolu=timeline_yolu,
                            scene_id=sahne["id"],
                            goreli_yol=goreli_yol,
                            media_type=guncelle_tipi,
                        )
                        indirilen_resim += 1
                        tur_etiket = " · Animasyon Arka Planı" if sahne.get("isMotionBackdrop") else ""
                        if fallback_motoru.aktif_platform == "gemini":
                            gemini_uretim_sayaci += 1
                            hedef_payda = max(gemini_hedef_sayisi, gemini_uretim_sayaci)
                            _canli_log(
                                f"[AIStudioBot] [Gemini Web] Görsel üretildi ({gemini_uretim_sayaci}/{hedef_payda}): {kayit_yolu.name}"
                            )
                        _canli_log(
                            f"💾 Görsel kaydedildi & timeline.json güncellendi: {goreli_yol} ({secili_coz} | {yontem}{tur_etiket})"
                        )
                        return "BASARILI", deneme_hatalari
                    except Exception as e:
                        mesaj = f"Görsel indirme / timeline güncelleme hatası: {e}"

                deneme_hatalari += 1
                if deneme == 1:
                    _canli_log(
                        f"⚠️ Sahne #{sahne['orderNumber']} takıldı/başarısız ({mesaj}) — sayfa yenilenip 1 kez tekrar deneniyor..."
                    )
                    try:
                        img_driver.sayfayi_zorla_yenile()
                    except Exception as reload_err:
                        _canli_log(f"⚠️ Sayfa yenileme uyarısı: {reload_err}")
                    time.sleep(2.0)
                    continue

                _canli_log(
                    f"⚠️ Sahne #{sahne['orderNumber']} 2. denemede de tamamlanamadı ({mesaj})."
                )
                return "HATA", deneme_hatalari

        return "HATA", deneme_hatalari

    def _fazi_calistir(
        faz_tipi: str,
        faz_sahneleri: List[Dict[str, Any]],
        faz_no: int,
        toplam_faz: int,
        sonraki_faz_var: bool,
    ) -> str:
        """
        Tek bir medya fazini kendi izole sync_playwright() oturumunda calistirir ve
        bitince (Chrome'u kapatmadan!) Playwright oturumunu .kapat() ile temizce durdurur.
        Donus: "TAMAMLANDI" | "KOTA_DOLDU" | "ARDISIK_HATA" | "CIKIS" | "BAGLANTI_HATASI"
        """
        nonlocal otomatik_mod, otomatik_coz_modu, indirilen_resim, indirilen_video

        if faz_tipi == "ai_image":
            aktif_driver = img_driver
            faz_baslik = f"YZ Resimler ({img_platform_adi})"
            baglanti_etiketi = img_platform_adi
        else:
            aktif_driver = video_driver
            faz_baslik = f"YZ Videolar (AI Studio · {video_model_adi})"
            baglanti_etiketi = f"AI Studio ({video_model_adi})"

        assert aktif_driver is not None

        if toplam_faz > 1:
            console.print(
                f"\n[bold cyan]━━━ FAZ {faz_no}/{toplam_faz}: {faz_baslik} "
                f"({len(faz_sahneleri)} bekleyen sahne) ━━━[/bold cyan]"
            )

        console.print(f"[yellow]Acik Chrome'daki {baglanti_etiketi} sekmesine baglaniliyor...[/yellow]")
        try:
            if faz_tipi == "ai_video":
                baglan_fn = aktif_driver.baglan
                try:
                    if "hedef_mod" in inspect.signature(baglan_fn).parameters:
                        baglan_fn(hedef_mod="video")
                    else:
                        baglan_fn()
                except (TypeError, ValueError):
                    baglan_fn()
            else:
                aktif_driver.baglan()
        except Exception as e:
            console.print(f"[bold red]Baglanti Hatasi ({baglanti_etiketi}):[/bold red] {e}")
            aktif_driver.kapat()
            return "BAGLANTI_HATASI"

        console.print(f"[bold green]✅ {baglanti_etiketi} sekmesine baglanildi![/bold green]")

        ardisik_hata = 0
        try:
            idx = 0
            while idx < len(faz_sahneleri):
                sahne = faz_sahneleri[idx]
                sira_idx = idx + 1

                # Resume-Safe: hedef klasorde gecerli (>10 KB) dosya varsa status='pending' veya needsAiBackdrop=True olsa bile otomatik bagla & atla
                diskteki_dosya = sahne_medyasi_hazir_mi(project_dir, sahne, hane=sahne["hane"])
                if diskteki_dosya is not None:
                    if sahne.get("timeline_senkron_gerekli") or (
                        not sahne.get("isMotionBackdrop") and sahne["status"] != "ready"
                    ):
                        goreli_yol = diskteki_dosya.relative_to(project_dir).as_posix()
                        sure_sn = (
                            sahne["durationSec"]
                            if sahne["mediaType"] == "ai_video" and float(sahne.get("durationSec") or 0) > 0
                            else None
                        )
                        guncelle_tipi = sahne.get("updateMediaType") or (
                            "motion_backdrop" if sahne.get("isMotionBackdrop") else sahne["mediaType"]
                        )
                        timeline_sahne_guncelle(
                            timeline_yolu=timeline_yolu,
                            scene_id=sahne["id"],
                            goreli_yol=goreli_yol,
                            media_type=guncelle_tipi,
                            sure_sn=sure_sn,
                        )
                        if sahne.get("isMotionBackdrop"):
                            sahne["imagePath"] = goreli_yol
                        else:
                            sahne["status"] = "ready"
                        sahne["hazir"] = True
                        sahne["timeline_senkron_gerekli"] = False
                    idx += 1
                    continue

                media_type = sahne["mediaType"]
                aktif_prompt = sahne["prompt"]
                _canli_log(
                    f"▶ Sıradaki sahneye geçiliyor: #{sahne['orderNumber']} ({sira_idx}/{len(faz_sahneleri)}) — {sahne['title']}"
                )
                yakalananlar = timeline_sahne_bilgisini_yazdir(
                    sahne,
                    sira_idx,
                    len(faz_sahneleri),
                    aktif_prompt,
                    detay_coz=detay_coz,
                    otomatik_mod=otomatik_mod,
                )

                if sahne.get("mevcut_dosya"):
                    console.print(
                        f"[yellow]⚠️ Not: Klasorde eslesen dosya var (status='{sahne['status']}'): "
                        f"{sahne['mevcut_dosya'].name}[/yellow]"
                    )

                # ==================== OTOMATIK MOD ====================
                if otomatik_mod:
                    if media_type == "ai_video":
                        secili_coz = "16:9"
                    elif sahne.get("isMotionBackdrop") and otomatik_coz_modu != "1":
                        secili_coz = detay_coz
                    else:
                        secili_coz = otomatik_cozunurluk_hesapla(otomatik_coz_modu, yakalananlar, normal_coz, detay_coz)

                    sonuc, deneme_hata_sayisi = _medya_uret_ve_kaydet(sahne, aktif_prompt, secili_coz)

                    if sonuc == "BASARILI":
                        ardisik_hata = 0
                        if faz_tipi == "ai_image":
                            fallback_motoru.basarili_kaydet()
                        idx += 1
                        if idx < len(faz_sahneleri):
                            _canli_log(f"⏳ Sıradaki sahne için {OTOMATIK_BEKLEME_SN} sn bekleniyor...")
                            _nabizli_bekle(OTOMATIK_BEKLEME_SN, f"Sahne geçişi ({idx}/{len(faz_sahneleri)})")
                            _nabiz_yaz(f"Sahne geçişi ({idx}/{len(faz_sahneleri)})")
                        continue

                    # Nano Banana 3 -> Nano Banana 2.1 -> gemini.google.com otomatik yedek zinciri
                    gecis_nedeni = (
                        fallback_motoru.hata_degerlendir(
                            sonuc,
                            ayni_gorsel_hata_sayisi=deneme_hata_sayisi,
                        )
                        if faz_tipi == "ai_image"
                        else None
                    )
                    if gecis_nedeni is not None:
                        if _aistudio_model_yedegine_gec(gecis_nedeni):
                            baglanti_etiketi = img_platform_adi
                            ardisik_hata = 0
                            # Ayni sahneyi (idx) hemen Nano Banana 2.1 uzerinden tekrar dene!
                            continue
                        kalan_gorsel = sum(
                            1
                            for s in faz_sahneleri[idx:]
                            if sahne_medyasi_hazir_mi(project_dir, s, hane=s["hane"]) is None
                        )
                        if _gemini_yedegine_gec(kalan_gorsel, gecis_nedeni):
                            aktif_driver = img_driver
                            baglanti_etiketi = img_platform_adi
                            ardisik_hata = 0
                            # Ayni sahneyi (idx) hemen Gemini Web uzerinden tekrar dene!
                            continue
                        # Gemini Web gecisi basarisiz olduysa (orn. oturum acik degil) kalanlari atlananlara ekle
                        bip_cal(uyari=True)
                        for kalan in faz_sahneleri[idx:]:
                            if kalan["id"] not in atlananlar:
                                atlananlar.append(kalan["id"])
                        return "KOTA_DOLDU"

                    if sonuc == "KOTA_DOLDU":
                        bip_cal(uyari=True)
                        for kalan in faz_sahneleri[idx:]:
                            if kalan["id"] not in atlananlar:
                                atlananlar.append(kalan["id"])
                        if not sonraki_faz_var:
                            console.print(
                                Panel(
                                    f"Kota / kredi doldugu icin bot [bold]{sahne['id']}[/bold] sahnesinde guvenle durduruldu.\n"
                                    "Diger platformla veya daha sonra kaldigin yerden devam edebilirsin!",
                                    title="[bold red]🛑 KOTA DOLDU - BOT DURDURULDU[/bold red]",
                                    border_style="red",
                                )
                            )
                        else:
                            console.print(
                                "[yellow]⚠️ Bu medya tipinde kota doldu; oturum kapatilip sonraki faza geciliyor...[/yellow]"
                            )
                        return "KOTA_DOLDU"

                    ardisik_hata += 1
                    if sahne["id"] not in atlananlar:
                        atlananlar.append(sahne["id"])
                    console.print(f"[dim](Ardisik hata: {ardisik_hata}/{MAKS_ARDISIK_HATA})[/dim]")
                    if ardisik_hata >= MAKS_ARDISIK_HATA:
                        bip_cal(uyari=True)
                        for kalan in faz_sahneleri[idx + 1 :]:
                            if kalan["id"] not in atlananlar:
                                atlananlar.append(kalan["id"])
                        console.print(
                            Panel(
                                f"Ust uste [bold]{ardisik_hata}[/bold] sahne basarisiz oldu.\n"
                                "Bot kendini guvenle durdurdu!",
                                title="[bold red]🛑 ARDISIK HATA - BOT DURDURULDU[/bold red]",
                                border_style="red",
                            )
                        )
                        return "ARDISIK_HATA"

                    idx += 1
                    if idx < len(faz_sahneleri):
                        _canli_log(f"⏳ Sıradaki sahne için {OTOMATIK_BEKLEME_SN} sn bekleniyor...")
                        _nabizli_bekle(OTOMATIK_BEKLEME_SN, f"Sonraki sahne ({idx}/{len(faz_sahneleri)})")
                        _nabiz_yaz(f"Sonraki sahne ({idx}/{len(faz_sahneleri)})")
                    continue

                # ==================== MANUEL MOD ====================
                secili_coz = None
                while True:
                    if media_type == "ai_video":
                        secim = Prompt.ask(
                            f"[bold]Video uretim onayi[/bold] "
                            f"([green]Enter/1[/green]={video_model_adi} 16:9, "
                            f"[bold green]O[/bold green]=Otomatik Moda Gec, "
                            f"[cyan]D[/cyan]=Duzenle, [dim]A[/dim]=Atla, [red]Q[/red]=Cikis)",
                            default="1",
                        ).strip().upper()
                        if secim in ("", "1"):
                            secili_coz = "16:9"
                            break
                    else:
                        secim = Prompt.ask(
                            f"[bold]Gorsel uretim onayi[/bold] "
                            f"([green]Enter/1[/green]={normal_coz}, [yellow]2[/yellow]={detay_coz}, "
                            f"[bold green]O[/bold green]=Otomatik Moda Gec, "
                            f"[cyan]D[/cyan]=Duzenle, [dim]A[/dim]=Atla, [red]Q[/red]=Cikis)",
                            default="1",
                        ).strip().upper()
                        if secim in ("", "1"):
                            secili_coz = normal_coz
                            break
                        elif secim == "2":
                            secili_coz = detay_coz
                            break

                    if secim == "O":
                        otomatik_mod = True
                        if gerekli_resim:
                            otomatik_coz_modu = otomatik_cozunurluk_ayari_sor(normal_coz, detay_coz)
                        if media_type == "ai_video":
                            secili_coz = "16:9"
                        elif sahne.get("isMotionBackdrop") and otomatik_coz_modu != "1":
                            secili_coz = detay_coz
                        else:
                            secili_coz = otomatik_cozunurluk_hesapla(otomatik_coz_modu, yakalananlar, normal_coz, detay_coz)
                        console.print("[bold green]🤖 Otomatik moda gecildi! Bu sahne dahil otomatik devam edilecek.[/bold green]")
                        break
                    elif secim == "D":
                        console.print("[cyan]Yeni promptu yapistir (iptal icin bos birak):[/cyan]")
                        yeni = input("> ").strip()
                        if yeni:
                            aktif_prompt = yeni
                            yakalananlar = timeline_sahne_bilgisini_yazdir(
                                sahne, sira_idx, len(faz_sahneleri), aktif_prompt, detay_coz=detay_coz
                            )
                    elif secim == "A":
                        secili_coz = None
                        break
                    elif secim == "Q":
                        console.print("[bold yellow]Bot durduruldu. Kaldigin yerden devam edebilirsin![/bold yellow]")
                        return "CIKIS"
                    else:
                        console.print("[red]Gecersiz secim.[/red]")

                if secili_coz is None:
                    console.print(f"[dim]Sahne {sahne['id']} atlandi.[/dim]")
                    atlananlar.append(sahne["id"])
                    idx += 1
                    continue

                if otomatik_mod:
                    sonuc, deneme_hata_sayisi = _medya_uret_ve_kaydet(sahne, aktif_prompt, secili_coz)
                    if sonuc == "BASARILI":
                        ardisik_hata = 0
                        if faz_tipi == "ai_image":
                            fallback_motoru.basarili_kaydet()
                        idx += 1
                        time.sleep(OTOMATIK_BEKLEME_SN)
                        continue
                    gecis_nedeni = (
                        fallback_motoru.hata_degerlendir(
                            sonuc,
                            ayni_gorsel_hata_sayisi=deneme_hata_sayisi,
                        )
                        if faz_tipi == "ai_image"
                        else None
                    )
                    if gecis_nedeni is not None:
                        if _aistudio_model_yedegine_gec(gecis_nedeni):
                            baglanti_etiketi = img_platform_adi
                            ardisik_hata = 0
                            continue
                        kalan_gorsel = sum(
                            1
                            for s in faz_sahneleri[idx:]
                            if sahne_medyasi_hazir_mi(project_dir, s, hane=s["hane"]) is None
                        )
                        if _gemini_yedegine_gec(kalan_gorsel, gecis_nedeni):
                            aktif_driver = img_driver
                            baglanti_etiketi = img_platform_adi
                            ardisik_hata = 0
                            continue
                    if sonuc == "KOTA_DOLDU":
                        bip_cal(uyari=True)
                        for kalan in faz_sahneleri[idx:]:
                            if kalan["id"] not in atlananlar:
                                atlananlar.append(kalan["id"])
                        return "KOTA_DOLDU"
                    ardisik_hata += 1
                    atlananlar.append(sahne["id"])
                    idx += 1
                    continue

                # Manuel uretim ve kaydetme onay dongusu
                while True:
                    if media_type == "ai_video":
                        assert video_driver is not None
                        seed_path = None
                        if sahne.get("seedImagePath"):
                            aday_seed = project_dir / str(sahne["seedImagePath"])
                            if aday_seed.is_file():
                                seed_path = aday_seed
                        hedef_sure_sn = max(
                            config.OMNI_VIDEO_MIN_DURATION_SEC,
                            min(
                                config.OMNI_VIDEO_MAX_DURATION_SEC,
                                int(round(float(sahne.get("durationSec") or config.OMNI_VIDEO_DURATION_SEC))),
                            ),
                        )
                        omni_timeout = int(getattr(config, "OMNI_VIDEO_TIMEOUT_SEC", VIDEO_URETIM_ZAMAN_ASIMI_SN))
                        try:
                            video_driver.video_sayfasini_hazirla(
                                en_boy_orani=config.OMNI_VIDEO_ASPECT_RATIO,
                                cozunurluk=config.OMNI_VIDEO_RESOLUTION,
                                sure_sn=hedef_sure_sn,
                            )
                            console.print(
                                f"[yellow]🎬 Omni 1.2 Flash prompt gonderildi ({video_model_adi} · {hedef_sure_sn}s), video bekleniyor...[/yellow]"
                            )
                            durum, mesaj = video_driver.video_prompt_gonder_ve_bekle(
                                prompt=aktif_prompt,
                                gorsel_yolu=seed_path,
                                zaman_asimi_sn=omni_timeout,
                            )
                        except Exception as e:
                            durum, mesaj = "HATA", f"Hata olustu: {e}"
                    else:
                        assert img_driver is not None
                        try:
                            img_driver.sayfayi_yenile_ve_hazirla(cozunurluk=secili_coz)
                            console.print(f"[yellow]🎨 Prompt gonderildi ({secili_coz}), gorsel bekleniyor...[/yellow]")
                            durum, mesaj = img_driver.prompt_gonder_ve_bekle(
                                aktif_prompt,
                                zaman_asimi_sn=config.URETIM_ZAMAN_ASIMI_SN,
                            )
                        except Exception as e:
                            durum, mesaj = "HATA", f"Hata olustu: {e}"

                    bip_cal(uyari=(durum == "KOTA_DOLDU"))
                    if durum == "BASARILI":
                        console.print(f"[bold green]✨ {mesaj}[/bold green] -> Chrome'daki ciktiya bakabilirsin!")
                    elif durum == "KOTA_DOLDU":
                        console.print(f"[bold red]🛑 KOTA DOLDU: {mesaj}[/bold red]")
                        return "CIKIS"
                    else:
                        console.print(f"[bold red]⚠️ {mesaj}[/bold red]")

                    karar_secenek = (
                        f"([green]Enter/E[/green]=Begendim Indir, [bold green]O[/bold green]=Indir & Otomatige Gec, "
                        f"[yellow]1[/yellow]=Tekrar Uret, [cyan]D[/cyan]=Duzenle, [dim]A[/dim]=Atla, [red]Q[/red]=Cikis)"
                        if media_type == "ai_video"
                        else f"([green]Enter/E[/green]=Begendim Indir, [bold green]O[/bold green]=Indir & Otomatige Gec, "
                        f"[yellow]1[/yellow]={normal_coz} Tekrar, [yellow]2[/yellow]={detay_coz} Tekrar, "
                        f"[cyan]D[/cyan]=Duzenle, [dim]A[/dim]=Atla, [red]Q[/red]=Cikis)"
                    )
                    karar = Prompt.ask(
                        f"[bold]Kararin[/bold] {karar_secenek}",
                        default="E" if durum == "BASARILI" else "1",
                    ).strip().upper()

                    if karar in ("", "E", "O"):
                        hedef_klasor_yolu = project_dir / sahne["hedef_klasor"]
                        hedef_klasor_yolu.mkdir(parents=True, exist_ok=True)
                        hedef_taban = hedef_klasor_yolu / sahne["dosya_tabani"]
                        try:
                            if media_type == "ai_video":
                                assert video_driver is not None
                                kayit_yolu, yontem = video_driver.son_videoyu_kaydet(hedef_taban.with_suffix(".mp4"))
                                sure_sn = float(sahne["durationSec"]) if float(sahne.get("durationSec") or 0) > 0 else float(config.OMNI_VIDEO_DURATION_SEC)
                                goreli_yol = kayit_yolu.relative_to(project_dir).as_posix()
                                timeline_sahne_guncelle(
                                    timeline_yolu=timeline_yolu,
                                    scene_id=sahne["id"],
                                    goreli_yol=goreli_yol,
                                    media_type="ai_video",
                                    sure_sn=sure_sn,
                                )
                                indirilen_video += 1
                            else:
                                assert img_driver is not None
                                kayit_yolu, yontem = img_driver.son_gorseli_kaydet(hedef_taban)
                                goreli_yol = kayit_yolu.relative_to(project_dir).as_posix()
                                guncelle_tipi = "motion_backdrop" if sahne.get("isMotionBackdrop") else "ai_image"
                                timeline_sahne_guncelle(
                                    timeline_yolu=timeline_yolu,
                                    scene_id=sahne["id"],
                                    goreli_yol=goreli_yol,
                                    media_type=guncelle_tipi,
                                )
                                indirilen_resim += 1

                            console.print(
                                f"[bold green]💾 Kaydedildi & timeline.json guncellendi:[/bold green] "
                                f"{goreli_yol} [dim]({yontem})[/dim]"
                            )
                            if karar == "O":
                                otomatik_mod = True
                                if gerekli_resim:
                                    otomatik_coz_modu = otomatik_cozunurluk_ayari_sor(normal_coz, detay_coz)
                                console.print("[bold green]🤖 Otomatik moda gecildi! Siradaki sahneden itibaren otomatik devam ediliyor...[/bold green]")
                            break
                        except Exception as e:
                            console.print(f"[bold red]Indirme hatasi:[/bold red] {e}")
                    elif karar == "1":
                        secili_coz = "16:9" if media_type == "ai_video" else normal_coz
                    elif karar == "2" and media_type != "ai_video":
                        secili_coz = detay_coz
                    elif karar == "D":
                        console.print("[cyan]Yeni promptu yapistir:[/cyan]")
                        yeni = input("> ").strip()
                        if yeni:
                            aktif_prompt = yeni
                            yakalananlar = timeline_sahne_bilgisini_yazdir(
                                sahne, sira_idx, len(faz_sahneleri), aktif_prompt, detay_coz=detay_coz
                            )
                    elif karar == "A":
                        console.print(f"[dim]Sahne {sahne['id']} indirilmeden atlandi.[/dim]")
                        atlananlar.append(sahne["id"])
                        break
                    elif karar == "Q":
                        console.print("[bold yellow]Bot durduruldu. Kaldigin yerden devam edebilirsin![/bold yellow]")
                        return "CIKIS"
                    else:
                        console.print("[red]Gecersiz secim.[/red]")

                idx += 1

            return "TAMAMLANDI"
        finally:
            # Faz biter bitmez aktif surucunun sync_playwright() event loop'unu kapat (Chrome penceresi acik kalir)
            if faz_tipi == "ai_image" and img_driver is not None:
                img_driver.kapat()
            elif aktif_driver is not None:
                aktif_driver.kapat()
            if toplam_faz > 1 and sonraki_faz_var:
                console.print(f"[dim]🔌 {baglanti_etiketi} Playwright oturumu kapatildi (Chrome acik kaldi).[/dim]")

    try:
        for faz_idx, (faz_tipi, faz_sahneleri) in enumerate(fazlar, start=1):
            sonraki_faz_var = faz_idx < len(fazlar)
            faz_durumu = _fazi_calistir(
                faz_tipi=faz_tipi,
                faz_sahneleri=faz_sahneleri,
                faz_no=faz_idx,
                toplam_faz=len(fazlar),
                sonraki_faz_var=sonraki_faz_var,
            )
            if faz_durumu == "BAGLANTI_HATASI":
                baglanti_hatasi = True
                tum_fazlar_tamam = False
                break
            if faz_durumu in ("CIKIS", "ARDISIK_HATA"):
                tum_fazlar_tamam = False
                break
            if faz_durumu == "KOTA_DOLDU":
                tum_fazlar_tamam = False
                if sonraki_faz_var:
                    continue
                break

        kalan_eksikler = [
            s for s in sahneler if sahne_medyasi_hazir_mi(project_dir, s, hane=s["hane"]) is None
        ]
        if tum_fazlar_tamam and len(kalan_eksikler) == 0:
            bip_cal()
            console.print("\n[bold green]🎉 Secilen gorevdeki tum sahneler tamamlandi![/bold green]")

    except KeyboardInterrupt:
        console.print("\n[bold yellow]⏹️ Ctrl+C ile durduruldu. Kaldigin yerden devam edebilirsin![/bold yellow]")
    finally:
        kalan_eksikler = [
            s for s in sahneler if sahne_medyasi_hazir_mi(project_dir, s, hane=s["hane"]) is None
        ]
        toplam_hazir = len(sahneler) - len(kalan_eksikler)
        yedek_not = " · Gemini Web yedeği kullanıldı" if fallback_motoru.fallback_kullanildi else ""
        _canli_log(
            f"[AIStudioBot] Özet: {toplam_hazir}/{len(sahneler)} hazır · {len(kalan_eksikler)} eksik{yedek_not}"
        )
        console.print(
            Panel(
                f"📁 Proje: [bold]{project_dir.name}[/bold]\n"
                f"🖼️ Indirilen YZ gorsel: [bold green]{indirilen_resim}[/bold green]\n"
                f"🎬 Indirilen YZ video: [bold green]{indirilen_video}[/bold green]\n"
                f"📊 Durum: [bold]{toplam_hazir}/{len(sahneler)} hazir · {len(kalan_eksikler)} eksik[/bold]{yedek_not}\n"
                f"⏭️ Atlanan / tekrar bakilacak sahneler: [bold yellow]{atlananlar if atlananlar else 'Yok'}[/bold yellow]",
                title="[bold cyan]Oturum Ozeti (timeline.json v2)[/bold cyan]",
                border_style="cyan",
            )
        )
        if img_driver is not None:
            img_driver.kapat()
        if video_driver is not None:
            video_driver.kapat()

    if baglanti_hatasi:
        sys.exit(1)

    return {
        "total": len(sahneler),
        "ready": toplam_hazir,
        "missing": len(kalan_eksikler),
        "generated_images": indirilen_resim,
        "generated_videos": indirilen_video,
        "fallback_used": fallback_motoru.fallback_kullanildi,
        "fallback_reason": fallback_motoru.fallback_nedeni,
        "skipped": list(atlananlar),
    }


# =========================================================================
# v4.3-F: AI Studio Gemini Omni 1.2 Flash (16:9 1080p) Video Modu
# =========================================================================


def _guvenli_mp4_dosya_adi(ham_ad: str, scene_index: int) -> str:
    """Path traversal engelleyerek guvenli .mp4 cikti dosya adi uretir."""
    temiz = Path(str(ham_ad or "").replace("\\", "/")).name.strip()
    temiz = re.sub(r"[^A-Za-z0-9._-]", "_", temiz)
    temiz = re.sub(r"_+", "_", temiz).strip("._")
    if not temiz:
        temiz = f"scene_{int(scene_index):03d}_omni"
    if not temiz.lower().endswith(".mp4"):
        temiz = f"{Path(temiz).stem}.mp4"
    return temiz


def _guvenli_referans_gorsel_coz(raw_path: Optional[str], base_dir: Path) -> Optional[Path]:
    """
    Referans gorsel yolunu (goreli veya mutlak) cozer.
    Goreli yollarda base_dir disina path traversal (..) cikisina izin vermez.
    """
    if not raw_path or not isinstance(raw_path, str):
        return None
    temiz = raw_path.strip()
    if not temiz:
        return None
    aday = Path(temiz)
    if aday.is_absolute():
        return aday.resolve()
    kok = base_dir.resolve()
    cozulen = (kok / temiz.lstrip("/\\")).resolve()
    try:
        cozulen.relative_to(kok)
    except ValueError as exc:
        raise ValueError(f"Gecersiz referans gorsel yolu (base_dir disinda): {raw_path!r}") from exc
    return cozulen


def video_islerini_yukle_ve_dogrula(
    jobs_path: Path,
    base_dir: Optional[Path] = None,
    default_duration_sec: int = config.OMNI_VIDEO_DURATION_SEC,
) -> List[Dict[str, Any]]:
    """
    `video_jobs.json` dosyasini okur ve her isi dogrular:
    `[{ sceneIndex, title, prompt, imagePath?, durationSec, outputFilename }]`
    Top-level dizi veya `{"jobs": [...]}` formatini kabul eder.
    """
    yol = Path(jobs_path).resolve()
    if not yol.is_file():
        raise FileNotFoundError(f"video_jobs.json bulunamadi: {yol}")

    ham = json.loads(yol.read_text(encoding="utf-8-sig"))
    if isinstance(ham, dict) and isinstance(ham.get("jobs"), list):
        ham_liste = ham["jobs"]
    elif isinstance(ham, list):
        ham_liste = ham
    else:
        raise ValueError("video_jobs.json bir JSON dizisi veya {'jobs': [...]} nesnesi olmalidir.")

    kok_dizin = Path(base_dir).resolve() if base_dir is not None else yol.parent
    min_d = int(getattr(config, "OMNI_VIDEO_MIN_DURATION_SEC", 5))
    max_d = int(getattr(config, "OMNI_VIDEO_MAX_DURATION_SEC", 15))
    varsayilan_sure = max(min_d, min(max_d, int(default_duration_sec)))

    dogrulanmis: List[Dict[str, Any]] = []
    gorulen_ciktilar: set[str] = set()
    for i, item in enumerate(ham_liste):
        if not isinstance(item, dict):
            raise ValueError(f"video_jobs[{i}] nesne (object) olmalidir.")

        raw_scene_idx = item.get("sceneIndex", item.get("orderNumber", i + 1))
        try:
            scene_index = int(raw_scene_idx)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"video_jobs[{i}].sceneIndex gecerli tamsayi olmalidir.") from exc
        if scene_index < 0:
            raise ValueError(f"video_jobs[{i}].sceneIndex negatif olamaz: {scene_index}")

        title = str(item.get("title") or f"Sahne {scene_index}").strip()
        prompt = str(item.get("prompt") or "").strip()
        if not prompt:
            raise ValueError(f"video_jobs[{i}] (Sahne {scene_index}) icin 'prompt' zorunludur.")

        raw_dur = item.get("durationSec", varsayilan_sure)
        try:
            dur_sec = int(round(float(raw_dur)))
        except (TypeError, ValueError):
            dur_sec = varsayilan_sure
        dur_sec = max(min_d, min(max_d, dur_sec))

        raw_out = str(item.get("outputFilename") or f"{scene_index:03d}_omni.mp4").strip()
        out_name = _guvenli_mp4_dosya_adi(raw_out, scene_index)
        if out_name in gorulen_ciktilar:
            out_name = f"{Path(out_name).stem}_{i + 1}.mp4"
        gorulen_ciktilar.add(out_name)

        raw_img = item.get("imagePath")
        explicitly_null_img = ("imagePath" in item and raw_img is None)
        cozulen_img = _guvenli_referans_gorsel_coz(raw_img, kok_dizin) if raw_img else None
        # v4.9.0: video_jobs.json LLM-ilk asamasinda gorseller inmeden uretildiyse ve minor-kisitli (null) degilse,
        # diskteki timeline.json'dan yeni inen sahne gorselini otomatik I2V referansi olarak bagla.
        if not cozulen_img and not explicitly_null_img:
            tl_aday = kok_dizin / "timeline.json"
            if tl_aday.is_file():
                try:
                    tl_veri = timeline_yukle(tl_aday)
                    for sc in (tl_veri.get("scenes") or []):
                        if not isinstance(sc, dict):
                            continue
                        sc_ord = sc.get("orderNumber")
                        sc_id = str(sc.get("id") or "")
                        if (sc_ord is not None and int(sc_ord) == scene_index) or (
                            item.get("sceneId") and sc_id == str(item.get("sceneId"))
                        ):
                            cand_ref = sc.get("imagePath") or sc.get("filename")
                            if isinstance(cand_ref, str) and cand_ref.strip() and not cand_ref.lower().endswith(".mp4"):
                                cozulen_cand = _guvenli_referans_gorsel_coz(cand_ref, kok_dizin)
                                if cozulen_cand and cozulen_cand.is_file():
                                    raw_img = cand_ref.strip()
                                    cozulen_img = cozulen_cand
                            break
                except Exception:
                    pass
        gorsel_var = bool(cozulen_img and cozulen_img.is_file())

        dogrulanmis.append(
            {
                "sceneIndex": scene_index,
                "sceneId": str(item.get("sceneId") or ""),
                "title": title,
                "prompt": prompt,
                "imagePath": str(raw_img).strip() if isinstance(raw_img, str) and raw_img.strip() else None,
                "resolvedImagePath": cozulen_img if gorsel_var else None,
                "generationType": "image_to_video" if gorsel_var else "text_to_video",
                "durationSec": dur_sec,
                "outputFilename": out_name,
            }
        )

    return dogrulanmis


def _video_dosyasi_gecerli_mi(mp4_yolu: Path) -> bool:
    min_bayt = int(getattr(config, "OMNI_VIDEO_MIN_VALID_BYTES", MIN_GECERLI_MEDYA_BAYT))
    try:
        return mp4_yolu.is_file() and mp4_yolu.stat().st_size >= min_bayt
    except OSError:
        return False


_OMNI_MINOR_PERSON_EN_RE = re.compile(
    r"\b(?:photorealistic\s+)?(?:young\s+|little\s+|small\s+|newborn\s+|tiny\s+|innocent\s+|firstborn\s+|farming\s+|ancient\s+|local\s+|village\s+)?"
    r"(?:child(?:ren|hood)?|kids?|boys?|girls?|girlhood|boyhood|infants?|bab(?:y|ies)|toddlers?|"
    r"teens?|teenagers?|minors?|youths?|sons?|daughters?|newborns?|schoolboys?|schoolgirls?|"
    r"preteens?|adolescents?|juveniles?|famil(?:y|ies)|mothers?|fathers?|parents?|orphans?|"
    r"people|persons?|humans?|crowd\s+of\s+people|faces?|portraits?)\b",
    re.IGNORECASE,
)

_OMNI_MINOR_PERSON_TR_RE = re.compile(
    r"(?<!\w)(?:[çc]ocu[kğg]\w*|bebe[kğg]\w*|o[ğg]lan\w*|"
    r"k[ıi]z(?:lar[ıi]?[mn]?[aıi]?|lar[ıi]n[aıi]?|lar|c[ıi][ğg][ıi]?|[çc]a[ğg][ıi]z|[ıi]m|[ıi]n|[ıi]na|[ıi]n[ıi]|[ıi]yla|[ıi]|a|e|da|de|dan|den|l[ıi]k)?|"
    r"yavru(?:lar[ıi]?|su|sun[auıi]?|m|n|[ıi]n|ya|yu|da|dan|ca[ğg][ıi]z)?|"
    r"ergen(?:ler|lik|li[ğg]i?)?|re[şs]it\s+olmayan|"
    r"aile(?:ler[iı]?|si|sin\w*|ye|yi|de|den|m|n)?|yetim\w*|ebeveyn\w*|"
    r"anne(?:ler[iı]?|si|sin\w*)?|baba(?:lar[ıi]?|s[ıi]\w*)?|"
    r"insan(?:lar[ıi]?)?|ki[şs]i(?:ler[ıi]?)?|y[üu]z[üu]?)(?!\w)",
    re.IGNORECASE,
)


def _omni_t2v_guvenli_prompt(prompt: str) -> str:
    """
    v4.8.6: I2V referans gorseli guvenlik/cocuk filtresine takildiginda,
    promptu cocuk/kisi ifadelerinden arindirip mimari, doga ve atmosfer odakli
    guvenli bir Text-to-Video (T2V) sinematik promptuna donusturur.
    """
    ham = re.sub(r"\s+", " ", str(prompt or "").strip())
    if not ham:
        return (
            "Slow cinematic documentary orbital push-in across ancient weathered stone architecture "
            "and atmospheric natural landscape with soft volumetric light rays, "
            f"{config.OMNI_VIDEO_SILENT_SUFFIX}"
        )

    temiz = _OMNI_MINOR_PERSON_EN_RE.sub("ancient weathered stone architecture", ham)
    temiz = _OMNI_MINOR_PERSON_TR_RE.sub("ancient weathered stone architecture", temiz)
    temiz = re.sub(
        r"\b(?:a|an|the|his|her|their)\s+ancient weathered stone architecture\b",
        "the ancient weathered stone architecture",
        temiz,
        flags=re.IGNORECASE,
    )
    temiz = re.sub(
        r"(?:ancient weathered stone architecture[\s,]*){2,}",
        "ancient weathered stone architecture ",
        temiz,
        flags=re.IGNORECASE,
    )
    temiz = re.sub(r"\s*,\s*(?:,\s*)+", ", ", temiz)
    temiz = re.sub(r"\s{2,}", " ", temiz).strip(" ,.;")

    if len(temiz) < 24:
        temiz = (
            "Slow cinematic documentary camera glide across ancient weathered stone architecture, "
            "drifting mist, natural volumetric light and quiet historical atmosphere"
        )
    elif "architecture" not in temiz.lower() and "landscape" not in temiz.lower() and "atmosphere" not in temiz.lower():
        temiz = f"{temiz}, focusing purely on empty historic architecture, weathered stone textures and quiet natural atmosphere"

    kucuk = temiz.lower()
    if "no speech" not in kucuk or "no music" not in kucuk:
        temiz = f"{temiz.rstrip(' ,.;')}, {config.OMNI_VIDEO_SILENT_SUFFIX}"
    return temiz


def omni_video_akisi(
    video_jobs_yolu: Path,
    cikti_klasoru: Optional[Path] = None,
    timeline_yolu: Optional[Path] = None,
    dry_run: bool = False,
    skip_existing: bool = True,
    default_duration_sec: int = config.OMNI_VIDEO_DURATION_SEC,
    driver: Optional[Any] = None,
) -> Dict[str, Any]:
    """
    AI Studio `Gemini Omni 1.2 Flash` (`gemini-omni-1.2-flash`) 16:9 1080p video otomasyon akisi.
    - Idempotent (`skip_existing=True`): hedef .mp4 gecerli boyutta zaten varsa atlar.
    - `--dry-run`: tarayici/CDP/API cagirmadan yalnizca job dogrulamasi ve plan ozeti doner.
    - `OMNI_VIDEO_SUPPORTS_SYSTEM_INSTRUCTIONS = False`: System instructions kutusuna ASLA dokunmaz.
    """
    jobs_path = Path(video_jobs_yolu).resolve()
    tl_path = Path(timeline_yolu).resolve() if timeline_yolu is not None else None
    if tl_path is None and (jobs_path.parent / "timeline.json").is_file():
        tl_path = jobs_path.parent / "timeline.json"
    project_dir = tl_path.parent if tl_path is not None else jobs_path.parent

    if cikti_klasoru is not None:
        out_dir = Path(cikti_klasoru).resolve()
    else:
        out_dir = (project_dir / "media" / "ai_video").resolve()

    jobs = video_islerini_yukle_ve_dogrula(
        jobs_path,
        base_dir=project_dir,
        default_duration_sec=default_duration_sec,
    )

    planlanan: List[Dict[str, Any]] = []
    skipped_existing: List[str] = []
    for job in jobs:
        hedef_mp4 = out_dir / job["outputFilename"]
        zaten_var = skip_existing and _video_dosyasi_gecerli_mi(hedef_mp4)
        if zaten_var:
            skipped_existing.append(job["outputFilename"])
        planlanan.append({**job, "targetPath": hedef_mp4, "skip": zaten_var})

    bekleyenler = [j for j in planlanan if not j["skip"]]
    _canli_log(
        f"[AIStudioBot] [Omni Video] Model: {config.OMNI_VIDEO_MODEL_LABEL} ({config.OMNI_VIDEO_MODEL_ID}) | "
        f"{config.OMNI_VIDEO_ASPECT_RATIO} {config.OMNI_VIDEO_RESOLUTION} | "
        f"System instructions: {'kapalı' if not config.OMNI_VIDEO_SUPPORTS_SYSTEM_INSTRUCTIONS else 'açık'} | "
        f"Toplam: {len(jobs)} · Bekleyen: {len(bekleyenler)} · Hazır/Atlanan: {len(skipped_existing)}"
    )

    if dry_run:
        for idx, job in enumerate(planlanan, start=1):
            durum_etk = "SKIP(hazır)" if job["skip"] else f"QUEUE({job['generationType']})"
            _canli_log(
                f"  [DRY-RUN {idx}/{len(planlanan)}] Sahne #{job['sceneIndex']} · {job['title']} -> "
                f"{job['outputFilename']} ({job['durationSec']}s) [{durum_etk}]"
            )
        return {
            "mode": "video",
            "dry_run": True,
            "model": config.OMNI_VIDEO_MODEL_LABEL,
            "model_id": config.OMNI_VIDEO_MODEL_ID,
            "aspect_ratio": config.OMNI_VIDEO_ASPECT_RATIO,
            "resolution": config.OMNI_VIDEO_RESOLUTION,
            "fallback_resolution": config.OMNI_VIDEO_FALLBACK_RESOLUTION,
            "supports_system_instructions": config.OMNI_VIDEO_SUPPORTS_SYSTEM_INSTRUCTIONS,
            "output_dir": str(out_dir),
            "total_jobs": len(jobs),
            "pending_jobs": len(bekleyenler),
            "skipped_existing": skipped_existing,
            "generated_videos": 0,
            "failed_jobs": [],
            "jobs": [
                {
                    "sceneIndex": j["sceneIndex"],
                    "title": j["title"],
                    "outputFilename": j["outputFilename"],
                    "durationSec": j["durationSec"],
                    "generationType": j["generationType"],
                    "imagePath": j["imagePath"],
                    "skip": j["skip"],
                }
                for j in planlanan
            ],
        }

    if not bekleyenler:
        _canli_log(f"[AIStudioBot] Özet: {len(jobs)}/{len(jobs)} hazır · 0 eksik (Omni Video)")
        return {
            "mode": "video",
            "dry_run": False,
            "model": config.OMNI_VIDEO_MODEL_LABEL,
            "model_id": config.OMNI_VIDEO_MODEL_ID,
            "aspect_ratio": config.OMNI_VIDEO_ASPECT_RATIO,
            "resolution": config.OMNI_VIDEO_RESOLUTION,
            "supports_system_instructions": config.OMNI_VIDEO_SUPPORTS_SYSTEM_INSTRUCTIONS,
            "output_dir": str(out_dir),
            "total_jobs": len(jobs),
            "pending_jobs": 0,
            "skipped_existing": skipped_existing,
            "generated_videos": 0,
            "failed_jobs": [],
        }

    out_dir.mkdir(parents=True, exist_ok=True)
    aktif_driver = driver if driver is not None else AIStudioDriver(config.CHROME_DEBUG_URL)
    baglan_fn = getattr(aktif_driver, "baglan", None)
    if callable(baglan_fn):
        try:
            sig = inspect.signature(baglan_fn)
            if "hedef_mod" in sig.parameters:
                baglan_fn(hedef_mod="video")
            else:
                baglan_fn()
        except (TypeError, ValueError):
            baglan_fn()

    uretildi = 0
    basarisizlar: List[str] = []
    t2v_kurtarilanlar: List[str] = []
    quota_hit = False
    video_timeout = int(getattr(config, "OMNI_VIDEO_TIMEOUT_SEC", VIDEO_URETIM_ZAMAN_ASIMI_SN))

    try:
        for sira, job in enumerate(bekleyenler, start=1):
            _canli_log(
                f"🎬 [Omni Video {sira}/{len(bekleyenler)}] Sahne #{job['sceneIndex']}: {job['title']} "
                f"({job['generationType']} · {job['durationSec']}s -> {job['outputFilename']})"
            )
            durum, mesaj = "HATA", "Bilinmeyen hata"
            kayit_ok = False
            aktif_prompt = job["prompt"]
            aktif_gorsel: Optional[Path] = job["resolvedImagePath"]
            t2v_kurtarma_modu = False

            for deneme in (1, 2):
                try:
                    aktif_driver.video_sayfasini_hazirla(
                        en_boy_orani=config.OMNI_VIDEO_ASPECT_RATIO,
                        cozunurluk=config.OMNI_VIDEO_RESOLUTION,
                        sure_sn=job["durationSec"],
                        hazirlik_zaman_asimi_sn=max(30.0, HAZIRLIK_ZAMAN_ASIMI_SN),
                    )
                    _nabiz_yaz(f"Omni video #{job['sceneIndex']} ({sira}/{len(bekleyenler)})")
                    durum, mesaj = aktif_driver.video_prompt_gonder_ve_bekle(
                        prompt=aktif_prompt,
                        gorsel_yolu=aktif_gorsel,
                        zaman_asimi_sn=video_timeout,
                    )
                    _nabiz_yaz(f"Omni yanıtı #{job['sceneIndex']} ({durum})")
                except Exception as exc:
                    durum, mesaj = "HATA", str(exc)

                if durum == "KOTA_DOLDU":
                    quota_hit = True
                    break

                if durum == "BASARILI":
                    try:
                        kayit_yolu, yontem = aktif_driver.son_videoyu_kaydet(job["targetPath"])
                        uretildi += 1
                        kayit_ok = True
                        if t2v_kurtarma_modu:
                            t2v_kurtarilanlar.append(job["outputFilename"])
                        _canli_log(
                            f"💾 [Omni Video] Kaydedildi ({uretildi}/{len(bekleyenler)}): "
                            f"{kayit_yolu.name} ({yontem})"
                        )
                        if tl_path is not None and tl_path.is_file():
                            try:
                                goreli = kayit_yolu.resolve().relative_to(project_dir.resolve()).as_posix()
                                target_id = job["sceneId"] or str(job["sceneIndex"])
                                timeline_sahne_guncelle(
                                    timeline_yolu=tl_path,
                                    scene_id=target_id,
                                    goreli_yol=goreli,
                                    media_type="ai_video",
                                    sure_sn=float(job["durationSec"]),
                                )
                            except Exception as tl_err:
                                _canli_log(f"⚠️ timeline.json güncelleme uyarısı: {tl_err}")
                        break
                    except Exception as save_err:
                        durum, mesaj = "HATA", f"Video indirme hatasi: {save_err}"

                # v4.8.6: Aninda I2V -> T2V kurtarma (ayni referans gorselle 2. kez ASLA deneme!)
                if durum == "REFERANS_ENGELLENDI":
                    if aktif_gorsel is not None and not t2v_kurtarma_modu and deneme == 1:
                        t2v_kurtarma_modu = True
                        aktif_gorsel = None
                        aktif_prompt = _omni_t2v_guvenli_prompt(aktif_prompt)
                        _canli_log(
                            f"🛡️ Sahne #{job['sceneIndex']} referans görsel güvenlik engeline takıldı "
                            f"({mesaj}) — referanssız Text-to-Video (T2V) ile 1 kez yeniden deneniyor..."
                        )
                        try:
                            aktif_driver.sayfayi_zorla_yenile()
                        except Exception:
                            pass
                        _nabizli_bekle(1.5, f"Omni T2V kurtarma #{job['sceneIndex']}")
                        continue
                    break

                if deneme == 1:
                    _canli_log(
                        f"⚠️ Sahne #{job['sceneIndex']} Omni video başarısız ({mesaj}) — yenilenip 1 kez tekrar deneniyor..."
                    )
                    try:
                        aktif_driver.sayfayi_zorla_yenile()
                    except Exception:
                        pass
                    _nabizli_bekle(2.0, f"Omni yeniden deneme #{job['sceneIndex']}")

            if quota_hit:
                hazir_anlik = len(skipped_existing) + uretildi
                kalan_anlik = max(0, len(jobs) - hazir_anlik)
                _canli_log(
                    f"[AIStudioBot] [KOTA_DOLDU] Omni Video günlük kotası doldu "
                    f"({hazir_anlik}/{len(jobs)} hazır, {kalan_anlik} bekliyor) · {mesaj}"
                )
                basarisizlar.append(job["outputFilename"])
                break

            if not kayit_ok:
                basarisizlar.append(job["outputFilename"])
                _canli_log(f"⚠️ [Omni Video] Sahne #{job['sceneIndex']} tamamlanamadı: {mesaj}")
            elif sira < len(bekleyenler):
                _nabizli_bekle(OTOMATIK_BEKLEME_SN, f"Omni geçiş ({sira}/{len(bekleyenler)})")
                _nabiz_yaz(f"Omni geçiş ({sira}/{len(bekleyenler)})")
    finally:
        _surucuyu_temiz_kapat(aktif_driver, sekmeyi_kapat=True)

    hazir_toplam = len(skipped_existing) + uretildi
    eksik_toplam = max(0, len(jobs) - hazir_toplam)
    _canli_log(f"[AIStudioBot] Özet: {hazir_toplam}/{len(jobs)} hazır · {eksik_toplam} eksik (Omni Video)")
    _canli_log(f"Indirilen YZ video: {uretildi}")

    return {
        "mode": "video",
        "dry_run": False,
        "model": config.OMNI_VIDEO_MODEL_LABEL,
        "model_id": config.OMNI_VIDEO_MODEL_ID,
        "aspect_ratio": config.OMNI_VIDEO_ASPECT_RATIO,
        "resolution": config.OMNI_VIDEO_RESOLUTION,
        "supports_system_instructions": config.OMNI_VIDEO_SUPPORTS_SYSTEM_INSTRUCTIONS,
        "output_dir": str(out_dir),
        "total_jobs": len(jobs),
        "pending_jobs": len(bekleyenler),
        "ready_jobs": hazir_toplam,
        "remaining_jobs": eksik_toplam,
        "skipped_existing": skipped_existing,
        "generated_videos": uretildi,
        "failed_jobs": basarisizlar,
        "t2v_recovered_jobs": t2v_kurtarilanlar,
        "quota_hit": quota_hit,
    }


def argumanlari_coz(argv: Optional[List[str]] = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(
        prog="bot.py",
        description="BelgeselStudyosu AIStudioBot v2 — AI Studio (Nano Banana 3 & Gemini Omni 1.2 Flash) & Gemini Web Botu",
    )
    ap.add_argument(
        "--timeline",
        type=str,
        default=None,
        help="Proje timeline.json dosyasi yolu (verilmezse etkilesimli menu acilir).",
    )
    ap.add_argument(
        "--task",
        choices=["images", "videos", "all"],
        default="all",
        help="timeline.json modunda uretilecek medya tipi (varsayilan: all).",
    )
    ap.add_argument(
        "--image-platform",
        choices=["aistudio", "gemini"],
        default="aistudio",
        help="YZ gorseller icin platform secimi (varsayilan: aistudio).",
    )
    ap.add_argument(
        "--video-model",
        choices=["omni", "veo"],
        default="omni",
        help="Video modeli: omni (AI Studio Gemini Omni 1.2 Flash, varsayilan ve tek aktif video motoru).",
    )
    ap.add_argument(
        "--mode",
        choices=["image", "video", "auto", "manual"],
        default="image",
        help="Calisma modu: image (varsayilan NB3 gorsel akisi), video (AI Studio Omni 1.2 Flash video modu), auto veya manual.",
    )
    ap.add_argument(
        "--video-jobs",
        type=str,
        default=None,
        help="Omni 1.2 Flash video modu icin video_jobs.json dosya yolu.",
    )
    ap.add_argument(
        "--output-dir",
        type=str,
        default=None,
        help="Video modunda .mp4 ciktilarinin kaydedilecegi klasor (varsayilan: <proje>/media/ai_video).",
    )
    ap.add_argument(
        "--duration",
        type=int,
        default=config.OMNI_VIDEO_DURATION_SEC,
        help="Omni 1.2 Flash varsayilan video suresi (5-15 sn, varsayilan: 8).",
    )
    ap.add_argument(
        "--dry-run",
        action="store_true",
        help="Tarayici/API cagirmadan yalnizca video_jobs.json dogrulamasi ve plan ozeti calistirir.",
    )
    ap.add_argument(
        "--no-skip-existing",
        action="store_true",
        help="Hedef .mp4 zaten varsa atlamak yerine yeniden uretir.",
    )
    return ap.parse_args(argv)


def main(argv: Optional[List[str]] = None):
    args = argumanlari_coz(argv)

    console.print("[bold cyan]=== BelgeselStudyosu AIStudioBot v2 (Nano Banana 3 & Omni 1.2 Flash) ===[/bold cyan]\n")

    # v4.3-F: AI Studio Gemini Omni 1.2 Flash Video Modu (--mode video veya --video-jobs)
    if args.mode == "video" or args.video_jobs:
        jobs_yolu: Optional[Path] = Path(args.video_jobs) if args.video_jobs else None
        if jobs_yolu is None and args.timeline:
            aday = Path(args.timeline).resolve().parent / "video_jobs.json"
            if aday.is_file():
                jobs_yolu = aday
        if jobs_yolu is None:
            console.print(
                "[bold red]HATA:[/bold red] Video modu icin `--video-jobs <video_jobs.json>` "
                "(veya proje klasorunde `video_jobs.json` bulunan `--timeline`) gereklidir."
            )
            sys.exit(1)

        omni_video_akisi(
            video_jobs_yolu=jobs_yolu,
            cikti_klasoru=Path(args.output_dir) if args.output_dir else None,
            timeline_yolu=Path(args.timeline) if args.timeline else None,
            dry_run=bool(args.dry_run),
            skip_existing=not bool(args.no_skip_existing),
            default_duration_sec=args.duration,
        )
        return

    # CLI'dan --timeline verildiyse dogrudan timeline v2 modunda calis (100% geriye uyumlu)
    if args.timeline:
        tl_mode = "auto" if args.mode == "auto" else "manual"
        _timeline_v2_akisi(
            timeline_yolu=Path(args.timeline),
            gorev=args.task,
            image_platform=args.image_platform,
            video_model=args.video_model,
            mode=tl_mode,
            etkilesimli=(tl_mode == "manual"),
        )
        return

    # Argumansiz calistirma: kaynak secim menusu (klasik prompts.txt tam uyumlu)
    kaynak_secim = Prompt.ask(
        "[bold]Kaynak sec[/bold] "
        "([cyan]1[/cyan]=Klasik prompts.txt, [magenta]2[/magenta]=Proje timeline.json (v2))",
        default="1",
    ).strip()

    if kaynak_secim == "2":
        tl_yolu = _timeline_dosyasi_sec_etkilesimli()
        if not tl_yolu:
            console.print("[yellow]Islem iptal edildi.[/yellow]")
            return

        gorev_secim = Prompt.ask(
            "[bold]Gorev sec[/bold] ([cyan]1[/cyan]=Hepsi [Resim+Video], [green]2[/green]=Sadece YZ Resim, [magenta]3[/magenta]=Sadece YZ Video)",
            default="1",
        ).strip()
        gorev = {"2": "images", "3": "videos"}.get(gorev_secim, "all")

        image_platform = "aistudio"
        if gorev in ("all", "images"):
            p_sec = Prompt.ask(
                "[bold]YZ Resim platformu[/bold] ([cyan]1[/cyan]=AI Studio [Nano Banana 3 -> 2.1 | 1K/2K], [magenta]2[/magenta]=Gemini Web [2K/4K])",
                default="1",
            ).strip()
            image_platform = "gemini" if p_sec == "2" else "aistudio"

        video_model = "omni"
        if gorev in ("all", "videos"):
            console.print(
                f"🎬 Video motoru: [bold]AI Studio {config.OMNI_VIDEO_MODEL_LABEL} (16:9 · 1080p)[/bold]"
            )

        mod_sec = Prompt.ask(
            "[bold]Calisma modu[/bold] ([cyan]M[/cyan]=Manuel onayli, [green]O[/green]=Otomatik indir)",
            default="M",
        ).strip().upper()
        mode = "auto" if mod_sec == "O" else "manual"

        _timeline_v2_akisi(
            timeline_yolu=tl_yolu,
            gorev=gorev,
            image_platform=image_platform,
            video_model=video_model,
            mode=mode,
            etkilesimli=True,
        )
        return

    _klasik_prompts_akisi()


if __name__ == "__main__":
    main()
