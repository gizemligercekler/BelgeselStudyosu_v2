import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export const SFX_AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.wav',
  '.ogg',
  '.m4a',
  '.flac',
  '.aac',
]);

export const SFX_MIME_BY_EXT: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
};

export interface SfxLibraryEntryItem {
  relPath: string;
  name: string;
  category: string;
  sizeBytes: number;
}

export type ResolvedSfxPreviewResult =
  | {
      ok: true;
      absPath: string;
      relPath: string;
      ext: string;
      mimeType: string;
      sizeBytes: number;
    }
  | {
      ok: false;
      status: number;
      error: string;
    };

export interface AutoSfxPlanPreviewItem {
  sceneIndex: number;
  sceneId?: string;
  orderNumber: number;
  kind: 'event_sfx' | 'micro_sfx' | 'none';
  concept?: string;
  labelTr?: string;
  relPath?: string;
  fileName?: string;
  matchedTerm?: string;
  defaultVolumeDb?: number;
  blockedByDepictionShield?: boolean;
  blockedReason?: string;
}

export const USER_SFX_DEFAULTS_FILENAME = 'user_sfx_defaults.json';
export const USER_SFX_MIN_DB = -40;
export const USER_SFX_MAX_DB = 0;

// v5.2.3: Resmi Gökten Gelen Ses / Uhrevi Yankı kategorisi (sıkı plan kalkanı — ASLA oto tahmin yok)
export const CELESTIAL_VOICE_CATEGORY_ID = 'celestial_voice';
export const CELESTIAL_VOICE_LABEL_TR = 'Gökyüzü / Uhrevi Yankı (Hayalet / İlahi Ses)';
export const CELESTIAL_VOICE_RECOMMENDED_FILE = 'celestial_voice/celestial_sky_echo.mp3';
export const CELESTIAL_VOICE_DEFAULT_DB = -22;

export type UserSfxDefaultsMap = Record<string, number>;

export function clampUserSfxDb(db: number): number {
  if (!Number.isFinite(db)) return -18;
  return Math.max(USER_SFX_MIN_DB, Math.min(USER_SFX_MAX_DB, Math.round(db)));
}

/**
 * Strictly validates a relative SFX path key for `sfx-library/user_sfx_defaults.json`.
 * Blocks `..`, absolute paths, Windows drive letters, URLs, null bytes, dotfiles, and non-audio extensions.
 */
export function normalizeUserSfxDefaultKey(rawRelPath: unknown): string | null {
  if (typeof rawRelPath !== 'string') return null;
  const trimmed = rawRelPath.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.length > 512) return null;
  if (/^[a-zA-Z]:/.test(trimmed) || /^https?:/i.test(trimmed) || path.isAbsolute(trimmed)) {
    return null;
  }
  const normalizedSlashes = trimmed.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = normalizedSlashes.split('/').filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === '..' || p === '.' || p.startsWith('.'))) {
    return null;
  }
  const ext = path.extname(parts[parts.length - 1]).toLowerCase();
  if (!SFX_AUDIO_EXTENSIONS.has(ext)) return null;
  return parts.join('/');
}

export function lookupUserSfxDefaultDb(
  defaults: UserSfxDefaultsMap | null | undefined,
  relPath?: string | null,
  fileName?: string | null
): number | undefined {
  if (!defaults || typeof defaults !== 'object') return undefined;
  const normRel = relPath ? normalizeUserSfxDefaultKey(relPath) : null;
  if (normRel) {
    if (typeof defaults[normRel] === 'number' && Number.isFinite(defaults[normRel])) {
      return clampUserSfxDb(defaults[normRel]);
    }
    const lowerRel = normRel.toLowerCase();
    for (const [k, v] of Object.entries(defaults)) {
      if (k.toLowerCase() === lowerRel && typeof v === 'number' && Number.isFinite(v)) {
        return clampUserSfxDb(v);
      }
    }
  }
  const baseTarget = String(fileName || (normRel ? path.posix.basename(normRel) : '')).trim().toLowerCase();
  if (baseTarget) {
    for (const [k, v] of Object.entries(defaults)) {
      if (
        path.posix.basename(k.replace(/\\/g, '/')).toLowerCase() === baseTarget &&
        typeof v === 'number' &&
        Number.isFinite(v)
      ) {
        return clampUserSfxDb(v);
      }
    }
  }
  return undefined;
}

