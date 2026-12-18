import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  getProjectBrandStatus,
  isGenericBrandChannelPlaceholder,
  pickFirstRealBrandChannelName,
  resolveRenderMusicTracksForProject,
  type BrandStoreContext,
} from '../projectBrandStore.ts';
import { readJsonWithRetry, writeJsonFileAtomic } from '../timelineIo.ts';

export type TrailerActNumber = 1 | 2 | 3 | 4;
export type TrailerItemKind = 'clip' | 'title_card' | 'cta_end';

export interface DeepgramWordToken {
  word: string;
  startSec: number;
  endSec: number;
}

export interface TimelineTranscriptSegmentLike {
  id?: string | number;
  start?: number;
  end?: number;
  startSec?: number;
  endSec?: number;
  text?: string;
  words?: Array<{
    word?: string;
    punctuated_word?: string;
    start?: number;
    end?: number;
    startSec?: number;
    endSec?: number;
  }>;
}

export interface TrailerTimelineSceneLike {
  id?: string | number;
  orderNumber?: number;
  title?: string;
  cleanTitle?: string;
  era?: string;
  mediaType?: string;
  filename?: string;
  imagePath?: string;
  videoPath?: string;
  motionVideoPath?: string;
  customHtml?: string;
  motionTemplate?: string;
  motionSpec?: Record<string, unknown>;
  startSec?: number;
  endSec?: number;
  durationSec?: number;
  transcriptSnippet?: string;
  matchedExcerpt?: string;
  visualDescription?: string;
  cameraMotion?: string;
}

export interface TrailerPlanItem {
  id: string;
  act: TrailerActNumber;
  actLabel: string;
  kind: TrailerItemKind;
  durationSec: number;
  /** Scene reference when kind === 'clip' */
  sceneIndex?: number;
  sceneOrderNumber?: number;
  sceneTitle?: string;
  mediaType?: string;
  /** Relative inside projectDir or absolute safe path to visual asset */
  mediaPath?: string;
  customHtmlPath?: string;
  cameraMotion?: string;
  /** Spoken narrator slice from main audioPath (aligned strictly to word boundaries when available) */
  useAudio?: boolean;
  audioStartSec?: number;
  audioEndSec?: number;
  wordAligned?: boolean;
  /** Short hook/narration preview text for UI */
  hookLineTr?: string;
  /** Title card / CTA fields */
  kicker?: string;
  headline?: string;
  subline?: string;
  accentTone?: 'gold' | 'red';
}

export interface TrailerPlan {
  schemaVersion: '1.0';
  generatedAt: string;
  projectSlug: string;
  projectTitle: string;
  modelUsed: string;
  usedLlm: boolean;
  totalDurationSec: number;
  actSummary: Array<{
    act: TrailerActNumber;
    label: string;
    durationSec: number;
    itemCount: number;
  }>;
  audioPath: string | null;
  bgmPath: string | null;
  bgmDuckDb: number;
  channelName: string | null;
  logoPath: string | null;
  ctaTemplateVersion: 'v5.2.6-posfix';
  ctaLabelTr: string;
  items: TrailerPlanItem[];
}

export interface TrailerPlannerLlmInvoker {
  (args: {
    systemInstruction: string;
    prompt: string;
    label: string;
    signal?: AbortSignal;
  }): Promise<{ text: string; modelUsed: string }>;
}

export interface GenerateTrailerPlanParams {
  projectSlug: string;
  projectDir: string;
  projectsRootDir: string;
  brandContext?: BrandStoreContext;
  llmInvoker?: TrailerPlannerLlmInvoker;
  parseJsonObject?: <T = Record<string, unknown>>(raw: string) => T;
  targetDurationSec?: number;
  signal?: AbortSignal;
}

export const TRAILER_PLAN_FILENAME = 'trailer_plan.json';
export const TRAILER_MIN_TOTAL_SEC = 55;
export const TRAILER_MAX_TOTAL_SEC = 65;
export const TRAILER_DEFAULT_TARGET_SEC = 60;
export const TRAILER_CTA_DEFAULT_LINE_TR = 'Tamamı Şimdi Kanalda';

const ACT_LABELS: Record<TrailerActNumber, string> = {
  1: 'Perde 1 · Kanca Sorusu (0–12 sn)',
  2: 'Perde 2 · Görkem & Hızlı Ritim (12–36 sn)',
  3: 'Perde 3 · Kanca Kartları & Doruk (36–51 sn)',
  4: 'Perde 4 · Büyük Sır & Marka CTA (51–60 sn)',
};

const AUDIO_FALLBACK_CANDIDATES = [
  'input.mp3',
  'input.wav',
  'input.m4a',
  'audio.mp3',
  'audio.wav',
  'audio.m4a',
  'narration.mp3',
  'narration.wav',
  'audio/input.mp3',
  'audio/input.wav',
];

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function resolveSafeProjectAssetPath(projectDir: string, rawRelOrAbs: unknown): string | null {
  const raw = String(rawRelOrAbs || '').trim();
  if (!raw || raw.includes('\0')) return null;
  const projRoot = path.resolve(projectDir);
  if (!path.isAbsolute(raw)) {
    if (raw.split(/[/\\]+/).includes('..')) return null;
    const abs = path.resolve(projRoot, raw);
    if (abs === projRoot || abs.startsWith(projRoot + path.sep)) {
      if (fs.existsSync(abs)) return path.relative(projRoot, abs).replace(/\\/g, '/');
    }
    return null;
  }
  const abs = path.resolve(raw);
  if (abs === projRoot || abs.startsWith(projRoot + path.sep)) {
    if (fs.existsSync(abs)) return path.relative(projRoot, abs).replace(/\\/g, '/');
  }
  return null;
}

