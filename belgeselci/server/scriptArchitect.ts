import { loadHarness } from './harnessLoader.ts';

export type ScriptTone =
  | 'auto'
  | 'history_myth'
  | 'science'
  | 'politics_news'
  | 'biography_story';

export const SCRIPT_TONES: readonly ScriptTone[] = [
  'auto',
  'history_myth',
  'science',
  'politics_news',
  'biography_story',
] as const;

export const SCRIPT_WORDS_MIN = 1500;
export const SCRIPT_WORDS_MAX = 6500;
export const SCRIPT_WORDS_DEFAULT = 2500;
export const SCRIPT_WPM_ESTIMATE = 135;
export const SCRIPT_NOTES_MAX_CHARS = 4000;

/**
 * Mandatory guardrail: Script Architect NEVER silently falls back to Flash models.
 */
export const SCRIPT_ALLOW_FLASH_FALLBACK = false as const;

/** Safe timeouts for long-form documentary script generation (1500-6500 words). */
export const SCRIPT_HYDROGEN_TIMEOUT_MS = 180_000;
export const SCRIPT_COLAB_TIMEOUT_MS = 240_000;

export const NEON_HIGH_SUGGESTION =
  'En yüksek edebi kalite ve 0 kota için "Neon High İçin Prompt Kopyala" seçeneğini kullanabilirsiniz.';

export interface ScriptArchitectPromptInput {
  topic: string;
  targetWords?: number;
  tone?: ScriptTone | string;
  notes?: string;
  nextVideoBridge?: string;
}

export interface CompiledScriptPromptResult {
  prompt: string;
  estimatedPromptTokens: number;
  targetWords: number;
  estimatedMinutes: number;
  tone: ScriptTone;
}

export interface ScriptClicheMatch {
  phrase: string;
  count: number;
}

export interface ScriptTtsIssue {
  kind: 'stage_direction' | 'markdown' | 'footnote' | 'url' | 'prophet_abbreviation';
  label: string;
  count: number;
  samples: string[];
}

export interface ScriptProphetHazretiIssue {
  prophet: string;
  kind: 'abbreviation_hz' | 'missing_hazreti';
  sample: string;
}

export type ScriptHealthStatus = 'clean' | 'warn' | 'issue';

export interface ScriptHealthReport {
  wordCount: number;
  estimatedMinutes: number;
  chapterCount: number;
  chapterHeadings: string[];
  hookWords: number;
  hookStatus: 'ideal' | 'short' | 'long' | 'missing';
  clichesFound: ScriptClicheMatch[];
  totalClicheCount: number;
  ttsIssues: ScriptTtsIssue[];
  totalTtsIssueCount: number;
  prophetHazretiIssues?: ScriptProphetHazretiIssue[];
  targetWords?: number;
  targetDeviationPct?: number;
  status: ScriptHealthStatus;
  summary: string;
}

export interface ScriptArchitectLlmCallParams {
  systemInstruction: string;
  prompt: string;
  label: string;
  allowFlashFallback: false;
  maxTokens: number;
  hydrogenTimeoutMs: number;
  colabTimeoutMs: number;
  signal?: AbortSignal;
}

export type ScriptArchitectLlmInvoker = (
  params: ScriptArchitectLlmCallParams
) => Promise<{
  text: string;
  modelUsed?: string;
}>;

export interface GenerateScriptResult {
  script: string;
  modelUsed: string;
  targetWords: number;
  estimatedMinutes: number;
  health: ScriptHealthReport;
}

