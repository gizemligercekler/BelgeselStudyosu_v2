/**
 * Belgesel Stüdyosu v5.2.20 — Isolated Zero-LLM Verification Suite:
 *   1. Single-char ("S") brand channel name race/lock root-cause fix:
 *      - `isValidRealChannelName` rejects empty, generic placeholders, and 1-char broken fragments ("S", "X")
 *      - Global `brand_config.json` = "S" while project `brand_config.json` = "Örnek Tarih Kanalı":
 *        `getProjectBrandStatus` strictly resolves "Örnek Tarih Kanalı"
 *      - `syncGlobalBrandChannelIfNeeded` auto-heals global "S" (and studio-defaults "S") to "Örnek Tarih Kanalı"
 *      - Single-char "X" NEVER seeds global `brand_config.json` or `studio-defaults.json`,
 *        and `applyBrandConfigPatch` NEVER overwrites a real channel name with "X"
 *      - `YoutubeCtaManagerModal.tsx` debounce (600ms) + `onBlur` + `Tamam` flush + status badge,
 *        `App.tsx` latest-wins sequencing, `Step3Export.tsx` pre-render brand summary & CTA warning
 *   2. `SceneSfxPopover` full-project SFX dB update (previous + active + next, index 0..N-1):
 *      - Updates scene #0 (previous, `customSfx`), scene #2 (active, `customSfx`),
 *        scene #3 (`extraSfx`), scene #4 (legacy `sfxList`), and scene #5 (next, `plannedSfx` / `matchedRealSfx`)
 *        in ONE atomic pass while leaving unrelated scene #1 untouched
 *      - `SceneSfxPopover.tsx` displays `Bu projenin tamamındaki eşleşen` label
 *   3. Offline manual invariants (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.2.20`)
 *      and red-line checks (`BRAND_INTRO_CACHE_VERSION = 'v4.8.2'`, 0 hardcoded channel names).
 *
 * Strictly `os.tmpdir()`, 0 live LLM calls, Windows-compatible, auto-cleaned in `finally`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_PERSISTED_BRAND_CONFIG,
  applyBrandConfigPatch,
  getProjectBrandStatus,
  isValidRealChannelName,
  shouldAutoHealGlobalChannelName,
  syncGlobalBrandChannelIfNeeded,
  type BrandStoreContext,
} from '../server/projectBrandStore.ts';
import {
  isValidRealCtaChannelName,
  pickFirstRealCtaChannelName,
  resolveYoutubeCtaChannelName,
} from '../src/utils/youtubeCtaCatalog.ts';
import {
  applySfxPatchToMatchingScenes,
  countScenesSharingSfx,
  isSameSfxPathOrBasename,
} from '../src/utils/sfxPlanner.ts';
import { buildActiveFlatSfxList } from '../src/utils/sfxFlatList.ts';
import type { RealSfxEvent, TimelineScene } from '../src/types/editor.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function makeScene(
  idx: number,
  extra: Partial<TimelineScene> & Record<string, unknown> = {}
): TimelineScene {
  return {
    id: `scene_${idx}`,
    orderNumber: idx + 1,
    cleanTitle: `Sahne ${idx + 1}`,
    transcriptSnippet: `Sahne ${idx + 1} anlatım metni`,
    matchedExcerpt: `Sahne ${idx + 1} anlatım metni`,
    startSec: idx * 10,
    endSec: (idx + 1) * 10,
    durationSec: 10,
    mediaType: 'ai_image',
    filename: `media/scene_${idx + 1}.png`,
    imagePrompt: 'Antik taş tapınak avlusunda meşale ışığı',
    ...extra,
  } as TimelineScene;
}

async function run() {
  let passed = 0;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel_v5220_'));

  try {
    // -------------------------------------------------------------------------
    // 1) isValidRealChannelName & CTA helpers reject 1-char fragments ("S", "X")
    // -------------------------------------------------------------------------
    assert.equal(isValidRealChannelName(''), false);
    assert.equal(isValidRealChannelName('S'), false);
    assert.equal(isValidRealChannelName(' X '), false);
    assert.equal(isValidRealChannelName('Belgesel Kanalı'), false);
    assert.equal(isValidRealChannelName('Kanal Adı'), false);
    assert.equal(isValidRealChannelName('YouTube Kanalı'), false);
    assert.equal(isValidRealChannelName('Örnek Tarih Kanalı'), true);
    assert.equal(isValidRealChannelName('AB'), true);

    assert.equal(isValidRealCtaChannelName('S'), false);
    assert.equal(isValidRealCtaChannelName('Belgesel Kanalı'), false);
    assert.equal(isValidRealCtaChannelName('Örnek Tarih Kanalı'), true);
    assert.equal(
      pickFirstRealCtaChannelName('S', 'Belgesel Kanalı', 'Örnek Tarih Kanalı'),
      'Örnek Tarih Kanalı'
    );
    assert.equal(
      resolveYoutubeCtaChannelName('S', 'Belgesel Kanalı'),
      'Belgesel Kanalı'
    );
    console.log('PASS [1/5]: isValidRealChannelName & CTA helpers reject single-char fragments ("S", "X") and placeholders');
    passed += 1;

    // -------------------------------------------------------------------------
    // 2) Isolated disk test: global "S" vs project "Örnek Tarih Kanalı",
    //    auto-heal on full save, and zero single-char seeding ("X")
    // -------------------------------------------------------------------------
    const projectsRootDir = path.join(tmpRoot, 'projects');
    const brandAssetsDir = path.join(tmpRoot, 'brand-assets');
    const brandMusicDir = path.join(brandAssetsDir, 'music');
    const brandCacheDir = path.join(brandAssetsDir, 'cache');
    const globalBrandConfigFile = path.join(brandAssetsDir, 'brand_config.json');
    const studioDefaultsPath = path.join(tmpRoot, 'studio-defaults.json');
    const projSlug = 'ornek_belgesel';
    const projDir = path.join(projectsRootDir, projSlug);
    fs.mkdirSync(projDir, { recursive: true });
    fs.mkdirSync(brandMusicDir, { recursive: true });
    fs.mkdirSync(brandCacheDir, { recursive: true });

    // Seed corrupted single-char global brand_config.json & studio-defaults.json with "S"
    fs.writeFileSync(
      globalBrandConfigFile,
      JSON.stringify({ channelName: 'S' }, null, 2),
      'utf-8'
    );
    fs.writeFileSync(
      studioDefaultsPath,
      JSON.stringify({ channelName: 'S' }, null, 2),
      'utf-8'
    );
    // Project has full real channelName
    fs.writeFileSync(
      path.join(projDir, 'brand_config.json'),
      JSON.stringify({ channelName: 'Örnek Tarih Kanalı' }, null, 2),
      'utf-8'
    );

    const storeCtx: BrandStoreContext = {
      projectsRootDir,
      brandAssetsDir,
      brandMusicDir,
      brandCacheDir,
      globalBrandConfigFile,
    };

    const statusBeforeHeal = await getProjectBrandStatus(storeCtx, projSlug, {
      studioDefaults: {
        defaults: { channelName: 'S' },
        rawOverrides: { channelName: 'S' },
      },
    });
    assert.equal(
      statusBeforeHeal.channelName,
      'Örnek Tarih Kanalı',
      `Expected project channelName to win over global "S", got: ${statusBeforeHeal.channelName}`
    );
    assert.equal(statusBeforeHeal.defaults.channelName, 'Örnek Tarih Kanalı');

    // Global status must NEVER expose broken 1-char "S"
    const globalStatusBeforeHeal = await getProjectBrandStatus(storeCtx, undefined, {
      studioDefaults: {
        defaults: { channelName: 'S' },
        rawOverrides: { channelName: 'S' },
      },
    });
    assert.notEqual(globalStatusBeforeHeal.channelName, 'S');
    assert.notEqual(globalStatusBeforeHeal.defaults.channelName, 'S');

    // Saving full name auto-heals global brand_config.json & studio-defaults.json from "S" -> "Örnek Tarih Kanalı"
    assert.equal(shouldAutoHealGlobalChannelName('S', 'Örnek Tarih Kanalı'), true);
    assert.equal(shouldAutoHealGlobalChannelName('Ör', 'Örnek Tarih Kanalı'), true);
    assert.equal(shouldAutoHealGlobalChannelName('Başka Tam Kanal', 'Örnek Tarih Kanalı'), false);

    const healRes = await syncGlobalBrandChannelIfNeeded(storeCtx, 'Örnek Tarih Kanalı', {
      readStudioChannel: async () => {
        const raw = JSON.parse(fs.readFileSync(studioDefaultsPath, 'utf-8')) as { channelName?: string };
        return raw.channelName;
      },
      writeStudioChannel: async (nextName: string) => {
        fs.writeFileSync(studioDefaultsPath, JSON.stringify({ channelName: nextName }, null, 2), 'utf-8');
      },
    });
    assert.equal(healRes.healedGlobal, true);
    assert.equal(healRes.healedStudioDefaults, true);

    const healedGlobalJson = JSON.parse(fs.readFileSync(globalBrandConfigFile, 'utf-8'));
    const healedDefaultsJson = JSON.parse(fs.readFileSync(studioDefaultsPath, 'utf-8'));
    assert.equal(healedGlobalJson.channelName, 'Örnek Tarih Kanalı');
    assert.equal(healedDefaultsJson.channelName, 'Örnek Tarih Kanalı');

    // Single-char "X" must NEVER seed an empty global brand_config.json or studio-defaults.json
    const freshBrandDir = path.join(tmpRoot, 'brand-assets-fresh');
    const freshGlobalFile = path.join(freshBrandDir, 'brand_config.json');
    const freshDefaultsPath = path.join(tmpRoot, 'studio-defaults-fresh.json');
    fs.mkdirSync(freshBrandDir, { recursive: true });
    const freshCtx: BrandStoreContext = {
      projectsRootDir,
      brandAssetsDir: freshBrandDir,
      brandMusicDir: path.join(freshBrandDir, 'music'),
      brandCacheDir: path.join(freshBrandDir, 'cache'),
      globalBrandConfigFile: freshGlobalFile,
    };
    const seedXRes = await syncGlobalBrandChannelIfNeeded(freshCtx, 'X', {
      readStudioChannel: async () => undefined,
      writeStudioChannel: async (nextName: string) => {
        fs.writeFileSync(freshDefaultsPath, JSON.stringify({ channelName: nextName }, null, 2), 'utf-8');
      },
    });
    assert.equal(seedXRes.healedGlobal, false);
    assert.equal(seedXRes.healedStudioDefaults, false);
    assert.equal(fs.existsSync(freshGlobalFile), false);
    assert.equal(fs.existsSync(freshDefaultsPath), false);

    // applyBrandConfigPatch must NEVER overwrite an existing real channel name with single-char "X"
    const patchedProtected = applyBrandConfigPatch(
      { ...DEFAULT_PERSISTED_BRAND_CONFIG, channelName: 'Örnek Tarih Kanalı' },
      { channelName: 'X' }
    );
    assert.equal(patchedProtected.channelName, 'Örnek Tarih Kanalı');

    console.log('PASS [2/5]: Project priority over global "S", global auto-heal, and zero single-char "X" seeding verified');
    passed += 1;

    // -------------------------------------------------------------------------
    // 3) Frontend & Backend source contracts:
    //    YoutubeCtaManagerModal debounce/onBlur/Tamam flush + App latest-wins + Step3Export pre-render confirmation
    // -------------------------------------------------------------------------
    const modalSrc = fs.readFileSync(
      path.join(BELGESELCI_ROOT, 'src/components/YoutubeCtaManagerModal.tsx'),
      'utf-8'
    );
    assert.match(modalSrc, /CHANNEL_NAME_DEBOUNCE_MS\s*=\s*600/);
    assert.match(modalSrc, /onBlur=\{/);
    assert.match(modalSrc, /handleCloseWithFlush/);
    assert.match(modalSrc, /cta-channel-save-status/);
    assert.match(modalSrc, /Kaydediliyor\.\.\./);
    assert.match(modalSrc, /✓ Kaydedildi/);
    // Ensure input onChange does NOT directly invoke onSaveProjectChannelName synchronously on every keystroke
    const inputBlockMatch = modalSrc.match(
      /data-testid="cta-project-channel-name-input"[\s\S]{0,1800}?\/>/
    );
    assert.ok(inputBlockMatch, 'cta-project-channel-name-input must exist');
    const onChangeMatch = inputBlockMatch[0].match(/onChange=\{\(e\)\s*=>\s*\{[\s\S]*?\}\}/);
    assert.ok(onChangeMatch, 'onChange handler on channel name input must exist');
    assert.equal(
      /onSaveProjectChannelName\s*\(/.test(onChangeMatch[0]),
      false,
      'onChange on channel name input must NOT call onSaveProjectChannelName directly on every keystroke'
    );

    const appSrc = fs.readFileSync(path.join(BELGESELCI_ROOT, 'src/App.tsx'), 'utf-8');
    assert.match(appSrc, /channelNameSaveSeqRef/);
    assert.match(appSrc, /projectChannelName=\{activeProjectBrandConfig\?\.channelName \?\? null\}/);

    const step3Src = fs.readFileSync(
      path.join(BELGESELCI_ROOT, 'src/components/Step3Export.tsx'),
      'utf-8'
    );
    assert.match(step3Src, /data-testid="pre-render-brand-summary"/);
    assert.match(step3Src, /📺 Marka:/);
    assert.match(step3Src, /data-testid="pre-render-channel-warning"/);
    assert.match(step3Src, /effectiveChannelName/);

    const serverSrc = fs.readFileSync(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf-8');
    assert.match(serverSrc, /syncGlobalBrandChannelIfNeeded/);
    assert.match(serverSrc, /isValidRealChannelName/);

    console.log('PASS [3/5]: YoutubeCtaManagerModal debounce/flush, App latest-wins & Step3Export pre-render brand confirmation verified');
    passed += 1;

    // -------------------------------------------------------------------------
    // 4) SceneSfxPopover full-project SFX dB update (previous #0 + active #2 + next #3/#4/#5)
    // -------------------------------------------------------------------------
    const scenes: TimelineScene[] = [
      // #0 (previous) — customSfx
      makeScene(0, {
        customSfx: { path: 'ambience/fire.mp3', label: 'fire.mp3', volumeDb: -16 },
        sfxVolumeDb: -16,
      }),
      // #1 (unrelated scene) — rain.mp3
      makeScene(1, {
        customSfx: { path: 'ambience/rain.mp3', label: 'rain.mp3', volumeDb: -15 },
        sfxVolumeDb: -15,
      }),
      // #2 (active scene) — customSfx
      makeScene(2, {
        customSfx: { path: 'ambience/fire.mp3', label: 'fire.mp3', volumeDb: -16 },
        sfxVolumeDb: -16,
      }),
      // #3 (next scene) — extraSfx with fire.mp3 alongside wind.mp3
      makeScene(3, {
        customSfx: { path: 'ambience/wind.mp3', label: 'wind.mp3', volumeDb: -20 },
        extraSfx: [{ path: 'ambience/fire.mp3', label: 'fire.mp3', volumeDb: -14 }],
      }),
      // #4 (next scene) — legacy sfxList with basename fire.mp3
      makeScene(4, {
        sfxList: [{ path: 'fire.mp3', volumeDb: -12 }],
      }),
      // #5 (next scene) — plannedSfx & matchedRealSfx with ambience/fire.mp3 (not yet materialized as customSfx)
      makeScene(5, {
        plannedSfx: ['ambience/fire.mp3'],
      }),
    ];

    const matchedRealMap = new Map<number, RealSfxEvent>([
      [
        5,
        {
          sceneIndex: 5,
          orderNumber: 6,
          categoryId: 'ambience',
          fileName: 'fire.mp3',
          relPath: 'ambience/fire.mp3',
          filePath: '/sfx-library/ambience/fire.mp3',
          startSec: 50,
          durationSec: 10,
          volumeDb: -14,
          fadeInSec: 0.2,
          fadeOutSec: 0.4,
          reasonTr: 'Meşale ateşi ambiyansı',
        },
      ],
    ]);

    assert.equal(isSameSfxPathOrBasename('ambience/fire.mp3', 'fire.mp3'), true);
    assert.equal(isSameSfxPathOrBasename('ambience/fire.mp3', 'ambience/rain.mp3'), false);

    const totalMatchingCount = countScenesSharingSfx(scenes, {}, 'ambience/fire.mp3', matchedRealMap);
    assert.equal(
      totalMatchingCount,
      5,
      `Expected all 5 matching scenes (#0, #2, #3, #4, #5), got ${totalMatchingCount}`
    );

    const batchRes = applySfxPatchToMatchingScenes({
      scenes,
      autoMatchByKey: {},
      matchedRealSfxBySceneIndex: matchedRealMap,
      targetSfxPath: 'ambience/fire.mp3',
      volumeDb: -24,
    });

    assert.deepEqual(
      batchRes.matchedIndices,
      [0, 2, 3, 4, 5],
      `Expected matched indices [0, 2, 3, 4, 5], got ${JSON.stringify(batchRes.matchedIndices)}`
    );
    assert.equal(batchRes.matchedCount, 5);

    // Previous scene #0 updated
    assert.equal(batchRes.scenes[0].customSfx?.volumeDb, -24);
    assert.equal(batchRes.scenes[0].sfxVolumeDb, -24);
    // Unrelated scene #1 completely untouched
    assert.equal(batchRes.scenes[1].customSfx?.path, 'ambience/rain.mp3');
    assert.equal(batchRes.scenes[1].customSfx?.volumeDb, -15);
    // Active scene #2 updated
    assert.equal(batchRes.scenes[2].customSfx?.volumeDb, -24);
    // Next scene #3 extraSfx updated while primary wind.mp3 stays -20 dB
    assert.equal(batchRes.scenes[3].customSfx?.volumeDb, -20);
    assert.equal(batchRes.scenes[3].extraSfx?.[0]?.volumeDb, -24);
    // Next scene #4 legacy sfxList updated
    const sfxList4 = (batchRes.scenes[4] as unknown as { sfxList: Array<{ volumeDb: number }> }).sfxList;
    assert.equal(sfxList4[0].volumeDb, -24);
    // Next scene #5 materialized into customSfx with -24 dB & visible in buildActiveFlatSfxList!
    assert.equal(batchRes.scenes[5].customSfx?.path, 'ambience/fire.mp3');
    assert.equal(batchRes.scenes[5].customSfx?.volumeDb, -24);
    assert.equal(batchRes.scenes[5].sfxLocked, true);
    const flat5 = buildActiveFlatSfxList({
      scene: batchRes.scenes[5],
      matchedRealSfx: matchedRealMap.get(5) ?? null,
    });
    assert.equal(flat5.length, 1);
    assert.equal(flat5[0].path, 'ambience/fire.mp3');
    assert.equal(flat5[0].volumeDb, -24);

    // Check UI label in SceneSfxPopover.tsx
    const popoverSrc = fs.readFileSync(
      path.join(BELGESELCI_ROOT, 'src/components/SceneSfxPopover.tsx'),
      'utf-8'
    );
    assert.match(popoverSrc, /Bu projenin tamamındaki eşleşen/);
    assert.match(popoverSrc, /sahneye uygula/);
    assert.match(popoverSrc, /getMatchingSceneCount/);

    console.log('PASS [4/5]: Full-project SFX dB update (#0 previous + #2 active + #3/#4/#5 next) & SceneSfxPopover label verified');
    passed += 1;

    // -------------------------------------------------------------------------
    // 5) Offline manual invariants & red-line checks
    // -------------------------------------------------------------------------
    const manualHtml = fs.readFileSync(
      path.join(REPO_ROOT, 'docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
      'utf-8'
    );
    assert.equal(
      /https?:\/\/[^\s"'<>]*(?:cdn|googleapis|gstatic|unpkg|jsdelivr|cloudflare)/i.test(manualHtml),
      false,
      'Offline manual must contain 0 external CDN links'
    );
    const svgCount = (manualHtml.match(/<svg\b/gi) || []).length;
    assert.ok(svgCount >= 9, `Offline manual must have >= 9 inline <svg>, found ${svgCount}`);
    assert.ok(manualHtml.includes('v4.8.2'), 'Offline manual must preserve v4.8.2');
    assert.ok(manualHtml.includes('(00:23)'), 'Offline manual must preserve (00:23)');
    assert.ok(manualHtml.includes('v5.2.20'), 'Offline manual must document v5.2.20');

    // Red-line check: BRAND_INTRO_CACHE_VERSION remains 'v4.8.2' & zero hardcoded specific channel name
    const brandStoreSrc = fs.readFileSync(
      path.join(BELGESELCI_ROOT, 'server/projectBrandStore.ts'),
      'utf-8'
    );
    const ctaCatalogSrc = fs.readFileSync(
      path.join(BELGESELCI_ROOT, 'src/utils/youtubeCtaCatalog.ts'),
      'utf-8'
    );
    for (const [name, src] of [
      ['projectBrandStore.ts', brandStoreSrc],
      ['youtubeCtaCatalog.ts', ctaCatalogSrc],
      ['YoutubeCtaManagerModal.tsx', modalSrc],
      ['Step3Export.tsx', step3Src],
    ] as const) {
      assert.equal(
        /s[üu]mer\s+kronikleri/i.test(src),
        false,
        `${name} must NOT hardcode a specific channel name`
      );
    }
    assert.match(serverSrc, /BRAND_INTRO_CACHE_VERSION\s*=\s*['"]v4\.8\.2['"]/);

    console.log(`PASS [5/5]: Offline manual invariants (0 CDN, ${svgCount} inline <svg>, v4.8.2, (00:23), v5.2.20) & red-lines verified`);
    passed += 1;

    console.log(`\nALL ${passed}/5 v5.2.20 CHANNEL NAME DEBOUNCE & FULL-PROJECT SFX dB TESTS PASSED.`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
