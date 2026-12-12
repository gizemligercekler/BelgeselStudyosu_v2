/**
 * v4.7.3 Isolated Verification Suite (0 live LLM calls, 100% under os.tmpdir()):
 *  1) (a) Correct pause budget: sourceAudio (10.0s) + intro (6.0s) + 3×4.0s Chapter 2+ Swell = +18.0s
 *         -> Final MP4 (28.0s) passes with `pause_budget` status === 'ok' and `Duraklama OK (+18.0s)`.
 *         Also verifies 5-chapter + intro + outro formula parity with `render_v2.py` (0 false positives).
 *  2) (b) Chapter pauses missing (-12.0s): only intro (+6.0s) present in Final MP4 (16.0s)
 *         -> caught (`fail`/`warn`), reports expected (+18.0s), actual (+6.0s), delta (-12.0s), and `Duraklama -12.0s`.
 *  3) (c) Neither intro nor chapter pauses applied (-18.0s): Final MP4 (10.0s) == raw audio (10.0s)
 *         -> caught (`fail`), reports `Duraklama -18.0s`.
 *  4) (d) Graceful skip without crashes: missing source audio file AND 0s expected pause budget
 *         both skip pause verification cleanly with 0 errors and 0 false positives.
 *  5) Offline guide (`docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html`) v4.7.3 + 0-CDN check.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  auditRenderedOutputMp4,
  computeExpectedPauseBudget,
  type AuditTimelineDocument,
} from './qualityAuditor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function runFfmpegSync(args: string[]): void {
  execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000,
  });
}

function makeAudioFile(destPath: string, durationSec: number): void {
  runFfmpegSync([
    '-f', 'lavfi',
    '-t', String(durationSec),
    '-i', 'sine=frequency=440:sample_rate=48000',
    '-c:a', 'pcm_s16le',
    destPath,
  ]);
}

function makeFinalMp4(destPath: string, durationSec: number): void {
  runFfmpegSync([
    '-f', 'lavfi',
    '-t', String(durationSec),
    '-i', 'color=c=0x224466:s=160x90:r=10',
    '-f', 'lavfi',
    '-t', String(durationSec),
    '-i', 'sine=frequency=440:sample_rate=48000',
    '-c:v', 'libx264',
    '-preset', 'ultrafast',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '96k',
    '-shortest',
    destPath,
  ]);
}

function buildFourChapterTimeline(options?: {
  introEnabled?: boolean;
  introSec?: number;
  outroEnabled?: boolean;
  outroSec?: number;
  chapterPauseSec?: number;
  audioFile?: string;
}): AuditTimelineDocument {
  // 4 chapters total -> Chapter 1 (0s, excluded) + 3 Chapter 2+ pauses
  return {
    projectTitle: 'Test Pause Budget Documentary',
    audioFile: options?.audioFile ?? 'input.wav',
    brandPackaging: {
      introEnabled: options?.introEnabled ?? true,
      introSec: options?.introSec ?? 6.0,
      introPlacement: 'after_hook',
      chapterPauseSec: options?.chapterPauseSec ?? 4.0,
      outroEnabled: options?.outroEnabled ?? false,
      outroSec: options?.outroSec ?? 0,
    },
    chapterTitles: [
      { title: 'Bölüm 1: Giriş', startSec: 0 },
      { title: 'Bölüm 2: İlk Keşif', startSec: 2.5 },
      { title: 'Bölüm 3: Derin Analiz', startSec: 5.5 },
      { title: 'Bölüm 4: Kapanış', startSec: 8.0 },
    ],
    scenes: [
      { id: 's1', orderNumber: 1, durationSec: 2.5, filename: 'media/images/01.jpg' },
      { id: 's2', orderNumber: 2, durationSec: 3.0, filename: 'media/images/02.jpg' },
      { id: 's3', orderNumber: 3, durationSec: 2.5, filename: 'media/images/03.jpg' },
      { id: 's4', orderNumber: 4, durationSec: 2.0, filename: 'media/images/04.jpg' },
    ],
  };
}

async function runTests(): Promise<void> {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgeselci_v473_pause_audit_'));
  let passed = 0;

  try {
    // Prepare reusable synthetic media in os.tmpdir() (fast: 160x90 ultrafast)
    const scratchDir = path.join(tempRoot, 'scratch');
    fs.mkdirSync(scratchDir, { recursive: true });

    const audio10s = path.join(scratchDir, 'source_10s.wav');
    const mp4_28s = path.join(scratchDir, 'final_28s.mp4'); // 10s + 6s intro + 3×4s chapters = +18s OK
    const mp4_16s = path.join(scratchDir, 'final_16s.mp4'); // 10s + 6s intro only (-12s missing)
    const mp4_10s = path.join(scratchDir, 'final_10s.mp4'); // 10s + 0s (-18s missing)

    makeAudioFile(audio10s, 10.0);
    makeFinalMp4(mp4_28s, 28.0);
    makeFinalMp4(mp4_16s, 16.0);
    makeFinalMp4(mp4_10s, 10.0);

    // =========================================================================
    // TEST 1 (a): Matching Pause Budget (+18.0s = 6s intro + 3×4s chapters) -> OK
    //             Plus 21-min 5-chapter + intro + outro formula parity check
    // =========================================================================
    {
      // Verify 6-chapter (Chapter 1 + 5 Chapter 2+) + 6s intro + 10s outro formula parity
      const longDocBudget = await computeExpectedPauseBudget({
        timeline: {
          brandPackaging: {
            introEnabled: true,
            introSec: 6,
            introPlacement: 'after_hook',
            chapterPauseSec: 4,
            outroEnabled: true,
            outroSec: 10,
          },
          chapterTitles: [
            { title: 'Bölüm 1', startSec: 0 },
            { title: 'Bölüm 2', startSec: 180 },
            { title: 'Bölüm 3', startSec: 420 },
            { title: 'Bölüm 4', startSec: 690 },
            { title: 'Bölüm 5', startSec: 940 },
            { title: 'Bölüm 6', startSec: 1120 },
          ],
          scenes: Array.from({ length: 20 }, (_, i) => ({ id: `sc_${i + 1}`, durationSec: 63 })),
        },
      });
      assert.equal(longDocBudget.expectedIntroPauseSec, 6);
      assert.equal(longDocBudget.expectedPauseCount, 5);
      assert.equal(longDocBudget.expectedChapterPauseSec, 20);
      assert.equal(longDocBudget.expectedOutroPauseSec, 10);
      assert.equal(longDocBudget.expectedPauseTotalSec, 36);

      // Real MP4 + source audio test
      const projOk = path.join(tempRoot, 'proj_ok');
      fs.mkdirSync(projOk, { recursive: true });
      fs.copyFileSync(audio10s, path.join(projOk, 'input.wav'));
      fs.copyFileSync(mp4_28s, path.join(projOk, 'belgesel_1080p.mp4'));
      fs.writeFileSync(
        path.join(projOk, 'timeline.json'),
        JSON.stringify(buildFourChapterTimeline(), null, 2)
      );

      const resOk = await auditRenderedOutputMp4({ projectDir: projOk });
      const pauseCheck = resOk.checks.find((c) => c.id === 'pause_budget');

      assert.ok(pauseCheck, 'Expected pause_budget check to be present');
      assert.equal(pauseCheck.status, 'ok', `Expected pause_budget ok, got: ${JSON.stringify(pauseCheck)}`);
      assert.equal(resOk.expectedIntroPauseSec, 6);
      assert.equal(resOk.expectedPauseCount, 3);
      assert.equal(resOk.expectedChapterPauseSec, 12);
      assert.equal(resOk.expectedPauseTotalSec, 18);
      assert.ok(typeof resOk.pauseDeltaSec === 'number' && Math.abs(resOk.pauseDeltaSec) <= 2.0);
      assert.match(resOk.summaryTr, /Duraklama OK \(\+18\.0s\)/);

      passed += 1;
      console.log(`PASS [1/5]: Matching pause budget passed (${resOk.summaryTr})`);
    }

    // =========================================================================
    // TEST 2 (b): Missing Chapter Pauses (-12.0s) -> caught (warn/fail)
    // =========================================================================
    {
      const projMissingChapters = path.join(tempRoot, 'proj_missing_chapters');
      fs.mkdirSync(projMissingChapters, { recursive: true });
      fs.copyFileSync(audio10s, path.join(projMissingChapters, 'input.wav'));
      fs.copyFileSync(mp4_16s, path.join(projMissingChapters, 'belgesel_1080p.mp4'));
      fs.writeFileSync(
        path.join(projMissingChapters, 'timeline.json'),
        JSON.stringify(buildFourChapterTimeline(), null, 2)
      );

      const resMissing = await auditRenderedOutputMp4({ projectDir: projMissingChapters });
      const pauseCheck = resMissing.checks.find((c) => c.id === 'pause_budget');

      assert.ok(pauseCheck, 'Expected pause_budget check to be present');
      assert.ok(
        pauseCheck.status === 'warn' || pauseCheck.status === 'fail',
        `Expected warn/fail when -12s missing, got: ${pauseCheck.status}`
      );
      assert.ok(
        typeof resMissing.pauseDeltaSec === 'number' &&
          Math.abs(resMissing.pauseDeltaSec - -12.0) <= 0.5,
        `Expected pauseDeltaSec around -12.0s, got ${resMissing.pauseDeltaSec}`
      );
      assert.match(pauseCheck.detailTr, /\+18\.0s/);
      assert.match(pauseCheck.detailTr, /\+6\.0s/);
      assert.match(pauseCheck.detailTr, /-12\.0s eksik/);
      assert.match(resMissing.summaryTr, /Duraklama -12\.0s/);

      passed += 1;
      console.log(`PASS [2/5]: Missing chapter pauses (-12.0s) caught (${pauseCheck.status}: ${pauseCheck.detailTr})`);
    }

    // =========================================================================
    // TEST 3 (c): Neither Intro nor Chapter Pauses Applied (-18.0s) -> caught
    // =========================================================================
    {
      const projNoPauses = path.join(tempRoot, 'proj_no_pauses');
      fs.mkdirSync(projNoPauses, { recursive: true });
      fs.copyFileSync(audio10s, path.join(projNoPauses, 'input.wav'));
      fs.copyFileSync(mp4_10s, path.join(projNoPauses, 'belgesel_1080p.mp4'));
      fs.writeFileSync(
        path.join(projNoPauses, 'timeline.json'),
        JSON.stringify(buildFourChapterTimeline(), null, 2)
      );

      const resNone = await auditRenderedOutputMp4({ projectDir: projNoPauses });
      const pauseCheck = resNone.checks.find((c) => c.id === 'pause_budget');

      assert.ok(pauseCheck, 'Expected pause_budget check to be present');
      assert.equal(pauseCheck.status, 'fail', 'Expected fail when all 18s of pauses are missing');
      assert.ok(
        typeof resNone.pauseDeltaSec === 'number' &&
          Math.abs(resNone.pauseDeltaSec - -18.0) <= 0.5
      );
      assert.match(pauseCheck.detailTr, /\+18\.0s/);
      assert.match(pauseCheck.detailTr, /-18\.0s eksik/);
      assert.match(resNone.summaryTr, /Duraklama -18\.0s/);

      passed += 1;
      console.log(`PASS [3/5]: Missing intro + chapter pauses (-18.0s) caught (${pauseCheck.status}: ${resNone.summaryTr})`);
    }

    // =========================================================================
    // TEST 4 (d): Graceful Skip — missing source audio OR 0s expected pauses
    // =========================================================================
    {
      // 4a: Missing source audio file
      const projNoAudio = path.join(tempRoot, 'proj_no_audio');
      fs.mkdirSync(projNoAudio, { recursive: true });
      fs.copyFileSync(mp4_10s, path.join(projNoAudio, 'belgesel_1080p.mp4'));
      fs.writeFileSync(
        path.join(projNoAudio, 'timeline.json'),
        JSON.stringify(buildFourChapterTimeline({ audioFile: 'missing_narration.mp3' }), null, 2)
      );

      const resNoAudio = await auditRenderedOutputMp4({ projectDir: projNoAudio });
      assert.equal(
        resNoAudio.checks.find((c) => c.id === 'pause_budget'),
        undefined,
        'Missing source audio must skip pause_budget without crashing or failing'
      );
      assert.ok(!resNoAudio.summaryTr.includes('Duraklama'), 'Summary must omit Duraklama when source audio is missing');

      // 4b: 0s expected pause budget
      const projZeroPause = path.join(tempRoot, 'proj_zero_pause');
      fs.mkdirSync(projZeroPause, { recursive: true });
      fs.copyFileSync(audio10s, path.join(projZeroPause, 'input.wav'));
      fs.copyFileSync(mp4_10s, path.join(projZeroPause, 'belgesel_1080p.mp4'));
      fs.writeFileSync(
        path.join(projZeroPause, 'timeline.json'),
        JSON.stringify(
          buildFourChapterTimeline({
            introEnabled: false,
            introSec: 0,
            outroEnabled: false,
            outroSec: 0,
            chapterPauseSec: 0,
          }),
          null,
          2
        )
      );

      const resZero = await auditRenderedOutputMp4({ projectDir: projZeroPause });
      assert.equal(resZero.expectedPauseTotalSec, 0);
      assert.equal(
        resZero.checks.find((c) => c.id === 'pause_budget'),
        undefined,
        'Zero expected pause budget must skip pause_budget cleanly'
      );
      assert.ok(!resZero.summaryTr.includes('Duraklama'));

      passed += 1;
      console.log('PASS [4/5]: Missing source audio and 0s pause budget both skip safely with 0 errors');
    }

    // =========================================================================
    // TEST 5: Offline Usage Guide v4.7.3 + 0-CDN verification
    // =========================================================================
    {
      const guidePath = path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
      const guideHtml = fs.readFileSync(guidePath, 'utf-8');
      assert.ok(guideHtml.includes('v4.7.3'), 'Guide must include v4.7.3');
      assert.ok(guideHtml.includes('v4.7.2'), 'Guide should preserve v4.7.2 history reference');
      assert.ok(guideHtml.includes('v4.7.1'), 'Guide should preserve v4.7.1 history reference');
      assert.ok(guideHtml.includes('Duraklama Bütçesi'), 'Guide must document Final MP4 pause budget verification');
      assert.equal(
        /https?:\/\//i.test(guideHtml),
        false,
        'Offline usage guide must remain 100% 0-CDN (no external http/https URLs)'
      );

      passed += 1;
      console.log('PASS [5/5]: Offline usage guide updated to v4.7.3 with pause budget note and 0 external CDN URLs');
    }

    console.log(`\nALL ${passed}/5 v4.7.3 Final MP4 Pause Budget Audit Tests PASSED (0 live LLM calls).`);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
