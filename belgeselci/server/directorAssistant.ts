export type ChapterPauseValue = 0 | 2 | 3 | 4 | 5;
export type AtmosphereFxValue = 'off' | 'subtle' | 'vivid';
export type IntroPlacementValue = 'start' | 'after_hook';
export type NavigateStepValue = 1 | 2 | 3;
export type OpenModalValue = 'script_architect' | 'quality_audit' | 'youtube_packager';

export type DirectorVfxProfile =
  | 'lightning'
  | 'rain'
  | 'smoke'
  | 'embers'
  | 'mist_wind'
  | 'god_rays';

export type DirectorAction =
  | { type: 'set_chapter_pause'; value: ChapterPauseValue }
  | { type: 'set_atmosphere_fx'; value: AtmosphereFxValue }
  | { type: 'set_intro_placement'; value: IntroPlacementValue }
  | { type: 'set_ambience_audio'; value: boolean }
  | { type: 'set_micro_sfx'; value: boolean }
  | { type: 'navigate_step'; value: NavigateStepValue }
  | { type: 'open_modal'; value: OpenModalValue }
  | { type: 'set_sfx_default_db'; path: string; volumeDb: number; labelTr?: string }
  | { type: 'batch_scene_sfx_db'; target: string; volumeDb: number; labelTr?: string }
  | { type: 'batch_scene_sfx_mute'; target: string; mute: boolean; labelTr?: string }
  | { type: 'batch_scene_sfx_remove'; target: string; labelTr?: string }
  | { type: 'batch_scene_vfx_remove'; profile: DirectorVfxProfile; labelTr?: string }
  | { type: 'clear_all_project_sfx' }
  | { type: 'clear_all_project_vfx' };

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
  /** Optional relative paths inside `sfx-library/` (e.g. `ambience/sea.mp3`, `thunder_lightning/thunder_crack_rumble.mp3`) */
  availableSfxFiles?: string[];
}

export interface ParseDirectorLocalOptions {
  availableSfxFiles?: string[];
}

export const DIRECTOR_ASSISTANT_ALLOW_FLASH_FALLBACK = false as const;
export const DIRECTOR_ASSISTANT_TIMEOUT_MS = 30_000;
export const DIRECTOR_ASSISTANT_MAX_TOKENS = 400;
export const DIRECTOR_COMMAND_MAX_CHARS = 500;
export const DIRECTOR_SFX_MIN_DB = -40;
export const DIRECTOR_SFX_MAX_DB = 0;

const VALID_CHAPTER_PAUSE: ReadonlySet<number> = new Set([0, 2, 3, 4, 5]);
const VALID_ATMOSPHERE_FX: ReadonlySet<string> = new Set(['off', 'subtle', 'vivid']);
const VALID_INTRO_PLACEMENT: ReadonlySet<string> = new Set(['start', 'after_hook']);
const VALID_NAVIGATE_STEP: ReadonlySet<number> = new Set([1, 2, 3]);
const VALID_OPEN_MODAL: ReadonlySet<string> = new Set([
  'script_architect',
  'quality_audit',
  'youtube_packager',
]);

interface SfxAliasSpec {
  id: string;
  defaultPath: string;
  labelTr: string;
  matchTokens: readonly string[];
  fileHintTokens: readonly string[];
}

