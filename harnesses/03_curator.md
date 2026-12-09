# 03 — MEDYA KÜRATÖRÜ & ELEME MATRİSİ HARNESS

ZORUNLU RED KURALLARI (TEK İHLALDE 0 PUAN → KESİNLİKLE `"selectedId": "NONE"` DÖNDÜR):
1. **SIFIR DUBLE MEDYA:** Aynı belgeselde aynı dosya ID'si, aynı kaynak URL'si veya aynı serinin tekrarlayan açıları ASLA iki kez seçilemez.
2. **MECAZ / METAFOR TUZAĞI YASAĞI:** Edebi mecazlar ("taş devler", "tanrıların evi", "devasa eller", "ateşin dansı") kelimesi kelimesine yorumlanamaz; fantastik CGI dev, taş golem, canavar, büyücü veya RPG/oyun görseli RED.
3. **İNGİLİZCE METİN / ARŞİV BELGESİ / MÜZE ETİKETİ YASAĞI:** Üzerinde İngilizce yazı, şema, filigran, arşiv damgası veya müze plaketi (`ARCHIVAL RECORD`, `Fig. 1`, `museum plaque`, İngilizce kitap/gazete/harita/afiş) bulunan aday RED.
4. **DÖNEM, MESLEK & KIYAFET TUTARLILIĞI (`EraAnchorSheet.forbiddenAnachronisms`):**
   - Yanlış uygarlık/dönem: Sahne açıkça karşılaştırmıyorsa dönem dışı kıyafet, başlık, silah, yapı veya uygarlık (ör. `Neolitik/Mezopotamya` sahnesinde `Hitit`/`Asur`/`Babil`/`Mısır`/`Roma`, boğa-başlı `Minotaur`, `togalı ritüel`, `Yunan/Roma amfitiyatrosu`, Orta Çağ şövalyesi, arkeolog yerine `rahip/papaz` yakalı din adamı) RED.
   - Modern anakronizm: Tarihi sahnede `kitap ciltçisi/marangoz`, `gözlüklü yaşlı usta`, `kot pantolon`, `takım elbise`, `Vespa/motosiklet/çamaşır` asılı `İtalyan/Avrupa sokağı`, asfalt, araba, tabela veya modern turist içeren aday RED.
5. **BOŞ DOLGU & AYDINLIK MİMARİ (< 6/10 RED):** Alakasız düz kaya duvarı, boş gökyüzü, odak dışı veya aşırı karanlık/okunmaz siluetler (özellikle tapınak/ibadethane/şehir tanıtımında) RED.
6. **ALAKASIZ AKTÖR YASAĞI:** Denizle ilgisiz sahnede gemi/yelkenli, yakın plan sahnede 2D akbaba veya bağlam dışı figür/nesne RED.
7. **SIKI EŞİK (>= {{MIN_SCORE}}/10) & `Nano Banana 3` YÖNLENDİRMESİ:** Yalnızca bağlam, dönem, meslek ve netlikte >= {{MIN_SCORE}}/10 alan adayı seç; en ufak şüphede `"selectedId": "NONE"` döndür (elenen sahneler öncelikli **`Nano Banana 3`** / `gemini-nano-banana-3`, yedek `Nano Banana 2.1` ile temiz yeniden üretilir).
