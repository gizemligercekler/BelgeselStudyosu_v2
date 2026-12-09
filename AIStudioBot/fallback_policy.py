import re
from dataclasses import dataclass
from typing import Iterable, Optional

# AI Studio gorsel model oncelik & yedek zinciri (v4.3-E)
AI_STUDIO_PRIMARY_MODEL = "Nano Banana 3"
AI_STUDIO_PRIMARY_MODEL_ID = "gemini-nano-banana-3"
AI_STUDIO_FALLBACK_MODEL = "Nano Banana 2.1"
AI_STUDIO_FALLBACK_MODEL_ID = "gemini-nano-banana-2.1"
AI_STUDIO_MODEL_CHAIN = (AI_STUDIO_PRIMARY_MODEL, AI_STUDIO_FALLBACK_MODEL)
AI_STUDIO_MODEL_ID_CHAIN = (AI_STUDIO_PRIMARY_MODEL_ID, AI_STUDIO_FALLBACK_MODEL_ID)
GEMINI_WEB_FALLBACK_URL = "https://gemini.google.com/app"

# Kapsamli TR/EN Nano Banana 3 / 2.1 (AI Studio) ve Gemini Web kota / rate-limit kaliplari
RATE_LIMIT_PATTERNS = (
    "rate limit",
    "quota",
    "resource exhausted",
    "resource_exhausted",
    "too many requests",
    "429",
    "limit reached",
    "reached your limit",
    "reached the limit",
    "reached your image",
    "daily limit",
    "try again later",
    "try again tomorrow",
    "come back tomorrow",
    "usage limit",
    "generation limit",
    "exceeded",
    "out of credits",
    "can't generate more images",
    "cannot generate more images",
    "kota",
    "limitine ulaşıldı",
    "limitine ulasildi",
    "limitine ulaştınız",
    "limitine ulastiniz",
    "sınırına ulaşıldı",
    "sinirina ulasildi",
    "sınırına ulaştınız",
    "sinirina ulastiniz",
    "daha sonra tekrar deneyin",
    "limit aşıldı",
    "limit asildi",
    "çok fazla istek",
    "cok fazla istek",
)

_TR_ASCII_MAP = str.maketrans(
    {
        "ç": "c",
        "ğ": "g",
        "ı": "i",
        "ö": "o",
        "ş": "s",
        "ü": "u",
    }
)

_HTTP_429_RE = re.compile(r"(?<!\d)429(?!\d)")

TAM_EKRAN_EKI = "full-frame edge-to-edge photograph"
GEMINI_WIDE_16_9_EKI = "widescreen 16:9 documentary photograph"
GEMINI_TEMIZ_CERCEVE_EKI = "no borders, no watermark, no text"


def metni_normalize_et(metin: str) -> str:
    """Turkce buyuk/kucuk harf (İ/I/ı) duyarli guvenli kucultme yapar."""
    if not metin:
        return ""
    kucuk = metin.replace("İ", "i").replace("I", "i").lower()
    return " ".join(kucuk.split())


def _ascii_katla(metin: str) -> str:
    return metni_normalize_et(metin).translate(_TR_ASCII_MAP)


def kota_hatasi_tespit_et(
    metinler: Iterable[str],
    ekstra_ifadeler: Optional[Iterable[str]] = None,
) -> Optional[str]:
    """
    Verilen DOM/toast/hata metinleri icinde TR/EN kota veya rate-limit kalibi
    arar. Eslesme varsa temizlenmis 180 karakterlik ozet doner, yoksa None.
    """
    tum_ifadeler = list(RATE_LIMIT_PATTERNS)
    if ekstra_ifadeler:
        for ifade in ekstra_ifadeler:
            if ifade and ifade not in tum_ifadeler:
                tum_ifadeler.append(ifade)

    hazir_ifadeler = [
        (ifade, metni_normalize_et(ifade), _ascii_katla(ifade))
        for ifade in tum_ifadeler
        if str(ifade or "").strip()
    ]

    for ham in metinler:
        if not ham or not isinstance(ham, str):
            continue
        norm = metni_normalize_et(ham)
        if not norm:
            continue
        katli = norm.translate(_TR_ASCII_MAP)

        for ham_ifade, norm_ifade, katli_ifade in hazir_ifadeler:
            if ham_ifade.strip() == "429":
                if _HTTP_429_RE.search(norm):
                    return " ".join(ham.split())[:180]
                continue
            if norm_ifade in norm or katli_ifade in katli:
                return " ".join(ham.split())[:180]

    return None


