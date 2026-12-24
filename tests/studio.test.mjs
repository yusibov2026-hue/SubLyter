import test from 'node:test';
import assert from 'node:assert/strict';
import '../app/src/main/assets/js/subtitles.js';
import studio from '../app/src/main/assets/js/studio.js';

const {
  cleanTappedWord,
  normalizeFlashcard,
  reviewFlashcard,
  getDueFlashcards,
  buildHistoryPreview,
  getHistoryDurationSec,
  getHistoryLanguages,
  filterHistoryProjects,
  createVoiceNote,
  filterVoiceNotes,
  findOriginalCueForTime
} = studio;

test('cleanTappedWord strips surrounding punctuation while preserving hyphenated words', () => {
  assert.equal(cleanTappedWord('  "rely," '), 'rely');
  assert.equal(cleanTappedWord('«привет!»'), 'привет');
  assert.equal(cleanTappedWord('well-known.'), 'well-known');
});

test('reviewFlashcard schedules spaced intervals for again, good, and easy', () => {
  const now = 1_700_000_000_000;
  const card = normalizeFlashcard({ word: 'resilient', translation: 'устойчивый' }, now);

  const afterAgain = reviewFlashcard(card, 'again', now);
  assert.equal(afterAgain.reps, 0);
  assert.equal(afterAgain.dueAt, now + 10 * 60 * 1000);

  const afterGood = reviewFlashcard(card, 'good', now);
  assert.equal(afterGood.reps, 1);
  assert.equal(afterGood.dueAt, now + 24 * 60 * 60 * 1000);

  const afterEasy = reviewFlashcard(card, 'easy', now);
  assert.equal(afterEasy.reps, 2);
  assert.ok(afterEasy.dueAt >= now + 4 * 24 * 60 * 60 * 1000);

  const due = getDueFlashcards([afterGood, afterAgain], now + 15 * 60 * 1000);
  assert.deepEqual(due.map((c) => c.id), [afterAgain.id]);
});

test('Subtitle History helpers build preview, extract duration/languages, and filter projects', () => {
  const p1 = {
    fileSig: 'sig_1',
    fileName: 'lecture_intro.mp4',
    model: 'whisper-large-v3-turbo',
    isComplete: true,
    activeLang: 'Russian',
    translations: {
      Russian: [
        { start: 0.5, end: 4.2, text: 'Привет всем!' },
        { start: 5.0, end: 12.6, text: 'Сегодня изучаем квантовую физику.' }
      ]
    },
    rawSegments: [
      { start: 0.5, end: 4.2, text: 'Hello everyone!' },
      { start: 5.0, end: 12.6, text: 'Today we study quantum physics.' }
    ]
  };
  const p2 = {
    fileSig: 'sig_2',
    fileName: 'podcast_draft.mp3',
    model: 'whisper-large-v3',
    isComplete: false,
    partialChunks: {
      '0': {
        segments: [
          { start: 0, end: 8.4, text: 'Welcome to the morning show.' }
        ]
      }
    }
  };
  const p3 = {
    fileSig: 'sig_3',
    fileName: 'interview.mkv',
    model: 'whisper-large-v3-turbo',
    isComplete: true,
    activeLang: '',
    cues: [
      { start: 1.0, end: 64.2, text: 'First question about rockets.' }
    ]
  };

  assert.equal(buildHistoryPreview(p1, 200), 'Привет всем! Сегодня изучаем квантовую физику.');
  assert.equal(buildHistoryPreview(p2, 20), 'Welcome to the morni…');
  assert.equal(getHistoryDurationSec(p1), 13);
  assert.equal(getHistoryDurationSec(p3), 64);
  assert.deepEqual(getHistoryLanguages(p1), ['Russian']);
  assert.deepEqual(getHistoryLanguages(p3), []);

  assert.equal(filterHistoryProjects([p1, p2, p3], '', 'all').length, 3);
  assert.deepEqual(filterHistoryProjects([p1, p2, p3], '', 'translated').map((p) => p.fileSig), ['sig_1']);
  assert.deepEqual(filterHistoryProjects([p1, p2, p3], '', 'incomplete').map((p) => p.fileSig), ['sig_2']);
  assert.deepEqual(filterHistoryProjects([p1, p2, p3], 'квантовую', 'all').map((p) => p.fileSig), ['sig_1']);
  assert.deepEqual(filterHistoryProjects([p1, p2, p3], 'rockets', 'all').map((p) => p.fileSig), ['sig_3']);
});

test('Voice Notes archive supports creation and search across action items and transcripts', () => {
  const v1 = createVoiceNote({
    title: 'Product Sync',
    durationSec: 42,
    summary: 'Discussed launch checklist',
    actionItems: ['Update privacy policy URL', 'Prepare Play screenshots'],
    transcript: 'Let us upload the AAB build on Friday'
  });
  const v2 = createVoiceNote({
    title: 'Grocery List',
    durationSec: 12,
    summary: 'Milk and coffee',
    transcript: 'Buy espresso beans'
  });

  assert.equal(filterVoiceNotes([v1, v2], 'privacy').length, 1);
  assert.equal(filterVoiceNotes([v1, v2], 'aab')[0].id, v1.id);
  assert.equal(filterVoiceNotes([v1, v2], '').length, 2);
});

