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
- **Sinema v5/v6.1 & Düz 2D Keskinlik Kuralı (`custom_html`):** `<svg>`/`<canvas>` (`ctx.arc`/`bezierCurveTo`/`lineTo`/`drawPeopleSilhouettes`) ile çocuksu 2D çizim, `#000` zemin, **3D yamulma (`perspective`/`rotateX`/`rotateY`/`rotateZ`/`skew`), giriş/çıkış `filter: blur()` ve bitişten önce kartları `opacity: 0` ile kapatıp boş ekrana düşürme**, yuvarlanmamış float tarih, sağ/alt taşma ve İngilizce etiket KESİNLİKLE YASAK. ZORUNLU: Gerçek/YZ arka plan (`backdrop`/`imagePath`), düz 2D jilet-keskin tipografi, `cv5-stage`, >=3 katman (`data-depth="0.15"`, `"0.50"`, `"0.85"`), `>= 48px` güvenli alan (`cv5-safe-area`), 35mm gren, vinyet ve %100 Türkçe tipografi.
- **Çift-Metin & Alıntı Tekrarı Yasağı:** Sahne Seçme Altyazı (alıntı/ayet) içeriyorsa aynı alıntıyı birebir kart olarak tekrarlayan `highlighter_doc`/`quote_card` yerine temiz görsel/video (`ai_image`/`stock_video`) tercih et; ekranda çift cümle basma.
- **Epigrafi, Medeniyet & Özgün Mekan Kalkanı:** *Ugaritçe = çivi yazılı kil tablet (Arapça/Latin/Yunan harfi YASAK)*; *İbranice = Paleo-İbranice / Ölü Deniz parşömeni (Yunanca/Kiril YASAK)*. *Kenan/Ugarit/Fenike (Baal)* sahnelerinde Pers/Ahameniş, Asur kanatlı boğası, Göbeklitepe T-sütunu veya alakasız tanrıça (Ashera) heykeli YASAK. *Bohemian Grove dev taş baykuş / sekoya ormanı* gibi özgün mekanlarda stok tam eşleşmiyorsa alakasız meslek stoğu (marangoz, kayıkçı, saat tamircisi) YASAK → doğrudan `ai_image` planla.
- **Saygın Kurban & Kıssa Sembolizmi:** Çocuk/kan/bıçak kesinlikle YASAK; ancak sahneyi sıradan kuzu fotoğrafına indirgeme — kıssaya sadık saygın sinematik sembolizm kur (*Hazreti İbrahim & İshak kıssası: yaşlı peygamber silüeti, taş sunak, gökyüzü ışık hüzmesi, dağ zirvesi*; antik kurban: *gece taş sunak, tüten buhur, gölge silüet*).
- **Görsel-İşitsel (Audio-Visual) SFX Uyumu:** `visual_prompt`, `atmosphere_fx` ve `sfx` tek tutarlı karar olarak planlanır. Yağmur, gök gürültüsü/yıldırım, ateş, deniz, rüzgar yalnızca görsel/atmosferde gerçekten varsa seslenir; kuru/iç mekân/heykel/alakasız görselde sessiz/nötr (`"none"`).
- **Opsiyonel `atmosphereTag`:** `"fire" | "wind" | "water" | "rain" | "lightning" | "temple" | "crowd" | "none"`.