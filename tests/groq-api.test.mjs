import test from 'node:test';
import assert from 'node:assert/strict';
import '../app/src/main/assets/js/subtitles.js';
import groqApi from '../app/src/main/assets/js/groq-api.js';

const { KeyPool, runWithConcurrency, normalizeWavBlob, fetchGroqWithRotation, sendToGroq, translateCuesDirect } = groqApi;

function makePcmWavBlob(amplitude, sampleRate = 16000, samplesCount = 400) {
  const buf = new ArrayBuffer(44 + samplesCount * 2);
  const dv = new DataView(buf);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  dv.setUint32(4, 36 + samplesCount * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  writeStr(36, 'data');
  dv.setUint32(40, samplesCount * 2, true);
  const pcm = new Int16Array(buf, 44, samplesCount);
  for (let i = 0; i < samplesCount; i++) {
    pcm[i] = i % 2 === 0 ? amplitude : -amplitude;
  }
  return new Blob([buf], { type: 'audio/wav' });
}

test('KeyPool rotates round-robin and skips rate-limited keys', () => {
  const pool = new KeyPool(() => ['k1', 'k2', 'k3']);
  const now = 100_000;

  assert.equal(pool.pickKey(now).key, 'k1');
  assert.equal(pool.pickKey(now).key, 'k2');

  pool.markRateLimited('k3', 10, now);
  const picked = pool.pickKey(now + 1000);
  assert.equal(picked.key, 'k1');
  assert.equal(picked.allLimited, false);

  // If all keys are cooled down, pick earliest-to-recover with positive waitMs
  pool.markRateLimited('k1', 5, now + 1000);
  pool.markRateLimited('k2', 20, now + 1000);
  const all = pool.pickKey(now + 1000);
  assert.equal(all.allLimited, true);
  assert.equal(all.key, 'k1');
  assert.equal(all.waitMs, 5000);
});

test('runWithConcurrency preserves item order and respects concurrency cap', async () => {
  let active = 0;
  let maxActive = 0;
  const items = [10, 20, 30, 40, 50];
  const res = await runWithConcurrency(items, 2, async (x) => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 10));
    active--;
    return x * 2;
  });
  assert.deepEqual(res, [20, 40, 60, 80, 100]);
  assert.ok(maxActive <= 2);
});

test('normalizeWavBlob amplifies quiet PCM16 and skips already-loud audio', async () => {
  const quiet = makePcmWavBlob(500);
  const normalized = await normalizeWavBlob(quiet);
  const dv = new DataView(await normalized.arrayBuffer());
  const boostedSample = Math.abs(dv.getInt16(44, true));
  assert.ok(boostedSample >= 3500, `Expected amplified sample >= 3500, got ${boostedSample}`);

  const loud = makePcmWavBlob(12000);
  const untouched = await normalizeWavBlob(loud);
  assert.equal(untouched, loud);
});

test('KeyPool.markInvalid excludes invalid keys and reset restores them', () => {
  const pool = new KeyPool(() => ['k1', 'k2']);
  assert.equal(pool.hasValidKeys(), true);

  pool.markInvalid('k1');
  assert.equal(pool.hasValidKeys(), true);
  assert.equal(pool.pickKey(1000).key, 'k2');
  assert.equal(pool.pickKey(1000).key, 'k2');

  pool.markInvalid('k2');
  assert.equal(pool.hasValidKeys(), false);
  const allBad = pool.pickKey(1000);
  assert.equal(allBad.allInvalid, true);
  assert.equal(allBad.key, '');

  pool.reset();
  assert.equal(pool.hasValidKeys(), true);
  assert.equal(pool.pickKey(1000).allInvalid, false);
});