function findSceneMediaPath(
  projectDir: string,
  sc: TrailerTimelineSceneLike,
  sceneIdx: number
): { mediaPath: string | null; mediaType: string; customHtmlPath: string | null } {
  const rawMediaType = String(sc.mediaType || 'ai_image').trim().toLowerCase();
  const candidates = [
    sc.motionVideoPath,
    sc.videoPath,
    sc.imagePath,
    sc.filename,
  ];
  for (const cand of candidates) {
    const safeRel = resolveSafeProjectAssetPath(projectDir, cand);
    if (safeRel) {
      return { mediaPath: safeRel, mediaType: rawMediaType, customHtmlPath: null };
    }
  }

  // Fallback probe in media/ for scene_<N> assets
  const mediaDir = path.join(projectDir, 'media');
  if (fs.existsSync(mediaDir)) {
    const orderNum =
      typeof sc.orderNumber === 'number' && sc.orderNumber > 0 ? sc.orderNumber : sceneIdx + 1;
    const prefixes = [`scene_${orderNum}`, `scene_${sceneIdx + 1}`];
    const exts = ['.mp4', '.mov', '.webm', '.png', '.jpg', '.jpeg', '.webp'];
    for (const pfx of prefixes) {
      for (const ext of exts) {
        const candidateRel = `media/${pfx}${ext}`;
        const safeRel = resolveSafeProjectAssetPath(projectDir, candidateRel);
        if (safeRel) {
          return { mediaPath: safeRel, mediaType: rawMediaType, customHtmlPath: null };
        }
      }
    }
  }

  // Also check motion custom html cache if any
  if (rawMediaType === 'motion_graphic' && sc.id !== undefined) {
    const motionOut = resolveSafeProjectAssetPath(projectDir, `media/motion_${sc.id}.mp4`);
    if (motionOut) {
      return { mediaPath: motionOut, mediaType: 'motion_graphic', customHtmlPath: null };
    }
  }

  return { mediaPath: null, mediaType: rawMediaType, customHtmlPath: null };
}

export function extractWordsFromTranscript(
  segments: TimelineTranscriptSegmentLike[]
): DeepgramWordToken[] {
  const words: DeepgramWordToken[] = [];
  for (const seg of segments) {
    if (!seg || !Array.isArray(seg.words)) continue;
    for (const w of seg.words) {
      if (!w) continue;
      const startSec = Number(w.startSec ?? w.start);
      const endSec = Number(w.endSec ?? w.end);
      const text = String(w.punctuated_word || w.word || '').trim();
      if (
        text &&
        Number.isFinite(startSec) &&
        Number.isFinite(endSec) &&
        endSec > startSec
      ) {
        words.push({
          word: text,
          startSec: round2(startSec),
          endSec: round2(endSec),
        });
      }
    }
  }
  words.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  return words;
}

/**
 * Snaps `[rawStartSec, rawEndSec]` cleanly onto Deepgram word boundaries so spoken audio
 * never begins or cuts mid-word. Falls back cleanly to `[rawStartSec, rawEndSec]` when
 * no word timestamps overlap the window.
 */
export function alignTrailerAudioSliceToWords(params: {
  rawStartSec: number;
  rawEndSec: number;
  targetDurationSec: number;
  words: DeepgramWordToken[];
  minClipSec?: number;
  maxClipSec?: number;
}): {
  audioStartSec: number;
  audioEndSec: number;
  durationSec: number;
  wordAligned: boolean;
  excerptText: string;
} {
  const minClip = params.minClipSec ?? 2.4;
  const maxClip = params.maxClipSec ?? 7.5;
  const targetDur = clamp(params.targetDurationSec, minClip, maxClip);
  const rawStart = Math.max(0, Number(params.rawStartSec) || 0);
  const rawEnd = Math.max(rawStart + 0.5, Number(params.rawEndSec) || rawStart + targetDur);

  const words = params.words || [];
  const inWindow = words.filter(
    (w) => w.endSec > rawStart + 0.04 && w.startSec < rawEnd - 0.04
  );

  if (inWindow.length >= 2) {
    // Prefer starting near a sentence/clause start if one exists in the first 35% of the window
    let startIdx = 0;
    const earlyScanLimit = Math.min(inWindow.length - 1, Math.max(1, Math.floor(inWindow.length * 0.35)));
    for (let i = 1; i <= earlyScanLimit; i++) {
      const prevWord = inWindow[i - 1].word;
      if (/[.!?…]$/.test(prevWord)) {
        startIdx = i;
        break;
      }
    }

    const startWord = inWindow[startIdx];
    const startT = Math.max(0, round2(startWord.startSec - 0.05));
    const idealEndT = startT + targetDur;

    // Pick last word whose endSec <= idealEndT + 0.35 without dropping below minClip
    let endIdx = startIdx;
    let bestDiff = Infinity;
    for (let i = startIdx; i < inWindow.length; i++) {
      const candEnd = round2(inWindow[i].endSec + 0.08);
      const candDur = candEnd - startT;
      if (candDur < minClip * 0.75) {
        endIdx = i;
        continue;
      }
      if (candDur > maxClip) {
        break;
      }
      const diff = Math.abs(candDur - targetDur);
      if (diff <= bestDiff || candDur < targetDur) {
        bestDiff = diff;
        endIdx = i;
      }
      // Bonus: stop cleanly right at sentence punctuation near target duration
      if (candDur >= minClip && Math.abs(candDur - targetDur) <= 1.2 && /[.!?…]$/.test(inWindow[i].word)) {
        endIdx = i;
        break;
      }
    }

    const chosenEnd = round2(
      clamp(inWindow[endIdx].endSec + 0.08, startT + minClip, Math.min(rawEnd + 0.25, startT + maxClip))
    );
    const chosenDur = round2(clamp(chosenEnd - startT, minClip, maxClip));
    const excerptText = inWindow
      .slice(startIdx, endIdx + 1)
      .map((w) => w.word)
      .join(' ')
      .trim();

    return {
      audioStartSec: startT,
      audioEndSec: round2(startT + chosenDur),
      durationSec: chosenDur,
      wordAligned: true,
      excerptText,
    };
  }

  const fallbackDur = round2(clamp(Math.min(targetDur, rawEnd - rawStart), minClip, maxClip));
  return {
    audioStartSec: round2(rawStart),
    audioEndSec: round2(rawStart + fallbackDur),
    durationSec: fallbackDur,
    wordAligned: false,
    excerptText: '',
  };
}

