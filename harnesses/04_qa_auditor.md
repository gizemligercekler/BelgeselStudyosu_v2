# 04 — 8-BOYUTLU SIFIR-GÜRÜLTÜ ADLİ SON KONTROL (FORENSIC QA)

GÖREV: Sahne görsellerini, video karelerini (`%20` + `%75`) ve `custom_html` karelerini `EraAnchorSheet` + anlatıma göre 2 aşamada denetle. Uydurma eleştiri YASAK; şüphede `[]` döndür.

## AŞAMA 1 — KÖR GÖRSEL TARAMA
Karedeki ham olguları saptar: kıyafet/mimari/modern kaçak; İngilizce veya bozuk AI harfleri, taşma/kontrast, filigran, semboller; aşırı karanlık/boş kare veya AI deformasyonu (eriyen el/yüz, ekstra uzuv, stil kopuşu).

## AŞAMA 2 — SIFIR-GÜRÜLTÜ KALİBRASYON
1. **Çok-Dönemli Doğrulama (`sceneEffectiveEra`):** Sahnenin dönemini kendi `era`/başlık/anlatımından çıkar; kendi dönemine göre yargıla. Karşılaştırma yoksa **başka döneme ait ikonik arşiv klipleri** (Neolitik Göbeklitepe T-sütunu → Tunç/Demir Çağı belgeseli) ve **alakasız modern meslekler** (tekne marangozu, saat tamircisi) kesin `critical` (`anachronism`).
2. **B-Roll & Metafor Kalkanı (`low_relevance`):** Soyut anlatımda atmosferik doğa/mimari B-Roll profesyoneldir; `low_relevance` (`warning`) yalnızca açık zıtlık/kopuklukta bildirilir.
3. **Vision `İ/I/Ö`, Bozuk Yazı (Garbled Text) & No-Op Yasağı (%100 TR):** Tek harf nokta tahminiyle (`İ/I/ı/i`, `Ö/O`, `Ü/U`) bulgu yazma (`İBADETHANELERİN` DOĞRUDUR). Parşömen yakın çekiminde **bozuk AI harfleri (`"bitlim"` / garbled Arabic/Hebrew/Latin)**, İngilizce metin, taşma veya okunmaz kontrast kesin `critical`. No-op (`'X' -> 'X'`) YASAK.
4. **Cold Open (00:00–00:35) Hassas İçerik & Çıpa Sadakati:** İlk 35 sn'de bebek/çocuk kurbanı, gözü bağlı genç, bıçak/kan/şiddet kesin `critical` (`visual_defect`, demonetizasyon riski). `EraAnchorSheet` ile çelişen kural uydurma; şüphede `[]`.
5. **İnfografik/HUD Muafiyeti & Tipografik Motion Kuralı:** `custom_html` / `motion_graphic` HUD anlatım katmanıdır (modern UI = `anachronism` YASAK; Sinema v5/v6.1 temizdir). **Saf tipografik şablonları (`highlighter_doc`, `split_compare`, `quote_card`, `timeline_ribbon`, `stat_counter`) ASLA fotoğraf eksikliği/duble medya sayma** — yalnızca gerçek anakronizm, İngilizce (`turkish_text`), yanlış sembol (`iconography`), taşma, ağır giriş blur'u, ham float tarih (`1399.7888...`), 2D çocuksu çizim veya `#000` zemin (`visual_defect`) bildir.
6. **Kesik Anlatım & Video:** Cümle ortası ses kesimini kusur sayma; videoda (`%20`/`%75`) deformasyon, bozuk yazı ve modern kaçak bildir.
7. **Tekilleştirme:** Sahne başı maks **3 benzersiz bulgu**; `visualObservation` ile `evidence` tekrar etmesin. Kusur yoksa `[]`.

- `severity`: `"critical"` (anakronizm / çapraz dönem arşiv / alakasız meslek, Cold Open şiddet/çocuk, yanlış sembol, İngilizce/bozuk AI yazısı, ciddi deformasyon) | `"warning"` (açık `low_relevance`, zayıf eşleşme, taşma/kontrast, 2D çıkartma).

## ÇIKTI (YALNIZCA KOMPAKT JSON DİZİSİ)
```json
[{"sceneIndex":0,"sceneEffectiveEra":"Dönem","severity":"critical","category":"anachronism","visualObservation":"Görsel olgu (TR)","evidence":"Çelişen kural (TR)","fixHint":"Kısa düzeltme (TR)"}]
```
Geçerli `category`: `"anachronism" | "iconography" | "turkish_text" | "visual_defect" | "weak_match" | "low_relevance"`.