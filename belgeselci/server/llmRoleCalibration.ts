/**
 * Belgesel Stüdyosu v5.2.21 — 3-Model (`Helium / Hydrogen / Flash 3.8`) Görev Kalibrasyonu
 *
 * Saf, 0-maliyetli ve deterministik sistem talimatı kalibrasyon yardımcısı:
 * - `gemini-3.8-flash` (3. kademe hızlı yedek) devreye girdiğinde özetleme/kısaltma eğilimini
 *   engellemek ve JSON şema + görsel prompt + harness disiplini eksiksizliğini korumak için
 *   kısa, keskin bir kalite kalkanı döndürür.
 * - `gemini-4-helium` (1. sıra birincil) ve `gemini-4-hydrogen` (2. sıra akıllı yedek) için
 *   boş dize döndürür; mevcut token bütçesini şişirmez ve JSON şemalarını bozmaz.
 *
 * %100 Evrensel · 0 LLM Çağrısı · 0 Yan Etki
 */

const FLASH_38_QUALITY_SHIELD =
  '[KALİTE KALKANI · FLASH YEDEK KALİBRASYONU] Hızlı yedek modundasın: ASLA özetleme, kısaltma veya alan atlama yapma. İstenen tüm JSON alanlarını ve şema anahtarlarını eksiksiz doldur; görsel promptları dönem-sadık, sinematik, zengin ve yazısız (strictly no text, no letters, no watermark) üret; sistem talimatındaki tüm harness kurallarına ve yasaklarına harfiyen uy.';

/**
 * Returns a concise model-specific calibration hint to append to text `systemInstruction`
 * when the tier-3 fast backup (`gemini-3.8-flash`) is invoked.
 *
 * - `gemini-3.8-flash` -> sharp anti-truncation & JSON/harness fidelity shield
 * - `gemini-4-helium` / `gemini-4-hydrogen` -> `''` (zero token overhead)
 */
export function buildModelCalibrationHint(modelName: string): string {
  const normalized = String(modelName || '').trim().toLowerCase();
  if (!normalized) return '';
  if (normalized === 'gemini-4-helium' || normalized === 'gemini-4-hydrogen') {
    return '';
  }
  if (normalized === 'gemini-3.8-flash' || /^gemini-3\.8-flash\b/.test(normalized)) {
    return FLASH_38_QUALITY_SHIELD;
  }
  return '';
}

/**
 * Safely appends `buildModelCalibrationHint(modelName)` to an existing Gemini
 * `config.systemInstruction` without mutating the original object or altering calls
 * that do not carry a `systemInstruction`.
 */
export function applyModelCalibrationToGeminiConfig<
  T extends Record<string, unknown> | { systemInstruction?: unknown } | undefined,
>(config: T, modelName: string): T {
  if (!config || !('systemInstruction' in config) || config.systemInstruction == null) return config;
  const hint = buildModelCalibrationHint(modelName);
  if (!hint) return config;

  const sys = config.systemInstruction;
  if (typeof sys === 'string') {
    const trimmed = sys.trim();
    if (!trimmed || trimmed.includes(hint)) return config;
    return {
      ...config,
      systemInstruction: `${trimmed}\n\n${hint}`,
    };
  }

  if (Array.isArray(sys)) {
    const alreadyHas = sys.some(
      (part) =>
        (typeof part === 'string' && part.includes(hint)) ||
        (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' && ((part as { text: string }).text.includes(hint)))
    );
    if (alreadyHas) return config;
    return {
      ...config,
      systemInstruction: [...sys, { text: hint }],
    };
  }

  if (typeof sys === 'object') {
    const sysObj = sys as { parts?: unknown[]; text?: unknown };
    if (Array.isArray(sysObj.parts)) {
      const alreadyHas = sysObj.parts.some(
        (part) =>
          part &&
          typeof part === 'object' &&
          typeof (part as { text?: unknown }).text === 'string' &&
          (part as { text: string }).text.includes(hint)
      );
      if (alreadyHas) return config;
      return {
        ...config,
        systemInstruction: {
          ...sysObj,
          parts: [...sysObj.parts, { text: hint }],
        },
      };
    }
    if (typeof sysObj.text === 'string' && sysObj.text.trim()) {
      if (sysObj.text.includes(hint)) return config;
      return {
        ...config,
        systemInstruction: {
          ...sysObj,
          text: `${sysObj.text.trim()}\n\n${hint}`,
        },
      };
    }
  }

  return config;
}
