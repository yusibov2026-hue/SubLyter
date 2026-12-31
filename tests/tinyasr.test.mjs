import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const tinyasr = require('../app/src/main/assets/js/tinyasr.js');

const WASM_DIR = path.resolve('app/src/main/assets/vendor/tinyasr');

function makeWavBuffer({ sampleRate = 16000, channels = 1, samples = [] }) {
  const frameCount = Math.floor(samples.length / channels);
  const dataBytes = frameCount * channels * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const dv = new DataView(buf);
  const writeAscii = (off, s) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i));
  };
  writeAscii(0, 'RIFF');
  dv.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, channels, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * channels * 2, true);
  dv.setUint16(32, channels * 2, true);
  dv.setUint16(34, 16, true);
  writeAscii(36, 'data');
  dv.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    dv.setInt16(44 + i * 2, Math.round(s * 32767), true);
  }
  return buf;
}

test('PACKS catalog has 37 valid language packs', () => {
  assert.equal(tinyasr.PACKS.length, 37);
  const files = new Set();
  for (const p of tinyasr.PACKS) {
    assert.match(p.file, /^[a-z0-9-]+\.tzf$/);
    assert.ok(!files.has(p.file), `Duplicate pack file: ${p.file}`);
    files.add(p.file);
    assert.ok(typeof p.name === 'string' && p.name.length > 0);
    assert.ok(Array.isArray(p.langs) && p.langs.length > 0);
    assert.ok(typeof p.mb === 'number' && p.mb > 20 && p.mb < 50);
  }
});

test('getDefaultPackForUiLang maps languages accurately', () => {
  assert.equal(tinyasr.getDefaultPackForUiLang('ru'), 'en-ru-uk.tzf');
  assert.equal(tinyasr.getDefaultPackForUiLang('en-US'), 'en-ru-uk.tzf');
  assert.equal(tinyasr.getDefaultPackForUiLang('uk'), 'en-ru-uk.tzf');
  assert.equal(tinyasr.getDefaultPackForUiLang('es'), 'en-es-it-pt.tzf');
  assert.equal(tinyasr.getDefaultPackForUiLang('de'), 'fr-de.tzf');
  assert.equal(tinyasr.getDefaultPackForUiLang('fr'), 'fr-de.tzf');
  assert.equal(tinyasr.getDefaultPackForUiLang('zh-CN'), 'zh.tzf');
  assert.equal(tinyasr.getDefaultPackForUiLang('ja'), 'ja.tzf');
  assert.equal(tinyasr.getDefaultPackForUiLang('ar'), 'ar.tzf');
  assert.equal(tinyasr.getDefaultPackForUiLang('bn'), 'bn.tzf');
  assert.equal(tinyasr.getDefaultPackForUiLang('xx-unknown'), 'en-ru-uk.tzf');
});

test('legacy whisper IDs normalize to local-tinyasr', () => {
  assert.equal(tinyasr.isLocalModel('local-tinyasr'), true);
  assert.equal(tinyasr.isLocalModel('local-whisper-base'), true);
  assert.equal(tinyasr.isLocalModel('local-whisper-small'), true);
  assert.equal(tinyasr.isLocalWhisperModel('tinyasr'), true);
  assert.equal(tinyasr.isLocalModel('whisper-large-v3-turbo'), false);
  assert.equal(tinyasr.isLocalModel('deepgram-nova-3'), false);
  assert.equal(tinyasr.normalizeModelId('local-whisper-base'), 'local-tinyasr');
  assert.equal(tinyasr.normalizeModelId('local-whisper-small'), 'local-tinyasr');
  assert.equal(tinyasr.normalizeModelId('whisper-large-v3'), 'whisper-large-v3');
});

test('decodeWavToFloat32 decodes mono, downmixes stereo, and resamples 48kHz to 16kHz', () => {
  const monoBuf = makeWavBuffer({ sampleRate: 16000, channels: 1, samples: [0, 0.5, -0.5, 1] });
  const mono = tinyasr.decodeWavToFloat32(monoBuf);
  assert.equal(mono.length, 4);
  assert.ok(Math.abs(mono[1] - 0.5) < 0.001);
  assert.ok(Math.abs(mono[2] + 0.5) < 0.001);

  const stereoBuf = makeWavBuffer({ sampleRate: 16000, channels: 2, samples: [1, -1, 0.5, 0.5] });
  const downmixed = tinyasr.decodeWavToFloat32(stereoBuf);
  assert.equal(downmixed.length, 2);
  assert.ok(Math.abs(downmixed[0]) < 0.001);
  assert.ok(Math.abs(downmixed[1] - 0.5) < 0.001);

  const sr48 = new Array(480).fill(0.25);
  const resampled = tinyasr.decodeWavToFloat32(makeWavBuffer({ sampleRate: 48000, channels: 1, samples: sr48 }));
  assert.equal(resampled.length, 160);
  assert.ok(Math.abs(resampled[80] - 0.25) < 0.001);

  assert.throws(() => tinyasr.decodeWavToFloat32(new Uint8Array(64).buffer), /Invalid WAV/);
});

