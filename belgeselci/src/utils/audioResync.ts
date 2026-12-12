import {
  ChapterTitleEntry,
  DialogueSubtitleEntry,
  FIXED_DISSOLVE_SEC,
  MIN_SCENE_DURATION_SEC,
  SfxEvent,
  TimelineScene,
  TranscriptSegment,
} from '../types/editor';
import {
  recalculateAllScenes,
  resolveSceneMediaType,
  round2,
} from './timelineMath';

export const DEFAULT_STALE_MOTION_THRESHOLD_SEC = 0.35;
export const DEFAULT_ANCHOR_SCORE_THRESHOLD = 0.42;
export const DEFAULT_REVIEW_SCORE_THRESHOLD = 0.25;

const TURKISH_STOPWORDS: ReadonlySet<string> = new Set([
  've',
  'ile',
  'bir',
  'bu',
  'su',
  'o',
  'da',
  'de',
  'ki',
  'mi',
  'mu',
  'icin',
  'gibi',
  'daha',
  'cok',
  'en',
  'ama',
  'fakat',
  'ancak',
  'ya',
  'veya',
  'hem',
  'ise',
  'olan',
  'olarak',
  'kadar',
  'her',
  'tum',
  'ise',
  'var',
  'yok',
  'ne',
  'nasil',
  'neden',
  'sonra',
  'once',
  'uzerinde',
  'icinde',
  'arasinda',
]);

/**
 * Full Turkish-aware normalization for fuzzy transcript matching.
 * Handles İ/I/ı/i, Ş/ş, Ğ/ğ, Ü/ü, Ö/ö, Ç/ç, circumflexes and punctuation cleanly.
 */
