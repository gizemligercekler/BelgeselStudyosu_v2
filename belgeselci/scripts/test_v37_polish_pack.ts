/**
 * v3.7 Premium Visual, Brand & Curator Polish Pack unit tests
 * 100% isolated in temp dirs, zero touch to projects/ or media-library/.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ARCHIVE_CLUSTER_MAX_USES_PER_DOC,
  buildStrictCuratorRejectionRulesPrompt,
  collectLocalArchiveShortlistForCurator,
  createArchiveClusterTracker,
  curateLocalArchiveInBatches,
  enforceMotionTemplateQuotas,
  extractArchiveVisualClusterSignature,
  MAX_CINEMATIC_SCENE_DURATION_SEC,
  type LocalLibraryRecord,
  type MotionQuotaSceneLike,
} from '../server.ts';

async function test1_ArchiveClusterDeduplication() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs_v37_cluster_'));
  try {
    const makeRec = (id: string, filename: string, titleTr: string, tagsTr: string[], tagsEn: string[]): LocalLibraryRecord => {
      const fp = path.join(tmpDir, filename);
      fs.writeFileSync(fp, `dummy-${id}`);
      return {
        id,
        filePath: fp,
        filename,
        mediaKind: 'image',
        width: 1920,
        height: 1080,
        orientation: 'landscape',
        cleanName: filename.replace(/\.[^.]+$/, ''),
        titleTr,
        category: 'Arşiv',
        era: 'Antik',
        originGuess: 'real',
        tagsTr,
        tagsEn,
        descriptionTr: `${titleTr} detay görünümü.`,
        qualityDecision: 'keep',
      };
    };

    const bookbinders = [
      makeRec('bb_1', 'elderly_bookbinder_workshop_01.jpg', 'Yaşlı Kitap Ciltçisi Atölyesi 1', ['kitap', 'ciltci', 'atolye', 'usta'], ['bookbinder', 'workshop', 'craftsman']),
      makeRec('bb_2', 'elderly_bookbinder_workshop_02.jpg', 'Yaşlı Kitap Ciltçisi Atölyesi 2', ['kitap', 'ciltci', 'atolye', 'usta'], ['bookbinder', 'workshop', 'craftsman']),
      makeRec('bb_3', 'elderly_bookbinder_workshop_03.jpg', 'Yaşlı Kitap Ciltçisi Atölyesi 3', ['kitap', 'ciltci', 'atolye', 'usta'], ['bookbinder', 'workshop', 'craftsman']),
      makeRec('bb_4', 'kitap_ciltcisi_masasi_alt.jpg', 'Kitap Ciltçisi Atölye Masası', ['kitap', 'ciltci', 'atolye'], ['bookbinder', 'workshop']),
    ];
    const italianStreets = [
      makeRec('it_1', 'old_italian_street_01.jpg', 'Eski İtalyan Sokağı 1', ['italyan', 'sokak', 'avrupa'], ['italian', 'street', 'alley']),
      makeRec('it_2', 'old_italian_street_02.jpg', 'Eski İtalyan Sokağı 2', ['italyan', 'sokak', 'avrupa'], ['italian', 'street', 'alley']),
      makeRec('it_3', 'old_italian_street_03.jpg', 'Eski İtalyan Sokağı 3', ['italyan', 'sokak', 'avrupa'], ['italian', 'street', 'alley']),
    ];
    const distinctMeg = makeRec('meg_1', 'gobeklitepe_limestone_pillar.jpg', 'Göbeklitepe Kireçtaşı Dikilitaş', ['gobeklitepe', 'dikilitas', 'neolitik'], ['gobeklitepe', 'megalith', 'neolithic']);

    // Verify cluster signature extraction groups numbered variants under same seriesKey
    const sig1 = extractArchiveVisualClusterSignature(bookbinders[0]);
    const sig2 = extractArchiveVisualClusterSignature(bookbinders[1]);
    assert.equal(sig1.seriesKey, sig2.seriesKey, 'Aynı serinin 01 ve 02 dosyaları aynı seriesKey üretmeli');
    assert.ok(sig1.seriesKey.length > 0, 'seriesKey boş olmamalı');

    // Tracker allows max 1 from the same series / topic cluster
    assert.equal(ARCHIVE_CLUSTER_MAX_USES_PER_DOC, 1);
    const tracker = createArchiveClusterTracker(1);
    assert.equal(tracker.isBlocked(bookbinders[0]), false);
    tracker.markUsed(bookbinders[0]);
    assert.equal(tracker.isBlocked(bookbinders[1]), true, 'Aynı seriden 2. ciltçi fotoğrafı engellenmeli');
    assert.equal(tracker.isBlocked(bookbinders[2]), true, 'Aynı seriden 3. ciltçi fotoğrafı engellenmeli');
    assert.equal(tracker.isBlocked(bookbinders[3]), true, 'Benzer konu köklerine sahip 4. ciltçi varyantı engellenmeli');
    assert.equal(tracker.isBlocked(distinctMeg), false, 'Alakasız farklı görsel engellenmemeli');

    // Shortlist diversity: even before selection, shortlist should not dump 3 duplicates of same series
    const shortlist = collectLocalArchiveShortlistForCurator({
      items: [...bookbinders, ...italianStreets, distinctMeg],
      mediaKind: 'image',
      queries: ['bookbinder workshop craftsman', 'italian street'],
      title: 'Atölye ve Sokak',
      limit: 10,
    });
    const bbInShortlist = shortlist.filter((it) => it.id.startsWith('bb_'));
    const itInShortlist = shortlist.filter((it) => it.id.startsWith('it_'));
    assert.ok(bbInShortlist.length <= 2, `Shortlist aynı ciltçi serisini şişirmemeli, gelen: ${bbInShortlist.length}`);
    assert.equal(itInShortlist.length, 1, `Aynı İtalyan sokağı serisinden shortlistte yalnızca 1 temsilci olmalı, gelen: ${itInShortlist.length}`);

    // End-to-end curateLocalArchiveInBatches: even if LLM tries to pick bb_1, bb_2, bb_3 across 3 scenes, only 1 succeeds!
    const usedIds = new Set<string>();
    const res = await curateLocalArchiveInBatches({
      scenes: [
        { sceneId: 's1', orderNumber: 1, title: 'Sahne 1', era: 'Antik', matchedExcerpt: 'Kitap ciltçisi.', mediaType: 'stock_image', mediaKind: 'image', queries: ['bookbinder workshop'] },
        { sceneId: 's2', orderNumber: 2, title: 'Sahne 2', era: 'Antik', matchedExcerpt: 'Kitap ciltçisi 2.', mediaType: 'stock_image', mediaKind: 'image', queries: ['bookbinder workshop'] },
        { sceneId: 's3', orderNumber: 3, title: 'Sahne 3', era: 'Antik', matchedExcerpt: 'Kitap ciltçisi 3.', mediaType: 'stock_image', mediaKind: 'image', queries: ['bookbinder workshop'] },
      ],
      archiveItems: [...bookbinders, distinctMeg],
      usedArchiveIds: usedIds,
      batchSize: 3,
      llmInvoker: async () => ({
        modelUsed: 'mock',
        text: JSON.stringify([
          { sceneId: 's1', orderNumber: 1, selectedId: 'bb_1', score: 9, reason: 'ok' },
          { sceneId: 's2', orderNumber: 2, selectedId: 'bb_2', score: 9, reason: 'ok' },
          { sceneId: 's3', orderNumber: 3, selectedId: 'bb_4', score: 9, reason: 'ok' },
        ]),
      }),
    });

    const pickedBookbinders = ['s1', 's2', 's3']
      .map((sid) => res.decisions.get(sid)?.selectedId)
      .filter((id): id is string => Boolean(id && id.startsWith('bb_')));
    assert.equal(
      pickedBookbinders.length,
      1,
      `Tek belgeselde aynı kitap ciltçisi serisinden en fazla 1 adet seçilebilmeli, gelen: ${JSON.stringify(pickedBookbinders)}`
    );
    console.log('✓ Test 1 geçti: Arşiv görsel küme/seri tekrar yasağı (en fazla 1 adet/seri)');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function test2_StrictModernEuropeanAnachronismRules() {
  const rules = buildStrictCuratorRejectionRulesPrompt(8);
  assert.match(rules, /kitap ciltçisi\/marangoz/i);
  assert.match(rules, /gözlüklü yaşlı usta/i);
  assert.match(rules, /Vespa\/motosiklet\/çamaşır/i);
  assert.match(rules, /İtalyan\/Avrupa sokağı/i);
  assert.match(rules, /Yunan\/Roma amfitiyatrosu/i);
  assert.match(rules, /Neolitik\/Mezopotamya/i);
  assert.match(rules, /0 PUAN ALIR VE REDDEDİLİR/i);
  console.log('✓ Test 2 geçti: Sıkı Modern / Avrupa / Anachronism 0-puan kuralları');
}

function test3_CinematicDurationClosingAndHighlighterQuotas() {
  assert.equal(MAX_CINEMATIC_SCENE_DURATION_SEC, 11);

  const scenes: MotionQuotaSceneLike[] = [];
  // 5 short (<=11s) cinematic_scene, 3 long (>11s) cinematic_scene, 5 highlighter_doc (2 non-quote + 3 quote, some adjacent), plus a closing cinematic_scene!
  for (let i = 0; i < 40; i++) {
    if (i < 5) {
      // Short <= 11s cinematic_scene -> max 3 should survive!
      scenes.push({
        title: `Kısa Geçiş ${i + 1}`,
        era: 'M.Ö. 9600',
        durationSec: 9.5,
        transcriptSnippet: 'Kısa geçiş sahnesi.',
        mediaType: 'motion_graphic',
        motionSpec: {
          template: 'cinematic_scene',
          data: { theme: 'sacred_temple', headline: `Geçiş ${i + 1}`, subtext: 'Silinmeli', keywords: ['Sil'] },
        },
      });
    } else if (i < 8) {
      // Long > 11s cinematic_scene -> ALL must be upgraded to visual template!
      scenes.push({
        title: `Uzun Başlık Kartı ${i + 1}`,
        era: 'M.Ö. 9600',
        durationSec: 15.0,
        transcriptSnippet: 'Uzun anlatım sahnesi.',
        mediaType: 'motion_graphic',
        motionSpec: {
          template: 'cinematic_scene',
          data: { theme: 'eden_paradise', headline: `Uzun ${i + 1}` },
        },
      });
    } else if (i === 10 || i === 11) {
      // Non-quote highlighter_doc -> MUST be converted even if under cap!
      scenes.push({
        title: `Düz Sahne ${i}`,
        era: 'M.Ö. 9600',
        durationSec: 14,
        transcriptSnippet: 'Bozkırda gün batarken rüzgar esiyordu.',
        mediaType: 'motion_graphic',
        motionSpec: {
          template: 'highlighter_doc',
          data: { sourceLabel: 'Not', excerpt: 'Bozkırda rüzgar esiyordu.', highlights: ['rüzgar'] },
        },
      });
    } else if (i === 15 || i === 16 || i === 20 || i === 25) {
      // Quote highlighter_doc (15 & 16 adjacent -> only 1 of them kept, plus 20 & 25 -> total 3)
      scenes.push({
        title: `Tarihi Alıntı ${i}`,
        era: 'M.Ö. 9600',
        durationSec: 14,
        transcriptSnippet: 'Klaus Schmidt raporunda "Önce tapınak geldi" demiştir.',
        mediaType: 'motion_graphic',
        motionSpec: {
          template: 'highlighter_doc',
          data: { sourceLabel: 'Klaus Schmidt', excerpt: '"Önce tapınak geldi."', highlights: ['Önce tapınak'] },
        },
      });
    } else if (i === 39) {
      // Final closing/farewell scene with <= 11s duration -> MUST STILL NEVER be cinematic_scene!
      scenes.push({
        title: 'Kapanış ve Veda',
        era: 'M.Ö. 9600',
        durationSec: 8.0,
        transcriptSnippet: 'İzlediğiniz için teşekkürler, yeni bölümler için abone olmayı unutmayın.',
        mediaType: 'motion_graphic',
        motionSpec: {
          template: 'cinematic_scene',
          data: { theme: 'cosmos_stars', headline: 'İzlediğiniz için teşekkürler' },
        },
      });
    } else {
      scenes.push({
        title: `Normal Sahne ${i + 1}`,
        era: 'M.Ö. 9600',
        durationSec: 10,
        mediaType: 'stock_video',
      });
    }
  }

  const res = enforceMotionTemplateQuotas(scenes, { totalDocumentaryScenes: 40 });

  const keptCinematic = res.scenes
    .map((s, idx) => ({ s, idx }))
    .filter(({ s }) => s.mediaType === 'motion_graphic' && s.motionSpec?.template === 'cinematic_scene');

  assert.equal(keptCinematic.length, 3, `cinematic_scene belgesel boyunca max 3 olmalı, gelen: ${keptCinematic.length}`);
  for (const { s, idx } of keptCinematic) {
    assert.ok((s.durationSec ?? 0) <= 11, `Kalan cinematic_scene #${idx} <= 11sn olmalı, gelen: ${s.durationSec}`);
  }

  // Long (>11s) scenes 5, 6, 7 must have been converted to visual templates
  for (const longIdx of [5, 6, 7]) {
    const tpl = res.scenes[longIdx].motionSpec?.template;
    assert.notEqual(tpl, 'cinematic_scene', `>11sn sahne #${longIdx} cinematic_scene kalamaz!`);
    assert.ok(
      tpl === 'living_photo' || tpl === 'annotated_photo' || tpl === 'parallax_stage',
      `>11sn sahne #${longIdx} görselli şablona dönmeli, gelen: ${tpl}`
    );
  }

  // Closing farewell scene (#39) must be visual living_photo, NEVER cinematic_scene
  assert.equal(
    res.scenes[39].motionSpec?.template,
    'living_photo',
    `Kapanış/veda sahnesi living_photo olmalı, gelen: ${res.scenes[39].motionSpec?.template}`
  );

  // Non-quote highlighter_doc scenes (#10, #11) must be converted
  assert.notEqual(res.scenes[10].motionSpec?.template, 'highlighter_doc', 'Alıntı içermeyen sahne highlighter_doc kalamaz');
  assert.notEqual(res.scenes[11].motionSpec?.template, 'highlighter_doc', 'Alıntı içermeyen sahne highlighter_doc kalamaz');

  // Quote highlighter_doc: max 3, never adjacent (#15 and #16 cannot both be highlighter_doc)
  const keptHl = res.scenes
    .map((s, idx) => ({ s, idx }))
    .filter(({ s }) => s.mediaType === 'motion_graphic' && s.motionSpec?.template === 'highlighter_doc');
  assert.ok(keptHl.length >= 2 && keptHl.length <= 3, `Alıntı highlighter_doc sayısı 2-3 olmalı, gelen: ${keptHl.length}`);
  assert.ok(
    !(res.scenes[15].motionSpec?.template === 'highlighter_doc' && res.scenes[16].motionSpec?.template === 'highlighter_doc'),
    'Ardışık 2 highlighter_doc yasak!'
  );

  console.log('✓ Test 3 geçti: cinematic_scene (max 3, <=11sn, kapanış yasağı) & highlighter_doc kotaları');
}

async function main() {
  await test1_ArchiveClusterDeduplication();
  test2_StrictModernEuropeanAnachronismRules();
  test3_CinematicDurationClosingAndHighlighterQuotas();
  console.log('\nTÜM v3.7 POLISH PAKETİ BİRİM TESTLERİ BAŞARIYLA GEÇTİ!');
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
