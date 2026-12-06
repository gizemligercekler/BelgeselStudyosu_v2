import base64
import re
import time
from pathlib import Path
from typing import Dict, Optional, Set, Tuple

from playwright.sync_api import Browser, Page, Playwright, sync_playwright


class GoogleFlowDriver:
    """
    Google Labs Flow (labs.google/fx/tools/flow) uzerinden YZ video (Omni Flash 1.2 / Veo 3.1 Lite)
    uretmek icin Playwright CDP surucusu.
    AIStudioDriver ve GeminiDriver ile ayni ortak arayuzu uygular.
    """

    FLOW_URL = "https://labs.google/fx/tools/flow"
    TAM_EKRAN_VIDEO_EKI = "full-frame 16:9 cinematic motion"
    MIN_URETIM_SN = 12.0

    MODEL_DESENLERI = {
        "omni": re.compile(r"Omni\s*Flash|Omni\s*1\.2|\bOmni\b", re.I),
        "veo": re.compile(r"Veo\s*3\.1|Veo.*Lite|\bVeo\b", re.I),
    }

    KOTA_IFADELERI = [
        "insufficient credits",
        "out of credits",
        "not enough credits",
        "no credits",
        "0 credits",
        "credit limit",
        "daily limit",
        "usage limit",
        "quota",
        "rate limit",
        "resource exhausted",
        "resource_exhausted",
        "too many requests",
        "429",
        "generation limit",
        "limit reached",
        "reached your limit",
        "reached the limit",
        "try again tomorrow",
        "try again later",
        "kredi yetersiz",
        "limitine ulaştınız",
        "sınırına ulaştınız",
    ]

    def __init__(
        self,
        debug_url: str = "http://127.0.0.1:9222",
        model_tercihi: str = "omni",
        en_boy_orani: str = "16:9",
    ):
        self.debug_url = debug_url
        self.model_tercihi = (model_tercihi or "omni").strip().lower()
        self.en_boy_orani = (en_boy_orani or "16:9").strip()
        self.pw: Optional[Playwright] = None
        self.browser: Optional[Browser] = None
        self.page: Optional[Page] = None
        self._son_proje_url: Optional[str] = None
        self._gorulen_tum_video_urlleri: Set[str] = set()
        self._gorulen_tum_gorsel_urlleri: Set[str] = set()
        self._son_bulunan_video_url: Optional[str] = None
        self._son_video_src: Optional[str] = None
        self._hazir_indirilen_dosya: Optional[Path] = None
        self._detay_modali_acik: bool = False
        self.son_video_suresi: Optional[float] = None

    def _uyar(self, mesaj: str) -> None:
        print(f"[GoogleFlowDriver UYARI] {mesaj}", flush=True)

    def baglan(self) -> None:
        if self.pw is not None:
            self.kapat()
        self.pw = sync_playwright().start()
        try:
            try:
                self.browser = self.pw.chromium.connect_over_cdp(self.debug_url)
            except Exception as e:
                raise RuntimeError(
                    "Acik Chrome'a baglanilamadi! Once 'chrome_baslat.bat' dosyasini calistirdigindan emin ol."
                ) from e

            # Acik sekmelerde labs.google / flow ara (acik proje sekmesi varsa oncelik ver)
            self.page = None
            yedek_flow_sayfa = None
            for context in self.browser.contexts:
                for p in context.pages:
                    url_kucuk = (p.url or "").lower()
                    if "labs.google" in url_kucuk or "/fx/tools/flow" in url_kucuk or "flow.google" in url_kucuk:
                        if "/project/" in url_kucuk or "/projects/" in url_kucuk:
                            self.page = p
                            break
                        if yedek_flow_sayfa is None:
                            yedek_flow_sayfa = p
                if self.page:
                    break
            if self.page is None:
                self.page = yedek_flow_sayfa

            # Acik Flow sekmesi yoksa mevcut oturumlu Chrome'da otomatik yeni sekme ac
            if not self.page:
                if not self.browser.contexts:
                    raise RuntimeError("Acik Chrome profili bulunamadi!")
                self.page = self.browser.contexts[0].new_page()
                self.page.goto(self.FLOW_URL, wait_until="domcontentloaded", timeout=35000)

            self.page.set_default_timeout(20000)
            self.page.set_default_navigation_timeout(30000)
            self.page.bring_to_front()
            self._proje_url_guncelle()
        except Exception:
            self.kapat()
            raise

    @staticmethod
    def _durum(mesaj: str) -> None:
        print(mesaj, flush=True)

    def _proje_url_guncelle(self) -> None:
        if self.page is None:
            return
        try:
            mevcut_url = str(self.page.url or "").strip()
            kucuk = mevcut_url.lower()
            if ("labs.google" in kucuk or "flow.google" in kucuk) and (
                "/project/" in kucuk or "/projects/" in kucuk
            ):
                self._son_proje_url = mevcut_url
        except Exception:
            pass

    def _sayfa_tanisi_yazdir(self, baglam: str = "Tani") -> str:
        """
        Flow calisma alani / prompt kutusu bulunamadiginda mevcut URL, sayfa basligi
        ve gorunur ilk buton/metinleri tek satir tani logu olarak yazdirir.
        """
        assert self.page is not None
        url = ""
        title = ""
        ogeler = []
        try:
            url = str(self.page.url or "")
        except Exception:
            pass
        try:
            title = str(self.page.title() or "").strip()
        except Exception:
            pass
        try:
            ogeler = self.page.evaluate(
                """() => {
                    const out = [];
                    const seen = new Set();
                    const nodes = document.querySelectorAll('button, a, [role="button"], h1, h2');
                    for (const el of nodes) {
                        if (out.length >= 8) break;
                        const r = el.getBoundingClientRect();
                        if (r.width <= 0 || r.height <= 0) continue;
                        const st = window.getComputedStyle(el);
                        if (st.visibility === 'hidden' || st.display === 'none') continue;
                        const txt = (el.innerText || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
                        if (!txt || txt.length > 50 || seen.has(txt)) continue;
                        seen.add(txt);
                        out.push(txt);
                    }
                    return out;
                }"""
            ) or []
        except Exception:
            ogeler = []
        ozet = ", ".join(str(x) for x in ogeler[:8]) if ogeler else "yok"
        satir = f"[GoogleFlowDriver TANI] {baglam} | url={url} | title=\"{title}\" | gorunur=[{ozet}]"
        print(satir, flush=True)
        return satir

    def _prompt_kutusu_bekle(self, timeout_sn: float) -> bool:
        assert self.page is not None
        if self._prompt_kutusunu_bul() is not None:
            return True
        ms = int(max(1.0, timeout_sn) * 1000)
        try:
            self.page.locator(
                'div.ProseMirror[contenteditable="true"], textarea, [contenteditable="true"], [role="textbox"]'
            ).first.wait_for(state="visible", timeout=ms)
            return self._prompt_kutusunu_bul() is not None
        except Exception:
            return self._prompt_kutusunu_bul() is not None

    def _yeni_proje_butonu_gorunur_mu(self) -> bool:
        assert self.page is not None
        try:
            loc = self.page.locator("button, a, [role='button']").filter(
                has_text=re.compile(r"(?:\+\s*)?New\s+project|Yeni\s+proje", re.I)
            )
            for i in range(min(loc.count(), 4)):
                if loc.nth(i).is_visible():
                    return True
        except Exception:
            pass
        return False

    def _flow_calisma_alanina_gir(self, toplam_sure_sn: float = 30.0) -> bool:
        """
        Sayfa Flow ana sayfasinda / proje galerisindeyse otomatik olarak
        '+ New project' / 'New project' / 'Yeni proje' / 'Create with Flow'
        (veya mevcut son proje kartina) tiklayarak gercek Flow calisma alanina girer.
        """
        assert self.page is not None
        baslangic = time.monotonic()

        # 1) Prompt kutusu zaten gorunuyorsa hemen don; proje sayfasindaysa yuklenmesini bekle
        if self._prompt_kutusunu_bul() is not None:
            self._proje_url_guncelle()
            return True

        ilk_url = (self.page.url or "").lower()
        proje_url_mi = "/project/" in ilk_url or "/projects/" in ilk_url
        ilk_bekleme = min(10.0 if proje_url_mi else 3.5, toplam_sure_sn)
        ilk_bitis = time.monotonic() + ilk_bekleme
        while time.monotonic() < ilk_bitis:
            if self._prompt_kutusunu_bul() is not None:
                self._proje_url_guncelle()
                return True
            if not proje_url_mi and self._yeni_proje_butonu_gorunur_mu():
                break
            time.sleep(0.4)

        # 2) En fazla 2 gecis adimi (orn. "Create with Flow" -> galeri -> "+ New project" -> proje)
        for adim in range(2):
            kalan = toplam_sure_sn - (time.monotonic() - baslangic)
            if kalan <= 1.5:
                break

            self._overlay_kapat()
            tiklandi = False
            tiklanan_metin_kucuk = ""

            # Oncelik 1: "+ New project" / "New project" / "Yeni proje" / "Create with Flow" butonlari
            giris_secicileri = [
                (
                    "New project / Create with Flow butonu",
                    self.page.locator("button, a, [role='button']").filter(
                        has_text=re.compile(
                            r"(?:\+\s*)?New\s+project|Yeni\s+proje|Create\s+with\s+Flow|Start\s+creating|Try\s+Flow",
                            re.I,
                        )
                    ),
                ),
                (
                    "New project aria-label",
                    self.page.locator(
                        'button[aria-label*="New project" i], '
                        'button[aria-label*="Yeni proje" i], '
                        'a[aria-label*="New project" i], '
                        'button[aria-label*="Create with Flow" i]'
                    ),
                ),
                (
                    "Mevcut proje bağlantısı",
                    self.page.locator('a[href*="/fx/tools/flow/project/"], a[href*="/flow/project/"]'),
                ),
            ]

            for etiket, loc in giris_secicileri:
                try:
                    sayi = min(loc.count(), 6)
                except Exception:
                    continue
                for i in range(sayi):
                    hedef = loc.nth(i)
                    try:
                        if not hedef.is_visible():
                            continue
                        hedef_metin = (hedef.inner_text(timeout=3000) or "").replace("\n", " ").strip()[:40]
                        self._durum(
                            f"🚀 Flow çalışma alanına giriliyor: '{hedef_metin or etiket}' tıklanıyor..."
                        )
                        hedef.scroll_into_view_if_needed(timeout=4000)
                        hedef.click(timeout=10000)
                        tiklandi = True
                        tiklanan_metin_kucuk = hedef_metin.lower()
                        break
                    except Exception:
                        continue
                if tiklandi:
                    break

            if not tiklandi:
                # Yedek: galerideki mevcut ilk proje kartina tiklamayi dene (sadece /flow galerisindeysek)
                mevcut_url_k = (self.page.url or "").lower()
                if "/fx/tools/flow" in mevcut_url_k and "/project/" not in mevcut_url_k:
                    kart_adaylari = self.page.locator(
                        '[class*="project" i][role="button"], '
                        '[data-test-id*="project" i], '
                        'mat-card, [class*="project-card" i]'
                    )
                    try:
                        for i in range(min(kart_adaylari.count(), 4)):
                            kart = kart_adaylari.nth(i)
                            if kart.is_visible():
                                self._durum("🚀 Flow galerisindeki mevcut proje kartı açılıyor...")
                                kart.click(timeout=10000)
                                tiklandi = True
                                break
                    except Exception:
                        pass

            kalan = toplam_sure_sn - (time.monotonic() - baslangic)
            bekleme_sn = min(14.0 if tiklandi else 5.0, max(1.5, kalan))
            bekleme_bitis = time.monotonic() + bekleme_sn
            while time.monotonic() < bekleme_bitis:
                if self._prompt_kutusunu_bul() is not None:
                    self._proje_url_guncelle()
                    return True
                # 1. adimda "Create with Flow" tiklandiysa ve galeri ("+ New project") hemen acildiysa
                # 14 sn beklemek yerine hemen 2. adima gecip "+ New project" tikla!
                if (
                    adim == 0
                    and tiklandi
                    and "new project" not in tiklanan_metin_kucuk
                    and "yeni proje" not in tiklanan_metin_kucuk
                    and self._yeni_proje_butonu_gorunur_mu()
                ):
                    break
                time.sleep(0.5)

        self._proje_url_guncelle()
        return self._prompt_kutusunu_bul() is not None

    def sayfayi_zorla_yenile(self) -> None:
        assert self.page is not None
        self._proje_url_guncelle()
        self._durum("🔄 Google Flow sayfası zorla yenileniyor (kurtarma)...")
        hedef_url = self._son_proje_url or self.FLOW_URL
        try:
            url_kucuk = (self.page.url or "").lower()
            if "/project/" in url_kucuk or "/projects/" in url_kucuk:
                self.page.reload(wait_until="domcontentloaded", timeout=30000)
            elif self._son_proje_url:
                self.page.goto(self._son_proje_url, wait_until="domcontentloaded", timeout=30000)
            elif "labs.google" in url_kucuk or "flow" in url_kucuk:
                self.page.reload(wait_until="domcontentloaded", timeout=30000)
            else:
                self.page.goto(hedef_url, wait_until="domcontentloaded", timeout=30000)
        except Exception:
            self.page.goto(hedef_url, wait_until="domcontentloaded", timeout=30000)
        time.sleep(2.0)
        self._overlay_kapat()
        if self._prompt_kutusunu_bul() is None:
            self._flow_calisma_alanina_gir(toplam_sure_sn=22.0)

    def kapat(self) -> None:
        pw = self.pw
        self.pw = None
        self.browser = None
        self.page = None
        if pw is not None:
            try:
                pw.stop()
            except Exception:
                pass

    def _promptu_hazirla(self, prompt: str) -> str:
        """
        Letterbox / siyah serit / yanlis en-boy orani ifadelerini temizler
        ve tam kare 16:9 sinematik hareket garantisi ekler.
        """
        temiz = str(prompt or "").strip()

        kaldirilacaklar = [
            r"\bletterbox(?:ed|ing)?\b",
            r"\bblack\s+bars?\b",
            r"\bpillarbox(?:ed|ing)?\b",
            r"\bcinemascope\b",
            r"\banamorphic\s+bars?\b",
            r"\b(?:2\.39|2\.35|2\.40|21)\s*:\s*(?:1|9)\b",
            r"\b(?:9\s*:\s*16|4\s*:\s*3|3\s*:\s*4|1\s*:\s*1|4\s*:\s*5)\b",
            r"\bvertical\s+video\b",
            r"\bportrait\s+orientation\b",
            r"\bsplit\s*screen\b",
            r"\b(?:512|1k|2k|4k|8k)\s*resolution\b",
        ]
        for desen in kaldirilacaklar:
            temiz = re.sub(desen, "", temiz, flags=re.IGNORECASE)

        temiz = re.sub(r"\s*,\s*(?:,\s*)+", ", ", temiz)
        temiz = re.sub(r"\s{2,}", " ", temiz)
        temiz = temiz.strip(" ,.;")

        alt = temiz.lower()
        if "full-frame" not in alt or "16:9" not in alt:
            if temiz:
                temiz = f"{temiz}, {self.TAM_EKRAN_VIDEO_EKI}"
            else:
                temiz = self.TAM_EKRAN_VIDEO_EKI

        return temiz

    def _overlay_acik_mi(self) -> bool:
        assert self.page is not None
        try:
            backdrop = self.page.locator(".cdk-overlay-backdrop-showing, .settings-menu-backdrop")
            sayi = backdrop.count()
            for i in range(min(sayi, 6)):
                if backdrop.nth(i).is_visible():
                    return True
        except Exception:
            pass
        return False

    def _overlay_kapat(self) -> None:
        """
        Acik kalmis Angular Material settings menusu / cdk-overlay-backdrop katmanini
        kesin olarak kapatir (en fazla 3x Escape, gerekirse backdrop sol ust kosesine force click).
        """
        assert self.page is not None
        if not self._overlay_acik_mi():
            return

        for _ in range(3):
            try:
                self.page.keyboard.press("Escape")
            except Exception:
                pass
            time.sleep(0.25)
            if not self._overlay_acik_mi():
                return

        try:
            backdrop = self.page.locator(".cdk-overlay-backdrop-showing, .settings-menu-backdrop")
            if backdrop.count() > 0:
                backdrop.last.click(position={"x": 5, "y": 5}, force=True)
                time.sleep(0.25)
        except Exception:
            pass

    def _mevcut_ayar_butonu_eslesiyor_mu(
        self,
        hedef_desen: re.Pattern,
        cakisan_desen: Optional[re.Pattern] = None,
    ) -> bool:
        """
        Ekrandaki mevcut ayar chip/buton metninde hedef model veya en-boy orani
        zaten aktif olarak gorunuyorsa True doner (menuyu bosuna acmamak icin).
        """
        assert self.page is not None
        try:
            adaylar = self.page.locator(
                "button, [role='combobox'], mat-select, [role='radio'], [role='tab']"
            ).filter(has_text=hedef_desen)
            sayi = min(adaylar.count(), 8)
            for i in range(sayi):
                el = adaylar.nth(i)
                if not el.is_visible():
                    continue
                aria_pressed = (el.get_attribute("aria-pressed") or "").lower()
                aria_checked = (el.get_attribute("aria-checked") or "").lower()
                aria_selected = (el.get_attribute("aria-selected") or "").lower()
                if aria_pressed == "true" or aria_checked == "true" or aria_selected == "true":
                    return True

                aria_haspopup = (el.get_attribute("aria-haspopup") or "").lower()
                role = (el.get_attribute("role") or "").lower()
                metin = (el.inner_text() or "").strip()
                if cakisan_desen and cakisan_desen.search(metin):
                    continue
                if aria_haspopup or role == "combobox":
                    return True
                # Flow ayar ozet chip'i (orn. "16:9", "Landscape", "Veo 3.1 Lite", "Omni Flash 1.2")
                if cakisan_desen is not None:
                    # Ayni anda cakisan diger secenek de acik bir toggle butonu olarak gorunmuyorsa bu tekil aktif chip'tir
                    cakisan_loc = self.page.locator("button, [role='radio'], [role='tab']").filter(
                        has_text=cakisan_desen
                    )
                    cakisan_gorunur = False
                    for j in range(min(cakisan_loc.count(), 4)):
                        if cakisan_loc.nth(j).is_visible():
                            cakisan_gorunur = True
                            break
                    if not cakisan_gorunur:
                        return True
        except Exception:
            pass
        return False

    def _ayar_popover_acik_mi(self) -> bool:
        """Flow alt cubuk ayar popover'inin (Image/Video sekmeleri veya x1/x2 adet butonlari) acik olup olmadigini doner."""
        assert self.page is not None
        try:
            video_tab = self.page.locator("button, [role='tab'], [role='radio']").filter(
                has_text=re.compile(r"^\s*(?:videocam\s*)?Video\s*$", re.I)
            )
            image_tab = self.page.locator("button, [role='tab'], [role='radio']").filter(
                has_text=re.compile(r"^\s*(?:image\s*)?Image\s*$", re.I)
            )
            if (
                video_tab.count() > 0
                and image_tab.count() > 0
                and video_tab.first.is_visible()
                and image_tab.first.is_visible()
            ):
                return True
        except Exception:
            pass
        try:
            x1_btn = self.page.locator("button, [role='radio'], [role='tab'], [role='option']").filter(
                has_text=re.compile(r"^\s*x1\s*$", re.I)
            )
            x2_btn = self.page.locator("button, [role='radio'], [role='tab'], [role='option']").filter(
                has_text=re.compile(r"^\s*x2\s*$", re.I)
            )
            if (
                x1_btn.count() > 0
                and x2_btn.count() > 0
                and x1_btn.first.is_visible()
                and x2_btn.first.is_visible()
            ):
                return True
        except Exception:
            pass
        return False

    @staticmethod
    def _oge_aktif_mi(loc) -> bool:
        try:
            for attr in ("aria-selected", "aria-pressed", "aria-checked"):
                if (loc.get_attribute(attr) or "").strip().lower() == "true":
                    return True
            data_state = (loc.get_attribute("data-state") or "").strip().lower()
            if data_state in ("active", "on", "checked", "selected"):
                return True
            cls = (loc.get_attribute("class") or "").lower()
            if any(k in cls for k in ("active", "selected", "mat-button-toggle-checked", "mdc-tab--active")):
                return True
        except Exception:
            pass
        return False

    def _ayar_popover_ac(self) -> bool:
        """
        Alt prompt cubugundaki ayar hapini (orn. 'Image · Nano Banana 2.1 · x2' veya
        'Video · 16:9 · Omni Flash 1.2 · x1' / Settings) bulup tiklayarak popover'i acar.
        """
        assert self.page is not None
        if self._ayar_popover_acik_mi():
            return True

        # 1. Oncelik: Alt prompt cubugundaki ozet hap (sayfanin alt yarisinda, model/adet/oran iceren buton)
        try:
            alt_aday_indeksler = self.page.evaluate(
                r"""() => {
                    const btns = Array.from(document.querySelectorAll('button, [role="combobox"]'));
                    const vh = window.innerHeight || 900;
                    const scored = [];
                    const pillRe = /(nano\s*banana|veo|omni|\bx[1-4]\b|16:9|9:16|landscape|portrait|settings|tune|\bimage\b|\bvideo\b)/i;
                    const badRe = /(arrow_forward|new\s*project|yeni\s*proje|sign\s*in|create\s*with\s*flow|download|delete|trash|share|feedback)/i;
                    btns.forEach((el, idx) => {
                        const r = el.getBoundingClientRect();
                        if (r.width <= 0 || r.height <= 0) return;
                        const st = window.getComputedStyle(el);
                        if (st.visibility === 'hidden' || st.display === 'none') return;
                        const txt = (el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
                        if (!txt || txt.length > 90 || badRe.test(txt)) return;
                        if (!pillRe.test(txt)) return;
                        let score = 0;
                        if (r.top >= vh * 0.45) score += 5;
                        if (/\bx[1-4]\b/i.test(txt)) score += 6;
                        if (/(nano\s*banana|veo|omni)/i.test(txt)) score += 6;
                        if (/(16:9|9:16|landscape|portrait)/i.test(txt)) score += 4;
                        if (el.getAttribute('aria-haspopup')) score += 4;
                        if (/\b(image|video)\b/i.test(txt)) score += 3;
                        scored.push({ idx, score, txt });
                    });
                    scored.sort((a, b) => b.score - a.score);
                    return scored.slice(0, 8);
                }"""
            ) or []
        except Exception:
            alt_aday_indeksler = []

        tum_butonlar = self.page.locator("button, [role='combobox']")
        for aday in alt_aday_indeksler:
            try:
                idx = int(aday["idx"])
                btn = tum_butonlar.nth(idx)
                if not btn.is_visible():
                    continue
                btn.click(timeout=6000)
                time.sleep(0.45)
                if self._ayar_popover_acik_mi():
                    return True
            except Exception:
                continue

        # 2. Yedek: Settings / tune ikon butonu
        yedek_seciciler = [
            self.page.locator('button[aria-label*="Settings" i], button[aria-label*="Model" i]'),
            self.page.locator('button:has(mat-icon:has-text("tune")), button:has-text("tune")'),
            self.page.locator('button[aria-haspopup="dialog"], button[aria-haspopup="menu"]'),
        ]
        for loc in yedek_seciciler:
            try:
                for i in range(min(loc.count(), 4)):
                    btn = loc.nth(i)
                    if not btn.is_visible():
                        continue
                    btn.click(timeout=6000)
                    time.sleep(0.45)
                    if self._ayar_popover_acik_mi():
                        return True
            except Exception:
                continue

        return self._ayar_popover_acik_mi()

    def _popover_video_sekmesi_sec(self) -> bool:
        """Popover icinde mutlaka 'Video' sekmesine gecerek Image/Nano Banana modunu kapatir."""
        assert self.page is not None
        adaylar = [
            self.page.locator("button, [role='tab'], [role='radio']").filter(
                has_text=re.compile(r"^\s*(?:videocam\s*)?Video\s*$", re.I)
            ),
            self.page.locator("button, [role='tab'], [role='radio']").filter(
                has_text=re.compile(r"\bVideo\b", re.I)
            ),
        ]
        for loc in adaylar:
            try:
                sayi = min(loc.count(), 8)
            except Exception:
                continue
            for i in range(sayi):
                btn = loc.nth(i)
                try:
                    if not btn.is_visible():
                        continue
                    metin = (btn.inner_text(timeout=3000) or "").replace("\n", " ").strip()
                    if len(metin) > 28 or re.search(r"Image|Frames|Ingredients|Text\s*to", metin, re.I):
                        continue
                    # Image modu / Nano Banana acik kalmis olabilecegi icin Video sekmesini kesin tikla
                    nano_gorunur = False
                    try:
                        nano_loc = self.page.locator("button, [role='combobox'], mat-select").filter(
                            has_text=re.compile(r"Nano\s*Banana", re.I)
                        )
                        nano_gorunur = nano_loc.count() > 0 and nano_loc.first.is_visible()
                    except Exception:
                        pass
                    if not self._oge_aktif_mi(btn) or nano_gorunur:
                        btn.click(timeout=6000)
                        time.sleep(0.5)
                    self._durum("✅ Flow modu doğrulandı: Video")
                    return True
                except Exception:
                    continue
        self._uyar("Flow popover içinde 'Video' sekmesi bulunamadı.")
        return False

    def _popover_oran_sec(self, hedef: str = "16:9") -> bool:
        """Acik popover icinde 16:9 / Landscape oranini garantiler."""
        assert self.page is not None
        oran_deseni = re.compile(rf"(?<!\d){re.escape(hedef)}(?!\d)|Landscape", re.I)

        # 1. Dogrudan gorunur radio / toggle / tab (ornek: 16:9 | 9:16 butonlari)
        dogrudan = self.page.locator("button, [role='radio'], [role='tab']").filter(has_text=oran_deseni)
        try:
            for i in range(min(dogrudan.count(), 8)):
                btn = dogrudan.nth(i)
                if not btn.is_visible():
                    continue
                metin = (btn.inner_text(timeout=3000) or "").replace("\n", " ").strip()
                # Alt ozet hapi degil, tekil oran secenegi olsun (uzun model/x1 ozeti olmasin)
                if len(metin) > 30 or re.search(r"Omni|Veo|Nano\s*Banana|\bx[1-4]\b", metin, re.I):
                    continue
                aria_haspopup = (btn.get_attribute("aria-haspopup") or "").lower()
                role = (btn.get_attribute("role") or "").lower()
                if aria_haspopup or role == "combobox":
                    # Zaten hedef oran secili olan dropdown
                    self._durum(f"✅ Flow oranı doğrulandı: {hedef}")
                    return True
                if not self._oge_aktif_mi(btn):
                    btn.click(timeout=6000)
                    time.sleep(0.35)
                self._durum(f"✅ Flow oranı doğrulandı: {hedef}")
                return True
        except Exception:
            pass

        # 2. Dropdown / combobox uzerinden 16:9 sec
        menu_adaylari = [
            self.page.locator("[role='combobox'], mat-select, select, button[aria-haspopup]").filter(
                has_text=re.compile(r"16:9|9:16|1:1|4:3|3:4|Landscape|Portrait|Aspect", re.I)
            ),
            self.page.locator("button").filter(
                has_text=re.compile(r"^\s*(?:crop_16_9|crop_portrait|crop_landscape)?\s*(?:16:9|9:16|1:1|Landscape|Portrait)\s*$", re.I)
            ),
        ]
        for loc in menu_adaylari:
            try:
                sayi = min(loc.count(), 6)
            except Exception:
                continue
            for i in range(sayi):
                btn = loc.nth(i)
                try:
                    if not btn.is_visible():
                        continue
                    mevcut = (btn.inner_text(timeout=3000) or "").replace("\n", " ").strip()
                    if re.search(r"Omni|Veo|Nano\s*Banana|\bx[1-4]\b", mevcut, re.I):
                        continue
                    if oran_deseni.search(mevcut):
                        self._durum(f"✅ Flow oranı doğrulandı: {hedef}")
                        return True
                    btn.click(timeout=6000)
                    time.sleep(0.4)
                    secenek = self.page.locator(
                        "[role='option'], [role='menuitem'], [role='menuitemradio'], mat-option, button, li"
                    ).filter(has_text=oran_deseni)
                    for j in range(min(secenek.count(), 6)):
                        opt = secenek.nth(j)
                        if opt.is_visible():
                            opt.click(timeout=6000)
                            time.sleep(0.35)
                            self._durum(f"✅ Flow oranı seçildi: {hedef}")
                            return True
                except Exception:
                    continue

        self._uyar(f"Flow popover içinde '{hedef}' oran seçici bulunamadı; mevcut seçimle devam ediliyor.")
        return False

    def _popover_model_sec(self, model_tercihi: str) -> bool:
        """Acik popover icinde Video sekmesi altindaki model dropdown'undan hedef video modelini secer."""
        assert self.page is not None
        anahtar = (model_tercihi or "omni").strip().lower()
        desen = self.MODEL_DESENLERI.get(anahtar, self.MODEL_DESENLERI["omni"])
        hedef_etiket = "Omni Flash 1.2" if anahtar == "omni" else "Veo 3.1 Lite"

        secici_adaylari = [
            self.page.locator("[role='combobox'], mat-select, select, button[aria-haspopup], button").filter(
                has_text=re.compile(r"Veo|Omni|Nano\s*Banana|Imagen|Model|Quality|Fast|Lite", re.I)
            ),
        ]
        for loc in secici_adaylari:
            try:
                sayi = min(loc.count(), 8)
            except Exception:
                continue
            for i in range(sayi):
                btn = loc.nth(i)
                try:
                    if not btn.is_visible():
                        continue
                    mevcut = (btn.inner_text(timeout=3000) or "").replace("\n", " ").strip()
                    # Alt ozet hapini tekrar tiklayip popover'i kapatma (x1..x4 iceren ana ozet hapi atla)
                    if re.search(r"\bx[1-4]\b", mevcut, re.I) and len(mevcut) > 24:
                        continue
                    if desen.search(mevcut):
                        self._durum(f"✅ Flow video modeli doğrulandı: {hedef_etiket}")
                        return True
                    btn.click(timeout=6000)
                    time.sleep(0.45)
                    secenek = self.page.locator(
                        "[role='option'], [role='menuitem'], [role='menuitemradio'], mat-option, button, li"
                    ).filter(has_text=desen)
                    for j in range(min(secenek.count(), 8)):
                        opt = secenek.nth(j)
                        if not opt.is_visible():
                            continue
                        opt_txt = (opt.inner_text(timeout=3000) or "").replace("\n", " ").strip()
                        if re.search(r"\bx[1-4]\b", opt_txt, re.I) and len(opt_txt) > 24:
                            continue
                        opt.click(timeout=6000)
                        time.sleep(0.4)
                        self._durum(f"✅ Flow video modeli seçildi: {hedef_etiket}")
                        return True
                except Exception:
                    continue

        self._uyar(f"Flow popover içinde '{hedef_etiket}' model seçici bulunamadı; mevcut modelle devam ediliyor.")
        return False

    def _popover_adet_x1_sec(self) -> bool:
        """Acik popover icinde uretim adedini mutlaka x1 olarak kilitler (x2/x3/x4 kalmasini engeller)."""
        assert self.page is not None
        x1_loc = self.page.locator("button, [role='radio'], [role='tab'], [role='option']").filter(
            has_text=re.compile(r"^\s*x1\s*$", re.I)
        )
        try:
            for i in range(min(x1_loc.count(), 6)):
                btn = x1_loc.nth(i)
                if not btn.is_visible():
                    continue
                if not self._oge_aktif_mi(btn):
                    btn.click(timeout=6000)
                    time.sleep(0.3)
                    self._durum("✅ Flow üretim adedi değiştirildi: x1")
                else:
                    self._durum("✅ Flow üretim adedi doğrulandı: x1")
                return True
        except Exception:
            pass
        self._uyar("Flow popover içinde 'x1' adet düğmesi bulunamadı.")
        return False

    def _popover_kapat_ve_odaklan(self) -> None:
        """Ayar popover'ini temizce kapatip prompt kutusuna odaklanir."""
        assert self.page is not None
        for _ in range(3):
            if not self._ayar_popover_acik_mi() and not self._overlay_acik_mi():
                break
            try:
                self.page.keyboard.press("Escape")
            except Exception:
                pass
            time.sleep(0.25)

        if self._overlay_acik_mi():
            self._overlay_kapat()

        kutu = self._prompt_kutusunu_bul()
        if kutu is not None:
            try:
                kutu.scroll_into_view_if_needed(timeout=4000)
                kutu.click(timeout=6000)
                time.sleep(0.2)
            except Exception:
                pass

    def _ses_ikonu_kontrol_et(self) -> None:
        """
        Alt prompt cubugundaki hoparlor/ses ikonunun aria-label/title ozelligini okur.
        Video ses uretimi acma/kapama dugmesiyse varsayilan olarak ACIK (sesli) durumda birakir ve loglar.
        """
        assert self.page is not None
        try:
            bilgi = self.page.evaluate(
                r"""() => {
                    const btns = Array.from(document.querySelectorAll('button, [role="switch"], [role="button"]'));
                    const vh = window.innerHeight || 900;
                    const re = /(audio|sound|volume|mute|voice|speaker|ses|volume_up|volume_off|volume_mute|no_sound|music_note|graphic_eq)/i;
                    const matches = [];
                    btns.forEach((el, idx) => {
                        const r = el.getBoundingClientRect();
                        if (r.width <= 0 || r.height <= 0 || r.top < vh * 0.40) return;
                        const st = window.getComputedStyle(el);
                        if (st.visibility === 'hidden' || st.display === 'none') return;
                        const aria = (el.getAttribute('aria-label') || '').trim();
                        const title = (el.getAttribute('title') || el.getAttribute('mattooltip') || '').trim();
                        const txt = (el.innerText || '').replace(/\s+/g, ' ').trim();
                        const combined = `${aria} ${title} ${txt}`.trim();
                        if (!re.test(combined)) return;
                        matches.push({
                            idx,
                            aria,
                            title,
                            txt,
                            pressed: (el.getAttribute('aria-pressed') || '').toLowerCase(),
                            checked: (el.getAttribute('aria-checked') || '').toLowerCase(),
                            state: (el.getAttribute('data-state') || '').toLowerCase(),
                        });
                    });
                    return matches[0] || null;
                }"""
            )
        except Exception:
            bilgi = None

        if not bilgi:
            return

        aria = str(bilgi.get("aria") or "")
        title = str(bilgi.get("title") or "")
        txt = str(bilgi.get("txt") or "")
        pressed = str(bilgi.get("pressed") or "")
        checked = str(bilgi.get("checked") or "")
        state = str(bilgi.get("state") or "")
        etiket = aria or title or txt or "ses ikonu"
        birlesik = f"{aria} {title} {txt}".lower()

        kapali_mi = (
            pressed == "false"
            or checked == "false"
            or state in ("off", "unchecked", "inactive")
            or any(k in birlesik for k in ("volume_off", "volume_mute", "no_sound", "unmute", "enable audio", "turn on audio", "audio off", "sesi aç"))
        )
        if kapali_mi:
            try:
                tum = self.page.locator('button, [role="switch"], [role="button"]')
                tum.nth(int(bilgi["idx"])).click(timeout=5000)
                time.sleep(0.25)
                self._durum(
                    f"🔊 Flow ses düğmesi ('{etiket}') kapalıydı → AÇIK (sesli video üretimi) konumuna getirildi."
                )
                return
            except Exception:
                pass

        self._durum(
            f"🔊 Flow ses düğmesi: '{etiket}' (aria-label='{aria}', title='{title}', durum=açık/varsayılan sesli bırakıldı)."
        )

    def _flow_ayar_popover_kilitle(self, hedef_oran: str = "16:9", model_tercihi: str = "omni") -> None:
        """
        Her prompt gonderiminden once Flow ayar popover'ini acar ve KESIN SIRAYLA kilitler:
          1) Video sekmesi (Image modunu kapat)
          2) 16:9 oran
          3) Video modeli (Omni Flash 1.2 / Veo 3.1 Lite)
          4) Adet x1
          5) Popover'i temizce kapatip prompt kutusuna odaklan
          6) Alt cubuktaki ses/hoparlor ikonunu kontrol et ve logla
        """
        assert self.page is not None
        acildi = self._ayar_popover_ac()
        if acildi:
            self._popover_video_sekmesi_sec()
            self._popover_oran_sec(hedef_oran)
            self._popover_model_sec(model_tercihi)
            self._popover_adet_x1_sec()
            self._popover_kapat_ve_odaklan()
        else:
            self._uyar("Flow ayar popover'ı açılamadı; yedek doğrudan seçiciler deneniyor.")
            self._en_boy_orani_sec(hedef_oran)
            self._model_sec(model_tercihi)
            self._popover_kapat_ve_odaklan()
        self._ses_ikonu_kontrol_et()

    def _en_boy_orani_sec(self, hedef: str = "16:9") -> None:
        assert self.page is not None
        oran_deseni = re.compile(rf"(?<!\d){re.escape(hedef)}(?!\d)|Landscape", re.I)
        diger_oran_deseni = re.compile(r"(?<!\d)(?:9:16|1:1|3:4|4:3)(?!\d)|Portrait", re.I)

        # Ekrandaki mevcut ayar chip/butonunda hedef oran zaten aktif gorunuyorsa menuyu hic acma
        if self._mevcut_ayar_butonu_eslesiyor_mu(oran_deseni, diger_oran_deseni):
            return

        # 1. Dogrudan gorunur radio / tab / toggle butonu olarak varsa
        dogrudan = self.page.locator("button, [role='radio'], [role='tab']").filter(has_text=oran_deseni)
        try:
            for i in range(min(dogrudan.count(), 8)):
                btn = dogrudan.nth(i)
                if not btn.is_visible():
                    continue
                aria_pressed = (btn.get_attribute("aria-pressed") or "").lower()
                aria_checked = (btn.get_attribute("aria-checked") or "").lower()
                aria_haspopup = (btn.get_attribute("aria-haspopup") or "").lower()
                if aria_pressed == "true" or aria_checked == "true" or aria_haspopup:
                    return
                btn.click()
                time.sleep(0.35)
                return
        except Exception:
            pass
        finally:
            self._overlay_kapat()

        # 2. Combobox / dropdown / Settings menusu uzerinden dene
        menu_adaylari = [
            self.page.locator("[role='combobox'], mat-select, select").filter(
                has_text=re.compile(r"16:9|9:16|1:1|Landscape|Portrait|Aspect", re.I)
            ),
            self.page.locator("button").filter(
                has_text=re.compile(r"Aspect|Ratio|Landscape|Portrait|16:9|9:16", re.I)
            ),
            self.page.locator('button[aria-label*="Settings" i], button[aria-label*="Aspect" i]'),
        ]
        for loc in menu_adaylari:
            menu_acildi = False
            try:
                if loc.count() == 0 or not loc.first.is_visible():
                    continue
                mevcut = (loc.first.inner_text() or "").strip()
                if oran_deseni.search(mevcut):
                    return
                loc.first.click()
                menu_acildi = True
                time.sleep(0.45)
                secenek = self.page.locator("[role='option'], [role='menuitem'], [role='menuitemradio'], mat-option, button, li").filter(
                    has_text=oran_deseni
                )
                if secenek.count() > 0 and secenek.first.is_visible():
                    secenek.first.click()
                    time.sleep(0.35)
                    return
            except Exception:
                continue
            finally:
                if menu_acildi or self._overlay_acik_mi():
                    self._overlay_kapat()

        self._uyar(
            f"Flow arayuzunde '{hedef}' en-boy orani secici bulunamadi; Chrome'daki mevcut secimle devam ediliyor."
        )

    def _model_sec(self, model_tercihi: str) -> None:
        assert self.page is not None
        anahtar = (model_tercihi or "omni").strip().lower()
        desen = self.MODEL_DESENLERI.get(anahtar, self.MODEL_DESENLERI["omni"])
        diger_desen = self.MODEL_DESENLERI["veo"] if anahtar == "omni" else self.MODEL_DESENLERI["omni"]

        # Ekrandaki mevcut ayar chip/butonunda hedef model zaten gorunuyorsa menuyu hic acma
        if self._mevcut_ayar_butonu_eslesiyor_mu(desen, diger_desen):
            return

        # Model dropdown veya ayar butonunu ara
        secici_adaylari = [
            self.page.locator("button, [role='combobox'], mat-select").filter(
                has_text=re.compile(r"Veo|Omni|Model|Quality|Fast|Lite", re.I)
            ),
            self.page.locator('button[aria-label*="Model" i], button[aria-label*="Settings" i]'),
        ]

        for loc in secici_adaylari:
            try:
                sayi = min(loc.count(), 6)
            except Exception:
                continue
            for i in range(sayi):
                menu_acildi = False
                try:
                    btn = loc.nth(i)
                    if not btn.is_visible():
                        continue
                    mevcut = (btn.inner_text() or "").strip()
                    if desen.search(mevcut):
                        return
                    btn.click()
                    menu_acildi = True
                    time.sleep(0.45)
                    secenek = self.page.locator(
                        "[role='option'], [role='menuitem'], [role='menuitemradio'], mat-option, button, li"
                    ).filter(has_text=desen)
                    if secenek.count() > 0 and secenek.first.is_visible():
                        secenek.first.click()
                        time.sleep(0.4)
                        return
                except Exception:
                    continue
                finally:
                    if menu_acildi or self._overlay_acik_mi():
                        self._overlay_kapat()

        hedef_etiket = "Omni Flash 1.2" if anahtar == "omni" else "Veo 3.1 Lite"
        self._uyar(
            f"Flow arayuzunde '{hedef_etiket}' model secici bulunamadi; Chrome'daki mevcut modelle devam ediliyor."
        )

    def _seed_gorsel_yukle(self, seed_image_path: Path) -> None:
        assert self.page is not None
        yol = Path(seed_image_path)
        if not yol.is_file():
            self._uyar(f"Seed gorsel bulunamadi, metinden-videoya devam ediliyor: {yol}")
            return

        # Frames to Video / Image to Video sekmesi varsa gec
        try:
            i2v_btn = self.page.locator("button, [role='tab'], [role='option']").filter(
                has_text=re.compile(r"Frames\s*to\s*Video|Image\s*to\s*Video|Ingredients", re.I)
            )
            if i2v_btn.count() > 0 and i2v_btn.first.is_visible():
                i2v_btn.first.click()
                time.sleep(0.45)
        except Exception:
            pass

        try:
            file_inputs = self.page.locator('input[type="file"]')
            if file_inputs.count() > 0:
                file_inputs.first.set_input_files(str(yol))
                time.sleep(1.2)
                return
        except Exception:
            pass

        self._uyar(
            f"Flow sayfasinda gorsel yukleme alani bulunamadi ({yol.name}); metinden-videoya devam ediliyor."
        )

    def sayfayi_yenile_ve_hazirla(
        self,
        cozunurluk: str = "16:9",
        en_boy_orani: Optional[str] = None,
        model_tercihi: Optional[str] = None,
        seed_image_path: Optional[Path] = None,
        hazirlik_zaman_asimi_sn: float = 35.0,
    ) -> None:
        assert self.page is not None
        hazirlik_limiti = max(30.0, float(hazirlik_zaman_asimi_sn))
        baslangic = time.monotonic()

        def _sure_kontrol(adim: str) -> float:
            kalan = hazirlik_limiti - (time.monotonic() - baslangic)
            if kalan <= 0:
                raise TimeoutError(
                    f"Google Flow hazırlık süresi ({int(hazirlik_limiti)} sn) aşıldı ({adim})."
                )
            return kalan

        self._durum("🔄 Google Flow çalışma alanı hazırlanıyor...")
        self.page.bring_to_front()
        if self._detay_modali_acik:
            self._detay_modalini_kapat()

        if en_boy_orani:
            self.en_boy_orani = en_boy_orani
        elif cozunurluk and ":" in str(cozunurluk):
            self.en_boy_orani = str(cozunurluk)

        if model_tercihi:
            self.model_tercihi = model_tercihi.strip().lower()

        url_kucuk = (self.page.url or "").lower()
        if "labs.google" not in url_kucuk and "flow" not in url_kucuk:
            hedef_url = self._son_proje_url or self.FLOW_URL
            self.page.goto(hedef_url, wait_until="domcontentloaded", timeout=30000)

        kalan_sn = _sure_kontrol("sayfa kontrolü")
        self._durum("⏳ Flow çalışma alanı / prompt kutusu bekleniyor...")
        hazir_mi = self._flow_calisma_alanina_gir(toplam_sure_sn=min(28.0, max(10.0, kalan_sn)))
        if not hazir_mi:
            self._sayfa_tanisi_yazdir("Prompt kutusu bulunamadi")
            raise RuntimeError(
                "Flow prompt kutusu bulunamadi (sayfa ana sayfada veya giris ekraninda olabilir — yukaridaki TANI satirina bakin)."
            )

        self._proje_url_guncelle()
        time.sleep(0.5)
        _sure_kontrol("prompt kutusu")
        self._durum(
            f"⚙️ Flow popover kilitleniyor (Video · {self.en_boy_orani} · {self.model_tercihi} · x1)..."
        )
        self._overlay_kapat()
        self._flow_ayar_popover_kilitle(hedef_oran=self.en_boy_orani, model_tercihi=self.model_tercihi)
        _sure_kontrol("popover ayar kilidi")

        if seed_image_path is not None:
            self._seed_gorsel_yukle(Path(seed_image_path))
            _sure_kontrol("seed görsel")

        self._popover_kapat_ve_odaklan()

    def _prompt_kutusunu_bul(self):
        assert self.page is not None
        adaylar = [
            self.page.locator(
                'div.ProseMirror[contenteditable="true"][aria-label*="What do you want to create" i]'
            ),
            self.page.locator('div.ProseMirror[contenteditable="true"]'),
            self.page.locator(
                'textarea[placeholder*="Generate" i], '
                'textarea[placeholder*="Describe" i], '
                'textarea[placeholder*="prompt" i], '
                'textarea[placeholder*="video" i], '
                'textarea[placeholder*="scene" i]'
            ),
            self.page.locator("textarea").last,
            self.page.locator('[role="textbox"][contenteditable="true"]').last,
            self.page.locator('[contenteditable="true"]').last,
        ]
        for loc in adaylar:
            try:
                if loc.count() > 0 and loc.first.is_visible():
                    return loc.first
            except Exception:
                continue
        return None

    def _uret_butonunu_bul(self):
        assert self.page is not None
        adaylar = [
            self.page.locator(
                'button:has-text("arrow_forward"), '
                'button[aria-label*="arrow_forward" i], '
                'button:has(mat-icon:has-text("arrow_forward")), '
                'button:has(span:has-text("arrow_forward"))'
            ),
            self.page.get_by_role("button", name=re.compile(r"^\s*(Create|Generate|Make video|Send|Submit)\b", re.I)),
            self.page.locator(
                'button[aria-label*="Create" i], '
                'button[aria-label*="Generate" i], '
                'button[aria-label*="Submit" i], '
                'button[aria-label*="Send" i]'
            ),
            self.page.locator("button").filter(has_text=re.compile(r"\b(Create|Generate|Send|Submit)\b", re.I)),
            self.page.locator('form button[type="submit"]'),
        ]
        for loc in adaylar:
            try:
                sayi = loc.count()
                if sayi == 0:
                    continue
                for i in range(sayi - 1, -1, -1):
                    btn = loc.nth(i)
                    if btn.is_visible() and btn.is_enabled():
                        return btn
            except Exception:
                continue
        return None

    def _kutu_metnini_oku(self, kutu) -> str:
        try:
            return str(
                kutu.evaluate("el => (el.value !== undefined ? el.value : (el.innerText || el.textContent || ''))")
                or ""
            ).strip()
        except Exception:
            return ""

    def _uretim_gostergesi_basladi_mi(self) -> bool:
        assert self.page is not None
        try:
            return bool(
                self.page.evaluate(
                    r"""() => {
                        const indicators = document.querySelectorAll(
                            '[role="progressbar"], mat-progress-bar, mat-progress-spinner, mat-spinner, [aria-busy="true"]'
                        );
                        for (const el of indicators) {
                            const r = el.getBoundingClientRect();
                            if (r.width > 0 && r.height > 0) return true;
                        }
                        const statusNodes = document.querySelectorAll(
                            '[role="status"], [aria-live="polite"], [class*="progress" i], [class*="loading" i], [class*="generat" i], [class*="queue" i]'
                        );
                        const re = /(generating|creating|queued|in progress|rendering|oluşturuluyor|üretiliyor|\b\d{1,2}%\b)/i;
                        for (const el of statusNodes) {
                            const r = el.getBoundingClientRect();
                            if (r.width === 0 || r.height === 0) continue;
                            const txt = (el.innerText || '').trim();
                            if (txt && txt.length < 180 && re.test(txt)) return true;
                        }
                        return false;
                    }"""
                )
            )
        except Exception:
            return False

    def _gonderim_dogrulandi_mi(self, kutu, hazir_prompt: str, onceki_srcler: Set[str]) -> bool:
        kalan_metin = self._kutu_metnini_oku(kutu)
        if not kalan_metin or (len(hazir_prompt) >= 20 and len(kalan_metin) < max(8, len(hazir_prompt) // 4)):
            return True
        if self._uretim_gostergesi_basladi_mi():
            return True
        if self._yeni_video_bul(onceki_srcler) is not None:
            return True
        if self.kota_hatasi_kontrol() is not None:
            return True
        return False

    def _mevcut_video_bilgilerini_al(self) -> Set[str]:
        assert self.page is not None
        try:
            srcler = self.page.evaluate(
                """() => {
                    const out = [];
                    document.querySelectorAll('video').forEach(v => {
                        const s = v.currentSrc || v.src || (v.querySelector('source') ? v.querySelector('source').src : '');
                        if (s) out.push(s);
                    });
                    document.querySelectorAll('source[src], a[href*=".mp4"], [data-src*=".mp4"]').forEach(el => {
                        const s = el.getAttribute('src') || el.getAttribute('href') || el.getAttribute('data-src') || '';
                        if (s && (s.startsWith('http://') || s.startsWith('https://') || s.startsWith('blob:'))) {
                            out.push(s);
                        }
                    });
                    return out;
                }"""
            )
            return set(srcler or [])
        except Exception:
            return set()

    def _mevcut_gorsel_kart_urllerini_al(self) -> Set[str]:
        """Grid kartlarindaki mevcut buyuk <img> URL'lerinin snapshot'ini alir (yanlis Image modu tespiti icin)."""
        assert self.page is not None
        try:
            srcler = self.page.evaluate(
                """() => {
                    const out = [];
                    document.querySelectorAll('img').forEach(img => {
                        const s = img.currentSrc || img.src || '';
                        if (s && (img.naturalWidth >= 256 || img.width >= 160)) out.push(s);
                    });
                    return out;
                }"""
            )
            return set(srcler or [])
        except Exception:
            return set()

    def kota_hatasi_kontrol(self) -> Optional[str]:
        """
        Google Flow kredi/kota/limit uyarilarini (toast, alert, dialog, banner) kontrol eder.
        """
        assert self.page is not None
        try:
            metinler = self.page.evaluate(
                """() => {
                    const seciciler = [
                        '[role="alert"]',
                        '[role="status"]',
                        '[role="dialog"]',
                        '[aria-live="assertive"]',
                        '[aria-live="polite"]',
                        'mat-snack-bar-container',
                        '.mat-mdc-snack-bar-container',
                        '.cdk-overlay-container',
                        '[class*="toast" i]',
                        '[class*="snackbar" i]',
                        '[class*="error" i]',
                        '[class*="credit" i]'
                    ];
                    const sonuc = [];
                    for (const s of seciciler) {
                        document.querySelectorAll(s).forEach(el => {
                            const t = (el.innerText || '').trim();
                            if (t && t.length < 600) sonuc.push(t);
                        });
                    }
                    return sonuc;
                }"""
            )
        except Exception:
            return None

        for metin in metinler or []:
            kucuk = metin.lower()
            for ifade in self.KOTA_IFADELERI:
                if ifade in kucuk:
                    return " ".join(metin.split())[:180]
        return None

    def _galeri_yukari_kaydir(self) -> None:
        """
        Flow galerisinde lazy-load / ekran disinda kalan yeni video kartlarini
        tetiklemek icin sayfayi ve ana kaydirilabilir galeri konteynerini en uste kaydirir.
        """
        assert self.page is not None
        try:
            self.page.evaluate(
                """() => {
                    try { window.scrollTo({ top: 0, left: 0, behavior: 'instant' }); } catch (e) { window.scrollTo(0, 0); }
                    if (document.documentElement) document.documentElement.scrollTop = 0;
                    if (document.body) document.body.scrollTop = 0;

                    const nodes = document.querySelectorAll('main, section, div, [role="main"], [class*="scroll" i], [class*="gallery" i], [class*="grid" i], [class*="feed" i]');
                    for (const el of nodes) {
                        if (!el || el.scrollHeight <= el.clientHeight + 80) continue;
                        const st = window.getComputedStyle(el);
                        const oy = st.overflowY || '';
                        if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') {
                            if (el.scrollTop > 0) {
                                el.scrollTop = 0;
                            }
                        }
                    }
                }"""
            )
        except Exception:
            pass

    def _detay_modalini_kapat(self) -> None:
        """Video kartina tiklanarak acilan detay modalini veya /edit/ sayfasini temizce kapatip grid'e doner."""
        assert self.page is not None
        self._detay_modali_acik = False
        try:
            url_kucuk = (self.page.url or "").lower()
            edit_sayfasi_mi = "/edit/" in url_kucuk

            # 1) Flow /edit/ sayfasinda veya modalda resmi Geri/Kapat butonunu tikla
            kapat_seciciler = [
                self.page.locator('button[aria-label="Back button to go to previous page"]'),
                self.page.locator(
                    'button[aria-label*="Back" i], button[aria-label*="Close" i], '
                    'button[aria-label*="Geri" i], button[aria-label*="Kapat" i], '
                    'button:has(mat-icon:has-text("arrow_back")), button:has(mat-icon:has-text("close")), '
                    'button:has-text("arrow_back")'
                ),
            ]

            if not edit_sayfasi_mi:
                self.page.keyboard.press("Escape")
                time.sleep(0.35)
                if self._prompt_kutusunu_bul() is not None and "/edit/" not in (self.page.url or "").lower():
                    return

            for loc in kapat_seciciler:
                try:
                    for i in range(min(loc.count(), 4)):
                        btn = loc.nth(i)
                        if btn.is_visible():
                            btn.click(timeout=5000)
                            time.sleep(0.8)
                            if "/edit/" not in (self.page.url or "").lower() and self._prompt_kutusunu_bul() is not None:
                                return
                except Exception:
                    continue

            # 2) Yedek: Hala /edit/ rotasindaysa tarayici geri tusu veya son proje URL'sine don
            if "/edit/" in (self.page.url or "").lower():
                try:
                    self.page.go_back(wait_until="domcontentloaded", timeout=15000)
                    time.sleep(1.0)
                except Exception:
                    if self._son_proje_url:
                        self.page.goto(self._son_proje_url, wait_until="domcontentloaded", timeout=20000)
                        time.sleep(1.2)
            else:
                self.page.keyboard.press("Escape")
                time.sleep(0.3)
        except Exception:
            pass

    def _yeni_grid_kartlarini_bul(
        self,
        onceki_gorseller: Set[str],
        kart_son_yoklama: Dict[str, float],
        yoklama_araligi_sn: float = 7.0,
    ) -> list[Dict[str, object]]:
        """
        Grid'de uretimi bitmis (tekil kart icinde spinner/loading icermeyen) yeni <img> medya kartlarini bulur.
        - ASLA tum 2-kartli 'tile-row' satirini tek kart olarak isaretlemez (tekil kart kapsayicisini ve
          dogrudan <img> ogesini hedefler).
        - Daha once yoklanmis ama henuz videosu gelmemis kartlari kalici olarak kara listeye ALMAZ;
          `yoklama_araligi_sn` (varsayilan 7 sn) gectikten sonra yeniden yoklar!
        """
        assert self.page is not None
        simdi = time.monotonic()
        beklemedeki_kartlar = {
            src
            for src, son_ts in kart_son_yoklama.items()
            if (simdi - son_ts) < yoklama_araligi_sn
        }
        haric = list(onceki_gorseller | self._gorulen_tum_gorsel_urlleri | beklemedeki_kartlar)
        try:
            kartlar = self.page.evaluate(
                r"""(haricListe) => {
                    const haricSet = new Set(haricListe);
                    document.querySelectorAll('[data-bot-probe-img]').forEach(el => el.removeAttribute('data-bot-probe-img'));
                    document.querySelectorAll('[data-bot-probe-card]').forEach(el => el.removeAttribute('data-bot-probe-card'));

                    const imgs = Array.from(document.querySelectorAll('img'));
                    const bulunan = [];
                    let seq = 0;

                    for (let i = 0; i < imgs.length; i++) {
                        const img = imgs[i];
                        const src = (img.currentSrc || img.src || '').trim();
                        if (!src || haricSet.has(src)) continue;
                        if (src.includes('googleusercontent.com/a/') || src.startsWith('data:image/svg')) continue;
                        const r = img.getBoundingClientRect();
                        const st = window.getComputedStyle(img);
                        if (st.visibility === 'hidden' || st.display === 'none') continue;
                        const w = Math.max(img.naturalWidth || 0, Math.round(r.width || 0));
                        const h = Math.max(img.naturalHeight || 0, Math.round(r.height || 0));
                        if (w < 140 || h < 80) continue;

                        // SADECE tekil kart kapsayicisini bul: genisligi img'nin 1.35 katini asan
                        // 'tile-row' / 'virtual-item-container' satir kapsayicilarina ASLA cikma!
                        let card = img.parentElement;
                        let cur = img.parentElement;
                        for (let depth = 0; depth < 6 && cur; depth++) {
                            const cr = cur.getBoundingClientRect();
                            const cls = String(cur.className || '').toLowerCase();
                            if (cls.includes('tile-row') || cls.includes('virtual-item-container')) break;
                            if (cr.width > 0 && r.width > 0 && cr.width <= r.width * 1.35 && cr.height <= r.height * 1.45) {
                                card = cur;
                            } else {
                                break;
                            }
                            cur = cur.parentElement;
                        }

                        // Tekil kartin icinde hala aktif yukleme/progress gostergesi varsa bekle
                        let yukleniyor = false;
                        if (card) {
                            const spinners = card.querySelectorAll(
                                '[role="progressbar"], mat-progress-bar, mat-progress-spinner, mat-spinner, [aria-busy="true"]'
                            );
                            for (const sp of spinners) {
                                const sr = sp.getBoundingClientRect();
                                if (sr.width > 0 && sr.height > 0) { yukleniyor = true; break; }
                            }
                            const cardTxt = (card.innerText || '').trim();
                            if (!yukleniyor && /\b(?:generating|rendering|queued|creating|\d{1,2}%)\b/i.test(cardTxt)) {
                                yukleniyor = true;
                            }
                        }
                        if (yukleniyor) continue;

                        // Play ikonu / rozeti veya video sure etiketi var mi?
                        let hasPlayBadge = false;
                        if (card) {
                            const playEl = card.querySelector(
                                '[aria-label*="play" i], [title*="play" i], [class*="play" i], svg, mat-icon'
                            );
                            const cTxt = (card.innerText || '');
                            if (
                                /▶|play_arrow|play_circle|smart_display|\b0:\d{2}\b|\b\d{1,2}s\b/i.test(cTxt) ||
                                (playEl && /play/i.test((playEl.getAttribute('aria-label') || '') + ' ' + (playEl.textContent || '') + ' ' + String(playEl.className || '')))
                            ) {
                                hasPlayBadge = true;
                            }
                        }

                        seq += 1;
                        const probeId = String(seq);
                        img.setAttribute('data-bot-probe-img', probeId);
                        if (card) card.setAttribute('data-bot-probe-card', probeId);

                        bulunan.push({
                            probeId,
                            src,
                            w,
                            h,
                            hasPlayBadge,
                            top: Math.round(r.top || 0),
                            left: Math.round(r.left || 0),
                        });
                    }

                    // Play rozetli kartlar oncelikli, sonra en ust/soldaki yeni kart
                    bulunan.sort((a, b) => {
                        if (a.hasPlayBadge !== b.hasPlayBadge) return a.hasPlayBadge ? -1 : 1;
                        if (a.top !== b.top) return a.top - b.top;
                        return a.left - b.left;
                    });
                    return bulunan.slice(0, 4);
                }""",
                haric,
            ) or []
            return list(kartlar)
        except Exception:
            return []

    def _yeni_karttan_video_tetikle(
        self,
        kart: Dict[str, object],
        mevcut_srcler: Set[str],
        ag_video_adaylari: list[Tuple[float, str]],
        baslangic: float,
        guvenli_min_sn: float,
        yoklama_no: int = 1,
    ) -> Tuple[Optional[Dict[str, object]], Optional[Path]]:
        """
        Yeni algilanan grid karti (<img> + ▶) uzerinde:
          1) DOGRUDAN <img> ogesinin uzerine hover() yapip 2.5 sn <video> / ag video/* yaniti bekler
             (Flow gercek DOM'unda <img> hover aninda 1280x720 <video src="https://flow.google.com/asb/...">
             mount eder — grid'den cikmaya bile gerek kalmaz!).
          2) Hala gelmediyse <img> ogesine tiklayarak /project/.../edit/... gorunumunu acar,
             <video> / ag video/* yanitini bekler ve gerekirse 'Download media' butonuyla dogrudan indirir.
          3) Video yakalanamazsa /edit/ sayfasindan Back butonuyla grid'e doner (asla modalda takilmaz).
        """
        assert self.page is not None
        probe_id = str(kart.get("probeId") or "")
        if not probe_id:
            return None, None

        def _video_yakalandi_mi() -> Optional[Dict[str, object]]:
            dom_v = self._yeni_video_bul(mevcut_srcler)
            if dom_v:
                return dom_v
            for ts, ag_url in reversed(ag_video_adaylari):
                if (
                    ts >= baslangic + max(0.0, guvenli_min_sn - 1.0)
                    and ag_url not in mevcut_srcler
                    and ag_url not in self._gorulen_tum_video_urlleri
                ):
                    return {
                        "src": ag_url,
                        "width": 0,
                        "height": 0,
                        "duration": 0.0,
                        "readyState": 0,
                        "visible": False,
                        "domIndex": -1,
                    }
            return None

        img_loc = self.page.locator(f'[data-bot-probe-img="{probe_id}"]').first
        kart_loc = self.page.locator(f'[data-bot-probe-card="{probe_id}"]').first
        hedef_loc = img_loc if img_loc.count() > 0 else kart_loc
        if hedef_loc.count() == 0:
            return None, None

        play_rozet_str = " (▶ play rozetli)" if kart.get("hasPlayBadge") else ""
        deneme_str = f" [yoklama #{yoklama_no}]" if yoklama_no > 1 else ""
        self._durum(
            f"🎬 Grid'de yeni medya kartı algılandı{play_rozet_str}{deneme_str} — <img> üzerine hover yapılıyor..."
        )

        # 1) HOVER: Dogrudan <img> uzerine gel ve 2.5 sn <video> / ag video/* yaniti bekle
        try:
            hedef_loc.scroll_into_view_if_needed(timeout=4000)
            hedef_loc.hover(timeout=5000)
        except Exception:
            try:
                if kart_loc.count() > 0:
                    kart_loc.hover(timeout=5000)
            except Exception:
                pass

        for _ in range(6):
            time.sleep(0.42)
            bulunan = _video_yakalandi_mi()
            if bulunan:
                self._durum("✅ Hover sonrası yeni <video> / MP4 yakalandı!")
                return bulunan, None

        # 2) TIKLAMA: Dogrudan <img> uzerine tikla (Flow'da /project/.../edit/... acilir ve Download media gorunur)
        self._durum("🖱️ Hover ile <video> gelmedi — yeni kartın <img> öğesine tıklanıyor...")
        tiklandi = False
        try:
            hedef_loc.click(timeout=6000)
            tiklandi = True
        except Exception:
            try:
                if kart_loc.count() > 0:
                    kart_loc.click(timeout=6000)
                    tiklandi = True
            except Exception:
                pass

        if tiklandi:
            self._detay_modali_acik = True
            for _ in range(8):
                time.sleep(0.5)
                bulunan = _video_yakalandi_mi()
                if bulunan:
                    self._durum("✅ Karta tıklama sonrası yeni <video> / MP4 yakalandı!")
                    return bulunan, None

            # 3) DOGRUDAN INDIRME BUTONU ('Download media' / 'Download' / ⋮):
            try:
                import tempfile
                dl_secici = self.page.locator(
                    'button[aria-label="Download media"], '
                    'button[aria-label*="Download" i], button[mattooltip*="Download" i], '
                    'button[aria-label*="İndir" i], button[aria-label*="Indir" i], '
                    '[role="menuitem"]:has-text("Download"), button:has(mat-icon:has-text("download")), a[download]'
                )
                more_btn = self.page.locator(
                    'button[aria-label="More options"], button[aria-label*="More" i], '
                    'button:has(mat-icon:has-text("more_vert")), button:has-text("more_vert")'
                )
                if dl_secici.count() == 0 or not dl_secici.first.is_visible():
                    for j in range(min(more_btn.count(), 4)):
                        mb = more_btn.nth(j)
                        if mb.is_visible():
                            mb.click(timeout=4000)
                            time.sleep(0.45)
                            break

                dl_btn = None
                for j in range(min(dl_secici.count(), 6)):
                    aday = dl_secici.nth(j)
                    try:
                        if aday.is_visible() and aday.is_enabled():
                            dl_btn = aday
                            break
                    except Exception:
                        continue

                if dl_btn is not None:
                    self._durum("⬇️ Detay görünümündeki Download düğmesiyle doğrudan MP4 indiriliyor...")
                    with self.page.expect_download(timeout=25000) as dl_info:
                        dl_btn.click(timeout=6000)
                        time.sleep(0.6)
                        kalite_opt = self.page.locator(
                            "[role='menuitem'], [role='option'], button"
                        ).filter(has_text=re.compile(r"Original|1080p|720p|MP4|Video", re.I))
                        if kalite_opt.count() > 0 and kalite_opt.first.is_visible():
                            kalite_opt.first.click(timeout=5000)
                    dl = dl_info.value
                    gecici = Path(tempfile.gettempdir()) / f"flow_direct_{int(time.time() * 1000)}.mp4"
                    dl.save_as(str(gecici))
                    if gecici.exists() and gecici.stat().st_size > 50_000:
                        self._detay_modalini_kapat()
                        return None, gecici
                    try:
                        gecici.unlink(missing_ok=True)
                    except Exception:
                        pass
            except Exception:
                pass

            # Detay gorunumu / /edit/ acildi ama video henuz hazir degilse grid'e geri don (asla modalda kalma!)
            self._detay_modalini_kapat()

        return None, None

    def _yeni_video_bul(self, onceki_srcler: Set[str]) -> Optional[Dict[str, object]]:
        assert self.page is not None
        birlesik_oncekiler = set(onceki_srcler) | set(self._gorulen_tum_video_urlleri)
        try:
            sonuc = self.page.evaluate(
                """(oncekiler) => {
                    const oncekiSet = new Set(oncekiler);
                    const videos = Array.from(document.querySelectorAll('video'));
                    let enIyiHazir = null;
                    let enIyiGorunur = null;
                    let yedekAday = null;
                    // Tum grid kartlarindaki BUTUN <video> ogelerini tara (ilk kartla sinirlama!)
                    for (let i = 0; i < videos.length; i++) {
                        const v = videos[i];
                        const src = v.currentSrc || v.src || (v.querySelector('source') ? v.querySelector('source').src : '');
                        if (!src || oncekiSet.has(src)) continue;
                        const gecerliUrl = src.startsWith('http://') || src.startsWith('https://') || src.startsWith('blob:');
                        if (!gecerliUrl) continue;

                        const rect = v.getBoundingClientRect();
                        const st = window.getComputedStyle(v);
                        const gizliDegil = st.visibility !== 'hidden' && st.display !== 'none';
                        const viewportIcinde = (
                            gizliDegil &&
                            rect.width > 0 &&
                            rect.height > 0 &&
                            rect.bottom > 0 &&
                            rect.top < window.innerHeight
                        );

                        if (!viewportIcinde && gizliDegil) {
                            try {
                                v.scrollIntoView({ behavior: 'instant', block: 'center' });
                            } catch (e) {
                                try { v.scrollIntoView(); } catch (_) {}
                            }
                        }

                        const w = v.videoWidth || 0;
                        const h = v.videoHeight || 0;
                        const dur = Number.isFinite(v.duration) ? v.duration : 0;
                        const readyState = v.readyState || 0;
                        const info = {
                            src,
                            width: w,
                            height: h,
                            duration: dur,
                            readyState,
                            visible: viewportIcinde,
                            domIndex: i
                        };

                        if (readyState >= 2 || w >= 256) {
                            enIyiHazir = info;
                            if (viewportIcinde) {
                                enIyiGorunur = info;
                            }
                        } else if (!yedekAday) {
                            yedekAday = info;
                        }
                    }
                    if (enIyiGorunur) return enIyiGorunur;
                    if (enIyiHazir) return enIyiHazir;
                    if (yedekAday) return yedekAday;

                    // Yedek: grid kartlarindaki yeni <source> / <a href*=".mp4"> / [data-src*=".mp4"] ogeleri
                    const ekstra = Array.from(document.querySelectorAll('source[src], a[href*=".mp4"], [data-src*=".mp4"]'));
                    for (const el of ekstra) {
                        const src = el.getAttribute('src') || el.getAttribute('href') || el.getAttribute('data-src') || '';
                        if (!src || oncekiSet.has(src)) continue;
                        if (src.startsWith('http://') || src.startsWith('https://') || src.startsWith('blob:')) {
                            return { src, width: 0, height: 0, duration: 0, readyState: 0, visible: false, domIndex: -1 };
                        }
                    }
                    return null;
                }""",
                list(birlesik_oncekiler),
            )
            if sonuc and not sonuc.get("visible"):
                dom_idx = sonuc.get("domIndex")
                if isinstance(dom_idx, int) and dom_idx >= 0:
                    try:
                        loc = self.page.locator("video").nth(dom_idx)
                        loc.scroll_into_view_if_needed(timeout=2000)
                    except Exception:
                        pass
            return sonuc
        except Exception:
            return None

    def prompt_gonder_ve_bekle(
        self,
        prompt: str,
        zaman_asimi_sn: int = 180,
        min_uretim_sn: float = MIN_URETIM_SN,
    ) -> Tuple[str, str]:
        """
        Donus: (durum, mesaj)
        durum -> "BASARILI" | "KOTA_DOLDU" | "HATA"
        """
        assert self.page is not None
        self._son_bulunan_video_url = None
        self._son_video_src = None
        self._hazir_indirilen_dosya = None
        self._detay_modali_acik = False
        self.son_video_suresi = None

        hazir_prompt = self._promptu_hazirla(prompt)

        # Oturum boyunca gorulen tum video URL'lerini ve DOM'daki mevcut videolari/kartlari snapshot al
        dom_mevcut = self._mevcut_video_bilgilerini_al()
        self._gorulen_tum_video_urlleri.update(dom_mevcut)
        mevcut_srcler: Set[str] = set(self._gorulen_tum_video_urlleri)
        dom_mevcut_gorseller = self._mevcut_gorsel_kart_urllerini_al()
        self._gorulen_tum_gorsel_urlleri.update(dom_mevcut_gorseller)
        onceki_gorsel_srcler: Set[str] = set(self._gorulen_tum_gorsel_urlleri)
        kart_son_yoklama: Dict[str, float] = {}
        kart_yoklama_sayisi: Dict[str, int] = {}
        ag_video_adaylari: list[Tuple[float, str]] = []

        def _ag_yaniti_izle(resp) -> None:
            try:
                if resp.status not in (200, 206):
                    return
                url = str(resp.url or "").strip()
                if not url or url in mevcut_srcler or url in self._gorulen_tum_video_urlleri:
                    return
                if not (url.startswith("http://") or url.startswith("https://")):
                    return
                ct = str(resp.headers.get("content-type") or "").lower()
                cl_raw = resp.headers.get("content-length")
                if cl_raw and cl_raw.isdigit() and int(cl_raw) < 50_000:
                    return
                video_mu = ct.startswith("video/") or bool(
                    re.search(r"\.mp4(?:\?|$)|video/mp4|storage\.googleapis\.com.*(?:video|mp4)", url, re.I)
                )
                if video_mu:
                    ag_video_adaylari.append((time.monotonic(), url))
            except Exception:
                pass

        self.page.on("response", _ag_yaniti_izle)

        # Acik kalmis herhangi bir ayar menusu / popover varsa tiklamadan once kesinlikle kapat
        self._popover_kapat_ve_odaklan()

        self._durum("📝 Flow promptu yazılıyor ve gönderiliyor...")
        kutu = self._prompt_kutusunu_bul()
        otomatik_gonderildi = False

        try:
            if kutu is not None:
                try:
                    self._overlay_kapat()
                    kutu.scroll_into_view_if_needed(timeout=5000)
                    kutu.click(timeout=8000)
                    time.sleep(0.25)
                    tag = (kutu.evaluate("el => (el.tagName || '').toLowerCase()") or "").strip()
                    if tag == "textarea" or tag == "input":
                        kutu.fill(hazir_prompt, timeout=10000)
                    else:
                        self.page.keyboard.press("Control+A")
                        self.page.keyboard.press("Backspace")
                        self.page.keyboard.insert_text(hazir_prompt)
                    time.sleep(0.4)

                    # 1. Oncelik: Flow gonderme butonu (arrow_forward / Create / Generate / Send / Submit)
                    self._overlay_kapat()
                    uret_btn = self._uret_butonunu_bul()
                    if uret_btn is not None:
                        uret_btn.click(timeout=8000)
                        time.sleep(0.9)
                        if self._gonderim_dogrulandi_mi(kutu, hazir_prompt, mevcut_srcler):
                            otomatik_gonderildi = True

                    # 2. Yedek: ProseMirror kutusu icinden Enter tusu
                    if not otomatik_gonderildi:
                        self._overlay_kapat()
                        kutu.click(timeout=8000)
                        time.sleep(0.15)
                        self.page.keyboard.press("Enter")
                        time.sleep(0.9)
                        if self._gonderim_dogrulandi_mi(kutu, hazir_prompt, mevcut_srcler):
                            otomatik_gonderildi = True

                    # 3. Son yedek: Control+Enter
                    if not otomatik_gonderildi:
                        self.page.keyboard.press("Control+Enter")
                        time.sleep(0.8)
                        if self._gonderim_dogrulandi_mi(kutu, hazir_prompt, mevcut_srcler):
                            otomatik_gonderildi = True

                    if not otomatik_gonderildi:
                        self._uyar(
                            "Prompt yazildi ancak kutunun temizlendigi veya uretimin basladigi dogrulanamadi."
                        )
                except Exception as e:
                    self._uyar(f"Otomatik prompt gonderimi basarisiz ({e}); manuel gonderim yedegine geciliyor.")

            if not otomatik_gonderildi:
                print("\n" + "=" * 72, flush=True)
                print("[MANUEL YEDEK] Flow arayuzu otomatik tetiklenemedi.", flush=True)
                print("Lutfen asagidaki promptu Chrome'daki Flow penceresine yapistirip Uret'e tikla.", flush=True)
                print("Bot yeni video olusur olusmaz otomatik yakalayip kaydedecek!", flush=True)
                print("-" * 72, flush=True)
                print(hazir_prompt, flush=True)
                print("=" * 72 + "\n", flush=True)

            guvenli_min_sn = max(0.0, float(min_uretim_sn))
            baslangic = time.monotonic()
            son_nabiz = baslangic
            son_scroll_sn = 0.0
            gorsel_uyarisi_basildi = False
            while time.monotonic() - baslangic < zaman_asimi_sn:
                time.sleep(2.0)

                kota_mesaji = self.kota_hatasi_kontrol()
                if kota_mesaji:
                    return "KOTA_DOLDU", f"Google Flow kredi / kota uyarisi: {kota_mesaji}"

                gecen = time.monotonic() - baslangic
                if time.monotonic() - son_nabiz >= 25.0:
                    self._durum(f"⏳ Google Flow video üretimi bekleniyor... ({int(gecen)}s / {int(zaman_asimi_sn)}s)")
                    son_nabiz = time.monotonic()
                if gecen < guvenli_min_sn:
                    # Ilk 12 sn icinde DOM'a veya aga dusen her video/thumbnail onceki sahnenin gecikmis / lazy-load sonucudur; yut!
                    anlik_srcler = self._mevcut_video_bilgilerini_al()
                    yeni_eski = anlik_srcler - mevcut_srcler
                    if yeni_eski:
                        mevcut_srcler.update(yeni_eski)
                        self._gorulen_tum_video_urlleri.update(yeni_eski)
                    anlik_gorseller = self._mevcut_gorsel_kart_urllerini_al()
                    yeni_eski_img = anlik_gorseller - onceki_gorsel_srcler
                    if yeni_eski_img:
                        onceki_gorsel_srcler.update(yeni_eski_img)
                        self._gorulen_tum_gorsel_urlleri.update(yeni_eski_img)
                    for _, ag_url in ag_video_adaylari:
                        mevcut_srcler.add(ag_url)
                        self._gorulen_tum_video_urlleri.add(ag_url)
                    ag_video_adaylari.clear()
                    continue

                # gecen >= 16 sn olduktan sonra her ~12 sn'de bir galeriyi nazikce en uste kaydir (lazy-load tetikleme)
                if gecen >= 16.0 and (son_scroll_sn == 0.0 or (gecen - son_scroll_sn) >= 12.0):
                    self._galeri_yukari_kaydir()
                    son_scroll_sn = gecen

                yeni_video = self._yeni_video_bul(mevcut_srcler)
                # DOM'da henuz gorunmese bile ag yanitindan yeni video URL yakalandiysa degerlendir
                if not yeni_video and ag_video_adaylari:
                    for ts, ag_url in reversed(ag_video_adaylari):
                        if ts >= baslangic + guvenli_min_sn and ag_url not in mevcut_srcler and ag_url not in self._gorulen_tum_video_urlleri:
                            yeni_video = {
                                "src": ag_url,
                                "width": 0,
                                "height": 0,
                                "duration": 0.0,
                                "readyState": 0,
                                "visible": False,
                                "domIndex": -1,
                            }
                            break

                # YENI KART TETIKLEME: Flow video kartlari hover/tiklama olmadan <img> + ▶ olarak durur!
                # Kart henuz video baglamadiysa kalici kara listeye alma; her 7 sn'de bir yeniden yokla!
                if not yeni_video:
                    yeni_kartlar = self._yeni_grid_kartlarini_bul(
                        onceki_gorsel_srcler,
                        kart_son_yoklama,
                        yoklama_araligi_sn=7.0,
                    )
                    for kart in yeni_kartlar:
                        kart_src = str(kart.get("src") or "").strip()
                        if kart_src:
                            kart_son_yoklama[kart_src] = time.monotonic()
                            kart_yoklama_sayisi[kart_src] = kart_yoklama_sayisi.get(kart_src, 0) + 1
                        tetiklenen_video, dogrudan_mp4 = self._yeni_karttan_video_tetikle(
                            kart=kart,
                            mevcut_srcler=mevcut_srcler,
                            ag_video_adaylari=ag_video_adaylari,
                            baslangic=baslangic,
                            guvenli_min_sn=guvenli_min_sn,
                            yoklama_no=kart_yoklama_sayisi.get(kart_src, 1),
                        )
                        if dogrudan_mp4 is not None and dogrudan_mp4.is_file():
                            self._hazir_indirilen_dosya = dogrudan_mp4
                            if kart_src:
                                self._gorulen_tum_gorsel_urlleri.add(kart_src)
                            boyut_mb = dogrudan_mp4.stat().st_size / (1024 * 1024)
                            return "BASARILI", f"Google Flow videosu karttan doğrudan indirildi ({boyut_mb:.2f} MB, {gecen:.0f}s)"
                        if tetiklenen_video is not None:
                            if kart_src:
                                self._gorulen_tum_gorsel_urlleri.add(kart_src)
                            yeni_video = tetiklenen_video
                            break

                if yeni_video:
                    # Yeni videonun stabilize olmasi ve varsa uretim gostergesinin tamamlanmasi icin kisa bekle
                    time.sleep(1.0)
                    if self._uretim_gostergesi_basladi_mi():
                        for _ in range(2):
                            time.sleep(1.5)
                            if not self._uretim_gostergesi_basladi_mi():
                                break
                    guncel = self._yeni_video_bul(mevcut_srcler) or yeni_video
                    yakalanan_url = str(guncel.get("src") or yeni_video.get("src") or "").strip()
                    if not yakalanan_url or yakalanan_url in mevcut_srcler:
                        continue
                    self._son_bulunan_video_url = yakalanan_url
                    self._son_video_src = yakalanan_url
                    dur_val = float(guncel.get("duration") or 0.0)
                    if dur_val > 0:
                        self.son_video_suresi = dur_val
                    w = int(guncel.get("width") or 0)
                    h = int(guncel.get("height") or 0)
                    boyut_str = f"{w}x{h}" if (w > 0 and h > 0) else "hazir"
                    sure_str = f", {dur_val:.1f}s" if dur_val > 0 else ""
                    return "BASARILI", f"Google Flow videosu olustu ({boyut_str}{sure_str}, {gecen:.0f}s)"

                # Tani: Birden fazla yoklamaya ragmen henuz video gelmediyse tek seferlik bilgi bas (ama yoklamaya devam et!)
                if not gorsel_uyarisi_basildi and gecen >= 45.0 and kart_son_yoklama:
                    if not self._uretim_gostergesi_basladi_mi():
                        gorsel_uyarisi_basildi = True
                        self._uyar(
                            f"Grid'de {len(kart_son_yoklama)} yeni kart yoklandı; video henüz yükleniyor olabilir — her 7 sn'de bir tekrar yoklanıyor..."
                        )

            return "HATA", f"{zaman_asimi_sn} saniye icinde Google Flow videosu olusmadi."
        finally:
            try:
                self.page.remove_listener("response", _ag_yaniti_izle)
            except Exception:
                pass

    def _son_video_locator(self):
        assert self.page is not None
        videos = self.page.locator("video")
        sayi = videos.count()
        for i in range(sayi - 1, -1, -1):
            loc = videos.nth(i)
            try:
                if self._son_video_src:
                    src = loc.evaluate(
                        "v => v.currentSrc || v.src || (v.querySelector('source') ? v.querySelector('source').src : '')"
                    )
                    if src == self._son_video_src:
                        try:
                            loc.scroll_into_view_if_needed(timeout=1500)
                        except Exception:
                            pass
                        return loc
                elif loc.is_visible():
                    return loc
            except Exception:
                continue
        if sayi > 0:
            return videos.last
        return None

    def _son_video_url_al(self) -> Tuple[Optional[str], float]:
        """Sayfadaki hedef veya en son gorunur gecerli <video> ogesinin gercek URL'sini ve suresini doner."""
        assert self.page is not None
        try:
            bilgi = self.page.evaluate(
                """(hedefSrc) => {
                    const videos = Array.from(document.querySelectorAll('video'));
                    const getSrc = (v) => v.currentSrc || v.src || (v.querySelector('source') ? v.querySelector('source').src : '');
                    const isVisible = (v) => {
                        const r = v.getBoundingClientRect();
                        const st = window.getComputedStyle(v);
                        return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
                    };
                    let secilen = null;
                    if (hedefSrc) {
                        for (let i = videos.length - 1; i >= 0; i--) {
                            if (getSrc(videos[i]) === hedefSrc) {
                                secilen = videos[i];
                                break;
                            }
                        }
                    }
                    if (!secilen) {
                        for (let i = videos.length - 1; i >= 0; i--) {
                            const s = getSrc(videos[i]);
                            if (s && isVisible(videos[i])) {
                                secilen = videos[i];
                                break;
                            }
                        }
                    }
                    if (!secilen) {
                        for (let i = videos.length - 1; i >= 0; i--) {
                            if (getSrc(videos[i])) {
                                secilen = videos[i];
                                break;
                            }
                        }
                    }
                    const src = (secilen ? getSrc(secilen) : '') || hedefSrc || '';
                    const dur = secilen && Number.isFinite(secilen.duration) ? secilen.duration : 0;
                    return { src, duration: dur };
                }""",
                self._son_video_src,
            )
            if isinstance(bilgi, dict):
                url = str(bilgi.get("src") or "").strip() or None
                dur = float(bilgi.get("duration") or 0.0)
                return url, dur
        except Exception:
            pass
        return (self._son_video_src or None), 0.0

    @staticmethod
    def _gecerli_video_baytlari_mi(ham_bayt: bytes, content_type: str = "") -> bool:
        if not ham_bayt or len(ham_bayt) <= 50_000:
            return False
        ct = (content_type or "").lower()
        mp4_imza = b"ftyp" in ham_bayt[:32]
        webm_imza = ham_bayt[:4] == b"\x1a\x45\xdf\xa3"
        return ct.startswith("video/") or mp4_imza or webm_imza

    def _video_url_kaydedildi_olarak_isaretle(self, video_url: Optional[str]) -> None:
        """Indirilen URL'yi ve DOM'daki mevcut eszamanli video/kart varyasyonlarini gorulen kumesine isler."""
        if video_url:
            self._gorulen_tum_video_urlleri.add(video_url)
        try:
            if self.page is not None:
                self._gorulen_tum_video_urlleri.update(self._mevcut_video_bilgilerini_al())
                self._gorulen_tum_gorsel_urlleri.update(self._mevcut_gorsel_kart_urllerini_al())
        except Exception:
            pass
        self._son_bulunan_video_url = None
        self._son_video_src = None
        self._hazir_indirilen_dosya = None

    def son_videoyu_kaydet(self, hedef_taban_yolu: Path) -> Tuple[Path, Optional[str]]:
        """
        Olusturulan son videoyu 3 katmanli CORS-suz stratejiyle .mp4 olarak kaydeder:
          - 0. oncelik: Yeni karttan dogrudan indirilen hazir gecici MP4 varsa dogrudan hedefe tasir.
          - 1. oncelik olarak her zaman prompt_gonder_ve_bekle() tarafindan yakalanan
            `self._son_bulunan_video_url` adresini kullanir (DOM'dan rastgele eski video secmez).
          1. Yontem (En hizli & CORS-suz): http/https URL ise Playwright context.request.get
             (gerekirse Referer: https://labs.google/ basligiyla tekrar dener).
          2. Yontem: Video uzerine hover + Download butonu (expect_download 45sn).
          3. Yontem (Yedek): YALNIZCA blob: URL ise sayfa ici fetch(blob_url) + FileReader.
        """
        assert self.page is not None
        hedef_taban_yolu = Path(hedef_taban_yolu)
        hedef_taban_yolu.parent.mkdir(parents=True, exist_ok=True)
        kayit_yolu = hedef_taban_yolu.with_suffix(".mp4")
        self._durum("💾 Google Flow videosu indiriliyor...")

        try:
            # 0. YONTEM: Kart/modal Download butonu ile zaten indirilmis gecici dosya varsa dogrudan kaydet
            if self._hazir_indirilen_dosya is not None and self._hazir_indirilen_dosya.is_file():
                import shutil
                gecici = self._hazir_indirilen_dosya
                shutil.move(str(gecici), str(kayit_yolu))
                boyut_mb = kayit_yolu.stat().st_size / (1024 * 1024)
                self._video_url_kaydedildi_olarak_isaretle(self._son_bulunan_video_url)
                return kayit_yolu, f"Kart/Modal Download ({boyut_mb:.2f} MB)"

            # 1. ONCELIK: Yakalanan kesin URL'yi kullan (DOM'daki rastgele son eski videoya kayma!)
            if self._son_bulunan_video_url:
                video_url: Optional[str] = self._son_bulunan_video_url
                self._son_video_src = video_url
            else:
                video_url, dom_dur = self._son_video_url_al()
                if dom_dur > 0:
                    self.son_video_suresi = dom_dur

            # 1. YONTEM (En Hizli & CORS-suz): Playwright APIRequestContext (oturum cerezleriyle, CORS muaf)
            if video_url and (video_url.startswith("http://") or video_url.startswith("https://")):
                denemeler = [
                    ("dogrudan", None),
                    ("flow.google.com Referer", {"Referer": "https://flow.google.com/", "Origin": "https://flow.google.com"}),
                    ("labs.google Referer", {"Referer": "https://labs.google/", "Origin": "https://labs.google"}),
                ]
                for etiket, ek_basliklar in denemeler:
                    try:
                        if ek_basliklar:
                            resp = self.page.context.request.get(
                                video_url, headers=ek_basliklar, timeout=60000
                            )
                        else:
                            resp = self.page.context.request.get(video_url, timeout=60000)
                        if resp.status == 200:
                            ham_bayt = resp.body()
                            ct = str(resp.headers.get("content-type") or "")
                            if self._gecerli_video_baytlari_mi(ham_bayt, ct):
                                kayit_yolu.write_bytes(ham_bayt)
                                boyut_mb = len(ham_bayt) / (1024 * 1024)
                                self._video_url_kaydedildi_olarak_isaretle(video_url)
                                return kayit_yolu, f"CORS-suz APIRequestContext ({etiket}, {boyut_mb:.2f} MB)"
                            self._uyar(
                                f"context.request.get ({etiket}) gecersiz video yaniti dondu "
                                f"(boyut={len(ham_bayt)} B, content-type={ct or 'yok'})."
                            )
                        else:
                            self._uyar(f"context.request.get ({etiket}) HTTP {resp.status} dondu.")
                    except Exception as e:
                        self._uyar(f"context.request.get ({etiket}) basarisiz: {e}")

            # 2. YONTEM: Video uzerine hover + Download butonu (expect_download 45 saniye)
            try:
                self._overlay_kapat()
                son_video = self._son_video_locator()
                if son_video is not None:
                    son_video.scroll_into_view_if_needed(timeout=5000)
                    son_video.hover(timeout=5000)
                    time.sleep(0.7)

                dl_adaylari = self.page.locator(
                    'button[aria-label*="Download" i], '
                    'button[mattooltip*="Download" i], '
                    'button[data-test-id*="download" i], '
                    'button:has-text("download"), '
                    'button:has(mat-icon:has-text("download")), '
                    'a[download]'
                )

                dl_btn = None
                for i in range(dl_adaylari.count() - 1, -1, -1):
                    aday = dl_adaylari.nth(i)
                    try:
                        if aday.is_visible() and aday.is_enabled():
                            dl_btn = aday
                            break
                    except Exception:
                        continue

                if dl_btn is not None:
                    try:
                        with self.page.expect_download(timeout=45000) as dl_info:
                            dl_btn.click(timeout=8000)
                            # Flow bazen kalite alt menusu acabilir (Original 720p / Upscaled 1080p)
                            time.sleep(0.6)
                            kalite_opt = self.page.locator(
                                "[role='menuitem'], [role='option'], button"
                            ).filter(has_text=re.compile(r"Original|1080p|720p|MP4|Video", re.I))
                            if kalite_opt.count() > 0 and kalite_opt.first.is_visible():
                                kalite_opt.first.click(timeout=6000)
                        download = dl_info.value
                        download.save_as(str(kayit_yolu))
                        if kayit_yolu.exists() and kayit_yolu.stat().st_size > 50_000:
                            boyut_mb = kayit_yolu.stat().st_size / (1024 * 1024)
                            self._video_url_kaydedildi_olarak_isaretle(video_url)
                            return kayit_yolu, f"Flow Download butonu ({boyut_mb:.2f} MB)"
                    except Exception as e:
                        self._uyar(f"Flow Download butonu ile indirme basarisiz: {e}")
                    finally:
                        self._overlay_kapat()
            except Exception:
                pass

            # 3. YONTEM (Yedek — YALNIZCA blob: URL ise; cross-origin https:// icin asla CORS'lu tarayici fetch kullanma!)
            if video_url and video_url.startswith("blob:"):
                veri = self.page.evaluate(
                    """async (blobUrl) => {
                        const ctrl = new AbortController();
                        const timer = setTimeout(() => ctrl.abort(), 20000);
                        try {
                            const res = await fetch(blobUrl, { signal: ctrl.signal });
                            if (!res.ok) throw new Error('Blob HTTP ' + res.status);
                            const blob = await res.blob();
                            const reader = new FileReader();
                            const dataUrl = await new Promise((resolve, reject) => {
                                reader.onloadend = () => resolve(reader.result);
                                reader.onerror = reject;
                                reader.readAsDataURL(blob);
                            });
                            return {
                                dataUrl,
                                size: blob.size || 0,
                                mime: blob.type || 'video/mp4'
                            };
                        } finally {
                            clearTimeout(timer);
                        }
                    }""",
                    video_url,
                )

                if veri and veri.get("dataUrl"):
                    _, b64_data = str(veri["dataUrl"]).split(",", 1)
                    ham_bayt = base64.b64decode(b64_data)
                    if self._gecerli_video_baytlari_mi(ham_bayt, str(veri.get("mime") or "")):
                        kayit_yolu.write_bytes(ham_bayt)
                        boyut_mb = len(ham_bayt) / (1024 * 1024)
                        self._video_url_kaydedildi_olarak_isaretle(video_url)
                        return kayit_yolu, f"Blob video kaydi ({boyut_mb:.2f} MB)"

            raise RuntimeError(
                f"Google Flow videosu kaydedilemedi (URL: {(video_url or 'bulunamadi')[:120]})."
            )
        finally:
            if self._detay_modali_acik:
                self._detay_modalini_kapat()

    def son_gorseli_kaydet(self, hedef_taban_yolu: Path) -> Tuple[Path, Optional[str]]:
        """Ortak surucu arayuzu uyumlulugu icin son_videoyu_kaydet takma adi."""
        return self.son_videoyu_kaydet(hedef_taban_yolu)