export function normalizeTurkishText(input: string): string {
  if (!input) return '';
  return String(input)
    .replace(/İ/g, 'i')
    .replace(/I/g, 'i')
    .replace(/ı/g, 'i')
    .replace(/Ş/g, 's')
    .replace(/ş/g, 's')
    .replace(/Ğ/g, 'g')
    .replace(/ğ/g, 'g')
    .replace(/Ü/g, 'u')
    .replace(/ü/g, 'u')
    .replace(/Ö/g, 'o')
    .replace(/ö/g, 'o')
    .replace(/Ç/g, 'c')
    .replace(/ç/g, 'c')
    .replace(/[Ââ]/g, 'a')
    .replace(/[Îî]/g, 'i')
    .replace(/[Ûû]/g, 'u')
    .toLowerCase()
    .replace(/['’`´]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenizeTurkish(input: string): string[] {
  const norm = normalizeTurkishText(input);
  if (!norm) return [];
  return norm.split(' ').filter((tok) => tok.length > 0);
}

export interface FlatTranscriptWord {
  norm: string;
  raw: string;
  startSec: number;
  endSec: number;
  segIndex: number;
}

/**
 * Flattens Deepgram TranscriptSegment[] (native words[] when available, otherwise
 * proportional per-word interpolation within each segment) into a monotonic word timeline.
 */
export function flattenTranscriptToWords(
  segments: TranscriptSegment[]
): FlatTranscriptWord[] {
  if (!Array.isArray(segments) || segments.length === 0) return [];
  const result: FlatTranscriptWord[] = [];

  for (let segIdx = 0; segIdx < segments.length; segIdx++) {
    const seg = segments[segIdx];
    const segStart = Number.isFinite(seg.startSec) ? Math.max(0, seg.startSec) : 0;
    const segEnd =
      Number.isFinite(seg.endSec) && seg.endSec > segStart ? seg.endSec : segStart + 0.5;

    if (Array.isArray(seg.words) && seg.words.length > 0) {
      for (const w of seg.words) {
        const rawText = String(w.punctuated_word || w.word || '').trim();
        const tokens = tokenizeTurkish(rawText);
        if (tokens.length === 0) continue;
        const wStart = Number.isFinite(w.start) ? Math.max(0, w.start) : segStart;
        const wEnd =
          Number.isFinite(w.end) && w.end >= wStart ? w.end : Math.max(wStart + 0.05, segEnd);
        const span = Math.max(0.02, wEnd - wStart);
        for (let k = 0; k < tokens.length; k++) {
          const tStart = wStart + (k / tokens.length) * span;
          const tEnd = wStart + ((k + 1) / tokens.length) * span;
          result.push({
            norm: tokens[k],
            raw: rawText,
            startSec: round2(tStart),
            endSec: round2(Math.max(tStart + 0.02, tEnd)),
            segIndex: segIdx,
          });
        }
      }
      continue;
    }

    const tokens = tokenizeTurkish(seg.text || '');
    if (tokens.length === 0) continue;
    const span = Math.max(0.05, segEnd - segStart);
    for (let k = 0; k < tokens.length; k++) {
      const tStart = segStart + (k / tokens.length) * span;
      const tEnd = segStart + ((k + 1) / tokens.length) * span;
      result.push({
        norm: tokens[k],
        raw: tokens[k],
        startSec: round2(tStart),
        endSec: round2(Math.max(tStart + 0.02, tEnd)),
        segIndex: segIdx,
      });
    }
  }

  result.sort((a, b) => a.startSec - b.startSec);
  return result;
}

function boundedLevenshtein(a: string, b: string, maxDist: number): number {
  if (a === b) return 0;
  const al = a.length;
  const bl = b.length;
  if (Math.abs(al - bl) > maxDist) return maxDist + 1;
  if (al === 0) return bl;
  if (bl === 0) return al;

  let prev = new Array<number>(bl + 1);
  let curr = new Array<number>(bl + 1);
  for (let j = 0; j <= bl; j++) prev[j] = j;

  for (let i = 1; i <= al; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= bl; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[bl];
}

/**
 * Similarity in [0, 1] between two normalized Turkish tokens, handling exact matches,
 * agglutinative Turkish stems (e.g. gobeklitepe / gobeklitepenin / gobeklitepedeki),
 * and minor ASR spelling variations.
 */
function tokenSimilarity(a: string, b: string): number {
  if (a === b) return 1.0;
  const minLen = Math.min(a.length, b.length);
  const maxLen = Math.max(a.length, b.length);
  if (minLen <= 2) return 0;

  // Turkish stem prefix match
  if (minLen >= 5) {
    let commonPrefix = 0;
    while (commonPrefix < minLen && a.charCodeAt(commonPrefix) === b.charCodeAt(commonPrefix)) {
      commonPrefix++;
    }
    if (commonPrefix >= 5 && commonPrefix / minLen >= 0.72) {
      return 0.86;
    }
  }

  const maxDist = maxLen >= 8 ? 2 : 1;
  const dist = boundedLevenshtein(a, b, maxDist);
  if (dist <= maxDist) {
    return dist === 1 ? 0.8 : 0.68;
  }
  return 0;
}

function tokenWeight(tok: string): number {
  if (tok.length <= 2) return 0.55;
  if (TURKISH_STOPWORDS.has(tok)) return 0.45;
  if (/^\d+$/.test(tok)) return 1.35;
  return tok.length >= 6 ? 1.25 : 1.0;
}

export interface ResyncTimelineResult {
  mode: 'proportional' | 'transcript_fuzzy';
  scenes: TimelineScene[];
  chapterTitles: ChapterTitleEntry[];
  selectiveSubtitles: DialogueSubtitleEntry[];
  sfxTrack: SfxEvent[];
  newTotalDurationSec: number;
  scaleRatio: number;
  anchorCount: number;
  interpolatedCount: number;
  reviewSceneOrders: number[];
  staleMotionSceneIds: string[];
  staleMotionSceneOrders: number[];
  sceneMatchScores: number[];
  summaryTr: string;
}

export interface RescaleTimelineProportionallyParams {
  scenes: TimelineScene[];
  prevDurationSec: number;
  newDurationSec: number;
  zoomSpeedPerSec: number;
  transitionDurationSec?: number;
  chapterTitles?: ChapterTitleEntry[];
  selectiveSubtitles?: DialogueSubtitleEntry[];
  sfxTrack?: SfxEvent[];
  staleMotionThresholdSec?: number;
}

function detectStaleMotionScenes(
  prevScenes: TimelineScene[],
  nextScenes: TimelineScene[],
  thresholdSec: number
): { ids: string[]; orders: number[] } {
  const ids: string[] = [];
  const orders: number[] = [];
  const len = Math.min(prevScenes.length, nextScenes.length);
  for (let i = 0; i < len; i++) {
    const prev = prevScenes[i];
    const next = nextScenes[i];
    if (resolveSceneMediaType(next) !== 'motion_graphic') continue;
    const prevDur = Number.isFinite(prev.durationSec)
      ? prev.durationSec
      : Math.max(0, prev.endSec - prev.startSec);
    const nextDur = Number.isFinite(next.durationSec)
      ? next.durationSec
      : Math.max(0, next.endSec - next.startSec);
    if (Math.abs(nextDur - prevDur) > thresholdSec) {
      ids.push(next.id);
      orders.push(next.orderNumber);
    }
  }
  return { ids, orders };
}

function resolvePrevTotalDuration(
  scenes: TimelineScene[],
  explicitPrevDuration?: number
): number {
  if (
    typeof explicitPrevDuration === 'number' &&
    Number.isFinite(explicitPrevDuration) &&
    explicitPrevDuration > 0.5
  ) {
    return round2(explicitPrevDuration);
  }
  if (scenes.length > 0) {
    const lastEnd = scenes[scenes.length - 1].endSec;
    if (Number.isFinite(lastEnd) && lastEnd > 0.5) return round2(lastEnd);
    const sumDur = scenes.reduce(
      (acc, sc) => acc + Math.max(0.5, Number(sc.durationSec) || sc.endSec - sc.startSec || 5),
      0
    );
    if (sumDur > 0.5) return round2(sumDur);
  }
  return 0;
}

/**
 * Piecewise continuous mapper from original timeline seconds -> new timeline seconds
 * using each scene's relative intra-scene position ratio.
 */
function createPiecewiseTimeMapper(
  prevScenes: TimelineScene[],
  nextScenes: TimelineScene[],
  prevTotalSec: number,
  nextTotalSec: number
): (oldSec: number) => number {
  const fallbackRatio = prevTotalSec > 0 ? nextTotalSec / prevTotalSec : 1;
  return (oldSec: number): number => {
    const safeOld = Math.max(0, Number.isFinite(oldSec) ? oldSec : 0);
    if (prevScenes.length === 0 || nextScenes.length !== prevScenes.length) {
      return round2(Math.min(nextTotalSec, safeOld * fallbackRatio));
    }
    for (let i = 0; i < prevScenes.length; i++) {
      const ps = prevScenes[i];
      const ns = nextScenes[i];
      const isLast = i === prevScenes.length - 1;
      if (safeOld <= ps.endSec + 1e-4 || isLast) {
        const oldSpan = Math.max(0.01, ps.endSec - ps.startSec);
        const rel = Math.max(0, Math.min(1, (safeOld - ps.startSec) / oldSpan));
        const mapped = ns.startSec + rel * (ns.endSec - ns.startSec);
        return round2(Math.max(0, Math.min(nextTotalSec, mapped)));
      }
    }
    return round2(Math.max(0, Math.min(nextTotalSec, safeOld * fallbackRatio)));
  };
}

function mapChapterTitlesToNewScenes(
  chapterTitles: ChapterTitleEntry[],
  prevScenes: TimelineScene[],
  nextScenes: TimelineScene[],
  mapTime: (oldSec: number) => number,
  nextTotalSec: number
): ChapterTitleEntry[] {
  if (!Array.isArray(chapterTitles) || chapterTitles.length === 0) return [];
  const maxChapterStart = Math.max(0, round2(nextTotalSec - 0.5));

  return chapterTitles
    .map((ch) => {
      const oldStart = Math.max(0, Number(ch.startSec) || 0);
      // If chapter was anchored close to a scene boundary (within 1.5s), snap cleanly to that scene's new startSec
      let bestBoundaryIdx = -1;
      let bestBoundaryDist = Infinity;
      for (let i = 0; i < prevScenes.length; i++) {
        const d = Math.abs(oldStart - prevScenes[i].startSec);
        if (d < bestBoundaryDist) {
          bestBoundaryDist = d;
          bestBoundaryIdx = i;
        }
      }

      let mappedStart: number;
      if (bestBoundaryIdx >= 0 && bestBoundaryDist <= 1.5 && nextScenes[bestBoundaryIdx]) {
        mappedStart = nextScenes[bestBoundaryIdx].startSec;
      } else {
        mappedStart = mapTime(oldStart);
      }

      return {
        ...ch,
        startSec: round2(Math.max(0, Math.min(maxChapterStart, mappedStart))),
      };
    })
    .sort((a, b) => a.startSec - b.startSec);
}

function mapSelectiveSubtitles(
  subtitles: DialogueSubtitleEntry[],
  mapTime: (oldSec: number) => number,
  nextTotalSec: number
): DialogueSubtitleEntry[] {
  if (!Array.isArray(subtitles) || subtitles.length === 0) return [];
  return subtitles
    .map((entry) => {
      const startSec = round2(Math.max(0, Math.min(Math.max(0, nextTotalSec - 0.3), mapTime(entry.startSec))));
      const rawEnd = mapTime(entry.endSec);
      const endSec = round2(Math.min(nextTotalSec, Math.max(startSec + 0.3, rawEnd)));
      return {
        ...entry,
        startSec,
        endSec,
      };
    })
    .sort((a, b) => a.startSec - b.startSec);
}

function mapSfxTrack(
  sfxTrack: SfxEvent[],
  mapTime: (oldSec: number) => number,
  nextTotalSec: number
): SfxEvent[] {
  if (!Array.isArray(sfxTrack) || sfxTrack.length === 0) return [];
  return sfxTrack
    .map((ev) => ({
      ...ev,
      atSec: round2(Math.max(0, Math.min(nextTotalSec, mapTime(ev.atSec)))),
    }))
    .sort((a, b) => a.atSec - b.atSec);
}

/**
 * Mode A (0 Deepgram, 0 LLM — Instant):
 * Proportionally rescales every scene, chapter title, selective subtitle, and SFX event
 * from `prevDurationSec` to `newDurationSec` with 0 gaps, 0 overlaps, and exact lock to `newDurationSec`.
 * Preserves 100% of assigned media assets and reports stale `motion_graphic` scenes (> 0.35s change).
 */
export function rescaleTimelineProportionally(
  params: RescaleTimelineProportionallyParams
): ResyncTimelineResult {
  const {
    scenes = [],
    prevDurationSec,
    newDurationSec,
    zoomSpeedPerSec,
    transitionDurationSec = FIXED_DISSOLVE_SEC,
    chapterTitles = [],
    selectiveSubtitles = [],
    sfxTrack = [],
    staleMotionThresholdSec = DEFAULT_STALE_MOTION_THRESHOLD_SEC,
  } = params;

  const n = scenes.length;
  if (n === 0) {
    return {
      mode: 'proportional',
      scenes: [],
      chapterTitles: [],
      selectiveSubtitles: [],
      sfxTrack: [],
      newTotalDurationSec: round2(Math.max(0, newDurationSec)),
      scaleRatio: 1,
      anchorCount: 0,
      interpolatedCount: 0,
      reviewSceneOrders: [],
      staleMotionSceneIds: [],
      staleMotionSceneOrders: [],
      sceneMatchScores: [],
      summaryTr: 'Ölçeklenecek sahne bulunamadı.',
    };
  }

  const effectivePrevDur = resolvePrevTotalDuration(scenes, prevDurationSec);
  const safeNewDur = round2(Math.max(n * 0.5, Number.isFinite(newDurationSec) ? newDurationSec : effectivePrevDur));
  const ratio = effectivePrevDur > 0 ? safeNewDur / effectivePrevDur : 1;
  const minStep = safeNewDur >= n * MIN_SCENE_DURATION_SEC ? MIN_SCENE_DURATION_SEC : round2(safeNewDur / n);

  const starts: number[] = new Array(n).fill(0);
  starts[0] = 0;

  for (let i = 1; i < n; i++) {
    const rawScaled = round2(Math.max(0, scenes[i].startSec) * ratio);
    const minAllowed = round2(starts[i - 1] + minStep);
    const maxAllowed = round2(safeNewDur - (n - i) * minStep);
    starts[i] = round2(Math.max(minAllowed, Math.min(maxAllowed, rawScaled)));
  }

  const mappedRaw: TimelineScene[] = scenes.map((sc, idx) => {
    const startSec = starts[idx];
    const endSec = idx < n - 1 ? starts[idx + 1] : safeNewDur;
    const durationSec = round2(Math.max(0.5, endSec - startSec));
    return {
      ...sc,
      startSec,
      endSec,
      durationSec,
    };
  });

  const nextScenes = recalculateAllScenes(mappedRaw, zoomSpeedPerSec, transitionDurationSec);
  const mapTime = createPiecewiseTimeMapper(scenes, nextScenes, effectivePrevDur, safeNewDur);

  const nextChapters = mapChapterTitlesToNewScenes(
    chapterTitles,
    scenes,
    nextScenes,
    mapTime,
    safeNewDur
  );
  const nextSubtitles = mapSelectiveSubtitles(selectiveSubtitles, mapTime, safeNewDur);
  const nextSfx = mapSfxTrack(sfxTrack, mapTime, safeNewDur);
  const stale = detectStaleMotionScenes(scenes, nextScenes, staleMotionThresholdSec);

  const pctDiff = Number(((ratio - 1) * 100).toFixed(1));
  const pctLabel = `${pctDiff >= 0 ? '+' : ''}${pctDiff}%`;
  const staleNote =
    stale.ids.length > 0
      ? ` · ${stale.ids.length} HTML animasyonun süresi >${staleMotionThresholdSec} sn değişti.`
      : '';

  return {
    mode: 'proportional',
    scenes: nextScenes,
    chapterTitles: nextChapters,
    selectiveSubtitles: nextSubtitles,
    sfxTrack: nextSfx,
    newTotalDurationSec: safeNewDur,
    scaleRatio: Number(ratio.toFixed(5)),
    anchorCount: n,
    interpolatedCount: 0,
    reviewSceneOrders: [],
    staleMotionSceneIds: stale.ids,
    staleMotionSceneOrders: stale.orders,
    sceneMatchScores: new Array(n).fill(1),
    summaryTr: `${n} sahne orantılı ölçeklendi (${pctLabel} · 0 YZ kotası) — tüm medyalar %100 korundu${staleNote}`,
  };
}

export interface ResyncTimelineToTranscriptParams {
  scenes: TimelineScene[];
  newTranscriptSegments: TranscriptSegment[];
  newDurationSec: number;
  prevDurationSec?: number;
  zoomSpeedPerSec: number;
  transitionDurationSec?: number;
  chapterTitles?: ChapterTitleEntry[];
  selectiveSubtitles?: DialogueSubtitleEntry[];
  sfxTrack?: SfxEvent[];
  anchorScoreThreshold?: number;
  reviewScoreThreshold?: number;
  staleMotionThresholdSec?: number;
}

interface CandidateMatch {
  wordIdx: number;
  startSec: number;
  score: number;
}

function getSceneQueryTokens(scene: TimelineScene): string[] {
  const primary = String(scene.matchedExcerpt || '').trim();
  const secondary = String(scene.transcriptSnippet || '').trim();
  const title = String(scene.cleanTitle || '').trim();
  const primaryTokens = tokenizeTurkish(primary);
  if (primaryTokens.length >= 3) return primaryTokens;
  const secondaryTokens = tokenizeTurkish(secondary);
  if (secondaryTokens.length >= primaryTokens.length && secondaryTokens.length >= 2) {
    return secondaryTokens;
  }
  const combined = tokenizeTurkish(`${primary} ${secondary} ${title}`);
  return combined.length > 0 ? combined : tokenizeTurkish(title);
}

/**
 * Scores a candidate start index `wIdx` in `flatWords` against `queryTokens`.
 * Combines weighted token overlap, ordered bigram continuity, and opening-word snap
 * so the match locks cleanly onto the first spoken word of the scene.
 */
function scoreCandidateWindow(
  flatWords: FlatTranscriptWord[],
  wIdx: number,
  queryTokens: string[]
): number {
  const qLen = Math.min(queryTokens.length, 18);
  if (qLen === 0 || wIdx < 0 || wIdx >= flatWords.length) return 0;

  const candLen = Math.min(
    flatWords.length - wIdx,
    Math.max(qLen + 2, Math.ceil(qLen * 1.25))
  );
  if (candLen <= 0) return 0;

  // 1) Opening-word alignment: check whether flatWords[wIdx] matches one of the first 2 query tokens
  const firstMatch0 = tokenSimilarity(queryTokens[0], flatWords[wIdx].norm);
  const firstMatch1 =
    qLen > 1 ? tokenSimilarity(queryTokens[1], flatWords[wIdx].norm) : 0;
  const leadMatch = Math.max(firstMatch0, firstMatch1 * 0.85);

  // Fast reject when neither the opening word nor second word appears anywhere near the start
  let openingFoundWithin2 = leadMatch;
  if (openingFoundWithin2 < 0.6 && candLen > 1) {
    openingFoundWithin2 = Math.max(
      openingFoundWithin2,
      tokenSimilarity(queryTokens[0], flatWords[wIdx + 1].norm) * 0.75
    );
  }

  // 2) Weighted 1-to-1 greedy token overlap
  let totalWeight = 0;
  let matchedWeight = 0;
  const usedCand = new Uint8Array(candLen);
  const matchedPos: number[] = new Array(qLen).fill(-1);

  for (let qi = 0; qi < qLen; qi++) {
    const qTok = queryTokens[qi];
    const w = tokenWeight(qTok) * (qi < 3 ? 1.2 : 1.0);
    totalWeight += w;

    let bestSim = 0;
    let bestC = -1;
    for (let ci = 0; ci < candLen; ci++) {
      if (usedCand[ci]) continue;
      const sim = tokenSimilarity(qTok, flatWords[wIdx + ci].norm);
      if (sim > bestSim) {
        bestSim = sim;
        bestC = ci;
        if (sim >= 1.0) break;
      }
    }
    if (bestSim >= 0.65 && bestC >= 0) {
      usedCand[bestC] = 1;
      matchedPos[qi] = bestC;
      matchedWeight += w * bestSim;
    }
  }

  const coverage = totalWeight > 0 ? matchedWeight / totalWeight : 0;
  if (coverage < 0.15) return coverage * 0.5;

  // 3) Ordered bigram / sequence continuity score
  let pairCount = 0;
  let orderedHits = 0;
  for (let qi = 0; qi < qLen - 1; qi++) {
    pairCount++;
    const p1 = matchedPos[qi];
    const p2 = matchedPos[qi + 1];
    if (p1 >= 0 && p2 > p1 && p2 - p1 <= 3) {
      orderedHits += p2 - p1 === 1 ? 1.0 : 0.7;
    }
  }
  const orderScore = pairCount > 0 ? orderedHits / pairCount : coverage;

  // 4) Combine coverage (68%) + order (22%) + exact opening-word snap (10%)
  //    And lightly penalize windows whose very first word is unrelated junk so we snap to the true start word!
  let combined = coverage * 0.68 + orderScore * 0.22 + leadMatch * 0.1;
  if (leadMatch < 0.65) {
    combined *= 0.88;
  }

  return Math.max(0, Math.min(1, combined));
}

function findBestCandidateForScene(
  flatWords: FlatTranscriptWord[],
  queryTokens: string[],
  expectedStartSec: number,
  windowRadiusSec: number
): CandidateMatch {
  if (flatWords.length === 0 || queryTokens.length === 0) {
    return { wordIdx: -1, startSec: expectedStartSec, score: 0 };
  }

  const minSec = Math.max(0, expectedStartSec - windowRadiusSec);
  const maxSec = expectedStartSec + windowRadiusSec;

  // Binary search start index for minSec
  let lo = 0;
  let hi = flatWords.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (flatWords[mid].startSec < minSec) lo = mid + 1;
    else hi = mid;
  }
  const startIdx = Math.max(0, lo - 2);

  let bestScore = 0;
  let bestAdjusted = -1;
  let bestWordIdx = -1;
  let bestStartSec = expectedStartSec;

  for (let i = startIdx; i < flatWords.length; i++) {
    const wSec = flatWords[i].startSec;
    if (wSec > maxSec) break;
    const rawScore = scoreCandidateWindow(flatWords, i, queryTokens);
    if (rawScore <= 0) continue;
    // Tiny proximity tie-breaker (max 0.03) so identical repeated phrases pick the closest one
    const distNorm = Math.min(1, Math.abs(wSec - expectedStartSec) / Math.max(1, windowRadiusSec));
    const adjusted = rawScore + (1 - distNorm) * 0.03;
    if (adjusted > bestAdjusted) {
      bestAdjusted = adjusted;
      bestScore = rawScore;
      bestWordIdx = i;
      bestStartSec = wSec;
    }
  }

  return {
    wordIdx: bestWordIdx,
    startSec: round2(bestStartSec),
    score: Number(bestScore.toFixed(4)),
  };
}

/**
 * Mode B (0 LLM Quota — Deepgram Word/Segment Monotonic Fuzzy Anchor Alignment):
 * Aligns existing documentary scenes to a new Deepgram transcript without ever deleting
 * or altering assigned media assets. High-confidence matches (>= 0.42) lock as monotonic
 * anchors via weighted-LIS DP; intervening changed/shortened scenes smoothly interpolate
 * by their original duration ratios.
 */
export function resyncTimelineToTranscript(
  params: ResyncTimelineToTranscriptParams
): ResyncTimelineResult {
  const {
    scenes = [],
    newTranscriptSegments = [],
    newDurationSec,
    prevDurationSec,
    zoomSpeedPerSec,
    transitionDurationSec = FIXED_DISSOLVE_SEC,
    chapterTitles = [],
    selectiveSubtitles = [],
    sfxTrack = [],
    anchorScoreThreshold = DEFAULT_ANCHOR_SCORE_THRESHOLD,
    reviewScoreThreshold = DEFAULT_REVIEW_SCORE_THRESHOLD,
    staleMotionThresholdSec = DEFAULT_STALE_MOTION_THRESHOLD_SEC,
  } = params;

  const n = scenes.length;
  if (n === 0) {
    return {
      mode: 'transcript_fuzzy',
      scenes: [],
      chapterTitles: [],
      selectiveSubtitles: [],
      sfxTrack: [],
      newTotalDurationSec: round2(Math.max(0, newDurationSec)),
      scaleRatio: 1,
      anchorCount: 0,
      interpolatedCount: 0,
      reviewSceneOrders: [],
      staleMotionSceneIds: [],
      staleMotionSceneOrders: [],
      sceneMatchScores: [],
      summaryTr: 'Senkronize edilecek sahne bulunamadı.',
    };
  }

  const effectivePrevDur = resolvePrevTotalDuration(scenes, prevDurationSec);
  const transcriptEnd = newTranscriptSegments.reduce(
    (max, seg) => Math.max(max, Number(seg.endSec) || 0),
    0
  );
  const safeNewDur = round2(
    Math.max(
      n * 0.5,
      Number.isFinite(newDurationSec) && newDurationSec > 0
        ? newDurationSec
        : transcriptEnd || effectivePrevDur
    )
  );
  const ratio = effectivePrevDur > 0 ? safeNewDur / effectivePrevDur : 1;
  const minStep = safeNewDur >= n * MIN_SCENE_DURATION_SEC ? MIN_SCENE_DURATION_SEC : round2(safeNewDur / n);

  const flatWords = flattenTranscriptToWords(newTranscriptSegments);
  if (flatWords.length === 0) {
    // Graceful fallback to proportional rescale if transcript has no words
    const prop = rescaleTimelineProportionally({
      scenes,
      prevDurationSec: effectivePrevDur,
      newDurationSec: safeNewDur,
      zoomSpeedPerSec,
      transitionDurationSec,
      chapterTitles,
      selectiveSubtitles,
      sfxTrack,
      staleMotionThresholdSec,
    });
    return {
      ...prop,
      mode: 'transcript_fuzzy',
      anchorCount: 0,
      interpolatedCount: n,
      reviewSceneOrders: scenes.map((s) => s.orderNumber),
      sceneMatchScores: new Array(n).fill(0),
      summaryTr: `Transkriptte kelime bulunamadı; ${n} sahne orantılı olarak dağıtıldı.`,
    };
  }

  // Generous search radius so speed changes + local insertions/deletions are easily captured
  const windowRadiusSec = Math.max(25, Math.min(90, safeNewDur * 0.2));

  // Step 1: Independently score best fuzzy match for each scene around its expected time
  const candidates: CandidateMatch[] = scenes.map((sc, idx) => {
    const queryTokens = getSceneQueryTokens(sc);
    const expectedStartSec = idx === 0 ? 0 : round2(Math.max(0, sc.startSec) * ratio);
    const match = findBestCandidateForScene(
      flatWords,
      queryTokens,
      expectedStartSec,
      idx === 0 ? Math.min(15, windowRadiusSec) : windowRadiusSec
    );
    return match;
  });

  // Step 2: Weighted-LIS monotonic anchor selection for scenes 1..n-1
  // Scene 0 is always pinned to 0.00; its match score still determines whether it counts as an anchor.
  const eligibleIndices: number[] = [];
  for (let i = 1; i < n; i++) {
    const c = candidates[i];
    const minPossibleSec = round2(i * minStep);
    const maxPossibleSec = round2(safeNewDur - (n - i) * minStep);
    if (
      c.score >= anchorScoreThreshold &&
      c.startSec >= minPossibleSec - 0.05 &&
      c.startSec <= maxPossibleSec + 0.05
    ) {
      eligibleIndices.push(i);
    }
  }

  const m = eligibleIndices.length;
  const dpWeight = new Array<number>(m).fill(0);
  const dpPrev = new Array<number>(m).fill(-1);

  for (let a = 0; a < m; a++) {
    const idxA = eligibleIndices[a];
    const candA = candidates[idxA];
    const clampedSecA = round2(
      Math.max(idxA * minStep, Math.min(safeNewDur - (n - idxA) * minStep, candA.startSec))
    );
    dpWeight[a] = candA.score;

    for (let b = 0; b < a; b++) {
      const idxB = eligibleIndices[b];
      const candB = candidates[idxB];
      const clampedSecB = round2(
        Math.max(idxB * minStep, Math.min(safeNewDur - (n - idxB) * minStep, candB.startSec))
      );
      const requiredGap = (idxA - idxB) * minStep;
      if (
        candA.wordIdx > candB.wordIdx &&
        clampedSecA >= clampedSecB + requiredGap - 0.02
      ) {
        const nextW = dpWeight[b] + candA.score;
        if (nextW > dpWeight[a]) {
          dpWeight[a] = nextW;
          dpPrev[a] = b;
        }
      }
    }
  }

  const lockedAnchorSet = new Set<number>();
  if (m > 0) {
    let bestEnd = 0;
    for (let a = 1; a < m; a++) {
      if (dpWeight[a] > dpWeight[bestEnd]) bestEnd = a;
    }
    let cur = bestEnd;
    while (cur !== -1) {
      lockedAnchorSet.add(eligibleIndices[cur]);
      cur = dpPrev[cur];
    }
  }

  // Scene 0 counts as an anchor if its opening words matched the transcript
  const scene0Anchored = candidates[0].score >= anchorScoreThreshold;

  // Step 3: Build pinned anchor points (always include 0 at t=0 and virtual end n at t=safeNewDur)
  const starts: number[] = new Array(n).fill(0);
  starts[0] = 0;

  const anchorPoints: Array<{ idx: number; sec: number }> = [{ idx: 0, sec: 0 }];
  for (let i = 1; i < n; i++) {
    if (lockedAnchorSet.has(i)) {
      const minPossibleSec = round2(i * minStep);
      const maxPossibleSec = round2(safeNewDur - (n - i) * minStep);
      const sec = round2(Math.max(minPossibleSec, Math.min(maxPossibleSec, candidates[i].startSec)));
      anchorPoints.push({ idx: i, sec });
    }
  }
  anchorPoints.push({ idx: n, sec: safeNewDur });

  // Step 4: Smoothly interpolate every non-anchor span by original scene duration ratios
  for (let p = 0; p < anchorPoints.length - 1; p++) {
    const startPt = anchorPoints[p];
    const endPt = anchorPoints[p + 1];
    starts[startPt.idx] = startPt.sec;

    const spanCount = endPt.idx - startPt.idx;
    if (spanCount <= 1) continue;

    const origDurs: number[] = [];
    let origTotal = 0;
    for (let k = startPt.idx; k < endPt.idx; k++) {
      const d = Math.max(0.5, Number(scenes[k].durationSec) || scenes[k].endSec - scenes[k].startSec || 5);
      origDurs.push(d);
      origTotal += d;
    }

    const availSpan = Math.max(spanCount * minStep, endPt.sec - startPt.sec);
    let cumOld = 0;
    for (let offset = 1; offset < spanCount; offset++) {
      cumOld += origDurs[offset - 1];
      const sceneIdx = startPt.idx + offset;
      const interpSec = round2(startPt.sec + (cumOld / Math.max(0.01, origTotal)) * availSpan);
      const minAllowed = round2(starts[sceneIdx - 1] + minStep);
      const maxAllowed = round2(endPt.sec - (endPt.idx - sceneIdx) * minStep);
      starts[sceneIdx] = round2(Math.max(minAllowed, Math.min(maxAllowed, interpSec)));
    }
  }

  // Step 5: Construct continuous, zero-gap, zero-overlap scenes preserving 100% of media fields
  const mappedRaw: TimelineScene[] = scenes.map((sc, idx) => {
    const startSec = idx === 0 ? 0 : starts[idx];
    const endSec = idx < n - 1 ? starts[idx + 1] : safeNewDur;
    const durationSec = round2(Math.max(0.5, endSec - startSec));
    return {
      ...sc,
      startSec,
      endSec,
      durationSec,
    };
  });

  const nextScenes = recalculateAllScenes(mappedRaw, zoomSpeedPerSec, transitionDurationSec);
  const mapTime = createPiecewiseTimeMapper(scenes, nextScenes, effectivePrevDur, safeNewDur);

  const nextChapters = mapChapterTitlesToNewScenes(
    chapterTitles,
    scenes,
    nextScenes,
    mapTime,
    safeNewDur
  );
  const nextSubtitles = mapSelectiveSubtitles(selectiveSubtitles, mapTime, safeNewDur);
  const nextSfx = mapSfxTrack(sfxTrack, mapTime, safeNewDur);
  const stale = detectStaleMotionScenes(scenes, nextScenes, staleMotionThresholdSec);

  const anchorCount = lockedAnchorSet.size + (scene0Anchored ? 1 : 0);
  const interpolatedCount = Math.max(0, n - anchorCount);
  const reviewSceneOrders: number[] = [];
  const sceneMatchScores = candidates.map((c) => c.score);

  for (let i = 0; i < n; i++) {
    const isAnchored = i === 0 ? scene0Anchored : lockedAnchorSet.has(i);
    if (!isAnchored && candidates[i].score < reviewScoreThreshold) {
      reviewSceneOrders.push(scenes[i].orderNumber);
    }
  }

  const reviewNote =
    reviewSceneOrders.length > 0
      ? ` · Gözden geçirilecek sahneler: #${reviewSceneOrders.join(', #')}`
      : '';
  const staleNote =
    stale.ids.length > 0
      ? ` · ${stale.ids.length} HTML animasyon yenilenmeli`
      : '';

  return {
    mode: 'transcript_fuzzy',
    scenes: nextScenes,
    chapterTitles: nextChapters,
    selectiveSubtitles: nextSubtitles,
    sfxTrack: nextSfx,
    newTotalDurationSec: safeNewDur,
    scaleRatio: Number(ratio.toFixed(5)),
    anchorCount,
    interpolatedCount,
    reviewSceneOrders,
    staleMotionSceneIds: stale.ids,
    staleMotionSceneOrders: stale.orders,
    sceneMatchScores,
    summaryTr: `Akıllı senkron tamamlandı (0 YZ kotası): ${anchorCount}/${n} çapa kilitlendi, ${interpolatedCount} sahne pürüzsüz enterpole edildi — tüm medyalar %100 korundu${reviewNote}${staleNote}.`,
  };
}
