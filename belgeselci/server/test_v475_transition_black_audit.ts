/**
 * v4.7.5 + v4.7.6 Isolated Verification Suite — Accelerated Transition-Boundary 0-Quota Black Dip Auditor
 * (0 live LLM calls, 100% under os.tmpdir()):
 *  1) A 0.25s black dip right at a scene transition boundary is detected by `auditRenderedOutputMp4`
 *     using the accelerated `scale=160:90:flags=fast_bilinear,blackdetect=d=0.12:pix_th=0.15` pipeline,
 *     classified as `transition_black_dip`, and reported with exact `MM:SS` + scene pair (`#1→#2`).
 *  2) A 0.35s dark moment inside a scene (away from all transition boundaries) is completely ignored
 *     (0 false positives, `0 geçiş kararması`).
 *  3) A clean `fade`-transitioned 3-scene MP4 passes with `0 geçiş kararması`.
 *  4) v4.7.6 tolerances: standard boundary catches dips within `±2.2s` (e.g. +2.05s) while ignoring
 *     `+3.02s` away; chapter boundary (`isChapterBoundary: true`) catches spoken-heading shifted dips
 *     within `±3.5s` (e.g. +3.02s).
 *  5) v4.7.6 dynamic timeout & accelerated FFmpeg args: 20s → 180s, 21m → 315s, 60m → 600s,
 *     and `-skip_loop_filter all -threads 0` placed before `-i` with `scale=160:90:flags=fast_bilinear`.
 *  6) v4.7.6 honest `skipped` summary shield: when `blackdetect` times out or returns non-zero code,
 *     `summaryTr` NEVER claims `'0 geçiş kararması'` and explicitly reports `'geçiş taraması atlandı'`
 *     while `detailTr` specifies the timeout / exit-code cause.
 *  7) Offline usage guide (`docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html`) is updated to v4.7.6
 *     with 0 external CDN URLs while preserving v4.7.1–v4.7.5 history.
 *
 * Run: npx tsx server/test_v475_transition_black_audit.ts (inside belgeselci/)
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  auditRenderedOutputMp4,
  computeBlackdetectTimeoutMs,
  computeRenderedTransitionBoundaries,
  type AuditTimelineDocument,
} from './qualityAuditor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function runFfmpeg(args: string[]): void {
  const res = spawnSync('ffmpeg', ['-nostdin', '-y', '-hide_banner', '-loglevel', 'error', ...args], {
    encoding: 'utf-8',
    timeout: 60_000,
    windowsHide: true,
  });
  if (res.status !== 0) {
    throw new Error(`ffmpeg failed (${res.status}): ${res.stderr}`);
  }
}

/**
 * Generates a 3-scene 18s MP4 (scenes at 0..6s, 6..12s, 12..18s) with -14 LUFS sine audio:
 *  - mode 'transition_dip': inserts a 0.25s pure-black dip at 5.88s..6.13s (exact #1→#2 boundary)
 *  - mode 'midclip_dark':   inserts a 0.35s pure-black moment at 8.80s..9.15s (middle of Scene #2, ~3s from any boundary)
 *  - mode 'clean_fade':     uses smooth `xfade=transition=fade:duration=0.6` across bright scenes (0 black frames)
 */
