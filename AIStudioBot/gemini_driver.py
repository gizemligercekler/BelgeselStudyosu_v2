import base64
import re
import time
from pathlib import Path
from typing import Optional, Set, Tuple

from playwright.sync_api import Browser, Page, Playwright, sync_playwright

from fallback_policy import (
    GECICI_HATA_BEKLEMELERI_SN,
    GEMINI_BASARI_SONRASI_BEKLEME_SN,
    RATE_LIMIT_PATTERNS,
    gecici_hata_tespit_et,
    gemini_web_prompt_hazirla,
    kota_hatasi_tespit_et,
)


class GeminiDriver:
    GEMINI_APP_URL = "https://gemini.google.com/app"
    TAM_EKRAN_EKI = "full-frame edge-to-edge photograph"
    MIN_GECERLI_BAYT = 10_000

    KOTA_IFADELERI = list(RATE_LIMIT_PATTERNS)

    def __init__(self, debug_url: str = "http://127.0.0.1:9222"):
        self.debug_url = debug_url
        self.pw: Optional[Playwright] = None
        self.browser: Optional[Browser] = None
        self.page: Optional[Page] = None
        self.aktif_cozunurluk: str = "2K"
        self.aktif_oran: str = "16:9"
        self._son_uretilen_src: Optional[str] = None

    def _oturum_acik_mi(self, bekleme_sn: float = 6.0) -> Tuple[bool, str]:
        """
        gemini.google.com sayfasinda Google oturumunun acik olup olmadigini denetler.
        Giris ekranina yonlendirildiyse veya prompt kutusu yokken 'Sign in / Oturum ac'
        butonu gorunuyorsa False doner.
        """
        assert self.page is not None
        bitis = time.monotonic() + max(1.0, bekleme_sn)
        while time.monotonic() < bitis:
            url_kucuk = (self.page.url or "").lower()
            if (
                "accounts.google.com" in url_kucuk
                or "servicelogin" in url_kucuk
                or "/signin" in url_kucuk
            ):
                return False, f"Google giriş sayfasına yönlendirildi ({self.page.url})"

            try:
                durum = self.page.evaluate(
                    """() => {
                        const promptSel = [
                            "div.ql-editor[contenteditable='true']",
                            "rich-textarea [contenteditable='true']",
                            "rich-textarea",
                            "[role='textbox'][contenteditable='true']",
                            "[contenteditable='true']",
                            "textarea"
                        ];
                        let promptVar = false;
                        for (const s of promptSel) {
                            const els = document.querySelectorAll(s);
                            for (const el of els) {
                                const rect = el.getBoundingClientRect();
                                if (rect.width > 40 && rect.height > 15) {
                                    promptVar = true;
                                    break;
                                }
                            }
                            if (promptVar) break;
                        }
                        const signInLink = Array.from(document.querySelectorAll('a, button')).find(el => {
                            const href = (el.getAttribute('href') || '').toLowerCase();
                            const txt = (el.innerText || el.getAttribute('aria-label') || '').trim().toLowerCase();
                            const rect = el.getBoundingClientRect();
                            if (rect.width < 20 || rect.height < 15) return false;
                            if (href.includes('accounts.google.com/servicelogin')) return true;
                            return txt === 'sign in' || txt === 'oturum aç' || txt === 'oturum ac' || txt === 'giriş yap' || txt === 'giris yap';
                        });
                        return {
                            promptVar,
                            signInGorunur: Boolean(signInLink)
                        };
                    }"""
                )
            except Exception:
                durum = {"promptVar": False, "signInGorunur": False}

            if durum.get("signInGorunur") and not durum.get("promptVar"):
                return False, "Gemini Web sayfasında 'Sign in / Oturum aç' butonu görünüyor ve sohbet kutusu yok"
            if durum.get("promptVar"):
                if durum.get("signInGorunur"):
                    # Misafir modda da sohbet kutusu cikabilir; uyari ver ama akisi bozma
                    self._durum(
                        "[AIStudioBot] [Gemini Web] ⚠️ Oturum açılmamış misafir görünümü tespit edildi; PRO hesap girişi önerilir."
                    )
                return True, "ok"
            time.sleep(0.5)

        return True, "timeout_proceed"

    def baglan(self) -> None:
        if self.pw is not None:
            self.kapat(sekmeyi_kapat=False)
        self.pw = sync_playwright().start()
        try:
            try:
                self.browser = self.pw.chromium.connect_over_cdp(self.debug_url)
            except Exception as e:
                raise RuntimeError(
                    "Acik Chrome'a baglanilamadi! Once 'chrome_baslat.bat' dosyasini calistirdigindan emin ol."
                ) from e

            # Acik sekmelerde gemini.google.com ara
            self.page = None
            for context in self.browser.contexts:
                for p in context.pages:
                    if "gemini.google.com" in (p.url or ""):
                        self.page = p
                        break
                if self.page:
                    break

            # Acik Gemini sekmesi yoksa mevcut oturumlu Chrome'da otomatik yeni sekme ac
            if not self.page:
                if not self.browser.contexts:
                    raise RuntimeError("Acik Chrome profili bulunamadi!")
                self.page = self.browser.contexts[0].new_page()
                self.page.goto(self.GEMINI_APP_URL, wait_until="domcontentloaded", timeout=30000)
            elif "/app" not in (self.page.url or "").lower():
                self.page.goto(self.GEMINI_APP_URL, wait_until="domcontentloaded", timeout=30000)

            self.page.set_default_timeout(12000)
            self.page.set_default_navigation_timeout(25000)
            self.page.bring_to_front()

            oturum_acik, oturum_notu = self._oturum_acik_mi(bekleme_sn=6.0)
            if not oturum_acik:
                self._durum(
                    "[AIStudioBot] [Gemini Web] ⚠️ Oturum/giriş yapılmamış! "
                    f"({oturum_notu}) Lütfen Chrome (9222) tarayıcısında {self.GEMINI_APP_URL} adresine PRO hesabınızla giriş yapın."
                )
                raise RuntimeError(
                    f"Gemini Web oturumu açık değil ({oturum_notu})."
                )
            self._durum("[AIStudioBot] [Gemini Web] ✅ gemini.google.com oturumu hazır.")
        except Exception:
            self.kapat(sekmeyi_kapat=False)
            raise

    @staticmethod
    def _durum(mesaj: str) -> None:
        print(mesaj, flush=True)

    def sayfayi_zorla_yenile(self) -> None:
        assert self.page is not None
        self._durum("🔄 Gemini Web sayfası zorla yenileniyor (kurtarma)...")
        try:
            self.page.goto("https://gemini.google.com/app", wait_until="domcontentloaded", timeout=20000)
        except Exception:
            self.page.reload(wait_until="domcontentloaded", timeout=20000)
        time.sleep(1.5)

    def _sekmeyi_temiz_kapat(self) -> None:
        """
        Gemini Web calisma sekmesini gorev bitiminde temizce kapatir (arkada zombi sekme birikmez).
        Eger Chrome penceresindeki tek sekme buysa once temiz bir `about:blank` sekmesi acar,
        ardindan calisma sekmesini `page.close()` ile kapatir.
        """
        page = self.page
        if page is None:
            return
        try:
            ctx = getattr(page, "context", None)
            if ctx is None and self.browser is not None:
                contexts = getattr(self.browser, "contexts", None) or []
                ctx = contexts[0] if contexts else None
            if ctx is not None:
                mevcut_sayfalar = list(getattr(ctx, "pages", []) or [])
                if len(mevcut_sayfalar) <= 1:
                    try:
                        bos = ctx.new_page()
                        bos.goto("about:blank")
                    except Exception:
                        pass
            page.close()
        except Exception:
            pass

    def kapat(self, sekmeyi_kapat: bool = True) -> None:
        if sekmeyi_kapat and self.page is not None:
            self._sekmeyi_temiz_kapat()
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
        Gemini Web icin promptu temizler ve 16:9 yatay belgesel formati
        ('Wide 16:9 horizontal widescreen composition', gereksiz metin/cerceve olmadan)
        ekleyerek hazirlar.
        """
        return gemini_web_prompt_hazirla(
            prompt,
            en_boy_orani=self.aktif_oran,
            cozunurluk=self.aktif_cozunurluk,
        )

    def _prompt_kutusunu_bul(self):
        assert self.page is not None
        adaylar = [
            self.page.locator("div.ql-editor[contenteditable='true']"),
            self.page.locator("rich-textarea [contenteditable='true']"),
            self.page.locator("[role='textbox'][contenteditable='true']"),
            self.page.locator("[contenteditable='true']"),
            self.page.locator("textarea"),
        ]
        for loc in adaylar:
            try:
                if loc.count() > 0 and loc.first.is_visible():
                    return loc.first
            except Exception:
                continue
        raise RuntimeError("Gemini prompt giris kutusu bulunamadi.")

    def _yeni_sohbet_ac(self) -> None:
        assert self.page is not None

        # 1. Yontem: Ekranda 'New chat' / 'Yeni sohbet' butonu varsa tikla
        yeni_adaylar = [
            self.page.locator('a[href="/app"], a[href="https://gemini.google.com/app"]'),
            self.page.locator(
                'button[aria-label*="New chat" i], a[aria-label*="New chat" i], '
                'button[aria-label*="Yeni sohbet" i], a[aria-label*="Yeni sohbet" i]'
            ),
            self.page.locator('[data-test-id="new-chat-button"]'),
        ]
        for loc in yeni_adaylar:
            try:
                if loc.count() > 0 and loc.first.is_visible():
                    loc.first.click(timeout=6000)
                    time.sleep(1.2)
                    if self.page.locator("model-response, user-query").count() == 0:
                        return
            except Exception:
                continue

        # 2. Yontem: Dogrudan temiz sohbet adresine git
        if "/app/" in (self.page.url or "") or self.page.locator("model-response, user-query").count() > 0:
            self.page.goto(self.GEMINI_APP_URL, wait_until="domcontentloaded", timeout=20000)

    def _model_butonunu_bul(self):
        assert self.page is not None
        aday = self.page.locator("button").filter(
            has_text=re.compile(r"\b(Neon|Hydrogen|Carbon|Auto)\b", re.I)
        )
        if aday.count() > 0:
            for i in range(aday.count()):
                btn = aday.nth(i)
                try:
                    if btn.is_visible():
                        return btn
                except Exception:
                    continue
        return None

    def _neon_medium_kontrol_et(self) -> None:
        """
        Gemini model secicisinin 'Neon Medium' oldugundan emin olur.
        Zaten Neon Medium ise hic dokunmaz.
        """
        assert self.page is not None
        btn = self._model_butonunu_bul()
        if btn is None:
            return

        metin = btn.inner_text().strip().lower()
        if "neon" in metin and "medium" in metin:
            return

        # 1) Neon secili degilse 4 Neon (Deeper analysis) sec
        if "neon" not in metin:
            btn.click()
            time.sleep(0.5)
            neon_secenek = self.page.locator("button, [role='menuitem'], [role='option'], div").filter(
                has_text=re.compile(r"Deeper analysis|4\s*Neon", re.I)
            ).last
            try:
                neon_secenek.wait_for(state="visible", timeout=4000)
                neon_secenek.click()
                time.sleep(0.6)
            except Exception:
                self.page.keyboard.press("Escape")

        # 2) Thinking level Medium degilse Medium sec
        btn = self._model_butonunu_bul()
        if btn is None:
            return
        metin = btn.inner_text().strip().lower()
        if "medium" in metin:
            return

        try:
            btn.click()
            time.sleep(0.5)
            thinking_btn = self.page.get_by_text(re.compile(r"^\s*Thinking level\s*$", re.I)).first
            thinking_btn.wait_for(state="visible", timeout=4000)
            thinking_btn.hover()
            time.sleep(0.4)

            medium_opt = self.page.locator("button, [role='menuitem'], [role='option'], div").filter(
                has_text=re.compile(r"Balanced depth|^\s*Medium\s*$", re.I)
            ).last
            if not medium_opt.is_visible():
                thinking_btn.click()
                time.sleep(0.4)

            medium_opt.wait_for(state="visible", timeout=4000)
            medium_opt.click()
            time.sleep(0.5)
        except Exception:
            try:
                self.page.keyboard.press("Escape")
            except Exception:
                pass

    def _aspect_ratio_butonu_bul(self):
        assert self.page is not None
        aday = self.page.locator("button, [role='button']").filter(
            has_text=re.compile(r"Aspect ratio|En boy oran", re.I)
        )
        for i in range(aday.count()):
            btn = aday.nth(i)
            try:
                if btn.is_visible():
                    return btn
            except Exception:
                continue
        return None

    def _images_aracini_sec(self) -> bool:
        """
        'Images' / 'Gorseller' arac chip'i secili degilse secer. Zaten seciliyse
        (veya 'Aspect ratio' menusu gorunuyorsa) dokunmaz. Hata firlatmaz.
        """
        assert self.page is not None
        try:
            if self._aspect_ratio_butonu_bul() is not None:
                return True
            aday = self.page.locator("button, [role='button'], [role='menuitem']").filter(
                has_text=re.compile(r"^\s*(Images?|Görseller|Gorseller|Create images?|Resim oluştur)\s*$", re.I)
            )
            for i in range(aday.count()):
                btn = aday.nth(i)
                try:
                    if not btn.is_visible():
                        continue
                    secili = btn.evaluate(
                        """el => el.getAttribute('aria-pressed') === 'true'
                            || el.getAttribute('aria-checked') === 'true'
                            || el.getAttribute('aria-selected') === 'true'
                            || /(^|\\s)(selected|active|is-selected)(\\s|$)/.test(el.className || '')"""
                    )
                    if secili:
                        return True
                    btn.click(timeout=4000)
                    time.sleep(0.8)
                    return True
                except Exception:
                    continue
        except Exception:
            pass
        return False

    def _aspect_ratio_16_9_sec(self) -> bool:
        """
        'Aspect ratio' / 'En boy orani' acilir menusunden 16:9 secer. Menu yoksa
        veya secenek bulunamazsa cokmeden False doner (prompttaki 16:9 yeterli).
        """
        assert self.page is not None
        try:
            btn = self._aspect_ratio_butonu_bul()
            if btn is None:
                return False
            if "16:9" in (btn.inner_text() or ""):
                return True
            btn.click(timeout=4000)
            time.sleep(0.6)
            secenek = self.page.locator(
                "[role='menuitem'], [role='option'], [role='menuitemradio'], button, li, div[mat-menu-item]"
            ).filter(has_text=re.compile(r"16\s*:\s*9"))
            for i in range(secenek.count()):
                s = secenek.nth(i)
                try:
                    if s.is_visible():
                        s.click(timeout=4000)
                        time.sleep(0.6)
                        return True
                except Exception:
                    continue
            self.page.keyboard.press("Escape")
        except Exception:
            try:
                self.page.keyboard.press("Escape")
            except Exception:
                pass
        return False

    def sayfayi_yenile_ve_hazirla(
        self,
        cozunurluk: str = "2K",
        en_boy_orani: str = "16:9",
        hazirlik_zaman_asimi_sn: float = 25.0,
    ) -> None:
        assert self.page is not None
        baslangic = time.monotonic()

        def _sure_kontrol(adim: str) -> float:
            kalan = hazirlik_zaman_asimi_sn - (time.monotonic() - baslangic)
            if kalan <= 0:
                raise TimeoutError(
                    f"Gemini Web hazırlık süresi ({int(hazirlik_zaman_asimi_sn)} sn) aşıldı ({adim})."
                )
            return kalan

        self.aktif_cozunurluk = cozunurluk.upper()
        self.aktif_oran = en_boy_orani

        self._durum("🔄 Gemini yeni sohbet hazırlanıyor...")
        self.page.bring_to_front()
        self._yeni_sohbet_ac()
        kalan_sn = _sure_kontrol("yeni sohbet")

        # Prompt kutusu gorunene kadar bekle
        self._durum("⏳ Gemini prompt kutusu bekleniyor...")
        self.page.locator(
            "div.ql-editor[contenteditable='true'], rich-textarea [contenteditable='true'], "
            "[role='textbox'][contenteditable='true'], [contenteditable='true'], textarea"
        ).first.wait_for(
            state="visible",
            timeout=int(max(4.0, min(15.0, kalan_sn)) * 1000),
        )
        time.sleep(0.6)
        _sure_kontrol("prompt kutusu")

        self._durum(f"⚙️ Gemini model ve ayar ({self.aktif_cozunurluk}) kontrol ediliyor...")
        try:
            self._neon_medium_kontrol_et()
        except Exception:
            pass
        _sure_kontrol("model kontrolü")

        self._durum("🖼️ Gemini 'Images' aracı ve 'Aspect ratio → 16:9' kontrol ediliyor...")
        try:
            self._images_aracini_sec()
            self._aspect_ratio_16_9_sec()
        except Exception:
            pass

    def _mevcut_resim_srclerini_al(self) -> Set[str]:
        assert self.page is not None
        return set(
            self.page.evaluate(
                """() => Array.from(document.querySelectorAll('img'))
                    .map(img => img.src || '')
                    .filter(Boolean)"""
            )
        )

    def _uretim_devam_ediyor_mu(self) -> bool:
        assert self.page is not None
        try:
            stop_btn = self.page.locator(
                'button[aria-label*="Stop" i], button[aria-label*="Durdur" i], '
                'button[mattooltip*="Stop" i], button[mattooltip*="Durdur" i]'
            )
            if stop_btn.count() > 0 and stop_btn.first.is_visible():
                return True
        except Exception:
            pass
        return False

    def _hata_metinlerini_al(self):
        assert self.page is not None
        try:
            return self.page.evaluate(
                """() => {
                    const seciciler = [
                        '[role="alert"]',
                        '[role="status"]',
                        'mat-snack-bar-container',
                        '.mat-mdc-snack-bar-container',
                        '.cdk-overlay-container',
                        '.mat-mdc-dialog-container',
                        'mat-dialog-container',
                        '[class*="error" i]',
                        'model-response'
                    ];
                    const sonuc = [];
                    const gorulen = new Set();
                    for (const s of seciciler) {
                        document.querySelectorAll(s).forEach(el => {
                            if (el.closest('rich-textarea, textarea, [contenteditable="true"], user-query')) {
                                return;
                            }
                            const t = (el.innerText || '').trim();
                            if (t && t.length < 1200 && !gorulen.has(t)) {
                                gorulen.add(t);
                                sonuc.push(t);
                            }
                        });
                    }
                    return sonuc;
                }"""
            )
        except Exception:
            return None

    def kota_hatasi_kontrol(self) -> Optional[str]:
        metinler = self._hata_metinlerini_al()
        if metinler is None:
            return None
        return kota_hatasi_tespit_et(metinler, ekstra_ifadeler=self.KOTA_IFADELERI)

    def gecici_hata_kontrol(self) -> Optional[str]:
        """Kota olmayan gecici Gemini hatasi ('I encountered an error...') var mi?"""
        metinler = self._hata_metinlerini_al()
        if metinler is None:
            return None
        if kota_hatasi_tespit_et(metinler, ekstra_ifadeler=self.KOTA_IFADELERI):
            return None
        return gecici_hata_tespit_et(metinler)

    def _tekrar_dene_butonuna_tikla(self) -> bool:
        """Yanitta 'Try again' / 'Redo' / 'Yeniden dene' butonu varsa tiklar."""
        assert self.page is not None
        try:
            aday = self.page.locator("button, [role='button']").filter(
                has_text=re.compile(r"^\s*(Try again|Redo|Retry|Yeniden dene|Tekrar dene)\s*$", re.I)
            )
            if aday.count() == 0:
                aday = self.page.locator(
                    'button[aria-label*="Try again" i], button[aria-label*="Redo" i], '
                    'button[aria-label*="Yeniden dene" i], button[aria-label*="Tekrar dene" i]'
                )
            for i in range(aday.count() - 1, -1, -1):
                btn = aday.nth(i)
                if btn.is_visible():
                    btn.click(timeout=5000)
                    return True
        except Exception:
            pass
        return False

    def prompt_gonder_ve_bekle(self, prompt: str, zaman_asimi_sn: int = 120) -> Tuple[str, str]:
        """
        Donus: (durum, mesaj) -> "BASARILI" | "KOTA_DOLDU" | "HATA"
        Gecici Gemini hatasinda (12s -> 20s bekleme) 'Try again' butonu veya yeni
        sohbetle toplam 3 deneme yapar. Basarili gorselden sonra 8s nefes araligi.
        """
        beklemeler = list(GECICI_HATA_BEKLEMELERI_SN)
        toplam_deneme = len(beklemeler) + 1
        durum, mesaj = "HATA", "Gemini yaniti alinamadi."

        for deneme in range(1, toplam_deneme + 1):
            if deneme == 1:
                durum, mesaj = self._tek_deneme_gonder_ve_bekle(prompt, zaman_asimi_sn)
            else:
                bekleme = beklemeler[deneme - 2]
                self._durum(
                    f"⏳ Gemini geçici hata — {bekleme}s bekleniyor, deneme {deneme}/{toplam_deneme}..."
                )
                time.sleep(bekleme)
                if self._tekrar_dene_butonuna_tikla():
                    self._durum("🔁 Gemini 'Try again' butonuna tıklandı.")
                    durum, mesaj = self._yanit_bekle(self._mevcut_resim_srclerini_al(), zaman_asimi_sn)
                else:
                    try:
                        self.sayfayi_yenile_ve_hazirla(
                            cozunurluk=self.aktif_cozunurluk,
                            en_boy_orani=self.aktif_oran,
                        )
                    except Exception as e:
                        durum, mesaj = "HATA", f"Gemini yeni sohbet hazirlanamadi: {e}"
                        continue
                    durum, mesaj = self._tek_deneme_gonder_ve_bekle(prompt, zaman_asimi_sn)

            if durum != "GECICI_HATA":
                break

        if durum == "GECICI_HATA":
            durum = "HATA"
        if durum == "BASARILI":
            time.sleep(GEMINI_BASARI_SONRASI_BEKLEME_SN)
        return durum, mesaj

    def _tek_deneme_gonder_ve_bekle(self, prompt: str, zaman_asimi_sn: int) -> Tuple[str, str]:
        assert self.page is not None

        hazir_prompt = self._promptu_hazirla(prompt)
        onceki_srcler = self._mevcut_resim_srclerini_al()
        self._son_uretilen_src = None

        self._durum("📝 Gemini promptu yazılıyor ve gönderiliyor...")
        kutu = self._prompt_kutusunu_bul()
        kutu.click(timeout=8000)
        time.sleep(0.2)
        self.page.keyboard.press("Control+A")
        self.page.keyboard.press("Backspace")
        self.page.keyboard.insert_text(hazir_prompt)
        time.sleep(0.4)

        # Gonder butonuna tikla (EN + TR) veya Enter'a bas
        gonder_btn = self.page.locator(
            'button[aria-label*="Send" i], '
            'button[aria-label*="Gönder" i], '
            'button[aria-label*="Gonder" i], '
            'button.send-button, '
            'button[data-test-id*="send" i], '
            'button[mattooltip*="Send" i], '
            'button[mattooltip*="Gönder" i]'
        ).last
        if gonder_btn.count() > 0 and gonder_btn.is_visible() and gonder_btn.is_enabled():
            gonder_btn.click(timeout=8000)
        else:
            self.page.keyboard.press("Enter")

        return self._yanit_bekle(onceki_srcler, zaman_asimi_sn)

    def _yanit_bekle(self, onceki_srcler: Set[str], zaman_asimi_sn: int) -> Tuple[str, str]:
        assert self.page is not None
        self._son_uretilen_src = None
        baslangic = time.monotonic()
        son_nabiz = baslangic
        uretim_basladi_goruldu = False
        bitti_sayaci = 0

        while time.monotonic() - baslangic < zaman_asimi_sn:
            time.sleep(1.5)
            gecen = time.monotonic() - baslangic
            if time.monotonic() - son_nabiz >= 20.0:
                self._durum(f"⏳ Gemini görsel üretimi bekleniyor... ({int(gecen)}s / {int(zaman_asimi_sn)}s)")
                son_nabiz = time.monotonic()

            kota_mesaji = self.kota_hatasi_kontrol()
            if kota_mesaji:
                return "KOTA_DOLDU", f"Gemini kota / limit uyarisi: {kota_mesaji}"

            if self._uretim_devam_ediyor_mu():
                uretim_basladi_goruldu = True
                bitti_sayaci = 0
                continue

            try:
                yeni_gorsel = self.page.evaluate(
                    """(oncekiler) => {
                        const oncekiSet = new Set(oncekiler);
                        const imgs = Array.from(document.querySelectorAll('img'));
                        let enBuyuk = null;
                        for (const img of imgs) {
                            const src = img.src || '';
                            if (!src || oncekiSet.has(src)) continue;
                            if (src.includes('googleusercontent.com/a/') || src.includes('gstatic.com/images/branding')) continue;
                            if (img.complete && img.naturalWidth >= 300 && img.naturalHeight >= 200) {
                                const alan = img.naturalWidth * img.naturalHeight;
                                if (!enBuyuk || alan >= enBuyuk.alan) {
                                    enBuyuk = { width: img.naturalWidth, height: img.naturalHeight, src, alan };
                                }
                            }
                        }
                        return enBuyuk;
                    }""",
                    list(onceki_srcler),
                )
            except Exception:
                yeni_gorsel = None

            if not yeni_gorsel:
                gecici = self.gecici_hata_kontrol()
                if gecici:
                    return "GECICI_HATA", f"Gemini geçici hata: {gecici}"

            if yeni_gorsel:
                self._son_uretilen_src = str(yeni_gorsel.get("src") or "") or None
                time.sleep(1.2)
                return "BASARILI", f"Gemini gorseli olustu ({yeni_gorsel['width']}x{yeni_gorsel['height']})"

            if uretim_basladi_goruldu:
                bitti_sayaci += 1
                if bitti_sayaci >= 4:
                    kota_mesaji = self.kota_hatasi_kontrol()
                    if kota_mesaji:
                        return "KOTA_DOLDU", f"Gemini kota / limit uyarisi: {kota_mesaji}"
                    gecici = self.gecici_hata_kontrol()
                    if gecici:
                        return "GECICI_HATA", f"Gemini geçici hata: {gecici}"
                    return "HATA", "Gemini yaniti bitirdi ama gorsel olusmadi (metin yaniti veya filtre olabilir)."

        return "HATA", f"{zaman_asimi_sn} saniye icinde gorsel olusmadi."

    @staticmethod
    def _uzanti_tespit(ham_bayt: bytes) -> str:
        if ham_bayt.startswith(b"\x89PNG"):
            return ".png"
        if ham_bayt.startswith(b"\xff\xd8\xff"):
            return ".jpg"
        if ham_bayt[:4] == b"RIFF" and ham_bayt[8:12] == b"WEBP":
            return ".webp"
        return ".jpg"

    def son_gorseli_kaydet(self, hedef_taban_yolu: Path) -> Tuple[Path, Optional[str]]:
        """
        Gemini'da tam cozunurluklu dosyayi almak icin sirayla:
          1) Download / Indir butonu (EN + TR)
          2) CORS-suz Playwright context.request.get ile en buyuk yuksek cozunurluklu <img>
          3) Tarayici ici fetch / canvas yedegi
        """
        assert self.page is not None
        hedef_taban_yolu.parent.mkdir(parents=True, exist_ok=True)
        self._durum("💾 Gemini görseli indiriliyor...")

        # 1. YONTEM (Oncelikli - Tam cozunurluk): Gorselin ustune gelip Download / Indir butonuna tiklamak
        try:
            son_img = self._son_buyuk_img_locator()
            if son_img is not None:
                son_img.scroll_into_view_if_needed(timeout=5000)
                son_img.hover(timeout=5000)
                time.sleep(0.7)

            dl_btn = self.page.locator(
                'button[aria-label*="Download" i], '
                'button[aria-label*="İndir" i], '
                'button[aria-label*="Indir" i], '
                'button[data-test-id*="download" i], '
                'button[mattooltip*="Download" i], '
                'button[mattooltip*="İndir" i], '
                'a[download]'
            ).last

            if dl_btn.count() > 0 and dl_btn.is_visible():
                with self.page.expect_download(timeout=20000) as dl_info:
                    dl_btn.click(timeout=8000)
                download = dl_info.value
                uzanti = Path(download.suggested_filename).suffix.lower() or ".jpg"
                if uzanti == ".jpeg":
                    uzanti = ".jpg"
                kayit_yolu = hedef_taban_yolu.with_suffix(uzanti)
                download.save_as(str(kayit_yolu))
                if kayit_yolu.is_file() and kayit_yolu.stat().st_size > self.MIN_GECERLI_BAYT:
                    return kayit_yolu, "Gemini Download butonu"
        except Exception:
            pass

        # En buyuk yuksek cozunurluklu <img> bilgisini al
        hedef_bilgi = self.page.evaluate(
            """(tercihSrc) => {
                const imgs = Array.from(document.querySelectorAll('img')).filter(img => {
                    const src = img.src || '';
                    if (!src || src.includes('googleusercontent.com/a/') || src.includes('gstatic.com/images/branding')) {
                        return false;
                    }
                    return img.complete && img.naturalWidth >= 300 && img.naturalHeight >= 200;
                });
                if (imgs.length === 0) return null;
                if (tercihSrc) {
                    const eslesen = imgs.find(i => i.src === tercihSrc);
                    if (eslesen) {
                        return { src: eslesen.src, width: eslesen.naturalWidth, height: eslesen.naturalHeight };
                    }
                }
                imgs.sort((a, b) => (b.naturalWidth * b.naturalHeight) - (a.naturalWidth * a.naturalHeight));
                const enBuyuk = imgs[0];
                return { src: enBuyuk.src, width: enBuyuk.naturalWidth, height: enBuyuk.naturalHeight };
            }""",
            self._son_uretilen_src or "",
        )

        # 2. YONTEM (CORS-suz oturumlu Playwright context fetch)
        if hedef_bilgi and str(hedef_bilgi.get("src") or "").startswith(("http://", "https://")):
            try:
                resp = self.page.context.request.get(str(hedef_bilgi["src"]), timeout=20000)
                if resp.ok:
                    ham_bayt = resp.body()
                    if len(ham_bayt) > self.MIN_GECERLI_BAYT and (
                        ham_bayt.startswith(b"\x89PNG")
                        or ham_bayt.startswith(b"\xff\xd8\xff")
                        or (ham_bayt[:4] == b"RIFF" and ham_bayt[8:12] == b"WEBP")
                    ):
                        uzanti = self._uzanti_tespit(ham_bayt)
                        kayit_yolu = hedef_taban_yolu.with_suffix(uzanti)
                        kayit_yolu.write_bytes(ham_bayt)
                        return kayit_yolu, f"Context fetch ({hedef_bilgi['width']}x{hedef_bilgi['height']})"
            except Exception:
                pass

        # 3. YONTEM (Yedek): Tarayici icinden fetch veya canvas ile en buyuk gorseli cekmek
        veri = self.page.evaluate(
            """async (tercihSrc) => {
                const imgs = Array.from(document.querySelectorAll('img'))
                    .filter(img => {
                        const src = img.src || '';
                        if (!src || src.includes('googleusercontent.com/a/') || src.includes('gstatic.com/images/branding')) return false;
                        return img.complete && img.naturalWidth >= 300 && img.naturalHeight >= 200;
                    });
                if (imgs.length === 0) return null;
                let img = tercihSrc ? imgs.find(i => i.src === tercihSrc) : null;
                if (!img) {
                    imgs.sort((a, b) => (b.naturalWidth * b.naturalHeight) - (a.naturalWidth * a.naturalHeight));
                    img = imgs[0];
                }
                const ctrl = new AbortController();
                const timer = setTimeout(() => ctrl.abort(), 15000);
                try {
                    const res = await fetch(img.src, { signal: ctrl.signal });
                    const blob = await res.blob();
                    const reader = new FileReader();
                    const dataUrl = await new Promise((resolve, reject) => {
                        reader.onloadend = () => resolve(reader.result);
                        reader.onerror = reject;
                        reader.readAsDataURL(blob);
                    });
                    return {
                        dataUrl,
                        width: img.naturalWidth,
                        height: img.naturalHeight
                    };
                } catch (_err) {
                    try {
                        const canvas = document.createElement('canvas');
                        canvas.width = img.naturalWidth;
                        canvas.height = img.naturalHeight;
                        const ctx = canvas.getContext('2d');
                        ctx.drawImage(img, 0, 0);
                        return {
                            dataUrl: canvas.toDataURL('image/png'),
                            width: img.naturalWidth,
                            height: img.naturalHeight
                        };
                    } catch (_canvasErr) {
                        return null;
                    }
                } finally {
                    clearTimeout(timer);
                }
            }""",
            self._son_uretilen_src or "",
        )

        if not veri or not veri.get("dataUrl"):
            raise RuntimeError("Kaydedilecek gorsel Gemini sayfasinda bulunamadi!")

        _, b64_data = veri["dataUrl"].split(",", 1)
        ham_bayt = base64.b64decode(b64_data)
        if len(ham_bayt) <= self.MIN_GECERLI_BAYT:
            raise RuntimeError(f"Indirilen Gemini gorseli cok kucuk/bozuk ({len(ham_bayt)} bayt).")

        uzanti = self._uzanti_tespit(ham_bayt)
        kayit_yolu = hedef_taban_yolu.with_suffix(uzanti)
        kayit_yolu.write_bytes(ham_bayt)
        return kayit_yolu, f"Dogrudan kayit ({veri['width']}x{veri['height']})"

    def _son_buyuk_img_locator(self):
        assert self.page is not None
        imgs = self.page.locator("img")
        sayi = imgs.count()
        en_iyi_loc = None
        en_iyi_alan = 0
        for i in range(sayi - 1, -1, -1):
            loc = imgs.nth(i)
            try:
                if not loc.is_visible():
                    continue
                bilgi = loc.evaluate(
                    "el => ({w: el.naturalWidth, h: el.naturalHeight, src: el.src || ''})"
                )
                src = bilgi.get("src") or ""
                if "googleusercontent.com/a/" in src or "gstatic.com/images/branding" in src:
                    continue
                if self._son_uretilen_src and src == self._son_uretilen_src:
                    return loc
                w, h = int(bilgi.get("w") or 0), int(bilgi.get("h") or 0)
                if w >= 300 and h >= 200 and (w * h) > en_iyi_alan:
                    en_iyi_alan = w * h
                    en_iyi_loc = loc
            except Exception:
                continue
        return en_iyi_loc