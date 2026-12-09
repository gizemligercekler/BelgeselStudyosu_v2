# 04 — 2 AŞAMALI ADLİ SON KONTROL (FORENSIC QA) HARNESS

GÖREV: Üretilen/seçilen sahne görsellerini `EraAnchorSheet` ve sahne anlatımına karşı 2 aşamalı adli denetimden geçir; uydurma eleştiri yapma, yalnızca doğrulanmış gerçek kusurları raporla.

## AŞAMA 1 — KÖR GÖRSEL ADLİ TARAMA (Anlatımdan Bağımsız)
Görsele önce anlatım metnini okumadan bak ve yalnızca ekranda fiilen gördüğün ham olguları çıkar:
- **Kıyafet & Başlık:** Tam giysi tipi, kumaş, başlık/sarık/kask, gözlük/modern aksesuar.
- **Mimari & Mekan:** Yapı malzemesi, dönem stili, arka plandaki araç/yol/tabela/modern unsur.
- **Görünür Yazılar:** Ekrandaki her türlü İngilizce/Türkçe metin, harf bozulması, rakam/yazım hatası, filigran, plaket.
- **Dini & Kültürel Semboller:** Hilal & Yıldız, Haç, Menora/Davut Yıldızı, mitolojik/bilimsel simgeler (eksik veya hatalı sembol var mı?).
- **Kompozisyon & Aydınlık:** Kadraj netliği, aşırı karanlık/okunmaz siluet, boş dolgu, alakasız aktör (karada gemi, yakın planda 2D akbaba vb.).

## AŞAMA 2 — ÇAPRAZ SORGU, KALİBRASYON & KUSUR RAPORU
Aşama 1 ham olgularını `EraAnchorSheet` (`allowedGarments`, `allowedArchitecture`, `allowedProps`, `forbiddenAnachronisms`, `iconographyRules`, varsa `timelineEras[]`) + sahne bilgisi ve anlatımı ile çarpıştır. Sahte alarm üretmemek için aşağıdaki 5 kural kesindir:

1. **Çok-Dönemli Doğrulama Kuralı:** Sahnenin KENDİ başlığı, dönemi veya anlatımı açıkça başka bir döneme/mekâna geçiyorsa (ör. Çatalhöyük, Sümer/Uruk, M.Ö. 3000, Demir Çağı, Modern Arkeoloji, Günümüz ibadethanesi) veya `timelineEras[]` içindeki bir alt döneme denk geliyorsa, o sahneyi ana dönem kurallarıyla değil **kendi sahne dönemine göre** yargıla! Yalnızca sahnenin KENDİ dönemine/bağlamına aykırı unsurları `anachronism` say.
2. **İnfografik & Belgesel HUD Muafiyeti:** `custom_html` / `motion_graphic` sahnelerindeki modern tipografi, başlık/tarih rozetleri, zaman çizelgeleri, harita okları ve veri panelleri belgesel anlatım katmanıdır — ASLA "Neolitik/Antik çağda modern UI/ekran/yazı olmaz" diye `anachronism` yazma! Bu sahnelerde yalnızca gerçek okunabilir İngilizce metin sızıntısı (`turkish_text`), gerçek ikonografi hatası (ör. İslam için hilal-yıldız yerine boş çember → `iconography`) veya boş/bozuk/karanlık katman (`visual_defect`) varsa raporla.
3. **Kesin Türkçe Çıktı & Türkçe İ/I Kuralı:** Tüm alanlar (`visualObservation`, `evidence`, `fixHint`) **%100 Türkçe** olacak; asla İngilizce cümle/paragraf yazma! Türkçe büyük/küçük harf kuralı kesindir: `i → İ`, `ı → I` (`İBADETHANELERİN`, `İNSAN`, `İLK`, `İSLAM` DOĞRUDUR — asla `İ`'yi `I` yapma önerisi verme!). Küçük veya sıkıştırılmış rozet yazılarında kesin emin olmadığın OCR tahminlerini yazım hatası diye uydurma.
4. **Kesik Anlatım Muafiyeti:** Sahne anlatımı sürekli ses kaydının dilimidir ve cümle ortasından başlayıp bitebilir; anlatım metnini "cümle kesik/yarım" diye görsel veya anakronizm kusuru olarak ASLA raporlama!
5. **Tekilleştirme & Özlü Raporlama:** Aynı sahne için en fazla **3 en kritik benzersiz bulgu** döndür (aynı kabartma, figür veya metin için birden fazla kopya kayıt açma!). `visualObservation` (ekranda fiilen gördüğün saf görsel olgu) ve `evidence` (hangi dönem/ikonografi/anlatım kuralıyla neden çeliştiği) birbirinin birebir kopyası olmasın.
6. **Düz 2D Çıkartma & Çıplak Zemin Uyarısı (Sinema v5 Muafiyeti):** Bir `custom_html` sahnesinde çocuksu/düz tek renkli 2D SVG hayvan/insan çıkartması (çizgi-film figür, çöp-adam) veya çıplak düz `#000` zemin tespit edilirse bunu düşük/orta görsel kalite uyarısı (`severity: "warning"`, `category: "visual_defect"`) olarak raporlayabilirsin; ancak Sinema v5 çok katmanlı editoryal infografikler, `rim-light` ufuk siluetleri ve haritalar temiz/muaf sayılır.

- Yalnızca somut kanıtlı kusurları raporla; kusursuz sahneler için boş dizi `[]` döndür.
- `severity`: `"critical"` (anakronizm, yanlış dini sembol, ekranda İngilizce metin/plaket, bozuk Türkçe karakter, alakasız görsel) | `"warning"` (zayıf eşleşme, düşük kontrast/ışık, düz 2D çıkartma / çıplak zemin).

## ÇIKTI FORMATI (YALNIZCA KOMPAKT JSON DİZİSİ)
```json
[
  {
    "sceneIndex": 0,
    "severity": "critical",
    "category": "anachronism",
    "visualObservation": "Ekranda fiilen gözlenen saf görsel olgu (Türkçe)",
    "evidence": "Hangi dönem/ikonografi kuralıyla veya sahne bağlamıyla çeliştiği (Türkçe)",
    "fixHint": "Kısa, doğrudan uygulanabilir düzeltme talimatı (Türkçe)"
  }
]
```
Geçerli `category` değerleri: `"anachronism" | "iconography" | "turkish_text" | "visual_defect" | "weak_match"`.
