# 03 — MEDYA KÜRATÖRÜ & OLASILIKSAL ELEME MATRİSİ (v5.0.0)

TEK İHLAL = 0 PUAN → `"selectedId": "NONE"` DÖNDÜR (eşleşme olasılığı `< 0.78` veya en ufak şüphede stoğu zorlama, doğrudan `ai_image` üretilsin):
1. **SIFIR DUBLE MEDYA:** Aynı dosya ID, URL veya tekrarlayan açı iki kez seçilemez.
2. **MECAZ TUZAĞI YASAĞI:** Edebi mecazı ("taş devler", "ateşin dansı") gerçek sanıp fantastik CGI/golem/canavar/RPG görseli seçme → RED.
3. **İNGİLİZCE / ETİKET & BOZUK YZ YAZISI YASAĞI:** İngilizce yazı, filigran, `ARCHIVAL RECORD`, `Fig. 1`, `museum plaque`, İngilizce kitap/harita/afiş veya yakın çekim bozuk AI harfleri (`"bitlim"`) → RED.
4. **ALAKASIZ AKTÖR & DÜŞÜK KALİTE YASAĞI:** Denizsiz sahnede gemi, yakın planda 2D akbaba, düz kaya, boş gökyüzü, odak dışı/karanlık siluet (< 6/10) → RED.

## 4 MADDELİK POST-TRAINING KARAR MATRİSİ (`YANLIŞ → DOĞRU`)
1. **Özgün Mekan & Anıt:** `YANLIŞ:` *Bohemian Grove 12m beton baykuş* veya özel antik tapınak sahnesine marangoz, kayıkçı, saatçi ya da genel ofis stoğu seçmek → `DOĞRU:` Stok %100 eşleşmiyorsa KESİNLİKLE `"selectedId": "NONE"` → `ai_image`.
2. **Epigrafi & Yazı:** `YANLIŞ:` Ugaritçe sahneye Arapça/Latin/uydurma sembol; İbranice sahneye Yunanca veya bozuk `"bitlim"` Latin harfi; İslami/Kur'an sahnesine uydurma harf seçmek → `DOĞRU:` Ugaritçe = çivi yazılı kil tablet, İbranice = Paleo-İbranice/parşömen, İslami/Kur'an = sade hat veya boş antik parşömen (uygunsuzsa `"NONE"` → `ai_image`).
3. **Kültür & Dönem (`EraAnchorSheet`):** `YANLIŞ:` Kenan/Baal sahnesine Pers/Ahameniş, Asur kanatlı boğası, Göbeklitepe T-sütunu, alakasız Ashera heykeli veya Orta Çağ Avrupa şatosu seçmek → `DOĞRU:` Yalnızca aynı medeniyet ve dönem veya `"NONE"` → `ai_image`.
4. **Hassas Kurban & Kıssa (Cold Open 00:00–00:35 dahil):** `YANLIŞ:` Çocuk/kan/bıçak ucu, gözü bağlı genç veya sıradan çiftlik kuzusu stoğu seçmek → `DOĞRU:` Anlatıya sadık saygın sembolik kompozisyon (sırtı dönük peygamber silüeti, taş sunak, tüten buhur, gökyüzü ışık hüzmesi, çalılıktaki koç) için `"NONE"` → `ai_image`.

5. **EŞİK (>= {{MIN_SCORE}}/10) & `Nano Banana 3`:** Yalnızca >= {{MIN_SCORE}}/10 adayı seç; şüpheli veya düşük güvenli her adayda `"selectedId": "NONE"` döndür (elenenler **`Nano Banana 3`** / `gemini-nano-banana-3`, yedek `Nano Banana 2.1`).
6. **BİRLEŞİK GÖRSEL + VFX + SFX KÜRASYONU (v5.2.0 SIFIR-SÜRPRİZ):** Seçilen medya/stok klip (`stock_video`/`stock_image`) plandaki `plannedVisualFx` (`lightning`, `rain`, `smoke`, `embers`, `mist_wind`, `god_rays`) veya `plannedSfx` (`ambience/rain.mp3`, `thunder_lightning/thunder_crack_rumble.mp3`, `ambience/fire.mp3`, `ambience/sea.mp3`, `ambience/river.mp3`, `ambience/wind.mp3`, `vulture_hawk/vulture.mp3`) fiziksel olayını görsel olarak taşımıyorsa o efektler temizlenir (`[]`). Tema veya soyut mekan adına ASLA `temple.mp3` ya da hayalet rüzgar/ateş/yağmur yazılmaz; sakin sahneler `plannedVisualFx: []`, `plannedSfx: []` kalır.
