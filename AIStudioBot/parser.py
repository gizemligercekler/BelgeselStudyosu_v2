import re
from dataclasses import dataclass
from pathlib import Path
from typing import List


TR_MAP = str.maketrans({
    "ç": "c", "Ç": "C",
    "ğ": "g", "Ğ": "G",
    "ı": "i", "İ": "I",
    "ö": "o", "Ö": "O",
    "ş": "s", "Ş": "S",
    "ü": "u", "Ü": "U",
})


@dataclass
class Sahne:
    no: int
    baslik: str
    zaman: str
    donem: str
    prompt: str

    def dosya_adi_tabani(self, hane: int = 2) -> str:
        temiz = self.baslik.translate(TR_MAP)
        # Parantez icindeki yillari kaldirmak istemiyorsan kalsin, sadece ozel karakterleri temizle
        temiz = re.sub(r"[^A-Za-z0-9\s_-]", "", temiz)
        temiz = re.sub(r"[\s-]+", "_", temiz).strip("_")
        # Cok uzun dosya adlarini kirp
        if len(temiz) > 70:
            temiz = temiz[:70].rstrip("_")
        numara = str(self.no).zfill(hane)
        return f"{numara}_{temiz}" if temiz else numara


def prompt_dosyasini_oku(dosya_yolu: Path) -> List[Sahne]:
    icerik = dosya_yolu.read_text(encoding="utf-8-sig")
    satirlar = icerik.splitlines()

    sahneler: List[Sahne] = []
    mevcut_no = None
    mevcut_baslik = ""
    mevcut_zaman = ""
    mevcut_donem = ""
    mevcut_prompt_satirlari: List[str] = []
    prompt_modunda = False

    baslik_re = re.compile(r"^(\d+)\.\s+(.+)$")

    def mevcut_sahneyi_kaydet():
        nonlocal mevcut_no, mevcut_baslik, mevcut_zaman, mevcut_donem, mevcut_prompt_satirlari, prompt_modunda
        if mevcut_no is not None and mevcut_prompt_satirlari:
            prompt_metni = " ".join(s.strip() for s in mevcut_prompt_satirlari if s.strip())
            sahneler.append(
                Sahne(
                    no=mevcut_no,
                    baslik=mevcut_baslik.strip(),
                    zaman=mevcut_zaman.strip(),
                    donem=mevcut_donem.strip(),
                    prompt=prompt_metni,
                )
            )
        mevcut_no = None
        mevcut_baslik = ""
        mevcut_zaman = ""
        mevcut_donem = ""
        mevcut_prompt_satirlari = []
        prompt_modunda = False

    for satir in satirlar:
        temiz = satir.strip()
        if not temiz:
            continue

        m = baslik_re.match(temiz)
        if m:
            mevcut_sahneyi_kaydet()
            mevcut_no = int(m.group(1))
            mevcut_baslik = m.group(2)
            continue

        if mevcut_no is None:
            continue

        if temiz.lower().startswith("zaman:"):
            mevcut_zaman = temiz.split(":", 1)[1].strip()
            prompt_modunda = False
        elif temiz.lower().startswith("dönem:") or temiz.lower().startswith("donem:"):
            mevcut_donem = temiz.split(":", 1)[1].strip()
            prompt_modunda = False
        elif temiz.lower().startswith("prompt:"):
            mevcut_prompt_satirlari = [temiz.split(":", 1)[1].strip()]
            prompt_modunda = True
        elif prompt_modunda:
            mevcut_prompt_satirlari.append(temiz)

    mevcut_sahneyi_kaydet()
    return sahneler