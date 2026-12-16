/**
 * Belgesel Stüdyosu v5.1.5 — İzole & 0-LLM Doğrulama Test Paketi
 * (Stüdyodaki Tüm <video> Oynatıcılarında Koşulsuz %100 Sessizlik · Final Render 1:1 Uyumu)
 *
 * Kurallar: yalnızca os.tmpdir() altında çalışır (finally'de silinir), 0 canlı LLM/API çağrısı,
 * projects/, media-library/ ve sfx-library/user_sfx_defaults.json dosyalarına dokunmaz.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  forceMuteVideoElement,
  handleForceMuteVideoEvent,
  type MuteableVideoLike,
} from '../src/utils/videoMute.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BELGESELCI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BELGESELCI_ROOT, '..');

function readRel(base: string, rel: string): string {
  return fs.readFileSync(path.join(base, rel), 'utf8');
}

function extractVideoTagBlocks(source: string): string[] {
  const blocks: string[] = [];
  const tagStartRe = /<video(?=[\s\n>])/g;
  let match: RegExpExecArray | null;
  while ((match = tagStartRe.exec(source)) !== null) {
    // Yorum satırlarındaki "<video>" ifadelerini atla (gerçek JSX öğeleri '>' ile kapanmadan prop içerir)
    const startIdx = match.index;
    let i = startIdx + '<video'.length;
    if (source[i] === '>') continue; // yorumdaki literal <video>
    let braceDepth = 0;
    let quote: '"' | "'" | '`' | null = null;
    while (i < source.length) {
      const ch = source[i];
      if (quote) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
      } else {
        if (ch === '"' || ch === "'" || ch === '`') {
          quote = ch;
        } else if (ch === '{') {
          braceDepth += 1;
        } else if (ch === '}') {
          braceDepth = Math.max(0, braceDepth - 1);
        } else if (ch === '>' && braceDepth === 0) {
          blocks.push(source.slice(startIdx, i + 1));
          break;
        }
      }
      i += 1;
    }
  }
  return blocks;
}

async function main(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgesel-v515-'));
  let passed = 0;

  const check = async (name: string, fn: () => void | Promise<void>): Promise<void> => {
    await fn();
    passed += 1;
    console.log(`  [PASS ${passed}] ${name}`);
  };

  try {
    // 1. Çalışma zamanı videoMute.ts yardımcısı doğrulaması
    await check('forceMuteVideoElement & handleForceMuteVideoEvent koşulsuz sessizlik uygular', () => {
      const dummyVideo: MuteableVideoLike = {
        muted: false,
        defaultMuted: false,
        volume: 0.85,
      };
      forceMuteVideoElement(dummyVideo);
      assert.equal(dummyVideo.muted, true, 'muted=true zorunlu olmalı');
      assert.equal(dummyVideo.defaultMuted, true, 'defaultMuted=true zorunlu olmalı');
      assert.equal(dummyVideo.volume, 0, 'volume=0 zorunlu olmalı');

      // Dinamik src değişiminde tarayıcı sesi açsa bile handleForceMuteVideoEvent tekrar sıfırlamalı
      dummyVideo.muted = false;
      dummyVideo.defaultMuted = false;
      dummyVideo.volume = 1;
      handleForceMuteVideoEvent({ currentTarget: dummyVideo as unknown as HTMLVideoElement });
      assert.equal(dummyVideo.muted, true);
      assert.equal(dummyVideo.defaultMuted, true);
      assert.equal(dummyVideo.volume, 0);

      // null / undefined güvenli olmalı
      assert.doesNotThrow(() => forceMuteVideoElement(null));
      assert.doesNotThrow(() => forceMuteVideoElement(undefined));

      // İzole tmpRoot dokunulabilirliğini doğrula
      const markerPath = path.join(tmpRoot, 'v515_mute_probe.json');
      fs.writeFileSync(markerPath, JSON.stringify(dummyVideo), 'utf8');
      assert.equal(JSON.parse(fs.readFileSync(markerPath, 'utf8')).volume, 0);
    });

    // 2. Step2Timeline.tsx activeVideoRef koşulsuz sessizlik ve açık kapıların kapatılması
    await check(
      'Step2Timeline.tsx activeVideoRef koşulsuz muted + forceMuteVideoElement kullanır (enableAiVideoAudio açık kapısı yok)',
      () => {
        const step2Src = readRel(BELGESELCI_ROOT, 'src/components/Step2Timeline.tsx');
        const videoMuteSrc = readRel(BELGESELCI_ROOT, 'src/utils/videoMute.ts');

        assert.ok(videoMuteSrc.includes('el.muted = true'), 'videoMute.ts muted=true içermeli');
        assert.ok(
          videoMuteSrc.includes('el.defaultMuted = true'),
          'videoMute.ts defaultMuted=true içermeli'
        );
        assert.ok(videoMuteSrc.includes('el.volume = 0'), 'videoMute.ts volume=0 içermeli');

        // Step2Timeline artık enableAiVideoAudio veya aiVideoAudioVolumeDb ile video sesi açmamalı
        assert.equal(
          step2Src.includes('enableAiVideoAudio'),
          false,
          'Step2Timeline.tsx içinde enableAiVideoAudio açık kapısı kalmamalı'
        );
        assert.equal(
          step2Src.includes('aiVideoAudioVolumeDb'),
          false,
          'Step2Timeline.tsx içinde aiVideoAudioVolumeDb ile video sesi açılmamalı'
        );

        // <video ref={activeVideoRef} ...> kontrolü
        const videoTags = extractVideoTagBlocks(step2Src);
        assert.equal(videoTags.length, 3, `Step2Timeline.tsx içinde 3 <video> beklenir (bulunan: ${videoTags.length})`);

        const activeVideoTag = videoTags.find((tag) => tag.includes('ref={activeVideoRef}'));
        assert.ok(activeVideoTag, 'ref={activeVideoRef} <video> etiketi bulunmalı');
        assert.ok(
          /muted=\{true\}/.test(activeVideoTag),
          'activeVideoRef <video> etiketi koşulsuz muted={true} içermeli'
        );
        assert.ok(
          activeVideoTag.includes('onPlay={handleForceMuteVideoEvent}'),
          'activeVideoRef <video> onPlay olayında force-mute zorlamalı'
        );
        assert.ok(
          activeVideoTag.includes('forceMuteVideoElement(el)'),
          'activeVideoRef <video> onLoadedMetadata içinde forceMuteVideoElement(el) çağırmalı'
        );

        // Diğer 2 önizleme <video> etiketi de muted + onLoadedMetadata + onPlay içermeli
        for (const tag of videoTags) {
          assert.ok(/\bmuted\b/.test(tag), `Step2Timeline <video> muted içermeli: ${tag.slice(0, 80)}`);
          assert.ok(
            tag.includes('handleForceMuteVideoEvent') || tag.includes('forceMuteVideoElement'),
            `Step2Timeline <video> runtime force-mute içermeli: ${tag.slice(0, 80)}`
          );
        }

        // useEffect içinde activeVideoRef.current için forceMuteVideoElement(vid) çağrısı
        assert.ok(
          step2Src.includes('forceMuteVideoElement(vid)'),
          'Step2Timeline.tsx useEffect/syncTimeAndPlayback içinde forceMuteVideoElement(vid) bulunmalı'
        );
      }
    );

    // 3. VisualAndAnimationPreviewModal.tsx & StockMediaPickerDrawer.tsx tüm <video> etiketleri
    await check(
      'VisualAndAnimationPreviewModal.tsx ve StockMediaPickerDrawer.tsx tüm <video> etiketleri muted & force-mute içerir',
      () => {
        const modalSrc = readRel(
          BELGESELCI_ROOT,
          'src/components/VisualAndAnimationPreviewModal.tsx'
        );
        const modalTags = extractVideoTagBlocks(modalSrc);
        assert.equal(
          modalTags.length,
          2,
          `VisualAndAnimationPreviewModal.tsx içinde 2 <video> beklenir (Mod A & Mod B, bulunan: ${modalTags.length})`
        );
        for (const tag of modalTags) {
          assert.ok(
            /muted=\{true\}/.test(tag),
            `Modal <video> etiketi muted={true} içermeli: ${tag.slice(0, 80)}`
          );
          assert.ok(
            tag.includes('onLoadedMetadata={handleForceMuteVideoEvent}'),
            'Modal <video> onLoadedMetadata force-mute içermeli'
          );
          assert.ok(
            tag.includes('onPlay={handleForceMuteVideoEvent}'),
            'Modal <video> onPlay force-mute içermeli'
          );
        }
        assert.ok(
          modalSrc.includes('forceMuteVideoElement(vid)'),
          'VisualAndAnimationPreviewModal videoElRef useEffect içinde forceMuteVideoElement(vid) olmalı'
        );

        const pickerSrc = readRel(BELGESELCI_ROOT, 'src/components/StockMediaPickerDrawer.tsx');
        const pickerTags = extractVideoTagBlocks(pickerSrc);
        assert.equal(
          pickerTags.length,
          2,
          `StockMediaPickerDrawer.tsx içinde 2 <video> beklenir (bulunan: ${pickerTags.length})`
        );
        for (const tag of pickerTags) {
          assert.ok(
            /muted=\{true\}/.test(tag),
            `StockMediaPickerDrawer <video> muted={true} içermeli: ${tag.slice(0, 80)}`
          );
          assert.ok(
            tag.includes('onLoadedMetadata={handleForceMuteVideoEvent}'),
            'StockMediaPickerDrawer <video> onLoadedMetadata force-mute içermeli'
          );
          assert.ok(
            tag.includes('onPlay={handleForceMuteVideoEvent}'),
            'StockMediaPickerDrawer <video> onPlay force-mute içermeli'
          );
        }
        assert.ok(
          pickerSrc.includes('forceMuteVideoElement(el)'),
          'StockMediaPickerDrawer useEffect içinde forceMuteVideoElement(el) olmalı'
        );
      }
    );

    // 4. Kullanım kılavuzu & anayasa kalkanları
    await check(
      'Kullanım kılavuzu & anayasa kalkanları (0 CDN, >=9 inline <svg>, v4.8.2, (00:23), v5.1.5)',
      () => {
        const guideHtml = readRel(REPO_ROOT, 'docs/BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html');
        assert.equal(/https?:\/\//i.test(guideHtml), false, 'Kılavuzda 0 harici HTTP/CDN linki olmalı');
        const svgCount = (guideHtml.match(/<svg\b/gi) || []).length;
        assert.ok(svgCount >= 9, `En az 9 inline <svg> olmalı (bulunan: ${svgCount})`);
        assert.ok(guideHtml.includes('v4.8.2'), 'v4.8.2 korunmalı');
        assert.ok(guideHtml.includes('(00:23)'), '(00:23) korunmalı');
        assert.ok(guideHtml.includes('v5.1.5'), 'v5.1.5 belgelenmiş olmalı');

        const serverSrc = readRel(BELGESELCI_ROOT, 'server.ts');
        assert.ok(
          serverSrc.includes("BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"),
          "BRAND_INTRO_CACHE_VERSION = 'v4.8.2' korunmalı"
        );
        assert.ok(
          serverSrc.includes('allowFlashFallback: false'),
          'allowFlashFallback: false korunmalı'
        );
      }
    );

    console.log(`\nTÜM v5.1.5 TESTLERİ GEÇTİ (${passed}/4) ✔`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('v5.1.5 TEST HATASI:', err);
  process.exit(1);
});
