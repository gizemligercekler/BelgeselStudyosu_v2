# Belgesel Stüdyosu v2.0 — Hibrit 1080p Belgesel Kurgu & Render Stüdyosu

> **Girdi:** Kendi kaydettiğiniz veya TTS ile ürettiğiniz anlatım sesi (`input.mp3` / `.wav` / `.m4a`)  
> **Çıktı:** Wondershare Filmora'ya (veya herhangi bir NLE'ye) sürükleyip **yalnızca fon müziği eklemeye hazır**, 1920×1080 @ 30fps CFR, akıcı geçişli, altyazılı, bölüm başlıklı ve SFX'li final belgesel videosu (`belgesel_1080p.mp4` / `.mov`).

---

## 1. Genel Bakış ve v2.0 Neden Var?

Uzun soluklu (15–60 dakikalık) YouTube tarih, bilim veya kültür belgeselleri üretirken yalnızca sabit yapay zekâ görselleriyle ilerlemek, özellikle **ilk 2 dakikalık kanca (hook) bölümünde** izleyici tutma oranını (retention) düşürür. Öte yandan stok video aramak, infografik/harita animasyonu çizmek, AI video klipleri toplamak, 100+ sahnenin zamanlamasını sesle milisaniye hassasiyetinde eşlemek ve her şeyi tek tek kurgu programına dizmek günler sürer.

**Belgesel Stüdyosu v2.0**, bu sürecin tamamını yerel bilgisayarınızda çalışan tek bir modüler stüdyoda birleştirir ve belgeseli **5 dengeli görsel tipine** harmanlar:

| # | Görsel Tipi (`mediaType`) | Arayüz Adı | Nasıl Üretilir / Nereden Gelir? | Varsayılan Pay |
|---|---|---|---|---|
| 1 | `motion_graphic` | **Animasyon** | Deterministik 1080p 30fps HTML/Playwright/FFmpeg motoru (4 yerleşik şablon + Gemini 4 Neon özel HTML) | `%25` |
| 2 | `ai_video` | **YZ Video** | `AIStudioBot` üzerinden Google Flow (**Omni Flash 1.2** veya **Veo 3.1 Lite**, 16:9) | `%20` |
| 3 | `stock_video` | **Doğal Video** | **1. Öncelik: ⭐ Kendi Arşivim** (`media-library`), yoksa Pexels / Pixabay 1080p yatay klipler | `%25` |
| 4 | `ai_image` | **YZ Resim** | `AIStudioBot` üzerinden Google AI Studio (Nano Banana 2.1) veya Gemini Web (Neon Medium) + 7 alt-piksel kamera hareketi | `%15` |
| 5 | `stock_image` | **Doğal Resim** | **1. Öncelik: ⭐ Kendi Arşivim**, yoksa Wikimedia Commons / Pexels / Pixabay yatay arşiv fotoğrafları + 7 kamera hareketi | `%15` |

> **Önemli Güvence:** Orijinal anlatım sesiniz (`input.mp3` / `.wav`) **asla yeniden kodlanarak bozulmaz**. SFX kapalıysa `-c:a copy` ile bit-birebir korunur; SFX açıksa anlatıcının `-16 LUFS` seviyesi korunarak `48kHz Stereo 320k AAC` olarak mikslenir.

---

## 2. Sıfırdan İlk Belgesel — Adım Adım Kullanım Rehberi

Teknik bilgiye gerek kalmadan ilk belgeselinizi 7 adımda üretebilirsiniz:

### Başlatma (Çift Tık)
Kök klasördeki **`studyoyu_baslat.bat`** dosyasına çift tıklayın. Sunucu otomatik açılır ve 3 saniye sonra varsayılan tarayıcınızda **`http://localhost:3000`** ekranı gelir.

### Başlamadan Önce: Ayarlar Penceresi (Sağ Üst Dişli İkonu)
- **API & Modeller sekmesi:**
  - **Deepgram API Key** (ses → zaman damgalı Türkçe transkript; `nova-3` önerilir)
  - **Gemini API Key** (hibrit sahne planlama, sıfır-kayma eşleştirme, bölüm başlığı & seçme altyazı)
  - **Pexels API Key** & **Pixabay API Key** (ücretsiz yatay 1080p doğal video/resim; Wikimedia Commons anahtar gerektirmez)
