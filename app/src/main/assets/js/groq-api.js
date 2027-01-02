(function (root, factory) {
  const api = factory(
    root.SubLyter && root.SubLyter.subtitles,
    root.SubLyter && root.SubLyter.diagnostics
  );
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.SubLyter = root.SubLyter || {};
  root.SubLyter.groq = api;
})(typeof globalThis !== 'undefined' ? globalThis : window, function (subtitlesMod, diagMod) {
  'use strict';

  const diag = diagMod || { logWarn() {}, logError() {} };

  class KeyPool {
    constructor(getKeysFn) {
      this.getKeysFn = typeof getKeysFn === 'function' ? getKeysFn : () => [];
      this.counter = 0;
      this.cooldowns = new Map();
      this.invalidKeys = new Set();
    }

    getKeys() {
      const list = this.getKeysFn() || [];
      return Array.isArray(list) ? list : [];
    }

    markRateLimited(key, cooldownSec = 8, now = Date.now()) {
      if (!key) return;
      const ms = Math.max(1000, (Number(cooldownSec) || 8) * 1000);
      const prev = this.cooldowns.get(key) || 0;
      this.cooldowns.set(key, Math.max(prev, now + ms));
    }

    markInvalid(key) {
      if (!key) return;
      this.invalidKeys.add(key);
    }

    reset() {
      this.cooldowns.clear();
      this.invalidKeys.clear();
    }

    hasValidKeys() {
      return this.getKeys().some((k) => !this.invalidKeys.has(k));
    }

    pickKey(now = Date.now()) {
      const keys = this.getKeys();
      if (!keys.length) return { key: '', waitMs: 0, allLimited: false, allInvalid: false };
      const validKeys = keys.filter((k) => !this.invalidKeys.has(k));
      if (!validKeys.length) return { key: '', waitMs: 0, allLimited: false, allInvalid: true };

      for (let step = 0; step < validKeys.length; step++) {
        const idx = (this.counter + step) % validKeys.length;
        const candidate = validKeys[idx];
        const until = this.cooldowns.get(candidate) || 0;
        if (now >= until) {
          this.counter = (idx + 1) % 1000000;
          return { key: candidate, waitMs: 0, allLimited: false, allInvalid: false };
        }
      }

      // Все валидные ключи на кулдауне — выбираем ближайший к освобождению
      let bestKey = validKeys[0];
      let earliest = this.cooldowns.get(bestKey) || now;
      for (let i = 1; i < validKeys.length; i++) {
        const k = validKeys[i];
        const u = this.cooldowns.get(k) || now;
        if (u < earliest) {
          earliest = u;
          bestKey = k;
        }
      }
      return {
        key: bestKey,
        waitMs: Math.max(0, earliest - now),
        allLimited: true,
        allInvalid: false
      };
    }
  }

  function abortableDelay(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        reject(new Error('Cancelled by user.'));
        return;
      }
      let timer = null;
      const onAbort = () => {
        if (timer) clearTimeout(timer);
        reject(new Error('Cancelled by user.'));
      };
      timer = setTimeout(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  async function fetchWithTimeout(url, opts, timeoutMs, externalSignal) {
    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const timer = timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

    try {
      const merged = Object.assign({}, opts, { signal: controller.signal });
      return await fetch(url, merged);
    } catch (e) {
      if (timedOut) {
        throw new Error(`Request timeout after ${Math.round(timeoutMs / 1000)}s`);
      }
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }

  async function runWithConcurrency(items, concurrency, workerFn) {
    if (!items || !items.length) return [];
    const results = new Array(items.length);
    let nextIdx = 0;
    const workerCount = Math.max(1, Math.min(concurrency, items.length));
    const workers = Array.from({ length: workerCount }, async (_, workerSlot) => {
      let isFirstForWorker = true;
      while (nextIdx < items.length) {
        const cur = nextIdx++;
        const firstFlag = isFirstForWorker;
        isFirstForWorker = false;
        results[cur] = await workerFn(items[cur], cur, workerSlot, firstFlag);
      }
    });
    await Promise.all(workers);
    return results;
  }

  async function normalizeWavBlob(blob) {
    try {
      if (!blob || blob.size < 44) return blob;
      if (blob.type && !/wav|wave|octet-stream/i.test(blob.type)) return blob;
      const buf = await blob.arrayBuffer();
      const dv = new DataView(buf);
      if (dv.byteLength < 44 || dv.getUint32(0, false) !== 0x52494646) return blob;
      let fmt = null;
      let dataOff = -1;
      let dataLen = 0;
      let offset = 12;
      while (offset + 8 <= dv.byteLength) {
        const id = dv.getUint32(offset, false);
        const size = dv.getUint32(offset + 4, true);
        const body = offset + 8;
        if (id === 0x666d7420) {
          fmt = {
            channels: dv.getUint16(body + 2, true),
            sampleRate: dv.getUint32(body + 4, true),
            bits: dv.getUint16(body + 14, true)
          };
        } else if (id === 0x64617461) {
          dataOff = body;
          dataLen = Math.min(size, dv.byteLength - body);
          break;
        }
        offset = body + size + (size % 2);
      }
      if (!fmt || fmt.bits !== 16 || dataOff < 0) return blob;
      const sampleCount = Math.floor(dataLen / 2);
      if (sampleCount < 160) return blob;
      let peak = 0;
      const aligned = (dataOff % 2) === 0;
      const pcm16 = aligned ? new Int16Array(buf, dataOff, sampleCount) : null;
      if (pcm16) {
        for (let i = 0; i < sampleCount; i += 8) {
          const v = pcm16[i] < 0 ? -pcm16[i] : pcm16[i];
          if (v > peak) {
            peak = v;
            if (peak >= 3500) break;
          }
        }
      } else {
        for (let i = 0; i < sampleCount; i += 8) {
          const v = Math.abs(dv.getInt16(dataOff + i * 2, true));
          if (v > peak) {
            peak = v;
            if (peak >= 3500) break;
          }
        }
      }
      if (peak < 8 || peak >= 3500) return blob;
      const target = 0.9 * 32767;
      let gain = target / peak;
      if (gain <= 1.05) return blob;
      gain = Math.min(gain, 8);
      if (pcm16) {
        for (let i = 0; i < sampleCount; i++) {
          const v = (pcm16[i] * gain) | 0;
          pcm16[i] = v > 32767 ? 32767 : (v < -32768 ? -32768 : v);
        }
      } else {
        for (let i = 0; i < sampleCount; i++) {
          let v = Math.round(dv.getInt16(dataOff + i * 2, true) * gain);
          if (v > 32767) v = 32767;
          else if (v < -32768) v = -32768;
          dv.setInt16(dataOff + i * 2, v, true);
        }
      }
      return new Blob([buf], { type: 'audio/wav' });
    } catch (e) {
      diag.logWarn('wav.normalize', e);
      return blob;
    }
  }

  function jitterMs(baseMs) {
    const factor = 0.8 + Math.random() * 0.4;
    return Math.round(baseMs * factor);
  }

  const MAX_AUTO_RATE_LIMIT_WAIT_SEC = 65;

  async function fetchGroqWithRotation(url, makeOptionsFn, signal, retries = 5, ctx = {}) {
    let lastErr = null;
    const keyPool = ctx.keyPool || new KeyPool(ctx.getKeys || (() => []));
    const onStatus = typeof ctx.onStatus === 'function' ? ctx.onStatus : () => {};
    const tr = (key, vars, fallback) => (typeof ctx.t === 'function' ? ctx.t(key, vars) : fallback);
    const timeoutMs = Number(ctx.timeoutMs) || 90000;
    const maxWaitSec = Number(ctx.maxWaitSec) > 0 ? Number(ctx.maxWaitSec) : MAX_AUTO_RATE_LIMIT_WAIT_SEC;
    const totalKeys = Math.max(1, keyPool.getKeys().length);
    let rotatedCount = 0;
    let invalidSwitches = 0;

    const makeFatalRateLimitError = (waitSec) => {
      const mins = Math.max(1, Math.ceil(waitSec / 60));
      const err = new Error(tr(
        'status.rateLimitTooLong',
        { min: mins },
        `⏳ Groq hourly audio limit reached (~${mins} min wait). Add a second Groq API key in Settings or try again later.`
      ));
      err.fatalRateLimit = true;
      return err;
    };

    for (let i = 0; i <= retries; i++) {
      if (signal && signal.aborted) throw new Error('Cancelled by user.');
      let picked = keyPool.pickKey();
      if (picked.allInvalid || !picked.key) {
        throw new Error('All configured Groq API keys are invalid or rejected (401).');
      }
      try {
        if (picked.allLimited && picked.waitMs > 0) {
          const waitSec = Math.max(1, Math.ceil(picked.waitMs / 1000));
          if (waitSec > maxWaitSec) {
            throw makeFatalRateLimitError(waitSec);
          }
          onStatus(tr('status.rateLimitAll', { sec: waitSec }, `⏳ Rate limit on all keys. Waiting ${waitSec}s...`));
          await abortableDelay(picked.waitMs, signal);
          picked = keyPool.pickKey();
          if (picked.allInvalid || !picked.key) {
            throw new Error('All configured Groq API keys are invalid or rejected (401).');
          }
        }
        const currentKey = picked.key;
        const opts = makeOptionsFn(currentKey);
        const res = await fetchWithTimeout(url, opts, timeoutMs, signal);

        if (res.status === 401) {
          keyPool.markInvalid(currentKey);
          diag.logWarn('groq.auth', 'Key rejected with HTTP 401');
          if (keyPool.hasValidKeys() && invalidSwitches < totalKeys) {
            invalidSwitches++;
            i--;
            onStatus(tr('status.keyRejectedSwitch', null, '🔑 Key rejected (401). Switching to another key...'));
            continue;
          }
          return res;
        }

        if (res.status === 429) {
          if (ctx.fastFailOn429) {
            return res;
          }
          const ra = parseInt(res.headers.get('retry-after') || '0', 10);
          const cooldownSec = ra > 0 ? ra : Math.ceil(1200 * Math.pow(2, i) / 1000);
          keyPool.markRateLimited(currentKey, cooldownSec);

          if (rotatedCount < totalKeys - 1) {
            rotatedCount++;
            i--;
            onStatus(tr('status.keyRateLimitedSwitch', null, '🔄 Key rate-limited. Trying another key...'));
            continue;
          }
          const nextPick = keyPool.pickKey();
          const waitSec = nextPick.allLimited && nextPick.waitMs > 0
            ? Math.max(1, Math.ceil(nextPick.waitMs / 1000))
            : Math.max(1, cooldownSec);
          if (waitSec > maxWaitSec) {
            throw makeFatalRateLimitError(waitSec);
          }
          if (i < retries) {
            rotatedCount = 0;
            onStatus(tr('status.rateLimitWait', { sec: waitSec, attempt: i + 1, max: retries }, `⏳ Rate limit. Waiting ${waitSec}s... (Attempt ${i + 1}/${retries})`));
            await abortableDelay(jitterMs(waitSec * 1000), signal);
            continue;
          }
        }

        if ((res.status === 502 || res.status === 503) && i < retries) {
          rotatedCount = 0;
          const waitSec = Math.max(1, Math.ceil(1200 * Math.pow(2, i) / 1000));
          onStatus(tr('status.serverBusyRetry', { code: res.status, sec: waitSec }, `⏳ Server busy (${res.status}). Retrying in ${waitSec}s...`));
          await abortableDelay(jitterMs(waitSec * 1000), signal);
          continue;
        }
        return res;
      } catch (e) {
        if ((signal && signal.aborted) || (e && e.name === 'AbortError')) {
          throw new Error('Cancelled by user.');
        }
        if (e && e.fatalRateLimit) throw e;
        diag.logWarn('groq.fetch', e);
        lastErr = e;
        if (i < retries) {
          onStatus(tr('status.networkRetry', null, '🌐 Network error. Retrying...'));
          await abortableDelay(jitterMs(2000), signal);
        }
      }
    }
    if (lastErr) throw lastErr;
    throw new Error('Network unavailable');
  }

  function parsePcm16WavHeader(buf) {
    if (!buf || buf.byteLength < 44) return null;
    const view = new DataView(buf);
    // "RIFF" + "WAVE"
    if (view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57415645) return null;
    const audioFormat = view.getUint16(20, true);
    const numChannels = view.getUint16(22, true);
    const sampleRate = view.getUint32(24, true);
    const bitsPerSample = view.getUint16(34, true);
    if (audioFormat !== 1 || bitsPerSample !== 16 || numChannels < 1 || sampleRate < 8000) return null;
    // Locate "data" chunk (usually at offset 36, but scan safely)
    let offset = 12;
    while (offset + 8 <= buf.byteLength) {
      const id = view.getUint32(offset, false);
      const size = view.getUint32(offset + 4, true);
      if (id === 0x64617461) { // "data"
        const dataStart = offset + 8;
        const dataBytes = Math.min(size, buf.byteLength - dataStart);
        const bytesPerFrame = numChannels * 2;
        const totalFrames = Math.floor(dataBytes / bytesPerFrame);
        return {
          sampleRate,
          numChannels,
          bytesPerFrame,
          dataStart,
          dataBytes,
          durationSec: totalFrames / sampleRate
        };
      }
      offset += 8 + size + (size % 2);
    }
    return null;
  }

  function measureWavSegmentRms(buf, info, startSec, endSec) {
    if (!buf || !info) return 0;
    const sFrame = Math.max(0, Math.floor(startSec * info.sampleRate));
    const eFrame = Math.min(Math.floor(info.dataBytes / info.bytesPerFrame), Math.floor(endSec * info.sampleRate));
    const count = eFrame - sFrame;
    if (count < 160) return 0;
    const view = new DataView(buf);
    // Stride every 4 frames for <0.5ms speed
    const step = 4;
    let sumSq = 0;
    let n = 0;
    for (let f = sFrame; f < eFrame; f += step) {
      const bytePos = info.dataStart + f * info.bytesPerFrame;
      if (bytePos + 1 >= buf.byteLength) break;
      const s = view.getInt16(bytePos, true) / 32768;
      sumSq += s * s;
      n++;
    }
    return n > 0 ? Math.sqrt(sumSq / n) : 0;
  }

  function slicePcm16WavBlob(buf, info, startSec, endSec) {
    if (!buf || !info) return null;
    const maxFrames = Math.floor(info.dataBytes / info.bytesPerFrame);
    const sFrame = Math.max(0, Math.floor(startSec * info.sampleRate));
    const eFrame = Math.min(maxFrames, Math.ceil(endSec * info.sampleRate));
    const frameCount = eFrame - sFrame;
    if (frameCount < info.sampleRate * 0.5) return null;
    const pcmLen = frameCount * info.bytesPerFrame;
    const out = new ArrayBuffer(44 + pcmLen);
    const dv = new DataView(out);
    const writeStr = (off, str) => { for (let i = 0; i < str.length; i++) dv.setUint8(off + i, str.charCodeAt(i)); };
    writeStr(0, 'RIFF');
    dv.setUint32(4, 36 + pcmLen, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);
    dv.setUint16(22, info.numChannels, true);
    dv.setUint32(24, info.sampleRate, true);
    dv.setUint32(28, info.sampleRate * info.bytesPerFrame, true);
    dv.setUint16(32, info.bytesPerFrame, true);
    dv.setUint16(34, 16, true);
    writeStr(36, 'data');
    dv.setUint32(40, pcmLen, true);
    new Uint8Array(out, 44).set(new Uint8Array(buf, info.dataStart + sFrame * info.bytesPerFrame, pcmLen));
    return new Blob([out], { type: 'audio/wav' });
  }

  async function sendToGroq(blob, filename, model, promptHint, signal, ctx = {}) {
    const peak = typeof ctx.chunkPeak === 'number' ? ctx.chunkPeak : null;
    const peakAlreadyGood = peak !== null && (peak >= 3500 || (peak > 0 && peak < 8));
    if (!ctx.skipNormalize && !peakAlreadyGood) {
      blob = await normalizeWavBlob(blob);
    }
    const reqTemp = ctx.temperature !== undefined ? String(ctx.temperature) : '0';
    const invokeWhisper = (whisperModel, callCtx, retries = 5) => fetchGroqWithRotation(
      'https://api.groq.com/openai/v1/audio/transcriptions',
      (key) => {
        const fd = new FormData();
        fd.append('file', blob, filename);
        fd.append('model', whisperModel);
        fd.append('temperature', reqTemp);
        fd.append('response_format', 'verbose_json');
        fd.append('timestamp_granularities[]', 'word');
        fd.append('timestamp_granularities[]', 'segment');
        if (promptHint) fd.append('prompt', promptHint.slice(-220));
        return {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + key },
          body: fd
        };
      },
      signal,
      retries,
      Object.assign({ timeoutMs: 90000 }, callCtx)
    );

    const canFallbackWhisper = model === 'whisper-large-v3-turbo' && !ctx.disableWhisperFallback;
    let res = null;
    let primaryErr = null;
    try {
      res = await invokeWhisper(
        model,
        canFallbackWhisper ? Object.assign({}, ctx, { maxWaitSec: 12 }) : ctx,
        canFallbackWhisper ? 2 : 5
      );
    } catch (err) {
      if (err && (err.message === 'Cancelled by user.' || err.name === 'AbortError')) throw err;
      primaryErr = err;
    }

    if (canFallbackWhisper && ((res && res.status === 429) || (primaryErr && primaryErr.fatalRateLimit))) {
      diag.logWarn('groq.whisperFallback', 'whisper-large-v3-turbo rate-limited, switching to whisper-large-v3');
      if (typeof ctx.onStatus === 'function') {
        ctx.onStatus('🔄 Switching to Whisper v3...');
      }
      const v3Pool = ctx.keyPool ? getIsolatedLlmKeyPool(ctx, 'whisper-large-v3') : null;
      const v3Ctx = v3Pool ? Object.assign({}, ctx, { keyPool: v3Pool }) : ctx;
      res = await invokeWhisper('whisper-large-v3', v3Ctx, 3);
      primaryErr = null;
    }

    if (primaryErr) throw primaryErr;

    if (!res.ok) {
      if (res.status === 401) throw new Error('Invalid Groq API key.');
      if (res.status === 413) throw new Error('File too large to upload.');
      if (res.status === 429) throw new Error('Free tier rate limit reached. Wait a minute or check a second Groq key.');
      throw new Error(`Groq server error (Code ${res.status}). Try again later.`);
    }

    const data = await res.json();
    const filterEnabled = ctx.hallucinationFilter !== false;
    const filterFn = subtitlesMod ? subtitlesMod.isWhisperHallucination : () => false;
    const rawSegs = Array.isArray(data.segments) ? data.segments : [];
    const rawWords = Array.isArray(data.words) ? data.words : [];

    let validSegments = [];
    const rejectedSegments = [];
    rawSegs.forEach((s) => {
      if (filterFn(s, filterEnabled)) {
        rejectedSegments.push(s);
      } else {
        validSegments.push(s);
      }
    });

    const inSegRange = (mid, seg) => {
      const s = Number(seg && seg.start);
      const e = Number(seg && seg.end);
      return Number.isFinite(s) && Number.isFinite(e) && mid >= s - 0.02 && mid <= e + 0.02;
    };

    let filteredWords = rejectedSegments.length
      ? rawWords.filter((w) => {
          const ws = Number(w && w.start);
          const we = Number(w && w.end);
          if (!Number.isFinite(ws) || !Number.isFinite(we)) return false;
          const mid = (ws + we) * 0.5;
          if (validSegments.some((vs) => inSegRange(mid, vs))) return true;
          return !rejectedSegments.some((rs) => inSegRange(mid, rs));
        })
      : rawWords.slice();

    const groupWordsIntoSegments = (wordsList) => {
      const grouped = [];
      let cur = [];
      const flushWordGroup = () => {
        if (!cur.length) return;
        const start = Number(cur[0].start) || 0;
        const end = Math.max(Number(cur[cur.length - 1].end) || start + 0.1, start + 0.05);
        const text = cur.map((w) => String(w.word || '').trim()).filter(Boolean).join(' ').trim();
        if (text) grouped.push({ start, end, text });
        cur = [];
      };
      for (let i = 0; i < wordsList.length; i++) {
        const w = wordsList[i];
        const wText = String((w && w.word) || '').trim();
        const ws = Number(w && w.start);
        const we = Number(w && w.end);
        if (!wText || !Number.isFinite(ws) || !Number.isFinite(we)) continue;
        cur.push({ word: wText, start: ws, end: Math.max(we, ws + 0.04) });
        if (i === wordsList.length - 1) {
          flushWordGroup();
          break;
        }
        const next = wordsList[i + 1];
        const nextStart = Number(next && next.start);
        const pause = Number.isFinite(nextStart) ? (nextStart - we) : 0;
        const strongPunct = /[.!?…]$/.test(wText) && cur.length >= 5;
        if (pause >= 0.8 || strongPunct || cur.length >= 14) {
          flushWordGroup();
        }
      }
      return grouped.filter((s) => !filterFn(s, filterEnabled));
    };

    if (!rawSegs.length) {
      if (filteredWords.length > 0) {
        validSegments = groupWordsIntoSegments(filteredWords);
      } else {
        const fallbackText = String(data.text || '').trim();
        if (fallbackText && !filterFn({ text: fallbackText }, filterEnabled)) {
          validSegments = [{
            start: 0,
            end: Math.max(0.5, Number(data.duration) || 5),
            text: fallbackText
          }];
        }
      }
    } else if (filteredWords.length > 0) {
      const inSegMargin = (mid, seg, margin) => {
        const s = Number(seg && seg.start);
        const e = Number(seg && seg.end);
        return Number.isFinite(s) && Number.isFinite(e) && mid >= s - margin && mid <= e + margin;
      };
      const uncoveredWords = filteredWords.filter((w) => {
        const ws = Number(w && w.start);
        const we = Number(w && w.end);
        if (!String((w && w.word) || '').trim() || !Number.isFinite(ws) || !Number.isFinite(we)) return false;
        const mid = (ws + we) * 0.5;
        return !validSegments.some((vs) => inSegMargin(mid, vs, 0.15)) &&
          !rejectedSegments.some((rs) => inSegMargin(mid, rs, 0.15));
      });
      if (uncoveredWords.length > 0) {
        const recovered = groupWordsIntoSegments(uncoveredWords);
        if (recovered.length > 0) {
          validSegments = validSegments.concat(recovered);
          validSegments.sort((a, b) => (Number(a.start) || 0) - (Number(b.start) || 0));
        }
      }
    }

    const result = { segments: validSegments, words: filteredWords };
    if (typeof data.language === 'string' && data.language.trim()) {
      result.language = data.language.trim();
    }
    return result;
  }

  function buildTranslationSystemPrompt(itemCount, targetLang, prevContext, mediaTitle) {
    const cleanTitle = String(mediaTitle || '').replace(/\.[^/.]+$/, '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const titleHint = cleanTitle ? `\nVideo title/topic (for context only): "${cleanTitle}"` : '';
    const contextHint = Array.isArray(prevContext) && prevContext.length
      ? `\nPrevious lines for context only (DO NOT include in output): ${JSON.stringify(prevContext.slice(-5))}`
      : '';
    return `You are a skilled subtitle translator for both casual viewing and language learning. Translate the "text" field of each item into clear, natural, spoken ${targetLang}.
Rules:
- Read all items together to understand the scene/context (gaming, driving, dialogue, etc.) before translating each line.
- Balance naturalness and faithfulness: avoid stiff word-for-word calques and adapt idioms/phrasal verbs naturally (e.g. established idioms and everyday conversational register instead of overly formal/clinical words), WITH proper grammar, prepositions, euphony, and tense.
- Stay faithful to the original meaning and structure: DO NOT invent extra actions, words, or details that are not in the source line, and preserve the speaker's tense and intent so dual-subtitle learners can clearly match each phrase to the original.
- Even 1-2 word or incomplete fragments (like "Oh, they're", "Yeah", "No.") MUST be translated strictly inside their own id (e.g. "О, они..."), NEVER skipped or merged with the next id.
- Keep lines concise and natural to read.
- Input has exactly ${itemCount} items (id 0 to ${itemCount - 1}). Return ONLY valid JSON: {"items":[{"id":0,"text":"..."}]} with EXACTLY ${itemCount} items in strict 1-to-1 correspondence. NEVER merge, split, skip, reorder, or shift any id.${titleHint}${contextHint}`;
  }

  async function requestTranslationBatch(payload, prevContext, targetLang, modelName, signal, ctx = {}) {
    const systemPrompt = buildTranslationSystemPrompt(payload.length, targetLang, prevContext, ctx.mediaTitle);
    const isGptOss = String(modelName).startsWith('openai/gpt-oss');
    const isQwen = String(modelName).startsWith('qwen/');
    const tokenBudget = isQwen
      ? Math.min(950, Math.max(480, payload.length * 45))
      : Math.min(isGptOss ? 6144 : 4096, Math.max(1024, payload.length * (isGptOss ? 110 : 65)));

    return fetchGroqWithRotation(
      'https://api.groq.com/openai/v1/chat/completions',
      (key) => ({
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + key,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: modelName,
          ...(isGptOss
            ? { reasoning_effort: 'low', max_completion_tokens: tokenBudget }
            : { max_tokens: tokenBudget }),
          temperature: 0.2,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: JSON.stringify({ items: payload }) }
          ]
        })
      }),
      signal,
      1,
      Object.assign({ timeoutMs: 30000, maxWaitSec: 8 }, ctx)
    );
  }

  async function requestGeminiTranslationBatch(payload, prevContext, targetLang, signal, ctx = {}) {
    const model = ctx.geminiModelOverride || ctx.geminiModel || 'gemini-2.5-flash';
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const systemPrompt = buildTranslationSystemPrompt(payload.length, targetLang, prevContext, ctx.mediaTitle);
    const genCfg = { responseMimeType: 'application/json', temperature: 0.2 };
    if (model === 'gemini-helium') {
      genCfg.thinkingConfig = { thinkingLevel: 'MINIMAL', includeThoughts: false };
    } else if (String(model).startsWith('gemini-4')) {
      genCfg.thinkingConfig = { thinkingLevel: 'LOW', includeThoughts: false };
    }
    return fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': ctx.geminiKey
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: JSON.stringify({ items: payload }) }] }],
        generationConfig: genCfg
      })
    }, 60000, signal);
  }

  const NON_LATIN_TARGET_LANGS = new Set([
    'russian', 'ukrainian', 'belarusian', 'bulgarian', 'serbian', 'kazakh', 'kyrgyz', 'tajik',
    'arabic', 'persian', 'hebrew', 'greek', 'armenian', 'georgian', 'hindi', 'bengali',
    'tamil', 'thai', 'chinese (simplified)', 'chinese (traditional)', 'japanese', 'korean', 'urdu'
  ]);

  function isLikelyUntranslatedEcho(sourceText, translatedText, targetLang) {
    const src = String(sourceText || '').trim();
    const tr = String(translatedText || '').trim();
    if (!src || !tr) return false;
    const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
    const ns = norm(src);
    const nt = norm(tr);
    if (!ns || ns !== nt) return false;
    const langLower = String(targetLang || '').trim().toLowerCase();
    if (NON_LATIN_TARGET_LANGS.has(langLower)) {
      const latinLetters = (src.match(/[A-Za-z]/g) || []).length;
      if (latinLetters >= 3) return true;
      return false;
    }
    const alphaWords = src.match(/\p{L}{2,}/gu) || [];
    return alphaWords.length >= 3;
  }

  function normalizeParsedTranslationObj(raw, expectedCount) {
    let arr = null;
    if (Array.isArray(raw)) {
      arr = raw;
    } else if (raw && typeof raw === 'object') {
      const listKeys = ['items', 'translations', 'subtitles', 'lines', 'results', 'data'];
      for (let i = 0; i < listKeys.length; i++) {
        if (Array.isArray(raw[listKeys[i]])) {
          arr = raw[listKeys[i]];
          break;
        }
      }
      if (!arr) {
        // Fallback: object keyed by numeric IDs {"0": "...", "1": "..."}
        const entries = Object.entries(raw);
        const mapped = [];
        for (let i = 0; i < entries.length; i++) {
          const [k, v] = entries[i];
          if (/^\d+$/.test(k) && typeof v === 'string' && v.trim()) {
            mapped.push({ id: Number(k), text: v.trim() });
          }
        }
        if (mapped.length > 0) arr = mapped;
      }
    }
    if (!Array.isArray(arr) || !arr.length) return null;

    const items = [];
    for (let i = 0; i < arr.length; i++) {
      const entry = arr[i];
      if (typeof entry === 'string') {
        if (entry.trim()) items.push({ id: i, text: entry.trim() });
      } else if (entry && typeof entry === 'object') {
        const idVal = entry.id !== undefined ? Number(entry.id) : (entry.index !== undefined ? Number(entry.index) : i);
        const txtVal = typeof entry.text === 'string'
          ? entry.text
          : (typeof entry.translation === 'string' ? entry.translation : (typeof entry.line === 'string' ? entry.line : ''));
        if (Number.isInteger(idVal) && txtVal.trim()) {
          items.push({ id: idVal, text: txtVal.trim() });
        }
      }
    }
    if (!items.length) return null;

    // Auto-fix 1-based indexing (e.g. LLM returned ids 1..N with no 0)
    if (expectedCount > 0) {
      const hasZero = items.some((it) => it.id === 0);
      const allOneBased = !hasZero && items.every((it) => it.id >= 1 && it.id <= expectedCount);
      if (allOneBased) {
        for (let i = 0; i < items.length; i++) items[i].id -= 1;
      }
    }
    return { items };
  }

  function parseTranslationResponse(rawText, expectedCount) {
    const cleaned = String(rawText || '')
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
    if (!cleaned) return null;

    const tryParse = (s) => {
      try {
        return JSON.parse(s);
      } catch (_) {
        return null;
      }
    };

    let obj = tryParse(cleaned);
    if (!obj) {
      const firstBrace = cleaned.indexOf('{');
      const lastBrace = cleaned.lastIndexOf('}');
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        obj = tryParse(cleaned.slice(firstBrace, lastBrace + 1));
      }
    }
    if (!obj) {
      const firstBracket = cleaned.indexOf('[');
      const lastBracket = cleaned.lastIndexOf(']');
      if (firstBracket >= 0 && lastBracket > firstBracket) {
        obj = tryParse(cleaned.slice(firstBracket, lastBracket + 1));
      }
    }
    if (obj) {
      const normalized = normalizeParsedTranslationObj(obj, expectedCount);
      if (normalized) return normalized;
    }

    // Salvage complete {"id": N, "text": "..."} pairs from truncated or slightly malformed JSON
    const salvaged = [];
    const seenIds = new Set();
    const pairRe1 = /"id"\s*:\s*"?(\d+)"?\s*,\s*"text"\s*:\s*"((?:\\.|[^"\\])*)"/g;
    const pairRe2 = /"text"\s*:\s*"((?:\\.|[^"\\])*)"\s*,\s*"id"\s*:\s*"?(\d+)"?/g;
    let m;
    while ((m = pairRe1.exec(cleaned)) !== null) {
      const idNum = Number(m[1]);
      if (seenIds.has(idNum)) continue;
      let textVal = m[2];
      try { textVal = JSON.parse('"' + m[2] + '"'); } catch (_) {}
      if (String(textVal || '').trim()) {
        seenIds.add(idNum);
        salvaged.push({ id: idNum, text: String(textVal).trim() });
      }
    }
    if (!salvaged.length) {
      while ((m = pairRe2.exec(cleaned)) !== null) {
        const idNum = Number(m[2]);
        if (seenIds.has(idNum)) continue;
        let textVal = m[1];
        try { textVal = JSON.parse('"' + m[1] + '"'); } catch (_) {}
        if (String(textVal || '').trim()) {
          seenIds.add(idNum);
          salvaged.push({ id: idNum, text: String(textVal).trim() });
        }
      }
    }
    return salvaged.length ? normalizeParsedTranslationObj({ items: salvaged }, expectedCount) : null;
  }

  const llmModelCooldowns = new Map();
  const deadLlmModels = new Set();

  function buildTranslationModelChain(primaryModel) {
    const groqPrimary = (primaryModel && !String(primaryModel).startsWith('gemini:') && primaryModel !== 'local-mlkit')
      ? primaryModel
      : 'qwen/qwen3.8-27b';
    const base = Array.from(new Set([
      groqPrimary,
      'qwen/qwen3.8-27b',
      'openai/gpt-oss-120b',
      'openai/gpt-oss-20b',
      'llama-3.3-70b-versatile',
      'llama-3.1-8b-instant'
    ].filter((m) => Boolean(m) && !deadLlmModels.has(m))));
    const now = Date.now();
    const ready = [];
    const cooling = [];
    for (const m of base) {
      const until = llmModelCooldowns.get(m) || 0;
      if (until <= now) {
        ready.push(m);
      } else {
        cooling.push({ m, until });
      }
    }
    cooling.sort((a, b) => a.until - b.until);
    return ready.concat(cooling.map((x) => x.m));
  }

  async function requestGeminiTranslationParsed(payload, prevContext, targetLang, signal, ctx = {}) {
    if (!ctx.geminiKey) return null;
    const geminiModels = Array.from(new Set([
      ctx.geminiModel || 'gemini-helium',
      'gemini-helium',
      'gemini-2.5-flash',
      'gemini-3.8-flash',
      'gemini-4-hydrogen'
    ].filter(Boolean)));
    for (let mi = 0; mi < geminiModels.length; mi++) {
      const gModel = geminiModels[mi];
      for (let attempt = 0; attempt < 2; attempt++) {
        if (signal && signal.aborted) throw new Error('Cancelled by user.');
        try {
          const gRes = await requestGeminiTranslationBatch(
            payload,
            prevContext,
            targetLang,
            signal,
            Object.assign({}, ctx, { geminiModelOverride: gModel })
          );
          if (gRes && gRes.ok) {
            const gData = await gRes.json();
            const rawTxt = String((gData.candidates && gData.candidates[0] && gData.candidates[0].content && gData.candidates[0].content.parts || []).map((p) => p.text || '').join('')).trim();
            const parsed = parseTranslationResponse(rawTxt, payload.length);
            if (parsed && parsed.items && parsed.items.length) return parsed;
            break;
          }
          if (gRes && (gRes.status === 429 || gRes.status === 500 || gRes.status === 502 || gRes.status === 503) && attempt === 0) {
            await abortableDelay(600, signal);
            continue;
          }
          break;
        } catch (err) {
          if (err && (err.message === 'Cancelled by user.' || err.name === 'AbortError')) throw new Error('Cancelled by user.');
          diag.logWarn('gemini.translateRetry', err);
          if (attempt === 0) await abortableDelay(500, signal);
        }
      }
    }
    return null;
  }

  const isolatedLlmKeyPools = new WeakMap();

  function getIsolatedLlmKeyPool(ctx, modelName) {
    const srcPool = ctx && ctx.keyPool;
    if (!srcPool || typeof srcPool.getKeys !== 'function') return srcPool;
    let byModel = isolatedLlmKeyPools.get(srcPool);
    if (!byModel) {
      byModel = new Map();
      isolatedLlmKeyPools.set(srcPool, byModel);
    }
    const modelKey = String(modelName || '_default');
    let isolated = byModel.get(modelKey);
    if (!isolated) {
      isolated = new KeyPool(() => srcPool.getKeys());
      byModel.set(modelKey, isolated);
    }
    return isolated;
  }

  async function requestTranslationParsedWithFallback(payload, prevContext, targetLang, primaryModel, signal, ctx = {}) {
    const hasGroqKeys = Boolean(ctx.keyPool && typeof ctx.keyPool.getKeys === 'function' && ctx.keyPool.getKeys().length) ||
      Boolean(typeof ctx.getKeys === 'function' && (ctx.getKeys() || []).length);
    const isGeminiPrimary = String(primaryModel || '').startsWith('gemini:');

    if (isGeminiPrimary && ctx.geminiKey) {
      const requestedGemini = String(primaryModel).slice('gemini:'.length) || ctx.geminiModel || 'gemini-helium';
      const gemParsed = await requestGeminiTranslationParsed(
        payload,
        prevContext,
        targetLang,
        signal,
        Object.assign({}, ctx, { geminiModel: requestedGemini })
      );
      if (gemParsed) return gemParsed;
      if (!hasGroqKeys) return null;
      diag.logWarn('groq.geminiPrimaryFallback', `${requestedGemini} failed, falling back to Groq models`);
    }

    if (!hasGroqKeys && ctx.geminiKey) {
      return requestGeminiTranslationParsed(payload, prevContext, targetLang, signal, ctx);
    }

    const tryModel = async (modelName) => {
      const modelPool = ctx.keyPool ? getIsolatedLlmKeyPool(ctx, modelName) : null;
      const llmCtx = modelPool ? Object.assign({}, ctx, { keyPool: modelPool }) : ctx;
      const reqCtx = Object.assign({}, llmCtx, { fastFailOn429: true });
      const res = await requestTranslationBatch(payload, prevContext, targetLang, modelName, signal, reqCtx);
      if (res && res.ok) {
        const data = await res.json();
        const content = String((data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '').trim();
        const parsed = parseTranslationResponse(content, payload.length);
        if (parsed && parsed.items && parsed.items.length) {
          return { parsed };
        }
        diag.logWarn('groq.translateEmptyJson', `${modelName} returned unparseable/empty JSON, switching model`);
        return { parsed: null };
      }
      if (res && res.status === 429) {
        const ra = parseInt((res.headers && res.headers.get && res.headers.get('retry-after')) || '0', 10);
        let errTxt = '';
        try { errTxt = await res.text(); } catch (_) {}
        const isTooLarge = /request too large|expected output tokens exceed/i.test(errTxt);
        if (isTooLarge) {
          diag.logWarn('groq.translateTooLarge', `${modelName} rejected ${payload.length}-line batch (OTPM/size limit)`);
          return { parsed: null, tooLarge: true };
        }
        const cooldownSec = ra > 0 ? ra : 12;
        llmModelCooldowns.set(modelName, Date.now() + Math.min(900, Math.max(5, cooldownSec)) * 1000);
        diag.logWarn('groq.translate429Switch', `${modelName} rate-limited (429, retry=${cooldownSec}s), switching model`);
        return { parsed: null, retrySec: cooldownSec };
      }
      if (res && (res.status === 404 || res.status === 400)) {
        if (res.status === 404) deadLlmModels.add(modelName);
        llmModelCooldowns.set(modelName, Date.now() + 30 * 60 * 1000);
        diag.logWarn('groq.translateModelUnavailable', `${modelName} unavailable (HTTP ${res.status}), skipping model`);
        return { parsed: null };
      }
      if (res && res.status === 401 && ctx.keyPool && !ctx.keyPool.hasValidKeys()) {
        return { parsed: null, authFailed: true };
      }
      return { parsed: null };
    };

    const chain = buildTranslationModelChain(primaryModel);
    let bestShortRetryModel = null;
    let bestShortRetrySec = Infinity;
    let sawTooLarge = false;

    for (let idx = 0; idx < chain.length; idx++) {
      if (signal && signal.aborted) throw new Error('Cancelled by user.');
      const modelName = chain[idx];
      try {
        const out = await tryModel(modelName);
        if (out.parsed) return out.parsed;
        if (out.authFailed) break;
        if (out.tooLarge) sawTooLarge = true;
        if (out.retrySec && out.retrySec <= 25 && out.retrySec < bestShortRetrySec) {
          bestShortRetrySec = out.retrySec;
          bestShortRetryModel = modelName;
        }
      } catch (err) {
        if (err && (err.message === 'Cancelled by user.' || err.name === 'AbortError')) throw new Error('Cancelled by user.');
        diag.logWarn('groq.translateModelErr', `${modelName} error: ${err && err.message ? err.message : err}`);
        if (err && err.fatalRateLimit) {
          llmModelCooldowns.set(modelName, Date.now() + 30000);
        }
      }
    }

    // Cross-provider backup: if Gemini key is configured, try it immediately before sleeping/splitting
    if (ctx.geminiKey) {
      diag.logWarn('groq.translateGeminiBackup', 'All Groq translation models failed, falling back to Gemini');
      const gemParsed = await requestGeminiTranslationParsed(payload, prevContext, targetLang, signal, ctx);
      if (gemParsed) return gemParsed;
    }

    // If a large batch exceeded OTPM/size limit (e.g. 60 lines on Qwen 1000 OTPM), signal caller to split into smaller slices
    if (sawTooLarge && payload.length > 18) {
      return { _splitNeeded: true };
    }

    // If all Groq models hit a brief per-minute TPM limit (<=25s), wait once and retry the fastest-recovering model
    if (bestShortRetryModel && bestShortRetrySec <= 25 && !(signal && signal.aborted)) {
      const waitSec = Math.max(2, Math.min(25, bestShortRetrySec + 1));
      if (typeof ctx.onStatus === 'function') {
        ctx.onStatus(`⏳ Rate limit (${bestShortRetryModel}). Waiting ${waitSec}s...`);
      }
      await abortableDelay(waitSec * 1000, signal);
      try {
        const retryOut = await tryModel(bestShortRetryModel);
        if (retryOut.parsed) return retryOut.parsed;
      } catch (err) {
        if (err && (err.message === 'Cancelled by user.' || err.name === 'AbortError')) throw new Error('Cancelled by user.');
        diag.logWarn('groq.translateShortRetryErr', err);
      }
    }
    return null;
  }

  function detectBatchIdShift(batch, parsedObj) {
    if (!parsedObj || !Array.isArray(parsedObj.items) || !Array.isArray(batch) || batch.length < 4) return false;
    const byId = new Map();
    for (const item of parsedObj.items) {
      const idNum = Number(item && item.id);
      if (Number.isInteger(idNum) && idNum >= 0 && idNum < batch.length && typeof item.text === 'string') {
        const txt = item.text.trim();
        if (txt) byId.set(idNum, txt);
      }
    }
    if (byId.size < 3) return false;

    // Signal 1: Severe length anomalies (short fragment getting long sentence or vice-versa)
    let severeAnomalies = 0;
    for (let i = 0; i < batch.length - 1; i++) {
      const origLen = String((batch[i] && batch[i].text) || '').trim().length;
      const nextOrigLen = String((batch[i + 1] && batch[i + 1].text) || '').trim().length;
      const transText = byId.get(i);
      if (!transText) continue;
      const transLen = transText.length;
      if (origLen <= 12 && transLen >= Math.max(30, origLen * 3) && nextOrigLen >= 22) {
        severeAnomalies++;
      } else if (origLen >= 34 && transLen <= 9 && nextOrigLen <= 14) {
        severeAnomalies++;
      }
    }
    const anomalyThreshold = Math.max(2, Math.ceil(batch.length * 0.08));
    if (severeAnomalies >= anomalyThreshold) return true;

    // Signal 2: Tail drop signature (LLM merged/skipped earlier line and ran out of items at the end)
    const missingLast = !byId.has(batch.length - 1);
    const missingSecondLast = !byId.has(batch.length - 2);
    if (batch.length >= 10 && (missingLast || missingSecondLast)) {
      const earlierPresent = byId.size;
      if (earlierPresent >= Math.floor(batch.length * 0.7) && earlierPresent < batch.length) {
        if (severeAnomalies >= 1 || (missingLast && missingSecondLast)) return true;
      }
    }

    // Signal 3: Spurious consecutive duplicate translations for completely different source lines
    let spuriousDups = 0;
    const normWords = (s) => new Set((String(s || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []));
    for (let i = 0; i < batch.length - 1; i++) {
      const t1 = byId.get(i);
      const t2 = byId.get(i + 1);
      if (!t1 || !t2 || t1.length < 6) continue;
      if (t1.toLowerCase() === t2.toLowerCase()) {
        const s1 = String((batch[i] && batch[i].text) || '').trim().toLowerCase();
        const s2 = String((batch[i + 1] && batch[i + 1].text) || '').trim().toLowerCase();
        if (s1 && s2 && s1 !== s2) {
          const w1 = normWords(s1);
          const w2 = normWords(s2);
          let overlap = 0;
          w1.forEach((w) => { if (w2.has(w)) overlap++; });
          const denom = Math.max(1, Math.min(w1.size, w2.size));
          if ((overlap / denom) < 0.5) spuriousDups++;
        }
      }
    }
    if (spuriousDups >= 2) return true;

    // Signal 4: Suffix shift-by-1 correlation (catches mid-batch +1 / -1 shift across >=6 consecutive lines)
    if (batch.length >= 8) {
      const origLens = batch.map((c) => String((c && c.text) || '').trim().length);
      for (let start = 0; start <= batch.length - 6; start += 2) {
        let err0 = 0;
        let errP1 = 0;
        let errM1 = 0;
        let cntP1 = 0;
        let cntM1 = 0;
        for (let i = start; i < batch.length - 1; i++) {
          const tr = byId.get(i);
          if (!tr) continue;
          const tl = tr.length;
          err0 += Math.abs(Math.log((tl + 6) / (origLens[i] + 6)));
          errP1 += Math.abs(Math.log((tl + 6) / (origLens[i + 1] + 6)));
          cntP1++;
          if (i > 0) {
            errM1 += Math.abs(Math.log((tl + 6) / (origLens[i - 1] + 6)));
            cntM1++;
          }
        }
        if (cntP1 >= 6) {
          const avg0 = err0 / cntP1;
          const avgP1 = errP1 / cntP1;
          if (avg0 > 0.42 && avgP1 < avg0 * 0.58 && (avg0 - avgP1) > 0.22) return true;
        }
        if (cntM1 >= 6) {
          const avg0 = err0 / cntP1;
          const avgM1 = errM1 / cntM1;
          if (avg0 > 0.42 && avgM1 < avg0 * 0.58 && (avg0 - avgM1) > 0.22) return true;
        }
      }
    }

    return false;
  }

  function getNativeLocalBridge() {
    if (typeof window === 'undefined') return null;
    const b = (window.SubLyter && window.SubLyter.bridge && typeof window.SubLyter.bridge.getBridge === 'function')
      ? window.SubLyter.bridge.getBridge()
      : (window.AndroidBridge || null);
    if (!b || typeof b.translateBatchLocalAsync !== 'function') return null;
    return b;
  }

  function isLocalMlKitAvailable(targetLang, ctx = {}) {
    if (typeof ctx.localTranslateFn === 'function') return true;
    const b = getNativeLocalBridge();
    if (!b) return false;
    if (typeof b.isLocalTranslateSupported === 'function') {
      try {
        return Boolean(b.isLocalTranslateSupported(String(targetLang || '')));
      } catch (_) {
        return false;
      }
    }
    return true;
  }

  async function translateCuesViaLocalMlKit(cues, targetLang, signal, ctx = {}) {
    if (!Array.isArray(cues) || !cues.length) return 0;
    if (signal && signal.aborted) throw new Error('Cancelled by user.');

    const texts = cues.map((c) => String((c && c.text) || ''));
    const origWordsByIdx = cues.map((c) => (
      Array.isArray(c.words) && c.words.length
        ? c.words.map((w) => ({ start: w.start, end: w.end }))
        : null
    ));
    const sourceLang = String(ctx.sourceLang || '').trim();
    const distributeFn = subtitlesMod ? subtitlesMod.distributeWords : null;

    let translatedArr = null;
    if (typeof ctx.localTranslateFn === 'function') {
      translatedArr = await ctx.localTranslateFn(texts, sourceLang, targetLang, signal);
    } else {
      const b = getNativeLocalBridge();
      const bridgeMod = typeof window !== 'undefined' && window.SubLyter ? window.SubLyter.bridge : null;
      if (!b || !bridgeMod || typeof bridgeMod.callNativeAsync !== 'function') {
        return cues.length;
      }
      const onAbort = () => {
        try { if (typeof b.cancelLocalTranslate === 'function') b.cancelLocalTranslate(); } catch (_) {}
      };
      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      const prevProgressCb = typeof window !== 'undefined' ? window.__onNativeLocalTranslateProgress : null;
      if (typeof window !== 'undefined') {
        window.__onNativeLocalTranslateProgress = (done, total, phase) => {
          if (signal && signal.aborted) return;
          const d = Number(done) || 0;
          const tot = Math.max(1, Number(total) || cues.length);
          if (phase === 'downloading') {
            if (typeof ctx.onStatus === 'function') ctx.onStatus('⏳ Загрузка офлайн-модели перевода (~30 МБ)...');
            if (typeof ctx.setProgress === 'function') ctx.setProgress(58);
          } else {
            if (typeof ctx.onStatus === 'function') ctx.onStatus(`⚡ Локальный перевод: ${d} / ${tot}...`);
            if (typeof ctx.setProgress === 'function') ctx.setProgress(60 + Math.round((d / tot) * 38));
          }
        };
      }
      try {
        const rawRes = await bridgeMod.callNativeAsync(
          'translateBatchLocalAsync',
          null,
          240000,
          sourceLang,
          String(targetLang || ''),
          JSON.stringify(texts)
        );
        const parsed = rawRes ? JSON.parse(rawRes) : null;
        if (parsed && parsed.cancelled) throw new Error('Cancelled by user.');
        if (parsed && parsed.ok && Array.isArray(parsed.items)) {
          translatedArr = parsed.items;
        } else if (parsed && parsed.error) {
          diag.logWarn('mlkit.translate', parsed.error);
        }
      } finally {
        if (typeof window !== 'undefined') {
          window.__onNativeLocalTranslateProgress = prevProgressCb || null;
        }
        if (signal && typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', onAbort);
        }
      }
    }

    if (!Array.isArray(translatedArr) || !translatedArr.length) {
      return cues.length;
    }

    let translatedCount = 0;
    for (let i = 0; i < cues.length; i++) {
      const c = cues[i];
      const trText = typeof translatedArr[i] === 'string' ? translatedArr[i].trim() : '';
      if (trText) {
        translatedCount++;
        if (trText !== c.text) {
          c.text = trText;
          if (distributeFn) distributeFn(c, origWordsByIdx[i]);
        }
        if (ctx._failedCueSet instanceof Set) ctx._failedCueSet.delete(c);
      }
    }
    return cues.length - translatedCount;
  }

  async function translateCuesDirectSingle(batch, prevContext, targetLang, signal, ctx = {}) {
    if (!batch || !batch.length) return 0;
    const primaryModel = ctx.primaryModel || 'llama-3.3-70b-versatile';
    if (primaryModel === 'local-mlkit' && isLocalMlKitAvailable(targetLang, ctx)) {
      return translateCuesViaLocalMlKit(batch, targetLang, signal, ctx);
    }
    const fallbackModel = 'llama-3.3-70b-versatile';
    const origTexts = batch.map((c) => String((c && c.text) || ''));
    const payload = batch.map((c, idx) => ({ id: idx, text: origTexts[idx] }));
    const origWordsByIdx = batch.map((c) => (
      Array.isArray(c.words) && c.words.length
        ? c.words.map((w) => ({ start: w.start, end: w.end }))
        : null
    ));
    let failed = 0;
    const received = new Set();

    const applyParsedItems = (obj, targetBatch, targetOrigTexts, allowEcho = false) => {
      if (!obj || !Array.isArray(obj.items)) return;
      obj.items.forEach((item) => {
        const idNum = Number(item && item.id);
        if (!Number.isInteger(idNum) || idNum < 0 || idNum >= targetBatch.length) return;
        const target = targetBatch[idNum];
        if (target && typeof item.text === 'string') {
          const txt = item.text.trim();
          if (!txt) return;
          const srcTxt = targetOrigTexts ? targetOrigTexts[idNum] : target.text;
          if (!allowEcho && isLikelyUntranslatedEcho(srcTxt, txt, targetLang)) {
            return;
          }
          received.add(target);
          if (txt !== target.text) {
            target.text = txt;
            target._translated = true;
          }
        }
      });
    };

    try {
      // Stage 1: Primary batch translation
      const parsed = await requestTranslationParsedWithFallback(payload, prevContext, targetLang, primaryModel, signal, ctx);

      if (parsed && parsed._splitNeeded && !ctx._isOtpmSplit && batch.length > 16 && !(signal && signal.aborted)) {
        diag.logWarn('groq.translateOtpmSplit', `Splitting ${batch.length}-line batch into 16-line slices for model OTPM limit`);
        const subSlices = [];
        for (let i = 0; i < batch.length; i += 16) {
          const micro = batch.slice(i, i + 16);
          const microPrev = i >= 1 ? batch.slice(Math.max(0, i - 3), i).map((c) => c.text) : prevContext;
          subSlices.push({ micro, microPrev });
        }
        const splitCtx = Object.assign({}, ctx, { _isOtpmSplit: true });
        const counts = await runWithConcurrency(subSlices, 2, async ({ micro, microPrev }) => {
          if (signal && signal.aborted) throw new Error('Cancelled by user.');
          return translateCuesDirectSingle(micro, microPrev, targetLang, signal, splitCtx);
        });
        return counts.reduce((acc, n) => acc + (Number(n) || 0), 0);
      }

      // If LLM shifted IDs inside this batch, re-translate in parallel micro-batches (fast, never stalls)
      if (parsed && !ctx._isShiftRepair && batch.length > 8 && !(signal && signal.aborted) && detectBatchIdShift(batch, parsed)) {
        diag.logWarn('groq.translateShiftRepair', `Detected ID shift in ${batch.length}-line batch, repairing in parallel slices`);
        const sliceSize = batch.length <= 16 ? 8 : 15;
        const repairSlices = [];
        for (let i = 0; i < batch.length; i += sliceSize) {
          const micro = batch.slice(i, i + sliceSize);
          const microPrev = i >= 1 ? batch.slice(Math.max(0, i - 3), i).map((c) => c.text) : prevContext;
          repairSlices.push({ micro, microPrev });
        }
        const repairCtx = Object.assign({}, ctx, { _isShiftRepair: true, _noDeepRetry: true });
        const counts = await runWithConcurrency(repairSlices, 4, async ({ micro, microPrev }) => {
          if (signal && signal.aborted) throw new Error('Cancelled by user.');
          return translateCuesDirectSingle(micro, microPrev, targetLang, signal, repairCtx);
        });
        return counts.reduce((acc, n) => acc + (Number(n) || 0), 0);
      }

      if (parsed) {
        applyParsedItems(parsed, batch, origTexts, Boolean(ctx._allowEcho));
      }

      // Stage 2: Fast parallel recovery for missing/truncated/echoed items (never loops sequentially on 429)
      if (received.size < batch.length && !ctx._noDeepRetry && !(signal && signal.aborted)) {
        const missingIndices = [];
        for (let i = 0; i < batch.length; i++) {
          if (!received.has(batch[i])) missingIndices.push(i);
        }
        if (received.size === 0) {
          // Whole batch failed (likely 429 burst): do at most 1 retry of the whole slice after a brief pause
          await abortableDelay(800, signal);
          try {
            const retryParsed = await requestTranslationParsedWithFallback(
              payload,
              prevContext,
              targetLang,
              fallbackModel,
              signal,
              Object.assign({}, ctx, { _noDeepRetry: true })
            );
            applyParsedItems(retryParsed, batch, origTexts, true);
          } catch (retryErr) {
            if (retryErr && retryErr.message === 'Cancelled by user.') throw retryErr;
            diag.logWarn('groq.translateRetry', retryErr);
          }
        } else {
          // Partial success (some lines skipped/truncated): recover missing lines in parallel slices of 15
          const retrySlices = [];
          for (let mi = 0; mi < missingIndices.length; mi += 15) {
            const sliceIdxs = missingIndices.slice(mi, mi + 15);
            const microBatch = sliceIdxs.map((idx) => batch[idx]);
            const microOrigs = sliceIdxs.map((idx) => origTexts[idx]);
            const firstIdx = sliceIdxs[0];
            const microPrev = firstIdx > 0
              ? origTexts.slice(Math.max(0, firstIdx - 3), firstIdx)
              : prevContext;
            retrySlices.push({ microBatch, microOrigs, microPrev });
          }
          await runWithConcurrency(retrySlices, 3, async ({ microBatch, microOrigs, microPrev }) => {
            if (signal && signal.aborted) throw new Error('Cancelled by user.');
            const retryPayload = microOrigs.map((txt, idx) => ({ id: idx, text: txt }));
            try {
              const retryParsed = await requestTranslationParsedWithFallback(
                retryPayload,
                microPrev,
                targetLang,
                fallbackModel,
                signal,
                Object.assign({}, ctx, { _noDeepRetry: true })
              );
              applyParsedItems(retryParsed, microBatch, microOrigs, true);
            } catch (retryErr) {
              if (retryErr && retryErr.message === 'Cancelled by user.') throw retryErr;
              diag.logWarn('groq.translateRetry', retryErr);
            }
          });
        }
      }

      failed = batch.length - received.size;
    } catch (e) {
      if (e && e.message === 'Cancelled by user.') throw e;
      diag.logWarn('groq.translate', e);
      failed = batch.length - received.size;
    }

    const distributeFn = subtitlesMod ? subtitlesMod.distributeWords : null;
    for (let i = 0; i < batch.length; i++) {
      const c = batch[i];
      if (!received.has(c) && ctx._failedCueSet instanceof Set) {
        ctx._failedCueSet.add(c);
      } else if (received.has(c) && ctx._failedCueSet instanceof Set) {
        ctx._failedCueSet.delete(c);
      }
      if (c._translated && distributeFn) distributeFn(c, origWordsByIdx[i]);
      delete c._translated;
    }

    // Automatic on-device ML Kit safety net: rescue any cues that still failed after cloud retries
    if (failed > 0 && !ctx._noLocalFallback && !(signal && signal.aborted) && isLocalMlKitAvailable(targetLang, ctx)) {
      const leftover = batch.filter((c) => !received.has(c));
      if (leftover.length > 0) {
        try {
          failed = await translateCuesViaLocalMlKit(leftover, targetLang, signal, ctx);
        } catch (localErr) {
          if (localErr && localErr.message === 'Cancelled by user.') throw localErr;
          diag.logWarn('mlkit.fallback', localErr);
        }
      }
    }
    return failed;
  }

  const TRANSLATE_BATCH_SIZE = 60;

  async function translateCuesDirect(batch, prevContext, targetLang, signal, ctx = {}) {
    if (!batch || !batch.length) return 0;
    if (ctx.primaryModel === 'local-mlkit' && isLocalMlKitAvailable(targetLang, ctx)) {
      return translateCuesViaLocalMlKit(batch, targetLang, signal, ctx);
    }
    if (batch.length <= TRANSLATE_BATCH_SIZE) {
      return translateCuesDirectSingle(batch, prevContext, targetLang, signal, ctx);
    }
    const subBatches = [];
    for (let i = 0; i < batch.length; i += TRANSLATE_BATCH_SIZE) {
      const slice = batch.slice(i, i + TRANSLATE_BATCH_SIZE);
      const subPrev = i >= 1 ? batch.slice(Math.max(0, i - 5), i).map((c) => c.text) : prevContext;
      subBatches.push({ slice, subPrev });
    }
    const counts = await runWithConcurrency(subBatches, 3, async ({ slice, subPrev }) => {
      if (signal && signal.aborted) throw new Error('Cancelled by user.');
      return translateCuesDirectSingle(slice, subPrev, targetLang, signal, ctx);
    });
    return counts.reduce((acc, n) => acc + (Number(n) || 0), 0);
  }

  async function translateSegments(cueArr, targetLang, statusElRef, signal, concurrency = 4, ctx = {}) {
    if (!Array.isArray(cueArr) || !cueArr.length) return 0;
    if (ctx.primaryModel === 'local-mlkit' && isLocalMlKitAvailable(targetLang, ctx)) {
      const localCtx = Object.assign({}, ctx, {
        onStatus: (msg) => {
          if (statusElRef) statusElRef.innerText = msg;
          if (typeof ctx.onStatus === 'function') ctx.onStatus(msg);
        }
      });
      const localFailed = await translateCuesViaLocalMlKit(cueArr, targetLang, signal, localCtx);
      if (typeof ctx.onBatchTranslated === 'function') {
        ctx.onBatchTranslated(0, 1, 1);
      }
      if (typeof ctx.setProgress === 'function') ctx.setProgress(98);
      return localFailed;
    }

    const batchSize = TRANSLATE_BATCH_SIZE;
    const failedCueSet = new Set();
    const runCtx = Object.assign({}, ctx, { _failedCueSet: failedCueSet, _noLocalFallback: true });

    const batches = [];
    for (let i = 0; i < cueArr.length; i += batchSize) {
      const batch = cueArr.slice(i, i + batchSize);
      const prevContext = i >= 1 ? cueArr.slice(Math.max(0, i - 5), i).map((c) => c.text) : [];
      batches.push({ batchIndex: batches.length, startLine: i, batch, prevContext });
    }

    let completedBatches = 0;
    const tr = (key, vars, fallback) => (typeof ctx.t === 'function' ? ctx.t(key, vars) : fallback);
    const effConcurrency = Math.max(1, Number(concurrency) || 4);
    await runWithConcurrency(batches, effConcurrency, async (bObj, _idx, workerSlot, isFirstForWorker) => {
      if (signal && signal.aborted) throw new Error('Cancelled by user.');
      if (isFirstForWorker && workerSlot > 0 && batches.length > 1) {
        await abortableDelay(workerSlot * 80, signal);
      }
      const { batchIndex, startLine, batch, prevContext } = bObj;
      await translateCuesDirect(batch, prevContext, targetLang, signal, runCtx);
      completedBatches++;
      if (typeof ctx.onBatchTranslated === 'function') {
        ctx.onBatchTranslated(batchIndex, completedBatches, batches.length);
      }
      const pct = 55 + Math.round((completedBatches / Math.max(1, batches.length)) * 43);
      const fromLine = startLine + 1;
      const toLine = Math.min(startLine + batchSize, cueArr.length);
      const msg = tr(
        'status.translatingBatch',
        { done: completedBatches, total: batches.length, from: fromLine, to: toLine },
        `⚡ Parallel translation: batch ${completedBatches} of ${batches.length} (lines ${fromLine}–${toLine})...`
      );
      if (statusElRef) statusElRef.innerText = msg;
      if (typeof ctx.onStatus === 'function') ctx.onStatus(msg);
      if (typeof ctx.setProgress === 'function') ctx.setProgress(pct);
    });

    // Final fast parallel verification sweep for any cues that missed during parallel load
    if (failedCueSet.size > 0 && !(signal && signal.aborted)) {
      const allInvalid = Boolean(ctx.keyPool && !ctx.keyPool.hasValidKeys() && !ctx.geminiKey);
      if (!allInvalid) {
        await abortableDelay(500, signal);
        const remainingIdxs = [];
        for (let i = 0; i < cueArr.length; i++) {
          if (failedCueSet.has(cueArr[i])) remainingIdxs.push(i);
        }
        const sweepSlices = [];
        for (let i = 0; i < remainingIdxs.length; i += 20) {
          const sliceIdxs = remainingIdxs.slice(i, i + 20);
          const micro = sliceIdxs.map((idx) => cueArr[idx]);
          const firstIdx = sliceIdxs[0];
          const prevCtx = firstIdx > 0 ? cueArr.slice(Math.max(0, firstIdx - 3), firstIdx).map((c) => c.text) : [];
          sweepSlices.push({ micro, prevCtx });
        }
        const sweepCtx = Object.assign({}, ctx, {
          _failedCueSet: failedCueSet,
          _allowEcho: true,
          _isShiftRepair: true,
          _noDeepRetry: true,
          _noLocalFallback: true
        });
        await runWithConcurrency(sweepSlices, 3, async ({ micro, prevCtx }) => {
          if (signal && signal.aborted) throw new Error('Cancelled by user.');
          await translateCuesDirectSingle(micro, prevCtx, targetLang, signal, sweepCtx);
        });
      }
    }

    // Ultimate on-device ML Kit safety net: rescue any remaining failed cues offline so 0 lines stay untranslated
    if (failedCueSet.size > 0 && !(signal && signal.aborted) && isLocalMlKitAvailable(targetLang, ctx)) {
      const leftover = cueArr.filter((c) => failedCueSet.has(c));
      if (leftover.length > 0) {
        try {
          await translateCuesViaLocalMlKit(leftover, targetLang, signal, Object.assign({}, ctx, { _failedCueSet: failedCueSet }));
        } catch (localErr) {
          if (localErr && localErr.message === 'Cancelled by user.') throw localErr;
          diag.logWarn('mlkit.sweepFallback', localErr);
        }
      }
    }

    return failedCueSet.size;
  }

  async function callGroqJson(systemPrompt, userContent, signal, ctx = {}) {
    const primaryModel = ctx.primaryModel || 'openai/gpt-oss-20b';
    const fallbackModel = ctx.fallbackModel || 'openai/gpt-oss-120b';
    const runModel = (modelName) => fetchGroqWithRotation(
      'https://api.groq.com/openai/v1/chat/completions',
      (key) => ({
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + key,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: modelName,
          ...(String(modelName).startsWith('openai/gpt-oss') ? { reasoning_effort: 'low' } : {}),
          temperature: 0.2,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userContent }
          ]
        })
      }),
      signal,
      3,
      Object.assign({ timeoutMs: 45000 }, ctx)
    );

    let res = await runModel(primaryModel);
    if (!res.ok && primaryModel !== fallbackModel) {
      res = await runModel(fallbackModel);
    }
    if (!res.ok) {
      if (res.status === 401) throw new Error('Invalid Groq API key.');
      if (res.status === 429) throw new Error('Rate limit reached. Try again in a moment.');
      throw new Error(`Groq AI error (HTTP ${res.status}).`);
    }
    const data = await res.json();
    let content = String((data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '').trim();
    content = content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    return JSON.parse(content || '{}');
  }

  async function explainWordInContext(word, sentence, originalSentence, targetLang, signal, ctx = {}) {
    const explainLang = targetLang || 'English';
    const systemPrompt = `You are a concise, brilliant language tutor inside a video player. Explain the requested word strictly in ${explainLang} using the exact scene sentence as context. Return ONLY valid JSON with keys: {"word":"...","translation":"...","partOfSpeech":"...","meaning":"...","nuance":"...","example":"..."}. Keep each field crisp (1 short sentence max).`;
    const userMsg = JSON.stringify({
      word,
      sentence: sentence || '',
      originalSentence: originalSentence || '',
      explainIn: explainLang
    });
    const parsed = await callGroqJson(systemPrompt, userMsg, signal, ctx);
    return {
      word: String(parsed.word || word),
      translation: String(parsed.translation || ''),
      partOfSpeech: String(parsed.partOfSpeech || ''),
      meaning: String(parsed.meaning || ''),
      nuance: String(parsed.nuance || ''),
      example: String(parsed.example || '')
    };
  }

  async function extractKnowledgeNote(sourceText, titleHint, targetLang, signal, ctx = {}) {
    const outLang = targetLang || 'English';
    const systemPrompt = `You build a structured "Second Brain" knowledge card from a video transcript. Write all fields in ${outLang}. Extract concrete takeaways, recipes, steps, tools, names, or quotes. Return ONLY valid JSON: {"title":"...","category":"...","summary":"...","points":["..."],"tags":["tag1","tag2"]}.`;
    const clipped = String(sourceText || '').slice(0, 14000);
    const parsed = await callGroqJson(systemPrompt, `Title: ${titleHint || 'Video'}\n\nTranscript:\n${clipped}`, signal, ctx);
    return {
      title: String(parsed.title || titleHint || 'Knowledge Note'),
      category: String(parsed.category || 'Video Note'),
      summary: String(parsed.summary || ''),
      points: Array.isArray(parsed.points) ? parsed.points.map(String).filter(Boolean) : [],
      tags: Array.isArray(parsed.tags) ? parsed.tags.map((t) => String(t).replace(/^#/, '').trim()).filter(Boolean) : []
    };
  }

  async function extractKnowledgeFromImage(base64Jpeg, mimeType, titleHint, targetLang, signal, ctx = {}) {
    const outLang = targetLang || 'English';
    const prompt = `Analyze this screenshot/image carefully. Extract any useful text, recipe, code/tool name, place, workout, movie title, or key idea into a structured "Second Brain" card written in ${outLang}. Return ONLY valid JSON: {"title":"...","category":"...","summary":"...","points":["..."],"tags":["tag1","tag2"]}.`;
    const cleanB64 = String(base64Jpeg || '').replace(/^data:image\/[^;]+;base64,/i, '');
    const safeMime = mimeType || 'image/jpeg';

    if (ctx.geminiKey) {
      try {
        const model = ctx.geminiModel || 'gemini-2.5-flash';
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
        const gRes = await fetchWithTimeout(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': ctx.geminiKey
          },
          body: JSON.stringify({
            contents: [{
              role: 'user',
              parts: [
                { inlineData: { mimeType: safeMime, data: cleanB64 } },
                { text: prompt }
              ]
            }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.2 }
          })
        }, 45000, signal);
        if (gRes.ok) {
          const gData = await gRes.json();
          const rawTxt = String((gData.candidates && gData.candidates[0] && gData.candidates[0].content && gData.candidates[0].content.parts || []).map((p) => p.text || '').join('')).trim();
          const parsed = JSON.parse(rawTxt.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
          return {
            title: String(parsed.title || titleHint || 'Screenshot Note'),
            category: String(parsed.category || 'Screenshot'),
            summary: String(parsed.summary || ''),
            points: Array.isArray(parsed.points) ? parsed.points.map(String).filter(Boolean) : [],
            tags: Array.isArray(parsed.tags) ? parsed.tags.map((t) => String(t).replace(/^#/, '').trim()).filter(Boolean) : []
          };
        }
      } catch (e) {
        if (e && (e.name === 'AbortError' || e.message === 'Cancelled by user.')) throw e;
        diag.logWarn('vault.geminiImageFallback', e);
      }
    }

    const res = await fetchGroqWithRotation(
      'https://api.groq.com/openai/v1/chat/completions',
      (key) => ({
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + key,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: 'meta-llama/llama-4-scout-17b-16e-instruct',
          temperature: 0.2,
          response_format: { type: 'json_object' },
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: `data:${safeMime};base64,${cleanB64}` } }
            ]
          }]
        })
      }),
      signal,
      3,
      Object.assign({ timeoutMs: 45000 }, ctx)
    );
    if (!res.ok) {
      if (res.status === 401) throw new Error('Invalid Groq API key.');
      throw new Error(`Vision extraction error (HTTP ${res.status}).`);
    }
    const data = await res.json();
    const raw = String((data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '').trim();
    const parsed = JSON.parse(raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '') || '{}');
    return {
      title: String(parsed.title || titleHint || 'Screenshot Note'),
      category: String(parsed.category || 'Screenshot'),
      summary: String(parsed.summary || ''),
      points: Array.isArray(parsed.points) ? parsed.points.map(String).filter(Boolean) : [],
      tags: Array.isArray(parsed.tags) ? parsed.tags.map((t) => String(t).replace(/^#/, '').trim()).filter(Boolean) : []
    };
  }

  async function summarizeVoiceTranscript(transcriptText, targetLang, signal, ctx = {}) {
    const outLang = targetLang || 'English';
    const systemPrompt = ctx.forceTranslate
      ? `You translate and organize a spoken voice memo into an actionable note strictly in ${outLang}. Translate title, summary, actionItems, keyDates, and the full spoken transcript into ${outLang}. Return ONLY valid JSON: {"title":"...","summary":"...","actionItems":["..."],"keyDates":["..."],"tags":["tag1","tag2"],"translatedTranscript":"..."}.`
      : `You organize a spoken voice memo or lecture into an actionable note. Preserve the speaker's language unless translation is clearly needed; if uncertain write summary in ${outLang}. Return ONLY valid JSON: {"title":"...","summary":"...","actionItems":["..."],"keyDates":["..."],"tags":["tag1","tag2"]}.`;
    const clipped = String(transcriptText || '').slice(0, 14000);
    const parsed = await callGroqJson(systemPrompt, clipped, signal, ctx);
    return {
      title: String(parsed.title || 'Voice Note'),
      summary: String(parsed.summary || ''),
      actionItems: Array.isArray(parsed.actionItems) ? parsed.actionItems.map(String).filter(Boolean) : [],
      keyDates: Array.isArray(parsed.keyDates) ? parsed.keyDates.map(String).filter(Boolean) : [],
      tags: Array.isArray(parsed.tags) ? parsed.tags.map((t) => String(t).replace(/^#/, '').trim()).filter(Boolean) : [],
      translatedTranscript: typeof parsed.translatedTranscript === 'string' ? parsed.translatedTranscript.trim() : ''
    };
  }

  return {
    KeyPool,
    abortableDelay,
    fetchWithTimeout,
    runWithConcurrency,
    normalizeWavBlob,
    fetchGroqWithRotation,
    sendToGroq,
    requestTranslationBatch,
    translateCuesDirect,
    translateSegments,
    callGroqJson,
    explainWordInContext,
    extractKnowledgeNote,
    extractKnowledgeFromImage,
    summarizeVoiceTranscript
  };
});
