# AGENTS.md — Belgesel Stüdyosu v2 Anayasası (v5.2.19)

Bu dosya hem yerel Windows ajanları (Antigravity) hem bulut kodlama ajanları (AI Studio Apps Neon) için bağlayıcı tek kaynaktır.

## 1. Mimari Harita
- `belgeselci/`: React 19 + TypeScript + Vite + Express ana stüdyo (`server.ts`, `server/`, `src/`). Kök `package.json` workspace scriptlerini buraya yönlendirir.
- `motion-engine/`: 1080p 30fps deterministik HTML/JS şablonları (`templates/*.html`, `render_motion.py`, Sinema v5).
- `render-engine/render_v2.py`: FFmpeg (QSV/H.264) 0-drift final video ve broadcast ses motoru.
- `AIStudioBot/`: Chrome CDP tabanlı otomatik YZ görsel/video üretim botu (`bot.py`, `chrome_baslat.bat`) — **Görsel Motor Önceliği:** `Nano Banana 3` (`gemini-nano-banana-3`, öncelikli) → `Nano Banana 2.1` (güvenli yedek) → `gemini.google.com/app`; **Video Modu (`--mode video` / `--video-jobs`):** AI Studio **`Gemini Omni 1.2 Flash`** (`gemini-omni-1.2-flash`, `16:9`, `1080p`, `8` sn, Image-to-Video öncelikli, System instructions kapalı).
- `harnesses/`: Belgesel YZ pipeline'ı için 8 token-optimum evrensel harness (`01_era_anchor.md` .. `08_music_director.md`) — yükleyici: `belgeselci/server/harnessLoader.ts`.
- `studyoyu_baslat.bat`: Windows tek-tık yerel başlatıcı (`belgeselci/` içinde `npm run dev` + `http://localhost:3000`).

### Evrensel Harness Envanteri (v4.5 · `getHarnessStats()`)
| # | Dosya | Görev | Tahmini Token |
|---|-------|-------|---------------|
| 01 | `harnesses/01_era_anchor.md` | Dinamik Dönem & Alan Çıpa Kartı (`EraAnchorSheet`) | ~637 |
| 02 | `harnesses/02_scene_planner.md` | İlk Sahne Planlaması & Sinema v5 Master Kuralları | ~575 |
| 03 | `harnesses/03_curator.md` | Medya Küratörü, Eleme Matrisi & `Nano Banana 3` Yönlendirmesi | ~509 |
| 04 | `harnesses/04_qa_auditor.md` | 8-Boyutlu Sıfır-Gürültü Adli Son Kontrol (`sceneEffectiveEra` · B-Roll Kalkanı · `İ/I` & No-Op Yasağı) | ~1.137 |
| 05 | `harnesses/05_script_architect.md` | Evrensel Belgesel Senaryo Mimarı (`ScriptArchitect`) | ~1.345 |
| 06 | `harnesses/06_youtube_packager.md` | YouTube Yayın & CTR Paketleme Mimarı (Saygılı Merak · 0 Hashtag · `Nano Banana 3`) | ~953 |
| 07 | `harnesses/07_video_director.md` | Evrensel Video Yönetmeni & `Gemini Omni 1.2 Flash` 16:9 Altın Sahne Promptu | ~587 |
| 08 | `harnesses/08_music_director.md` | Evrensel Belgesel Müziği Yönetmeni (Lyria / Suno / Udio · 200Hz–4kHz Koruma) | ~619 |
| — | **Toplam (01–08)** | **Tüm pipeline harness'ları** | **~6.362** |

