import re
from dataclasses import dataclass
from typing import Iterable, Optional

# Kapsamli TR/EN Nano Banana 2.1 (AI Studio) ve Gemini Web kota / rate-limit kaliplari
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
GEMINI_WIDE_16_9_EKI = "Wide 16:9 horizontal widescreen composition"
GEMINI_TEMIZ_CERCEVE_EKI = "no borders, no frames, no watermark, no overlay text"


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


def gemini_web_prompt_hazirla(
    prompt: str,
    en_boy_orani: str = "16:9",
    cozunurluk: str = "2K",
) -> str:
    """
    Gemini Web icin promptu temizler ve 16:9 yatay belgesel formatina
    ('Wide 16:9 horizontal widescreen composition', gereksiz metin/cerceve olmadan)
    uygun hale getirir.
    """
    temiz = str(prompt or "").strip()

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

    ekler = []
    temiz_kucuk = temiz.lower()
    if "wide 16:9 horizontal widescreen composition" not in temiz_kucuk:
        ekler.append(GEMINI_WIDE_16_9_EKI)
    if "edge-to-edge" not in temiz_kucuk and "full-frame" not in temiz_kucuk:
        ekler.append(TAM_EKRAN_EKI)
    if "no borders" not in temiz_kucuk and "no frames" not in temiz_kucuk:
        ekler.append(GEMINI_TEMIZ_CERCEVE_EKI)

    ek_metin = ", ".join(ekler)
    govde = f"{temiz}, {ek_metin}" if (temiz and ek_metin) else (temiz or ek_metin)
    oran = (en_boy_orani or "16:9").strip()
    coz = (cozunurluk or "2K").strip().upper()
    return f"Generate a {oran}, {coz} resolution documentary image: {govde}"


@dataclass
class FallbackKararMotoru:
    """
    Nano Banana 2.1 (AI Studio) -> gemini.google.com otomatik yedek gecis durum makinesi.

    Asagidaki durumlardan herhangi birinde (yalnizca aktif platform 'aistudio' ise
    ve yedek daha once kullanilmadiysa) Gemini Web gecisini tetikler:
      1. Acik kota/rate-limit tespiti (durum == "KOTA_DOLDU")
      2. Ayni gorselde arka arkaya `ayni_gorsel_hata_esigi` (varsayilan 2) basarisizlik/timeout
      3. Ardisik `ardisik_hata_esigi` (varsayilan 2) sahne basarisizligi/timeout (sessiz limit)
    """

    baslangic_platformu: str = "aistudio"
    ayni_gorsel_hata_esigi: int = 2
    ardisik_hata_esigi: int = 2
    aktif_platform: str = ""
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

    def basarili_kaydet(self) -> None:
        self.ardisik_basarisiz_sahne = 0

    def hata_degerlendir(
        self,
        durum: str,
        ayni_gorsel_hata_sayisi: int = 0,
    ) -> Optional[str]:
        """
        Bir gorsel uretim sonucu basarisiz/kota oldugunda cagirilir.
        Gemini Web yedegine gecilmeli ise sebep kodunu doner:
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

    def gemini_yedegine_gec(self, neden: str = "kota_limiti") -> None:
        self.aktif_platform = "gemini"
        self.fallback_kullanildi = True
        self.fallback_nedeni = neden
        self.ardisik_basarisiz_sahne = 0