const SFX_ALIAS_CATALOG: readonly SfxAliasSpec[] = [
  {
    id: 'sea',
    defaultPath: 'ambience/sea.mp3',
    labelTr: 'Deniz Ambiyans (ambience/sea.mp3)',
    matchTokens: [
      'ambiance sea',
      'ambience sea',
      'ambiyans sea',
      'ambiyans deniz',
      'deniz ambiyans',
      'deniz ambiyansi',
      'deniz',
      'okyanus',
      'dalga',
      'dalgalar',
      'sea',
      'ocean',
      'waves',
    ],
    fileHintTokens: ['sea', 'ocean', 'wave', 'deniz'],
  },
  {
    id: 'river',
    defaultPath: 'ambience/river.mp3',
    labelTr: 'Nehir / Su (ambience/river.mp3)',
    matchTokens: [
      'nehir su',
      'nehir',
      'irmak',
      'akarsu',
      'selale',
      'water river',
      'river',
      'stream',
      'waterfall',
      'su',
      'water',
    ],
    fileHintTokens: ['river', 'water', 'stream', 'nehir'],
  },
  {
    id: 'thunder',
    defaultPath: 'thunder_lightning/thunder_crack_rumble.mp3',
    labelTr: 'Gök Gürültüsü / Şimşek (thunder_lightning/thunder_crack_rumble.mp3)',
    matchTokens: [
      'thunder crack rumble',
      'thunder lightning',
      'gok gurultusu',
      'gok gurultu',
      'gokgurultusu',
      'gok gurultuleri',
      'simsek',
      'yildirim',
      'thunder',
      'lightning',
    ],
    fileHintTokens: ['thunder', 'lightning', 'gokgurultu', 'simsek'],
  },
  {
    id: 'fire',
    defaultPath: 'ambience/fire.mp3',
    labelTr: 'Ateş / Meşale (ambience/fire.mp3)',
    matchTokens: [
      'fire crackle',
      'ambiance fire',
      'ambience fire',
      'ambiyans ates',
      'ates ambiyans',
      'ates',
      'alev',
      'mesale',
      'koz',
      'yangin',
      'fire',
      'flame',
      'torch',
      'campfire',
    ],
    fileHintTokens: ['fire', 'flame', 'torch', 'ates'],
  },
  {
    id: 'rain',
    defaultPath: 'ambience/rain.mp3',
    labelTr: 'Yağmur (ambience/rain.mp3)',
    matchTokens: [
      'ambiance rain',
      'ambience rain',
      'ambiyans yagmur',
      'yagmur',
      'saganak',
      'rain',
      'rainfall',
      'downpour',
      'firtina',
      'storm',
    ],
    fileHintTokens: ['rain', 'yagmur', 'storm'],
  },
  {
    id: 'wind',
    defaultPath: 'ambience/wind.mp3',
    labelTr: 'Rüzgar (ambience/wind.mp3)',
    matchTokens: [
      'wind desert',
      'ambiance wind',
      'ambience wind',
      'ambiyans ruzgar',
      'col ruzgari',
      'ruzgar',
      'wind',
      'sandstorm',
      'gale',
    ],
    fileHintTokens: ['wind', 'ruzgar', 'sandstorm'],
  },
  {
    id: 'temple',
    defaultPath: 'ambience/temple.mp3',
    labelTr: 'Tapınak Ambiyansı (ambience/temple.mp3)',
    matchTokens: [
      'temple ambience',
      'tapinak',
      'mabed',
      'mabet',
      'temple',
      'sanctuary',
      'shrine',
    ],
    fileHintTokens: ['temple', 'tapinak', 'sanctuary'],
  },
  {
    id: 'crowd',
    defaultPath: 'ambience/crowd.mp3',
    labelTr: 'Kalabalık / Ayin (ambience/crowd.mp3)',
    matchTokens: [
      'crowd ritual',
      'kalabalik',
      'ayin',
      'ritual',
      'crowd',
    ],
    fileHintTokens: ['crowd', 'kalabalik', 'ritual'],
  },
  {
    id: 'vulture',
    defaultPath: 'vulture_hawk/vulture.mp3',
    labelTr: 'Akbaba / Şahin (vulture_hawk/vulture.mp3)',
    matchTokens: [
      'vulture hawk',
      'akbaba',
      'sahin',
      'kartal',
      'vulture',
      'hawk',
      'eagle',
    ],
    fileHintTokens: ['vulture', 'hawk', 'eagle', 'akbaba'],
  },
  {
    id: 'horses',
    defaultPath: 'horses_caravan/horses.mp3',
    labelTr: 'At / Kervan (horses_caravan/horses.mp3)',
    matchTokens: [
      'horses caravan',
      'at nali',
      'suvari',
      'kervan',
      'horses',
      'horse',
      'caravan',
      'gallop',
    ],
    fileHintTokens: ['horse', 'caravan', 'gallop'],
  },
  {
    id: 'battle',
    defaultPath: 'battle_clash/battle.mp3',
    labelTr: 'Savaş / Kılıç (battle_clash/battle.mp3)',
    matchTokens: [
      'battle clash',
      'savas',
      'kilic',
      'battle',
      'sword',
    ],
    fileHintTokens: ['battle', 'sword', 'clash'],
  },
  {
    id: 'footsteps',
    defaultPath: 'footsteps_stone/footsteps.mp3',
    labelTr: 'Ayak Sesi (footsteps_stone/footsteps.mp3)',
    matchTokens: [
      'footsteps stone',
      'ayak sesi',
      'ayak',
      'adim',
      'footsteps',
      'footstep',
    ],
    fileHintTokens: ['footstep', 'ayak'],
  },
  {
    id: 'birds',
    defaultPath: 'birds_ambient/birds.mp3',
    labelTr: 'Kuş Sesleri (birds_ambient/birds.mp3)',
    matchTokens: [
      'birds ambient',
      'kus',
      'kuslar',
      'birds',
      'bird',
    ],
    fileHintTokens: ['bird', 'kus'],
  },
  {
    id: 'stone_chisel',
    defaultPath: 'stone_chisel/stone_chisel.mp3',
    labelTr: 'Taş Keski (stone_chisel/stone_chisel.mp3)',
    matchTokens: [
      'stone chisel',
      'tas keski',
      'keski',
      'chisel',
    ],
    fileHintTokens: ['chisel', 'stone'],
  },
  {
    id: 'page_turn',
    defaultPath: 'page_turn/page_turn.mp3',
    labelTr: 'Sayfa Çevirme (page_turn/page_turn.mp3)',
    matchTokens: [
      'page turn',
      'sayfa',
      'page',
    ],
    fileHintTokens: ['page'],
  },
  {
    id: 'whoosh',
    defaultPath: 'whoosh_reveal/whoosh.mp3',
    labelTr: 'Geçiş Whoosh (whoosh_reveal/whoosh.mp3)',
    matchTokens: [
      'whoosh reveal',
      'whoosh',
    ],
    fileHintTokens: ['whoosh'],
  },
  {
    id: 'heartbeat',
    defaultPath: 'heartbeat_tension/heartbeat.mp3',
    labelTr: 'Kalp Atışı (heartbeat_tension/heartbeat.mp3)',
    matchTokens: [
      'heartbeat tension',
      'kalp atisi',
      'nabiz',
      'heartbeat',
    ],
    fileHintTokens: ['heartbeat'],
  },
];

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

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isSafeRelativeSfxPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!trimmed || trimmed.includes('\0') || trimmed.length > 260) return null;
  if (/^[a-zA-Z]:/.test(trimmed) || /^https?:/i.test(trimmed)) return null;
  const parts = trimmed.split('/').filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === '..' || p === '.' || p.startsWith('.'))) {
    return null;
  }
  if (!/\.(?:mp3|wav|ogg|m4a|flac|aac)$/i.test(parts[parts.length - 1])) return null;
  return parts.join('/');
}

