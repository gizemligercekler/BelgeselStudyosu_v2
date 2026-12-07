import assert from 'node:assert/strict';
import {
  parseJsonArrayFromLlmResponse,
  parseJsonFromLlmResponse,
  repairMalformedLlmJson,
} from '../server.ts';

type SceneLike = {
  title?: string;
  era?: string;
  startSegIdx?: number;
  endSegIdx?: number;
  imagePrompt?: string;
  stockQueries?: string[];
};

function runTests() {
  // 1. Stage 1 fast path: clean JSON array
  {
    const raw = JSON.stringify([
      {
        title: 'Göbeklitepe Genel Görünüm',
        era: 'MÖ 9600, Şanlıurfa',
        startSegIdx: 0,
        endSegIdx: 3,
        imagePrompt: 'Wide-angle historical documentary photograph of limestone T-shaped pillars.',
      },
    ]);
    const parsed = parseJsonArrayFromLlmResponse<SceneLike>(raw);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].title, 'Göbeklitepe Genel Görünüm');
    console.log('PASS [1] Clean JSON array fast path');
  }

  // 2. Turkish unescaped inner double quotes inside string values
  {
    const raw = `[
      {
        "title": "Göbeklitepe "Büyük Tapınak" olarak bilinir",
        "era": "MÖ 9600, "Taş Tepeler" Bölgesi",
        "startSegIdx": 0,
        "endSegIdx": 4,
        "imagePrompt": "Wide-angle photograph of "T-shaped" carved limestone pillars, known as "Enclosure D", under morning light"
      },
      {
        "title": "Arkeolog "Klaus Schmidt", kazıyı başlattı",
        "era": "1995, Şanlıurfa",
        "startSegIdx": 5,
        "endSegIdx": 8,
        "imagePrompt": "Documentary photograph of excavation trenches labeled "A", "B" and "C" in southern Anatolia"
      },
      {
        "title": "Son kelime "tapınak"",
        "era": "MÖ 9000",
        "startSegIdx": 9,
        "endSegIdx": 12,
        "imagePrompt": "Close-up of weathered relief carvings"
      }
    ]`;
    const parsed = parseJsonArrayFromLlmResponse<SceneLike>(raw);
    assert.equal(parsed.length, 3);
    assert.equal(parsed[0].title, 'Göbeklitepe "Büyük Tapınak" olarak bilinir');
    assert.equal(parsed[0].era, 'MÖ 9600, "Taş Tepeler" Bölgesi');
    assert.equal(parsed[1].title, 'Arkeolog "Klaus Schmidt", kazıyı başlattı');
    assert.equal(parsed[2].title, 'Son kelime "tapınak"');
    console.log('PASS [2] Turkish unescaped inner double quotes (including comma+prose & nested end quotes)');
  }

  // 3. Raw newlines, carriage returns, tabs inside strings + trailing commas
  {
    const raw = `\`\`\`json
[
  {
    "title": "Buzul Çağı\nSonrası Anadolu",
    "era": "MÖ\t9600",
    "startSegIdx": 0,
    "endSegIdx": 2,
    "stockQueries": ["anatolian steppe", "ancient stones",],
    "imagePrompt": "Wide photograph of ancient hills\r\nunder golden light",
  },
]
\`\`\``;
    const parsed = parseJsonArrayFromLlmResponse<SceneLike>(raw);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].title, 'Buzul Çağı\nSonrası Anadolu');
    assert.equal(parsed[0].era, 'MÖ\t9600');
    assert.deepEqual(parsed[0].stockQueries, ['anatolian steppe', 'ancient stones']);
    console.log('PASS [3] Raw newlines, tabs, markdown fences, and trailing commas');
  }

  // 4. Missing commas between objects (`}{`) and between object properties
  {
    const raw = `[
      {
        "title": "Sahne 1"
        "era": "MÖ 9600"
        "startSegIdx": 0,
        "endSegIdx": 3,
        "imagePrompt": "First scene prompt"
      }
      {
        "title": "Sahne 2",
        "era": "MÖ 9500",
        "startSegIdx": 4,
        "endSegIdx": 7,
        "imagePrompt": "Second scene prompt"
      }
    ]`;
    const parsed = parseJsonArrayFromLlmResponse<SceneLike>(raw);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].title, 'Sahne 1');
    assert.equal(parsed[0].era, 'MÖ 9600');
    assert.equal(parsed[1].title, 'Sahne 2');
    console.log('PASS [4] Missing commas between properties and adjacent objects');
  }

  // 5. Truncated JSON cut off mid-object / mid-string at EOF (should trim incomplete trailing object and close `]`)
  {
    const raw = `<think>Thinking about Gobeklitepe scenes...</think>
[
  {"title": "Sahne 1", "startSegIdx": 0, "endSegIdx": 2, "imagePrompt": "Prompt 1"},
  {"title": "Sahne 2", "startSegIdx": 3, "endSegIdx": 5, "imagePrompt": "Prompt 2"},
  {"title": "Sahne 3", "startSegIdx": 6, "endSegIdx": 8, "imagePrompt": "Prompt 3"},
  {"title": "Kesilmiş Sahne 4", "startSegIdx": 9, "imagePrompt": "Wide-angle documentary photo cut off mid-sent`;
    const parsed = parseJsonArrayFromLlmResponse<SceneLike>(raw);
    assert.equal(parsed.length, 3);
    assert.equal(parsed[2].title, 'Sahne 3');
    console.log('PASS [5] Truncated JSON trims incomplete trailing object and closes cleanly');
  }

  // 6. Wrapper object with truncated array + inner quotes
  {
    const raw = `{"scenes": [
      {"title": "Tapınak "A" Yapısı", "startSegIdx": 0, "endSegIdx": 3, "imagePrompt": "Prompt A"},
      {"title": "Tapınak "B" Yapısı", "startSegIdx": 4, "endSegIdx": 7, "imagePrompt": "Prompt B"},
      {"title": "Kesik Yapı", "imagePrompt": "Unfinished`;
    const parsed = parseJsonArrayFromLlmResponse<SceneLike>(raw);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].title, 'Tapınak "A" Yapısı');
    assert.equal(parsed[1].title, 'Tapınak "B" Yapısı');
    console.log('PASS [6] Wrapper object {"scenes": [...]} with inner quotes and truncation');
  }

  // 7. Stage 3: Object-by-object rescue when one middle object is catastrophically corrupted
  {
    const raw = `[
      {"title": "Sahne 1", "startSegIdx": 0, "endSegIdx": 2, "imagePrompt": "Valid 1"},
      {"title": "Sahne 2 "Alıntı"", "startSegIdx": 3, "endSegIdx": 5, "imagePrompt": "Valid 2"},
      {BROKEN_UNQUOTED_KEY::: @@@ ??? === NOT JSON AT ALL},
      {"title": "Sahne 4", "startSegIdx": 9, "endSegIdx": 11, "imagePrompt": "Valid 4"}
    ]`;
    const parsed = parseJsonArrayFromLlmResponse<SceneLike>(raw);
    assert.equal(parsed.length, 3);
    assert.equal(parsed[0].title, 'Sahne 1');
    assert.equal(parsed[1].title, 'Sahne 2 "Alıntı"');
    assert.equal(parsed[2].title, 'Sahne 4');
    console.log('PASS [7] Stage 3 object-by-object rescue recovers 3 valid scenes & skips 1 corrupted object');
  }

  // 8. Stage 3 fails (throws so Stage 4 retry can run) if < 3 valid objects survive in a catastrophically broken payload
  {
    const raw = `[
      {"title": "Only 1", "imagePrompt": "Valid"},
      {TOTAL GARBAGE ::: @@@ ###}
    ]`;
    let threw = false;
    try {
      parseJsonArrayFromLlmResponse<SceneLike>(raw);
    } catch {
      threw = true;
    }
    assert.equal(threw, true, 'Expected Stage 3 to throw when fewer than 3 objects are rescued');
    console.log('PASS [8] Throws as expected when < 3 objects rescued (triggers Stage 4 retry)');
  }

  // 9. General single-object LLM JSON parser (`parseJsonFromLlmResponse`) with inner quotes & trailing comma
  {
    const raw = `Here is the decision:
    {
      "selectedId": "cand_2",
      "score": 9,
      "reason": "Göbeklitepe "D Yapısı" taşlarını net gösteriyor",
    }`;
    const obj = parseJsonFromLlmResponse<{ selectedId: string; score: number; reason: string }>(raw);
    assert.equal(obj.selectedId, 'cand_2');
    assert.equal(obj.score, 9);
    assert.equal(obj.reason, 'Göbeklitepe "D Yapısı" taşlarını net gösteriyor');
    console.log('PASS [9] General single-object parseJsonFromLlmResponse');
  }

  // 10. Direct repairMalformedLlmJson sanity check on 20KB-like multi-scene payload with mixed bugs
  {
    const scenes: string[] = [];
    for (let k = 0; k < 40; k++) {
      scenes.push(`{
        "title": "Bölüm ${k + 1}: "Göbeklitepe" Gizemi",
        "era": "MÖ 9600",
        "startSegIdx": ${k * 3},
        "endSegIdx": ${k * 3 + 2},
        "imagePrompt": "Documentary photograph of "T-pillar ${k + 1}"\nunder warm Anatolian sun",
      }`);
    }
    const raw = `[\n${scenes.join('\n')}\n]`; // missing commas between objects + inner quotes + newlines + trailing commas
    const repaired = repairMalformedLlmJson(raw);
    const parsed = JSON.parse(repaired) as SceneLike[];
    assert.equal(parsed.length, 40);
    assert.equal(parsed[0].title, 'Bölüm 1: "Göbeklitepe" Gizemi');
    assert.equal(parsed[39].endSegIdx, 119);
    console.log('PASS [10] Large 40-scene (~10KB+) combined stress test repaired with zero errors');
  }

  console.log('\nALL 10 LLM JSON REPAIR TESTS PASSED!');
}

runTests();
