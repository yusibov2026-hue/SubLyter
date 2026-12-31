import test from 'node:test';
import assert from 'node:assert/strict';
import subtitles from '../app/src/main/assets/js/subtitles.js';

const {
  parseSubtitleText,
  extractSpeechSpans,
  distributeWords,
  buildCues,
  normalizeCueSequence,
  smartSplitLongCues,
  findActiveCueIndex,
  findBestDualCue,
  mergeChunkResults,
  isWhisperHallucination,
  generateVTT,
  generateSRT,
  generateASS,
  generateTXT
} = subtitles;

test('parseSubtitleText parses VTT and SRT cues cleanly', () => {
  const srt = `1
00:00:01,200 --> 00:00:03,500
Hello <b>world</b>!

2
00:00:04,000 --> 00:00:06,250
Second line
`;
  const parsed = parseSubtitleText(srt);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].text, 'Hello world!');
  assert.ok(Math.abs(parsed[0].start - 1.2) < 1e-6);
  assert.ok(Math.abs(parsed[0].end - 3.5) < 1e-6);
  assert.equal(parsed[0].words.length, 2);
});

test('buildCues aligns words to segments in O(W + S) even on large inputs', () => {
  const segCount = 2000;
  const rawSegments = [];
  const rawWords = [];
  for (let i = 0; i < segCount; i++) {
    const start = i * 2.0;
    const end = start + 1.8;
    const words = [];
    for (let j = 0; j < 10; j++) {
      const ws = start + j * 0.16;
      const we = ws + 0.14;
      const w = `w${i}_${j}`;
      words.push(w);
      rawWords.push({ word: w, start: ws, end: we });
    }
    rawSegments.push({ start, end, text: words.join(' ') });
  }

  const t0 = performance.now();
  const cues = buildCues(rawSegments, rawWords, true);
  const elapsedMs = performance.now() - t0;

  assert.equal(cues.length, segCount);
  assert.equal(cues[0].words[0].word, 'w0_0');
  assert.equal(cues[segCount - 1].words[9].word, `w${segCount - 1}_9`);
  assert.ok(elapsedMs < 1500, `Expected fast O(W+S) alignment, took ${elapsedMs}ms`);
});

test('findActiveCueIndex handles cursor hit, sequential advance, and binary search', () => {
  const cues = [
    { start: 1.0, end: 2.0, text: 'A', words: [] },
    { start: 5.0, end: 6.0, text: 'B', words: [] },
    { start: 10.0, end: 12.0, text: 'C', words: [] }
  ];

  assert.equal(findActiveCueIndex(cues, 0.5, 0, 0, -1), -1);
  assert.equal(findActiveCueIndex(cues, 1.5, 0, 0, -1), 0);
  assert.equal(findActiveCueIndex(cues, 5.2, 0, 0, 0), 1);
  assert.equal(findActiveCueIndex(cues, 11.0, 0, 0, -1), 2);
  assert.equal(findActiveCueIndex(cues, 12.4, 0, 0.4, 2), 2);
  // Offset shifts subtitle 500ms earlier (-0.5)
  assert.equal(findActiveCueIndex(cues, 4.6, -0.5, 0, -1), 1);
});

test('mergeChunkResults stitches overlapping chunks without duplicates', () => {
  const chunk0 = {
    index: 0,
    pos: 0,
    cutoff: 0,
    nextCutoff: 59.5,
    segments: [
      { start: 1.0, end: 2.0, text: 'first' },
      { start: 59.6, end: 60.4, text: 'dup_in_chunk0' }
    ],
    words: [{ word: 'first', start: 1.0, end: 2.0 }]
  };
  const chunk1 = {
    index: 1,
    pos: 59.0,
    cutoff: 59.5,
    nextCutoff: 120.0,
    segments: [
      { start: 0.0, end: 0.4, text: 'old_in_chunk1' },
      { start: 0.6, end: 1.4, text: 'kept_in_chunk1' }
    ],
    words: [{ word: 'kept_in_chunk1', start: 0.6, end: 1.4 }]
  };

  const merged = mergeChunkResults([chunk0, chunk1]);
  assert.deepEqual(merged.allSegments.map((s) => s.text), ['first', 'kept_in_chunk1']);
  assert.deepEqual(merged.allWords.map((w) => w.word), ['first', 'kept_in_chunk1']);
});