/**
 * Clamps the combined duration of all trailer items cleanly inside `[minSec, maxSec]`
 * (default 55–65 seconds, aiming near 60s) without shrinking title cards below 1.6s or clips below 2.2s.
 */
export function rebalanceTrailerTotalDuration(
  items: TrailerPlanItem[],
  minSec = TRAILER_MIN_TOTAL_SEC,
  maxSec = TRAILER_MAX_TOTAL_SEC
): TrailerPlanItem[] {
  const cloned = items.map((it) => ({ ...it, durationSec: round2(Math.max(1.5, it.durationSec)) }));
  if (cloned.length === 0) return cloned;

  const getBounds = (it: TrailerPlanItem): { min: number; max: number } => {
    if (it.kind === 'title_card') return { min: 1.8, max: 2.4 };
    if (it.kind === 'cta_end') return { min: 4.0, max: 7.5 };
    return { min: 2.5, max: 8.5 };
  };

  let total = cloned.reduce((s, it) => s + it.durationSec, 0);

  // Shrink clips proportionally if > maxSec
  let guard = 0;
  while (total > maxSec && guard < 20) {
    guard += 1;
    const excess = total - maxSec;
    const shrinkable = cloned.filter((it) => it.durationSec > getBounds(it).min + 0.05);
    if (shrinkable.length === 0) break;
    const perItem = excess / shrinkable.length;
    for (const it of shrinkable) {
      const bounds = getBounds(it);
      const nextDur = round2(Math.max(bounds.min, it.durationSec - perItem));
      if (it.kind === 'clip' && typeof it.audioStartSec === 'number') {
        it.audioEndSec = round2(it.audioStartSec + nextDur);
      }
      it.durationSec = nextDur;
    }
    total = cloned.reduce((s, it) => s + it.durationSec, 0);
  }

  // Expand clips proportionally if < minSec
  guard = 0;
  while (total < minSec && guard < 20) {
    guard += 1;
    const deficit = minSec - total;
    const growable = cloned.filter((it) => it.durationSec < getBounds(it).max - 0.05);
    if (growable.length === 0) break;
    const perItem = deficit / growable.length;
    for (const it of growable) {
      const bounds = getBounds(it);
      const nextDur = round2(Math.min(bounds.max, it.durationSec + perItem));
      if (it.kind === 'clip' && typeof it.audioStartSec === 'number') {
        it.audioEndSec = round2(it.audioStartSec + nextDur);
      }
      it.durationSec = nextDur;
    }
    total = cloned.reduce((s, it) => s + it.durationSec, 0);
  }

  return cloned;
}

export function summarizeTrailerActs(items: TrailerPlanItem[]): TrailerPlan['actSummary'] {
  return ([1, 2, 3, 4] as TrailerActNumber[]).map((act) => {
    const actItems = items.filter((it) => it.act === act);
    return {
      act,
      label: ACT_LABELS[act],
      durationSec: round2(actItems.reduce((s, it) => s + it.durationSec, 0)),
      itemCount: actItems.length,
    };
  });
}

function buildScenePriorityList(
  projectDir: string,
  scenes: TrailerTimelineSceneLike[],
  criticalSceneIndices: Set<number>
): Array<{
  sceneIndex: number;
  scene: TrailerTimelineSceneLike;
  mediaPath: string;
  mediaType: string;
  score: number;
}> {
  const scored: Array<{
    sceneIndex: number;
    scene: TrailerTimelineSceneLike;
    mediaPath: string;
    mediaType: string;
    score: number;
  }> = [];

  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    if (!sc) continue;
    const resolved = findSceneMediaPath(projectDir, sc, i);
    if (!resolved.mediaPath) continue;

    let score = 10;
    if (criticalSceneIndices.has(i)) score -= 50;
    if (resolved.mediaType === 'ai_video') score += 35;
    else if (resolved.mediaType === 'motion_graphic') score += 28;
    else if (resolved.mediaType === 'stock_video') score += 22;
    else if (resolved.mediaType === 'ai_image') score += 16;
    else score += 10;

    // Bonus for empire_map / interactive map / timeline motion graphics
    const templateName = String(sc.motionTemplate || '').toLowerCase();
    if (templateName.includes('empire_map') || templateName.includes('timeline') || templateName.includes('parallax')) {
      score += 8;
    }
    // Bonus for question-hook early scenes
    const snippet = String(sc.transcriptSnippet || sc.matchedExcerpt || '');
    if (snippet.includes('?')) score += 6;
    if (i <= 2) score += 5;

    scored.push({
      sceneIndex: i,
      scene: sc,
      mediaPath: resolved.mediaPath,
      mediaType: resolved.mediaType,
      score,
    });
  }

  return scored.sort((a, b) => b.score - a.score || a.sceneIndex - b.sceneIndex);
}

function deriveShortTitleCardCopy(
  projectTitle: string,
  scenes: TrailerTimelineSceneLike[]
): Array<{ kicker: string; headline: string; subline: string; tone: 'gold' | 'red' }> {
  const eraSet = new Set<string>();
  for (const sc of scenes) {
    const era = String(sc?.era || '').trim();
    if (era && era.length >= 3 && era.length <= 42) eraSet.add(era);
  }
  const primaryEra = Array.from(eraSet)[0] || 'TARİHİN DERİNLİKLERİNDE';
  const cleanTitle = projectTitle.replace(/\s+/g, ' ').trim();
  const shortTopic = cleanTitle.length > 48 ? `${cleanTitle.slice(0, 45).trim()}...` : cleanTitle;

  return [
    {
      kicker: primaryEra.toUpperCase(),
      headline: shortTopic ? shortTopic.toLocaleUpperCase('tr-TR') : 'BÜYÜK GİZEM',
      subline: 'Kayıtların sessiz kaldığı yerde sorular başlar',
      tone: 'gold',
    },
    {
      kicker: 'HER İPUCU BİR SONRAKİNİ ÇÜRÜTTÜ',
      headline: 'GERÇEK HANGİ TAŞIN ALTINDA?',
      subline: 'Tüm kanıtlar tek bir dönüm noktasında birleşiyor',
      tone: 'red',
    },
  ];
}

