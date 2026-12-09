# AGENTS.md — Belgesel Stüdyosu v2 Anayasası (v4.2-B)

Bu dosya hem yerel Windows ajanları (Antigravity) hem bulut kodlama ajanları (AI Studio Apps Neon) için bağlayıcı tek kaynaktır.

## 1. Mimari Harita
- `belgeselci/`: React 19 + TypeScript + Vite + Express ana stüdyo (`server.ts`, `server/`, `src/`). Kök `package.json` workspace scriptlerini buraya yönlendirir.
- `motion-engine/`: 1080p 30fps deterministik HTML/JS şablonları (`templates/*.html`, `render_motion.py`).
- `render-engine/render_v2.py`: FFmpeg (QSV/H.264) 0-drift final video ve broadcast ses motoru.
- `AIStudioBot/`: Chrome CDP tabanlı otomatik YZ görsel/medya üretim botu (`bot.py`, `chrome_baslat.bat`).
- `harnesses/`: Belgesel YZ pipeline'ı için 5 token-optimum evrensel harness (`01_era_anchor.md` .. `05_script_architect.md`) — yükleyici: `belgeselci/server/harnessLoader.ts`.
- `studyoyu_baslat.bat`: Windows tek-tık yerel başlatıcı (`belgeselci/` içinde `npm run dev` + `http://localhost:3000`).

## 2. Kırmızı Çizgiler (İstisnasız)
- **Gerçek Veri Dokunulmazlığı:** `projects/gobeklitepe_belgeseli/` ve `media-library/` içindeki gerçek proje/medya dosyalarına ASLA dokunma, değiştirme veya silme.
- **İzole & Sıfır-API Test:** Tüm otomatik testler YALNIZCA `os.tmpdir()` (`%TEMP%` / `/tmp`) altında çalışır, 0 canlı LLM/API çağrısı yapar ve `finally` bloğunda temizlenir.
- **LLM Rotası & Flash Yasağı:** `allowFlashFallback: false` kesin varsayılandır. Kullanıcı açıkça onaylamadan ASLA `gemini-3.1-flash-lite` veya `gemini-3.8-flash` kullanılmaz. Ana rota: `gemini-4-hydrogen` → `Colab qwen4:latest`.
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