- **Akış & Medya Ayarları (v2) sekmesi:**
  - **Çalışma Modu:** *Tam Otomatik* veya *Adım Adım Onaylı*
  - **5 Görsel Tipi Yüzde Dağılımı:** Kaydırıcılarla ayarlayın, *"%100'e Dengele"* ile kilitleyin.
  - **Editoryal Kurallar:** *İlk 2 Dakika Hareketli Giriş Kuralı* (`120 sn`), *Tek Resim Maks. Süre* (`18 sn`), *Ardışık Statik Sınırı* (`1 adet`), *Dissolve Süresi* (`1.0 sn`).
  - **SFX Katmanı:** Varsayılan `-20 dB` ses seviyesi ve açık/kapalı anahtarı.
  - **⭐ Kişisel Medya Kütüphanesi (Kendi Arşivim):** `media-library/local_library.json` hazırsa kaç video/resmin kullanıma hazır olduğunu gösterir ve **"Otomatik doldurmada önce kendi arşivimi kullan"** seçeneğini sunar.

### 7 Adımda Uçtan Uca Belgesel Akışı

1. **MP3 / WAV Yükle & Transkript Çıkar:**  
   Üst menüden **Ön Hazırlık Stüdyosu** sekmesine geçin, anlatım ses dosyanızı seçin ve **Deepgram (`nova-3`)** ile zaman damgalı Türkçe transkripti (`.srt`) çıkarın. *(İsteğe bağlı: Aynı ekrandan Seçme Diyalog/Ayet Altyazısı ve Sol Alt Bölüm Başlıklarını da tek tıkla üretebilirsiniz.)*
2. **Hibrit Sahne Planı v2 Üret:**  
   *"2. Sahne Planı & Promptlar"* sekmesinde **Gemini 4 Hydrogen** ile hibrit planı oluşturun. Sistem 5 sahne tipini, 7 kamera hareketini, İngilizce stok arama sorgularını ve 4 animasyon şablonunun JSON verilerini **sıfır zaman kaymasıyla** hazırlar. İstediğiniz sahnenin tipini rozet yanındaki açılır menüden değiştirebilirsiniz. Ardından **"Hibrit Planı Zaman Çizelgesine Aktar"** butonuna basın (proje klasörü `projects/<proje_adi>/` otomatik oluşturulur).
3. **Doğal Video & Doğal Resimleri Tek Tıkla Doldur (`⭐ Kendi Arşivim` Öncelikli):**  
   Adım 2 (**Zaman Çizelgesi**) üst çubuğundaki **"Tüm Doğal Video & Resimleri Otomatik Bul ve İndir"** butonuna basın. Önce kendi yerel arşivinizdeki eşleşen yatay klipler kopyalanır, eksikler Pexels / Pixabay / Wikimedia'dan indirilir. İstediğiniz sahnede **"Değiştir / Seç"** çekmecesini açıp alternatifleri üzerine gelerek izleyebilir veya uzun sahnelere **"+Klip"** ile 2. alt-klip ekleyebilirsiniz.
4. **Animasyonları Render Et & SFX Katmanını Yerleştir:**  
   - Üst çubuktan **"Tüm Animasyonları Render Et"** butonuna basın; `motion-engine` her `motion_graphic` sahnesini 1080p 30fps MP4'e çevirip anında 16:9 canlı oynatıcıya bağlar. Herhangi bir animasyon sahnesinde **"Animasyonu Düzenle"** ile verileri değiştirebilir veya Gemini 4 Neon'dan kopyaladığınız özel HTML'yi yapıştırıp anında yeniden render edebilirsiniz.
   - **"SFX'leri Otomatik Yerleştir"** butonu bölüm başlıklarına, animasyon girişlerine ve büyük geçişlere telifsiz 48kHz ses efektlerini ekler.
5. **YZ Resim & YZ Video Üretimi (`AIStudioBot`) + Senkronizasyon:**  
   - Önce üst çubuktan **"timeline.json'ı Proje Klasörüne Kaydet"** butonuna basın.
   - Eksik YZ sahnesi varsa ekranda hazır kopyalanabilir komut belirir. `AIStudioBot\chrome_baslat.bat` ile oturumlu Chrome'u açıp `AIStudioBot/` klasöründe komutu çalıştırın (veya `python bot.py` ile etkileşimli menüden `[2] Proje timeline.json (v2)` seçin):
     ```bash
     python bot.py --timeline "../projects/<proje_adi>/timeline.json" --task all --mode auto
     ```
   - Bot bittiğinde Web Stüdyo'da **"AIStudioBot Medyalarını Senkronize Et"** butonuna basın; üretilen tüm YZ resimler ve Google Flow videoları anında sahnelere bağlanır ve 16:9 önizlemede oynar!