export function buildDeterministicTrailerFallbackPlan(params: {
  projectSlug: string;
  projectDir: string;
  projectTitle: string;
  scenes: TrailerTimelineSceneLike[];
  words: DeepgramWordToken[];
  criticalSceneIndices: Set<number>;
  audioPath: string | null;
  bgmPath: string | null;
  bgmDuckDb: number;
  channelName: string | null;
  logoPath: string | null;
}): TrailerPlan {
  const ranked = buildScenePriorityList(params.projectDir, params.scenes, params.criticalSceneIndices);
  const usedIndices = new Set<number>();

  const pickNextScene = (preferredPredicate?: (entry: (typeof ranked)[number]) => boolean) => {
    const pool = ranked.filter((r) => !usedIndices.has(r.sceneIndex));
    const match =
      (preferredPredicate ? pool.find(preferredPredicate) : undefined) ||
      pool[0] ||
      ranked[0];
    if (match) usedIndices.add(match.sceneIndex);
    return match;
  };

  const makeClipItem = (
    id: string,
    act: TrailerActNumber,
    entry: (typeof ranked)[number] | undefined,
    targetDur: number,
    useAudio: boolean,
    fallbackHook: string
  ): TrailerPlanItem => {
    if (!entry) {
      return {
        id,
        act,
        actLabel: ACT_LABELS[act],
        kind: 'title_card',
        durationSec: round2(clamp(targetDur, 2.0, 4.0)),
        kicker: 'BELGESEL FRAGMANI',
        headline: params.projectTitle.toLocaleUpperCase('tr-TR').slice(0, 64),
        subline: fallbackHook,
        accentTone: act === 3 ? 'red' : 'gold',
      };
    }
    const sc = entry.scene;
    const rawStart = Number(sc.startSec ?? 0);
    const rawEnd = Number(sc.endSec ?? rawStart + Math.max(targetDur, Number(sc.durationSec ?? 6)));
    const aligned = alignTrailerAudioSliceToWords({
      rawStartSec: rawStart,
      rawEndSec: rawEnd,
      targetDurationSec: targetDur,
      words: params.words,
      minClipSec: 2.5,
      maxClipSec: 7.5,
    });
    const orderNum =
      typeof sc.orderNumber === 'number' && sc.orderNumber > 0
        ? sc.orderNumber
        : entry.sceneIndex + 1;
    return {
      id,
      act,
      actLabel: ACT_LABELS[act],
      kind: 'clip',
      durationSec: aligned.durationSec,
      sceneIndex: entry.sceneIndex,
      sceneOrderNumber: orderNum,
      sceneTitle: String(sc.cleanTitle || sc.title || `Sahne ${orderNum}`).trim(),
      mediaType: entry.mediaType,
      mediaPath: entry.mediaPath,
      ...(sc.cameraMotion ? { cameraMotion: sc.cameraMotion } : {}),
      useAudio: Boolean(params.audioPath) && useAudio,
      ...(params.audioPath && useAudio
        ? {
            audioStartSec: aligned.audioStartSec,
            audioEndSec: aligned.audioEndSec,
            wordAligned: aligned.wordAligned,
          }
        : {}),
      hookLineTr:
        aligned.excerptText ||
        String(sc.transcriptSnippet || sc.matchedExcerpt || sc.cleanTitle || fallbackHook)
          .trim()
          .slice(0, 140),
    };
  };

  const items: TrailerPlanItem[] = [];

  // ACT 1 (0–12s): Hook question + strongest visual/video (~11s total across 2 clips)
  const act1A = pickNextScene(
    (r) =>
      String(r.scene.transcriptSnippet || r.scene.matchedExcerpt || '').includes('?') ||
      r.sceneIndex <= 2
  );
  const act1B = pickNextScene(
    (r) => r.mediaType === 'ai_video' || r.mediaType === 'stock_video' || r.mediaType === 'ai_image'
  );
  items.push(makeClipItem('t_act1_1', 1, act1A, 6.0, true, 'Büyük gizem nasıl başladı?'));
  items.push(makeClipItem('t_act1_2', 1, act1B, 5.0, true, 'İlk izler gerçeği gizliyordu.'));

  // ACT 2 (12–36s): Grandeur & fast rhythm (6 dynamic clips of ~3.5–4.5s, preferring motion/video diversity)
  const act2Targets: Array<{ dur: number; pred: (r: (typeof ranked)[number]) => boolean }> = [
    { dur: 4.2, pred: (r) => r.mediaType === 'motion_graphic' },
    { dur: 4.0, pred: (r) => r.mediaType === 'ai_video' },
    { dur: 3.8, pred: (r) => r.mediaType === 'stock_video' },
    { dur: 4.0, pred: (r) => r.mediaType === 'ai_image' },
    { dur: 4.0, pred: (r) => r.mediaType === 'motion_graphic' || r.mediaType === 'ai_video' },
    { dur: 4.0, pred: (r) => r.mediaType === 'stock_video' || r.mediaType === 'ai_image' },
  ];
  act2Targets.forEach((spec, idx) => {
    const picked = pickNextScene(spec.pred);
    // Alternate audio on Act 2 so rapid montage breathes cinematically without clutter
    items.push(makeClipItem(`t_act2_${idx + 1}`, 2, picked, spec.dur, idx % 2 === 0, ''));
  });

  // ACT 3 (36–51s): 2 flat-2D sharp title cards (2.1s each) + dramatic climax clips (~15s)
  const cards = deriveShortTitleCardCopy(params.projectTitle, params.scenes);
  items.push({
    id: 't_act3_card1',
    act: 3,
    actLabel: ACT_LABELS[3],
    kind: 'title_card',
    durationSec: 2.1,
    kicker: cards[0].kicker,
    headline: cards[0].headline,
    subline: cards[0].subline,
    accentTone: cards[0].tone,
  });
  const climaxA = pickNextScene((r) => r.mediaType === 'ai_video' || r.mediaType === 'ai_image');
  items.push(makeClipItem('t_act3_clip1', 3, climaxA, 5.2, true, 'Asıl gerçek tahmin edilenden çok farklıydı.'));
  items.push({
    id: 't_act3_card2',
    act: 3,
    actLabel: ACT_LABELS[3],
    kind: 'title_card',
    durationSec: 2.1,
    kicker: cards[1].kicker,
    headline: cards[1].headline,
    subline: cards[1].subline,
    accentTone: cards[1].tone,
  });
  const climaxB = pickNextScene((r) => r.mediaType === 'motion_graphic' || r.mediaType === 'ai_video');
  items.push(makeClipItem('t_act3_clip2', 3, climaxB, 5.6, true, 'Ama bir soru hâlâ cevapsız...'));

  // ACT 4 (51–60s): Cliffhanger cut + Brand CTA closing (NEVER hardcode any channel name!)
  const cliffScene = pickNextScene();
  items.push(makeClipItem('t_act4_cliff', 4, cliffScene, 4.2, true, 'Peki bu sırrı kim sakladı?'));
  items.push({
    id: 't_act4_cta',
    act: 4,
    actLabel: ACT_LABELS[4],
    kind: 'cta_end',
    durationSec: 5.5,
    kicker: params.channelName ? params.channelName : 'YENİ BÖLÜM YAYINDA',
    headline: TRAILER_CTA_DEFAULT_LINE_TR,
    subline: params.channelName
      ? `${params.channelName} · Abone Ol & Bildirimleri Aç`
      : 'Abone Ol & Tam Bölümü Kaçırma',
    accentTone: 'gold',
  });

  const balanced = rebalanceTrailerTotalDuration(items, TRAILER_MIN_TOTAL_SEC, TRAILER_MAX_TOTAL_SEC);
  const totalDurationSec = round2(balanced.reduce((s, it) => s + it.durationSec, 0));

  return {
    schemaVersion: '1.0',
    generatedAt: new Date().toISOString(),
    projectSlug: params.projectSlug,
    projectTitle: params.projectTitle,
    modelUsed: 'deterministic-0-llm',
    usedLlm: false,
    totalDurationSec,
    actSummary: summarizeTrailerActs(balanced),
    audioPath: params.audioPath,
    bgmPath: params.bgmPath,
    bgmDuckDb: params.bgmDuckDb,
    channelName: params.channelName,
    logoPath: params.logoPath,
    ctaTemplateVersion: 'v5.2.6-posfix',
    ctaLabelTr: TRAILER_CTA_DEFAULT_LINE_TR,
    items: balanced,
  };
}