test('isWhisperHallucination filters known spam and keeps real speech', () => {
  assert.equal(isWhisperHallucination({ text: 'Субтитры сделал DimaTorzok' }, true), true);
  assert.equal(isWhisperHallucination({ text: 'Подписывайтесь на канал' }, true), true);
  assert.equal(isWhisperHallucination({ text: 'Обычный диалог', no_speech_prob: 0.1 }, true), false);
  assert.equal(isWhisperHallucination({ text: 'Субтитры сделал кто-то' }, false), false);
});

test('VTT, SRT, ASS, and TXT generators output valid format markers', () => {
  const cues = [
    {
      start: 1.0,
      end: 3.0,
      text: 'Hello --> world',
      words: [
        { word: 'Hello', start: 1.0, end: 1.8 },
        { word: 'world', start: 1.9, end: 3.0 }
      ]
    }
  ];
  const vtt = generateVTT(cues);
  const srt = generateSRT(cues);
  const ass = generateASS(cues, { size: 20, bottom: 10 });
  const txt = generateTXT(cues);

  assert.ok(vtt.startsWith('WEBVTT\n\n'));
  assert.ok(vtt.includes('Hello —> world'));
  assert.ok(srt.includes('00:00:01,000 --> 00:00:03,000'));
  assert.ok(ass.includes('[Script Info]') && ass.includes('{\\kf'));
  assert.equal(txt, 'Hello --> world');
});

test('parseSubtitleText ignores VTT cue settings after end timestamp', () => {
  const vtt = `WEBVTT

00:00:01.000 --> 00:00:03.000 align:start position:10% line:85%
Positioned caption
`;
  const parsed = parseSubtitleText(vtt);
  assert.equal(parsed.length, 1);
  assert.ok(Math.abs(parsed[0].start - 1.0) < 1e-6);
  assert.ok(Math.abs(parsed[0].end - 3.0) < 1e-6);
  assert.equal(parsed[0].text, 'Positioned caption');
});

test('buildCues clamps overlapping segment timestamps monotonically', () => {
  const cues = buildCues(
    [
      { start: 1.0, end: 4.5, text: 'First overlapping' },
      { start: 3.0, end: 5.0, text: 'Second' },
      { start: 4.0, end: 6.0, text: 'Third' }
    ],
    [],
    false
  );
  assert.equal(cues.length, 3);
  assert.ok(cues[0].end <= cues[1].start);
  assert.ok(cues[1].end <= cues[2].start);
  assert.ok(cues[0].end > cues[0].start);
  assert.ok(cues[1].end > cues[1].start);
});

test('distributeWords weights Cyrillic words with punctuation properly', () => {
  const cue = { start: 10, end: 14, text: 'Привет, мир — длинноеслово!' };
  distributeWords(cue);
  assert.equal(cue.words.length, 4);
  assert.equal(cue.words[0].word, 'Привет,');
  assert.equal(cue.words[2].word, '—');
  assert.equal(cue.words[3].word, 'длинноеслово!');
  for (let i = 0; i < cue.words.length; i++) {
    assert.ok(cue.words[i].end > cue.words[i].start);
    if (i > 0) {
      assert.ok(Math.abs(cue.words[i].start - cue.words[i - 1].end) < 1e-9);
    }
  }
  assert.ok(Math.abs(cue.words[0].start - 10) < 1e-9);
  assert.ok(Math.abs(cue.words[3].end - 14) < 1e-9);
});