function isSafeSfxTargetToken(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!trimmed || trimmed.includes('\0') || trimmed.length > 260) return null;
  if (/^[a-zA-Z]:/.test(trimmed) || /^https?:/i.test(trimmed) || trimmed.includes('..')) {
    return null;
  }
  return trimmed;
}

function isValidSfxDb(val: unknown): val is number {
  return (
    typeof val === 'number' &&
    Number.isFinite(val) &&
    val >= DIRECTOR_SFX_MIN_DB &&
    val <= DIRECTOR_SFX_MAX_DB
  );
}

export interface BlockedCommandCheck {
  blocked: boolean;
  reasonTr?: string;
}

const DESTRUCTIVE_VERB_RE =
  /\b(sil|silin|silinsin|sifirla|sifirlansin|temizle|temizlensin|yok\s+et|bosalt|formatla|kaldir|ucur|resetle|reset|delete|remove|wipe|purge|destroy)\b/;

const DESTRUCTIVE_TARGET_RE =
  /\b(proje|projeyi|projeleri|medya|medyayi|medyalari|medyalar|dosya|dosyayi|dosyalari|sahne|sahneleri|plan|plani|timeline|zaman\s+cizelgesi|kutuphane|kutuphaneyi|arsiv|arsivi|klasor|klasoru|verileri|kayitlari|hepsini|tumunu|her\s+seyi|tum\s+medya|tum\s+dosya|tum\s+sahne)\b/;

const NON_EFFECT_DANGEROUS_TARGET_RE =
  /\b(proje|projeyi|projeleri|medya|medyayi|medyalari|medyalar|dosya|dosyayi|dosyalari|plan|plani|timeline|zaman\s+cizelgesi|kutuphane|kutuphaneyi|arsiv|arsivi|klasor|klasoru|verileri|kayitlari|sahneleri\s+sil|tum\s+sahne(?:yi|leri)\s+(?:sil|kaldir|temizle))\b/;

const EFFECT_SAFE_TARGET_RE =
  /\b(sfx\w*|ses\w*|gorsel\s+efekt\w*|gorsel\w*\s+efekt\w*|vfx\w*|efekt\w*|atmosfer\w*|simsek\w*|yagmur\w*|duman\w*|koz\w*|kivilcim\w*|sis\w*|ruzgar\w*|gunes\s+huzme\w*|temple\w*|tapinak\w*)\b/;

const UNCONFIRMED_RENDER_START_RE =
  /\b((renderi?|render|disa\s+aktarimi|exportu?|final\s+videoyu|videoyu)\s+(baslat|baslasin|et|al|uret|cikar|yap|calistir)|(baslat|calistir)\s+(renderi?|render|exportu?)|hemen\s+render|otomatik\s+render)\b/;

const SAFE_RENDER_NAVIGATION_RE =
  /\b(render|disa\s+aktar\w*|export)\s+(ekran\w*|sayfa\w*|sekme\w*|adim\w*|bolum\w*)\s*(ac|git|gec|don|goster)?\b/;