function buildTrailerLlmPrompt(params: {
  projectTitle: string;
  scenes: TrailerTimelineSceneLike[];
  criticalSceneIndices: Set<number>;
  channelName: string | null;
}): { systemInstruction: string; prompt: string } {
  const systemInstruction = `Sen Hollywood tarzı belgesel fragman (trailer) kurgu yönetmenisin.
Görevin: Verilen belgesel sahnelerinden spoiler vermeden merakı zirvede kesen, 4 perdeli ~60 saniyelik çarpıcı bir fragman kurgusu planlamak.
KURALLAR:
1) Asla belgeselin final cevabını veya sonunu ele verme; izleyiciyi büyük sorunun eşiğinde bırak.
2) Perde 1 (Kanca Sorusu ~11 sn): En çarpıcı açılış sorusu ve güçlü görsel.
3) Perde 2 (Görkem & Hızlı Ritim ~24 sn): 5-6 adet 3.2-4.8 saniyelik hızlı kesit (ai_video, motion_graphic, stock_video, ai_image karışık).
4) Perde 3 (Tipografik Kanca Kartları & Doruk ~15 sn): Tam olarak 2 adet kısa, vurucu Türkçe ara yazı kartı (1.8-2.4 sn) + dramatik doruk sahneleri.
5) Perde 4 (Bitiş & CTA ~9-10 sn): Cevapsız bırakan son kesit + "Tamamı Şimdi Kanalda" kapanışı.
6) Sadece verilen sahne indekslerini (sceneIndex) kullan. JSON dışında hiçbir açıklama yazma.`;

  const compactScenes = params.scenes
    .slice(0, 120)
    .map((sc, idx) => ({
      sceneIndex: idx,
      mediaType: String(sc.mediaType || 'ai_image'),
      era: String(sc.era || '').slice(0, 32),
      title: String(sc.cleanTitle || sc.title || `Sahne ${idx + 1}`).slice(0, 60),
      startSec: round2(Number(sc.startSec ?? 0)),
      endSec: round2(Number(sc.endSec ?? 0)),
      qaCritical: params.criticalSceneIndices.has(idx),
      excerpt: String(sc.transcriptSnippet || sc.matchedExcerpt || sc.visualDescription || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 150),
    }));

  const prompt = `BELGESEL BAŞLIĞI: ${params.projectTitle}
${params.channelName ? `KANAL ADI: ${params.channelName}` : 'KANAL ADI: (Marka CTA generic kullanılacak)'}

KULLANILABİLİR SAHNELER:
${JSON.stringify(compactScenes, null, 2)}

SADECE aşağıdaki şemada JSON döndür:
{
  "act1Clips": [{ "sceneIndex": 0, "durationSec": 5.5, "useAudio": true, "hookLineTr": "..." }],
  "act2Clips": [{ "sceneIndex": 3, "durationSec": 4.0, "useAudio": false, "hookLineTr": "..." }],
  "act3Cards": [
    { "kicker": "...", "headline": "...", "subline": "...", "tone": "gold" },
    { "kicker": "...", "headline": "...", "subline": "...", "tone": "red" }
  ],
  "act3Clips": [{ "sceneIndex": 8, "durationSec": 5.0, "useAudio": true, "hookLineTr": "..." }],
  "act4CliffClip": { "sceneIndex": 10, "durationSec": 4.2, "useAudio": true, "hookLineTr": "..." },
  "ctaHeadline": "Tamamı Şimdi Kanalda"
}`;

  return { systemInstruction, prompt };
}

