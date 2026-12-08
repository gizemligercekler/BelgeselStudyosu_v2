/**
 * v4.0-D: Strict maritime gate for the `ship` / `sailing_ship` cinema actor
 * (blue ocean strip + sailboat in the bottom 25% of a scene).
 *
 * Allowed ONLY when the scene text is explicitly about seafaring AND is NOT a
 * temple / worship / stone-pillar / desert / sky / god scene.
 * Mirrors `shipAllowedForText` in motion-engine/templates/{living_photo,cinematic_scene}.html.
 */

const MARITIME_RE =
  /(?<![a-zçğıöşü])(?:gemi|yelkenli|donanma|deniz\s+sefer|okyanus|akdeniz\s+ticaret|liman|kalyon|denizci|ship|sailing|fleet|voyage\s+at\s+sea|ocean|maritime|naval)/i;

const SHIP_FORBID_RE =
  /(?<![a-zçğıöşü])(?:tap[ıi]nak|ibadet|mabet|kutsal|tanr[ıi]|g[öo]bekli|s[üu]tun|ta[sş]\s+dev|ta[sş]\s+s[üu]tun|[cç][öo]l|g[öo]ky[üu]z|i[cç]\s+mek[aâ]n|temple|worship|sanctuary|shrine|pillar|monolith|desert|god(?:s|dess)?(?![a-z])|deity)/i;

export const SHIP_ACTOR_TYPES: ReadonlySet<string> = new Set([
  'ship',
  'sailing_ship',
  'vessel',
  'boat',
  'galley',
]);

export function isShipAllowedForText(...parts: Array<string | undefined | null>): boolean {
  const text = parts
    .map((p) => String(p || ''))
    .join(' ')
    .toLocaleLowerCase('tr-TR');
  return MARITIME_RE.test(text) && !SHIP_FORBID_RE.test(text);
}

export function isShipActorType(type: unknown): boolean {
  return SHIP_ACTOR_TYPES.has(String(type || '').trim().toLowerCase());
}
