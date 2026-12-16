/**
 * v5.0.6 Isolated 0-LLM Verification Suite:
 *  1. Opening Dead-Frame Scanner (`auditVideoDeadFramesDeterministic` in `qualityAuditor.ts`):
 *     - Synthetic 7.0s MP4 with 1.5s flat dark-brown (#120B09) opening + 5.5s vivid content
 *       -> caught as CRITICAL `local_dead_frame` in `açılış (ilk 3 sn)`.
 *     - Synthetic 4.5s MP4 with 1.5s flat dark-brown (#120B09) opening + 3.0s vivid content
 *       -> caught as CRITICAL `local_dead_frame` in `açılış (ilk 3 sn)`.
 *     - Synthetic 5.0s clean vivid MP4 -> 0 issues (no false positives).
 *  2. Frame-0 Background Photo Visibility Shield (`rethemeAndSharpenCustomHtml` in `motionThemes.ts`):
 *     - Fixes `#sceneBgImg`, `.bg-photo`, `.bg-img` `opacity: 0` -> `0.88` + injects runtime guard.
 *     - Leaves `motion-engine/templates/brand_intro.html` (read-only) & `brand_outro.html` untouched!
 *  3. Guide (`BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html`) & Constitution Guards:
 *     - `v5.0.6`, `v5.0.5`, `v4.8.2`, `(00:23)`, `>= 9 inline <svg>`, `0 CDN`,
 *       `allowFlashFallback: false`, `BRAND_INTRO_CACHE_VERSION = 'v4.8.2'`.
 *
 * Strictly zero live LLM calls; all temp files live in `os.tmpdir()` and are removed in `finally`.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { auditVideoDeadFramesDeterministic } from '../server/qualityAuditor.ts';
import { rethemeAndSharpenCustomHtml } from '../server/motionThemes.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeOpeningDeadMp4(
  outPath: string,
  deadSec: number,
  aliveSec: number,
  colorHex = '0x120B09'
): string {
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      `color=c=${colorHex}:s=640x360:r=30:d=${deadSec.toFixed(2)}`,
      '-f',
      'lavfi',
      '-i',
      `testsrc2=s=640x360:r=30:d=${aliveSec.toFixed(2)}`,
      '-filter_complex',
      '[0:v][1:v]concat=n=2:v=1:a=0,format=yuv420p[v]',
      '-map',
      '[v]',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '20',
      outPath,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  return outPath;
}

function makeCleanVividMp4(outPath: string, durSec: number): string {
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=s=640x360:r=30:d=${durSec.toFixed(2)}`,
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '20',
      outPath,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  return outPath;
}

async function runTests(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v506_opening_dead_'));
  try {
    // -----------------------------------------------------------------------
    // 1. Opening Dead-Frame Scanner (`local_dead_frame` in `ilk 3 sn`)
    // -----------------------------------------------------------------------
    const longOpeningDeadPath = makeOpeningDeadMp4(
      path.join(tmpDir, 'scene_96_long_opening_dead.mp4'),
      1.5,
      5.5,
      '0x120B09'
    );
    const longIssues = await auditVideoDeadFramesDeterministic({
      videoPath: longOpeningDeadPath,
      sceneIndex: 95,
      orderNumber: 96,
      sceneTitle: 'Bölüm 5 Açılış (Sahne #96)',
      minDeadRunSec: 1.0,
    });
    assert.equal(longIssues.length, 1, 'Expected 1 critical local_dead_frame issue for 1.5s dark-brown opening (7.0s clip)');
    assert.equal(longIssues[0].issueCode, 'local_dead_frame');
    assert.equal(longIssues[0].severity, 'critical');
    assert.ok(
      longIssues[0].evidence.includes('açılış (ilk 3 sn)'),
      `Expected opening label in evidence, got: ${longIssues[0].evidence}`
    );
    assert.ok(
      longIssues[0].fixHint.includes('#sceneBgImg'),
      `Expected opening-specific fixHint mentioning #sceneBgImg, got: ${longIssues[0].fixHint}`
    );

    const shortOpeningDeadPath = makeOpeningDeadMp4(
      path.join(tmpDir, 'scene_96_short_opening_dead.mp4'),
      1.5,
      3.0,
      '0x120B09'
    );
    const shortIssues = await auditVideoDeadFramesDeterministic({
      videoPath: shortOpeningDeadPath,
      sceneIndex: 95,
      orderNumber: 96,
      sceneTitle: 'Kısa Açılış Ölü Kare',
      minDeadRunSec: 1.0,
    });
    assert.equal(shortIssues.length, 1, 'Expected 1 critical local_dead_frame issue for 1.5s dark-brown opening (4.5s clip)');
    assert.equal(shortIssues[0].issueCode, 'local_dead_frame');
    assert.ok(
      shortIssues[0].evidence.includes('açılış (ilk 3 sn)'),
      `Expected opening label on <=6.5s clip too, got: ${shortIssues[0].evidence}`
    );

    const cleanPath = makeCleanVividMp4(path.join(tmpDir, 'clean_vivid.mp4'), 5.0);
    const cleanIssues = await auditVideoDeadFramesDeterministic({
      videoPath: cleanPath,
      sceneIndex: 10,
      orderNumber: 11,
      sceneTitle: 'Temiz Canlı Sahne',
      minDeadRunSec: 1.0,
    });
    assert.equal(cleanIssues.length, 0, 'Clean vivid clip must return 0 local_dead_frame issues');
    console.log('✓ 1. auditVideoDeadFramesDeterministic: 1.5s #120B09 opening caught (7.0s & 4.5s) as açılış (ilk 3 sn); clean clip 0 false positives');

    // -----------------------------------------------------------------------
    // 2. `motionThemes.ts` Frame-0 Background Photo Shield & Brand Exemption
    // -----------------------------------------------------------------------
    const sampleHtml = `<!DOCTYPE html>
<html>
<head>
  <style>
    body { background: #120B09; }
    #sceneBgImg { opacity: 0; width: 100%; height: 100%; }
    .bg-photo { opacity: 0.2; }
    .title-card { opacity: 0; }
  </style>
</head>
<body>
  <img id="sceneBgImg" class="bg-img" style="opacity: 0;" src="data:image/png;base64,iVBORw0KGgo=" />
  <div class="title-card">Bölüm 5</div>
  <script>
    window.setTime = function(t, d) {
      document.getElementById('sceneBgImg').style.opacity = String(Math.min(1, t / 1.5));
    };
  </script>
</body>
</html>`;

    const fixedHtml = rethemeAndSharpenCustomHtml(
      sampleHtml,
      'terracotta_sand',
      'custom_hybrid_scene_96_96.html'
    );
    assert.match(fixedHtml, /#sceneBgImg\s*\{[^}]*opacity:\s*0\.88/i);
    assert.match(fixedHtml, /\.bg-photo\s*\{[^}]*opacity:\s*0\.88/i);
    assert.ok(fixedHtml.includes('style="opacity: 0.88;"'));
    assert.match(fixedHtml, /\.title-card\s*\{[^}]*opacity:\s*0\s*;/i);
    assert.ok(fixedHtml.includes('enforceOpeningBgPhotoVisible'));
    assert.ok(fixedHtml.includes('data-v506-bg-floor'));

    const brandIntroRaw = fs.readFileSync(
      path.join(REPO_ROOT, 'motion-engine', 'templates', 'brand_intro.html'),
      'utf-8'
    );
    const brandIntroAfter = rethemeAndSharpenCustomHtml(
      brandIntroRaw,
      'terracotta_sand',
      'brand_intro.html'
    );
    assert.equal(brandIntroAfter, brandIntroRaw, 'brand_intro.html must remain 100% untouched!');

    const fakeOutro =
      '<html><head><title>Brand Outro</title><style>#sceneBgImg{opacity:0;}</style></head><body><img id="brandLogo"/></body></html>';
    assert.equal(
      rethemeAndSharpenCustomHtml(fakeOutro, 'terracotta_sand', 'brand_outro.html'),
      fakeOutro,
      'brand_outro.html must remain 100% untouched!'
    );
    console.log('✓ 2. motionThemes.ts frame-0 bg-photo shield (#sceneBgImg/.bg-photo/.bg-img -> 0.88) & brand_intro/outro exemption passed');

    // -----------------------------------------------------------------------
    // 3. Guide (`BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html`) & Constitution Guards
    // -----------------------------------------------------------------------
    const guideHtml = fs.readFileSync(
      path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
      'utf-8'
    );
    assert.ok(guideHtml.includes('v5.0.6'), 'Guide must include v5.0.6 release notes');
    assert.ok(guideHtml.includes('v5.0.5'), 'Guide must preserve v5.0.5 release notes');
    assert.ok(guideHtml.includes('v4.8.2'), 'Guide must preserve v4.8.2 history');
    assert.ok(guideHtml.includes('(00:23)'), 'Guide must preserve (00:23) brand intro note');
    const svgCount = (guideHtml.match(/<svg\b/gi) || []).length;
    assert.ok(svgCount >= 9, `Guide must preserve >= 9 inline <svg>, found ${svgCount}`);
    assert.equal(
      /https?:\/\/(?:cdn|unpkg|jsdelivr|fonts\.googleapis|cdnjs)/i.test(guideHtml),
      false,
      'Guide must remain 100% offline with 0 CDN links'
    );

    const serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'belgeselci', 'server.ts'), 'utf-8');
    assert.ok(
      serverSrc.includes("BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"),
      'server.ts must preserve BRAND_INTRO_CACHE_VERSION = v4.8.2'
    );
    assert.ok(
      serverSrc.includes('allowFlashFallback: false'),
      'server.ts must preserve allowFlashFallback: false'
    );
    console.log(
      `✓ 3. Guide (v5.0.6, ${svgCount} SVGs, 0 CDN, v4.8.2, (00:23)) & Constitution guards passed`
    );
    console.log('\nALL v5.0.6 ISOLATED 0-LLM TESTS PASSED!');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('❌ v5.0.6 test failed:', err);
  process.exit(1);
});
