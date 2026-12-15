import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { rethemeAndSharpenCustomHtml } from '../server/motionThemes.ts';
import {
  auditFlashCutDurationDeterministic,
  auditHtmlWarpOrBlurDeterministic,
  auditMotionShrunkFrameDeterministic,
  auditVideoDeadFramesDeterministic,
  extractSceneAuditContactStrip3x1,
  isSignalStatsFrameDead,
} from '../server/qualityAuditor.ts';
import {
  readProjectSelectiveSubtitles,
  writeProjectSelectiveSubtitles,
} from '../server/selectiveSubtitlesSrt.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function runFfmpeg(args: string[]): void {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60000,
  });
}

async function runSuite(): Promise<void> {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v498_test_'));
  let passed = 0;

  try {
    // -----------------------------------------------------------------------
    // 1. Flat 2D CinemaV5 Runtime (camera3D & computeRackBlur)
    // -----------------------------------------------------------------------
    const runtimePath = path.join(WORKSPACE_ROOT, 'motion-engine', 'cinema_v5', 'cinema_v5_runtime.js');
    const runtimeSrc = await fsp.readFile(runtimePath, 'utf-8');
    const fakeDocument = {
      documentElement: { style: { setProperty: () => {} } },
      querySelectorAll: () => [],
      querySelector: () => null,
      addEventListener: () => {},
      readyState: 'complete',
    };
    const fakeWin: Record<string, unknown> = {
      document: fakeDocument,
      addEventListener: () => {},
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
      performance: { now: () => 0 },
    };
    const sandbox: Record<string, unknown> = {
      window: fakeWin,
      document: fakeDocument,
      console,
    };
    vm.runInNewContext(runtimeSrc, sandbox);
    const cv6 = fakeWin.CinemaV6 as {
      camera3D: (
        el: { style: { transform?: string } },
        t: number,
        preset?: string,
        intensity?: number,
        duration?: number
      ) => {
        transform?: string;
        rx: number;
        ry: number;
        rz: number;
        tz: number;
        scale: number;
      };
    };
    assert.ok(cv6 && typeof cv6.camera3D === 'function', 'CinemaV6.camera3D must exist');
    for (const preset of ['dolly_push', 'orbital_drift', 'aerial_tilt', 'doc_sweep', 'dramatic_reveal']) {
      for (const t of [0, 2.5, 5, 7.5, 10]) {
        const el = { style: { transform: '' } };
        const cam = cv6.camera3D(el, t, preset, 1.0, 10.0);
        assert.equal(cam.rx, 0, `${preset} rx must be 0`);
        assert.equal(cam.ry, 0, `${preset} ry must be 0`);
        assert.equal(cam.rz, 0, `${preset} rz must be 0`);
        assert.equal(cam.tz, 0, `${preset} tz must be 0`);
        assert.ok(cam.scale >= 1.0 && cam.scale <= 1.0181, `${preset} scale out of bounds: ${cam.scale}`);
        const tr = String(el.style.transform || cam.transform || '');
        assert.ok(
          !/perspective|rotateX|rotateY|rotateZ|skew/i.test(tr),
          `camera3D transform must be strictly flat 2D, got: ${tr}`
        );
      }
    }
    assert.ok(
      /function computeRackBlur\([\s\S]*?return 0;[\s\S]*?return 0;\s*\}/.test(runtimeSrc),
      'computeRackBlur must strictly return 0 (0px)'
    );
    passed++;
    console.log('[PASS 1/8] cinema_v5_runtime.js: 0deg flat 2D camera3D (all 5 presets) + 0px computeRackBlur');

    // -----------------------------------------------------------------------
    // 2. highlighter_doc.html & brand_outro.html & template flatness checks
    // -----------------------------------------------------------------------
    const hlSrc = await fsp.readFile(
      path.join(WORKSPACE_ROOT, 'motion-engine', 'templates', 'highlighter_doc.html'),
      'utf-8'
    );
    assert.ok(hlSrc.includes('text-align: left !important'), 'highlighter_doc must enforce text-align: left');
    assert.ok(hlSrc.includes('normalizeExcerptPunctuation'), 'highlighter_doc must keep punctuation attached');
    assert.ok(hlSrc.includes('.kw-hl-tail'), 'highlighter_doc must wrap trailing punctuation in nowrap span');
    assert.ok(
      !/perspective\s*\(\s*\d|rotateX\s*\(\s*[1-9]|rotateY\s*\(\s*[1-9]|skewY\s*\(\s*[1-9]/i.test(hlSrc),
      'highlighter_doc must not contain non-zero 3D warps'
    );

    const outroSrc = await fsp.readFile(
      path.join(WORKSPACE_ROOT, 'motion-engine', 'templates', 'brand_outro.html'),
      'utf-8'
    );
    assert.ok(!/tesekk[uü]r/i.test(outroSrc), 'brand_outro.html must not contain typo "tesekkürler"');
    assert.ok(outroSrc.includes('teşekkürler'), 'brand_outro.html must use proper Turkish "teşekkürler"');
    passed++;
    console.log('[PASS 2/8] highlighter_doc.html (flat 2D + left-aligned attached punctuation) & brand_outro.html');

    // -----------------------------------------------------------------------
    // 3. rethemeAndSharpenCustomHtml: strips 3D/blur, preserves backdrop-filter, skips brand_intro
    // -----------------------------------------------------------------------
    const warpedHtml = `<!doctype html><html><head><style>
      .stage { perspective: 1200px; transform-style: preserve-3d; }
      .card { transform: perspective(1000px) rotateX(6deg) rotateY(-4deg) skewY(2deg); filter: blur(6px); backdrop-filter: blur(12px); }
    </style></head><body><div class="stage"><div class="card">Test</div></div>
    <script>
      window.setTime = function(t) {
        const card = document.querySelector('.card');
        card.style.filter = 'blur(' + ((1 - t) * 8).toFixed(1) + 'px)';
        if (t > 6) card.style.opacity = '0';
      };
    </script></body></html>`;

    const cleanedHtml = rethemeAndSharpenCustomHtml(warpedHtml, 'gold_obsidian', 'custom_scene_12.html');
    assert.ok(cleanedHtml.includes('id="cinema-v498-flat-hold"'), 'must inject anti-early-fadeout flat hold script');
    assert.ok(!/rotateX\s*\(\s*-?[1-9]/i.test(cleanedHtml), 'non-zero rotateX must be stripped');
    assert.ok(!/rotateY\s*\(\s*-?[1-9]/i.test(cleanedHtml), 'non-zero rotateY must be stripped');
    assert.ok(!/skewY\s*\(\s*-?[1-9]/i.test(cleanedHtml), 'non-zero skewY must be stripped');
    assert.ok(!/(?<!-)filter:\s*blur\s*\(\s*[1-9]/i.test(cleanedHtml), 'non-backdrop filter blur(>0px) must be zeroed');
    assert.ok(/backdrop-filter:\s*blur\s*\(\s*12px\s*\)/i.test(cleanedHtml), 'backdrop-filter must be preserved');

    const brandIntroUntouched = rethemeAndSharpenCustomHtml(warpedHtml, 'gold_obsidian', 'brand_intro.html');
    assert.equal(brandIntroUntouched, warpedHtml, 'brand_intro.html must NEVER be modified');
    passed++;
    console.log('[PASS 3/8] rethemeAndSharpenCustomHtml: 0deg/0px flatten + backdrop-filter kept + brand_intro protected');

    // -----------------------------------------------------------------------
    // 4. 0-LLM HTML Warp/Blur/Early-Fade Auditor + 0-Quota Auto-Fix Verification
    // -----------------------------------------------------------------------
    const warpFindings = auditHtmlWarpOrBlurDeterministic({
      htmlContent: warpedHtml,
      sceneIndex: 98,
      orderNumber: 99,
      sceneTitle: 'Yamulmuş Kart Testi',
    });
    assert.ok(warpFindings.length >= 1, 'warped HTML must be flagged by local_html_warp_or_blur');
    assert.equal(warpFindings[0].issueCode, 'local_html_warp_or_blur');

    const postFixFindings = auditHtmlWarpOrBlurDeterministic({
      htmlContent: cleanedHtml,
      sceneIndex: 98,
      orderNumber: 99,
      sceneTitle: 'Yamulmuş Kart Testi',
    });
    assert.equal(
      postFixFindings.length,
      0,
      `cleaned HTML should pass warp/blur check with 0 findings, got: ${JSON.stringify(postFixFindings)}`
    );
    passed++;
    console.log('[PASS 4/8] auditHtmlWarpOrBlurDeterministic catches warp/blur/early-fade & 0-LLM fix clears it');

    // -----------------------------------------------------------------------
    // 5. 0-LLM Video Dead-Frame Auditor (dark-brown #140c08 tail) + 3x1 Strip
    // -----------------------------------------------------------------------
    assert.equal(isSignalStatsFrameDead({ ymin: 28, ylow: 28, yavg: 28, yhigh: 28, ymax: 28 }), true);
    assert.equal(isSignalStatsFrameDead({ ymin: 16, ylow: 32, yavg: 96, yhigh: 210, ymax: 235 }), false);

    const deadTailMp4 = path.join(tmpRoot, 'dead_tail_0647.mp4');
    runFfmpeg([
      '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=15:duration=1.2',
      '-f', 'lavfi', '-i', 'color=c=0x140c08:s=640x360:r=15:d=1.4',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0,format=yuv420p[v]',
      '-map', '[v]',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28',
      deadTailMp4,
    ]);

    const deadFindings = await auditVideoDeadFramesDeterministic({
      videoPath: deadTailMp4,
      sceneIndex: 41,
      orderNumber: 42,
      sceneTitle: 'Boş Kahverengi Bitiş Sahnesi',
    });
    assert.ok(deadFindings.length >= 1, 'dead dark-brown tail must be caught by local_dead_frame');
    assert.equal(deadFindings[0].issueCode, 'local_dead_frame');
    assert.equal(deadFindings[0].severity, 'critical');

    const stripRes = await extractSceneAuditContactStrip3x1({
      filePath: deadTailMp4,
      tempDir: tmpRoot,
    });
    assert.ok(stripRes && stripRes.base64, '3x1 contact strip JPEG must be generated');
    const stripBuf = Buffer.from(stripRes.base64, 'base64');
    assert.ok(stripBuf.length > 2000, `3x1 strip too small: ${stripBuf.length}`);
    assert.equal(stripBuf[0], 0xff);
    assert.equal(stripBuf[1], 0xd8);
    assert.equal(stripBuf[2], 0xff);
    passed++;
    console.log(
      `[PASS 5/8] auditVideoDeadFramesDeterministic (CRITICAL local_dead_frame) + 3x1 contact strip (${stripBuf.length} bytes)`
    );

    // -----------------------------------------------------------------------
    // 6. 0-LLM Flash-Cut (< 2.0s) & Shrunk Motion Frame (cropdetect) Auditors
    // -----------------------------------------------------------------------
    const flashIssue = auditFlashCutDurationDeterministic({
      scene: { orderNumber: 7, cleanTitle: 'Flaş Kesim Sahnesi', durationSec: 1.1 },
      sceneIndex: 6,
      orderNumber: 7,
      sceneTitle: 'Flaş Kesim Sahnesi',
    });
    assert.ok(flashIssue, '1.1s scene must be caught by local_flash_cut');
    assert.equal(flashIssue.issueCode, 'local_flash_cut');

    const normalIssue = auditFlashCutDurationDeterministic({
      scene: { orderNumber: 8, cleanTitle: 'Normal Sahne', durationSec: 7.4 },
      sceneIndex: 7,
      orderNumber: 8,
      sceneTitle: 'Normal Sahne',
    });
    assert.equal(normalIssue, null, '7.4s scene must not trigger local_flash_cut');

    const shrunkMp4 = path.join(tmpRoot, 'shrunk_1145.mp4');
    runFfmpeg([
      '-f', 'lavfi', '-i', 'testsrc2=size=960x540:rate=15:duration=1.4',
      '-vf', 'pad=1920:1080:480:270:black,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28',
      shrunkMp4,
    ]);
    const shrunkFinding = await auditMotionShrunkFrameDeterministic({
      videoPath: shrunkMp4,
      sceneIndex: 54,
      orderNumber: 55,
      sceneTitle: 'Kuntillet Acrud Küçülmüş Çerçeve',
    });
    assert.ok(shrunkFinding, 'black-bordered shrunk motion MP4 must be caught by cropdetect');
    assert.equal(shrunkFinding.issueCode, 'local_motion_shrunk_frame');
    passed++;
    console.log('[PASS 6/8] local_flash_cut (< 2.0s) & local_motion_shrunk_frame (cropdetect)');

    // -----------------------------------------------------------------------
    // 7. Selective Subtitles (subtitles.srt) CRUD + Path-Jail Protection
    // -----------------------------------------------------------------------
    const fakeProjectsRoot = path.join(tmpRoot, 'projects');
    await fsp.mkdir(path.join(fakeProjectsRoot, 'demo_proj'), { recursive: true });

    const initialRead = await readProjectSelectiveSubtitles(fakeProjectsRoot, 'demo_proj');
    assert.equal(initialRead.ok, true);
    if (initialRead.ok) {
      assert.equal(initialRead.exists, false);
      assert.equal(initialRead.entries.length, 0);
    }

    const writeRes = await writeProjectSelectiveSubtitles(fakeProjectsRoot, 'demo_proj', [
      { id: 'row_b', startSec: 25.5, endSec: 29.2, text: '<b>İkinci</b> alıntı satırı' },
      { id: 'row_a', startSec: 10.0, endSec: 13.75, text: 'İlk alıntı satırı' },
    ]);
    assert.equal(writeRes.ok, true);
    if (writeRes.ok) {
      assert.equal(writeRes.count, 2);
      assert.equal(writeRes.entries[0].startSec, 10);
      assert.equal(writeRes.entries[1].text, 'İkinci alıntı satırı'); // HTML stripped
    }

    const readBack = await readProjectSelectiveSubtitles(fakeProjectsRoot, 'demo_proj');
    assert.equal(readBack.ok, true);
    if (readBack.ok) {
      assert.equal(readBack.exists, true);
      assert.equal(readBack.entries.length, 2);
      assert.equal(readBack.entries[0].text, 'İlk alıntı satırı');
      assert.equal(readBack.entries[1].startSec, 25.5);
    }

    // Update: delete first, edit second, add third
    const updateRes = await writeProjectSelectiveSubtitles(fakeProjectsRoot, 'demo_proj', [
      { id: 'row_b', startSec: 25.5, endSec: 30.0, text: 'Güncellenmiş alıntı' },
      { id: 'row_c', startSec: 42.1, endSec: 46.8, text: 'Yeni eklenen satır' },
    ]);
    assert.equal(updateRes.ok, true);
    const readAfterUpdate = await readProjectSelectiveSubtitles(fakeProjectsRoot, 'demo_proj');
    assert.equal(readAfterUpdate.ok, true);
    if (readAfterUpdate.ok) {
      assert.equal(readAfterUpdate.entries.length, 2);
      assert.equal(readAfterUpdate.entries[0].text, 'Güncellenmiş alıntı');
      assert.equal(readAfterUpdate.entries[1].text, 'Yeni eklenen satır');
    }

    // Path traversal & invalid payload checks
    const traversalRead = await readProjectSelectiveSubtitles(fakeProjectsRoot, '../escape');
    assert.equal(traversalRead.ok, false);
    if (!traversalRead.ok) assert.equal(traversalRead.status, 400);

    const badTimeWrite = await writeProjectSelectiveSubtitles(fakeProjectsRoot, 'demo_proj', [
      { id: 'bad', startSec: 15, endSec: 12, text: 'Hatalı zaman' },
    ]);
    assert.equal(badTimeWrite.ok, false);
    if (!badTimeWrite.ok) assert.equal(badTimeWrite.status, 400);

    passed++;
    console.log('[PASS 7/8] subtitles.srt GET/PUT round-trip + HTML sanitize + path-jail & timestamp validation');

    // -----------------------------------------------------------------------
    // 8. Harness 04, Manual v4.9.8 & Constitution Invariants
    // -----------------------------------------------------------------------
    const qaHarness = await fsp.readFile(path.join(WORKSPACE_ROOT, 'harnesses', '04_qa_auditor.md'), 'utf-8');
    assert.ok(qaHarness.includes('3x1'), '04_qa_auditor.md must mention 3x1 multi-frame strip');
    assert.ok(qaHarness.includes('Boş / Tek-Renk Ölü Ekran'), '04_qa_auditor.md must check blank/dead frames');
    assert.ok(qaHarness.includes('Küçülmüş / Siyah Çerçeveli Animasyon'), '04_qa_auditor.md must check shrunk frame');
    assert.ok(qaHarness.includes('3D Yamulma') && qaHarness.includes('perspective'), '04_qa_auditor.md must check 3D warp/blur');

    const manualHtml = await fsp.readFile(
      path.join(WORKSPACE_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
      'utf-8'
    );
    assert.ok(manualHtml.includes('v4.9.8'), 'Manual must include v4.9.8');
    assert.ok(manualHtml.includes('v4.8.2'), 'Manual must preserve v4.8.2');
    assert.ok(manualHtml.includes('(00:23)'), 'Manual must preserve (00:23)');
    assert.equal((manualHtml.match(/https?:\/\/cdn|script\s+src=["']https?:/gi) || []).length, 0, 'Manual must have 0 CDN');
    const svgCount = (manualHtml.match(/<svg\b/gi) || []).length;
    assert.ok(svgCount >= 9, `Manual must preserve >= 9 inline <svg>, found ${svgCount}`);

    const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
    assert.ok(serverSrc.includes("BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"), 'BRAND_INTRO_CACHE_VERSION must stay v4.8.2');
    assert.ok(serverSrc.includes('/api/projects/:slug/selective-subtitles'), 'selective-subtitles route must exist');

    passed++;
    console.log(`[PASS 8/8] Harness 04 + Manual v4.9.8 (${svgCount} inline SVGs, 0 CDN) + Constitution invariants`);
    console.log(`\nALL ${passed}/8 v4.9.8 TypeScript isolated tests PASSED (0 live LLM calls).`);
  } finally {
    if (fs.existsSync(tmpRoot)) {
      await fsp.rm(tmpRoot, { recursive: true, force: true });
    }
  }
}

runSuite().catch((err) => {
  console.error('v4.9.8 TS TEST FAILED:', err);
  process.exit(1);
});