6. **Canlı 16:9 Önizleme & Adım 3'e Geçiş:**  
   Zaman çizelgesinde belgeselinizi tam ekran izleyip sahne sürelerini, kamera hareketlerini, altyazı/bölüm başlığı stillerini ve SFX dB seviyelerini son kez kontrol edin, ardından **Adım 3 (Dışa Aktarım)** ekranına geçin.
7. **Tek-Tık Final 1080p Render → Filmora:**  
   Adım 3'ün en üstündeki **"Yerel 1080p Final Belgesel Render (Tek Tık)"** kartında GPU/CPU ve SFX tercihini seçip **"Final Belgeseli Şimdi Render Et"** butonuna basın. Canlı terminal logunu ve kalan süreyi (ETA) izleyin; bitince **"Çıktı Klasörünü Aç (Filmora'ya Sürükle)"** ile `belgesel_1080p.mp4` (veya kayıpsız WAV için `.mov`) dosyasını doğrudan Filmora'ya atıp yalnızca fon müziğinizi ekleyin! *(İsterseniz alttaki klasik `kurgu_paketi.zip` indirme seçeneği de her zaman hazırdır.)*

---

## 3. Proje Klasör Yapısı ve Sistem Mimarisi

### Klasör Yapısı
```text
BelgeselStudyosu_v2/
├── studyoyu_baslat.bat          # Web Stüdyo çift-tık başlatıcısı (http://localhost:3000)
├── README.md                    # Bu ana dokümantasyon
├── belgeselci/                  # React 19 + TypeScript + Express Web Stüdyosu
│   ├── server.ts                # Tüm /api/* uç noktaları, stok/yerel arşiv, motion & final render köprüsü
│   ├── src/                     # Ön Hazırlık, Zaman Çizelgesi, 16:9 Önizleme, Motion/Stok çekmeceleri, Adım 3
│   └── .env.example             # API anahtarı şablonu (.env olarak kopyalanır)
├── AIStudioBot/                 # Playwright CDP YZ Görsel & Video Üretim Botu v2
│   ├── bot.py                   # Klasik prompts.txt + v2 timeline.json (--timeline/--task/--mode)
│   ├── timeline_adapter.py      # Atomik timeline.json v2 okuyucu/yazıcı ve resume kontrolü
│   ├── ai_studio_driver.py      # Google AI Studio (Nano Banana 2.1, 1K/2K)
│   ├── gemini_driver.py         # Gemini Web (Neon Medium, 2K/4K)
│   ├── flow_driver.py           # Google Flow (Omni Flash 1.2 / Veo 3.1 Lite, 16:9 MP4)
│   └── chrome_baslat.bat        # Uzaktan hata ayıklamalı (9222) Chrome başlatıcı
├── motion-engine/               # Deterministik 1080p 30fps Motion Graphic Motoru
│   ├── render_motion.py         # Sanal saat window.setTime(t, d) + FFmpeg image2pipe
│   └── templates/               # highlighter_doc.html, data_chart.html, timeline_bar.html, route_map.html
├── render-engine/               # Tek-Geçişli Hibrit 1080p 30fps Final Render Motoru
│   └── render_v2.py             # GPU/CPU paralel worker havuzu, 7 hareket, videoClips, ASS, SFX miks
├── media-library/               # Bağımsız Kişisel Medya Tasnif & Manuel Kontrol Uygulaması
│   ├── index_library.py         # SHA-256 duplicate, FFprobe, 512px/3x1 Gemini Vision, copy/move/--undo
│   ├── review_ui.py             # Standart http.server yerel görsel/video kontrol paneli (:8765)
│   ├── arsiv_tasnif_baslat.bat  # Tasnif etkileşimli menü başlatıcı
│   ├── arsiv_kontrol_paneli.bat # Kontrol paneli çift-tık başlatıcı
│   └── README.md                # Bağımsız arşiv uygulaması rehberi
├── assets/
│   └── sfx/                     # 5 telifsiz 48kHz stereo WAV (chapter_whoosh, chart_tick, map_chime, marker_highlight, scene_swell)
└── projects/                    # Her belgesel için izole çalışma klasörü
    └── <proje_slug>/
        ├── input.mp3            # Orijinal anlatım sesi (dokunulmadan korunur)
        ├── timeline.json        # Tek gerçeklik kaynağı (Single Source of Truth — v2.0)
        ├── subtitles.srt        # (Opsiyonel) Altyazı
        ├── chapters.ass         # (Opsiyonel) Sol alt bölüm başlıkları
        ├── media/
        │   ├── stock/           # Kendi Arşivim / Pexels / Pixabay videoları
        │   ├── images/          # YZ Resimler + Kendi Arşivim / Wikimedia / Stok fotoğraflar
        │   ├── ai_video/        # Google Flow 16:9 YZ video klipleri
        │   └── motion/          # Deterministik 1080p animasyon MP4'leri + özel HTML'ler
        └── belgesel_1080p.mp4   # (veya .mov) Filmora'ya hazır final çıktı
```

