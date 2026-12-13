import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  deleteProjectMusicTrack,
  getProjectBrandStatus,
  patchProjectBrandConfig,
  resolveProjectMusicTrackPath,
  resolveRenderMusicTracksForProject,
  saveProjectMusicTrack,
  type BrandStoreContext,
} from '../server/projectBrandStore.ts';
import { detectCrossProjectMusicLeak } from '../server/qualityAuditor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(BELGESELCI_ROOT, '..');

async function runTests() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel-v491-brand-isolation-'));
  let passed = 0;

  const test = async (name: string, fn: () => void | Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  };

  try {
    console.log(
      '=== Belgesel Stüdyosu v4.9.1 — Proje-İzole Fon Müziği & Brand + Step 3 Apple Sadeliği Testleri ==='
    );

    const projectsRootDir = path.join(tmpRoot, 'projects');
    const brandAssetsDir = path.join(tmpRoot, 'brand-assets');
    const brandMusicDir = path.join(brandAssetsDir, 'music');
    const brandCacheDir = path.join(brandAssetsDir, 'cache');
    const globalBrandConfigFile = path.join(brandAssetsDir, 'brand_config.json');

    fs.mkdirSync(path.join(projectsRootDir, 'proj_a'), { recursive: true });
    fs.mkdirSync(path.join(projectsRootDir, 'proj_b'), { recursive: true });
    fs.mkdirSync(path.join(projectsRootDir, 'gobeklitepe_belgeseli'), { recursive: true });
    fs.mkdirSync(brandMusicDir, { recursive: true });
    fs.mkdirSync(brandCacheDir, { recursive: true });

    // Shared channel logo (MUST be shared across proj_a and proj_b)
    fs.writeFileSync(path.join(brandAssetsDir, 'channel_logo.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

    // Simulate legacy Göbeklitepe soundtrack sitting in brand-assets/music + global brand_config.json
    const legacyGobekliTrack = 'Gobekli_Tepe_Ritual_Soundtrack.mp3';
    fs.writeFileSync(path.join(brandMusicDir, legacyGobekliTrack), Buffer.alloc(2048, 7));
    fs.writeFileSync(
      globalBrandConfigFile,
      JSON.stringify(
        {
          introEnabled: true,
          introSec: 5,
          introPlacement: 'after_hook',
          chapterPauseSec: 3,
          outroEnabled: true,
          outroSec: 10,
          outroTitle: 'Ortak Kanal Kapanışı',
          outroSubtitle: 'Abone olmayı unutmayın',
          musicEnabled: true,
          musicTracks: [legacyGobekliTrack],
          musicDuckDb: -24,
        },
        null,
        2
      ),
      'utf-8'
    );

    const ctx: BrandStoreContext = {
      projectsRootDir,
      brandAssetsDir,
      brandMusicDir,
      brandCacheDir,
      globalBrandConfigFile,
    };

    const fakeProbe = async () => 142.5;

    await test('1) proj_a müzik & outro ayarları YALNIZCA projects/proj_a/ altına yazılır, proj_b’ye ASLA sızmaz', async () => {
      // Upload project A's own soundtrack
      const savedA = await saveProjectMusicTrack(ctx, 'proj_a', {
        filename: 'baal_firtina_tema.mp3',
        contentType: 'audio/mpeg',
        data: Buffer.alloc(4096, 3),
        probeDuration: fakeProbe,
      });

      assert.equal(savedA.track.filename, 'baal_firtina_tema.mp3');
      assert.equal(
        savedA.track.path,
        path.join(projectsRootDir, 'proj_a', 'media', 'music', 'baal_firtina_tema.mp3')
      );
      assert.ok(fs.existsSync(savedA.track.path), 'Music file must exist inside projects/proj_a/media/music/');
      assert.ok(
        savedA.track.url.includes('projectSlug=proj_a'),
        `Track URL must carry projectSlug=proj_a, got ${savedA.track.url}`
      );
      assert.equal(
        fs.existsSync(path.join(brandMusicDir, 'baal_firtina_tema.mp3')),
        false,
        'Project music must NEVER be written into shared brand-assets/music/'
      );

      // Save project A custom outro & intro settings
      const cfgA = await patchProjectBrandConfig(ctx, 'proj_a', {
        introSec: 7,
        outroTitle: 'Baal Belgeseli Özel Kapanış',
        outroSubtitle: 'Ugarit arşivleri kaynakçası açıklamada',
        musicDuckDb: -22,
      });
      assert.equal(cfgA.introSec, 7);
      assert.equal(cfgA.outroTitle, 'Baal Belgeseli Özel Kapanış');
      assert.ok(
        fs.existsSync(path.join(projectsRootDir, 'proj_a', 'brand_config.json')),
        'projects/proj_a/brand_config.json must be created'
      );

      // Inspect proj_a status -> sees ONLY its own track, NEVER Gobekli_Tepe_Ritual_Soundtrack.mp3
      const statusA = await getProjectBrandStatus(ctx, 'proj_a', { probeDuration: fakeProbe });
      assert.equal(statusA.hasProjectBrandConfig, true);
      assert.deepEqual(
        statusA.musicTracks.map((t) => t.filename),
        ['baal_firtina_tema.mp3']
      );
      assert.deepEqual(statusA.defaults.musicTracks, ['baal_firtina_tema.mp3']);
      assert.equal(statusA.defaults.musicEnabled, true);
      assert.equal(statusA.defaults.outroTitle, 'Baal Belgeseli Özel Kapanış');
      assert.equal(statusA.defaults.introSec, 7);

      // Inspect proj_b status -> 100% isolated! ZERO musicTracks from proj_a OR Gobekli_Tepe_*, ZERO outro leak from proj_a!
      const statusB = await getProjectBrandStatus(ctx, 'proj_b', { probeDuration: fakeProbe });
      assert.equal(statusB.hasProjectBrandConfig, false);
      assert.deepEqual(statusB.musicTracks, [], 'proj_b must see 0 tracks (no proj_a or Gobekli_Tepe_* leak!)');
      assert.deepEqual(statusB.defaults.musicTracks, [], 'proj_b defaults.musicTracks must be empty');
      assert.equal(statusB.defaults.musicEnabled, false, 'proj_b must start with musicEnabled: false');
      assert.notEqual(
        statusB.defaults.outroTitle,
        'Baal Belgeseli Özel Kapanış',
        'proj_a outroTitle must NEVER leak into proj_b'
      );
      assert.equal(statusB.defaults.outroTitle, 'Ortak Kanal Kapanışı');
      assert.equal(statusB.defaults.introSec, 5);

      // Direct music file resolution for proj_b MUST reject proj_a & legacy brand-assets/music tracks
      assert.equal(resolveProjectMusicTrackPath(ctx, 'proj_b', 'baal_firtina_tema.mp3'), null);
      assert.equal(resolveProjectMusicTrackPath(ctx, 'proj_b', legacyGobekliTrack), null);

      // Render pipeline music resolution for proj_b MUST drop proj_a & legacy brand-assets/music tracks
      const projBDir = path.join(projectsRootDir, 'proj_b');
      const resolvedForRenderB = resolveRenderMusicTracksForProject(
        ctx,
        'proj_b',
        projBDir,
        [
          'baal_firtina_tema.mp3',
          legacyGobekliTrack,
          path.join(projectsRootDir, 'proj_a', 'media', 'music', 'baal_firtina_tema.mp3'),
          path.join(brandMusicDir, legacyGobekliTrack),
        ],
        detectCrossProjectMusicLeak
      );
      assert.deepEqual(resolvedForRenderB, [], 'Render pipeline must resolve 0 leaked tracks for proj_b');
    });

    await test('2) Ortak channel_logo.png hem proj_a hem proj_b tarafından paylaşılmaya devam eder', async () => {
      const statusA = await getProjectBrandStatus(ctx, 'proj_a', { probeDuration: fakeProbe });
      const statusB = await getProjectBrandStatus(ctx, 'proj_b', { probeDuration: fakeProbe });
      assert.equal(statusA.hasLogo, true);
      assert.equal(statusB.hasLogo, true);
      assert.equal(statusA.logoFilename, 'channel_logo.png');
      assert.equal(statusB.logoFilename, 'channel_logo.png');
      assert.ok(statusA.logoUrl?.startsWith('/api/brand/logo?v='));
      assert.equal(statusA.logoUrl, statusB.logoUrl);
    });

    await test('3) Göbeklitepe legacy geriye uyumluluğu korunur ve diskteki eski dosya asla silinmez', async () => {
      const statusGobekli = await getProjectBrandStatus(ctx, 'gobeklitepe_belgeseli', {
        probeDuration: fakeProbe,
      });
      assert.deepEqual(
        statusGobekli.musicTracks.map((t) => t.filename),
        [legacyGobekliTrack],
        'Legacy gobeklitepe_belgeseli with empty media/music/ can still read brand-assets/music/'
      );

      // Attempting to delete legacy track from gobeklitepe_belgeseli must NOT delete brand-assets/music/ file
      await deleteProjectMusicTrack(ctx, 'gobeklitepe_belgeseli', legacyGobekliTrack);
      assert.ok(
        fs.existsSync(path.join(brandMusicDir, legacyGobekliTrack)),
        'Legacy file in brand-assets/music/ must NEVER be deleted from disk'
      );

      // Deleting proj_a's own track removes ONLY projects/proj_a/media/music/baal_firtina_tema.mp3
      await deleteProjectMusicTrack(ctx, 'proj_a', 'baal_firtina_tema.mp3');
      assert.equal(
        fs.existsSync(path.join(projectsRootDir, 'proj_a', 'media', 'music', 'baal_firtina_tema.mp3')),
        false
      );
      const afterDeleteA = await getProjectBrandStatus(ctx, 'proj_a', { probeDuration: fakeProbe });
      assert.deepEqual(afterDeleteA.musicTracks, []);
      assert.deepEqual(afterDeleteA.defaults.musicTracks, []);
    });

    await test('4) Step 3 Apple Sadeliği: çift Yayın Paketi butonu ve çift roket (🚀 🚀) temizlendi', () => {
      const step3Src = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'Step3Export.tsx'),
        'utf-8'
      );
      const packagerSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'YoutubePackagerModal.tsx'),
        'utf-8'
      );

      // No duplicate Final YZ Paketi top-bar button in Step3Export.tsx
      assert.equal(
        step3Src.includes('⚡ Final YZ Paketi (Son Kontrol + Yayın Paketi)'),
        false,
        'Step3Export top bar must NOT have duplicate Final YZ Paketi button'
      );
      assert.ok(step3Src.includes('📦 Yayın Paketi'), 'Step3Export top bar must keep single 📦 Yayın Paketi button');
      assert.ok(
        step3Src.includes('Zaman Çizelgesine Dön'),
        'Step3Export top bar must keep ← Zaman Çizelgesine Dön button'
      );

      // Single clean rocket on render button (no <Rocket /> icon alongside 🚀 emoji, no 🚀 🚀)
      assert.equal(step3Src.includes('🚀 🚀'), false, 'Step3Export must not contain double rocket emoji');
      assert.equal(
        step3Src.includes('<Rocket '),
        false,
        'Step3Export must not render Lucide <Rocket /> alongside 🚀 emoji'
      );
      assert.equal(
        step3Src.includes('🚀 Final Belgeseli Şimdi Render Et'),
        false,
        'Old verbose double-rocket label must be replaced'
      );
      assert.ok(
        step3Src.includes('🚀 Final Belgeseli Render Et'),
        'Step3Export must render clean single 🚀 Final Belgeseli Render Et label'
      );

      // Unified options inside YoutubePackagerModal.tsx
      assert.ok(
        packagerSrc.includes('📦 Yayın Paketi Üret'),
        'YoutubePackagerModal must expose direct 📦 Yayın Paketi Üret button'
      );
      assert.ok(
        packagerSrc.includes('⚡ Önce YZ Son Kontrol + Yayın Paketi (Colab Tek Oturum)'),
        'YoutubePackagerModal must expose 1-click Colab Tek Oturum Final YZ Paketi button'
      );

      // Project-scoped brand API calls in Step3Export.tsx & editorApi.ts
      const apiSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'services', 'editorApi.ts'),
        'utf-8'
      );
      assert.ok(
        apiSrc.includes('/api/brand/status${qs}') &&
          apiSrc.includes('/api/brand/upload-music?projectSlug=') &&
          apiSrc.includes('?projectSlug=${encodeURIComponent(cleanSlug)}'),
        'editorApi.ts must pass projectSlug to all brand/music endpoints'
      );
      assert.ok(
        step3Src.includes('fetchBrandStatus(cleanSlug || undefined)') &&
          step3Src.includes('uploadBrandMusic(f, slug)') &&
          step3Src.includes('deleteBrandMusic(filename, slug)') &&
          step3Src.includes('saveBrandConfig(next, slug)'),
        'Step3Export.tsx must send active projectSlug on every brand & music API call'
      );
    });

    await test('5) Kılavuz v4.9.1 & Anayasa Korumaları (0 CDN, >=9 SVG, v4.8.2, (00:23), allowFlashFallback: false)', () => {
      const guideHtml = fs.readFileSync(
        path.join(WORKSPACE_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
        'utf-8'
      );
      const externalUrls = guideHtml.match(/https?:\/\/[^\s"'<>]+/gi) || [];
      assert.equal(externalUrls.length, 0, `Guide must have 0 CDN URLs, found: ${externalUrls.join(', ')}`);

      const svgCount = (guideHtml.match(/<svg\b/gi) || []).length;
      assert.ok(svgCount >= 9, `Guide must have >=9 inline SVGs, found ${svgCount}`);

      for (const token of ['v4.9.1', 'v4.9.0', 'v4.8.2', '(00:23)', 'brand_config.json', '🚀 Final Belgeseli Render Et']) {
        assert.ok(guideHtml.includes(token), `Guide missing required token: ${token}`);
      }

      const serverSrc = fs.readFileSync(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
      assert.ok(serverSrc.includes("const BRAND_INTRO_CACHE_VERSION = 'v4.8.2';"));
      assert.ok(serverSrc.includes('allowFlashFallback: false'));
    });

    console.log(`\n✅ TÜM v4.9.1 PROJE-İZOLE BRAND & STEP 3 SADELİK TESTLERİ GEÇTİ (${passed}/${passed} PASS)`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('❌ TEST FAILED:', err);
  process.exit(1);
});