test('smartSplitLongCues splits cues across natural speech pauses >= 0.35s', () => {
  const cues = [
    {
      start: 0,
      end: 5.0,
      text: 'One two three four five',
      words: [
        { word: 'One', start: 0.0, end: 0.4 },
        { word: 'two', start: 0.45, end: 0.9 },
        { word: 'three', start: 0.95, end: 1.4 },
        { word: 'four', start: 2.2, end: 2.7 },
        { word: 'five', start: 2.75, end: 3.3 }
      ]
    }
  ];
  const split = smartSplitLongCues(cues, 14, true);
  assert.equal(split.length, 2);
  assert.equal(split[0].text, 'One two three');
  assert.equal(split[1].text, 'four five');
  assert.ok(split[0].end <= 1.41);
  assert.ok(split[1].start >= 2.19);
});

test('distributeWords with sourceWords maps translated words over active speech spans', () => {
  const sourceWords = [
    { word: 'Hello', start: 1.0, end: 1.5 },
    { word: 'world', start: 1.55, end: 2.1 },
    { word: 'later', start: 4.0, end: 4.8 }
  ];
  const spans = extractSpeechSpans(sourceWords, 1.0, 4.8, 0.35);
  assert.equal(spans.length, 2);

  // Weights 11 and 8 match span durations 1.1s and 0.8s proportionally
  const translatedCue = { start: 1.0, end: 4.8, text: 'программист отдыхает' };
  distributeWords(translatedCue, sourceWords);
  assert.equal(translatedCue.words.length, 2);
  for (const w of translatedCue.words) {
    const mid = (w.start + w.end) * 0.5;
    const inSpan = (mid >= 0.99 && mid <= 2.11) || (mid >= 3.99 && mid <= 4.81);
    assert.ok(inSpan, `Word "${w.word}" midpoint ${mid} landed inside silent gap`);
  }
});

test('findBestDualCue locks onto matching or max-overlap partner cue and handles empty inputs', () => {
  assert.equal(findBestDualCue([], null, 1.0, 0, 0, -1), null);
  const origCues = [
    { start: 0.0, end: 2.0, text: 'First orig', words: [] },
    { start: 2.2, end: 5.0, text: 'Second orig', words: [] },
    { start: 5.4, end: 8.0, text: 'Third orig', words: [] }
  ];
  const lockstepMain = { start: 2.25, end: 4.95, text: 'Second translated' };
  assert.equal(findBestDualCue(origCues, lockstepMain, 2.3, 0, 0, 1).text, 'Second orig');

  // Different segmentation index, matched strictly by max overlap
  const shiftedMain = { start: 5.5, end: 7.9, text: 'Third translated' };
  assert.equal(findBestDualCue(origCues, shiftedMain, 5.6, 0, 0, 0).text, 'Third orig');
});

test('distributeWords assigns valid monotonic timestamps with punctuation rhythm weights', () => {
  const cue = { start: 0, end: 6, text: 'Да, конечно! Именно так.' };
  distributeWords(cue);
  assert.equal(cue.words.length, 4);
  const durOfSecond = cue.words[1].end - cue.words[1].start;
  const durOfThird = cue.words[2].end - cue.words[2].start;
  assert.ok(durOfSecond > durOfThird, 'Strong punctuation boost should allocate extra pause time');
  assert.ok(Math.abs(cue.words[3].end - 6) < 1e-9);
});

test('smartSplitLongCues keeps short phrases intact across 0.4s breath pauses', () => {
  const cues = [
    {
      start: 0,
      end: 3.0,
      text: 'Hello my good friend',
      words: [
        { word: 'Hello', start: 0.0, end: 0.4 },
        { word: 'my', start: 0.45, end: 0.8 },
        { word: 'good', start: 1.25, end: 1.7 },
        { word: 'friend', start: 1.75, end: 2.3 }
      ]
    }
  ];
  const kept = smartSplitLongCues(cues, 14, true);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].text, 'Hello my good friend');
});

