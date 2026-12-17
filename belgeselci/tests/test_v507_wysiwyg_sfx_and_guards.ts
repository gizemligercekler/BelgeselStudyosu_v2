/**
 * Belgesel Stüdyosu v5.0.7 — İzole & 0-LLM Doğrulama Test Paketi
 *
 * Kapsam:
 *  1. Sahne #2 (`stock_video`) hayalet ateş (`fire.mp3`) = 0 (eski imagePrompt/stockQueries göz ardı).
 *  2. Sahne #3 (`ai_video`) hayalet su/nehir (`river.mp3` / `sea.mp3`) = 0 (kıyısında / coastal / wheat field / plow kalkanı).
 *  3. Gerçek deniz/dalga sahnesi -> `sea.mp3` (river değil), gerçek gece ateşi -> `fire.mp3` (regresyonsuz).
 *  4. Tek-Kaynak WYSIWYG SFX kilidi & susturma (`muteAutoSfx`, `sfxMuted`, `customSfx.path`, `sfxLocked`, `sfxVolumeDb`, `relPath`/`previewUrl`).
 *  5. `render-engine/render_v2.py` çift emniyetli susturma kalkanı (`should_skip_real_sfx_event_for_scene`) — eski `timeline.json` kayıtlarında bile sessiz.
 *  6. QA bayat HTML animasyonlarında kesin `orderNumbers` (`#47, #109`) & `summaryLabelTr`.
 *  7. `living_photo` güneşli gündüz dış mekân meşale kalkanı (`#113` dersi) — otomatik `torch_fire` elenir, `userManual: true` ve gece mağarası korunur.
 *  8. 0-LLM Türkçe özel isim & imla kalkanı (`#109` dersi) + QA Zero-Click Safe Auto-Heal & tek-tık Geri Al (`revertQualityAuditBatchFix`).
 *  9. Çevrimdışı Kılavuz & Anayasa Kalkanları (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.0.7`).
 *
 * Kurallar:
 *  - YALNIZCA `os.tmpdir()` altında çalışır ve `finally` bloğunda silinir.
 *  - 0 canlı LLM / API çağrısı yapar.
 *  - `projects/` ve `media-library/` dosyalarına ASLA dokunmaz.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import type { SfxLibraryCategoryStatus } from '../src/types/editor.ts';
import {
  matchRealSfxForScenes,
  detectSceneSfxVisualMismatch,
  isStockMediaScene,
  hasExplicitVisualWater,
  resolveRecommendedSfxRelPath,
  type SfxMatchableScene,
} from '../src/utils/sfxMatcher.ts';
import { computeAutoSfxPlanPreview } from '../server/sceneSfxLibrary.ts';
import {
  filterSceneActorsForContext,
  isDaylightOutdoorTorchForbidden,
  sanitizeMotionTitle,
  sanitizeMotionSubtitle,
  sanitizeCleanEraBadge,
} from '../server/motionTextSanitizer.ts';
import {
  sanitizeTurkishProperNouns,
  detectTurkishProperNounErrors,
  sanitizeHtmlVisibleTurkishProperNouns,
} from '../server/turkishProperNounSanitizer.ts';
import {
  runDeterministicPreAudit,
  runZeroClickSafeAutoHeal,
  revertQualityAuditBatchFix,
} from '../server/qualityAuditor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function makeTestCategories(): SfxLibraryCategoryStatus[] {
  return [
    {
      id: 'fire_crackle',
      labelTr: 'Ateş Çıtırtısı',
      descriptionTr: 'Meşale ve ateş çıtırtısı',
      keywordsTr: ['ateş', 'meşale', 'alev', 'kor', 'yangın'],
      keywordsEn: ['fire', 'flame', 'flames', 'torch', 'torches', 'bonfire', 'campfire', 'embers'],
      actorTriggers: ['torch_fire', 'fire', 'embers'],
      defaultDb: -16,
      maxDurationSec: 8,
      fadeInSec: 0.5,
      fadeOutSec: 0.6,
      ready: true,
      files: [
        {
          name: 'fire.mp3',
          path: 'ambience/fire.mp3',
          durationSec: 12,
          url: '/api/sfx-preview?path=ambience%2Ffire.mp3',
        },
      ],
    },
    {
      id: 'water_river',
      labelTr: 'Su / Deniz / Nehir',
      descriptionTr: 'Deniz dalgası ve nehir akışı',
      keywordsTr: ['deniz', 'dalga', 'dalgalar', 'nehir', 'akarsu', 'şelale', 'gemi'],
      keywordsEn: ['ocean', 'sea', 'waves', 'river', 'stream', 'waterfall', 'sailing', 'harbor'],
      actorTriggers: ['water_shimmer', 'sailing_ship'],
      defaultDb: -17,
      maxDurationSec: 8,
      fadeInSec: 0.5,
      fadeOutSec: 0.6,
      ready: true,
      files: [
        {
          name: 'river.mp3',
          path: 'ambience/river.mp3',
          durationSec: 12,
          url: '/api/sfx-preview?path=ambience%2Friver.mp3',
        },
        {
          name: 'sea.mp3',
          path: 'ambience/sea.mp3',
          durationSec: 12,
          url: '/api/sfx-preview?path=ambience%2Fsea.mp3',
        },
      ],
    },
    {
      id: 'wind_desert',
      labelTr: 'Rüzgâr',
      descriptionTr: 'Çöl ve bozkır rüzgârı',
      keywordsTr: ['rüzgar', 'fırtına', 'çöl', 'kum'],
      keywordsEn: ['wind', 'desert', 'sandstorm', 'breeze'],
      actorTriggers: ['wind'],
      defaultDb: -18,
      maxDurationSec: 8,
      fadeInSec: 0.5,
      fadeOutSec: 0.6,
      ready: true,
      files: [
        {
          name: 'wind.mp3',
          path: 'ambience/wind.mp3',
          durationSec: 12,
          url: '/api/sfx-preview?path=ambience%2Fwind.mp3',
        },
      ],
    },
    {
      id: 'temple_ambience',
      labelTr: 'Tapınak Yankısı',
      descriptionTr: 'Tapınak ve taş salon yankısı',
      keywordsTr: ['tapınak', 'mabet', 'sunak'],
      keywordsEn: ['temple', 'sanctuary', 'cathedral'],
      actorTriggers: [],
      defaultDb: -18,
      maxDurationSec: 8,
      fadeInSec: 0.5,
      fadeOutSec: 0.6,
      ready: true,
      files: [
        {
          name: 'temple.mp3',
          path: 'ambience/temple.mp3',
          durationSec: 12,
          url: '/api/sfx-preview?path=ambience%2Ftemple.mp3',
        },
      ],
    },
  ];
}

function createIsolatedSfxDir(tmpDir: string): string {
  const sfxRoot = path.join(tmpDir, 'sfx-library');
  const ambDir = path.join(sfxRoot, 'ambience');
  fs.mkdirSync(ambDir, { recursive: true });
  for (const name of ['fire.mp3', 'river.mp3', 'sea.mp3', 'wind.mp3', 'temple.mp3']) {
    fs.writeFileSync(path.join(ambDir, name), Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00test'));
  }
  return sfxRoot;
}

function runPythonSnippet(scriptPath: string): string {
  const candidates = process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'];
  let lastErr: unknown = null;
  for (const bin of candidates) {
    try {
      return execFileSync(bin, [scriptPath], {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        lastErr = err;
        continue;
      }
      const stderr = (err as { stderr?: string | Buffer } | null)?.stderr;
      const msg = stderr ? String(stderr) : String(err);
      throw new Error(`Python script failed (${bin}): ${msg}`);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'belgeselci_v507_'));
  let passed = 0;

  try {
    const categories = makeTestCategories();
    const sfxRoot = createIsolatedSfxDir(tmpDir);

    // =========================================================================
    // TEST 1: Sahne #2 (stock_video) Hayalet Ateş = 0
    // =========================================================================
    {
      const scene2Stock: SfxMatchableScene = {
        orderNumber: 2,
        mediaType: 'stock_video',
        startSec: 8,
        endSec: 18,
        durationSec: 10,
        cleanTitle: 'Antik Taş Harabeler',
        narration: 'Bu antik şehir zamanın külleri altında sessizce uyuyordu.',
        // Planlayıcıdan kalma kullanılmayan eski prompt & sorgular (ateş içeriyor!)
        imagePrompt: 'Smoldering embers rising from dark volcanic ruins at night, burning fire',
        stockQueries: ['smoldering embers ancient fire ruins'],
        filename: 'pixabay_v_172471.mp4',
        candidatesUsed: [
          {
            source: 'pixabay',
            title: 'ancient-ruin, stone, marble, arch',
            id: '172471',
          },
        ],
      };

      assert.equal(isStockMediaScene(scene2Stock), true, 'Sahne #2 stock_video olarak tanınmalı');

      const realEvents = matchRealSfxForScenes([scene2Stock], categories, {
        minCategoryGapSec: 0,
        maxDensityRatio: 1,
        allowAutoGuess: true,
      });
      const fireEv = realEvents.find(
        (ev) => ev.categoryId === 'fire_crackle' || (ev.fileName || '').toLowerCase().includes('fire')
      );
      assert.equal(
        fireEv,
        undefined,
        `Sahne #2 stock_video (ancient-ruin, stone, marble, arch) için fire.mp3 ASLA atanmamalı! Gelen: ${JSON.stringify(realEvents)}`
      );

      const autoPreview = await computeAutoSfxPlanPreview({
        sfxRootDir: sfxRoot,
        scenes: [scene2Stock as unknown as Record<string, unknown>],
        allowAutoGuess: true,
      });
      const previewFire = autoPreview.find((item) =>
        (item.relPath || '').toLowerCase().includes('fire')
      );
      assert.equal(
        previewFire,
        undefined,
        `computeAutoSfxPlanPreview Sahne #2 için fire.mp3 atamamalı! Gelen: ${JSON.stringify(autoPreview)}`
      );

      const mismatchWithFire = detectSceneSfxVisualMismatch({
        ...scene2Stock,
        customSfx: { path: 'ambience/fire.mp3', volumeDb: -16 },
      });
      assert.equal(
        mismatchWithFire.hasMismatch,
        true,
        'Taş harabe stock_video sahnesine fire.mp3 bağlanırsa görsel-işitsel uyumsuzluk yakalanmalı'
      );

      console.log('✓ [1/9] Sahne #2 (stock_video) hayalet ateş kalkanı: fire.mp3 = 0');
      passed++;
    }

    // =========================================================================
    // TEST 2: Sahne #3 (ai_video) Hayalet Su/Nehir = 0 (Kıyı / Tarla / Saban)
    // =========================================================================
    {
      const scene3Plow: SfxMatchableScene = {
        orderNumber: 3,
        mediaType: 'ai_video',
        startSec: 18,
        endSec: 28,
        durationSec: 10,
        cleanTitle: '1928 Suriye Kıyısında Çiftçinin Sabanı',
        narration: '1928 baharında Suriye kıyısındaki bir tarlada çiftçinin sabanı taşa çarptı.',
        imagePrompt:
          '1928 Syrian coastal wheat field under golden morning sun, farmer guiding a wooden ox-drawn iron plow across dry rocky soil with coastal hills and ancient tomb slabs buried beneath the farmland',
        filename: 'scene_003_ai_video.mp4',
      };

      assert.equal(
        hasExplicitVisualWater(
          `${scene3Plow.imagePrompt!.toLowerCase()} ${scene3Plow.cleanTitle!.toLowerCase()}`,
          '',
          new Set<string>()
        ),
        false,
        'Suriye kıyısında buğday tarlası ve saban sahnesi için hasExplicitVisualWater false olmalı'
      );

      const realEvents = matchRealSfxForScenes([scene3Plow], categories, {
        minCategoryGapSec: 0,
        maxDensityRatio: 1,
        allowAutoGuess: true,
      });
      const waterEv = realEvents.find(
        (ev) =>
          ev.categoryId === 'water_river' ||
          (ev.fileName || '').toLowerCase().includes('river') ||
          (ev.fileName || '').toLowerCase().includes('sea')
      );
      assert.equal(
        waterEv,
        undefined,
        `Sahne #3 (coastal wheat field / plow) için river.mp3 / sea.mp3 ASLA atanmamalı! Gelen: ${JSON.stringify(realEvents)}`
      );

      const autoPreview = await computeAutoSfxPlanPreview({
        sfxRootDir: sfxRoot,
        scenes: [scene3Plow as unknown as Record<string, unknown>],
      });
      const previewWater = autoPreview.find((item) => {
        const rel = (item.relPath || '').toLowerCase();
        return rel.includes('river') || rel.includes('sea');
      });
      assert.equal(
        previewWater,
        undefined,
        `computeAutoSfxPlanPreview Sahne #3 için su sesi atamamalı! Gelen: ${JSON.stringify(autoPreview)}`
      );

      console.log('✓ [2/9] Sahne #3 (ai_video coastal wheat field / plow) hayalet su kalkanı: river/sea = 0');
      passed++;
    }

    // =========================================================================
    // TEST 3: Gerçek Deniz/Dalga -> sea.mp3 & Gerçek Gece Ateşi -> fire.mp3
    // =========================================================================
    {
      const realSeaScene: SfxMatchableScene = {
        orderNumber: 4,
        mediaType: 'ai_image',
        startSec: 30,
        endSec: 40,
        durationSec: 10,
        cleanTitle: 'Fenike Gemisi ve Akdeniz Dalgaları',
        narration: 'Fenike ticaret gemisi Akdeniz dalgalarını yararak yol aldı.',
        imagePrompt:
          'Ancient Phoenician cedar ship sailing across crashing ocean waves on the open Mediterranean sea, white sea foam splashing against wooden hull',
      };

      const realFireScene: SfxMatchableScene = {
        orderNumber: 5,
        mediaType: 'ai_image',
        startSec: 50,
        endSec: 60,
        durationSec: 10,
        cleanTitle: 'Gece Tapınak Ateşi',
        narration: 'Gece karanlığında tapınak meşaleleri ve kurban ateşi harlandı.',
        imagePrompt:
          'Dark nocturnal stone altar lit by roaring bonfire flames, burning torches and glowing embers rising in night darkness',
      };

      const realEvents = matchRealSfxForScenes([realSeaScene, realFireScene], categories, {
        minCategoryGapSec: 5,
        maxDensityRatio: 1,
        allowAutoGuess: true,
      });

      const seaEv = realEvents.find((ev) => ev.sceneIndex === 0);
      assert.ok(seaEv, 'Gerçek deniz/dalga sahnesine water_river kategorisi eşleşmeli');
      assert.equal(
        seaEv.fileName,
        'sea.mp3',
        `Deniz/dalga sahnesinde river.mp3 değil sea.mp3 tercih edilmeli! Gelen: ${seaEv.fileName}`
      );

      const fireEv = realEvents.find((ev) => ev.sceneIndex === 1);
      assert.ok(fireEv, 'Gerçek gece ateş/meşale sahnesine fire_crackle eşleşmeli');
      assert.equal(fireEv.fileName, 'fire.mp3', 'Ateş sahnesinde fire.mp3 seçilmeli');

      const recSea = resolveRecommendedSfxRelPath('sea', undefined, [
        'ambience/river.mp3',
        'ambience/sea.mp3',
      ]);
      assert.equal(
        recSea.relPath,
        'ambience/sea.mp3',
        'resolveRecommendedSfxRelPath sea için sea.mp3 seçmeli'
      );

      console.log('✓ [3/9] Gerçek deniz sahnesi -> sea.mp3, gerçek gece ateşi -> fire.mp3');
      passed++;
    }

    // =========================================================================
    // TEST 4: Tek-Kaynak WYSIWYG Kullanıcı Kilidi, Susturma & sfxVolumeDb
    // =========================================================================
    {
      const baseFirePrompt =
        'Dark night campfire with roaring flames, burning torches and sparks in the darkness';

      const scenes: SfxMatchableScene[] = [
        // 0: muteAutoSfx = true -> KESİNLİKLE ATLANMALI
        {
          orderNumber: 10,
          mediaType: 'ai_image',
          startSec: 0,
          endSec: 10,
          durationSec: 10,
          cleanTitle: 'Susturulmuş Ateş',
          imagePrompt: baseFirePrompt,
          muteAutoSfx: true,
        },
        // 1: customSfx.path tanımlı -> İKİNCİ SFX BİNMESİN, KESİNLİKLE ATLANMALI
        {
          orderNumber: 11,
          mediaType: 'ai_image',
          startSec: 20,
          endSec: 30,
          durationSec: 10,
          cleanTitle: 'Özel SFX Ateş',
          imagePrompt: baseFirePrompt,
          customSfx: { path: 'ambience/wind.mp3', volumeDb: -20 },
        },
        // 2: sfxLocked = true (boş kilit) -> KESİNLİKLE ATLANMALI
        {
          orderNumber: 12,
          mediaType: 'ai_image',
          startSec: 40,
          endSec: 50,
          durationSec: 10,
          cleanTitle: 'Sessizliğe Kilitli Ateş',
          imagePrompt: baseFirePrompt,
          sfxLocked: true,
        },
        // 3: Normal aktif sahne + özel sfxVolumeDb = -22 -> ÜRETİLMELİ ve -22 dB + previewUrl taşımalı
        {
          orderNumber: 13,
          mediaType: 'ai_image',
          startSec: 60,
          endSec: 70,
          durationSec: 10,
          cleanTitle: 'Aktif Gece Ateşi',
          imagePrompt: baseFirePrompt,
          sfxVolumeDb: -22,
        },
      ];

      const events = matchRealSfxForScenes(scenes, categories, {
        minCategoryGapSec: 0,
        maxDensityRatio: 1,
        allowAutoGuess: true,
      });

      assert.equal(
        events.length,
        1,
        `Yalnızca 1 aktif (kilitsiz/susturulmamış) sahne üretilmeli! Gelen: ${JSON.stringify(events)}`
      );
      assert.equal(events[0].sceneIndex, 3);
      assert.equal(events[0].orderNumber, 13);
      assert.equal(events[0].volumeDb, -22, 'Sahnenin sayısal sfxVolumeDb (-22) ayarı korunmalı');
      assert.equal(events[0].relPath, 'ambience/fire.mp3');
      assert.ok(
        events[0].previewUrl && events[0].previewUrl.startsWith('/api/sfx-preview?path='),
        `previewUrl /api/sfx-preview ile başlamalı: ${events[0].previewUrl}`
      );

      console.log('✓ [4/9] WYSIWYG kullanıcı kilidi (muteAutoSfx/customSfx/sfxLocked) & sfxVolumeDb + previewUrl');
      passed++;
    }

    // =========================================================================
    // TEST 5: render-engine/render_v2.py Çift Emniyetli Susturma Kalkanı
    // =========================================================================
    {
      const renderV2Path = path.join(REPO_ROOT, 'render-engine', 'render_v2.py');
      assert.ok(fs.existsSync(renderV2Path), 'render_v2.py mevcut olmalı');

      const pyScriptPath = path.join(tmpDir, 'check_render_v2_guard.py');
      const pyCode = `
import ast, pathlib

src_path = pathlib.Path(${JSON.stringify(renderV2Path)})
tree = ast.parse(src_path.read_text(encoding='utf-8'))
func_node = None
for node in tree.body:
    if isinstance(node, ast.FunctionDef) and node.name == 'should_skip_real_sfx_event_for_scene':
        func_node = node
        break
assert func_node is not None, "should_skip_real_sfx_event_for_scene bulunamadı!"

mod = ast.Module(body=[func_node], type_ignores=[])
ns = {}
exec(compile(mod, str(src_path), 'exec'), ns)
fn = ns['should_skip_real_sfx_event_for_scene']

scenes = [
    {"orderNumber": 1, "muteAutoSfx": True},
    {"orderNumber": 2, "customSfx": {"path": "ambience/wind.mp3", "volumeDb": -18}},
    {"orderNumber": 3, "sfxLocked": True},
    {"orderNumber": 4, "sfxMuted": True},
    {"orderNumber": 5},
]

skip1, r1 = fn({"sceneIndex": 0, "orderNumber": 1, "fileName": "fire.mp3"}, scenes)
assert skip1 is True and "muteAutoSfx" in r1, f"muteAutoSfx başarısız: {(skip1, r1)}"

skip2, r2 = fn({"sceneIndex": 1, "orderNumber": 2, "fileName": "fire.mp3"}, scenes)
assert skip2 is True and "customSfx" in r2, f"customSfx başarısız: {(skip2, r2)}"

skip3, r3 = fn({"sceneIndex": 2, "orderNumber": 3, "fileName": "fire.mp3"}, scenes)
assert skip3 is True and "sfxLocked" in r3, f"sfxLocked başarısız: {(skip3, r3)}"

skip4, r4 = fn({"orderNumber": 4, "fileName": "river.mp3"}, scenes)
assert skip4 is True and ("muteAutoSfx" in r4 or "sfxMuted" in r4), f"sfxMuted orderNumber eşleşmesi başarısız: {(skip4, r4)}"

skip5, r5 = fn({"sceneIndex": 4, "orderNumber": 5, "fileName": "sea.mp3"}, scenes)
assert skip5 is False and r5 == "", f"Normal aktif sahne atlanmamalı: {(skip5, r5)}"

print("PYTHON_RENDER_V2_GUARD_OK")
`;
      fs.writeFileSync(pyScriptPath, pyCode, 'utf-8');
      const pyOut = runPythonSnippet(pyScriptPath);
      assert.ok(pyOut.includes('PYTHON_RENDER_V2_GUARD_OK'), `Python testi başarısız: ${pyOut}`);

      console.log('✓ [5/9] render_v2.py should_skip_real_sfx_event_for_scene çift emniyetli susturma kalkanı');
      passed++;
    }

    // =========================================================================
    // TEST 6: QA Bayat HTML Animasyonları Kesin Sahne Numaraları (#47, #109)
    // =========================================================================
    {
      const staleProjectDir = path.join(tmpDir, 'stale_project');
      const mediaDir = path.join(staleProjectDir, 'media');
      fs.mkdirSync(mediaDir, { recursive: true });

      const html47 = path.join(mediaDir, 'scene_047_custom.html');
      const mp447 = path.join(mediaDir, 'scene_047_custom.mp4');
      const html109 = path.join(mediaDir, 'scene_109_custom.html');
      const mp4109 = path.join(mediaDir, 'scene_109_custom.mp4');

      // MP4 eski, HTML yeni (bayat!)
      fs.writeFileSync(mp447, Buffer.from('mp4-old'));
      fs.writeFileSync(html47, '<html><body><h1>Sahne 47</h1></body></html>');
      fs.writeFileSync(mp4109, Buffer.from('mp4-old'));
      fs.writeFileSync(html109, '<html><body><h1>FÜRAT ve Mezepotamya</h1></body></html>');

      const oldTime = new Date(Date.now() - 120_000);
      const newTime = new Date(Date.now() - 5_000);
      fs.utimesSync(mp447, oldTime, oldTime);
      fs.utimesSync(html47, newTime, newTime);
      fs.utimesSync(mp4109, oldTime, oldTime);
      fs.utimesSync(html109, newTime, newTime);

      const timelineDoc = {
        scenes: [
          {
            orderNumber: 47,
            mediaType: 'custom_html',
            startSec: 0,
            endSec: 8,
            durationSec: 8,
            cleanTitle: 'Ugarit Arşivi',
            filename: 'media/scene_047_custom.mp4',
            customHtmlPath: 'media/scene_047_custom.html',
          },
          {
            orderNumber: 109,
            mediaType: 'custom_html',
            startSec: 8,
            endSec: 16,
            durationSec: 8,
            cleanTitle: 'FÜRAT Kıyısında Mezepotamya',
            filename: 'media/scene_109_custom.mp4',
            customHtmlPath: 'media/scene_109_custom.html',
          },
        ],
      };

      const preAudit = await runDeterministicPreAudit({
        projectDir: staleProjectDir,
        timeline: timelineDoc,
        sfxLibraryDir: sfxRoot,
        checkRenderedOutputMp4: false,
      });

      assert.equal(preAudit.productionAudit.staleAnimations.count, 2, '2 bayat HTML animasyonu bulunmalı');
      assert.deepEqual(
        preAudit.productionAudit.staleAnimations.orderNumbers,
        [47, 109],
        `Bayat HTML orderNumbers [47, 109] olmalı! Gelen: ${JSON.stringify(preAudit.productionAudit.staleAnimations.orderNumbers)}`
      );
      assert.ok(
        preAudit.productionAudit.staleAnimations.summaryLabelTr?.includes('#47') &&
          preAudit.productionAudit.staleAnimations.summaryLabelTr?.includes('#109'),
        `summaryLabelTr #47 ve #109 içermeli: ${preAudit.productionAudit.staleAnimations.summaryLabelTr}`
      );

      // Aynı zamanda #109 içindeki FÜRAT / Mezepotamya 0-LLM Türkçe imla uyarısı da yakalanmalı
      const trIssue = preAudit.issues.find(
        (iss) =>
          iss.orderNumber === 109 &&
          iss.issueCode === 'turkish_proper_noun_typo' &&
          (iss.evidence || '').includes('FÜRAT')
      );
      assert.ok(trIssue, 'QA 0-LLM denetimi #109 içindeki FÜRAT / Mezepotamya imla hatasını yakalamalı');

      console.log('✓ [6/9] QA bayat HTML orderNumbers (#47, #109) + 0-LLM Türkçe imla tespiti');
      passed++;
    }

    // =========================================================================
    // TEST 7: living_photo Gündüz Dış Mekân Meşale Kalkanı (#113 Dersi)
    // =========================================================================
    {
      const sunnyDaylightPrompt =
        'Wide daylight exterior of sunlit Mesopotamian mudbrick street under harsh afternoon sunlight and clear bright sun';

      assert.equal(
        isDaylightOutdoorTorchForbidden(sunnyDaylightPrompt, 'neutral'),
        true,
        'Güneşli gündüz dış mekân sahnesinde otomatik meşale yasak olmalı'
      );

      // Anlatıda "ateş" geçse bile görsel gündüz dış mekân olduğundan otomatik torch_fire elenmeli
      const autoActors = [
        { type: 'torch_fire', x: 0.2, y: 0.5 },
        { type: 'swaying_foliage', x: 0.7, y: 0.8 },
      ];
      const filteredAuto = filterSceneActorsForContext(
        autoActors,
        `${sunnyDaylightPrompt} anlatı: bu topraklarda bin yıl önce ateş yakılırdı`,
        { visualContext: sunnyDaylightPrompt, lightingMood: 'neutral' }
      );
      assert.equal(
        filteredAuto.some((a) => a.type === 'torch_fire'),
        false,
        'Güneşli gündüz dış mekân sahnesinde otomatik torch_fire elenmeli'
      );
      assert.equal(
        filteredAuto.some((a) => a.type === 'swaying_foliage'),
        true,
        'Diğer uygun aktörler (swaying_foliage) korunmalı'
      );

      // Kullanıcının arayüzden elle eklediği aktöre (`userManual: true`) dokunulmamalı!
      const manualActors = [{ type: 'torch_fire', x: 0.2, y: 0.5, userManual: true }];
      const filteredManual = filterSceneActorsForContext(
        manualActors,
        sunnyDaylightPrompt,
        { visualContext: sunnyDaylightPrompt, lightingMood: 'neutral' }
      );
      assert.equal(
        filteredManual.length,
        1,
        'Kullanıcının elle eklediği (userManual: true) torch_fire korunmalı'
      );

      // Gece mağarası / karanlık tapınak içi sahnesinde otomatik torch_fire korunmalı
      const nightCavePrompt = 'Dark nocturnal underground stone temple chamber lit by flickering torches';
      assert.equal(isDaylightOutdoorTorchForbidden(nightCavePrompt, 'cinematic_dim'), false);
      const filteredNight = filterSceneActorsForContext(
        [{ type: 'torch_fire', x: 0.3, y: 0.6 }],
        nightCavePrompt,
        { visualContext: nightCavePrompt, lightingMood: 'cinematic_dim' }
      );
      assert.equal(filteredNight.length, 1, 'Gece/karanlık sahnede otomatik torch_fire korunmalı');

      console.log('✓ [7/9] living_photo gündüz dış mekân meşale kalkanı (#113) + userManual & gece koruması');
      passed++;
    }

    // =========================================================================
    // TEST 8: 0-LLM Türkçe Özel İsim/İmla Kalkanı (#109) + Auto-Heal & Geri Al
    // =========================================================================
    {
      const sample =
        "FÜRAT'IN kıyısında Fürat vadisi, MEZEPOTAMYA ve Mezepotamya'da Babilonya surları, arkeolojiksel Şümer tabletleri.";
      const res = sanitizeTurkishProperNouns(sample);
      assert.equal(res.changed, true);
      assert.equal(
        res.text,
        "FIRAT'IN kıyısında Fırat vadisi, MEZOPOTAMYA ve Mezopotamya'da Babil surları, arkeolojik Sümer tabletleri."
      );
      assert.ok(res.matches.length >= 6);

      // Yanlış-pozitif testi: temiz kelimeler dokunulmaz
      const cleanSample = 'Fırat Nehri, Mezopotamya, Babil, Sümer, Finike ve arkeolojik bulgular.';
      assert.equal(detectTurkishProperNounErrors(cleanSample).length, 0);
      assert.equal(sanitizeTurkishProperNouns(cleanSample).changed, false);

      // motionTextSanitizer entegrasyonu
      assert.equal(sanitizeMotionTitle('FÜRAT VE MEZEPOTAMYA'), 'FIRAT VE MEZOPOTAMYA');
      assert.equal(sanitizeMotionSubtitle('Babilonya ve Şümer mirası'), 'Babil ve Sümer mirası');
      assert.equal(sanitizeCleanEraBadge('Mezepotamya · MÖ 1400'), 'Mezopotamya · MÖ 1400');

      // HTML görünür metin temizliği (etiket/CSS/JS dokunulmaz)
      const rawHtml =
        '<html><style>.furat-box{color:gold;}</style><body><h1>FÜRAT</h1><p>Mezepotamya ve Şümer</p></body></html>';
      const htmlSan = sanitizeHtmlVisibleTurkishProperNouns(rawHtml);
      assert.equal(htmlSan.changed, true);
      assert.ok(htmlSan.text.includes('.furat-box{color:gold;}'), 'CSS sınıf adı bozulmamalı');
      assert.ok(htmlSan.text.includes('<h1>FIRAT</h1>'), 'Görünür başlık FIRAT olmalı');
      assert.ok(htmlSan.text.includes('<p>Mezopotamya ve Sümer</p>'), 'Görünür paragraf düzelmeli');

      // Zero-Click Safe Auto-Heal + Tek-Tık Geri Al (revertQualityAuditBatchFix)
      const healDir = path.join(tmpDir, 'heal_project');
      const healMedia = path.join(healDir, 'media');
      fs.mkdirSync(healMedia, { recursive: true });
      const htmlRel = 'media/scene_109.html';
      const htmlAbs = path.join(healDir, htmlRel);
      const origHtml = '<!doctype html><html><body><h1>FÜRAT VADİSİ</h1><p>Mezepotamya tarihi</p></body></html>';
      fs.writeFileSync(htmlAbs, origHtml, 'utf-8');

      const origTimeline = {
        scenes: [
          {
            orderNumber: 109,
            mediaType: 'custom_html',
            startSec: 0,
            endSec: 10,
            durationSec: 10,
            cleanTitle: 'FÜRAT ve Mezepotamya',
            customHtmlPath: htmlRel,
            motionSpec: {
              template: 'custom_html',
              data: {
                title: 'FÜRAT NEHRİ',
                subtitle: "Babilonya'dan Şümer'e",
                era: 'Mezepotamya',
              },
            },
          },
        ],
      };
      const timelinePath = path.join(healDir, 'timeline.json');
      fs.writeFileSync(timelinePath, JSON.stringify(origTimeline, null, 2), 'utf-8');

      const healSummary = await runZeroClickSafeAutoHeal({
        projectDir: healDir,
        projectSlug: 'heal_project',
        sfxLibraryDir: sfxRoot,
      });

      assert.ok((healSummary.textCount ?? 0) >= 1, `textCount >= 1 olmalı: ${JSON.stringify(healSummary)}`);
      const healedTimeline = JSON.parse(fs.readFileSync(timelinePath, 'utf-8'));
      assert.equal(healedTimeline.scenes[0].cleanTitle, 'FIRAT ve Mezopotamya');
      assert.equal(healedTimeline.scenes[0].motionSpec.data.title, 'FIRAT NEHRİ');
      assert.equal(healedTimeline.scenes[0].motionSpec.data.subtitle, "Babil'dan Sümer'e");
      assert.equal(healedTimeline.scenes[0].motionSpec.data.era, 'Mezopotamya');
      const healedHtml = fs.readFileSync(htmlAbs, 'utf-8');
      assert.ok(healedHtml.includes('FIRAT VADİSİ') && healedHtml.includes('Mezopotamya tarihi'));

      // Geri Al doğrula
      const revertRes = await revertQualityAuditBatchFix({
        projectDir: healDir,
        projectSlug: 'heal_project',
        batchId: healSummary.batchId,
        previousSnapshots: healSummary.previousSnapshots,
      });
      assert.ok(revertRes.revertedCount >= 1, 'Geri alma en az 1 sahneyi eski haline döndürmeli');
      const revertedTimeline = JSON.parse(fs.readFileSync(timelinePath, 'utf-8'));
      assert.equal(revertedTimeline.scenes[0].cleanTitle, 'FÜRAT ve Mezepotamya');
      assert.equal(revertedTimeline.scenes[0].motionSpec.data.title, 'FÜRAT NEHRİ');
      const revertedHtml = fs.readFileSync(htmlAbs, 'utf-8');
      assert.equal(revertedHtml, origHtml, 'HTML dosyası birebir geri alınmalı');

      console.log('✓ [8/9] 0-LLM Türkçe özel isim/imla kalkanı (#109) + Zero-Click Auto-Heal & Geri Al');
      passed++;
    }

    // =========================================================================
    // TEST 9: Çevrimdışı Kılavuz & Anayasa Kalkanları
    // =========================================================================
    {
      const guidePath = path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
      assert.ok(fs.existsSync(guidePath), 'Kılavuz HTML mevcut olmalı');
      const guideHtml = fs.readFileSync(guidePath, 'utf-8');

      // 0 CDN: harici <script src="http...">, <link href="http...">, url(http...) olmamalı
      const externalCdnMatches = guideHtml.match(/(?:src|href)\s*=\s*["']https?:\/\//gi) || [];
      assert.equal(
        externalCdnMatches.length,
        0,
        `Kılavuzda 0 CDN olmalı! Bulunanlar: ${externalCdnMatches.join(', ')}`
      );

      // >= 9 inline <svg>
      const svgCount = (guideHtml.match(/<svg\b/gi) || []).length;
      assert.ok(svgCount >= 9, `Kılavuzda en az 9 inline <svg> olmalı! Bulunan: ${svgCount}`);

      // v4.8.2, (00:23) ve v5.0.7 korunmalı
      assert.ok(guideHtml.includes('v4.8.2'), 'Kılavuzda v4.8.2 ibaresi korunmalı');
      assert.ok(guideHtml.includes('(00:23)'), 'Kılavuzda (00:23) ibaresi korunmalı');
      assert.ok(guideHtml.includes('v5.0.7'), 'Kılavuzda v5.0.7 yenilikleri yer almalı');

      console.log(`✓ [9/9] Kılavuz kalkanları doğrulandı (0 CDN, ${svgCount} inline <svg>, v4.8.2, (00:23), v5.0.7)`);
      passed++;
    }

    console.log(`\n✅ TÜM v5.0.7 İZOLE TESTLERİ GEÇTİ (${passed}/9 — 0 canlı LLM çağrısı)`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('❌ v5.0.7 TEST HATASI:', err);
  process.exit(1);
});
