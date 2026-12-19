import { loadHarness } from './harnessLoader.ts';

/**
 * Mandatory guardrail: Music Director NEVER silently falls back to Flash models.
 * Route is strictly `gemini-4-helium` -> `gemini-4-hydrogen` -> `Colab qwen4:latest`.
 */
export const MUSIC_DIRECTOR_ALLOW_FLASH_FALLBACK = false as const;

export const MUSIC_DIRECTOR_HYDROGEN_TIMEOUT_MS = 120_000;
export const MUSIC_DIRECTOR_COLAB_TIMEOUT_MS = 180_000;
export const MUSIC_DIRECTOR_NOTES_MAX_CHARS = 2000;

export const MUSIC_DIRECTOR_NEON_HIGH_SUGGESTION =
  'En yüksek beste kalitesi ve 0 kota için "Neon High İçin Müzik Promptu Kopyala (0 Kota)" seçeneğini kullanabilirsiniz.';

export interface MusicDirectorEraAnchorInput {
  era?: string;
  timeRange?: string;
  geography?: string;
  visualStyle?: string;
}

export interface MusicDirectorPromptInput {
  projectTitle: string;
  eraEthnicityNote?: string;
  coldOpenSummary?: string;
  chapterTitles?: string[];
  eraAnchor?: MusicDirectorEraAnchorInput | null;
  focusNote?: string;
}

export interface CompiledMusicDirectorPromptResult {
  prompt: string;
  estimatedPromptTokens: number;
  projectTitle: string;
  eraEthnicityNote: string;
}

export interface MusicDirectorLlmCallParams {
  systemInstruction: string;
  prompt: string;
  label: string;
  allowFlashFallback: false;
  maxTokens: number;
  hydrogenTimeoutMs: number;
  colabTimeoutMs: number;
  signal?: AbortSignal;
}

export type MusicDirectorLlmInvoker = (
  params: MusicDirectorLlmCallParams
) => Promise<{
  text: string;
  modelUsed?: string;
}>;

export interface GenerateMusicPromptResult {
  musicPromptText: string;
  modelUsed: string;
  projectTitle: string;
  eraEthnicityNote: string;
}

/**
 * Compiles a zero-quota, zero-placeholder Neon High Master Prompt combining
 * `harnesses/08_music_director.md`, project title/topic, optional era/ethnicity note,
 * optional EraAnchorSheet metadata, and optional director focus note.
 */
