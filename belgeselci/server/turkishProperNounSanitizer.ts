/**
 * Belgesel Stüdyosu v5.0.7 — 0-LLM Deterministik Türkçe Özel İsim & İmla Kalkanı (#109 Dersi)
 *
 * Kelime sınırı korumalı, yanlış-pozitifsiz sözlük:
 * - FÜRAT -> FIRAT, Fürat -> Fırat, fürat -> fırat (eklerle birlikte: FÜRAT'IN -> FIRAT'IN)
 * - MEZEPOTAMYA -> MEZOPOTAMYA, Mezepotamya -> Mezopotamya, mezepotamya -> mezopotamya
 * - MEZOPATAMYA -> MEZOPOTAMYA, Mezopatamya -> Mezopotamya
 * - BABİLONYA -> BABİL, Babilonya -> Babil, babilonya -> babil
 * - ARKEOLOJİKSEL -> ARKEOLOJİK, Arkeolojiksel -> Arkeolojik
 * - ŞÜMER -> SÜMER, Şümer -> Sümer, şümer -> sümer
 * - MİTOLOJİKSEL -> MİTOLOJİK, Mitolojiksel -> Mitolojik
 * - UGERİT -> UGARİT, Ugerit -> Ugarit
 * - FENİKELİER -> FENİKELİLER, Fenikelier -> Fenikeliler
 * - ASURLARLAR -> ASURLULAR, Asurlarlar -> Asurlular
 */

export interface ProperNounCorrectionMatch {
    from: string;
    to: string;
    ruleId: string;
    index: number;
}

export interface ProperNounSanitizeResult {
    text: string;
    changed: boolean;
    matches: ProperNounCorrectionMatch[];
}

interface ProperNounRule {
    id: string;
    /** Match the misspelled stem case-insensitively (using Turkish-aware char classes). */
    stemPattern: string;
    /** Replacement variants matching original casing. */
    upper: string;
    title: string;
    lower: string;
    /** Optional: if true, also allow Turkish suffixes immediately after apostrophe or directly attached? Default: stem boundary or apostrophe boundary. */
    allowDirectSuffix?: boolean;
}

const TR_WORD_CHAR = 'A-Za-zÇĞİÖŞÜçğıöşüİı0-9';

const PROPER_NOUN_RULES: ProperNounRule[] = [
    {
        id: 'firat',
        stemPattern: '(?:FÜRAT|Fürat|fürat|FURAT|Furat|furat)',
        upper: 'FIRAT',
        title: 'Fırat',
        lower: 'fırat',
    },
    {
        id: 'mezopotamya_e',
        stemPattern: '(?:MEZEPOTAMYA|Mezepotamya|mezepotamya)',
        upper: 'MEZOPOTAMYA',
        title: 'Mezopotamya',
        lower: 'mezopotamya',
        allowDirectSuffix: true,
    },
    {
        id: 'mezopotamya_a',
        stemPattern: '(?:MEZOPATAMYA|Mezopatamya|mezopatamya)',
        upper: 'MEZOPOTAMYA',
        title: 'Mezopotamya',
        lower: 'mezopotamya',
        allowDirectSuffix: true,
    },
    {
        id: 'babilonya',
        stemPattern: '(?:BABİLONYA|BABILONYA|Babilonya|babilonya)',
        upper: 'BABİL',
        title: 'Babil',
        lower: 'babil',
    },
    {
        id: 'arkeolojiksel',
        stemPattern: '(?:ARKEOLOJİKSEL|ARKEOLOJIKSEL|Arkeolojiksel|arkeolojiksel)',
        upper: 'ARKEOLOJİK',
        title: 'Arkeolojik',
        lower: 'arkeolojik',
    },
    {
        id: 'mitolojiksel',
        stemPattern: '(?:MİTOLOJİKSEL|MITOLOJIKSEL|Mitolojiksel|mitolojiksel)',
        upper: 'MİTOLOJİK',
        title: 'Mitolojik',
        lower: 'mitolojik',
    },
    {
        id: 'sumer',
        stemPattern: '(?:ŞÜMER|Şümer|şümer)',
        upper: 'SÜMER',
        title: 'Sümer',
        lower: 'sümer',
        allowDirectSuffix: true,
    },
    {
        id: 'ugarit',
        stemPattern: '(?:UGERİT|UGERIT|Ugerit|ugerit)',
        upper: 'UGARİT',
        title: 'Ugarit',
        lower: 'ugarit',
    },
    {
        id: 'fenikeliler',
        stemPattern: '(?:FENİKELİER|FENIKELIER|Fenikelier|fenikelier)',
        upper: 'FENİKELİLER',
        title: 'Fenikeliler',
        lower: 'fenikeliler',
    },
    {
        id: 'asurlular',
        stemPattern: '(?:ASURLARLAR|Asurlarlar|asurlarlar)',
        upper: 'ASURLULAR',
        title: 'Asurlular',
        lower: 'asurlular',
    },
];

function isAllUpperTr(s: string): boolean {
    return s === s.toLocaleUpperCase('tr-TR') && s !== s.toLocaleLowerCase('tr-TR');
}

function isAllLowerTr(s: string): boolean {
    return s === s.toLocaleLowerCase('tr-TR');
}

function chooseCasedReplacement(matched: string, rule: ProperNounRule): string {
    if (isAllUpperTr(matched)) return rule.upper;
    if (isAllLowerTr(matched)) return rule.lower;
    return rule.title;
}

