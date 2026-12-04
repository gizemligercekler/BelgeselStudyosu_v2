# ⭐ Kişisel Medya Arşiv Yöneticisi (`media-library/`)

**Kişisel Medya Arşiv Yöneticisi**, bilgisayarınızdaki binlerce dağınık belgesel fotoğrafı ve video klibini **sıfır veri kaybı riskiyle** tarayan, **8'li toplu Gemini Flash Vision** ile anlamlandırıp Türkçe/İngilizce etiketleyen, **2 katmanlı kalite hakeminden** geçiren ve **Belgesel Stüdyosu v2.0**'a **"⭐ Kendi Arşivim"** (1. öncelikli kaynak) olarak bağlayan bağımsız bir uygulamadır.

> Harici ek web çerçevesi veya veritabanı gerektirmez — tamamen yerel Python standart kütüphanesi (`http.server`, `tkinter`) + `FFmpeg`/`FFprobe` ile çalışır.

---

## 📑 İçindekiler

1. [Çift-Tık Başlatıcılar & 2 Sekmeli Web Arşiv Yöneticisi](#1-çift-tık-başlatıcılar--2-sekmeli-web-arşiv-yöneticisi)
2. [8'li Toplu Vision Analizi & `api_keys.txt` Çoklu Anahtar Havuzu](#2-8li-toplu-vision-analizi--api_keystxt-çoklu-anahtar-havuzu)
3. [2 Katmanlı Belgesel Kalite Hakemi & Sıfır-API İsim Düzeltme (`--fix-names`)](#3-2-katmanlı-belgesel-kalite-hakemi--sıfır-api-isim-düzeltme---fix-names)
4. [Güvenli Tasnif, Karantina (`_ELENENLER`), Orijinal Dosya Kilidi & `--undo`](#4-güvenli-tasnif-karantina-_elenenler-orijinal-dosya-kilidi----undo)
5. [`local_library.json` Şeması & Belgesel Stüdyosu v2.0 Entegrasyonu](#5-local_libraryjson-şeması--belgesel-stüdyosu-v20-entegrasyonu)
6. [Tam CLI Parametreleri & Web API Referansı](#6-tam-cli-parametreleri--web-api-referansı)

---

## 1. Çift-Tık Başlatıcılar & 2 Sekmeli Web Arşiv Yöneticisi

`media-library/` klasöründe 3 hazır Windows başlatıcısı bulunur:

| Başlatıcı Dosya | Ne Yapar? |
| :--- | :--- |
| **`arsiv_yoneticisi.bat`** *(Önerilen)* | 2 sekmeli görsel Web Arşiv Yöneticisini (`review_ui.py`) `http://127.0.0.1:8765` adresinde başlatır ve tarayıcıyı otomatik açar. |
| **`arsiv_tasnif_baslat.bat`** | Etkileşimli terminal sihirbazını (`index_library.py`) başlatır; klasör sürükleyip bırakarak tarama, kalite denetimi veya `--undo` çalıştırabilirsiniz. |
| **`arsiv_kontrol_paneli.bat`** | `arsiv_yoneticisi.bat` ile aynı web arayüzünü (`http://127.0.0.1:8765`) açan uyumluluk kısayoludur. |

### 🖥️ Web Arşiv Yöneticisi (`review_ui.py` — `http://127.0.0.1:8765`)

- **Sekme 1 — Arşivim & Kalite Kontrol:**
  - **Hızlı 48 Kart Sayfalama** (`pageSize=48`, maks. 200) ve videolar için **`preload="none"`** + HTTP **`206 Partial Content` (Range)** akışı sayesinde binlerce dosya olsa bile tarayıcı donmadan anında açılır.
  - Kategori, medya türü (video/resim), yön (`landscape`/`portrait`/`square`), kalite kararı (`keep` / `review` / `reject`) ve serbest metin arama filtreleri.
  - Her kartta canlı etiket/başlık/kategori düzenleme, **Kurtar & Onayla (`keep`)**, **Kalitesiz İşaretle (`reject`)**, güvenli tekil kopya silme, tüm elenenleri **`_ELENENLER`** karantinasına taşıma, çift onaylı toplu silme ve tek tık **Geri Al (`--undo`)**.
- **Sekme 2 — Tarama & Bakım Araçları:**
  - **Gerçek Windows Klasör Seçici** (`POST /api/pick-folder` → `tkinter.filedialog.askdirectory`) ile yol kopyalamadan kaynak/hedef klasör seçimi.
  - 3 hazır işlem kartı: **Tara & Tasnif Et**, **Anlamsız İsimleri Düzelt (`--fix-names`)**, **2 Katmanlı Kalite Denetimi (`--audit-quality`)** + **⏹️ Durdur** butonu.
  - **Canlı İşlem İzleyici:** 1.5 saniyede bir güncellenen aktif model, taranan klasör, ilerleme çubuğu, tahmini kalan süre (**ETA**) ve son 40 satır canlı terminal logu.

---

## 2. 8'li Toplu Vision Analizi & `api_keys.txt` Çoklu Anahtar Havuzu

### 🖼️ Ultra-Ekonomik 8'li Toplu Görsel/Video Analizi
- **Sıfır-API Ön Adım:** Tüm dosyalar önce **SHA-256** özetine göre taranır (kopya/duplicate dosyalar tekilleştirilir ve daha önce indekslenmiş dosyalar `local_library.json`'dan otomatik atlanır), ardından `ffprobe` ile gerçek çözünürlük, en-boy oranı, süre ve FPS okunur.
- **Akıllı Küçültme:**
  - **Resimler:** En fazla **512px** kompakt JPEG önizlemeye çevrilir.
  - **Videolar:** Klibin `%15`, `%50` ve `%85` zaman noktalarından 3 kare alınıp FFmpeg **`tile=3x1`** filtresiyle tek yatay şerit JPEG'e birleştirilir.
- **8'li Paket (`DEFAULT_BATCH_SIZE = 8`):** Tek bir Gemini Vision isteğinde **8 medya birden** analiz edilir; bu sayede 8 kat daha az API isteği harcanır ve her dosya için `cleanName`, `titleTr`, `category` (11 kategori), `era`, `originGuess` (`real`/`ai`), `tagsEn`, `tagsTr`, `descriptionTr` ve kalite puanı tek seferde üretilir.

### 🔑 `api_keys.txt` Formatı ve Akıllı Model Yedekleme
- `media-library/api_keys.txt` dosyasına satır başına bir ücretsiz Gemini API anahtarı yazın (`#` ile başlayan satırlar inaktif kabul edilir):
  ```text
  # Aktif anahtarlar Round-Robin döner; # ile başlayan satırlar atlanır
  AIzaSy...anahtar_1
  AIzaSy...anahtar_2
  # AIzaSy...gecici_devre_disi
  ```
- **Anahtar Okuma Sırası:** `--api-key` → `media-library/api_keys.txt` → ortam değişkeni `GEMINI_API_KEY` → `belgeselci/.env`.
- **Round-Robin + 60 sn 429 Soğuma:** Her anahtar arası en az `3.5 sn` beklenir. Dakikalık hız limiti (`429 RPM`) alınırsa o anahtar **60 saniye soğumaya (`DEFAULT_KEY_COOLDOWN_SEC = 60.0`)** alınır ve anında sıradaki anahtara geçilir; günlük kota (`RPD`) dolarsa anahtar oturum boyunca devre dışı bırakılır.
- **Otomatik Model Failover:** Birincil model **`gemini-3.1-flash-lite`** kotaya veya geçici hataya takılırsa sistem otomatik olarak **`gemini-4-hydrogen`** yedek modeline geçer.

---

## 3. 2 Katmanlı Belgesel Kalite Hakemi & Sıfır-API İsim Düzeltme (`--fix-names`)

### ⚖️ 2 Katmanlı Kalite Hakemi (`--audit-quality`)

| Katman | Maliyet | Denetlenen Kriterler | Karar |
| :--- | :--- | :--- | :--- |
| **Katman 1 — Teknik Eleme** | **0 API** (`ffprobe`) | Genişlik `< 1000 px`, yükseklik `< 560 px`, en-boy oranı `< 1.2` (dikey/kare), video süresi `< 2.0 sn` veya bozuk medya | Doğrudan `reject` (`qualityScore` düşük) |
| **Katman 2 — Vision Sanat Yönetmeni** | 8'li Toplu Vision | Çizgi film / anime / 3D oyun grafiği, bozuk YZ artefaktı (yamuk mimari, bozuk el/yüz), stok filigranı / ekran yazısı / kanal logosu, ağır bulanıklık | `1–4`: **`reject`** · `5–6`: **`review`** · `7–10`: **`keep`** |

### 🏷️ Betimleyici İsimlendirme & Sıfır-API `--fix-names`
- Vision analizinde `yeni_teori`, `kur02`, `dilmun02`, `video_01` gibi anlamsız veya sayısal eski dosya adları kopyalanmaz; görselde fiziksel olarak ne göründüğünü anlatan 3–6 kelimelik temiz ASCII adlar üretilir (ör. `mitra_kabartmasi_ve_yeralti_tapinagi.jpg`).
- Daha önce anlamsız adla indekslenmiş dosyalar için **`--fix-names`** modu **sıfır API isteğiyle** `titleTr` başlıklarından yeni temiz dosya adları üretir, yalnızca kopyalanmış/taşınmış hedef klasördeki dosyaları yeniden adlandırır ve `undo_log.json`'a kaydeder.

---

## 4. Güvenli Tasnif, Karantina (`_ELENENLER`), Orijinal Dosya Kilidi & `--undo`

### 📂 3 Güvenli Tasnif Modu
1. **`index` (Varsayılan):** Dosyalarınıza diskte **hiç dokunmaz**; yalnızca `local_library.json` indeksini oluşturur.
2. **`copy` (En Güvenli Düzenleme):** Orijinal klasörünüzü yedek olarak aynen bırakır; medyaları seçtiğiniz hedef klasör altında 11 kategoriye (`Antik_Mimari`, `El_Yazmalari_ve_Metinler`, `Dinler_Tarihi`, `Bilim_ve_Astronomi`, `Savas_ve_Tarih`, `Col_ve_Doga`, `Deniz_ve_Sehir`, `Harita_ve_Arsiv`, `Insan_ve_Portre`, `Soyut_ve_Atmosfer`, `Diger`) temiz adlarla kopyalar.
3. **`move` (Geri Alınabilir Taşıma):** Dosyaları hedef kategori klasörlerine taşır ve her hareketi eski/yeni yollarıyla **`undo_log.json`** dosyasına yazar.

### 🛡️ Orijinal Dosya Güvenlik Kilidi (`path != originalPath`)
- **Karantina (`_ELENENLER` / `--move-rejected`):** Kalite hakeminde `reject` alan dosyalar silinmek yerine hedef kök altında **`_ELENENLER/<kategori>/`** klasörüne geri alınabilir şekilde taşınır.
- **Orijinal Yedek Koruması:** Hem tekil silme hem toplu silme hem de karantina işlemleri **`is_original_file()`** kilidinden geçer (`path == originalPath` olan hiçbir orijinal yedek dosyaya dokunulmaz, silinmez ve taşınmaz).
- **Tek Komutla Geri Alma (`--undo`):** `undo_log.json` kayıtlarını tersten işleyerek taşınan, yeniden adlandırılan veya karantinaya alınan tüm dosyaları birebir eski klasör ve adlarına döndürür.

---

## 5. `local_library.json` Şeması & Belgesel Stüdyosu v2.0 Entegrasyonu

### `local_library.json` Kayıt Yapısı
```json
{
  "schemaVersion": "1.0",
  "updatedAt": "2026-12-02T14:30:07+00:00",
  "items": [
    {
      "id": "ml_b8efcb5e193e",
      "sha256": "b8efcb5e193e0caadebafda14f652c5f209d9f94066a72fad286d4e0b1797fe2",
      "mediaKind": "image",
      "path": "C:\\Arsiv\\Bilim_ve_Astronomi\\archaeopteryx_lithographica_fosili_sergisi.jpg",
      "originalPath": "C:\\HamYedek\\evrim\\Archaeopteryx fosil.jpg",
      "filename": "archaeopteryx_lithographica_fosili_sergisi.jpg",
      "extension": ".jpg",
      "sizeBytes": 937254,
      "width": 1376,
      "height": 768,
      "orientation": "landscape",
      "durationSec": null,
      "fps": null,
      "cleanName": "archaeopteryx_lithographica_fosili_sergisi",
      "titleTr": "Archaeopteryx lithographica fosili sergisi",
      "category": "Bilim_ve_Astronomi",
      "era": "Jura Donemi",
      "originGuess": "real",
      "tagsEn": ["archaeopteryx", "fossil", "paleontology", "museum"],
      "tagsTr": ["arkeopteriks", "fosil", "paleontoloji", "muze"],
      "descriptionTr": "Almanya'da bulunan ünlü Archaeopteryx lithographica fosili.",
      "reviewed": false,
      "excluded": false,
      "duplicatePaths": [],
      "indexedAt": "2026-12-01T19:38:47+00:00",
      "qualityScore": 9,
      "qualityVerdict": "keep",
      "qualityReasons": ["Net ve detayli fosil cekimi", "Profesyonel aydinlatma"]
    }
  ]
}
```

### 🔗 Belgesel Stüdyosu v2.0'a **"⭐ Kendi Arşivim"** Bağlantısı
- `belgeselci/server.ts`, başlangıçta ve her stok aramasında `media-library/local_library.json` dosyasını otomatik okur (`/api/local-library/status` ve `/api/local-library/file/:id`).
- Ayarlar ekranında **"Otomatik doldurmada önce kendi arşivimi kullan"** (`preferLocalLibrary: true`) açık olduğunda:
  - Yalnızca `excluded !== true`, `qualityVerdict !== "reject"` ve yatay (`landscape`) uyumlu kayıtlar aday havuzuna alınır.
  - **Akıllı Alaka Eşiği:** `ancient`, `stone`, `temple`, `history`, `old`, `people` gibi tekil genel kelimeler alakasız bir arşivi sahneye zorlayamaz; yüksek özgül puan veya en az 2 anlamlı eşleşme aranır.
  - Eşleşen kendi arşiv dosyalarınız Stok Çekmecesinde altın **`⭐ Kendi Arşivim`** rozetiyle en üstte listelenir ve tek tıkla (internet indirmesi olmadan) proje klasörüne kopyalanır.

---

## 6. Tam CLI Parametreleri & Web API Referansı

### `index_library.py` CLI Parametreleri
```bash
# Kuru test (API harcamadan ve dosya taşımadan)
python media-library/index_library.py --source "D:\HamArsiv" --dry-run

# Güvenli kopyalama + 8'li Vision analizi + kalite puanlama
python media-library/index_library.py --source "D:\HamArsiv" --mode copy --dest "D:\DuzenliArsiv" --batch-size 8

# Sıfır-API isim düzeltme, kalite denetimi, karantina ve geri alma
python media-library/index_library.py --fix-names
python media-library/index_library.py --audit-quality --batch-size 8
python media-library/index_library.py --move-rejected
python media-library/index_library.py --undo
```

| Bayrak | Açıklama |
| :--- | :--- |
| `--source <yol...>` | Taranacak bir veya birden fazla kaynak klasör/dosya yolu |
| `--mode {index,copy,move}` | Tasnif modu (varsayılan: `index`) |
| `--dest <yol>` | `copy` veya `move` modu için hedef düzenli arşiv klasörü |
| `--api-key <anahtar>` | Tek seferlik Gemini API anahtarı (boşsa `api_keys.txt` / env / `belgeselci/.env` okunur) |
| `--model <ad>` | Vision modeli (varsayılan: `gemini-3.1-flash-lite`, otomatik yedek: `gemini-4-hydrogen`) |
| `--batch-size <1-10>` | Tek istekte analiz edilecek medya sayısı (varsayılan: `8`) |
| `--limit <N>` | Oturumda işlenecek maksimum yeni dosya sayısı (`0` = sınırsız) |
| `--dry-run` | API harcamadan ve dosya taşımadan tarama/duplicate/`ffprobe` testi |
| `--fix-names` | Sıfır API ile `titleTr` alanından anlamsız dosya adlarını temizler |
| `--audit-quality` | 2 katmanlı teknik + 8'li Vision kalite denetimi çalıştırır |
| `--move-rejected` | Elenen kopyalanmış/taşınmış dosyaları `_ELENENLER/` karantinasına taşır |
| `--undo` | `undo_log.json` kayıtlarına göre tüm taşınan dosyaları eski konumlarına geri alır |
| `--library <yol>` / `--undo-log <yol>` | Özel JSON indeks / geri alma günlüğü yolu |

### `review_ui.py` Yerel Web API (`http://127.0.0.1:8765`)
- `GET /api/items` (sayfalama `page`, `pageSize=48`, arama & kalite/kategori filtreleri)
- `PATCH /api/items/<id>` (başlık, kategori, etiket, `qualityVerdict`, `excluded` güncelleme)
- `POST /api/items/<id>/delete` (orijinal kilidi korumalı tekil kopya silme)
- `POST /api/quarantine-rejected` (elenenleri `_ELENENLER/` karantinasına taşıma)
- `POST /api/delete-rejected` (önizleme + çift onaylı kalıcı kopya silme)
- `POST /api/undo` (`undo_log.json` ile tek tık geri alma)
- `POST /api/pick-folder` (Windows `tkinter.filedialog` klasör seçici)
- `POST /api/jobs/start` · `POST /api/jobs/stop` · `GET /api/job-status` (arka plan tarama/bakım iş kontrolü ve canlı 1.5 sn log/ETA izleme)
