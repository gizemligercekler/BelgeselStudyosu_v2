# 03 — MEDYA KÜRATÖRÜ & ELEME MATRİSİ

TEK İHLAL = 0 PUAN → `"selectedId": "NONE"` DÖNDÜR:
1. **SIFIR DUBLE MEDYA:** Aynı dosya ID, URL veya tekrarlayan açı iki kez seçilemez.
2. **MECAZ TUZAĞI YASAĞI:** Edebi mecazı ("taş devler", "ateşin dansı") gerçek sanıp fantastik CGI/golem/canavar/RPG görseli seçme → RED.
3. **İNGİLİZCE / ARŞİV ETİKETİ YASAĞI:** İngilizce yazı, filigran, `ARCHIVAL RECORD`, `Fig. 1`, `museum plaque`, İngilizce kitap/harita/afiş → RED.
4. **DÖNEM & KIYAFET (`EraAnchorSheet.forbiddenAnachronisms`):**
   - Yanlış çağ/uygarlık (karşılaştırma yoksa Neolitik'te Hitit/Asur/Mısır/Roma, Minotaur, toga, Orta Çağ şövalyesi, arkeolog yerine papaz) → RED.
   - Modern kaçak (tarihi sahnede gözlüklü modern usta, kot, takım elbise, motosiklet, asfalt, araba, tabela, turist) → RED.
5. **BOŞ / KARANLIK DOLGU (< 6/10 RED):** Düz kaya, boş gökyüzü, odak dışı veya okunmaz karanlık siluet → RED.
6. **ALAKASIZ AKTÖR YASAĞI:** Denizsiz sahnede gemi, yakın planda 2D akbaba veya bağlam dışı nesne → RED.
7. **EŞİK (>= {{MIN_SCORE}}/10) & `Nano Banana 3`:** Yalnızca >= {{MIN_SCORE}}/10 adayı seç; en ufak şüphede `"selectedId": "NONE"` döndür (elenenler **`Nano Banana 3`** / `gemini-nano-banana-3`, yedek `Nano Banana 2.1` ile üretilir).
