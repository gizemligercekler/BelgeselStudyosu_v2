# 🤖 AIStudioBot — Otomatik & Etkileşimli Görsel Üretim Botu

**AIStudioBot**, yapılandırılmış bir senaryo/sahne dosyasındaki (`prompts.txt`) İngilizce görsel prompt'larını okuyarak **Google AI Studio** ve **Google Gemini Web** arayüzleri üzerinden toplu (otomatik) veya insan onaylı (manuel) olarak yüksek çözünürlüklü görseller üreten, isimlendiren ve diske kaydeden Python tabanlı bir tarayıcı otomasyon uygulamasıdır.

Resmî bir API anahtarı veya ücretli API kotası gerektirmeden, kullanıcının kendi oturumu açık olan gerçek bir Google Chrome penceresine **Chrome DevTools Protocol (CDP)** üzerinden bağlanarak çalışır.

---

## 📑 İçindekiler

1. [Temel Özellikler](#-temel-özellikler)
2. [Kullanılan Teknolojiler ve Bağımlılıklar](#-kullanılan-teknolojiler-ve-bağımlılıklar)
3. [Proje Dizin Yapısı](#-proje-dizin-yapısı)
4. [Sistem Mimarisi ve Çalışma Akışı](#-sistem-mimarisi-ve-çalışma-akışı)
5. [Platform Karşılaştırması: AI Studio vs. Gemini Web](#-platform-karşılaştırması-ai-studio-vs-gemini-web)
6. [Kurulum ve İlk Yapılandırma](#-kurulum-ve-ilk-yapılandırma)
7. [Girdi Dosyası Formatı (`prompts.txt`)](#-girdi-dosyası-formatı-promptstxt)
8. [Kullanım Rehberi (Manuel & Otomatik Modlar)](#-kullanım-rehberi-manuel--otomatik-modlar)
9. [Kod Tabanı ve Modül Referansı (Tüm Sınıflar ve Metotlar)](#-kod-tabanı-ve-modül-referansı-tüm-sınıflar-ve-metotlar)
   - [`config.py`](#1-configpy--merkezi-yapılandırma)
   - [`parser.py`](#2-parserpy--sahne-ayrıştırma-ve-dosya-adlandırma)
   - [`bot.py`](#3-botpy--ana-orkestrasyon-çeviri-ve-terminal-arayüzü)
   - [`ai_studio_driver.py`](#4-ai_studio_driverpy--google-ai-studio-sürücüsü)
   - [`gemini_driver.py`](#5-gemini_driverpy--google-gemini-web-sürücüsü)
   - [`chrome_baslat.bat`](#6-chrome_baslatbat--izole-chrome-başlatıcı)
10. [Akıllı Çözünürlük Öneri Sistemi ve Prompt Temizleme](#-akıllı-çözünürlük-öneri-sistemi-ve-prompt-temizleme)
11. [Çeviri Altyapısı ve Yerel Önbellekleme (`ceviriler_cache.json`)](#-çeviri-altyapısı-ve-yerel-önbellekleme-ceviriler_cachejson)
12. [Hata Yönetimi, Kota Koruması ve Kaldığı Yerden Devam Etme](#-hata-yönetimi-kota-koruması-ve-kaldığı-yerden-devam-etme)
13. [Yeni Platform Sürücüsü Ekleme (Genişletilebilirlik)](#-yeni-platform-sürücüsü-ekleme-genişletilebilirlik)
14. [Sorun Giderme (Troubleshooting)](#-sorun-giderme-troubleshooting)

---

## ✨ Temel Özellikler

- **Çift Platform Desteği:** Tek bir ara yüz üzerinden hem **Google AI Studio** (`1K` / `2K`) hem de **Google Gemini Web** (`2K` / `4K`) ile görsel üretimi.
- **Gerçek Tarayıcı Oturumu (CDP):** Playwright'ın `connect_over_cdp` özelliği ile izole profilli gerçek Chrome'a bağlanır; Google giriş oturumu, çerezler ve 2FA doğrulamaları korunur.
- **İki Esnek Çalışma Modu:**
  - **Manuel Onaylı Mod (`M`):** Her sahneyi İngilizce aslı ve Türkçe çevirisiyle birlikte terminalde gösterir; çözünürlük seçme, prompt'u anında düzenleme, görseli Chrome'da inceleyip onaylama veya tekrar üretme imkânı sunar.
  - **Tam Otomatik Mod (`O`):** Eksik sahneleri baştan sona insan müdahalesi olmadan üretir, indirir ve kaydeder. Manuel modda çalışırken istenen herhangi bir sahnede tek tuşla (`O`) otomatik moda geçiş yapılabilir.
- **Akıllı Çözünürlük Seçimi:** Prompt içeriğindeki (İngilizce) ve sahne başlığındaki (Türkçe) anahtar kelimeleri (el yazması, parşömen, kitabe, antik alfabeler, yakın çekim/makro vb.) analiz ederek detay gerektiren sahneler için otomatik yüksek çözünürlük (`2K` veya `4K`) önerir/uygular.
- **Otomatik Prompt Temizleme (Sanitization):** Prompt içinde kazara kalmış sinema/çerçeve ifadelerini (`film still`, `16:9`, `2K resolution` vb.) temizleyerek siyah sinema şeritlerinin (letterbox) oluşmasını engeller ve `full-frame edge-to-edge photograph` ekler.
- **Çift Katmanlı Güvenli İndirme:** Önce platformun kendi **Download** butonunu kullanarak tam çözünürlüklü orijinal dosyayı indirir; buton bulunamazsa tarayıcı içi `fetch` + `FileReader` + Base64 + magic-byte tespiti (`.png`, `.jpg`, `.webp`) ile yedek indirme yapar.
- **Anlık Türkçe Çeviri & Önbellek:** Her sahnenin İngilizce prompt'unu otomatik olarak Türkçeye çevirir ve `ceviriler_cache.json` dosyasında önbellekler.
- **Kaldığı Yerden Devam Etme (Resume):** Çıktı klasöründeki mevcut sahne numaralarını tarar, daha önce indirilmiş sahneleri otomatik atlar.
- **Kota ve Ardışık Hata Koruması:** Sayfadaki uyarı kutularını ve model çıktılarını canlı izleyerek kota/limit dolduğunda veya art arda hata oluştuğunda sesli uyarı verip botu güvenle durdurur.
- **Zengin Terminal Arayüzü:** `Rich` kütüphanesi ile paneller, renkli durum etiketleri ve oturum sonu özet raporu.

---

## 🛠 Kullanılan Teknolojiler ve Bağımlılıklar

### Dış Kütüphaneler (`requirements.txt`)

| Paket | Sürüm | Kullanım Amacı |
| :--- | :--- | :--- |
| **`playwright`** | `>= 1.45.0` | Senkron tarayıcı otomasyonu (`sync_playwright`), Chrome DevTools Protocol (`connect_over_cdp`) bağlantısı, DOM seçicileri, JS çalıştırma (`page.evaluate`) ve indirme yakalama (`expect_download`). |
| **`deep-translator`** | `>= 1.11.4` | Birincil Google Translate uç noktası yanıt vermezse devreye giren yedek çeviri motoru (`MyMemoryTranslator`). |
| **`rich`** | `>= 13.7.0` | Renkli terminal arayüzü (`Console`, `Panel`, `Prompt`), sahne bilgi kartları ve oturum özet panelleri. |

### Kullanılan Python Standart Kütüphaneleri

- **`pathlib`**: İşletim sisteminden bağımsız dosya ve klasör yolu yönetimi.
- **`re`**: Prompt ayrıştırma (`prompts.txt`), prompt temizleme, tam kelime eşleşmeli 2K/4K ipucu tespiti ve dinamik DOM metin eşleştirme.
- **`json`**: `ceviriler_cache.json` çeviri önbelleğinin okunması/yazılması ve Google Translate JSON yanıtının işlenmesi.
- **`urllib.request` / `urllib.parse`**: Harici ek bağımlılık gerektirmeden Google Translate (`translate.googleapis.com/translate_a/single`) isteği.
- **`base64`**: Yedek indirme yönteminde tarayıcıdan alınan Data URL'lerin ham bayta dönüştürülmesi.
- **`dataclasses` / `typing`**: `Sahne` veri modeli ve tip güvenliği.
- **`time` / `sys`**: Polling döngüleri, hız sınırlama beklemeleri ve güvenli çıkış.
- **`winsound`** *(opsiyonel, yalnızca Windows)*: Görsel hazır olduğunda veya kota dolduğunda sistem bip sesi çalma.

### Tarayıcı ve Sistem Altyapısı

- **Google Chrome Remote Debugging (CDP):** `http://127.0.0.1:9222` portu üzerinden açık Chrome oturumunun kontrol edilmesi.
- **Windows Batch (`.bat`):** İzole kullanıcı profiliyle (`%USERPROFILE%\ChromeAIBotProfile`) hata ayıklama modunda Chrome başlatma.

---

## 📂 Proje Dizin Yapısı

```text
AIStudioBot/
├── bot.py                   # Ana giriş noktası, CLI akışı, çeviri, akıllı çözünürlük, manuel/otomatik döngüler
├── ai_studio_driver.py      # Google AI Studio (aistudio.google.com) tarayıcı otomasyon sürücüsü
├── gemini_driver.py         # Google Gemini Web (gemini.google.com/app) tarayıcı otomasyon sürücüsü
├── parser.py                # prompts.txt ayrıştırıcı, Sahne veri sınıfı ve Türkçe->ASCII dosya adlandırıcı
├── config.py                # Dosya yolları, CDP adresi, zaman aşımı ve 2K/4K ipucu kelime listeleri
├── chrome_baslat.bat        # Remote debugging portlu izole Chrome başlatıcı (Windows)
├── requirements.txt         # Python paket bağımlılıkları
├── prompts.txt              # Numaralandırılmış sahne ve prompt listesi (girdi dosyası)
├── ceviriler_cache.json     # Otomatik oluşturulan EN->TR çeviri önbelleği
└── ciktilar/                # Üretilen görsellerin kaydedildiği çıktı klasörü (otomatik oluşturulur)
    ├── 01_Kilisenin_Yaktigi_Yasak_Metinler.jpg
    ├── 02_Suriye_Colu_Kervansaraylari.jpg
    └── ...
```

---

## 🏗 Sistem Mimarisi ve Çalışma Akışı

Uygulama, **sürücü soyutlaması (duck-typed strategy pattern)** üzerine kurulmuştur. `bot.py`, seçilen platforma göre `AIStudioDriver` veya `GeminiDriver` nesnesini başlatır; her iki sürücü de birebir aynı ortak arayüzü (`baglan`, `sayfayi_yenile_ve_hazirla`, `prompt_gonder_ve_bekle`, `kota_hatasi_kontrol`, `son_gorseli_kaydet`, `kapat`) sunar. Böylece ana iş mantığı platform detaylarından tamamen bağımsızdır.

```mermaid
flowchart TD
    A["prompts.txt"] --> B["parser.py\nprompt_dosyasini_oku()"]
    B --> C["List[Sahne]"]
    C --> D["bot.py\nAna Orkestrasyon"]

    D --> E{"Sahne ciktilar/\nklasöründe var mı?"}
    E -- "Evet (Otomatik / Boş başlangıç)" --> F["Sahneyi Atla"]
    E -- "Hayır" --> G["Çeviri & Akıllı Çözünürlük Analizi"]

    G --> G1["turkceye_cevir()\nCache -> Google GTX -> MyMemory"]
    G --> G2["iki_k_ipuclarini_bul()\nEN + TR İpucu Listeleri"]

    G1 --> H["Rich Panel ile Sahneyi Göster"]
    G2 --> H

    H --> I{"Çalışma Modu"}
    I -- "Manuel (M)" --> J["Kullanıcı Onayı / Düzenleme /\nÇözünürlük Seçimi"]
    I -- "Otomatik (O)" --> K["Otomatik Çözünürlük Hesapla\n(Akıllı / Normal / Detay)"]

    J --> L["Sürücü Çağrısı"]
    K --> L

    L --> M1["AIStudioDriver\n(Nano Banana 3 → 2.1 | 1K/2K)"]
    L --> M2["GeminiDriver\n(Neon Medium | 2K/4K)"]

    M1 --> N["Playwright CDP\nhttp://127.0.0.1:9222"]
    M2 --> N
    N --> O["İzole Google Chrome Oturumu"]

    O --> P{"Üretim Sonucu"}
    P -- "KOTA_DOLDU" --> Q["Sesli Uyarı & Güvenli Durdurma"]
    P -- "HATA" --> R["Ardışık Hata Sayacı\n(>= 2 ise Durdur)"]
    P -- "BASARILI" --> S["son_gorseli_kaydet()\n1. Download Butonu\n2. Fetch + Base64 + Magic Bytes"]
    S --> T["ciktilar/NN_Baslik.jpg"]
```

---

## ⚖️ Platform Karşılaştırması: AI Studio vs. Gemini Web

| Özellik | Google AI Studio (`AIStudioDriver`) | Google Gemini Web (`GeminiDriver`) |
| :--- | :--- | :--- |
| **Hedef URL** | `https://aistudio.google.com/...` | `https://gemini.google.com/app` |
| **Hedef Model** | **Nano Banana 3** (`gemini-nano-banana-3`, öncelikli) → `Nano Banana 2.1` *(güvenli yedek)* | Gemini 4 Neon — *Medium Thinking* *(otomatik doğrulanır)* |
| **Normal / Detay Çözünürlük** | `1K` / `2K` | `2K` / `4K` |
| **Çözünürlük & Oran Ayarı** | Arayüzdeki dropdown menülerden (`Aspect ratio` & `Resolution`) seçilir | Prompt başına metin komutu olarak eklenir: `Generate a 16:9, 2K resolution image: ...` |
| **Sekme Bulunamazsa** | Hata fırlatır (`RuntimeError`), kullanıcının açmasını ister | Mevcut Chrome oturumunda otomatik yeni sekme açar ve `gemini.google.com/app` adresine gider |
| **Yeni Sohbet Sıfırlama** | `Playground` linki -> `New` butonu -> `/prompts/new_chat` yönlendirmesi | `New chat` butonu -> `gemini.google.com/app` yönlendirmesi |
| **Metin Giriş Yöntemi** | `kutu.fill(hazir_prompt)` | `Ctrl+A` -> `Backspace` -> `keyboard.insert_text(hazir_prompt)` *(Quill editör uyumu için)* |
| **Üretim Başlatma** | `Run` butonu veya `Ctrl+Enter` | `Send` butonu veya `Enter` |
| **Görsel Algılama Eşiği** | `naturalWidth >= 256` ve `naturalHeight >= 256` | `naturalWidth >= 300`, `naturalHeight >= 200` ve `googleusercontent.com/a/` (profil resmi) hariç |
| **Bitti Ama Görsel Yok Eşiği** | `bitti_sayaci >= 3` (~4.5 sn) | `bitti_sayaci >= 4` (~6 sn) |
| **Download Zaman Aşımı** | `15 saniye` | `30 saniye` *(2K/4K indirmeler daha uzun sürebildiği için)* |
| **Varsayılan Üretim Zaman Aşımı** | `150 sn` (`config.URETIM_ZAMAN_ASIMI_SN`) | Metot varsayılanı `180 sn` *(ancak `bot.py` içinden `config.URETIM_ZAMAN_ASIMI_SN` geçirilir)* |

---

## 🚀 Kurulum ve İlk Yapılandırma

### 1. Gereksinimler

- **Python 3.9+** (Windows ortamı için tasarlanmıştır; macOS/Linux'ta da küçük bir başlatma komutu değişikliğiyle çalışır)
- **Google Chrome** (sistemde kurulu olmalı)
- Google AI Studio veya Google Gemini erişimi olan bir Google hesabı

### 2. Python Bağımlılıklarının Kurulumu

Proje klasöründe bir sanal ortam oluşturup bağımlılıkları yüklemeniz önerilir:

```bash
# Sanal ortam oluştur (opsiyonel ama önerilir)
python -m venv .venv

# Sanal ortamı aktifleştir (Windows PowerShell)
.venv\Scripts\Activate.ps1

# Paketleri yükle
pip install -r requirements.txt
```

> **Not:** Bot, Playwright'ın kendi indirdiği Chromium yerine sistemdeki gerçek Google Chrome'a CDP üzerinden bağlandığı için `playwright install` çalıştırmanız zorunlu değildir.

### 3. `config.py` Yollarını Güncelleme

`config.py` dosyasındaki `PROMPT_DOSYASI` ve `CIKTI_KLASORU` yolları varsayılan olarak geliştiricinin bilgisayarındaki mutlak yolları içerir. Başka bir bilgisayarda çalıştırmadan önce bunları kendi ortamınıza göre (veya göreceli olarak) güncelleyin:

```python
from pathlib import Path

# Örnek: Proje klasörüne göre dinamik yol tanımı
BASE_DIR = Path(__file__).parent
PROMPT_DOSYASI = BASE_DIR / "prompts.txt"
CIKTI_KLASORU = BASE_DIR / "ciktilar"
```

### 4. İzole Chrome Oturumunu Başlatma

1. Proje kök dizinindeki **`chrome_baslat.bat`** dosyasına çift tıklayın (veya terminalden çalıştırın).
   - Bu betik Chrome'u `--remote-debugging-port=9222` ve ayrı bir profil klasörüyle (`%USERPROFILE%\ChromeAIBotProfile`) başlatır.
   - Kendi günlük Chrome profilinizi etkilemez.
2. Açılan Chrome penceresinde:
   - İlk çalıştırmada Google hesabınızla giriş yapın (sonraki çalıştırmalarda oturumunuz hatırlanacaktır).
   - **AI Studio** kullanacaksanız `aistudio.google.com` sekmesinde görsel üretim modelini (**Nano Banana 3**, yedek *Nano Banana 2.1*) açık tutun (bot otomatik doğrular/seçer).
   - **Gemini Web** kullanacaksanız `gemini.google.com/app` üzerinde giriş yapmış olmanız yeterlidir (sekme açık olmasa bile bot otomatik açar).

> **macOS / Linux Kullanıcıları İçin Not:** `chrome_baslat.bat` yerine Chrome'u terminalden şu parametrelerle başlatabilirsiniz:
> ```bash
> google-chrome --remote-debugging-port=9222 --user-data-dir="$HOME/ChromeAIBotProfile" "https://aistudio.google.com/prompts/new_chat"
> ```
> `bot.py` içindeki `winsound` çağrısı `try/except` bloğu içinde olduğundan Windows dışındaki işletim sistemlerinde hata vermez (yalnızca ses çalmaz).

---

## 📝 Girdi Dosyası Formatı (`prompts.txt`)

`parser.py` modülü, UTF-8 (BOM dahil: `utf-8-sig`) kodlamalı metin dosyalarını aşağıdaki şablona göre ayrıştırır:

```text
1. Kilisenin Yaktığı Yasak Metinler
Zaman: 00:00:00 - 00:00:20 (20 saniye)
Dönem: 4. Yüzyıl, Bizans İmparatorluğu
Prompt: Authentic 4th-century CE historical documentary photograph of ancient parchment scrolls burning in a stone hearth inside a dim, candlelit chamber...

2. Suriye Çölü Kervansarayları
Zaman: 00:00:20 - 00:00:45 (25 saniye)
Dönem: 7. Yüzyıl, Suriye Çölleri
Prompt: Wide-angle historical documentary photograph of a 7th-century CE desert caravan outpost at dusk...
```

### Ayrıştırma Kuralları

- **Sahne Başlığı:** Satır başında `SAYI. BAŞLIK` deseni (`^(\d+)\.\s+(.+)$`) yeni bir sahne başlatır.
- **`Zaman:`** ve **`Dönem:`** (veya Türkçe karaktersiz **`Donem:`**) alanları büyük/küçük harf duyarsızdır ve opsiyoneldir.
- **`Prompt:`** satırından sonra gelen ve yeni bir sahne/alan etiketiyle başlamayan tüm satırlar aynı prompt'un devamı olarak boşlukla birleştirilir (çok satırlı prompt desteği).
- Prompt metni boş olan sahneler listeye eklenmez.
- Çıktı dosya adı `Sahne.dosya_adi_tabani()` ile otomatik üretilir; örneğin `1. Kilisenin Yaktığı Yasak Metinler` -> `01_Kilisenin_Yaktigi_Yasak_Metinler.jpg` (toplam sahne sayısı 100 veya üzerindeyse 3 haneli `001_...` şeklinde otomatik sıfır dolgusu yapılır).

---

## 🎮 Kullanım Rehberi (Manuel & Otomatik Modlar)

Chrome açık ve oturumunuz hazır olduktan sonra botu başlatın:

```bash
python bot.py
```

### Başlangıç Seçimleri

Bot açıldığında sırasıyla 3 (otomatik modda 4) soru sorar:

1. **Platform Seçimi:**
   - `1` *(varsayılan)*: **AI Studio** (Nano Banana 3 → yedek 2.1 | Normal: `1K`, Detay: `2K`)
   - `2`: **Gemini Web** (Neon Medium | Normal: `2K`, Detay: `4K`)
2. **Başlangıç Sahnesi:**
   - Boş bırakıp `Enter` yaparsanız `ciktilar/` klasöründe olmayan **ilk eksik sahneden** başlar ve zaten var olan sahneleri atlar.
   - Bir sahne numarası (örn. `15`) girerseniz 15. sahneden başlar. *(Manuel modda bu sahne klasörde zaten varsa uyarı gösterir ama yeniden üretmenize izin verir; otomatik modda var olanlar yine atlanır.)*
3. **Çalışma Modu:**
   - `M` *(varsayılan)*: **Manuel Onaylı Mod**
   - `O`: **Otomatik İndirme Modu**
4. **Otomatik Mod Çözünürlük Stratejisi** *(yalnızca `O` seçilirse)*:
   - `A` *(varsayılan)*: **Akıllı** — normal sahneler `1K`/`2K`, yazı/parşömen/yakın çekim ipucu bulunanlar `2K`/`4K`.
   - `1`: Tümü normal çözünürlük (`1K` veya `2K`).
   - `2`: Tümü yüksek çözünürlük (`2K` veya `4K`).

### Manuel Mod Komutları

#### A) Üretim Öncesi Onay Menüsü

| Tuş | İşlev |
| :--- | :--- |
| `Enter` veya `1` | Normal çözünürlükte (`1K` / `2K`) üretimi başlat |
| `2` | Yüksek çözünürlükte (`2K` / `4K`) üretimi başlat |
| `O` | Bu sahneden itibaren **Otomatik Moda geç** (çözünürlük stratejisini sorar) |
| `D` | Prompt'u terminalde düzenle / yeni prompt yapıştır (Türkçe çeviri ve 2K/4K analizi yeniden yapılır) |
| `A` | Bu sahneyi atla |
| `Q` | Botu güvenle kapat |

#### B) Üretim Sonrası Karar Menüsü

Görsel üretildiğinde bot bip sesi çalar ve Chrome'da kontrol etmenizi bekler:

| Tuş | İşlev |
| :--- | :--- |
| `Enter` veya `E` | Görseli beğendim — indir ve sıradaki sahneye geç *(başarılıysa varsayılan)* |
| `O` | Bu görseli indir ve **sonraki sahneden itibaren Otomatik Moda geç** |
| `1` | Normal çözünürlükte (`1K` / `2K`) **tekrar üret** *(hata olduysa varsayılan)* |
| `2` | Yüksek çözünürlükte (`2K` / `4K`) **tekrar üret** |
| `D` | Prompt'u düzenle ve tekrar üret |
| `A` | Görseli indirmeden bu sahneyi atla |
| `Q` | Botu güvenle kapat |

> **Durdurma:** Otomatik modda istediğiniz zaman `Ctrl+C` ile döngüyü güvenle sonlandırabilirsiniz; oturum özeti yazdırılır ve Chrome penceresi kapatılmadan Playwright bağlantısı sonlandırılır.

---

## 📚 Kod Tabanı ve Modül Referansı (Tüm Sınıflar ve Metotlar)

### 1. `config.py` — Merkezi Yapılandırma

Uygulamanın tüm sabit ayarlarını ve akıllı çözünürlük kelime listelerini barındırır.

| Sabit | Varsayılan Değer | Açıklama |
| :--- | :--- | :--- |
| `PROMPT_DOSYASI` | `Path(r"...\prompts.txt")` | Okunacak sahne/prompt metin dosyasının yolu. |
| `CIKTI_KLASORU` | `Path(r"...\ciktilar")` | İndirilen görsellerin kaydedileceği klasör (yoksa otomatik oluşturulur). |
| `CHROME_DEBUG_URL` | `"http://127.0.0.1:9222"` | Chrome remote debugging (CDP) bağlantı adresi (`chrome_baslat.bat` ile uyumlu). |
| `URETIM_ZAMAN_ASIMI_SN` | `150` | Bir görselin oluşması için beklenecek maksimum süre (saniye). |
| `IKI_K_IPUCU_EN` | `List[str]` (62 terim) | İngilizce prompt içinde tam kelime olarak aranan yüksek çözünürlük ipuçları (parşömen/kitap, yazı/kaligrafi/kazıma, antik diller/alfabeler, yakın çekim/makro). |
| `IKI_K_IPUCU_TR` | `List[str]` (23 terim) | Türkçe sahne başlığında alt dize (substring) olarak aranan yüksek çözünürlük ipuçları (`yazı`, `parşömen`, `kitabe`, `makro` vb.). |

**Opsiyonel `config.py` Değişkenleri** (`bot.py` tarafından `getattr` ile okunur; tanımlı değillerse varsayılanları kullanılır):

- `OTOMATIK_BEKLEME_SN` *(varsayılan: `4`)* — Otomatik modda iki sahne arası bekleme süresi (saniye).
- `MAKS_ARDISIK_HATA` *(varsayılan: `2`)* — Otomatik modda botun kendini durdurmadan önce tolere edeceği art arda hata sayısı.
- `IKI_K_IPUCU_KELIMELERI` — Eski sürümlerle geriye dönük uyumluluk için `IKI_K_IPUCU_EN` yedeği.

---

### 2. `parser.py` — Sahne Ayrıştırma ve Dosya Adlandırma

#### Sabitler
- **`TR_MAP`**: `str.maketrans` ile oluşturulmuş Türkçe -> ASCII karakter dönüşüm tablosu (`ç->c`, `ğ->g`, `ı->i`, `İ->I`, `ö->o`, `ş->s`, `ü->u` ve büyük harf karşılıkları).

#### `class Sahne` (`@dataclass`)
Tek bir sahneyi temsil eden veri modeli:
- `no: int` — Sahne numarası.
- `baslik: str` — Sahnenin Türkçe başlığı.
- `zaman: str` — Videodaki zaman aralığı (örn. `00:00:00 - 00:00:20 (20 saniye)`).
- `donem: str` — Tarihsel dönem ve coğrafya bilgisi.
- `prompt: str` — Birleştirilmiş İngilizce görsel üretim prompt'u.

**Metotları:**
- **`dosya_adi_tabani(self, hane: int = 2) -> str`**:
  - Başlığı `TR_MAP` ile ASCII'ye çevirir.
  - `[A-Za-z0-9\s_-]` dışındaki tüm özel karakterleri temizler.
  - Boşluk ve tire dizilerini tek `_` karakterine dönüştürür.
  - Dosya adı uzunluğunu maksimum `70` karakterle sınırlar.
  - Sahne numarasını `hane` uzunluğuna sıfırla doldurarak (`zfill`) `{numara}_{temiz}` biçiminde uzantısız taban dosya adını döndürür.

#### Fonksiyonlar
- **`prompt_dosyasini_oku(dosya_yolu: Path) -> List[Sahne]`**:
  - Dosyayı `utf-8-sig` ile okur ve satır satır durum makinesi (state machine) mantığıyla ayrıştırır.
  - `^(\d+)\.\s+(.+)$` ile yeni sahne başlıklarını yakalar; önceki sahneyi iç fonksiyon `mevcut_sahneyi_kaydet()` ile listeye ekler.
  - `zaman:`, `dönem:`/`donem:` ve çok satırlı `prompt:` alanlarını ayrıştırarak `List[Sahne]` döndürür.

---

### 3. `bot.py` — Ana Orkestrasyon, Çeviri ve Terminal Arayüzü

#### Global Nesneler ve Sabitler
- `console = Console()` — Rich terminal konsol örneği.
- `CACHE_DOSYASI` — `ceviriler_cache.json` yolu.
- `ceviri_onbellegi: dict` — Uygulama açılışında JSON dosyasından yüklenen çeviri sözlüğü.
- `OTOMATIK_BEKLEME_SN`, `MAKS_ARDISIK_HATA` — Otomatik mod kontrol parametreleri.

#### Fonksiyonlar

| Fonksiyon | Parametreler & Dönüş | Açıklama |
| :--- | :--- | :--- |
| **`bip_cal`** | `(uyari: bool = False) -> None` | Windows'ta `winsound.MessageBeep` çalar. `uyari=True` ise çift hata sesi (`MB_ICONHAND`), değilse tek bildirim sesi (`MB_ICONASTERISK`). Hataları sessizce yutar. |
| **`_cache_kaydet`** | `() -> None` | `ceviri_onbellegi` sözlüğünü UTF-8 JSON (`ensure_ascii=False, indent=2`) olarak diske yazar. |
| **`_google_gtx_cevir`** | `(metin: str) -> str` | `https://translate.googleapis.com/translate_a/single` uç noktasına `client=gtx`, `sl=en`, `tl=tr`, `dt=t` parametreleriyle 10 sn zaman aşımlı GET isteği atar ve parçaları birleştirir. |
| **`turkceye_cevir`** | `(metin: str) -> str` | Önce `ceviri_onbellegi` kontrolü yapar. Bulamazsa `_google_gtx_cevir` dener; o da başarısız olursa `MyMemoryTranslator(source="en-GB", target="tr-TR")` ile metni 450 karakterlik parçalara bölerek çevirir ve önbelleğe kaydeder. |
| **`iki_k_ipuclarini_bul`** | `(prompt: str, baslik: str = "") -> List[str]` | Prompt içindeki negatif kalıpları (`"no text"`, `"no printed books"`, `"no printed pages"`, `"no watermark"`) çıkarır, ardından `IKI_K_IPUCU_EN` listesini tam kelime regex'i (`(?<!\w)...(?!\w)`) ile ve `IKI_K_IPUCU_TR` listesini Türkçe başlıkta alt dize olarak arar. Yakalanan benzersiz anahtar kelimeleri döndürür. |
| **`sahne_zaten_var_mi`** | `(klasor: Path, sahne: Sahne, hane: int) -> Optional[Path]` | Çıktı klasöründe `{sifir_dolgulu_no}_` ile başlayan veya dosya kökü (`stem`) tam olarak sahne numarasına eşit olan herhangi bir dosya arar. Bulursa `Path`, yoksa `None` döndürür. |
| **`sahne_bilgisini_yazdir`** | `(sahne, toplam, aktif_prompt, detay_coz, otomatik_mod=False) -> List[str]` | Prompt'u Türkçeye çevirir, yüksek çözünürlük ipuçlarını bulur, Rich `Panel` içinde Zaman, Dönem, EN/TR metinleri ve gerekirse sarı `⚠️ 2K/4K ONERISI` uyarısını basar. |
| **`otomatik_cozunurluk_ayari_sor`** | `(normal_coz: str, detay_coz: str) -> str` | Kullanıcıdan otomatik mod çözünürlük stratejisini (`A`, `1`, `2`) ister. |
| **`otomatik_cozunurluk_hesapla`** | `(mod, yakalananlar, normal_coz, detay_coz) -> str` | Seçilen stratejiye ve yakalanan ipucu listesine göre sahne için kullanılacak çözünürlüğü döndürür. |
| **`main`** | `() -> None` | Tüm uygulama yaşam döngüsünü yönetir: dosya doğrulama, platform & mod seçimi, sürücü bağlantısı, otomatik/manuel sahne döngüleri, `KeyboardInterrupt` yakalama ve `finally` bloğunda oturum özeti + `driver.kapat()`. |

---

### 4. `ai_studio_driver.py` — Google AI Studio Sürücüsü

**`class AIStudioDriver`**

#### Sınıf Sabitleri
- `TAM_EKRAN_EKI = "full-frame edge-to-edge photograph"`
- `KOTA_IFADELERI`: `quota`, `rate limit`, `resource exhausted`, `resource_exhausted`, `too many requests`, `429`, `daily limit`, `usage limit`, `limit reached`, `reached your limit`, `reached the limit`, `exceeded your current quota`, `generation limit`, `try again tomorrow`, `try again later`, `out of credits`.

#### Metotlar

| Metot | Görünürlük | Açıklama |
| :--- | :--- | :--- |
| `__init__(debug_url="http://127.0.0.1:9222")` | Public | CDP bağlantı adresini ve Playwright/Browser/Page referanslarını ilklendirir. |
| `baglan() -> None` | Public | `sync_playwright().start()` ile başlar, `connect_over_cdp` ile Chrome'a bağlanır, tüm context/sekmelerde `"aistudio.google.com"` içeren ilk sekmeyi bulup öne getirir. Bulamazsa açıklayıcı `RuntimeError` fırlatır. |
| `kapat() -> None` | Public | `self.pw.stop()` çağırarak Playwright bağlantısını kapatır (kullanıcının Chrome penceresi açık kalır). |
| `_promptu_hazirla(prompt: str) -> str` | Private | `film/movie still/frame` -> `photograph`, `cinematography` -> `photography` dönüşümü yapar; oran (`16:9`, `widescreen`, `aspect ratio`) ve çözünürlük (`512`/`1K`/`2K`/`4K`/`8K`) ibarelerini temizler; fazla virgül/boşlukları düzenler; yoksa `TAM_EKRAN_EKI` ekler. |
| `_prompt_kutusunu_bul()` | Private | 3 aşamalı yedekli seçici: `Start typing a prompt` placeholder -> son `textarea` -> son `[contenteditable="true"]`. |
| `_playground_temizle() -> None` | Private | Sohbet geçmişini temizleyerek bağlam kirlenmesini önler. Sırasıyla: (1) sol menüdeki `Playground` bağlantısına tıklayıp `.chat-turn-container` sayısının 0 olmasını bekler, (2) `New` butonunu veya `/prompts/new_chat` linkini dener, (3) doğrudan `page.goto("https://aistudio.google.com/prompts/new_chat")` ile yeni sohbet açar. |
| `sayfayi_yenile_ve_hazirla(cozunurluk="1K", en_boy_orani="16:9") -> None` | Public | Sekmeyi öne getirir, `_playground_temizle()` çağırır, prompt kutusunun görünür olmasını bekler (25 sn), ardından `_en_boy_orani_sec` ve `_cozunurluk_sec` uygular. |
| `_en_boy_orani_sec(hedef="16:9") -> None` | Private | `Aspect ratio` etiketinin yanındaki `mat-select` / `[role="combobox"]` bileşenini (veya `Auto|16:9|...` metinli seçiciyi) bulur; zaten hedef değerse dokunmaz, değilse açıp hedef `option`/`mat-option` öğesine tıklar. |
| `_cozunurluk_sec(hedef: str) -> None` | Private | `512|1K|2K|4K` değerlerini gösteren veya `Resolution` etiketini izleyen dropdown'ı bulur ve hedef çözünürlüğü seçer. Menü bulunamazsa hedef `"1K"` ise sessizce geçer, aksi halde hata fırlatır. |
| `_mevcut_resim_srclerini_al() -> Set[str]` | Private | Gönderim öncesi DOM'daki tüm `<img>` etiketlerinin `src` değerlerinin anlık kümesini (snapshot) alır. |
| `_uretim_devam_ediyor_mu() -> bool` | Private | Ekranda görünür bir `Stop` butonu olup olmadığını kontrol eder. |
| `kota_hatasi_kontrol() -> Optional[str]` | Private/Public | `[role="alert"]`, `mat-snack-bar-container`, `.mat-mdc-snack-bar-container`, `.cdk-overlay-container`, `[class*="error" i]` ve `[data-turn-role="Model"]` içindeki 600 karakterden kısa metinlerde `KOTA_IFADELERI` arar; eşleşirse 180 karakterlik özet döndürür. |
| `prompt_gonder_ve_bekle(prompt, zaman_asimi_sn=150) -> Tuple[str, str]` | Public | Prompt'u hazırlar, mevcut `<img>` listesini kaydeder, kutuya yazar ve `Run` (veya `Ctrl+Enter`) ile gönderir. 1.5 saniyelik aralıklarla kota hatası -> üretim devam kontrolü -> yeni ve tam yüklenmiş (`>= 256x256`) görsel kontrolü yapar. Üretim bitip 3 döngü boyunca görsel gelmezse `"HATA"`, kota görülürse `"KOTA_DOLDU"`, görsel gelirse `"BASARILI"` döndürür. |
| `son_gorseli_kaydet(hedef_taban_yolu: Path) -> Tuple[Path, Optional[str]]` | Public | **1. Yöntem:** `_son_buyuk_img_locator()` üzerine kaydırıp hover yaparak `Download` butonuna tıklar ve Playwright `expect_download` ile dosyayı kaydeder (`.jpeg` -> `.jpg` normalizasyonu). **2. Yöntem (Yedek):** Tarayıcı içinde `fetch(img.src)` + `FileReader.readAsDataURL` ile görseli Base64 alır, magic bytes (`PNG`/`JPEG`/`WEBP`) ile gerçek uzantıyı belirleyip diske yazar. |
| `_son_buyuk_img_locator()` | Private | DOM'daki `<img>` öğelerini sondan başa tarayarak görünür ve `>= 256x256` boyutlu en son görselin Playwright locator'ını döndürür. |

---

### 5. `gemini_driver.py` — Google Gemini Web Sürücüsü

**`class GeminiDriver`**

#### Sınıf Sabitleri ve Durum Değişkenleri
- `TAM_EKRAN_EKI = "full-frame edge-to-edge photograph"`
- `KOTA_IFADELERI`: İngilizce ifadelerin yanı sıra Gemini'ye özgü (`reached your image`, `can't generate more images`, `cannot generate more images`, `come back tomorrow`) ve Türkçe arayüz ifadelerini (`limitine ulaştınız`, `sınırına ulaştınız`) içerir.
- `self.aktif_cozunurluk: str = "2K"`, `self.aktif_oran: str = "16:9"` — `sayfayi_yenile_ve_hazirla` ile güncellenir ve `_promptu_hazirla` içinde prompt ön ekine enjekte edilir.

#### Metotlar

| Metot | Görünürlük | Açıklama |
| :--- | :--- | :--- |
| `__init__(debug_url="http://127.0.0.1:9222")` | Public | CDP adresi ile birlikte aktif çözünürlük (`2K`) ve oran (`16:9`) durumlarını ilklendirir. |
| `baglan() -> None` | Public | CDP ile Chrome'a bağlanır; `"gemini.google.com"` içeren açık sekme arar. Yoksa `browser.contexts[0].new_page()` ile otomatik yeni sekme açıp `https://gemini.google.com/app` adresine gider. |
| `kapat() -> None` | Public | `self.pw.stop()` ile Playwright bağlantısını sonlandırır. |
| `_promptu_hazirla(prompt: str) -> str` | Private | `AIStudioDriver` ile aynı temizlik kurallarını uygular ve son olarak başına `Generate a {self.aktif_oran}, {self.aktif_cozunurluk} resolution image: ` komutunu ekler. |
| `_prompt_kutusunu_bul()` | Private | Gemini'nin Quill zengin metin editörünü hedefler: `div.ql-editor[contenteditable='true']` -> `rich-textarea [contenteditable='true']` -> `[role='textbox'][contenteditable='true']` -> `textarea`. |
| `_yeni_sohbet_ac() -> None` | Private | Önce ekrandaki `New chat` link/butonunu tıklar ve `model-response, user-query` sayısının 0 olduğunu doğrular; olmazsa doğrudan `https://gemini.google.com/app` adresine gider. |
| `_model_butonunu_bul()` | Private | Üzerinde `Neon`, `Hydrogen`, `Carbon` veya `Auto` yazan görünür model seçici butonunu bulur. |
| `_neon_medium_kontrol_et() -> None` | Private | Model seçici butonunun metninde hem `"neon"` hem `"medium"` yoksa: (1) menüyü açıp `Deeper analysis` / `4 Neon` seçeneğine tıklar, (2) `Thinking level` menüsünü hover/click ile açıp `Balanced depth` / `Medium` seçeneğini etkinleştirir. |
| `sayfayi_yenile_ve_hazirla(cozunurluk="2K", en_boy_orani="16:9") -> None` | Public | Aktif çözünürlük/oranı kaydeder, yeni sohbet açar, prompt kutusunun görünmesini bekler (25 sn) ve `_neon_medium_kontrol_et()` çalıştırır. |
| `_mevcut_resim_srclerini_al() -> Set[str]` | Private | Mevcut tüm `<img>` `src` adreslerini toplar. |
| `_uretim_devam_ediyor_mu() -> bool` | Private | `button[aria-label*="Stop" i], button[mattooltip*="Stop" i]` görünürlüğünü kontrol eder. |
| `kota_hatasi_kontrol() -> Optional[str]` | Public | Alert/snackbar/overlay ve `model-response` bileşenlerindeki 800 karakter altı metinlerde `KOTA_IFADELERI` arar. |
| `prompt_gonder_ve_bekle(prompt, zaman_asimi_sn=180) -> Tuple[str, str]` | Public | Quill editörüne `Ctrl+A`, `Backspace` ve `keyboard.insert_text` ile prompt'u yazar; `Send` butonu (veya `Enter`) ile gönderir. `googleusercontent.com/a/` (profil avatarı) dışındaki yeni ve `>= 300x200` görselleri bekler. |
| `son_gorseli_kaydet(hedef_taban_yolu: Path) -> Tuple[Path, Optional[str]]` | Public | Öncelikle tam çözünürlüklü (2K/4K) dosyayı almak için hover + Gemini Download butonunu (30 sn timeout) kullanır; başarısız olursa `fetch` + Base64 + magic bytes yedeğine düşer. |
| `_son_buyuk_img_locator()` | Private | Profil fotoğrafı (`googleusercontent.com/a/`) olmayan, görünür ve `>= 300x200` boyutlu en son `<img>` öğesini döndürür. |

---

### 6. `chrome_baslat.bat` — İzole Chrome Başlatıcı

- `chcp 65001 >nul` ile konsolu UTF-8 kod sayfasına alır.
- Google Chrome yürütülebilir dosyasını 3 standart Windows konumunda sırayla arar:
  1. `C:\Program Files\Google\Chrome\Application\chrome.exe`
  2. `C:\Program Files (x86)\Google\Chrome\Application\chrome.exe`
  3. `%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe`
- Bulduğunda Chrome'u şu bayraklarla başlatır:
  - `--remote-debugging-port=9222`
  - `--user-data-dir="%USERPROFILE%\ChromeAIBotProfile"`
  - Başlangıç sekmesi: `https://aistudio.google.com/prompts/new_chat`

---

## 🧠 Akıllı Çözünürlük Öneri Sistemi ve Prompt Temizleme

### Akıllı 2K / 4K Tespiti (`iki_k_ipuclarini_bul`)

Özellikle tarihsel belgesel sahnelerinde ince metin, el yazması, antik alfabe veya makro doku içeren görüntüler düşük çözünürlükte bozulabilmektedir. Bot bunu otomatik yönetmek için iki katmanlı bir kontrol uygular:

1. **Negatif İfade Filtrelemesi:** Prompt içinde `"no text"`, `"no printed books"`, `"no printed pages"` veya `"no watermark"` gibi olumsuz ifadeler varsa bunlar taramadan önce metinden çıkarılır; böylece `"no text"` ifadesindeki `"text"` kelimesi yüzünden yanlış pozitif tetiklenmez.
2. **Çift Dilli Anahtar Kelime Eşleştirme:**
   - **İngilizce Prompt (`IKI_K_IPUCU_EN`):** Tam kelime sınırlarıyla (`(?<!\w)kelime(?!\w)`) 4 ana kategoride tarama yapılır:
     - *Kitap & Parşömen:* `scroll`, `parchment`, `vellum`, `papyrus`, `manuscript`, `codex`, `book`, `scripture`, `torah`, `gospel`, `bible`, `quran`...
     - *Yazı & Kazıma:* `inscription`, `calligraphy`, `alphabet`, `glyph`, `epigraphy`, `tablet`, `stele`, `chiseled`, `engraved`, `scribe`, `inkwell`, `reed pen`, `cylinder seal`...
     - *Antik Diller:* `hebrew`, `syriac`, `musnad`, `aramaic`, `coptic`, `greek`, `arabic`, `cuneiform`, `hieroglyph`...
     - *Yakın Çekim:* `close-up`, `closeup`, `macro`, `detail shot`, `extreme close`...
   - **Türkçe Başlık (`IKI_K_IPUCU_TR`):** `yazı`, `yazıt`, `el yazma`, `parşömen`, `metin`, `kitap`, `alfabe`, `tomar`, `levha`, `kitabe`, `mühür`, `makro`, `yakın çekim` vb.

### Prompt Temizleme (`_promptu_hazirla`)

Görsel modellerine `"film still"` veya `"16:9 widescreen"` gibi ifadeler doğrudan metin içinde gönderildiğinde, model görüntünün üstüne ve altına yapay siyah sinema şeritleri (letterboxing) çizebilmektedir. Her iki sürücü de gönderim öncesinde şu temizliği yapar:

- `film still`, `movie still`, `film frame`, `movie frame` → `photograph`
- `cinematography` → `photography`
- `16:9`, `widescreen`, `aspect ratio`, `512/1K/2K/4K/8K resolution`, tekil `1K`/`2K`/`4K` → silinir
- Çift virgüller ve fazla boşluklar temizlenir
- Prompt içinde `edge-to-edge` veya `full-frame` yoksa sonuna `, full-frame edge-to-edge photograph` eklenir.

---

## 🌐 Çeviri Altyapısı ve Yerel Önbellekleme (`ceviriler_cache.json`)

Kullanıcının İngilizce prompt'ları terminalde hızlıca denetleyebilmesi için 3 aşamalı bir çeviri hattı çalışır:

1. **Yerel Önbellek (`ceviriler_cache.json`):** Prompt birebir daha önce çevrildiyse ağ isteği yapılmadan anında disk önbelleğinden okunur.
2. **Birincil Motor (Google Translate `gtx`):** Standart `urllib` üzerinden hafif ve hızlı çeviri yapar.
3. **Yedek Motor (`MyMemoryTranslator`):** Google uç noktası hız sınırına takılır veya erişilemezse `deep-translator` üzerinden metni 450 karakterlik parçalara bölerek Türkçeye çevirir.

Başarılı her yeni çeviri otomatik olarak `ceviriler_cache.json` dosyasına kaydedilir.

---

## 🛡 Hata Yönetimi, Kota Koruması ve Kaldığı Yerden Devam Etme

- **Anlık Kota Algılama:** Üretim beklenirken her `1.5 saniyede` bir sayfadaki uyarı kutuları (snackbar/alert/overlay) ve model çıktıları taranır. Kota/limit ifadesi yakalandığı anda (`KOTA_DOLDU`) çift hata bipi çalınır, mevcut sahne numarası bildirilir ve bot güvenle durur.
- **Ardışık Hata Devre Kesicisi (Circuit Breaker):** Otomatik modda üst üste `MAKS_ARDISIK_HATA` (varsayılan `2`) sahne başarısız olursa (ör. oturum düşmesi, ağ kopması veya sessiz kota sınırı) bot sonsuz hata döngüsüne girmeden durur. Başarılı her indirme bu sayacı sıfırlar.
- **İdempotent Devam Etme (Resume):** `sahne_zaten_var_mi()` fonksiyonu her çalıştırmada `ciktilar/` klasörünü sahne numarası önekiyle (`01_`, `02_`, ...) kontrol eder; böylece ertesi gün veya diğer platforma geçerek kaldığınız sahneden güvenle devam edebilirsiniz.
- **Oturum Özeti:** Bot ister tüm sahneleri bitirerek, ister kota dolduğu için, ister `Q` veya `Ctrl+C` ile kapansın; `finally` bloğu sayesinde seçilen platform, indirilen toplam görsel sayısı ve atlanan/hata alan sahne numaraları raporlanır.

---

## 🔌 Yeni Platform Sürücüsü Ekleme (Genişletilebilirlik)

Mimari, yeni bir görsel üretim web platformunu (ör. ChatGPT/DALL-E, Midjourney Web, Ideogram vb.) mevcut akışı bozmadan eklemeye uygundur. Yeni bir sürücü sınıfı oluştururken şu 6 ortak metodu uygulamanız yeterlidir:

```python
from pathlib import Path
from typing import Optional, Tuple

class YeniPlatformDriver:
    def __init__(self, debug_url: str = "http://127.0.0.1:9222"): ...
    def baglan(self) -> None: ...
    def sayfayi_yenile_ve_hazirla(self, cozunurluk: str = "1K", en_boy_orani: str = "16:9") -> None: ...
    def prompt_gonder_ve_bekle(self, prompt: str, zaman_asimi_sn: int = 150) -> Tuple[str, str]: ...
    def kota_hatasi_kontrol(self) -> Optional[str]: ...
    def son_gorseli_kaydet(self, hedef_taban_yolu: Path) -> Tuple[Path, Optional[str]]: ...
    def kapat(self) -> None: ...
```

Ardından `bot.py` içindeki `# 1. PLATFORM SECIMI` bloğuna yeni seçeneği eklemeniz yeterlidir.

---

## 🔧 Sorun Giderme (Troubleshooting)

| Hata / Durum | Olası Neden | Çözüm |
| :--- | :--- | :--- |
| **`Acik Chrome'a baglanilamadi!`** | `chrome_baslat.bat` çalıştırılmamış veya 9222 portu kapalı. | Önce `chrome_baslat.bat` dosyasını çalıştırın. Aynı profille başka bir Chrome örneği açıksa kapatıp tekrar deneyin. |
| **`Acik Chrome'da AI Studio sekmesi bulunamadi!`** | AI Studio sekmesi kapatılmış veya başka bir siteye gidilmiş. | Açık bot Chrome penceresinde `https://aistudio.google.com/prompts/new_chat` sekmesini açın ve görsel modelini seçin. |
| **`Aspect ratio / Cozunurluk menusu bulunamadi!`** | Seçili model görsel üretimi desteklemiyor veya Google arayüz DOM yapısını güncellemiş. | AI Studio'da doğru görsel modelinin seçili olduğundan emin olun; arayüz değiştiyse `ai_studio_driver.py` içindeki `_en_boy_orani_sec` ve `_cozunurluk_sec` seçicilerini güncelleyin. |
| **`Prompt dosyasi bulunamadi`** | `config.py` içindeki `PROMPT_DOSYASI` yolu başka bir bilgisayara ait. | `config.py` dosyasındaki `PROMPT_DOSYASI` ve `CIKTI_KLASORU` yollarını kendi proje klasörünüze göre düzenleyin. |
| **`Model yaniti bitirdi ama gorsel olusmadi`** | Güvenlik filtresi tetiklenmiş veya Gemini görsel yerine metin yanıtı dönmüş olabilir. | Manuel modda `D` ile prompt'u yumuşatıp tekrar deneyin veya diğer platformu kullanın. |
| **`KOTA DOLDU - BOT DURDURULDU`** | Günlük veya dakikalık platform kotasına ulaşıldı. | Diğer platforma (`AI Studio` <-> `Gemini Web`) geçiş yapın ya da kotanız yenilendiğinde `python bot.py` ile kaldığınız sahneden devam edin. |
| **Çeviri görünmüyor / yavaş** | Google Translate `gtx` uç noktası geçici yanıt vermemiş ve `MyMemoryTranslator` yedeği çalışıyor olabilir. | İnternet bağlantınızı kontrol edin; başarılı çeviriler `ceviriler_cache.json` dosyasına kaydedildiğinden sonraki çalıştırmalarda anında yüklenir. |