test('buildCues aligns boundary words up to 2.5s and anchors words[0].start to cue.start', () => {
  const segs = [{ start: 10.0, end: 11.2, text: 'Hello world' }];
  const words = [
    { word: 'Hello', start: 10.2, end: 11.2 },
    { word: 'world', start: 12.1, end: 13.7 } // midpoint 12.9 is 1.7s past seg.end (> 1.2s, within 2.5s)
  ];
  const built = buildCues(segs, words, true);
  assert.equal(built.length, 1);
  assert.equal(built[0].words.length, 2);
  assert.equal(built[0].words[0].start, built[0].start);
});

test('buildCues, smartSplitLongCues, and exports support speaker separation cleanly', () => {
  const segs = [
    { start: 0.0, end: 2.0, text: 'Hi there. Good morning!', speaker: 0 }
  ];
  const words = [
    { word: 'Hi', start: 0.0, end: 0.3, speaker: 0 },
    { word: 'there.', start: 0.35, end: 0.7, speaker: 0 },
    { word: 'Good', start: 0.9, end: 1.2, speaker: 1 },
    { word: 'morning!', start: 1.25, end: 1.8, speaker: 1 }
  ];
  const cues = buildCues(segs, words, true);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].speaker, 0);
  assert.equal(cues[0].text, 'Hi there.');
  assert.equal(cues[1].speaker, 1);
  assert.equal(cues[1].text, 'Good morning!');

  // Default exports remain unchanged without showSpeakers
  assert.ok(!generateSRT(cues).includes('[Speaker'));
  // Enabled showSpeakers prefixes speaker tags in SRT, VTT, TXT, ASS
  const opts = { showSpeakers: true, formatSpeaker: (n) => `Спикер ${n}` };
  assert.ok(generateSRT(cues, opts).includes('[Спикер 1] Hi there.'));
  assert.ok(generateVTT(cues, opts).includes('[Спикер 2] Good morning!'));
  assert.ok(generateTXT(cues, opts).includes('[Спикер 2] Good morning!'));
  assert.ok(generateASS(cues, opts).includes('[Спикер 1]'));
});

test('buildCues preserves inline seg.words timestamps directly without midpoint drift', () => {
  const segs = [
    {
      start: 1.0,
      end: 3.0,
      text: 'Exact word sync',
      speaker: 0,
      words: [
        { word: 'Exact', start: 1.02, end: 1.35, speaker: 0 },
        { word: 'word', start: 1.40, end: 1.78, speaker: 0 },
        { word: 'sync', start: 2.15, end: 2.88, speaker: 0 }
      ]
    }
  ];
  const cues = buildCues(segs, [], true);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].words.length, 3);
  assert.equal(cues[0].words[0].start, 1.02);
  assert.equal(cues[0].words[2].start, 2.15);
  assert.equal(cues[0].words[2].end, 2.88);
});

test('mergeChunkResults filters inline seg.words cleanly across chunk cutoff boundaries', () => {
  const merged = mergeChunkResults([
    {
      pos: 0,
      cutoff: 0,
      nextCutoff: 59.5,
      segments: [
        {
          start: 58.0,
          end: 60.2,
          text: 'Keep this drop that',
          words: [
            { word: 'Keep', start: 58.0, end: 58.4 },
            { word: 'this', start: 58.5, end: 59.0 },
            { word: 'drop', start: 59.6, end: 59.9 },
            { word: 'that', start: 60.0, end: 60.2 }
          ]
        }
      ],
      words: []
    },
    {
      pos: 59,
      cutoff: 59.5,
      nextCutoff: 120,
      segments: [
        {
          start: 0.6,
          end: 1.2,
          text: 'drop that',
          words: [
            { word: 'drop', start: 0.6, end: 0.9 },
            { word: 'that', start: 1.0, end: 1.2 }
          ]
        }
      ],
      words: []
    }
  ]);

  assert.equal(merged.allSegments.length, 2);
  assert.equal(merged.allSegments[0].text, 'Keep this');
  assert.equal(merged.allSegments[0].words.length, 2);
  assert.equal(merged.allSegments[1].text, 'drop that');
  assert.ok(Math.abs(merged.allSegments[1].start - 59.6) < 1e-6);
});

