/**
 * Belgesel Stüdyosu v4.8.4 — 0-LLM YouTube Packager Self-Check Auditor
 *
 * Pure, deterministic, 0-LLM quality check for generated YouTube Publishing Packages:
 *  1. 0 Hashtag Rule (zero #etiket tags in description/body; ignores markdown headings)
 *  2. Sources Count Rule (5–7 academic / reliable sources)
 *  3. Chapter Timestamps Check (starts at 00:00, strictly increasing, >= 3 chapters)
 *  4. Pinned First Comment Presence ("Sabitlenecek İlk Yorum" section with substantive text)
 *  5. Respectful Curiosity / Polarization Shield (0 sensational clickbait / polarizing phrases)
 */

export type PackageAuditRuleId =
  | 'zero_hashtags'
  | 'sources_count'
  | 'chapter_timestamps'
  | 'pinned_comment'
  | 'respectful_curiosity';

export interface PackageAuditCheckItem {
  id: PackageAuditRuleId;
  label: string;
  passed: boolean;
  detail: string;
}

export interface YoutubePackageAuditReport {
  allPassed: boolean;
  passedCount: number;
  totalCount: number;
  checks: PackageAuditCheckItem[];
  metrics: {
    hashtagsFound: string[];
    sourceCount: number;
    chapterCount: number;
    chaptersStartAtZero: boolean;
    chaptersStrictlyIncreasing: boolean;
    hasPinnedComment: boolean;
    clickbaitHits: string[];
  };
}

const CLICKBAIT_FORBIDDEN_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: 'ŞOK', re: /(?<![\p{L}\p{N}_])şok(?:\s+eden|\s+olacaksınız|\s+gerçek)?(?![\p{L}\p{N}_])/iu },
  { label: 'SKANDAL', re: /(?<![\p{L}\p{N}_])skandal(?![\p{L}\p{N}_])/iu },
  { label: 'İNANAMAYACAKSINIZ', re: /(?<![\p{L}\p{N}_])inanamayacaksınız(?![\p{L}\p{N}_])/iu },
  { label: 'HERKES YANILIYOR', re: /(?<![\p{L}\p{N}_])herkes\s+yanılıyor(?![\p{L}\p{N}_])/iu },
  { label: 'YASAKLANAN GERÇEK', re: /(?<![\p{L}\p{N}_])yasaklanan\s+gerçek(?![\p{L}\p{N}_])/iu },
  { label: 'GİZLENEN BÜYÜK YALAN', re: /(?<![\p{L}\p{N}_])gizlenen\s+(?:büyük\s+)?yalan(?![\p{L}\p{N}_])/iu },
  { label: 'ASLINDA HEPSİ YALAN', re: /(?<![\p{L}\p{N}_])aslında\s+hepsi\s+yalan(?![\p{L}\p{N}_])/iu },
  { label: 'SİZDEN SAKLANAN', re: /(?<![\p{L}\p{N}_])sizden\s+saklanan(?![\p{L}\p{N}_])/iu },
  { label: 'KORKUNÇ GERÇEK', re: /(?<![\p{L}\p{N}_])korkunç\s+gerçek(?![\p{L}\p{N}_])/iu },
  { label: 'REZALET', re: /(?<![\p{L}\p{N}_])rezalet(?![\p{L}\p{N}_])/iu },
  { label: 'AĞZINIZ AÇIK KALACAK', re: /(?<![\p{L}\p{N}_])ağzınız\s+açık\s+kalacak(?![\p{L}\p{N}_])/iu },
  { label: 'TARİH YALAN SÖYLEDİ', re: /(?<![\p{L}\p{N}_])tarih\s+yalan\s+söyledi(?![\p{L}\p{N}_])/iu },
  { label: 'ÇILGINA DÖNDÜ', re: /(?<![\p{L}\p{N}_])çılgına\s+döndü(?![\p{L}\p{N}_])/iu },
  { label: 'SAHTE DİN / SAHTE PEYGAMBER', re: /(?<![\p{L}\p{N}_])sahte\s+(?:din|peygamber|inanç)(?![\p{L}\p{N}_])/iu },
  { label: 'Aşırı ünlem (!!!)', re: /!{3,}|\?!\?+/ },
];

