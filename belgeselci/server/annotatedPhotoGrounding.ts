import { Type } from '@google/genai';
import {
  isBrokenSentenceFragment,
  isGenericSceneTitle,
  sanitizeMotionSubtitle,
  sanitizeMotionTitle,
} from './motionTextSanitizer.ts';

export const CALLOUT_X_MIN = 12;
export const CALLOUT_X_MAX = 88;
export const CALLOUT_Y_MIN = 15;
export const CALLOUT_Y_MAX = 82;
export const CALLOUT_MIN_SEPARATION_PCT = 14;

export interface GroundedCallout {
  x: number;
  y: number;
  label: string;
  detail?: string;
}

export interface GroundingLlmInvoker {
  (params: {
    contents: unknown;
    systemInstruction: string;
    responseSchema?: unknown;
    label: string;
    expectJsonArray?: boolean;
  }): Promise<{ text: string; modelUsed: string }>;
}

export interface VisionGroundingResult {
  callouts: GroundedCallout[];
  guideEnabled: boolean;
  visionGrounded: boolean;
  modelUsed: string;
  reason?: string;
}

const TR_DANGLING_LABEL_END_WORDS = new Set<string>([
  've', 'veya', 'ya', 'ya da', 'ama', 'fakat', 'ancak', 'lakin', 'ile',
  'için', 'icin', 'gibi', 'kadar', 'göre', 'gore', 'karşı', 'karsi',
  'üzere', 'uzere', 'ki', 'da', 'de', 'hem', 'ne', 'çünkü', 'cunku',
  'eğer', 'eger', 'olan', 'olarak', 'bu', 'şu', 'su', 'o', 'bir',
  'her', 'tüm', 'tum', 'bütün', 'butun', 'daha', 'çok', 'cok', 'en',
  'bile', 'artık', 'artik', 'hatta', 'sadece', 'yalnızca', 'ise', 'diye',
]);

const TR_CONVERB_END_RE = /^[a-zçğıöşü]{3,}(?:[ıiuü]p|[ae]r[ae]k)$/i;

const EXPLANATORY_KEYWORDS_RE =
  /\b(dikilitaş|kabartma|öğütme|taşı|taş|sütun|mimari|yapı|harita|alet|bulgu|kazı|eser|yazıt|sembol|figür|duvar|avlu|plan|şema|katman|analiz|ölçü|teknik|oyma|heykel|mezar\s+steli|fresk|mozaik|tapınak|kule|köprü|gemi|silah|seramik|çömlek|metal|bakır|tunç|demir|obsidyen|çakmaktaşı|arkeolog|arkeolojik|bilim|keşif|inceleme|detay)\w*/i;

const DRAMATIC_EMOTIONAL_KEYWORDS_RE =
  /\b(katliam|facia|trajedi|gözyaşı|yas\b|keder|dehşet|korku|karanlık\s+gece|ölüm\s+sessizliği|ağlay|acı\s+dolu|kanlı\s+savaş|yıkım|çığlık|üzüntü|dramatik|umutsuzluk|veba|açlık\s+ve\s+ölüm)\w*/i;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function cleanVisionJsonText(rawText: string): string {
  let text = String(rawText || '');
  text = text.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '');
  if (/<think\b[^>]*>/i.test(text) && !/<\/think>/i.test(text)) {
    const fencedAfterThink = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fencedAfterThink?.[1]) {
      text = fencedAfterThink[1];
    }
  }
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    text = fenced[1];
  }
  text = text.trim();
  const firstObj = text.indexOf('{');
  const lastObj = text.lastIndexOf('}');
  if (firstObj !== -1 && lastObj > firstObj) {
    return text.slice(firstObj, lastObj + 1).trim();
  }
  const firstArr = text.indexOf('[');
  const lastArr = text.lastIndexOf(']');
  if (firstArr !== -1 && lastArr > firstArr) {
    return text.slice(firstArr, lastArr + 1).trim();
  }
  return text || '{}';
}

