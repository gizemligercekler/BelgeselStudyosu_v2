import type {
  RealSfxEvent,
  SceneMotionSpec,
  SfxLibraryCategoryStatus,
  SfxLibraryFileItem,
  TimelineScene,
} from '../types/editor';

export interface SfxMatchableScene {
  id?: string;
  orderNumber?: number;
  startSec: number;
  endSec?: number;
  durationSec: number;
  cleanTitle?: string;
  matchedExcerpt?: string;
  transcriptSnippet?: string;
  narration?: string;
  visualDescription?: string;
  imagePrompt?: string;
  era?: string;
  mediaType?: string;
  template?: string;
  guideEnabled?: boolean;
  customHtml?: string;
  actors?: Array<string | { type?: string; mode?: string; species?: string; soaring?: boolean }>;
  motionSpec?: SceneMotionSpec;
}

export interface MatchRealSfxOptions {
  minSceneDurationSec?: number;
  minCategoryGapScenes?: number;
  minCategoryGapSec?: number;
  maxDensityRatio?: number;
  minScore?: number;
}

export interface RealSfxCategorySummary {
  categoryId: string;
  labelTr: string;
  count: number;
}

const DEFAULT_MIN_SCENE_DURATION_SEC = 3.5;
const DEFAULT_MIN_CATEGORY_GAP_SCENES = 2;
const DEFAULT_MIN_CATEGORY_GAP_SEC = 25.0;
const DEFAULT_MAX_DENSITY_RATIO = 0.45;
const DEFAULT_MIN_SCORE = 4.0;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function normalizeTr(raw: string): string {
  return String(raw || '')
    .toLocaleLowerCase('tr-TR')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesKeyword(normalizedText: string, rawKeyword: string): boolean {
  if (!normalizedText) return false;
  const kw = normalizeTr(rawKeyword);
  if (!kw) return false;
  const escaped = escapeRegExp(kw);
  // Short keywords (<= 3 chars like "su", "at", "ok", "av", "car") require strict word boundaries
  // on both sides to prevent false matches inside unrelated words.
  if (kw.length <= 3) {
    const re = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])`, 'u');
    return re.test(normalizedText);
  }
  // Longer words allow Turkish agglutinative suffixes on the right while requiring left word boundary.
  const re = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}`, 'u');
  return re.test(normalizedText);
}

interface ExtractedSceneSignals {
  narrationText: string;
  visualText: string;
  combinedText: string;
  template: string;
  theme: string;
  guideEnabled: boolean;
  actorTokens: Set<string>;
  soaringBirdHint: boolean;
}