/**
 * Deterministic, word-boundary-safe Turkish proper noun & spelling sanitizer.
 * Preserves apostrophe suffixes (e.g. "FÜRAT'IN" -> "FIRAT'IN", "Mezepotamya'da" -> "Mezopotamya'da").
 */
export function sanitizeTurkishProperNouns(input: string): ProperNounSanitizeResult {
    if (typeof input !== 'string' || !input) {
        return { text: input || '', changed: false, matches: [] };
    }

    let current = input;
    const matches: ProperNounCorrectionMatch[] = [];

    for (const rule of PROPER_NOUN_RULES) {
        // Left boundary: start of string or non-Turkish-word char.
        // Right boundary: end of string, apostrophe (ASCII or curly), or non-Turkish-word char
        // (or if allowDirectSuffix is true, also allow Turkish derivational suffixes like "lı/li/lu/lü/lar/ler").
        const rightBoundary = rule.allowDirectSuffix
            ? `(?=$|['’]|[^${TR_WORD_CHAR}]|(?:lı|li|lu|lü|lar|ler|LI|Lİ|LU|LÜ|LAR|LER)(?=$|['’]|[^${TR_WORD_CHAR}]))`
            : `(?=$|['’]|[^${TR_WORD_CHAR}])`;
        const re = new RegExp(`(^|[^${TR_WORD_CHAR}])(${rule.stemPattern})${rightBoundary}`, 'g');

        current = current.replace(re, (full, prefix: string, word: string, offset: number) => {
            const replacement = chooseCasedReplacement(word, rule);
            if (replacement === word) return full;
            matches.push({
                from: word,
                to: replacement,
                ruleId: rule.id,
                index: offset + prefix.length,
            });
            return `${prefix}${replacement}`;
        });
    }

    return {
        text: current,
        changed: matches.length > 0 && current !== input,
        matches,
    };
}

export function detectTurkishProperNounErrors(input: string): ProperNounCorrectionMatch[] {
    return sanitizeTurkishProperNouns(input).matches;
}

/**
 * Safely sanitizes only visible text nodes inside HTML (never touches tags, scripts, styles, or attributes).
 */
export function sanitizeHtmlVisibleTurkishProperNouns(html: string): ProperNounSanitizeResult {
    if (typeof html !== 'string' || !html) {
        return { text: html || '', changed: false, matches: [] };
    }

    const matches: ProperNounCorrectionMatch[] = [];
    // Split preserving <script>...</script>, <style>...</style>, HTML comments, and HTML tags untouched.
    const tokenRe = /(<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>|<!--[\s\S]*?-->|<[^>]+>)/gi;
    const parts = html.split(tokenRe);
    let changed = false;

    for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (!part || i % 2 === 1) continue; // odd indices are tags/scripts/styles/comments
        const res = sanitizeTurkishProperNouns(part);
        if (res.changed) {
            parts[i] = res.text;
            changed = true;
            matches.push(...res.matches);
        }
    }

    return {
        text: changed ? parts.join('') : html,
        changed,
        matches,
    };
}

export interface SceneTurkishTextSanitizeReport {
    changed: boolean;
    changes: Array<{ field: string; from: string; to: string; matches: ProperNounCorrectionMatch[] }>;
    previousFields: {
        cleanTitle?: string;
        title?: string;
        era?: string;
        motionSpecData?: Record<string, string | undefined>;
    };
}

const MOTION_SPEC_TEXT_KEYS = ['title', 'subtitle', 'era', 'headline', 'eraLabel'] as const;

/**
 * Sanitizes Turkish proper nouns in safe display fields of a scene in-place (optional mutate=true)
 * and returns a full snapshot of previous values for 1-click revert.
 */
export function sanitizeSceneTurkishTextFields(
    scene: any,
    options?: { mutate?: boolean }
): SceneTurkishTextSanitizeReport {
    const mutate = options?.mutate !== false;
    const changes: SceneTurkishTextSanitizeReport['changes'] = [];
    const previousFields: SceneTurkishTextSanitizeReport['previousFields'] = {};

    if (!scene || typeof scene !== 'object') {
        return { changed: false, changes, previousFields };
    }

    const checkTopField = (key: 'cleanTitle' | 'title' | 'era') => {
        const val = scene[key];
        if (typeof val !== 'string' || !val.trim()) return;
        const res = sanitizeTurkishProperNouns(val);
        if (res.changed) {
            previousFields[key] = val;
            changes.push({ field: key, from: val, to: res.text, matches: res.matches });
            if (mutate) scene[key] = res.text;
        }
    };

    checkTopField('cleanTitle');
    checkTopField('title');
    checkTopField('era');

    const specData = scene.motionSpec && typeof scene.motionSpec === 'object' ? scene.motionSpec.data : null;
    if (specData && typeof specData === 'object') {
        for (const key of MOTION_SPEC_TEXT_KEYS) {
            const val = specData[key];
            if (typeof val !== 'string' || !val.trim()) continue;
            const res = sanitizeTurkishProperNouns(val);
            if (res.changed) {
                if (!previousFields.motionSpecData) previousFields.motionSpecData = {};
                previousFields.motionSpecData[key] = val;
                changes.push({ field: `motionSpec.data.${key}`, from: val, to: res.text, matches: res.matches });
                if (mutate) specData[key] = res.text;
            }
        }
    }

    return {
        changed: changes.length > 0,
        changes,
        previousFields,
    };
}
