/**
 * v4.3-D Isolated Test Suite — 2026 Pacing / Monotony Radar & Micro-SFX Director Commands
 *
 * Rules obeyed strictly:
 *  - ZERO live LLM / API calls (0 quota)
 *  - ZERO touches to projects/gobeklitepe_belgeseli/ or media-library/
 *  - Any temp artifacts restricted strictly to os.tmpdir() and removed in finally {}
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  analyzePacingRadar,
  type PacingRadarSceneInput,
} from './pacingRadar.ts';
import {
  interpretDirectorCommand,
  parseDirectorCommandLocal,
  sanitizeDirectorActions,
} from './directorAssistant.ts';
import {
  DEFAULT_STUDIO_DEFAULTS,
  readStudioDefaults,
  updateStudioDefaults,
} from './studioDefaults.ts';

async function runTests(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v43d_pacing_sfx_'));
  try {
    console.log(`\n=== v4.3-D Pacing Radar & Micro-SFX Isolated Tests (tmp=${tmpDir}) ===\n`);

    // -----------------------------------------------------------------------
    // TEST 1: Balanced universal documentary -> optimal (score 100, 0 alerts)
    // -----------------------------------------------------------------------
    {
      const balancedScenes: PacingRadarSceneInput[] = [
        { orderNumber: 1, startSec: 0, durationSec: 9, mediaType: 'ai_image' },
        { orderNumber: 2, startSec: 9, durationSec: 10, mediaType: 'stock_video' },
        { orderNumber: 3, startSec: 19, durationSec: 11, mediaType: 'motion_graphic', motionSpec: { template: 'custom_html' } },
        { orderNumber: 4, startSec: 30, durationSec: 22, mediaType: 'ai_image' },
        { orderNumber: 5, startSec: 52, durationSec: 18, mediaType: 'ai_video' },
        { orderNumber: 6, startSec: 70, durationSec: 20, mediaType: 'stock_image' },
        { orderNumber: 7, startSec: 90, durationSec: 16, mediaType: 'motion_graphic', motionSpec: { template: 'custom_html' } },
      ];

      const report = analyzePacingRadar(balancedScenes);
      assert.equal(report.status, 'optimal', 'Balanced documentary must be optimal');
      assert.equal(report.score, 100, `Expected score 100, got ${report.score}`);
      assert.equal(report.alerts.length, 0, 'Balanced documentary must have 0 alerts');
      assert.equal(report.metrics.totalScenes, 7);
      assert.equal(report.metrics.hookTransitions, 2, 'Should count 2 transitions in first 30s (at 9s and 19s)');
      assert.equal(report.metrics.maxStaticSec, 22);
      assert.ok(report.metrics.formatVarietyRatio > 0.5, 'Format variety ratio should reflect dynamic mix');
      console.log('PASS [1/5]: analyzePacingRadar balanced project -> optimal (100/100, 0 alerts)');
    }

    // -----------------------------------------------------------------------
    // TEST 2: 45s static scene -> warn + exact long_static_scene detection
    // -----------------------------------------------------------------------
    {
      const longStaticScenes: PacingRadarSceneInput[] = [
        { orderNumber: 1, startSec: 0, durationSec: 10, mediaType: 'stock_video' },
        { orderNumber: 2, startSec: 10, durationSec: 10, mediaType: 'ai_image' },
        { orderNumber: 3, startSec: 20, durationSec: 45, mediaType: 'ai_image' },
        { orderNumber: 4, startSec: 65, durationSec: 15, mediaType: 'motion_graphic', motionSpec: { template: 'custom_html' } },
      ];

      const report = analyzePacingRadar(longStaticScenes);
      assert.equal(report.status, 'warn', '45s static scene must trigger warn');
      assert.ok(report.score < 100, 'Score must drop when static scene exceeds 35s');
      const staticAlert = report.alerts.find((a) => a.code === 'long_static_scene');
      assert.ok(staticAlert, 'Must emit long_static_scene alert');
      assert.deepEqual(staticAlert.sceneNumbers, [3], 'Must identify exact scene #3');
      assert.equal(staticAlert.durationSec, 45);
      assert.equal(report.metrics.maxStaticSec, 45);
      console.log(`PASS [2/5]: analyzePacingRadar 45s static scene -> warn (${report.score}/100, scene #3 detected)`);
    }

    // -----------------------------------------------------------------------
    // TEST 3: Slow first 30s Cold Open hook -> warn + hook_slow
    // -----------------------------------------------------------------------
    {
      const slowHookScenes: PacingRadarSceneInput[] = [
        { orderNumber: 1, startSec: 0, durationSec: 32, mediaType: 'stock_video' },
        { orderNumber: 2, startSec: 32, durationSec: 18, mediaType: 'motion_graphic' },
        { orderNumber: 3, startSec: 50, durationSec: 20, mediaType: 'ai_image' },
      ];

      const report = analyzePacingRadar(slowHookScenes);
      assert.equal(report.status, 'warn', 'Slow Cold Open hook must trigger warn');
      const hookAlert = report.alerts.find((a) => a.code === 'hook_slow');
      assert.ok(hookAlert, 'Must emit hook_slow alert when <2 transitions in first 30s');
      assert.equal(report.metrics.hookTransitions, 0);
      assert.deepEqual(hookAlert.sceneNumbers, [1]);
      console.log(`PASS [3/5]: analyzePacingRadar slow Cold Open hook -> warn (${report.score}/100, hook_slow detected)`);
    }

    // -----------------------------------------------------------------------
    // TEST 4: 4+ consecutive static scenes totaling >= 65s -> warn + monotone_streak
    // -----------------------------------------------------------------------
    {
      const monotoneScenes: PacingRadarSceneInput[] = [
        { orderNumber: 1, startSec: 0, durationSec: 9, mediaType: 'stock_video' },
        { orderNumber: 2, startSec: 9, durationSec: 10, mediaType: 'motion_graphic' },
        { orderNumber: 3, startSec: 19, durationSec: 18, mediaType: 'ai_image' },
        { orderNumber: 4, startSec: 37, durationSec: 20, mediaType: 'stock_image' },
        { orderNumber: 5, startSec: 57, durationSec: 19, mediaType: 'ai_image' },
        { orderNumber: 6, startSec: 76, durationSec: 18, mediaType: 'stock_image' },
        { orderNumber: 7, startSec: 94, durationSec: 14, mediaType: 'ai_video' },
      ];

      const report = analyzePacingRadar(monotoneScenes);
      assert.equal(report.status, 'warn', '4 consecutive static scenes totaling 75s must trigger warn');
      const streakAlert = report.alerts.find((a) => a.code === 'monotone_streak');
      assert.ok(streakAlert, 'Must emit monotone_streak alert');
      assert.deepEqual(streakAlert.sceneNumbers, [3, 4, 5, 6]);
      assert.equal(streakAlert.durationSec, 75);
      console.log(`PASS [4/5]: analyzePacingRadar 4-scene 75s static streak -> warn (${report.score}/100, scenes #3-#6)`);
    }

    // -----------------------------------------------------------------------
    // TEST 5: Director Assistant 0-quota local parser & whitelist for set_micro_sfx + studioDefaults persistence
    // -----------------------------------------------------------------------
    {
      let llmCalled = false;
      const failIfLlmCalled = async () => {
        llmCalled = true;
        throw new Error('LLM must NOT be called for local 0-quota set_micro_sfx commands');
      };

      const offCmd = await interpretDirectorCommand({
        command: 'geçiş seslerini kapat',
        llmInvoker: failIfLlmCalled,
      });
      assert.equal(llmCalled, false, '0-quota local parser must handle "geçiş seslerini kapat" without LLM');
      assert.equal(offCmd.source, 'local');
      assert.deepEqual(offCmd.actions, [{ type: 'set_micro_sfx', value: false }]);

      const onCmd = parseDirectorCommandLocal('mikro sfx aç');
      assert.equal(onCmd.source, 'local');
      assert.deepEqual(onCmd.actions, [{ type: 'set_micro_sfx', value: true }]);

      const comboCmd = parseDirectorCommandLocal('bölüm duraklamasını 3 sn yap ve geçiş sfx kapat');
      assert.equal(comboCmd.source, 'local');
      assert.deepEqual(comboCmd.actions, [
        { type: 'set_chapter_pause', value: 3 },
        { type: 'set_micro_sfx', value: false },
      ]);

      // Whitelist sanitizer check
      const sanitized = sanitizeDirectorActions([
        { type: 'set_micro_sfx', value: true },
        { type: 'set_micro_sfx', value: 'yes' },
        { type: 'delete_all_files', value: true },
      ]);
      assert.deepEqual(sanitized.valid, [{ type: 'set_micro_sfx', value: true }]);
      assert.equal(sanitized.rejectedCount, 2);

      // Studio defaults persistence inside os.tmpdir()
      assert.equal(DEFAULT_STUDIO_DEFAULTS.enableMicroSfx, true);
      const defaultsPath = path.join(tmpDir, 'studio-defaults.json');
      await updateStudioDefaults(defaultsPath, { enableMicroSfx: false });
      const loaded = await readStudioDefaults(defaultsPath);
      assert.equal(loaded.defaults.enableMicroSfx, false);

      console.log('PASS [5/5]: Director Assistant 0-quota set_micro_sfx + whitelist + studioDefaults persistence verified');
    }

    console.log('\n============================================================');
    console.log('ALL v4.3-D PACING RADAR & MICRO-SFX TESTS PASSED (5/5 OK)');
    console.log('============================================================\n');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('\n[v4.3-D TEST FAILED]:', err);
  process.exit(1);
});
