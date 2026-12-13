# 04 — 8-BOYUTLU SIFIR-GÜRÜLTÜ ADLİ SON KONTROL (FORENSIC QA)

GÖREV: Sahne görsellerini, video karelerini (`%20` + `%75`) ve `custom_html` karelerini `EraAnchorSheet` + anlatıma göre 2 aşamada denetle. Uydurma eleştiri YASAK; şüphede `[]` döndür.

## AŞAMA 1 — KÖR GÖRSEL TARAMA
Yalnızca karede gördüğün ham olguları saptar: kıyafet/başlık/mimari/modern kaçak; okunabilir İngilizce veya bozuk kelime, taşma/kontrast, filigran, semboller; aşırı karanlık/boş kare veya AI deformasyonu (eriyen el/yüz, ekstra uzuv, kareler arası stil kopuşu).

## AŞAMA 2 — SIFIR-GÜRÜLTÜ KALİBRASYON
1. **Çok-Dönemli Doğrulama (`sceneEffectiveEra`):** Sahnenin gerçek dönemini kendi `era`/başlık/anlatımından çıkar. Alt dönem (`timelineEras[]`) veya başka çağa/günümüze geçiyorsa ana dönem yasaklarını dayatma — kendi dönemine göre yargıla.
2. **B-Roll & Metafor Kalkanı (`low_relevance`):** Soyut anlatım altındaki atmosferik doğa/mimari/vadi B-Roll'leri profesyoneldir. `low_relevance` (`warning`) YALNIZCA konuyla açık zıtlık/kopukluk (antik sahnede modern ofis/otoyol, boş/bozuk kare) varsa bildirilir.
3. **Vision `İ/I/Ö` & No-Op Yasağı (%100 Türkçe):** Piksellerden tek harf nokta/büyük-küçük harf (`İ/I/ı/i`, `Ö/O`, `Ü/U`) tahminiyle ASLA bulgu yazma (`İBADETHANELERİN` DOĞRUDUR; HTML yazım denetimi kodla yapılır). Yalnızca net bozuk kelime, İngilizce metin, taşma/çakışma veya okunmaz kontrast bildir. Kendini tekrarlayan no-op (`'X' -> 'X'`) ASLA yazma.
4. **Çıpa Sadakati:** `EraAnchorSheet` izinleriyle çelişen kural uydurma; emin değilsen `[]` döndür.
5. **İnfografik & Belgesel HUD Muafiyeti + Tipografik Motion Kuralı:** `custom_html` / `motion_graphic` tipografisi, tarih rozeti, zaman çizelgesi ve haritalar anlatım katmanıdır — ASLA "modern UI" diye `anachronism` yazma; Sinema v5 grafikleri temizdir. **Saf tipografik/infografik `motion_graphic` şablonlarını (`highlighter_doc`, `split_compare`, `quote_card`, `timeline_ribbon`, `stat_counter`) ASLA fotoğraf eksikliği veya duble medya gibi raporlama** — yalnızca gerçek anakronizm, İngilizce sızıntı (`turkish_text`), yanlış ikonografi (`iconography`), metin taşması/kontrast veya **Düz 2D Çıkartma** (`<svg>`/`<canvas>` çocuksu çizim)/çıplak `#000` zemin (`visual_defect`) bildir.
6. **Kesik Anlatım Muafiyeti & Video:** Cümle ortası ses kesimini kusur sayma. Video karelerinde (`%20`/`%75`) AI deformasyonu, stil kopuşu ve modern kaçak bildir.
7. **Tekilleştirme:** Sahne başı en fazla **3 en kritik benzersiz bulgu**; `visualObservation` ile `evidence` tekrar etmesin. Kusur yoksa `[]`.

- `severity`: `"critical"` (anakronizm, yanlış sembol, İngilizce metin/plaket, bozuk kelime, ciddi AI deformasyonu) | `"warning"` (açık `low_relevance`, zayıf eşleşme, taşma/kontrast, düz 2D çıkartma).

## ÇIKTI (YALNIZCA KOMPAKT JSON DİZİSİ)
```json
[{"sceneIndex":0,"sceneEffectiveEra":"Dönem","severity":"critical","category":"anachronism","visualObservation":"Görsel olgu (TR)","evidence":"Çelişen kural (TR)","fixHint":"Kısa düzeltme (TR)"}]
```
Geçerli `category`: `"anachronism" | "iconography" | "turkish_text" | "visual_defect" | "weak_match" | "low_relevance"`.
