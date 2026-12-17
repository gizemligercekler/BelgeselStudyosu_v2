/**
 * Belgesel Stüdyosu v5.2.2 — İzole Sıfır-API Doğrulama Testi
 *
 * Kapsam:
 *  1. `computeViewportPopoverPosition` saf akıllı ekran konum hesaplayıcısı:
 *     - Altta yeterli yer varsa `placement === 'bottom'` ve ekran dışına taşmaz.
 *     - Ekranın alt kenarına yakınken (oynatıcı altı dock / son sahne kartları)
 *       otomatik `placement === 'top'` olarak yukarı açılır (`top >= margin`, `maxHeight >= 180`).
 *     - Sağ kenara çok yakın trigger'da (`left + width > viewportWidth`) yatay olarak sola çekilip
 *       `[margin, viewportWidth - width - margin]` içine sıkıştırılır.
 *     - Sol kenar (`align: 'right'`) ve dar mobil viewport genişliği taşmaz.
 *  2. `SceneSfxPopover.tsx`, `SceneVisualFxPopover.tsx` & `ActiveSceneEffectsDock.tsx` kaynak doğrulaması:
 *     - `createPortal` + `computeViewportPopoverPosition` + `panelRef` / `triggerRef` dış-tık koruması + `z-[120]`.
 *     - `ActiveSceneEffectsDock` `all-project-effects-modal` portalize.
 *  3. `Step2Timeline.tsx`, `TopBar.tsx` & `App.tsx` kaynak doğrulaması:
 *     - `preview-active-scene-badge` ve `Tam Ekran` butonunun `z-index` değeri sabit üst menü barından kesinlikle düşük!
 *     - Video 16:9 çerçevesi `isolate` stacking context içinde; dıştaki oynatıcı section'ında `overflow-hidden` yok.
 *     - `hud-scene-picker-menu` Tam Ekran (`fullscreenElement`) + `document.body` portalı (`z-[110]`).
 *  4. Kılavuz & anayasa kalkanları (`0 CDN`, `>= 9 inline <svg>`, `v4.8.2`, `(00:23)`, `v5.2.2`, `allowFlashFallback: false`).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeViewportPopoverPosition } from '../src/utils/popoverPosition';

const REPO_ROOT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')),
  '../..'
);

function extractTailwindZIndex(snippet: string): number {
  const bracketMatch = snippet.match(/\bz-\[(\d+)\]/);
  if (bracketMatch) return Number(bracketMatch[1]);
  const namedMatch = snippet.match(/\bz-(\d+)\b/);
  if (namedMatch) return Number(namedMatch[1]);
  return -1;
}

async function run(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel-v522-'));
  let passed = 0;
  const check = (label: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`PASS [${passed}] ${label}`);
  };

  try {
    // 1. Pure viewport position calculator — plenty of space below -> bottom
    check('1. computeViewportPopoverPosition: altta bol yer varsa bottom açılır ve taşmaz', () => {
      const margin = 12;
      const gap = 8;
      const vw = 1440;
      const vh = 900;
      const pos = computeViewportPopoverPosition({
        anchorRect: { top: 180, bottom: 210, left: 240, right: 360 },
        popoverWidth: 384,
        popoverMaxHeight: 520,
        viewportWidth: vw,
        viewportHeight: vh,
        gap,
        margin,
      });

      assert.equal(pos.placement, 'bottom');
      assert.equal(pos.top, 210 + gap);
      assert.equal(pos.left, 240);
      assert.equal(pos.width, 384);
      assert.ok(pos.maxHeight >= 180 && pos.maxHeight <= 520);
      assert.ok(pos.top + pos.maxHeight <= vh - margin, 'Bottom popover must stay inside viewport');
      assert.ok(pos.left >= margin && pos.left + pos.width <= vw - margin);
    });

    // 2. Pure viewport position calculator — near bottom edge -> automatic flip to top
    check('2. computeViewportPopoverPosition: ekran alt kenarına yakınken otomatik top açılır', () => {
      const margin = 12;
      const gap = 8;
      const vw = 1440;
      const vh = 900;
      // Player dock / last scene card near viewport bottom
      const pos = computeViewportPopoverPosition({
        anchorRect: { top: 820, bottom: 852, left: 600, right: 710 },
        popoverWidth: 384,
        popoverMaxHeight: 540,
        viewportWidth: vw,
        viewportHeight: vh,
        gap,
        margin,
        align: 'right',
      });

      assert.equal(pos.placement, 'top', 'Must flip upward when spaceBelow is cramped');
      assert.ok(pos.top >= margin, `top (${pos.top}) must be >= margin (${margin})`);
      assert.ok(pos.maxHeight >= 180, `maxHeight (${pos.maxHeight}) must be >= 180`);
      assert.ok(
        pos.top + pos.maxHeight <= 820 - gap,
        'Top-placed popover must sit above anchorRect.top - gap'
      );
      assert.ok(pos.left >= margin && pos.left + pos.width <= vw - margin);

      // Persist scratch check in isolated os.tmpdir()
      const probePath = path.join(tmpRoot, 'v522_popover_pos.json');
      fs.writeFileSync(probePath, JSON.stringify(pos), 'utf-8');
      const loaded = JSON.parse(fs.readFileSync(probePath, 'utf-8')) as { placement: string };
      assert.equal(loaded.placement, 'top');
    });

    // 3. Pure viewport position calculator — right edge & narrow screen horizontal clamping
    check('3. computeViewportPopoverPosition: sağ/sol kenar ve dar ekranda yatay taşma sıfır', () => {
      const margin = 12;
      const vw = 1280;
      const vh = 800;

      // Trigger very close to right edge with align='left'
      const rightEdgePos = computeViewportPopoverPosition({
        anchorRect: { top: 200, bottom: 230, left: 1180, right: 1265 },
        popoverWidth: 384,
        popoverMaxHeight: 480,
        viewportWidth: vw,
        viewportHeight: vh,
        margin,
        align: 'left',
      });
      assert.equal(rightEdgePos.left, vw - 384 - margin);
      assert.ok(rightEdgePos.left + rightEdgePos.width <= vw - margin);
      assert.ok(rightEdgePos.left >= margin);

      // Trigger very close to left edge with align='right'
      const leftEdgePos = computeViewportPopoverPosition({
        anchorRect: { top: 200, bottom: 230, left: 10, right: 90 },
        popoverWidth: 384,
        popoverMaxHeight: 480,
        viewportWidth: vw,
        viewportHeight: vh,
        margin,
        align: 'right',
      });
      assert.equal(leftEdgePos.left, margin);
      assert.ok(leftEdgePos.left + leftEdgePos.width <= vw - margin);

      // Narrow mobile viewport (340px wide)
      const narrowPos = computeViewportPopoverPosition({
        anchorRect: { top: 120, bottom: 150, left: 200, right: 320 },
        popoverWidth: 384,
        popoverMaxHeight: 420,
        viewportWidth: 340,
        viewportHeight: 640,
        margin,
      });
      assert.equal(narrowPos.width, 340 - margin * 2);
      assert.equal(narrowPos.left, margin);
      assert.ok(narrowPos.left + narrowPos.width <= 340 - margin);
    });

    // 4. SceneSfxPopover.tsx, SceneVisualFxPopover.tsx & ActiveSceneEffectsDock.tsx portal verification
    check('4. SceneSfxPopover, SceneVisualFxPopover & ActiveSceneEffectsDock createPortal + panelRef koruması', () => {
      const sfxSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci/src/components/SceneSfxPopover.tsx'),
        'utf-8'
      );
      const vfxSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci/src/components/SceneVisualFxPopover.tsx'),
        'utf-8'
      );
      const dockSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci/src/components/ActiveSceneEffectsDock.tsx'),
        'utf-8'
      );

      for (const [name, src] of [
        ['SceneSfxPopover.tsx', sfxSrc],
        ['SceneVisualFxPopover.tsx', vfxSrc],
      ] as const) {
        assert.ok(src.includes("from 'react-dom'"), `${name} must import createPortal from react-dom`);
        assert.ok(src.includes('createPortal('), `${name} must render popover via createPortal`);
        assert.ok(src.includes('document.body'), `${name} must portal to document.body`);
        assert.ok(
          src.includes('computeViewportPopoverPosition'),
          `${name} must use computeViewportPopoverPosition`
        );
        assert.ok(
          src.includes('triggerRef.current?.contains(t) || panelRef.current?.contains(t)'),
          `${name} must protect both triggerRef and portaled panelRef on outside-click`
        );
        assert.ok(
          src.includes('panelRef.current?.contains(t)'),
          `${name} must ignore scroll events inside panelRef`
        );
        assert.ok(src.includes('z-[120]'), `${name} portal panel must use z-[120]`);
        assert.ok(src.includes('overflow-y-auto'), `${name} portal panel must support overflow-y-auto`);
      }

      assert.ok(dockSrc.includes('createPortal('), 'ActiveSceneEffectsDock must portalize all-effects modal');
      assert.ok(dockSrc.includes('document.body'), 'ActiveSceneEffectsDock modal must target document.body');
      assert.ok(dockSrc.includes('z-[120]'), 'ActiveSceneEffectsDock modal must use z-[120]');
    });

    // 5. Step2Timeline.tsx & TopBar.tsx / App.tsx z-index hierarchy & HUD picker portal
    check('5. Video HUD z-index sabit üst menü barından kesinlikle düşük + hud-scene-picker-menu portalı', () => {
      const appSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci/src/App.tsx'),
        'utf-8'
      );
      const topBarSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci/src/components/TopBar.tsx'),
        'utf-8'
      );
      const step2Src = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci/src/components/Step2Timeline.tsx'),
        'utf-8'
      );

      assert.ok(appSrc.includes('<TopBar'), 'App.tsx must render TopBar sticky header');

      const headerMatch = topBarSrc.match(/<header\s+className="([^"]+)"/);
      assert.ok(headerMatch, 'TopBar.tsx must contain sticky <header>');
      const headerClass = headerMatch[1];
      assert.ok(headerClass.includes('sticky') && headerClass.includes('top-0'), 'TopBar header must be sticky top-0');
      const headerZ = extractTailwindZIndex(headerClass);
      assert.ok(headerZ >= 40, `TopBar sticky header z-index must be >= 40 (found ${headerZ})`);

      // Outer player section must not clip dock popovers with overflow-hidden
      const playerSecStart = step2Src.indexOf('ref={playerWrapperRef}');
      assert.ok(playerSecStart > 0);
      const playerSecHeader = step2Src.slice(playerSecStart, playerSecStart + 320);
      assert.equal(
        playerSecHeader.includes('overflow-hidden'),
        false,
        'Outer playerWrapperRef section must not apply overflow-hidden'
      );

      // 16:9 stage container must create isolated stacking context (`isolate`)
      const stageStart = step2Src.indexOf('onDoubleClick={toggleFullscreen}');
      assert.ok(stageStart > 0);
      const stageSnippet = step2Src.slice(stageStart, stageStart + 220);
      assert.ok(stageSnippet.includes('isolate'), '16:9 video stage must use CSS isolate stacking context');
      assert.ok(stageSnippet.includes('overflow-hidden'), '16:9 video stage must keep overflow-hidden');

      // Top-left preview-active-scene-badge z-index strictly lower than sticky header
      const badgeIdx = step2Src.indexOf('data-testid="preview-active-scene-badge"');
      assert.ok(badgeIdx > 0);
      const badgeTagSlice = step2Src.slice(badgeIdx, badgeIdx + 360);
      const badgeZ = extractTailwindZIndex(badgeTagSlice);
      assert.ok(badgeZ > 0 && badgeZ < headerZ, `HUD badge z-index (${badgeZ}) must be strictly < sticky header (${headerZ})`);

      // Top-right Full Screen button z-index strictly lower than sticky header
      const fsBtnMarker = step2Src.indexOf('Top-Right Quick Full Screen Button');
      assert.ok(fsBtnMarker > 0);
      const fsBtnSlice = step2Src.slice(fsBtnMarker, fsBtnMarker + 420);
      const fsBtnZ = extractTailwindZIndex(fsBtnSlice);
      assert.ok(fsBtnZ > 0 && fsBtnZ < headerZ, `Full Screen button z-index (${fsBtnZ}) must be strictly < sticky header (${headerZ})`);

      // hud-scene-picker-menu must portalize to fullscreenElement || document.body with z-[110]
      const pickerIdx = step2Src.indexOf('data-testid="hud-scene-picker-menu"');
      assert.ok(pickerIdx > 0 && pickerIdx < fsBtnMarker);
      const pickerContext = step2Src.slice(pickerIdx - 260, fsBtnMarker);
      assert.ok(pickerContext.includes('createPortal('), 'hud-scene-picker-menu must use createPortal');
      assert.ok(pickerContext.includes('z-[110]'), 'hud-scene-picker-menu must use z-[110]');
      assert.ok(
        pickerContext.includes('document.fullscreenElement') && pickerContext.includes('document.body'),
        'hud-scene-picker-menu must portal to fullscreenElement when active, else document.body'
      );
    });

    // 6. Guide & Constitution Shields
    check('6. Kılavuz & anayasa kalkanları (0 CDN, >=9 inline <svg>, v4.8.2, (00:23), v5.2.2)', () => {
      const manualHtml = fs.readFileSync(
        path.join(REPO_ROOT, 'docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
        'utf-8'
      );
      assert.equal(/https?:\/\//i.test(manualHtml), false, '0 external HTTP/CDN links allowed in manual');
      const svgCount = (manualHtml.match(/<svg\b/gi) || []).length;
      assert.ok(svgCount >= 9, `Expected >= 9 inline <svg>, got ${svgCount}`);
      assert.ok(manualHtml.includes('v4.8.2'), 'v4.8.2 shield must be preserved');
      assert.ok(manualHtml.includes('(00:23)'), '(00:23) shield must be preserved');
      assert.ok(manualHtml.includes('v5.2.1'), 'v5.2.1 must be preserved');
      assert.ok(manualHtml.includes('v5.2.2'), 'v5.2.2 note must exist in manual');

      const serverSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'belgeselci/server.ts'),
        'utf-8'
      );
      assert.ok(
        serverSrc.includes("BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"),
        "BRAND_INTRO_CACHE_VERSION = 'v4.8.2' shield must be preserved"
      );
      assert.ok(
        serverSrc.includes('allowFlashFallback: false'),
        'allowFlashFallback: false shield must be preserved'
      );
    });

    console.log(`\nALL ${passed} v5.2.2 TESTS PASSED!`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

void run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
