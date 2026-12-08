import assert from 'node:assert/strict';
import {
  buildKineticCueGroups,
  computeKineticWordPillLayout,
  extractTimedWordsFromSegments,
  findActiveKineticState,
  generateKineticAss,
  getKineticHighlightCandidates,
  isClosingFarewellCtaSentence,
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
  return (h * 3600 + min * 60 + sec) * 100 + cs;
}

function parseDialogueLines(ass: string): Array<{
  layer: number;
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
      layer: Number(parts[0]),
      startCs: parseAssTimeToCs(parts[1]),
      endCs: parseAssTimeToCs(parts[2]),
      style: parts[3],
      text: rest,
    };
  });
}

function runTest1_SingleCapsuleThreeLayerAssAndTurkishChars(): void {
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
    assert.ok(
      g.words.length >= 2 && g.words.length <= 6,
      `Grup kelime sayısı 2-6 olmalı, gelen: ${g.words.length} (${g.text})`
    );
    assert.ok(g.text.length <= 48, `Grup satırı makul uzunlukta olmalı: ${g.text}`);
  }

  const ass = generateKineticAss(groups);
  assert.ok(ass.includes('PlayResX: 1920'), '1920px PlayResX olmalı');
  assert.ok(ass.includes('PlayResY: 1080'), '1080px PlayResY olmalı');
  assert.ok(
    ass.includes('Style: KineticCapsule,Segoe UI,42,&H46101218'),
    'Tek koyu cam kapsül stili (42px, &H46101218) olmalı'
  );
  assert.ok(
    ass.includes('Style: KineticPillActive,Segoe UI,42,&H002EB8F5'),
    'Altın aktif hap stili (42px, #F5B82E -> BGR &H002EB8F5) olmalı'
  );
  assert.ok(
    ass.includes('Style: KineticTextBase,Segoe UI,42,&H00F7F4F2'),
    'Kırık beyaz (#F2F4F7) 42px kalın metin stili olmalı'
  );
  assert.ok(
    ass.includes('Style: KineticTextActive,Segoe UI,42,&H00111111'),
    'Koyu obsidyen (#111111) aktif metin stili olmalı'
  );
  assert.ok(
    ass.includes(',-1,0,0,0,100,100,0.2,0,1,1.0,1.0,5,0,0,54,1'),
    'Bold=-1 ve MarginV=54 olmalı'
  );
  assert.ok(ass.includes('ĞÜŞİÖÇ') && ass.includes('ğüşıöç'), 'Tüm Türkçe karakterler korunmalı');
  assert.ok(!ass.includes('\\k'), 'Klasik karaoke \\k yerine 3 katmanlı tek-kapsül kullanılmalı');

  // Verify symmetric compact single-capsule geometry with tight 6..8px pill-to-word spacing
  const sampleLayout = computeKineticWordPillLayout([
    'Göbeklitepe',
    'o',
    'kitabı',
    'ortadan',
    'ikiye',
    'yırttı.',
  ]);
  assert.ok(
    sampleLayout.pillGap >= 6 && sampleLayout.pillGap <= 8,
    `Kelime-hap boşluğu 6–8px aralığında olmalı, gelen: ${sampleLayout.pillGap}`
  );
  const leftMargin = sampleLayout.capsuleLeft;
  const rightMargin = 1920 - (sampleLayout.capsuleLeft + sampleLayout.capsuleWidth);
  assert.ok(
    Math.abs(leftMargin - rightMargin) <= 2,
    `Kapsül ekran ortasına simetrik oturmalı: sol=${leftMargin}, sağ=${rightMargin}`
  );
  for (let i = 1; i < sampleLayout.items.length; i++) {
    const gapBetweenActivePillAndNextWord =
      sampleLayout.items[i].textLeft - sampleLayout.items[i - 1].right;
    assert.ok(
      gapBetweenActivePillAndNextWord >= 6 && gapBetweenActivePillAndNextWord <= 8,
      `Aktif altın hap ile sonraki kelime arasında sıkı 6–8px boşluk olmalı: ${gapBetweenActivePillAndNextWord}`
    );
  }

  const dialogues = parseDialogueLines(ass);
  const capsules = dialogues.filter((d) => d.layer === 0);
  const activePills = dialogues.filter((d) => d.layer === 1);
  const textEvents = dialogues.filter((d) => d.layer === 2);

  assert.equal(capsules.length, groups.length, 'Her cue grubu için tek bir Layer-0 koyu cam kapsül olmalı');
  assert.ok(
    capsules.every((c) => c.style === 'KineticCapsule' && c.text.includes('\\p1')),
    'Layer 0 kapsülleri KineticCapsule vektörü olmalı'
  );
  assert.equal(activePills.length, 13, 'Tam olarak 13 aktif kelime için Layer-1 altın hap olmalı');
  assert.ok(
    activePills.every((p) => p.style === 'KineticPillActive' && p.text.includes('\\p1')),
    'Layer 1 yalnız aktif kelime altın hapı olmalı'
  );
  assert.ok(textEvents.length >= 26, 'Layer 2 net kelime yazıları olmalı');

  const activeTexts = textEvents.filter((t) => t.style === 'KineticTextActive');
  assert.equal(activeTexts.length, 13, 'Tam olarak 13 aktif kelime metni olmalı');
  assert.ok(
    activeTexts.every((t) => t.text.includes('\\fscx103\\fscy103')),
    'Aktif kelimede zarif \\fscx103\\fscy103 büyümesi olmalı'
  );

  const liveAt120 = findActiveKineticState(groups, 1.2);
  assert.ok(liveAt120, 't=1.20s anında aktif kinetik grup bulunmalı');
  assert.equal(liveAt120.group.words[liveAt120.activeWordIndex]?.text, 'Göbeklitepe');

  const liveAt230 = findActiveKineticState(groups, 2.3);
  assert.ok(liveAt230, 't=2.30s anında aktif kinetik grup bulunmalı');
  assert.equal(liveAt230.group.words[liveAt230.activeWordIndex]?.text, '9600');

  console.log(
    '✓ Test 1 geçti: Tek-kapsül 3 katmanlı kompakt ASS (42px, MarginV=54, 7px sıkı aralık, \\fscx103) + simetri + Türkçe UTF-8'
  );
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

  const shortW = extracted.words[0];
  const longW = extracted.words[1];
  assert.equal(shortW.text, 'Bu');
  assert.equal(longW.text, 'olağanüstü');
  assert.ok(
    longW.endSec - longW.startSec > shortW.endSec - shortW.startSec,
    'Karakter ağırlıklı 0-AI interpolasyon uzun kelimeye daha fazla süre vermeli'
  );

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

