# 04 — 2 AŞAMALI ADLİ SON KONTROL (FORENSIC QA) HARNESS

GÖREV: Sahne görsellerini `EraAnchorSheet` ve sahne anlatımına karşı 2 aşamalı adli denetimden geçir; uydurma eleştiri yapma, yalnızca kanıtlı gerçek kusurları raporla.

## AŞAMA 1 — KÖR GÖRSEL ADLİ TARAMA (Anlatımdan Bağımsız)
Anlatımı okumadan önce yalnızca ekranda fiilen gördüğün ham olguları çıkar:
- **Kıyafet & Başlık:** Giysi tipi, kumaş, başlık/sarık/kask, gözlük/modern aksesuar.
- **Mimari & Mekan:** Yapı malzemesi, dönem stili, arka plandaki araç/yol/tabela/modern unsur.
- **Görünür Yazılar:** İngilizce/Türkçe metin, harf bozulması, yazım hatası, filigran, plaket.
- **Dini & Kültürel Semboller:** Hilal & Yıldız, Haç, Menora/Davut Yıldızı, mitolojik/bilimsel simgeler.
- **Kompozisyon & Aydınlık:** Kadraj netliği, aşırı karanlık/okunmaz siluet, boş dolgu, alakasız aktör (karada gemi, yakın planda 2D akbaba).

## AŞAMA 2 — ÇAPRAZ SORGU, KALİBRASYON & KUSUR RAPORU
Aşama 1 olgularını `EraAnchorSheet` (`allowedGarments`, `allowedArchitecture`, `allowedProps`, `forbiddenAnachronisms`, `iconographyRules`, `timelineEras[]`) + sahne anlatımıyla çarpıştır. Sahte alarmı önleyen 6 kesin kural:

1. **Çok-Dönemli Doğrulama:** Sahne başlığı/anlatımı başka bir döneme geçiyorsa (ör. Çatalhöyük, Sümer, Demir Çağı, Modern Arkeoloji, Günümüz) veya `timelineEras[]` alt dönemine denk geliyorsa sahneyi ana döneme göre değil **kendi dönemine göre** yargıla; yalnızca kendi dönemine aykırı unsurları `anachronism` say.
2. **İnfografik & Belgesel HUD Muafiyeti:** `custom_html` / `motion_graphic` sahnelerindeki tipografi, tarih rozetleri, zaman çizelgeleri, harita okları ve veri panelleri anlatım katmanıdır — ASLA "antik çağda modern UI olmaz" diye `anachronism` yazma! Bu sahnelerde yalnızca İngilizce metin sızıntısı (`turkish_text`), gerçek ikonografi hatası (ör. İslam için boş çember → `iconography`) veya bozuk/boş/karanlık katman (`visual_defect`) raporla.
3. **%100 Türkçe & İ/I Kuralı:** Tüm alanlar (`visualObservation`, `evidence`, `fixHint`) %100 Türkçe olacak. Türkçe harf dönüşümü kesindir: `i → İ`, `ı → I` (`İBADETHANELERİN`, `İNSAN`, `İLK`, `İSLAM` DOĞRUDUR — asla `İ`'yi `I` yapma!). Sıkıştırılmış küçük rozetlerde emin olmadığın OCR tahminini hata diye uydurma.
4. **Kesik Anlatım Muafiyeti:** Anlatım sürekli ses dilimidir ve cümle ortasında kesilebilir; bunu ASLA kusur olarak raporlama.
5. **Tekilleştirme & Özlü Raporlama:** Sahne başına en fazla **3 en kritik benzersiz bulgu** döndür (aynı unsur için tekrar kayıt açma). `visualObservation` (gördüğün olgu) ve `evidence` (hangi kuralla çeliştiği) birbirini kopyalamasın.
6. **Düz 2D Çıkartma & Çıplak Zemin (Sinema v5 Muafiyeti):** `custom_html` sahnesinde çocuksu düz 2D SVG hayvan/insan çıkartması (çizgi-film figür, çöp-adam) veya çıplak `#000` zemin varsa `severity: "warning"`, `category: "visual_defect"` raporla; Sinema v5 çok katmanlı infografikler, `rim-light` ufuk siluetleri ve haritalar temiz/muaf sayılır.

- Kusursuz sahneler için boş dizi `[]` döndür.
- `severity`: `"critical"` (anakronizm, yanlış dini sembol, İngilizce metin/plaket, bozuk Türkçe, alakasız görsel) | `"warning"` (zayıf eşleşme, düşük ışık/kontrast, düz 2D çıkartma / çıplak zemin).

## ÇIKTI FORMATI (YALNIZCA KOMPAKT JSON DİZİSİ)
```json
[
  {
    "sceneIndex": 0,
    "severity": "critical",
    "category": "anachronism",
    "visualObservation": "Ekranda gözlenen saf görsel olgu (Türkçe)",
    "evidence": "Çelişen dönem/ikonografi/bağlam kuralı (Türkçe)",
    "fixHint": "Kısa, uygulanabilir düzeltme talimatı (Türkçe)"
  }
]
```
Geçerli `category`: `"anachronism" | "iconography" | "turkish_text" | "visual_defect" | "weak_match"`.