function resolveProjectAudioFile(projectDir: string, timeline: Record<string, unknown>): string | null {
  const rawAudio =
    timeline.audioFile ?? timeline.audioPath ?? timeline.audioFileName ?? timeline.audioUrl;
  if (typeof rawAudio === 'string' && rawAudio.trim()) {
    const baseOnly = path.basename(rawAudio.trim());
    const direct = resolveSafeProjectAssetPath(projectDir, rawAudio.trim());
    if (direct) return direct;
    const byBase = resolveSafeProjectAssetPath(projectDir, baseOnly);
    if (byBase) return byBase;
    const inAudioDir = resolveSafeProjectAssetPath(projectDir, `audio/${baseOnly}`);
    if (inAudioDir) return inAudioDir;
    const inMediaAudioDir = resolveSafeProjectAssetPath(projectDir, `media/audio/${baseOnly}`);
    if (inMediaAudioDir) return inMediaAudioDir;
  }
  for (const cand of AUDIO_FALLBACK_CANDIDATES) {
    const resolved = resolveSafeProjectAssetPath(projectDir, cand);
    if (resolved) return resolved;
  }
  return null;
}

export async function generateTrailerPlan(params: GenerateTrailerPlanParams): Promise<TrailerPlan> {
  const projectDir = path.resolve(params.projectDir);
  const timelinePath = path.join(projectDir, 'timeline.json');
  if (!fs.existsSync(timelinePath)) {
    throw new Error(`Proje timeline.json bulunamadı (${params.projectSlug}).`);
  }

  const timeline = await readJsonWithRetry<Record<string, unknown>>(timelinePath);
  const scenes = Array.isArray(timeline.scenes)
    ? (timeline.scenes as TrailerTimelineSceneLike[])
    : [];
  if (scenes.length === 0) {
    throw new Error('Projede fragman oluşturulacak sahne bulunamadı.');
  }

  const projectTitle =
    String(timeline.projectTitle || timeline.title || params.projectSlug).trim() ||
    params.projectSlug;

  // Load QA critical scenes so broken visuals are deprioritized automatically
  const criticalSceneIndices = new Set<number>();
  const qaPath = path.join(projectDir, 'qa_audit_report.json');
  if (fs.existsSync(qaPath)) {
    try {
      const qaDoc = JSON.parse(await fsp.readFile(qaPath, 'utf-8')) as {
        issues?: Array<{ sceneIndex?: number; orderNumber?: number; severity?: string; dismissed?: boolean }>;
      };
      for (const iss of qaDoc.issues || []) {
        if (!iss || iss.dismissed || iss.severity !== 'critical') continue;
        if (typeof iss.sceneIndex === 'number') {
          criticalSceneIndices.add(iss.sceneIndex);
        } else if (typeof iss.orderNumber === 'number') {
          const matchedIdx = scenes.findIndex((s, i) => (s.orderNumber ?? i + 1) === iss.orderNumber);
          if (matchedIdx >= 0) criticalSceneIndices.add(matchedIdx);
        }
      }
    } catch {
      // Non-fatal
    }
  }

  // Extract Deepgram word-level timestamps from timeline.transcriptSegments OR transcript.json
  let transcriptSegs: TimelineTranscriptSegmentLike[] = Array.isArray(timeline.transcriptSegments)
    ? (timeline.transcriptSegments as TimelineTranscriptSegmentLike[])
    : [];
  if (transcriptSegs.length === 0) {
    const transcriptPath = path.join(projectDir, 'transcript.json');
    if (fs.existsSync(transcriptPath)) {
      try {
        const tDoc = JSON.parse(await fsp.readFile(transcriptPath, 'utf-8')) as
          | TimelineTranscriptSegmentLike[]
          | { segments?: TimelineTranscriptSegmentLike[] };
        if (Array.isArray(tDoc)) transcriptSegs = tDoc;
        else if (Array.isArray(tDoc?.segments)) transcriptSegs = tDoc.segments;
      } catch {
        // Non-fatal
      }
    }
  }
  const words = extractWordsFromTranscript(transcriptSegs);

  // Resolve narrator audio + strictly isolated project BGM & brand identity (NO hardcoded channel names!)
  const audioPath = resolveProjectAudioFile(projectDir, timeline);
  let channelName: string | null = null;
  let logoPath: string | null = null;
  let bgmPath: string | null = null;
  let bgmDuckDb = -24;

  const timelineBrandPkg =
    timeline.brandPackaging && typeof timeline.brandPackaging === 'object'
      ? (timeline.brandPackaging as Record<string, unknown>)
      : {};
  channelName =
    pickFirstRealBrandChannelName(
      typeof timelineBrandPkg.channelName === 'string' ? timelineBrandPkg.channelName : undefined
    ) || null;

  if (params.brandContext) {
    try {
      const brandStatus = await getProjectBrandStatus(params.brandContext, params.projectSlug);
      const resolvedChan = pickFirstRealBrandChannelName(brandStatus.channelName, channelName);
      channelName = resolvedChan || null;
      if (typeof brandStatus.defaults?.musicDuckDb === 'number') {
        bgmDuckDb = brandStatus.defaults.musicDuckDb;
      }

      // Resolve actual logo file strictly from project or shared brand-assets (if logo exists)
      const projBrandLogoCandidates = [
        brandStatus.logoFilename ? path.join(projectDir, brandStatus.logoFilename) : '',
        brandStatus.logoFilename ? path.join(projectDir, 'brand', brandStatus.logoFilename) : '',
        brandStatus.logoFilename ? path.join(params.brandContext.brandAssetsDir, brandStatus.logoFilename) : '',
        path.join(params.brandContext.brandAssetsDir, 'channel_logo.png'),
        path.join(params.brandContext.brandAssetsDir, 'channel_logo.webp'),
        path.join(params.brandContext.brandAssetsDir, 'channel_logo.jpg'),
      ].filter(Boolean);
      for (const lp of projBrandLogoCandidates) {
        if (fs.existsSync(lp)) {
          logoPath = path.resolve(lp);
          break;
        }
      }

      // Strictly isolated project music track (uses same leak guard as render_v2.py)
      const rawTracks =
        brandStatus.defaults.musicEnabled && brandStatus.defaults.musicTracks.length > 0
          ? brandStatus.defaults.musicTracks
          : brandStatus.musicTracks.map((t) => t.filename);
      const resolvedTracks = resolveRenderMusicTracksForProject(
        params.brandContext,
        params.projectSlug,
        projectDir,
        rawTracks,
        (raw, projDir, slug) => {
          const norm = raw.replace(/\\/g, '/').toLowerCase();
          const m = norm.match(/(?:^|\/)projects\/([^/]+)\//);
          return { isCrossProject: Boolean(m && m[1] !== slug.toLowerCase()) };
        }
      );
      if (resolvedTracks.length > 0) {
        bgmPath = resolvedTracks[0];
      }
    } catch {
      // Non-fatal
    }
  }

  // Also check project's own media/music/ directly if brandContext wasn't supplied (e.g., isolated tests)
  if (!bgmPath) {
    const localMusicDir = path.join(projectDir, 'media', 'music');
    if (fs.existsSync(localMusicDir)) {
      const files = fs
        .readdirSync(localMusicDir)
        .filter((f) => /\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(f))
        .sort();
      if (files.length > 0) {
        bgmPath = path.join(localMusicDir, files[0]);
      }
    }
  }

  if (channelName && isGenericBrandChannelPlaceholder(channelName)) {
    channelName = null;
  }

  // Build deterministic baseline first so we always have a rock-solid backup and scene assets map
  const baseline = buildDeterministicTrailerFallbackPlan({
    projectSlug: params.projectSlug,
    projectDir,
    projectTitle,
    scenes,
    words,
    criticalSceneIndices,
    audioPath,
    bgmPath,
    bgmDuckDb,
    channelName,
    logoPath,
  });

  let finalPlan = baseline;

  if (params.llmInvoker) {
    try {
      const { systemInstruction, prompt } = buildTrailerLlmPrompt({
        projectTitle,
        scenes,
        criticalSceneIndices,
        channelName,
      });
      const llmRes = await params.llmInvoker({
        systemInstruction,
        prompt,
        label: `trailer-plan:${params.projectSlug}`,
        signal: params.signal,
      });

      const parseObj =
        params.parseJsonObject ||
        (<T = Record<string, unknown>>(raw: string): T => {
          const cleaned = raw
            .replace(/^```json\s*/i, '')
            .replace(/^```\s*/i, '')
            .replace(/```\s*$/i, '')
            .trim();
          const firstBrace = cleaned.indexOf('{');
          const lastBrace = cleaned.lastIndexOf('}');
          const slice =
            firstBrace >= 0 && lastBrace > firstBrace
              ? cleaned.slice(firstBrace, lastBrace + 1)
              : cleaned;
          return JSON.parse(slice) as T;
        });

      const parsed = parseObj<{
        act1Clips?: Array<{ sceneIndex?: number; durationSec?: number; useAudio?: boolean; hookLineTr?: string }>;
        act2Clips?: Array<{ sceneIndex?: number; durationSec?: number; useAudio?: boolean; hookLineTr?: string }>;
        act3Cards?: Array<{ kicker?: string; headline?: string; subline?: string; tone?: string }>;
        act3Clips?: Array<{ sceneIndex?: number; durationSec?: number; useAudio?: boolean; hookLineTr?: string }>;
        act4CliffClip?: { sceneIndex?: number; durationSec?: number; useAudio?: boolean; hookLineTr?: string };
        ctaHeadline?: string;
      }>(llmRes.text || '{}');

      const buildLlmClip = (
        id: string,
        act: TrailerActNumber,
        spec: { sceneIndex?: number; durationSec?: number; useAudio?: boolean; hookLineTr?: string } | undefined,
        defaultDur: number
      ): TrailerPlanItem | null => {
        if (!spec || typeof spec.sceneIndex !== 'number') return null;
        const idx = Math.floor(spec.sceneIndex);
        if (idx < 0 || idx >= scenes.length) return null;
        const sc = scenes[idx];
        const asset = findSceneMediaPath(projectDir, sc, idx);
        if (!asset.mediaPath) return null;
        const rawStart = Number(sc.startSec ?? 0);
        const rawEnd = Number(sc.endSec ?? rawStart + Math.max(defaultDur, Number(sc.durationSec ?? 6)));
        const wantDur = clamp(Number(spec.durationSec ?? defaultDur) || defaultDur, 2.5, 8.0);
        const aligned = alignTrailerAudioSliceToWords({
          rawStartSec: rawStart,
          rawEndSec: rawEnd,
          targetDurationSec: wantDur,
          words,
          minClipSec: 2.5,
          maxClipSec: 8.0,
        });
        const orderNum = typeof sc.orderNumber === 'number' && sc.orderNumber > 0 ? sc.orderNumber : idx + 1;
        const useAudio = Boolean(audioPath) && spec.useAudio !== false;
        return {
          id,
          act,
          actLabel: ACT_LABELS[act],
          kind: 'clip',
          durationSec: aligned.durationSec,
          sceneIndex: idx,
          sceneOrderNumber: orderNum,
          sceneTitle: String(sc.cleanTitle || sc.title || `Sahne ${orderNum}`).trim(),
          mediaType: asset.mediaType,
          mediaPath: asset.mediaPath,
          ...(sc.cameraMotion ? { cameraMotion: sc.cameraMotion } : {}),
          useAudio,
          ...(useAudio
            ? {
                audioStartSec: aligned.audioStartSec,
                audioEndSec: aligned.audioEndSec,
                wordAligned: aligned.wordAligned,
              }
            : {}),
          hookLineTr: String(spec.hookLineTr || aligned.excerptText || sc.cleanTitle || '')
            .trim()
            .slice(0, 140),
        };
      };

      const act1 = (Array.isArray(parsed.act1Clips) ? parsed.act1Clips : [])
        .slice(0, 3)
        .map((c, i) => buildLlmClip(`t_act1_${i + 1}`, 1, c, 5.5))
        .filter((x): x is TrailerPlanItem => x !== null);
      const act2 = (Array.isArray(parsed.act2Clips) ? parsed.act2Clips : [])
        .slice(0, 7)
        .map((c, i) => buildLlmClip(`t_act2_${i + 1}`, 2, c, 4.0))
        .filter((x): x is TrailerPlanItem => x !== null);
      const act3Clips = (Array.isArray(parsed.act3Clips) ? parsed.act3Clips : [])
        .slice(0, 3)
        .map((c, i) => buildLlmClip(`t_act3_clip${i + 1}`, 3, c, 5.2))
        .filter((x): x is TrailerPlanItem => x !== null);
      const act4Cliff = buildLlmClip('t_act4_cliff', 4, parsed.act4CliffClip, 4.2);

      if (act1.length >= 1 && act2.length >= 3 && act3Clips.length >= 1) {
        const defaultCards = deriveShortTitleCardCopy(projectTitle, scenes);
        const rawCards = Array.isArray(parsed.act3Cards) ? parsed.act3Cards : [];
        const card1Src = rawCards[0] || {};
        const card2Src = rawCards[1] || {};
        const card1: TrailerPlanItem = {
          id: 't_act3_card1',
          act: 3,
          actLabel: ACT_LABELS[3],
          kind: 'title_card',
          durationSec: 2.1,
          kicker: String(card1Src.kicker || defaultCards[0].kicker).trim().slice(0, 48),
          headline: String(card1Src.headline || defaultCards[0].headline).trim().slice(0, 72),
          subline: String(card1Src.subline || defaultCards[0].subline).trim().slice(0, 110),
          accentTone: String(card1Src.tone || '').toLowerCase() === 'red' ? 'red' : 'gold',
        };
        const card2: TrailerPlanItem = {
          id: 't_act3_card2',
          act: 3,
          actLabel: ACT_LABELS[3],
          kind: 'title_card',
          durationSec: 2.1,
          kicker: String(card2Src.kicker || defaultCards[1].kicker).trim().slice(0, 48),
          headline: String(card2Src.headline || defaultCards[1].headline).trim().slice(0, 72),
          subline: String(card2Src.subline || defaultCards[1].subline).trim().slice(0, 110),
          accentTone: String(card2Src.tone || '').toLowerCase() === 'gold' ? 'gold' : 'red',
        };

        const ctaLabelTr =
          String(parsed.ctaHeadline || TRAILER_CTA_DEFAULT_LINE_TR).trim().slice(0, 64) ||
          TRAILER_CTA_DEFAULT_LINE_TR;
        const ctaEnd: TrailerPlanItem = {
          id: 't_act4_cta',
          act: 4,
          actLabel: ACT_LABELS[4],
          kind: 'cta_end',
          durationSec: 5.5,
          kicker: channelName ? channelName : 'YENİ BÖLÜM YAYINDA',
          headline: ctaLabelTr,
          subline: channelName
            ? `${channelName} · Abone Ol & Bildirimleri Aç`
            : 'Abone Ol & Tam Bölümü Kaçırma',
          accentTone: 'gold',
        };

        const combined: TrailerPlanItem[] = [
          ...act1,
          ...act2,
          card1,
          act3Clips[0],
          card2,
          ...(act3Clips.slice(1)),
          ...(act4Cliff ? [act4Cliff] : []),
          ctaEnd,
        ];

        const balanced = rebalanceTrailerTotalDuration(
          combined,
          TRAILER_MIN_TOTAL_SEC,
          TRAILER_MAX_TOTAL_SEC
        );
        finalPlan = {
          schemaVersion: '1.0',
          generatedAt: new Date().toISOString(),
          projectSlug: params.projectSlug,
          projectTitle,
          modelUsed: llmRes.modelUsed || 'gemini-4-hydrogen',
          usedLlm: true,
          totalDurationSec: round2(balanced.reduce((s, it) => s + it.durationSec, 0)),
          actSummary: summarizeTrailerActs(balanced),
          audioPath,
          bgmPath,
          bgmDuckDb,
          channelName,
          logoPath,
          ctaTemplateVersion: 'v5.2.6-posfix',
          ctaLabelTr,
          items: balanced,
        };
      }
    } catch {
      // Cleanly stay on deterministic baseline fallback
      finalPlan = baseline;
    }
  }

  const planPath = path.join(projectDir, TRAILER_PLAN_FILENAME);
  await writeJsonFileAtomic(planPath, finalPlan);
  return finalPlan;
}

export async function readProjectTrailerPlan(projectDir: string): Promise<TrailerPlan | null> {
  const planPath = path.join(path.resolve(projectDir), TRAILER_PLAN_FILENAME);
  if (!fs.existsSync(planPath)) return null;
  try {
    return await readJsonWithRetry<TrailerPlan>(planPath);
  } catch {
    return null;
  }
}

export async function saveProjectTrailerPlan(
  projectDir: string,
  plan: TrailerPlan
): Promise<TrailerPlan> {
  const items = Array.isArray(plan.items) ? plan.items : [];
  const normalized: TrailerPlan = {
    ...plan,
    items,
    totalDurationSec: round2(items.reduce((s, it) => s + (Number(it.durationSec) || 0), 0)),
    actSummary: summarizeTrailerActs(items),
  };
  const planPath = path.join(path.resolve(projectDir), TRAILER_PLAN_FILENAME);
  await writeJsonFileAtomic(planPath, normalized);
  return normalized;
}