test('isWhisperHallucination preserves short dialogue over music while filtering spam', () => {
  assert.equal(isWhisperHallucination({ text: 'Да!', no_speech_prob: 0.89, avg_logprob: -0.45 }, true), false);
  assert.equal(isWhisperHallucination({ text: 'Подожди минуту', no_speech_prob: 0.88, avg_logprob: -0.6 }, true), false);
  assert.equal(isWhisperHallucination({ text: 'Ну да ну да ну да', compression_ratio: 2.75, avg_logprob: -0.3 }, true), false);
  assert.equal(isWhisperHallucination({ text: 'Mm', no_speech_prob: 0.96, avg_logprob: -0.9 }, true), true);
  assert.equal(isWhisperHallucination({ text: 'Music noise...', no_speech_prob: 0.94, avg_logprob: -1.2 }, true), true);
  assert.equal(isWhisperHallucination({ text: 'a a a a a a a', compression_ratio: 3.6, avg_logprob: -0.4 }, true), true);
});

test('buildCues recovers Groq segments with broken DTW words, zero durations, and same-start overlap', () => {
  const cues = buildCues(
    [
      { start: 1.0, end: 5.0, text: 'This entire sentence lasts four seconds' },
      { start: 6.0, end: 8.0, text: 'One two three four five' },
      { start: 10.0, end: 10.0, text: 'Quick!' },
      { start: 12.0, end: 13.0, text: 'First at twelve' },
      { start: 12.0, end: 14.0, text: 'Second at twelve' }
    ],
    [
      // Collapsed DTW words inside 4s segment (<0.3s total span)
      { word: 'This', start: 1.1, end: 1.15 },
      { word: 'sentence', start: 1.15, end: 1.2 },
      // Partial DTW coverage (only 1 of 5 words)
      { word: 'One', start: 6.2, end: 6.6 }
    ],
    false
  );
  assert.equal(cues.length, 5);
  assert.equal(cues[0].text, 'This entire sentence lasts four seconds');
  assert.equal(cues[0].words.length, 6);
  assert.ok(Math.abs(cues[0].end - 5.0) < 1e-6);
  assert.equal(cues[1].words.length, 5);
  assert.ok(Math.abs(cues[1].end - 8.0) < 1e-6);
  assert.ok(cues[2].end > cues[2].start);
  assert.ok(cues[4].start > cues[3].start);
  assert.ok(cues[3].end <= cues[4].start);
});

test('mergeChunkResults rescues boundary flat segments dropped by both sides without duplicating covered lines', () => {
  const merged = mergeChunkResults([
    {
      index: 0,
      pos: 0,
      cutoff: 0,
      nextCutoff: 59.5,
      segments: [
        { start: 57.0, end: 58.2, text: 'Normal line' },
        { start: 59.2, end: 60.2, text: 'Rescued seam line' },
        { start: 60.6, end: 61.6, text: 'Already covered line' }
      ],
      words: []
    },
    {
      index: 1,
      pos: 59.0,
      cutoff: 59.5,
      nextCutoff: 120.0,
      segments: [
        { start: 1.6, end: 2.6, text: 'Already covered line' },
        { start: 3.5, end: 4.5, text: 'Next normal line' }
      ],
      words: []
    }
  ]);

  assert.deepEqual(
    merged.allSegments.map((s) => s.text),
    ['Normal line', 'Rescued seam line', 'Already covered line', 'Next normal line']
  );
});