function buildSynthetic3SceneMp4(
  outMp4: string,
  mode: 'transition_dip' | 'midclip_dark' | 'clean_fade'
): void {
  const fps = 30;
  if (mode === 'transition_dip') {
    const fc = [
      `[0:v]fps=${fps},format=yuv420p,setsar=1[v0]`,
      `[1:v]fps=${fps},format=yuv420p,setsar=1[v1]`,
      `[2:v]fps=${fps},format=yuv420p,setsar=1[v2]`,
      `[3:v]fps=${fps},format=yuv420p,setsar=1[v3]`,
      `[v0][v1][v2][v3]concat=n=4:v=1:a=0,format=yuv420p[vout]`,
      `[4:a]volume=-14dB[aout]`,
    ].join(';');
    runFfmpeg([
      '-f', 'lavfi', '-i', `color=c=0xD99B26:s=320x180:r=${fps}:d=5.88`,
      '-f', 'lavfi', '-i', `color=c=black:s=320x180:r=${fps}:d=0.25`,
      '-f', 'lavfi', '-i', `color=c=0x3B82F6:s=320x180:r=${fps}:d=5.87`,
      '-f', 'lavfi', '-i', `color=c=0x22C55E:s=320x180:r=${fps}:d=6.00`,
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=18.00',
      '-filter_complex', fc,
      '-map', '[vout]',
      '-map', '[aout]',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '22', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k',
      '-shortest',
      outMp4,
    ]);
  } else if (mode === 'midclip_dark') {
    const fc = [
      `[0:v]fps=${fps},format=yuv420p,setsar=1[v0]`,
      `[1:v]fps=${fps},format=yuv420p,setsar=1[v1]`,
      `[2:v]fps=${fps},format=yuv420p,setsar=1[v2]`,
      `[3:v]fps=${fps},format=yuv420p,setsar=1[v3]`,
      `[4:v]fps=${fps},format=yuv420p,setsar=1[v4]`,
      `[v0][v1][v2][v3][v4]concat=n=5:v=1:a=0,format=yuv420p[vout]`,
      `[5:a]volume=-14dB[aout]`,
    ].join(';');
    runFfmpeg([
      '-f', 'lavfi', '-i', `color=c=0xD99B26:s=320x180:r=${fps}:d=6.00`,
      '-f', 'lavfi', '-i', `color=c=0x3B82F6:s=320x180:r=${fps}:d=2.80`,
      '-f', 'lavfi', '-i', `color=c=black:s=320x180:r=${fps}:d=0.35`,
      '-f', 'lavfi', '-i', `color=c=0x3B82F6:s=320x180:r=${fps}:d=2.85`,
      '-f', 'lavfi', '-i', `color=c=0x22C55E:s=320x180:r=${fps}:d=6.00`,
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=18.00',
      '-filter_complex', fc,
      '-map', '[vout]',
      '-map', '[aout]',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '22', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k',
      '-shortest',
      outMp4,
    ]);
  } else {
    const fc = [
      `[0:v]fps=${fps},settb=1/30000,format=yuv420p,setsar=1[v0]`,
      `[1:v]fps=${fps},settb=1/30000,format=yuv420p,setsar=1[v1]`,
      `[2:v]fps=${fps},settb=1/30000,format=yuv420p,setsar=1[v2]`,
      `[v0][v1]xfade=transition=fade:duration=0.6:offset=6.0[v01]`,
      `[v01][v2]xfade=transition=fade:duration=0.6:offset=12.0,format=yuv420p[vout]`,
      `[3:a]volume=-14dB[aout]`,
    ].join(';');
    runFfmpeg([
      '-f', 'lavfi', '-i', `color=c=0xD99B26:s=320x180:r=${fps}:d=6.60`,
      '-f', 'lavfi', '-i', `color=c=0x3B82F6:s=320x180:r=${fps}:d=6.60`,
      '-f', 'lavfi', '-i', `color=c=0x22C55E:s=320x180:r=${fps}:d=6.00`,
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=18.00',
      '-filter_complex', fc,
      '-map', '[vout]',
      '-map', '[aout]',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '22', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k',
      '-shortest',
      outMp4,
    ]);
  }
}

/**
 * Generates a 24s MP4 with a single 0.25s pure-black dip at `[dipStartSec, dipStartSec + 0.25]`
 * across bright scenes (used to test ±2.2s standard vs ±3.5s chapter boundary tolerances).
 */
