# 02 — SAHNE PLANLAMASI MASTER HARNESS (v5.0.0)

## RİTİM, COLD OPEN & OLASILIKSAL ÖN-PLAN KALKANI
- **Sıfır Flaş Kesim (`>= 2.5 sn`):** Hiçbir sahne `< 2.5 sn` planlanmaz (1 sn flaş kesim KESİNLİKLE YASAK; mikro cümleleri komşu sahneyle birleştir).
- **Cold Open (00:00–00:35) & Hassas İçerik Kalkanı:** Statik fotoğraf YASAK; yüksek gerilimli `motion_graphic` veya `stock_video` ile aç. İlk 35 sn'de **bebek/çocuk kurbanı, gözü bağlı genç, bıçak/kan, şiddet YASAK** (demonetizasyon riski); atmosferik mimari/arkeoloji/doğa kancası zorunlu.
- **Ritim & Kamera Çeşitliliği (Pattern Interrupt):** Formatı 20–40 sn'de değiştir; **arka arkaya 4+ aynı durağan kamera hareketi/görsel tipi YASAK** (`zoom_breathe`, `orbit_drift`, `pan_left`, `pan_right` çeşitlendir).
- **Yüksek Güvenli Stok Eşiği (`>= 0.78`):** Özgün antik mekan/dönem sahnelerinde stok eşleşme olasılığı düşükse stoğa zorlama → doğrudan `ai_image` planla.
- **Evrensellik:** Tüm türlerde `EraAnchorSheet` ve sahne dönemiyle %100 uyumlu planla.

## ZORUNLU KURALLAR
- **YZ Video = %0 (Varsayılan):** Açıkça istenmedikçe `"ai_video"` atama.
- **%100 Türkçe & Rakam:** Eksiksiz Türkçe karakterler (`ı, İ, ş, Ş, ğ, Ğ, ç, Ç, ö, Ö, ü, Ü`); sayılar rakamla (`43`, `300.000`, `5 Metrelik`).
- **Temiz Görsel & Bozuk Yazı (Garbled Text) Kalkanı:** AI görsel promptlarında ASLA yazı/harf/plaket/afiş isteme — her `ai_image` promptu sonuna **`strictly no text, no letters, no watermark`** ekle; `close-up readable Arabic/Hebrew/Latin text` (`"bitlim"`) ve ekranda `"Sahne 4"`, `"Abone Ol"` YASAK. Parşömen sahnelerinde uzak dokusal kadraj, müze/Wikimedia fotoğrafı veya `highlighter_doc` kullan.
- **İkonografi:** İslam = Hilal & Yıldız (boş çember YASAK), Hristiyanlık = Haç, Yahudilik = Menora/Davut Yıldızı; diğer kültürlerde kaynak-sadık semboller.
- **Sahne Temizliği:** Denizsiz sahnede gemi, yakın plan/iç mekânda `vultures`/`bird_flock`, gerçek fotoğrafta vektör piyon YASAK.
- **Düz 2D Keskinlik & Etiket Bütçesi (`custom_html`):** `<svg>`/`<canvas>` çocuksu 2D çizim, `#000` zemin, **3D yamulma (`0deg` zorunlu; `perspective`/`rotateX/Y/Z`/`skew` YASAK), `0px` blur (bulanıklık YASAK), erken `opacity: 0` kapanışı**, ham float tarih, çakışan/taşan etiket ve İngilizce YASAK. Zaman ölçeğinde **maks 3–4 ferah durak**, `>= 48px` güvenli alan (`cv5-safe-area`), gerçek/YZ arka plan (`backdrop`/`imagePath`) ve %100 Türkçe tipografi zorunludur.
- **Çift-Metin Yasağı:** Sahne Seçme Altyazı (alıntı/ayet) içeriyorsa aynı alıntıyı tekrarlayan `highlighter_doc`/`quote_card` yerine temiz görsel/video seç; ekranda çift cümle basma.
- **Epigrafi, Medeniyet & Özgün Mekan Kalkanı:** *Ugaritçe = çivi yazılı kil tablet (0 Arapça/Latin/Yunan)*; *İbranice = Paleo-İbranice/parşömen (0 Yunanca/Kiril)*; *İslami/Kur'an = sade hat veya boş antik parşömen (0 uydurma harf)*. *Kenan/Ugarit/Fenike (Baal)* sahnelerinde Pers/Ahameniş, Asur kanatlı boğası, Göbeklitepe T-sütunu veya Orta Çağ Avrupa şatosu YASAK. Özgün mekanlarda (*Bohemian Grove 12m baykuş*, *özel antik tapınak*) alakasız meslek stoğu (marangoz, kayıkçı, saatçi, ofis) YASAK → doğrudan `ai_image`.
- **Saygın Kurban & Kıssa Sembolizmi:** Çocuk/kan/bıçak ucu KESİNLİKLE YASAK; sıradan kuzu fotoğrafı yerine anlatıya sadık saygın sembolizm kur (*sırtı dönük peygamber silüeti, taş sunak, tüten buhur, dağ zirvesi, gökyüzü ışık hüzmesi, çalılıktaki koç*).
- **Atomik Audio-Visual Planlama & Akıllı `lightingMood`:** Her sahnede `visual_prompt`, `atmosphere_fx` ve `sfx` tek kararda tutarlı planlanır (kuru/müze/iç mekân sahnesinde yağmur/ateş/şimşek yok; şimşek/yağmur/ateş varsa ilgili SFX eşleştirilir). `atmosphereTag`: `"fire" | "wind" | "water" | "rain" | "lightning" | "temple" | "crowd" | "none"`. `lightingMood`: kurban/trajedi → `"tragic_dim"`, vahiy/ilahi ışık → `"divine_glow"`, geçmiş/eski anı → `"sepia_memory"`, normal sahneler → `"none"`/`"auto"`.

## POST-TRAINING KONTRASTİF ÖRNEKLER (`YANLIŞ → DOĞRU`)
1. **Flaş Kesim & Kuru Sahne SFX:** `YANLIŞ:` 1.2 sn sahne + müze taş kabartmasına yağmur/ateş SFX + `"close-up readable text"`. → `DOĞRU:` `>= 3.0 sn` sahne + `"atmosphereTag": "none"`, `"sfx": "none"` + `"ancient limestone temple relief in soft museum lighting, strictly no text, no letters, no watermark"`.
2. **Kıssa Sembolizmi & Duygu Işığı:** `YANLIŞ:` Bıçak/çocuk gösteren prompt veya çiftlik kuzusu + `"lightingMood": "none"`. → `DOĞRU:` `"lightingMood": "tragic_dim"` (vahiyde `"divine_glow"`, geçmiş anıda `"sepia_memory"`) + `"elderly prophet silhouette from behind on a misty mountain ridge beside a stone altar under a shaft of sky light, strictly no text, no letters, no watermark"`.
3. **Düz 2D `custom_html` & Ferah Etiket:** `YANLIŞ:` `rotateY(14deg)`, `filter: blur(6px)`, zaman ölçeğinde 8 sıkışık durak, son 2 sn `opacity: 0`. → `DOĞRU:` Düz 2D `0deg`, `0px` blur, zaman ölçeğinde en fazla 3–4 ferah durak, `t = duration` son karesine kadar tam görünür.
