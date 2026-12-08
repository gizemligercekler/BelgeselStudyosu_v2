/**
 * v3.8-C Isolated Unit Tests — Semantic Payload Highlight Auditor & Rescuer
 * Verifies universal Turkish filler-trap rejection, payload scoring, LLM preservation,
 * empty-highlight fallback, abbreviation-safe sentence splitting, and prompt/template guards.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isWeakFillerHighlight,
  pickBestSemanticHighlight,
  sanitizeHighlighterHighlights,
  sanitizeHighlighterPhrase,
  splitTurkishSentences,
} from '../server/motionTextSanitizer.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');

function runTests() {
  // -------------------------------------------------------------------------
  // Test 1: Göbeklitepe örneği (dolgu kanca reddi -> asıl çarpıcı gerçek)
  // -------------------------------------------------------------------------
  const t1Excerpt =
    "Ama ürpertici bir detay hemen dikkatinizi çeker. Göbeklitepe'deki bu taş devlerin hiçbirinin yüzü yoktur.";
  const t1Bad = 'detay hemen dikkatinizi çeker.';
  assert.equal(
    isWeakFillerHighlight(t1Bad, t1Excerpt),
    true,
    'Test 1: bad filler highlight must be flagged as weak'
  );
  const t1Out = sanitizeHighlighterPhrase(t1Excerpt, t1Bad);
  console.log('[Test 1]', JSON.stringify({ input: t1Bad, output: t1Out }));
  assert.ok(
    t1Out === 'hiçbirinin yüzü yoktur' || t1Out === 'taş devlerin hiçbirinin yüzü yoktur',
    `Test 1 expected "hiçbirinin yüzü yoktur" (or "taş devlerin hiçbirinin yüzü yoktur"), got "${t1Out}"`
  );
  assert.ok(
    !/dikkat|detay/i.test(t1Out),
    `Test 1 output must not contain filler words, got "${t1Out}"`
  );
  assert.equal(
    sanitizeHighlighterHighlights(t1Excerpt, [t1Bad])[0],
    t1Out,
    'Test 1 array wrapper must match phrase rescuer'
  );

  // -------------------------------------------------------------------------
  // Test 2: Bilim örneği (sayısal olgu / hız öbeği seçimi)
  // -------------------------------------------------------------------------
  const t2Excerpt =
    'Fakat asıl şaşırtıcı detay burada gizli. Işık boşlukta saniyede 300.000 kilometre hızla ilerler.';
  const t2Bad = 'şaşırtıcı detay burada gizli';
  assert.equal(
    isWeakFillerHighlight(t2Bad, t2Excerpt),
    true,
    'Test 2: bad filler highlight must be flagged as weak'
  );
  const t2Out = sanitizeHighlighterPhrase(t2Excerpt, t2Bad);
  console.log('[Test 2]', JSON.stringify({ input: t2Bad, output: t2Out }));
  assert.ok(
    t2Out.includes('300.000 kilometre'),
    `Test 2 expected phrase containing "300.000 kilometre", got "${t2Out}"`
  );
  assert.ok(
    !/şaşırtıcı|detay|gizli/i.test(t2Out),
    `Test 2 output must not contain filler words, got "${t2Out}"`
  );

  // -------------------------------------------------------------------------
  // Test 3: Tarih örneği (çarpıcı eylem / çelişki seçimi)
  // -------------------------------------------------------------------------
  const t3Excerpt =
    'İşte tam bu noktada her şey değişti. Roma ordusu tek bir kılıç çekmeden teslim oldu.';
  const t3Bad = 'tam bu noktada her şey';
  assert.equal(
    isWeakFillerHighlight(t3Bad, t3Excerpt),
    true,
    'Test 3: bad filler highlight must be flagged as weak'
  );
  const t3Out = sanitizeHighlighterPhrase(t3Excerpt, t3Bad);
  console.log('[Test 3]', JSON.stringify({ input: t3Bad, output: t3Out }));
  assert.ok(
    t3Out === 'tek bir kılıç çekmeden teslim oldu' || t3Out === 'kılıç çekmeden teslim oldu',
    `Test 3 expected "tek bir kılıç çekmeden teslim oldu" or "kılıç çekmeden teslim oldu", got "${t3Out}"`
  );

  // -------------------------------------------------------------------------
  // Test 4: İyi LLM vurgusu dokunmadan korunmalı
  // -------------------------------------------------------------------------
  const t4Excerpt = 'İnsanlık ilk kez toprağa tohum ekti.';
  const t4Good = 'ilk kez toprağa';
  assert.equal(
    isWeakFillerHighlight(t4Good, t4Excerpt),
    false,
    'Test 4: valid LLM payload highlight must NOT be flagged as weak'
  );
  const t4Out = sanitizeHighlighterPhrase(t4Excerpt, t4Good);
  console.log('[Test 4]', JSON.stringify({ input: t4Good, output: t4Out }));
  assert.equal(t4Out, t4Good, `Test 4 must preserve good LLM highlight "${t4Good}", got "${t4Out}"`);

  // -------------------------------------------------------------------------
  // Test 5: Boş vurgu fallback -> anlamlı payload otomatik seçimi
  // -------------------------------------------------------------------------
  const t5Excerpt =
    'Buna göre ilginç olan şu ki Dr. Klaus Schmidt M.Ö. 9600 yılına tarihlenen 12.000 yıllık anıtı ortaya çıkardı.';
  const t5Out = sanitizeHighlighterPhrase(t5Excerpt, '');
  console.log('[Test 5]', JSON.stringify({ input: '', output: t5Out }));
  assert.ok(
    t5Out.length >= 6 && t5Excerpt.toLocaleLowerCase('tr-TR').includes(t5Out.toLocaleLowerCase('tr-TR')),
    `Test 5 must return a verbatim non-empty payload phrase, got "${t5Out}"`
  );
  assert.ok(
    !/ilginç|buna göre/i.test(t5Out),
    `Test 5 fallback must avoid filler words, got "${t5Out}"`
  );
  assert.ok(
    /\d/.test(t5Out),
    `Test 5 fallback should prioritize concrete historical year/number, got "${t5Out}"`
  );

  // Extra check: abbreviation-safe sentence splitting (M.Ö., M.S., Dr., 300.000)
  const abbrevSents = splitTurkishSentences(t5Excerpt);
  assert.equal(
    abbrevSents.length,
    1,
    `Abbreviation-safe splitter must not break on Dr. / M.Ö. / 12.000 (got ${abbrevSents.length} sentences)`
  );

  // Extra check: pickBestSemanticHighlight directly on empty / single sentence
  const t5b = pickBestSemanticHighlight('İnsanlık ilk kez toprağa tohum ekti.');
  assert.ok(t5b.includes('ilk kez'), `Single sentence fallback should pick "ilk kez...", got "${t5b}"`);

  // Static check: highlighter_doc.html must have ZERO Math.random() and use continuous .hl-phrase
  const hlHtmlPath = path.join(repoRoot, 'motion-engine', 'templates', 'highlighter_doc.html');
  const hlHtml = fs.readFileSync(hlHtmlPath, 'utf8');
  assert.equal(/Math\.random\s*\(/i.test(hlHtml), false, 'highlighter_doc.html must have 0 Math.random()');
  assert.ok(hlHtml.includes('.hl-phrase'), 'highlighter_doc.html must use continuous .hl-phrase ribbon');
  assert.ok(
    hlHtml.includes('box-decoration-break: clone'),
    'highlighter_doc.html must include box-decoration-break: clone for continuous multi-line stroke'
  );
  assert.ok(
    hlHtml.includes('isWeakFillerHighlight') && hlHtml.includes('pickBestSemanticHighlight'),
    'highlighter_doc.html must include deterministic semantic highlight rescuer fallback'
  );

  console.log('ALL v3.8-C SEMANTIC HIGHLIGHTER TESTS PASSED (5/5 + GUARDS OK)');
}

runTests();