test('normalizeTinyAsrWordsToResult offsets timestamps, handles join tokens and paragraph breaks', () => {
  const res = tinyasr.normalizeTinyAsrWordsToResult([
    { text: 'Hello', start: 0.1, end: 0.4 },
    { text: ',', start: 0.4, end: 0.45, join: true },
    { text: 'world!', start: 0.5, end: 0.9 },
    { text: '\n\n', start: 0.9, end: 0.9, join: true },
    { text: 'Next', start: 1.2, end: 1.5 },
    { text: 'line.', start: 1.5, end: 1.9 }
  ], 10, 'en');

  assert.equal(res.language, 'en');
  assert.equal(res.text, 'Hello, world!\nNext line.');
  assert.equal(res.segments.length, 2);
  assert.equal(res.segments[0].text, 'Hello, world!');
  assert.ok(Math.abs(res.segments[0].start - 10.1) < 1e-6);
  assert.equal(res.segments[1].text, 'Next line.');
  assert.ok(Math.abs(res.segments[1].start - 11.2) < 1e-6);
  assert.equal(res.words.length, 5);
});

test('resolveLangFromLid restricts to downloaded packs and applies CODES mapping', () => {
  const lidLangs = ['other', 'en', 'ru', 'nn', 'kmr', 'fr'];
  const probs = [0.6, 0.05, 0.08, 0.2, 0.04, 0.03];

  const pickRu = tinyasr.resolveLangFromLid(probs, lidLangs, ['en-ru-uk.tzf']);
  assert.deepEqual(pickRu, { pack: 'en-ru-uk.tzf', lang: 'ru', prob: 0.08 });

  const pickNn = tinyasr.resolveLangFromLid(probs, lidLangs, ['en-ru-uk.tzf', 'nl-sv-no-da-is-af.tzf']);
  assert.deepEqual(pickNn, { pack: 'nl-sv-no-da-is-af.tzf', lang: 'no-Nynorsk', prob: 0.2 });

  const probsKu = [0.05, 0.05, 0.05, 0.05, 0.75, 0.05];
  const pickKu = tinyasr.resolveLangFromLid(probsKu, lidLangs, ['ku.tzf']);
  assert.deepEqual(pickKu, { pack: 'ku.tzf', lang: 'ku-Kurmanji', prob: 0.75 });
});

test('all 4 bundled TinyASR WASM files are valid binaries >800KB', () => {
  const expected = ['tinyasr-mt-relaxed.wasm', 'tinyasr-mt.wasm', 'tinyasr-relaxed.wasm', 'tinyasr.wasm'];
  for (const name of expected) {
    const full = path.join(WASM_DIR, name);
    const buf = fs.readFileSync(full);
    assert.ok(buf.byteLength > 800_000, `${name} too small: ${buf.byteLength}`);
    assert.equal(buf[0], 0x00);
    assert.equal(buf[1], 0x61);
    assert.equal(buf[2], 0x73);
    assert.equal(buf[3], 0x6d);
  }
});

test('tinyasr.wasm instantiates in Node and exports required TinyASR + TinyLID symbols', async () => {
  const wasmBytes = fs.readFileSync(path.join(WASM_DIR, 'tinyasr.wasm'));
  const { instance } = await WebAssembly.instantiate(wasmBytes, {
    env: { now: () => Date.now() / 1000 }
  });
  const ex = instance.exports;
  assert.ok(typeof ex.tinyasr_version === 'function');
  const ver = ex.tinyasr_version();
  assert.ok(ver > 0, `Unexpected tinyasr_version: ${ver}`);

  const requiredExports = [
    'tinyasr_alloc', 'tinyasr_dealloc',
    'tinyasr_load', 'tinyasr_free', 'tinyasr_set_para',
    'tinyasr_file_new', 'tinyasr_file_push', 'tinyasr_file_next',
    'tinyasr_file_finish', 'tinyasr_file_free', 'tinyasr_file_lang',
    'tinyasr_file_position',
    'tinylid_alloc', 'tinylid_dealloc', 'tinylid_load', 'tinylid_free',
    'tinylid_predict', 'tinylid_num_languages', 'tinylid_language'
  ];
  for (const sym of requiredExports) {
    assert.equal(typeof ex[sym], 'function', `Missing WASM export: ${sym}`);
  }
});
