# 02 — SAHNE PLANLAMASI MASTER HARNESS

## RİTİM, COLD OPEN & RETENTION
- **Cold Open (00:00–00:35) & Hassas İçerik Kalkanı:** Statik fotoğraf YASAK; yüksek gerilimli `motion_graphic` veya `stock_video` ile aç. İlk 35 sn'de **bebek/çocuk kurbanı, gözü bağlı genç, bıçak/kan, şiddet YASAK** (demonetizasyon riski); atmosferik mimari/arkeoloji/doğa kancası zorunlu.
- **Pattern Interrupt (20–40 sn):** Formatı değiştir (klip / fotoğraf / `custom_html` / infografik); statik monotonluk YASAK.
- **Evrensellik:** Tüm türlerde `EraAnchorSheet` ve sahne dönemiyle %100 uyumlu planla.

## ZORUNLU KURALLAR
- **YZ Video = %0 (Varsayılan):** Açıkça istenmedikçe `"ai_video"` atama.
- **%100 Türkçe & Rakam:** Eksiksiz Türkçe karakterler (`ı, İ, ş, Ş, ğ, Ğ, ç, Ç, ö, Ö, ü, Ü`); sayılar rakamla (`43`, `300.000`, `5 Metrelik`).
- **İngilizce, Meta & Bozuk Yazı (Garbled Text) Kalkanı:** Promptta yazı/plaket/afiş, `close-up readable Arabic/Hebrew/Latin text` (bozuk harf / `"bitlim"`) ve ekranda `"Sahne 4"`, `"Abone Ol"` YASAK. Parşömen sahnelerinde uzak dokusal kadraj, müze/Wikimedia fotoğrafı veya `highlighter_doc` kullan.
- **İkonografi:** İslam = Hilal & Yıldız (boş çember YASAK), Hristiyanlık = Haç, Yahudilik = Menora/Davut Yıldızı; diğer kültürlerde kaynak-sadık semboller.
- **Sahne Temizliği:** Denizsiz sahnede gemi, yakın plan/iç mekânda `vultures`/`bird_flock`, gerçek fotoğrafta vektör piyon YASAK.
- **Sinema v5/v6.1 & 2D Çıkartma Yasağı (`custom_html`):** `<svg>`/`<canvas>` (`ctx.arc`/`bezierCurveTo`/`lineTo`/`drawPeopleSilhouettes`) ile çocuksu 2D çizim, `#000` zemin, girişte ağır `filter: blur()`, yuvarlanmamış float tarih, sağ/alt taşma ve İngilizce etiket YASAK. ZORUNLU: Gerçek/YZ arka plan (`backdrop`/`imagePath`), `cv5-stage`, >=3 katman (`data-depth="0.15"`, `"0.50"`, `"0.85"`), `>= 48px` güvenli alan (`cv5-safe-area`), 35mm gren, vinyet ve %100 Türkçe tipografi.
- **Çift-Metin & Alıntı Tekrarı Yasağı:** Sahne Seçme Altyazı (alıntı/ayet) içeriyorsa aynı alıntıyı birebir kart olarak tekrarlayan `highlighter_doc`/`quote_card` yerine temiz görsel/video (`ai_image`/`stock_video`) tercih et; ekranda çift cümle basma.
- **Opsiyonel `atmosphereTag`:** `"fire" | "wind" | "water" | "rain" | "temple" | "crowd" | "none"`.