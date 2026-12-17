/**
 * Belgesel Stüdyosu v5.2.1 — İzole Sıfır-API Doğrulama Testi
 *
 * Kapsam:
 *  1. `resolveAdjacentSceneJumpTarget` & `resolveSceneJumpByIndex`:
 *     - İlk sahnede `prev` -> `null`, son sahnede `next` -> `null`, boş liste -> `null`.
 *     - `#1 -> next` -> `#2` (`startSec + 0.02`, kısa sahnede `endSec` taşmaz).
 *     - Rastgele `#17` sahnesine tek tıkla atlama (`targetIndex = 16`, `orderNumber = 17`).
 *  2. `Step2Timeline.tsx` & `ActiveSceneEffectsDock.tsx` kaynak doğrulaması:
 *     - Video üst-sol HUD'unda `Önceki sahne` / `Sonraki sahne` + `stopPropagation` + hızlı sahne seçici (`hud-scene-picker-trigger` / `hud-scene-picker-menu`).
 *     - `ActiveSceneEffectsDock.tsx` başlığında `dock-prev-scene-btn` / `dock-next-scene-btn`.
 *     - Üst aksiyon barında (`studio-hero-actions`) `Otopilot`, `YZ Son Kontrol` ve `Dışa Aktar` için kırpılma önleyici `shrink-0` + `whitespace-nowrap`.
 *  3. Kılavuz kalkanları (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.2.1`).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TimelineScene } from '../src/types/editor';
import {
  findActiveSceneAtTime,
  resolveAdjacentSceneJumpTarget,
  resolveSceneJumpByIndex,
} from '../src/utils/livePlayerMath';

const REPO_ROOT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')),
  '../..'
);

function makeScene(idx: number, overrides: Partial<TimelineScene> = {}): TimelineScene {
  const startSec = idx * 8;
  const endSec = (idx + 1) * 8;
  return {
    id: `scene_${idx + 1}`,
    orderNumber: idx + 1,
    filename: `scene_${idx + 1}.jpg`,
    cleanTitle: `Sahne ${idx + 1}`,
    startSec,
    endSec,
    durationSec: endSec - startSec,
    renderDurationSec: endSec - startSec,
    zoomDirection: 'yakinlas',
    startScale: 1,
    endScale: 1.05,
    matchedExcerpt: '',
    mediaType: 'ai_image',
    status: 'ready',
    ...overrides,
  };
}

async function run(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel-v521-'));
  let passed = 0;
  const check = (label: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`PASS [${passed}] ${label}`);
  };

  try {
    // 1. Pure Scene Jump Helpers (boundary, normal, ultra-short, random #17)
    check('1. resolveAdjacentSceneJumpTarget sınır ve normal geçiş kuralları', () => {
      const scenes: TimelineScene[] = Array.from({ length: 24 }, (_, idx) => makeScene(idx));

      // Empty timeline -> null
      assert.equal(resolveAdjacentSceneJumpTarget([], 0, 'next'), null);
      assert.equal(resolveAdjacentSceneJumpTarget([], 0, 'prev'), null);
      assert.equal(resolveSceneJumpByIndex([], 0), null);

      // Boundary checks: first scene + prev -> null, last scene + next -> null
      assert.equal(
        resolveAdjacentSceneJumpTarget(scenes, 0, 'prev'),
        null,
        'First scene prev must return null'
      );
      assert.equal(
        resolveAdjacentSceneJumpTarget(scenes, scenes.length - 1, 'next'),
        null,
        'Last scene next must return null'
      );

      // #1 -> next -> #2 (startSec + 0.02)
      const nextFromFirst = resolveAdjacentSceneJumpTarget(scenes, 0, 'next');
      assert.ok(nextFromFirst, 'First scene next must return scene #2');
      assert.equal(nextFromFirst.targetIndex, 1);
      assert.equal(nextFromFirst.orderNumber, 2);
      assert.equal(nextFromFirst.seekSec, scenes[1].startSec + 0.02);

      // Resolved seekSec must deterministically land on scene #2 in findActiveSceneAtTime
      const snap = findActiveSceneAtTime(scenes, nextFromFirst.seekSec);
      assert.equal(snap?.index, 1);

      // #2 -> prev -> #1 (0.02)
      const prevFromSecond = resolveAdjacentSceneJumpTarget(scenes, 1, 'prev');
      assert.ok(prevFromSecond, 'Second scene prev must return scene #1');
      assert.equal(prevFromSecond.targetIndex, 0);
      assert.equal(prevFromSecond.orderNumber, 1);
      assert.equal(prevFromSecond.seekSec, 0.02);
    });

    check('2. resolveSceneJumpByIndex kısa sahnede endSec taşmaz & #17 rastgele atlama doğru', () => {
      const scenes: TimelineScene[] = Array.from({ length: 25 }, (_, idx) => makeScene(idx));
      // Insert an ultra-short 0.01s scene at index 2 (#3)
      scenes[2] = makeScene(2, {
        startSec: 16,
        endSec: 16.01,
        durationSec: 0.01,
        renderDurationSec: 0.01,
      });

      const shortTarget = resolveSceneJumpByIndex(scenes, 2);
      assert.ok(shortTarget, 'Short scene jump target must resolve');
      assert.equal(shortTarget.targetIndex, 2);
      assert.equal(shortTarget.orderNumber, 3);
      assert.ok(
        shortTarget.seekSec >= 16 && shortTarget.seekSec < 16.01,
        `Short scene seekSec (${shortTarget.seekSec}) must stay strictly inside [16, 16.01)`
      );

      // Random jump to scene #17 (index 16)
      const jump17 = resolveSceneJumpByIndex(scenes, 16);
      assert.ok(jump17, 'Scene #17 jump must resolve');
      assert.equal(jump17.targetIndex, 16);
      assert.equal(jump17.orderNumber, 17);
      assert.equal(jump17.seekSec, scenes[16].startSec + 0.02);

      // Out-of-bounds & non-integer indices -> null
      assert.equal(resolveSceneJumpByIndex(scenes, -1), null);
      assert.equal(resolveSceneJumpByIndex(scenes, scenes.length), null);
      assert.equal(resolveSceneJumpByIndex(scenes, Number.NaN), null);
      assert.equal(resolveSceneJumpByIndex(scenes, 2.5), null);

      // Scratch verification inside os.tmpdir()
      const snapshotFile = path.join(tmpRoot, 'jump_snapshot.json');
      fs.writeFileSync(snapshotFile, JSON.stringify({ jump17, shortTarget }), 'utf-8');
      const parsed = JSON.parse(fs.readFileSync(snapshotFile, 'utf-8')) as {
        jump17: { orderNumber: number };
      };
      assert.equal(parsed.jump17.orderNumber, 17);
    });

    // 3. Step2Timeline.tsx & ActiveSceneEffectsDock.tsx source verification
    check('3. Step2Timeline üst-sol HUD sahne geçişi + stopPropagation + hızlı seçici', () => {
      const step2Src = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci/src/components/Step2Timeline.tsx'),
        'utf-8'
      );
      assert.ok(
        step2Src.includes('resolveAdjacentSceneJumpTarget') &&
          step2Src.includes('resolveSceneJumpByIndex'),
        'Step2Timeline.tsx must use resolveAdjacentSceneJumpTarget & resolveSceneJumpByIndex'
      );

      const hudStart = step2Src.indexOf('data-testid="preview-active-scene-badge"');
      assert.ok(hudStart > 0, 'preview-active-scene-badge HUD must exist');
      const hudEnd = step2Src.indexOf('Top-Right Quick Full Screen Button', hudStart);
      assert.ok(hudEnd > hudStart, 'HUD slice must end before Full Screen button');
      const hudSlice = step2Src.slice(hudStart, hudEnd);

      assert.ok(hudSlice.includes('data-testid="hud-prev-scene-btn"'), 'HUD prev button required');
      assert.ok(hudSlice.includes('data-testid="hud-next-scene-btn"'), 'HUD next button required');
      assert.ok(hudSlice.includes('title="Önceki sahne"'), 'HUD prev title required');
      assert.ok(hudSlice.includes('title="Sonraki sahne"'), 'HUD next title required');
      assert.ok(
        hudSlice.includes('data-testid="hud-scene-picker-trigger"'),
        'HUD quick scene selector trigger required'
      );
      assert.ok(
        hudSlice.includes('data-testid="hud-scene-picker-menu"'),
        'HUD quick scene selector menu required'
      );
      assert.ok(
        hudSlice.includes('e.stopPropagation()'),
        'HUD controls must call e.stopPropagation()'
      );
      assert.ok(
        hudSlice.includes('backdrop-blur'),
        'HUD must use frosted glass backdrop-blur'
      );
      assert.ok(
        step2Src.includes('onStepScene={(dir) => handleStepScene('),
        'Step2Timeline must wire onStepScene into ActiveSceneEffectsDock'
      );
    });

    check('4. ActiveSceneEffectsDock başlık okları & üst bar kırpılma koruması', () => {
      const dockSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci/src/components/ActiveSceneEffectsDock.tsx'),
        'utf-8'
      );
      assert.ok(dockSrc.includes('onStepScene?:'), 'Dock props must accept optional onStepScene');
      assert.ok(dockSrc.includes('data-testid="dock-prev-scene-btn"'), 'Dock prev button required');
      assert.ok(dockSrc.includes('data-testid="dock-next-scene-btn"'), 'Dock next button required');
      assert.ok(dockSrc.includes('title="Önceki sahne"'), 'Dock prev title required');
      assert.ok(dockSrc.includes('title="Sonraki sahne"'), 'Dock next title required');

      const step2Src = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci/src/components/Step2Timeline.tsx'),
        'utf-8'
      );
      const heroStart = step2Src.indexOf('data-testid="studio-hero-actions"');
      assert.ok(heroStart > 0, 'studio-hero-actions must exist');
      const heroEnd = step2Src.indexOf('v4.9.2: Tema Değişikliği', heroStart);
      assert.ok(heroEnd > heroStart, 'studio-hero-actions end marker found');
      const heroSlice = step2Src.slice(heroStart, heroEnd);

      assert.ok(heroSlice.includes('flex flex-wrap'), 'Hero bar keeps flex-wrap');
      assert.ok(
        heroSlice.includes('<span className="whitespace-nowrap">✨ Otopilot</span>'),
        'Otopilot label must use whitespace-nowrap without truncate'
      );
      assert.ok(
        heroSlice.includes('<span className="whitespace-nowrap">🕵️ YZ Son Kontrol</span>'),
        'YZ Son Kontrol label must use whitespace-nowrap without truncate'
      );
      assert.ok(
        heroSlice.includes('<span className="whitespace-nowrap">Dışa Aktar</span>'),
        'Dışa Aktar label must use whitespace-nowrap'
      );
      assert.ok(
        !heroSlice.includes('min-w-[165px] flex-1') && !heroSlice.includes('min-w-[175px] flex-1'),
        'Old squeezing min-w flex-1 classes must be removed from Otopilot and YZ Son Kontrol'
      );
    });

    // 5. Guide Shields Verification
    check('5. Kılavuz kalkanları (0 CDN, >=9 inline <svg>, v4.8.2, (00:23), v5.2.1)', () => {
      const manualHtml = fs.readFileSync(
        path.join(REPO_ROOT, 'docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
        'utf-8'
      );
      assert.equal(/https?:\/\/cdn\./i.test(manualHtml), false, '0 CDN links allowed in manual');
      const svgCount = (manualHtml.match(/<svg\b/gi) || []).length;
      assert.ok(svgCount >= 9, `Expected >= 9 inline <svg>, got ${svgCount}`);
      assert.ok(manualHtml.includes('v4.8.2'), 'v4.8.2 shield must be preserved');
      assert.ok(manualHtml.includes('(00:23)'), '(00:23) shield must be preserved');
      assert.ok(manualHtml.includes('v5.2.0'), 'v5.2.0 section must be preserved');
      assert.ok(manualHtml.includes('v5.2.1'), 'v5.2.1 section must exist in manual');
    });

    console.log(`\nALL ${passed} v5.2.1 TESTS PASSED!`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

void run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
