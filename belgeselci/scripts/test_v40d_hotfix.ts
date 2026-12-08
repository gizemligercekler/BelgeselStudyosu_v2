/**
 * v4.0-D isolated tests (all I/O under %TEMP%):
 *  1) custom_html disk read -> visible-text extraction -> "SESİN ALALIR" edit round-trip
 *  2) `ship` actor ban (temple / Göbeklitepe / Mesopotamian gods) vs. real maritime scene
 *  3) 20 concurrent save-timeline writes + 20 concurrent reads -> 0 ENOENT / 0 failures
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyCustomHtmlTextEdits, extractEditableTextsFromCustomHtml } from '../src/utils/customHtmlTextEditor.ts';
import { isShipAllowedForText } from '../server/shipActorGuard.ts';
import { readJsonWithRetry, withProjectTimelineLock, writeJsonFileAtomic } from '../server/timelineIo.ts';

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'v40d_ts_'));
  try {
    // ---- 1) custom_html loader / text editor ----
    const motionDir = path.join(root, 'proj', 'media', 'motion');
    fs.mkdirSync(motionDir, { recursive: true });
    const htmlFile = path.join(motionDir, 'custom_s_1.html');
    fs.writeFileSync(
      htmlFile,
      `<!doctype html><html><body><h1 id="a">Sesin Alalır</h1><div class="card"><p>Göbeklitepe · M.Ö. 9600</p><span>12 Metrelik Sütunlar</span></div></body></html>`,
      'utf-8'
    );
    const html = fs.readFileSync(htmlFile, 'utf-8');
    const entries = extractEditableTextsFromCustomHtml(html);
    const texts = entries.map((e) => e.originalText);
    console.log('extracted:', JSON.stringify(texts));
    assert.ok(texts.includes('Sesin Alalır'), 'title must be extracted');
    assert.ok(texts.some((t) => t.includes('Göbeklitepe')), 'card text must be extracted');
    assert.ok(texts.includes('12 Metrelik Sütunlar'), 'span text must be extracted');
    const target = entries.find((e) => e.originalText === 'Sesin Alalır')!;
    const edited = applyCustomHtmlTextEdits(html, entries, { [target.id]: 'SESİN ALALIR' });
    assert.ok(edited.includes('SESİN ALALIR') && !edited.includes('Sesin Alalır'), 'edit must be applied');
    fs.writeFileSync(htmlFile, edited, 'utf-8');
    assert.ok(fs.readFileSync(htmlFile, 'utf-8').includes('SESİN ALALIR'), 'edited html persisted');
    // missing file must resolve immediately (no hang)
    const t0 = Date.now();
    const missing = await fs.promises
      .readFile(path.join(motionDir, 'custom_nope.html'), 'utf-8')
      .then(() => ({ found: true, html: 'x' }))
      .catch(() => ({ found: false, html: '' }));
    assert.deepEqual(missing, { found: false, html: '' });
    assert.ok(Date.now() - t0 < 500);
    console.log('PASS 1: custom_html load/extract/edit/missing');

    // ---- 2) ship actor ban ----
    for (const banned of [
      'İbadethanelerin Ortak Sessizliği',
      'Merkezdeki İki Yüzsüz Taş Dev',
      'Büyük ve Ahlaklı Tanrıların Doğuşu',
      'Göbeklitepe tapınağında sütunlar gemi gibi yükselir',
      'Çölde yelkenli gemi hayali',
    ]) {
      assert.equal(isShipAllowedForText(banned), false, `ship must be rejected: ${banned}`);
    }
    for (const ok of ["Akdeniz'de Fenike Ticaret Gemileri", 'Antik donanma okyanus seferinde', 'Naval fleet sailing at dawn']) {
      assert.equal(isShipAllowedForText(ok), true, `ship must be allowed: ${ok}`);
    }
    console.log('PASS 2: ship actor ban');

    // ---- 3) concurrent save-timeline + read stress ----
    const projDir = path.join(root, 'stress');
    fs.mkdirSync(projDir, { recursive: true });
    const tl = path.join(projDir, 'timeline.json');
    await writeJsonFileAtomic(tl, { scenes: [], rev: 0 });
    let readFailures = 0;
    let enoent = 0;
    let writes = 0;
    const jobs: Promise<void>[] = [];
    for (let i = 1; i <= 20; i++) {
      jobs.push(
        withProjectTimelineLock('stress', async () => {
          await writeJsonFileAtomic(tl, { scenes: Array.from({ length: 50 }, (_, k) => ({ id: `s${k}` })), rev: i });
          writes++;
        })
      );
      jobs.push(
        (async () => {
          try {
            const obj = await readJsonWithRetry<{ rev: number }>(tl);
            assert.equal(typeof obj.rev, 'number');
          } catch (e) {
            readFailures++;
            if ((e as NodeJS.ErrnoException).code === 'ENOENT') enoent++;
          }
        })()
      );
    }
    await Promise.all(jobs);
    const leftovers = fs.readdirSync(projDir).filter((f) => f.endsWith('.tmp'));
    console.log(`stress: writes=${writes} readFailures=${readFailures} ENOENT=${enoent} leftoverTmp=${leftovers.length}`);
    assert.equal(writes, 20);
    assert.equal(readFailures, 0);
    assert.equal(enoent, 0);
    assert.equal(leftovers.length, 0);
    console.log('PASS 3: timeline mutex/atomic stress');
    console.log('ALL v4.0-D TS TESTS PASSED (OK)');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