const TONE_DIRECTIVES: Record<ScriptTone, { label: string; guidance: string }> = {
  auto: {
    label: 'Otomatik (Konuya Göre En Uygun Belgesel Üslubu)',
    guidance:
      'Konunun doğal alanına göre en uygun üslubu seç (tarih, dinler tarihi, mitoloji, bilim, siyaset, haber veya biyografi/edebiyat); akademik titizlik ile sinematik akıcılığı dengele.',
  },
  history_myth: {
    label: 'Tarih, Arkeoloji, Dinler Tarihi & Mitoloji',
    guidance:
      'Birincil metinler, yazıtlar, arkeolojik kazılar ve kesin kronoloji disipliniyle anlat; dönem atmosferini somut mekân, ritüel ve maddi kültür detaylarıyla canlandır.',
  },
  science: {
    label: 'Bilim, Doğa & Teknoloji',
    guidance:
      'Karmaşık mekanizmaları somut deneyler, ölçülebilir veriler ve güçlü görsel analojilerle sade ama entelektüel derinliği kaybetmeden anlat.',
  },
  politics_news: {
    label: 'Siyaset, Jeopolitik & Araştırmacı Gazetecilik',
    guidance:
      'Belgeler, haritalar, aktörler ve neden-sonuç zinciri üzerinden yüksek tempolu, dengeli, kanıt odaklı ve propagandadan uzak araştırmacı belgesel dili kur.',
  },
  biography_story: {
    label: 'Biyografi, İnsan Hikâyesi & Edebiyat',
    guidance:
      'Karakter psikolojisi, kritik karar anları, tanıklıklar ve güçlü dramatik sahne kurgusuyla derin, sürükleyici bir anlatı oluştur.',
  },
};

const STANDARD_CHAPTER_LINE_RE =
  /^\s*(?:#{1,6}\s*)?(?:\*{1,2})?(?:B[ÖO]L[ÜU]M)\s+(?:\d+|[IVXLCDM]+)\b(?:\s*[:\-–—.]\s*(.*))?$/iu;

const LEGACY_TTS_CHAPTER_LINE_RE = /\[B[ÖO]L[ÜU]M\s+BA[ŞS]I([^\]]*)\]/iu;

interface ClicheRule {
  label: string;
  regex: RegExp;
}

const TURKISH_AI_CLICHE_RULES: readonly ClicheRule[] = [
  { label: 'tarihin tozlu sayfaları', regex: /tarihin\s+tozlu\s+sayfa\p{L}*/gu },
  {
    label: 'sadece ... değil aynı zamanda ...',
    regex: /\bsadece\s+[^.!?\n]{1,75}?\s+değil[,]?\s+aynı\s+zamanda\b/gu,
  },
  { label: 'gelin hep birlikte', regex: /\bgelin\s+hep\s+birlikte\b/gu },
  { label: 'gizemli bir yolculuğa çıkalım', regex: /\bgizemli\s+bir\s+yolculu\p{L}+/gu },
  { label: 'derinlemesine dalalım', regex: /\bderinlemesine\s+dal\p{L}+/gu },
  { label: 'düşündürücü bir gerçek', regex: /\bdüşündürücü\s+bir\s+gerçek\b/gu },
  { label: 'unutulmamalıdır ki', regex: /\bunutulmamalıdır\s+ki\b/gu },
  { label: 'sonuç olarak özetlemek gerekirse', regex: /\b(?:sonuç\s+olarak\s+)?özetlemek\s+gerekirse\b/gu },
  { label: 'büyüleyici bir dünya', regex: /\bbüyüleyici\s+bir\s+dünya\p{L}*/gu },
  { label: 'şimdi kemerlerinizi bağlayın', regex: /\b(?:şimdi\s+)?kemerlerinizi\s+bağlayın\b/gu },
  { label: 'perde arkasındaki sır', regex: /\bperde\s+arkasındaki\s+sır\p{L}*/gu },
  { label: 'haydi gelin', regex: /\bhaydi\s+gelin\b/gu },
  { label: 'işte tam da bu noktada', regex: /\bişte\s+tam\s+da\s+bu\s+noktada\b/gu },
  { label: 'beğenip abone olmayı unutmayın', regex: /\b(?:beğenip\s+)?abone\s+olmayı\s+unutmayın\b/gu },
  { label: 'bir sonraki videoda görüşmek üzere', regex: /\bbir\s+sonraki\s+videoda\s+görüşmek\s+üzere\b/gu },
  { label: 'hoşça kalın', regex: /\bhoşça\s+kalın\b/gu },
];