test('findOriginalCueForTime aligns original subtitle cue to translated playback timestamp', () => {
  const orig = [
    { start: 1.0, end: 3.0, text: 'Hello everyone' },
    { start: 5.0, end: 7.5, text: 'Welcome back' }
  ];
  assert.equal(findOriginalCueForTime(orig, 2.0).text, 'Hello everyone');
  assert.equal(findOriginalCueForTime(orig, 6.1).text, 'Welcome back');
  assert.equal(findOriginalCueForTime(orig, 4.0), null);
});

test('history summary helpers work with lightweight metadata-only records', () => {
  const summaryOnly = {
    id: 'p1',
    fileName: 'lecture.mp4',
    updatedAt: 1700000000000,
    durationSec: 124,
    languages: ['en', 'ru'],
    preview: 'First line · Second line',
    searchSnippet: 'First line · Second line lecture.mp4',
    cueCount: 12
  };
  assert.equal(buildHistoryPreview(summaryOnly), 'First line · Second line');
  assert.equal(getHistoryDurationSec(summaryOnly), 124);
  assert.deepEqual(getHistoryLanguages(summaryOnly), ['en', 'ru']);
  assert.equal(filterHistoryProjects([summaryOnly], 'first line', 'translated').length, 1);
  assert.equal(filterHistoryProjects([summaryOnly], 'missing', 'all').length, 0);
});

test('storage.buildProjectSummary and findHistoryProjectByMedia resolve by sig, uri, or name+size', async () => {
  const records = new Map();
  const makeRequest = (fn) => {
    const req = { result: undefined, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        req.result = fn();
        if (req.onsuccess) req.onsuccess({ target: req });
      } catch (err) {
        if (req.onerror) req.onerror({ target: { error: err } });
      }
    });
    return req;
  };
  const fakeDb = {
    objectStoreNames: { contains: () => true },
    transaction: () => {
      const tx = { oncomplete: null, onerror: null, onabort: null };
      queueMicrotask(() => { if (tx.oncomplete) tx.oncomplete(); });
      return {
        get oncomplete() { return tx.oncomplete; },
        set oncomplete(fn) { tx.oncomplete = fn; },
        get onerror() { return tx.onerror; },
        set onerror(fn) { tx.onerror = fn; },
        get onabort() { return tx.onabort; },
        set onabort(fn) { tx.onabort = fn; },
        objectStore: () => ({
          indexNames: { contains: () => false },
          put: (val) => makeRequest(() => { records.set(val.fileSig, val); return val.fileSig; }),
          get: (key) => makeRequest(() => records.get(key) || null),
          count: () => makeRequest(() => records.size),
          delete: (key) => makeRequest(() => records.delete(key)),
          openCursor: () => {
            const req = { result: null, onsuccess: null, onerror: null };
            const vals = Array.from(records.values());
            let idx = 0;
            const emitNext = () => {
              queueMicrotask(() => {
                if (idx < vals.length) {
                  req.result = {
                    value: vals[idx++],
                    continue: emitNext
                  };
                } else {
                  req.result = null;
                }
                if (req.onsuccess) req.onsuccess({ target: req });
              });
            };
            emitNext();
            return req;
          }
        })
      };
    },
    close() {}
  };
  const fakeIndexedDb = {
    open: () => {
      const req = { result: fakeDb, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => { if (req.onsuccess) req.onsuccess({ target: req }); });
      return req;
    }
  };
  const prevWindow = globalThis.window;
  const prevIndexedDb = globalThis.indexedDB;
  const prevLocalStorage = globalThis.localStorage;
  globalThis.indexedDB = fakeIndexedDb;
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  globalThis.window = {
    indexedDB: fakeIndexedDb,
    SubLyter: globalThis.SubLyter || {}
  };
  try {
    await import('../app/src/main/assets/js/storage.js');
    const storage = globalThis.window.SubLyter.storage;

    const sample = {
      fileSig: 'Movie.mp4_12345_100',
      fileName: 'Movie.mp4',
      fileSize: 12345,
      fileUri: 'content://media/external/video/42',
      updatedAt: 1_700_000_000_000,
      isComplete: true,
      rawSegments: [{ start: 0, end: 4.5, text: 'Hello world' }],
      translations: { Russian: [{ start: 0, end: 4.5, text: 'Привет мир' }] },
      activeLang: 'Russian',
      cues: [{ start: 0, end: 4.5, text: 'Привет мир' }]
    };
    const summary = storage.buildProjectSummary(sample);
    assert.equal(summary.fileUri, 'content://media/external/video/42');
    assert.equal(summary.fileSize, 12345);
    assert.equal(summary.linesCount, 1);
    assert.equal(summary.durationSec, 5);
    assert.deepEqual(summary.languages, ['Russian']);

    await storage.saveProjectToHistory(sample);
    const bySig = await storage.findHistoryProjectByMedia('Movie.mp4_12345_100', '', '', 0);
    assert.equal(bySig.fileSig, sample.fileSig);

    const byUri = await storage.findHistoryProjectByMedia('other_sig', 'content://media/external/video/42', '', 0);
    assert.equal(byUri.fileSig, sample.fileSig);

    const byNameSize = await storage.findHistoryProjectByMedia('other_sig', '', 'movie.mp4', 12345);
    assert.equal(byNameSize.fileSig, sample.fileSig);

    const missing = await storage.findHistoryProjectByMedia('missing', 'content://none', 'other.mp4', 999);
    assert.equal(missing, null);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevIndexedDb === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = prevIndexedDb;
    if (prevLocalStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLocalStorage;
  }
});