export function clampCalloutCoords(
  rawX: unknown,
  rawY: unknown,
  fallbackX = 50,
  fallbackY = 48
): { x: number; y: number } {
  const parsePct = (val: unknown, fb: number): number => {
    const s = typeof val === 'string' ? val.replace(/%/g, '').trim() : val;
    const n = Number(s);
    if (!Number.isFinite(n)) return fb;
    // Handle normalized 0..1 coordinates gracefully (e.g. 0.34 -> 34)
    if (n > 0 && n <= 1) return n * 100;
    return n;
  };
  const x = Math.round(clamp(parsePct(rawX, fallbackX), CALLOUT_X_MIN, CALLOUT_X_MAX));
  const y = Math.round(clamp(parsePct(rawY, fallbackY), CALLOUT_Y_MIN, CALLOUT_Y_MAX));
  return { x, y };
}

export function sanitizeCalloutLabel(raw: unknown): string {
  let text = String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/^\s*(?:[-•*]|\d+[.)])\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return '';
  if (/^(?:\.\.\.|…|[,;:\-–—])/.test(text)) return '';
  if (/(?:\.\.\.|…|[,;:\-–—(\[])$/.test(text)) return '';

  // Reject lowercase-leading sentence continuation fragments (e.g., "ve taş duvarlar")
  const firstAlpha = text.match(/[A-Za-zÇĞİÖŞÜçğıöşü]/);
  if (
    firstAlpha &&
    firstAlpha[0] === firstAlpha[0].toLocaleLowerCase('tr-TR') &&
    firstAlpha[0] !== firstAlpha[0].toLocaleUpperCase('tr-TR')
  ) {
    return '';
  }

  text = text.replace(/[.!?,;:\-–—]+$/g, '').trim();
  if (!text || isGenericSceneTitle(text)) return '';

  // Enforce concise 2-5 word documentary label (trim cleanly if longer)
  const words = text.split(/\s+/).filter(Boolean);
  const trimmedWords = words.slice(0, 5);
  while (trimmedWords.length > 0) {
    const lastClean = trimmedWords[trimmedWords.length - 1]
      .replace(/^["“”'’(\[]+|["“”'’)\].!?,;:]+$/g, '')
      .toLocaleLowerCase('tr-TR');
    if (TR_DANGLING_LABEL_END_WORDS.has(lastClean) || TR_CONVERB_END_RE.test(lastClean)) {
      trimmedWords.pop();
    } else {
      break;
    }
  }

  if (trimmedWords.length === 0) return '';
  const joined = sanitizeMotionTitle(trimmedWords.join(' '), 48);
  if (!joined || joined.length < 3) return '';
  if (isGenericSceneTitle(joined)) return '';

  // Also reject pure broken fragment phrasing if a single dangling verb slipped through
  if (trimmedWords.length === 1 && isBrokenSentenceFragment(joined) && joined.length < 5) {
    return '';
  }
  return joined;
}

export function sanitizeCalloutDetail(raw: unknown): string {
  return sanitizeMotionSubtitle(raw, 120);
}

export function inferGuideEnabledFromNarration(text: string): boolean {
  const clean = String(text || '').trim();
  if (!clean) return true;
  if (DRAMATIC_EMOTIONAL_KEYWORDS_RE.test(clean) && !EXPLANATORY_KEYWORDS_RE.test(clean)) {
    return false;
  }
  return EXPLANATORY_KEYWORDS_RE.test(clean);
}

export function separateOverlappingCallouts<T extends { x: number; y: number }>(
  items: T[],
  minDistPct = CALLOUT_MIN_SEPARATION_PCT
): T[] {
  const out = items.map((item) => ({
    ...item,
    x: clamp(Number(item.x) || 50, CALLOUT_X_MIN, CALLOUT_X_MAX),
    y: clamp(Number(item.y) || 48, CALLOUT_Y_MIN, CALLOUT_Y_MAX),
  }));

  if (out.length <= 1) {
    return out.map((item) => ({ ...item, x: Math.round(item.x), y: Math.round(item.y) }));
  }

  const targetDist = Math.max(1, minDistPct) + 0.5;
  for (let iter = 0; iter < 24; iter++) {
    let anyClose = false;
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i];
        const b = out[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.hypot(dx, dy);
        if (dist >= minDistPct) continue;
        anyClose = true;

        if (dist < 0.001) {
          const angle = 0.35 + i * 1.15 + j * 0.85;
          dx = Math.cos(angle);
          dy = Math.sin(angle);
          dist = 1;
        }

        const ux = dx / dist;
        const uy = dy / dist;
        const push = (targetDist - dist) * 0.55;

        const nextAx = clamp(a.x - ux * push, CALLOUT_X_MIN, CALLOUT_X_MAX);
        const nextAy = clamp(a.y - uy * push, CALLOUT_Y_MIN, CALLOUT_Y_MAX);
        const nextBx = clamp(b.x + ux * push, CALLOUT_X_MIN, CALLOUT_X_MAX);
        const nextBy = clamp(b.y + uy * push, CALLOUT_Y_MIN, CALLOUT_Y_MAX);

        a.x = nextAx;
        a.y = nextAy;
        b.x = nextBx;
        b.y = nextBy;

        // If clamping pinned both points against a border, push the movable one inward/away
        const afterDist = Math.hypot(b.x - a.x, b.y - a.y);
        if (afterDist < minDistPct) {
          const rem = targetDist - afterDist;
          const altDirX = b.x > 50 ? -1 : 1;
          const altDirY = b.y > 48 ? -1 : 1;
          b.x = clamp(b.x + altDirX * rem * 0.85, CALLOUT_X_MIN, CALLOUT_X_MAX);
          b.y = clamp(b.y + altDirY * rem * 0.55, CALLOUT_Y_MIN, CALLOUT_Y_MAX);
        }
      }
    }
    if (!anyClose) break;
  }

  return out.map((item) => ({
    ...item,
    x: Math.round(clamp(item.x, CALLOUT_X_MIN, CALLOUT_X_MAX)),
    y: Math.round(clamp(item.y, CALLOUT_Y_MIN, CALLOUT_Y_MAX)),
  }));
}

export function parseAndSanitizeGroundedCallouts(
  rawTextOrObj: unknown,
  options?: { narration?: string; maxCallouts?: number }
): { callouts: GroundedCallout[]; guideEnabled: boolean; reason?: string } {
  const maxCallouts = Math.max(1, Math.min(3, options?.maxCallouts ?? 3));
  let parsed: unknown = rawTextOrObj;

  if (typeof rawTextOrObj === 'string') {
    const cleaned = cleanVisionJsonText(rawTextOrObj);
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      return {
        callouts: [],
        guideEnabled: inferGuideEnabledFromNarration(options?.narration || ''),
        reason: 'Vision JSON çıktısı ayrıştırılamadı.',
      };
    }
  }

  const obj = (
    Array.isArray(parsed)
      ? { callouts: parsed }
      : parsed && typeof parsed === 'object'
        ? (parsed as Record<string, unknown>)
        : {}
  ) as Record<string, unknown>;

  const rawList = Array.isArray(obj.callouts) ? obj.callouts : [];
  const seenLabels = new Set<string>();
  const collected: GroundedCallout[] = [];

  for (let i = 0; i < rawList.length; i++) {
    const row = rawList[i] as Record<string, unknown> | null;
    if (!row || typeof row !== 'object') continue;
    const label = sanitizeCalloutLabel(row.label ?? row.title ?? '');
    if (!label) continue;
    const normKey = label.toLocaleLowerCase('tr-TR');
    if (seenLabels.has(normKey)) continue;
    seenLabels.add(normKey);

    const coords = clampCalloutCoords(row.x, row.y, 28 + i * 24, 44 + (i % 2) * 16);
    const detail = sanitizeCalloutDetail(row.detail ?? row.text ?? '');
    collected.push({
      x: coords.x,
      y: coords.y,
      label,
      ...(detail ? { detail } : {}),
    });

    if (collected.length >= maxCallouts) break;
  }

  const separated = separateOverlappingCallouts(collected, CALLOUT_MIN_SEPARATION_PCT);

  let guideEnabled: boolean;
  if (typeof obj.guideEnabled === 'boolean') {
    guideEnabled = obj.guideEnabled;
  } else if (typeof obj.guideEnabled === 'string') {
    const s = obj.guideEnabled.trim().toLowerCase();
    if (s === 'true' || s === 'yes' || s === '1' || s === 'evet') guideEnabled = true;
    else if (s === 'false' || s === 'no' || s === '0' || s === 'hayır' || s === 'hayir') guideEnabled = false;
    else guideEnabled = inferGuideEnabledFromNarration(options?.narration || '');
  } else {
    guideEnabled = inferGuideEnabledFromNarration(options?.narration || '');
  }

  const reason = typeof obj.reason === 'string' && obj.reason.trim() ? obj.reason.trim() : undefined;

  return {
    callouts: separated,
    guideEnabled,
    ...(reason ? { reason } : {}),
  };
}

