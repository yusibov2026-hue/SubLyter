import test from 'node:test';
import assert from 'node:assert/strict';
import '../app/src/main/assets/js/diagnostics.js';
import '../app/src/main/assets/js/groq-api.js';
import deepgramApi from '../app/src/main/assets/js/deepgram-api.js';

const {
  isDeepgramModel,
  getDeepgramApiModel,
  inferMimeFromFilename,
  buildPrerecordedUrl,
  buildStreamingUrl,
  parseDeepgramPrerecordedResponse,
  sendToDeepgram,
  createDeepgramLiveStream
} = deepgramApi;

test('Deepgram model helpers identify nova-3 and nova-2 cleanly', () => {
  assert.equal(isDeepgramModel('deepgram-nova-3'), true);
  assert.equal(isDeepgramModel('deepgram-nova-2'), true);
  assert.equal(isDeepgramModel('whisper-large-v3-turbo'), false);
  assert.equal(getDeepgramApiModel('deepgram-nova-3'), 'nova-3');
  assert.equal(getDeepgramApiModel('deepgram-nova-2'), 'nova-2');
});

test('Deepgram URL builders configure diarization, punctuation, utterances, and streaming params', () => {
  const pre = new URL(buildPrerecordedUrl('deepgram-nova-3'));
  assert.equal(pre.origin + pre.pathname, 'https://api.deepgram.com/v1/listen');
  assert.equal(pre.searchParams.get('model'), 'nova-3');
  assert.equal(pre.searchParams.get('smart_format'), 'true');
  assert.equal(pre.searchParams.get('utterances'), 'true');
  assert.equal(pre.searchParams.get('diarize'), 'true');
  assert.equal(pre.searchParams.get('detect_language'), 'true');

  const ws = new URL(buildStreamingUrl('deepgram-nova-2', {
    encoding: 'linear16',
    sampleRate: 16000,
    channels: 1
  }));
  assert.equal(ws.protocol, 'wss:');
  assert.equal(ws.searchParams.get('model'), 'nova-2');
  assert.equal(ws.searchParams.get('language'), 'multi');
  assert.equal(ws.searchParams.get('encoding'), 'linear16');
  assert.equal(ws.searchParams.get('sample_rate'), '16000');
  assert.equal(ws.searchParams.get('interim_results'), 'true');
  assert.equal(ws.searchParams.get('diarize'), 'true');
});

test('parseDeepgramPrerecordedResponse splits multi-speaker utterances and preserves word timestamps', () => {
  const payload = {
    results: {
      channels: [{
        detected_language: 'en',
        alternatives: [{
          transcript: 'Hello there. Hi, how are you?',
          words: [
            { word: 'hello', punctuated_word: 'Hello', start: 0.1, end: 0.4, speaker: 0 },
            { word: 'there', punctuated_word: 'there.', start: 0.45, end: 0.8, speaker: 0 },
            { word: 'hi', punctuated_word: 'Hi,', start: 1.0, end: 1.3, speaker: 1 },
            { word: 'how', punctuated_word: 'how', start: 1.35, end: 1.55, speaker: 1 },
            { word: 'are', punctuated_word: 'are', start: 1.6, end: 1.8, speaker: 1 },
            { word: 'you', punctuated_word: 'you?', start: 1.85, end: 2.2, speaker: 1 }
          ]
        }]
      }],
      utterances: [
        {
          start: 0.1,
          end: 2.2,
          transcript: 'Hello there. Hi, how are you?',
          speaker: 0,
          words: [
            { word: 'hello', punctuated_word: 'Hello', start: 0.1, end: 0.4, speaker: 0 },
            { word: 'there', punctuated_word: 'there.', start: 0.45, end: 0.8, speaker: 0 },
            { word: 'hi', punctuated_word: 'Hi,', start: 1.0, end: 1.3, speaker: 1 },
            { word: 'how', punctuated_word: 'how', start: 1.35, end: 1.55, speaker: 1 },
            { word: 'are', punctuated_word: 'are', start: 1.6, end: 1.8, speaker: 1 },
            { word: 'you', punctuated_word: 'you?', start: 1.85, end: 2.2, speaker: 1 }
          ]
        }
      ]
    }
  };

  const parsed = parseDeepgramPrerecordedResponse(payload);
  assert.equal(parsed.detectedLanguage, 'en');
  assert.equal(parsed.words.length, 6);
  assert.equal(parsed.words[0].word, 'Hello');
  assert.equal(parsed.words[2].speaker, 1);
  assert.equal(parsed.segments.length, 2);
  assert.equal(parsed.segments[0].text, 'Hello there.');
  assert.equal(parsed.segments[0].speaker, 0);
  assert.equal(parsed.segments[1].text, 'Hi, how are you?');
  assert.equal(parsed.segments[1].speaker, 1);
});

