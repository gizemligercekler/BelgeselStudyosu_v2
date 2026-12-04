# 🎬 Belgesel Stüdyosu v2.0 — Hibrit 1080p Belgesel Kurgu & Otomasyon Platformu

**Belgesel Stüdyosu v2.0**, elinizdeki anlatıcı ses kaydını (`input.mp3` / `.wav`) alıp **sıfır zamanlama kayması** ile 5 farklı görsel türü harmanlayarak **Wondershare Filmora**'ya (veya herhangi bir kurgu programına) yalnızca **arka plan müziği (örn. Lyria)** eklemeye hazır **1920×1080 @ 30fps CFR** hibrit belgesel çıktısı üreten uçtan uca yerel bir stüdyodur.

> **Temel Felsefe:** Anlatıcı sesiniz asla bozulmaz. Yapay zekâ yalnızca gerçekten gerekli yerlerde (transkript ve yaratıcı sahne/prompt planlama) kullanılır; bölüm başlıkları, senkron denetimi, seçme altyazı ayıklama, animasyon motoru ve 1080p render tamamen **yerel, deterministik ve 0-AI** çalışır.

---

## 📑 İçindekiler

1. [Genel Bakış & v2.0 Vizyonu (5 Görsel Tipi)](#1-genel-bakış--v20-vizyonu-5-görsel-tipi)
2. [Sıfırdan İlk Belgesel — Adım Adım Kullanım Rehberi](#2-sıfırdan-ilk-belgesel--adım-adım-kullanım-rehberi)
3. [Monorepo Klasör Yapısı & Sistem Mimarisi](#3-monorepo-klasör-yapısı--sistem-mimarisi)
4. [Kullanılan Teknolojiler ve Bağımlılıklar](#4-kullanılan-teknolojiler-ve-bağımlılıklar)
5. [Çekirdek Mühendislik Algoritmaları](#5-çekirdek-mühendislik-algoritmaları)
6. [Tam REST API & CLI Referansı](#6-tam-rest-api--cli-referansı)
7. [Kurulum, Ortam Değişkenleri / `api_keys.txt` ve Sorun Giderme](#7-kurulum-ortam-değişkenleri--api_keystxt-ve-sorun-giderme)

---

## 1. Genel Bakış & v2.0 Vizyonu (5 Görsel Tipi)

Belgesel Stüdyosu v2.0, klasik "sadece slayt gösterisi" belgesellerin ötesine geçerek **Netflix / Vox** kurgu ritminde **5 görsel tipini** tek zaman çizelgesinde dengeler:

| Görsel Tipi (`mediaType`) | Arayüz Adı | Üretim / Kaynak Motoru | Kullanım Amacı |
| :--- | :--- | :--- | :--- |
| `motion_graphic` | **Animasyon** | `motion-engine/render_motion.py` (Playwright + FFmpeg `image2pipe`) | Kelime kelime kinetik alıntılar, topografik haritalar, veri grafikleri, zaman çizelgeleri, 5 temalı atmosferik sahneler ve özel HTML |
| `ai_video` | **YZ Video** | `AIStudioBot` → **Google Flow** (Omni Flash 1.2 / Veo 3.1 Lite) | Canlı hareketli antik dönem sahneleri, ateş/ritüel/kalabalık canlandırmaları (**maks. 11 sn**, loop yasağı, doğal ortam sesi miksajlı) |
| `stock_video` | **Doğal Video** | ⭐ **Kendi Arşivim** (1. Öncelik) → Pixabay → Pexels (tarayıcı/yükleme) | Zamansız doğa, gökyüzü, dağ, bozkır, ateş, su, nehir, gece yıldızları ve gerçek coğrafya çekimleri |
| `ai_image` | **YZ Resim** | `AIStudioBot` → **AI Studio** (1K/2K) veya **Gemini Web** (2K/4K) | Stokta bulunamayan döneme sadık belgesel fotoğrafları (7 alt-piksel kamera hareketli) |
| `stock_image` | **Doğal Resim** | ⭐ **Kendi Arşivim** (1. Öncelik) → Wikimedia Commons → Pixabay → Yerel Yükleme | Gerçek arkeolojik kazılar, müze eserleri, el yazmaları, harita ve arşiv fotoğrafları (7 alt-piksel kamera hareketli) |

**Girdi → Çıktı Akışı:**
- **Girdi:** Manuel ürettiğiniz anlatıcı ses dosyası (`.mp3`, `.wav`, `.m4a`, `.flac`) + opsiyonel `script_tts_cleaned.txt` metni.
- **Çıktı:** `projects/<proje_adi>/belgesel_1080p.mp4` (veya kayıpsız `.wav/.flac` sesinde `belgesel_1080p.mov`) — 1920×1080 @ 30fps CFR, sabit akıcı geçişli (`xfade`), sol alt bölüm başlıkları ve isteğe bağlı altyazıları gömülü, anlatıcı sesi korunmuş ve AI video doğal ortam sesleri `-22 dB` altında mikslenmiş final video.

---

## 2. Sıfırdan İlk Belgesel — Adım Adım Kullanım Rehberi

### 🚀 Adım 0: Stüdyoyu Başlatma & Ayarlar
1. Çalışma klasöründeki **`studyoyu_baslat.bat`** dosyasına çift tıklayın.
   - Sunucu `http://localhost:3000` adresinde başlar ve tarayıcınız 3 saniye içinde otomatik açılır.
2. Sağ üstteki **Ayarlar** penceresini açarak ilk kurulumu gözden geçirin:
   - **API & Modeller Sekmesi:**
     - **Deepgram API Anahtarı** (`nova-3` önerilen, Türkçe en yüksek doğruluk)
     - **Gemini API Anahtarı:** Tek anahtar yerine **`media-library/api_keys.txt`** dosyasına 6 adede kadar ücretsiz Gemini anahtarı yazabilirsiniz; sunucu tüm anahtarları otomatik **Round-Robin** döndürür ve 429 limitinde soğumaya alır.
   - **Akış & Medya Ayarları (v2) Sekmesi:**
     - **5 Tip Yüzde Dağılımı:** Varsayılan `%25 Animasyon · %20 YZ Video · %25 Doğal Video · %15 YZ Resim · %15 Doğal Resim` (toplamı otomatik `%100`'e dengeleyebilirsiniz).
     - **İlk 2 Dakika Hareketli Giriş Kuralı:** `startSec < 120 sn` penceresinde statik resim kullanılmaz (izleyici tutma kancası).
     - **⭐ Kişisel Medya Kütüphanesi (Kendi Arşivim):** `1. Öncelik Açık` olduğunda stok aramalarda önce kendi tasnifli arşiviniz taranır.
     - **🎬 AI Video Ortam Sesleri (Flow Ateş / Rüzgâr / Doğa):** Varsayılan **Açık (`-22 dB`)** — `-30 dB` ile `-12 dB` arası ayarlanabilir.
     - **Sentetik SFX Katmanı:** Varsayılan **Kapalı** (isteğe bağlı olarak açılabilir).

---

### 🧭 7 Adımda Uçtan Uca Belgesel Üretimi

1. **Ses Dosyasını Yükle & Deepgram Transkript Çıkar (`Ön Hazırlık Stüdyosu`)**
   - Ses dosyanızı (`.mp3` / `.wav`) sürükleyip bırakın ve **Transkript Çıkar**'a tıklayın.
   - Uzun kayıtlar tarayıcıda 16kHz mono WAV parçalarına bölünerek Deepgram `nova-3` ile milisaniye hassasiyetinde `.SRT` satırlarına dönüştürülür (orijinal ses dosyanıza asla dokunulmaz).

2. **Sıfır-Kaymalı Hibrit Sahne Planı & 0-AI Kayma Kontrolü**
   - **Sahne Planı & Görsel Promptlar** bölümünde hedef sahne süresini seçip planı başlatın.
   - Plan tamamlanınca **0-AI Senkron Denetçisi**'ne tıklayın: herhangi bir sahnede kopukluk, zaman boşluğu veya tekrarlı/dev sahne varsa **Sorunlu Aralıkları Yeniden Planla** ile tüm projeyi baştan üretmeden yalnızca o aralığı sıfır kaymayla onarın.

3. **0-AI Bölüm Başlıkları (`script_tts_cleaned.txt` & Sürükle-Bırak)**
   - **4. Bölüm Başlıkları** sekmesinde **0-AI Otomatik Bul**'a tıklayın veya tam doğruluk için **`script_tts_cleaned.txt` Yükle** butonunu kullanın.
   - **`+ Giriş Ekle (00:00)`** ile açılış başlığı ekleyebilir, kartları sürükle-bırak ile sıralayabilir (**`BÖLÜM N`** otomatik güncellenir) ve **`↕️ Zamana Göre Sırala`** ile kronolojiyi kilitleyebilirsiniz. Sıra dışı zaman damgası varsa satırda **`⚠️ Zaman sırası dışı`** uyarısı ve **`00:00 Yap`** kısayolu çıkar.
   - Hazır olunca **Hibrit Planı Kurgu Asistanı'na Aktar** ile **Adım 2 (Zaman Çizelgesi)** ekranına geçin.

4. **Tek-Tık Doğal Stok Medya (`⭐ Kendi Arşivim` + Pixabay + Wikimedia + Pexels)**
   - Üst araç çubuğunda **Stok Medyaları Otomatik Doldur** butonuna basın.
   - Beğenmediğiniz veya değiştirmek istediğiniz sahnede çekmeceyi açıp:
     - **⭐ Kendi Arşivim / Pixabay / Wikimedia** adaylarından tek tıkla atayabilir,
     - **`🌐 Pexels'te Ara`** ile sorguyu yatay (`orientation=landscape`) filtreli Pexels tarayıcısında açabilir,
     - **`📁 Bilgisayardan Yükle`** ile indirdiğiniz `.mp4/.mov/.webm/.jpg/.png/.webp` dosyasını tek tıkla sahneye bağlayabilirsiniz.

5. **Tek-Tık 1080p Animasyonları Render Et**
   - **Animasyonları Render Et** butonuna tıklayın; her `motion_graphic` sahnesi sırayla `1920×1080 @ 30fps` olarak render edilir, tamamlanan her sahne **anında `timeline.json`'a atomik kaydedilir** (yarıda kesilse bile kaldığı yerden devam eder).
   - İsterseniz tekil sahnede **Animasyon Düzenleyici**'yi açıp 5 yerleşik şablondan (`highlighter_doc`, `cinematic_scene`, `route_map`, `timeline_bar`, `data_chart`) birini düzenleyebilir veya özel HTML yapıştırabilirsiniz.

6. **Tek-Tık YZ Medya Otopilotu (`AIStudioBot`)**
   - Zaman Çizelgesi üzerindeki **🤖 Tek-Tık YZ Medya Otopilotu** panelinden:
     - **`🖼️ YZ Resimleri Üret`**, **`🎬 Flow Videoları Üret`** veya **`🚀 Hepsini Otomatik Üret (Resim + Video)`** butonuna tıklayın.
   - Sistem gerekirse izole bot Chrome penceresini (`%USERPROFILE%\ChromeAIBotProfile`, port `9222`) otomatik açar, `AIStudioBot`'u çalıştırır, canlı logları panelde gösterir, iş bitince bot Chrome'u güvenle kapatır ve **yeni üretilen tüm YZ resim/videoları otomatik olarak 16:9 önizlemeye bağlar**.
   - *(İlk kullanımda Google hesabınıza bir kez giriş yapmanız yeterlidir; profil kalıcıdır. Dilerseniz alttaki klasik `python bot.py ...` CLI komutunu manuel de kullanabilirsiniz.)*

7. **Tek-Tık GPU Final Render & Filmora'ya Aktarım (`Adım 3`)**
   - **Adım 3 (Dışa Aktar & Render)** ekranında altyazı/bölüm başlığı stillerini ve **🎬 AI Video Ortam Sesleri (`-22 dB`)** seviyesini kontrol edip **Final Belgeseli Şimdi Render Et** butonuna basın.
   - Render tamamlanınca **Çıktı Klasörünü Aç** ile `belgesel_1080p.mp4` dosyasını doğrudan Filmora'ya sürükleyin; yalnızca arka plan müziğinizi (örn. Lyria) ekleyip yayınlayın!

---

## 3. Monorepo Klasör Yapısı & Sistem Mimarisi

```text
BelgeselStudyosu_v2/
├── studyoyu_baslat.bat          # Tek-tık web stüdyo başlatıcısı (http://localhost:3000)
├── README.md                    # Bu ana dokümantasyon
├── belgeselci/                  # React 19 + TypeScript + Express Web Stüdyosu (Backend & Frontend)
│   ├── server.ts                # Tüm REST API, Gemini/Deepgram/Stok/Otopilot/Render orkestrasyonu
│   ├── src/
│   │   ├── App.tsx              # Ana uygulama durumu, oturum/tercih kalıcılığı
│   │   ├── components/          # StandaloneTranscriber, Step1Upload, Step2Timeline, Step3Export,
│   │   │                        # SettingsModal, StockMediaPickerDrawer, MotionEditorDrawer, vb.
│   │   ├── services/editorApi.ts# Tüm backend API istemcileri ve model failover/retry yönetimi
│   │   ├── types/editor.ts      # TimelineScene, StudioFlowSettings, MotionSpec tip tanımları
│   │   └── utils/               # timelineMath, exportBundle (chapters.ass), mediaUtils, sfxPlanner
│   └── package.json
├── AIStudioBot/                 # Playwright CDP Tarayıcı Otomasyonu (YZ Resim + Google Flow Video)
│   ├── bot.py                   # CLI & etkileşimli ana bot (--timeline, --task, --mode auto)
│   ├── ai_studio_driver.py      # Google AI Studio (1K/2K) sürücüsü
│   ├── gemini_driver.py         # Gemini Web (2K/4K) sürücüsü
│   ├── flow_driver.py           # Google Flow (Omni Flash 1.2 / Veo 3.1 Lite) sürücüsü
│   ├── timeline_adapter.py      # timeline.json v2 okuyucu, mevcut dosya atlama & atomik güncelleyici
│   ├── chrome_baslat.bat        # İsteğe bağlı manuel izole Chrome (port 9222) başlatıcısı
│   └── requirements.txt
├── motion-engine/               # Deterministik 1080p/30fps CFR Motion Graphic Motoru
│   ├── render_motion.py         # Playwright sanal saat -> FFmpeg image2pipe (sıfır geçici kare)
│   └── templates/               # %100 offline HTML/SVG/Canvas şablonları
│       ├── highlighter_doc.html # v2: Kelime kelime kinetik akış + çok satırlı fosforlu kalem
│       ├── route_map.html       # v2: Topografik harita + kamera takibi + kesiksiz HTML duraklar
│       ├── cinematic_scene.html # 5. Şablon: 5 atmosferik tema (Cennet/Tapınak/Kozmos/Çöl/Ağaç)
│       ├── data_chart.html      # Sütun / Çizgi / Büyük Sayaç grafikleri
│       └── timeline_bar.html    # Kronolojik altın eksenli zaman çizelgesi
├── render-engine/
│   └── render_v2.py             # Çok çekirdekli tek-geçişli GPU/CPU 1080p final birleştirici & ses mikseri
├── media-library/               # Bağımsız Kişisel Medya Arşiv Yöneticisi (ayrı README.md içerir)
│   ├── arsiv_yoneticisi.bat     # 2 sekmeli Web Arşiv Yöneticisi (http://127.0.0.1:8765)
│   ├── arsiv_tasnif_baslat.bat  # Etkileşimli terminal tarama & tasnif sihirbazı
│   ├── index_library.py         # 8'li Vision analizi, 2 katmanlı kalite hakemi, güvenli tasnif & --undo
│   ├── review_ui.py             # Yerel galeri, kalite kontrol, klasör seçici ve canlı iş izleyicisi
│   ├── api_keys.txt             # Çoklu Gemini API anahtar havuzu (gitignored)
│   ├── local_library.json       # Belgesel Stüdyosu'na "⭐ Kendi Arşivim" sağlayan indeks (gitignored)
│   └── README.md                # Arşiv yöneticisi detaylı rehberi
├── assets/sfx/                  # Opsiyonel 48kHz stereo telifsiz yerel SFX dosyaları (.wav)
└── projects/<proje_slug>/       # Her belgesel projesinin kendi kendine yeten çalışma klasörü
    ├── input.mp3                # Orijinal anlatıcı sesi (dokunulmaz)
    ├── timeline.json            # Tüm bileşenlerin ortak v2.0 veri kontratı
    ├── subtitles.srt            # İsteğe bağlı seçme veya tam altyazı
    ├── chapters.ass             # 1920×1080 piksel-hassas sol alt bölüm başlıkları
    ├── media/{images,ai_video,stock,motion}/
    └── belgesel_1080p.mp4       # Final 1080p 30fps CFR çıktı
```

### Sistem Mimarisi (Uçtan Uca Veri Akışı)

```mermaid
flowchart LR
    A["🎙️ Anlatıcı Sesi<br/>(input.mp3 / .wav)"] --> B["Web Stüdyosu<br/>(belgeselci · :3000)"]
    B -->|16kHz WAV Parçaları| DG["Deepgram nova-3<br/>Transkript (.srt)"]
    DG --> B
    B -->|Segment-Index Kilidi| GM["Gemini 4 Hydrogen<br/>(api_keys.txt Rotasyon)"]
    GM --> B

    B <-->|Ortak Veri Kontratı| TL[("projects/&lt;slug&gt;/timeline.json v2.0")]

    ML["⭐ Kendi Arşivim<br/>(media-library/local_library.json)"] -->|1. Öncelik| B
    STK["Pixabay / Wikimedia<br/>+ Pexels / Yerel Yükle"] --> B

    TL --> ME["motion-engine<br/>(render_motion.py)<br/>5 Offline Şablon"]
    ME -->|media/motion/*.mp4| TL

    TL --> BOT["AIStudioBot Otopilot<br/>(İzole Chrome CDP :9222)<br/>AI Studio / Gemini / Flow"]
    BOT -->|media/images &amp; ai_video| TL

    TL --> RE["render-engine<br/>(render_v2.py)<br/>GPU NVENC / CPU libx264"]
    RE --> OUT["🎬 belgesel_1080p.mp4<br/>(1080p 30fps CFR + Flow Ortam Sesi)"]
    OUT --> FLM["🎞️ Filmora<br/>(+ Lyria Arka Plan Müziği)"]
```

### Ortak Veri Kontratı: `timeline.json` (Şema `v2.0`)

Tüm bileşenler (`belgeselci`, `motion-engine`, `AIStudioBot`, `render-engine`) tek bir `timeline.json` üzerinden haberleşir:

```json
{
  "schemaVersion": "2.0",
  "audioFile": "input.mp3",
  "totalAudioDuration": 1242.5,
  "zoomSpeedPerSec": 0.0025,
  "dissolveDurationSec": 1.0,
  "resolution": "1920x1080",
  "fps": 30,
  "burnSubtitles": false,
  "subtitleFile": null,
  "burnChapterTitles": true,
  "chapterTitlesFile": "chapters.ass",
  "chapterTitles": [
    { "startSec": 0, "durationSec": 7, "eyebrow": "BÖLÜM 1", "title": "12.000 Yıllık Yolculuk" }
  ],
  "studioFlow": {
    "automationMode": "auto",
    "sceneRatios": { "motion_graphic": 25, "ai_video": 20, "stock_video": 25, "ai_image": 15, "stock_image": 15 },
    "enforceHookDynamicWindow": true,
    "hookDynamicWindowSec": 120,
    "maxStaticImageSec": 18,
    "maxConsecutiveStatic": 1,
    "transitionDurationSec": 1.0,
    "enableSfx": false,
    "sfxVolumeDb": -20,
    "enableAiVideoAudio": true,
    "aiVideoAudioVolumeDb": -22,
    "preferLocalLibrary": true
  },
  "scenes": [
    {
      "id": "scene_01",
      "orderNumber": 1,
      "filename": "media/ai_video/01_gece_atesi.mp4",
      "cleanTitle": "Gece Ateşi ve Dikilitaşlar",
      "startSec": 0.0,
      "endSec": 10.4,
      "durationSec": 10.4,
      "renderDurationSec": 11.4,
      "mediaType": "ai_video",
      "videoClips": [{ "path": "media/ai_video/01_gece_atesi.mp4", "durationSec": 8.0 }],
      "imagePrompt": "Slow cinematic dolly shot of 10th-century BCE limestone T-pillars illuminated by flickering firelight...",
      "status": "ready"
    },
    {
      "id": "scene_02",
      "orderNumber": 2,
      "filename": "media/motion/02_cinematic_scene.mp4",
      "cleanTitle": "Aden Bahçesi Efsanesi",
      "startSec": 10.4,
      "endSec": 21.8,
      "durationSec": 11.4,
      "renderDurationSec": 12.4,
      "mediaType": "motion_graphic",
      "motionSpec": {
        "template": "cinematic_scene",
        "renderedPath": "media/motion/02_cinematic_scene.mp4",
        "data": {
          "theme": "eden_paradise",
          "eraLabel": "M.Ö. 9600 · YUKARI MEZOPOTAMYA",
          "headline": "Fırat ve Dicle Arasındaki Kayıp Bahçe",
          "subtext": "Bereketli nehirler boyunca kurulan ilk ortak hafıza binlerce yıl boyunca mitlerde yaşadı.",
          "keywords": ["Aden Bahçesi", "Fırat", "Bereketli Hilal", "İlk Efsane"]
        }
      },
      "status": "ready"
    }
  ]
}
```

---

## 4. Kullanılan Teknolojiler ve Bağımlılıklar

| Katman | Teknoloji / Paket | Rolü |
| :--- | :--- | :--- |
| **Frontend** | React 19, TypeScript, Vite 8, Tailwind CSS 4, `lucide-react`, `motion`, `jszip` | 3 adımlı kurgu arayüzü, canlı 16:9 önizleme, sürükle-bırak bölüm editörü, animasyon/stok çekmeceleri |
| **Backend** | Node.js, Express 4, `tsx`, `@google/genai`, `dotenv` | REST API sunucusu (`127.0.0.1:3000`), akıllı model/anahtar havuzu, dosya akışı, alt süreç yönetimi |
| **Yapay Zekâ API** | Deepgram `nova-3` / `nova-2`, Gemini `gemini-4-hydrogen` / `gemini-3.1-flash-lite` / `gemini-3.8-flash` | Hassas Türkçe konuşma-metin dönüşümü, sahne/prompt planlama ve toplu arşiv Vision analizi |
| **Stok Medya** | Yerel `local_library.json` (⭐ Kendi Arşivim), Pixabay API, Wikimedia Commons API, Pexels Tarayıcı Kısayolu | Yatay 16:9 HD video/fotoğraf arama, indirme ve yerel yükleme |
| **Tarayıcı Otomasyonu** | Python 3, Playwright (`chromium.connect_over_cdp`), `rich`, `deep-translator` | `AIStudioDriver`, `GeminiDriver`, `GoogleFlowDriver` ile otomatik YZ görsel & video üretimi |
| **Animasyon Motoru** | Playwright Headless Chromium + FFmpeg `image2pipe` (`mjpeg → libx264 yuv420p`) | Deterministik 1080p 30fps CFR animasyon render (diskte sıfır geçici PNG/JPG) |
| **Video & Ses Motoru** | FFmpeg & FFprobe (`h264_nvenc`, `h264_qsv`, `h264_amf`, `h264_videotoolbox`, `libx264`; `aac_mf` / `aac`), `libass`, `perspective`, `xfade`, `amix`, `alimiter`, `volumedetect` | Tek-geçişli paralel 1080p render, 7 alt-piksel kamera hareketi, 2 aşamalı ses miksajı ve sessizlik doğrulaması |

---

## 5. Çekirdek Mühendislik Algoritmaları

### 🔒 1. Uzun Belgesellerde Sıfır-Kayma Zamanlama Kilidi
- Transkript satırları Gemini'ye serbest saniye yerine **`[SEG #0] .. [SEG #N]`** tamsayı indeksleriyle gönderilir; model `startSegIdx` ve `endSegIdx` aralığını döndürür, gerçek saniyeler (`startSec`, `endSec`) doğrudan Deepgram zaman damgalarından hesaplanır — 20–60 dakikalık belgesellerde kümülatif kayma **0.00 sn**'dir.
- **Dev Sahne Klonlama Engeli:** Gemini bir bloğu tek veya aşırı uzun bir sahneyle geçiştirirse (`> max(45, maxSceneSec * 2.5)` sn), sahne aynı promptla klonlanmaz; otomatik olarak ayrı bir alt-blok çağrısıyla gerçek özgün sahnelere bölünür.
- **Sorunlu Aralık Yeniden Planlama (`POST /api/regenerate-scene-range`):** Senkron denetçisinin işaretlediği tekil aralıklar, tüm projeyi bozmadan komşu sınırlar kilitli kalarak yerinde yeniden planlanır.

### ⚡ 2. 0-AI Geleneksel (Deterministik & Ücretsiz) Modüller
- **Bölüm Başlığı Yakalayıcı (`extractChapterTitlesOffline`):**
  - **2 Aşamalı Öncelik:** Kural 1 (`gapBefore >= 1.30 sn` kesin bölüm sessizliği) her zaman Kural 2'den (Çift Sessizlik Sandviçi) önceliklidir; 20 sn koruma penceresinde gerçek başlığı asla yutmaz.
  - **Outro Koruması & Sahte Başlık Filtresi:** Son %8 kapanış bölgesi ve uzun anlatı cümleleri filtrelenir; opsiyonel **`script_tts_cleaned.txt`** yüklendiğinde birebir bölüm başlığı satırları SRT'ye kesin hizalanır.
  - **Bölüm 1 (`00:00`) Koruması:** `generateChaptersAss()` içinde `startSec === 0` (`< 0.5 sn`) için libass frame-0 kırpılmasını önleyen `0:00:00.50 -> 0:00:07.50` çıktısı daima ilk sırada üretilir; `buildTimelineJson()` bölüm başlıklarını kronolojik sıralar.
- **0-AI Senkron Denetçisi (`POST /api/audit-sync`):** Türkçe ek/kök normalize eden yerel eşleştirme ile sahne başlığı–transkript tutarlılığını, zaman sürekliliğini ve tekrarlı klon sahneleri sıfır API maliyetiyle denetler.
- **0-AI Seçme Altyazı Ayıklayıcı:** Tırnak içi doğrudan konuşmaları, Kur'an/Tevrat/İncil ayetlerini ve tarihsel alıntıları kural tabanlı yakalar.
- **Ripple Time Shift (`±sn`) & Sahne Bozmadan Ses Değiştirme:** Seçilen andan sonraki tüm sahneleri, transkripti, altyazıları, bölüm başlıklarını ve SFX olaylarını milisaniye hassasiyetinde ileri/geri kaydırır (tek tık Geri Al destekli) veya mevcut sahnelere dokunmadan ses dosyasını günceller.

### 🎥 3. AI Video Loop Yasağı & Google Flow Doğal Ortam Sesi Miksajı
- **11 Saniye Üst Sınırı & Loop Yasağı:** Google Flow videoları ~8 sn sürdüğü için `ai_video` sahneleri planlayıcıda en fazla **11 sn** olarak üretilir. `render_v2.py` içinde `ai_video` klipleri (açıkça `videoFitMode: "loop"` istenmedikçe) **asla başa sarılmaz**:
  1. Klip sahne+dissolve süresinden uzunsa → **`trim`**
  2. Oran `<= 1.40` ise → **`slow_mo`** (akıcı sinematik yavaşlatma)
  3. Oran `> 1.40` ise → **`slow_mo_hold_zoom`** (en fazla `1.35x` yavaşlatma + son kareyi `tpad=stop_mode=clone` ile sabitleyip alt-piksel `perspective` zoom ile akıcı uzatma)
- **Doğal Ortam Sesi Miksajı (`enableAiVideoAudio`, varsayılan `-22 dB`):**
  - `render_v2.py` her `ai_video` klibini `ffprobe` ile tarar; ses akışı bulunan kliplerin yalnızca hareketli kısmı boyunca (`hold_zoom` donuk kuyruğu hariç) `atrim` + video hızıyla eşleşen `atempo` + `0.45s` `afade=t=in` + `0.55s` `afade=t=out` + `volume=-22dB` + `adelay` ile `[ambient_bus]` oluşturur.
  - **2 Aşamalı `-filter_complex_script` + `volumedetect`:** Orijinal anlatıcı sesi (`volume=1.0`, `-16 LUFS` dokunulmadan) `[ambient_bus]` ve (açıksa) `[sfx_bus]` ile `amix=normalize=0,alimiter=limit=0.95` üzerinden birleştirilir (Windows'ta donanım hızlandırmalı `aac_mf` ile ~10–35× gerçek zamanlı); çıkışta `volumedetect` ile anlatıcı sesinin kaybolmadığı otomatik doğrulanır. Sesli AI klip yoksa ve SFX kapalıysa kayıpsız **`-c:a copy`** korunur.

### ✨ 4. Deterministik Sanal Saat (`window.setTime`) Motion Graphic Motoru
- `motion-engine/render_motion.py`, her karede `window.setTime(frame / 30.0, duration)` çağırarak gerçek zamanlı ekran kaydı yerine **%100 deterministik kareler** üretir ve doğrudan bellekte FFmpeg `image2pipe`'a akıtır.
- **5 Yerleşik %100 Offline Şablon** (+ Gemini 4 Neon `custom_html` desteği):
  1. **`highlighter_doc` (v2):** Sabit şablon damgaları yok; yalnızca `sourceLabel`, ilk `%55` sürede kelime kelime kinetik akış, satır sonu kırılmalarında bile kesintisiz çalışan çok satırlı fosforlu kalem ve altın toz zerrecikleri.
  2. **`route_map` (v2):** Çok katmanlı topografik yükselti eğrileri, nehir/vadi damarları, enlem-boylam ızgarası, pusula gülü, rota uç noktasını takip eden kamera ve HTML tabanlı asla kesilmeyen durak etiketleri.
  3. **`cinematic_scene` (Yeni 5. Şablon):** Soyut/manevi sahneler için 5 görsel tema (`eden_paradise`, `sacred_temple`, `cosmos_stars`, `ancient_desert`, `evolution_tree`), kelime kelime sinematik başlık, tam cümle alt metin ve sırayla açılan kavram rozetleri.
  4. **`data_chart`:** Sütun (`bar`), çizgi (`line`) ve büyük sayaç (`counter`) veri animasyonları.
  5. **`timeline_bar`:** Parlayan altın eksen üzerinde kronolojik çağ/olay akışı.
- **Özel HTML Kontratı (`custom_html`):** `1920×1080` sabit boyutlu, harici CDN içermeyen ve `window.setTime(t, duration)` fonksiyonunu dışa açan herhangi bir tek-dosya HTML doğrudan 30fps CFR MP4'e render edilir.
- **Kesiksiz Metin & Akıllı Şablon Koruması:** `truncateAtCleanBoundary(text, maxChars)` hiçbir metni kelime ortasından kesmez; 2+ gerçek yer adı olmayan sahte `route_map` veya verisiz sahte `data_chart` yerine otomatik `cinematic_scene` / `highlighter_doc` seçilir.

### 🤖 5. Tek-Tık AIStudioBot Otopilot & Google Flow Güvenilirlik Katmanı
- **Otomatik İzole Chrome CDP Aç-Kapa:** `127.0.0.1:9222` açıksa mevcut oturuma bağlanır; değilse `%USERPROFILE%\ChromeAIBotProfile` izole profiliyle Chrome'u arka planda başlatır, iş bitince yalnızca kendi açtığı bot Chrome sürecini kapatır (kullanıcının tarayıcısına dokunmaz).
- **Flow 1-Sahne Kayma Koruması & Otomatik Scroll:** Oturum boyunca görülen tüm `<video>` URL'leri (`_gorulen_tum_video_urlleri`) izlenir; ilk 12 sn'de düşen gecikmiş/x2 videolar yutulur. `16 sn`'den sonra her 12 sn'de bir galeri otomatik yukarı kaydırılır ve ekran dışındaki lazy-load `<video>` öğeleri `scrollIntoView` ile tetiklenir.
- **CORS'suz MP4 İndirme:** Playwright `context.request.get(video_url)` (APIRequestContext) ile GCS/Flow MP4 baytları tarayıcı CORS kısıtına takılmadan doğrudan diske yazılır; diskte zaten mevcut olan sahneler otomatik atlanır.

---

## 6. Tam REST API & CLI Referansı

### 🌐 Web Stüdyosu REST API (`belgeselci/server.ts` — Varsayılan `http://127.0.0.1:3000`)

| Metod | Uç Nokta | Açıklama |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Sunucu durumu, Deepgram/Gemini anahtar havuzu hazırlığı ve aktif model bilgisi |
| `POST` | `/api/transcribe-chunk` | 16kHz mono WAV ses parçasını Deepgram (`nova-3` / `nova-2`) ile zaman damgalı metne çevirir |
| `POST` | `/api/align-images` | Manuel numaralı görselleri transkriptle anlamsal olarak eşleştirir |
| `POST` | `/api/generate-scene-plan` | Segment-Index kilitli hibrit 5-tip sahne planı, görsel/video promptları ve `motionSpec` üretir |
| `POST` | `/api/regenerate-scene-range` | Seçilen sorunlu sahne aralığını tüm projeyi bozmadan sıfır kaymayla yeniden planlar |
| `POST` | `/api/extract-dialogue-subtitles` | Seçme diyalog, ayet ve alıntı altyazılarını çıkarır (0-AI / AI modları) |
| `POST` | `/api/extract-chapter-titles` | Çift Sessizlik Sandviçi + `script_tts_cleaned.txt` eşleme ile bölüm başlıklarını çıkarır |
| `POST` | `/api/audit-sync` | 0-AI (veya opsiyonel AI) senkron, zaman sürekliliği ve klon sahne denetimi yapar |
| `POST` | `/api/projects/init` | `projects/<slug>/` proje klasör hiyerarşisini güvenli şekilde oluşturur |
| `POST` | `/api/projects/:slug/save-timeline` | `timeline.json`, `subtitles.srt` ve `chapters.ass` dosyalarını proje klasörüne kaydeder |
| `GET` | `/api/projects/:slug/load-timeline` | Diskteki `timeline.json` ve `media/` dosyalarını tarayıp stüdyoyla senkronize eder |
| `GET` | `/api/projects/:slug/media/*` | Proje klasöründeki resim/video/animasyon dosyalarını `Range` (206) destekli sunar |
| `POST` | `/api/projects/:slug/save-audio` | Orijinal anlatıcı ses dosyasını (`express.raw`, max 500 MB) proje klasörüne kaydeder |
| `POST` | `/api/projects/:slug/upload-scene-media` | Kullanıcının bilgisayarından seçtiği video/resmi (`express.raw`, max 150 MB) sahneye yükler |
| `GET` | `/api/local-library/status` | `media-library/local_library.json` (⭐ Kendi Arşivim) toplam video/resim sayısını döner |
| `GET` | `/api/local-library/file/:id` | Kendi Arşivim indeksindeki medyayı güvenli şekilde akıtır |
| `POST` | `/api/stock/search` | ⭐ Kendi Arşivim (akıllı eşik) + Pixabay + Wikimedia Commons üzerinden yatay HD arama yapar |
| `POST` | `/api/stock/download` | Seçilen stok veya arşiv medyasını proje klasörüne indirir/kopyalar |
| `POST` | `/api/stock/auto-fill-project` | Tüm `stock_video` ve `stock_image` sahnelerini tek tıkla otomatik doldurur |
| `POST` | `/api/projects/:slug/save-custom-motion-html` | Özel `window.setTime` HTML animasyon kodunu proje klasörüne kaydeder |
| `POST` | `/api/projects/:slug/render-motion` | `motion-engine/render_motion.py` ile tekil veya toplu 1080p animasyon render eder |
| `GET` | `/api/sfx/list` | `assets/sfx/` içindeki yerel 48kHz stereo SFX dosyalarını listeler |
| `GET` | `/api/sfx/file/:name` | Tarayıcı önizlemesi için yerel SFX `.wav` dosyasını döner |
| `GET` | `/api/render-script` | Kurgu paketi ZIP'i için güncel `render-engine/render_v2.py` betiğini döner |
| `POST` | `/api/projects/:slug/render-final` | `render-engine/render_v2.py` final 1080p render işini arka planda başlatır |
| `GET` | `/api/projects/:slug/render-status` | Canlı render yüzdesi, ETA, terminal logları ve çıktı dosyası bilgisini döner |
| `POST` | `/api/projects/:slug/open-output-folder` | Proje çıktı klasörünü işletim sistemi dosya gezgininde açar |
| `POST` | `/api/projects/:slug/run-aistudiobot` | İzole Chrome CDP + `AIStudioBot/bot.py` tek-tık otopilotunu başlatır |
| `GET` | `/api/projects/:slug/aistudiobot-status` | Çalışan otopilot durumunu, üretilen sayaçları ve son 60 log satırını döner |
| `POST` | `/api/projects/:slug/stop-aistudiobot` | Çalışan `AIStudioBot` sürecini (ve açtıysa bot Chrome'u) güvenle durdurur |

---

### 💻 Python Motorları CLI Parametreleri

#### 1. `AIStudioBot/bot.py` (YZ Resim & Google Flow Video Botu)
```bash
cd AIStudioBot
python bot.py --timeline "../projects/<slug>/timeline.json" --task all --image-platform aistudio --video-model omni --mode auto
```
- `--timeline <yol>`: Proje `timeline.json` yolu (verilmezse etkileşimli menü açılır).
- `--task {images,videos,all}`: Yalnızca YZ resim, yalnızca Flow video veya her ikisi (varsayılan: `all`).
- `--image-platform {aistudio,gemini}`: YZ görsel platformu — `aistudio` (1K/2K) veya `gemini` (2K/4K).
- `--video-model {omni,veo}`: Google Flow video modeli — `omni` (Omni Flash 1.2) veya `veo` (Veo 3.1 Lite).
- `--mode {auto,manual}`: Tam otomatik (`auto`) veya sahne başı onaylı (`manual`).

#### 2. `motion-engine/render_motion.py` (1080p/30fps Motion Graphic Motoru)
```bash
# Proje toplu modu (mevcut geçerli MP4'leri otomatik atlar, her sahneyi anında timeline.json'a kaydeder)
python motion-engine/render_motion.py --timeline projects/<slug>/timeline.json [--scene-id <id>] [--force]

# Tekil şablon veya özel HTML modu
python motion-engine/render_motion.py --template cinematic_scene --data data.json --duration 6.0 --out out.mp4
python motion-engine/render_motion.py --custom-html ozel.html --duration 6.0 --out out.mp4
```
- `--template`: `highlighter_doc`, `data_chart`, `timeline_bar`, `route_map`, `cinematic_scene`.
- `--custom-html`, `--data`, `--data-json`, `--duration`, `--out`, `--timeline`, `--scene-id`, `--force`.

#### 3. `render-engine/render_v2.py` (Final 1080p/30fps Belgesel Birleştirici)
```bash
python render-engine/render_v2.py --timeline projects/<slug>/timeline.json [--workers 4] [--cpu] [--no-ai-audio] [--no-sfx] [--no-audio]
```
- `--timeline <yol>`: `timeline.json` dosya yolu.
- `--output <yol>`: Özel çıktı video yolu (varsayılan: proje klasöründe `belgesel_1080p.mp4` veya `.mov`).
- `--cpu`: GPU (`h264_nvenc` / `qsv` / `amf` / `videotoolbox`) yerine CPU `libx264 CRF 18` zorlar.
- `--workers <N>`: Paralel FFmpeg sahne işçisi sayısı.
- `--no-ai-audio`: Google Flow AI video doğal ortam sesi miksajını kapatır.
- `--no-sfx`: Sentetik SFX katmanını kapatır.
- `--no-audio`: Anlatıcı sesi olmadan yalnızca görüntü üretir.
- `--eta-interval <dk>`: Kalan süre özet hatırlatma aralığı (varsayılan: `5.0` dk).

---

## 7. Kurulum, Ortam Değişkenleri / `api_keys.txt` ve Sorun Giderme

### Gereksinimler & İlk Kurulum
1. **Node.js 20+**, **Python 3.10+**, **FFmpeg & FFprobe** (PATH'te erişilebilir: `winget install Gyan.FFmpeg`) ve **Google Chrome**.
2. Bağımlılıkları kurun:
   ```bash
   cd belgeselci && npm install
   cd ../AIStudioBot && pip install -r requirements.txt
   playwright install chromium
   ```
3. **Ortam Değişkenleri (`belgeselci/.env`):**
   ```env
   PORT=3000
   DEEPGRAM_API_KEY=dg_...
   GEMINI_API_KEY=AIza...
   PIXABAY_API_KEY=...
   PEXELS_API_KEY=...
   ```
4. **Çoklu Gemini Anahtar Havuzu (`media-library/api_keys.txt`):**
   - Hem `belgeselci/server.ts` hem de `media-library/index_library.py` tarafından ortak okunur!
   - Her satıra bir anahtar yazın; `#` ile başlayan satırlar inaktif bırakılır:
     ```text
     # Aktif ücretsiz Gemini API anahtarları (Round-Robin rotasyon + 60 sn 429 soğuma)
     AIzaSy...anahtar1
     AIzaSy...anahtar2
     # AIzaSy...gecici_kapali_anahtar
     ```

### 🛠️ Sorun Giderme (Troubleshooting)

| Sorun | Olası Neden | Çözüm |
| :--- | :--- | :--- |
| **Otopilot "Bot Chrome 9222 portunu açmadı" diyor** | `ChromeAIBotProfile` profilini kullanan eski bir Chrome penceresi 9222 olmadan açıktır. | O pencereyi kapatıp tekrar deneyin veya manuel `AIStudioBot/chrome_baslat.bat` ile açın. |
| **Google Flow oturum açma ekranında kalıyor** | İzole bot profilinde henüz Google oturumu açılmamıştır. | Bot Chrome ilk açıldığında Google hesabınıza bir kez giriş yapın; sonraki tüm koşularda oturum hatırlanır. |
| **Gemini `429 Too Many Requests` / kota uyarısı** | Tek ücretsiz anahtarın dakika/gün limiti dolmuştur. | `media-library/api_keys.txt` dosyasına 2–6 ücretsiz Gemini anahtarı ekleyin; sistem otomatik döner ve `gemini-3.1-flash-lite` ↔ `gemini-4-hydrogen` yedeklemesi yapar. |
| **Animasyon render sırasında Chromium hatası** | Playwright tarayıcı kurulumu eksiktir. | `playwright install chromium` komutunu çalıştırın (veya sistem Chrome'u kurulu olsun). |
| **Final videoda ses seviyesi düşük veya ses dosyası bulunamadı** | `projects/<slug>/` klasöründe `input.mp3` yoktur veya eski dosya adı uyuşmamaktadır. | Adım 3'te **Ses Dosyasını Tekrar Seç** ile sesi bağlayın; `render_v2.py` çıkışta `volumedetect` ile anlatıcı sesini otomatik doğrular. |
| **Kişisel arşivimde alakasız stok videolar çıkıyor** | `local_library.json` henüz taranmamış veya düşük kaliteli dosyalar karantinaya alınmamıştır. | [media-library/README.md](media-library/README.md) rehberine göre `arsiv_yoneticisi.bat` ile kalite denetimi yapıp istenmeyenleri `_ELENENLER` karantinasına taşıyın. |

---

> 📚 **Kişisel Medya Arşiv Yöneticisi için:** Ayrıntılı kurulum, 8'li Vision analizi, 2 katmanlı kalite hakemi ve güvenli tasnif rehberi için **[media-library/README.md](media-library/README.md)** dosyasına bakın.
