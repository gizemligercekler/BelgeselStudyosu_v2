export type ChapterPauseValue = 0 | 2 | 3 | 4 | 5;
export type AtmosphereFxValue = 'off' | 'subtle' | 'vivid';
export type IntroPlacementValue = 'start' | 'after_hook';
export type NavigateStepValue = 1 | 2 | 3;
export type OpenModalValue = 'script_architect' | 'quality_audit' | 'youtube_packager';

export type DirectorAction =
  | { type: 'set_chapter_pause'; value: ChapterPauseValue }
  | { type: 'set_atmosphere_fx'; value: AtmosphereFxValue }
  | { type: 'set_intro_placement'; value: IntroPlacementValue }
  | { type: 'set_ambience_audio'; value: boolean }
  | { type: 'set_micro_sfx'; value: boolean }
  | { type: 'navigate_step'; value: NavigateStepValue }
  | { type: 'open_modal'; value: OpenModalValue };

export type DirectorInterpretSource = 'local' | 'llm' | 'blocked';

export interface DirectorInterpretResult {
  source: DirectorInterpretSource;
  actions: DirectorAction[];
  summaryTr: string;
  warningTr?: string;
  rejectedCount?: number;
  modelUsed?: string;
}

export interface DirectorAssistantLlmRequest {
  systemInstruction: string;
  userPrompt: string;
  maxTokens: number;
  timeoutMs: number;
  allowFlashFallback: false;
  signal?: AbortSignal;
}

export interface DirectorAssistantLlmResponse {
  text: string;
  modelUsed?: string;
}

export type DirectorAssistantLlmInvoker = (
  req: DirectorAssistantLlmRequest,
) => Promise<DirectorAssistantLlmResponse>;

export interface InterpretDirectorCommandInput {
  command: string;
  llmInvoker?: DirectorAssistantLlmInvoker;
  signal?: AbortSignal;
}

export const DIRECTOR_ASSISTANT_ALLOW_FLASH_FALLBACK = false as const;
export const DIRECTOR_ASSISTANT_TIMEOUT_MS = 30_000;
export const DIRECTOR_ASSISTANT_MAX_TOKENS = 400;
export const DIRECTOR_COMMAND_MAX_CHARS = 500;

const VALID_CHAPTER_PAUSE: ReadonlySet<number> = new Set([0, 2, 3, 4, 5]);
const VALID_ATMOSPHERE_FX: ReadonlySet<string> = new Set(['off', 'subtle', 'vivid']);
const VALID_INTRO_PLACEMENT: ReadonlySet<string> = new Set(['start', 'after_hook']);
const VALID_NAVIGATE_STEP: ReadonlySet<number> = new Set([1, 2, 3]);
const VALID_OPEN_MODAL: ReadonlySet<string> = new Set([
  'script_architect',
  'quality_audit',
  'youtube_packager',
]);