### Sistem Mimarisi ve Veri Akışı

```mermaid
flowchart LR
    Audio["Anlatim Sesi (input.mp3 / .wav)"] --> WebUI["belgeselci Web Studyo (React 19 + Express :3000)"]
    WebUI -->|Deepgram nova-3| Transcript["Zaman Damgali Transkript (Segment-Index)"]
    Transcript -->|Gemini 4 Hydrogen| Plan["Hibrit Sahne Plani v2 (timeline.json)"]

    LocalLib["media-library (local_library.json / Kendi Arsivim)"] -->|1. Oncelik Kopya| ProjectDir["projects/<slug>/"]
    RemoteStock["Pexels / Pixabay / Wikimedia"] -->|2. Oncelik Indirme| ProjectDir

    Plan --> ProjectDir
    ProjectDir <-->|"timeline.json + media/motion"| Motion["motion-engine (Playwright + FFmpeg pipe)"]
    ProjectDir <-->|"timeline.json + media/images & ai_video"| Bot["AIStudioBot (AI Studio / Gemini / Google Flow)"]
    Sfx["assets/sfx (48kHz WAV)"] --> Render["render-engine/render_v2.py (FFmpeg GPU/CPU)"]
    ProjectDir --> Render
    Render --> FinalOut["belgesel_1080p.mp4 / .mov (Filmora Hazir)"]
```

---

## 4. Kullanılan Teknolojiler ve Bağımlılıklar

| Katman | Teknoloji / Paket | Görevi |
|---|---|---|
| **Web Frontend** | React `19.0.1`, TypeScript `7.0.2`, Vite `8.3.0`, Tailwind CSS `4.3.3`, `lucide-react`, `motion`, `jszip` | Ön Hazırlık Stüdyosu, canlı 16:9 hibrit önizleme, zaman çizelgesi, motion & stok çekmeceleri, tek-tık render takibi |
| **Web Backend** | Node.js + `tsx` `4.21`, Express `4.21.2`, `@google/genai` `3.6.1`, `dotenv` | Deepgram proxy, Gemini planlama/hizalama, proje klasörü & Range medya servisi, yerel arşiv köprüsü, Python motor tetikleme |
| **YZ & Medya API'leri** | Deepgram (`nova-3` / `nova-2`), Gemini (`gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-3.1-flash-lite`), Pexels, Pixabay, Wikimedia Commons | Transkript, sıfır-kayma planlama, diyalog altyazısı, bölüm başlıkları, yatay HD doğal stok arama |
| **Tarayıcı Otomasyonu** | Python 3.10+, Playwright (`>=1.45.0`, CDP `127.0.0.1:9222`), `rich`, `deep-translator` | `AIStudioBot` (Nano Banana 2.1, Gemini Neon Medium, Google Flow Omni Flash 1.2 / Veo 3.1 Lite) ve `motion-engine` |
| **Video & Ses Motoru** | FFmpeg & FFprobe (NVENC / VideoToolbox / QSV / AMF / `libx264`), `perspective`, `xfade`, `libass`, `image2pipe`, `amix`, `alimiter` | Tek-geçişli 1920×1080 @ 30fps CFR paralel render, 7 alt-piksel kamera hareketi, video süre uyarlama ve `-16 LUFS` korumalı SFX miks |

---

## 5. Teknik Derinlik ve Çekirdek Algoritmalar

### 5.1. Ortak Veri Kontratı: `timeline.json` (v2.0)
Tüm modüller (`belgeselci`, `AIStudioBot`, `motion-engine`, `render-engine`) aynı `projects/<slug>/timeline.json` dosyası üzerinden haberleşir. Hem v1 (salt resim) hem v2 (hibrit) şemaları tam uyumludur:

