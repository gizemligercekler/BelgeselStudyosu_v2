# Kişisel Medya Arşivi — Bağımsız Tasnif, Yeniden Adlandırma & Kontrol Uygulaması (`media-library/`)

Bu klasör, bilgisayarınızdaki karışık fotoğraf ve video arşivlerini (`IMG_4821.jpg`, `video_final_2.mp4` vb.) **Belgesel Stüdyosu v2.0'dan bağımsız olarak**, istediğiniz zaman tek başına çalıştırıp yapay zekâ ile düzenleyebileceğiniz, etiketleyebileceğiniz ve gözünüzle kontrol edebileceğiniz hafif bir Python uygulamasıdır.

İndekslenen kayıtlar **`media-library/local_library.json`** dosyasında saklanır ve Belgesel Stüdyosu v2.0 tarafından otomatik olarak **"⭐ Kendi Arşivim"** (1. öncelikli kaynak) şeklinde tanınır.

---

## 1. Nasıl Çalışır? (Ekonomik, Hızlı ve Güvenli)

### `index_library.py` — Akıllı Tarama & Vision Analizi
1. **Özyinelemeli Tarama:** Verdiğiniz bir veya birden fazla klasördeki tüm resimleri (`.jpg`, `.jpeg`, `.png`, `.webp`, `.bmp`, `.tif`, `.tiff`) ve videoları (`.mp4`, `.mov`, `.webm`, `.mkv`, `.avi`, `.m4v`) alt klasörleriyle birlikte tarar.
2. **Sıfır API Maliyetli Duplicate & Resume (`sha256`):**
   - Her dosyanın `sha256` parmak izini çıkarır.
   - Aynı klasörlerdeki birebir kopya (duplicate) dosyaları yakalar ve boşuna API harcamaz.
   - Daha önce `local_library.json` içine alınmış bir dosya tekrar görülürse anında atlanır — yani arşivinize sonradan 20 yeni video eklediğinizde **yalnızca o 20 yeni dosya** işlenir!
3. **Teknik Analiz (`ffprobe`):** Gerçek genişlik (`width`), yükseklik (`height`), yön (`landscape` | `portrait` | `square`), video süresi (`durationSec`) ve kare hızı (`fps`) çıkarılır (mobil dikey dönüş etiketleri dahil).
4. **Ultra-Ekonomik Gemini Flash Vision Önizlemeleri (FFmpeg):**
   - **Resimler:** Orijinal büyük dosya yerine FFmpeg ile en fazla **`512px` genişlikli** hafif bir JPEG önizleme üretilir.
   - **Videolar:** Videonun tamamı yüklenmez; **`%15`, `%50` ve `%85`** noktalarından 3 kare alınıp tek bir yatay **3'lü şerit JPEG (`tile=3x1`, 1278×240)** oluşturulur ve tek seferde analiz edilir.
   - **Model & Anahtar Rotasyonu:** `gemini-3.1-flash-lite` (yedek: `gemini-3.8-flash`) kullanılır. API anahtarı sırasıyla `--api-key`, `GEMINI_API_KEY` ortam değişkeni, `../belgeselci/.env` ve `media-library/api_keys.txt` (her satıra bir anahtar) kaynaklarından okunur; `429` kota sınırında otomatik bekler veya sonraki anahtara geçer.
5. **Atomik Kayıt (Kesintiye Dayanıklı):** Her **5 yeni dosyada bir** `local_library.json` geçici `.tmp` + `os.replace` ile atomik olarak kaydedilir.