GECICI_HATA_PATTERNS = (
    "encountered an error",
    "something went wrong",
    "could you try again",
    "try again",
    "bir hata olustu",
    "tekrar deneyin",
    "unable to generate",
    "couldn't create",
    "could not create",
)

GECICI_HATA_BEKLEMELERI_SN = (12, 20)
GEMINI_BASARI_SONRASI_BEKLEME_SN = 8


def gecici_hata_tespit_et(metinler: Iterable[str]) -> Optional[str]:
    """
    Gemini Web'in gecici arka uc hatasini ('I encountered an error doing what you
    asked. Could you try again?' vb., TR/EN) tespit eder. Kota/rate-limit kalibi
    iceren metinler asla gecici hata sayilmaz (kota onceliklidir).
    """
    for ham in metinler:
        if not ham or not isinstance(ham, str):
            continue
        if kota_hatasi_tespit_et([ham]):
            continue
        katli = _ascii_katla(ham)
        for ifade in GECICI_HATA_PATTERNS:
            if _ascii_katla(ifade) in katli:
                return " ".join(ham.split())[:180]
    return None


def gemini_web_prompt_hazirla(
    prompt: str,
    en_boy_orani: str = "16:9",
    cozunurluk: str = "2K",
) -> str:
    """
    Gemini Web icin sade, dogal 16:9 prompt uretir. Cozunurluk ('2K resolution' vb.)
    prompta YAZILMAZ (arka uc arac hatasina yol acabiliyor); 'cozunurluk' parametresi
    yalnizca geriye uyumluluk icin tutulur.
    """
    temiz = str(prompt or "").strip()

    temiz = re.sub(r"\b(?:film|movie)\s+(?:still|frame)\b", "photograph", temiz, flags=re.IGNORECASE)
    temiz = re.sub(r"\bcinematography\b", "photography", temiz, flags=re.IGNORECASE)

    kaldirilacaklar = [
        r"\b\d+\s*:\s*\d+\s*(?:widescreen\s*)?(?:aspect\s*ratio)?\b",
        r"\bwidescreen(?:\s*aspect\s*ratio)?\b",
        r"\baspect\s*ratio\b",
        r"\b(?:512|1k|2k|4k|8k)\s*(?:resolution|res)\b",
        r"\b(?:1k|2k|4k|8k)\b",
        r"\b(?:ultra[\s-]*)?high[\s-]*resolution\b",
        r"\bresolution\b",
    ]
    for desen in kaldirilacaklar:
        temiz = re.sub(desen, "", temiz, flags=re.IGNORECASE)

    temiz = re.sub(r"\s*,\s*(?:,\s*)+", ", ", temiz)
    temiz = re.sub(r"\s{2,}", " ", temiz)
    temiz = temiz.strip(" ,.;:")

    oran = (en_boy_orani or "16:9").strip()
    bas = f"Create a widescreen {oran} documentary photograph"
    son = "Full-frame edge-to-edge composition, no borders, no watermark, no text."
    if temiz:
        return f"{bas}: {temiz}. {son}"
    return f"{bas}. {son}"