```json
{
  "schemaVersion": "2.0",
  "audioFile": "input.mp3",
  "totalAudioDuration": 1842.5,
  "zoomSpeedPerSec": 0.0025,
  "dissolveDurationSec": 1.0,
  "resolution": "1920x1080",
  "fps": 30,
  "burnSubtitles": true,
  "subtitleFile": "subtitles.srt",
  "burnChapterTitles": true,
  "chapterTitlesFile": "chapters.ass",
  "studioFlow": {
    "automationMode": "auto",
    "sceneRatios": { "motion_graphic": 25, "ai_video": 20, "stock_video": 25, "ai_image": 15, "stock_image": 15 },
    "enforceHookDynamicWindow": true,
    "hookDynamicWindowSec": 120,
    "maxStaticImageSec": 18,
    "maxConsecutiveStatic": 1,
    "transitionDurationSec": 1.0,
    "enableSfx": true,
    "sfxVolumeDb": -20,
    "preferLocalLibrary": true
  },
  "sfxTrack": [
    { "id": "sfx_1", "atSec": 0.0, "file": "chapter_whoosh.wav", "volumeDb": -20, "label": "Bölüm 1" }
  ],
  "scenes": [
    {
      "id": "scene_1",
      "orderNumber": 1,
      "filename": "media/motion/01_motion_route_map.mp4",
      "cleanTitle": "İpek Yolu Rotası",
      "startSec": 0.0,
      "endSec": 14.2,
      "durationSec": 14.2,
      "renderDurationSec": 15.2,
      "mediaType": "motion_graphic",
      "motionSpec": {
        "template": "route_map",
        "renderedPath": "media/motion/01_motion_route_map.mp4",
        "data": { "title": "İpek Yolu", "stops": ["Semerkant", "Tebriz", "Konstantinopolis"] }
      },
      "status": "ready"
    },
    {
      "id": "scene_2",
      "orderNumber": 2,
      "filename": "media/stock/02_local_a.mp4",
      "cleanTitle": "Antik Liman",
      "startSec": 14.2,
      "endSec": 26.8,
      "durationSec": 12.6,
      "renderDurationSec": 13.6,
      "mediaType": "stock_video",
      "videoClips": [
        { "path": "media/stock/02_local_a.mp4", "trimStartSec": 0, "durationSec": 8.0, "speed": 1.0 },
        { "path": "media/stock/02_pexels_b.mp4", "trimStartSec": 0, "durationSec": 6.5, "speed": 1.0 }
      ],
      "stockQueries": ["ancient mediterranean harbor aerial", "stone port ruins sunrise"],
      "status": "ready"
    },
    {
      "id": "scene_3",
      "orderNumber": 3,
      "filename": "media/images/03_Kutsal_Parsomen.jpg",
      "cleanTitle": "Kutsal Parşömen",
      "era": "15. Yüzyıl",
      "imagePrompt": "Ancient illuminated parchment manuscript on oak desk, candlelight, full-frame edge-to-edge photograph",
      "startSec": 26.8,
      "endSec": 40.0,
      "durationSec": 13.2,
      "renderDurationSec": 14.2,
      "zoomDirection": "yakinlas",
      "cameraMotion": "pan_zoom_diag",
      "mediaType": "ai_image",
      "status": "ready"
    }
  ]
}
```

### 5.2. Uzun Belgesellerde Sıfır-Kayma Zamanlama Kilidi (Segment-Index Çapalama)
30–60 dakikalık belgeseller 10 dakikalık bloklar hâlinde işlenirken yapay zekâdan serbest saniye (`startSec`/`endSec`) istemek kümülatif zaman kaymasına (drift) yol açar. v2.0 bunu matematiksel olarak sıfırlar:
- Her Deepgram transkript satırı 0-tabanlı kesin sıra numarasıyla etiketlenir: `[SEG #142 | 12:04.2-12:09.8] metin...`
- Bloklar örtüşmesiz tam sayı sınırlarına kilitlenir (`blockStartSegIdx .. blockEndSegIdx`).
- Gemini her sahne için yalnızca **`startSegIdx`** ve **`endSegIdx`** tam sayılarını üretir.
- Sunucu tarafı normalizasyonu her blokta `scene[0].startSegIdx = blockStartSegIdx`, `scene[last].endSegIdx = blockEndSegIdx` ve `scene[i+1].startSegIdx = scene[i].endSegIdx + 1` zincirini zorunlu kılar; gerçek `startSec`/`endSec` değerleri doğrudan Deepgram segment dizisinden hesaplanır. Böylece 1 saatlik belgeselde zaman kayması **0.00 saniyedir**.