export function buildAnnotatedPhotoGroundingPrompt(params: {
  narration: string;
  title?: string;
  era?: string;
  existingCallouts?: Array<{ label?: string; detail?: string }>;
}): { systemInstruction: string; userPrompt: string } {
  const systemInstruction = `Sen profesyonel bir belgesel görüntü yönetmeni ve Vision koordinat uzmanısın.
Görevin: Verilen belgesel fotoğrafını piksel düzeyinde inceleyip, Türkçe anlatım metninde bahsedilen SOMUT görsel nesnelerin (ör. öğütme taşı, hayvan kabartması, T-dikilitaş, mimari kemer, harita detayı, antik alet vb.) fotoğraf üzerindeki GERÇEK (x%, y%) merkez koordinatlarını belirlemek.

KESİN KURALLAR:
1. x ve y değerleri 0..100 yüzdelik koordinat sistemindedir (sol üst = 0,0 · sağ alt = 100,100).
   - x değerini mutlaka 12 ile 88 arasında, y değerini 15 ile 82 arasında tut.
   - Koordinatları ASLA rastgele veya şablonik (30/50/70 gibi) atama; gerçekten o nesnenin fotoğrafta durduğu noktayı işaretle!
   - En az 2, en fazla 3 odak noktası döndür (yalnızca tek somut nesne varsa 1–2 olabilir).
   - İki nokta birbirine aşırı yakın (< 14% mesafe) OLMASIN; fotoğraf üzerindeki farklı somut detayları seç.
2. "label": %100 TÜRKÇE, somut, net ve kısa (2–5 kelime, ör. "Bazalt Öğütme Taşı", "Tilki Kabartmalı Dikilitaş", "Dairesel Taş Duvar").
   - ASLA "Sahne 1", "Detay 2", "Bölüm Yok" gibi jenerik etiket veya yarım/kesik cümle yazma!
3. "detail": Opsiyonel 1 kısa, tam ve akıcı Türkçe açıklama cümlesi (maks. 95 karakter, nokta ile biten tam cümle; emin değilsen boş string "" bırak).
4. "guideEnabled" (boolean):
   - Anlatım açıklayıcı, eğitici veya arkeolojik/bilimsel/mimari inceleme tonundaysa (eser, alet, yapı, bulgu, kabartma, harita detayı anlatılıyorsa) -> true
   - Sahne duygusal, trajik, dramatik, yas/ölüm veya karanlık atmosferliyse -> false

YALNIZCA geçerli tek bir JSON nesnesi döndür:
{
  "callouts": [
    { "x": 34, "y": 52, "label": "Kısa Türkçe Etiket", "detail": "Kısa ve tam Türkçe açıklama cümlesi." }
  ],
  "guideEnabled": true
}`;

  const existingHint =
    Array.isArray(params.existingCallouts) && params.existingCallouts.length > 0
      ? `\nMevcut taslak etiketler (yalnızca fikir için, fotoğrafın gerçeğine göre düzelt): ${params.existingCallouts
          .map((c) => String(c?.label || '').trim())
          .filter(Boolean)
          .join(' | ')}`
      : '';

  const userPrompt = `Sahne Başlığı: ${String(params.title || '').trim() || 'Belirtilmemiş'}
Tarihsel Dönem / Konum: ${String(params.era || '').trim() || 'Belirtilmemiş'}
Türkçe Anlatım Metni: ${String(params.narration || '').trim().slice(0, 900) || String(params.title || '').trim()}${existingHint}

Yukarıdaki fotoğrafı dikkatle incele; anlatımda geçen veya fotoğrafta öne çıkan 2–3 somut nesnenin GERÇEK (x, y) yüzdelik konumlarını, 2–5 kelimelik temiz Türkçe etiketlerini ve "guideEnabled" kararını JSON olarak döndür.`;

  return { systemInstruction, userPrompt };
}