test('fetchGroqWithRotation fails over on 401 and switches immediately on 429', async () => {
  const originalFetch = globalThis.fetch;
  try {
    // 1) 401 failover from badKey -> goodKey
    const authAttempts = [];
    globalThis.fetch = async (_url, opts) => {
      const key = opts.headers.Authorization.replace('Bearer ', '');
      authAttempts.push(key);
      if (key === 'gsk_bad') {
        return new Response('unauthorized', { status: 401 });
      }
      return new Response('{"ok":true}', { status: 200 });
    };

    const pool401 = new KeyPool(() => ['gsk_bad', 'gsk_good']);
    const statuses401 = [];
    const res401 = await fetchGroqWithRotation(
      'https://example.test/v1/audio',
      (k) => ({ method: 'POST', headers: { Authorization: 'Bearer ' + k } }),
      null,
      3,
      { keyPool: pool401, onStatus: (s) => statuses401.push(s) }
    );
    assert.equal(res401.status, 200);
    assert.deepEqual(authAttempts, ['gsk_bad', 'gsk_good']);
    assert.equal(pool401.hasValidKeys(), true);
    assert.equal(pool401.invalidKeys.has('gsk_bad'), true);
    assert.ok(statuses401.some((s) => s.includes('401')));

    // 2) 429 failover from limitedKey -> freshKey using retry-after
    const rateAttempts = [];
    globalThis.fetch = async (_url, opts) => {
      const key = opts.headers.Authorization.replace('Bearer ', '');
      rateAttempts.push(key);
      if (key === 'gsk_limited') {
        return new Response('rate limited', {
          status: 429,
          headers: { 'retry-after': '5' }
        });
      }
      return new Response('{"ok":true}', { status: 200 });
    };

    const pool429 = new KeyPool(() => ['gsk_limited', 'gsk_fresh']);
    const statuses429 = [];
    const res429 = await fetchGroqWithRotation(
      'https://example.test/v1/audio',
      (k) => ({ method: 'POST', headers: { Authorization: 'Bearer ' + k } }),
      null,
      3,
      { keyPool: pool429, onStatus: (s) => statuses429.push(s) }
    );
    assert.equal(res429.status, 200);
    assert.deepEqual(rateAttempts, ['gsk_limited', 'gsk_fresh']);
    assert.ok(pool429.cooldowns.get('gsk_limited') > Date.now());
    assert.ok(statuses429.some((s) => s.includes('rate-limited')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('sendToGroq skips normalizeWavBlob when chunkPeak >= 3500', async () => {
  const originalFetch = globalThis.fetch;
  let arrayBufferReads = 0;
  const baseBlob = makePcmWavBlob(500);
  const trackedBlob = {
    size: baseBlob.size,
    type: baseBlob.type,
    async arrayBuffer() {
      arrayBufferReads++;
      return baseBlob.arrayBuffer();
    }
  };
  // Pass real Blob for FormData compatibility while overriding arrayBuffer on a proxy/wrapper
  Object.defineProperty(baseBlob, 'arrayBuffer', {
    value: () => {
      arrayBufferReads++;
      return Blob.prototype.arrayBuffer.call(baseBlob);
    }
  });
  void trackedBlob;

  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return { text: 'ok', segments: [], words: [] };
    }
  });

  try {
    const pool = new KeyPool(() => ['gsk_test_key']);
    await sendToGroq(baseBlob, 'c0.wav', 'whisper-large-v3-turbo', '', null, {
      keyPool: pool,
      chunkPeak: 4200
    });
    assert.equal(arrayBufferReads, 0, 'normalizeWavBlob should be skipped when chunkPeak >= 3500');

    await sendToGroq(baseBlob, 'c1.wav', 'whisper-large-v3-turbo', '', null, {
      keyPool: pool,
      chunkPeak: 120
    });
    assert.equal(arrayBufferReads, 1, 'normalizeWavBlob should run when chunkPeak is low');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('translateCuesDirect splits oversized batches (> 60 cues) into 60-line sub-batches', async () => {
  const originalFetch = globalThis.fetch;
  const requestSizes = [];
  globalThis.fetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    const parsedUser = JSON.parse(body.messages[1].content);
    const items = parsedUser.items || [];
    requestSizes.push(items.length);
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            items: items.map((it) => ({ id: it.id, text: 'TR_' + it.text }))
          })
        }
      }]
    }), { status: 200 });
  };

  try {
    const pool = new KeyPool(() => ['gsk_test_key']);
    const cues = Array.from({ length: 75 }, (_, i) => ({
      start: i,
      end: i + 0.8,
      text: `Line ${i}`,
      words: [{ word: `Line`, start: i, end: i + 0.4 }, { word: `${i}`, start: i + 0.4, end: i + 0.8 }]
    }));
    const failed = await translateCuesDirect(cues, [], 'Russian', null, { keyPool: pool });
    assert.equal(failed, 0);
    assert.deepEqual(requestSizes, [60, 15]);
    assert.equal(cues[0].text, 'TR_Line 0');
    assert.equal(cues[74].text, 'TR_Line 74');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('sendToGroq falls back to words/text when segments empty and filters words in hallucinated segments', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const pool = new KeyPool(() => ['gsk_test_key']);
    const blob = makePcmWavBlob(5000);

    // 1) Words fallback when segments array is empty
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          text: 'Hello world! Next phrase.',
          segments: [],
          words: [
            { word: 'Hello', start: 0.1, end: 0.4 },
            { word: 'world!', start: 0.45, end: 0.8 },
            { word: 'Next', start: 2.0, end: 2.4 },
            { word: 'phrase.', start: 2.45, end: 2.9 }
          ]
        };
      }
    });
    const resWords = await sendToGroq(blob, 'w.wav', 'whisper-large-v3-turbo', '', null, {
      keyPool: pool,
      chunkPeak: 5000
    });
    assert.equal(resWords.segments.length, 2);
    assert.equal(resWords.segments[0].text, 'Hello world!');
    assert.equal(resWords.segments[1].text, 'Next phrase.');

    // 2) Full text fallback when both segments and words are empty
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        return { text: 'Spoken fallback line', duration: 3.2, segments: [], words: [] };
      }
    });
    const resText = await sendToGroq(blob, 't.wav', 'whisper-large-v3-turbo', '', null, {
      keyPool: pool,
      chunkPeak: 5000
    });
    assert.equal(resText.segments.length, 1);
    assert.equal(resText.segments[0].text, 'Spoken fallback line');
    assert.equal(resText.segments[0].end, 3.2);

    // 3) Rejected hallucination segment drops its words while keeping valid segment words
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          segments: [
            { start: 0.0, end: 1.5, text: 'Real dialogue' },
            { start: 2.0, end: 4.0, text: 'Подписывайтесь на канал' }
          ],
          words: [
            { word: 'Real', start: 0.1, end: 0.5 },
            { word: 'dialogue', start: 0.6, end: 1.4 },
            { word: 'Подписывайтесь', start: 2.1, end: 3.0 }
          ]
        };
      }
    });
    const resFiltered = await sendToGroq(blob, 'f.wav', 'whisper-large-v3-turbo', '', null, {
      keyPool: pool,
      chunkPeak: 5000
    });
    assert.equal(resFiltered.segments.length, 1);
    assert.deepEqual(resFiltered.words.map((w) => w.word), ['Real', 'dialogue']);

    // 4) Uncovered words outside validSegments are recovered while hallucinated words stay excluded
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          segments: [
            { start: 0.0, end: 1.5, text: 'First phrase' },
            { start: 10.0, end: 12.0, text: 'Подписывайтесь на канал' }
          ],
          words: [
            { word: 'First', start: 0.1, end: 0.5 },
            { word: 'phrase', start: 0.6, end: 1.4 },
            { word: 'Missed', start: 4.0, end: 4.4 },
            { word: 'speech', start: 4.5, end: 4.9 },
            { word: 'Подписывайтесь', start: 10.2, end: 11.2 }
          ]
        };
      }
    });
    const resRecovered = await sendToGroq(blob, 'r.wav', 'whisper-large-v3-turbo', '', null, {
      keyPool: pool,
      chunkPeak: 5000
    });
    assert.deepEqual(resRecovered.segments.map((s) => s.text), ['First phrase', 'Missed speech']);
    assert.deepEqual(resRecovered.words.map((w) => w.word), ['First', 'phrase', 'Missed', 'speech']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchGroqWithRotation fails fast on long 429 retry-after when all keys are limited', async () => {
  const originalFetch = globalThis.fetch;
  try {
    // 1) Single key with retry-after: 1800 must throw immediately with fatalRateLimit
    globalThis.fetch = async () => new Response('hourly audio quota reached', {
      status: 429,
      headers: { 'retry-after': '1800' }
    });
    const singlePool = new KeyPool(() => ['gsk_exhausted']);
    const startMs = Date.now();
    await assert.rejects(
      () => fetchGroqWithRotation(
        'https://example.test/v1/audio',
        (k) => ({ method: 'POST', headers: { Authorization: 'Bearer ' + k } }),
        null,
        5,
        { keyPool: singlePool }
      ),
      (err) => {
        assert.equal(err.fatalRateLimit, true);
        assert.ok(err.message.includes('30'), `expected ~30 min wait in message, got: ${err.message}`);
        return true;
      }
    );
    assert.ok(Date.now() - startMs < 1500, 'should fail fast without sleeping');

    // 2) Calling again while pool is still in long cooldown must also fail fast
    await assert.rejects(
      () => fetchGroqWithRotation(
        'https://example.test/v1/audio',
        (k) => ({ method: 'POST', headers: { Authorization: 'Bearer ' + k } }),
        null,
        5,
        { keyPool: singlePool }
      ),
      (err) => err.fatalRateLimit === true && err.message.includes('30')
    );

    // 3) If a second healthy key exists, still switches immediately instead of failing
    const attempts = [];
    globalThis.fetch = async (_url, opts) => {
      const key = opts.headers.Authorization.replace('Bearer ', '');
      attempts.push(key);
      if (key === 'gsk_exhausted') {
        return new Response('hourly audio quota reached', {
          status: 429,
          headers: { 'retry-after': '1800' }
        });
      }
      return new Response('{"ok":true}', { status: 200 });
    };
    const twoKeyPool = new KeyPool(() => ['gsk_exhausted', 'gsk_healthy']);
    const res = await fetchGroqWithRotation(
      'https://example.test/v1/audio',
      (k) => ({ method: 'POST', headers: { Authorization: 'Bearer ' + k } }),
      null,
      5,
      { keyPool: twoKeyPool }
    );
    assert.equal(res.status, 200);
    assert.deepEqual(attempts, ['gsk_exhausted', 'gsk_healthy']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('translateSegments invokes onBatchTranslated callback for every batch', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      const userPayload = JSON.parse(body.messages[1].content);
      const translatedItems = userPayload.items.map((it) => ({ id: it.id, text: 'TR:' + it.text }));
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ items: translatedItems }) } }]
      }), { status: 200 });
    };

    const cues = Array.from({ length: 120 }, (_, i) => ({
      start: i,
      end: i + 0.8,
      text: `Line ${i + 1}`
    }));
    const calls = [];
    const pool = new KeyPool(() => ['gsk_test_key']);
    const failed = await groqApi.translateSegments(cues, 'Russian', null, null, 2, {
      keyPool: pool,
      onBatchTranslated: (batchIndex, completed, total) => {
        calls.push({ batchIndex, completed, total });
      }
    });
    assert.equal(failed, 0);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls.map((c) => c.batchIndex).sort((a, b) => a - b), [0, 1]);
    assert.deepEqual(calls.map((c) => c.completed), [1, 2]);
    assert.ok(calls.every((c) => c.total === 2));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('translateCuesDirect switches LLM models immediately on 429 without freezing shared KeyPool', async () => {
  const originalFetch = globalThis.fetch;
  const seenModels = [];
  let seenSystemPrompt = '';
  let seenTemp = null;
  globalThis.fetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    seenModels.push(body.model);
    seenSystemPrompt = body.messages[0].content;
    seenTemp = body.temperature;
    if (body.model === 'openai/gpt-oss-120b') {
      return new Response('TPM limit reached', { status: 429, headers: { 'retry-after': '12' } });
    }
    const userPayload = JSON.parse(body.messages[1].content);
    const translatedItems = userPayload.items.map((it) => ({ id: it.id, text: 'FALLBACK:' + it.text }));
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ items: translatedItems }) } }]
    }), { status: 200 });
  };

  try {
    const pool = new KeyPool(() => ['gsk_single_key']);
    const cues = [{ start: 0, end: 1.5, text: 'Back it up a little bit' }];
    const started = Date.now();
    const failed = await translateCuesDirect(cues, [], 'Russian', null, {
      keyPool: pool,
      primaryModel: 'openai/gpt-oss-120b',
      mediaTitle: 'MrBeast GTA 5 Stars Chase.mp4'
    });
    const elapsedMs = Date.now() - started;
    assert.equal(failed, 0);
    assert.equal(cues[0].text, 'FALLBACK:Back it up a little bit');
    assert.ok(seenModels.includes('openai/gpt-oss-120b'));
    assert.ok(seenModels.includes('qwen/qwen3.8-27b'));
    assert.ok(seenSystemPrompt.includes('MrBeast GTA 5 Stars Chase'));
    assert.equal(seenTemp, 0.2);
    assert.ok(elapsedMs < 1500, `expected instant model switch without 429 sleep, took ${elapsedMs}ms`);
    assert.equal(pool.pickKey().allLimited, false, 'shared KeyPool must remain unlocked for Whisper/other models');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('sendToGroq performs a single transcription request without extra hidden gap-rescue calls', async () => {
  const originalFetch = globalThis.fetch;
  const wavBlob = makePcmWavBlob(5000, 16000, 16000);
  let callNum = 0;
  globalThis.fetch = async () => {
    callNum++;
    return new Response(JSON.stringify({
      language: 'english',
      segments: [
        { start: 0.5, end: 4.0, text: 'First part' },
        { start: 21.0, end: 25.0, text: 'Last part' }
      ],
      words: []
    }), { status: 200 });
  };

  try {
    const pool = new KeyPool(() => ['gsk_test_key']);
    const res = await sendToGroq(wavBlob, 'chunk_0.m4a', 'whisper-large-v3-turbo', '', null, {
      keyPool: pool,
      skipNormalize: true
    });
    assert.equal(callNum, 1, 'expected exactly 1 Whisper call');
    assert.equal(res.segments.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('translateCuesDirect detects severe ID shift in batch and repairs in 8-line micro-batches', async () => {
  const originalFetch = globalThis.fetch;
  const requestSizes = [];
  let callNum = 0;
  globalThis.fetch = async (_url, opts) => {
    callNum++;
    const body = JSON.parse(opts.body);
    const items = JSON.parse(body.messages[1].content).items;
    requestSizes.push(items.length);
    if (callNum === 1) {
      // Simulate severe +1 ID shift: short fragments get long next-line translations
      const shifted = items.map((it, idx) => ({
        id: it.id,
        text: idx < items.length - 1 ? `TRANSLATED_${items[idx + 1].text}` : 'END'
      }));
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ items: shifted }) } }]
      }), { status: 200 });
    }
    const exact = items.map((it) => ({ id: it.id, text: `FIXED_${it.text}` }));
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ items: exact }) } }]
    }), { status: 200 });
  };

  try {
    const pool = new KeyPool(() => ['gsk_test_key']);
    const cues = [
      { start: 0, end: 1, text: "Oh, they're" },
      { start: 1, end: 3, text: 'Right behind us on the highway near the train tracks!' },
      { start: 3, end: 4, text: 'Wait no' },
      { start: 4, end: 6, text: 'Get on the train right now before the police arrive!' },
      { start: 6, end: 7, text: 'Yeah' },
      { start: 7, end: 9, text: 'We are definitely going to make it to the city soon.' },
      { start: 9, end: 10, text: 'Okay' },
      { start: 10, end: 12, text: 'Keep driving straight and watch out for the helicopter.' },
      { start: 12, end: 13, text: 'Nice' },
      { start: 13, end: 15, text: 'That was really close to our rear bumper just now.' }
    ];
    const failed = await translateCuesDirect(cues, [], 'Russian', null, { keyPool: pool });
    assert.equal(failed, 0);
    assert.deepEqual(requestSizes, [10, 8, 2]);
    assert.equal(cues[0].text, "FIXED_Oh, they're");
    assert.equal(cues[9].text, 'FIXED_That was really close to our rear bumper just now.');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('translateCuesDirect salvages truncated JSON and retries >15 missing cues in micro-batches', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (_url, opts) => {
    calls++;
    const body = JSON.parse(opts.body);
    const items = JSON.parse(body.messages[1].content).items;
    if (calls === 1) {
      // Simulate truncated JSON that cuts off after item 3 out of 22 (18 missing -> exceeds old 15 cap)
      const truncated = '{"items":[{"id":0,"text":"ПЕР_0"},{"id":1,"text":"ПЕР_1"},{"id":2,"text":"ПЕР_2"},{"id":3,"text":"ПЕР_3"},{"id":4,"text":"ОБРЕЗ';
      return new Response(JSON.stringify({
        choices: [{ message: { content: truncated } }]
      }), { status: 200 });
    }
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            items: items.map((it) => ({ id: it.id, text: `ПЕР_${it.text}` }))
          })
        }
      }]
    }), { status: 200 });
  };

  try {
    const pool = new KeyPool(() => ['gsk_test_key']);
    const cues = Array.from({ length: 22 }, (_, i) => ({
      start: i,
      end: i + 0.9,
      text: `English line ${i}`
    }));
    const failed = await translateCuesDirect(cues, [], 'Russian', null, { keyPool: pool });
    assert.equal(failed, 0);
    assert.equal(cues[0].text, 'ПЕР_0');
    assert.equal(cues[3].text, 'ПЕР_3');
    assert.equal(cues[4].text, 'ПЕР_English line 4');
    assert.equal(cues[21].text, 'ПЕР_English line 21');
    assert.ok(calls >= 3, `expected truncated salvage + micro-batch retries, got ${calls}`);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('translateCuesDirect retries untranslated English echoes for Russian target', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (_url, opts) => {
    calls++;
    const body = JSON.parse(opts.body);
    const items = JSON.parse(body.messages[1].content).items;
    if (calls === 1) {
      return new Response(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              items: [
                { id: 0, text: 'Мне понадобится чудо.' },
                { id: 1, text: 'Pray. Is it pray?' } // echoed verbatim!
              ]
            })
          }
        }]
      }), { status: 200 });
    }
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            items: items.map((it) => ({ id: it.id, text: 'Молись. Это молитва?' }))
          })
        }
      }]
    }), { status: 200 });
  };

  try {
    const pool = new KeyPool(() => ['gsk_test_key']);
    const cues = [
      { start: 0, end: 2, text: "I'm going to need a miracle." },
      { start: 2, end: 4, text: 'Pray. Is it pray?' }
    ];
    const failed = await translateCuesDirect(cues, [], 'Russian', null, { keyPool: pool });
    assert.equal(failed, 0);
    assert.equal(cues[0].text, 'Мне понадобится чудо.');
    assert.equal(cues[1].text, 'Молись. Это молитва?');
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('translateCuesDirect falls back to Gemini when all Groq models fail', async () => {
  const originalFetch = globalThis.fetch;
  let hitGemini = false;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      hitGemini = true;
      const body = JSON.parse(opts.body);
      const items = JSON.parse(body.contents[0].parts[0].text).items;
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                items: items.map((it) => ({ id: it.id, text: 'ГЕМИНИ_' + it.text }))
              })
            }]
          }
        }]
      }), { status: 200 });
    }
    return new Response('rate limit', { status: 429, headers: { 'retry-after': '12' } });
  };

  try {
    const pool = new KeyPool(() => ['gsk_test_key']);
    const cues = [{ start: 0, end: 2, text: 'Get on the train.' }];
    const failed = await translateCuesDirect(cues, [], 'Russian', null, {
      keyPool: pool,
      geminiKey: 'gem_backup_key',
      geminiModel: 'gemini-helium'
    });
    assert.equal(failed, 0);
    assert.equal(hitGemini, true);
    assert.equal(cues[0].text, 'ГЕМИНИ_Get on the train.');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('translateCuesDirect detects tail-drop shift and repairs in 8-line micro-batches', async () => {
  const originalFetch = globalThis.fetch;
  const sizes = [];
  let callNum = 0;
  globalThis.fetch = async (_url, opts) => {
    callNum++;
    const body = JSON.parse(opts.body);
    const items = JSON.parse(body.messages[1].content).items;
    sizes.push(items.length);
    if (callNum === 1) {
      // Simulate dropping the last 2 items of a 12-line batch (classic mid-batch shift signature)
      const partial = items.slice(0, 10).map((it) => ({ id: it.id, text: 'SHIFT_' + it.text }));
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ items: partial }) } }]
      }), { status: 200 });
    }
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            items: items.map((it) => ({ id: it.id, text: 'OK_' + it.text }))
          })
        }
      }]
    }), { status: 200 });
  };

  try {
    const pool = new KeyPool(() => ['gsk_test_key']);
    const cues = Array.from({ length: 12 }, (_, i) => ({
      start: i,
      end: i + 0.8,
      text: `Sentence number ${i}`
    }));
    const failed = await translateCuesDirect(cues, [], 'Russian', null, { keyPool: pool });
    assert.equal(failed, 0);
    assert.deepEqual(sizes, [12, 8, 4]);
    assert.equal(cues[11].text, 'OK_Sentence number 11');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('translateSegments with primaryModel=local-mlkit translates all cues offline in 1 call with 0 network requests', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    throw new Error('Network should not be called in local-mlkit mode');
  };

  try {
    const cues = Array.from({ length: 85 }, (_, i) => ({
      start: i,
      end: i + 0.8,
      text: `Offline line ${i}`
    }));
    const localBatchSizes = [];
    const failed = await groqApi.translateSegments(cues, 'Russian', null, null, 4, {
      primaryModel: 'local-mlkit',
      localTranslateFn: async (texts) => {
        localBatchSizes.push(texts.length);
        return texts.map((t) => 'ЛОК_' + t);
      }
    });
    assert.equal(failed, 0);
    assert.equal(fetchCalls, 0);
    assert.deepEqual(localBatchSizes, [85]);
    assert.equal(cues[0].text, 'ЛОК_Offline line 0');
    assert.equal(cues[84].text, 'ЛОК_Offline line 84');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('translateSegments automatically rescues cloud-failed cues via local ML Kit safety net', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('rate limit', { status: 429, headers: { 'retry-after': '120' } });

  try {
    const pool = new KeyPool(() => ['gsk_test_key']);
    const cues = [
      { start: 0, end: 1.5, text: 'Hold on!' },
      { start: 1.6, end: 3.0, text: 'We made it!' }
    ];
    let rescuedCount = 0;
    const failed = await groqApi.translateSegments(cues, 'Russian', null, null, 2, {
      keyPool: pool,
      primaryModel: 'qwen/qwen3.8-27b',
      localTranslateFn: async (texts) => {
        rescuedCount = texts.length;
        return texts.map((t) => 'СПАСЕНО_' + t);
      }
    });
    assert.equal(failed, 0);
    assert.equal(rescuedCount, 2);
    assert.equal(cues[0].text, 'СПАСЕНО_Hold on!');
    assert.equal(cues[1].text, 'СПАСЕНО_We made it!');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('translateCuesDirect routes gemini:gemini-helium directly to Gemini Helium endpoint before Groq', async () => {
  const originalFetch = globalThis.fetch;
  const seenUrls = [];
  globalThis.fetch = async (url, opts) => {
    seenUrls.push(String(url));
    if (String(url).includes('gemini-helium:generateContent')) {
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{ text: JSON.stringify({ items: [{ id: 0, text: 'Сдай чуть назад.' }] }) }]
          }
        }]
      }), { status: 200 });
    }
    return new Response('unexpected', { status: 500 });
  };

  try {
    const pool = new KeyPool(() => ['gsk_unused']);
    const cues = [{ start: 0, end: 2, text: 'Back it up a little bit.' }];
    const failed = await translateCuesDirect(cues, [], 'Russian', null, {
      keyPool: pool,
      geminiKey: 'AIzaTestKey',
      primaryModel: 'gemini:gemini-helium'
    });
    assert.equal(failed, 0);
    assert.equal(cues[0].text, 'Сдай чуть назад.');
    assert.equal(seenUrls.length, 1);
    assert.ok(seenUrls[0].includes('gemini-helium:generateContent'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('buildCues preserves spoken word order even when Whisper DTW timestamps jitter backwards', async () => {
  const subtitlesMod = (await import('../app/src/main/assets/js/subtitles.js')).default;
  const rawSegs = [{ start: 39.2, end: 41.3, text: "Oh my God. I'm so sorry. You" }];
  const rawWords = [
    { word: 'Oh', start: 39.28, end: 39.40 },
    { word: 'my', start: 39.40, end: 39.55 },
    { word: 'God.', start: 39.55, end: 39.80 },
    { word: "I'm", start: 40.10, end: 40.30 },
    { word: 'so', start: 40.30, end: 40.60 },
    { word: 'sorry.', start: 40.92, end: 41.20 },
    { word: 'You', start: 40.85, end: 41.30 }
  ];
  const cues = subtitlesMod.buildCues(rawSegs, rawWords, false);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].text, "Oh my God. I'm so sorry. You");
  assert.equal(cues[0].words.map((w) => w.word).join(' '), "Oh my God. I'm so sorry. You");
});



