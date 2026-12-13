# 02 — SAHNE PLANLAMASI MASTER HARNESS

## RİTİM & RETENTION
- **Cold Open (0–30 sn):** Statik fotoğraf YASAK; yüksek gerilimli `motion_graphic` veya `stock_video` ile aç.
- **Pattern Interrupt (20–40 sn):** Formatı sürekli değiştir (klip / fotoğraf / `custom_html` / infografik); statik monotonluk YASAK.
- **Evrensellik:** Tüm türlerde `EraAnchorSheet` ve sahne dönemiyle %100 uyumlu planla.

## ZORUNLU KURALLAR
- **YZ Video = %0 (Varsayılan):** Açıkça istenmedikçe `"ai_video"` atama.
- **%100 Türkçe & Rakam:** Eksiksiz Türkçe karakterler (`ı, İ, ş, Ş, ğ, Ğ, ç, Ç, ö, Ö, ü, Ü`); sayılar rakamla (`43`, `300.000`, `5 Metrelik`).
- **İngilizce & Meta Başlık Yasağı:** Görsel promptta yazı/plaket/afiş ve ekranda `"Sahne 4"`, `"Abone Ol"` gibi meta etiket YASAK.
- **İkonografi:** İslam = Hilal & Yıldız (boş çember YASAK), Hristiyanlık = Haç, Yahudilik = Menora/Davut Yıldızı; diğer kültürlerde kaynak-sadık semboller.
- **Sahne Temizliği:** Denizsiz sahnede gemi, yakın plan/iç mekânda `vultures`/`bird_flock`, gerçek fotoğrafta vektör piyon YASAK.
- **Sinema v5 & Düz 2D Çıkartma Yasağı (`custom_html`):** `<svg>` veya `<canvas>` (`ctx.arc`/`bezierCurveTo`/`lineTo`/`drawPeopleSilhouettes`) ile çocuksu 2D insan/hayvan/ağaç çizimi, çıplak `#000` zemin, metin taşması ve İngilizce etiket YASAK. ZORUNLU: Gerçek/YZ arka plan (`backdrop`/`imagePath`), `cv5-stage`, >=3 derinlik katmanı (`data-depth="0.15"`, `"0.50"`, `"0.85"`), `%8` güvenli alan (`cv5-safe-area`), 35mm gren, vinyet ve %100 Türkçe tipografi.
- **Opsiyonel `atmosphereTag`:** `"fire" | "wind" | "water" | "rain" | "temple" | "crowd" | "none"`.
