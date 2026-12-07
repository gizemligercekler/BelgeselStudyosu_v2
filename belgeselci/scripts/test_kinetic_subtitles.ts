import assert from 'node:assert/strict';
import {
  buildKineticCueGroups,
  extractTimedWordsFromSegments,
  findActiveKineticState,
  generateKineticAss,
} from '../src/utils/kineticSubtitles';
import {
  ChapterTitleEntry,
  TimelineScene,
  TranscriptSegment,
} from '../src/types/editor';

function parseAssTimeToCs(ts: string): number {
  const m = ts.trim().match(/^(\d+):(\d{2}):(\d{2})\.(\d{2})$/);
  assert.ok(m, `Geçersiz ASS zaman damgası: ${ts}`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const cs = Number(m[4]);
  return ((h * 3600 + min * 60 + sec) * 100) + cs;
}

function parseDialogueLines(ass: string): Array<{
  startCs: number;
  endCs: number;
  style: string;
  text: string;
}> {
  const lines = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
  return lines.map((line) => {
    const body = line.replace(/^Dialogue:\s*/, '');
    const parts: string[] = [];
    let rest = body;
    for (let i = 0; i < 9; i++) {
      const idx = rest.indexOf(',');
      assert.ok(idx >= 0, `Eksik ASS Dialogue alanı: ${line}`);
      parts.push(rest.slice(0, idx).trim());
      rest = rest.slice(idx + 1);
    }
    return {
      startCs: parseAssTimeToCs(parts[1]),
      endCs: parseAssTimeToCs(parts[2]),
      style: parts[3],
      text: rest,
    };
  });
}

function runTest1_DeepgramWordsActivePopAndTurkishChars(): void {
  const segments: TranscriptSegment[] = [
    {
      startSec: 1.0,
      endSec: 4.9,
      text: 'Göbeklitepe M.Ö. 9600 yılında çağları aşan ışık yaktı.',
      words: [
        { word: 'göbeklitepe', punctuated_word: 'Göbeklitepe', start: 1.0, end: 1.65 },
        { word: 'mö', punctuated_word: 'M.Ö.', start: 1.68, end: 2.05 },
        { word: '9600', punctuated_word: '9600', start: 2.08, end: 2.62 },
        { word: 'yılında', punctuated_word: 'yılında', start: 2.65, end: 3.15 },
        { word: 'çağları', punctuated_word: 'çağları', start: 3.2, end: 3.72 },
        { word: 'aşan', punctuated_word: 'aşan', start: 3.75, end: 4.1 },
        { word: 'ışık', punctuated_word: 'ışık', start: 4.14, end: 4.48 },
        { word: 'yaktı', punctuated_word: 'yaktı.', start: 4.5, end: 4.9 },
      ],
    },
    {
      startSec: 5.5,
      endSec: 7.4,
      text: 'ĞÜŞİÖÇ ve ğüşıöç karakterleri bozulmaz.',
      words: [
        { word: 'ğüşiöç', punctuated_word: 'ĞÜŞİÖÇ', start: 5.5, end: 6.0 },
        { word: 've', punctuated_word: 've', start: 6.02, end: 6.2 },
        { word: 'ğüşıöç', punctuated_word: 'ğüşıöç', start: 6.22, end: 6.65 },
        { word: 'karakterleri', punctuated_word: 'karakterleri', start: 6.68, end: 7.05 },
        { word: 'bozulmaz', punctuated_word: 'bozulmaz.', start: 7.08, end: 7.4 },
      ],
    },
  ];

  const extracted = extractTimedWordsFromSegments(segments);
  assert.equal(extracted.hasNativeWordTimestamps, true, 'Deepgram native words[] tespit edilmeli');
  assert.equal(extracted.words.length, 13, 'Tüm 13 kelime çıkarılmalı');

  const groups = buildKineticCueGroups(segments, { mode: 'all' });
  assert.ok(groups.length >= 2, 'En az 2 temiz grup oluşmalı');

  for (const g of groups) {
    assert.ok(g.words.length >= 2 && g.words.length <= 6, `Grup kelime sayısı 2-6 olmalı, gelen: ${g.words.length} (${g.text})`);
    assert.ok(g.text.length <= 48, `Grup satırı makul uzunlukta olmalı: ${g.text}`);
  }

  const ass = generateKineticAss(groups);
  assert.ok(ass.includes('PlayResX: 1920'), '1920px PlayResX olmalı');
  assert.ok(ass.includes('PlayResY: 1080'), '1080px PlayResY olmalı');
  assert.ok(ass.includes('&H00DFE6E8'), 'Kırık beyaz (#E8E6DF) taban rengi olmalı');
  assert.ok(ass.includes(',2,120,120,68,1'), 'Alignment=2 ve MarginV=68 olmalı');
  assert.ok(ass.includes('ĞÜŞİÖÇ') && ass.includes('ğüşıöç'), 'Tüm Türkçe karakterler korunmalı');
  assert.ok(!ass.includes('\\k'), 'Klasik karaoke \\k yerine saf active-word pop kullanılmalı');

  const dialogues = parseDialogueLines(ass);
  assert.ok(dialogues.length >= 13, 'Her kelime dilimi için Dialogue satırı olmalı');

  let prevEndCs = -1;
  let activeSliceCount = 0;
  for (const d of dialogues) {
    assert.ok(d.endCs > d.startCs, `Dialogue süresi pozitif olmalı: ${d.startCs}..${d.endCs}`);
    assert.ok(d.startCs >= prevEndCs, `Dialogue satırları çakışmamalı: prevEnd=${prevEndCs}, curStart=${d.startCs}`);
    prevEndCs = d.endCs;

    const goldMatches = d.text.match(/\\c&H51C4F5&\\fscx112\\fscy112/g) || [];
    assert.ok(goldMatches.length <= 1, `Aynı anda en fazla 1 aktif kelime vurgulanmalı: ${d.text}`);
    if (goldMatches.length === 1) {
      activeSliceCount += 1;
      assert.ok(d.text.includes('{\\r}'), 'Aktif kelimeden sonra kırık beyaza dönüş ({\\r}) olmalı');
    }
  }
  assert.equal(activeSliceCount, 13, 'Tam olarak 13 aktif kelime vurgu dilimi olmalı');

  // Verify live preview state lookup
  const liveAt120 = findActiveKineticState(groups, 1.2);
  assert.ok(liveAt120, 't=1.20s anında aktif kinetik grup bulunmalı');
  assert.equal(liveAt120.group.words[liveAt120.activeWordIndex]?.text, 'Göbeklitepe');

  const liveAt230 = findActiveKineticState(groups, 2.3);
  assert.ok(liveAt230, 't=2.30s anında aktif kinetik grup bulunmalı');
  assert.equal(liveAt230.group.words[liveAt230.activeWordIndex]?.text, '9600');

  console.log('✓ Test 1 geçti: Deepgram words[] active-word pop ASS + sıfır çakışma + Türkçe UTF-8');
}

function runTest2_SegmentOnlyZeroAiInterpolationFallback(): void {
  const legacySegments: TranscriptSegment[] = [
    {
      startSec: 10.0,
      endSec: 14.0,
      text: 'Bu olağanüstü taşlar insanlık tarihini değiştirdi.',
    },
    {
      startSec: 14.4,
      endSec: 18.0,
      text: 'Arkeologlar yıllarca bu gizemi çözmeye çalıştı.',
    },
  ];

  const extracted = extractTimedWordsFromSegments(legacySegments);
  assert.equal(extracted.hasNativeWordTimestamps, false, 'words[] yoksa interpolasyon bayrağı false olmalı');
  assert.equal(extracted.words.length, 12, 'Tüm kelimeler bölünmeli');

  // Longer word ("olağanüstü") should get longer duration than short word ("Bu")
  const shortW = extracted.words[0];
  const longW = extracted.words[1];
  assert.equal(shortW.text, 'Bu');
  assert.equal(longW.text, 'olağanüstü');
  assert.ok(
    longW.endSec - longW.startSec > shortW.endSec - shortW.startSec,
    'Karakter ağırlıklı 0-AI interpolasyon uzun kelimeye daha fazla süre vermeli'
  );

  // Monotonic non-overlapping words
  for (let i = 1; i < extracted.words.length; i++) {
    assert.ok(
      extracted.words[i].startSec >= extracted.words[i - 1].endSec,
      'İnterpolasyonlu kelimeler çakışmamalı'
    );
  }

  const groups = buildKineticCueGroups(legacySegments, { mode: 'all' });
  const ass = generateKineticAss(groups);
  const dialogues = parseDialogueLines(ass);
  assert.ok(dialogues.length >= 12, 'Fallback verisiyle de eksiksiz ASS üretilmeli');

  console.log('✓ Test 2 geçti: words[] olmayan eski segment verisinde 0-AI ağırlıklı interpolasyon fallback');
}

function runTest3_HighlightsDensityChapterGuardAndSceneOverrides(): void {
  // 20 sentences spanning 120 seconds (every 6 seconds)
  const texts = [
    'M.Ö. 9600 yılında her şey başladı.', // 0-4s -> collides with intro chapter!
    'Toprağın altında sessiz bir tepe yatıyordu.',
    'Rüzgar her mevsim ovadan geçip giderdi.',
    'Peki bu devasa taşları kim dikti?', // 18-22s -> strong question
    'Çobanlar sürülerini bu yamaçlarda otlatırdı.',
    'Güneş doğarken gölgeler uzamaya başlardı.',
    '"Bu keşif insanlık tarihini tamamen değiştirdi!"', // 36-40s -> quote + emphasis
    'Kazı ekibi toprağı sabırla temizlemeye devam etti.',
    'Sıcak yaz günlerinde çalışmalar erken başlardı.',
    'Bölüm ikinin tam başında 12 bin yıllık sır.', // 54-58s -> collides with chapter 2 at 54s!
    'Her taş dikkatlice kayıt altına alınıyordu.',
    'Tam 20 ton ağırlığındaki T biçimli sütunlar.', // 66-70s -> numbers + stat
    'Vadi boyunca yürümek saatler alabiliyordu.',
    'Köylüler eski zamanlardan kalan taşları bilirdi.',
    'Nasıl oldu da avcı toplayıcılar bunu başardı?', // 84-88s -> question
    'Akşamları gökyüzü berrak ve yıldızlı olurdu.',
    'Araştırmacılar notlarını her gece gözden geçirirdi.',
    'Bu alan dünyada bilinen en eski tapınaktı!', // 102-106s -> emphasis
    'Zaman içinde yeni katmanlar ortaya çıkarıldı.',
    'Sessiz tepenin öyküsü böylece dünyaya yayıldı.',
  ];

  const segments: TranscriptSegment[] = texts.map((text, idx) => ({
    startSec: idx * 6.0,
    endSec: idx * 6.0 + 3.8,
    text,
  }));

  const chapters: ChapterTitleEntry[] = [
    { id: 'ch1', startSec: 0.0, durationSec: 7.0, eyebrow: 'BÖLÜM 1', title: 'Giriş' },
    { id: 'ch2', startSec: 54.0, durationSec: 7.0, eyebrow: 'BÖLÜM 2', title: 'Büyük Sır' },
  ];

  const scenes: TimelineScene[] = [
    {
      id: 'sc1',
      orderNumber: 1,
      filename: '01.png',
      cleanTitle: 'Giris',
      startSec: 0,
      endSec: 60,
      durationSec: 60,
      renderDurationSec: 61,
      zoomDirection: 'yakinlas',
      startScale: 1,
      endScale: 1.1,
      matchedExcerpt: '',
    },
    {
      id: 'sc2',
      orderNumber: 2,
      filename: '02.png',
      cleanTitle: 'Orta',
      startSec: 60,
      endSec: 120,
      durationSec: 60,
      renderDurationSec: 60,
      zoomDirection: 'uzaklas',
      startScale: 1.1,
      endScale: 1,
      matchedExcerpt: '',
    },
  ];

  const allGroups = buildKineticCueGroups(segments, { mode: 'all', scenes, chapterTitles: chapters });
  const highlightGroups = buildKineticCueGroups(segments, {
    mode: 'highlights',
    scenes,
    chapterTitles: chapters,
  });

  const ratio = highlightGroups.length / allGroups.length;
  assert.ok(
    ratio >= 0.18 && ratio <= 0.36,
    `Highlights oranı ~%20-%35 aralığında olmalı, gelen: %${(ratio * 100).toFixed(1)} (${highlightGroups.length}/${allGroups.length})`
  );

  // Check chapter title collision guard (first 4 seconds of chapters at 0s -> 0.5..4.5s and 54s -> 54..58s)
  for (const g of highlightGroups) {
    assert.ok(!(g.startSec < 4.5 && g.endSec > 0), `Intro bölüm başlığıyla çakışmamalı: ${g.text}`);
    assert.ok(!(g.startSec <= 58.0 && g.endSec >= 53.75), `Bölüm 2 başlığıyla çakışmamalı: ${g.text}`);
  }

  // Check minimum 6s spacing between consecutive highlights
  for (let i = 1; i < highlightGroups.length; i++) {
    const gap = highlightGroups[i].startSec - highlightGroups[i - 1].endSec;
    assert.ok(gap >= 5.99, `Vurgu anları arası en az 6sn olmalı, gelen: ${gap.toFixed(2)}sn`);
  }

  // Verify off mode returns empty
  const offGroups = buildKineticCueGroups(segments, { mode: 'off', scenes, chapterTitles: chapters });
  assert.equal(offGroups.length, 0, 'off modu boş dönmeli');
  assert.equal(generateKineticAss(offGroups), '', 'off modu boş ASS dönmeli');

  // Verify per-scene force_off override
  const scenesWithForceOff: TimelineScene[] = scenes.map((sc, idx) =>
    idx === 0 ? { ...sc, kineticSubtitleOverride: 'force_off' } : sc
  );
  const filteredGroups = buildKineticCueGroups(segments, {
    mode: 'all',
    scenes: scenesWithForceOff,
  });
  assert.ok(
    filteredGroups.every((g) => g.startSec >= 60),
    'force_off sahnesindeki gruplar tamamen hariç tutulmalı'
  );

  console.log(
    `✓ Test 3 geçti: highlights modu (%${(ratio * 100).toFixed(1)}, ${highlightGroups.length}/${allGroups.length} grup) + bölüm başlığı çakışma koruması + sahne override`
  );
}

runTest1_DeepgramWordsActivePopAndTurkishChars();
runTest2_SegmentOnlyZeroAiInterpolationFallback();
runTest3_HighlightsDensityChapterGuardAndSceneOverrides();
console.log('\nTÜM KİNETİK ALTYAZI TESTLERİ BAŞARIYLA GEÇTİ!');