export function detectBlockedDirectorCommand(command: string): BlockedCommandCheck {
  const norm = normalizeTurkish(command);
  if (!norm) return { blocked: false };

  // Safe setting phrases that use "sifirla" / "kaldir" / "kapat" exclusively for chapter pause or effects
  const isPureChapterPauseZero =
    /\b(bolum\s+duraklama\w*|duraklama\w*|nefes\s+duraklama\w*)\b/.test(norm) &&
    !DESTRUCTIVE_TARGET_RE.test(norm);

  const isPureEffectsRemoval =
    EFFECT_SAFE_TARGET_RE.test(norm) && !NON_EFFECT_DANGEROUS_TARGET_RE.test(norm);

  if (
    !isPureChapterPauseZero &&
    !isPureEffectsRemoval &&
    DESTRUCTIVE_VERB_RE.test(norm) &&
    DESTRUCTIVE_TARGET_RE.test(norm)
  ) {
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

// ---------------------------------------------------------------------------
// v5.0.8: Deterministic 0-Quota SFX Default & Batch Scene SFX dB / Mute Parser
// ---------------------------------------------------------------------------

interface ResolvedSfxTarget {
  path: string;
  targetKey: string;
  labelTr: string;
  matchedFromDisk?: boolean;
  aliasId?: string;
}

interface VfxAliasSpec {
  profile: DirectorVfxProfile;
  labelTr: string;
  matchTokens: string[];
}

const VALID_DIRECTOR_VFX_PROFILES = new Set<string>([
  'lightning',
  'rain',
  'smoke',
  'embers',
  'mist_wind',
  'god_rays',
]);

const VFX_ALIAS_CATALOG: VfxAliasSpec[] = [
  {
    profile: 'lightning',
    labelTr: 'Şimşek',
    matchTokens: ['simsek', 'yildirim', 'lightning'],
  },
  {
    profile: 'rain',
    labelTr: 'Yağmur',
    matchTokens: ['yagmur', 'saganak', 'rain', 'rainfall'],
  },
  {
    profile: 'smoke',
    labelTr: 'Duman',
    matchTokens: ['duman', 'buhur', 'tutsu', 'smoke', 'incense'],
  },
  {
    profile: 'embers',
    labelTr: 'Köz / Kıvılcım',
    matchTokens: ['kivilcim', 'koz', 'embers', 'ember', 'spark', 'cinder'],
  },
  {
    profile: 'mist_wind',
    labelTr: 'Sis & Rüzgar',
    matchTokens: ['sis ruzgar', 'sis', 'mist wind', 'mist', 'fog', 'puslu'],
  },
  {
    profile: 'god_rays',
    labelTr: 'Güneş Hüzmesi',
    matchTokens: ['gunes huzme', 'gok isig', 'isik huzme', 'god rays', 'god_rays', 'sunbeams'],
  },
];

function extractDbNumberFromClause(clause: string): { found: boolean; value: number | null; outOfRange?: number } {
  // Match negative numbers like "-18", "-18'e", "-18 db", "-18dB", "-25.0", or explicit "+5 dB" / "5 db"
  const signedMatch = clause.match(
    /(?:^|[\s,(])([+-]\s*\d+(?:[.,]\d+)?)\s*(?:['’]?(?:e|a|ye|ya|de|da|te|ta)\b|db\b|desibel\b)?/i,
  );
  if (signedMatch) {
    const num = Number(signedMatch[1].replace(/\s+/g, '').replace(',', '.'));
    if (Number.isFinite(num)) {
      const rounded = Math.round(num);
      if (rounded < DIRECTOR_SFX_MIN_DB || rounded > DIRECTOR_SFX_MAX_DB) {
        return { found: true, value: null, outOfRange: rounded };
      }
      return { found: true, value: rounded };
    }
  }

  // Match unsigned number explicitly accompanied by "db" / "desibel" (e.g. "0 dB" or "5 dB")
  const explicitDbMatch = clause.match(/\b(\d+(?:[.,]\d+)?)\s*(?:db|desibel)\b/i);
  if (explicitDbMatch) {
    const num = Number(explicitDbMatch[1].replace(',', '.'));
    if (Number.isFinite(num)) {
      const rounded = Math.round(num);
      if (rounded < DIRECTOR_SFX_MIN_DB || rounded > DIRECTOR_SFX_MAX_DB) {
        return { found: true, value: null, outOfRange: rounded };
      }
      return { found: true, value: rounded };
    }
  }

  return { found: false, value: null };
}

function matchFileInAvailableList(
  availableSfxFiles: readonly string[],
  spec: SfxAliasSpec,
  preferAmbience: boolean,
): string | null {
  if (!availableSfxFiles || availableSfxFiles.length === 0) return null;
  const normalized = availableSfxFiles
    .map((p) => ({ raw: p, norm: p.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase() }))
    .filter((x) => x.norm.length > 0);

  const exactDefault = normalized.find((x) => x.norm === spec.defaultPath.toLowerCase());
  if (exactDefault) return exactDefault.raw;

  const candidates = normalized.filter((x) => {
    const folded = x.norm.replace(/[^a-z0-9]+/g, ' ');
    return spec.fileHintTokens.some((tok) => new RegExp(`\\b${escapeRegExp(tok)}`).test(folded));
  });
  if (candidates.length === 0) return null;

  if (preferAmbience) {
    const amb = candidates.find((c) => c.norm.startsWith('ambience/'));
    if (amb) return amb.raw;
  } else {
    const nonAmb = candidates.find((c) => !c.norm.startsWith('ambience/'));
    if (nonAmb) return nonAmb.raw;
  }
  return candidates[0].raw;
}

function resolveSfxTargetFromClause(
  clause: string,
  availableSfxFiles?: readonly string[],
): ResolvedSfxTarget | null {
  const cleanClause = clause
    .replace(/['’]/g, ' ')
    .replace(/[/\\]+/g, ' ')
    .replace(/[^a-z0-9._\s-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // 1) Explicit relative audio path in command (e.g. "ambience/sea.mp3" or "thunder_crack_rumble.mp3")
  const rawPathMatch = clause.match(/([a-z0-9_-]+(?:\/[a-z0-9_.-]+)?\.(?:mp3|wav|ogg|m4a|flac|aac))/i);
  if (rawPathMatch) {
    const rawRel = rawPathMatch[1].replace(/\\/g, '/').replace(/^\/+/, '');
    if (availableSfxFiles && availableSfxFiles.length > 0) {
      const exact = availableSfxFiles.find(
        (f) => f.toLowerCase() === rawRel.toLowerCase() || f.toLowerCase().endsWith(`/${rawRel.toLowerCase()}`),
      );
      if (exact) {
        return { path: exact, targetKey: exact, labelTr: exact };
      }
    }
    const safePath = isSafeRelativeSfxPath(rawRel);
    if (safePath) {
      return { path: safePath, targetKey: safePath, labelTr: safePath };
    }
  }

  // 2) Direct match against available files on disk by folder+stem or stem token
  const preferAmbience = /\b(ambiance|ambience|ambiyans)\b/.test(cleanClause);
  if (availableSfxFiles && availableSfxFiles.length > 0) {
    let bestFile: { raw: string; score: number } | null = null;
    for (const rawFile of availableSfxFiles) {
      const normFile = rawFile.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
      const stem = normFile.replace(/^.*\//, '').replace(/\.[^.]+$/, '');
      const folder = normFile.includes('/') ? normFile.split('/')[0] : '';
      const stemWords = stem.split(/[_-]+/).filter((w) => w.length >= 3);
      if (stemWords.length === 0) continue;

      let score = 0;
      const stemPhrase = stemWords.join(' ');
      if (stemPhrase.length >= 3 && new RegExp(`\\b${escapeRegExp(stemPhrase)}\\b`).test(cleanClause)) {
        score += 12 + stemPhrase.length;
      } else {
        for (const w of stemWords) {
          if (new RegExp(`\\b${escapeRegExp(w)}\\b`).test(cleanClause)) {
            score += 4 + w.length;
          }
        }
      }
      if (score > 0 && folder) {
        if (folder === 'ambience' && preferAmbience) score += 6;
        else if (new RegExp(`\\b${escapeRegExp(folder.replace(/_/g, ' '))}\\b`).test(cleanClause)) score += 5;
      }
      if (score > 0 && (!bestFile || score > bestFile.score)) {
        bestFile = { raw: rawFile, score };
      }
    }
    if (bestFile && bestFile.score >= 7) {
      return {
        path: bestFile.raw,
        targetKey: bestFile.raw,
        labelTr: bestFile.raw,
        matchedFromDisk: true,
      };
    }
  }

  // 3) Rich Turkish + English SFX Alias Catalog
  let bestSpec: { spec: SfxAliasSpec; score: number } | null = null;
  for (const spec of SFX_ALIAS_CATALOG) {
    for (const token of spec.matchTokens) {
      const re =
        token.length <= 2
          ? new RegExp(`(?:^|\\s)${escapeRegExp(token)}(?=$|\\s)`)
          : new RegExp(`(?:^|\\s)${escapeRegExp(token)}(?:\\w*)(?=$|\\s)`);
      if (re.test(cleanClause)) {
        const score = token.includes(' ') ? 20 + token.length : 5 + token.length;
        if (!bestSpec || score > bestSpec.score) {
          bestSpec = { spec, score };
        }
      }
    }
  }

  if (bestSpec) {
    const matchedDisk =
      availableSfxFiles && availableSfxFiles.length > 0
        ? matchFileInAvailableList(availableSfxFiles, bestSpec.spec, preferAmbience)
        : null;
    const resolvedPath = matchedDisk || bestSpec.spec.defaultPath;
    return {
      path: resolvedPath,
      targetKey: matchedDisk || bestSpec.spec.id,
      labelTr: matchedDisk ? `${bestSpec.spec.labelTr.split('(')[0].trim()} (${matchedDisk})` : bestSpec.spec.labelTr,
      matchedFromDisk: Boolean(matchedDisk),
      aliasId: bestSpec.spec.id,
    };
  }

  return null;
}

function resolveVfxTargetFromClause(clause: string): VfxAliasSpec | null {
  const cleanClause = clause
    .replace(/['’]/g, ' ')
    .replace(/[_/\\-]+/g, ' ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let best: { spec: VfxAliasSpec; score: number } | null = null;
  for (const spec of VFX_ALIAS_CATALOG) {
    for (const token of spec.matchTokens) {
      const re = new RegExp(`(?:^|\\s)${escapeRegExp(token)}(?:\\w*)(?=$|\\s)`);
      if (re.test(cleanClause)) {
        const score = token.includes(' ') ? 20 + token.length : 6 + token.length;
        if (!best || score > best.score) {
          best = { spec, score };
        }
      }
    }
  }
  return best?.spec ?? null;
}

function extractBulkEffectsCommand(
  clause: string,
  availableSfxFiles?: readonly string[],
): DirectorAction | null {
  const wantsRemove =
    /\b(kaldir\w*|sil\w*|temizle\w*|cikar\w*|bosalt\w*|sifirla\w*|remove|clear|delete)\b/.test(clause);
  if (!wantsRemove) return null;

  const mentionsVfx =
    /\b(gorsel\s+efekt\w*|gorsel\w*\s+efekt\w*|vfx\w*|atmosfer\s+efekt\w*)\b/.test(clause);
  const mentionsSfx =
    /\b(ses\s+efekt\w*|sesler\w*|sesi\w*|sfx\w*|audio|\.(?:mp3|wav|ogg|m4a|flac|aac))\b/.test(clause);
  const mentionsGenericEffects = /\befekt\w*\b/.test(clause);
  const dbInfo = extractDbNumberFromClause(clause);
  if (dbInfo.found) return null;

  const vfxSpec = resolveVfxTargetFromClause(clause);
  if (vfxSpec && (mentionsVfx || (!mentionsSfx && mentionsGenericEffects && ['lightning', 'smoke', 'embers', 'mist_wind', 'god_rays'].includes(vfxSpec.profile)))) {
    return {
      type: 'batch_scene_vfx_remove',
      profile: vfxSpec.profile,
      labelTr: vfxSpec.labelTr,
    };
  }

  const sfxTarget = resolveSfxTargetFromClause(clause, availableSfxFiles);
  if (sfxTarget && !mentionsVfx) {
    return {
      type: 'batch_scene_sfx_remove',
      target: sfxTarget.matchedFromDisk ? sfxTarget.path : sfxTarget.targetKey || sfxTarget.path,
      labelTr: sfxTarget.labelTr,
    };
  }

  if (mentionsVfx && !vfxSpec) {
    return { type: 'clear_all_project_vfx' };
  }

  if (mentionsSfx && !sfxTarget) {
    return { type: 'clear_all_project_sfx' };
  }

  return null;
}

interface ExtractedSfxCommandResult {
  action?: DirectorAction;
  warningTr?: string;
  blocked?: boolean;
  recognizedSfxIntent: boolean;
}

function extractSfxCommand(
  clause: string,
  availableSfxFiles?: readonly string[],
): ExtractedSfxCommandResult {
  const mentionsSfxOrSound =
    /\b(sfx\w*|ses\w*|desibel\w*|db\b|varsayilan\w*|default\w*|ambiance|ambience|ambiyans\w*)\b/.test(
      clause,
    );
  const wantsMute = /\b(sustur\w*|sessize\s+al\w*|mute|kapat\w*)\b/.test(clause);
  const wantsUnmute = /\b(unmute|sesini\s+ac\w*|susturmayi\s+kaldir\w*)\b/.test(clause);
  const dbInfo = extractDbNumberFromClause(clause);

  const wantsDefault = /\b(varsayilan\w*|default\w*|kalici|gelecek\s+proje\w*)\b/.test(clause);
  const wantsBatchScenes =
    /\b(tum|butun|hepsi\w*|sahneler\w*|sahnedeki|projedeki|bu\s+projede\w*)\b/.test(clause);

  const target = resolveSfxTargetFromClause(clause, availableSfxFiles);

  // If user didn't mention a specific SFX target, check if they explicitly wrote an SFX default/dB command with an unknown SFX name
  if (!target) {
    const explicitUnknownSfxIntent =
      (mentionsSfxOrSound && (wantsDefault || dbInfo.found)) &&
      !/\b(bolum\s+durakla\w*|atmosfer\w*|intro\w*|mikro\s*sfx\w*|micro\s*sfx\w*|ortam\s+ses\w*)\b/.test(
        clause,
      );
    if (explicitUnknownSfxIntent) {
      if (dbInfo.outOfRange !== undefined) {
        return {
          recognizedSfxIntent: true,
          blocked: true,
          warningTr: `Güvenlik sınırı: SFX ses seviyesi ${DIRECTOR_SFX_MIN_DB} ile ${DIRECTOR_SFX_MAX_DB} dB arasında olmalıdır (${dbInfo.outOfRange} dB geçersiz).`,
        };
      }
      const sampleList =
        availableSfxFiles && availableSfxFiles.length > 0
          ? availableSfxFiles.slice(0, 8).join(', ')
          : 'ambience/sea.mp3, ambience/fire.mp3, ambience/rain.mp3, ambience/wind.mp3, thunder_lightning/thunder_crack_rumble.mp3';
      return {
        recognizedSfxIntent: true,
        warningTr: `Belirtilen SFX dosyası kütüphanede bulunamadı. Mevcut SFX örnekleri: ${sampleList}`,
      };
    }
    return { recognizedSfxIntent: false };
  }

  // Case A: Out-of-bounds dB guard (-40..0 dB)
  if (dbInfo.found && dbInfo.outOfRange !== undefined) {
    return {
      recognizedSfxIntent: true,
      blocked: true,
      warningTr: `Güvenlik sınırı: SFX ses seviyesi ${DIRECTOR_SFX_MIN_DB} ile ${DIRECTOR_SFX_MAX_DB} dB arasında olmalıdır (${dbInfo.outOfRange} dB geçersiz).`,
    };
  }

  const wantsRemove =
    /\b(kaldir\w*|sil\w*|temizle\w*|cikar\w*|remove|clear|delete)\b/.test(clause);
  const mentionsVfx =
    /\b(gorsel\s+efekt\w*|vfx\w*|atmosfer\s+efekt\w*)\b/.test(clause);
  if (mentionsVfx && !mentionsSfxOrSound) {
    return { recognizedSfxIntent: false };
  }

  if (wantsRemove && !dbInfo.found) {
    return {
      recognizedSfxIntent: true,
      action: {
        type: 'batch_scene_sfx_remove',
        target: target.matchedFromDisk ? target.path : target.targetKey || target.path,
        labelTr: target.labelTr,
      },
    };
  }

  if ((wantsMute || wantsUnmute) && !dbInfo.found) {
    return {
      recognizedSfxIntent: true,
      action: {
        type: 'batch_scene_sfx_mute',
        target: target.targetKey,
        mute: wantsMute && !wantsUnmute,
        labelTr: target.labelTr,
      },
    };
  }

  // Case C: dB level specified
  if (dbInfo.found && dbInfo.value !== null) {
    // Batch all scenes in current project when explicitly targeting "tüm/bütün/sahnelerdeki" and NOT "varsayılan"
    if (wantsBatchScenes && !wantsDefault) {
      return {
        recognizedSfxIntent: true,
        action: {
          type: 'batch_scene_sfx_db',
          target: target.targetKey,
          volumeDb: dbInfo.value,
          labelTr: target.labelTr,
        },
      };
    }

    // Default SFX level in `sfx-library/user_sfx_defaults.json`
    return {
      recognizedSfxIntent: true,
      action: {
        type: 'set_sfx_default_db',
        path: target.path,
        volumeDb: dbInfo.value,
        labelTr: target.labelTr,
      },
    };
  }

  return { recognizedSfxIntent: false };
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
    case 'set_sfx_default_db':
      return `SFX varsayılan ses seviyesi güncellendi: ${action.path} → ${action.volumeDb} dB`;
    case 'batch_scene_sfx_db':
      return `Projedeki eşleşen sahne SFX sesleri (${action.target}) ${action.volumeDb} dB yapıldı`;
    case 'batch_scene_sfx_mute':
      return action.mute
        ? `Projedeki eşleşen sahne SFX sesleri (${action.target}) susturuldu`
        : `Projedeki eşleşen sahne SFX sesleri (${action.target}) açıldı`;
    case 'batch_scene_sfx_remove':
      return `Projedeki eşleşen sahne sesleri (${action.target}) tüm sahnelerden kaldırıldı`;
    case 'batch_scene_vfx_remove':
      return `Projedeki görsel efekt (${action.labelTr || action.profile}) tüm sahnelerden kaldırıldı`;
    case 'clear_all_project_sfx':
      return 'Projedeki tüm ses efektleri temizlendi';
    case 'clear_all_project_vfx':
      return 'Projedeki tüm görsel efektler temizlendi';
  }
}

export function buildActionsSummaryTr(actions: DirectorAction[]): string {
  if (actions.length === 0) {
    return 'Komuttan uygulanabilir bir ayar veya gezinti aksiyonu çıkarılamadı.';
  }
  return actions.map((a) => describeDirectorActionTr(a)).join(' • ');
}

export function parseDirectorCommandLocal(
  command: string,
  options?: ParseDirectorLocalOptions,
): DirectorInterpretResult {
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
  const byKey = new Map<string, DirectorAction>();
  let sfxWarningTr: string | undefined;
  let sfxBlocked = false;

  const scanClause = (clause: string) => {
    const bulkAct = extractBulkEffectsCommand(clause, options?.availableSfxFiles);
    if (bulkAct) {
      const bulkKey =
        bulkAct.type === 'batch_scene_sfx_remove'
          ? `batch_scene_sfx_remove:${bulkAct.target}`
          : bulkAct.type === 'batch_scene_vfx_remove'
            ? `batch_scene_vfx_remove:${bulkAct.profile}`
            : bulkAct.type;
      byKey.set(bulkKey, bulkAct);
      return;
    }

    const sfxRes = extractSfxCommand(clause, options?.availableSfxFiles);
    if (sfxRes.blocked) {
      sfxBlocked = true;
      sfxWarningTr = sfxRes.warningTr;
      return;
    }
    if (sfxRes.action) {
      const actionKey =
        sfxRes.action.type === 'set_sfx_default_db'
          ? `set_sfx_default_db:${sfxRes.action.path}`
          : sfxRes.action.type === 'batch_scene_sfx_db'
            ? `batch_scene_sfx_db:${sfxRes.action.target}`
            : sfxRes.action.type === 'batch_scene_sfx_mute'
              ? `batch_scene_sfx_mute:${sfxRes.action.target}`
              : sfxRes.action.type;
      byKey.set(actionKey, sfxRes.action);
      return;
    }
    if (sfxRes.recognizedSfxIntent && sfxRes.warningTr) {
      sfxWarningTr = sfxRes.warningTr;
    }

    const pause = extractChapterPause(clause);
    if (pause !== null) byKey.set('set_chapter_pause', { type: 'set_chapter_pause', value: pause });

    const fx = extractAtmosphereFx(clause);
    if (fx !== null) byKey.set('set_atmosphere_fx', { type: 'set_atmosphere_fx', value: fx });

    const intro = extractIntroPlacement(clause);
    if (intro !== null) byKey.set('set_intro_placement', { type: 'set_intro_placement', value: intro });

    const ambience = extractAmbienceAudio(clause);
    if (ambience !== null) {
      byKey.set('set_ambience_audio', { type: 'set_ambience_audio', value: ambience });
    }

    const microSfx = extractMicroSfx(clause);
    if (microSfx !== null) {
      byKey.set('set_micro_sfx', { type: 'set_micro_sfx', value: microSfx });
    }

    const modal = extractOpenModal(clause);
    if (modal !== null) byKey.set('open_modal', { type: 'open_modal', value: modal });

    const step = extractNavigateStep(clause);
    if (step !== null) byKey.set('navigate_step', { type: 'navigate_step', value: step });
  };

  for (const clause of clauses) {
    scanClause(clause);
  }
  if (byKey.size === 0 && !sfxBlocked && clauses.length > 1) {
    scanClause(norm);
  }

  if (sfxBlocked && byKey.size === 0) {
    return {
      source: 'blocked',
      actions: [],
      summaryTr: 'Güvenli aralık dışındaki SFX ses seviyesi engellendi.',
      warningTr: sfxWarningTr,
      rejectedCount: 0,
    };
  }

  const actions = Array.from(byKey.values());
  return {
    source: 'local',
    actions,
    summaryTr:
      actions.length > 0
        ? buildActionsSummaryTr(actions)
        : sfxWarningTr
          ? 'SFX dosyası eşleştirilemedi.'
          : buildActionsSummaryTr(actions),
    ...(sfxWarningTr ? { warningTr: sfxWarningTr } : {}),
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

  const byKey = new Map<string, DirectorAction>();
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
        byKey.set('set_chapter_pause', {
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
        byKey.set('set_atmosphere_fx', {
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
        byKey.set('set_intro_placement', {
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
        byKey.set('set_ambience_audio', {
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
        byKey.set('set_micro_sfx', {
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
        byKey.set('navigate_step', {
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
        byKey.set('open_modal', {
          type: 'open_modal',
          value: rawVal as OpenModalValue,
        });
      } else {
        rejectedCount += 1;
      }
      continue;
    }

    if (type === 'set_sfx_default_db') {
      const safePath = isSafeRelativeSfxPath(obj.path);
      const db = typeof obj.volumeDb === 'number' ? obj.volumeDb : Number(obj.volumeDb);
      if (safePath && isValidSfxDb(db)) {
        byKey.set(`set_sfx_default_db:${safePath}`, {
          type: 'set_sfx_default_db',
          path: safePath,
          volumeDb: Math.round(db),
          ...(typeof obj.labelTr === 'string' && obj.labelTr.trim()
            ? { labelTr: obj.labelTr.trim().slice(0, 120) }
            : {}),
        });
      } else {
        rejectedCount += 1;
      }
      continue;
    }

    if (type === 'batch_scene_sfx_db') {
      const target = isSafeSfxTargetToken(obj.target);
      const db = typeof obj.volumeDb === 'number' ? obj.volumeDb : Number(obj.volumeDb);
      if (target && isValidSfxDb(db)) {
        byKey.set(`batch_scene_sfx_db:${target}`, {
          type: 'batch_scene_sfx_db',
          target,
          volumeDb: Math.round(db),
          ...(typeof obj.labelTr === 'string' && obj.labelTr.trim()
            ? { labelTr: obj.labelTr.trim().slice(0, 120) }
            : {}),
        });
      } else {
        rejectedCount += 1;
      }
      continue;
    }

    if (type === 'batch_scene_sfx_mute') {
      const target = isSafeSfxTargetToken(obj.target);
      const mute = typeof obj.mute === 'boolean' ? obj.mute : null;
      if (target && mute !== null) {
        byKey.set(`batch_scene_sfx_mute:${target}`, {
          type: 'batch_scene_sfx_mute',
          target,
          mute,
          ...(typeof obj.labelTr === 'string' && obj.labelTr.trim()
            ? { labelTr: obj.labelTr.trim().slice(0, 120) }
            : {}),
        });
      } else {
        rejectedCount += 1;
      }
      continue;
    }

    if (type === 'batch_scene_sfx_remove') {
      const target = isSafeSfxTargetToken(obj.target);
      if (target) {
        byKey.set(`batch_scene_sfx_remove:${target}`, {
          type: 'batch_scene_sfx_remove',
          target,
          ...(typeof obj.labelTr === 'string' && obj.labelTr.trim()
            ? { labelTr: obj.labelTr.trim().slice(0, 120) }
            : {}),
        });
      } else {
        rejectedCount += 1;
      }
      continue;
    }

    if (type === 'batch_scene_vfx_remove') {
      const prof = typeof obj.profile === 'string' ? obj.profile.trim().toLowerCase() : '';
      if (VALID_DIRECTOR_VFX_PROFILES.has(prof)) {
        byKey.set(`batch_scene_vfx_remove:${prof}`, {
          type: 'batch_scene_vfx_remove',
          profile: prof as DirectorVfxProfile,
          ...(typeof obj.labelTr === 'string' && obj.labelTr.trim()
            ? { labelTr: obj.labelTr.trim().slice(0, 120) }
            : {}),
        });
      } else {
        rejectedCount += 1;
      }
      continue;
    }

    if (type === 'clear_all_project_sfx' || type === 'clear_all_project_vfx') {
      byKey.set(type, { type });
      continue;
    }

    rejectedCount += 1;
  }

  return {
    valid: Array.from(byKey.values()),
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

export function buildDirectorAssistantLlmPrompt(
  command: string,
  availableSfxFiles?: readonly string[],
): {
  systemInstruction: string;
  userPrompt: string;
} {
  const sfxHint =
    Array.isArray(availableSfxFiles) && availableSfxFiles.length > 0
      ? `Mevcut sfx-library dosyaları: ${availableSfxFiles.slice(0, 40).join(', ')}`
      : 'Standart sfx-library yolları: ambience/sea.mp3, ambience/fire.mp3, ambience/rain.mp3, ambience/wind.mp3, ambience/river.mp3, thunder_lightning/thunder_crack_rumble.mp3';

  const systemInstruction = [
    'Sen Belgesel Stüdyosu v2 için güvenli Yönetmen Komut Çözücüsüsün.',
    'Görevin: Kullanıcının Türkçe komutunu YALNIZCA aşağıdaki 10 güvenli aksiyona (JSON) çevirmek.',
    'KESİN YASAK: Dosya silme, proje/plan sıfırlama, medya temizleme veya render başlatma aksiyonu ASLA üretme.',
    'SFX dB sınırı: Yalnızca -40 ile 0 arasındaki tam sayılar geçerlidir.',
    sfxHint,
    'İzin verilen aksiyon şeması (whitelist):',
    '1. {"type":"set_chapter_pause","value":0|2|3|4|5}',
    '2. {"type":"set_atmosphere_fx","value":"off"|"subtle"|"vivid"}',
    '3. {"type":"set_intro_placement","value":"start"|"after_hook"}',
    '4. {"type":"set_ambience_audio","value":true|false}',
    '5. {"type":"set_micro_sfx","value":true|false}',
    '6. {"type":"navigate_step","value":1|2|3} (1=Başlat, 2=Stüdyo, 3=Dışa Aktar)',
    '7. {"type":"open_modal","value":"script_architect"|"quality_audit"|"youtube_packager"}',
    '8. {"type":"set_sfx_default_db","path":"ambience/sea.mp3","volumeDb":-18}',
    '9. {"type":"batch_scene_sfx_db","target":"ambience/fire.mp3","volumeDb":-20}',
    '10. {"type":"batch_scene_sfx_mute","target":"ambience/river.mp3","mute":true}',
    '11. {"type":"batch_scene_sfx_remove","target":"ambience/temple.mp3"}',
    '12. {"type":"batch_scene_vfx_remove","profile":"lightning"|"rain"|"smoke"|"embers"|"mist_wind"|"god_rays"}',
    '13. {"type":"clear_all_project_sfx"}',
    '14. {"type":"clear_all_project_vfx"}',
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
  const localResult = parseDirectorCommandLocal(command, {
    availableSfxFiles: input.availableSfxFiles,
  });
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
      summaryTr: localResult.warningTr
        ? 'Belirtilen SFX dosyası kütüphanede bulunamadı.'
        : 'Bu komut yerel çözücüyle eşleşmedi.',
      warningTr:
        localResult.warningTr ||
        'Örnek: "Deniz ambiyans sesini -18 dB yap", "Tüm ateş seslerini -20 dB yap" veya "Bölüm duraklamasını 4 sn yap".',
      rejectedCount: 0,
    };
  }

  const { systemInstruction, userPrompt } = buildDirectorAssistantLlmPrompt(
    command,
    input.availableSfxFiles,
  );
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

    let warningTr = modelWarning || localResult.warningTr;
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