test('normalizeCueSequence sorts out-of-order cues, nudges identical starts, and clamps word bounds', () => {
  const raw = [
    {
      start: 5.0,
      end: 6.5,
      text: 'Second at five',
      words: [
        { word: 'Second', start: 5.0, end: 5.5 },
        { word: 'at', start: 5.5, end: 6.0 },
        { word: 'five', start: 6.0, end: 6.5 }
      ]
    },
    {
      start: 5.0,
      end: 6.2,
      text: 'First at five',
      words: [
        { word: 'First', start: 5.0, end: 5.4 },
        { word: 'at', start: 5.4, end: 5.8 },
        { word: 'five', start: 5.8, end: 6.2 }
      ]
    },
    {
      start: 2.0,
      end: 5.5,
      text: 'Earlier overlap',
      words: [
        { word: 'Earlier', start: 2.0, end: 3.5 },
        { word: 'overlap', start: 5.1, end: 5.5 }
      ]
    }
  ];

  const normalized = normalizeCueSequence(raw);
  assert.equal(normalized.length, 3);
  assert.equal(normalized[0].text, 'Earlier overlap');
  assert.ok(normalized[0].end <= normalized[1].start);
  assert.ok(normalized[1].start < normalized[2].start);
  assert.ok(normalized[1].end <= normalized[2].start);
  for (const cue of normalized) {
    for (const w of cue.words) {
      assert.ok(w.start >= cue.start - 1e-9, `word "${w.word}" start ${w.start} < cue.start ${cue.start}`);
      assert.ok(w.end <= cue.end + 1e-9, `word "${w.word}" end ${w.end} > cue.end ${cue.end}`);
      assert.ok(w.end > w.start, `word "${w.word}" non-positive duration`);
    }
  }
});

test('mergeChunkResults rescues left-edge straddling segments and keeps in-window inline words', () => {
  const merged = mergeChunkResults([
    {
      index: 0,
      pos: 0,
      cutoff: 0,
      nextCutoff: 59.5,
      segments: [
        {
          start: 59.0,
          end: 60.8,
          text: 'Left inline right inline',
          words: [
            { word: 'Left', start: 59.0, end: 59.2 },
            { word: 'inline', start: 59.25, end: 59.45 },
            { word: 'right', start: 59.7, end: 60.1 },
            { word: 'inline', start: 60.2, end: 60.8 }
          ]
        }
      ],
      words: []
    },
    {
      index: 1,
      pos: 59.0,
      cutoff: 59.5,
      nextCutoff: 119.5,
      segments: [
        {
          start: 0.7,
          end: 1.8,
          text: 'right inline',
          words: [
            { word: 'right', start: 0.7, end: 1.1 },
            { word: 'inline', start: 1.2, end: 1.8 }
          ]
        }
      ],
      words: []
    },
    {
      index: 2,
      pos: 119.0,
      cutoff: 119.5,
      nextCutoff: 180.0,
      segments: [
        // absMid = 119.45 < 119.5, straddles 119.5 (119.1..119.8) and chunk1 had nothing covering it
        { start: 0.1, end: 0.8, text: 'Straddling left edge' }
      ],
      words: []
    }
  ]);

  const texts = merged.allSegments.map((s) => s.text);
  assert.ok(texts.includes('Left inline'), 'expected pre-cutoff inline words to be preserved');
  assert.ok(texts.includes('Straddling left edge'), 'expected straddling left-edge flat segment to be rescued');
  assert.ok(texts.includes('right inline'), 'expected post-cutoff inline words to be kept');
});