const SOURCES_HEADER_RE =
  /^\s*(?:#{1,4}\s*)?(?:\*\*)?(?:\d+\.\s*)?(?:📚\s*)?(?:akademik\s+|güvenilir\s+|seçilmiş\s+)?(?:kaynaklar|kaynakça|referanslar|sources)(?:\s*\([^)]*\))?\s*:?(?:\*\*)?\s*$/iu;

const PINNED_COMMENT_HEADER_RE =
  /^\s*(?:#{1,4}\s*)?(?:\*\*)?(?:\d+\.\s*)?(?:📌\s*)?(?:sabitlenecek\s+(?:ilk\s+)?yorum|ilk\s+yorum(?:\s*\(sabitlenecek\))?|pinned\s+(?:first\s+)?comment)(?:\s*\([^)]*\))?\s*:?(?:\*\*)?(.*)$/iu;

const GENERIC_SECTION_HEADER_RE =
  /^\s*(?:#{1,4}\s+\S|(?:\*\*)?\d+\.\s+(?:[A-ZÇĞİÖŞÜ]|[\p{Extended_Pictographic}])|(?:\*\*)?(?:başlık|açıklama|bölümler|zaman\s+damgaları|etiketler|tags|thumbnail|kapak|sabitlenecek|ilk\s+yorum|notlar)\b[^.\n]{0,60}:?(?:\*\*)?\s*$)/iu;

const TIMESTAMP_LINE_RE =
  /^\s*(?:[-*•]\s*)?(?:\*\*)?(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\*\*)?\s*(?:[-–—|:]\s*|\s+)(\S.*)$/;

function parseTimestampSec(hOrM: string, mOrS: string, maybeS?: string): number {
  const a = Number(hOrM);
  const b = Number(mOrS);
  if (maybeS !== undefined) {
    const c = Number(maybeS);
    return a * 3600 + b * 60 + c;
  }
  return a * 60 + b;
}

function detectHashtags(packageText: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const lines = packageText.split(/\r?\n/);

  for (const line of lines) {
    // Skip Markdown headings (e.g. "# Title", "## 1. Başlık", "### Kaynaklar")
    if (/^\s*#{1,6}\s+/.test(line)) continue;

    // Match genuine hashtags (#tarih, #belgesel, #Göbeklitepe_2026) — ignores hex colors (#D99B26) & bare numbers (#1)
    const re = /(?:^|[\s([{"'“«])(#[\p{L}][\p{L}\p{N}_]{1,})/gu;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      const tag = m[1];
      // Exclude 6-char hex color codes like #AABBCC if preceded by color context
      if (/^#[0-9a-fA-F]{6}$/.test(tag)) continue;
      const key = tag.toLocaleLowerCase('tr-TR');
      if (!seen.has(key)) {
        seen.add(key);
        found.push(tag);
      }
    }
  }

  return found;
}

function countSourcesInPackage(packageText: string): number {
  const lines = packageText.split(/\r?\n/);
  let inSources = false;
  let count = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const lowered = trimmed.toLocaleLowerCase('tr-TR');

    if (!inSources) {
      if (SOURCES_HEADER_RE.test(lowered)) {
        inSources = true;
      }
      continue;
    }

    if (!trimmed) {
      continue;
    }

    // Stop when another major section starts (e.g., "## Sabitlenecek İlk Yorum", "### Thumbnail", "---")
    if (/^-{3,}$|^={3,}$/.test(trimmed)) {
      if (count > 0) break;
      continue;
    }
    if (
      PINNED_COMMENT_HEADER_RE.test(lowered) ||
      (/^\s*#{1,4}\s+\S/.test(raw) && !SOURCES_HEADER_RE.test(lowered))
    ) {
      break;
    }
    if (
      count > 0 &&
      /^(?:\*\*)?(?:etiketler|tags|thumbnail|kapak|sabitlenecek|ilk\s+yorum|bölümler|zaman\s+damgaları|açıklama)(?![\p{L}\p{N}_])/iu.test(
        lowered
      )
    ) {
      break;
    }

    // Count bulleted, numbered, or standalone citation lines (>= 12 chars)
    if (
      /^[-*•]\s+\S/.test(trimmed) ||
      /^\d{1,2}[.)]\s+\S/.test(trimmed) ||
      /^\[?\d{1,2}\]\s+\S/.test(trimmed) ||
      (trimmed.length >= 16 && !GENERIC_SECTION_HEADER_RE.test(lowered))
    ) {
      count += 1;
    }
  }

  return count;
}

function inspectChapterTimestamps(packageText: string): {
  count: number;
  startsAtZero: boolean;
  strictlyIncreasing: boolean;
} {
  const lines = packageText.split(/\r?\n/);
  const timestamps: number[] = [];

  for (const line of lines) {
    const m = line.match(TIMESTAMP_LINE_RE);
    if (!m) continue;
    const sec = parseTimestampSec(m[1], m[2], m[3]);
    if (!Number.isFinite(sec)) continue;
    timestamps.push(sec);
  }

  if (timestamps.length === 0) {
    return { count: 0, startsAtZero: false, strictlyIncreasing: false };
  }

  const startsAtZero = timestamps[0] === 0;
  let strictlyIncreasing = true;
  for (let i = 1; i < timestamps.length; i++) {
    if (timestamps[i] <= timestamps[i - 1]) {
      strictlyIncreasing = false;
      break;
    }
  }

  return {
    count: timestamps.length,
    startsAtZero,
    strictlyIncreasing,
  };
}

function detectPinnedFirstComment(packageText: string): boolean {
  const lines = packageText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].trim().toLocaleLowerCase('tr-TR').match(PINNED_COMMENT_HEADER_RE);
    if (!m) continue;

    // Inline comment text right after colon on the same line
    const inlineRest = String(m[1] || '')
      .replace(/^[:\-–—\s*"“”]+|["“”*\s]+$/g, '')
      .trim();
    if (inlineRest.length >= 15) return true;

    // Look ahead across the next lines until another section header
    const bodyLines: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const nextTrim = lines[j].trim();
      if (!nextTrim) {
        if (bodyLines.length > 0) break;
        continue;
      }
      if (/^#{1,4}\s+\S/.test(nextTrim) || /^-{3,}$|^={3,}$/.test(nextTrim)) {
        break;
      }
      if (SOURCES_HEADER_RE.test(nextTrim.toLocaleLowerCase('tr-TR'))) {
        break;
      }
      bodyLines.push(nextTrim);
    }

    const joined = bodyLines.join(' ').replace(/^["“”'*\s]+|["“”'*\s]+$/g, '').trim();
    if (joined.length >= 15) return true;
  }

  return false;
}

function detectClickbaitHits(packageText: string): string[] {
  const lowered = packageText.toLocaleLowerCase('tr-TR');
  const hits: string[] = [];
  for (const rule of CLICKBAIT_FORBIDDEN_PATTERNS) {
    if (rule.re.test(lowered)) {
      hits.push(rule.label);
    }
  }
  return hits;
}

/**
 * Runs a 5-point deterministic 0-LLM audit on a generated YouTube Publishing Package.
 */
export function auditYoutubePackage(packageText: string): YoutubePackageAuditReport {
  const safeText = String(packageText || '');

  const hashtagsFound = detectHashtags(safeText);
  const sourceCount = countSourcesInPackage(safeText);
  const chapters = inspectChapterTimestamps(safeText);
  const hasPinnedComment = detectPinnedFirstComment(safeText);
  const clickbaitHits = detectClickbaitHits(safeText);

  const zeroHashtagsPassed = hashtagsFound.length === 0;
  const sourcesPassed = sourceCount >= 5 && sourceCount <= 7;
  const chaptersPassed =
    chapters.count >= 3 && chapters.startsAtZero && chapters.strictlyIncreasing;
  const pinnedPassed = hasPinnedComment;
  const respectfulPassed = clickbaitHits.length === 0;

  const checks: PackageAuditCheckItem[] = [
    {
      id: 'zero_hashtags',
      label: '0 Hashtag',
      passed: zeroHashtagsPassed,
      detail: zeroHashtagsPassed
        ? 'Açıklamada #etiket yok'
        : `${hashtagsFound.length} hashtag bulundu (${hashtagsFound.slice(0, 3).join(', ')})`,
    },
    {
      id: 'sources_count',
      label: 'Kaynaklar (5–7)',
      passed: sourcesPassed,
      detail: sourcesPassed
        ? `${sourceCount} akademik kaynak doğrulandı`
        : sourceCount === 0
          ? 'Kaynakça bölümü bulunamadı (5–7 önerilir)'
          : `${sourceCount} kaynak bulundu (ideal aralık: 5–7)`,
    },
    {
      id: 'chapter_timestamps',
      label: 'Bölüm Zamanları',
      passed: chaptersPassed,
      detail: chaptersPassed
        ? `00:00 başlangıçlı ${chapters.count} artan bölüm`
        : chapters.count < 3
          ? `${chapters.count} zaman damgası var (en az 3 olmalı)`
          : !chapters.startsAtZero
            ? 'İlk bölüm 00:00 ile başlamalı'
            : 'Bölüm zaman damgaları artan sırada değil',
    },
    {
      id: 'pinned_comment',
      label: 'İlk Yorum',
      passed: pinnedPassed,
      detail: pinnedPassed
        ? 'Sabitlenecek ilk yorum hazır'
        : 'Sabitlenecek İlk Yorum bölümü eksik',
    },
    {
      id: 'respectful_curiosity',
      label: 'Saygılı Merak',
      passed: respectfulPassed,
      detail: respectfulPassed
        ? '0 sansasyonel / kutuplaştırıcı ifade'
        : `Clickbait uyarısı: ${clickbaitHits.slice(0, 2).join(', ')}`,
    },
  ];

  const passedCount = checks.filter((c) => c.passed).length;

  return {
    allPassed: passedCount === checks.length,
    passedCount,
    totalCount: checks.length,
    checks,
    metrics: {
      hashtagsFound,
      sourceCount,
      chapterCount: chapters.count,
      chaptersStartAtZero: chapters.startsAtZero,
      chaptersStrictlyIncreasing: chapters.strictlyIncreasing,
      hasPinnedComment,
      clickbaitHits,
    },
  };
}