function extractSceneSignals(scene: SfxMatchableScene): ExtractedSceneSignals {
  const ms = scene.motionSpec;
  const msData = (ms?.data && typeof ms.data === 'object' ? ms.data : {}) as Record<
    string,
    unknown
  >;

  const template = normalizeTr(scene.template || ms?.template || '');
  const theme = normalizeTr(String(msData.theme || ''));
  const customHtml = String(scene.customHtml || ms?.inlineHtml || '');

  const narrationParts = [
    scene.narration,
    scene.matchedExcerpt,
    scene.transcriptSnippet,
    scene.cleanTitle,
    typeof msData.title === 'string' ? msData.title : '',
    typeof msData.subtitle === 'string' ? msData.subtitle : '',
  ].filter((s): s is string => typeof s === 'string' && s.trim().length > 0);

  const visualParts = [
    scene.visualDescription,
    scene.imagePrompt,
    scene.era,
    typeof msData.description === 'string' ? msData.description : '',
  ].filter((s): s is string => typeof s === 'string' && s.trim().length > 0);

  const narrationText = normalizeTr(narrationParts.join(' '));
  const visualText = normalizeTr(visualParts.join(' '));
  const combinedText = normalizeTr(`${narrationText} ${visualText}`);

  const actorTokens = new Set<string>();
  let soaringBirdHint = false;

  // 1. Explicit guideEnabled flag (scene top-level or motionSpec.data.guideEnabled)
  let guideEnabled = scene.guideEnabled === true || msData.guideEnabled === true;

  // 2. Parse CinemaActors calls inside custom_html / inlineHtml
  if (customHtml) {
    if (/CinemaActors\.drawGuide\s*\(/i.test(customHtml)) {
      guideEnabled = true;
      actorTokens.add('guide');
      actorTokens.add('drawguide');
      actorTokens.add('walk');
    }
    if (/CinemaActors\.drawBirdFlock\s*\(/i.test(customHtml)) {
      actorTokens.add('birds');
      actorTokens.add('bird_flock');
      if (/soaring\s*:\s*true|vulture|akbaba|hawk|eagle/i.test(customHtml)) {
        actorTokens.add('vulture');
        soaringBirdHint = true;
      }
    }
    if (/CinemaActors\.drawTorchFireAndEmbers\s*\(/i.test(customHtml)) {
      actorTokens.add('fire');
      actorTokens.add('torch');
      actorTokens.add('embers');
      actorTokens.add('torch_fire');
    }
    if (/CinemaActors\.drawWalkingCaravan\s*\(/i.test(customHtml)) {
      actorTokens.add('caravan');
      actorTokens.add('walking_caravan');
      actorTokens.add('horse');
    }
    if (/CinemaActors\.drawRunningAnimals\s*\(/i.test(customHtml)) {
      actorTokens.add('running_animals');
      actorTokens.add('horse');
      actorTokens.add('caravan');
    }
    if (/CinemaActors\.drawSailingShip\s*\(/i.test(customHtml)) {
      actorTokens.add('sailing_ship');
      actorTokens.add('water');
    }
    if (/CinemaActors\.drawMonumentRise\s*\(/i.test(customHtml)) {
      actorTokens.add('monument_rise');
      actorTokens.add('stone');
    }
    if (/CinemaActors\.drawAtmosphereLayer\s*\(/i.test(customHtml)) {
      if (/water_shimmer/i.test(customHtml)) {
        actorTokens.add('water_shimmer');
        actorTokens.add('water');
      } else if (/embers/i.test(customHtml)) {
        actorTokens.add('embers');
        actorTokens.add('fire');
      } else {
        actorTokens.add('atmosphere');
        actorTokens.add('dust');
      }
    }
  }

  // 3. Parse structured actors arrays (scene.actors + motionSpec.data.actors)
  const rawActorLists: unknown[] = [];
  if (Array.isArray(scene.actors)) rawActorLists.push(...scene.actors);
  if (Array.isArray(msData.actors)) rawActorLists.push(...msData.actors);

  for (const item of rawActorLists) {
    if (typeof item === 'string') {
      const tok = normalizeTr(item);
      if (tok) actorTokens.add(tok);
      if (tok === 'guide' || tok === 'walk' || tok === 'human') guideEnabled = true;
      if (tok === 'vulture') soaringBirdHint = true;
      continue;
    }
    if (item && typeof item === 'object') {
      const obj = item as {
        type?: string;
        mode?: string;
        species?: string;
        soaring?: boolean;
      };
      const t = normalizeTr(obj.type || '');
      const m = normalizeTr(obj.mode || '');
      const sp = normalizeTr(obj.species || '');
      if (t) actorTokens.add(t);
      if (m) actorTokens.add(m);
      if (sp) actorTokens.add(sp);
      if (t === 'bird_flock') {
        actorTokens.add('birds');
        if (obj.soaring === true) {
          actorTokens.add('vulture');
          soaringBirdHint = true;
        }
      } else if (t === 'torch_fire') {
        actorTokens.add('fire');
        actorTokens.add('torch');
        actorTokens.add('embers');
      } else if (t === 'walking_caravan') {
        actorTokens.add('caravan');
        actorTokens.add('horse');
      } else if (t === 'running_animals') {
        actorTokens.add('horse');
        actorTokens.add('caravan');
      } else if (t === 'sailing_ship') {
        actorTokens.add('water');
      } else if (t === 'monument_rise') {
        actorTokens.add('stone');
      } else if (t === 'atmosphere') {
        if (m === 'water_shimmer') {
          actorTokens.add('water');
        } else {
          actorTokens.add('dust');
        }
      }
    }
  }

  // 4. Parallax atmosphere field
  const parallaxAtm = normalizeTr(String(msData.atmosphere || ''));
  if (parallaxAtm === 'embers') {
    actorTokens.add('embers');
    actorTokens.add('fire');
  } else if (parallaxAtm === 'dust_rays' || parallaxAtm === 'mist') {
    actorTokens.add(parallaxAtm);
    actorTokens.add('atmosphere');
    actorTokens.add('dust');
  }

  if (guideEnabled) {
    actorTokens.add('guide');
    actorTokens.add('walk');
    actorTokens.add('human');
  }

  if (template) {
    actorTokens.add(template);
  }
  if (theme) {
    actorTokens.add(theme);
  }

  return {
    narrationText,
    visualText,
    combinedText,
    template,
    theme,
    guideEnabled,
    actorTokens,
    soaringBirdHint,
  };
}

interface CategoryScoreResult {
  category: SfxLibraryCategoryStatus;
  score: number;
  reasonTr: string;
}

function scoreCategoryForScene(
  category: SfxLibraryCategoryStatus,
  sig: ExtractedSceneSignals
): CategoryScoreResult {
  let score = 0;
  const reasons: string[] = [];

  // A. Dedicated high-priority director signals
  if (category.id === 'footsteps_stone' && sig.guideEnabled) {
    score += 14.0;
    reasons.push('Rehber/profesör yürüyüşü (guideEnabled)');
  }

  if (category.id === 'vulture_hawk') {
    if (sig.actorTokens.has('vulture') || sig.soaringBirdHint) {
      score += 15.0;
      reasons.push('Akbaba/yırtıcı kuş aktörü');
    } else if (sig.actorTokens.has('bird_flock') || sig.actorTokens.has('birds')) {
      const raptorText =
        matchesKeyword(sig.combinedText, 'akbaba') ||
        matchesKeyword(sig.combinedText, 'şahin') ||
        matchesKeyword(sig.combinedText, 'kartal') ||
        matchesKeyword(sig.combinedText, 'vulture') ||
        matchesKeyword(sig.combinedText, 'hawk') ||
        matchesKeyword(sig.combinedText, 'eagle') ||
        matchesKeyword(sig.combinedText, 'kuzgun');
      score += raptorText ? 15.0 : 11.0;
      reasons.push(raptorText ? 'Akbaba/yırtıcı kuş aktörü + anlatım' : 'Uçan kuş sürüsü aktörü');
    }
  }

  if (category.id === 'birds_ambient') {
    if (sig.theme === 'eden_paradise') {
      score += 10.0;
      reasons.push('Doğa/cennet teması');
    } else if (
      (sig.actorTokens.has('bird_flock') || sig.actorTokens.has('birds')) &&
      !sig.soaringBirdHint
    ) {
      score += 9.0;
      reasons.push('Kuş sürüsü doğa atmosferi');
    }
  }

  if (category.id === 'fire_crackle') {
    if (
      sig.actorTokens.has('torch_fire') ||
      sig.actorTokens.has('fire') ||
      sig.actorTokens.has('torch') ||
      sig.actorTokens.has('embers')
    ) {
      score += 15.0;
      reasons.push('Ateş / meşale / köz aktörü');
    }
  }

  if (category.id === 'horses_caravan') {
    if (
      sig.actorTokens.has('walking_caravan') ||
      sig.actorTokens.has('caravan') ||
      sig.actorTokens.has('running_animals')
    ) {
      score += 14.0;
      reasons.push('Kervan / koşan sürü aktörü');
    }
  }

  if (category.id === 'water_river') {
    if (sig.actorTokens.has('sailing_ship') || sig.actorTokens.has('water_shimmer')) {
      score += 13.0;
      reasons.push('Su / gemi aktörü');
    }
  }

  if (category.id === 'stone_chisel' && sig.actorTokens.has('monument_rise')) {
    score += 13.0;
    reasons.push('Dikilitaş / anıt yükselişi aktörü');
  }

  if (category.id === 'wind_desert') {
    if (sig.theme === 'ancient_desert') {
      score += 9.5;
      reasons.push('Antik çöl / ova teması');
    } else if (
      sig.actorTokens.has('atmosphere') ||
      sig.actorTokens.has('dust_rays') ||
      sig.actorTokens.has('dust')
    ) {
      score += 8.5;
      reasons.push('Atmosfer / toz katmanı');
    }
  }

  if (category.id === 'temple_ambience' && sig.theme === 'sacred_temple') {
    score += 10.0;
    reasons.push('Kutsal tapınak teması');
  }

  if (
    category.id === 'page_turn' &&
    (sig.template === 'highlighter_doc' || sig.template === 'route_map')
  ) {
    score += 9.5;
    reasons.push(
      sig.template === 'route_map' ? 'Harita rota şablonu' : 'Tarihi belge şablonu'
    );
  }

  if (
    category.id === 'whoosh_reveal' &&
    (sig.template === 'annotated_photo' || sig.template === 'split_compare')
  ) {
    score += 8.0;
    reasons.push(
      sig.template === 'split_compare'
        ? 'Önce/sonra karşılaştırma şablonu'
        : 'İşaretli fotoğraf analiz şablonu'
    );
  }

  // B. Generic actorTriggers from catalog (if not already rewarded above)
  if (score === 0 && Array.isArray(category.actorTriggers)) {
    for (const trig of category.actorTriggers) {
      const normTrig = normalizeTr(trig);
      if (normTrig && sig.actorTokens.has(normTrig)) {
        score += 10.0;
        reasons.push(`Aktör tetikleyicisi (${trig})`);
        break;
      }
    }
  }

  // C. Narration & Visual Keyword Matching (Turkish + English)
  const matchedKeywords: string[] = [];
  const allKeywords = [
    ...(Array.isArray(category.keywordsTr) ? category.keywordsTr : []),
    ...(Array.isArray(category.keywordsEn) ? category.keywordsEn : []),
  ];

  let keywordPoints = 0;
  for (const kw of allKeywords) {
    const cleanKw = kw.trim();
    if (!cleanKw) continue;
    const inNarration = matchesKeyword(sig.narrationText, cleanKw);
    const inVisual = matchesKeyword(sig.visualText, cleanKw);
    if (!inNarration && !inVisual) continue;

    const multiWordBonus = cleanKw.includes(' ') ? 1.5 : 0;
    if (inNarration) {
      keywordPoints += 4.5 + multiWordBonus;
    } else if (inVisual) {
      keywordPoints += 3.2 + multiWordBonus;
    }
    if (matchedKeywords.length < 3) {
      matchedKeywords.push(cleanKw);
    }
  }
  // Cap keyword accumulation so a single verbose paragraph doesn't completely drown out explicit actors
  score += Math.min(18.0, keywordPoints);

  if (matchedKeywords.length > 0) {
    reasons.push(`Metin eşleşmesi: "${matchedKeywords.join('", "')}"`);
  }

  return {
    category,
    score: round2(score),
    reasonTr: reasons.length > 0 ? reasons.join(' · ') : category.labelTr,
  };
}

/**
 * Deterministic 0-AI Cinematic Real SFX Matcher.
 *
 * Strictly selects ONLY from categories that contain at least one real audio file on disk.
 * Never invents or synthesizes SFX for empty categories.
 *
 * Enforces documentary taste / noise-protection rules:
 *  - Max 1 SFX per scene; skips short scenes (< 3.5s)
 *  - No back-to-back repeats of the same category (min 2 scenes & 25s cooldown)
 *  - Global density cap <= ~45% of documentary scenes (prioritizing highest-confidence scenes)
 *  - Deterministic round-robin file variety when a category has multiple real files
 */
export function matchRealSfxForScenes(
  scenes: ReadonlyArray<SfxMatchableScene | TimelineScene>,
  categories: ReadonlyArray<SfxLibraryCategoryStatus>,
  options: MatchRealSfxOptions = {}
): RealSfxEvent[] {
  if (!Array.isArray(scenes) || scenes.length === 0) return [];
  if (!Array.isArray(categories) || categories.length === 0) return [];

  const availableCategories = categories.filter(
    (cat) =>
      cat &&
      Array.isArray(cat.files) &&
      cat.files.some(
        (f: SfxLibraryFileItem) => f && typeof f.path === 'string' && f.path.trim().length > 0
      )
  );
  if (availableCategories.length === 0) {
    return [];
  }

  const minSceneDurationSec =
    typeof options.minSceneDurationSec === 'number' && Number.isFinite(options.minSceneDurationSec)
      ? Math.max(0, options.minSceneDurationSec)
      : DEFAULT_MIN_SCENE_DURATION_SEC;
  const minCategoryGapScenes =
    typeof options.minCategoryGapScenes === 'number' && Number.isFinite(options.minCategoryGapScenes)
      ? Math.max(1, Math.floor(options.minCategoryGapScenes))
      : DEFAULT_MIN_CATEGORY_GAP_SCENES;
  const minCategoryGapSec =
    typeof options.minCategoryGapSec === 'number' && Number.isFinite(options.minCategoryGapSec)
      ? Math.max(0, options.minCategoryGapSec)
      : DEFAULT_MIN_CATEGORY_GAP_SEC;
  const maxDensityRatio =
    typeof options.maxDensityRatio === 'number' && Number.isFinite(options.maxDensityRatio)
      ? Math.max(0.05, Math.min(1.0, options.maxDensityRatio))
      : DEFAULT_MAX_DENSITY_RATIO;
  const minScore =
    typeof options.minScore === 'number' && Number.isFinite(options.minScore)
      ? Math.max(0.5, options.minScore)
      : DEFAULT_MIN_SCORE;

  // Global cinematic density cap (~45% of scenes; single-scene test still allows 1)
  const maxEvents =
    scenes.length <= 1
      ? scenes.length
      : Math.max(1, Math.floor(scenes.length * maxDensityRatio));

  interface SceneCandidate {
    sceneIndex: number;
    scene: SfxMatchableScene;
    ranked: CategoryScoreResult[];
    bestScore: number;
  }

  const sceneCandidates: SceneCandidate[] = [];

  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    const dur = Number.isFinite(sc.durationSec) ? sc.durationSec : 0;
    if (dur < minSceneDurationSec) continue;

    const sig = extractSceneSignals(sc);
    const scored = availableCategories
      .map((cat) => scoreCategoryForScene(cat, sig))
      .filter((r) => r.score >= minScore)
      .sort((a, b) => b.score - a.score || a.category.id.localeCompare(b.category.id));

    if (scored.length > 0) {
      sceneCandidates.push({
        sceneIndex: i,
        scene: sc,
        ranked: scored,
        bestScore: scored[0].score,
      });
    }
  }

  if (sceneCandidates.length === 0) return [];

  // Rank scenes by confidence (highest score first, deterministic tie-break by sceneIndex)
  // so the ~45% cap distributes tasteful accents across the entire documentary rather than front-loading.
  sceneCandidates.sort((a, b) => b.bestScore - a.bestScore || a.sceneIndex - b.sceneIndex);

  interface PlacedDraft {
    sceneIndex: number;
    orderNumber?: number;
    scene: SfxMatchableScene;
    category: SfxLibraryCategoryStatus;
    startSec: number;
    score: number;
    reasonTr: string;
  }

  const selected: PlacedDraft[] = [];

  const computeStartSec = (sc: SfxMatchableScene, catId: string): number => {
    const baseStart = Number.isFinite(sc.startSec) ? Math.max(0, sc.startSec) : 0;
    const dur = Math.max(0, sc.durationSec || 0);
    const offset =
      catId === 'whoosh_reveal' || catId === 'page_turn'
        ? Math.min(0.25, dur * 0.05)
        : Math.min(0.6, Math.max(0.25, dur * 0.08));
    return round2(baseStart + offset);
  };

  const violatesCategoryCooldown = (
    catId: string,
    sceneIndex: number,
    startSec: number
  ): boolean => {
    for (const prev of selected) {
      if (prev.category.id !== catId) continue;
      const sceneDist = Math.abs(sceneIndex - prev.sceneIndex);
      const timeDist = Math.abs(startSec - prev.startSec);
      // Never back-to-back (sceneDist <= 1) AND require minCategoryGapScenes AND minCategoryGapSec
      if (sceneDist <= 1 || sceneDist < minCategoryGapScenes || timeDist < minCategoryGapSec) {
        return true;
      }
    }
    return false;
  };

  for (const cand of sceneCandidates) {
    if (selected.length >= maxEvents) break;

    for (const option of cand.ranked) {
      const startSec = computeStartSec(cand.scene, option.category.id);
      if (violatesCategoryCooldown(option.category.id, cand.sceneIndex, startSec)) {
        continue;
      }
      selected.push({
        sceneIndex: cand.sceneIndex,
        orderNumber: cand.scene.orderNumber,
        scene: cand.scene,
        category: option.category,
        startSec,
        score: option.score,
        reasonTr: option.reasonTr,
      });
      break; // Max 1 SFX per scene
    }
  }

  // Sort chronologically for final timeline and deterministic round-robin file variety
  selected.sort((a, b) => a.startSec - b.startSec || a.sceneIndex - b.sceneIndex);

  const fileCursorByCategory = new Map<string, number>();
  const events: RealSfxEvent[] = [];

  for (const item of selected) {
    const validFiles = item.category.files.filter(
      (f) => f && typeof f.path === 'string' && f.path.trim().length > 0
    );
    if (validFiles.length === 0) continue;

    const cursor = fileCursorByCategory.get(item.category.id) ?? 0;
    const chosenFile = validFiles[cursor % validFiles.length];
    fileCursorByCategory.set(item.category.id, cursor + 1);

    const sceneEndSec = Math.max(item.startSec, item.scene.startSec + item.scene.durationSec);
    const availableInScene = Math.max(1.2, sceneEndSec - item.startSec - 0.25);
    const maxCatDur =
      typeof item.category.maxDurationSec === 'number' && item.category.maxDurationSec > 0.5
        ? item.category.maxDurationSec
        : 6.0;
    const fileDur =
      typeof chosenFile.durationSec === 'number' && chosenFile.durationSec > 0.2
        ? chosenFile.durationSec
        : maxCatDur;

    const durationSec = round2(Math.max(1.0, Math.min(maxCatDur, availableInScene, fileDur)));
    const fadeInSec = round2(
      Math.min(
        typeof item.category.fadeInSec === 'number' ? Math.max(0.05, item.category.fadeInSec) : 0.4,
        durationSec * 0.35
      )
    );
    const fadeOutSec = round2(
      Math.min(
        typeof item.category.fadeOutSec === 'number'
          ? Math.max(0.1, item.category.fadeOutSec)
          : 0.8,
        durationSec * 0.45
      )
    );
    const volumeDb =
      typeof item.category.defaultDb === 'number' && Number.isFinite(item.category.defaultDb)
        ? item.category.defaultDb
        : -14;

    events.push({
      sceneIndex: item.sceneIndex,
      ...(typeof item.orderNumber === 'number' ? { orderNumber: item.orderNumber } : {}),
      categoryId: item.category.id,
      categoryLabelTr: item.category.labelTr,
      filePath: chosenFile.path,
      fileName: chosenFile.name,
      startSec: item.startSec,
      durationSec,
      volumeDb,
      fadeInSec,
      fadeOutSec,
      reasonTr: item.reasonTr,
    });
  }

  return events;
}

/**
 * Produces a concise Turkish summary of matched Real SFX events by category,
 * e.g. "14 sahneye gerçek SFX yerleşti: 3 akbaba, 4 ateş, 3 ayak sesi..."
 */
export function summarizeRealSfxEvents(
  events: ReadonlyArray<RealSfxEvent>,
  categories?: ReadonlyArray<Pick<SfxLibraryCategoryStatus, 'id' | 'labelTr'>>
): {
  totalCount: number;
  breakdown: RealSfxCategorySummary[];
  summaryTextTr: string;
} {
  if (!Array.isArray(events) || events.length === 0) {
    return {
      totalCount: 0,
      breakdown: [],
      summaryTextTr: 'Henüz sahnelere yerleşen gerçek SFX yok.',
    };
  }

  const labelById = new Map<string, string>();
  if (Array.isArray(categories)) {
    for (const c of categories) labelById.set(c.id, c.labelTr);
  }

  const counts = new Map<string, { labelTr: string; count: number }>();
  for (const ev of events) {
    const existing = counts.get(ev.categoryId);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(ev.categoryId, {
        labelTr: ev.categoryLabelTr || labelById.get(ev.categoryId) || ev.categoryId,
        count: 1,
      });
    }
  }

  const breakdown: RealSfxCategorySummary[] = Array.from(counts.entries())
    .map(([categoryId, info]) => ({
      categoryId,
      labelTr: info.labelTr,
      count: info.count,
    }))
    .sort((a, b) => b.count - a.count || a.categoryId.localeCompare(b.categoryId));

  const shortParts = breakdown.slice(0, 4).map((b) => `${b.count} ${b.labelTr.split('/')[0].trim().toLocaleLowerCase('tr-TR')}`);
  const moreSuffix = breakdown.length > 4 ? ` +${breakdown.length - 4} kategori` : '';
  const summaryTextTr = `${events.length} sahneye gerçek SFX yerleşti: ${shortParts.join(', ')}${moreSuffix}`;

  return {
    totalCount: events.length,
    breakdown,
    summaryTextTr,
  };
}
