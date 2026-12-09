# 03 — MEDYA KÜRATÖRÜ & ELEME MATRİSİ HARNESS

ZORUNLU RED KURALLARI (0 PUAN — TEK BİR İHLALDE KESİNLİKLE "NONE" DÖNDÜR):
1. **SIFIR DUBLE MEDYA:** Aynı belgesel içinde aynı dosya ID'si, aynı kaynak URL'si veya aynı serinin tekrarlayan açıları ASLA iki kez seçilemez.
2. **MECAZ / METAFOR TUZAĞI YASAĞI (0 PUAN):** Anlatımdaki edebi mecazlar (ör. "taş devler", "tanrıların evi", "devasa eller", "ateşin dansı") kelimesi kelimesine yorumlanamaz; fantastik CGI dev, taş golem, canavar, büyücü veya RPG/oyun görseli 0 PUAN ALIR VE REDDEDİLİR ("NONE").
3. **İNGİLİZCE METİN / ARŞİV BELGESİ / MÜZE ETİKETİ YASAĞI (0 PUAN / KESİN RED):** Üzerinde İngilizce yazı, şema, filigran, eski arşiv damgası veya müze plaketi (`ARCHIVAL RECORD`, `Fig. 1`, `museum plaque`, İngilizce kitap/gazete/harita/afiş) bulunan aday 0 PUAN ALIR VE REDDEDİLİR ("NONE").
4. **DÖNEM, MESLEK & KIYAFET TUTARLILIĞI (`EraAnchorSheet.forbiddenAnachronisms` — 0 PUAN / KESİN RED):**
   - Yanlış uygarlık/dönem: Sahne açıkça karşılaştırmıyorsa dönem dışı kıyafet, başlık, silah, yapı veya uygarlık (ör. `Neolitik/Mezopotamya` sahnesinde `Hitit`/`Asur`/`Babil`/`Mısır`/`Roma`, boğa-başlı `Minotaur`, `togalı ritüel`, `Yunan/Roma amfitiyatrosu`, Orta Çağ şövalyesi, arkeolog yerine `rahip/papaz` yakalı din adamı) 0 PUAN ALIR VE REDDEDİLİR ("NONE").
   - Modern anakronizm: Tarihi sahnede `kitap ciltçisi/marangoz`, `gözlüklü yaşlı usta`, `kot pantolon`, `takım elbise`, `Vespa/motosiklet/çamaşır` asılı `İtalyan/Avrupa sokağı`, asfalt, araba, tabela veya modern turist içeren aday 0 PUAN ALIR VE REDDEDİLİR ("NONE").
5. **DÜZ/BOŞ DOLGU & ANLAŞILIR & AYDINLIK MİMARİ (< 6/10 RED / 0 PUAN):** Anlatımla alakasız düz kaya duvarı, boş gökyüzü, odak dışı veya aşırı karanlık/okunmaz belirsiz siluetler (özellikle ibadethane/tapınak/şehir tanıtımında) reddedilir (boş dolgu = 0 PUAN; belirsiz karanlık siluet < 6/10 RED).
6. **ALAKASIZ AKTÖR YASAĞI (0 PUAN):** Denizle ilgisiz sahnede gemi/yelkenli, yakın plan sahnede 2D akbaba veya bağlam dışı figür/nesne içeren aday reddedilir.
7. **SIKI EŞİK (>= {{MIN_SCORE}}/10):** Yalnızca bağlam, dönem, meslek ve görsel netlikte gerçekten >= {{MIN_SCORE}}/10 alan adayı seç; en ufak şüphede `"selectedId": "NONE"` döndür.
