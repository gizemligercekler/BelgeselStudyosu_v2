/**
 * Belgesel Stüdyosu v4.8.3 — İzole Doğrulama Test Paketi
 * - 0 canlı LLM/API çağrısı
 * - Yalnızca os.tmpdir() geçici çalışma alanı kullanır ve finally bloğunda temizler
 * - projects/gobeklitepe_belgeseli/ ve media-library/ klasörlerine ASLA dokunmaz
 *
 * Doğrulananlar:
 *  (a) TopBar.tsx (+ App.tsx): `+ Yeni Proje Başlat` akışının boş isimle isimsiz çalışma alanı
 *      açmaması, odaklanan kompakt proje adı modalı (`Yeni Belgesel Proje Adı`, `ör. baal_belgeseli`,
 *      `Projeyi Oluştur ve Başlat`, `ESC` / `İptal`, boş isim doğrulama uyarısı) ve Türkçe karakterleri
 *      otomatik temiz slug'a çeviren canlı `projects/<slug>/` klasör önizlemesi.
 *  (b) Step1Upload.tsx + App.tsx + StandaloneTranscriber.tsx:
 *      - `Gelişmiş / Manuel Dosya İçe Aktar` akordiyonunun varsayılan kapalı (`useState(false)`) olması,
 *      - Yalnızca ses yüklü + 0 manuel görselde `"Lütfen sağ kutudan en az 1 sıralı görsel yükleyin"`
 *        engeline takılmaması, doğru alt özet ve `✨ Transkript Çıkar ve YZ Planına Geç` düğmesiyle
 *        `handleEnsureProjectSlug()` sonrası ses dosyasını önceden bağlı (`incomingAudioHandoff`) olarak
 *        Transkript & Plan Stüdyosu'na geçirmesi,
 *      - `> 0` manuel görsel veya `.SRT`/`.TXT` yüklendiğinde eski klasik eşleştirme yolunun korunması.
 *  (c) docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html: `v4.8.3` + `v4.8.2` (`brand_intro`) sürüm notları,
 *      `Transkript Çıkar ve YZ Planına Geç` Adım 1 kartı, 8 inline `<svg>` ve 0 harici CDN/URL.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizeSlugClient } from '../src/utils/sceneMediaMeta.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

async function testTopBarNewProjectPromptFlow(tmpRoot: string): Promise<void> {
  // 1) Turkish character -> clean slug preview conversion verification
  assert.equal(sanitizeSlugClient('Baal Belgeseli'), 'baal_belgeseli');
  assert.equal(sanitizeSlugClient('Göbeklitepe Çığlığı — Şanlıurfa'), 'gobeklitepe_cigligi_sanliurfa');
  assert.equal(sanitizeSlugClient('İştar ve Sümer Öğretisi'), 'istar_ve_sumer_ogretisi');
  assert.equal(sanitizeSlugClient('baal_belgeseli'), 'baal_belgeseli');

  // Record simulated folder preview snapshot inside os.tmpdir() to verify isolated workspace usage
  const previewRecordPath = path.join(tmpRoot, 'new_project_slug_preview.json');
  await fsp.writeFile(
    previewRecordPath,
    JSON.stringify({
      input: 'Baal Belgeseli — İştar',
      previewPath: `projects/${sanitizeSlugClient('Baal Belgeseli — İştar')}/`,
    }),
    'utf8'
  );
  const savedPreview = JSON.parse(await fsp.readFile(previewRecordPath, 'utf8'));
  assert.equal(savedPreview.previewPath, 'projects/baal_belgeseli_istar/');

  // 2) TopBar.tsx modal & empty-name protection verification
  const topBarSrc = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src/components/TopBar.tsx'),
    'utf8'
  );

  // Must NOT contain legacy optional-blank-title pattern
  assert.equal(
    topBarSrc.includes('boş bırakılabilir'),
    false,
    'TopBar must NOT keep legacy "boş bırakılabilir" silent empty-project input'
  );
  assert.equal(
    topBarSrc.includes('onStartNewProject(trimmed || undefined)'),
    false,
    'TopBar must NEVER call onStartNewProject with undefined/empty title'
  );

  // Must open compact autofocused name modal with exact label, placeholder, live preview & validation
  assert.ok(topBarSrc.includes('handleOpenNewProjectModal'), 'TopBar must open name prompt modal on + Yeni Proje Başlat');
  assert.ok(topBarSrc.includes('Yeni Belgesel Proje Adı'), 'Modal must display label "Yeni Belgesel Proje Adı"');
  assert.ok(topBarSrc.includes('placeholder="ör. baal_belgeseli"'), 'Modal input must have placeholder "ör. baal_belgeseli"');
  assert.ok(topBarSrc.includes('autoFocus'), 'Modal input must autofocus on open');
  assert.ok(topBarSrc.includes('sanitizeSlugClient'), 'Modal must convert Turkish chars to live clean slug');
  assert.ok(
    topBarSrc.includes("projects/{previewNewProjectSlug || '<slug>'}/"),
    'Modal must display live projects/<slug>/ folder preview'
  );
  assert.ok(topBarSrc.includes('Projeyi Oluştur ve Başlat'), 'Modal must include "Projeyi Oluştur ve Başlat" submit button');
  assert.ok(topBarSrc.includes('if (!cleanName)'), 'Submit handler must reject empty names and keep focus in input');
  assert.ok(topBarSrc.includes('newProjectInputRef.current?.focus()'), 'Empty submit must keep focus on project name input');
  assert.ok(topBarSrc.includes("e.key === 'Escape'"), 'Modal must close safely on Escape');
  assert.ok(topBarSrc.includes('İptal'), 'Modal must include İptal cancel button');

  // 3) App.tsx handleStartNewProject must also refuse empty titles
  const appSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'src/App.tsx'), 'utf8');
  assert.ok(
    appSrc.includes('const handleStartNewProject = async (projectTitle: string)') &&
      appSrc.includes('if (!trimmedTitle)'),
    'App.tsx handleStartNewProject must require a non-empty projectTitle and never open an unnamed blank workspace'
  );

  console.log('✓ [a] TopBar + Yeni Proje Başlat autofocus modal, live projects/<slug>/ preview & empty-name guard OK');
}

async function testStep1ZeroImageAutonomousFlow(): Promise<void> {
  const step1Src = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src/components/Step1Upload.tsx'),
    'utf8'
  );
  const appSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'src/App.tsx'), 'utf8');
  const transcriberSrc = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src/components/StandaloneTranscriber.tsx'),
    'utf8'
  );

  // 1) Advanced / Manual File Import accordion MUST default to closed (false) (v4.9.2 simplified Step 1)
  assert.ok(
    step1Src.includes('const [showAdvancedManualImport, setShowAdvancedManualImport] = useState(false);'),
    'Step1Upload Advanced / Manual File Import drawer must default to false (closed)'
  );
  assert.ok(
    step1Src.includes('Gelişmiş / Manuel Dosya İçe Aktar (.SRT, .TXT)'),
    'Step1Upload must retain the simplified collapsible Advanced / Manual File Import (.SRT, .TXT) label'
  );
  assert.equal(
    step1Src.includes('Sıralı Belgesel Görselleri'),
    false,
    'v4.9.2 Step1Upload must no longer render legacy manual "Sıralı Belgesel Görselleri" dropzone'
  );

  // 2) Autonomous 0-image audio-only mode copy & CTA in Step1Upload.tsx
  assert.ok(
    step1Src.includes('isAutonomousAudioOnlyMode'),
    'Step1Upload must detect 0-image audio-only autonomous mode'
  );
  assert.ok(
    step1Src.includes('Deepgram nova-3 ile otomatik Türkçe transkript ve YZ sahne planı'),
    'Step1Upload must show the clean Deepgram nova-3 summary text in 0-image audio-only mode'
  );
  assert.ok(
    step1Src.includes('✨ Transkript Çıkar ve YZ Planına Geç'),
    'Step1Upload hero button must read "✨ Transkript Çıkar ve YZ Planına Geç" in 0-image audio-only mode'
  );

  // 3) Optional .SRT / .TXT manual import actions remain intact
  assert.ok(
    step1Src.includes('Hazır .SRT ile YZ Planına Geç') &&
      step1Src.includes('Süre Planı (.TXT) ile Devam Et'),
    'Step1Upload must keep clean action labels when manual .SRT/.TXT are attached'
  );

  // 4) App.tsx handleStartProcess MUST NOT block 0-image audio-only start with legacy error
  assert.equal(
    appSrc.includes('Lütfen sağ kutudan en az 1 sıralı görsel yükleyin.'),
    false,
    'App.tsx must NEVER trigger the legacy "Lütfen sağ kutudan en az 1 sıralı görsel yükleyin." error'
  );
  assert.ok(
    appSrc.includes('(audioFile || canUseServerAudio) &&') &&
      appSrc.includes('images.length === 0 &&') &&
      appSrc.includes('srtSegments.length === 0 &&') &&
      appSrc.includes('timingPlanEntries.length === 0'),
    'App.tsx handleStartProcess must branch cleanly for 0-image audio-only (and server audio) autonomous start'
  );
  assert.ok(
    appSrc.includes('const ensuredSlug = await handleEnsureProjectSlug();'),
    'Autonomous Step 1 start must ensure active project folder via handleEnsureProjectSlug'
  );
  assert.ok(
    appSrc.includes('setTranscribeAudioHandoff({') &&
      appSrc.includes("setActiveView('transcribe')") &&
      appSrc.includes('incomingAudioHandoff={transcribeAudioHandoff}'),
    'App.tsx must pass pre-attached Step 1 audio to StandaloneTranscriber and switch to transcribe view'
  );
  assert.ok(
    appSrc.includes('alignImagesWithTranscript('),
    'App.tsx must preserve the classic sequential image matching pipeline when images.length > 0'
  );

  // 5) StandaloneTranscriber accepts incomingAudioHandoff without forcing re-selection
  assert.ok(
    transcriberSrc.includes('export interface IncomingTranscribeAudioHandoff') &&
      transcriberSrc.includes('incomingAudioHandoff = null') &&
      transcriberSrc.includes('lastHandoffNonceRef') &&
      transcriberSrc.includes('handleStartTranscribe(incomingFile)'),
    'StandaloneTranscriber must accept pre-attached audio handoff and support automatic Deepgram start'
  );

  console.log('✓ [b] Step1Upload 0-image autonomous start + pre-attached audio handoff + legacy manual fallback OK');
}

async function testOfflineManualV483(): Promise<void> {
  const manualPath = path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
  assert.ok(fs.existsSync(manualPath), 'Offline manual must exist');
  const html = await fsp.readFile(manualPath, 'utf8');

  assert.ok(html.includes('v4.8.3'), 'Manual must declare v4.8.3');
  assert.ok(html.includes('v4.8.2'), 'Manual version history must document v4.8.2');
  assert.ok(
    html.includes('brand_intro') && html.includes('0 geçiş kararması'),
    'Manual v4.8.2 entry must describe brand_intro ending black veil removal (0 geçiş kararması)'
  );
  assert.ok(
    html.includes('Transkript Çıkar ve YZ Planına Geç'),
    'Manual Step 1 card must display updated hero button text "Transkript Çıkar ve YZ Planına Geç"'
  );
  assert.ok(
    html.includes('+ Yeni Proje Başlat'),
    'Manual must document the + Yeni Proje Başlat automatic project name prompt'
  );

  const svgMatches = html.match(/<svg\b/gi) || [];
  assert.ok(
    svgMatches.length >= 8,
    `Manual must preserve at least 8 inline <svg> illustrations (found ${svgMatches.length})`
  );

  assert.equal(
    /https?:\/\//i.test(html),
    false,
    'Offline manual must contain ZERO external http(s):// CDN URLs'
  );

  console.log(`✓ [c] Offline manual v4.8.3 + v4.8.2 history OK (${svgMatches.length} inline SVGs, 0 CDN URLs)`);
}

async function main(): Promise<void> {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v483_test_'));
  try {
    await testTopBarNewProjectPromptFlow(tmpRoot);
    await testStep1ZeroImageAutonomousFlow();
    await testOfflineManualV483();
    console.log('\n✅ ALL v4.8.3 Step 1 Autonomous Start & New Project Prompt Tests PASSED (0 live LLM calls, temp cleaned).');
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('❌ v4.8.3 test suite failed:', err);
  process.exit(1);
});
