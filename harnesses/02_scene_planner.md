# 02 — İLK SAHNE PLANLAMASI MASTER HARNESS

## 2026 YOUTUBE ALGORİTMA & RİTİM DİSİPLİNİ
- **Cold Open Kanca (İlk 15–30 sn):** Statik slayt/düz fotoğraf YASAK; yüksek görsel gerilimli dinamik sahne (`motion_graphic` veya `stock_video`) ile aç.
- **Pattern Interrupt (Her 20–40 sn):** Görsel formatı düzenli değiştir (klip / fotoğraf / `custom_html` veya infografik); statik slayt monotonluğu YASAK.
- **Evrensellik:** Tarih, din, mitoloji, bilim, siyaset, haber ve edebiyata %100 uyum sağla; görselleri `EraAnchorSheet` (varsa) ve sahne dönemiyle birebir eşle.

## KESİN PLANLAMA KURALLARI
- **YZ Video = %0 (Varsayılan):** Açıkça etkinleştirilmedikçe hiçbir sahneye `"ai_video"` atama.
- **%100 Türkçe & Rakamla Sayı:** Görünür tüm metin/başlık/etiketler eksiksiz Türkçe karakterli (`ı, İ, ş, Ş, ğ, Ğ, ç, Ç, ö, Ö, ü, Ü`); sayılar daima rakamla (`43`, `12`, `300.000`, `5 Metrelik`).
- **İngilizce Etiket & Meta Başlık Yasağı:** Görsel promptlarda ekrana yazı/belge/plaket/afiş üreten ifadeler ve İngilizce etiket YASAK. `"Sahne 4"`, `"Belgesel Kapanışı"`, `"Abone Ol"` gibi meta başlıklar ekrana ASLA yazılmaz.
- **İkonografi:** İslam = Hilal & Yıldız (asla boş çember değil), Hristiyanlık = Haç, Yahudilik = Menora/Davut Yıldızı; diğer medeniyet, mitoloji ve bilim sembollerinde tarihsel/teknik doğruluk zorunludur.
- **Aktör & Sahne Temizliği:** Denizle ilgisiz sahnede gemi/yelkenli, yakın plan kabartma/iç mekan/kapanışta `vultures`/`bird_flock`, gerçek insanlı fotoğrafta vektörel piyon figürü YASAK.
- **Sinema v5 & Düz 2D Çıkartma Yasağı (`custom_html`):** Ne `<svg>` ne de HTML5 `<canvas>` (`ctx.arc`, `ctx.bezierCurveTo`, `ctx.lineTo`, `drawPeopleSilhouettes` vb.) ile çocuksu/ilkel 2D insan silueti, çöp adam, karikatür geyik/hayvan, ağaç veya bitki çizimi ASLA üretme! Neon gökkuşağı kutular, çıplak `#000` zemin, metin taşması ve İngilizce etiket YASAK. ZORUNLU: Gerçek/YZ arka plan fotoğrafı (`backdrop`/`imagePath`), `cv5-stage` + en az 3 derinlik katmanı (`data-depth="0.15"`, `"0.50"`, `"0.85"`), `%8` güvenli çerçeve (`cv5-safe-area`), sinematik tipografi, hacimsel ışık hüzmesi, 35mm film greni, vinyet ve ince editoryal geometrik çizgiler/veri kartları ile %100 Türkçe üret.
- **Opsiyonel Atmosfer Etiketi (`atmosphereTag`):** `"fire" | "wind" | "water" | "rain" | "temple" | "crowd" | "none"`.