test('parseDeepgramPrerecordedResponse falls back to word grouping when utterances are absent', () => {
  const payload = {
    results: {
      channels: [{
        alternatives: [{
          words: [
            { word: 'one', punctuated_word: 'One', start: 0.0, end: 0.3, speaker: 0 },
            { word: 'two', punctuated_word: 'two.', start: 0.35, end: 0.7, speaker: 0 },
            { word: 'three', punctuated_word: 'Three', start: 2.0, end: 2.4, speaker: 1 }
          ]
        }]
      }]
    }
  };
  const parsed = parseDeepgramPrerecordedResponse(payload);
  assert.equal(parsed.segments.length, 2);
  assert.equal(parsed.segments[0].text, 'One two.');
  assert.equal(parsed.segments[1].text, 'Three');
  assert.equal(parsed.segments[1].speaker, 1);
});

test('sendToDeepgram uploads raw binary body with Token auth header and handles 401/402', async () => {
  const originalFetch = globalThis.fetch;
  try {
    let capturedUrl = '';
    let capturedOpts = null;
    globalThis.fetch = async (url, opts) => {
      capturedUrl = url;
      capturedOpts = opts;
      return new Response(JSON.stringify({
        results: {
          channels: [{
            alternatives: [{
              words: [{ punctuated_word: 'Test', start: 0.1, end: 0.5, speaker: 0 }]
            }]
          }],
          utterances: [{ start: 0.1, end: 0.5, transcript: 'Test', speaker: 0 }]
        }
      }), { status: 200 });
    };

    const bigBlob = new Blob([new Uint8Array(32)], { type: '' });
    assert.equal(inferMimeFromFilename('movie.mkv'), 'video/x-matroska');
    const res = await sendToDeepgram(bigBlob, 'movie.mkv', 'deepgram-nova-3', null, { apiKey: 'dg_test_123' });
    assert.ok(capturedUrl.includes('model=nova-3'));
    assert.equal(capturedOpts.headers.Authorization, 'Token dg_test_123');
    assert.equal(capturedOpts.headers['Content-Type'], 'video/x-matroska');
    assert.equal(capturedOpts.body, bigBlob);
    assert.equal(res.segments[0].text, 'Test');

    globalThis.fetch = async () => new Response('bad key', { status: 401 });
    await assert.rejects(
      () => sendToDeepgram(bigBlob, 'a.mp4', 'deepgram-nova-3', null, { apiKey: 'dg_bad' }),
      /Invalid Deepgram API key/
    );

    globalThis.fetch = async () => new Response('no credit', { status: 402 });
    await assert.rejects(
      () => sendToDeepgram(bigBlob, 'a.mp4', 'deepgram-nova-3', null, { apiKey: 'dg_empty' }),
      /balance exhausted/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('createDeepgramLiveStream authenticates via token subprotocol, buffers chunks, and finalizes transcript', async () => {
  const sentPayloads = [];
  let wsProtocols = null;

  class MockWS {
    constructor(url, protocols) {
      this.url = url;
      wsProtocols = protocols;
      this.readyState = 0;
      setTimeout(() => {
        this.readyState = 1;
        if (this.onopen) this.onopen();
      }, 5);
    }
    send(data) {
      sentPayloads.push(data);
    }
    close() {
      this.readyState = 3;
      if (this.onclose) this.onclose();
    }
  }

  const updates = [];
  let wsInstance = null;
  class CapturingWS extends MockWS {
    constructor(url, protocols) {
      super(url, protocols);
      wsInstance = this;
    }
  }

  const stream = createDeepgramLiveStream({
    apiKey: 'dg_live_key',
    model: 'deepgram-nova-3',
    encoding: 'linear16',
    sampleRate: 16000,
    channels: 1,
    WebSocketImpl: CapturingWS,
    onTranscript: (u) => updates.push(u)
  });

  assert.deepEqual(wsProtocols, ['token', 'dg_live_key']);
  // Buffered while CONNECTING
  const pcmChunk = new Uint8Array([1, 2, 3, 4]);
  stream.sendAudio(pcmChunk);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sentPayloads[0], pcmChunk);

  wsInstance.onmessage({
    data: JSON.stringify({
      type: 'Results',
      is_final: false,
      channel: { alternatives: [{ transcript: 'hel' }] }
    })
  });
  wsInstance.onmessage({
    data: JSON.stringify({
      type: 'Results',
      is_final: true,
      channel: {
        alternatives: [{
          transcript: 'Hello world.',
          words: [
            { punctuated_word: 'Hello', start: 0.1, end: 0.4, speaker: 0 },
            { punctuated_word: 'world.', start: 0.45, end: 0.8, speaker: 0 }
          ]
        }]
      }
    })
  });

  assert.equal(updates.length, 2);
  assert.equal(updates[0].interimText, 'hel');
  assert.equal(updates[1].finalText, 'Hello world.');

  const finishPromise = stream.finish();
  assert.ok(sentPayloads.includes(JSON.stringify({ type: 'Finalize' })));
  assert.ok(sentPayloads.includes(JSON.stringify({ type: 'CloseStream' })));
  wsInstance.close();
  const res = await finishPromise;
  assert.equal(res.transcript, 'Hello world.');
  assert.equal(res.segments.length, 1);
  assert.equal(res.segments[0].speaker, 0);
});

test('parseDeepgramPrerecordedResponse attaches monotonic split words onto segments and preserves uncovered words', () => {
  const payload = {
    results: {
      channels: [{
        detected_language: 'en',
        alternatives: [{
          transcript: 'New York City today.',
          words: [
            { word: 'new york', punctuated_word: 'New York', start: 0.2, end: 0.8, speaker: 0 },
            { word: 'city', punctuated_word: 'City', start: 0.85, end: 1.2, speaker: 0 },
            { word: 'today', punctuated_word: 'today.', start: 2.0, end: 2.4, speaker: 1 }
          ]
        }]
      }],
      utterances: [
        {
          start: 0.2,
          end: 1.2,
          transcript: 'New York City',
          speaker: 0,
          words: [
            { word: 'new york', punctuated_word: 'New York', start: 0.2, end: 0.8, speaker: 0 },
            { word: 'city', punctuated_word: 'City', start: 0.85, end: 1.2, speaker: 0 }
          ]
        }
      ]
    }
  };

  const parsed = parseDeepgramPrerecordedResponse(payload);
  assert.equal(parsed.words.length, 4);
  assert.deepEqual(parsed.words.map((w) => w.word), ['New', 'York', 'City', 'today.']);
  for (let i = 1; i < parsed.words.length; i++) {
    assert.ok(parsed.words[i].start >= parsed.words[i - 1].start);
    assert.ok(parsed.words[i].end > parsed.words[i].start);
  }
  assert.equal(parsed.segments.length, 2);
  assert.equal(parsed.segments[0].words.length, 3);
  assert.deepEqual(parsed.segments[0].words.map((w) => w.word), ['New', 'York', 'City']);
  assert.equal(parsed.segments[1].text, 'today.');
  assert.equal(parsed.segments[1].speaker, 1);
});

test('sendToDeepgram rotates keys through KeyPool on 401 and 429', async () => {
  const groqApi = globalThis.SubLyter.groq;
  const pool = new groqApi.KeyPool(() => ['dg_bad_401', 'dg_rate_429', 'dg_good']);
  const seenAuths = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (_url, opts) => {
    const auth = opts.headers.Authorization;
    seenAuths.push(auth);
    if (auth === 'Token dg_bad_401') {
      return new Response('unauthorized', { status: 401 });
    }
    if (seenAuths.length === 2) {
      return new Response('rate', { status: 429, headers: { 'retry-after': '1' } });
    }
    return new Response(JSON.stringify({
      results: {
        channels: [{
          detected_language: 'en',
          alternatives: [{
            transcript: 'Ready.',
            words: [{ punctuated_word: 'Ready.', start: 0.1, end: 0.5, speaker: 0 }]
          }]
        }]
      }
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  try {
    const out = await sendToDeepgram(new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mp4' }), 'a.mp4', 'deepgram-nova-3', null, {
      keyPool: pool
    });
    assert.equal(seenAuths.length, 3);
    assert.equal(seenAuths[0], 'Token dg_bad_401');
    assert.notEqual(seenAuths[1], seenAuths[2]);
    assert.equal(out.segments.length, 1);
    assert.equal(out.segments[0].text, 'Ready.');
  } finally {
    globalThis.fetch = origFetch;
  }
});