export function buildMusicDirectorPrompt(
  input: MusicDirectorPromptInput,
  options?: { harnessesDir?: string }
): CompiledMusicDirectorPromptResult {
  const projectTitle = String(input.projectTitle || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 260);
  if (!projectTitle) {
    throw new Error('Proje başlığı / belgesel konusu zorunludur.');
  }

  const eraEthnicityNote = String(input.eraEthnicityNote || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600);

  const coldOpenSummary = String(input.coldOpenSummary || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);

  const focusNote = String(input.focusNote || '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, MUSIC_DIRECTOR_NOTES_MAX_CHARS);

  const chapterTitles = Array.isArray(input.chapterTitles)
    ? input.chapterTitles
        .map((c) => String(c || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .slice(0, 12)
    : [];

  const harness = loadHarness('music_director', undefined, {
    ...(options?.harnessesDir ? { baseDir: options.harnessesDir } : {}),
  });

  const paramLines: string[] = [
    '## BELGESEL FON MÜZİĞİ SİPARİŞ PARAMETRELERİ',
    `- Belgesel Başlığı / Konu: ${projectTitle}`,
    `- Dönem / Coğrafya / Etnisite Notu: ${eraEthnicityNote || 'Konudan ve bağlamdan otomatik tespit et'}`,
    '- Hedef Müzik Motorları: Lyria 4 / Lyria 3.5 / Suno / Udio (doğrudan yapıştırılabilir 2 ayrı enstrümantal tema)',
    '- Broadcast Miksaj Hedefi: Sözsüz/enstrümantal, 200Hz–4kHz konuşma alanı temiz, -24 dB anlatıcı altında sıcak yatak, Chapter Swell (+5 dB) yükselişine uyumlu 2–3 dakikalık döngü dostu beste.',
  ];

  if (input.eraAnchor && typeof input.eraAnchor === 'object') {
    const ea = input.eraAnchor;
    const anchorBits: string[] = [];
    if (ea.era) anchorBits.push(`Dönem/Alan: ${ea.era}`);
    if (ea.timeRange) anchorBits.push(`Zaman Aralığı: ${ea.timeRange}`);
    if (ea.geography) anchorBits.push(`Coğrafya: ${ea.geography}`);
    if (anchorBits.length > 0) {
      paramLines.push('', '### DÖNEM & COĞRAFYA ÇIPASI (EraAnchorSheet)', ...anchorBits.map((b) => `- ${b}`));
    }
  }

  if (coldOpenSummary) {
    paramLines.push('', `### AÇILIŞ / ATMOSFER ÖZETİ\n${coldOpenSummary}`);
  }

  if (chapterTitles.length > 0) {
    paramLines.push('', '### BÖLÜM AKIŞI', ...chapterTitles.map((t, i) => `${i + 1}. ${t}`));
  }

  if (focusNote) {
    paramLines.push('', `### YÖNETMEN MÜZİK NOTU\n${focusNote}`);
  }

  paramLines.push(
    '',
    'TESLİM TALİMATI: Yukarıdaki belgesel konusuna, dönemine ve coğrafyasına özel 2 farklı mood seçeneği üret (TEMA 1: Ana Atmosferik Tema, TEMA 2: Gerilim / Keşif Teması). Her tema için doğrudan Lyria 4 / Lyria 3.5 / Suno / Udio\'ya yapıştırılabilir tek paragraf İngilizce enstrümantal prompt (kesinlikle sözsüz, 200Hz–4kHz konuşma dostu, -24 dB ve Chapter Swell +5 dB uyumlu, 2–3 dk döngü dostu) + 2 satırlık Türkçe enstrüman/BPM notu teslim et.'
  );

  const prompt = `${harness}\n\n${paramLines.join('\n')}`.trim();

  return {
    prompt,
    estimatedPromptTokens: Math.ceil(prompt.length / 4),
    projectTitle,
    eraEthnicityNote,
  };
}

function stripWrappingCodeFence(raw: string): string {
  const trimmed = String(raw || '').trim();
  const match = trimmed.match(/^```(?:[a-z0-9_-]+)?\s*\n([\s\S]*?)\n```$/i);
  return match ? match[1].trim() : trimmed;
}

/**
 * Generates documentary music prompts inside the studio using the centralized LLM invoker.
 * Strictly enforces `allowFlashFallback: false` (`gemini-4-helium` -> `gemini-4-hydrogen` -> `Colab qwen4:latest` ONLY).
 */
export async function generateMusicPromptWithAi(params: {
  input: MusicDirectorPromptInput;
  llmInvoker: MusicDirectorLlmInvoker;
  harnessesDir?: string;
  signal?: AbortSignal;
}): Promise<GenerateMusicPromptResult> {
  const compiled = buildMusicDirectorPrompt(params.input, {
    ...(params.harnessesDir ? { harnessesDir: params.harnessesDir } : {}),
  });

  const harnessSystemInstruction = loadHarness('music_director', undefined, {
    ...(params.harnessesDir ? { baseDir: params.harnessesDir } : {}),
  });

  const marker = '## BELGESEL FON MÜZİĞİ SİPARİŞ PARAMETRELERİ';
  const markerIdx = compiled.prompt.indexOf(marker);
  const userPrompt = markerIdx >= 0 ? compiled.prompt.slice(markerIdx).trim() : compiled.prompt;

  try {
    const res = await params.llmInvoker({
      systemInstruction: harnessSystemInstruction,
      prompt: userPrompt,
      label: 'music-director:generate',
      allowFlashFallback: MUSIC_DIRECTOR_ALLOW_FLASH_FALLBACK,
      maxTokens: 2048,
      hydrogenTimeoutMs: MUSIC_DIRECTOR_HYDROGEN_TIMEOUT_MS,
      colabTimeoutMs: MUSIC_DIRECTOR_COLAB_TIMEOUT_MS,
      signal: params.signal,
    });

    const musicPromptText = stripWrappingCodeFence(res.text || '');
    if (!musicPromptText) {
      throw new Error(`Model boş müzik promptu döndürdü. ${MUSIC_DIRECTOR_NEON_HIGH_SUGGESTION}`);
    }

    return {
      musicPromptText,
      modelUsed: res.modelUsed || 'gemini-4-helium',
      projectTitle: compiled.projectTitle,
      eraEthnicityNote: compiled.eraEthnicityNote,
    };
  } catch (err) {
    const rawMsg =
      err instanceof Error ? err.message : String(err || 'Belgesel müziği promptu üretilemedi.');
    const withHint = rawMsg.includes('Neon High')
      ? rawMsg
      : `${rawMsg} ${MUSIC_DIRECTOR_NEON_HIGH_SUGGESTION}`;
    const wrapped = new Error(withHint) as Error & { code?: string };
    const origCode = (err as { code?: string } | null)?.code;
    if (typeof origCode === 'string' && origCode) {
      wrapped.code = origCode;
    }
    throw wrapped;
  }
}