function runTest3_CompleteSentencesOnlyNoFragmentsAndUserCheckboxes(): void {
  // Realistic documentary spanning ~360s with fragments, long sentences, and punchy complete sentences
  const entries: Array<{ start: number; end: number; text: string }> = [
    // Collides with intro chapter (0..4.5s)
    { start: 0.5, end: 3.5, text: 'M.Ö. 9600 yılında her şey başladı.' },
    // HALF-SENTENCE FRAGMENTS — MUST NEVER BE SELECTED!
    { start: 10.0, end: 13.0, text: 'Ona göre burası ıssız bir' },
    { start: 16.0, end: 19.0, text: 'hatta insanlık henüz buğdayı' },
    // Long sprawling sentence (> 9 words) — MUST NOT be chopped into fragments in highlights mode!
    {
      start: 22.0,
      end: 31.0,
      text: 'Yüzyıllar boyunca tarihçiler insanların önce tarımı öğrenip sonra köyler kurduğuna ve en sonunda tapınaklar yaptığına inanıyordu.',
    },
    // Punchy complete thesis (3 words) -> SHOULD BE SELECTED
    { start: 35.0, end: 38.0, text: 'Avcı artık çiftçiydi.' },
    // Plain short complete sentence -> candidate, user can manually toggle ON
    { start: 46.0, end: 49.0, text: 'Rüzgar ovadan sessizce geçerdi.' },
    // High-impact first milestone (`ilk tapınak`) -> SHOULD BE SELECTED
    { start: 58.0, end: 62.0, text: 'İnsanlık ilk tapınağı burada inşa etti.' },
    // Breakthrough question -> SHOULD BE SELECTED
    { start: 82.0, end: 86.0, text: 'Peki bu devasa taşları kim dikti?' },
    // Chapter 2 starts at 100s -> collides with 100..104s
    { start: 100.5, end: 103.5, text: 'Tam 12 bin yıllık bir sır!' },
    // First milestone (`ilk tarım`) -> SHOULD BE SELECTED
    { start: 112.0, end: 116.0, text: 'İlk tarım bu bereketli vadide doğdu.' },
    // Punchy complete thesis -> SHOULD BE SELECTED
    { start: 138.0, end: 142.0, text: 'Göbeklitepe o kitabı ortadan ikiye yırttı.' },
    // Quote -> SHOULD BE SELECTED
    { start: 165.0, end: 169.0, text: '"Dışarıdaki dünya geride kalıyor." dedi.' },
    // Another fragment without period -> MUST NEVER APPEAR
    { start: 185.0, end: 188.0, text: 'büyük taş blokların arasında kalan' },
    // Date/stat complete sentence -> SHOULD BE SELECTED
    { start: 195.0, end: 199.0, text: 'Her sütun tam 20 ton ağırlığındaydı.' },
    // First city (`ilk şehir`) -> SHOULD BE SELECTED
    { start: 225.0, end: 229.0, text: 'İlk şehir bu inancın etrafında yükseldi.' },
    // First writing (`ilk yazı`) -> SHOULD BE SELECTED
    { start: 255.0, end: 259.0, text: 'İlk yazı binlerce yıl sonra ortaya çıktı.' },
    // First time (`ilk kez`) -> SHOULD BE SELECTED
    { start: 285.0, end: 289.0, text: 'Tarihte ilk kez kalıcı anıtlar dikildi.' },
    // Final punchy complete sentence
    { start: 315.0, end: 319.0, text: 'İnsanlık tarihi yeniden yazıldı!' },
  ];

  const segments: TranscriptSegment[] = entries.map((e) => ({
    startSec: e.start,
    endSec: e.end,
    text: e.text,
  }));

  const chapters: ChapterTitleEntry[] = [
    { id: 'ch1', startSec: 0.0, durationSec: 7.0, eyebrow: 'BÖLÜM 1', title: 'Giriş' },
    { id: 'ch2', startSec: 100.0, durationSec: 7.0, eyebrow: 'BÖLÜM 2', title: 'Büyük Sır' },
  ];

  const scenes: TimelineScene[] = [
    {
      id: 'sc1',
      orderNumber: 1,
      filename: '01.png',
      cleanTitle: 'Giris',
      startSec: 0,
      endSec: 180,
      durationSec: 180,
      renderDurationSec: 181,
      zoomDirection: 'yakinlas',
      startScale: 1,
      endScale: 1.1,
      matchedExcerpt: '',
    },
    {
      id: 'sc2',
      orderNumber: 2,
      filename: '02.png',
      cleanTitle: 'Sonuc',
      startSec: 180,
      endSec: 340,
      durationSec: 160,
      renderDurationSec: 160,
      zoomDirection: 'uzaklas',
      startScale: 1.1,
      endScale: 1,
      matchedExcerpt: '',
    },
  ];

  const candidates = getKineticHighlightCandidates(segments, { scenes, chapterTitles: chapters });
  const autoHighlights = buildKineticCueGroups(segments, {
    mode: 'highlights',
    scenes,
    chapterTitles: chapters,
  });

  // 1) ZERO fragments anywhere in candidates or autoHighlights!
  for (const c of candidates) {
    assert.ok(
      !c.text.includes('Ona göre burası ıssız bir'),
      `Yarım cümle aday olmamalı: ${c.text}`
    );
    assert.ok(
      !c.text.includes('hatta insanlık henüz buğdayı'),
      `Küçük harfli yarım parça aday olmamalı: ${c.text}`
    );
    assert.ok(
      !c.text.includes('büyük taş blokların arasında kalan'),
      `Noktasız yarım parça aday olmamalı: ${c.text}`
    );
    assert.ok(
      /[.!?…]["'”’)\]]*$/.test(c.text),
      `Her vurgu adayı tam cümle noktalama işaretiyle bitmeli: ${c.text}`
    );
  }

  // 2) Key `ilk ...` & punchy thesis sentences ARE selected!
  const selectedTexts = autoHighlights.map((g) => g.text);
  assert.ok(
    selectedTexts.some((t) => t.includes('ilk tapınağı')),
    'ilk tapınak cümlesi otomatik seçilmeli'
  );
  assert.ok(
    selectedTexts.some((t) => t.includes('İlk tarım')),
    'ilk tarım cümlesi otomatik seçilmeli'
  );
  assert.ok(
    selectedTexts.some((t) => t.includes('Göbeklitepe o kitabı ortadan ikiye yırttı.')),
    'Çarpıcı tam tez cümlesi otomatik seçilmeli'
  );
  assert.ok(
    selectedTexts.some((t) => t.includes('Peki bu devasa taşları kim dikti?')),
    'Kırılma sorusu otomatik seçilmeli'
  );

  // 3) Respect chapter intro collision guard & >= 16s spacing
  for (const g of autoHighlights) {
    assert.ok(!(g.startSec < 4.5 && g.endSec > 0), `Intro bölüm başlığıyla çakışmamalı: ${g.text}`);
    assert.ok(
      !(g.startSec <= 104.0 && g.endSec >= 99.75),
      `Bölüm 2 başlığıyla çakışmamalı: ${g.text}`
    );
  }
  for (let i = 1; i < autoHighlights.length; i++) {
    const gap = autoHighlights[i].startSec - autoHighlights[i - 1].endSec;
    assert.ok(gap >= 15.9, `Vurgu cümleleri arası en az 16sn olmalı, gelen: ${gap.toFixed(2)}sn`);
  }

  // 4) User checkbox overrides (`highlightSelection`) reflect 1:1 in buildKineticCueGroups & ASS!
  const removedCand = candidates.find((c) => c.isAutoSelected && c.text.includes('ilk tapınağı'));
  const addedCand = candidates.find((c) => !c.isAutoSelected && c.text.includes('Rüzgar ovadan'));
  assert.ok(removedCand, 'Kapatılacak otomatik seçili aday bulunmalı');
  assert.ok(addedCand, 'Elle eklenecek seçilmemiş tam cümle adayı bulunmalı');

  const userSelection = {
    [removedCand.key]: false,
    [addedCand.key]: true,
  };
  const customGroups = buildKineticCueGroups(segments, {
    mode: 'highlights',
    scenes,
    chapterTitles: chapters,
    highlightSelection: userSelection,
  });
  const customAss = generateKineticAss(customGroups);

  assert.ok(
    !customGroups.some((g) => g.text.includes('ilk tapınağı')),
    'Kullanıcının tikini kapattığı cümle seçilmemeli'
  );
  assert.ok(
    !customAss.includes('tapınağı'),
    'Kullanıcının kapattığı cümle ASS çıktısına girmemeli'
  );
  assert.ok(
    customGroups.some((g) => g.text.includes('Rüzgar ovadan sessizce geçerdi.')),
    'Kullanıcının elle tiklediği tam cümle vurgulara eklenmeli'
  );
  assert.ok(
    customAss.includes('Rüzgar') && customAss.includes('geçerdi.'),
    'Kullanıcının elle tiklediği cümle ASS çıktısına birebir yansımalı'
  );

  // Verify off mode returns empty
  assert.equal(buildKineticCueGroups(segments, { mode: 'off', scenes }).length, 0);
  assert.equal(generateKineticAss([]), '');

  // Verify per-scene force_off override
  const scenesWithForceOff: TimelineScene[] = scenes.map((sc, idx) =>
    idx === 0 ? { ...sc, kineticSubtitleOverride: 'force_off' } : sc
  );
  const filteredGroups = buildKineticCueGroups(segments, {
    mode: 'all',
    scenes: scenesWithForceOff,
  });
  assert.ok(
    filteredGroups.every((g) => g.startSec >= 180),
    'force_off sahnesindeki gruplar tamamen hariç tutulmalı'
  );

  console.log(
    `✓ Test 3 geçti: Yalnızca tam cümle seçici (${autoHighlights.length} kilit vurgu, 0 yarım parça, >=16sn ara) + kullanıcı tik aç/kapa ASS senkronu`
  );
}

function runTest4_DoubleTextGuardOnHighlighterDocScenes(): void {
  const segments: TranscriptSegment[] = [
    { startSec: 1.0, endSec: 4.5, text: 'İlk sahnede normal manzara görünür.' },
    { startSec: 11.0, endSec: 15.0, text: '"Önce tapınak geldi, sonra şehir!" dedi.' },
    { startSec: 15.5, endSec: 19.0, text: 'Bu tarihi belge her şeyi değiştirdi.' },
    { startSec: 26.0, endSec: 30.0, text: 'Üçüncü sahnede bozkır ceylanları koşar.' },
  ];

  const scenes: TimelineScene[] = [
    {
      id: 'sc_intro',
      orderNumber: 1,
      filename: '01.mp4',
      cleanTitle: 'Giris',
      startSec: 0,
      endSec: 10,
      durationSec: 10,
      renderDurationSec: 11,
      zoomDirection: 'yakinlas',
      startScale: 1,
      endScale: 1.08,
      matchedExcerpt: '',
      mediaType: 'stock_video',
    },
    {
      id: 'sc_doc',
      orderNumber: 2,
      filename: 'media/motion/02_highlighter_doc.mp4',
      cleanTitle: 'Klaus Schmidt Belgesi',
      startSec: 10,
      endSec: 25,
      durationSec: 15,
      renderDurationSec: 16,
      zoomDirection: 'yakinlas',
      startScale: 1,
      endScale: 1.0,
      matchedExcerpt: 'Önce tapınak geldi, sonra şehir!',
      mediaType: 'motion_graphic',
      motionSpec: {
        template: 'highlighter_doc',
        data: {
          sourceLabel: 'Klaus Schmidt · 2000',
          excerpt: 'Önce tapınak geldi, sonra şehir! Bu tarihi belge her şeyi değiştirdi.',
          highlights: ['Önce tapınak geldi'],
        },
      },
    },
    {
      id: 'sc_outro',
      orderNumber: 3,
      filename: '03.mp4',
      cleanTitle: 'Bozkir',
      startSec: 25,
      endSec: 35,
      durationSec: 10,
      renderDurationSec: 10,
      zoomDirection: 'uzaklas',
      startScale: 1.08,
      endScale: 1,
      matchedExcerpt: '',
      mediaType: 'motion_graphic',
      motionSpec: {
        template: 'living_photo',
        data: { title: 'Bozkır' },
      },
    },
  ];

  const allGroupsAuto = buildKineticCueGroups(segments, { mode: 'all', scenes });
  assert.ok(allGroupsAuto.length >= 2, 'Diğer sahnelerdeki gruplar kalmalı');
  assert.ok(
    allGroupsAuto.every((g) => g.endSec <= 10.05 || g.startSec >= 24.95),
    'highlighter_doc [10..25s] aralığında kinetik altyazı gizlenmeli'
  );

  const highlightGroupsAuto = buildKineticCueGroups(segments, { mode: 'highlights', scenes });
  assert.ok(
    highlightGroupsAuto.every((g) => g.endSec <= 10.05 || g.startSec >= 24.95),
    'highlights modunda da highlighter_doc aralığı gizlenmeli'
  );

  const scenesForceOn = scenes.map((sc) =>
    sc.id === 'sc_doc' ? { ...sc, kineticSubtitleOverride: 'force_on' as const } : sc
  );
  const allGroupsForced = buildKineticCueGroups(segments, { mode: 'all', scenes: scenesForceOn });
  assert.ok(
    allGroupsForced.some((g) => g.startSec >= 10 && g.endSec <= 25),
    'force_on tercihi varsa highlighter_doc sahnesinde altyazı gösterilebilmeli'
  );

  console.log('✓ Test 4 geçti: highlighter_doc çift-metin koruması + force_on istisnası');
}

function runTest5_ClosingFarewellExcludedFromHighlightsLast15Sec(): void {
  const segments: TranscriptSegment[] = [
    { startSec: 12.0, endSec: 16.0, text: 'İlk medeniyet bu vadide yükseldi.' },
    { startSec: 55.0, endSec: 59.0, text: 'Peki bu sır nasıl çözüldü?' },
    // Inside last 15s (end=120s -> guard starts at 105s): genuine editorial sentence MUST remain allowed
    { startSec: 105.5, endSec: 109.0, text: 'İnsanlık tarihi burada yeniden yazıldı!' },
    // Inside last 15s: generic closing/farewell/CTA sentences MUST be excluded in highlights mode
    { startSec: 110.0, endSec: 113.5, text: 'Belgeselimizi izlediğin için teşekkürler.' },
    { startSec: 114.0, endSec: 117.0, text: 'Yeni bölümler için abone olmayı unutma!' },
    { startSec: 117.2, endSec: 120.0, text: 'Bir sonraki bölümde görüşmek üzere.' },
  ];

  assert.equal(isClosingFarewellCtaSentence('Belgeselimizi izlediğin için teşekkürler.'), true);
  assert.equal(isClosingFarewellCtaSentence('Yeni bölümler için abone olmayı unutma!'), true);
  assert.equal(isClosingFarewellCtaSentence('Bir sonraki bölümde görüşmek üzere.'), true);
  assert.equal(isClosingFarewellCtaSentence('İnsanlık tarihi burada yeniden yazıldı!'), false);

  const candidates = getKineticHighlightCandidates(segments);
  const highlights = buildKineticCueGroups(segments, { mode: 'highlights' });

  for (const list of [candidates, highlights]) {
    assert.ok(
      !list.some((g) => /teşekkürler|abone olmayı|görüşmek üzere/i.test(g.text)),
      `Son 15sn kapanış veda/CTA cümleleri highlights moduna girmemeli: ${JSON.stringify(list.map((x) => x.text))}`
    );
  }
  assert.ok(
    candidates.some((g) => g.text.includes('İnsanlık tarihi burada yeniden yazıldı!')),
    'Son 15sn içindeki gerçek editoryal tez cümlesi korunmalı'
  );

  console.log('✓ Test 5 geçti: v4.0-B son 15sn kapanış teşekkür/abone/veda cümleleri highlights modundan dışlandı');
}

runTest1_SingleCapsuleThreeLayerAssAndTurkishChars();
runTest2_SegmentOnlyZeroAiInterpolationFallback();
runTest3_CompleteSentencesOnlyNoFragmentsAndUserCheckboxes();
runTest4_DoubleTextGuardOnHighlighterDocScenes();
runTest5_ClosingFarewellExcludedFromHighlightsLast15Sec();
console.log('\nTÜM KİNETİK ALTYAZI TESTLERİ BAŞARIYLA GEÇTİ!');