export const ANNOTATED_PHOTO_GROUNDING_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    callouts: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          x: { type: Type.NUMBER },
          y: { type: Type.NUMBER },
          label: { type: Type.STRING },
          detail: { type: Type.STRING },
        },
        required: ['x', 'y', 'label'],
      },
    },
    guideEnabled: { type: Type.BOOLEAN },
  },
  required: ['callouts', 'guideEnabled'],
};

export async function groundAnnotatedPhotoCallouts(params: {
  imageBase64: string;
  imageMimeType: string;
  narration: string;
  title?: string;
  era?: string;
  existingCallouts?: Array<{ label?: string; detail?: string }>;
  llmInvoker: GroundingLlmInvoker;
  sceneLabel?: string;
}): Promise<VisionGroundingResult> {
  const {
    imageBase64,
    imageMimeType,
    narration,
    title,
    era,
    existingCallouts,
    llmInvoker,
    sceneLabel = 'annotated-photo',
  } = params;

  const cleanBase64 = String(imageBase64 || '').trim();
  if (!cleanBase64) {
    return {
      callouts: [],
      guideEnabled: inferGuideEnabledFromNarration(narration),
      visionGrounded: false,
      modelUsed: '',
      reason: 'Vision analizi için görsel verisi boş.',
    };
  }

  const { systemInstruction, userPrompt } = buildAnnotatedPhotoGroundingPrompt({
    narration,
    title,
    era,
    existingCallouts,
  });

  const contents = [
    {
      role: 'user',
      parts: [
        { text: userPrompt },
        {
          inlineData: {
            mimeType: imageMimeType || 'image/jpeg',
            data: cleanBase64,
          },
        },
      ],
    },
  ];

  const llmRes = await llmInvoker({
    contents,
    systemInstruction,
    responseSchema: ANNOTATED_PHOTO_GROUNDING_SCHEMA,
    label: `vision-ground-callouts:${sceneLabel}`,
    expectJsonArray: false,
  });

  const parsed = parseAndSanitizeGroundedCallouts(llmRes.text || '{}', {
    narration: `${title || ''} ${narration || ''}`.trim(),
    maxCallouts: 3,
  });

  return {
    callouts: parsed.callouts,
    guideEnabled: parsed.guideEnabled,
    visionGrounded: parsed.callouts.length > 0,
    modelUsed: llmRes.modelUsed || '',
    ...(parsed.reason ? { reason: parsed.reason } : {}),
  };
}
