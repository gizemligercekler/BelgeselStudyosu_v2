/**
 * Surgical Package A unit tests (100% isolated in temp dirs, zero touch to projects/ or media-library/):
 *  1. Template quota rules: cinematic_scene <= 8% (max 4), highlighter_doc <= 3
 *  2. Strict ban on consecutive highlighter_doc scenes (both globally and among motion_graphic scenes)
 *  3. custom_html DOM sanitizer protects main/app/content wrapper containers while hiding small timer/HUD leaf widgets
 *  4. AI image prompt sanitizer strips English document / archival record / plaque / poster / infographic triggers
 *  5. resetProjectPlanAndMediaOnDisk preserves root narrator audio files (.mp3 / .wav) while clearing timeline & media/
 *  6. Era/civilization mismatch rules present in archive curator prompt
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildArchiveCuratorSystemInstruction,
  enforceMotionTemplateQuotas,
  resetProjectPlanAndMediaOnDisk,
  sanitizeCustomMotionHtml,
  stripAiImageTextTriggers,
  type MotionQuotaSceneLike,
} from '../server.ts';

async function testTemplateQuotaAndNoBackToBackHighlighter() {
  // Build a 50-scene documentary where LLM erroneously dumped 18 cinematic_scene and 10 highlighter_doc (many consecutive!)
  const scenes: MotionQuotaSceneLike[] = [];
  for (let i = 0; i < 50; i++) {
    if (i < 18) {
      scenes.push({
        title: `Anlatı Sahnesi ${i + 1}`,
        era: 'M.Ö. 9600 · Göbeklitepe',
        durationSec: 16,
        transcriptSnippet: 'Göbeklitepe dikilitaşları Neolitik çağın en büyük gizemlerinden biridir.',
        mediaType: 'motion_graphic',
        motionSpec: {
          template: 'cinematic_scene',
          data: {
            theme: 'sacred_temple',
            eraLabel: 'M.Ö. 9600',
            headline: `Dikilitaş ${i + 1}`,
            subtext: 'Uzun sıkıcı PowerPoint paragrafı buraya tekrar yazılmıştı.',
            keywords: ['Günümüz', 'Refleksi', 'Çünkü', 'Bugün'],
          },
        },
      });
    } else if (i < 28) {
      // 10 consecutive highlighter_doc scenes!
      scenes.push({
        title: i % 2 === 0 ? `Arkeoloji Kaydı ${i}` : `Sahne ${i}`,
        era: 'M.Ö. 9600',
        durationSec: 18,
        transcriptSnippet:
          i === 18 || i === 22 || i === 26
            ? 'Klaus Schmidt raporunda şu tarihi alıntı yer almaktadır: "Önce tapınak geldi."'
            : 'Taş sütunlar dairesel planla yerleştirilmişti.',
        mediaType: 'motion_graphic',
        motionSpec: {
          template: 'highlighter_doc',
          data: {
            sourceLabel: 'Arşiv',
            excerpt: 'Örnek metin.',
            highlights: ['Örnek'],
            paperStyle: 'parchment_dark',
          },
        },
      });
    } else {
      scenes.push({
        title: `Doğa Sahnesi ${i + 1}`,
        era: 'M.Ö. 9600',
        durationSec: 10,
        mediaType: 'stock_video',
      });
    }
  }

  const res = enforceMotionTemplateQuotas(scenes, { totalDocumentaryScenes: 50 });

  const retainedCinematic = res.scenes.filter(
    (s) => s.mediaType === 'motion_graphic' && s.motionSpec?.template === 'cinematic_scene'
  );
  const retainedHighlighter = res.scenes.filter(
    (s) => s.mediaType === 'motion_graphic' && s.motionSpec?.template === 'highlighter_doc'
  );

  assert.ok(
    retainedCinematic.length <= 4,
    `cinematic_scene must be capped to <= 4 (8% of 50), got ${retainedCinematic.length}`
  );
  assert.ok(
    retainedHighlighter.length <= 3,
    `highlighter_doc must be capped to <= 3, got ${retainedHighlighter.length}`
  );
  assert.ok(res.downgradedCinematicCount >= 14, 'Excess cinematic_scene items must be upgraded');
  assert.ok(res.downgradedHighlighterCount >= 7, 'Excess highlighter_doc items must be upgraded');

  // Verify retained cinematic_scene has NO subtext paragraph & NO random keyword chips
  for (const cs of retainedCinematic) {
    assert.equal(cs.motionSpec?.data?.subtext, '', 'Retained cinematic_scene must have empty subtext');
    assert.deepEqual(cs.motionSpec?.data?.keywords, [], 'Retained cinematic_scene must have empty keywords');
  }

  // Verify NEVER 2 highlighter_doc back-to-back (neither adjacent scenes nor adjacent motion_graphics)
  let prevWasHighlighter = false;
  let prevMotionWasHighlighter = false;
  for (let i = 0; i < res.scenes.length; i++) {
    const s = res.scenes[i];
    const isHl = s.mediaType === 'motion_graphic' && s.motionSpec?.template === 'highlighter_doc';
    assert.equal(
      prevWasHighlighter && isHl,
      false,
      `Consecutive highlighter_doc forbidden at scene index ${i}`
    );
    if (s.mediaType === 'motion_graphic') {
      assert.equal(
        prevMotionWasHighlighter && isHl,
        false,
        `Consecutive motion_graphic highlighter_doc forbidden at scene index ${i}`
      );
      prevMotionWasHighlighter = isHl;
    }
    prevWasHighlighter = isHl;
  }

  // Verify upgraded scenes use visual/live templates
  const upgradedVisuals = res.scenes.filter(
    (s) =>
      s.mediaType === 'motion_graphic' &&
      (s.motionSpec?.template === 'living_photo' ||
        s.motionSpec?.template === 'annotated_photo' ||
        s.motionSpec?.template === 'parallax_stage')
  );
  assert.ok(upgradedVisuals.length >= 21, `Expected >= 21 upgraded visual scenes, got ${upgradedVisuals.length}`);
}

function testCustomHtmlSanitizerPreservesMainContainers() {
  const html = `<!DOCTYPE html>
<html lang="tr">
<body>
  <div id="stage" class="stage">
    <canvas id="bgCanvas" width="1920" height="1080"></canvas>
    <main id="app" class="content-wrap">
      <h1>Göbeklitepe Akbaba Taşı</h1>
      <div class="diagram-wrapper">
        <p>T-biçimli dikilitaş üzerindeki kabartmalar.</p>
        <div class="hud-timer">SAHNE ZAMANI: 10.4s / 18.0s</div>
      </div>
    </main>
    <aside class="debug-badge">00:11 / 00:18</aside>
  </div>
</body>
</html>`;

  const sanitized = sanitizeCustomMotionHtml(html);

  // Main/app/stage/diagram-wrapper must NEVER receive data-sanitized-forbidden="1"
  assert.doesNotMatch(
    sanitized,
    /<main\b[^>]*data-sanitized-forbidden="1"/i,
    'Sanitizer must NEVER hide <main id="app">'
  );
  assert.doesNotMatch(
    sanitized,
    /<div[^>]*id="stage"[^>]*data-sanitized-forbidden="1"/i,
    'Sanitizer must NEVER hide #stage'
  );
  assert.doesNotMatch(
    sanitized,
    /<div[^>]*class="diagram-wrapper"[^>]*data-sanitized-forbidden="1"/i,
    'Sanitizer must NEVER hide parent wrapper div'
  );

  // Small leaf HUD timer widgets MUST be hidden
  assert.match(
    sanitized,
    /<div[^>]*class="hud-timer"[^>]*data-sanitized-forbidden="1"/i,
    'Small HUD timer leaf div should be sanitized'
  );
  assert.match(
    sanitized,
    /<aside[^>]*class="debug-badge"[^>]*data-sanitized-forbidden="1"/i,
    'Small debug timer aside should be sanitized'
  );

  // Runtime script must enforce bottom-up traversal and height < 220px guard
  assert.ok(sanitized.includes('rect.height >= 220'), 'Runtime sanitizer must protect containers >= 220px tall');
  assert.ok(sanitized.includes('nodes.length - 1; i >= 0; i--'), 'Runtime sanitizer must traverse bottom-up');
}

function testAiImagePromptTextTriggerBan() {
  const dirty =
    'Archival record: The Vulture Stone, museum plaque next to a labeled diagram and newspaper headline, vintage poster style of 9600 BCE limestone pillar, infographic text overlay, full-frame edge-to-edge photograph';
  const cleaned = stripAiImageTextTriggers(dirty);
  assert.doesNotMatch(cleaned, /archival\s+record/i);
  assert.doesNotMatch(cleaned, /museum\s+plaque/i);
  assert.doesNotMatch(cleaned, /labeled\s+diagram/i);
  assert.doesNotMatch(cleaned, /newspaper/i);
  assert.doesNotMatch(cleaned, /poster/i);
  assert.doesNotMatch(cleaned, /infographic/i);
  assert.doesNotMatch(cleaned, /text\s+overlay/i);
  assert.match(cleaned, /9600 BCE limestone pillar/i);
}

async function testResetPreservesNarratorAudioOnDisk() {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'bs_reset_audio_guard_'));
  try {
    const slug = 'test_gobekli_isolated';
    const projDir = path.join(tmpRoot, slug);
    const mediaAiDir = path.join(projDir, 'media', 'ai_images');
    const mediaMotionDir = path.join(projDir, 'media', 'motion');
    await fsp.mkdir(mediaAiDir, { recursive: true });
    await fsp.mkdir(mediaMotionDir, { recursive: true });

    // Create simulated narrator audio files at project root + timeline + disposable media
    const mp3Path = path.join(projDir, 'gobeklitepe_belgeseli.mp3');
    const wavPath = path.join(projDir, 'input.wav');
    const tlPath = path.join(projDir, 'timeline.json');
    const dummyMotion = path.join(mediaMotionDir, '01_test.mp4');

    await fsp.writeFile(mp3Path, Buffer.from('ID3_FAKE_NARRATOR_AUDIO_BYTES_12345'));
    await fsp.writeFile(wavPath, Buffer.from('RIFF_FAKE_WAV_BYTES_67890'));
    await fsp.writeFile(tlPath, JSON.stringify({ scenes: [] }));
    await fsp.writeFile(dummyMotion, Buffer.from('FAKE_MP4_DATA'));

    const result = await resetProjectPlanAndMediaOnDisk(slug, tmpRoot, {
      backupAiImagesToLibrary: false,
    });

    assert.equal(result.ok, true);
    assert.equal(result.removedTimelineJson, true);
    assert.equal(fs.existsSync(tlPath), false, 'timeline.json should be removed on reset');
    assert.equal(fs.existsSync(dummyMotion), false, 'media/motion clip should be cleared on reset');

    // CRITICAL: Root narrator audio files MUST survive intact!
    assert.equal(fs.existsSync(mp3Path), true, 'gobeklitepe_belgeseli.mp3 MUST be preserved on reset!');
    assert.equal(fs.existsSync(wavPath), true, 'input.wav MUST be preserved on reset!');
    assert.ok(
      result.preservedAudioFiles.includes('gobeklitepe_belgeseli.mp3') &&
        result.preservedAudioFiles.includes('input.wav'),
      `Expected preservedAudioFiles to list both audio files, got ${JSON.stringify(result.preservedAudioFiles)}`
    );
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
}

function testArchiveCuratorEraConsistencyRule() {
  const prompt = buildArchiveCuratorSystemInstruction(7, 'primary');
  assert.match(prompt, /Hitit/i, 'Archive curator prompt must explicitly forbid mismatched Hitit era');
  assert.match(prompt, /Asur/i, 'Archive curator prompt must explicitly forbid mismatched Asur era');
  assert.match(prompt, /Roma/i, 'Archive curator prompt must explicitly forbid mismatched Roma era');
  assert.match(prompt, /kitap ciltçisi/i, 'Archive curator prompt must explicitly forbid modern bookbinder');
  assert.match(prompt, /0 PUAN/i);
}

async function main() {
  await testTemplateQuotaAndNoBackToBackHighlighter();
  testCustomHtmlSanitizerPreservesMainContainers();
  testAiImagePromptTextTriggerBan();
  await testResetPreservesNarratorAudioOnDisk();
  testArchiveCuratorEraConsistencyRule();
  console.log('[OK] All Surgical Package A unit tests passed!');
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
