import assert from 'node:assert/strict';
import type { TimelineScene, TranscriptSegment } from '../src/types/editor';
import {
  auditProjectQuality,
  computeAutopilotPlan,
  computeWorkflowSteps,
  type WorkflowProjectSnapshot,
} from '../src/utils/workflowGuide';
import { autoFixCriticalTiming } from '../src/utils/timelineMath';

function makeScene(
  partial: Partial<TimelineScene> & { orderNumber: number; startSec: number; endSec: number }
): TimelineScene {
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
  assert.equal(guide.autopilotTasks.length, 0);
  assert.equal(guide.completedCount, 0);
  console.log('✓ Test 1 (Boş proje) geçti');
}

// 2) Yarı hazır proje + 3 seviyeli uyarılar + 5 sıralı Otopilot görevi
{
  const transcript: TranscriptSegment[] = [
    { startSec: 0, endSec: 10, text: 'Göbeklitepe insanlık tarihini değiştiren kadim bir tapınaktır.' },
    { startSec: 10.35, endSec: 22, text: 'Taş sütunlar on iki bin yıl önce dikildi.' }, // 0.35s -> ignore
    { startSec: 23.0, endSec: 38, text: 'Kazılarda benzersiz hayvan kabartmaları ortaya çıktı.' }, // 1.0s -> optional
    { startSec: 40.5, endSec: 62, text: 'Bu keşif neolitik devrim anlayışını sarstı.' }, // 2.5s -> critical
  ];

  const scenes: TimelineScene[] = [
    // #1: Eksik YZ resim (critical + generate_missing_ai_images)
    makeScene({
      orderNumber: 1,
      startSec: 0,
      endSec: 10,
      mediaType: 'ai_image',
      filename: '01_placeholder.jpg',
      status: 'pending',
      startSegIdx: 0,
    }),
    // #2: Render edilmemiş animasyon + needsAiBackdrop (critical + generate_missing_ai_images + render_missing_animations)
    makeScene({
      orderNumber: 2,
      startSec: 10,
      endSec: 22,
      mediaType: 'motion_graphic',
      filename: '02_anim.mp4',
      status: 'pending',
      motionSpec: {
        template: 'custom_html',
        customHtmlPath: 'media/motion/custom_2.html',
        data: { needsAiBackdrop: true },
      },
      startSegIdx: 1,
    }),
    // #3: Kısa stock_video (<78%, fill_short_video_clips) + 1.0s orta kayma (optional)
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
    // #4: >18.5s statik görsel (critical) + 2.5s ciddi kayma (critical -> fix_timing)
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
    // #7: Eksik doğal video (critical + fetch_missing_stock)
    makeScene({
      orderNumber: 7,
      startSec: 111,
      endSec: 121,
      mediaType: 'stock_video',
      filename: '07_missing_stock.mp4',
      status: 'pending',
    }),
  ];

  const halfSnapshot: WorkflowProjectSnapshot = {
    projectSlug: 'mock_yari_hazir',
    audioFileName: 'anlatim.mp3',
    totalAudioDuration: 121,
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
  assert.ok(audit.critical.some((i) => i.category === 'missing_media' && i.orderNumber === 7));

  assert.ok(audit.optional.some((i) => i.category === 'short_video_clip' && i.orderNumber === 3));
  assert.ok(audit.optional.some((i) => i.category === 'moderate_drift' && i.orderNumber === 3));
  assert.ok(audit.optional.some((i) => i.category === 'long_dynamic' && i.orderNumber === 6));

  assert.ok(audit.ignore.some((i) => i.category === 'minor_drift' && i.orderNumber === 2));
  assert.ok(audit.ignore.some((i) => i.category === 'chapter_boundary'));

  const plan = computeAutopilotPlan(halfSnapshot, audit);
  assert.deepEqual(
    plan.tasks.map((t) => t.id),
    [
      'fix_timing',
      'fetch_missing_stock',
      'fill_short_video_clips',
      'generate_missing_ai_images',
      'render_missing_animations',
    ],
    'Otopilot planı tam 5 görevi doğru sırada üretmeli'
  );
  assert.equal(plan.tasks[0].needsLlm, false, 'fix_timing 0-AI lokal olmalı');
  assert.equal(plan.tasks[1].needsLlm, true, 'fetch_missing_stock LLM gerektirmeli');
  assert.equal(plan.tasks[2].needsLlm, true, 'fill_short_video_clips LLM gerektirmeli');
  assert.equal(plan.tasks[3].needsLlm, false, 'generate_missing_ai_images AIStudioBot (LLM değil)');
  assert.equal(
    plan.tasks[3].count,
    2,
    'generate_missing_ai_images hem eksik ai_image (#1) hem needsAiBackdrop (#2) sahnelerini saymalı'
  );
  assert.equal(plan.tasks[4].needsLlm, false, 'render_missing_animations lokal motor olmalı');
  assert.equal(plan.needsLlm, true);

  const guide = computeWorkflowSteps(halfSnapshot);
  assert.equal(guide.steps[0].status, 'completed', '1. adım (ses+transkript) hazır olmalı');
  assert.equal(
    guide.recommendedStepId,
    'scene_plan',
    'Zamanlama/dev sahne kritik uyarısı nedeniyle 2. adım önerilmeli'
  );
  assert.equal(guide.readyForFinalRender, false);
  assert.equal(audit.stats.customHtmlScenes, 1);
  assert.equal(audit.stats.missingMotionBackdropCount, 1);
  console.log(
    `✓ Test 2 (Yarı hazır proje + 5 otopilot görevi) geçti — 🔴 ${audit.counts.critical} Kritik · 🟡 ${audit.counts.optional} İsteğe Bağlı · 🟢 ${audit.counts.ignore} Önemsiz`
  );
}

// 3) "Gerçekten Hazır" Kuralı: 94/94 medya bağlı AMA 17 kısa stock_video (<%78) varken Final Render'a Hazır DEMEMELİ!
{
  const scenes94: TimelineScene[] = [];
  const transcript94: TranscriptSegment[] = [];
  let t = 0;
  let shortCreated = 0;

  for (let i = 1; i <= 94; i++) {
    const dur = 10;
    const isMotion = i % 5 === 0;
    const isStockVideo = !isMotion && i % 4 === 0; // 19 stock_video scenes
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
      const makeShort = shortCreated < 17;
      if (makeShort) shortCreated += 1;
      const clipDur = makeShort ? 6.0 : 10.5; // 17 short stock videos (< 7.8s)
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

  const shortVideosSnapshot: WorkflowProjectSnapshot = {
    projectSlug: 'mock_gobeklitepe_17_kisa',
    audioFileName: 'belgesel_master.mp3',
    totalAudioDuration: t,
    transcriptSegments: transcript94,
    chapterTitles: [{ id: 'ch_1', startSec: 0, durationSec: 7, title: 'Giriş' }],
    scenes: scenes94,
  };

  const guideBefore = computeWorkflowSteps(shortVideosSnapshot);
  assert.equal(guideBefore.audit.stats.totalScenes, 94);
  assert.equal(guideBefore.audit.stats.readyMediaScenes, 94);
  assert.equal(guideBefore.audit.counts.critical, 0);
  assert.equal(guideBefore.audit.stats.unresolvedShortStockVideoCount, 17);
  assert.equal(guideBefore.autopilotTasks.length, 1, 'Sadece fill_short_video_clips görevi çıkmalı');
  assert.equal(guideBefore.autopilotTasks[0].id, 'fill_short_video_clips');
  assert.equal(guideBefore.autopilotTasks[0].count, 17);
  assert.equal(guideBefore.autopilotTasks[0].needsLlm, true);
  assert.equal(
    guideBefore.readyForFinalRender,
    false,
    '17 kısa video bitmeden Final Render hazır sayılmamalı!'
  );
  assert.equal(guideBefore.recommendedStepId, 'media_curation');
  assert.ok(
    guideBefore.recommendedAutopilotCta?.includes('Otopilotla Eksikleri Tamamla (1 otomatik görev)')
  );
  assert.ok(
    guideBefore.autopilotPlan.summaryHeadline.includes(
      '17 kısa video sahnesine otomatik 2./3. klip eklenecek'
    )
  );
  assert.ok(
    !guideBefore.steps[4].summary.includes('Tamamen Hazır'),
    'Step 5 özeti kısa videolar bitmeden Hazır dememeli'
  );
  console.log(
    `✓ Test 3 (17 kısa video varken Final Render'a hazır saymama kuralı) geçti — öneri: "${guideBefore.autopilotPlan.summaryHeadline}"`
  );

  // 4) Sonsuz döngü koruması + Tam Hazır geçişi:
  //    15 kısa videoya 2. klip eklendi (>= %78), kalan 2 kısa videoda klip bulunamadı ve clipBudgetChecked: true işaretlendi.
  let checkedRemaining = 0;
  const resolvedScenes94 = scenes94.map((sc) => {
    if (sc.mediaType !== 'stock_video') return sc;
    const dur = sc.videoClips?.[0]?.durationSec ?? 10;
    if (dur >= 7.8) return sc;
    if (checkedRemaining < 2) {
      checkedRemaining += 1;
      return { ...sc, clipBudgetChecked: true };
    }
    return {
      ...sc,
      videoClips: [
        { path: sc.filename, durationSec: 6.0 },
        { path: `${sc.filename.replace('.mp4', '_b.mp4')}`, durationSec: 5.5 },
      ],
    };
  });

  const guideAfter = computeWorkflowSteps({
    ...shortVideosSnapshot,
    scenes: resolvedScenes94,
  });
  assert.equal(guideAfter.audit.counts.critical, 0);
  assert.equal(guideAfter.audit.stats.unresolvedShortStockVideoCount, 0);
  assert.equal(
    guideAfter.autopilotTasks.length,
    0,
    '2. klipler + clipBudgetChecked sonrası otopilot görevi 0 olmalı (sonsuz döngü yok)'
  );
  assert.equal(guideAfter.readyForFinalRender, true, 'Artık gerçekten Final Render hazır olmalı');
  assert.equal(guideAfter.recommendedStepId, 'final_render');
  assert.ok(guideAfter.steps[4].summary.includes("✅ Final Render'a Tamamen Hazır!"));
  console.log(
    `✓ Test 4 (2. klip + clipBudgetChecked sonsuz döngü koruması → Tam Hazır) geçti — "${guideAfter.steps[4].summary}"`
  );
}

// 5) Yalnızca lokal işler (fix_timing + render_missing_animations) -> Colab/LLM gerekmemeli (needsLlm: false)
{
  const localTranscript: TranscriptSegment[] = [
    { startSec: 0, endSec: 8, text: 'İlk cümle.' },
    { startSec: 8, endSec: 18, text: 'İkinci cümle.' },
  ];
  const localScenes: TimelineScene[] = [
    makeScene({
      orderNumber: 1,
      startSec: 0,
      endSec: 8,
      mediaType: 'ai_image',
      filename: 'media/images/01.jpg',
      status: 'ready',
      startSegIdx: 0,
    }),
    // 3 saniye boşluk (8 -> 11) + render edilmemiş animasyon
    makeScene({
      orderNumber: 2,
      startSec: 11,
      endSec: 18,
      mediaType: 'motion_graphic',
      filename: '02_anim.mp4',
      motionSpec: { template: 'data_chart' },
      status: 'pending',
      startSegIdx: 1,
    }),
  ];

  const localSnapshot: WorkflowProjectSnapshot = {
    projectSlug: 'mock_local_only',
    audioFileName: 'ses.mp3',
    totalAudioDuration: 18,
    transcriptSegments: localTranscript,
    chapterTitles: [],
    scenes: localScenes,
  };

  const localPlan = computeAutopilotPlan(localSnapshot);
  assert.deepEqual(
    localPlan.tasks.map((t) => t.id),
    ['fix_timing', 'render_missing_animations']
  );
  assert.equal(
    localPlan.needsLlm,
    false,
    'Sadece lokal adımlar varken Colab/LLM kesinlikle istenmemeli'
  );

  // 0-AI lokal zamanlama düzeltme testi
  const fixed = autoFixCriticalTiming(localScenes, localTranscript, 18, 0.0025, 1.0);
  assert.ok(fixed.fixedCount > 0);
  assert.equal(fixed.scenes[0].startSec, 0);
  assert.equal(fixed.scenes[0].endSec, fixed.scenes[1].startSec, 'Boşluk tamamen kapanmalı');
  assert.equal(fixed.scenes[1].startSec, 8, 'Transkript çapasına hizalanmalı');
  const postFixPlan = computeAutopilotPlan({
    ...localSnapshot,
    scenes: fixed.scenes,
  });
  assert.deepEqual(
    postFixPlan.tasks.map((t) => t.id),
    ['render_missing_animations'],
    'fix_timing sonrası yalnızca render_missing_animations kalmalı'
  );
  console.log('✓ Test 5 (Yalnızca lokal görevlerde needsLlm=false + 0-AI fix_timing) geçti');
}

console.log('ALL WORKFLOW GUIDE & AUTOPILOT TESTS PASSED!');