## 2. Kırmızı Çizgiler (İstisnasız)
- **Gerçek Veri Dokunulmazlığı:** `projects/gobeklitepe_belgeseli/` ve `media-library/` içindeki gerçek proje/medya dosyalarına ASLA dokunma, değiştirme veya silme.
- **İzole & Sıfır-API Test:** Tüm otomatik testler YALNIZCA `os.tmpdir()` (`%TEMP%` / `/tmp`) altında çalışır, 0 canlı LLM/API çağrısı yapar ve `finally` bloğunda temizlenir.
- **LLM Akıllı Failover Rotası & `flash-lite` Yasağı (`v5.2.19`):** Resmi 4 kademeli otomatik rota: **`gemini-4-helium` → `gemini-4-hydrogen` → `gemini-3.8-flash` (varsayılan açık `allowFlashFallback`) → `Colab (qwen4:latest)`**. Birincil **`gemini-4-helium`** yoğun/hata, hızlı timeout (`55s`/`110s`) veya 90s devre kesici soğumasındayken önce 2. sıra yedek **`gemini-4-hydrogen`** denenir (Hydrogen de aynı `55s`/`110s` hızlı timeout ile sıradaki Gemini yedeğine geçebilir); o da yoğun/hatalı/timeout olursa `allowFlashFallback !== false` iken **`gemini-3.8-flash`**, ardından son kale **`Colab (qwen4:latest)`** devreye girer. Kullanıcı `SettingsModal` içinden Flash yedeğini kapatırsa (`allowFlashFallback: false`) veya bir istek/test açıkça `allowFlashFallback: false` gönderirse **ASLA hiçbir Flash modeli (`gemini-3.8-flash` dâhil) çağrılmaz**; rota **`gemini-4-helium` → `gemini-4-hydrogen` → `Colab (qwen4:latest)`** / 0-LLM yedek şeklinde çalışır. Kullanıcı Ayarlar'dan birincil modeli doğrudan **`gemini-4-hydrogen`** seçtiğinde sıra **`gemini-4-hydrogen` → `gemini-4-helium` → `gemini-3.8-flash`** (Flash kapalıyken **`gemini-4-hydrogen` → `gemini-4-helium`**) olur. **`gemini-3.1-flash-lite` otomatik fallback zincirinde KESİNLİKLE YASAKLIDIR** (yalnızca manuel açık seçimle çağrılabilir).
- **Görsel Motor Standardı:** Tüm yeni görsel & thumbnail üretiminde 1. öncelik **`Nano Banana 3`** (`gemini-nano-banana-3`), güvenli yedek `Nano Banana 2.1` → `gemini.google.com/app` zinciridir.
- **Deterministik Motion Engine:** `motion-engine/` şablonları %100 deterministik `window.setTime(t)` ile çalışır (`0 Math.random()`, `0 setInterval`).
- **Broadcast Render Disiplini:** `render_v2.py` ses-video `0.0000s` Zero-Drift, `-14.0 LUFS` Broadcast ses, `0-loop` ve `< 0.88x` ağır çekim yasağını korur.
- **Minimalist UI & Tam Otomasyon:** Gereksiz buton, sayfa, sekme veya kart ekleme; tam otomasyon + proaktif hata/kalite uyarısı önceliklidir.
- **%100 Evrensel Çok-Türlü Tasarım:** Tarih, din, mitoloji (ör. Baal, Göbeklitepe), bilim, siyaset, haber, roman dahil her türde çalışmalıdır; tek bir konuya/döneme hardcode kesinlikle yasaktır.
- **HOST Kuralı:** `HOST = process.env.HOST || (process.platform === 'win32' ? '127.0.0.1' : '0.0.0.0')` — Windows'ta yerel loopback (`127.0.0.1`), bulutta `0.0.0.0`; port daima `3000`.
- **Geriye Uyumluluk:** Mevcut sahne planlama ve küratör JSON çıktı şemaları ile parser sözleşmeleri %100 geriye uyumlu kalır.

## 3. Zorunlu Teslim Protokolü
1. `belgeselci` içinde `npx tsc --noEmit` ve `npm run build` hatasız geçer.
2. İzole geçici klasör (`os.tmpdir()`) testleri 0 canlı LLM çağrısıyla geçer ve geçici dosyalar silinir.
3. `projects/` ve `media-library/` dokunulmazlığı doğrulanır.
4. Git erişimi varsa: `git status` → `git add -A` → `git commit -m "<özet>"` → `git push origin main` + yeni commit hash raporu.
5. Bulut AI Studio ortamında `git push` yetkisi yoksa bunu açıkça bildir; değişen/eklenen dosyaların tam listesini ve doğrulama sonuçlarını sun (kullanıcı UI GitHub Sync ile staging repoya senkronlar).