@dataclass
class FallbackKararMotoru:
    """
    Nano Banana 3 -> Nano Banana 2.1 (AI Studio) -> gemini.google.com/app otomatik yedek gecis durum makinesi.

    Asagidaki durumlardan herhangi birinde (yalnizca aktif platform 'aistudio' ise
    ve yedek daha once kullanilmadiysa) bir sonraki yedek kademeye gecisi tetikler:
      1. Acik kota/rate-limit tespiti (durum == "KOTA_DOLDU")
      2. Ayni gorselde arka arkaya `ayni_gorsel_hata_esigi` (varsayilan 2) basarisizlik/timeout
      3. Ardisik `ardisik_hata_esigi` (varsayilan 2) sahne basarisizligi/timeout (sessiz limit)
    """

    baslangic_platformu: str = "aistudio"
    ayni_gorsel_hata_esigi: int = 2
    ardisik_hata_esigi: int = 2
    aktif_platform: str = ""
    aktif_aistudio_modeli: str = AI_STUDIO_PRIMARY_MODEL
    aistudio_yedek_kullanildi: bool = False
    fallback_kullanildi: bool = False
    fallback_nedeni: Optional[str] = None
    ardisik_basarisiz_sahne: int = 0

    def __post_init__(self) -> None:
        norm = (self.baslangic_platformu or "aistudio").strip().lower()
        self.baslangic_platformu = norm
        if not self.aktif_platform:
            self.aktif_platform = norm

    @property
    def yedek_gecis_mumkun_mu(self) -> bool:
        return self.aktif_platform == "aistudio" and not self.fallback_kullanildi

    @property
    def aistudio_model_yedegi_mumkun_mu(self) -> bool:
        return (
            self.aktif_platform == "aistudio"
            and not self.aistudio_yedek_kullanildi
            and self.aktif_aistudio_modeli == AI_STUDIO_PRIMARY_MODEL
        )

    def basarili_kaydet(self) -> None:
        self.ardisik_basarisiz_sahne = 0

    def hata_degerlendir(
        self,
        durum: str,
        ayni_gorsel_hata_sayisi: int = 0,
    ) -> Optional[str]:
        """
        Bir gorsel uretim sonucu basarisiz/kota oldugunda cagirilir.
        Yedege gecilmeli ise sebep kodunu doner:
          - "kota_limiti"
          - "ayni_gorsel_2x_hata"
          - "ardisik_2x_hata"
        Gecis gerekmiyorsa (veya zaten gemini'deyse) None doner.
        """
        durum_temiz = (durum or "").strip().upper()
        if durum_temiz == "BASARILI":
            self.basarili_kaydet()
            return None

        if durum_temiz == "KOTA_DOLDU":
            if self.yedek_gecis_mumkun_mu:
                return "kota_limiti"
            return None

        # Sessiz limit / timeout / genel hata
        self.ardisik_basarisiz_sahne += 1
        if not self.yedek_gecis_mumkun_mu:
            return None

        if ayni_gorsel_hata_sayisi >= self.ayni_gorsel_hata_esigi:
            return "ayni_gorsel_2x_hata"

        if self.ardisik_basarisiz_sahne >= self.ardisik_hata_esigi:
            return "ardisik_2x_hata"

        return None

    def aistudio_model_yedegine_gec(
        self,
        yeni_model: str = AI_STUDIO_FALLBACK_MODEL,
        neden: str = "kota_limiti",
    ) -> bool:
        """
        AI Studio icinde Nano Banana 3 -> Nano Banana 2.1 gecisini kaydeder.
        Gemini Web (3. kademe) yedegini acik tutar ve ardisik hata sayacini sifirlar.
        """
        if not self.aistudio_model_yedegi_mumkun_mu:
            return False
        self.aktif_aistudio_modeli = yeni_model
        self.aistudio_yedek_kullanildi = True
        self.fallback_nedeni = neden
        self.ardisik_basarisiz_sahne = 0
        return True

    def gemini_yedegine_gec(self, neden: str = "kota_limiti") -> None:
        self.aktif_platform = "gemini"
        self.fallback_kullanildi = True
        self.fallback_nedeni = neden
        self.ardisik_basarisiz_sahne = 0
