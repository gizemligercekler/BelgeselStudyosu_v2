/**
 * v4.7.7 Isolated Verification Test Suite (0 Live LLM Calls, os.tmpdir() only)
 *
 * Verifies:
 *  (a) Real SFX library discovery (`scanSfxLibraryFiles`) & safe preview path confinement
 *      (`resolveSafeSfxPreviewPath`) — real audio files discovered, `../` / absolute /
 *      non-audio / escaping symlinks blocked, and `/api/sfx-library` + `/api/sfx-preview`
 *      routes wired in `server.ts`.
 *  (b) Auto Event-SFX preview (`computeAutoSfxPlanPreview`) honors kabartma/taş/dikilitaş/anıt
 *      negative shield while matching live narration accurately.
 *  (c) `TopBar.tsx` overlap protection, bidirectional preview↔scene scroll wiring in
 *      `Step2Timeline.tsx`, and minimalist `SceneSfxPopover.tsx` integration.
 *  (d) `runDeterministicPreAudit` (`⚡ Hızlı Lokal Ön-Tarama`) passes/merges full timeline +
 *      narration audio info identically to `auditRenderedOutputMp4` (`🔄 Final MP4 Ölç`) so
 *      `Duraklama OK` is always consistent, and `docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html`
 *      is bumped to `v4.7.7` with 0 external CDN links.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  scanSfxLibraryFiles,
  resolveSafeSfxPreviewPath,
  computeAutoSfxPlanPreview,
} from './sceneSfxLibrary.ts';
import {
  auditRenderedOutputMp4,
  runDeterministicPreAudit,
  type AuditTimelineDocument,
} from './qualityAuditor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function runFfmpeg(args: string[]): void {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
  });
}

async function testSfxLibraryAndSecurity(tmpRoot: string): Promise<void> {
  const sfxRoot = path.join(tmpRoot, 'sfx-library');
  const outsideDir = path.join(tmpRoot, 'outside-secret');
  await fsp.mkdir(path.join(sfxRoot, 'events'), { recursive: true });
  await fsp.mkdir(path.join(sfxRoot, 'vulture_hawk'), { recursive: true });
  await fsp.mkdir(path.join(sfxRoot, 'ambience'), { recursive: true });
  await fsp.mkdir(outsideDir, { recursive: true });

  const realVulture = path.join(sfxRoot, 'vulture_hawk', 'vulture.mp3');
  const realThunder = path.join(sfxRoot, 'events', 'thunder.wav');
  const realWind = path.join(sfxRoot, 'ambience', 'desert_wind.ogg');
  const fakeTxt = path.join(sfxRoot, 'events', 'readme.txt');
  const emptyMp3 = path.join(sfxRoot, 'events', 'empty.mp3');
  const outsideAudio = path.join(outsideDir, 'secret.mp3');

  await fsp.writeFile(realVulture, Buffer.from('ID3-vulture-audio-bytes'));
  await fsp.writeFile(realThunder, Buffer.from('RIFF-thunder-audio-bytes'));
  await fsp.writeFile(realWind, Buffer.from('OggS-wind-audio-bytes'));
  await fsp.writeFile(fakeTxt, 'not audio');
  await fsp.writeFile(emptyMp3, Buffer.alloc(0));
  await fsp.writeFile(outsideAudio, Buffer.from('ID3-outside-secret'));

  // Attempt symlink escaping sfx-library
  const escapeLink = path.join(sfxRoot, 'events', 'escape.mp3');
  try {
    await fsp.symlink(outsideAudio, escapeLink);
  } catch {
    // Symlink creation may require privileges on some environments; skip symlink check if unsupported
  }

  const items = await scanSfxLibraryFiles(sfxRoot);
  const relPaths = items.map((i) => i.relPath);
  assert.ok(relPaths.includes('vulture_hawk/vulture.mp3'), 'Should discover vulture_hawk/vulture.mp3');
  assert.ok(relPaths.includes('events/thunder.wav'), 'Should discover events/thunder.wav');
  assert.ok(relPaths.includes('ambience/desert_wind.ogg'), 'Should discover ambience/desert_wind.ogg');
  assert.ok(!relPaths.includes('events/readme.txt'), 'Non-audio files must be excluded');
  assert.ok(!relPaths.includes('events/empty.mp3'), 'Zero-byte files must be excluded');
  assert.ok(!relPaths.includes('events/escape.mp3'), 'Escaping symlink must be excluded');

  // Safe preview resolution
  const okRes = await resolveSafeSfxPreviewPath(sfxRoot, 'vulture_hawk/vulture.mp3');
  assert.equal(okRes.ok, true, 'Valid relative SFX path must resolve');
  if (okRes.ok) {
    assert.equal(okRes.mimeType, 'audio/mpeg');
    assert.equal(okRes.relPath, 'vulture_hawk/vulture.mp3');
  }

  // Traversal, absolute, null byte, non-audio, symlink attacks must all be rejected
  const attackPaths = [
    '../outside-secret/secret.mp3',
    'events/../../outside-secret/secret.mp3',
    outsideAudio,
    '/etc/passwd',
    'C:\\Windows\\System32\\cmd.exe',
    'events/readme.txt',
    'events/vulture.mp3\0.wav',
    'events/escape.mp3',
    'events/missing_file.mp3',
  ];
  for (const bad of attackPaths) {
    const res = await resolveSafeSfxPreviewPath(sfxRoot, bad);
    assert.equal(res.ok, false, `Unsafe or invalid preview path must be rejected: ${bad}`);
  }

  // Verify server.ts registers the new endpoints
  const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf8');
  assert.ok(serverSrc.includes("app.get('/api/sfx-library'"), 'server.ts must define GET /api/sfx-library');
  assert.ok(serverSrc.includes("app.get('/api/sfx-preview'"), 'server.ts must define GET /api/sfx-preview');
  assert.ok(serverSrc.includes("app.post('/api/sfx-plan-preview'"), 'server.ts must define POST /api/sfx-plan-preview');

  console.log('✓ [a] SFX library discovery + path-traversal/symlink confinement + server routes OK');
}

async function testAutoSfxPreviewShield(tmpRoot: string): Promise<void> {
  const sfxRoot = path.join(tmpRoot, 'sfx-library');
  const scenes = [
    {
      id: 'sc-1',
      orderNumber: 1,
      startSec: 0,
      durationSec: 10,
      title: 'Dikilitaş Üzerindeki Akbaba Kabartması',
      narration: 'T biçimli dikilitaş üzerindeki akbaba kabartması ve taş motifleri inceleniyor.',
      mediaType: 'ai_image',
    },
    {
      id: 'sc-2',
      orderNumber: 2,
      startSec: 12,
      durationSec: 12,
      title: 'İnfografik Akbaba Şeması',
      narration: 'Bu diyagramda akbaba simgesi ve sembolik ritüel anlatılıyor.',
      mediaType: 'motion_graphic',
    },
    {
      id: 'sc-3',
      orderNumber: 3,
      startSec: 30,
      durationSec: 15,
      title: 'Bozkırın Üstünde',
      narration: 'Gökyüzünde akbabalar süzülüyor ve rüzgâr ovada uğulduyor.',
      mediaType: 'ai_image',
    },
    {
      id: 'sc-4',
      orderNumber: 4,
      startSec: 90,
      durationSec: 12,
      title: 'Fırtına Gecesi',
      narration: 'Gece gök gürültüsü ve şimşekler vadiyi aydınlattı.',
      mediaType: 'ai_image',
    },
  ];

  const plan = await computeAutoSfxPlanPreview({ sfxRootDir: sfxRoot, scenes });
  assert.equal(plan.length, 4);

  // Scene 1: blocked by kabartma/dikilitaş/taş negative shield
  assert.equal(plan[0].kind, 'none', 'Stone relief vulture scene must NOT trigger auto vulture SFX');
  assert.equal(plan[0].blockedByDepictionShield, true, 'Scene 1 should record depiction shield block');

  // Scene 2: blocked by infographic/diyagram/simge shield
  assert.equal(plan[1].kind, 'none', 'Infographic diagram vulture scene must NOT trigger auto SFX');
  assert.equal(plan[1].blockedByDepictionShield, true, 'Scene 2 should record depiction shield block');

  // Scene 3: genuine live narration matches vulture
  assert.equal(plan[2].kind, 'event_sfx', 'Live soaring vulture narration must match auto Event-SFX');
  assert.equal(plan[2].concept, 'vulture');
  assert.equal(plan[2].relPath, 'vulture_hawk/vulture.mp3');

  // Scene 4: after 45s cooldown, thunder matches
  assert.equal(plan[3].kind, 'event_sfx', 'Thunder narration after cooldown must match');
  assert.equal(plan[3].concept, 'thunder');
  assert.equal(plan[3].relPath, 'events/thunder.wav');

  console.log('✓ [b] Auto SFX preview obeys kabartma/taş/dikilitaş/infografik negative shield & matches live cues OK');
}

async function testUiAndTopBarWiring(): Promise<void> {
  const topBarSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'src/components/TopBar.tsx'), 'utf8');
  assert.ok(
    topBarSrc.includes('max-w-[150px]') &&
      topBarSrc.includes('lg:max-w-[210px]') &&
      topBarSrc.includes('truncate'),
    'TopBar project switcher must truncate cleanly'
  );
  assert.ok(topBarSrc.includes('hidden 2xl:inline'), 'TopBar Kılavuz label must collapse at narrower widths');
  assert.ok(topBarSrc.includes('title="Kullanım Kılavuzu"'), 'TopBar Kılavuz button must expose tooltip');
  assert.ok(topBarSrc.includes('min-w-0') && topBarSrc.includes('shrink-0'), 'TopBar must enforce min-w-0 & shrink-0');

  const step2Src = await fsp.readFile(path.join(BELGESELCI_ROOT, 'src/components/Step2Timeline.tsx'), 'utf8');
  assert.ok(
    step2Src.includes('data-testid="preview-active-scene-badge"'),
    'Step2Timeline preview scene overlay must be a clickable badge button'
  );
  assert.ok(
    step2Src.includes('title="Sahne planında bu sahneye git"'),
    'Preview badge must show exact Turkish tooltip'
  );
  assert.ok(
    step2Src.includes('scrollToTimelineSceneCard') && step2Src.includes("block: 'center'"),
    'Preview badge click must smoothly scroll to timeline scene card'
  );
  assert.ok(
    step2Src.includes('data-scene-id={scene.id}'),
    'Timeline scene cards must expose data-scene-id'
  );
  assert.ok(
    step2Src.includes('scrollToPreviewPlayer') && step2Src.includes("block: 'start'"),
    'Scene card play button must smoothly scroll up to preview player'
  );
  assert.ok(
    step2Src.includes('<SceneSfxPopover'),
    'Step2Timeline scene cards must render compact SceneSfxPopover'
  );

  const popoverSrc = await fsp.readFile(
    path.join(BELGESELCI_ROOT, 'src/components/SceneSfxPopover.tsx'),
    'utf8'
  );
  assert.ok(popoverSrc.includes("Bu Sahnede Otomatik SFX'i Sustur"), 'Popover must include mute toggle');
  assert.ok(popoverSrc.includes('Varsayılana Dön'), 'Popover must include reset action');
  assert.ok(popoverSrc.includes("e.key === 'Escape'"), 'Popover must close on Escape');

  console.log('✓ [c] TopBar overlap guard + bidirectional preview↔scene scroll + SceneSfxPopover wiring OK');
}

async function testPreAuditDuraklamaParityAndManual(tmpRoot: string): Promise<void> {
  const projDir = path.join(tmpRoot, 'proj_duraklama');
  await fsp.mkdir(projDir, { recursive: true });

  // 1) Create a 6.0s raw narration WAV (input.wav)
  const rawAudioPath = path.join(projDir, 'input.wav');
  runFfmpeg([
    '-f', 'lavfi',
    '-i', 'sine=frequency=440:duration=6.0',
    '-ar', '48000',
    '-ac', '2',
    rawAudioPath,
  ]);

  // 2) Create a 13.0s final MP4 (6.0s narration + 3.0s intro + 1× 4.0s chapter 2 pause = 13.0s)
  const mp4Path = path.join(projDir, 'belgesel_1080p.mp4');
  runFfmpeg([
    '-f', 'lavfi',
    '-i', 'color=c=0x1e293b:s=320x180:r=30:d=13.0',
    '-f', 'lavfi',
    '-i', 'sine=frequency=440:duration=13.0',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-shortest',
    mp4Path,
  ]);

  // 3) Full timeline.json on disk (with intro 3.0s + 2 chapters with 4.0s chapter pause)
  const diskTimeline: AuditTimelineDocument = {
    projectTitle: 'Duraklama Test Belgeseli',
    audioFile: 'input.wav',
    chapterPauseSec: 4.0,
    brandPackaging: {
      introEnabled: true,
      introSec: 3.0,
      outroEnabled: false,
      musicEnabled: false,
    },
    chapterTitles: [
      { title: 'Bölüm 1: Giriş', startSec: 0 },
      { title: 'Bölüm 2: Gelişme', startSec: 3.0 },
    ],
    scenes: [
      { id: 's1', orderNumber: 1, title: 'Sahne 1', startSec: 0, durationSec: 3, mediaType: 'ai_image', matchedExcerpt: 'Başlangıç.' },
      { id: 's2', orderNumber: 2, title: 'Sahne 2', startSec: 3, durationSec: 3, mediaType: 'ai_image', matchedExcerpt: 'İkinci bölüm.' },
    ],
  };
  await fsp.writeFile(path.join(projDir, 'timeline.json'), JSON.stringify(diskTimeline, null, 2), 'utf8');

  // 4) Direct Final MP4 Ölç call (no timeline param — loads disk timeline.json)
  const directAudit = await auditRenderedOutputMp4({ projectDir: projDir });
  assert.ok(Boolean(directAudit.filePath), 'Direct audit must find rendered MP4');
  assert.ok(
    directAudit.summaryTr.includes('Duraklama OK'),
    `Direct Final MP4 audit must contain 'Duraklama OK', got: ${directAudit.summaryTr}`
  );

  // 5) runDeterministicPreAudit called with a PARTIAL in-memory timeline (missing brandPackaging, chapterTitles, audioFile)
  const partialCallerTimeline: AuditTimelineDocument = {
    scenes: diskTimeline.scenes,
  };
  const preAudit = await runDeterministicPreAudit({
    projectDir: projDir,
    timeline: partialCallerTimeline,
    targetIndices: [0, 1],
    checkRenderedOutputMp4: true,
  });

  const preMp4 = preAudit.productionAudit.renderedMp4;
  assert.ok(preMp4 && Boolean(preMp4.filePath), 'Pre-audit must include renderedMp4 summary');
  assert.ok(
    preMp4.summaryTr.includes('Duraklama OK'),
    `runDeterministicPreAudit must report 'Duraklama OK' identically to Final MP4 Ölç, got: ${preMp4.summaryTr}`
  );
  const directPauseCheck = directAudit.checks.find((c) => c.id === 'pause_budget');
  const prePauseCheck = preMp4.checks.find((c) => c.id === 'pause_budget');
  assert.equal(prePauseCheck?.status, 'ok', 'Pre-audit pause_budget check must be ok');
  assert.equal(prePauseCheck?.status, directPauseCheck?.status, 'Pause budget status must match 100%');

  // 6) Verify offline manual is v4.7.7 and 0-CDN
  const manualPath = path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
  const manualHtml = await fsp.readFile(manualPath, 'utf8');
  assert.ok(manualHtml.includes('v4.7.7'), 'Offline manual must declare v4.7.7');
  assert.ok(
    manualHtml.includes('Önizleme↔Sahne') && manualHtml.includes('🔊 SFX'),
    'Offline manual must document bidirectional preview↔scene scroll and per-scene SFX controls'
  );
  assert.ok(
    !/<(?:script|link)\b[^>]+(?:src|href)\s*=\s*["']https?:\/\//i.test(manualHtml),
    'Offline manual must have 0 external CDN <script> or <link> references'
  );

  console.log('✓ [d] runDeterministicPreAudit Duraklama OK parity + offline v4.7.7 0-CDN manual OK');
}

async function main(): Promise<void> {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v477_test_'));
  try {
    await testSfxLibraryAndSecurity(tmpRoot);
    await testAutoSfxPreviewShield(tmpRoot);
    await testUiAndTopBarWiring();
    await testPreAuditDuraklamaParityAndManual(tmpRoot);
    console.log('\n✅ ALL v4.7.7 TypeScript tests PASSED (0 live LLM calls, temp cleaned).');
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('❌ v4.7.7 TypeScript test FAILED:', err);
  process.exit(1);
});
