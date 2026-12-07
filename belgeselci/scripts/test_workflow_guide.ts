import assert from 'node:assert/strict';
import type { TimelineScene, TranscriptSegment } from '../src/types/editor';
import {
  auditProjectQuality,
  computeWorkflowSteps,
  type WorkflowProjectSnapshot,
} from '../src/utils/workflowGuide';

function makeScene(partial: Partial<TimelineScene> & { orderNumber: number; startSec: number; endSec: number }): TimelineScene {
  const dur = Math.max(0, partial.endSec - partial.startSec);
  return {
    id: `scene_${partial.orderNumber}`,
    filename: '',
    cleanTitle: `Sahne ${partial.orderNumber}`,
    durationSec: dur,
    renderDurationSec: dur,
    zoomDirection: 'yakinlas',
    startScale: 1,
    endScale: 1.05,
    matchedExcerpt: 'Örnek anlatım metni',
    ...partial,
  };
}

// 1) Boş proje testi
{
  const emptySnapshot: WorkflowProjectSnapshot = {
    transcriptSegments: [],
    chapterTitles: [],
    scenes: [],
  };
  const guide = computeWorkflowSteps(emptySnapshot);
  assert.equal(guide.recommendedStepId, 'audio_transcript', 'Boş projede 1. adım önerilmeli');
  assert.equal(guide.readyForFinalRender, false);
  assert.equal(guide.audit.counts.total, 0);
  assert.equal(guide.completedCount, 0);
  console.log('✓ Test 1 (Boş proje) geçti');
}

// 2) Yarı hazır proje + tüm 3 seviyeli uyarılar (Kritik / İsteğe Bağlı / Önemsiz)
{
  const transcript: TranscriptSegment[] = [
    { startSec: 0, endSec: 10, text: 'Göbeklitepe insanlık tarihini değiştiren kadim bir tapınaktır.' },
    { startSec: 10.35, endSec: 22, text: 'Taş sütunlar on iki bin yıl önce dikildi.' }, // 0.35s -> ignore
    { startSec: 23.0, endSec: 38, text: 'Kazılarda benzersiz hayvan kabartmaları ortaya çıktı.' }, // 1.0s -> optional
    { startSec: 40.5, endSec: 62, text: 'Bu keşif neolitik devrim anlayışını sarstı.' }, // 2.5s -> critical
  ];

  const scenes: TimelineScene[] = [
    // #1: Eksik YZ resim (critical)
    makeScene({
      orderNumber: 1,
      startSec: 0,
      endSec: 10,
      mediaType: 'ai_image',
      filename: '01_placeholder.jpg',
      status: 'pending',
      startSegIdx: 0,
    }),
    // #2: Render edilmemiş animasyon (critical) + 0.35s küçük transkript kayması (ignore)
    makeScene({
      orderNumber: 2,
      startSec: 10,
      endSec: 22,
      mediaType: 'motion_graphic',
      filename: '02_anim.mp4',
      status: 'pending',
      motionSpec: { template: 'custom_html', customHtmlPath: 'media/motion/custom_2.html' },
      startSegIdx: 1,
    }),
    // #3: Kısa stock_video (<78%, optional) + 1.0s orta kayma (optional)
    makeScene({
      orderNumber: 3,
      startSec: 22,
      endSec: 38,
      mediaType: 'stock_video',
      filename: 'media/stock/clip3.mp4',
      videoClips: [{ path: 'media/stock/clip3.mp4', durationSec: 8.5 }], // 8.5 < 16*0.78=12.48
      status: 'ready',
      startSegIdx: 2,
    }),
    // #4: >18.5s statik görsel (critical) + 2.5s ciddi kayma (critical)
    makeScene({
      orderNumber: 4,
      startSec: 38,
      endSec: 60,
      mediaType: 'stock_image',
      filename: 'media/stock/img4.jpg',
      status: 'ready',
      startSegIdx: 3,
    }),
    // #5: >26s dev tek parça video (critical)
    makeScene({
      orderNumber: 5,
      startSec: 60,
      endSec: 89,
      mediaType: 'ai_video',
      filename: 'media/ai_video/vid5.mp4',
      videoClips: [{ path: 'media/ai_video/vid5.mp4', durationSec: 29 }],
      status: 'ready',
    }),
    // #6: 22s animasyon (18.5-26s, optional long_dynamic) ve render edilmiş
    makeScene({
      orderNumber: 6,
      startSec: 89,
      endSec: 111,
      mediaType: 'motion_graphic',
      filename: 'media/motion/scene_6.mp4',
      motionSpec: { template: 'timeline_bar', renderedPath: 'media/motion/scene_6.mp4' },
      status: 'ready',
    }),
  ];

  const halfSnapshot: WorkflowProjectSnapshot = {
    projectSlug: 'mock_yari_hazir',
    audioFileName: 'anlatim.mp3',
    totalAudioDuration: 111,
    transcriptSegments: transcript,
    chapterTitles: [{ id: 'ch1', startSec: 10.2, durationSec: 7, title: 'Taş Sütunlar' }], // 0.2s -> ignore
    scenes,
  };

  const audit = auditProjectQuality(halfSnapshot);
  assert.ok(audit.critical.some((i) => i.category === 'missing_media' && i.orderNumber === 1));
  assert.ok(audit.critical.some((i) => i.category === 'unrendered_motion' && i.orderNumber === 2));
  assert.ok(audit.critical.some((i) => i.category === 'long_static' && i.orderNumber === 4));
  assert.ok(audit.critical.some((i) => i.category === 'timing_gap' && i.orderNumber === 4));
  assert.ok(audit.critical.some((i) => i.category === 'giant_scene' && i.orderNumber === 5));

  assert.ok(audit.optional.some((i) => i.category === 'short_video_clip' && i.orderNumber === 3));
  assert.ok(audit.optional.some((i) => i.category === 'moderate_drift' && i.orderNumber === 3));
  assert.ok(audit.optional.some((i) => i.category === 'long_dynamic' && i.orderNumber === 6));

  assert.ok(audit.ignore.some((i) => i.category === 'minor_drift' && i.orderNumber === 2));
  assert.ok(audit.ignore.some((i) => i.category === 'chapter_boundary'));

  const guide = computeWorkflowSteps(halfSnapshot);
  assert.equal(guide.steps[0].status, 'completed', '1. adım (ses+transkript) hazır olmalı');
  assert.equal(guide.recommendedStepId, 'scene_plan', 'Zamanlama/dev sahne kritik uyarısı nedeniyle 2. adım önerilmeli');
  assert.equal(guide.readyForFinalRender, false);
  assert.equal(audit.stats.customHtmlScenes, 1);
  console.log(
    `✓ Test 2 (Yarı hazır proje) geçti — 🔴 ${audit.counts.critical} Kritik · 🟡 ${audit.counts.optional} İsteğe Bağlı · 🟢 ${audit.counts.ignore} Önemsiz`
  );
}

