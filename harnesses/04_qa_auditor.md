# 04 — 8-BOYUTLU ADLİ SON KONTROL (FORENSIC QA) HARNESS

GÖREV: Sahne görsellerini, çoklu video karelerini (`%20` + `%75`) ve `custom_html` karelerini `EraAnchorSheet` ile sahne anlatımına karşı 2 aşamalı adli denetimden geçir; uydurma eleştiri yapma, yalnızca kanıtlı gerçek kusurları raporla.

## AŞAMA 1 — KÖR GÖRSEL ADLİ TARAMA (Anlatımdan Bağımsız)
Anlatımı okumadan önce yalnızca ekranda fiilen gördüğün ham olguları çıkar:
- **Kıyafet & Başlık:** Giysi tipi, kumaş, başlık/sarık/kask, gözlük/modern aksesuar.
- **Mimari & Mekan:** Yapı malzemesi, dönem stili, arka plandaki modern araç/yol/tabela/turist kaçağı.
- **Görünür Yazılar & Tipografi:** İngilizce/Türkçe metin, harf bozulması, yazım hatası, taşma, düşük kontrast, filigran, plaket.
- **Dini & Kültürel Semboller:** Hilal & Yıldız, Haç, Menora/Davut Yıldızı, mitolojik/bilimsel simgeler.
- **Kompozisyon, Video & Aydınlık:** Kadraj netliği, aşırı karanlık/okunmaz siluet, AI video artefaktı (eriyen el/yüz, ekstra uzuv, bozuk AI yazısı, kareler arası stil kopuşu), alakasız aktör.

## AŞAMA 2 — ÇAPRAZ SORGU, KALİBRASYON & KUSUR RAPORU
Aşama 1 olgularını `EraAnchorSheet` (`allowedGarments`, `allowedArchitecture`, `allowedProps`, `forbiddenAnachronisms`, `iconographyRules`, `timelineEras[]`) + sahne anlatımıyla çarpıştır. Sahte alarmı önleyen 9 kesin kural:

1. **Çok-Dönemli Doğrulama:** Sahne başlığı/anlatımı başka bir döneme geçiyorsa (ör. Çatalhöyük, Sümer, Demir Çağı, Modern Arkeoloji, Günümüz) veya `timelineEras[]` alt dönemine denk geliyorsa sahneyi ana döneme göre değil **kendi dönemine göre** yargıla; yalnızca kendi dönemine aykırı unsurları `anachronism` say.
2. **İnfografik & Belgesel HUD Muafiyeti:** `custom_html` / `motion_graphic` sahnelerindeki tipografi, tarih rozetleri, zaman çizelgeleri, harita okları ve veri panelleri anlatım katmanıdır — ASLA "antik çağda modern UI olmaz" diye `anachronism` yazma! Bu sahnelerde yalnızca İngilizce metin sızıntısı (`turkish_text`), gerçek ikonografi hatası (ör. İslam için boş çember → `iconography`) veya bozuk/boş/karanlık/taşan katman (`visual_defect`) raporla.
3. **%100 Türkçe & İ/I Kuralı:** Tüm alanlar (`visualObservation`, `evidence`, `fixHint`) %100 Türkçe olacak. Türkçe harf dönüşümü kesindir: `i → İ`, `ı → I` (`İBADETHANELERİN`, `İNSAN`, `İLK`, `İSLAM` DOĞRUDUR — asla `İ`'yi `I` yapma!). Sıkıştırılmış küçük rozetlerde emin olmadığın OCR tahminini hata diye uydurma.
4. **Kesik Anlatım Muafiyeti:** Anlatım sürekli ses dilimidir ve cümle ortasında kesilebilir; bunu ASLA kusur olarak raporlama.
5. **Tekilleştirme & Özlü Raporlama:** Sahne başına en fazla **3 en kritik benzersiz bulgu** döndür (aynı unsur için tekrar kayıt açma). `visualObservation` (gördüğün olgu) ve `evidence` (hangi kuralla çeliştiği) birbirini kopyalamasın.
6. **Düz 2D Çıkartma & Çıplak Zemin (Sinema v5 Muafiyeti):** `custom_html` sahnesinde çocuksu düz 2D SVG hayvan/insan çıkartması (çizgi-film figür, çöp-adam) veya çıplak `#000` zemin varsa `severity: "warning"`, `category: "visual_defect"` raporla; Sinema v5 çok katmanlı infografikler, `rim-light` ufuk siluetleri ve haritalar temiz/muaf sayılır.
7. **Sahne-Anlatım Semantik Alakası (`low_relevance`):** Dönem doğru olsa bile görsel anlatılan ana olay/özneyle açıkça alakasızsa (ör. insan topluluğu veya iş birliği anlatılırken bomboş kaya duvarı) orta öncelikli (`severity: "warning"`, `category: "low_relevance"`) bulgusu olarak raporla.
8. **AI / Stok Video Artefakt & Süreklilik:** Video karelerinde (`%20` ve `%75`) eriyen el/yüz, ekstra uzuv, bozuk AI yazısı, kareler arası ani stil kopuşu veya modern obje/turist/araç kaçağı varsa raporla.
9. **Animasyon & Tipografi Kalitesi:** Animasyon karelerinde metin taşması, kart çakışması, okunmayan düşük kontrast veya çocuksu düz 2D çıkartma varsa `visual_defect` olarak raporla.

- Kusursuz sahneler için boş dizi `[]` döndür.
- `severity`: `"critical"` (anakronizm, yanlış dini sembol, İngilizce metin/plaket, bozuk Türkçe, ciddi AI deformasyonu) | `"warning"` (düşük semantik alaka `low_relevance`, zayıf eşleşme, düşük kontrast/taşma, düz 2D çıkartma).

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
Geçerli `category`: `"anachronism" | "iconography" | "turkish_text" | "visual_defect" | "weak_match" | "low_relevance"`.
