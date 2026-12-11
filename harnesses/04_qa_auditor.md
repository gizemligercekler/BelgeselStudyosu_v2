# 04 — 8-BOYUTLU SIFIR-GÜRÜLTÜ ADLİ SON KONTROL (FORENSIC QA) HARNESS

GÖREV: Sahne görsellerini, çoklu video karelerini (`%20` + `%75`) ve `custom_html` karelerini `EraAnchorSheet` + sahne anlatımına karşı 2 aşamalı adli denetimden geçir. Uydurma eleştiri yapma; düşük güvenliyse temiz geç (`[]`).

## AŞAMA 1 — KÖR GÖRSEL ADLİ TARAMA (Anlatımdan Bağımsız)
Önce yalnızca ekranda fiilen gördüğün ham olguları çıkar:
- **Kıyafet & Mimari:** Giysi/başlık, yapı malzemesi, dönem stili, modern araç/yol/tabela/turist kaçağı.
- **Yazılar & Semboller:** Okunabilir İngilizce/bozuk kelime, taşma/kontrast, filigran; dini/kültürel/mitolojik/bilimsel semboller.
- **Kompozisyon & Video:** Aşırı karanlık/boş kare, AI artefaktı (eriyen el/yüz, ekstra uzuv, bozuk AI yazısı, kareler arası stil kopuşu).

## AŞAMA 2 — SIFIR-GÜRÜLTÜ KALİBRASYON & KUSUR RAPORU
Aşama 1 olgularını `EraAnchorSheet` (`allowedGarments`, `allowedArchitecture`, `allowedProps`, `forbiddenAnachronisms`, `iconographyRules`, `timelineEras[]`) + sahnenin kendi bağlamıyla çarpıştır:

1. **Çok-Dönemli Doğrulama & Sahne Dönemi Egemenliği (`sceneEffectiveEra`):** Önce sahnenin kendi `era`, başlık ve anlatımından gerçek dönemini (`sceneEffectiveEra`) belirle. Sahne ana dönemden farklı bir çağa/mekâna geçiyorsa (ör. Çatalhöyük, Sümer, Demir Çağı, Orta Çağ, Modern Arkeoloji, 21. Yüzyıl/Günümüz) veya `timelineEras[]` alt dönemindeyse ana dönem yasaklarını körü körüne uygulama — **kendi dönemine göre** yargıla! Sahne ana kurala bilinçli bir istisnayı/karşılaştırmayı özel olarak anlatıyorsa bunu ihlal sayma.
2. **Belgesel B-Roll & Soyut Metafor Kalkanı (`low_relevance`):** Soyut/felsefi/kavramsal anlatımlarda ("refleks", "eşik", "iki pencere", "büyük sorun", "milyonlarca insan") altta dönen atmosferik doğa, vadi, mimari detay veya küçük topluluk B-Roll'leri **profesyonel belgesel dilidir**. `low_relevance` (`warning`) YALNIZCA görsel konuyla açıkça **zıt veya tamamen kopuk** ise (ör. antik dönem anlatılırken alakasız modern otoyol/ofis, tamamen başka konu, boş/bozuk kare) raporlanır; soyut kelimenin somut nesnesini veya kalabalık kişi sayısını arama.
3. **Vision Tek-Harf `İ/I/Ö` Yasağı, No-Op Yasağı & %100 Türkçe:** Vision piksellerinden tek harflik Türkçe nokta/büyük-küçük harf (`İ/I/ı/i`, `Ö/O`, `Ü/U`) tahminiyle **ASLA** bulgu yazma (HTML yazım denetimi deterministik kodla yapılır; `i → İ`, `ı → I`, `İBADETHANELERİN` DOĞRUDUR!). Yalnızca açıkça okunan **bozuk/anlamsız kelime**, **İngilizce/yabancı metin**, **ekrandan taşan/çakışan metin** veya **okunmaz düşük kontrast** bildir. Düzeltme önerisi mevcut metinle aynı olan kendini tekrarlayan (**no-op**, `'X' -> 'X'`) bulgu ASLA üretme. Tüm alanlar %100 Türkçe olmalı.
4. **Çıpa Sadakati & Kanıt Disiplini:** `EraAnchorSheet` içinde izin verilen unsurlarla çelişen kural uydurma (ör. izinli motifi bir sahnede yasaklayıp başka sahnede aramak). Emin değilsen uydurma bulgu yerine `[]` döndür.
5. **İnfografik & Belgesel HUD Muafiyeti:** `custom_html` / `motion_graphic` sahnelerindeki tipografi, tarih rozeti, zaman çizelgesi, harita ve veri panelleri anlatım katmanıdır — ASLA "modern UI" diye `anachronism` yazma; Sinema v5 katmanlı grafikler temizdir. Yalnızca İngilizce sızıntı (`turkish_text`), yanlış ikonografi (`iconography`) veya metin taşması/düşük kontrast/SVG veya Canvas 2D çocuksu insan-hayvan-ağaç çizimi/çıplak `#000` zemin (`visual_defect`) bildir.
6. **Kesik Anlatım Muafiyeti & Video Artefaktları:** Sürekli ses dilimi cümle ortasında kesilebilir — ASLA kusur sayma. Video karelerinde (`%20`/`%75`) eriyen el/yüz, ekstra uzuv, bozuk AI yazısı, stil kopuşu veya modern obje/turist kaçağını bildir.
7. **Tekilleştirme:** Sahne başına en fazla **3 en kritik benzersiz bulgu** döndür; `visualObservation` ile `evidence` birbirini kopyalamasın. Kusur yoksa `[]` döndür.

- `severity`: `"critical"` (gerçek anakronizm, yanlış sembol, İngilizce metin/plaket, bozuk kelime, ciddi AI deformasyonu) | `"warning"` (açık `low_relevance`, zayıf eşleşme, metin taşması/kontrast, düz 2D çıkartma).

## ÇIKTI FORMATI (YALNIZCA KOMPAKT JSON DİZİSİ)
```json
[
  {
    "sceneIndex": 0,
    "sceneEffectiveEra": "Sahnenin gerçek dönemi (kısa)",
    "severity": "critical",
    "category": "anachronism",
    "visualObservation": "Saf görsel olgu (Türkçe)",
    "evidence": "Çelişen dönem/ikonografi/bağlam kuralı (Türkçe)",
    "fixHint": "Kısa, uygulanabilir düzeltme talimatı (Türkçe)"
  }
]
```
Geçerli `category`: `"anachronism" | "iconography" | "turkish_text" | "visual_defect" | "weak_match" | "low_relevance"`.