const PARENTHETICAL_STAGE_KEYWORDS =
  'müzik|muzik|duraklama|sessizlik|efekt|sfx|fısıldayarak|fisildayarak|yavaşça|yavasca|dramatik|vurgu|nefes|gülerek|gulerek|sahne|kesme|ekran|kamera|görsel|gorsel|pause|music|fade|sound|cut|intro|outro';

const SQUARE_STAGE_DIRECTION_RE = /\[(?![0-9]{1,3}(?:\s*[,–-]\s*[0-9]{1,3})*\])(?!B[ÖO]L[ÜU]M\s+BA[ŞS]I\b)[^\]\n]{2,90}\]/giu;
const PAREN_STAGE_DIRECTION_RE = new RegExp(
  `\\((?:[^()\\n]{0,36}?(?:${PARENTHETICAL_STAGE_KEYWORDS})[^()\\n]{0,36}?)\\)`,
  'giu'
);
const FOOTNOTE_RE = /\[\d{1,3}(?:\s*[,–-]\s*\d{1,3})*\]/g;
const URL_RE = /\b(?:https?:\/\/[^\s<>)\]]+|www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s<>)\]]*)?)/gi;

const MARKDOWN_BOLD_RE = /\*\*([^*\n]+?)\*\*/g;
const MARKDOWN_UNDER_BOLD_RE = /__([^_\n]+?)__/g;
const MARKDOWN_ITALIC_RE = /(^|[\s(])\*([^*\s\n](?:[^*\n]*?[^*\s\n])?)\*(?=[\s.,!?;:)]|$)/gm;
const MARKDOWN_HEADING_LINE_RE = /^\s*#{1,6}\s+(.+)$/gm;
const MARKDOWN_BULLET_LINE_RE = /^\s*(?:[-*+]|•)\s+(.+)$/gm;
const MARKDOWN_BLOCKQUOTE_LINE_RE = /^\s*>\s+(.+)$/gm;
const MARKDOWN_CODE_FENCE_RE = /^\s*```[^\n]*$/gm;

export function normalizeScriptTone(tone?: string): ScriptTone {
  const cleaned = String(tone || '').trim().toLowerCase();
  if ((SCRIPT_TONES as readonly string[]).includes(cleaned)) {
    return cleaned as ScriptTone;
  }
  return 'auto';
}

export function clampTargetWords(raw?: number): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return SCRIPT_WORDS_DEFAULT;
  return Math.max(SCRIPT_WORDS_MIN, Math.min(SCRIPT_WORDS_MAX, Math.round(parsed)));
}

export function countTurkishWords(text: string): number {
  const normalized = String(text || '').trim();
  if (!normalized) return 0;
  const matches = normalized.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu);
  return matches ? matches.length : 0;
}

function recommendedChapterRange(targetWords: number): string {
  if (targetWords <= 2200) return '4–5';
  if (targetWords <= 3500) return '5–6';
  if (targetWords <= 4800) return '6–7';
  return '7–8';
}

/**
 * Compiles a zero-placeholder, copy-ready Turkish Master Prompt for Neon High
 * or in-studio generation using `/harnesses/05_script_architect.md`.
 */
export function buildScriptArchitectPrompt(
  input: ScriptArchitectPromptInput,
  options?: { harnessesDir?: string }
): CompiledScriptPromptResult {
  const topic = String(input.topic || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  if (!topic) {
    throw new Error('Senaryo konusu / başlığı zorunludur.');
  }

  const targetWords = clampTargetWords(input.targetWords);
  const tone = normalizeScriptTone(input.tone);
  const notes = String(input.notes || '').replace(/\r\n/g, '\n').trim().slice(0, SCRIPT_NOTES_MAX_CHARS);
  const nextVideoBridge = String(input.nextVideoBridge || '').replace(/\s+/g, ' ').trim().slice(0, 400);

  const harness = loadHarness('script_architect', undefined, {
    ...(options?.harnessesDir ? { baseDir: options.harnessesDir } : {}),
  });

  const minWords = Math.round(targetWords * 0.95);
  const maxWords = Math.round(targetWords * 1.05);
  const estimatedMinutes = Math.max(1, Math.round(targetWords / SCRIPT_WPM_ESTIMATE));
  const chapterRange = recommendedChapterRange(targetWords);
  const toneSpec = TONE_DIRECTIVES[tone];

  const paramLines: string[] = [
    '## SİPARİŞ PARAMETRELERİ',
    `- Konu / Başlık: ${topic}`,
    `- Hedef Kelime Sayısı: ${targetWords} kelime (kesin kabul aralığı: ${minWords}–${maxWords} kelime · tahmini ~${estimatedMinutes} dakika · önerilen ${chapterRange} ana bölüm)`,
    `- Tür / Anlatı Tonu: ${toneSpec.label} — ${toneSpec.guidance}`,
  ];

  if (notes) {
    paramLines.push(`- Yönetmen Notu, Araştırma & Özel Vurgular:\n${notes}`);
    paramLines.push(
      '- Yönetmen Notu İşleme Kuralı 1 (Doğal Akış): Yönetmen Notu\'nda verilen her özel bilgi, kaynak, iddia veya popüler teori/komplo yama gibi durmadan belgeselin doğal hikâye akışına yedirilir.'
    );
    paramLines.push(
      '- Yönetmen Notu İşleme Kuralı 2 (Adil & Kanıtlı Sınama): Popüler bir iddia, efsane veya komplo teorisi verildiyse bunu alay etmeden önce insanlara neden çekici geldiğini anlat, ardından güncel bilimsel/tarihsel kanıtlarla adil ve dürüst biçimde sına (çürüt veya belirsizliğini net belirt).'
    );
  }

  if (nextVideoBridge) {
    paramLines.push(
      `- Kapanış Köprüsü (Sıradaki Video): Final paragrafında klişe veda kullanmadan şu sıradaki konuya doğal bir merak köprüsü kur → ${nextVideoBridge}`
    );
  } else {
    paramLines.push(
      '- Kapanış Köprüsü: Final paragrafında klişe veda kullanmadan ana tezi sarsıcı bir içgörüyle kilitle ve konunun açtığı daha büyük gizeme doğal bir merak köprüsü bırak.'
    );
  }

  paramLines.push(
    '',
    'TESLİM TALİMATI: Yukarıdaki tüm kuralları ve 3-turlu sessiz eleştirmen döngüsünü kendi içinde uygula. Taslak, analiz veya sohbet cümlesi yazma; yalnızca doğrudan seslendirmeye hazır kusursuz final senaryoyu üret.'
  );

  const prompt = `${harness}\n\n${paramLines.join('\n')}`.trim();
  return {
    prompt,
    estimatedPromptTokens: Math.ceil(prompt.length / 4),
    targetWords,
    estimatedMinutes,
    tone,
  };
}

function collectSamples(matches: string[], limit = 4): string[] {
  const unique: string[] = [];
  for (const raw of matches) {
    const clean = raw.replace(/\s+/g, ' ').trim().slice(0, 60);
    if (clean && !unique.includes(clean)) {
      unique.push(clean);
      if (unique.length >= limit) break;
    }
  }
  return unique;
}

/**
 * Extracts chapter headings and hook word count compatible with `belgeselci`'s
 * standard `BÖLÜM N: Başlık` format (and legacy `[BÖLÜM BAŞI]` scripts).
 */
export function extractScriptChapters(script: string): {
  chapterHeadings: string[];
  hookWords: number;
} {
  const lines = String(script || '').replace(/\r\n/g, '\n').split('\n');
  const chapterHeadings: string[] = [];
  let firstChapterLineIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    if (STANDARD_CHAPTER_LINE_RE.test(trimmed)) {
      if (firstChapterLineIdx === -1) firstChapterLineIdx = i;
      const cleanedHeading = trimmed
        .replace(/^#{1,6}\s*/, '')
        .replace(/^\*{1,2}|\*{1,2}$/g, '')
        .trim();
      chapterHeadings.push(cleanedHeading);
      continue;
    }

    if (LEGACY_TTS_CHAPTER_LINE_RE.test(trimmed) && !/\b(?:kapan[ıi][şs]|outro)\b/iu.test(trimmed)) {
      if (firstChapterLineIdx === -1) firstChapterLineIdx = i;
      chapterHeadings.push(trimmed);
    }
  }

  const hookWords =
    firstChapterLineIdx > 0
      ? countTurkishWords(lines.slice(0, firstChapterLineIdx).join('\n'))
      : 0;

  return { chapterHeadings, hookWords };
}

/**
 * Zero-quota local documentary script health & TTS readiness analyzer.
 * Strictly read-only: never mutates the input script.
 */
export function analyzeScriptHealth(
  script: string,
  targetWords?: number
): ScriptHealthReport {
  const text = String(script || '').replace(/\r\n/g, '\n');
  const wordCount = countTurkishWords(text);
  const estimatedMinutes =
    wordCount === 0 ? 0 : Number((wordCount / SCRIPT_WPM_ESTIMATE).toFixed(1));

  const { chapterHeadings, hookWords } = extractScriptChapters(text);
  const chapterCount = chapterHeadings.length;

  let hookStatus: ScriptHealthReport['hookStatus'] = 'missing';
  if (chapterCount > 0) {
    if (hookWords === 0) hookStatus = 'missing';
    else if (hookWords < 50) hookStatus = 'short';
    else if (hookWords > 120) hookStatus = 'long';
    else hookStatus = 'ideal';
  }

  // Case-insensitive Turkish AI cliché scan
  const lowerTr = text.toLocaleLowerCase('tr-TR');
  const clichesFound: ScriptClicheMatch[] = [];
  for (const rule of TURKISH_AI_CLICHE_RULES) {
    rule.regex.lastIndex = 0;
    const matches = lowerTr.match(rule.regex);
    if (matches && matches.length > 0) {
      clichesFound.push({
        phrase: rule.label,
        count: matches.length,
      });
    }
  }
  const totalClicheCount = clichesFound.reduce((sum, item) => sum + item.count, 0);

  // TTS issues scan
  const ttsIssues: ScriptTtsIssue[] = [];

  const squareStageMatches = text.match(SQUARE_STAGE_DIRECTION_RE) || [];
  const parenStageMatches = text.match(PAREN_STAGE_DIRECTION_RE) || [];
  const allStageMatches = [...squareStageMatches, ...parenStageMatches];
  if (allStageMatches.length > 0) {
    ttsIssues.push({
      kind: 'stage_direction',
      label: 'Sahne / ses yönergesi',
      count: allStageMatches.length,
      samples: collectSamples(allStageMatches),
    });
  }

  const mdMatches: string[] = [
    ...(text.match(MARKDOWN_BOLD_RE) || []),
    ...(text.match(MARKDOWN_UNDER_BOLD_RE) || []),
    ...(text.match(MARKDOWN_ITALIC_RE) || []).map((m) => m.trim()),
    ...(text.match(MARKDOWN_HEADING_LINE_RE) || []).map((m) => m.trim()),
    ...(text.match(MARKDOWN_BULLET_LINE_RE) || []).map((m) => m.trim()),
    ...(text.match(MARKDOWN_BLOCKQUOTE_LINE_RE) || []).map((m) => m.trim()),
    ...(text.match(MARKDOWN_CODE_FENCE_RE) || []).map((m) => m.trim()),
  ];
  if (mdMatches.length > 0) {
    ttsIssues.push({
      kind: 'markdown',
      label: 'Markdown biçimlendirmesi',
      count: mdMatches.length,
      samples: collectSamples(mdMatches),
    });
  }

  const footnoteMatches = text.match(FOOTNOTE_RE) || [];
  if (footnoteMatches.length > 0) {
    ttsIssues.push({
      kind: 'footnote',
      label: 'Dipnot numarası',
      count: footnoteMatches.length,
      samples: collectSamples(footnoteMatches),
    });
  }

  const urlMatches = text.match(URL_RE) || [];
  if (urlMatches.length > 0) {
    ttsIssues.push({
      kind: 'url',
      label: 'Web adresi (URL)',
      count: urlMatches.length,
      samples: collectSamples(urlMatches),
    });
  }

  // v4.9.7: 0-LLM Prophet "Hazreti" Rule Check
  // 1) Detect TTS-unfriendly "Hz." abbreviation
  // 2) Detect first mention of recognized prophets without preceding "Hazreti"
  const PROPHET_NAMES = [
    'İbrahim',
    'Nuh',
    'İlyas',
    'Musa',
    'İshak',
    'İsmail',
    'Yakub',
    'Yakup',
    'Yusuf',
    'Davud',
    'Davut',
    'Süleyman',
    'İsa',
    'Harun',
    'Lut',
    'Zekeriya',
    'Yahya',
    'Adem',
    'Âdem',
    'Eyyüb',
    'Eyyüp',
    'Eyüp',
    'Yunus',
    'Muhammed',
    'Salih',
    'Şuayb',
    'Hud',
    'Hûd',
    'İdris',
    'Elyesa',
    'Zülkifl',
  ];
  const prophetHazretiIssues: ScriptProphetHazretiIssue[] = [];
  const hzAbbrRe = /\bHz\.?\s+([A-ZÇĞİÖŞÜÂ][a-zçğıöşüâ]+)/g;
  const hzAbbrSamples: string[] = [];
  let hzMatch: RegExpExecArray | null;
  while ((hzMatch = hzAbbrRe.exec(text)) !== null) {
    hzAbbrSamples.push(hzMatch[0].trim());
    prophetHazretiIssues.push({
      prophet: hzMatch[1],
      kind: 'abbreviation_hz',
      sample: hzMatch[0].trim(),
    });
  }
  if (hzAbbrSamples.length > 0) {
    ttsIssues.push({
      kind: 'prophet_abbreviation',
      label: '"Hz." kısaltması (TTS için tam "Hazreti" yazılmalı)',
      count: hzAbbrSamples.length,
      samples: collectSamples(hzAbbrSamples),
    });
  }

  // Check whether any recognized prophet is mentioned in the script without "Hazreti <Name>"
  // (requiring biblical/religious/prophet context cues OR capitalized prophet name to avoid false positives on unrelated surnames)
  const hasReligiousOrProphetContext =
    /\b(?:peygamber\w*|kissa\w*|kıssa\w*|vahiy|tevrat|incil|kur['’]?an|kurban|tufan|kavim|kavmi|kerem|kerbel|mücize|mucize|allah|rab|tanrı|tanri|baal|karmel|sina|kenan|israiloğul\w*|israilogul\w*|hazreti|hz\.)/i.test(
      text
    );
  if (hasReligiousOrProphetContext) {
    const checkedProphets = new Set<string>();
    for (const prophet of PROPHET_NAMES) {
      const escaped = prophet.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const mentionRe = new RegExp(
        `(?:^|[^\\p{L}])((?:Hazreti\\s+|Hz\\.?\\s+)?${escaped})(?=$|['’]|[^\\p{L}])`,
        'gu'
      );
      const firstMatch = mentionRe.exec(text);
      if (!firstMatch) continue;
      const fullHit = firstMatch[1].trim();
      const canonical = prophet.replace(/Â/g, 'A').replace(/û/g, 'u');
      if (checkedProphets.has(canonical)) continue;
      checkedProphets.add(canonical);
      if (!/^Hazreti\s+/i.test(fullHit) && !/^Hz\.?\s+/i.test(fullHit)) {
        prophetHazretiIssues.push({
          prophet,
          kind: 'missing_hazreti',
          sample: fullHit,
        });
      }
    }
  }

  const totalTtsIssueCount = ttsIssues.reduce((sum, item) => sum + item.count, 0);

  const normalizedTarget =
    typeof targetWords === 'number' && Number.isFinite(targetWords) && targetWords > 0
      ? Math.round(targetWords)
      : undefined;
  const targetDeviationPct =
    normalizedTarget && wordCount > 0
      ? Number((((wordCount - normalizedTarget) / normalizedTarget) * 100).toFixed(1))
      : undefined;

  let status: ScriptHealthStatus = 'clean';
  if (wordCount === 0 || totalTtsIssueCount > 0 || totalClicheCount >= 3) {
    status = 'issue';
  } else if (
    totalClicheCount > 0 ||
    prophetHazretiIssues.length > 0 ||
    (chapterCount > 0 && hookStatus !== 'ideal') ||
    (chapterCount === 0 && wordCount >= 300) ||
    (typeof targetDeviationPct === 'number' && Math.abs(targetDeviationPct) > 12)
  ) {
    status = 'warn';
  }

  const summaryParts: string[] = [];
  if (wordCount === 0) {
    summaryParts.push('Senaryo metni henüz boş.');
  } else {
    if (totalTtsIssueCount > 0) {
      summaryParts.push(`${totalTtsIssueCount} TTS engeli`);
    }
    if (totalClicheCount > 0) {
      summaryParts.push(`${totalClicheCount} YZ klişesi`);
    }
    if (prophetHazretiIssues.length > 0) {
      const missingCount = prophetHazretiIssues.filter((p) => p.kind === 'missing_hazreti').length;
      if (missingCount > 0) {
        summaryParts.push(`${missingCount} peygamber anışında "Hazreti" eksik`);
      }
    }
    if (chapterCount === 0 && wordCount >= 300) {
      summaryParts.push('BÖLÜM başlığı eksik');
    } else if (chapterCount > 0 && hookStatus === 'missing') {
      summaryParts.push('Cold Open kancası eksik');
    } else if (chapterCount > 0 && hookStatus === 'short') {
      summaryParts.push(`Cold Open kısa (${hookWords} kelime; hedef 50–120)`);
    } else if (chapterCount > 0 && hookStatus === 'long') {
      summaryParts.push(`Cold Open uzun (${hookWords} kelime; hedef 50–120)`);
    }
    if (typeof targetDeviationPct === 'number' && Math.abs(targetDeviationPct) > 12) {
      const sign = targetDeviationPct > 0 ? '+' : '';
      summaryParts.push(`hedef kelimeden ${sign}%${targetDeviationPct} sapma`);
    }
  }

  const summary =
    wordCount === 0
      ? 'Senaryo metni henüz boş.'
      : summaryParts.length === 0
        ? 'Senaryo TTS ve YouTube standartlarına hazır.'
        : `${summaryParts.join(' · ')}.`;

  return {
    wordCount,
    estimatedMinutes,
    chapterCount,
    chapterHeadings,
    hookWords,
    hookStatus,
    clichesFound,
    totalClicheCount,
    ttsIssues,
    totalTtsIssueCount,
    ...(prophetHazretiIssues.length > 0 ? { prophetHazretiIssues } : {}),
    ...(normalizedTarget ? { targetWords: normalizedTarget } : {}),
    ...(typeof targetDeviationPct === 'number' ? { targetDeviationPct } : {}),
    status,
    summary,
  };
}