### 5.3. 7 Alt-Piksel Kamera Hareketi, Akıllı Video Uyarlama & Filmora CFR Garantisi
- **7 Kamera Hareketi (`perspective` filtresi, sıfır titreşim):** `zoom_in`, `zoom_out`, `pan_left`, `pan_right`, `tilt_up`, `tilt_down`, `pan_zoom_diag` (eski `yakinlas`/`uzaklas` kayıtlarıyla tam uyumlu).
- **Akıllı Video Süre Uyarlama (`render_v2.py`):**
  - Çoklu alt-klipler (`videoClips[]`) ortak 1920×1080 @ 30fps CFR `yuv420p` standardında birleştirilir.
  - Klip sahneden uzunsa kırpılır (`trim`); hafif kısaysa (`oran <= 1.35`) sinematik yavaşlatma (`slow_mo`) uygulanır; daha kısaysa `videoFitMode` seçimine göre döngü (`loop`) veya son karede yumuşak zoom (`hold_zoom`) yapılır.
- **Kare-Hassas Tek-Geçişli Render:** Zaman çizelgesi `[Body 0, Dissolve 0->1, Body 1, ...]` dilimlerine bölünür, paralel GPU/CPU işçi havuzunda her kare **yalnızca 1 kez** kodlanır, altyazı/bölüm başlıkları sadece metin içeren dilimlere işlenir ve `-r 30 -vsync cfr -movflags +faststart` ile Filmora'da ses-görüntü kayması olmadan açılır.

### 5.4. Deterministik Sanal Saat Motion Graphic Motoru (`motion-engine/`)
Ekran kaydı veya OBS kullanmadan %100 kare-hassas 1080p 30fps MP4 üretir:
- Her şablon dışarıya **`window.setTime(tSec, durationSec)`** fonksiyonunu sunar (ve `window.initMotionData(data)` ile JSON verisini alır).
- Playwright her kare (`0 .. round(duration * 30) - 1`) için `setTime` çağırıp JPEG baytlarını diske yazmadan doğrudan FFmpeg `image2pipe` borusuna akıtır.
- **4 Yerleşik Offline Şablon (`motion-engine/templates/`):**
  1. `highlighter_doc.html` — Parşömen / arşiv belgesi üstünde fosforlu satır vurgulama
  2. `data_chart.html` — Animasyonlu bar/istatistik grafiği
  3. `timeline_bar.html` — Kronolojik tarih şeridi ve odak noktası
  4. `route_map.html` — Tarihi rota / duraklar harita animasyonu
- **Özel HTML Kontratı (Gemini 4 Neon):** `window.setTime(t, duration)` uygulayan herhangi bir tek-dosya HTML, Adım 2'deki Motion Düzenleyici'den kaydedilip (`custom_<id>.html`) aynı 30fps boru hattından render edilebilir.

### 5.5. Anlatıcı Sesini Bozmayan SFX Miksaj Hattı
- `assets/sfx/` altında 5 telifsiz 48kHz stereo WAV yer alır: `chapter_whoosh.wav`, `chart_tick.wav`, `map_chime.wav`, `marker_highlight.wav`, `scene_swell.wav`.
- SFX kapalıysa (`--no-sfx` veya boş `sfxTrack`) orijinal ses `-c:a copy` ile dokunulmadan kopyalanır.
- SFX açıksa her efekt `adelay` + `volume=<dB>` ile zamanlanıp anlatıcı sesiyle **`amix=inputs=N:duration=first:dropout_transition=0:normalize=0`** ve ardından **`alimiter=limit=-1.0dB`** üzerinden mikslenir (`normalize=0` sayesinde anlatıcının `-16 LUFS` ses seviyesi hiçbir an kısılıp dalgalanmaz).

---

## 6. Tam API ve CLI Referansı

### 6.1. Backend HTTP API Uç Noktaları (`belgeselci/server.ts`)

