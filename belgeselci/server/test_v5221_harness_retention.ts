/**
 * Belgesel Stüdyosu v5.2.21 — Isolated 0-LLM Unit Test Suite:
 *   1. Harnesses (`02_scene_planner.md`, `03_curator.md`, `08_music_director.md`) content,
 *      contradiction removal, Omni 1.2 mix, 45s Retention Hook, Early Christianity/Papyrus shield,
 *      Helium-first Vision route, neighbor diversity, Lyria 4 + raw acoustics + wordless vocalise,
 *      and token budgets (isolated copy loaded via `os.tmpdir()`).
 *   2. Static `gemini-4-helium` leftover cleanup audit (`App.tsx`, `trailerPlanner.ts`, `server.ts`,
 *      plus `musicDirector.ts` & `Step3Export.tsx` Lyria 4 + 1-click YouTube Chapters UI).
 *   3. 3-Model Role Calibration (`buildModelCalibrationHint` & `applyModelCalibrationToGeminiConfig`):
 *      `gemini-3.8-flash` quality shield vs zero-overhead `gemini-4-helium` / `gemini-4-hydrogen`,
 *      plus live integration in `generateContentWithKeyAndModelFailover` (0 live API calls).
 *   4. 0-Quota Deterministic Retention & Anti-Monotoni Post-Validator (`applySceneRetentionGuard`):
 *      4 consecutive identical camera motions diversified, consecutive duplicate templates detected &
 *      data-coupled templates safely warned without corruption, first-45s Hook Score & `> 10s` warning,
 *      and strict `startSec`/`endSec`/`startTime`/`endTime`/`durationSec` immutability.
 *   5. 1-Click YouTube Chapters Formatter (`formatYouTubeChapters` & `formatYouTubeTimestamp`):
 *      `00:00` anchor, `MM:SS` & `>= 1 hour` `H:MM:SS` formatting, `< 10s` short-gap guard,
 *      duplicate title cleanup, and `< 3` chapter warning.
 *   6. Offline User Guide integrity (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.2.21`).
 *
 * Strictly isolated in `os.tmpdir()`, 0 live LLM calls, full cleanup in `finally`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getHarnessStats, loadHarness } from './harnessLoader.ts';
import {
  applyModelCalibrationToGeminiConfig,
  buildModelCalibrationHint,
} from './llmRoleCalibration.ts';
import {
  applySceneRetentionGuard,
  RETENTION_SMOOTH_CAMERA_MOTIONS,
} from './sceneRetentionGuard.ts';
import {
  formatYouTubeChapters,
  formatYouTubeTimestamp,
} from '../src/utils/youtubeChapters.ts';
import {
  generateContentWithKeyAndModelFailover,
  resetGeminiKeyPoolStateForTests,
} from '../server.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

async function main(): Promise<void> {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'belgeselci_v5221_'));
  let passed = 0;

  try {
    // =========================================================================
    // TEST 1: Harnesses 02, 03, 08 (v5.2.21 maintenance, rules & token budgets)
    // =========================================================================
    {
      const harnessesDir = path.join(REPO_ROOT, 'harnesses');
      const tmpHarnessDir = path.join(tmpRoot, 'harnesses_mirror');
      await fsp.mkdir(tmpHarnessDir, { recursive: true });

      const h02Raw = await fsp.readFile(path.join(harnessesDir, '02_scene_planner.md'), 'utf-8');
      const h03Raw = await fsp.readFile(path.join(harnessesDir, '03_curator.md'), 'utf-8');
      const h08Raw = await fsp.readFile(path.join(harnessesDir, '08_music_director.md'), 'utf-8');

      await fsp.writeFile(path.join(tmpHarnessDir, '02_scene_planner.md'), h02Raw, 'utf-8');
      await fsp.writeFile(path.join(tmpHarnessDir, '03_curator.md'), h03Raw, 'utf-8');
      await fsp.writeFile(path.join(tmpHarnessDir, '08_music_director.md'), h08Raw, 'utf-8');

      const h02 = loadHarness('scene_planner', undefined, { baseDir: tmpHarnessDir });
      const h03 = loadHarness('curator', { MIN_SCORE: '7' }, { baseDir: tmpHarnessDir });
      const h08 = loadHarness('music_director', undefined, { baseDir: tmpHarnessDir });

      // 02_scene_planner.md checks
      assert.ok(h02.includes('v5.2.21'), '02_scene_planner.md must be bumped to v5.2.21');
      assert.equal(
        /YZ Video\s*=\s*%0/i.test(h02),
        false,
        '02_scene_planner.md must NOT contain the old contradictory "YZ Video = %0" rule'
      );
      assert.ok(
        h02.includes('%35 Anim') && h02.includes('%10 YZ Video') && h02.includes('ai_video = 0'),
        '02_scene_planner.md must follow active Omni 1.2 mix and only disable ai_video when ai_video = 0'
      );
      assert.ok(
        h02.includes('45') && h02.includes('<= 10 sn') && /4–5|4-5/.test(h02),
        '02_scene_planner.md must enforce 2026 First 45s Retention Hook rule'
      );
      for (const tpl of ['highlighter_doc', 'split_compare', 'empire_map', 'timeline_strip']) {
        assert.ok(h02.includes(tpl), `02_scene_planner.md must document ${tpl} trigger`);
      }
      assert.ok(
        h02.includes('animationTemplate') && h02.includes('3+'),
        '02_scene_planner.md must ban consecutive animationTemplate repeats and 3+ identical camera motions'
      );
      assert.ok(
        /Erken Hristiyanlık/i.test(h02) && /Gotik/i.test(h02) && /papirüs kodeks/i.test(h02),
        '02_scene_planner.md must enforce 1-4th century Early Christianity / papyrus codex era accuracy'
      );
      const h02Bytes = Buffer.byteLength(h02Raw, 'utf-8');
      assert.ok(
        h02Bytes >= 7500 && h02Bytes <= 11500,
        `02_scene_planner.md should stay crisp in ~8-11KB band, got ${h02Bytes} bytes`
      );

      // 03_curator.md checks
      assert.ok(h03.includes('v5.2.21') && h03.includes('v5.2.15'), '03_curator.md must include v5.2.21 and preserve v5.2.15');
      assert.match(
        h03,
        /gemini-4-helium.*gemini-4-hydrogen.*gemini-3\.8-flash.*Colab qwen4/,
        '03_curator.md Vision route must be Helium -> Hydrogen -> Flash 3.8 -> Colab qwen4'
      );
      assert.ok(
        /Gotik katedrali/i.test(h03) && /vitray kilise/i.test(h03) && /neon haç/i.test(h03),
        '03_curator.md must reject Gothic cathedral / modern stained glass / neon cross for 1-4th century scenes'
      );
      assert.ok(
        /KOMŞU SAHNE GÖRSEL ÇEŞİTLİLİK/i.test(h03) && h03.includes('1.600+'),
        '03_curator.md must enforce neighbor 3-scene visual diversity rule'
      );
      assert.ok(h03.includes('7/10'), '03_curator.md must preserve {{MIN_SCORE}} placeholder substitution');

      // 08_music_director.md checks
      assert.ok(h08.includes('v5.2.21'), '08_music_director.md must be bumped to v5.2.21');
      assert.ok(
        h08.includes('Lyria 4') && h08.includes('Lyria 3.5') && h08.includes('Suno') && h08.includes('Udio'),
        '08_music_director.md must support Lyria 4 / Lyria 3.5 / Suno / Udio'
      );
      assert.ok(
        h08.includes('NO orchestra, raw intimate acoustics'),
        '08_music_director.md must include raw 2-3 authentic instruments option'
      );
      assert.ok(
        h08.includes('wordless vocalise, ZERO lyrics'),
        '08_music_director.md must include optional wordless vocalise note for intro/trailer'
      );
      assert.ok(
        h08.includes('strictly instrumental, no lyrics, no lead vocals'),
        '08_music_director.md must preserve strictly instrumental rule for main narration beds'
      );

      const stats = getHarnessStats({ baseDir: harnessesDir });
      const s08 = stats.harnesses.find((h) => h.id === 'music_director');
      assert.ok(s08 && s08.estimatedTokens >= 500 && s08.estimatedTokens <= 650, `08_music_director tokens must stay in [500, 650], got ${s08?.estimatedTokens}`);
      assert.ok(stats.totalEstimatedTokens < 9500, `Total 8-harness token budget must stay < 9500, got ${stats.totalEstimatedTokens}`);

      console.log(
        `✅ Test 1 PASSED: Harnesses 02 (${h02Bytes} B), 03 & 08 (~${s08.estimatedTokens} tok · toplam ~${stats.totalEstimatedTokens} tok) v5.2.21 doğrulandı.`
      );
      passed++;
    }

    // =========================================================================
    // TEST 2: Static `gemini-4-helium` leftover cleanup & Step3Export UI checks
    // =========================================================================
    {
      const appSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'src', 'App.tsx'), 'utf-8');
      const trailerSrc = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'server', 'services', 'trailerPlanner.ts'),
        'utf-8'
      );
      const serverSrc = await fsp.readFile(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
      const step3Src = await fsp.readFile(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'Step3Export.tsx'),
        'utf-8'
      );

      assert.equal(
        appSrc.includes("settings.alignmentModel || 'gemini-4-hydrogen'"),
        false,
        'App.tsx must not have leftover settings.alignmentModel || gemini-4-hydrogen fallbacks'
      );
      assert.ok(
        appSrc.includes("settings.alignmentModel || 'gemini-4-helium'"),
        'App.tsx must default alignmentModel fallback to gemini-4-helium'
      );

      assert.equal(
        trailerSrc.includes("llmRes.modelUsed || 'gemini-4-hydrogen'"),
        false,
        'trailerPlanner.ts must not fall back to gemini-4-hydrogen'
      );
      assert.ok(
        trailerSrc.includes("llmRes.modelUsed || 'gemini-4-helium'"),
        'trailerPlanner.ts must default modelUsed fallback to gemini-4-helium'
      );

      assert.match(
        serverSrc,
        /404\).*gemini-4-helium.*gemini-4-hydrogen/,
        'server.ts 404 friendly message must list gemini-4-helium'
      );
      assert.ok(
        serverSrc.includes('applyModelCalibrationToGeminiConfig') &&
          serverSrc.includes('applySceneRetentionGuard') &&
          serverSrc.includes('retentionReport'),
        'server.ts must wire llmRoleCalibration and sceneRetentionGuard into pipeline'
      );

      assert.ok(
        step3Src.includes('⏱️ YouTube Bölümleri') && step3Src.includes('formatYouTubeChapters'),
        'Step3Export.tsx must include compact 1-click YouTube Chapters copy button'
      );
      assert.ok(
        step3Src.includes('Lyria 4 / Lyria 3.5 / Suno / Udio'),
        'Step3Export.tsx must refresh Music Prompt UI labels to Lyria 4 / Lyria 3.5 / Suno / Udio'
      );

      console.log('✅ Test 2 PASSED: Helium kalıntı temizliği (App.tsx, trailerPlanner.ts, server.ts) & Step3Export UI doğrulandı.');
      passed++;
    }

    // =========================================================================
    // TEST 3: 3-Model Role Calibration (`buildModelCalibrationHint` + failover hook)
    // =========================================================================
    {
      const heliumHint = buildModelCalibrationHint('gemini-4-helium');
      const hydrogenHint = buildModelCalibrationHint('gemini-4-hydrogen');
      const flash38Hint = buildModelCalibrationHint('gemini-3.8-flash');
      const emptyHint = buildModelCalibrationHint('');

      assert.equal(heliumHint, '', 'gemini-4-helium must carry 0 extra calibration token overhead');
      assert.equal(hydrogenHint, '', 'gemini-4-hydrogen must carry 0 extra calibration token overhead');
      assert.equal(emptyHint, '', 'Empty model name must return empty hint');
      assert.ok(flash38Hint.length > 40, 'gemini-3.8-flash must return a concise quality shield hint');
      assert.ok(
        /özetleme|kısaltma/i.test(flash38Hint) &&
          /JSON/i.test(flash38Hint) &&
          /strictly no text/i.test(flash38Hint),
        'Flash 3.8 calibration hint must forbid truncation and enforce JSON + no-text visual prompt rules'
      );

      const baseCfg = {
        systemInstruction: 'Sen belgesel yönetmenisin.',
        responseMimeType: 'application/json',
      };
      const heliumCfg = applyModelCalibrationToGeminiConfig(baseCfg, 'gemini-4-helium');
      assert.strictEqual(heliumCfg, baseCfg, 'Helium config must be untouched reference');

      const flashCfg = applyModelCalibrationToGeminiConfig(baseCfg, 'gemini-3.8-flash');
      assert.notStrictEqual(flashCfg, baseCfg, 'Flash config must be cloned without mutating original');
      assert.equal(baseCfg.systemInstruction, 'Sen belgesel yönetmenisin.', 'Original config must not be mutated');
      assert.ok(
        String(flashCfg.systemInstruction).includes('Sen belgesel yönetmenisin.') &&
          String(flashCfg.systemInstruction).includes(flash38Hint),
        'Flash config must append calibration hint to existing systemInstruction'
      );

      // No-systemInstruction call must remain untouched even on Flash 3.8
      const noSysCfg = { responseMimeType: 'application/json' };
      assert.strictEqual(
        applyModelCalibrationToGeminiConfig(noSysCfg, 'gemini-3.8-flash'),
        noSysCfg,
        'Calls without systemInstruction must remain untouched'
      );

      // Live integration check inside generateContentWithKeyAndModelFailover (0 live API calls)
      resetGeminiKeyPoolStateForTests();
      const observedConfigs: Array<{ model: string; sys: unknown }> = [];
      const res = await generateContentWithKeyAndModelFailover({
        keyPool: ['mock-key-1'],
        requestedModel: 'gemini-4-helium',
        allowFlashFallback: true,
        contents: 'Plan scenes',
        config: { systemInstruction: 'Base harness.' },
        label: 'test-v5221-calibration',
        retryWaitRangeMs: [200, 250],
        _testHooks: {
          generateGeminiContent: async ({ model, config }) => {
            observedConfigs.push({ model, sys: config?.systemInstruction });
            if (model !== 'gemini-3.8-flash') {
              const err = new Error('503 UNAVAILABLE') as Error & { status?: number };
              err.status = 503;
              throw err;
            }
            return { text: '{"ok":true}' } as never;
          },
        },
      });
      assert.equal(res.modelUsed, 'gemini-3.8-flash');
      const heliumObs = observedConfigs.find((o) => o.model === 'gemini-4-helium');
      const hydrogenObs = observedConfigs.find((o) => o.model === 'gemini-4-hydrogen');
      const flashObs = observedConfigs.find((o) => o.model === 'gemini-3.8-flash');
      assert.equal(heliumObs?.sys, 'Base harness.');
      assert.equal(hydrogenObs?.sys, 'Base harness.');
      assert.ok(
        typeof flashObs?.sys === 'string' && flashObs.sys.includes(flash38Hint),
        'Central Gemini router must automatically attach Flash 3.8 calibration hint on tier-3 fallback'
      );

      console.log('✅ Test 3 PASSED: 3-Model Görev Kalibrasyonu (Helium/Hydrogen 0-ek + Flash 3.8 kalite kalkanı) doğrulandı.');
      passed++;
    }

    // =========================================================================
    // TEST 4: `applySceneRetentionGuard` (4 identical cameras, duplicate templates,
    //         first 45s Hook Score & >10s warning, strict timing immutability)
    // =========================================================================
    {
      const inputScenes = [
        {
          orderNumber: 1,
          title: 'Açılış Kancası',
          startSec: 0,
          endSec: 13.5,
          startTime: 0,
          endTime: 13.5,
          durationSec: 13.5, // > 10s -> must trigger Hook warning!
          mediaType: 'ai_image',
          cameraMotion: 'zoom_in',
        },
        {
          orderNumber: 2,
          title: 'Harita 1',
          startSec: 13.5,
          endSec: 21.5,
          startTime: 13.5,
          endTime: 21.5,
          durationSec: 8,
          mediaType: 'motion_graphic',
          cameraMotion: 'zoom_in',
          motionSpec: { template: 'empire_map', data: { title: 'Akdeniz' } },
        },
        {
          orderNumber: 3,
          title: 'Harita 2',
          startSec: 21.5,
          endSec: 29.5,
          startTime: 21.5,
          endTime: 29.5,
          durationSec: 8,
          mediaType: 'motion_graphic',
          cameraMotion: 'zoom_in', // 3rd consecutive zoom_in -> MUST diversify!
          motionSpec: { template: 'empire_map', data: { title: 'Levant' } }, // duplicate data-coupled template -> warn without corrupting data!
        },
        {
          orderNumber: 4,
          title: 'Arşiv Kare',
          startSec: 29.5,
          endSec: 38.0,
          startTime: 29.5,
          endTime: 38.0,
          durationSec: 8.5,
          mediaType: 'ai_image',
          cameraMotion: 'zoom_in',
        },
        {
          orderNumber: 5,
          title: 'Yaşayan Fotoğraf 1',
          startSec: 50.0,
          endSec: 58.0,
          startTime: 50.0,
          endTime: 58.0,
          durationSec: 8,
          mediaType: 'motion_graphic',
          cameraMotion: 'pan_left',
          motionSpec: { template: 'living_photo', data: { title: 'Detay 1' } },
        },
        {
          orderNumber: 6,
          title: 'Yaşayan Fotoğraf 2',
          startSec: 58.0,
          endSec: 66.0,
          startTime: 58.0,
          endTime: 66.0,
          durationSec: 8,
          mediaType: 'motion_graphic',
          cameraMotion: 'pan_left',
          motionSpec: { template: 'living_photo', data: { title: 'Detay 2' } }, // safe interchangeable -> parallax_stage
        },
      ];

      const originalTimingSnapshot = inputScenes.map((s) => ({
        startSec: s.startSec,
        endSec: s.endSec,
        startTime: s.startTime,
        endTime: s.endTime,
        durationSec: s.durationSec,
      }));

      const { scenes: out, retentionReport } = applySceneRetentionGuard(inputScenes);

      // Strict timing immutability check
      out.forEach((sc, idx) => {
        assert.equal(sc.startSec, originalTimingSnapshot[idx].startSec, `Scene ${idx} startSec must never change`);
        assert.equal(sc.endSec, originalTimingSnapshot[idx].endSec, `Scene ${idx} endSec must never change`);
        assert.equal(sc.startTime, originalTimingSnapshot[idx].startTime, `Scene ${idx} startTime must never change`);
        assert.equal(sc.endTime, originalTimingSnapshot[idx].endTime, `Scene ${idx} endTime must never change`);
        assert.equal(sc.durationSec, originalTimingSnapshot[idx].durationSec, `Scene ${idx} durationSec must never change`);
      });

      // Camera anti-monotony: 3rd scene must have been diversified away from zoom_in to a valid smooth camera motion
      assert.ok(retentionReport.cameraDiversifiedCount >= 1, '3rd consecutive zoom_in must be diversified');
      assert.notEqual(out[2].cameraMotion, 'zoom_in', 'Scene index 2 must no longer repeat zoom_in');
      assert.ok(
        (RETENTION_SMOOTH_CAMERA_MOTIONS as readonly string[]).includes(String(out[2].cameraMotion)),
        `Diversified camera motion must be a valid enum value, got ${out[2].cameraMotion}`
      );
      // Verify no 3 consecutive identical camera motions remain
      for (let i = 2; i < out.length; i++) {
        const triple =
          out[i].cameraMotion &&
          out[i].cameraMotion === out[i - 1].cameraMotion &&
          out[i].cameraMotion === out[i - 2].cameraMotion;
        assert.equal(triple, false, `Must have zero 3-in-a-row camera monotony at index ${i}`);
      }

      // Template anti-monotony: index 2 (empire_map) warned without corrupting template/data; index 5 (living_photo) diversified safely
      assert.deepEqual(retentionReport.duplicateTemplateIndices, [2, 5]);
      assert.equal(out[2].motionSpec?.template, 'empire_map', 'Data-coupled empire_map must NOT be corrupted');
      assert.equal(out[5].motionSpec?.template, 'parallax_stage', 'Safe living_photo duplicate should diversify to parallax_stage');
      assert.deepEqual(retentionReport.templateDiversifiedIndices, [5]);
      assert.ok(
        retentionReport.warnings.some((w) => w.includes('empire_map')),
        'Warnings must flag consecutive empire_map template'
      );

      // First 45s Hook analysis
      assert.equal(retentionReport.first45sSceneCount, 4);
      assert.equal(retentionReport.first45sMaxSceneSec, 13.5);
      assert.ok(
        retentionReport.warnings.some((w) => w.includes('> 10 sn')),
        'Must warn when a scene in first 45s exceeds 10s'
      );
      assert.ok(
        retentionReport.hookScore >= 0 && retentionReport.hookScore < 100,
        `Hook score should be penalized for >10s scene + static opener + dup template, got ${retentionReport.hookScore}`
      );

      // Perfect high-retention opener must score 100
      const strongOpener = applySceneRetentionGuard([
        { orderNumber: 1, startSec: 0, endSec: 8, durationSec: 8, mediaType: 'stock_video', cameraMotion: 'zoom_in' },
        { orderNumber: 2, startSec: 8, endSec: 17, durationSec: 9, mediaType: 'motion_graphic', motionSpec: { template: 'empire_map' } },
        { orderNumber: 3, startSec: 17, endSec: 26, durationSec: 9, mediaType: 'ai_video', cameraMotion: 'pan_left' },
        { orderNumber: 4, startSec: 26, endSec: 35, durationSec: 9, mediaType: 'ai_image', cameraMotion: 'orbit_drift' },
        { orderNumber: 5, startSec: 35, endSec: 44, durationSec: 9, mediaType: 'motion_graphic', motionSpec: { template: 'highlighter_doc' } },
      ]);
      assert.equal(strongOpener.retentionReport.hookScore, 100);
      assert.equal(strongOpener.retentionReport.warnings.length, 0);

      console.log(
        `✅ Test 4 PASSED: applySceneRetentionGuard (kamera çeşitlendirme=${retentionReport.cameraDiversifiedCount}, hookScore=${retentionReport.hookScore}/100 vs güçlü=${strongOpener.retentionReport.hookScore}/100, zamanlama değişmez) doğrulandı.`
      );
      passed++;
    }

    // =========================================================================
    // TEST 5: `formatYouTubeChapters` (`00:00`, `MM:SS`, `H:MM:SS`, `< 10s` guard)
    // =========================================================================
    {
      assert.equal(formatYouTubeTimestamp(0), '00:00');
      assert.equal(formatYouTubeTimestamp(102), '01:42');
      assert.equal(formatYouTubeTimestamp(3665), '1:01:05');

      // Standard < 1h documentary with < 10s short gap & duplicate title
      const shortDoc = formatYouTubeChapters([
        { startSec: 0, endSec: 40, cleanTitle: 'Kanca' },
        { startSec: 102, endSec: 220, isChapterStart: true, chapterTitle: 'Bölüm 1: Kayıp Kodeksler' },
        { startSec: 108, endSec: 140, isChapterStart: true, chapterTitle: 'Çok Yakın Bölüm (<10sn)' },
        { startSec: 240, endSec: 360, isChapterStart: true, chapterTitle: 'Bölüm 1: Kayıp Kodeksler' }, // duplicate
        { startSec: 360, endSec: 520, isChapterStart: true, chapterTitle: 'Bölüm 2: İznik Konsili' },
      ]);
      assert.equal(shortDoc.hasHoursFormat, false);
      assert.equal(shortDoc.isYouTubeValid, true);
      assert.equal(shortDoc.skippedShortGapCount, 1);
      assert.equal(shortDoc.skippedDuplicateCount, 1);
      assert.equal(
        shortDoc.text,
        '00:00 Giriş\n01:42 Bölüm 1: Kayıp Kodeksler\n06:00 Bölüm 2: İznik Konsili'
      );

      // >= 1 hour documentary (`H:MM:SS` formatting while keeping `00:00` first anchor)
      const longDoc = formatYouTubeChapters(
        [
          { startSec: 0, endSec: 60 },
          { startSec: 3665, endSec: 4100 },
        ],
        {
          totalDurationSec: 4100,
          chapterTitles: [
            { title: 'Giriş: Büyük Gizem', startSec: 0 },
            { title: 'Antik Akdeniz Yolları', startSec: 1245 },
            { title: 'Son Keşif ve Arşiv', startSec: 3665 },
          ],
        }
      );
      assert.equal(longDoc.hasHoursFormat, true);
      assert.equal(longDoc.isYouTubeValid, true);
      assert.ok(longDoc.text.startsWith('00:00 Giriş: Büyük Gizem\n'));
      assert.ok(longDoc.text.includes('20:45 Antik Akdeniz Yolları'));
      assert.ok(longDoc.text.includes('1:01:05 Son Keşif ve Arşiv'));

      // < 3 chapters produces helpful warning
      const tinyDoc = formatYouTubeChapters([
        { startSec: 0, endSec: 30, isChapterStart: true, chapterTitle: 'Başlangıç' },
        { startSec: 45, endSec: 90, isChapterStart: true, chapterTitle: 'Sonuç' },
      ]);
      assert.equal(tinyDoc.isYouTubeValid, false);
      assert.ok(tinyDoc.warnings.some((w) => w.includes('en az 3 bölüm')));

      console.log('✅ Test 5 PASSED: formatYouTubeChapters (00:00, MM:SS, >=1sa H:MM:SS, <10sn aralık & tekrar temizliği) doğrulandı.');
      passed++;
    }

    // =========================================================================
    // TEST 6: Offline User Guide integrity (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.2.21`)
    // =========================================================================
    {
      const guidePath = path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
      assert.ok(fs.existsSync(guidePath), 'Offline user guide must exist');
      const html = await fsp.readFile(guidePath, 'utf-8');

      assert.equal(
        /(?:src|href)\s*=\s*["']https?:\/\//i.test(html),
        false,
        'Offline guide must contain ZERO external http/https src/href links (0 CDN)'
      );
      assert.equal(
        /@import\s+url\s*\(\s*["']?https?:\/\//i.test(html),
        false,
        'Offline guide must contain ZERO external @import URLs'
      );

      const svgCount = (html.match(/<svg\b/gi) || []).length;
      assert.ok(svgCount >= 9, `Offline guide must preserve >= 9 inline <svg> diagrams, found ${svgCount}`);
      assert.ok(html.includes('v4.8.2'), 'Offline guide must preserve v4.8.2');
      assert.ok(html.includes('(00:23)'), 'Offline guide must preserve (00:23)');
      assert.ok(html.includes('v5.2.21'), 'Offline guide must document v5.2.21');

      console.log(
        `✅ Test 6 PASSED: Çevrimdışı Kılavuz bütünlüğü (0 CDN, ${svgCount} inline <svg>, v4.8.2, (00:23), v5.2.21) doğrulandı.`
      );
      passed++;
    }

    console.log(`\n🎉 TÜM v5.2.21 İZOLE 0-LLM TESTLERİ BAŞARIYLA GEÇTİ (${passed}/6)`);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((err) => {
  console.error('❌ v5.2.21 test failed:', err);
  process.exit(1);
});
