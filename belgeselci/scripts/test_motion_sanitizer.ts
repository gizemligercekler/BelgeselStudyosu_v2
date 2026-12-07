/**
 * Isolated unit & smoke tests for:
 *  - Turkish Title Case with apostrophes & i->İ / ı->I rules
 *  - Generic scene title filtering ("Sahne 4", "Sahne 9", "Sahne 13", "Scene 2", "Clip 1", "Bölüm Yok")
 *  - Broken / half-cut sentence fragment blocking ("Ama o tepede,", "Arkeologların", "...şölenler düzenleyip")
 *  - custom_html post-sanitization (SAHNE ZAMANI, SAHNE AKIŞI, BELGESEL ANLATIMI, 10.4s / 15.9s, 00:11 / 00:20)
 */
import assert from 'node:assert/strict';
import {
  isBrokenSentenceFragment,
  isGenericSceneTitle,
  sanitizeCustomMotionHtml,
  sanitizeMotionSubtitle,
  sanitizeMotionTitle,
  toTurkishTitleCase,
  toTurkishTitleWord,
} from '../server/motionTextSanitizer.ts';

function runTests() {
  // 1. Turkish Title Case + Apostrophe & Dotted/Dotless I rules
  assert.equal(
    toTurkishTitleCase("şanlıurfa ovası'nda"),
    "Şanlıurfa Ovası'nda",
    'Straight apostrophe suffix must stay lowercase'
  );
  assert.equal(
    toTurkishTitleCase("ŞANLIURFA OVASI'NDA"),
    "Şanlıurfa Ovası'nda",
    'ALL CAPS with straight apostrophe must not become Ovası Nda'
  );
  assert.equal(
    toTurkishTitleCase('göbeklitepe’nin ilk tapınağı'),
    'Göbeklitepe’nin İlk Tapınağı',
    'Curly apostrophe suffix stays lowercase and i->İ'
  );
  assert.equal(
    toTurkishTitleCase("istanbul'da ısparta'nın izleri"),
    "İstanbul'da Isparta'nın İzleri",
    'Turkish i->İ and ı->I rules'
  );
  assert.equal(
    toTurkishTitleCase("DNA'SI ve ABD'NİN M.Ö. 9600'DE izi"),
    "DNA'sı ve ABD'nin M.Ö. 9600'de İzi",
    'Acronyms, era markers, and numbers with apostrophe suffixes'
  );
  assert.equal(
    toTurkishTitleWord("ovası'nda", true),
    "Ovası'nda",
    'Single word helper preserves apostrophe suffix'
  );

  // 2. Generic scene title rejection
  for (const generic of [
    '',
    '   ',
    'Sahne 4',
    'Sahne #9',
    'SAHNE 13',
    'Scene 2',
    'Clip 5',
    'Klip #1',
    'Bölüm Yok',
    'Tarihsel Sahne',
    'Belgesel Sahnesi',
  ]) {
    assert.equal(isGenericSceneTitle(generic), true, `Expected generic title: "${generic}"`);
    assert.equal(sanitizeMotionTitle(generic), '', `Expected sanitized empty for: "${generic}"`);
  }

  for (const valid of [
    "Göbeklitepe'de Şafak Vakti",
    'T Biçimli Dikilitaşlar',
    'M.Ö. 9600 · Yukarı Mezopotamya',
  ]) {
    assert.equal(isGenericSceneTitle(valid), false, `Expected non-generic title: "${valid}"`);
    assert.equal(sanitizeMotionTitle(valid, 50), valid, `Expected preserved title: "${valid}"`);
  }

  // 3. Partial / broken sentence blocking
  for (const broken of [
    'Ama o tepede,',
    'Arkeologların',
    '...şölenler düzenleyip',
    '…büyük taşları taşıyıp',
    've sonra devam etti.',
    'Bu yapıların en önemli özelliği ve',
    'Tepedeki dikilitaşlar',
    'Göbeklitepe kazıları sırasında bulunan bu kalıntılar;',
  ]) {
    assert.equal(isBrokenSentenceFragment(broken), true, `Expected broken fragment: "${broken}"`);
    assert.equal(sanitizeMotionSubtitle(broken), '', `Expected empty subtitle for: "${broken}"`);
  }

  // Full sentence kept cleanly
  const complete = 'Taş dikilitaşların gölgesinde insanlığın ilk kutsal toplanma alanı yükseliyor.';
  assert.equal(isBrokenSentenceFragment(complete), false);
  assert.equal(sanitizeMotionSubtitle(complete, 140), complete);

  // Truncation ONLY at full sentence boundary; if no sentence fits, return ""
  const twoSentences =
    'İlk tapınak M.Ö. 9600 yılında inşa edildi. İkinci cümle burada gereksiz derecede uzayıp sınırı aşıyor ve kesilmemeli.';
  assert.equal(
    sanitizeMotionSubtitle(twoSentences, 55),
    'İlk tapınak M.Ö. 9600 yılında inşa edildi.',
    'Should cut cleanly at first full sentence boundary respecting M.Ö.'
  );
  const oneLongSentence =
    'Tek bir çok uzun cümle olarak devam eden anlatı metni içinde elli karakter sınırına kadar hiçbir nokta bulunmuyor.';
  assert.equal(
    sanitizeMotionSubtitle(oneLongSentence, 50),
    '',
    'Should return empty instead of slicing mid-sentence'
  );

  // 4. custom_html deterministic post-sanitization
  const dirtyHtml = `<!DOCTYPE html>
<html lang="tr">
<body>
  <div id="stage" class="stage">
    <canvas id="actorCanvas" width="1920" height="1080"></canvas>
    <div class="hero-title">Göbeklitepe Dairesel Planı</div>
    <div class="debug-hud"><span>SAHNE ZAMANI</span><span>10.4s / 15.9s</span></div>
    <div class="progress-hud"><span>SAHNE AKIŞI</span><span>00:11 / 00:20</span></div>
    <aside class="ppt-box"><h3>BELGESEL ANLATIMI</h3><p>Anlatıcının uzun konuşma metni burada tekrar ediliyor.</p></aside>
  </div>
  <script>window.setTime = function(t, d) {};</script>
</body>
</html>`;

  const cleanedHtml = sanitizeCustomMotionHtml(dirtyHtml);
  assert.ok(cleanedHtml.includes('Göbeklitepe Dairesel Planı'), 'Legitimate title must remain');
  assert.ok(cleanedHtml.includes('<canvas id="actorCanvas"'), 'Stage canvas must remain untouched');
  assert.ok(cleanedHtml.includes('data-motion-sanitizer="1"'), 'Runtime DOM guard must be injected');
  assert.match(
    cleanedHtml,
    /<div class="debug-hud"[^>]*data-sanitized-forbidden="1"[^>]*display:none !important/,
    'SAHNE ZAMANI / 10.4s / 15.9s box must be hidden'
  );
  assert.match(
    cleanedHtml,
    /<div class="progress-hud"[^>]*data-sanitized-forbidden="1"[^>]*display:none !important/,
    'SAHNE AKIŞI / 00:11 / 00:20 box must be hidden'
  );
  assert.match(
    cleanedHtml,
    /<aside class="ppt-box"[^>]*data-sanitized-forbidden="1"[^>]*display:none !important/,
    'BELGESEL ANLATIMI box must be hidden'
  );
  // Idempotent on second call
  assert.equal(
    sanitizeCustomMotionHtml(cleanedHtml),
    cleanedHtml,
    'sanitizeCustomMotionHtml must be idempotent'
  );

  console.log('ALL MOTION TEXT & CUSTOM HTML SANITIZER TESTS PASSED (OK)');
}

runTests();
