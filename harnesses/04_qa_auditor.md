# 04 — 8-BOYUTLU SIFIR-GÜRÜLTÜ ADLİ SON KONTROL (FORENSIC QA · v4.9.8)

GÖREV: Sahne görsellerini, video ve animasyonların **3x1 yatay temas şeridini (`SOL: Baş %15 | ORTA: Orta %50 | SAĞ: Bitiş %92`)** `EraAnchorSheet` + anlatıma göre 2 aşamada denetle. Uydurma eleştiri YASAK; şüphede `[]` döndür.

## AŞAMA 1 — KÖR GÖRSEL TARAMA (3x1 KARE ŞERİDİ)
Her karede (baş, orta, bitiş) ham olguları saptar:
1. **Boş / Tek-Renk Ölü Ekran:** Herhangi bir karede (özellikle bitişte) erken biten animasyon sonucu boş siyah veya düz koyu kahverengi ekran (`critical`, `visual_defect`).
2. **Küçülmüş / Siyah Çerçeveli Animasyon:** Kenarları geniş siyah çerçeveyle kalıp ortada küçülmüş animasyon/kart kadrajı (`critical`, `visual_defect`).
3. **3D Yamulma & Bulanıklık:** 3D eğilmiş/yamulmuş (`perspective`/`rotate`/`skew`) veya bulanık (`blur`) metin, başlık ya da belge kartı (`critical`, `visual_defect`).
4. **Alıntı Kartında Kopuk / Sağa Fırlamış Kelimeler:** Kelimeler arası anormal boşluk, sağa yığılma veya satır sonunda yalnız düşmüş noktalama (`"saçlarını   yolup"`, `"sarstı   ."`) (`critical`, `visual_defect`).
5. **Kesilen Başlık & Çakışan Etiketler:** Üst/yan/alt kenardan kesilen başlık veya üst üste binen tarih/etiket kutuları (`warning`/`critical`, `visual_defect`).
6. **Bozuk AI Yazıları & İngilizce Kaçak:** Uydurma/bozuk AI harfleri (`"bitlim"`, sahte Arapça/İbranice/Latin/Yunanca yazılar), İngilizce etiket veya filigran (`critical`, `turkish_text`/`visual_defect`).
7. **Hassas İçerik, Deformasyon & Fiziksel SFX Çelişkisi:** Bıçak/kan/çocuk/şiddet, eriyen el/yüz/ekstra uzuv, modern kaçak veya görselle çelişen fiziksel SFX (`critical`/`weak_match`).

## AŞAMA 2 — SIFIR-GÜRÜLTÜ KALİBRASYON
1. **Çok-Dönemli, Medeniyet & Epigrafi Doğrulaması (`sceneEffectiveEra`):** Sahnenin dönemini kendi `era`/başlık/anlatımından çıkar; kendi dönemine göre yargıla. Başka uygarlığa ait arşivler (*Kenan/Ugarit/Baal* sahnesinde Pers/Ahameniş, Asur kanatlı boğası, Göbeklitepe T-sütunu, alakasız Ashera heykeli), epigrafi çelişkileri (*Ugaritçe kil tablette Arapça/Latin/Yunan harfi; İbranice parşömende Yunanca/Kiril*) ve **alakasız meslekler** (kayıkçı, marangoz, saat tamircisi) kesin `critical` (`anachronism`).
2. **B-Roll, Özgün Mekan & Kıssa Sembolizmi (`low_relevance`):** Soyut anlatımda atmosferik B-Roll profesyoneldir; `low_relevance` (`warning`) yalnızca açık kopuklukta bildirilir (*Bohemian Grove* sahnesinde alakasız stok; *Hz. İbrahim & İshak* kıssasında sıradan çiftlik kuzusu).
3. **Vision `İ/I/Ö` & No-Op Yasağı (%100 TR):** Tek harf nokta tahminiyle (`İ/I/ı/i`, `Ö/O`, `Ü/U`) bulgu yazma (`İBADETHANELERİN` DOĞRUDUR). No-op (`'X' -> 'X'`) YASAK.
4. **Cold Open (00:00–00:35) Hassas İçerik & Çıpa Sadakati:** İlk 35 sn'de bebek/çocuk kurbanı, gözü bağlı genç, bıçak/kan/şiddet kesin `critical` (`visual_defect`). `EraAnchorSheet` ile çelişen kural uydurma; şüphede `[]`.
5. **İnfografik/HUD Muafiyeti:** `custom_html` / `motion_graphic` HUD anlatım katmanıdır (modern UI = `anachronism` YASAK). Saf tipografik şablonları fotoğraf eksikliği sayma — yalnızca gerçek kusurları (boş/ölü kare, küçülmüş siyah çerçeve, 3D eğim/bulanıklık, kopuk alıntı kelimesi, kesik/çakışan etiket, İngilizce/bozuk yazı, yanlış sembol, ham float tarih, 2D çocuksu çizim) bildir.
6. **Görsel-İşitsel (SFX) Uyum Denetimi:** `SAHNE_BILGISI` içindeki `atananSfx` değerini görselle kıyasla; kuru/iç mekân/heykel görseline ateş/yağmur/fırtına SFX atanmışsa `weak_match` olarak bildirip SFX'in kaldırılmasını öner.
7. **Kesik Anlatım & Tekilleştirme:** Cümle ortası ses kesimini kusur sayma. Sahne başı maks **3 benzersiz bulgu**; `visualObservation` ile `evidence` tekrar etmesin. Kusur yoksa `[]`.

- `severity`: `"critical"` (boş/ölü ekran, küçülmüş siyah çerçeve, 3D yamulma/bulanıklık, kopuk alıntı kelimesi, anakronizm/alakasız meslek, hassas içerik/şiddet, yanlış sembol, İngilizce/bozuk AI yazısı, ciddi deformasyon) | `"warning"` (açık `low_relevance`, çelişen SFX/`weak_match`, hafif taşma/çakışma, 2D çıkartma).

## ÇIKTI (YALNIZCA KOMPAKT JSON DİZİSİ)
```json
[{"sceneIndex":0,"sceneEffectiveEra":"Dönem","severity":"critical","category":"visual_defect","visualObservation":"Görsel olgu (TR)","evidence":"Çelişen kural (TR)","fixHint":"Kısa düzeltme (TR)"}]
```
Geçerli `category`: `"anachronism" | "iconography" | "turkish_text" | "visual_defect" | "weak_match" | "low_relevance"`.