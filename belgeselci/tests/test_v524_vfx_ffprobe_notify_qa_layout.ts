/**
 * Belgesel Stüdyosu v5.2.4 — Isolated 0-LLM Verification Suite:
 *  1. Windows `resolveFfprobeBinary` / `resolveFfmpegBinary` priority + `auditRenderedOutputMp4` honest diagnostics.
 *  2. `studioNotify.ts`: Pure PCM->WAV Data-URI background-tab chime generator (RIFF/WAVE integrity).
 *  3. `sfxMatcher.ts`: `detectSceneSfxVisualMismatch` honors `sfxLocked: true` & `ignoreUserCustomSfx` (`userApproved: true`).
 *  4. `motionThemes.ts` & `qualityAuditor.ts`: Strict HTML Auto-Heal idempotency (0 rewrite / 0 needsRerender on 2nd pass).
 *  5. `qualityAuditor.ts`: Local QA scan live per-scene progress (`mode: 'local'`, `scannedCount`, `totalScenes`, `percent`, `elapsedSec`, `stageLabelTr`).
 *  6. UI/Source Shields: All 6 VFX unlocked on every scene type, cinematic `god_rays`, split QA buttons (`activeAuditMode`), wide 1680px desktop layout, enlarged 16:9 thumbnails, offline manual shields.
 *
 * Strictly isolated under `os.tmpdir()`, 0 live LLM calls, cleaned up in `finally`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  auditRenderedOutputMp4,
  normalizeHtmlForIdempotentDiff,
  resolveFfmpegBinary,
  resolveFfprobeBinary,
  runQualityAudit,
  runZeroClickSafeAutoHeal,
} from '../server/qualityAuditor';
import { rethemeAndSharpenCustomHtml } from '../server/motionThemes';
import { detectSceneSfxVisualMismatch } from '../src/utils/sfxMatcher';
import { generateChimeWavDataUri } from '../src/utils/studioNotify';
import { resolvePreviewAtmosphereProfiles } from '../src/components/CinemaVfxPreviewOverlay';
import type { QualityAuditProgress } from '../src/types/editor';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

async function main(): Promise<void> {
  let passed = 0;
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v524_test_'));

  try {
    // -----------------------------------------------------------------------
    // 1. Windows ffprobe / ffmpeg binary resolver & honest MP4 audit diagnostics
    // -----------------------------------------------------------------------
    {
      const chocoFfprobe = 'C:\\ProgramData\\chocolatey\\bin\\ffprobe.exe';
      const customEnvFfprobe = 'D:\\Tools\\bin\\ffprobe.exe';
      const siblingFfmpeg = 'E:\\CustomFfmpeg\\bin\\ffmpeg.exe';
      const siblingFfprobe = 'E:\\CustomFfmpeg\\bin\\ffprobe.exe';

      // Priority 1: explicit FFPROBE_PATH env var
      const r1 = resolveFfprobeBinary({
        platform: 'win32',
        env: { FFPROBE_PATH: customEnvFfprobe },
        existsFn: (p: string) => p === customEnvFfprobe,
      });
      assert.equal(r1, customEnvFfprobe, 'FFPROBE_PATH env var must win first');

      // Priority 2: sibling ffprobe.exe next to FFMPEG_PATH
      const r2 = resolveFfprobeBinary({
        platform: 'win32',
        env: { FFMPEG_PATH: siblingFfmpeg },
        existsFn: (p: string) => p === siblingFfmpeg || p === siblingFfprobe,
      });
      assert.equal(r2, siblingFfprobe, 'Sibling ffprobe.exe next to FFMPEG_PATH must be resolved');

      // Priority 3: Chocolatey common Windows install path
      const r3 = resolveFfprobeBinary({
        platform: 'win32',
        env: {},
        existsFn: (p: string) => p === chocoFfprobe,
      });
      assert.equal(r3, chocoFfprobe, 'Chocolatey ffprobe.exe path must be auto-discovered on Windows');

      // Priority 4: resolveFfmpegBinary discovers Chocolatey ffmpeg.exe too
      const chocoFfmpeg = 'C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe';
      const r4 = resolveFfmpegBinary({
        platform: 'win32',
        env: {},
        existsFn: (p: string) => p === chocoFfmpeg,
      });
      assert.equal(r4, chocoFfmpeg, 'Chocolatey ffmpeg.exe path must be auto-discovered on Windows');

      // Honest diagnostic when ffprobe fails with non-zero code & stderr
      const fakeProj = path.join(tmpRoot, 'proj_mp4_diag');
      await fsp.mkdir(fakeProj, { recursive: true });
      const fakeMp4 = path.join(fakeProj, 'belgesel_1080p.mp4');
      await fsp.writeFile(fakeMp4, Buffer.from('000000206674797069736f6d', 'hex'));

      const failAudit = await auditRenderedOutputMp4({
        projectDir: fakeProj,
        probeRunner: async () => ({
          code: 1,
          stdout: Buffer.alloc(0),
          stderr: 'Invalid data found when processing input: moov atom not found',
        }),
      });
      assert.equal(failAudit.status, 'skipped');
      assert.equal(failAudit.fileName, 'belgesel_1080p.mp4');
      assert.ok(
        String(failAudit.reason || '').includes('code=1') &&
          String(failAudit.reason || '').includes('moov atom not found'),
        `Failed ffprobe must surface real exit code & stderr, got: ${failAudit.reason}`
      );

      // Successful mocked ffprobe + loudness audit
      const okAudit = await auditRenderedOutputMp4({
        projectDir: fakeProj,
        probeRunner: async () => ({
          code: 0,
          stdout: Buffer.from(
            JSON.stringify({
              format: { duration: '120.0' },
              streams: [
                { codec_type: 'video', width: 1920, height: 1080, duration: '120.0' },
                { codec_type: 'audio', duration: '120.0' },
              ],
            }),
            'utf-8'
          ),
          stderr: '',
        }),
        loudnessRunner: async () => ({
          code: 0,
          stdout: Buffer.alloc(0),
          stderr: 'Integrated loudness:\n  I:         -14.2 LUFS\n  True peak:\n  Peak:      -1.2 dBFS\n',
        }),
      });
      assert.equal(okAudit.status, 'ok');
      assert.equal(okAudit.videoDurationSec, 120);
      assert.equal(okAudit.audioDurationSec, 120);
      assert.equal(okAudit.integratedLufs, -14.2);
      assert.equal(okAudit.truePeakDbtp, -1.2);

      console.log('✓ [1/6] Windows ffprobe/ffmpeg çözümleyici + dürüst Final MP4 teşhisi');
      passed++;
    }

    // -----------------------------------------------------------------------
    // 2. Pure PCM->WAV Data-URI background-tab audio chime generator
    // -----------------------------------------------------------------------
    {
      for (const kind of ['success', 'warning', 'error', 'silent'] as const) {
        const uri = generateChimeWavDataUri(kind);
        assert.ok(uri.startsWith('data:audio/wav;base64,'), `${kind} URI must be data:audio/wav;base64`);
        const raw = Buffer.from(uri.slice('data:audio/wav;base64,'.length), 'base64');
        assert.equal(raw.subarray(0, 4).toString('ascii'), 'RIFF', `${kind} WAV must start with RIFF`);
        assert.equal(raw.subarray(8, 12).toString('ascii'), 'WAVE', `${kind} WAV must contain WAVE header`);
        assert.equal(raw.subarray(12, 16).toString('ascii'), 'fmt ', `${kind} WAV must contain fmt chunk`);
        assert.equal(raw.subarray(36, 40).toString('ascii'), 'data', `${kind} WAV must contain data chunk`);
        assert.ok(raw.length > 44, `${kind} WAV must have non-empty PCM samples`);
      }
      console.log('✓ [2/6] Arka sekme saf PCM→WAV Data-URI bildirim zili (RIFF/WAVE doğrulandı)');
      passed++;
    }

    // -----------------------------------------------------------------------
    // 3. User-approved (`sfxLocked: true` / `ignoreUserCustomSfx`) SFX shield
    // -----------------------------------------------------------------------
    {
      const dryScene = {
        orderNumber: 12,
        startSec: 40,
        durationSec: 8,
        cleanTitle: 'Ugarit Arşiv Tableti',
        narration: 'Katipler kil tabletlere çivi yazısıyla kayıt düşüyordu.',
        mediaType: 'ai_image',
        filename: 'scene_012.png',
        customSfx: { path: 'ambience/fire.mp3', volumeDb: -22 },
      };

      // Un-locked contradictory SFX is still caught by strict detector
      const unlockedCheck = detectSceneSfxVisualMismatch(dryScene);
      assert.equal(unlockedCheck.hasMismatch, true, 'Unlocked contradictory SFX must still be flagged');

      // Locked (`sfxLocked: true`) is user-approved -> NEVER a mismatch
      const lockedCheck = detectSceneSfxVisualMismatch({ ...dryScene, sfxLocked: true });
      assert.equal(lockedCheck.hasMismatch, false, 'sfxLocked: true must suppress SFX-visual mismatch');
      assert.equal(lockedCheck.userApproved, true);

      // Step3Export opt-in `ignoreUserCustomSfx: true` also respects explicit user customSfx
      const customApprovedCheck = detectSceneSfxVisualMismatch(dryScene, null, {
        ignoreUserCustomSfx: true,
      });
      assert.equal(customApprovedCheck.hasMismatch, false);
      assert.equal(customApprovedCheck.userApproved, true);

      console.log('✓ [3/6] Kullanıcı onaylı SFX (sfxLocked / customSfx) çelişki kalkanı');
      passed++;
    }

    // -----------------------------------------------------------------------
    // 4. Strict HTML Auto-Heal Idempotency (Fixes #47 / #109 infinite rewrite loop)
    // -----------------------------------------------------------------------
    {
      const dirtyHtmlCrlf = [
        '<!DOCTYPE html>',
        '<html lang="tr">',
        '<head><style>.card { transform: perspective(900px) rotateY(14deg); filter: blur(6px); color: #d99b26; }</style></head>',
        '<body><div class="card"><h1>FÜRAT Havzası</h1></div></body>',
        '</html>',
      ].join('\r\n');

      // Test idempotency across non-default theme + cultural motif + CRLF
      const pass1 = rethemeAndSharpenCustomHtml(dirtyHtmlCrlf, 'obsidian_crimson', 'custom_html', 'levant');
      const pass2 = rethemeAndSharpenCustomHtml(pass1, 'obsidian_crimson', 'custom_html', 'levant');
      const pass3 = rethemeAndSharpenCustomHtml(pass2, 'obsidian_crimson', 'custom_html', 'levant');
      assert.equal(
        normalizeHtmlForIdempotentDiff(pass1),
        normalizeHtmlForIdempotentDiff(pass2),
        'rethemeAndSharpenCustomHtml must be 100% idempotent between pass 1 and pass 2'
      );
      assert.equal(pass2, pass3, 'rethemeAndSharpenCustomHtml pass 2 and pass 3 must be byte-identical');

      // End-to-end runZeroClickSafeAutoHeal in isolated tmp project
      const healProjDir = path.join(tmpRoot, 'proj_autoheal_idempotent');
      const animDir = path.join(healProjDir, 'animations');
      await fsp.mkdir(animDir, { recursive: true });
      const html47Path = path.join(animDir, 'scene_047.html');
      const mp447Path = path.join(animDir, 'scene_047.mp4');
      await fsp.writeFile(html47Path, dirtyHtmlCrlf, 'utf-8');
      await fsp.writeFile(mp447Path, Buffer.from('fake-mp4'));

      const timelineObj = {
        motionThemeId: 'obsidian_crimson',
        culturalMotif: 'levant',
        sfxAutoSynced: true,
        scenes: [
          {
            id: 's47',
            orderNumber: 47,
            startSec: 120,
            endSec: 130,
            durationSec: 10,
            mediaType: 'motion_graphic',
            cleanTitle: 'Sahne 47',
            sfxLocked: true,
            motionSpec: {
              template: 'custom_html',
              customHtmlPath: 'animations/scene_047.html',
              renderedPath: 'animations/scene_047.mp4',
              needsRerender: false,
            },
          },
        ],
      };
      const tlPath = path.join(healProjDir, 'timeline.json');
      await fsp.writeFile(tlPath, JSON.stringify(timelineObj, null, 2), 'utf-8');

      // First run heals the dirty HTML
      const firstHeal = await runZeroClickSafeAutoHeal({
        projectDir: healProjDir,
        projectSlug: 'proj_autoheal_idempotent',
      });
      assert.equal(firstHeal.htmlCount, 1, 'First pass should heal dirty HTML #47 once');

      // Reset needsRerender as if user re-rendered animations after first heal
      const tlAfterFirst = JSON.parse(await fsp.readFile(tlPath, 'utf-8'));
      tlAfterFirst.scenes[0].motionSpec.needsRerender = false;
      await fsp.writeFile(tlPath, JSON.stringify(tlAfterFirst, null, 2), 'utf-8');
      const statBeforeSecond = await fsp.stat(html47Path);

      // Wait briefly so mtime would definitely differ if rewritten
      await new Promise((r) => setTimeout(r, 30));

      // Second run MUST be a complete no-op (0 rewrites, 0 healedCount, needsRerender stays false)
      const secondHeal = await runZeroClickSafeAutoHeal({
        projectDir: healProjDir,
        projectSlug: 'proj_autoheal_idempotent',
      });
      assert.equal(secondHeal.htmlCount, 0, 'Second pass must NOT rewrite already-healed HTML #47');
      assert.equal(secondHeal.healedCount, 0, 'Second pass healedCount must be strictly 0');
      const statAfterSecond = await fsp.stat(html47Path);
      assert.equal(
        statAfterSecond.mtimeMs,
        statBeforeSecond.mtimeMs,
        'Second pass must not touch HTML file mtime on disk'
      );
      const tlAfterSecond = JSON.parse(await fsp.readFile(tlPath, 'utf-8'));
      assert.equal(
        tlAfterSecond.scenes[0].motionSpec.needsRerender,
        false,
        'Second pass must NOT flip needsRerender back to true'
      );

      console.log('✓ [4/6] Zero-Click Auto-Heal & rethemeAndSharpenCustomHtml tam idempotent (0 sonsuz döngü)');
      passed++;
    }

    // -----------------------------------------------------------------------
    // 5. Local QA Scan Live Per-Scene Progress (`mode: 'local'`, %, scannedCount, elapsedSec)
    // -----------------------------------------------------------------------
    {
      const qaProjDir = path.join(tmpRoot, 'proj_qa_progress');
      await fsp.mkdir(qaProjDir, { recursive: true });
      const tl = {
        sfxAutoSynced: true,
        scenes: [
          {
            id: 's1',
            orderNumber: 1,
            startSec: 0,
            endSec: 8,
            durationSec: 8,
            mediaType: 'ai_image',
            cleanTitle: 'Sahne Bir',
            sfxLocked: true,
          },
          {
            id: 's2',
            orderNumber: 2,
            startSec: 8,
            endSec: 16,
            durationSec: 8,
            mediaType: 'ai_image',
            cleanTitle: 'Sahne İki',
            sfxLocked: true,
          },
          {
            id: 's3',
            orderNumber: 3,
            startSec: 16,
            endSec: 24,
            durationSec: 8,
            mediaType: 'ai_image',
            cleanTitle: 'Sahne Üç',
            sfxLocked: true,
          },
        ],
      };
      await fsp.writeFile(path.join(qaProjDir, 'timeline.json'), JSON.stringify(tl, null, 2), 'utf-8');

      const snapshots: QualityAuditProgress[] = [];
      await runQualityAudit({
        projectDir: qaProjDir,
        projectSlug: 'proj_qa_progress',
        scope: 'all',
        localOnly: true,
        skipAutoHeal: true,
        onProgress: (p) => snapshots.push({ ...p }),
      });

      assert.ok(snapshots.length >= 4, `Expected >=4 live progress updates, got ${snapshots.length}`);
      assert.ok(
        snapshots.every((s) => s.mode === 'local'),
        'Every local QA progress event must carry mode="local"'
      );
      assert.ok(
        snapshots.some((s) => s.scannedCount === 1 && s.totalScenes === 3),
        'Must report incremental scannedCount=1/3 during local scan'
      );
      const last = snapshots[snapshots.length - 1];
      assert.equal(last.running, false);
      assert.equal(last.scannedCount, 3);
      assert.equal(last.totalScenes, 3);
      assert.equal(last.percent, 100);
      assert.equal(typeof last.elapsedSec, 'number');
      assert.ok(String(last.stageLabelTr || '').includes('Lokal ön-tarama'));

      console.log('✓ [5/6] Lokal QA tarama canlı ilerleme (mode="local", %, sahne, süre)');
      passed++;
    }

    // -----------------------------------------------------------------------
    // 6. All-Scene-Types VFX Freedom + Cinematic God Rays + Wide Desktop + Manual Shields
    // -----------------------------------------------------------------------
    {
      // Motion scene with explicit layers resolves in CinemaVfxPreviewOverlay without auto-guessing
      const motionWithExplicit = resolvePreviewAtmosphereProfiles(
        {
          id: 'm1',
          orderNumber: 9,
          startSec: 0,
          endSec: 10,
          durationSec: 10,
          filename: 'scene_009.mp4',
          cleanTitle: 'Fırtına Haritası',
          mediaType: 'motion_graphic',
          atmosphereFxLayers: ['god_rays', 'smoke'],
        } as never,
        'subtle'
      );
      assert.deepEqual(motionWithExplicit, ['god_rays', 'smoke']);

      // Motion scene with NO explicit layers stays [] (strictPlannedOnly preserved)
      const motionPlain = resolvePreviewAtmosphereProfiles(
        {
          id: 'm2',
          orderNumber: 10,
          startSec: 10,
          endSec: 20,
          durationSec: 10,
          filename: 'scene_010.mp4',
          cleanTitle: 'Fırtınalı Çağ Kronolojisi',
          mediaType: 'motion_graphic',
        } as never,
        'subtle'
      );
      assert.deepEqual(motionPlain, []);

      // Source assertions for Modül 2, 4, 5, 6
      const popoverSrc = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src/components/SceneVisualFxPopover.tsx'),
        'utf-8'
      );
      assert.ok(
        !popoverSrc.includes('isMotion ? [] :'),
        'SceneVisualFxPopover must NOT hide the 6 visual effects on motion_graphic scenes'
      );

      const qaModalSrc = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src/components/QualityAuditModal.tsx'),
        'utf-8'
      );
      assert.ok(qaModalSrc.includes('Lokal Ön-Tarama (0 Kota)'), 'QA modal must have Lokal Ön-Tarama (0 Kota)');
      assert.ok(qaModalSrc.includes('Tam YZ Denetim'), 'QA modal must have Tam YZ Denetim');
      assert.ok(!qaModalSrc.includes('Hızlı Lokal'), 'QA modal must not label slow scan as Hızlı Lokal');
      assert.ok(qaModalSrc.includes('activeAuditMode'), 'QA modal must isolate spinner via activeAuditMode');
      assert.ok(qaModalSrc.includes('qa-live-progress'), 'QA modal must render live progress strip');

      const topBarSrc = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src/components/TopBar.tsx'),
        'utf-8'
      );
      assert.ok(topBarSrc.includes('max-w-[1680px]'), 'TopBar must align to max-w-[1680px]');
      assert.ok(topBarSrc.includes('topbar-desktop-notify-btn'), 'TopBar must expose desktop notification button');

      const step2Src = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src/components/Step2Timeline.tsx'),
        'utf-8'
      );
      assert.ok(step2Src.includes('max-w-[1680px]'), 'Step2Timeline must use max-w-[1680px]');
      assert.ok(
        step2Src.includes('h-[108px] w-48') && step2Src.includes('lg:h-[126px] lg:w-56'),
        'Step2Timeline must use enlarged 16:9 desktop scene thumbnails'
      );

      const step3Src = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src/components/Step3Export.tsx'),
        'utf-8'
      );
      assert.ok(step3Src.includes('max-w-[1680px]'), 'Step3Export must use max-w-[1680px]');

      // Offline manual integrity shields (0 CDN, >=9 inline SVG, v4.8.2, (00:23), v5.2.4)
      const manualHtml = await fsp.readFile(
        path.join(REPO_ROOT, 'docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
        'utf-8'
      );
      assert.ok(manualHtml.includes('v5.2.4'), 'Offline manual must document v5.2.4');
      assert.ok(manualHtml.includes('v4.8.2'), 'Offline manual must preserve v4.8.2 shield');
      assert.ok(manualHtml.includes('(00:23)'), 'Offline manual must preserve (00:23) shield');
      const svgCount = (manualHtml.match(/<svg\b/gi) || []).length;
      assert.ok(svgCount >= 9, `Offline manual must have >=9 inline SVGs, found ${svgCount}`);
      assert.ok(
        !/(https?:)?\/\/(cdn\.|unpkg\.com|fonts\.googleapis\.com|cdnjs\.cloudflare\.com)/i.test(manualHtml),
        'Offline manual must have 0 external CDN links'
      );

      console.log('✓ [6/6] 6 Efekt özgürlüğü, sinematik god_rays, ayrık QA UI, 1680px masaüstü ve kılavuz kalkanları');
      passed++;
    }

    console.log(`\n✅ test_v524_vfx_ffprobe_notify_qa_layout.ts: ${passed}/6 test geçti (0 canlı API, izole tmpdir temizlendi).`);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('❌ test_v524_vfx_ffprobe_notify_qa_layout.ts başarısız:', err);
  process.exit(1);
});