## 4. Sürüm & Yol Haritası Özeti (`v5.2.19`)
- **Tamamlanan (`v4.4-D` .. `v5.2.19`):**
  - `v4.4-D` & `v4.5`: Deepgram `transcript.json` otomatik Türkçe bölüm hizalama (4 sn Chapter Swell), `YZ Resim` anında atomik kayıt (`✓ Kaydedildi`), Sıfır-Gürültü QA kalibrasyonu (`04_qa_auditor.md` + `postFilterVisionIssues` + 0-kota `local_html` HTML metin denetçisi), `DELETE /api/projects/:slug/qa-audit` + `🗑️ Raporu Temizle`, kolay tıklanır `YZ Son Kontrol` aksiyon butonu, `sfx-library/events/` + `vulture_hawk/` uyumu.
  - `v4.5.1`: FFmpeg `-nostdin` + `stdin=DEVNULL` / `stdio: ['ignore', 'pipe', 'pipe']` `%80.8` sıfır-kilitlenme kalkanı & canlı Faz 2/3 blok ilerlemesi (`timeout_sec=300`), atomik `_belgesel_render_tmp/resume_manifest.json` checkpoint (`--resume`), `POST /api/projects/:slug/render-pause` & `render-cancel` & `GET /api/render/active`, `⏸️ Duraklat / ▶️ Kaldığı Yerden Devam Et / ⏹️ İptal Et` + sayfalar arası serbest gezinme ve global üst çubuk canlı render göstergesi, Canvas 2D (`ctx.arc`/`bezierCurveTo`/`lineTo`/`drawPeopleSilhouettes`) & `<svg>` çocuksu 2D çizim yasağı, QA `"düzeltme gerekmez"` süzgeci, tutarlı lokal `BGM: OK` algılama ve `v4.5.1` çevrimdışı görsel kılavuz.
  - `v4.5.2`: Windows çoklu-iş-parçacıklı (`ThreadPoolExecutor`) FFmpeg `subprocess.PIPE` / `conhost.exe` EOF kilitlenmesinin kökten çözümü — `get_subprocess_priority_kwargs()` artık `BELOW_NORMAL_PRIORITY_CLASS | CREATE_NO_WINDOW` döndürür; `run_cmd`, `render_subpixel_camera_clip` (`Popen`) ve `loudnorm`/`volumedetect` çağrıları `stdout=DEVNULL` + gerçek `tempfile.TemporaryFile` stderr tanıtıcısı ve varsayılan watchdog zaman aşımı (`600s`, `ffprobe` için `60s`) kullanır; video/animasyon ön hazırlığı (`prep_to_run`) boyunca monoton Faz 1 ilerleme çubuğu (`%0.5 → %12.0` → sahne renderı `%12.0 → %75.0`) canlı yayınlanır.
  - `v5.2.9`: Akıllı LLM failover rotası, `gemini-3.1-flash-lite` otomatik fallback'tan tamamen çıkarıldı, kullanıcı kontrollü `resolveAllowFlashFallback(...)` (varsayılan `true`, `SettingsModal` anahtarıyla kapatılabilir ve kapatıldığında 0 Flash çağrısı) ve 90s Hydrogen devre kesici koruması eklendi.
  - `v5.2.17`: `Step2Timeline.tsx` canlı oynatıcıda 0.01 sn anlık Sinematik Color Grading (`themeLivePreview.ts`), 0.1 saniyelik Canlı Animasyon Teması + Color Grading + Kültürel Mimari Motif Önizleme Stüdyosu (`ThemeAndLookPreviewModal.tsx`, düz 2D `0deg/0px`, 0 `blur()`, 0 CDN) ve üst bar aktif model rota rozeti senkronu.
  - `v5.2.18`: `gemini-4-helium` resmi 2. sıra yedek model olarak 4 kademeli akıllı LLM failover akışına alındı (`gemini-4-hydrogen` → `gemini-4-helium` → `gemini-3.8-flash` → `Colab qwen4:latest`); `allowFlashFallback === false` iken 0 Flash, 90s devre kesici ve evrensel anahtar-başına timeout (`65s`/`150s`) korundu.
  - `v5.2.19`: **`gemini-4-helium`** resmi 1. sıra birincil model oldu (`gemini-4-helium` → `gemini-4-hydrogen` → `gemini-3.8-flash` → `Colab qwen4:latest`; Flash kapalıyken `gemini-4-helium` → `gemini-4-hydrogen` → `Colab`, 0 `flash-lite`), hem Helium hem Hydrogen için `55s`/`110s` hızlı failover + 90s primary devre kesici korundu; **Kalıcı Altyazı & Proje İzolasyonu Zırhı** (`isLegacyFullTranscriptSrt` ile eski 378 satırlık `.srt` tuzağına son, `load-timeline` üzerinden `transcript.json` yükleme + `parseKineticCapsuleWindowsFromAss` / `recoverKineticHighlightSelectionFromAss` ile `.ass` kilit cümle kurtarma, proje-izole `kineticHighlightSelection` kaydı, boş `.ass` ezme yasağı & 0 `localStorage` sızıntısı) ve **Apple Sadeliği UI Cilaları** (`Step3Export.tsx` taktil `Açık / Kapalı` fon müziği toggle anahtarı, `Step2Timeline.tsx` eksik müzik çipi yönlendirmesi ve tek-satır kompakt `⚡ Helium → Hydrogen → Flash 3.8 → Colab` üst bar rozeti) eklendi.
- **Sıradaki Adımlar:** (1) Göbeklitepe Altın Final Render + `📦 Yayın Paketi`, (2) Sıfırdan yeni belgesel: **"Baal kimdir, Baal'e nasıl iman edilirdi?"** (`v5.2.19` tam otonom akışıyla).
