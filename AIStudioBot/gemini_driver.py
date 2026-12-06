import base64
import re
import time
from pathlib import Path
from typing import Optional, Set, Tuple

from playwright.sync_api import Browser, Page, Playwright, sync_playwright


class GeminiDriver:
    TAM_EKRAN_EKI = "full-frame edge-to-edge photograph"

    KOTA_IFADELERI = [
        "quota",
        "rate limit",
        "too many requests",
        "429",
        "daily limit",
        "usage limit",
        "limit reached",
        "reached your limit",
        "reached the limit",
        "reached your image",
        "can't generate more images",
        "cannot generate more images",
        "generation limit",
        "try again tomorrow",
        "try again later",
        "come back tomorrow",
        "limitine ulaştınız",
        "sınırına ulaştınız",
    ]

    def __init__(self, debug_url: str = "http://127.0.0.1:9222"):
        self.debug_url = debug_url
        self.pw: Optional[Playwright] = None
        self.browser: Optional[Browser] = None
        self.page: Optional[Page] = None
        self.aktif_cozunurluk: str = "2K"
        self.aktif_oran: str = "16:9"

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

            # Acik sekmelerde gemini.google.com ara
            self.page = None
            for context in self.browser.contexts:
                for p in context.pages:
                    if "gemini.google.com" in p.url:
                        self.page = p
                        break
                if self.page:
                    break

            # Acik Gemini sekmesi yoksa mevcut oturumlu Chrome'da otomatik yeni sekme ac
            if not self.page:
                if not self.browser.contexts:
                    raise RuntimeError("Acik Chrome profili bulunamadi!")
                self.page = self.browser.contexts[0].new_page()
                self.page.goto("https://gemini.google.com/app", wait_until="domcontentloaded", timeout=30000)

            self.page.set_default_timeout(12000)
            self.page.set_default_navigation_timeout(20000)
            self.page.bring_to_front()
        except Exception:
            self.kapat()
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
        Gemini icin promptu temizler ve basina 16:9 + 2K/4K gorsel uretim komutunu ekler.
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

        return f"Generate a {self.aktif_oran}, {self.aktif_cozunurluk} resolution image: {temiz}"

    def _prompt_kutusunu_bul(self):
        assert self.page is not None
        adaylar = [
            self.page.locator("div.ql-editor[contenteditable='true']"),
            self.page.locator("rich-textarea [contenteditable='true']"),
            self.page.locator("[role='textbox'][contenteditable='true']"),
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

        # 1. Yontem: Ekranda 'New chat' butonu varsa tikla
        yeni_adaylar = [
            self.page.locator('a[href="/app"], a[href="https://gemini.google.com/app"]'),
            self.page.locator('button[aria-label*="New chat" i], a[aria-label*="New chat" i]'),
            self.page.locator('[data-test-id="new-chat-button"]'),
        ]
        for loc in yeni_adaylar:
            try:
                if loc.count() > 0 and loc.first.is_visible():
                    loc.first.click()
                    time.sleep(1.2)
                    if self.page.locator("model-response, user-query").count() == 0:
                        return
            except Exception:
                continue

        # 2. Yontem: Dogrudan temiz sohbet adresine git
        if "/app/" in self.page.url or self.page.locator("model-response, user-query").count() > 0:
            self.page.goto("https://gemini.google.com/app", wait_until="domcontentloaded", timeout=15000)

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
            "div.ql-editor[contenteditable='true'], rich-textarea [contenteditable='true'], [role='textbox']"
        ).first.wait_for(
            state="visible",
            timeout=int(max(4.0, min(15.0, kalan_sn)) * 1000),
        )
        time.sleep(0.6)
        _sure_kontrol("prompt kutusu")

        self._durum(f"⚙️ Gemini model ve ayar ({self.aktif_cozunurluk}) kontrol ediliyor...")
        self._neon_medium_kontrol_et()
        _sure_kontrol("model kontrolü")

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
                'button[aria-label*="Stop" i], button[mattooltip*="Stop" i]'
            )
            if stop_btn.count() > 0 and stop_btn.first.is_visible():
                return True
        except Exception:
            pass
        return False

    def kota_hatasi_kontrol(self) -> Optional[str]:
        assert self.page is not None
        try:
            metinler = self.page.evaluate(
                """() => {
                    const seciciler = [
                        '[role="alert"]',
                        'mat-snack-bar-container',
                        '.mat-mdc-snack-bar-container',
                        '.cdk-overlay-container',
                        'model-response'
                    ];
                    const sonuc = [];
                    for (const s of seciciler) {
                        document.querySelectorAll(s).forEach(el => {
                            const t = (el.innerText || '').trim();
                            if (t && t.length < 800) sonuc.push(t);
                        });
                    }
                    return sonuc;
                }"""
            )
        except Exception:
            return None

        for metin in metinler:
            kucuk = metin.lower()
            for ifade in self.KOTA_IFADELERI:
                if ifade in kucuk:
                    return " ".join(metin.split())[:180]
        return None

    def prompt_gonder_ve_bekle(self, prompt: str, zaman_asimi_sn: int = 120) -> Tuple[str, str]:
        """
        Donus: (durum, mesaj) -> "BASARILI" | "KOTA_DOLDU" | "HATA"
        """
        assert self.page is not None

        hazir_prompt = self._promptu_hazirla(prompt)
        onceki_srcler = self._mevcut_resim_srclerini_al()

        self._durum("📝 Gemini promptu yazılıyor ve gönderiliyor...")
        kutu = self._prompt_kutusunu_bul()
        kutu.click(timeout=8000)
        time.sleep(0.2)
        self.page.keyboard.press("Control+A")
        self.page.keyboard.press("Backspace")
        self.page.keyboard.insert_text(hazir_prompt)
        time.sleep(0.4)

        # Gonder butonuna tikla veya Enter'a bas
        gonder_btn = self.page.locator(
            'button[aria-label*="Send" i], button.send-button, button[mattooltip*="Send" i]'
        ).last
        if gonder_btn.count() > 0 and gonder_btn.is_visible() and gonder_btn.is_enabled():
            gonder_btn.click(timeout=8000)
        else:
            self.page.keyboard.press("Enter")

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
                        for (let i = imgs.length - 1; i >= 0; i--) {
                            const img = imgs[i];
                            const src = img.src || '';
                            if (!src || oncekiSet.has(src)) continue;
                            if (src.includes('googleusercontent.com/a/')) continue; // profil fotosunu atla
                            if (img.complete && img.naturalWidth >= 300 && img.naturalHeight >= 200) {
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
                time.sleep(1.2)
                return "BASARILI", f"Gemini gorseli olustu ({yeni_gorsel['width']}x{yeni_gorsel['height']})"

            if uretim_basladi_goruldu:
                bitti_sayaci += 1
                if bitti_sayaci >= 4:
                    kota_mesaji = self.kota_hatasi_kontrol()
                    if kota_mesaji:
                        return "KOTA_DOLDU", f"Gemini kota / limit uyarisi: {kota_mesaji}"
                    return "HATA", "Gemini yaniti bitirdi ama gorsel olusmadi (metin yaniti veya filtre olabilir)."

        return "HATA", f"{zaman_asimi_sn} saniye icinde gorsel olusmadi."

    def son_gorseli_kaydet(self, hedef_taban_yolu: Path) -> Tuple[Path, Optional[str]]:
        """
        Gemini'da tam cozunurluklu (2K/4K) dosyayi almak icin once Download butonunu kullanir,
        bulunamazsa dogrudan tarayicidan kaydeder.
        """
        assert self.page is not None
        hedef_taban_yolu.parent.mkdir(parents=True, exist_ok=True)
        self._durum("💾 Gemini görseli indiriliyor...")

        # 1. YONTEM (Oncelikli - Tam 2K/4K cozunurluk): Gorselin ustune gelip Download butonuna tiklamak
        try:
            son_img = self._son_buyuk_img_locator()
            if son_img is not None:
                son_img.scroll_into_view_if_needed(timeout=5000)
                son_img.hover(timeout=5000)
                time.sleep(0.7)

            dl_btn = self.page.locator(
                'button[aria-label*="Download" i], '
                'button[data-test-id*="download" i], '
                'button[mattooltip*="Download" i], '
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
                return kayit_yolu, "Gemini Download butonu"
        except Exception:
            pass

        # 2. YONTEM (Yedek): Tarayici icinden dogrudan gorsel verisini cekmek (15 sn fetch zaman asimi ile)
        veri = self.page.evaluate(
            """async () => {
                const imgs = Array.from(document.querySelectorAll('img'))
                    .filter(img => {
                        const src = img.src || '';
                        if (src.includes('googleusercontent.com/a/')) return false;
                        return img.complete && img.naturalWidth >= 300 && img.naturalHeight >= 200;
                    });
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
                        height: img.naturalHeight
                    };
                } finally {
                    clearTimeout(timer);
                }
            }"""
        )

        if not veri or not veri.get("dataUrl"):
            raise RuntimeError("Kaydedilecek gorsel Gemini sayfasinda bulunamadi!")

        _, b64_data = veri["dataUrl"].split(",", 1)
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
                bilgi = loc.evaluate(
                    "el => ({w: el.naturalWidth, h: el.naturalHeight, src: el.src || ''})"
                )
                if "googleusercontent.com/a/" in bilgi["src"]:
                    continue
                if bilgi["w"] >= 300 and bilgi["h"] >= 200:
                    return loc
            except Exception:
                continue
        return None