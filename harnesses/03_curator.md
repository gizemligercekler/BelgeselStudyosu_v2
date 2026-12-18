# 03 — MEDYA KÜRATÖRÜ & OLASILIKSAL ELEME MATRİSİ (v5.2.15)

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
6. **BİRLEŞİK GÖRSEL + VFX + SFX KÜRASYONU & "%100 EMİNSEN ATA" KALKANI (v5.2.3):** Seçilen medya/stok klip (`stock_video`/`stock_image`) plandaki `plannedVisualFx` (`lightning`, `rain`, `smoke`, `embers`, `mist_wind`, `god_rays`) veya `plannedSfx` (`ambience/rain.mp3`, `thunder_lightning/thunder_crack_rumble.mp3`, `ambience/fire.mp3`, `ambience/sea.mp3`, `ambience/river.mp3`, `ambience/wind.mp3`, `vulture_hawk/vulture.mp3`, `celestial_voice/celestial_sky_echo.mp3`) fiziksel olayını görsel olarak **%100 kesin** taşımıyorsa ya da `effectsConfidence` değeri `"medium"` / `"low"` ise o efektler derhal temizlenir (`[]`). Mecazi ifadelerde (`"fırtınalı dönem"`, `"ateşli sözler"`, `"karanlık çağ"`, `"bulutlu tarih"`), nötr harabe/müze/portre/iç mekânlarda ve sıradan gökyüzü/bulut stoklarında `plannedVisualFx: []`, `plannedSfx: []` kalır (`celestial_voice` yalnızca ilahi vahiy / gökten gelen ses anına özeldir; `temple.mp3` veya hayalet efektler ASLA eklenmez).
7. **TAM EKRAN TARİHSEL HARİTA KURALI (`empire_map` · v5.2.5):** Coğrafi yayılım, imparatorluk sınırları veya sefer/göç/ticaret güzergâhı geçen sahnelerde (*Mısır, Kenan, Suriye, Doğu Akdeniz, Mezopotamya, Anadolu* vb.) İngilizce yazılı/düşük kaliteli stok haritaları veya sıkışık küçük yan kutuları RED et (`"selectedId": "NONE"`); bu sahneler tam ekran çizimli **`empire_map`** animasyon şablonuyla (`borders`, `routes`, `markers`, %100 Türkçe etiket) üretilmelidir.
8. **21+ MADDELİK EVRENSEL İKONOGRAFİ & TARİHSEL KISSA KALKANI (`ICONOGRAPHY_RULES` · v5.2.14):**
   - **İbrahimi Kıssalar & Dinler Tarihi (1–11):**
     1) *Hazreti Muhammed* (arkadan resmedilen, yüzü/başı nur/ışık halesiyle kaplı saygın İslami temsil — antik pagan, Sümer, Kenan/Baal, Yunan, Roma, bilim vb. İslam dışı belgesellere sızması KESİN RED edilir!),
     1b) *Miraç ve Burak* (Kubbetü's-Sahra üzerinde kanatlı beyaz binek — Burak — ve yüzü/başı nur/Işık kaplı saygın peygamber temsili; kategori `Dinler_Tarihi`, dönem `İslam Tarihi`, doğru Türkçe `Işık` imlası korunur — ASLA `Isık`, ASLA `fantastik sanat` veya `mitoloji` etiketlenmez ve İslam tarihi dışındaki belgesellere sızması KESİN RED edilir!),
     2) *Hazreti İbrahim ve Kurban İmtihanı (İsmail / İshak)* (sakallı peygamber, taş sunak/dağ, koç — ASLA "Hacer Yıldızı" veya "Meryem oğlu" etiketli halüsinasyonlarla karıştırılmaz; kanlı/bıçaklı kare RED),
     3) *Hazreti İbrahim ve Nemrud'un Ateşi (Urfa)* (ateş çukuru, mancınık, gül bahçesi/Balıklıgöl),
     4) *Hazreti Nuh ve Büyük Tufan / Nuh'un Gemisi* (antik ahşap gemi, modern çelik tekne RED),
     5) *Hazreti Musa* (Kızıldeniz'in yarılması, Sina Dağı, On Emir taş levhaları, yanan çalı, Firavun sarayı),
     6) *Sebe Melikesi Belkıs ve Hazreti Süleyman'ın Sarayı (Billur Köşk)* (antik sarayda cam/billur taban üzerinde yürüyen kadın — yalnızca ilgili kıssada seçilir),
     7) *Hazreti Yusuf* (kuyu, Mısır zindanı/sarayı, buğday başakları),
     8) *Hazreti Adem ve Havva* (Cennet bahçesi / yasak meyve — müstehcen figür RED),
     9) *Hazreti Yunus ve Büyük Balık* (fırtınalı deniz, antik gemi, dev balık/Ninova),
     10) *Hazreti İsa ve İlk Hristiyanlık* (havariler, antik Kudüs, erken kilise — İslam/İbrahim kıssalarına karıştırılmaz).
   - **Antik Medeniyetler & Mitoloji (11–16):** *Göbeklitepe/Taş Tepeler* (T-sütunlar, yılan/akrep/akbaba/tilki), *Sümer/Babil/Asur* (ziggurat, lamassu, İştar Kapısı, Gılgamış), *Kenan/Ugarit/Baal/Molok/Aşera*, *Antik Mısır* (piramit, hiyeroglif, firavun, Nil), *Antik Yunan/Roma/Pers* (mermer sütun, lejyon, Persepolis), *Türk/Selçuklu/Osmanlı/İslam Mimarisi* (kervansaray, medrese, cami, Göktürk) birbirine ASLA karıştırılmaz.
   - **Yazıt, Bilim, Harita & Modern Çağ (17–20):** *Antik El Yazmaları* (Kumran parşömenleri, kil tablet, papirüs, tezhip), *Evrim/Fosil/Doğa Tarihi* (Arkeopteriks, jeolojik katman, müze fosili), *Astronomi/Kozmoloji* (yıldız haritası, tutulma, uzay) ve *Tarihsel Haritalar / Modern Çağ Toplulukları* (*Bohemian Grove* vb. modern takım elbiseli gizem/siyaset toplantıları → `Modern Çağ`, `Insan_ve_Portre`).