function normalizeTurkish(input: string): string {
  const lower = String(input || '').toLocaleLowerCase('tr-TR').trim();
  return lower
    .replace(/ı/g, 'i')
    .replace(/İ/g, 'i')
    .replace(/i\u0307/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface BlockedCommandCheck {
  blocked: boolean;
  reasonTr?: string;
}

const DESTRUCTIVE_VERB_RE =
  /\b(sil|silin|silinsin|sifirla|sifirlansin|temizle|temizlensin|yok\s+et|bosalt|formatla|kaldir|ucur|resetle|reset|delete|remove|wipe|purge|destroy)\b/;

const DESTRUCTIVE_TARGET_RE =
  /\b(proje|projeyi|projeleri|medya|medyayi|medyalari|medyalar|dosya|dosyayi|dosyalari|sahne|sahneleri|plan|plani|timeline|zaman\s+cizelgesi|kutuphane|kutuphaneyi|arsiv|arsivi|klasor|klasoru|verileri|kayitlari|hepsini|tumunu|her\s+seyi|tum\s+medya|tum\s+dosya|tum\s+sahne)\b/;

const UNCONFIRMED_RENDER_START_RE =
  /\b((renderi?|render|disa\s+aktarimi|exportu?|final\s+videoyu|videoyu)\s+(baslat|baslasin|et|al|uret|cikar|yap|calistir)|(baslat|calistir)\s+(renderi?|render|exportu?)|hemen\s+render|otomatik\s+render)\b/;

const SAFE_RENDER_NAVIGATION_RE =
  /\b(render|disa\s+aktar\w*|export)\s+(ekran\w*|sayfa\w*|sekme\w*|adim\w*|bolum\w*)\s*(ac|git|gec|don|goster)?\b/;

export function detectBlockedDirectorCommand(command: string): BlockedCommandCheck {
  const norm = normalizeTurkish(command);
  if (!norm) return { blocked: false };

  // Safe setting phrases that use "sifirla" / "kaldir" / "kapat" exclusively for chapter pause or FX
  const isPureChapterPauseZero =
    /\b(bolum\s+duraklama\w*|duraklama\w*|nefes\s+duraklama\w*)\b/.test(norm) &&
    !DESTRUCTIVE_TARGET_RE.test(norm);

  if (!isPureChapterPauseZero && DESTRUCTIVE_VERB_RE.test(norm) && DESTRUCTIVE_TARGET_RE.test(norm)) {
    return {
      blocked: true,
      reasonTr:
        'Güvenlik kalkanı: Yönetmen Asistanı dosya/medya silme, proje veya plan sıfırlama gibi geri alınamaz işlemleri yürütmez.',
    };
  }

  if (UNCONFIRMED_RENDER_START_RE.test(norm) && !SAFE_RENDER_NAVIGATION_RE.test(norm)) {
    return {
      blocked: true,
      reasonTr:
        'Güvenlik kalkanı: Onaysız final render başlatma desteklenmez. Dilerseniz "Dışa Aktar ekranına git" diyerek render ekranını açabilirsiniz.',
    };
  }

  return { blocked: false };
}

function splitClauses(norm: string): string[] {
  const raw = norm
    .split(/[,;\n]+|\b(?:ve|ayrica|sonra|bir\s+de|ardindan)\b/g)
    .map((part) => part.trim())
    .filter(Boolean);
  return raw.length > 0 ? raw : [norm];
}

function extractChapterPause(clause: string): ChapterPauseValue | null {
  const mentionsPause =
    /\b(bolum\s+durakla\w*|bolum\s+oncesi\w*|bolum\s+arasi\w*|nefes\s+durakla\w*|durakla\w*|chapter\s*pause|bolum\s+sessizli\w*)\b/.test(
      clause,
    );
  if (!mentionsPause) return null;

  const numMatch = clause.match(/\b([02345])\s*(?:sn|saniye|sec|s\b)?/);
  if (numMatch) {
    const parsed = Number(numMatch[1]);
    if (VALID_CHAPTER_PAUSE.has(parsed)) return parsed as ChapterPauseValue;
  }

  if (/\b(sifir|kapali|kapat|yok|kaldir|olmasin)\b/.test(clause)) return 0;
  if (/\biki\b/.test(clause)) return 2;
  if (/\buc\b/.test(clause)) return 3;
  if (/\bdort\b/.test(clause)) return 4;
  if (/\bbes\b/.test(clause)) return 5;
  return null;
}

function extractAtmosphereFx(clause: string): AtmosphereFxValue | null {
  const mentionsAtmo =
    /\b(atmosfer\w*|efekt\w*|parcacik\w*|vinyet|vignette|atmosphere|fx)\b/.test(clause);
  if (!mentionsAtmo) return null;

  if (/\b(kapali|kapat|yok|devre\s+disi|olmasin|off|sifir|kaldir)\b/.test(clause)) return 'off';
  if (/\b(sade|hafif|az|ince|yumusak|subtle|dogal|dengeli|normal|dusuk)\b/.test(clause)) {
    return 'subtle';
  }
  if (/\b(belirgin|guclu|canli|yogun|sinematik|yuksek|vivid|tam|fazla|artir|ac|acik)\b/.test(clause)) {
    return 'vivid';
  }
  return null;
}

function extractIntroPlacement(clause: string): IntroPlacementValue | null {
  const mentionsIntro = /\b(intro\w*|acilis\s+jenerig\w*|jenerik\w*|logo\s+giris\w*)\b/.test(clause);
  if (!mentionsIntro) return null;

  if (
    /\b(kanca\w*\s+sonra\w*|hook\s+sonra\w*|after[_\s]?hook|kanca\w*\s+arka\w*|kanca\w*\s+alt\w*|kanca)\b/.test(
      clause,
    )
  ) {
    return 'after_hook';
  }
  if (
    /\b(baslangic\w*|en\s+bas\w*|videonun\s+bas\w*|basa\s+al|basa\s+koy|basa\s+tasi|basta|basina|start)\b/.test(
      clause,
    )
  ) {
    return 'start';
  }
  return null;
}

function extractAmbienceAudio(clause: string): boolean | null {
  const mentionsAmbience =
    /\b(ortam\s+ses\w*|ambiyans\w*|ambience|arka\s+plan\s+ses\w*|cevre\s+ses\w*|lokal\s+ses\w*)\b/.test(
      clause,
    );
  if (!mentionsAmbience) return null;

  if (/\b(kapat|kapali|sustur|devre\s+disi|olmasin|iptal|off|false|kes|kaldir)\b/.test(clause)) {
    return false;
  }
  if (/\b(ac|acik|aktif|etkin|ekle|cal|on|true|etkinlestir)\b/.test(clause)) {
    return true;
  }
  return null;
}

function extractMicroSfx(clause: string): boolean | null {
  const mentionsMicroSfx =
    /\b(gecis\s+ses\w*|gecis\s+sfx\w*|mikro\s*sfx\w*|micro\s*sfx\w*|micro\s+ses\w*|mikro\s+ses\w*)\b/.test(
      clause,
    );
  if (!mentionsMicroSfx) return null;

  if (/\b(kapat|kapali|sustur|devre\s+disi|olmasin|iptal|off|false|kes|kaldir)\b/.test(clause)) {
    return false;
  }
  if (/\b(ac|acik|aktif|etkin|ekle|cal|on|true|etkinlestir)\b/.test(clause)) {
    return true;
  }
  return null;
}

function extractOpenModal(clause: string): OpenModalValue | null {
  if (
    /\b(senaryo\s+mimar\w*|script\s*architect|senaryo\s+olustur\w*|senaryo\s+yaz\w*|senaryo\s+asistan\w*)\b/.test(
      clause,
    )
  ) {
    return 'script_architect';
  }
  if (
    /\b(kalite\s+denetim\w*|adli\s+mufettis\w*|mufettis\w*|qa\s+denetim\w*|qa\s+rapor\w*|kalite\s+kontrol\w*|quality\s*audit|kalite\s+tarama\w*|hata\s+denetim\w*)\b/.test(
      clause,
    )
  ) {
    return 'quality_audit';
  }
  if (
    /\b(yayin\s+paket\w*|youtube\s+paket\w*|youtube\s+yayin\w*|youtube[_\s]?packager|thumbnail\w*|kapak\s+(?:tasarim\w*|metn\w*|prompt\w*|uret\w*|oner\w*|ac\w*)|ctr\s+(?:paket\w*|baslik\w*)|(?:youtube\s+)?baslik\s+(?:ve\s+kapak\w*|uret\w*|oner\w*)|zaman\s+damga\w*)\b/.test(
      clause,
    )
  ) {
    return 'youtube_packager';
  }
  return null;
}

function extractNavigateStep(clause: string): NavigateStepValue | null {
  const hasNavHint =
    /\b(git|gec|don|ac|goster|ekran\w*|sayfa\w*|sekme\w*|adim\w*|step)\b/.test(clause);
  if (!hasNavHint) return null;

  if (
    /\b(1\.?\s*adim|birinci\s+adim|adim\s*1|step\s*1|baslat\s+ekran\w*|baslat\s+sayfa\w*|baslat\s+sekme\w*|proje\s+yukle\w*|ana\s+ekran\w*|baslata\s+(?:git|gec|don))\b/.test(
      clause,
    )
  ) {
    return 1;
  }
  if (
    /\b(2\.?\s*adim|ikinci\s+adim|adim\s*2|step\s*2|studyo\w*|kurgu\s+ekran\w*|kurgu\s+sayfa\w*|kurguya\s+(?:git|gec|don)|timeline\s+ekran\w*|zaman\s+cizelge\w*)\b/.test(
      clause,
    )
  ) {
    return 2;
  }
  if (
    /\b(3\.?\s*adim|ucuncu\s+adim|adim\s*3|step\s*3|disa\s+aktar\w*|export\s+ekran\w*|export\s+sayfa\w*|render\s+ekran\w*|render\s+sayfa\w*|render\s+sekme\w*|final\s+ekran\w*)\b/.test(
      clause,
    )
  ) {
    return 3;
  }
  return null;
}

export function describeDirectorActionTr(action: DirectorAction): string {
  switch (action.type) {
    case 'set_chapter_pause':
      return action.value === 0
        ? 'Bölüm öncesi nefes duraklaması kapatıldı (0 sn)'
        : `Bölüm öncesi nefes duraklaması ${action.value} sn yapıldı`;
    case 'set_atmosphere_fx': {
      const label =
        action.value === 'off' ? 'Kapalı' : action.value === 'subtle' ? 'Sade' : 'Belirgin';
      return `Atmosfer efekti "${label}" olarak ayarlandı`;
    }
    case 'set_intro_placement':
      return action.value === 'after_hook'
        ? 'Intro konumu "Kanca Sonrası" olarak ayarlandı'
        : 'Intro konumu "Videonun Başında" olarak ayarlandı';
    case 'set_ambience_audio':
      return action.value
        ? 'Lokal ortam sesleri açıldı'
        : 'Lokal ortam sesleri kapatıldı';
    case 'set_micro_sfx':
      return action.value
        ? 'Geçiş Micro-SFX sesleri açıldı'
        : 'Geçiş Micro-SFX sesleri kapatıldı';
    case 'navigate_step': {
      const stepName =
        action.value === 1 ? '1. Başlat' : action.value === 2 ? '2. Stüdyo' : '3. Dışa Aktar';
      return `${stepName} ekranına geçildi`;
    }
    case 'open_modal':
      return action.value === 'script_architect'
        ? 'Senaryo Mimarı penceresi açıldı'
        : action.value === 'youtube_packager'
          ? 'YouTube Yayın Paketi penceresi açıldı'
          : 'QA Adli Müfettişi penceresi açıldı';
  }
}

export function buildActionsSummaryTr(actions: DirectorAction[]): string {
  if (actions.length === 0) {
    return 'Komuttan uygulanabilir bir ayar veya gezinti aksiyonu çıkarılamadı.';
  }
  return actions.map((a) => describeDirectorActionTr(a)).join(' • ');
}

export function parseDirectorCommandLocal(command: string): DirectorInterpretResult {
  const trimmed = String(command || '').trim().slice(0, DIRECTOR_COMMAND_MAX_CHARS);
  const blockedCheck = detectBlockedDirectorCommand(trimmed);
  if (blockedCheck.blocked) {
    return {
      source: 'blocked',
      actions: [],
      summaryTr: 'Güvenli olmayan komut engellendi.',
      warningTr: blockedCheck.reasonTr,
      rejectedCount: 0,
    };
  }

  const norm = normalizeTurkish(trimmed);
  if (!norm) {
    return {
      source: 'local',
      actions: [],
      summaryTr: 'Lütfen bir Türkçe yönetmen komutu yazın.',
      rejectedCount: 0,
    };
  }

  const clauses = splitClauses(norm);
  const byType = new Map<DirectorAction['type'], DirectorAction>();

  const scanClause = (clause: string) => {
    const pause = extractChapterPause(clause);
    if (pause !== null) byType.set('set_chapter_pause', { type: 'set_chapter_pause', value: pause });

    const fx = extractAtmosphereFx(clause);
    if (fx !== null) byType.set('set_atmosphere_fx', { type: 'set_atmosphere_fx', value: fx });

    const intro = extractIntroPlacement(clause);
    if (intro !== null) byType.set('set_intro_placement', { type: 'set_intro_placement', value: intro });

    const ambience = extractAmbienceAudio(clause);
    if (ambience !== null) {
      byType.set('set_ambience_audio', { type: 'set_ambience_audio', value: ambience });
    }

    const microSfx = extractMicroSfx(clause);
    if (microSfx !== null) {
      byType.set('set_micro_sfx', { type: 'set_micro_sfx', value: microSfx });
    }

    const modal = extractOpenModal(clause);
    if (modal !== null) byType.set('open_modal', { type: 'open_modal', value: modal });

    const step = extractNavigateStep(clause);
    if (step !== null) byType.set('navigate_step', { type: 'navigate_step', value: step });
  };

  for (const clause of clauses) {
    scanClause(clause);
  }
  if (byType.size === 0 && clauses.length > 1) {
    scanClause(norm);
  }

  const actions = Array.from(byType.values());
  return {
    source: 'local',
    actions,
    summaryTr: buildActionsSummaryTr(actions),
    rejectedCount: 0,
  };
}

export function sanitizeDirectorActions(rawActions: unknown): {
  valid: DirectorAction[];
  rejectedCount: number;
} {
  if (!Array.isArray(rawActions)) {
    return { valid: [], rejectedCount: rawActions ? 1 : 0 };
  }

  const byType = new Map<DirectorAction['type'], DirectorAction>();
  let rejectedCount = 0;

  for (const item of rawActions) {
    if (!item || typeof item !== 'object') {
      rejectedCount += 1;
      continue;
    }
    const obj = item as Record<string, unknown>;
    const type = typeof obj.type === 'string' ? obj.type.trim() : '';
    const rawVal = obj.value;

    if (type === 'set_chapter_pause') {
      const num = typeof rawVal === 'number' ? rawVal : Number(rawVal);
      if (Number.isInteger(num) && VALID_CHAPTER_PAUSE.has(num)) {
        byType.set('set_chapter_pause', {
          type: 'set_chapter_pause',
          value: num as ChapterPauseValue,
        });
      } else {
        rejectedCount += 1;
      }
      continue;
    }

    if (type === 'set_atmosphere_fx') {
      if (typeof rawVal === 'string' && VALID_ATMOSPHERE_FX.has(rawVal)) {
        byType.set('set_atmosphere_fx', {
          type: 'set_atmosphere_fx',
          value: rawVal as AtmosphereFxValue,
        });
      } else {
        rejectedCount += 1;
      }
      continue;
    }

    if (type === 'set_intro_placement') {
      if (typeof rawVal === 'string' && VALID_INTRO_PLACEMENT.has(rawVal)) {
        byType.set('set_intro_placement', {
          type: 'set_intro_placement',
          value: rawVal as IntroPlacementValue,
        });
      } else {
        rejectedCount += 1;
      }
      continue;
    }

    if (type === 'set_ambience_audio') {
      if (typeof rawVal === 'boolean') {
        byType.set('set_ambience_audio', {
          type: 'set_ambience_audio',
          value: rawVal,
        });
      } else {
        rejectedCount += 1;
      }
      continue;
    }

    if (type === 'set_micro_sfx') {
      if (typeof rawVal === 'boolean') {
        byType.set('set_micro_sfx', {
          type: 'set_micro_sfx',
          value: rawVal,
        });
      } else {
        rejectedCount += 1;
      }
      continue;
    }

    if (type === 'navigate_step') {
      const num = typeof rawVal === 'number' ? rawVal : Number(rawVal);
      if (Number.isInteger(num) && VALID_NAVIGATE_STEP.has(num)) {
        byType.set('navigate_step', {
          type: 'navigate_step',
          value: num as NavigateStepValue,
        });
      } else {
        rejectedCount += 1;
      }
      continue;
    }

    if (type === 'open_modal') {
      if (typeof rawVal === 'string' && VALID_OPEN_MODAL.has(rawVal)) {
        byType.set('open_modal', {
          type: 'open_modal',
          value: rawVal as OpenModalValue,
        });
      } else {
        rejectedCount += 1;
      }
      continue;
    }

    rejectedCount += 1;
  }

  return {
    valid: Array.from(byType.values()),
    rejectedCount,
  };
}

function extractJsonObject(rawText: string): Record<string, unknown> | null {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) return null;

  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall through to brace scan
  }

  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function buildDirectorAssistantLlmPrompt(command: string): {
  systemInstruction: string;
  userPrompt: string;
} {
  const systemInstruction = [
    'Sen Belgesel Stüdyosu v2 için güvenli Yönetmen Komut Çözücüsüsün.',
    'Görevin: Kullanıcının Türkçe komutunu YALNIZCA aşağıdaki 7 güvenli aksiyona (JSON) çevirmek.',
    'KESİN YASAK: Dosya silme, proje/plan sıfırlama, medya temizleme veya render başlatma aksiyonu ASLA üretme.',
    'İzin verilen aksiyon şeması (whitelist):',
    '1. {"type":"set_chapter_pause","value":0|2|3|4|5}',
    '2. {"type":"set_atmosphere_fx","value":"off"|"subtle"|"vivid"}',
    '3. {"type":"set_intro_placement","value":"start"|"after_hook"}',
    '4. {"type":"set_ambience_audio","value":true|false}',
    '5. {"type":"set_micro_sfx","value":true|false}',
    '6. {"type":"navigate_step","value":1|2|3} (1=Başlat, 2=Stüdyo, 3=Dışa Aktar)',
    '7. {"type":"open_modal","value":"script_architect"|"quality_audit"|"youtube_packager"}',
    'SADECE geçerli JSON döndür: {"actions":[...],"warningTr":"opsiyonel kısa Türkçe uyarı"}',
    'Uygun aksiyon yoksa {"actions":[],"warningTr":"kısa açıklama"} döndür.',
  ].join('\n');

  const userPrompt = `Yönetmen komutu:\n"""\n${command.trim().slice(0, DIRECTOR_COMMAND_MAX_CHARS)}\n"""`;
  return { systemInstruction, userPrompt };
}

export async function interpretDirectorCommand(
  input: InterpretDirectorCommandInput,
): Promise<DirectorInterpretResult> {
  const command = String(input.command || '').trim().slice(0, DIRECTOR_COMMAND_MAX_CHARS);
  if (!command) {
    return {
      source: 'local',
      actions: [],
      summaryTr: 'Lütfen bir Türkçe komut yazın.',
      rejectedCount: 0,
    };
  }

  // Layer 0 + Layer 1: Safety block & 0-quota local Turkish parser
  const localResult = parseDirectorCommandLocal(command);
  if (localResult.source === 'blocked') {
    return localResult;
  }
  if (localResult.actions.length > 0) {
    return localResult;
  }

  // Layer 2: Optional LLM resolver (strict allowFlashFallback: false, 30s timeout, 400 maxTokens)
  if (!input.llmInvoker) {
    return {
      source: 'local',
      actions: [],
      summaryTr: 'Bu komut yerel çözücüyle eşleşmedi.',
      warningTr:
        'Örnek: "Bölüm duraklamasını 4 saniye yap, atmosferi belirgin yap ve introyu kanca sonrasına al" veya "Kalite denetimini aç".',
      rejectedCount: 0,
    };
  }

  const { systemInstruction, userPrompt } = buildDirectorAssistantLlmPrompt(command);
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), DIRECTOR_ASSISTANT_TIMEOUT_MS);
  const onParentAbort = () => timeoutController.abort();
  if (input.signal) {
    if (input.signal.aborted) timeoutController.abort();
    else input.signal.addEventListener('abort', onParentAbort, { once: true });
  }

  try {
    const response = await input.llmInvoker({
      systemInstruction,
      userPrompt,
      maxTokens: DIRECTOR_ASSISTANT_MAX_TOKENS,
      timeoutMs: DIRECTOR_ASSISTANT_TIMEOUT_MS,
      allowFlashFallback: DIRECTOR_ASSISTANT_ALLOW_FLASH_FALLBACK,
      signal: timeoutController.signal,
    });

    const parsed = extractJsonObject(response.text);
    const { valid, rejectedCount } = sanitizeDirectorActions(parsed?.actions);
    const modelWarning =
      typeof parsed?.warningTr === 'string' && parsed.warningTr.trim()
        ? parsed.warningTr.trim().slice(0, 260)
        : undefined;

    let warningTr = modelWarning;
    if (rejectedCount > 0) {
      const rejectNote = `Güvenlik filtresi whitelist dışındaki ${rejectedCount} geçersiz/yasaklı aksiyonu reddetti.`;
      warningTr = warningTr ? `${warningTr} ${rejectNote}` : rejectNote;
    }

    return {
      source: 'llm',
      actions: valid,
      summaryTr: buildActionsSummaryTr(valid),
      warningTr,
      rejectedCount,
      modelUsed: response.modelUsed,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      source: 'llm',
      actions: [],
      summaryTr: 'Komut YZ çözücü ile yorumlanamadı.',
      warningTr: `YZ çözücü yanıt vermedi (${message.slice(0, 140)}). Doğrudan ayar adını yazarak 0-kota yerel çözücüyü kullanabilirsiniz.`,
      rejectedCount: 0,
    };
  } finally {
    clearTimeout(timer);
    if (input.signal) {
      input.signal.removeEventListener('abort', onParentAbort);
    }
  }
}
