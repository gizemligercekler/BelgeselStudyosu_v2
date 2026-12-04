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
        self._son_video_src: Optional[str] = None
        self.son_video_suresi: Optional[float] = None

    def _uyar(self, mesaj: str) -> None:
        print(f"[GoogleFlowDriver UYARI] {mesaj}", flush=True)

    def baglan(self) -> None:
        self.pw = sync_playwright().start()
        try:
            self.browser = self.pw.chromium.connect_over_cdp(self.debug_url)
        except Exception as e:
            raise RuntimeError(
                "Acik Chrome'a baglanilamadi! Once 'chrome_baslat.bat' dosyasini calistirdigindan emin ol."
            ) from e

        # Acik sekmelerde labs.google / flow ara
        for context in self.browser.contexts:
            for p in context.pages:
                url_kucuk = (p.url or "").lower()
                if "labs.google" in url_kucuk or "/fx/tools/flow" in url_kucuk or "flow.google" in url_kucuk:
                    self.page = p
                    break
            if self.page:
                break

        # Acik Flow sekmesi yoksa mevcut oturumlu Chrome'da otomatik yeni sekme ac
        if not self.page:
            if not self.browser.contexts:
                raise RuntimeError("Acik Chrome profili bulunamadi!")
            self.page = self.browser.contexts[0].new_page()
            self.page.goto(self.FLOW_URL, wait_until="domcontentloaded", timeout=35000)

        self.page.bring_to_front()

    def kapat(self) -> None:
        if self.pw:
            try:
                self.pw.stop()
            finally:
                self.pw = None
                self.browser = None
                self.page = None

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
    ) -> None:
        assert self.page is not None
        self.page.bring_to_front()

        if en_boy_orani:
            self.en_boy_orani = en_boy_orani
        elif cozunurluk and ":" in str(cozunurluk):
            self.en_boy_orani = str(cozunurluk)

        if model_tercihi:
            self.model_tercihi = model_tercihi.strip().lower()

        url_kucuk = (self.page.url or "").lower()
        if "labs.google" not in url_kucuk and "flow" not in url_kucuk:
            self.page.goto(self.FLOW_URL, wait_until="domcontentloaded", timeout=35000)

        # Prompt kutusunun gorunmesini yumusak bekle
        try:
            self.page.locator(
                'div.ProseMirror[contenteditable="true"], textarea, [contenteditable="true"], [role="textbox"]'
            ).first.wait_for(state="visible", timeout=15000)
        except Exception:
            self._uyar(
                "Flow prompt kutusu henuz gorunmedi. Lutfen Chrome'da bir Flow projesinin acik oldugundan emin ol."
            )

        time.sleep(0.6)
        self._overlay_kapat()
        self._en_boy_orani_sec(self.en_boy_orani)
        self._model_sec(self.model_tercihi)

        if seed_image_path is not None:
            self._seed_gorsel_yukle(Path(seed_image_path))

        self._overlay_kapat()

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

    def _yeni_video_bul(self, onceki_srcler: Set[str]) -> Optional[Dict[str, object]]:
        assert self.page is not None
        try:
            return self.page.evaluate(
                """(oncekiler) => {
                    const oncekiSet = new Set(oncekiler);
                    const videos = Array.from(document.querySelectorAll('video'));
                    for (let i = videos.length - 1; i >= 0; i--) {
                        const v = videos[i];
                        const src = v.currentSrc || v.src || (v.querySelector('source') ? v.querySelector('source').src : '');
                        if (!src || oncekiSet.has(src)) continue;
                        const w = v.videoWidth || 0;
                        const h = v.videoHeight || 0;
                        const dur = Number.isFinite(v.duration) ? v.duration : 0;
                        const ready = v.readyState >= 1 || w >= 256 || src.startsWith('blob:') || src.startsWith('http');
                        if (ready) {
                            return { src, width: w, height: h, duration: dur, readyState: v.readyState };
                        }
                    }
                    return null;
                }""",
                list(onceki_srcler),
            )
        except Exception:
            return None

    def prompt_gonder_ve_bekle(self, prompt: str, zaman_asimi_sn: int = 240) -> Tuple[str, str]:
        """
        Donus: (durum, mesaj)
        durum -> "BASARILI" | "KOTA_DOLDU" | "HATA"
        """
        assert self.page is not None
        self._son_video_src = None
        self.son_video_suresi = None

        hazir_prompt = self._promptu_hazirla(prompt)
        onceki_srcler = self._mevcut_video_bilgilerini_al()

        # Acik kalmis herhangi bir ayar menusu / cdk-overlay-backdrop varsa tiklamadan once kesinlikle kapat
        self._overlay_kapat()

        kutu = self._prompt_kutusunu_bul()
        otomatik_gonderildi = False

        if kutu is not None:
            try:
                self._overlay_kapat()
                kutu.scroll_into_view_if_needed()
                kutu.click()
                time.sleep(0.25)
                tag = (kutu.evaluate("el => (el.tagName || '').toLowerCase()") or "").strip()
                if tag == "textarea" or tag == "input":
                    kutu.fill(hazir_prompt)
                else:
                    self.page.keyboard.press("Control+A")
                    self.page.keyboard.press("Backspace")
                    self.page.keyboard.insert_text(hazir_prompt)
                time.sleep(0.4)

                # 1. Oncelik: Flow gonderme butonu (arrow_forward / Create / Generate / Send / Submit)
                self._overlay_kapat()
                uret_btn = self._uret_butonunu_bul()
                if uret_btn is not None:
                    uret_btn.click()
                    time.sleep(0.9)
                    if self._gonderim_dogrulandi_mi(kutu, hazir_prompt, onceki_srcler):
                        otomatik_gonderildi = True

                # 2. Yedek: ProseMirror kutusu icinden Enter tusu
                if not otomatik_gonderildi:
                    self._overlay_kapat()
                    kutu.click()
                    time.sleep(0.15)
                    self.page.keyboard.press("Enter")
                    time.sleep(0.9)
                    if self._gonderim_dogrulandi_mi(kutu, hazir_prompt, onceki_srcler):
                        otomatik_gonderildi = True

                # 3. Son yedek: Control+Enter
                if not otomatik_gonderildi:
                    self.page.keyboard.press("Control+Enter")
                    time.sleep(0.8)
                    if self._gonderim_dogrulandi_mi(kutu, hazir_prompt, onceki_srcler):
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

        baslangic = time.time()
        while time.time() - baslangic < zaman_asimi_sn:
            time.sleep(2.0)

            kota_mesaji = self.kota_hatasi_kontrol()
            if kota_mesaji:
                return "KOTA_DOLDU", f"Google Flow kredi / kota uyarisi: {kota_mesaji}"

            yeni_video = self._yeni_video_bul(onceki_srcler)
            if yeni_video:
                # Videonun metadata/tam yuklenmesi icin kisa bekleme
                time.sleep(1.5)
                guncel = self._yeni_video_bul(onceki_srcler) or yeni_video
                self._son_video_src = str(guncel.get("src") or "")
                dur_val = float(guncel.get("duration") or 0.0)
                if dur_val > 0:
                    self.son_video_suresi = dur_val
                w = int(guncel.get("width") or 0)
                h = int(guncel.get("height") or 0)
                boyut_str = f"{w}x{h}" if (w > 0 and h > 0) else "hazir"
                sure_str = f", {dur_val:.1f}s" if dur_val > 0 else ""
                return "BASARILI", f"Google Flow videosu olustu ({boyut_str}{sure_str})"

        return "HATA", f"{zaman_asimi_sn} saniye icinde Google Flow videosu olusmadi."

    def _son_video_locator(self):
        assert self.page is not None
        videos = self.page.locator("video")
        sayi = videos.count()
        for i in range(sayi - 1, -1, -1):
            loc = videos.nth(i)
            try:
                if not loc.is_visible():
                    continue
                if self._son_video_src:
                    src = loc.evaluate(
                        "v => v.currentSrc || v.src || (v.querySelector('source') ? v.querySelector('source').src : '')"
                    )
                    if src == self._son_video_src:
                        return loc
                else:
                    return loc
            except Exception:
                continue
        if sayi > 0:
            return videos.last
        return None

    def son_videoyu_kaydet(self, hedef_taban_yolu: Path) -> Tuple[Path, Optional[str]]:
        """
        Olusturulan son videoyu guvenli sekilde .mp4 olarak kaydeder:
          1. Yontem: Video uzerindeki Download butonuna tikla (expect_download 45sn).
          2. Yontem (Yedek): Sayfa icinden fetch(video.src) + FileReader (blob -> base64).
        """
        assert self.page is not None
        hedef_taban_yolu = Path(hedef_taban_yolu)
        hedef_taban_yolu.parent.mkdir(parents=True, exist_ok=True)
        kayit_yolu = hedef_taban_yolu.with_suffix(".mp4")

        # 1. YONTEM: Download butonu + expect_download (45 saniye)
        try:
            son_video = self._son_video_locator()
            if son_video is not None:
                son_video.scroll_into_view_if_needed()
                son_video.hover()
                time.sleep(0.7)

            dl_btn = self.page.locator(
                'button[aria-label*="Download" i], '
                'button[mattooltip*="Download" i], '
                'button[data-test-id*="download" i], '
                'a[download]'
            ).last

            if dl_btn.count() > 0 and dl_btn.is_visible():
                try:
                    with self.page.expect_download(timeout=45000) as dl_info:
                        dl_btn.click()
                        # Flow bazen kalite alt menusu acabilir (Original 720p / Upscaled 1080p)
                        time.sleep(0.6)
                        kalite_opt = self.page.locator(
                            "[role='menuitem'], [role='option'], button"
                        ).filter(has_text=re.compile(r"Original|1080p|720p|MP4|Video", re.I))
                        if kalite_opt.count() > 0 and kalite_opt.first.is_visible():
                            kalite_opt.first.click()
                    download = dl_info.value
                    download.save_as(str(kayit_yolu))
                    if kayit_yolu.exists() and kayit_yolu.stat().st_size > 1024:
                        return kayit_yolu, "Flow Download butonu"
                except Exception:
                    try:
                        self.page.keyboard.press("Escape")
                    except Exception:
                        pass
        except Exception:
            pass

        # 2. YONTEM (Yedek): Sayfa icinden fetch(video.src) + FileReader (blob -> base64)
        veri = self.page.evaluate(
            """async (hedefSrc) => {
                const videos = Array.from(document.querySelectorAll('video'));
                let secilen = null;
                if (hedefSrc) {
                    secilen = videos.find(v => {
                        const s = v.currentSrc || v.src || (v.querySelector('source') ? v.querySelector('source').src : '');
                        return s === hedefSrc;
                    }) || null;
                }
                if (!secilen && videos.length > 0) {
                    secilen = videos[videos.length - 1];
                }
                const src = hedefSrc || (secilen ? (secilen.currentSrc || secilen.src || (secilen.querySelector('source') ? secilen.querySelector('source').src : '')) : '');
                if (!src) return null;

                let res;
                try {
                    res = await fetch(src, { credentials: 'include' });
                    if (!res.ok) throw new Error('HTTP ' + res.status);
                } catch (e) {
                    res = await fetch(src);
                }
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
                    duration: secilen && Number.isFinite(secilen.duration) ? secilen.duration : 0,
                    mime: blob.type || 'video/mp4'
                };
            }""",
            self._son_video_src,
        )

        if not veri or not veri.get("dataUrl"):
            raise RuntimeError("Kaydedilecek video Google Flow sayfasinda bulunamadi!")

        _, b64_data = str(veri["dataUrl"]).split(",", 1)
        ham_bayt = base64.b64decode(b64_data)
        if len(ham_bayt) < 1024:
            raise RuntimeError("Indirilen video verisi gecersiz veya cok kucuk.")

        kayit_yolu.write_bytes(ham_bayt)
        dur = float(veri.get("duration") or 0.0)
        if dur > 0:
            self.son_video_suresi = dur
        boyut_mb = len(ham_bayt) / (1024 * 1024)
        return kayit_yolu, f"Dogrudan video kaydi ({boyut_mb:.2f} MB)"

    def son_gorseli_kaydet(self, hedef_taban_yolu: Path) -> Tuple[Path, Optional[str]]:
        """Ortak surucu arayuzu uyumlulugu icin son_videoyu_kaydet takma adi."""
        return self.son_videoyu_kaydet(hedef_taban_yolu)