9. **GERÇEK PİKSEL VISION GÖZ KONTROLÜ & ZENGİN `descriptionTr` ZORUNLULUĞU (`v5.2.15`):**
   - **Kör Başlık Seçimi Yasağı:** Yerel arşiv küratörü yalnızca `titleTr`, `category`, `era`, `tagsTr` metinlerine güvenip kör seçim yapamaz; ilk kısa liste aşamasında her adayın 1–2 cümlelik somut görsel tasvirini (**`descriptionTr`**: ana nesneler, figür/kıyafetler, mimari, ışık, gece/gündüz, atmosfer) zorunlu olarak değerlendirir.
   - **2. Kademe Gerçek Göz Onay Kapısı (`verifySelectedArchiveMediaWithVision`):** Seçilen her yerel **resim** (doğrudan `inlineData`) ve her yerel **video** (orta karesi `extractVideoMiddleFrameToBase64` ile çıkarılıp `os.tmpdir()`'da temizlenerek `inlineData`) gerçek Vision göz kontrolünden geçirilir (`gemini-4-hydrogen` → `gemini-3.8-flash` → `Colab qwen4`).
   - **Kesin Vision Red & Yedek Kuralı:** Gerçek karede **modern anakronizm** (kol saati, telefon, asfalt, modern giysi/elektrik direği, beton), **yanlış din/kültür sembolü**, **İngilizce yazı/filigran** veya **mecaz/alakasız konu tuzağı** saptanırsa ya da Vision onay skoru `< 7/10` (`approved: false`) olursa aday KESİN RED edilir; kısa listedeki bir sonraki temiz adaya geçilir, uygun alternatif yoksa sahne temizce `"selectedId": "NONE"` (AI Studio üretim kuyruğu) olarak bırakılır.