export async function readUserSfxDefaults(sfxRootDir: string): Promise<UserSfxDefaultsMap> {
  if (!sfxRootDir) return {};
  const cfgPath = path.join(path.resolve(sfxRootDir), USER_SFX_DEFAULTS_FILENAME);
  try {
    const raw = await fsp.readFile(cfgPath, 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: UserSfxDefaultsMap = {};
    for (const [k, v] of Object.entries(parsed)) {
      const normKey = normalizeUserSfxDefaultKey(k);
      if (!normKey || typeof v !== 'number' || !Number.isFinite(v)) continue;
      out[normKey] = clampUserSfxDb(v);
    }
    return out;
  } catch {
    return {};
  }
}

export async function writeUserSfxDefault(
  sfxRootDir: string,
  rawRelPath: unknown,
  rawVolumeDb: unknown
): Promise<
  | { ok: true; key: string; volumeDb: number | null; defaults: UserSfxDefaultsMap }
  | { ok: false; status: number; error: string }
> {
  const normKey = normalizeUserSfxDefaultKey(rawRelPath);
  if (!normKey) {
    return {
      ok: false,
      status: 403,
      error: 'Geçersiz veya güvensiz SFX dosya yolu (path traversal engellendi).',
    };
  }
  if (!sfxRootDir) {
    return { ok: false, status: 500, error: 'sfx-library klasörü tanımlı değil.' };
  }
  await fsp.mkdir(path.resolve(sfxRootDir), { recursive: true });
  let rootReal: string;
  try {
    rootReal = await fsp.realpath(path.resolve(sfxRootDir));
  } catch {
    return { ok: false, status: 500, error: 'sfx-library klasörü erişilebilir değil.' };
  }
  const candidate = path.resolve(rootReal, ...normKey.split('/'));
  if (!isWithinRootDir(rootReal, candidate)) {
    return { ok: false, status: 403, error: 'Path traversal engellendi.' };
  }

  let nextDb: number | null = null;
  if (rawVolumeDb !== null && rawVolumeDb !== undefined) {
    const n = Number(rawVolumeDb);
    if (!Number.isFinite(n)) {
      return { ok: false, status: 400, error: 'Geçersiz ses seviyesi (dB).' };
    }
    nextDb = clampUserSfxDb(n);
  }

  const current = await readUserSfxDefaults(rootReal);
  // Remove any case-variant duplicate before writing canonical key
  for (const existingKey of Object.keys(current)) {
    if (existingKey.toLowerCase() === normKey.toLowerCase() && existingKey !== normKey) {
      delete current[existingKey];
    }
  }
  if (nextDb === null) {
    delete current[normKey];
  } else {
    current[normKey] = nextDb;
  }

  const cfgPath = path.join(rootReal, USER_SFX_DEFAULTS_FILENAME);
  const tmpPath = `${cfgPath}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmpPath, JSON.stringify(current, null, 2), 'utf-8');
  await fsp.rename(tmpPath, cfgPath);

  return {
    ok: true,
    key: normKey,
    volumeDb: nextDb,
    defaults: current,
  };
}

const TR_FOLD_MAP: Record<string, string> = {
  ç: 'c',
  ğ: 'g',
  ı: 'i',
  İ: 'i',
  ö: 'o',
  ş: 's',
  ü: 'u',
  Ç: 'c',
  Ğ: 'g',
  Ö: 'o',
  Ş: 's',
  Ü: 'u',
  â: 'a',
  î: 'i',
  û: 'u',
  Â: 'a',
  Î: 'i',
  Û: 'u',
};

function foldAsciiLower(text: string): string {
  const mapped = String(text || '')
    .split('')
    .map((ch) => TR_FOLD_MAP[ch] ?? ch)
    .join('')
    .toLowerCase();
  return mapped.replace(/[^a-z0-9]+/g, ' ').trim();
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isWithinRootDir(rootReal: string, candidatePath: string): boolean {
  const normRoot = path.resolve(rootReal);
  const normCand = path.resolve(candidatePath);
  const prefix = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
  return normCand.startsWith(prefix);
}

/**
 * Recursively discovers ONLY real, non-empty audio files inside `sfxRootDir`
 * with strict symlink confinement. Never synthesizes audio.
 */
export async function scanSfxLibraryFiles(sfxRootDir: string): Promise<SfxLibraryEntryItem[]> {
  if (!sfxRootDir || !fs.existsSync(sfxRootDir)) return [];
  let rootReal: string;
  try {
    rootReal = await fsp.realpath(path.resolve(sfxRootDir));
  } catch {
    return [];
  }

  const results: SfxLibraryEntryItem[] = [];
  const visitedDirs = new Set<string>();

  const walk = async (currentDir: string): Promise<void> => {
    let dirReal: string;
    try {
      dirReal = await fsp.realpath(currentDir);
    } catch {
      return;
    }
    if (dirReal !== rootReal && !isWithinRootDir(rootReal, dirReal)) return;
    if (visitedDirs.has(dirReal)) return;
    visitedDirs.add(dirReal);

    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const fullPath = path.join(currentDir, ent.name);
      let entryReal: string;
      let stat: fs.Stats;
      try {
        entryReal = await fsp.realpath(fullPath);
        if (!isWithinRootDir(rootReal, entryReal)) continue;
        stat = await fsp.stat(entryReal);
      } catch {
        continue;
      }

      if (stat.isDirectory()) {
        await walk(entryReal);
        continue;
      }
      if (!stat.isFile() || stat.size <= 0) continue;

      const ext = path.extname(ent.name).toLowerCase();
      if (!SFX_AUDIO_EXTENSIONS.has(ext)) continue;

      const relPosix = path.relative(rootReal, entryReal).split(path.sep).join('/');
      const segments = relPosix.split('/').filter(Boolean);
      const category = segments.length > 1 ? segments[0] : 'genel';

      results.push({
        relPath: relPosix,
        name: ent.name,
        category,
        sizeBytes: stat.size,
      });
    }
  };

  await walk(rootReal);

  results.sort((a, b) => {
    const catCmp = a.category.localeCompare(b.category, 'en', { sensitivity: 'base' });
    if (catCmp !== 0) return catCmp;
    return a.relPath.localeCompare(b.relPath, 'en', { sensitivity: 'base' });
  });

  return results;
}

/**
 * Resolves a user-supplied relative path strictly within `sfxRootDir`,
 * blocking path traversal (`..`), absolute paths, drive prefixes, null bytes,
 * non-audio extensions, and symlinks pointing outside `sfx-library/`.
 */
export async function resolveSafeSfxPreviewPath(
  sfxRootDir: string,
  rawRelPath: unknown
): Promise<ResolvedSfxPreviewResult> {
  if (typeof rawRelPath !== 'string') {
    return { ok: false, status: 400, error: 'Geçersiz SFX dosya yolu.' };
  }
  const trimmed = rawRelPath.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.length > 512) {
    return { ok: false, status: 400, error: 'Geçersiz SFX dosya yolu.' };
  }
  if (/^[a-zA-Z]:/.test(trimmed) || /^https?:/i.test(trimmed) || path.isAbsolute(trimmed)) {
    return { ok: false, status: 403, error: 'Path traversal engellendi (yalnızca sfx-library içi göreli yol).' };
  }

  const normalizedSlashes = trimmed.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = normalizedSlashes.split('/').filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === '..' || p === '.' || p.startsWith('.'))) {
    return { ok: false, status: 403, error: 'Path traversal engellendi.' };
  }

  const ext = path.extname(parts[parts.length - 1]).toLowerCase();
  if (!SFX_AUDIO_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      status: 415,
      error: 'Desteklenmeyen SFX dosya formatı (yalnızca .mp3, .wav, .ogg, .m4a, .flac, .aac).',
    };
  }

  let rootReal: string;
  try {
    rootReal = await fsp.realpath(path.resolve(sfxRootDir));
  } catch {
    return { ok: false, status: 404, error: 'sfx-library klasörü bulunamadı.' };
  }

  const candidate = path.resolve(rootReal, ...parts);
  if (!isWithinRootDir(rootReal, candidate)) {
    return { ok: false, status: 403, error: 'Path traversal engellendi.' };
  }

  let targetReal: string;
  let stat: fs.Stats;
  try {
    targetReal = await fsp.realpath(candidate);
  } catch {
    return { ok: false, status: 404, error: 'SFX dosyası bulunamadı.' };
  }

  if (!isWithinRootDir(rootReal, targetReal)) {
    return { ok: false, status: 403, error: 'Symlink sınır ihlali engellendi.' };
  }

  try {
    stat = await fsp.stat(targetReal);
  } catch {
    return { ok: false, status: 404, error: 'SFX dosyası okunamadı.' };
  }

  if (!stat.isFile() || stat.size <= 0) {
    return { ok: false, status: 404, error: 'SFX dosyası bulunamadı veya boş.' };
  }

  const relPath = path.relative(rootReal, targetReal).split(path.sep).join('/');
  return {
    ok: true,
    absPath: targetReal,
    relPath,
    ext,
    mimeType: SFX_MIME_BY_EXT[ext] || 'audio/mpeg',
    sizeBytes: stat.size,
  };
}

// ---------------------------------------------------------------------------
// 0-Quota Auto Event-SFX & Micro-SFX Preview Matcher
// Mirrors `render-engine/micro_sfx.py` rules (including TR/EN depiction/stone/
// relief/monument/infographic negative shield & negation shield).
// ---------------------------------------------------------------------------

interface EventSfxCatalogRule {
  concept: string;
  labelTr: string;
  fileAliases: readonly string[];
  textTerms: readonly string[];
}

const EVENT_SFX_CATALOG: readonly EventSfxCatalogRule[] = [
  {
    concept: 'vulture',
    labelTr: 'Akbaba',
    fileAliases: ['vulture', 'akbaba'],
    textTerms: [
      'akbaba', 'akbabalar', 'akbabalara', 'akbabalari', 'akbabalarin',
      'akbabalarda', 'akbabalardan', 'akbabanin', 'akbabasi', 'akbabayi',
      'akbabaya', 'akbabada', 'akbabadan', 'vulture', 'vultures',
    ],
  },
  {
    concept: 'ezan',
    labelTr: 'Ezan / Cami',
    fileAliases: ['ezan', 'adhan', 'azan', 'mosque', 'cami'],
    textTerms: [
      'ezan', 'ezani', 'ezanin', 'adhan', 'azan', 'cami', 'camii', 'camisi',
      'camide', 'camiden', 'camiler', 'camileri', 'minare', 'minareden',
      'mosque', 'mosques',
    ],
  },
  {
    concept: 'church_bell',
    labelTr: 'Kilise Çanı',
    fileAliases: ['church_bell', 'church', 'kilise', 'can', 'bell', 'cathedral', 'katedral'],
    textTerms: [
      'kilise', 'kilisesi', 'kilisede', 'kiliseden', 'kiliseler', 'kiliseleri',
      'katedral', 'katedrali', 'kilise cani', 'can sesi', 'canlar', 'canlari',
      'church bell', 'church bells', 'church', 'churches', 'cathedral',
    ],
  },
  {
    concept: 'synagogue',
    labelTr: 'Sinagog / Şofar',
    fileAliases: ['synagogue', 'shofar', 'sinagog', 'havra'],
    textTerms: [
      'sinagog', 'sinagogu', 'sinagogda', 'sinagogdan', 'sinagoglar',
      'havra', 'havrasi', 'havrada', 'shofar', 'sofar', 'synagogue', 'synagogues',
    ],
  },
  {
    concept: 'horse',
    labelTr: 'At / Süvari',
    fileAliases: ['horse', 'horses', 'gallop', 'at_nal', 'at_sesi', 'at_kisneme', 'suvari', 'cavalry', 'at'],
    textTerms: [
      'atlar', 'atlarin', 'atli', 'atlilar', 'at nali', 'at kisneme',
      'kisneme', 'kisnedi', 'dortnala', 'suvari', 'suvariler',
      'horse', 'horses', 'cavalry', 'gallop', 'galloping',
    ],
  },
  {
    concept: 'sword',
    labelTr: 'Kılıç / Çarpışma',
    fileAliases: ['sword', 'swords', 'kilic', 'blade'],
    textTerms: ['kilic', 'kilici', 'kilicini', 'kiliclar', 'kiliclari', 'kiliclarin', 'sword', 'swords'],
  },
  {
    concept: 'thunder',
    labelTr: 'Şimşek & Gök Gürültüsü',
    fileAliases: [
      'thunder', 'thunder_lightning', 'thunder_crack', 'thunder_rumble',
      'gokgurultusu', 'simsek', 'yildirim', 'lightning',
    ],
    textTerms: [
      'gokgurultusu', 'gok gurultusu', 'gok gurultu', 'gok gurultuleri',
      'gok gurledi', 'yildirim', 'yildirimlar', 'yildirimi', 'yildirimlari',
      'simsek', 'simsekler', 'simsegi', 'simsekleri',
      'thunder', 'thunderbolt', 'thunderstorm', 'lightning',
    ],
  },
  {
    concept: 'eagle',
    labelTr: 'Kartal',
    fileAliases: ['eagle', 'kartal'],
    textTerms: ['kartal', 'kartallar', 'kartalin', 'eagle', 'eagles'],
  },
  {
    concept: 'crow',
    labelTr: 'Karga / Kuzgun',
    fileAliases: ['crow', 'raven', 'karga', 'kuzgun'],
    textTerms: ['karga', 'kargalar', 'kuzgun', 'kuzgunlar', 'crow', 'crows', 'raven', 'ravens'],
  },
  {
    concept: 'wolf',
    labelTr: 'Kurt',
    fileAliases: ['wolf', 'wolves', 'kurt', 'howl'],
    textTerms: ['kurt ulumasi', 'kurt uludu', 'kurtlar', 'bozkurt', 'wolf', 'wolves'],
  },
  {
    concept: 'war_drum',
    labelTr: 'Savaş Davulu',
    fileAliases: ['war_drum', 'davul', 'drum', 'drums', 'mehter'],
    textTerms: ['savas davulu', 'davullar', 'davul sesi', 'mehter', 'war drum', 'war drums'],
  },
  {
    concept: 'cannon',
    labelTr: 'Top Atışı',
    fileAliases: ['cannon', 'top_atisi', 'artillery'],
    textTerms: ['top atisi', 'top atislari', 'top sesleri', 'cannon', 'cannons', 'artillery'],
  },
  // v4.9.7: Concrete physical/nature ambient concepts (strictly visual/atmosphere confirmed!)
  {
    concept: 'rain',
    labelTr: 'Yağmur / Sağanak',
    fileAliases: ['rain', 'rainfall', 'rainstorm', 'downpour', 'yagmur', 'saganak'],
    textTerms: ['yagmur', 'yagmuru', 'yagmurlar', 'saganak', 'rain', 'raining', 'rainfall', 'rainstorm', 'downpour', 'drizzle'],
  },
  {
    concept: 'fire',
    labelTr: 'Ateş / Meşale',
    fileAliases: ['fire', 'fire_crackle', 'flame', 'flames', 'torch', 'campfire', 'embers', 'ates', 'alev', 'mesale'],
    textTerms: ['ates', 'atesi', 'alev', 'alevler', 'mesale', 'mesaleler', 'koz', 'yangin', 'fire', 'flame', 'flames', 'torch', 'campfire', 'bonfire', 'embers', 'wildfire', 'inferno', 'blaze'],
  },
  {
    concept: 'sea',
    labelTr: 'Deniz / Nehir / Dalga',
    fileAliases: ['sea', 'ocean', 'waves', 'water_river', 'river', 'stream', 'surf', 'deniz', 'okyanus', 'dalga', 'nehir'],
    textTerms: ['deniz', 'denizi', 'okyanus', 'dalga', 'dalgalar', 'selale', 'nehir', 'nehri', 'irmak', 'akarsu', 'sea', 'ocean', 'waves', 'waterfall', 'rough sea', 'river', 'stream'],
  },
  {
    concept: 'wind',
    labelTr: 'Rüzgar / Çöl Fırtınası',
    fileAliases: ['wind', 'wind_desert', 'sandstorm', 'gale', 'ruzgar', 'firtina_ruzgar'],
    textTerms: ['ruzgar', 'ruzgari', 'col firtinasi', 'kum firtinasi', 'tipi', 'wind', 'sandstorm', 'dust storm', 'desert wind', 'howling wind', 'gale', 'blizzard'],
  },
  {
    concept: 'battle',
    labelTr: 'Savaş / Kalabalık',
    fileAliases: ['battle', 'battle_clash', 'crowd', 'crowd_voices', 'crowd_ritual', 'savas', 'kalabalik'],
    textTerms: ['savas alani', 'meydan savasi', 'kalabalik', 'isyan', 'battlefield', 'ancient battle', 'clash of armies', 'angry crowd', 'riot', 'ritual crowd'],
  },
];

const PHYSICAL_VISUAL_REQUIRED_CONCEPTS = new Set<string>([
  'rain',
  'thunder',
  'fire',
  'sea',
  'wind',
  'battle',
]);

// v5.0.4: Strict visual raptor guard — `vulture_hawk` (`vulture.mp3`) / `eagle` NEVER trigger
// from generic landscape/ritual terms (dağ, tepe, kaya, çöl, kurban, sunak, ölüm, vadi, gökyüzü).
const RAPTOR_VISUAL_REQUIRED_CONCEPTS = new Set<string>(['vulture', 'eagle']);

const STRICT_RAPTOR_VISUAL_RE =
  /\b(?:akbaba\w*|kartal\w*|sahin\w*|atmaca\w*|yirtici\s+kus\w*|vultures?|hawks?|eagles?|falcons?|birds?\s+of\s+prey|circling\s+birds?)\b/g;

const LEGACY_EVENT_SUBFOLDER_CONCEPTS: readonly [string, string][] = [
  ['thunder_lightning', 'thunder'],
  ['vulture_hawk', 'vulture'],
  ['horses_caravan', 'horse'],
  ['battle_clash', 'battle'],
  ['thunder_storm', 'thunder'],
  ['bells_chimes', 'church_bell'],
  ['drums_percussion', 'war_drum'],
  ['fire_crackle', 'fire'],
  ['water_river', 'sea'],
  ['wind_desert', 'wind'],
  ['crowd_ritual', 'battle'],
  ['crowd_voices', 'battle'],
  ['rain_storm', 'rain'],
];

// v5.0.4: Real MP3/WAV fallback in `sfx-library/ambience/` when category subfolders only have `.gitkeep`
const AMBIENCE_FALLBACK_SPECS: readonly [string, readonly string[]][] = [
  ['fire', ['fire', 'ates', 'flame', 'torch']],
  ['rain', ['rain', 'yagmur', 'downpour', 'saganak']],
  ['wind', ['wind', 'ruzgar', 'desert', 'steppe']],
  ['sea', ['sea', 'ocean', 'waves', 'river', 'water', 'stream', 'deniz', 'nehir']],
  ['battle', ['crowd', 'kalabalik', 'ritual', 'market', 'bazaar']],
];

const EVENT_GENERIC_TOKENS = new Set([
  'sfx', 'sound', 'audio', 'event', 'events', 'effect', 'clip', 'track',
  'loop', 'ambient', 'ambience', 'mono', 'stereo', 'final', 'master', 'clean',
]);

const CONTRAST_SPLIT_RE = /\b(?:ama|fakat|ancak|lakin|oysa|oysaki|but|however|whereas)\b/;
const NEG_BEFORE_RE = /\b(?:ne|hic|hicbir|henuz|olmayan|olmadan|no|not|without|neither|nor|never|absence\s+of|no\s+longer)\b/;
const NEG_AFTER_RE =
  /\b(?:yok|yoktu|yoktur|yokmus|yokken|degil|degildi|degildir|degilken|olmayan|olmadigi|olmadan|olmamis|olmamisti|olmadi|bulunmaz|bulunmuyor|bulunmuyordu|bulunmadi|bulunmamis|bulunmamistir|gorulmedi|gorulmez|gorulmemis|duyulmadi|duyulmaz|duyulmamis|calinmadi|okunmadi|yasanmadi|kalmadi|kalmamis|insa\s+edilmemis|kurulmamis|ortaya\s+cikmamis|dogmamis|var\s+degil|mevcut\s+degil|does\s+not\s+exist|did\s+not\s+exist|do\s+not\s+exist|never\s+existed|was\s+not|were\s+not|is\s+not|are\s+not|not\s+yet|absent)\b/;
const PRIVATIVE_SUFFIX_RE = /(?:siz|suz|sizi|suzu)$/;

const DEPICTION_CONTEXT_RE = new RegExp(
  '\\b(?:' +
    'bas\\s+reliefs?|tas\\s+oyma\\w*|duvar\\s+res(?:mi|im)\\w*|dikili\\s+tas\\w*|' +
    'kabartma\\w*|rolyef\\w*|motif\\w*|tasvir\\w*|heykel\\w*|figur\\w*|' +
    'oyma(?:si|sinin|sina|sinda|sindan|lar|lari|larin|larinin|lara|larda|lardan|yi|ya|da|dan|li|ci|ciligi)?|' +
    'gravur\\w*|fresk\\w*|mozai[kg]\\w*|ikon\\w*|sembol\\w*|simge\\w*|amblem\\w*|' +
    'arma(?:si|sinin|sina|sinda|sindan|lar|lari|larin|larinin|yi|ya|da|dan)?|' +
    'muhu?r\\w*|stel(?:a|ae|e|es|i|in|ine|inde|inden|ler|leri|lerin|s)?|dikilitas\\w*|' +
    'tas(?:i|ini|ina|inda|indan|ta|tan)?|anit(?:i|ini|ina|inda|indan|ta|tan|lar\\w*)?|' +
    'yazit\\w*|tablet\\w*|suna[kg]\\w*|kult(?:u|un|une|unde|unden|ler\\w*)?|' +
    'sema(?:si|sinin|sina|sinda|sindan|lar\\w*|yi|ya|da|dan)?|diyagram\\w*|harita\\w*|' +
    'infografi[kg]\\w*|abide\\w*|kitabe\\w*|cizim\\w*|minyatur\\w*|susleme\\w*|' +
    'isleme(?:si|sinin|sine|sinde|sinden|ler|leri|lerin|lerinin|lere|lerde|lerden|li|yi|ye|de|den)?|' +
    'bust(?:u|un|une|unde|unden|ler|leri|lerin|s)?|maske\\w*|totem\\w*|roproduksiyon\\w*|' +
    'tablo(?:su|sunun|suna|sunda|sundan|lar|lari|larin|larinin|lara|larda|lardan|yu|ya|da|dan)?|' +
    'reliefs?|carvings?|carved|engravings?|engraved|etched|etchings?|sculptures?|sculpted|' +
    'statues?|statuettes?|depictions?|depicted|representations?|symbols?|symbolic|emblems?|' +
    'icons?|iconograph\\w*|fresco(?:es|s)?|mosaics?|murals?|paintings?|painted|drawings?|' +
    'illustrations?|seals?|stones?|obelisks?|pillars?|columns?|monoliths?|monuments?|' +
    'inscriptions?|altars?|diagrams?|infographics?|charts?|maps?|art[ie]facts?' +
    ')\\b'
);

const LIVE_ACTION_OVERRIDE_RE =
  /\b(?:gokyuz\w*|kanat\w*|suzul\w*|ucuyor\w*|uctu\w*|ucan|oluler\w*|etlerin\w*|les\w*|ceset\w*|avlan\w*|ciglik\w*|otuyor\w*|ottu\w*|dortnala|kisne\w*|kosuyor\w*|saldir\w*|yankilan\w*|simsek\w*|yildirim\w*|firtina\w*|gurle\w*|thunder\w*|lightning\w*|storm\w*|soaring|flying|wings|flapping|in\s+the\s+sky|carcass|flesh|prey|screech\w*|galloping)\b/;

const EVENT_SFX_COOLDOWN_SEC = 45.0;

interface DiscoveredEventRule {
  concept: string;
  labelTr: string;
  relPath: string;
  fileName: string;
  terms: string[];
}

function extractStemTokens(stem: string): string[] {
  const folded = foldAsciiLower(stem);
  if (!folded) return [];
  return folded.split(' ').filter((tok) => tok && !/^\d+$/.test(tok));
}

function resolveEventEntryForFile(item: SfxLibraryEntryItem): DiscoveredEventRule | null {
  const stem = path.basename(item.name, path.extname(item.name));
  const foldedStem = foldAsciiLower(stem);
  const stemTokens = new Set(extractStemTokens(stem));
  if (!foldedStem || stemTokens.size === 0) return null;

  for (const rule of EVENT_SFX_CATALOG) {
    for (const alias of rule.fileAliases) {
      const aliasFolded = foldAsciiLower(alias);
      if (!aliasFolded) continue;
      if (aliasFolded.includes(' ')) {
        if (foldedStem.includes(aliasFolded)) {
          return {
            concept: rule.concept,
            labelTr: rule.labelTr,
            relPath: item.relPath,
            fileName: item.name,
            terms: rule.textTerms.map(foldAsciiLower).filter(Boolean),
          };
        }
      } else if (stemTokens.has(aliasFolded) || foldedStem === aliasFolded) {
        return {
          concept: rule.concept,
          labelTr: rule.labelTr,
          relPath: item.relPath,
          fileName: item.name,
          terms: rule.textTerms.map(foldAsciiLower).filter(Boolean),
        };
      }
    }
  }

  const customTerms = extractStemTokens(stem).filter(
    (tok) => tok.length >= 4 && !EVENT_GENERIC_TOKENS.has(tok)
  );
  if (customTerms.length === 0) return null;
  const label = customTerms[0].charAt(0).toUpperCase() + customTerms[0].slice(1);
  return {
    concept: customTerms[0],
    labelTr: label,
    relPath: item.relPath,
    fileName: item.name,
    terms: customTerms,
  };
}

function discoverEventRulesFromFiles(files: SfxLibraryEntryItem[]): DiscoveredEventRule[] {
  const discovered: DiscoveredEventRule[] = [];
  const seenConcepts = new Set<string>();
  const catalogConcepts = new Set(EVENT_SFX_CATALOG.map((c) => c.concept));

  // Pass 1: sfx-library/events/
  const eventFiles = files.filter((f) => f.category.toLowerCase() === 'events');
  for (const item of eventFiles) {
    const resolved = resolveEventEntryForFile(item);
    if (!resolved || seenConcepts.has(resolved.concept)) continue;
    seenConcepts.add(resolved.concept);
    discovered.push(resolved);
  }

  // Pass 2: backward-compatible legacy event subfolders (vulture_hawk, horses_caravan, fire_crackle, etc.)
  for (const [folderName, fallbackConcept] of LEGACY_EVENT_SUBFOLDER_CONCEPTS) {
    if (seenConcepts.has(fallbackConcept)) continue;
    const legacyFiles = files.filter((f) => f.category.toLowerCase() === folderName);
    for (const item of legacyFiles) {
      let resolved = resolveEventEntryForFile(item);
      if (!resolved || !catalogConcepts.has(resolved.concept)) {
        const catRule = EVENT_SFX_CATALOG.find((c) => c.concept === fallbackConcept);
        if (catRule) {
          resolved = {
            concept: catRule.concept,
            labelTr: catRule.labelTr,
            relPath: item.relPath,
            fileName: item.name,
            terms: catRule.textTerms.map(foldAsciiLower).filter(Boolean),
          };
        }
      }
      if (!resolved || seenConcepts.has(resolved.concept)) continue;
      seenConcepts.add(resolved.concept);
      discovered.push(resolved);
      break;
    }
  }

  // Pass 3 (v5.0.4): Real MP3/WAV fallback from `sfx-library/ambience/` when category subfolders are empty
  const ambienceFiles = files.filter((f) => f.category.toLowerCase() === 'ambience');
  if (ambienceFiles.length > 0) {
    for (const [concept, prefixes] of AMBIENCE_FALLBACK_SPECS) {
      if (seenConcepts.has(concept)) continue;
      const catRule = EVENT_SFX_CATALOG.find((c) => c.concept === concept);
      if (!catRule) continue;

      let matchedItem: SfxLibraryEntryItem | undefined;
      for (const pref of prefixes) {
        const prefFolded = foldAsciiLower(pref);
        if (!prefFolded) continue;
        matchedItem = ambienceFiles.find((item) => {
          const stem = path.basename(item.name, path.extname(item.name));
          const stemFolded = foldAsciiLower(stem);
          const tokens = new Set(extractStemTokens(stem));
          return (
            stemFolded === prefFolded ||
            tokens.has(prefFolded) ||
            stemFolded.startsWith(prefFolded)
          );
        });
        if (matchedItem) break;
      }

      if (!matchedItem) continue;
      seenConcepts.add(concept);
      discovered.push({
        concept: catRule.concept,
        labelTr: catRule.labelTr,
        relPath: matchedItem.relPath,
        fileName: matchedItem.name,
        terms: catRule.textTerms.map(foldAsciiLower).filter(Boolean),
      });
    }
  }

  return discovered;
}

function tailContextWindow(clause: string, maxChars = 60, maxWords = 7): string {
  if (!clause) return '';
  const words = clause.split(/\s+/).filter(Boolean);
  const picked: string[] = [];
  let charLen = 0;
  for (let i = words.length - 1; i >= 0; i--) {
    const tok = words[i];
    const extra = tok.length + (picked.length > 0 ? 1 : 0);
    if (picked.length > 0 && (picked.length >= maxWords || charLen + extra > maxChars)) break;
    picked.push(tok);
    charLen += extra;
  }
  picked.reverse();
  return picked.join(' ');
}

function headContextWindow(clause: string, maxChars = 60, maxWords = 7): string {
  if (!clause) return '';
  const words = clause.split(/\s+/).filter(Boolean);
  const picked: string[] = [];
  let charLen = 0;
  for (const tok of words) {
    const extra = tok.length + (picked.length > 0 ? 1 : 0);
    if (picked.length > 0 && (picked.length >= maxWords || charLen + extra > maxChars)) break;
    picked.push(tok);
    charLen += extra;
  }
  return picked.join(' ');
}

export function findDepictionOrMotifContextTs(
  text: string,
  matchStart?: number,
  matchEnd?: number
): string | null {
  const raw = String(text || '');
  if (!raw) return null;

  if (matchStart === undefined || matchEnd === undefined) {
    const mAny = foldAsciiLower(raw).match(DEPICTION_CONTEXT_RE);
    return mAny ? mAny[0] : null;
  }

  const sPos = Math.max(0, Math.min(raw.length, Math.floor(matchStart)));
  const ePos = Math.max(sPos, Math.min(raw.length, Math.floor(matchEnd)));
  const sentenceBoundary = /[.!?;\n:]/;

  let sentStart = sPos;
  while (sentStart > 0 && !sentenceBoundary.test(raw[sentStart - 1])) sentStart--;
  let sentEnd = ePos;
  while (sentEnd < raw.length && !sentenceBoundary.test(raw[sentEnd])) sentEnd++;

  const sent = raw.slice(sentStart, sentEnd);
  const relStart = sPos - sentStart;
  const relEnd = ePos - sentStart;

  const beforeFolded = foldAsciiLower(sent.slice(0, relStart));
  const afterFolded = foldAsciiLower(sent.slice(relEnd));

  const beforeParts = beforeFolded.split(CONTRAST_SPLIT_RE);
  const beforeClause = (beforeParts[beforeParts.length - 1] ?? beforeFolded).trim();
  const afterParts = afterFolded.split(CONTRAST_SPLIT_RE);
  const afterClause = (afterParts[0] ?? afterFolded).trim();

  const beforeWin = tailContextWindow(beforeClause);
  const afterWin = headContextWindow(afterClause);

  let bestHit: string | null = null;
  let bestDist: number | null = null;

  if (beforeWin) {
    const gRe = new RegExp(DEPICTION_CONTEXT_RE.source, 'g');
    let lastMatch: RegExpExecArray | null = null;
    let m: RegExpExecArray | null;
    while ((m = gRe.exec(beforeWin)) !== null) {
      lastMatch = m;
    }
    if (lastMatch) {
      bestHit = lastMatch[0];
      bestDist = beforeWin.length - (lastMatch.index + lastMatch[0].length);
    }
  }

  if (afterWin) {
    const firstAfter = afterWin.match(DEPICTION_CONTEXT_RE);
    if (firstAfter && typeof firstAfter.index === 'number') {
      const afterDist = firstAfter.index;
      if (bestDist === null || afterDist < bestDist) {
        bestHit = firstAfter[0];
      }
    }
  }

  return bestHit;
}

function isMatchNegatedInSentence(sentenceFolded: string, matchStart: number, matchEnd: number): boolean {
  let tokenEnd = matchEnd;
  while (tokenEnd < sentenceFolded.length && /[a-z0-9]/.test(sentenceFolded[tokenEnd])) {
    tokenEnd++;
  }
  const fullToken = sentenceFolded.slice(matchStart, tokenEnd);
  if (fullToken.length >= 6 && PRIVATIVE_SUFFIX_RE.test(fullToken)) return true;

  const beforeRaw = sentenceFolded.slice(Math.max(0, matchStart - 48), matchStart);
  const beforeParts = beforeRaw.split(CONTRAST_SPLIT_RE);
  const beforeSeg = beforeParts[beforeParts.length - 1] ?? beforeRaw;

  const afterRaw = sentenceFolded.slice(matchEnd, Math.min(sentenceFolded.length, matchEnd + 68));
  const afterParts = afterRaw.split(CONTRAST_SPLIT_RE);
  const afterSeg = afterParts[0] ?? afterRaw;

  if (NEG_BEFORE_RE.test(beforeSeg)) return true;
  if (NEG_AFTER_RE.test(afterSeg)) return true;
  return false;
}

function matchEventInText(
  text: string,
  terms: string[]
): { matched: boolean; charPos: number | null; matchedTerm: string | null; blockedByDepiction: string | null } {
  const raw = String(text || '').trim();
  if (!raw || terms.length === 0) {
    return { matched: false, charPos: null, matchedTerm: null, blockedByDepiction: null };
  }

  const sentences = raw.split(/[.!?;:\n]+/);
  let runningOffset = 0;
  let bestPos: number | null = null;
  let bestTerm: string | null = null;
  let blockedByDepiction: string | null = null;

  for (const sent of sentences) {
    const sentFolded = foldAsciiLower(sent);
    if (sentFolded) {
      for (const term of terms) {
        if (!term) continue;
        const re = new RegExp(`\\b${escapeRegExp(term)}\\b`, 'g');
        let m: RegExpExecArray | null;
        while ((m = re.exec(sentFolded)) !== null) {
          if (isMatchNegatedInSentence(sentFolded, m.index, m.index + m[0].length)) {
            continue;
          }
          const depHit = findDepictionOrMotifContextTs(sentFolded, m.index, m.index + m[0].length);
          if (depHit !== null) {
            if (!blockedByDepiction) blockedByDepiction = depHit;
            continue;
          }
          const absPos = runningOffset + m.index;
          if (bestPos === null || absPos < bestPos) {
            bestPos = absPos;
            bestTerm = term;
          }
        }
      }
    }
    runningOffset += sentFolded.length + 1;
  }

  if (bestPos !== null) {
    return { matched: true, charPos: bestPos, matchedTerm: bestTerm, blockedByDepiction: null };
  }
  return { matched: false, charPos: null, matchedTerm: null, blockedByDepiction };
}

function isInfographicSceneObj(sc: Record<string, unknown>): boolean {
  const mt = String(sc.mediaType || sc.media_type || '').trim().toLowerCase();
  if (mt === 'motion_graphic') return true;
  const ms = sc.motionSpec as Record<string, unknown> | undefined;
  if (ms && typeof ms === 'object') {
    if (String(ms.template || '').trim()) return true;
    if (String(ms.customHtmlPath || '').trim()) return true;
    if (String(ms.inlineHtml || '').trim()) return true;
  }
  for (const k of ['customHtmlPath', 'inlineHtml', 'motionTemplate']) {
    if (String(sc[k] || '').trim()) return true;
  }
  const fname = String(sc.filename || sc.file || '').trim().toLowerCase();
  if (fname.includes('motion') && /\.(mp4|mov|webm)$/.test(fname)) return true;
  return false;
}

function isStockMediaSceneObj(sc: Record<string, unknown>): boolean {
  const mt = String(sc.mediaType || sc.media_type || '').trim().toLowerCase();
  if (mt === 'stock_video' || mt === 'stock_image') return true;
  const stockRe = /(?:^|[^a-z0-9])(?:pexels|pixabay|wikimedia)(?:$|[^a-z0-9])/i;
  if (Array.isArray(sc.candidatesUsed)) {
    for (const c of sc.candidatesUsed) {
      if (!c || typeof c !== 'object') continue;
      const obj = c as Record<string, unknown>;
      const probe = `${obj.source || ''} ${obj.provider || ''} ${obj.id || ''} ${obj.filename || ''} ${obj.sourceFile || ''}`;
      if (stockRe.test(probe)) return true;
    }
  }
  if (Array.isArray(sc.videoClips)) {
    for (const clip of sc.videoClips) {
      if (!clip || typeof clip !== 'object') continue;
      const obj = clip as Record<string, unknown>;
      const probe = `${obj.source || ''} ${obj.path || ''} ${obj.sourceFile || ''}`;
      if (stockRe.test(probe)) return true;
    }
  }
  if (stockRe.test(`${sc.filename || ''} ${sc.sourceFile || ''}`)) return true;
  return false;
}

function extractSceneTitleAndBody(sc: Record<string, unknown>): {
  titleText: string;
  bodyText: string;
  sceneText: string;
  promptText: string;
  visualContextText: string;
  atmosphereText: string;
  hasExplicitVisualContext: boolean;
} {
  const titleParts: string[] = [];
  for (const k of ['cleanTitle', 'title']) {
    const v = sc[k];
    if (typeof v === 'string' && v.trim()) titleParts.push(v.trim());
  }
  const bodyParts: string[] = [];
  for (const k of ['text', 'narration', 'narrationText', 'matchedExcerpt', 'transcriptSnippet']) {
    const v = sc[k];
    if (typeof v === 'string' && v.trim()) bodyParts.push(v.trim());
  }
  const stockScene = isStockMediaSceneObj(sc);
  const promptParts: string[] = [];
  if (!stockScene) {
    for (const k of ['imagePrompt', 'visualPrompt', 'visualDescription', 'image_prompt', 'visual_prompt']) {
      const v = sc[k];
      if (typeof v === 'string' && v.trim()) promptParts.push(v.trim());
    }
  }
  const mediaMetaParts: string[] = [];
  if (Array.isArray(sc.candidatesUsed)) {
    for (const c of sc.candidatesUsed) {
      if (!c || typeof c !== 'object') continue;
      const obj = c as Record<string, unknown>;
      for (const k of ['title', 'filename', 'sourceFile']) {
        const v = obj[k];
        if (typeof v === 'string' && v.trim()) mediaMetaParts.push(v.trim());
      }
      if (Array.isArray(obj.tags)) {
        const t = obj.tags.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).join(' ');
        if (t) mediaMetaParts.push(t);
      }
    }
  }
  if (Array.isArray(sc.videoClips)) {
    for (const clip of sc.videoClips) {
      if (!clip || typeof clip !== 'object') continue;
      const obj = clip as Record<string, unknown>;
      for (const k of ['title', 'path', 'sourceFile']) {
        const v = obj[k];
        if (typeof v === 'string' && v.trim()) mediaMetaParts.push(v.trim());
      }
    }
  }
  for (const k of ['filename', 'sourceFile']) {
    const v = sc[k];
    if (typeof v === 'string' && v.trim()) mediaMetaParts.push(v.trim());
  }
  const mm = sc.mediaMeta as Record<string, unknown> | undefined;
  if (mm && typeof mm === 'object') {
    for (const k of ['title', 'description', 'category', 'filename']) {
      const v = mm[k];
      if (typeof v === 'string' && v.trim()) mediaMetaParts.push(v.trim());
    }
    if (Array.isArray(mm.tags)) {
      const tagsStr = mm.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).join(' ');
      if (tagsStr) mediaMetaParts.push(tagsStr);
    }
  }
  const atmosphereParts: string[] = [];
  for (const k of ['atmosphereFx', 'atmosphereTag', 'atmosphere_fx', 'atmosphere_tag']) {
    const v = sc[k];
    if (typeof v === 'string' && v.trim()) atmosphereParts.push(v.trim());
  }
  const ms = sc.motionSpec as Record<string, unknown> | undefined;
  const msData = ms?.data as Record<string, unknown> | undefined;
  if (msData && typeof msData === 'object') {
    for (const k of ['atmosphere', 'atmosphereFx']) {
      const v = msData[k];
      if (typeof v === 'string' && v.trim()) atmosphereParts.push(v.trim());
    }
  }

  const titleText =
    titleParts.length > 0
      ? titleParts.join('. ')
      : bodyParts.length > 0
        ? bodyParts.join('. ').split(/[.!?;:\n]+/)[0].trim()
        : '';
  const bodyText = bodyParts.join('. ');
  const sceneText = [...titleParts, ...bodyParts].join('. ');
  const promptText = promptParts.join('. ');
  const atmosphereText = atmosphereParts.join(' ');
  const visualContextText = [...promptParts, ...mediaMetaParts, ...atmosphereParts].join('. ');
  const hasExplicitVisualContext = visualContextText.trim().length > 0;
  return {
    titleText,
    bodyText,
    sceneText,
    promptText,
    visualContextText,
    atmosphereText,
    hasExplicitVisualContext,
  };
}

function matchPhysicalConceptInVisualOrAtmosphere(
  concept: string,
  visualContextText: string,
  atmosphereText: string
): { confirmed: boolean; matchedTerm: string | null } {
  const atmoFolded = foldAsciiLower(atmosphereText);
  const visFolded = foldAsciiLower(visualContextText);

  // Explicit atmosphereFx / atmosphereTag triggers (e.g. atmo_v495_lightning_subtle)
  // v5.0.5 Rule A: Thunder strictly requires explicit lightning/thunder — NEVER dark clouds, smoke, siege, or generic storm!
  if (concept === 'thunder') {
    if (
      /\b(?:lightning|thunder|thunderbolt|thunderstorm|simsek\w*|yildirim\w*|gok\s*gurultu\w*|gokgurultu\w*)\b/.test(
        atmoFolded
      )
    ) {
      return { confirmed: true, matchedTerm: 'atmosphere_lightning' };
    }
    return confirmThunderLightningInVisualTs(visualContextText);
  }
  if (concept === 'rain') {
    if (/\b(?:rain|rainfall|downpour|yagmur|saganak)\b/.test(atmoFolded)) {
      return { confirmed: true, matchedTerm: 'atmosphere_rain' };
    }
    const m = visFolded.match(/\b(?:rain|raining|rainy|rainfall|rainstorm|downpour|drizzle|yagmur\w*|saganak\w*)\b/);
    if (m) return { confirmed: true, matchedTerm: m[0] };
    return { confirmed: false, matchedTerm: null };
  }
  if (concept === 'fire') {
    if (/\b(?:fire|flame|ember|embers|torch|ates|alev)\b/.test(atmoFolded)) {
      return { confirmed: true, matchedTerm: 'atmosphere_fire' };
    }
    const m = visFolded.match(
      /\b(?:fire|flames?|flaming|torch\w*|campfire|bonfire|wildfire|inferno|blaze|blazing|embers?|brazier|ates\w*|alev\w*|mesale\w*|koz\w*|yangin\w*)\b/
    );
    if (m) return { confirmed: true, matchedTerm: m[0] };
    return { confirmed: false, matchedTerm: null };
  }
  if (concept === 'sea') {
    if (/\b(?:sea|ocean|waves?|water|river|stream|deniz|dalga|nehir)\b/.test(atmoFolded)) {
      return { confirmed: true, matchedTerm: 'atmosphere_sea' };
    }
    // v5.0.7 Coastal / Farmland / Dry-Land Water Shield:
    // NEVER trigger sea/river from "coastal", "kıyı", "kıyısında", "farmland", "wheat field", "plow", "soil".
    const strictWater = visFolded.match(
      /\b(?:ocean\s+waves?|sea\s+waves?|crashing\s+waves?|rolling\s+waves?|rough\s+sea|stormy\s+sea|open\s+sea|deep\s+sea|seascape|ship\s+sailing|sailing\s+ship\w*|harbor\s+water|flowing\s+river|rushing\s+river|river\s+rapids?|waterfall\w*|mountain\s+stream|flowing\s+stream|deniz\s+dalga\w*|dalgalar\w*|akan\s+nehir\w*|selale\w*|akarsu\w*)\b/
    );
    if (strictWater) return { confirmed: true, matchedTerm: strictWater[0] };
    const dryLandRe =
      /\b(?:wheat\s+field\w*|farmland\w*|farm\s+field\w*|plow(?:ing|ed|s)?|plough(?:ing|ed|s)?|ox\s+drawn|farmer\w*|saban\w*|tarla\w*|ciftci\w*|soil|toprak|excavation\w*|tomb\s+slabs?|dry\s+ruins?|stone\s+ruins?|coastal\s+(?:wheat|farm\w*|plain\w*|hills?|valley\w*|village\w*|fields?|land\w*))\b/;
    if (dryLandRe.test(visFolded)) {
      return { confirmed: false, matchedTerm: null };
    }
    const secWater = visFolded.match(
      /\b(?:ocean|waves?|waterfall\w*|river(?:\s+rapids)?|stream|brook|deniz\w*|okyanus\w*|dalga\w*|nehir\w*|irmak\w*|akarsu\w*|selale\w*)\b/
    );
    if (secWater) return { confirmed: true, matchedTerm: secWater[0] };
    return { confirmed: false, matchedTerm: null };
  }
  if (concept === 'wind') {
    if (/\b(?:wind|sandstorm|dust\s*storm|gale|ruzgar)\b/.test(atmoFolded)) {
      return { confirmed: true, matchedTerm: 'atmosphere_wind' };
    }
    const m = visFolded.match(
      /\b(?:sandstorm|dust\s+storm|desert\s+wind|howling\s+wind|windstorm|strong\s+wind|gale|blizzard|col\s+firtina\w*|kum\s+firtina\w*|ruzgar\w*|tipi)\b/
    );
    if (m) return { confirmed: true, matchedTerm: m[0] };
    return { confirmed: false, matchedTerm: null };
  }
  if (concept === 'battle') {
    const m = visFolded.match(
      /\b(?:battlefield|ancient\s+battle|warriors?\s+clashing|army\s+marching|soldiers?\s+fighting|angry\s+crowd|riot|bustling\s+crowd|ritual\s+crowd|savas\s+alani|meydan\s+savas\w*|kalabalik\s+isyan\w*)\b/
    );
    if (m) return { confirmed: true, matchedTerm: m[0] };
    return { confirmed: false, matchedTerm: null };
  }
  return { confirmed: false, matchedTerm: null };
}

/**
 * v5.0.4 Strict Visual Raptor Guard for `vulture_hawk` (`vulture.mp3`) & `eagle`:
 * Matches ONLY when visual prompt / visual description / filename / mediaMeta explicitly
 * contains a bird of prey in non-negated, non-depiction context.
 */
export function confirmRaptorConceptInVisualTs(
  visualContextText: string
): { confirmed: boolean; matchedTerm: string | null } {
  const raw = String(visualContextText || '').trim();
  if (!raw) return { confirmed: false, matchedTerm: null };

  const sentences = raw.split(/[.!?;:\n]+/);
  for (const sent of sentences) {
    const sentFolded = foldAsciiLower(sent);
    if (!sentFolded) continue;
    const re = new RegExp(STRICT_RAPTOR_VISUAL_RE.source, 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(sentFolded)) !== null) {
      if (isMatchNegatedInSentence(sentFolded, m.index, m.index + m[0].length)) {
        continue;
      }
      const prefixSlice = sentFolded.slice(Math.max(0, m.index - 12), m.index);
      if (/\b(?:0|zero|sifir)\s*$/.test(prefixSlice)) {
        continue;
      }
      if (findDepictionOrMotifContextTs(sentFolded, m.index, m.index + m[0].length) !== null) {
        continue;
      }
      return { confirmed: true, matchedTerm: m[0] };
    }
  }
  return { confirmed: false, matchedTerm: null };
}

const STRICT_THUNDER_LIGHTNING_VISUAL_RE =
  /\b(?:lightning(?:\s+bolts?|\s+strikes?|\s+flash(?:es)?)?|bolts?\s+of\s+lightning|thunderbolt\w*|thunderstorm\w*|thunder(?:ing|clap\w*)?|simsek\w*|yildirim\w*|gok\s*gurultu\w*|gokgurultu\w*|atmo[_\s]+[a-z0-9_\s]*lightning[a-z0-9_]*)\b/g;

/**
 * v5.0.5 Strict Lightning-Only Thunder Guard:
 * NEVER matches dark clouds, dark sky, smoke, stormy weather, or siege scenes.
 */
export function confirmThunderLightningInVisualTs(
  visualContextText: string
): { confirmed: boolean; matchedTerm: string | null } {
  const raw = String(visualContextText || '').trim();
  if (!raw) return { confirmed: false, matchedTerm: null };

  const sentences = raw.split(/[.!?;:\n]+/);
  for (const sent of sentences) {
    const sentFolded = foldAsciiLower(sent);
    if (!sentFolded) continue;
    const re = new RegExp(STRICT_THUNDER_LIGHTNING_VISUAL_RE.source, 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(sentFolded)) !== null) {
      if (isMatchNegatedInSentence(sentFolded, m.index, m.index + m[0].length)) {
        continue;
      }
      const prefixSlice = sentFolded.slice(Math.max(0, m.index - 12), m.index);
      if (/\b(?:0|zero|sifir)\s*$/.test(prefixSlice)) {
        continue;
      }
      if (!m[0].startsWith('atmo') && findDepictionOrMotifContextTs(sentFolded, m.index, m.index + m[0].length) !== null) {
        continue;
      }
      return { confirmed: true, matchedTerm: m[0] };
    }
  }
  return { confirmed: false, matchedTerm: null };
}

/**
 * 0-Quota preview of which automatic Event-SFX (and infographic Micro-SFX) would trigger
 * per scene, fully honoring `render-engine/micro_sfx.py` depiction/stone/relief/monument
 * negative shields, cooldown rules, and v4.9.7 Audio-Visual SFX Harmony rules:
 *  - Rule 1 (Anti-Hallucination): Physical/nature concepts (rain, thunder, fire, sea, wind, battle)
 *    are NEVER triggered from narration alone; visual/atmosphere confirmation is mandatory.
 *  - Rule 2 (Anti-Omission): Visual prompts / atmosphereFx (e.g. `atmo_v495_lightning_subtle`,
 *    rain, fire, sea, wind) automatically trigger matching SFX even if narration omits the word.
 */
export async function computeAutoSfxPlanPreview(params: {
  sfxRootDir: string;
  scenes: Array<Record<string, unknown>>;
  strictPlannedOnly?: boolean;
  allowAutoGuess?: boolean;
}): Promise<AutoSfxPlanPreviewItem[]> {
  const [files, userDefaults] = await Promise.all([
    scanSfxLibraryFiles(params.sfxRootDir),
    readUserSfxDefaults(params.sfxRootDir),
  ]);
  const strictPlannedOnly =
    params.allowAutoGuess === true ? false : params.strictPlannedOnly !== false;
  const eventRules = discoverEventRulesFromFiles(files);
  const scenes = Array.isArray(params.scenes) ? params.scenes : [];

  const results: AutoSfxPlanPreviewItem[] = [];
  let lastEventSec: number | null = null;
  let curStart = 0;

  for (let idx = 0; idx < scenes.length; idx++) {
    const sc = scenes[idx] || {};
    const orderNumber =
      typeof sc.orderNumber === 'number' && Number.isFinite(sc.orderNumber)
        ? sc.orderNumber
        : idx + 1;
    const sceneId = typeof sc.id === 'string' && sc.id ? sc.id : undefined;
    const rawStart = Number(sc.startSec ?? sc.startTime ?? curStart);
    const scStart = Number.isFinite(rawStart) ? Math.max(0, rawStart) : curStart;
    const rawDur = Number(sc.durationSec ?? 0);
    const scDur = Number.isFinite(rawDur) ? Math.max(0, rawDur) : 0;
    curStart = scStart + scDur;

    const customObj = sc.customSfx as { path?: unknown } | null | undefined;
    const hasCustomSfx = Boolean(
      customObj && typeof customObj === 'object' && typeof customObj.path === 'string' && customObj.path.trim()
    );
    const isLockedEmpty = sc.sfxLocked === true && !hasCustomSfx;
    const isMuted = sc.muteAutoSfx === true || sc.sfxMuted === true || isLockedEmpty;

    const {
      titleText,
      bodyText,
      sceneText,
      promptText,
      visualContextText,
      atmosphereText,
      hasExplicitVisualContext,
    } = extractSceneTitleAndBody(sc);
    const isMg = isInfographicSceneObj(sc);

    let item: AutoSfxPlanPreviewItem = {
      sceneIndex: idx,
      ...(sceneId ? { sceneId } : {}),
      orderNumber,
      kind: 'none',
    };

    if (isLockedEmpty) {
      results.push(item);
      continue;
    }

    // v5.2.0 Sıfır-Sürpriz: Varsayılan strictPlannedOnly modunda kelime/tema tahmini yapılmaz;
    // yalnızca sahnede açıkça `plannedSfx` varsa ve kütüphanede mevcutsa döner.
    if (strictPlannedOnly) {
      const plannedArr = Array.isArray(sc.plannedSfx)
        ? sc.plannedSfx.map((p) => (typeof p === 'string' ? p.trim().replace(/\\/g, '/').replace(/^\/+/, '') : '')).filter(Boolean)
        : [];
      if (!isMuted && !hasCustomSfx && plannedArr.length > 0 && files.length > 0) {
        const reqKey = plannedArr[0].toLowerCase();
        const reqBase = (reqKey.split('/').pop() || reqKey).trim();
        const matchedFile =
          files.find((f) => f.relPath.toLowerCase() === reqKey) ||
          files.find((f) => f.name.toLowerCase() === reqBase);
        if (matchedFile) {
          const matchedRule = eventRules.find(
            (r) => r.relPath.toLowerCase() === matchedFile.relPath.toLowerCase()
          );
          const userDefDb = lookupUserSfxDefaultDb(
            userDefaults,
            matchedFile.relPath,
            matchedFile.name
          );
          item = {
            sceneIndex: idx,
            ...(sceneId ? { sceneId } : {}),
            orderNumber,
            kind: 'event_sfx',
            concept: matchedRule?.concept || 'planned',
            labelTr: matchedRule?.labelTr || matchedFile.name,
            relPath: matchedFile.relPath,
            fileName: matchedFile.name,
            matchedTerm: 'plannedSfx',
            ...(userDefDb !== undefined ? { defaultVolumeDb: userDefDb } : {}),
          };
        }
      }
      results.push(item);
      continue;
    }

    if (eventRules.length > 0 && (sceneText || visualContextText)) {
      let blockedReason: string | null = null;
      let textToScan: string | null = sceneText;

      // Rule A: motion_graphic / infographic + depiction/monument/stone shield
      if (isMg && sceneText) {
        const mgDep = findDepictionOrMotifContextTs(sceneText);
        if (mgDep !== null) {
          blockedReason = `Tasvir/anıt/infografik kalkanı ('${mgDep}')`;
          textToScan = null;
        }
      }

      // Rule B: title/opening sentence contains depiction/stone/relief/monument term
      if (textToScan !== null && titleText) {
        const titleDep = findDepictionOrMotifContextTs(titleText);
        if (titleDep !== null) {
          const bodyFolded = foldAsciiLower(bodyText);
          const bodyHasDep = Boolean(bodyFolded && DEPICTION_CONTEXT_RE.test(bodyFolded));
          const bodyHasLive = Boolean(bodyFolded && LIVE_ACTION_OVERRIDE_RE.test(bodyFolded));
          if (!bodyFolded || bodyHasDep || !bodyHasLive) {
            blockedReason = `Başlık/taş/kabartma kalkanı ('${titleDep}')`;
            textToScan = null;
          } else {
            textToScan = bodyText;
          }
        }
      }

      if (textToScan === null && !atmosphereText && !visualContextText) {
        item = {
          ...item,
          blockedByDepictionShield: true,
          blockedReason: blockedReason || 'Tasvir/kabartma kalkanı',
        };
      } else {
        let bestMatch: { charPos: number; rule: DiscoveredEventRule; term: string } | null = null;
        let thunderMatch: { charPos: number; rule: DiscoveredEventRule; term: string } | null = null;
        let firstDepBlock: string | null = null;
        let firstVisualMismatchBlock: string | null = null;

        for (const rule of eventRules) {
          if (RAPTOR_VISUAL_REQUIRED_CONCEPTS.has(rule.concept)) {
            // v5.0.4 Strict Visual Raptor Guard: vulture/eagle NEVER trigger without explicit raptor visual
            const raptorCheck = confirmRaptorConceptInVisualTs(visualContextText);
            if (raptorCheck.confirmed && raptorCheck.matchedTerm) {
              const pos = 15;
              if (!bestMatch || pos < bestMatch.charPos) {
                bestMatch = { charPos: pos, rule, term: raptorCheck.matchedTerm };
              }
            } else if (textToScan) {
              const narRes = matchEventInText(textToScan, rule.terms);
              if (narRes.matched && narRes.matchedTerm && !firstVisualMismatchBlock) {
                firstVisualMismatchBlock = `Görselde yırtıcı kuş doğrulaması yok: '${rule.concept}' yalnızca görsel prompt/açıklama açıkça yırtıcı kuş içeriyorsa atanır`;
              }
            }
            continue;
          }

          const isPhysical = PHYSICAL_VISUAL_REQUIRED_CONCEPTS.has(rule.concept);

          if (isPhysical) {
            // v4.9.7 Rule 1 & Rule 2: Physical/nature SFX require visual/atmosphere confirmation!
            const visCheck = matchPhysicalConceptInVisualOrAtmosphere(
              rule.concept,
              visualContextText,
              atmosphereText
            );
            if (visCheck.confirmed && visCheck.matchedTerm) {
              // Confirmed visually or via atmosphereFx — trigger even if narration omits the word!
              const pos = rule.concept === 'thunder' ? 0 : 10;
              if (rule.concept === 'thunder') {
                thunderMatch = { charPos: pos, rule, term: visCheck.matchedTerm };
              }
              if (!bestMatch || pos < bestMatch.charPos) {
                bestMatch = { charPos: pos, rule, term: visCheck.matchedTerm };
              }
            } else if (textToScan) {
              // Check whether narration mentioned it without visual proof -> explicitly block!
              const narRes = matchEventInText(textToScan, rule.terms);
              if (narRes.matched && narRes.matchedTerm) {
                if (!firstVisualMismatchBlock) {
                  firstVisualMismatchBlock = hasExplicitVisualContext
                    ? `Görsel-SFX uyumsuzluğu: anlatımda '${narRes.matchedTerm}' geçiyor ancak görsel/atmosfer doğrulamıyor`
                    : `Görsel doğrulama yok: fiziksel SFX ('${narRes.matchedTerm}') yalnızca anlatımdan atanamaz`;
                }
              }
            }
            continue;
          }

          if (!textToScan) continue;
          const res = matchEventInText(textToScan, rule.terms);
          if (res.matched && res.charPos !== null && res.matchedTerm) {
            if (!bestMatch || res.charPos < bestMatch.charPos) {
              bestMatch = { charPos: res.charPos, rule, term: res.matchedTerm };
            }
          } else if (res.blockedByDepiction && !firstDepBlock) {
            firstDepBlock = res.blockedByDepiction;
          }
        }

        // v4.9.5 + v4.9.7: Visually/atmosphere-confirmed storm/lightning scenes prioritize thunder_lightning
        if (thunderMatch) {
          bestMatch = thunderMatch;
        }

        if (bestMatch) {
          const withinCooldown =
            lastEventSec !== null && scStart - lastEventSec < EVENT_SFX_COOLDOWN_SEC - 1e-6;
          if (!withinCooldown) {
            const userDefDb = lookupUserSfxDefaultDb(
              userDefaults,
              bestMatch.rule.relPath,
              bestMatch.rule.fileName
            );
            item = {
              sceneIndex: idx,
              ...(sceneId ? { sceneId } : {}),
              orderNumber,
              kind: 'event_sfx',
              concept: bestMatch.rule.concept,
              labelTr: bestMatch.rule.labelTr,
              relPath: bestMatch.rule.relPath,
              fileName: bestMatch.rule.fileName,
              matchedTerm: bestMatch.term,
              ...(userDefDb !== undefined ? { defaultVolumeDb: userDefDb } : {}),
            };
            // Only consume cooldown when scene is actually allowed to play auto Event-SFX
            if (!isMuted && !hasCustomSfx) {
              lastEventSec = scStart;
            }
          }
        } else if (firstVisualMismatchBlock) {
          item = {
            ...item,
            blockedByDepictionShield: true,
            blockedReason: firstVisualMismatchBlock,
          };
        } else if (firstDepBlock) {
          item = {
            ...item,
            blockedByDepictionShield: true,
            blockedReason: `Tasvir/kabartma kalkanı ('${firstDepBlock}')`,
          };
        }
      }
    }

    // Keep promptText referenced to preserve signature clarity
    void promptText;
    results.push(item);
  }

  return results;
}
