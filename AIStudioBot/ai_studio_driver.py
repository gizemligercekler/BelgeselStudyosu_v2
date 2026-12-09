import base64
import re
import time
from pathlib import Path
from typing import Optional, Set, Tuple

from playwright.sync_api import Browser, Page, Playwright, sync_playwright

from fallback_policy import (
    AI_STUDIO_FALLBACK_MODEL,
    AI_STUDIO_FALLBACK_MODEL_ID,
    AI_STUDIO_PRIMARY_MODEL,
    AI_STUDIO_PRIMARY_MODEL_ID,
    RATE_LIMIT_PATTERNS,
    kota_hatasi_tespit_et,
)


class AIStudioDriver:
    TAM_EKRAN_EKI = "full-frame edge-to-edge photograph"
    AI_STUDIO_NEW_CHAT_URL = "https://aistudio.google.com/prompts/new_chat"
    PRIMARY_MODEL_LABEL = AI_STUDIO_PRIMARY_MODEL
    PRIMARY_MODEL_ID = AI_STUDIO_PRIMARY_MODEL_ID
    FALLBACK_MODEL_LABEL = AI_STUDIO_FALLBACK_MODEL
    FALLBACK_MODEL_ID = AI_STUDIO_FALLBACK_MODEL_ID
    MODEL_ONCELIK_ZINCIRI = (
        {"label": AI_STUDIO_PRIMARY_MODEL, "id": AI_STUDIO_PRIMARY_MODEL_ID},
        {"label": AI_STUDIO_FALLBACK_MODEL, "id": AI_STUDIO_FALLBACK_MODEL_ID},
    )

    KOTA_IFADELERI = list(RATE_LIMIT_PATTERNS)

    def __init__(self, debug_url: str = "http://127.0.0.1:9222"):
        self.debug_url = debug_url
        self.pw: Optional[Playwright] = None
        self.browser: Optional[Browser] = None
        self.page: Optional[Page] = None
        self.hedef_model_index: int = 0
        self.aktif_model: str = self.PRIMARY_MODEL_LABEL
        self.aktif_model_id: str = self.PRIMARY_MODEL_ID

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

            self.page = None
            for context in self.browser.contexts:
                for p in context.pages:
                    if "aistudio.google.com" in p.url:
                        self.page = p
                        break
                if self.page:
                    break

            if not self.page:
                raise RuntimeError(
                    "Acik Chrome'da AI Studio sekmesi bulunamadi! "
                    "Lutfen aistudio.google.com sayfasini acip Nano Banana 3 (veya yedek Nano Banana 2.1) modelini sec."
                )

            self.page.set_default_timeout(12000)
            self.page.set_default_navigation_timeout(20000)
            self.page.bring_to_front()
            try:
                self.hedef_modeli_dogrula_veya_yedekle()
            except Exception:
                pass
        except Exception:
            self.kapat(sekmeyi_kapat=False)
            raise

    @staticmethod
    def _durum(mesaj: str) -> None:
        print(mesaj, flush=True)

    def sayfayi_zorla_yenile(self) -> None:
        assert self.page is not None
        self._durum("🔄 AI Studio sayfası zorla yenileniyor (kurtarma)...")
        try:
            self.page.goto(
                "https://aistudio.google.com/prompts/new_chat",
                wait_until="domcontentloaded",
                timeout=20000,
            )
        except Exception:
            self.page.reload(wait_until="domcontentloaded", timeout=20000)
        time.sleep(1.5)

    def _sekmeyi_temiz_kapat(self, yedek_url: Optional[str] = None) -> None:
        """
        Calisma sekmesini (AI Studio) temizce kapatir.
        - `yedek_url` verilmisse (orn. gemini.google.com/app), Chrome penceresinin
          olmemesi icin ONCE yeni yedek sekmeyi acar (yoksa), ARDINDAN eski AI Studio
          sekmesini `page.close()` ile kapatir.
        - Normal cikista tek sekme kalmissa Chrome'un cokmemesi icin once `about:blank`
          acar, ardindan calisma sekmesini kapatir.
        """
        page = self.page
        if page is None:
            return
        try:
            ctx = getattr(page, "context", None)
            if ctx is None and self.browser is not None:
                contexts = getattr(self.browser, "contexts", None) or []
                ctx = contexts[0] if contexts else None

            if yedek_url and ctx is not None:
                mevcut_sayfalar = list(getattr(ctx, "pages", []) or [])
                hedef_var = any(
                    p is not page and "gemini.google.com" in (getattr(p, "url", "") or "")
                    for p in mevcut_sayfalar
                )
                if not hedef_var:
                    yeni_sayfa = ctx.new_page()
                    try:
                        yeni_sayfa.goto(yedek_url, wait_until="domcontentloaded", timeout=20000)
                    except Exception:
                        pass
            elif ctx is not None:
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

    def kapat(self, sekmeyi_kapat: bool = True, yedek_url: Optional[str] = None) -> None:
        if sekmeyi_kapat and self.page is not None:
            self._sekmeyi_temiz_kapat(yedek_url=yedek_url)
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
        Uygulama kazara 'film still', '16:9', 'widescreen' veya '2K resolution' kacirirsa
        temizler; prompt zaten temizse hic bozmadan gonderir.
        """
        temiz = prompt

        temiz = re.sub(r"\b(?:film|movie)\s+(?:still|frame)\b", "photograph", temiz, flags=re.IGNORECASE)
        temiz = re.sub(r"\bcinematography\b", "photography", temiz, flags=re.IGNORECASE)

        kaldirilacaklar = [
            r"\b\d+\s*:\s*\d+\s*(?:widescreen\s*)?(?:aspect\s*ratio)?\b",
            r"\bwidescreen(?:\s*aspect\s*ratio)?\b",
            r"\baspect\s*ratio\b",
            r"\b(?:512|1k|2k|4k|8k)\s*resolution\b",
            r"\b(?:1k|2k|4k)\b",
        ]
        for desen in kaldirilacaklar:
            temiz = re.sub(desen, "", temiz, flags=re.IGNORECASE)

        temiz = re.sub(r"\s*,\s*(?:,\s*)+", ", ", temiz)
        temiz = re.sub(r"\s{2,}", " ", temiz)
        temiz = temiz.strip(" ,.;")

        if "edge-to-edge" not in temiz.lower() and "full-frame" not in temiz.lower():
            temiz = f"{temiz}, {self.TAM_EKRAN_EKI}"

        return temiz

    def _prompt_kutusunu_bul(self):
        assert self.page is not None
        adaylar = [
            self.page.get_by_placeholder("Start typing a prompt", exact=False),
            self.page.locator("textarea").last,
            self.page.locator('[contenteditable="true"]').last,
        ]
        for loc in adaylar:
            try:
                if loc.count() > 0 and loc.first.is_visible():
                    return loc.first
            except Exception:
                continue
        raise RuntimeError("AI Studio prompt giris kutusu bulunamadi.")

    def _playground_temizle(self) -> None:
        assert self.page is not None

        playground_adaylari = [
            self.page.get_by_role("link", name=re.compile(r"^\s*Playground\s*$", re.I)),
            self.page.locator("nav a, nav button, aside a, aside button").filter(
                has_text=re.compile(r"^\s*Playground\s*$", re.I)
            ),
            self.page.locator("a, button").filter(
                has_text=re.compile(r"^\s*Playground\s*$", re.I)
            ),
        ]

        tiklandi = False
        for loc in playground_adaylari:
            try:
                if loc.count() > 0 and loc.first.is_visible():
                    loc.first.click(timeout=6000)
                    tiklandi = True
                    break
            except Exception:
                continue

        if tiklandi:
            for _ in range(12):
                time.sleep(0.35)
                if self.page.locator(".chat-turn-container").count() == 0:
                    return

        if self.page.locator(".chat-turn-container").count() > 0:
            yeni_butonlar = [
                self.page.locator('button[aria-label*="New" i], button[mattooltip*="New" i]'),
                self.page.locator('a[href*="/prompts/new_chat"]'),
            ]
            for loc in yeni_butonlar:
                try:
                    if loc.count() > 0 and loc.first.is_visible():
                        loc.first.click(timeout=6000)
                        time.sleep(0.8)
                        if self.page.locator(".chat-turn-container").count() == 0:
                            return
                except Exception:
                    continue

        if self.page.locator(".chat-turn-container").count() > 0:
            self.page.goto(
                "https://aistudio.google.com/prompts/new_chat",
                wait_until="domcontentloaded",
                timeout=15000,
            )

    def sayfayi_yenile_ve_hazirla(
        self,
        cozunurluk: str = "1K",
        en_boy_orani: str = "16:9",
        hazirlik_zaman_asimi_sn: float = 25.0,
    ) -> None:
        assert self.page is not None
        baslangic = time.monotonic()

        def _sure_kontrol(adim: str) -> float:
            kalan = hazirlik_zaman_asimi_sn - (time.monotonic() - baslangic)
            if kalan <= 0:
                raise TimeoutError(
                    f"AI Studio hazırlık süresi ({int(hazirlik_zaman_asimi_sn)} sn) aşıldı ({adim})."
                )
            return kalan

        self._durum("🔄 Yeni sohbet hazırlanıyor...")
        self.page.bring_to_front()
        self._playground_temizle()
        kalan_sn = _sure_kontrol("yeni sohbet")

        self._durum("⏳ Prompt kutusu bekleniyor...")
        self.page.get_by_placeholder("Start typing a prompt", exact=False).wait_for(
            state="visible",
            timeout=int(max(4.0, min(15.0, kalan_sn)) * 1000),
        )
        time.sleep(0.5)
        _sure_kontrol("prompt kutusu")

        try:
            self.hedef_modeli_dogrula_veya_yedekle()
        except Exception:
            pass
        _sure_kontrol("model secimi")

        self._durum(
            f"⚙️ Model ({self.aktif_model}) · En-boy oranı ({en_boy_orani}) ve çözünürlük ({cozunurluk.upper()}) ayarlanıyor..."
        )
        self._en_boy_orani_sec(en_boy_orani)
        _sure_kontrol("en-boy oranı")
        self._cozunurluk_sec(cozunurluk.upper())
        _sure_kontrol("çözünürlük")

    def _model_secicisini_bul(self):
        assert self.page is not None
        adaylar = [
            self.page.locator("button, mat-select, [role='combobox']").filter(
                has_text=re.compile(r"Nano\s*Banana|gemini-nano-banana", re.I)
            ),
            self.page.locator(
                "xpath=//*[normalize-space()='Model']/following::*[self::button or self::mat-select or @role='combobox'][1]"
            ),
            self.page.locator(
                "button[aria-label*='model' i], [data-testid*='model-selector' i], .model-selector-card"
            ),
        ]
        for loc in adaylar:
            try:
                if loc.count() > 0 and loc.first.is_visible():
                    return loc.first
            except Exception:
                continue
        return None

    def _model_sec(self, model_etiketi: str, model_id: str = "") -> bool:
        """
        AI Studio model secicisinden hedef modeli (once Nano Banana 3, yedek Nano Banana 2.1)
        guvenle secmeye calisir. Secici DOM yapisi degismisse asla cokmez; False doner.
        """
        if self.page is None:
            return False

        hedef_desen = re.compile(
            rf"(?:{re.escape(model_etiketi)}|{re.escape(model_id)})"
            if model_id
            else re.escape(model_etiketi),
            re.I,
        )

        secici = self._model_secicisini_bul()
        if secici is None:
            return False

        try:
            mevcut_metin = (secici.inner_text(timeout=3000) or "").strip()
            if hedef_desen.search(mevcut_metin):
                self.aktif_model = model_etiketi
                if model_id:
                    self.aktif_model_id = model_id
                return True
        except Exception:
            pass

        try:
            secici.click(timeout=5000)
            time.sleep(0.45)

            secenek_adaylari = [
                self.page.get_by_role("option", name=hedef_desen),
                self.page.get_by_role("menuitem", name=hedef_desen),
                self.page.get_by_role("button", name=hedef_desen),
                self.page.locator("mat-option, [role='option'], .model-option, button").filter(
                    has_text=hedef_desen
                ),
            ]
            for secenek in secenek_adaylari:
                try:
                    if secenek.count() > 0 and secenek.first.is_visible():
                        secenek.first.click(timeout=5000)
                        time.sleep(0.4)
                        self.aktif_model = model_etiketi
                        if model_id:
                            self.aktif_model_id = model_id
                        return True
                except Exception:
                    continue

            try:
                self.page.keyboard.press("Escape")
            except Exception:
                pass
            return False
        except Exception:
            try:
                self.page.keyboard.press("Escape")
            except Exception:
                pass
            return False

    def hedef_modeli_dogrula_veya_yedekle(self) -> str:
        """
        1. Oncelik: Nano Banana 3 (gemini-nano-banana-3).
        Eger UI'da secilemezse otomatik olarak Nano Banana 2.1 yedege duser;
        hicbiri DOM'da yakalanamazsa mevcut acik modeli bozmadan devam eder.
        """
        if self.page is None:
            return self.aktif_model

        baslangic_idx = min(max(0, self.hedef_model_index), len(self.MODEL_ONCELIK_ZINCIRI) - 1)
        for idx in range(baslangic_idx, len(self.MODEL_ONCELIK_ZINCIRI)):
            aday = self.MODEL_ONCELIK_ZINCIRI[idx]
            if self._model_sec(aday["label"], aday["id"]):
                if idx > baslangic_idx:
                    self._durum(
                        f"[AIStudioBot] {self.MODEL_ONCELIK_ZINCIRI[baslangic_idx]['label']} seçilemedi "
                        f"→ güvenli yedek {aday['label']} aktif edildi."
                    )
                self.hedef_model_index = idx
                self.aktif_model = aday["label"]
                self.aktif_model_id = aday["id"]
                return self.aktif_model

        return self.aktif_model

    def yedek_modele_gec(self, neden: str = "kota_limiti") -> bool:
        """
        AI Studio icinde Nano Banana 3 -> Nano Banana 2.1 guvenli yedek gecisi yapar.
        Zaten Nano Banana 2.1'deyse veya NB 2.1 UI'da secilemezse False doner
        (boylece orkestrator aninda gemini.google.com/app yedege gecer).
        """
        sonraki_idx = self.hedef_model_index + 1
        if sonraki_idx >= len(self.MODEL_ONCELIK_ZINCIRI):
            return False

        onceki = self.aktif_model
        hedef = self.MODEL_ONCELIK_ZINCIRI[sonraki_idx]
        if self.page is not None:
            secildi = self._model_sec(hedef["label"], hedef["id"])
            if not secildi:
                return False

        self.hedef_model_index = sonraki_idx
        self.aktif_model = hedef["label"]
        self.aktif_model_id = hedef["id"]
        self._durum(
            f"[AIStudioBot] {onceki} → {hedef['label']} güvenli yedeğine geçildi ({neden})."
        )
        return True

    def _en_boy_orani_sec(self, hedef: str = "16:9") -> None:
        assert self.page is not None

        secici = self.page.locator(
            "xpath=//*[normalize-space()='Aspect ratio']/following::*[@role='combobox' or self::mat-select][1]"
        )

        if secici.count() == 0:
            secici = self.page.locator("mat-select, [role='combobox']").filter(
                has_text=re.compile(r"^\s*(Auto|16:9|9:16|1:1|4:3|3:4|3:2|2:3)\b", re.I)
            )

        if secici.count() == 0:
            raise RuntimeError(
                f"Aspect ratio menusu bulunamadi! Lutfen tarayicida manuel olarak {hedef} sec."
            )

        mevcut_metin = secici.first.inner_text(timeout=6000).strip()
        if re.search(rf"(?<!\d){re.escape(hedef)}(?!\d)", mevcut_metin):
            return

        secici.first.click(timeout=6000)
        time.sleep(0.4)

        secenek = self.page.get_by_role(
            "option", name=re.compile(rf"(?<!\d){re.escape(hedef)}(?!\d)", re.I)
        )
        if secenek.count() == 0:
            secenek = self.page.locator("mat-option").filter(
                has_text=re.compile(rf"(?<!\d){re.escape(hedef)}(?!\d)", re.I)
            )

        secenek.first.wait_for(state="visible", timeout=5000)
        secenek.first.click(timeout=6000)
        time.sleep(0.4)

    def _cozunurluk_sec(self, hedef: str) -> None:
        assert self.page is not None

        secici = self.page.locator("mat-select, [role='combobox']").filter(
            has_text=re.compile(r"^\s*(512|1K|2K|4K)\s*$", re.I)
        )

        if secici.count() == 0:
            secici = self.page.locator(
                "xpath=//*[normalize-space()='Resolution']/following::*[@role='combobox' or self::mat-select][1]"
            )

        if secici.count() == 0:
            if hedef == "1K":
                return
            raise RuntimeError(
                f"Cozunurluk menusu bulunamadi! Lutfen tarayicida manuel olarak {hedef} sec."
            )

        mevcut_metin = secici.first.inner_text(timeout=6000).strip().upper()
        if mevcut_metin == hedef:
            return

        secici.first.click(timeout=6000)
        time.sleep(0.4)

        secenek = self.page.get_by_role("option", name=re.compile(rf"^\s*{re.escape(hedef)}\s*$", re.I))
        if secenek.count() == 0:
            secenek = self.page.locator("mat-option").filter(
                has_text=re.compile(rf"^\s*{re.escape(hedef)}\s*$", re.I)
            )

        secenek.first.wait_for(state="visible", timeout=5000)
        secenek.first.click(timeout=6000)
        time.sleep(0.4)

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
            stop_btn = self.page.get_by_role("button", name=re.compile(r"^\s*Stop\b", re.I))
            if stop_btn.count() > 0 and stop_btn.first.is_visible():
                return True
        except Exception:
            pass
        return False

    def kota_hatasi_kontrol(self) -> Optional[str]:
        """
        Sayfadaki uyari kutularinda (toast/snackbar/alert/dialog/error) veya model cevabinda
        kota/limit hatasi olup olmadigini kontrol eder (TR/EN, buyuk/kucuk harf duyarsiz).
        """
        assert self.page is not None
        try:
            metinler = self.page.evaluate(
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
                        '[class*="toast" i]',
                        '[class*="banner" i]',
                        '[class*="warning" i]',
                        '[class*="limit" i]',
                        '[data-turn-role="Model"]',
                        '.model-prompt-container'
                    ];
                    const sonuc = [];
                    const gorulen = new Set();
                    for (const s of seciciler) {
                        document.querySelectorAll(s).forEach(el => {
                            if (el.closest('textarea, [contenteditable="true"], [data-turn-role="User"]')) {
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

        return kota_hatasi_tespit_et(metinler, ekstra_ifadeler=self.KOTA_IFADELERI)

    def _run_butonu_kilitli_mi(self) -> bool:
        assert self.page is not None
        try:
            run_btn = self.page.get_by_role("button", name=re.compile(r"^\s*Run\b", re.I))
            if run_btn.count() > 0 and run_btn.last.is_visible():
                return not run_btn.last.is_enabled()
        except Exception:
            pass
        return False

    def prompt_gonder_ve_bekle(self, prompt: str, zaman_asimi_sn: int = 120) -> Tuple[str, str]:
        """
        Donus: (durum, mesaj)
        durum -> "BASARILI" | "KOTA_DOLDU" | "HATA"
        """
        assert self.page is not None

        hazir_prompt = self._promptu_hazirla(prompt)

        self._durum("📝 Prompt kutuya yazılıyor ve gönderiliyor...")
        onceki_srcler = self._mevcut_resim_srclerini_al()
        kutu = self._prompt_kutusunu_bul()
        kutu.click(timeout=8000)
        kutu.fill(hazir_prompt, timeout=10000)
        time.sleep(0.3)

        run_butonu_kilitli = False
        run_btn = self.page.get_by_role("button", name=re.compile(r"^\s*Run\b", re.I))
        if run_btn.count() > 0 and run_btn.last.is_visible() and run_btn.last.is_enabled():
            run_btn.last.click(timeout=8000)
        else:
            run_butonu_kilitli = run_btn.count() > 0 and run_btn.last.is_visible() and not run_btn.last.is_enabled()
            kota_erken = self.kota_hatasi_kontrol()
            if kota_erken:
                return "KOTA_DOLDU", f"Kota / limit uyarisi algilandi: {kota_erken}"
            self.page.keyboard.press("Control+Enter")

        baslangic = time.monotonic()
        son_nabiz = baslangic
        uretim_basladi_goruldu = False
        bitti_sayaci = 0

        while time.monotonic() - baslangic < zaman_asimi_sn:
            time.sleep(1.5)
            gecen = time.monotonic() - baslangic
            if time.monotonic() - son_nabiz >= 20.0:
                self._durum(f"⏳ AI Studio görsel üretimi bekleniyor... ({int(gecen)}s / {int(zaman_asimi_sn)}s)")
                son_nabiz = time.monotonic()

            # Aninda kota/limit uyarisi cikti mi kontrol et
            kota_mesaji = self.kota_hatasi_kontrol()
            if kota_mesaji:
                return "KOTA_DOLDU", f"Kota / limit uyarisi algilandi: {kota_mesaji}"

            if self._uretim_devam_ediyor_mu():
                uretim_basladi_goruldu = True
                bitti_sayaci = 0
                continue

            try:
                yeni_gorsel = self.page.evaluate(
                    """(oncekiler) => {
                        const oncekiSet = new Set(oncekiler);
                        const imgs = Array.from(document.querySelectorAll('img'));
                        for (let i = imgs.length - 1; i >= 0; i--) {
                            const img = imgs[i];
                            const src = img.src || '';
                            if (!src || oncekiSet.has(src)) continue;
                            if (img.complete && img.naturalWidth >= 256 && img.naturalHeight >= 256) {
                                return { width: img.naturalWidth, height: img.naturalHeight };
                            }
                        }
                        return null;
                    }""",
                    list(onceki_srcler),
                )
            except Exception:
                yeni_gorsel = None

            if yeni_gorsel:
                time.sleep(0.8)
                return "BASARILI", f"Gorsel olustu ({yeni_gorsel['width']}x{yeni_gorsel['height']})"

            if run_butonu_kilitli and not uretim_basladi_goruldu and gecen >= 20.0:
                if self._run_butonu_kilitli_mi():
                    kota_mesaji = self.kota_hatasi_kontrol()
                    if kota_mesaji:
                        return "KOTA_DOLDU", f"Kota / limit uyarisi algilandi: {kota_mesaji}"
                    return "HATA", "AI Studio Run butonu kilitli ve gorsel uretimi baslamadi (sessiz limit olabilir)."

            if uretim_basladi_goruldu:
                bitti_sayaci += 1
                if bitti_sayaci >= 3:
                    kota_mesaji = self.kota_hatasi_kontrol()
                    if kota_mesaji:
                        return "KOTA_DOLDU", f"Kota / limit uyarisi algilandi: {kota_mesaji}"
                    return "HATA", "Model yaniti bitirdi ama gorsel olusmadi (guvenlik filtresi veya gecici hata olabilir)."

        return "HATA", f"{zaman_asimi_sn} saniye icinde gorsel olusmadi."

    def son_gorseli_kaydet(self, hedef_taban_yolu: Path) -> Tuple[Path, Optional[str]]:
        assert self.page is not None
        hedef_taban_yolu.parent.mkdir(parents=True, exist_ok=True)
        self._durum("💾 Üretilen görsel indiriliyor...")

        # 1. YONTEM: Olusturulan gorselin uzerine gelip Download butonuna tiklamak
        try:
            son_img = self._son_buyuk_img_locator()
            if son_img is not None:
                son_img.scroll_into_view_if_needed(timeout=5000)
                son_img.hover(timeout=5000)
                time.sleep(0.5)

            dl_btn = self.page.locator(
                'button[aria-label*="Download" i], '
                'button[mattooltip*="Download" i], '
                'a[download]'
            ).last

            if dl_btn.count() > 0 and dl_btn.is_visible():
                with self.page.expect_download(timeout=15000) as dl_info:
                    dl_btn.click(timeout=8000)
                download = dl_info.value
                uzanti = Path(download.suggested_filename).suffix.lower() or ".jpg"
                if uzanti == ".jpeg":
                    uzanti = ".jpg"
                kayit_yolu = hedef_taban_yolu.with_suffix(uzanti)
                download.save_as(str(kayit_yolu))
                return kayit_yolu, "Download butonu"
        except Exception:
            pass

        # 2. YONTEM (Yedek): Tarayici icinden dogrudan gorsel verisini cekmek (15 sn fetch zaman asimi ile)
        veri = self.page.evaluate(
            """async () => {
                const imgs = Array.from(document.querySelectorAll('img'))
                    .filter(img => img.complete && img.naturalWidth >= 256 && img.naturalHeight >= 256);
                if (imgs.length === 0) return null;
                const img = imgs[imgs.length - 1];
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
                        height: img.naturalHeight,
                        mime: blob.type || ''
                    };
                } finally {
                    clearTimeout(timer);
                }
            }"""
        )

        if not veri or not veri.get("dataUrl"):
            raise RuntimeError("Kaydedilecek gorsel sayfada bulunamadi!")

        header, b64_data = veri["dataUrl"].split(",", 1)
        ham_bayt = base64.b64decode(b64_data)

        if ham_bayt.startswith(b"\x89PNG"):
            uzanti = ".png"
        elif ham_bayt.startswith(b"\xff\xd8\xff"):
            uzanti = ".jpg"
        elif ham_bayt[:4] == b"RIFF" and ham_bayt[8:12] == b"WEBP":
            uzanti = ".webp"
        else:
            uzanti = ".jpg"

        kayit_yolu = hedef_taban_yolu.with_suffix(uzanti)
        kayit_yolu.write_bytes(ham_bayt)
        return kayit_yolu, f"Dogrudan kayit ({veri['width']}x{veri['height']})"

    def _son_buyuk_img_locator(self):
        assert self.page is not None
        imgs = self.page.locator("img")
        sayi = imgs.count()
        for i in range(sayi - 1, -1, -1):
            loc = imgs.nth(i)
            try:
                if not loc.is_visible():
                    continue
                boyut = loc.evaluate("el => ({w: el.naturalWidth, h: el.naturalHeight})")
                if boyut["w"] >= 256 and boyut["h"] >= 256:
                    return loc
            except Exception:
                continue
        return None