function buildSyntheticDipAtSecMp4(outMp4: string, totalSec: number, dipStartSec: number, dipDurSec = 0.25): void {
  const fps = 30;
  const tailDur = Number((totalSec - dipStartSec - dipDurSec).toFixed(2));
  const fc = [
    `[0:v]fps=${fps},format=yuv420p,setsar=1[v0]`,
    `[1:v]fps=${fps},format=yuv420p,setsar=1[v1]`,
    `[2:v]fps=${fps},format=yuv420p,setsar=1[v2]`,
    `[v0][v1][v2]concat=n=3:v=1:a=0,format=yuv420p[vout]`,
    `[3:a]volume=-14dB[aout]`,
  ].join(';');
  runFfmpeg([
    '-f', 'lavfi', '-i', `color=c=0xD99B26:s=320x180:r=${fps}:d=${dipStartSec.toFixed(2)}`,
    '-f', 'lavfi', '-i', `color=c=black:s=320x180:r=${fps}:d=${dipDurSec.toFixed(2)}`,
    '-f', 'lavfi', '-i', `color=c=0x3B82F6:s=320x180:r=${fps}:d=${tailDur.toFixed(2)}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${totalSec.toFixed(2)}`,
    '-filter_complex', fc,
    '-map', '[vout]',
    '-map', '[aout]',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '22', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k',
    '-shortest',
    outMp4,
  ]);
}

