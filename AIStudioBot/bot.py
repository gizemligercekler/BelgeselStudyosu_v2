import argparse
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

from deep_translator import MyMemoryTranslator
from rich.console import Console
from rich.panel import Panel
from rich.prompt import Prompt

import config
from ai_studio_driver import AIStudioDriver
from flow_driver import GoogleFlowDriver
from gemini_driver import GeminiDriver
from parser import Sahne, prompt_dosyasini_oku
from timeline_adapter import (
    projeleri_listele,
    sahne_medyasi_hazir_mi,
    timeline_sahne_guncelle,
    timeline_sahnelerini_getir,
    timeline_yukle,
)

if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
if hasattr(sys.stderr, "reconfigure"):
    try:
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

console = Console()
CACHE_DOSYASI = Path(__file__).parent / "ceviriler_cache.json"
OTOMATIK_BEKLEME_SN = getattr(config, "OTOMATIK_BEKLEME_SN", 4)
MAKS_ARDISIK_HATA = getattr(config, "MAKS_ARDISIK_HATA", 2)
VIDEO_URETIM_ZAMAN_ASIMI_SN = getattr(config, "VIDEO_URETIM_ZAMAN_ASIMI_SN", 240)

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


def _google_gtx_cevir(metin: str) -> str:
    params = urllib.parse.urlencode({
        "client": "gtx",
        "sl": "en",
        "tl": "tr",
        "dt": "t",
        "q": metin,
    })
    url = f"https://translate.googleapis.com/translate_a/single?{params}"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=10) as resp:
        veri = json.loads(resp.read().decode("utf-8"))
    return "".join(parca[0] for parca in veri[0] if parca and parca[0])


def turkceye_cevir(metin: str) -> str:
    if not metin:
        return ""
    if metin in ceviri_onbellegi:
        return ceviri_onbellegi[metin]

    try:
        sonuc = _google_gtx_cevir(metin)
        if sonuc:
            ceviri_onbellegi[metin] = sonuc
            _cache_kaydet()
            return sonuc
    except Exception:
        pass

    try:
        translator = MyMemoryTranslator(source="en-GB", target="tr-TR")
        parcalar = [metin[i:i + 450] for i in range(0, len(metin), 450)]
        sonuc = " ".join(translator.translate(p) for p in parcalar)
        if sonuc:
            ceviri_onbellegi[metin] = sonuc
            _cache_kaydet()
            return sonuc
    except Exception as e:
        return f"(Ceviri alinamadi: {e})"

    return "(Ceviri alinamadi)"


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
        if dosya.is_file() and (dosya.name.startswith(f"{onek}_") or dosya.stem == onek):
            return dosya
    return None


