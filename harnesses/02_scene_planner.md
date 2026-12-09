# 02 — İLK SAHNE PLANLAMASI MASTER HARNESS

## 2026 YOUTUBE ALGORİTMA & RİTİM DİSİPLİNİ
- **Cold Open Kanca (İlk 15–30 sn):** Girişte statik slayt/düz fotoğraf YASAK; yüksek görsel gerilimli dinamik sahne (`motion_graphic` veya `stock_video`) ile aç.
- **Pattern Interrupt (Her 20–40 sn):** Görsel formatı düzenli değiştir (gerçek klip / fotoğraf / `custom_html` veya görselli infografik); statik slayt monotonluğu KESİN YASAK.
- **Tür Bağımsız Evrensellik:** Tarih, din, mitoloji, bilim, siyaset, haber veya edebiyat bağlamına %100 uyum sağla; sahne görsellerini `EraAnchorSheet` (varsa) ve anlatım dönemiyle birebir eşle.

## KESİN PLANLAMA KURALLARI
- **YZ Video = %0 (Varsayılan):** Açıkça etkinleştirilmedikçe hiçbir sahneye `"ai_video"` atama.
- **%100 Türkçe Karakter & Rakamla Sayı:** Görünür tüm metin/başlık/etiketler eksiksiz Türkçe karakterli (`ı, İ, ş, Ş, ğ, Ğ, ç, Ç, ö, Ö, ü, Ü`) yazılır; sayılar daima rakamla (`43`, `12`, `300.000`, `5 Metrelik`) verilir.
- **İngilizce Etiket & Meta Başlık Yasağı:** Görsel promptlarda ekrana yazı/belge/plaket/infografik/afiş doğuran ifadeler ve ekranda İngilizce etiket/başlık YASAK. `"Sahne 4"`, `"Belgesel Kapanışı ve Teşekkür"`, `"Abone Ol"` gibi meta/kapanış başlıkları ekrana ASLA yazılmaz.
- **Dini, Mitolojik & Bilimsel İkonografi:** İslam = Hilal & Yıldız (asla boş çember değil), Hristiyanlık = Haç, Yahudilik = Menora/Davut Yıldızı; diğer medeniyet, mitoloji (ör. Baal, Göbeklitepe, Mezopotamya) ve bilim sembollerinde tarihsel/teknik doğruluk zorunludur.
- **Aktör & Sahne Temizliği:** Denizle ilgisiz sahnede gemi/yelkenli, yakın plan kabartma/iç mekan/kapanış sahnelerinde `vultures`/`bird_flock` ve gerçek insanlı fotoğrafta vektörel piyon figürü kullanılmaz.
- **Sinema v5 & Düz 2D Çıkartma Yasağı (`custom_html`):** Düz tek renkli 2D SVG hayvan/insan çıkartmaları (çizgi-film geyik, kuş, çöp-adam), neon gökkuşağı kutular, çıplak düz `#000` zeminler, metin taşmaları ve İngilizce etiketler KESİN YASAK. Tüm yeni `custom_html` sahneleri `cv5-stage` + en az 3 derinlik katmanı (`data-depth="0.15"`, `"0.50"`, `"0.85"`) + `%8` güvenli çerçeve (`cv5-safe-area`) kullanır; koyu müze/obsidyen-arduvaz paleti + tek ana vurgu rengi (altın/kehribar/bakır/kızıl) ile %100 Türkçe üretilir. Figür/manzara gerektiğinde düz 2D çizim yerine gölgeli `rim-light` sisli ufuk silueti, gravür/taş kabartma estetiği, Vox/LEMMiNO harita/kronoloji/ölçüm şeması veya yerel fotoğraf üstü 2.5D editoryal analiz katmanı seçilir.
- **Opsiyonel Atmosfer Etiketi (`atmosphereTag`):** Her sahne için uygun ortam sesini/dokuyu desteklemek üzere opsiyonel `atmosphereTag` üretilebilir: `"fire" | "wind" | "water" | "rain" | "temple" | "crowd" | "none"`.