### `review_ui.py` — Manuel Görsel Kontrol & Düzenleme Paneli
Harici ek Python paketi gerektirmeyen standart `http.server` tabanlı yerel web arayüzüdür (`http://127.0.0.1:8765`):
- Tüm resim ve videoları kartlar hâlinde gösterir; videolar HTTP Range (`206 Partial Content`) destekli `/media/<id>` üzerinden ileri-geri sarılarak doğrudan kart içinde oynatılır.
- **Filtre & Arama:** Kategori, tür (`image`/`video`), yön (`landscape`/`portrait`/`square`), köken (`real`/`ai`), **"Sadece İncelenmemişler"**, **"Gizlenenleri Göster"** ve serbest metin araması.
- **Satır İçi Düzenleme:** Herhangi bir kartta `titleTr`, `cleanName`, `category`, `era`, `originGuess`, `tagsTr`, `tagsEn`, `descriptionTr` alanlarını düzeltip:
  - **"Kaydet"** ile yalnızca `local_library.json` kaydını güncelleyebilir ve `reviewed: true` işaretleyebilirsiniz,
  - **"Diskte Adı/Kategoriyi Güncelle"** ile dosyanın diskteki adını/kategorisini de anında değiştirebilirsiniz (bu işlem de `undo_log.json`'a kaydedilir),
  - **"Gizle / Çıkar"** ile istenmeyen dosyayı silmeden kütüphaneden hariç tutabilirsiniz (`excluded: true`).

---

## 2. Üç Güvenli Tasnif Modu ve Tek-Komut Geri Alma (`--undo`)

Arşivinizde hiçbir zaman veri kaybı riski yaşamamanız için 3 ayrı güvenlik seviyesi sunulur:

| Mod | Komut | Orijinal Dosyalara Ne Olur? | Ne Zaman Kullanmalı? |
|---|---|---|---|
| **`index`** *(Varsayılan)* | `--mode index` | **Hiç dokunulmaz.** Yalnızca `local_library.json` oluşturulur/güncellenir. | Mevcut klasör düzenini bozmadan arşivi Belgesel Stüdyosu'na bağlamak için. |
| **`copy`** | `--mode copy --dest <hedef>` | **Orijinaller aynen korunur.** Benzersiz dosyalar `<hedef>/<kategori>/<temiz_ad><uzanti>` şeklinde kopyalanır (çakışmada `_02`, `_03`). | En güvenli fiziksel düzenleme; eski klasörü kontrol edene kadar yedekli tutmak için. |
| **`move`** | `--mode move --dest <hedef>` | Dosyalar `<hedef>/<kategori>/<temiz_ad><uzanti>` altına taşınır ve **her tekil hareket `undo_log.json`'a yazılır.** | Disk alanı tasarrufuyla düzenli arşiv oluşturmak için — beğenmezseniz `--undo` ile 100% geri alınır! |

### Geri Alma (`--undo`)
`--mode move` veya `review_ui.py` üzerindeki disk yeniden adlandırmalarından vazgeçerseniz tek komutla tüm dosyalar ters sırada **tam olarak eski klasörlerine ve eski adlarına** geri döner:

```bash
python index_library.py --undo
```

---

## 3. Çift-Tık Başlatıcılar ve Güvenli İlk Test (`--limit 10`)

### Çift-Tık Başlatıcılar (Windows)
- **`arsiv_tasnif_baslat.bat`**: `index_library.py` etkileşimli menüsünü açar (mod, klasör, limit ve dry-run sorar).
- **`arsiv_kontrol_paneli.bat`**: `review_ui.py` kontrol panelini başlatır ve tarayıcıda otomatik olarak **`http://127.0.0.1:8765`** adresini açar.

### Güvenli İlk Test Önerisi (Önce 0 Maliyetli `--dry-run`, Sonra `--limit 10`)

**Adım 1 — Sıfır API maliyetiyle klasörü test et (`--dry-run`):**
```bash
cd media-library
python index_library.py --source "D:\Belgesel_Arsivim" --dry-run
```
Bu komut hiçbir API anahtarı harcamaz ve tek bir dosyayı bile taşımaz; yalnızca kaç dosya bulunduğunu, kaç kopya (duplicate) elendiğini, FFprobe çözünürlük/süre bilgilerini ve önizleme çıkarımını doğrular.

**Adım 2 — İlk 10 dosyayı güvenli `index` veya `copy` moduyla dene (`--limit 10`):**
```bash
# Orijinallere dokunmadan ilk 10 yeni dosyayı indeksle:
python index_library.py --source "D:\Belgesel_Arsivim" --mode index --limit 10

# Veya ayrı bir hedef klasöre kopyalayarak ilk 10 dosyayı gör:
python index_library.py --source "D:\Belgesel_Arsivim" --mode copy --dest "D:\Duzenli_Arsiv" --limit 10
```

**Adım 3 — Gözle kontrol et:**  
`arsiv_kontrol_paneli.bat` dosyasına çift tıklayın (veya `python review_ui.py --open`), ilk 10 sonucu tarayıcıda inceleyin. Sonuçlardan memnunsanız `--limit` parametresini kaldırıp tamamını çalıştırın (ilk 10 dosya zaten indekslendiği için otomatik atlanır!).

### Tüm CLI Parametreleri

| Script | Parametre | Açıklama |
|---|---|---|
| `index_library.py` | `--source <yol...>` | Taranacak bir veya birden fazla kaynak klasör/dosya |
| `index_library.py` | `--mode {index,copy,move}` | Tasnif modu (varsayılan: `index`) |
| `index_library.py` | `--dest <klasor>` | `copy` veya `move` için hedef klasör |
| `index_library.py` | `--api-key <anahtar>` | Opsiyonel Gemini API anahtarı |
| `index_library.py` | `--limit <N>` | Bu oturumda işlenecek maksimum yeni dosya sayısı (`0` = sınırsız) |
| `index_library.py` | `--dry-run` | API harcamadan ve dosya taşımadan teknik tarama testi |
| `index_library.py` | `--undo` | `undo_log.json` kayıtlarına göre tüm taşınan dosyaları geri alır |
| `index_library.py` | `--library <yol>` / `--undo-log <yol>` | Özel JSON veritabanı veya geri alma günlüğü yolu |
| `review_ui.py` | `--host` / `--port` / `--open` | Sunucu adresi (`127.0.0.1`), port (`8765`) ve tarayıcıyı otomatik açma |
| `review_ui.py` | `--library <yol>` / `--undo-log <yol>` | Kontrol edilecek kütüphane ve undo günlüğü yolu |

---

## 4. `local_library.json` Şeması ve Kategoriler

### 11 Standart Belgesel Kategorisi
`Antik_Mimari`, `El_Yazmalari_ve_Metinler`, `Dinler_Tarihi`, `Bilim_ve_Astronomi`, `Savas_ve_Tarih`, `Col_ve_Doga`, `Deniz_ve_Sehir`, `Harita_ve_Arsiv`, `Insan_ve_Portre`, `Soyut_ve_Atmosfer`, `Diger`.

### Örnek `local_library.json` Kaydı
```json
{
  "schemaVersion": "1.0",
  "updatedAt": "2026-12-01T18:30:00+00:00",
  "items": [
    {
      "id": "ml_8f3a2c91b4e0",
      "sha256": "8f3a2c91b4e0...",
      "mediaKind": "video",
      "path": "D:\\Duzenli_Arsiv\\Col_ve_Doga\\anadolu_col_kanyonu_drone.mp4",
      "originalPath": "D:\\Ham_Arsiv\\DJI_0042.MP4",
      "filename": "anadolu_col_kanyonu_drone.mp4",
      "extension": ".mp4",
      "sizeBytes": 18432110,
      "width": 1920,
      "height": 1080,
      "orientation": "landscape",
      "durationSec": 12.4,
      "fps": 30.0,
      "cleanName": "anadolu_col_kanyonu_drone",
      "titleTr": "Anadolu Çöl Kanyonu Drone Çekimi",
      "category": "Col_ve_Doga",
      "era": "Antik Çağ",
      "originGuess": "real",
      "tagsEn": ["desert", "canyon", "aerial", "drone", "anatolia", "valley", "rocks", "landscape"],
      "tagsTr": ["çöl", "kanyon", "havadan", "drone", "anadolu", "vadi", "kayalık", "manzara"],
      "descriptionTr": "Geniş açılı yatay drone çekimiyle kanyon ve çöl vadisi.",
      "reviewed": true,
      "excluded": false,
      "duplicatePaths": [],
      "indexedAt": "2026-12-01T18:25:12+00:00"
    }
  ]
}
```

---

## 5. Belgesel Stüdyosu v2.0'a **"⭐ Kendi Arşivim"** Olarak Otomatik Bağlantı

Hiçbir ek yapılandırma gerekmez: `media-library/local_library.json` dosyası oluştuğu anda Belgesel Stüdyosu v2.0 (`belgeselci/`) arşivinizi otomatik olarak **1. öncelikli kaynak** olarak kullanır:

- **Ayarlar → Akış & Medya Ayarları (v2):** Canlı olarak kaç video, resim ve yatay 16:9 dosyanın hazır olduğunu gösterir; **"Otomatik doldurmada önce kendi arşivimi kullan"** anahtarı varsayılan olarak açıktır.
- **Sahne Medya Seçici Çekmecesi (`Değiştir / Seç`):** Yapılan her aramada eşleşen yerel yatay dosyalarınız altın/amber **"⭐ Kendi Arşivim"** rozetiyle Pexels, Pixabay ve Wikimedia sonuçlarının **en üstünde** listelenir; tek tıkla (**"Arşivden Ata"**) internet indirmesi yapmadan doğrudan proje klasörüne kopyalanır.
- **Tek-Tık Otomatik Stok Doldurma:** Eksik her `stock_video` ve `stock_image` sahnesi için önce kendi arşivinizdeki güçlü eşleşmeler taranır (aynı belgeselde aynı kayıt tekrar kullanılmaz); eşleşme yoksa Pexels / Pixabay / Wikimedia akışına kesintisiz devam edilir.
- **Gizlenenler ve Silinenler:** `review_ui.py` üzerinden `excluded: true` işaretlediğiniz veya diskten sildiğiniz dosyalar Stüdyo aramalarında otomatik olarak elenir.