async function main() {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v476_test_'));
  let passed = 0;

  try {
    const timeline: AuditTimelineDocument = {
      projectTitle: 'v4.7.6 Geçiş Kararması Testi',
      scenes: [
        { id: 's1', orderNumber: 1, startSec: 0, endSec: 6, durationSec: 6, cleanTitle: 'Sahne 1' },
        { id: 's2', orderNumber: 2, startSec: 6, endSec: 12, durationSec: 6, cleanTitle: 'Sahne 2' },
        { id: 's3', orderNumber: 3, startSec: 12, endSec: 18, durationSec: 6, cleanTitle: 'Sahne 3' },
      ],
    };

    // Sanity check transition boundary math (including intro + chapter pause offset + isChapterBoundary)
    const shiftedBounds = computeRenderedTransitionBoundaries({
      timeline: {
        ...timeline,
        brandPackaging: { introEnabled: true, introSec: 5, introPlacement: 'start', chapterPauseSec: 3 },
        chapterTitles: [
          { startSec: 0, title: 'Bölüm 1' },
          { startSec: 6, title: 'Bölüm 2' },
        ],
      },
      pauseBudget: {
        expectedIntroPauseSec: 5,
        expectedChapterPauseSec: 3,
        expectedOutroPauseSec: 0,
        perChapterPauseSec: 3,
        expectedPauseCount: 1,
        expectedPauseTotalSec: 8,
      },
    });
    assert.equal(shiftedBounds[0].label, 'Intro→#1');
    assert.equal(shiftedBounds[0].timeSec, 5);
    assert.equal(shiftedBounds[1].label, '#1→#2');
    assert.equal(shiftedBounds[1].timeSec, 11);
    assert.equal(shiftedBounds[1].isChapterBoundary, true);
    assert.equal(shiftedBounds[2].label, '#2→#3');
    assert.equal(shiftedBounds[2].timeSec, 20); // 5 intro + 6 s1 + (6+3) s2

    // =========================================================================
    // TEST 1: 0.25s black dip AT scene boundary #1→#2 MUST be caught & reported with MM:SS
    // =========================================================================
    {
      const projDip = path.join(tmpRoot, 'proj_transition_dip');
      await fsp.mkdir(projDip, { recursive: true });
      await fsp.writeFile(path.join(projDip, 'timeline.json'), JSON.stringify(timeline), 'utf-8');
      buildSynthetic3SceneMp4(path.join(projDip, 'belgesel_1080p.mp4'), 'transition_dip');

      const audit = await auditRenderedOutputMp4({ projectDir: projDip });
      const blackCheck = audit.checks.find((c) => c.id === 'black_frames');
      assert.ok(blackCheck, 'black_frames check must exist');
      assert.equal(blackCheck.status, 'fail', 'Transition black dip must fail black_frames check');
      assert.equal(audit.transitionBlackDips?.length, 1, 'Exactly 1 transition_black_dip must be detected');
      assert.equal(audit.transitionBlackDips?.[0].kind, 'transition_black_dip');
      assert.equal(audit.transitionBlackDips?.[0].boundaryLabel, '#1→#2');
      assert.equal(audit.transitionBlackDips?.[0].timecodeMmSs, '00:06');
      assert.ok(
        blackCheck.detailTr.includes('00:06 (#1→#2)'),
        `Check detail must report exact MM:SS + scene pair, got: ${blackCheck.detailTr}`
      );
      assert.ok(
        audit.summaryTr.includes('1 geçiş kararması (00:06)'),
        `Summary badge must report '1 geçiş kararması (00:06)', got: ${audit.summaryTr}`
      );

      console.log(`PASS [1/7]: Transition boundary 0.25s dip caught (${audit.summaryTr} | ${blackCheck.detailTr})`);
      passed += 1;
    }

    // =========================================================================
    // TEST 2: 0.35s dark moment INSIDE Scene #2 (away from boundaries) MUST be ignored (0 false positives)
    // =========================================================================
    {
      const projMid = path.join(tmpRoot, 'proj_midclip_dark');
      await fsp.mkdir(projMid, { recursive: true });
      await fsp.writeFile(path.join(projMid, 'timeline.json'), JSON.stringify(timeline), 'utf-8');
      buildSynthetic3SceneMp4(path.join(projMid, 'belgesel_1080p.mp4'), 'midclip_dark');

      const audit = await auditRenderedOutputMp4({ projectDir: projMid });
      const blackCheck = audit.checks.find((c) => c.id === 'black_frames');
      assert.ok(blackCheck, 'black_frames check must exist');
      assert.equal(
        blackCheck.status,
        'ok',
        `Mid-clip 0.35s dark moment MUST be ignored (0 false positives), got: ${blackCheck.detailTr}`
      );
      assert.equal(audit.transitionBlackDips?.length, 0);
      assert.equal(audit.severeMidClipBlackouts?.length, 0);
      assert.equal(audit.blackSegments?.length, 0);
      assert.ok(
        audit.summaryTr.includes('0 geçiş kararması'),
        `Summary must show '0 geçiş kararması', got: ${audit.summaryTr}`
      );

      console.log(`PASS [2/7]: Mid-clip 0.35s dark moment ignored with 0 false positives (${audit.summaryTr})`);
      passed += 1;
    }

    // =========================================================================
    // TEST 3: Clean fade-transitioned 3-scene MP4 passes with 0 geçiş kararması
    // =========================================================================
    const projClean = path.join(tmpRoot, 'proj_clean_fade');
    {
      await fsp.mkdir(projClean, { recursive: true });
      await fsp.writeFile(path.join(projClean, 'timeline.json'), JSON.stringify(timeline), 'utf-8');
      buildSynthetic3SceneMp4(path.join(projClean, 'belgesel_1080p.mp4'), 'clean_fade');

      const audit = await auditRenderedOutputMp4({ projectDir: projClean });
      const blackCheck = audit.checks.find((c) => c.id === 'black_frames');
      assert.ok(blackCheck, 'black_frames check must exist');
      assert.equal(blackCheck.status, 'ok', `Clean fade MP4 must pass black_frames, got: ${blackCheck.detailTr}`);
      assert.equal(audit.transitionBlackDips?.length, 0);
      assert.ok(audit.summaryTr.includes('0 geçiş kararması'));

      console.log(`PASS [3/7]: Clean fade-transitioned MP4 passed with 0 geçiş kararması (${audit.summaryTr})`);
      passed += 1;
    }

    // =========================================================================
    // TEST 4 (v4.7.6): Standard ±2.2s vs Chapter boundary ±3.5s tolerance
    // =========================================================================
    {
      const projTol = path.join(tmpRoot, 'proj_tolerances');
      await fsp.mkdir(projTol, { recursive: true });

      // 24s video: Scene #1 (0..10s), Scene #2 (10..20s), Scene #3 (20..24s)
      // Dip A at 11.95..12.20 (mid = 12.075s → dist 2.075s from 10.0s → inside standard ±2.2s)
      const mp4Std = path.join(projTol, 'dip_std_205.mp4');
      buildSyntheticDipAtSecMp4(mp4Std, 24, 11.95, 0.25);
      const stdTimeline: AuditTimelineDocument = {
        projectTitle: 'Standart Tolerans Testi',
        scenes: [
          { id: 's1', orderNumber: 1, startSec: 0, endSec: 10, durationSec: 10 },
          { id: 's2', orderNumber: 2, startSec: 10, endSec: 20, durationSec: 10 },
          { id: 's3', orderNumber: 3, startSec: 20, endSec: 24, durationSec: 4 },
        ],
      };
      const auditStd = await auditRenderedOutputMp4({ mp4Path: mp4Std, timeline: stdTimeline });
      assert.equal(auditStd.transitionBlackDips?.length, 1, 'Dip at +2.075s must match standard ±2.2s tolerance');
      assert.equal(auditStd.transitionBlackDips?.[0].boundaryLabel, '#1→#2');

      // Dip B at 12.90..13.15 (mid = 13.025s → dist 3.025s from 10.0s):
      //   - WITHOUT chapter boundary: outside ±2.2s → ignored (0 dips)
      //   - WITH chapter boundary (`isChapterBoundary: true`): inside ±3.5s → caught as #1→#2!
      const mp4Chap = path.join(projTol, 'dip_chap_302.mp4');
      buildSyntheticDipAtSecMp4(mp4Chap, 24, 12.9, 0.25);

      const auditNoChap = await auditRenderedOutputMp4({ mp4Path: mp4Chap, timeline: stdTimeline });
      assert.equal(
        auditNoChap.transitionBlackDips?.length,
        0,
        'Dip at +3.025s from a standard scene boundary must be ignored (> ±2.2s)'
      );
      assert.ok(auditNoChap.summaryTr.includes('0 geçiş kararması'));

      const chapTimeline: AuditTimelineDocument = {
        ...stdTimeline,
        chapterTitles: [
          { startSec: 0, title: 'Bölüm 1' },
          { startSec: 10, title: 'Bölüm 2' },
        ],
      };
      const auditWithChap = await auditRenderedOutputMp4({ mp4Path: mp4Chap, timeline: chapTimeline });
      assert.equal(
        auditWithChap.transitionBlackDips?.length,
        1,
        'Dip at +3.025s from a chapter boundary MUST be caught by ±3.5s tolerance'
      );
      assert.equal(auditWithChap.transitionBlackDips?.[0].boundaryLabel, '#1→#2');
      assert.equal(auditWithChap.transitionBlackDips?.[0].timecodeMmSs, '00:13');

      console.log(
        `PASS [4/7]: Standard (±2.2s) & Chapter (±3.5s) boundary tolerances verified (${auditWithChap.summaryTr})`
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 5 (v4.7.6): Dynamic timeout scaling (20s, 21m, 60m) + accelerated FFmpeg args
    // =========================================================================
    {
      assert.equal(computeBlackdetectTimeoutMs(20), 180_000, '20s video must floor at 180s timeout');
      assert.equal(computeBlackdetectTimeoutMs(21 * 60), 315_000, '21m video must scale to 315s timeout');
      assert.equal(computeBlackdetectTimeoutMs(60 * 60), 600_000, '60m video must cap at 600s timeout');
      assert.equal(computeBlackdetectTimeoutMs(0), 180_000, '0s fallback must floor at 180s timeout');

      let capturedArgs: string[] = [];
      let capturedTimeoutMs = 0;
      await auditRenderedOutputMp4({
        projectDir: projClean,
        blackdetectRunner: async (_cmd, args, timeoutMs) => {
          capturedArgs = args;
          capturedTimeoutMs = timeoutMs;
          return { code: 0, stdout: Buffer.alloc(0), stderr: '' };
        },
      });

      const idxInput = capturedArgs.indexOf('-i');
      const idxSkipLoop = capturedArgs.indexOf('-skip_loop_filter');
      const idxThreads = capturedArgs.indexOf('-threads');
      const idxVf = capturedArgs.indexOf('-vf');
      assert.ok(idxInput > 0, '-i flag must be present');
      assert.ok(idxSkipLoop >= 0 && idxSkipLoop < idxInput, '-skip_loop_filter must appear before -i');
      assert.equal(capturedArgs[idxSkipLoop + 1], 'all');
      assert.ok(idxThreads >= 0 && idxThreads < idxInput, '-threads must appear before -i');
      assert.equal(capturedArgs[idxThreads + 1], '0');
      assert.equal(
        capturedArgs[idxVf + 1],
        'scale=160:90:flags=fast_bilinear,blackdetect=d=0.12:pix_th=0.15'
      );
      assert.equal(capturedTimeoutMs, 180_000, '18s synthetic MP4 must receive 180_000ms dynamic timeout');

      console.log(
        'PASS [5/7]: Dynamic timeout (20s=180s, 21m=315s, 60m=600s) & accelerated scale=160:90 FFmpeg args verified'
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 6 (v4.7.6): Honest skipped summary shield when blackdetect times out or fails
    // =========================================================================
    {
      // 6a) Timeout simulation
      const auditTimeout = await auditRenderedOutputMp4({
        projectDir: projClean,
        blackdetectRunner: async () => ({
          code: -1,
          stdout: Buffer.alloc(0),
          stderr: 'Process timed out',
        }),
      });
      const checkTimeout = auditTimeout.checks.find((c) => c.id === 'black_frames');
      assert.ok(checkTimeout, 'black_frames check must exist on timeout');
      assert.equal(checkTimeout.status, 'skipped');
      assert.ok(
        /zaman aşımı/i.test(checkTimeout.detailTr) && checkTimeout.detailTr.includes('180 sn'),
        `Timeout detailTr must explain timeout, got: ${checkTimeout.detailTr}`
      );
      assert.equal(
        auditTimeout.summaryTr.includes('0 geçiş kararması'),
        false,
        `summaryTr MUST NEVER say '0 geçiş kararması' when skipped! Got: ${auditTimeout.summaryTr}`
      );
      assert.ok(
        auditTimeout.summaryTr.includes('geçiş taraması atlandı'),
        `summaryTr MUST say 'geçiş taraması atlandı', got: ${auditTimeout.summaryTr}`
      );

      // 6b) Non-zero exit code simulation
      const auditFailCode = await auditRenderedOutputMp4({
        projectDir: projClean,
        blackdetectRunner: async () => ({
          code: 1,
          stdout: Buffer.alloc(0),
          stderr: 'Invalid data found when processing input',
        }),
      });
      const checkFailCode = auditFailCode.checks.find((c) => c.id === 'black_frames');
      assert.ok(checkFailCode);
      assert.equal(checkFailCode.status, 'skipped');
      assert.ok(
        checkFailCode.detailTr.includes('çıkış kodu 1'),
        `Non-zero exit detailTr must state exit code, got: ${checkFailCode.detailTr}`
      );
      assert.equal(auditFailCode.summaryTr.includes('0 geçiş kararması'), false);
      assert.ok(auditFailCode.summaryTr.includes('geçiş taraması atlandı'));

      console.log(
        `PASS [6/7]: Honest skipped shield verified on timeout & exit error (${auditTimeout.summaryTr})`
      );
      passed += 1;
    }

    // =========================================================================
    // TEST 7: Offline manual HTML updated to v4.7.6 with 0 CDN URLs
    // =========================================================================
    {
      const manualPath = path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
      const html = fs.readFileSync(manualPath, 'utf-8');
      assert.ok(html.includes('v4.7.6'), 'Offline manual must include v4.7.6');
      assert.ok(html.includes('v4.7.5'), 'Offline manual must preserve v4.7.5');
      assert.ok(html.includes('v4.7.4'), 'Offline manual must preserve v4.7.4');
      assert.ok(html.includes('v4.7.3'), 'Offline manual must preserve v4.7.3');
      assert.ok(html.includes('Sıfır-Kararmalı Sahne Geçişleri'), 'Manual must mention zero-black scene transitions');
      assert.ok(html.includes('scale=160:90'), 'Manual must mention accelerated scale=160:90 scanning');
      assert.ok(html.includes('geçiş taraması atlandı'), 'Manual must mention honest skipped summary');
      assert.equal(/https?:\/\//i.test(html), false, 'Offline manual must remain 0-CDN');

      console.log('PASS [7/7]: Offline usage guide updated to v4.7.6 with 0 external CDN URLs');
      passed += 1;
    }

    console.log(`\nALL ${passed}/7 v4.7.5+v4.7.6 Transition-Boundary Black Dip Auditor Tests PASSED (0 live LLM calls).`);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('v4.7.5/v4.7.6 TEST FAILED:', err);
  process.exit(1);
});
