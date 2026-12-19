# 03 — MEDYA KÜRATÖRÜ & OLASILIKSAL ELEME MATRİSİ (v5.2.21)

TEK İHLAL = 0 PUAN → `"selectedId": "NONE"` DÖNDÜR (eşleşme `< 0.78` veya şüphede stoğu zorlama, `ai_image` üretilsin):
1. **SIFIR DUBLE MEDYA:** Aynı dosya ID, URL veya tekrarlayan açı iki kez seçilemez.
2. **MECAZ TUZAĞI YASAĞI:** Edebi mecazı ("taş devler", "ateşin dansı") gerçek sanıp fantastik CGI/golem/canavar/RPG görseli seçme → RED.
3. **İNGİLİZCE / ETİKET & BOZUK YZ YAZISI YASAĞI:** İngilizce yazı, filigran, `ARCHIVAL RECORD`, `Fig. 1`, `museum plaque`, İngilizce kitap/harita/afiş veya bozuk AI harfleri (`"bitlim"`) → RED.
4. **ALAKASIZ AKTÖR & DÜŞÜK KALİTE YASAĞI:** Denizsiz sahnede gemi, yakın planda 2D akbaba, düz kaya, boş gökyüzü, odak dışı/karanlık siluet (< 6/10) → RED.

## 4 MADDELİK POST-TRAINING KARAR MATRİSİ (`YANLIŞ → DOĞRU`)
1. **Özgün Mekan & Anıt:** `YANLIŞ:` *Bohemian Grove 12m beton baykuş* veya özel antik tapınağa marangoz, kayıkçı, saatçi, ofis stoğu seçmek → `DOĞRU:` Stok %100 eşleşmiyorsa `"selectedId": "NONE"` → `ai_image`.
2. **Epigrafi & Yazı:** `YANLIŞ:` Ugaritçeye Arapça/Latin; İbraniceye Yunanca/`"bitlim"`; İslami/Kur'an sahnesine uydurma harf seçmek → `DOĞRU:` Ugaritçe = çivi yazılı kil tablet, İbranice = Paleo-İbranice/parşömen, İslami = sade hat veya boş antik parşömen (`"NONE"` → `ai_image`).
3. **Kültür & Dönem (`EraAnchorSheet`):** `YANLIŞ:` Kenan/Baal sahnesine Pers/Ahameniş, Asur kanatlı boğası, Göbeklitepe T-sütunu, alakasız Ashera veya Orta Çağ şatosu; 1–4. yy Erken Hristiyanlık/Yahudiye/Antik Mısır sahnesine Gotik katedral, 19. yy vitray kilise veya Barok/Rönesans tablo seçmek → `DOĞRU:` Yalnızca aynı medeniyet ve dönem veya `"NONE"` → `ai_image`.
4. **Hassas Kurban & Kıssa (Cold Open 00:00–00:35 dahil):** `YANLIŞ:` Çocuk/kan/bıçak ucu, gözü bağlı genç veya çiftlik kuzusu stoğu → `DOĞRU:` Saygın sembolik kompozisyon (sırtı dönük peygamber silüeti, taş sunak, tüten buhur, ışık hüzmesi, çalılıktaki koç) için `"NONE"` → `ai_image`.