| Metod | Uç Nokta | Açıklama |
|---|---|---|
| `GET` | `/api/health` | Sunucu durumu + sunucu tarafı Gemini/Deepgram anahtar varlığı |
| `POST` | `/api/transcribe-chunk` | 16kHz mono WAV parçasını Deepgram Pre-Recorded API ile transkribe eder |
| `POST` | `/api/align-images` | Sıralı görselleri Gemini ile transkripte sıfır-kayma hizalar |
| `POST` | `/api/generate-scene-plan` | Segment-Index çapalı hibrit v2 sahne planı + prompt + motionSpec üretir |
| `POST` | `/api/extract-dialogue-subtitles` | Diyalog, ayet ve alıntılardan seçme altyazı çıkarır |
| `POST` | `/api/extract-chapter-titles` | Transkriptten belgesel bölüm başlıklarını tespit eder |
| `POST` | `/api/projects/init` | `../projects/<slug>/media/{stock,images,ai_video,motion}` ve `output/` oluşturur |
| `POST` | `/api/projects/:slug/save-timeline` | `timeline.json` (ve varsa `subtitles.srt`, `chapters.ass`) kaydeder |
| `GET` | `/api/projects/:slug/load-timeline` | `timeline.json` okur; diskte hazır `ai_image`/`ai_video` dosyalarını ve önizleme URL'lerini döner |
| `GET` | `/api/projects/:slug/media/*` | Proje klasöründeki yerel medya dosyalarını HTTP Range (`206`) desteğiyle sunar |
| `POST` | `/api/projects/:slug/save-audio` | Orijinal anlatım sesini (250 MB'a kadar `express.raw`) `input.<ext>` olarak kaydeder |
| `POST` | `/api/projects/:slug/save-custom-motion-html` | Özel tek-dosya animasyon HTML'sini `media/motion/custom_<id>.html` kaydeder |
| `POST` | `/api/projects/:slug/render-motion` | `motion-engine/render_motion.py` çalıştırıp animasyonları 1080p MP4'e çevirir |
| `POST` | `/api/projects/:slug/render-final` | Arka planda `render-engine/render_v2.py` başlatır (eşzamanlı 2. render'ı engeller) |
| `GET` | `/api/projects/:slug/render-status` | Aktif/son final render yüzdesi, ETA, son 40 log satırı ve çıktı dosyasını döner |
| `POST` | `/api/projects/:slug/open-output-folder` | `../projects/<slug>/` klasörünü OS dosya yöneticisinde açar |
| `GET` | `/api/local-library/status` | `media-library/local_library.json` aktif video/resim/yatay sayılarını döner |
| `GET` | `/api/local-library/file/:id` | Kişisel arşivdeki dosyayı yalnızca kayıt `id` ile Range (`206`) destekli sunar |
| `POST` | `/api/stock/search` | Önce `source: 'local'` (Kendi Arşivim), ardından Pexels / Pixabay / Wikimedia arar |
| `POST` | `/api/stock/download` | `local://` için doğrudan yerel kopyalar; uzak URL'leri proje klasörüne indirir |
| `POST` | `/api/stock/auto-fill-project` | Eksik stok sahnelerini önce Kendi Arşivim, yoksa Pexels/Pixabay/Wikimedia ile doldurur |
| `GET` | `/api/sfx/list` | `assets/sfx/` altındaki telifsiz `.wav` dosyalarını listeler |
| `GET` | `/api/sfx/file/:name` | Seçilen yerel SFX dosyasını tarayıcıda dinleme için sunar |
| `GET` | `/api/render-script` | `render-engine/render_v2.py` kaynak kodunu ZIP paketi için tek kaynaktan döner |

### 6.2. CLI Referansları

#### `AIStudioBot/bot.py` (YZ Görsel & Google Flow Video Botu)
```bash
# Etkileşimli menü ([1] Klasik prompts.txt | [2] Proje timeline.json v2)
python AIStudioBot/bot.py

# Doğrudan proje timeline.json ile tam otomatik üretim
python AIStudioBot/bot.py \
  --timeline "projects/ornek_proje/timeline.json" \
  --task all \
  --image-platform aistudio \
  --video-model omni \
  --mode auto
```
- `--timeline <yol>`: Proje `timeline.json` yolu (verilmezse etkileşimli menü açılır).
- `--task {images,videos,all}`: Üretilecek YZ medya tipi (varsayılan: `all`).
- `--image-platform {aistudio,gemini}`: YZ görsel platformu (`aistudio` = Nano Banana 2.1 1K/2K, `gemini` = Neon Medium 2K/4K).
- `--video-model {omni,veo}`: Google Flow video modeli (`omni` = Omni Flash 1.2, `veo` = Veo 3.1 Lite).
- `--mode {auto,manual}`: `auto` (tam otomatik) veya `manual` (sahne başı onay).

#### `motion-engine/render_motion.py` (Deterministik 1080p Animasyon Motoru)
```bash
# Toplu proje modu
python motion-engine/render_motion.py --timeline "projects/ornek_proje/timeline.json" [--scene-id 3] [--force]

# Tekil şablon veya özel HTML modu
python motion-engine/render_motion.py --template route_map --data data.json --duration 10 --out out.mp4
python motion-engine/render_motion.py --custom-html custom.html --duration 8 --out custom.mp4
```
- `--template`: `highlighter_doc`, `data_chart`, `timeline_bar`, `route_map`
- `--custom-html`: Tek-dosya özel HTML yolu (`window.setTime(t, duration)` destekli)
- `--data` / `--data-json`: Şablon veri JSON dosyası veya satır içi JSON metni
- `--duration` / `--out`: Tekil modda süre (sn) ve çıktı MP4 yolu
- `--timeline` / `--scene-id` / `--force`: Toplu proje modu, opsiyonel sahne filtresi ve mevcut MP4'ü zorla yeniden üretme

#### `render-engine/render_v2.py` (Tek-Geçişli Hibrit 1080p Final Render Motoru)
```bash
python render-engine/render_v2.py --timeline "projects/ornek_proje/timeline.json" [--cpu] [--no-sfx] [--workers 4]
```
- `--timeline <yol>`: `timeline.json` yolu (varsayılan: mevcut klasörde `timeline.json`).
- `--output <yol>`: Çıktı video yolu (varsayılan: `belgesel_1080p.mp4` veya kayıpsız WAV/FLAC için `belgesel_1080p.mov`).
- `--no-audio`: Ses olmadan yalnızca görüntü üretir.
- `--no-sfx`: SFX katmanını kapatır ve orijinal sesi `-c:a copy` korur.
- `--cpu`: GPU yerine her zaman CPU (`libx264`) kodlayıcı kullanır.
- `--workers <N>`: Paralel FFmpeg işçi sayısı (varsayılan otomatik).
- `--eta-interval <dk>`: Kalan süre özet hatırlatma aralığı (varsayılan `5.0`, `0` = kapalı).

> Kişisel arşiv uygulaması (`media-library/index_library.py` & `review_ui.py`) için tüm komutlar ve rehber **[media-library/README.md](media-library/README.md)** dosyasındadır.

---

## 7. Kurulum, API Anahtarları ve Sorun Giderme

### Kurulum (İlk Seferde 1 Kez)
1. **Gereksinimler:** Node.js 20+, Python 3.10+, FFmpeg & FFprobe (`winget install Gyan.FFmpeg`).
2. **Web Stüdyo bağımlılıkları:**
   ```bash
   cd belgeselci
   npm install
   ```
3. **Python bağımlılıkları (`AIStudioBot`, `motion-engine`, `media-library`):**
   ```bash
   pip install -r AIStudioBot/requirements.txt google-genai
   python -m playwright install chromium
   ```
4. **API Anahtarları:**  
   `belgeselci/.env.example` dosyasını `belgeselci/.env` olarak kopyalayıp `GEMINI_API_KEY` ve `DEEPGRAM_API_KEY` değerlerini yazabilir **veya** doğrudan Web Stüdyo içindeki **Ayarlar** penceresinden (Pexels & Pixabay dahil) girebilirsiniz.

### Sorun Giderme (Troubleshooting)

| Sorun | Olası Neden | Çözüm |
|---|---|---|
| `studyoyu_baslat.bat` açılınca sunucu başlamıyor | `belgeselci/node_modules` kurulmamış veya port `3000` dolu | `belgeselci/` içinde `npm install` çalıştırın; port doluysa `PORT=3001 npm run dev` ile başlatın. |
| `FFmpeg veya FFprobe bulunamadi` | FFmpeg sistem `PATH` değişkeninde değil | Windows'ta `winget install Gyan.FFmpeg` kurup yeni bir terminal penceresi açın. |
| `AIStudioBot` açık Chrome'a bağlanamıyor | Chrome uzaktan hata ayıklama portuyla (`9222`) açılmamış | Önce `AIStudioBot\chrome_baslat.bat` çalıştırıp AI Studio / Gemini / Google Flow oturumunu açın. |
| Google Flow'da video üretimi kota/kredi hatası veriyor | Günlük Flow kredisi dolmuş | Bot otomatik olarak güvenli durur (`KOTA_DOLDU`); `--video-model veo` deneyebilir veya ertesi gün kaldığınız yerden (resume) devam edebilirsiniz. |
| Doğal Video aramasında sonuç gelmiyor | Pexels ve Pixabay API anahtarı girilmemiş ve yerel arşiv boş | Ayarlar → *API & Modeller* kısmına ücretsiz Pexels/Pixabay anahtarı ekleyin veya `media-library\arsiv_tasnif_baslat.bat` ile kendi videolarınızı indeksleyin. |
| Final render GPU'da hata veriyor | Eski ekran kartı sürücüsü (NVENC/QSV/AMF uyumsuzluğu) | Adım 3'teki final render kartında **CPU (libx264)** seçeneğini işaretleyip tekrar başlatın (veya CLI'da `--cpu`). |
| Sayfa yenilendikten sonra final render sessiz çıkıyor | Tarayıcı güvenlik gereği seçili MP3'ü bellekten sıfırlamış olabilir | Adım 3 final render kartındaki **"Ses Dosyasını Tekrar Seç"** butonuyla MP3/WAV dosyasını yeniden bağlayın. |