def sahne_bilgisini_yazdir(
    sahne: Sahne,
    toplam: int,
    aktif_prompt: str,
    detay_coz: str,
    otomatik_mod: bool = False,
) -> List[str]:
    tr_metin = turkceye_cevir(aktif_prompt)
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
    tr_metin = turkceye_cevir(aktif_prompt)
    media_type = sahne["mediaType"]
    yakalananlar = iki_k_ipuclarini_bul(aktif_prompt, sahne["title"]) if media_type == "ai_image" else []

    ipucu = ""
    if yakalananlar:
        ozet = ", ".join(yakalananlar[:6])
        ipucu = (
            f"\n\n[bold black on yellow] ⚠️ {detay_coz} ONERISI [/bold black on yellow] "
            f"[bold yellow]Yazi / parsomen / kitap / yakin cekim tespit edildi ({ozet})[/bold yellow]"
        )

    tip_etiketi = (
        "[bold white on blue] 🎬 YZ VIDEO (Flow) [/bold white on blue]"
        if media_type == "ai_video"
        else "[bold black on cyan] 🖼️ YZ RESIM [/bold black on cyan]"
    )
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
    return AIStudioDriver(config.CHROME_DEBUG_URL), "AI Studio (Nano Banana 2.1)", "1K", "2K"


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
        "([cyan]1[/cyan]=AI Studio [Nano Banana 2.1 | 1K/2K], "
        "[magenta]2[/magenta]=Gemini Web [Neon Medium | 2K/4K])",
        default="1",
    ).strip()

    driver, platform_adi, normal_coz, detay_coz = _resim_surucusu_olustur(
        "gemini" if platform_secim == "2" else "aistudio"
    )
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
        for sahne in sahneler:
            if baslangic_no is not None and sahne.no < baslangic_no:
                continue

            var_olan = sahne_zaten_var_mi(cikti_klasoru, sahne, hane)
            if var_olan and (baslangic_no is None or otomatik_mod):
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
                console.print(
                    f"[bold green]🤖 [OTOMATIK][/bold green] Sahne {sahne.no} -> [bold]{cozunurluk}[/bold] hazirlaniyor... "
                    "[dim](Durdurmak icin Ctrl+C)[/dim]"
                )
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

                if durum == "BASARILI":
                    hedef_taban = cikti_klasoru / sahne.dosya_adi_tabani(hane)
                    try:
                        kayit_yolu, yontem = driver.son_gorseli_kaydet(hedef_taban)
                        indirilen_sayisi += 1
                        ardisik_hata = 0
                        console.print(
                            f"[bold green]💾 Kaydedildi ({indirilen_sayisi}):[/bold green] {kayit_yolu.name} "
                            f"[dim]({cozunurluk} | {yontem})[/dim]"
                        )
                    except Exception as e:
                        ardisik_hata += 1
                        atlananlar.append(sahne.no)
                        console.print(f"[bold red]⚠️ Indirme hatasi (Sahne {sahne.no}):[/bold red] {e}")
                else:
                    ardisik_hata += 1
                    atlananlar.append(sahne.no)
                    console.print(
                        f"[bold red]⚠️ Sahne {sahne.no} uretilemedi:[/bold red] {mesaj} "
                        f"[dim](Ardisik hata: {ardisik_hata}/{MAKS_ARDISIK_HATA})[/dim]"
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

                console.print(f"[dim]⏳ Siradaki sahne icin {OTOMATIK_BEKLEME_SN} sn bekleniyor...[/dim]")
                time.sleep(OTOMATIK_BEKLEME_SN)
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
        if sahne.get("status") != "ready":
            goreli_yol = dosya_yolu.relative_to(project_dir).as_posix()
            sure_sn = (
                sahne["durationSec"]
                if sahne.get("mediaType") == "ai_video" and float(sahne.get("durationSec") or 0) > 0
                else None
            )
            timeline_sahne_guncelle(
                timeline_yolu=timeline_yolu,
                scene_id=sahne["id"],
                goreli_yol=goreli_yol,
                media_type=sahne["mediaType"],
                sure_sn=sure_sn,
            )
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
) -> None:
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
        return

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

    resim_sahneleri = [s for s in sahneler if s["mediaType"] == "ai_image"]
    video_sahneleri = [s for s in sahneler if s["mediaType"] == "ai_video"]
    hazir_sayisi = sum(1 for s in sahneler if s["hazir"])
    bekleyen_sahneler = [s for s in sahneler if not s["hazir"]]

    console.print(
        f"📁 Proje: [bold]{project_dir.name}[/bold] ({timeline_yolu})\n"
        f"📄 Hedef sahne ({gorev}): [bold]{len(sahneler)}[/bold] "
        f"(🖼️ YZ Resim: {len(resim_sahneleri)} | 🎬 YZ Video: {len(video_sahneleri)}) | "
        f"✅ Hazir (atlanacak): [bold green]{hazir_sayisi}[/bold green]"
    )

    if not bekleyen_sahneler:
        console.print("[bold green]🎉 Secilen gorevdeki tum YZ sahneleri zaten hazir![/bold green]")
        return

    img_driver = None
    video_driver: Optional[GoogleFlowDriver] = None
    img_platform_adi = "-"
    normal_coz = "1K"
    detay_coz = "2K"
    video_model_adi = "Omni Flash 1.2" if video_model == "omni" else "Veo 3.1 Lite"

    gerekli_resim = any(s["mediaType"] == "ai_image" for s in bekleyen_sahneler)
    gerekli_video = any(s["mediaType"] == "ai_video" for s in bekleyen_sahneler)

    if gerekli_resim:
        img_driver, img_platform_adi, normal_coz, detay_coz = _resim_surucusu_olustur(image_platform)
        console.print(f"🖼️ Resim platformu: [bold]{img_platform_adi}[/bold] (Normal: {normal_coz} | Detay: {detay_coz})")
    if gerekli_video:
        video_driver = GoogleFlowDriver(
            debug_url=config.CHROME_DEBUG_URL,
            model_tercihi=video_model,
            en_boy_orani="16:9",
        )
        console.print(f"🎬 Video platformu: [bold]Google Flow ({video_model_adi} | 16:9)[/bold]")

    otomatik_mod = (mode.strip().lower() == "auto")
    otomatik_coz_modu = "A"
    if otomatik_mod and etkilesimli and gerekli_resim:
        otomatik_coz_modu = otomatik_cozunurluk_ayari_sor(normal_coz, detay_coz)

    if otomatik_mod:
        console.print("[bold green]🤖 Otomatik mod aktif! Durdurmak icin Ctrl+C yapabilirsin.[/bold green]\n")

    # Gerekli suruculere baglan
    try:
        if img_driver is not None:
            console.print(f"[yellow]Acik Chrome'daki {img_platform_adi} sekmesine baglaniliyor...[/yellow]")
            img_driver.baglan()
            console.print(f"[bold green]✅ {img_platform_adi} sekmesine baglanildi![/bold green]")
        if video_driver is not None:
            console.print(f"[yellow]Acik Chrome'daki Google Flow ({video_model_adi}) sekmesine baglaniliyor...[/yellow]")
            video_driver.baglan()
            console.print("[bold green]✅ Google Flow sekmesine baglanildi![/bold green]")
    except Exception as e:
        console.print(f"[bold red]Baglanti Hatasi:[/bold red] {e}")
        if img_driver is not None:
            img_driver.kapat()
        if video_driver is not None:
            video_driver.kapat()
        sys.exit(1)

    indirilen_resim = 0
    indirilen_video = 0
    atlananlar: List[str] = []
    ardisik_hata = 0
    img_kota_doldu = False
    video_kota_doldu = False

    def _medya_uret_ve_kaydet(sahne: Dict[str, Any], prompt_metni: str, secili_coz: str) -> str:
        """
        Donus: "BASARILI" | "KOTA_DOLDU" | "HATA"
        """
        nonlocal indirilen_resim, indirilen_video
        media_type = sahne["mediaType"]
        hedef_klasor_yolu = project_dir / sahne["hedef_klasor"]
        hedef_klasor_yolu.mkdir(parents=True, exist_ok=True)
        hedef_taban = hedef_klasor_yolu / sahne["dosya_tabani"]

        if media_type == "ai_video":
            assert video_driver is not None
            seed_path = None
            if sahne.get("seedImagePath"):
                aday_seed = project_dir / str(sahne["seedImagePath"])
                if aday_seed.is_file():
                    seed_path = aday_seed
            try:
                video_driver.sayfayi_yenile_ve_hazirla(
                    en_boy_orani="16:9",
                    model_tercihi=video_model,
                    seed_image_path=seed_path,
                )
                console.print(
                    f"[yellow]🎬 Flow prompt gonderildi ({video_model_adi}), video bekleniyor...[/yellow]"
                )
                durum, mesaj = video_driver.prompt_gonder_ve_bekle(
                    prompt_metni,
                    zaman_asimi_sn=VIDEO_URETIM_ZAMAN_ASIMI_SN,
                )
            except Exception as e:
                durum, mesaj = "HATA", f"Video uretim hatasi: {e}"

            if durum == "KOTA_DOLDU":
                console.print(f"[bold red]🛑 {mesaj}[/bold red]")
                return "KOTA_DOLDU"
            if durum != "BASARILI":
                console.print(f"[bold red]⚠️ {mesaj}[/bold red]")
                return "HATA"

            try:
                kayit_yolu, yontem = video_driver.son_videoyu_kaydet(hedef_taban)
                goreli_yol = kayit_yolu.relative_to(project_dir).as_posix()
                sure_sn = video_driver.son_video_suresi or (sahne["durationSec"] if sahne["durationSec"] > 0 else None)
                timeline_sahne_guncelle(
                    timeline_yolu=timeline_yolu,
                    scene_id=sahne["id"],
                    goreli_yol=goreli_yol,
                    media_type="ai_video",
                    sure_sn=sure_sn,
                )
                indirilen_video += 1
                console.print(
                    f"[bold green]💾 Video kaydedildi & timeline.json guncellendi:[/bold green] "
                    f"{goreli_yol} [dim]({video_model_adi} | {yontem})[/dim]"
                )
                return "BASARILI"
            except Exception as e:
                console.print(f"[bold red]⚠️ Video indirme / timeline guncelleme hatasi:[/bold red] {e}")
                return "HATA"
        else:
            assert img_driver is not None
            try:
                img_driver.sayfayi_yenile_ve_hazirla(cozunurluk=secili_coz)
                console.print(f"[yellow]🎨 Prompt gonderildi ({secili_coz}), gorsel bekleniyor...[/yellow]")
                durum, mesaj = img_driver.prompt_gonder_ve_bekle(
                    prompt_metni,
                    zaman_asimi_sn=config.URETIM_ZAMAN_ASIMI_SN,
                )
            except Exception as e:
                durum, mesaj = "HATA", f"Gorsel uretim hatasi: {e}"

            if durum == "KOTA_DOLDU":
                console.print(f"[bold red]🛑 {mesaj}[/bold red]")
                return "KOTA_DOLDU"
            if durum != "BASARILI":
                console.print(f"[bold red]⚠️ {mesaj}[/bold red]")
                return "HATA"

            try:
                kayit_yolu, yontem = img_driver.son_gorseli_kaydet(hedef_taban)
                goreli_yol = kayit_yolu.relative_to(project_dir).as_posix()
                timeline_sahne_guncelle(
                    timeline_yolu=timeline_yolu,
                    scene_id=sahne["id"],
                    goreli_yol=goreli_yol,
                    media_type="ai_image",
                )
                indirilen_resim += 1
                console.print(
                    f"[bold green]💾 Gorsel kaydedildi & timeline.json guncellendi:[/bold green] "
                    f"{goreli_yol} [dim]({secili_coz} | {yontem})[/dim]"
                )
                return "BASARILI"
            except Exception as e:
                console.print(f"[bold red]⚠️ Gorsel indirme / timeline guncelleme hatasi:[/bold red] {e}")
                return "HATA"

    try:
        for sira_idx, sahne in enumerate(sahneler, start=1):
            # Resume: hedef klasorde gecerli (>10 KB) dosya varsa status='pending' olsa bile otomatik ready yap & atla
            diskteki_dosya = sahne_medyasi_hazir_mi(project_dir, sahne, hane=sahne["hane"])
            if diskteki_dosya is not None:
                if sahne["status"] != "ready":
                    goreli_yol = diskteki_dosya.relative_to(project_dir).as_posix()
                    sure_sn = (
                        sahne["durationSec"]
                        if sahne["mediaType"] == "ai_video" and float(sahne.get("durationSec") or 0) > 0
                        else None
                    )
                    timeline_sahne_guncelle(
                        timeline_yolu=timeline_yolu,
                        scene_id=sahne["id"],
                        goreli_yol=goreli_yol,
                        media_type=sahne["mediaType"],
                        sure_sn=sure_sn,
                    )
                    sahne["status"] = "ready"
                    sahne["hazir"] = True
                continue

            media_type = sahne["mediaType"]
            if media_type == "ai_image" and img_kota_doldu:
                atlananlar.append(sahne["id"])
                continue
            if media_type == "ai_video" and video_kota_doldu:
                atlananlar.append(sahne["id"])
                continue

            aktif_prompt = sahne["prompt"]
            yakalananlar = timeline_sahne_bilgisini_yazdir(
                sahne, sira_idx, len(sahneler), aktif_prompt, detay_coz=detay_coz, otomatik_mod=otomatik_mod
            )

            if sahne.get("mevcut_dosya"):
                console.print(
                    f"[yellow]⚠️ Not: Klasorde eslesen dosya var (status='{sahne['status']}'): "
                    f"{sahne['mevcut_dosya'].name}[/yellow]"
                )

            # ==================== OTOMATIK MOD ====================
            if otomatik_mod:
                secili_coz = (
                    "16:9"
                    if media_type == "ai_video"
                    else otomatik_cozunurluk_hesapla(otomatik_coz_modu, yakalananlar, normal_coz, detay_coz)
                )
                sonuc = _medya_uret_ve_kaydet(sahne, aktif_prompt, secili_coz)

                if sonuc == "KOTA_DOLDU":
                    bip_cal(uyari=True)
                    atlananlar.append(sahne["id"])
                    if media_type == "ai_image":
                        img_kota_doldu = True
                    else:
                        video_kota_doldu = True

                    diger_bekleyen_var = any(
                        not s["hazir"]
                        and (
                            (s["mediaType"] == "ai_image" and not img_kota_doldu)
                            or (s["mediaType"] == "ai_video" and not video_kota_doldu)
                        )
                        for s in sahneler[sira_idx:]
                    )
                    if not diger_bekleyen_var:
                        console.print(
                            Panel(
                                f"Kota / kredi doldugu icin bot [bold]{sahne['id']}[/bold] sahnesinde guvenle durduruldu.\n"
                                "Diger platformla veya daha sonra kaldigin yerden devam edebilirsin!",
                                title="[bold red]🛑 KOTA DOLDU - BOT DURDURULDU[/bold red]",
                                border_style="red",
                            )
                        )
                        break
                    console.print("[yellow]⚠️ Bu medya tipinde kota doldu, diger medya tipindeki sahnelere geciliyor...[/yellow]")
                    continue

                if sonuc == "BASARILI":
                    ardisik_hata = 0
                else:
                    ardisik_hata += 1
                    atlananlar.append(sahne["id"])
                    console.print(f"[dim](Ardisik hata: {ardisik_hata}/{MAKS_ARDISIK_HATA})[/dim]")
                    if ardisik_hata >= MAKS_ARDISIK_HATA:
                        bip_cal(uyari=True)
                        console.print(
                            Panel(
                                f"Ust uste [bold]{ardisik_hata}[/bold] sahne basarisiz oldu.\n"
                                "Bot kendini guvenle durdurdu!",
                                title="[bold red]🛑 ARDISIK HATA - BOT DURDURULDU[/bold red]",
                                border_style="red",
                            )
                        )
                        break

                console.print(f"[dim]⏳ Siradaki sahne icin {OTOMATIK_BEKLEME_SN} sn bekleniyor...[/dim]")
                time.sleep(OTOMATIK_BEKLEME_SN)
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
                    secili_coz = (
                        "16:9"
                        if media_type == "ai_video"
                        else otomatik_cozunurluk_hesapla(otomatik_coz_modu, yakalananlar, normal_coz, detay_coz)
                    )
                    console.print("[bold green]🤖 Otomatik moda gecildi! Bu sahne dahil otomatik devam edilecek.[/bold green]")
                    break
                elif secim == "D":
                    console.print("[cyan]Yeni promptu yapistir (iptal icin bos birak):[/cyan]")
                    yeni = input("> ").strip()
                    if yeni:
                        aktif_prompt = yeni
                        yakalananlar = timeline_sahne_bilgisini_yazdir(
                            sahne, sira_idx, len(sahneler), aktif_prompt, detay_coz=detay_coz
                        )
                elif secim == "A":
                    secili_coz = None
                    break
                elif secim == "Q":
                    console.print("[bold yellow]Bot durduruldu. Kaldigin yerden devam edebilirsin![/bold yellow]")
                    return
                else:
                    console.print("[red]Gecersiz secim.[/red]")

            if secili_coz is None:
                console.print(f"[dim]Sahne {sahne['id']} atlandi.[/dim]")
                atlananlar.append(sahne["id"])
                continue

            if otomatik_mod:
                sonuc = _medya_uret_ve_kaydet(sahne, aktif_prompt, secili_coz)
                if sonuc == "KOTA_DOLDU":
                    bip_cal(uyari=True)
                    break
                if sonuc == "BASARILI":
                    ardisik_hata = 0
                    time.sleep(OTOMATIK_BEKLEME_SN)
                else:
                    ardisik_hata += 1
                    atlananlar.append(sahne["id"])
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
                    try:
                        video_driver.sayfayi_yenile_ve_hazirla(
                            en_boy_orani="16:9",
                            model_tercihi=video_model,
                            seed_image_path=seed_path,
                        )
                        console.print(f"[yellow]🎬 Flow prompt gonderildi ({video_model_adi}), video bekleniyor...[/yellow]")
                        durum, mesaj = video_driver.prompt_gonder_ve_bekle(
                            aktif_prompt,
                            zaman_asimi_sn=VIDEO_URETIM_ZAMAN_ASIMI_SN,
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
                    return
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
                            kayit_yolu, yontem = video_driver.son_videoyu_kaydet(hedef_taban)
                            sure_sn = video_driver.son_video_suresi or (
                                sahne["durationSec"] if sahne["durationSec"] > 0 else None
                            )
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
                            timeline_sahne_guncelle(
                                timeline_yolu=timeline_yolu,
                                scene_id=sahne["id"],
                                goreli_yol=goreli_yol,
                                media_type="ai_image",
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
                elif karar == "2" and media_type == "ai_image":
                    secili_coz = detay_coz
                elif karar == "D":
                    console.print("[cyan]Yeni promptu yapistir:[/cyan]")
                    yeni = input("> ").strip()
                    if yeni:
                        aktif_prompt = yeni
                        yakalananlar = timeline_sahne_bilgisini_yazdir(
                            sahne, sira_idx, len(sahneler), aktif_prompt, detay_coz=detay_coz
                        )
                elif karar == "A":
                    console.print(f"[dim]Sahne {sahne['id']} indirilmeden atlandi.[/dim]")
                    atlananlar.append(sahne["id"])
                    break
                elif karar == "Q":
                    console.print("[bold yellow]Bot durduruldu. Kaldigin yerden devam edebilirsin![/bold yellow]")
                    return
                else:
                    console.print("[red]Gecersiz secim.[/red]")
        else:
            bip_cal()
            console.print("\n[bold green]🎉 Secilen gorevdeki tum sahneler tamamlandi![/bold green]")

    except KeyboardInterrupt:
        console.print("\n[bold yellow]⏹️ Ctrl+C ile durduruldu. Kaldigin yerden devam edebilirsin![/bold yellow]")
    finally:
        console.print(
            Panel(
                f"📁 Proje: [bold]{project_dir.name}[/bold]\n"
                f"🖼️ Indirilen YZ gorsel: [bold green]{indirilen_resim}[/bold green]\n"
                f"🎬 Indirilen YZ video: [bold green]{indirilen_video}[/bold green]\n"
                f"⏭️ Atlanan / tekrar bakilacak sahneler: [bold yellow]{atlananlar if atlananlar else 'Yok'}[/bold yellow]",
                title="[bold cyan]Oturum Ozeti (timeline.json v2)[/bold cyan]",
                border_style="cyan",
            )
        )
        if img_driver is not None:
            img_driver.kapat()
        if video_driver is not None:
            video_driver.kapat()


def argumanlari_coz(argv: Optional[List[str]] = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(
        prog="bot.py",
        description="BelgeselStudyosu AIStudioBot v2 — AI Studio, Gemini Web & Google Flow Gorsel/Video Uretim Botu",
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
        help="Google Flow YZ video modeli: omni (Omni Flash 1.2) veya veo (Veo 3.1 Lite).",
    )
    ap.add_argument(
        "--mode",
        choices=["auto", "manual"],
        default="manual",
        help="Calisma modu: auto (tam otomatik) veya manual (sahne basi onay).",
    )
    return ap.parse_args(argv)


def main(argv: Optional[List[str]] = None):
    args = argumanlari_coz(argv)

    console.print("[bold cyan]=== BelgeselStudyosu AIStudioBot v2 (AI Studio, Gemini Web & Google Flow) ===[/bold cyan]\n")

    # CLI'dan --timeline verildiyse dogrudan timeline v2 modunda calis
    if args.timeline:
        _timeline_v2_akisi(
            timeline_yolu=Path(args.timeline),
            gorev=args.task,
            image_platform=args.image_platform,
            video_model=args.video_model,
            mode=args.mode,
            etkilesimli=(args.mode == "manual"),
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
                "[bold]YZ Resim platformu[/bold] ([cyan]1[/cyan]=AI Studio [1K/2K], [magenta]2[/magenta]=Gemini Web [2K/4K])",
                default="1",
            ).strip()
            image_platform = "gemini" if p_sec == "2" else "aistudio"

        video_model = "omni"
        if gorev in ("all", "videos"):
            v_sec = Prompt.ask(
                "[bold]Google Flow Video modeli[/bold] ([cyan]1[/cyan]=Omni Flash 1.2, [magenta]2[/magenta]=Veo 3.1 Lite)",
                default="1",
            ).strip()
            video_model = "veo" if v_sec == "2" else "omni"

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
