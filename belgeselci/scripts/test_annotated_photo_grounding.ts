/**
 * Isolated unit tests for Paket 3C — Vision-grounded annotated_photo callouts:
 *  - Coordinate clamping (x: 12..88, y: 15..82) & normalized 0..1 / "%" parsing
 *  - Minimum separation (>= 14%) repulsion for clustered, identical & edge points
 *  - Turkish label & detail sanitization (generic title blocking, dangling fragment blocking, max 5 words)
 *  - guideEnabled parsing & narration-tone inference
 *  - End-to-end groundAnnotatedPhotoCallouts() with mocked Vision invoker
 */
import assert from 'node:assert/strict';
import {
  CALLOUT_MIN_SEPARATION_PCT,
  CALLOUT_X_MAX,
  CALLOUT_X_MIN,
  CALLOUT_Y_MAX,
  CALLOUT_Y_MIN,
  clampCalloutCoords,
  groundAnnotatedPhotoCallouts,
  inferGuideEnabledFromNarration,
  parseAndSanitizeGroundedCallouts,
  sanitizeCalloutLabel,
  separateOverlappingCallouts,
} from '../server/annotatedPhotoGrounding.ts';

async function runTests() {
  // 1. Coordinate clamping + normalized 0..1 + "%" string handling
  assert.deepEqual(clampCalloutCoords(2, 99), { x: CALLOUT_X_MIN, y: CALLOUT_Y_MAX });
  assert.deepEqual(clampCalloutCoords(95, 4), { x: CALLOUT_X_MAX, y: CALLOUT_Y_MIN });
  assert.deepEqual(clampCalloutCoords(0.35, 0.52), { x: 35, y: 52 });
  assert.deepEqual(clampCalloutCoords('64%', '41%'), { x: 64, y: 41 });
  assert.deepEqual(clampCalloutCoords('NaN', undefined, 40, 50), { x: 40, y: 50 });

  // 2. Minimum separation (>= 14%) — identical points, close points, and corner points
  const identical = separateOverlappingCallouts([
    { x: 50, y: 50, label: 'A' },
    { x: 50, y: 50, label: 'B' },
    { x: 51, y: 51, label: 'C' },
  ]);
  for (let i = 0; i < identical.length; i++) {
    assert.ok(identical[i].x >= CALLOUT_X_MIN && identical[i].x <= CALLOUT_X_MAX);
    assert.ok(identical[i].y >= CALLOUT_Y_MIN && identical[i].y <= CALLOUT_Y_MAX);
    for (let j = i + 1; j < identical.length; j++) {
      const dist = Math.hypot(identical[i].x - identical[j].x, identical[i].y - identical[j].y);
      assert.ok(
        dist >= CALLOUT_MIN_SEPARATION_PCT - 0.5,
        `Points ${i} and ${j} too close: ${dist.toFixed(2)}%`
      );
    }
  }

  const cornerCluster = separateOverlappingCallouts([
    { x: 12, y: 15, label: 'A' },
    { x: 13, y: 16, label: 'B' },
  ]);
  const cornerDist = Math.hypot(
    cornerCluster[0].x - cornerCluster[1].x,
    cornerCluster[0].y - cornerCluster[1].y
  );
  assert.ok(cornerDist >= CALLOUT_MIN_SEPARATION_PCT - 0.5, `Corner dist too small: ${cornerDist}`);
  assert.ok(cornerCluster[0].x >= CALLOUT_X_MIN && cornerCluster[1].x <= CALLOUT_X_MAX);
  assert.ok(cornerCluster[0].y >= CALLOUT_Y_MIN && cornerCluster[1].y <= CALLOUT_Y_MAX);

  // 3. Turkish label sanitization
  assert.equal(sanitizeCalloutLabel('Sahne 4'), '');
  assert.equal(sanitizeCalloutLabel('Scene 2'), '');
  assert.equal(sanitizeCalloutLabel('Bölüm Yok'), '');
  assert.equal(sanitizeCalloutLabel('...taş duvarlar'), '');
  assert.equal(sanitizeCalloutLabel('ve antik sütun'), '');
  assert.equal(sanitizeCalloutLabel('1. Bazalt Öğütme Taşı.'), 'Bazalt Öğütme Taşı');
  assert.equal(
    sanitizeCalloutLabel('Anıtsal T Biçimli Kireçtaşı Dikilitaş ve Ekstra Uzun Açıklama'),
    'Anıtsal T Biçimli Kireçtaşı Dikilitaş'
  );
  assert.equal(sanitizeCalloutLabel('Tilki Kabartması ve'), 'Tilki Kabartması');

  // 4. Narration tone inference for guideEnabled
  assert.equal(
    inferGuideEnabledFromNarration(
      'Kazıda ortaya çıkarılan bazalt öğütme taşı ve hayvan kabartmaları inceleniyor.'
    ),
    true
  );
  assert.equal(
    inferGuideEnabledFromNarration(
      'Karanlık gece boyunca süren katliam ve derin yas sessizliği şehri sardı.'
    ),
    false
  );

  // 5. Parser with <think> block + markdown fence + bad labels + close coordinates
  const rawModelOutput = `<think>Fotoğrafta iki taş eser var.</think>
\`\`\`json
{
  "callouts": [
    { "x": 4, "y": 95, "label": "Sahne 3", "detail": "Geçersiz jenerik etiket" },
    { "x": 38, "y": 46, "label": "Bazalt Öğütme Taşı", "detail": "Tahılları ezmek için kullanılan çukur taş yüzey." },
    { "x": 40, "y": 48, "label": "Tilki Kabartmalı Sütun", "detail": "Ama o tepede," },
    { "x": 40, "y": 48, "label": "Tilki Kabartmalı Sütun", "detail": "Tekrar eden etiket elenmeli." },
    { "x": 0.78, "y": 0.62, "label": "Dairesel Taş Avlu Duvarı", "detail": "Merkezi sütunları çevreleyen kuru taş örgü." }
  ],
  "guideEnabled": true
}
\`\`\``;

  const parsed = parseAndSanitizeGroundedCallouts(rawModelOutput, {
    narration: 'Göbeklitepe dikilitaş kabartmaları ve öğütme taşı detayı.',
  });
  assert.equal(parsed.guideEnabled, true);
  assert.equal(parsed.callouts.length, 3);
  assert.equal(parsed.callouts[0].label, 'Bazalt Öğütme Taşı');
  assert.equal(parsed.callouts[0].detail, 'Tahılları ezmek için kullanılan çukur taş yüzey.');
  assert.equal(parsed.callouts[1].label, 'Tilki Kabartmalı Sütun');
  assert.equal(parsed.callouts[1].detail, undefined, 'Broken fragment detail must be stripped');
  assert.equal(parsed.callouts[2].label, 'Dairesel Taş Avlu Duvarı');
  assert.ok(parsed.callouts[2].x >= 70 && parsed.callouts[2].x <= 88);

  const pairDist = Math.hypot(
    parsed.callouts[0].x - parsed.callouts[1].x,
    parsed.callouts[0].y - parsed.callouts[1].y
  );
  assert.ok(pairDist >= CALLOUT_MIN_SEPARATION_PCT - 0.5, `Separated dist: ${pairDist}`);

  // 6. Full groundAnnotatedPhotoCallouts with mocked invoker
  let receivedInlineData = false;
  const grounded = await groundAnnotatedPhotoCallouts({
    imageBase64: 'AAAA',
    imageMimeType: 'image/jpeg',
    narration: 'Arkeolojik kazıda bulunan öğütme taşı ve T biçimli dikilitaş.',
    title: 'Göbeklitepe Taş Buluntuları',
    era: 'M.Ö. 9600',
    llmInvoker: async ({ contents }) => {
      const json = JSON.stringify(contents);
      receivedInlineData = json.includes('"inlineData"') && json.includes('"AAAA"');
      return {
        modelUsed: 'mock-vision-qwen4',
        text: JSON.stringify({
          callouts: [
            { x: 26, y: 58, label: 'Bazalt Öğütme Taşı', detail: 'Tahıl işleme izleri taşır.' },
            { x: 72, y: 36, label: 'T Biçimli Dikilitaş', detail: 'Kireçtaşından tek parça yontulmuştur.' },
          ],
          guideEnabled: true,
        }),
      };
    },
  });

  assert.equal(receivedInlineData, true, 'Vision invoker must receive inlineData payload');
  assert.equal(grounded.visionGrounded, true);
  assert.equal(grounded.guideEnabled, true);
  assert.equal(grounded.modelUsed, 'mock-vision-qwen4');
  assert.equal(grounded.callouts.length, 2);
  assert.deepEqual(
    grounded.callouts.map((c) => [c.x, c.y, c.label]),
    [
      [26, 58, 'Bazalt Öğütme Taşı'],
      [72, 36, 'T Biçimli Dikilitaş'],
    ]
  );

  console.log('PASS: All Paket 3C annotated_photo Vision grounding unit tests passed.');
}

runTests().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
