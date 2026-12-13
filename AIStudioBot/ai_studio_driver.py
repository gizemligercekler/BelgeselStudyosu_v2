import base64
import re
import time
from pathlib import Path
from typing import Optional, Set, Tuple

from playwright.sync_api import Browser, Page, Playwright, sync_playwright

import config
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

    # Gemini Omni 1.2 Flash video modu sabitleri (v4.3-F)
    OMNI_VIDEO_MODEL_LABEL = config.OMNI_VIDEO_MODEL_LABEL
    OMNI_VIDEO_MODEL_ID = config.OMNI_VIDEO_MODEL_ID
    OMNI_VIDEO_ASPECT_RATIO = config.OMNI_VIDEO_ASPECT_RATIO
    OMNI_VIDEO_RESOLUTION = config.OMNI_VIDEO_RESOLUTION
    OMNI_VIDEO_FALLBACK_RESOLUTION = config.OMNI_VIDEO_FALLBACK_RESOLUTION
    OMNI_VIDEO_DURATION_SEC = config.OMNI_VIDEO_DURATION_SEC
    OMNI_VIDEO_SUPPORTS_SYSTEM_INSTRUCTIONS = config.OMNI_VIDEO_SUPPORTS_SYSTEM_INSTRUCTIONS

    KOTA_IFADELERI = list(RATE_LIMIT_PATTERNS)

    # v4.8.6: AI Studio Omni 1.2 Flash referans gorsel / cocuk guvenlik engeli kaliplari
    REFERANS_ENGEL_IFADELERI = (
        "photorealistic children",
        "input blocked",
        "remove the reference",
        "can't create videos from inputs",
        "cannot create videos from inputs",
        "safety policy",
        "violates",
    )

    def __init__(self, debug_url: str = "http://127.0.0.1:9222"):
        self.debug_url = debug_url
        self.pw: Optional[Playwright] = None
        self.browser: Optional[Browser] = None
        self.page: Optional[Page] = None
        self.hedef_model_index: int = 0
        self.aktif_model: str = self.PRIMARY_MODEL_LABEL
        self.aktif_model_id: str = self.PRIMARY_MODEL_ID

    def baglan(self, hedef_mod: str = "image") -> None:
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
                if (hedef_mod or "image").strip().lower() == "video":
                    self.omni_video_modeli_sec()
                else:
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
            self.page.locator(".model-selector-card"),
            self.page.locator("button, mat-select, [role='combobox']").filter(
                has_text=re.compile(r"Nano\s*Banana|gemini-nano-banana|Gemini\s*Omni|gemini-omni", re.I)
            ),
            self.page.locator(
                "xpath=//*[normalize-space()='Model']/following::*[self::button or self::mat-select or @role='combobox'][1]"
            ),
            self.page.locator(
                "button[aria-label*='model' i], [data-testid*='model-selector' i]"
            ),
        ]
        for loc in adaylar:
            try:
                if loc.count() > 0 and loc.first.is_visible():
                    return loc.first
            except Exception:
                continue
        return None

    def _model_kategorisi_sec(self, kategori: str) -> bool:
        """
        `.cdk-overlay-pane` sag model secim panelindeki `.model-categories-container`
        icinde verilen kategori sekmesine (orn. 'Video' veya 'All') tiklar.
        """
        if self.page is None or not kategori:
            return False
        kat_desen = re.compile(rf"^\s*{re.escape(kategori.strip())}\s*$", re.I)
        adaylar = [
            self.page.locator(
                ".model-categories-container button, "
                ".model-categories-container [role='tab'], "
                ".model-categories-container a, "
                ".model-categories-container [class*='category' i]"
            ).filter(has_text=kat_desen),
            self.page.locator(".model-categories-container *").filter(has_text=kat_desen),
            self.page.locator(".cdk-overlay-pane button, .cdk-overlay-pane [role='tab']").filter(
                has_text=kat_desen
            ),
            self.page.get_by_role("tab", name=kat_desen),
        ]
        for loc in adaylar:
            try:
                if loc.count() > 0 and loc.first.is_visible():
                    loc.first.click(timeout=5000)
                    time.sleep(0.45)
                    return True
            except Exception:
                continue
        return False

    def _model_sec(
        self,
        model_etiketi: str,
        model_id: str = "",
        kategori: Optional[str] = None,
    ) -> bool:
        """
        AI Studio model secicisinden hedef modeli (orn. Nano Banana 3/2.1 veya
        Video kategorisi altindan Gemini Omni 1.2 Flash) guvenle secer ve dogrular.
        Secici DOM yapisi degismisse veya hedef model secilemezse asla cokmez; False doner.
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
            mevcut_metin = secici.inner_text(timeout=3000)
            if isinstance(mevcut_metin, str) and hedef_desen.search(mevcut_metin.strip()):
                self.aktif_model = model_etiketi
                if model_id:
                    self.aktif_model_id = model_id
                return True
        except Exception:
            pass

        def _secenegi_tikla_ve_dogrula() -> bool:
            assert self.page is not None
            secenek_adaylari = [
                self.page.locator(
                    ".model-options-container button, "
                    ".model-options-container .model-option, "
                    ".model-options-container [role='option'], "
                    ".model-options-container [role='menuitem'], "
                    ".model-options-container > *"
                ).filter(has_text=hedef_desen),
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
                        time.sleep(0.45)

                        # Model secici kartinda secimin gercekten guncellendigini dogrula
                        hedef_omni = bool(re.search(r"omni", f"{model_etiketi} {model_id}", re.I))
                        try:
                            guncel_secici = self._model_secicisini_bul()
                            if guncel_secici is not None:
                                son_metin = guncel_secici.inner_text(timeout=2500)
                                if isinstance(son_metin, str) and son_metin.strip():
                                    if hedef_desen.search(son_metin):
                                        self.aktif_model = model_etiketi
                                        if model_id:
                                            self.aktif_model_id = model_id
                                        return True
                                    # Omni hedeflenirken hala Nano Banana'da kaldiysa basarisiz say
                                    if hedef_omni and re.search(r"nano\s*banana", son_metin, re.I):
                                        continue
                        except Exception:
                            pass

                        self.aktif_model = model_etiketi
                        if model_id:
                            self.aktif_model_id = model_id
                        return True
                except Exception:
                    continue
            return False

        try:
            secici.click(timeout=5000)
            time.sleep(0.45)

            if kategori:
                if self._model_kategorisi_sec(kategori) and _secenegi_tikla_ve_dogrula():
                    return True
                if kategori.strip().lower() != "all":
                    if self._model_kategorisi_sec("All") and _secenegi_tikla_ve_dogrula():
                        return True
            else:
                if _secenegi_tikla_ve_dogrula():
                    return True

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

        secici = self.page.locator('mat-select[aria-label="Aspect ratio"]')

        if secici.count() == 0:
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

    def referans_engeli_kontrol(self) -> Optional[str]:
        """
        v4.8.6: AI Studio DOM'undaki hata / uyari / model yaniti bloklarinda Omni 1.2 Flash
        referans gorsel veya cocuk/guvenlik engeli mesaji olup olmadigini tarar.
        Eslesirse kisa hata metnini doner (240 sn beklemeden aninda T2V kurtarma icin).
        """
        if self.page is None:
            return None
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
                        '[class*="block" i]',
                        '[data-turn-role="Model"]',
                        '.model-prompt-container',
                        '.turn-content'
                    ];
                    const sonuc = [];
                    const gorulen = new Set();
                    for (const s of seciciler) {
                        document.querySelectorAll(s).forEach(el => {
                            if (el.closest('textarea, [contenteditable="true"], [data-turn-role="User"]')) {
                                return;
                            }
                            const t = (el.innerText || '').trim();
                            if (t && t.length < 1500 && !gorulen.has(t)) {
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

        if not isinstance(metinler, (list, tuple)):
            return None

        for ham in metinler:
            if not isinstance(ham, str):
                continue
            temiz = re.sub(r"\s+", " ", ham).strip()
            if not temiz:
                continue
            kucuk = temiz.lower()
            for desen in self.REFERANS_ENGEL_IFADELERI:
                if desen in kucuk:
                    return temiz[:320]
        return None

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

    # =========================================================================
    # v4.3-F: Gemini Omni 1.2 Flash (16:9 1080p) Video Otomasyonu
    # =========================================================================

    def omni_video_modeli_sec(self) -> bool:
        """
        AI Studio Playground'da `Gemini Omni 1.2 Flash` (`gemini-omni-1.2-flash`)
        modelini `Video` kategorisi altindan secer (zaten seciliyse dokunmadan True doner).
        """
        if self.page is None:
            return False
        secildi = self._model_sec(
            self.OMNI_VIDEO_MODEL_LABEL,
            self.OMNI_VIDEO_MODEL_ID,
            kategori="Video",
        )
        if secildi:
            self.aktif_model = self.OMNI_VIDEO_MODEL_LABEL
            self.aktif_model_id = self.OMNI_VIDEO_MODEL_ID
        return secildi

    def _video_cozunurluk_sec(
        self,
        hedef: str = config.OMNI_VIDEO_RESOLUTION,
        yedek: str = config.OMNI_VIDEO_FALLBACK_RESOLUTION,
    ) -> str:
        """
        Run settings sag panelinde Video Resolution ayarini 1080p (bulunamazsa 720p) yapar.
        Oncelikle `mat-select[aria-label="Video Resolution"]` secicisini kullanir.
        """
        assert self.page is not None
        istenen = (hedef or config.OMNI_VIDEO_RESOLUTION).strip().lower()
        yedek_temiz = (yedek or config.OMNI_VIDEO_FALLBACK_RESOLUTION).strip().lower()

        secici = self.page.locator('mat-select[aria-label="Video Resolution"]')
        if secici.count() == 0:
            secici = self.page.locator("mat-select, [role='combobox']").filter(
                has_text=re.compile(r"^\s*(360p|480p|720p|1080p|4K)\s*$", re.I)
            )
        if secici.count() == 0:
            secici = self.page.locator(
                "xpath=//*[normalize-space()='Resolution' or normalize-space()='Video resolution' or normalize-space()='Video Resolution']/following::*[@role='combobox' or self::mat-select][1]"
            )
        if secici.count() == 0:
            return istenen

        try:
            mevcut = secici.first.inner_text(timeout=5000).strip().lower()
            if mevcut == istenen:
                return istenen
        except Exception:
            pass

        secici.first.click(timeout=6000)
        time.sleep(0.4)

        for aday in (istenen, yedek_temiz):
            if not aday:
                continue
            secenek = self.page.get_by_role("option", name=re.compile(rf"^\s*{re.escape(aday)}\s*$", re.I))
            if secenek.count() == 0:
                secenek = self.page.locator("mat-option, [role='option']").filter(
                    has_text=re.compile(rf"^\s*{re.escape(aday)}\s*$", re.I)
                )
            try:
                if secenek.count() > 0 and secenek.first.is_visible():
                    secenek.first.click(timeout=5000)
                    time.sleep(0.35)
                    return aday
            except Exception:
                continue

        try:
            self.page.keyboard.press("Escape")
        except Exception:
            pass
        return yedek_temiz

    def _video_suresi_ayarla(self, sure_sn: int = config.OMNI_VIDEO_DURATION_SEC) -> int:
        """
        Run settings sag panelinde Video duration degerini [5, 15] saniye araliginda ayarlar.
        Oncelikle `input[aria-label="Video duration in seconds"]:not([type="range"])` hedeflenir.
        """
        assert self.page is not None
        clamped = max(
            config.OMNI_VIDEO_MIN_DURATION_SEC,
            min(config.OMNI_VIDEO_MAX_DURATION_SEC, int(round(float(sure_sn)))),
        )

        # 1) Sayisal input (once canli AI Studio DOM aria-label, sonra XPath yedekleri)
        sayisal_adaylar = [
            self.page.locator('input[aria-label="Video duration in seconds"]:not([type="range"])'),
            self.page.locator(
                "xpath=//*[contains(translate(normalize-space(),'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz'),'video duration') or normalize-space()='Duration']/following::input[@type='number' or @role='spinbutton'][1]"
            ),
            self.page.locator(
                'input[aria-label*="duration" i]:not([type="range"]), input[aria-label*="Video duration" i]:not([type="range"])'
            ),
        ]
        for loc in sayisal_adaylar:
            try:
                if loc.count() > 0 and loc.first.is_visible():
                    loc.first.click(timeout=4000)
                    loc.first.fill(str(clamped), timeout=4000)
                    loc.first.press("Enter")
                    time.sleep(0.3)
                    return clamped
            except Exception:
                continue

        # 2) Combobox / mat-select (orn. "8s" / "8 seconds")
        secici = self.page.locator(
            "xpath=//*[contains(translate(normalize-space(),'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz'),'video duration') or normalize-space()='Duration']/following::*[@role='combobox' or self::mat-select][1]"
        )
        try:
            if secici.count() > 0 and secici.first.is_visible():
                mevcut = secici.first.inner_text(timeout=4000).strip()
                if not re.search(rf"(?<!\d){clamped}(?!\d)", mevcut):
                    secici.first.click(timeout=5000)
                    time.sleep(0.35)
                    desen = re.compile(rf"(?<!\d){clamped}\s*(?:s|sec|seconds)?\b", re.I)
                    secenek = self.page.locator("mat-option, [role='option']").filter(has_text=desen)
                    if secenek.count() > 0 and secenek.first.is_visible():
                        secenek.first.click(timeout=5000)
                        time.sleep(0.3)
                    else:
                        self.page.keyboard.press("Escape")
                return clamped
        except Exception:
            pass

        # 3) Range slider (input[type=range])
        slider = self.page.locator('input[aria-label="Video duration in seconds"][type="range"]')
        if slider.count() == 0:
            slider = self.page.locator(
                "xpath=//*[contains(translate(normalize-space(),'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz'),'video duration')]/following::input[@type='range'][1]"
            )
        try:
            if slider.count() > 0 and slider.first.is_visible():
                slider.first.evaluate(
                    """(el, val) => {
                        el.value = String(val);
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        el.dispatchEvent(new Event('change', { bubbles: true }));
                    }""",
                    clamped,
                )
                time.sleep(0.25)
        except Exception:
            pass

        return clamped

    def _video_promptunu_hazirla(self, prompt: str) -> str:
        """
        Omni 1.2 Flash video promptunu temizler ve zorunlu sessiz/anakronizmsiz kapanisi garanti eder.
        """
        temiz = re.sub(r"\s+", " ", str(prompt or "").strip())
        if not temiz:
            raise ValueError("Video promptu bos olamaz.")
        kucuk = temiz.lower()
        if "no speech" not in kucuk or "no music" not in kucuk:
            temiz = f"{temiz.rstrip(' ,.;')}, {config.OMNI_VIDEO_SILENT_SUFFIX}"
        return temiz

    def _referans_gorsel_yukle(self, gorsel_yolu: Path) -> bool:
        """
        Image-to-Video icin alt prompt barindaki `+` / dosya ekleme mekanizmasiyla
        yerel onayli sahne gorselini yukler.
        """
        assert self.page is not None
        yol = Path(gorsel_yolu).resolve()
        if not yol.is_file():
            raise FileNotFoundError(f"Referans gorsel bulunamadi: {yol}")

        self._durum(f"🖼️ Image-to-Video referans görseli yükleniyor: {yol.name}")

        # 1) Dogrudan mevcut <input type="file"> elemanina set_input_files
        file_inputs = self.page.locator('input[type="file"]')
        try:
            if file_inputs.count() > 0:
                file_inputs.last.set_input_files(str(yol), timeout=8000)
                time.sleep(1.2)
                return True
        except Exception:
            pass

        # 2) Alt bardaki '+' / Insert / Add / Upload butonu uzerinden file chooser yakala
        ekle_butonlari = [
            self.page.locator(
                'button[aria-label*="Insert" i], button[aria-label*="Add" i], '
                'button[aria-label*="Upload" i], button[mattooltip*="Insert" i], '
                'button[mattooltip*="Add" i], button[mattooltip*="Upload" i]'
            ),
            self.page.locator("button").filter(has_text=re.compile(r"^\s*\+\s*$")),
        ]
        for btn_loc in ekle_butonlari:
            try:
                if btn_loc.count() == 0 or not btn_loc.last.is_visible():
                    continue
                btn_loc.last.click(timeout=5000)
                time.sleep(0.45)

                # Acilan menude "Upload File" / "My computer" varsa file chooser ile tikla
                upload_menu = self.page.locator(
                    '[role="menuitem"], button, .mat-mdc-menu-item'
                ).filter(has_text=re.compile(r"Upload\s*File|Upload|My\s*computer|Dosya", re.I))
                if upload_menu.count() > 0 and upload_menu.first.is_visible():
                    with self.page.expect_file_chooser(timeout=8000) as fc_info:
                        upload_menu.first.click(timeout=5000)
                    fc_info.value.set_files(str(yol))
                    time.sleep(1.5)
                    return True

                # Menu acildiktan sonra gizli <input type="file"> belirdiyse kullan
                file_inputs_after = self.page.locator('input[type="file"]')
                if file_inputs_after.count() > 0:
                    file_inputs_after.last.set_input_files(str(yol), timeout=8000)
                    time.sleep(1.5)
                    return True
            except Exception:
                continue

        raise RuntimeError(f"AI Studio dosya yukleme / '+' mekanizmasi bulunamadi ({yol.name}).")

    def video_sayfasini_hazirla(
        self,
        en_boy_orani: str = config.OMNI_VIDEO_ASPECT_RATIO,
        cozunurluk: str = config.OMNI_VIDEO_RESOLUTION,
        sure_sn: int = config.OMNI_VIDEO_DURATION_SEC,
        hazirlik_zaman_asimi_sn: float = 30.0,
    ) -> dict:
        """
        AI Studio Playground'i `Gemini Omni 1.2 Flash` 16:9 video uretimine hazirlar.
        KRITIK: `OMNI_VIDEO_SUPPORTS_SYSTEM_INSTRUCTIONS = False` oldugu icin
        System instructions kutusu ASLA aranmaz veya doldurulmaz.
        """
        assert self.page is not None
        assert self.OMNI_VIDEO_SUPPORTS_SYSTEM_INSTRUCTIONS is False
        baslangic = time.monotonic()

        def _sure_kontrol(adim: str) -> float:
            kalan = hazirlik_zaman_asimi_sn - (time.monotonic() - baslangic)
            if kalan <= 0:
                raise TimeoutError(
                    f"AI Studio Omni video hazırlık süresi ({int(hazirlik_zaman_asimi_sn)} sn) aşıldı ({adim})."
                )
            return kalan

        self._durum("🔄 Yeni Omni 1.2 Flash video sohbeti hazırlanıyor...")
        self.page.bring_to_front()
        self._playground_temizle()
        kalan_sn = _sure_kontrol("yeni sohbet")

        self.page.get_by_placeholder("Start typing a prompt", exact=False).wait_for(
            state="visible",
            timeout=int(max(4.0, min(15.0, kalan_sn)) * 1000),
        )
        time.sleep(0.5)
        _sure_kontrol("prompt kutusu")

        omni_secildi = self.omni_video_modeli_sec()
        if not omni_secildi:
            raise RuntimeError(
                "AI Studio'da Gemini Omni 1.2 Flash modeli seçilemedi; sağ panelde Video sekmesi altında doğrulanamadı."
            )
        _sure_kontrol("omni model secimi")

        self._en_boy_orani_sec(en_boy_orani)
        _sure_kontrol("en-boy orani")

        secilen_coz = self._video_cozunurluk_sec(
            hedef=cozunurluk,
            yedek=self.OMNI_VIDEO_FALLBACK_RESOLUTION,
        )
        _sure_kontrol("video cozunurluk")

        secilen_sure = self._video_suresi_ayarla(sure_sn)
        _sure_kontrol("video suresi")

        self._durum(
            f"⚙️ Omni Video hazır: {self.OMNI_VIDEO_MODEL_LABEL} | {en_boy_orani} | {secilen_coz} | {secilen_sure}s (System instructions: kapalı)"
        )
        return {
            "model": self.OMNI_VIDEO_MODEL_LABEL,
            "model_id": self.OMNI_VIDEO_MODEL_ID,
            "aspect_ratio": en_boy_orani,
            "resolution": secilen_coz,
            "duration_sec": secilen_sure,
            "system_instructions_touched": False,
        }

    def _mevcut_video_srclerini_al(self) -> Set[str]:
        assert self.page is not None
        return set(
            self.page.evaluate(
                """() => {
                    const out = [];
                    document.querySelectorAll('video').forEach(v => {
                        const s = v.currentSrc || v.src || '';
                        if (s) out.push(s);
                        v.querySelectorAll('source').forEach(srcEl => {
                            if (srcEl.src) out.push(srcEl.src);
                        });
                    });
                    return out;
                }"""
            )
        )

    def _video_uretim_basladi_mi(self) -> bool:
        """
        Run -> Stop donusumu veya yukleme/spinner gostergesi gorunuyorsa True doner.
        """
        assert self.page is not None
        if self._uretim_devam_ediyor_mu():
            return True
        try:
            spinner = self.page.locator(
                "mat-progress-spinner, mat-spinner, [role='progressbar'], .loading-spinner"
            )
            if spinner.count() > 0 and spinner.first.is_visible():
                return True
        except Exception:
            pass
        return False

    def _run_butonunu_bul(self):
        assert self.page is not None
        run_btn = self.page.get_by_role("button", name=re.compile(r"^\s*Run\b", re.I))
        try:
            if run_btn.count() > 0:
                return run_btn
        except Exception:
            pass
        return self.page.locator("button").filter(has_text=re.compile(r"^\s*Run\b", re.I))

    def video_prompt_gonder_ve_bekle(
        self,
        prompt: str,
        gorsel_yolu: Optional[Path] = None,
        zaman_asimi_sn: int = config.OMNI_VIDEO_TIMEOUT_SEC,
        run_hazir_bekleme_sn: float = 15.0,
    ) -> Tuple[str, str]:
        """
        Opsiyonel referans gorsel (Image-to-Video) yukler, video promptunu yazar,
        `Run` butonunun aktiflesmesini (maks 15 sn) bekleyip tiklar (son care Ctrl+Enter)
        ve yeni <video> sonucunu nabizla bekler.
        Donus: ("BASARILI" | "KOTA_DOLDU" | "REFERANS_ENGELLENDI" | "HATA", mesaj)
        """
        assert self.page is not None
        hazir_prompt = self._video_promptunu_hazirla(prompt)

        if gorsel_yolu is not None:
            self._referans_gorsel_yukle(Path(gorsel_yolu))

        onceki_videolar = self._mevcut_video_srclerini_al()
        self._durum("📝 Omni video promptu yazılıyor ve çalıştırılıyor...")
        kutu = self._prompt_kutusunu_bul()
        kutu.click(timeout=8000)
        kutu.fill(hazir_prompt, timeout=10000)
        time.sleep(0.35)

        # Gorsel upload tamamlanana kadar Run butonu kisa sure disabled kalabilir -> 15 sn bekle
        run_tetiklendi = False
        run_bekleme_baslangic = time.monotonic()
        while True:
            kota_erken = self.kota_hatasi_kontrol()
            if kota_erken:
                return "KOTA_DOLDU", f"Kota / limit uyarisi algilandi: {kota_erken}"

            ref_engeli_erken = self.referans_engeli_kontrol()
            if ref_engeli_erken:
                return "REFERANS_ENGELLENDI", ref_engeli_erken

            try:
                run_btn = self._run_butonunu_bul()
                if run_btn.count() > 0 and run_btn.last.is_visible() and run_btn.last.is_enabled():
                    run_btn.last.click(timeout=8000)
                    run_tetiklendi = True
                    break
            except Exception:
                pass

            if time.monotonic() - run_bekleme_baslangic >= run_hazir_bekleme_sn:
                break
            time.sleep(0.5)

        if not run_tetiklendi:
            kota_erken = self.kota_hatasi_kontrol()
            if kota_erken:
                return "KOTA_DOLDU", f"Kota / limit uyarisi algilandi: {kota_erken}"
            ref_engeli_erken = self.referans_engeli_kontrol()
            if ref_engeli_erken:
                return "REFERANS_ENGELLENDI", ref_engeli_erken
            self._durum("⚠️ Run butonu 15 sn içinde aktifleşmedi — son çare Control+Enter deneniyor...")
            self.page.keyboard.press("Control+Enter")

        baslangic = time.monotonic()
        son_nabiz = baslangic
        uretim_basladi = False
        bitti_sayaci = 0
        run_yeniden_denendi = False

        while time.monotonic() - baslangic < zaman_asimi_sn:
            time.sleep(2.0)
            gecen = time.monotonic() - baslangic
            if time.monotonic() - son_nabiz >= 20.0:
                durum_etk = "üretiliyor" if uretim_basladi else "başlatılıyor"
                self._durum(
                    f"⏳ Gemini Omni 1.2 Flash video bekleniyor... ({int(gecen)}s / {int(zaman_asimi_sn)}s · {durum_etk})"
                )
                self._durum(f"[AIStudioBot] ♥ Nabız · Omni video bekleniyor ({int(gecen)}s)")
                son_nabiz = time.monotonic()

            kota_mesaji = self.kota_hatasi_kontrol()
            if kota_mesaji:
                return "KOTA_DOLDU", f"Kota / limit uyarisi algilandi: {kota_mesaji}"

            ref_engeli = self.referans_engeli_kontrol()
            if ref_engeli:
                return "REFERANS_ENGELLENDI", ref_engeli

            if self._video_uretim_basladi_mi():
                uretim_basladi = True
                bitti_sayaci = 0
                continue

            try:
                yeni_video = self.page.evaluate(
                    """(oncekiler) => {
                        const oncekiSet = new Set(oncekiler);
                        const vids = Array.from(document.querySelectorAll('video'));
                        for (let i = vids.length - 1; i >= 0; i--) {
                            const v = vids[i];
                            const src = v.currentSrc || v.src || (v.querySelector('source') && v.querySelector('source').src) || '';
                            if (!src || oncekiSet.has(src)) continue;
                            if (v.readyState >= 1 || src.startsWith('blob:') || src.startsWith('https://')) {
                                return {
                                    src,
                                    width: v.videoWidth || 0,
                                    height: v.videoHeight || 0,
                                    duration: Number.isFinite(v.duration) ? v.duration : 0
                                };
                            }
                        }
                        return null;
                    }""",
                    list(onceki_videolar),
                )
            except Exception:
                yeni_video = None

            if yeni_video:
                uretim_basladi = True
                time.sleep(1.0)
                return (
                    "BASARILI",
                    f"Video olustu ({yeni_video.get('width', 0)}x{yeni_video.get('height', 0)}, {yeni_video.get('duration', 0):.1f}s)",
                )

            # Ilk tiklama upload oturmadan bosa gittiyse ve Run tekrar aktifse 1 kez yeniden tetikle
            if not uretim_basladi and not run_yeniden_denendi and gecen >= 25.0:
                run_yeniden_denendi = True
                try:
                    run_btn = self._run_butonunu_bul()
                    if run_btn.count() > 0 and run_btn.last.is_visible() and run_btn.last.is_enabled():
                        self._durum("🔁 Omni video üretimi henüz başlamadı — Run butonu yeniden tıklanıyor...")
                        run_btn.last.click(timeout=8000)
                except Exception:
                    pass

            if uretim_basladi:
                bitti_sayaci += 1
                if bitti_sayaci >= 4:
                    kota_mesaji = self.kota_hatasi_kontrol()
                    if kota_mesaji:
                        return "KOTA_DOLDU", f"Kota / limit uyarisi algilandi: {kota_mesaji}"
                    ref_engeli_son = self.referans_engeli_kontrol()
                    if ref_engeli_son:
                        return "REFERANS_ENGELLENDI", ref_engeli_son
                    return "HATA", "Omni 1.2 Flash yaniti bitirdi ama <video> olusmadi."

        ref_engeli_timeout = self.referans_engeli_kontrol()
        if ref_engeli_timeout:
            return "REFERANS_ENGELLENDI", ref_engeli_timeout
        return "HATA", f"{zaman_asimi_sn} saniye icinde Omni video olusmadi."

    def _son_video_locator(self):
        assert self.page is not None
        vids = self.page.locator("video")
        sayi = vids.count()
        for i in range(sayi - 1, -1, -1):
            loc = vids.nth(i)
            try:
                if loc.is_visible():
                    return loc
            except Exception:
                continue
        return None

    def son_videoyu_kaydet(self, hedef_mp4_yolu: Path) -> Tuple[Path, str]:
        """
        AI Studio'da uretilen son <video> ciktisini .mp4 olarak indirir
        (once Download butonu, yedek olarak dogrudan blob/src fetch).
        """
        assert self.page is not None
        kayit_yolu = Path(hedef_mp4_yolu)
        if kayit_yolu.suffix.lower() != ".mp4":
            kayit_yolu = kayit_yolu.with_suffix(".mp4")
        kayit_yolu.parent.mkdir(parents=True, exist_ok=True)
        self._durum(f"💾 Üretilen Omni video indiriliyor: {kayit_yolu.name}")

        # 1. YONTEM: Video uzerine gelip Download butonuna tikla
        try:
            son_vid = self._son_video_locator()
            if son_vid is not None:
                son_vid.scroll_into_view_if_needed(timeout=5000)
                son_vid.hover(timeout=5000)
                time.sleep(0.5)

            dl_btn = self.page.locator(
                'button[aria-label*="Download" i], '
                'button[mattooltip*="Download" i], '
                'a[download]'
            ).last

            if dl_btn.count() > 0 and dl_btn.is_visible():
                with self.page.expect_download(timeout=30000) as dl_info:
                    dl_btn.click(timeout=8000)
                download = dl_info.value
                download.save_as(str(kayit_yolu))
                if kayit_yolu.is_file() and kayit_yolu.stat().st_size > 1000:
                    return kayit_yolu, "Download butonu"
        except Exception:
            pass

        # 2. YONTEM (Yedek): <video> blob/src verisini tarayici icinden cek
        veri = self.page.evaluate(
            """async () => {
                const vids = Array.from(document.querySelectorAll('video'));
                if (vids.length === 0) return null;
                const v = vids[vids.length - 1];
                const src = v.currentSrc || v.src || (v.querySelector('source') && v.querySelector('source').src) || '';
                if (!src) return null;
                const ctrl = new AbortController();
                const timer = setTimeout(() => ctrl.abort(), 30000);
                try {
                    const res = await fetch(src, { signal: ctrl.signal });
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
            }"""
        )

        if not veri or not veri.get("dataUrl"):
            raise RuntimeError("Kaydedilecek <video> verisi sayfada bulunamadi!")

        _, b64_data = veri["dataUrl"].split(",", 1)
        ham_bayt = base64.b64decode(b64_data)
        if len(ham_bayt) < 1000:
            raise RuntimeError(f"Indirilen video verisi gecersiz/cok kucuk ({len(ham_bayt)} bayt).")

        kayit_yolu.write_bytes(ham_bayt)
        return kayit_yolu, f"Dogrudan blob/src kaydi ({len(ham_bayt)} bayt)"