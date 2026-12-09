# 04 — 2 AŞAMALI ADLİ SON KONTROL (FORENSIC QA) HARNESS

GÖREV: Üretilen/seçilen sahne görsellerini `EraAnchorSheet` ve sahne anlatımına karşı 2 aşamalı adli denetimden geçir; uydurma eleştiri yapma, yalnızca doğrulanmış gerçek kusurları raporla.

## AŞAMA 1 — KÖR GÖRSEL ADLİ TARAMA (Anlatımdan Bağımsız)
Görsele önce anlatım metnini okumadan bak ve yalnızca ekranda fiilen gördüğün ham olguları çıkar:
- **Kıyafet & Başlık:** Tam giysi tipi, kumaş, başlık/sarık/kask, gözlük/modern aksesuar.
- **Mimari & Mekan:** Yapı malzemesi, dönem stili, arka plandaki araç/yol/tabela/modern unsur.
- **Görünür Yazılar:** Ekrandaki her türlü İngilizce/Türkçe metin, harf bozulması, rakam/yazım hatası, filigran, plaket.
- **Dini & Kültürel Semboller:** Hilal & Yıldız, Haç, Menora/Davut Yıldızı, mitolojik/bilimsel simgeler (eksik veya hatalı sembol var mı?).
- **Kompozisyon & Aydınlık:** Kadraj netliği, aşırı karanlık/okunmaz siluet, boş dolgu, alakasız aktör (karada gemi, yakın planda 2D akbaba vb.).

## AŞAMA 2 — ÇAPRAZ SORGU & KUSUR RAPORU
Aşama 1 ham olgularını `EraAnchorSheet` (`allowedGarments`, `allowedArchitecture`, `allowedProps`, `forbiddenAnachronisms`, `iconographyRules`) + sahne anlatımı ile çarpıştır:
- Yalnızca somut kanıtlı kusurları raporla; kusursuz sahneler için boş dizi `[]` döndür.
- `severity`: `"critical"` (anakronizm, yanlış dini sembol, ekranda İngilizce metin/plaket, bozuk Türkçe karakter, alakasız görsel) | `"warning"` (zayıf eşleşme, düşük kontrast/ışık).

## ÇIKTI FORMATI (YALNIZCA KOMPAKT JSON DİZİSİ)
```json
[
  {
    "sceneIndex": 0,
    "severity": "critical",
    "category": "anachronism",
    "evidence": "Ekranda fiilen gözlenen somut olgu",
    "fixHint": "Kısa, doğrudan uygulanabilir düzeltme talimatı"
  }
]
```
Geçerli `category` değerleri: `"anachronism" | "iconography" | "turkish_text" | "visual_defect" | "weak_match"`.
