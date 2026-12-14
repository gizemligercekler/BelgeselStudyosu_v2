/**
 * Belgesel Stüdyosu v4.9.2 — Faz 2 UX & Kontrat İzole Test Paketi
 * - 0 canlı LLM/API çağrısı
 * - Yalnızca os.tmpdir() altında geçici klasör kullanır ve finally bloğunda temizler
 * - projects/gobeklitepe_belgeseli/, projects/baal_belgeseli/ ve media-library/ ASLA dokunulmaz
 *
 * Doğrulananlar:
 *  1) Adım 01 (Step1Upload.tsx + App.tsx + StandaloneTranscriber.tsx):
 *     - "Sıralı Belgesel Görselleri" kutusunun kaldırıldığı,
 *     - Gelişmiş / Manuel Dosya İçe Aktar (.SRT, .TXT) akordiyonunun varsayılan kapalı (useState(false)) olduğu,
 *     - Sarı "Sayfa yenilendi — transkript çıkarmak için bu ses dosyasını tıklayıp tekrar seçin." uyarısının kaldırıldığı,
 *     - Sunucu sesi hazır akışı ("✓ Proje sesi sunucuda hazır" + hasServerAudio + serverAudioProjectSlug) bulunduğu.
 *  2) Tek-Tık Proje Bazlı 5-Broadcast Tema Seçici (Step2Timeline.tsx + server.ts + projectBrandStore.ts):
 *     - 5 Broadcast tema ID'si (gold_obsidian, terracotta_sand, slate_silver, emerald_papyrus, royal_copper),
 *     - Tek kompakt Tema Seçici pill + "🎨 Animasyonları Yeni Temayla Tazele (3x Paralel)" bildirimi,
 *     - İzole os.tmpdir() üzerinde proje-izole brand_config.json motionThemeId ayrımı (proj_a !== proj_b, global kirlenmez).
 *  3) Lokal Ön-Tarama Tek-Tık Otomatik Çözüm (QualityAuditModal.tsx + server.ts):
 *     - chapter_cut_mid_word / suggestedSec için "🧲 Sessizliğe Hizala (0 Kota)" butonu ve POST /api/qa/align-chapter-cut ucu.
 *  4) Çevrimdışı Kılavuz (docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html):
 *     - 0 harici CDN (https?://), >= 9 inline <svg>, "v4.9.2", "v4.9.1", "v4.9.0", "v4.8.2", "(00:23)".
 *  5) Güvenlik & Anayasa Korumaları (belgeselci/server.ts):
 *     - BRAND_INTRO_CACHE_VERSION = 'v4.8.2' ve allowFlashFallback: false korunuyor.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MOTION_THEME_IDS,
  suggestMotionThemeForProject,
} from '../server/motionThemes.ts';
import {
  patchProjectBrandConfig,
  readGlobalBrandConfig,
  readProjectBrandConfig,
  type BrandStoreContext,
} from '../server/projectBrandStore.ts';
import { buildTimelineJson } from '../src/utils/exportBundle.ts';
import { DEFAULT_CHAPTER_TITLE_STYLE, DEFAULT_SUBTITLE_STYLE } from '../src/types/editor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

async function testStep1SimplificationAndServerAudio(): Promise<void> {
  const step1Src = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src/components/Step1Upload.tsx'),
    'utf8'
  );
  const appSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'src/App.tsx'), 'utf8');
  const transcriberSrc = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src/components/StandaloneTranscriber.tsx'),
    'utf8'
  );

  // 1) Legacy manual sequential images dropzone MUST be removed
  assert.equal(
    step1Src.includes('Sıralı Belgesel Görselleri'),
    false,
    'Step1Upload must remove legacy "Sıralı Belgesel Görselleri" dropzone'
  );
  assert.equal(
    step1Src.includes('Tüm numaralı görselleri toplu olarak buraya bırakın'),
    false,
    'Step1Upload must remove legacy sequential images placeholder text'
  );

  // 2) Advanced drawer MUST default to closed (useState(false))
  assert.ok(
    step1Src.includes('const [showAdvancedManualImport, setShowAdvancedManualImport] = useState(false);'),
    'Step1Upload Advanced / Manual Import drawer must default to false (closed)'
  );
  assert.ok(
    step1Src.includes('Gelişmiş / Manuel Dosya İçe Aktar (.SRT, .TXT)'),
    'Step1Upload Advanced drawer header must show simplified (.SRT, .TXT) title'
  );

  // 3) Yellow reload warning removed; green server-audio ready state present
  assert.equal(
    step1Src.includes('Sayfa yenilendi — transkript çıkarmak için bu ses dosyasını tıklayıp tekrar seçin.'),
    false,
    'Step1Upload must NOT show legacy yellow reload warning when project audio is on server'
  );
  assert.ok(
    step1Src.includes('hasServerAudio') && step1Src.includes('✓ Proje sesi sunucuda hazır'),
    'Step1Upload must render green "✓ Proje sesi sunucuda hazır" when hasServerAudio is true'
  );

  // 4) App.tsx & StandaloneTranscriber.tsx support server-stored project audio handoff
  assert.ok(
    appSrc.includes('hasServerAudio={hasServerAudio}') &&
      appSrc.includes('const canUseServerAudio = Boolean(!audioFile && hasServerAudio && projectSlug.trim());') &&
      appSrc.includes('serverAudioProjectSlug'),
    'App.tsx must track hasServerAudio and hand off serverAudioProjectSlug without forcing file re-selection'
  );
  assert.ok(
    transcriberSrc.includes('serverAudioProjectSlug?: string') &&
      transcriberSrc.includes('fetchProjectAudioAsFile('),
    'StandaloneTranscriber must fetch server-stored project audio via fetchProjectAudioAsFile when file is null'
  );

  console.log('✓ [1] Step 1 big simplification + server-audio ready handoff verified');
}

async function testFiveThemeSelectorAndProjectIsolation(tmpRoot: string): Promise<void> {
  const step2Src = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src/components/Step2Timeline.tsx'),
    'utf8'
  );
  const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf8');

  // 1) Verify all 5 Broadcast theme IDs exist in canonical registry
  const expectedIds = [
    'gold_obsidian',
    'terracotta_sand',
    'slate_silver',
    'emerald_papyrus',
    'royal_copper',
  ] as const;
  for (const id of expectedIds) {
    assert.ok(
      (MOTION_THEME_IDS as readonly string[]).includes(id),
      `MOTION_THEME_IDS must include '${id}'`
    );
  }
  assert.equal(MOTION_THEME_IDS.length, 5, 'Exactly 5 Broadcast themes must be registered');

  // 2) Verify Step2Timeline exposes single compact Theme Selector pill + refresh notification
  assert.ok(
    step2Src.includes('aria-label="Broadcast Tema Seçici"') &&
      step2Src.includes('MOTION_THEME_IDS.map') &&
      step2Src.includes('saveProjectMotionThemeApi') &&
      step2Src.includes('🎨 Animasyonları Yeni Temayla Tazele (3x Paralel)'),
    'Step2Timeline must render the 1-click 5-theme selector pill, project-isolated save, and 3x parallel refresh bar'
  );

  // 3) Verify server endpoint POST /api/projects/:slug/motion-theme exists
  assert.ok(
    serverSrc.includes("app.post('/api/projects/:slug/motion-theme'"),
    'server.ts must expose POST /api/projects/:slug/motion-theme'
  );

  // 4) Isolated os.tmpdir() check: motionThemeId is 100% project-isolated in brand_config.json and never leaks globally
  const brandRoot = path.join(tmpRoot, 'brand-assets');
  const projectsRoot = path.join(tmpRoot, 'projects');
  await fsp.mkdir(brandRoot, { recursive: true });
  await fsp.mkdir(path.join(projectsRoot, 'proj_alpha'), { recursive: true });
  await fsp.mkdir(path.join(projectsRoot, 'proj_beta'), { recursive: true });

  const ctx: BrandStoreContext = {
    projectsRootDir: projectsRoot,
    brandAssetsDir: brandRoot,
    brandMusicDir: path.join(brandRoot, 'music'),
    brandCacheDir: path.join(brandRoot, 'cache'),
    globalBrandConfigFile: path.join(brandRoot, 'brand_config.json'),
  };

  await patchProjectBrandConfig(ctx, 'proj_alpha', { motionThemeId: 'terracotta_sand' });
  await patchProjectBrandConfig(ctx, 'proj_beta', { motionThemeId: 'slate_silver' });

  const alphaCfg = await readProjectBrandConfig(ctx, 'proj_alpha');
  const betaCfg = await readProjectBrandConfig(ctx, 'proj_beta');
  const globalRes = await readGlobalBrandConfig(ctx);

  assert.equal(alphaCfg.config.motionThemeId, 'terracotta_sand');
  assert.equal(betaCfg.config.motionThemeId, 'slate_silver');
  assert.equal(
    globalRes.config.motionThemeId,
    undefined,
    'Global brand_config.json must NEVER store project motionThemeId'
  );

  // 5) Verify buildTimelineJson emits motionThemeId when supplied
  const samplePayload = buildTimelineJson(
    'input.mp3',
    60,
    0.0025,
    [],
    false,
    DEFAULT_SUBTITLE_STYLE,
    false,
    [],
    DEFAULT_CHAPTER_TITLE_STYLE,
    [],
    undefined,
    'off',
    false,
    undefined,
    undefined,
    true,
    'subtle',
    true,
    true,
    'royal_copper'
  );
  assert.equal(samplePayload.motionThemeId, 'royal_copper');

  // 6) Verify domain-based automatic suggestion works universally
  const suggested = suggestMotionThemeForProject('gobeklitepe_belgeseli');
  assert.ok((MOTION_THEME_IDS as readonly string[]).includes(suggested));

  console.log('✓ [2] 5-Broadcast Theme Selector pill, 3x refresh banner & project-isolated storage verified');
}

async function testLocalQaOneClickSilenceAlign(): Promise<void> {
  const modalSrc = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src/components/QualityAuditModal.tsx'),
    'utf8'
  );
  const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf8');
  const auditorSrc = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'server/qualityAuditor.ts'),
    'utf8'
  );

  assert.ok(
    modalSrc.includes('🧲 Sessizliğe Hizala (0 Kota)') &&
      modalSrc.includes('isChapterCutMidWordIssue') &&
      modalSrc.includes('getChapterCutSuggestedSec') &&
      modalSrc.includes('alignQaChapterCutApi'),
    'QualityAuditModal must include 1-click "🧲 Sessizliğe Hizala (0 Kota)" action for chapter_cut_mid_word findings'
  );

  assert.ok(
    serverSrc.includes("app.post('/api/qa/align-chapter-cut'"),
    'server.ts must expose POST /api/qa/align-chapter-cut'
  );

  assert.ok(
    auditorSrc.includes("issueCode: 'chapter_cut_mid_word'") &&
      auditorSrc.includes('suggestedSec:'),
    'qualityAuditor.ts must tag chapter-cut mid-speech findings with issueCode & suggestedSec'
  );

  console.log('✓ [3] Local QA 1-click "🧲 Sessizliğe Hizala (0 Kota)" action & server endpoint verified');
}

async function testOfflineManualV492(): Promise<void> {
  const manualPath = path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
  assert.ok(fs.existsSync(manualPath), 'Offline user manual must exist');
  const html = await fsp.readFile(manualPath, 'utf8');

  assert.equal(/https?:\/\//i.test(html), false, 'Offline manual must have 0 external http(s):// CDN URLs');

  const svgMatches = html.match(/<svg\b/gi) || [];
  assert.ok(
    svgMatches.length >= 9,
    `Offline manual must preserve >= 9 inline <svg> illustrations (found ${svgMatches.length})`
  );

  for (const token of ['v4.9.2', 'v4.9.1', 'v4.9.0', 'v4.8.2', '(00:23)']) {
    assert.ok(html.includes(token), `Offline manual must contain mandatory marker "${token}"`);
  }

  for (const phrase of ['silencedetect', 'Sessizliğe Hizala', 'Motion Engine v6.1', 'countUp']) {
    assert.ok(html.includes(phrase), `Offline manual v4.9.2 notes must document "${phrase}"`);
  }

  console.log(`✓ [4] Offline manual v4.9.2 verified (0 CDN, ${svgMatches.length} inline <svg>, all required tags intact)`);
}

async function testServerGuardrailsPreserved(): Promise<void> {
  const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf8');
  assert.ok(
    serverSrc.includes("const BRAND_INTRO_CACHE_VERSION = 'v4.8.2';"),
    "server.ts must preserve BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"
  );
  assert.ok(
    serverSrc.includes('allowFlashFallback: false'),
    'server.ts must preserve allowFlashFallback: false rule'
  );
  console.log("✓ [5] server.ts guardrails (BRAND_INTRO_CACHE_VERSION = 'v4.8.2', allowFlashFallback: false) verified");
}

async function main(): Promise<void> {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v492_phase2_'));
  try {
    await testStep1SimplificationAndServerAudio();
    await testFiveThemeSelectorAndProjectIsolation(tmpRoot);
    await testLocalQaOneClickSilenceAlign();
    await testOfflineManualV492();
    await testServerGuardrailsPreserved();
    console.log('\n✅ ALL v4.9.2 Phase 2 UX & Contract Tests PASSED (0 live LLM calls, temp cleaned).');
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('❌ v4.9.2 Phase 2 test suite failed:', err);
  process.exit(1);
});