5. **EŞİK (>= {{MIN_SCORE}}/10) & `Nano Banana 3`:** Yalnızca >= {{MIN_SCORE}}/10 adayı seç; şüpheli her adayda `"selectedId": "NONE"` döndür (elenenler **`Nano Banana 3`** / `gemini-nano-banana-3`, yedek `Nano Banana 2.1`).
6. **BİRLEŞİK GÖRSEL + VFX + SFX & "%100 EMİNSEN ATA" KALKANI (v5.2.3):** Seçilen medya plandaki `plannedVisualFx` (`lightning`, `rain`, `smoke`, `embers`, `mist_wind`, `god_rays`) veya `plannedSfx` (`ambience/rain.mp3`, `thunder_lightning/thunder_crack_rumble.mp3`, `ambience/fire.mp3`, `ambience/sea.mp3`, `ambience/river.mp3`, `ambience/wind.mp3`, `vulture_hawk/vulture.mp3`, `celestial_voice/celestial_sky_echo.mp3`) fiziksel olayını görsel olarak **%100 kesin** taşımıyorsa ya da `effectsConfidence` `"medium"`/`"low"` ise efektler temizlenir (`[]`). Mecazi ifadelerde, nötr harabe/müze/portre/iç mekânda ve sıradan gökyüzünde `plannedVisualFx: []`, `plannedSfx: []` kalır (`celestial_voice` yalnızca ilahi vahiy anına özeldir; `temple.mp3` ASLA eklenmez).
7. **TAM EKRAN TARİHSEL HARİTA KURALI (`empire_map` · v5.2.5):** Coğrafi yayılım, sınır veya sefer/göç/ticaret güzergâhında İngilizce/düşük kaliteli stok haritaları veya sıkışık yan kutuları RED et (`"selectedId": "NONE"`); tam ekran çizimli **`empire_map`** şablonuyla (%100 Türkçe etiket) üretilmelidir.
8. **21+ MADDELİK EVRENSEL İKONOGRAFİ & TARİHSEL KISSA KALKANI (`ICONOGRAPHY_RULES` · v5.2.14):**
   - **İbrahimi Kıssalar & Dinler Tarihi (1–11):**
     1) *Hazreti Muhammed* (arkadan resmedilen, yüzü/başı nur/ışık halesiyle kaplı saygın İslami temsil — antik pagan, Sümer, Kenan/Baal, Yunan, Roma, bilim vb. İslam dışı belgesellere sızması KESİN RED!),
     1b) *Miraç ve Burak* (Kubbetü's-Sahra üzerinde kanatlı beyaz binek — Burak — ve nur/Işık kaplı saygın peygamber temsili; kategori `Dinler_Tarihi`, dönem `İslam Tarihi`, doğru `Işık` imlası — ASLA `Isık`, ASLA `fantastik sanat`/`mitoloji` etiketlenmez ve İslam tarihi dışına sızması KESİN RED!),
     2) *Hazreti İbrahim ve Kurban İmtihanı (İsmail / İshak)* (sakallı peygamber, taş sunak/dağ, koç — ASLA "Hacer Yıldızı" veya "Meryem oğlu" halüsinasyonlarıyla karıştırılmaz; kanlı/bıçaklı kare RED),
     3) *Hazreti İbrahim ve Nemrud'un Ateşi (Urfa)* (ateş çukuru, mancınık, gül bahçesi/Balıklıgöl),
     4) *Hazreti Nuh ve Büyük Tufan / Nuh'un Gemisi* (antik ahşap gemi, modern çelik tekne RED),
     5) *Hazreti Musa* (Kızıldeniz'in yarılması, Sina Dağı, On Emir levhaları, yanan çalı, Firavun sarayı),
     6) *Sebe Melikesi Belkıs ve Hazreti Süleyman'ın Sarayı (Billur Köşk)* (antik sarayda cam/billur taban üzerinde yürüyen kadın — yalnızca ilgili kıssada seçilir),
     7) *Hazreti Yusuf* (kuyu, Mısır zindanı/sarayı, buğday başakları),
     8) *Hazreti Adem ve Havva* (Cennet bahçesi / yasak meyve — müstehcen figür RED),
     9) *Hazreti Yunus ve Büyük Balık* (fırtınalı deniz, antik gemi, dev balık/Ninova),
     10) *Hazreti İsa ve İlk Hristiyanlık (1–4. Yüzyıl)* (havariler, antik Kudüs/Yahudiye, yalın kireçtaşı erken ev-kilise/katakomb, Kıpti/Yunanca deri ciltli papirüs kodeks — İslam/İbrahim kıssalarına karıştırılmaz; **1–4. yy Erken Hristiyanlık / Yahudiye / Antik Mısır sahnelerine Orta Çağ Gotik katedrali, 19. yy modern vitray kilise, Barok/Rönesans tablo, neon haç, kitap kapağı veya Sümer/Kenan pagan tapınağı seçilmesi KESİN RED (`"selectedId": "NONE"` → temiz AI üretim)**).
   - **Antik Medeniyetler & Mitoloji (11–16):** *Göbeklitepe/Taş Tepeler* (T-sütunlar), *Sümer/Babil/Asur* (ziggurat, lamassu, İştar Kapısı), *Kenan/Ugarit/Baal/Molok/Aşera*, *Antik Mısır* (piramit, hiyeroglif, Nil), *Antik Yunan/Roma/Pers* (mermer sütun, lejyon, Persepolis), *Türk/Selçuklu/Osmanlı/İslam Mimarisi* birbirine ASLA karıştırılmaz.
   - **Yazıt, Bilim, Harita & Modern Çağ (17–20):** *Antik El Yazmaları* (Kumran, kil tablet, papirüs, tezhip), *Evrim/Fosil* (Arkeopteriks, fosil), *Astronomi/Kozmoloji* ve *Modern Çağ Toplulukları* (*Bohemian Grove* → `Modern Çağ`, `Insan_ve_Portre`).
9. **GERÇEK PİKSEL VISION GÖZ KONTROLÜ & ZENGİN `descriptionTr` (`v5.2.15` · `v5.2.21`):**
   - **Kör Başlık Seçimi Yasağı:** Küratör yalnızca `titleTr`, `category`, `era`, `tagsTr` metinlerine güvenemez; her adayın somut görsel tasvirini (**`descriptionTr`**: ana nesneler, kıyafet, mimari, ışık, atmosfer) zorunlu değerlendirir.
   - **2. Kademe Gerçek Göz Onay Kapısı (`verifySelectedArchiveMediaWithVision`):** Seçilen her yerel **resim** (`inlineData`) ve her yerel **video** (orta karesi `extractVideoMiddleFrameToBase64` ile çıkarılıp `os.tmpdir()`'da temizlenerek) gerçek Vision göz kontrolünden geçirilir (**`gemini-4-helium` → `gemini-4-hydrogen` → `gemini-3.8-flash` → `Colab qwen4`**).
   - **Kesin Vision Red & Yedek Kuralı:** Karede modern anakronizm (saat, telefon, asfalt, modern giysi/direk), yanlış din/kültür sembolü, İngilizce yazı/filigran veya alakasız konu saptanırsa ya da skor `< 7/10` (`approved: false`) olursa aday KESİN RED edilir; sıradaki temiz adaya geçilir, yoksa `"selectedId": "NONE"` (AI üretim) bırakılır.
10. **KOMŞU SAHNE GÖRSEL ÇEŞİTLİLİK KURALI (`v5.2.21`):**
   - 1.600+ medyalık arşivde komşu 3 sahneye art arda aynı görsel doku, ton veya kamera açısı yığılmasını RED et; **geniş mekân → yakın detay → harita/animasyon → silüet** ritmini koru.