/**
 * Safely strips TTS-breaking artifacts (markdown formatting, `[Müzik...]` stage directions,
 * `(dramatik duraklama)` cues, numeric footnotes `[1]`, URLs) while preserving normal Turkish
 * prose, historical date parentheses `(M.Ö. 9600)`, and `BÖLÜM N: Başlık` chapter headings.
 */
export function cleanScriptForTts(script: string): string {
  let out = String(script || '').replace(/\r\n/g, '\n');
  if (!out.trim()) return '';

  // 1. Remove code fences
  out = out.replace(MARKDOWN_CODE_FENCE_RE, '');

  // 2. Strip markdown heading hashes (`## BÖLÜM 1: Başlık` -> `BÖLÜM 1: Başlık`)
  out = out.replace(/^[ \t]*#{1,6}[ \t]+/gm, '');

  // 3. Strip markdown blockquotes and bullet markers
  out = out.replace(/^[ \t]*>[ \t]+/gm, '');
  out = out.replace(/^[ \t]*(?:[-*+]|•)[ \t]+/gm, '');

  // 4. Unwrap markdown bold & italic without harming content
  out = out.replace(MARKDOWN_BOLD_RE, '$1');
  out = out.replace(MARKDOWN_UNDER_BOLD_RE, '$1');
  out = out.replace(MARKDOWN_ITALIC_RE, '$1$2');

  // 5. Remove numeric footnotes (`[1]`, `[2, 3]`)
  out = out.replace(FOOTNOTE_RE, '');

  // 6. Remove URLs (and empty parentheses left behind by `(https://...)`)
  out = out.replace(URL_RE, '');
  out = out.replace(/\(\s*\)/g, '');

  // 7. Remove square-bracket & parenthetical stage/audio directions
  out = out.replace(SQUARE_STAGE_DIRECTION_RE, '');
  out = out.replace(PAREN_STAGE_DIRECTION_RE, '');

  // 7b. v4.9.7: Expand TTS-unfriendly "Hz. <İsim>" abbreviation into full spoken "Hazreti <İsim>"
  out = out.replace(/\bHz\.?\s+(?=[A-ZÇĞİÖŞÜÂ])/g, 'Hazreti ');

  // 8. Clean up spacing and blank lines cleanly per line
  out = out
    .split('\n')
    .map((line) =>
      line
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/[ \t]+([.,!?;:])/g, '$1')
        .trim()
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return out;
}

function stripWrappingCodeFence(raw: string): string {
  const trimmed = String(raw || '').trim();
  const match = trimmed.match(/^```(?:[a-z0-9_-]+)?\s*\n([\s\S]*?)\n```$/i);
  return match ? match[1].trim() : trimmed;
}

/**
 * Generates a complete Turkish documentary script via the centralized LLM invoker.
 * Strictly enforces `allowFlashFallback: false` (Hydrogen -> Colab qwen4:latest ONLY).
 */
export async function generateScriptWithArchitect(params: {
  input: ScriptArchitectPromptInput;
  llmInvoker: ScriptArchitectLlmInvoker;
  harnessesDir?: string;
  signal?: AbortSignal;
}): Promise<GenerateScriptResult> {
  const compiled = buildScriptArchitectPrompt(params.input, {
    ...(params.harnessesDir ? { harnessesDir: params.harnessesDir } : {}),
  });

  const harnessSystemInstruction = loadHarness('script_architect', undefined, {
    ...(params.harnessesDir ? { baseDir: params.harnessesDir } : {}),
  });

  // Extract the order-parameters block as user prompt so systemInstruction carries the harness cleanly
  const paramsMarker = '## SİPARİŞ PARAMETRELERİ';
  const markerIdx = compiled.prompt.indexOf(paramsMarker);
  const userPrompt =
    markerIdx >= 0 ? compiled.prompt.slice(markerIdx).trim() : compiled.prompt;

  // Turkish text averages ~1.8-2.2 tokens per word; give generous headroom without hitting runaway loops
  const maxTokens = Math.min(16_384, Math.max(4_096, Math.ceil(compiled.targetWords * 2.4)));

  try {
    const res = await params.llmInvoker({
      systemInstruction: harnessSystemInstruction,
      prompt: userPrompt,
      label: 'script-architect:generate',
      allowFlashFallback: false,
      maxTokens,
      hydrogenTimeoutMs: SCRIPT_HYDROGEN_TIMEOUT_MS,
      colabTimeoutMs: SCRIPT_COLAB_TIMEOUT_MS,
      signal: params.signal,
    });

    const script = stripWrappingCodeFence(res.text || '');
    if (!script) {
      throw new Error(`Model boş senaryo döndürdü. ${NEON_HIGH_SUGGESTION}`);
    }

    const health = analyzeScriptHealth(script, compiled.targetWords);
    return {
      script,
      modelUsed: res.modelUsed || 'gemini-4-hydrogen',
      targetWords: compiled.targetWords,
      estimatedMinutes: compiled.estimatedMinutes,
      health,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err || 'Senaryo üretimi başarısız oldu.');
    const withHint = rawMsg.includes('Neon High')
      ? rawMsg
      : `${rawMsg} ${NEON_HIGH_SUGGESTION}`;
    const wrapped = new Error(withHint) as Error & { code?: string };
    const origCode = (err as { code?: string } | null)?.code;
    if (typeof origCode === 'string' && origCode) {
      wrapped.code = origCode;
    }
    throw wrapped;
  }
}
