/**
 * v4.7.5 Isolated Verification Suite — Transition-Boundary 0-Quota Black Dip Auditor
 * (0 live LLM calls, 100% under os.tmpdir()):
 *  1) A 0.25s black dip right at a scene transition boundary is detected by `auditRenderedOutputMp4`,
 *     classified as `transition_black_dip`, and reported with exact `MM:SS` + scene pair (`#1→#2`).
 *  2) A 0.35s dark moment inside a scene (away from all transition boundaries) is completely ignored
 *     (0 false positives, `0 geçiş kararması`).
 *  3) A clean `fade`-transitioned 3-scene MP4 passes with `0 geçiş kararması`.
 *  4) Offline usage guide (`docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html`) is updated to v4.7.5
 *     with 0 external CDN URLs while preserving v4.7.1–v4.7.4 history.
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
    // 5.88s bright gold + 0.25s black dip right on 6.00s boundary + 5.87s bright blue + 6.00s bright green = 18.00s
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
    // Scene #1: 0..6s bright, Scene #2: 6..8.80s bright + 8.80..9.15s (0.35s) dark + 9.15..12s bright, Scene #3: 12..18s bright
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
    // Clean fade transitions across 3 bright clips (total 18.0s: 6.6 + 6.6 + 6.0 with two 0.6s xfades)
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

async function main() {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v475_test_'));
  let passed = 0;

  try {
    const timeline: AuditTimelineDocument = {
      projectTitle: 'v4.7.5 Geçiş Kararması Testi',
      scenes: [
        { id: 's1', orderNumber: 1, startSec: 0, endSec: 6, durationSec: 6, cleanTitle: 'Sahne 1' },
        { id: 's2', orderNumber: 2, startSec: 6, endSec: 12, durationSec: 6, cleanTitle: 'Sahne 2' },
        { id: 's3', orderNumber: 3, startSec: 12, endSec: 18, durationSec: 6, cleanTitle: 'Sahne 3' },
      ],
    };

    // Sanity check transition boundary math (including intro + chapter pause offset)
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

      console.log(`PASS [1/4]: Transition boundary 0.25s dip caught (${audit.summaryTr} | ${blackCheck.detailTr})`);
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

      console.log(`PASS [2/4]: Mid-clip 0.35s dark moment ignored with 0 false positives (${audit.summaryTr})`);
      passed += 1;
    }

    // =========================================================================
    // TEST 3: Clean fade-transitioned 3-scene MP4 passes with 0 geçiş kararması
    // =========================================================================
    {
      const projClean = path.join(tmpRoot, 'proj_clean_fade');
      await fsp.mkdir(projClean, { recursive: true });
      await fsp.writeFile(path.join(projClean, 'timeline.json'), JSON.stringify(timeline), 'utf-8');
      buildSynthetic3SceneMp4(path.join(projClean, 'belgesel_1080p.mp4'), 'clean_fade');

      const audit = await auditRenderedOutputMp4({ projectDir: projClean });
      const blackCheck = audit.checks.find((c) => c.id === 'black_frames');
      assert.ok(blackCheck, 'black_frames check must exist');
      assert.equal(blackCheck.status, 'ok', `Clean fade MP4 must pass black_frames, got: ${blackCheck.detailTr}`);
      assert.equal(audit.transitionBlackDips?.length, 0);
      assert.ok(audit.summaryTr.includes('0 geçiş kararması'));

      console.log(`PASS [3/4]: Clean fade-transitioned MP4 passed with 0 geçiş kararması (${audit.summaryTr})`);
      passed += 1;
    }

    // =========================================================================
    // TEST 4: Offline manual HTML updated to v4.7.5 with 0 CDN URLs
    // =========================================================================
    {
      const manualPath = path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
      const html = fs.readFileSync(manualPath, 'utf-8');
      assert.ok(html.includes('v4.7.5'), 'Offline manual must include v4.7.5');
      assert.ok(html.includes('v4.7.4'), 'Offline manual must preserve v4.7.4');
      assert.ok(html.includes('v4.7.3'), 'Offline manual must preserve v4.7.3');
      assert.ok(html.includes('Sıfır-Kararmalı Sahne Geçişleri'), 'Manual must mention zero-black scene transitions');
      assert.equal(/https?:\/\//i.test(html), false, 'Offline manual must remain 0-CDN');

      console.log('PASS [4/4]: Offline usage guide updated to v4.7.5 with 0 external CDN URLs');
      passed += 1;
    }

    console.log(`\nALL ${passed}/4 v4.7.5 Transition-Boundary Black Dip Auditor Tests PASSED (0 live LLM calls).`);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('v4.7.5 TEST FAILED:', err);
  process.exit(1);
});