test('alignGroqWithTinyAsr keeps Groq text while snapping drifted DTW words to TinyASR timestamps', () => {
  const groqRes = {
    segments: [
      { start: 0.0, end: 3.5, text: 'Second to last is an app called BatStats.' }
    ],
    words: [
      { word: 'Second', start: 0.5, end: 0.7 },
      { word: 'to', start: 0.7, end: 0.8 },
      { word: 'last', start: 0.8, end: 1.0 },
      { word: 'is', start: 1.0, end: 1.1 },
      { word: 'an', start: 1.1, end: 1.2 },
      { word: 'app', start: 1.2, end: 1.4 },
      { word: 'called', start: 1.4, end: 1.6 },
      { word: 'BatStats.', start: 1.6, end: 2.0 }
    ]
  };
  const tinyWords = [
    { word: 'Second', start: 1.00, end: 1.32 },
    { word: 'to', start: 1.33, end: 1.44 },
    { word: 'last', start: 1.45, end: 1.72 },
    { word: 'is', start: 1.73, end: 1.85 },
    { word: 'an', start: 1.86, end: 1.98 },
    { word: 'app', start: 2.00, end: 2.25 },
    { word: 'called', start: 2.26, end: 2.60 },
    { word: 'BatStatus', start: 2.62, end: 3.24 }
  ];

  const out = subtitles.alignGroqWithTinyAsr(groqRes, tinyWords);
  assert.equal(out.aligned, true);
  assert.ok(out.matchRatio >= 0.85);
  assert.equal(out.words.length, 8);
  assert.equal(out.words[0].word, 'Second');
  assert.equal(out.words[0].start, 1.00);
  assert.equal(out.words[7].word, 'BatStats.');
  assert.equal(out.words[7].start, 2.62);
  assert.equal(out.words[7].end, 3.24);
  assert.equal(out.segments[0].start, 1.00);
  assert.equal(out.segments[0].end, 3.24);
});

test('alignGroqWithTinyAsr normalizes Cyrillic ё/е and interpolates unmatched words between anchors', () => {
  const groqRes = {
    segments: [
      { start: 0.0, end: 4.0, text: 'Всё отлично работает через SubLyter прямо сейчас!' }
    ],
    words: [
      { word: 'Всё', start: 0.1, end: 0.3 },
      { word: 'отлично', start: 0.3, end: 0.6 },
      { word: 'работает', start: 0.6, end: 0.9 },
      { word: 'через', start: 0.9, end: 1.1 },
      { word: 'SubLyter', start: 1.1, end: 1.5 },
      { word: 'прямо', start: 1.5, end: 1.8 },
      { word: 'сейчас!', start: 1.8, end: 2.1 }
    ]
  };
  const tinyWords = [
    { word: 'Все', start: 0.40, end: 0.62 },
    { word: 'отлично', start: 0.64, end: 1.10 },
    { word: 'работает', start: 1.12, end: 1.62 },
    { word: 'через', start: 1.65, end: 1.98 },
    { word: 'саблайтер', start: 2.02, end: 2.68 },
    { word: 'прямо', start: 2.70, end: 3.04 },
    { word: 'сейчас', start: 3.06, end: 3.55 }
  ];

  const out = subtitles.alignGroqWithTinyAsr(groqRes, tinyWords);
  assert.equal(out.aligned, true);
  assert.equal(out.words[0].word, 'Всё');
  assert.equal(out.words[0].start, 0.40);
  // Unmatched brand name "SubLyter" takes the exact TinyASR spoken window of "саблайтер"
  assert.equal(out.words[4].word, 'SubLyter');
  assert.ok(out.words[4].start >= 2.01 && out.words[4].start <= 2.03);
  assert.ok(out.words[4].end >= 2.67 && out.words[4].end <= 2.69);
  assert.equal(out.words[6].end, 3.55);
});

test('alignGroqWithTinyAsr falls back safely when language/words do not match', () => {
  const groqRes = {
    segments: [{ start: 0.5, end: 2.5, text: 'こんにちは 世界 テスト' }],
    words: [
      { word: 'こんにちは', start: 0.5, end: 1.2 },
      { word: '世界', start: 1.3, end: 1.8 },
      { word: 'テスト', start: 1.9, end: 2.5 }
    ]
  };
  const tinyWords = [
    { word: 'hello', start: 0.4, end: 0.9 },
    { word: 'world', start: 1.0, end: 1.5 },
    { word: 'test', start: 1.6, end: 2.1 }
  ];

  const out = subtitles.alignGroqWithTinyAsr(groqRes, tinyWords);
  assert.equal(out.aligned, false);
  assert.deepEqual(out.words, groqRes.words);
  assert.deepEqual(out.segments, groqRes.segments);
});