// 3) 94/94 Tam proje (yalnızca isteğe bağlı + normal/önemsiz farklarla Final Render'a hazır)
{
  const scenes94: TimelineScene[] = [];
  const transcript94: TranscriptSegment[] = [];
  let t = 0;

  for (let i = 1; i <= 94; i++) {
    const dur = 10;
    const isMotion = i % 5 === 0;
    const isStockVideo = i % 4 === 0 && !isMotion;
    const driftSec = i <= 3 ? 0.3 : 0; // 3 normal <= 0.6s Deepgram breath drifts
    transcript94.push({
      startSec: t + driftSec,
      endSec: t + dur,
      text: `Belgesel cümle ${i} anlatılıyor.`,
    });

    if (isMotion) {
      scenes94.push(
        makeScene({
          orderNumber: i,
          startSec: t,
          endSec: t + dur,
          mediaType: 'motion_graphic',
          filename: `media/motion/scene_${i}.mp4`,
          motionSpec:
            i === 5
              ? {
                  template: 'custom_html',
                  customHtmlPath: `media/motion/custom_${i}.html`,
                  renderedPath: `media/motion/scene_${i}.mp4`,
                }
              : { template: 'data_chart', renderedPath: `media/motion/scene_${i}.mp4` },
          status: 'ready',
          startSegIdx: i - 1,
        })
      );
    } else if (isStockVideo) {
      const clipDur = i === 4 || i === 8 ? 6.0 : 10.5; // 2 short stock videos (< 7.8s) -> optional
      scenes94.push(
        makeScene({
          orderNumber: i,
          startSec: t,
          endSec: t + dur,
          mediaType: 'stock_video',
          filename: `media/stock/video_${i}.mp4`,
          videoClips: [{ path: `media/stock/video_${i}.mp4`, durationSec: clipDur }],
          status: 'ready',
          startSegIdx: i - 1,
        })
      );
    } else {
      scenes94.push(
        makeScene({
          orderNumber: i,
          startSec: t,
          endSec: t + dur,
          mediaType: 'ai_image',
          filename: `media/images/scene_${i}.jpg`,
          status: 'ready',
          startSegIdx: i - 1,
        })
      );
    }
    t += dur;
  }

  const fullSnapshot: WorkflowProjectSnapshot = {
    projectSlug: 'mock_94_tam_proje',
    audioFileName: 'belgesel_master.mp3',
    totalAudioDuration: t,
    transcriptSegments: transcript94,
    chapterTitles: [{ id: 'ch_1', startSec: 0, durationSec: 7, title: 'Giriş' }],
    scenes: scenes94,
  };

  const guide = computeWorkflowSteps(fullSnapshot);
  assert.equal(guide.audit.stats.totalScenes, 94);
  assert.equal(guide.audit.stats.readyMediaScenes, 94);
  assert.equal(guide.audit.counts.critical, 0, '94/94 tam projede 0 kritik engel olmalı');
  assert.equal(guide.audit.counts.optional, 2, '2 kısa stok video isteğe bağlı olarak görünmeli');
  assert.equal(guide.audit.counts.ignore, 3, '3 küçük Deepgram kayması önemsiz olarak ayrılmalı');
  assert.equal(guide.readyForFinalRender, true, 'Final Render hazır olmalı');
  assert.equal(guide.recommendedStepId, 'final_render', '5. adım (Final Render) önerilmeli');
  assert.ok(guide.steps[4].summary.includes('Intel QSV Lokal'));
  console.log(
    `✓ Test 3 (94/94 tam proje) geçti — hazır: ${guide.audit.stats.readyMediaScenes}/94 · önerilen: ${guide.recommendedStepId} · 🔴0 🟡${guide.audit.counts.optional} 🟢${guide.audit.counts.ignore}`
  );
}

console.log('ALL WORKFLOW GUIDE TESTS PASSED!');
