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
          if (waitSec > MAX_AUTO_RATE_LIMIT_WAIT_SEC) {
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
          if (waitSec > MAX_AUTO_RATE_LIMIT_WAIT_SEC) {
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
    const res = await fetchGroqWithRotation(
      'https://api.groq.com/openai/v1/audio/transcriptions',
      (key) => {
        const fd = new FormData();
        fd.append('file', blob, filename);
        fd.append('model', model);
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
      5,
      Object.assign({ timeoutMs: 90000 }, ctx)
    );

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

    // Speech-Gap Auto-Rescue: if Whisper silently skipped >= 9s where the WAV actually has speech energy
    // (common at the 30s internal window boundary in noisy videos), re-transcribe just that gap at temp=0.2.
    if (!ctx.skipGapRescue && !(signal && signal.aborted) && blob && typeof blob.arrayBuffer === 'function' && blob.size > 44000) {
      try {
        const wavBuf = await blob.arrayBuffer();
        const wavInfo = parsePcm16WavHeader(wavBuf);
        if (wavInfo && wavInfo.durationSec >= 22) {
          const sortedSegs = validSegments
            .filter((s) => Number.isFinite(Number(s && s.start)) && Number.isFinite(Number(s && s.end)))
            .sort((a, b) => Number(a.start) - Number(b.start));
          const gaps = [];
          let cursor = 0;
          for (let i = 0; i < sortedSegs.length; i++) {
            const sStart = Math.max(0, Number(sortedSegs[i].start) || 0);
            const sEnd = Math.max(sStart, Number(sortedSegs[i].end) || sStart);
            if (sStart - cursor >= 9.0) {
              gaps.push({ start: cursor, end: sStart });
            }
            if (sEnd > cursor) cursor = sEnd;
          }
          if (wavInfo.durationSec - cursor >= 9.0) {
            gaps.push({ start: cursor, end: wavInfo.durationSec });
          }
          let rescuedCount = 0;
          for (let gi = 0; gi < gaps.length && rescuedCount < 2; gi++) {
            if (signal && signal.aborted) break;
            const g = gaps[gi];
            const rms = measureWavSegmentRms(wavBuf, wavInfo, g.start + 0.5, g.end - 0.5);
            if (rms < 0.018) continue;
            const sliceStart = Math.max(0, g.start - 0.4);
            const sliceEnd = Math.min(wavInfo.durationSec, g.end + 0.4);
            const subBlob = slicePcm16WavBlob(wavBuf, wavInfo, sliceStart, sliceEnd);
            if (!subBlob) continue;
            rescuedCount++;
            try {
              const subRes = await sendToGroq(
                subBlob,
                `gap_${gi}_${filename}`,
                model,
                '',
                signal,
                Object.assign({}, ctx, {
                  skipGapRescue: true,
                  skipNormalize: true,
                  temperature: 0.2
                })
              );
              if (subRes && Array.isArray(subRes.segments) && subRes.segments.length) {
                subRes.segments.forEach((seg) => {
                  const ns = (Number(seg.start) || 0) + sliceStart;
                  const ne = Math.max(ns + 0.05, (Number(seg.end) || 0) + sliceStart);
                  const mid = (ns + ne) * 0.5;
                  if (mid >= g.start - 0.2 && mid <= g.end + 0.2) {
                    validSegments.push(Object.assign({}, seg, { start: ns, end: ne }));
                  }
                });
                if (Array.isArray(subRes.words) && subRes.words.length) {
                  subRes.words.forEach((w) => {
                    const ws = (Number(w.start) || 0) + sliceStart;
                    const we = Math.max(ws + 0.03, (Number(w.end) || 0) + sliceStart);
                    const mid = (ws + we) * 0.5;
                    if (mid >= g.start - 0.2 && mid <= g.end + 0.2) {
                      filteredWords.push(Object.assign({}, w, { start: ws, end: we }));
                    }
                  });
                }
              }
            } catch (gapErr) {
              if (gapErr && gapErr.message === 'Cancelled by user.') throw gapErr;
              diag.logWarn('groq.gapRescue', gapErr);
            }
          }
          if (rescuedCount > 0) {
            validSegments.sort((a, b) => (Number(a.start) || 0) - (Number(b.start) || 0));
            filteredWords.sort((a, b) => (Number(a.start) || 0) - (Number(b.start) || 0));
          }
        }
      } catch (wavErr) {
        if (wavErr && wavErr.message === 'Cancelled by user.') throw wavErr;
        diag.logWarn('groq.gapScan', wavErr);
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
          ...(String(modelName).startsWith('openai/gpt-oss') ? { reasoning_effort: 'low' } : {}),
          temperature: 0.2,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: JSON.stringify({ items: payload }) }
          ]
        })
      }),
      signal,
      3,
      Object.assign({ timeoutMs: 60000 }, ctx)
    );
  }

  async function requestGeminiTranslationBatch(payload, prevContext, targetLang, signal, ctx = {}) {
    const model = ctx.geminiModel || 'gemini-2.5-flash';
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

  const llmModelCooldowns = new Map();

  function buildTranslationModelChain(primaryModel) {
    const base = Array.from(new Set([
      primaryModel || 'llama-3.3-70b-versatile',
      'llama-3.3-70b-versatile',
      'openai/gpt-oss-120b',
      'openai/gpt-oss-20b',
      'llama-3.1-8b-instant'
    ].filter(Boolean)));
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

  async function requestTranslationWithModelFallback(payload, prevContext, targetLang, primaryModel, signal, ctx = {}) {
    const chain = buildTranslationModelChain(primaryModel);
    let lastRes = null;
    for (let idx = 0; idx < chain.length; idx++) {
      const modelName = chain[idx];
      const hasNext = idx < chain.length - 1;
      const reqCtx = hasNext ? Object.assign({}, ctx, { fastFailOn429: true }) : ctx;
      const res = await requestTranslationBatch(payload, prevContext, targetLang, modelName, signal, reqCtx);
      if (res && res.ok) return res;
      lastRes = res;
      if (res && res.status === 429) {
        const ra = parseInt((res.headers && res.headers.get && res.headers.get('retry-after')) || '0', 10);
        const cooldownMs = Math.max(8, Math.min(60, ra > 0 ? ra : 15)) * 1000;
        llmModelCooldowns.set(modelName, Date.now() + cooldownMs);
        diag.logWarn('groq.translate429Switch', `${modelName} rate-limited (429), switching model`);
        continue;
      }
      if (!hasNext) return res;
    }
    return lastRes;
  }

  function detectBatchIdShift(batch, parsedObj) {
    if (!parsedObj || !Array.isArray(parsedObj.items) || !Array.isArray(batch) || batch.length < 4) return false;
    const byId = new Map();
    for (const item of parsedObj.items) {
      const idNum = Number(item && item.id);
      if (Number.isInteger(idNum) && idNum >= 0 && idNum < batch.length && typeof item.text === 'string') {
        byId.set(idNum, item.text.trim());
      }
    }
    let severeAnomalies = 0;
    for (let i = 0; i < batch.length - 1; i++) {
      const origLen = String((batch[i] && batch[i].text) || '').trim().length;
      const nextOrigLen = String((batch[i + 1] && batch[i + 1].text) || '').trim().length;
      const transText = byId.get(i);
      if (!transText) continue;
      const transLen = transText.length;
      // Short fragment (e.g. "Oh, they're") got a long sentence while next line is long, OR vice-versa
      if (origLen <= 14 && transLen >= 34 && nextOrigLen >= 22) {
        severeAnomalies++;
      } else if (origLen >= 36 && transLen <= 9 && nextOrigLen <= 14) {
        severeAnomalies++;
      }
    }
    return severeAnomalies >= 2;
  }

  async function translateCuesDirectSingle(batch, prevContext, targetLang, signal, ctx = {}) {
    if (!batch || !batch.length) return 0;
    const primaryModel = ctx.primaryModel || 'llama-3.3-70b-versatile';
    const fallbackModel = 'llama-3.3-70b-versatile';
    const payload = batch.map((c, idx) => ({ id: idx, text: c.text }));
    const origWordsByIdx = batch.map((c) => (
      Array.isArray(c.words) && c.words.length
        ? c.words.map((w) => ({ start: w.start, end: w.end }))
        : null
    ));
    let failed = 0;

    try {
      const hasGroqKeys = Boolean(ctx.keyPool && typeof ctx.keyPool.getKeys === 'function' && ctx.keyPool.getKeys().length) ||
        Boolean(typeof ctx.getKeys === 'function' && (ctx.getKeys() || []).length);
      let parsed = null;

      if (!hasGroqKeys && ctx.geminiKey) {
        const gRes = await requestGeminiTranslationBatch(payload, prevContext, targetLang, signal, ctx);
        if (!gRes.ok) return batch.length;
        const gData = await gRes.json();
        const rawTxt = String((gData.candidates && gData.candidates[0] && gData.candidates[0].content && gData.candidates[0].content.parts || []).map((p) => p.text || '').join('')).trim();
        parsed = JSON.parse(rawTxt.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '') || '{}');
      } else {
        const res = await requestTranslationWithModelFallback(payload, prevContext, targetLang, primaryModel, signal, ctx);
        if (!res || !res.ok) return batch.length;

        const data = await res.json();
        let content = String((data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '').trim();
        content = content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
        parsed = JSON.parse(content);
      }

      // If LLM shifted IDs inside this batch, re-translate in safe 8-line micro-batches
      if (!ctx._isShiftRepair && batch.length > 8 && !(signal && signal.aborted) && detectBatchIdShift(batch, parsed)) {
        diag.logWarn('groq.translateShiftRepair', `Detected ID shift in ${batch.length}-line batch, repairing in 8-line slices`);
        let repairFailed = 0;
        const repairCtx = Object.assign({}, ctx, { _isShiftRepair: true });
        for (let i = 0; i < batch.length; i += 8) {
          const micro = batch.slice(i, i + 8);
          const microPrev = i >= 1 ? batch.slice(Math.max(0, i - 3), i).map((c) => c.text) : prevContext;
          repairFailed += await translateCuesDirectSingle(micro, microPrev, targetLang, signal, repairCtx);
        }
        return repairFailed;
      }

      const received = new Set();
      const applyParsedItems = (obj, targetBatch) => {
        if (!obj || !Array.isArray(obj.items)) return;
        obj.items.forEach((item) => {
          const idNum = Number(item && item.id);
          if (!Number.isInteger(idNum) || idNum < 0 || idNum >= targetBatch.length) return;
          const target = targetBatch[idNum];
          if (target && typeof item.text === 'string') {
            const txt = item.text.trim();
            if (txt) {
              received.add(target);
              if (txt !== target.text) {
                target.text = txt;
                target._translated = true;
              }
            }
          }
        });
      };
      applyParsedItems(parsed, batch);

      // If LLM skipped a few items in the batch, do one focused retry for only the missing items
      if (received.size > 0 && received.size < batch.length && !(signal && signal.aborted)) {
        const missingBatch = batch.filter((c) => !received.has(c));
        if (missingBatch.length > 0 && missingBatch.length <= 15) {
          try {
            const retryPayload = missingBatch.map((c, idx) => ({ id: idx, text: c.text }));
            let retryParsed = null;
            if (!hasGroqKeys && ctx.geminiKey) {
              const gRes2 = await requestGeminiTranslationBatch(retryPayload, prevContext, targetLang, signal, ctx);
              if (gRes2.ok) {
                const gData2 = await gRes2.json();
                const rawTxt2 = String((gData2.candidates && gData2.candidates[0] && gData2.candidates[0].content && gData2.candidates[0].content.parts || []).map((p) => p.text || '').join('')).trim();
                retryParsed = JSON.parse(rawTxt2.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '') || '{}');
              }
            } else {
              const r2 = await requestTranslationWithModelFallback(retryPayload, prevContext, targetLang, fallbackModel, signal, ctx);
              if (r2 && r2.ok) {
                const d2 = await r2.json();
                const c2 = String((d2.choices && d2.choices[0] && d2.choices[0].message && d2.choices[0].message.content) || '').trim()
                  .replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
                retryParsed = JSON.parse(c2);
              }
            }
            applyParsedItems(retryParsed, missingBatch);
          } catch (retryErr) {
            if (retryErr && retryErr.message === 'Cancelled by user.') throw retryErr;
            diag.logWarn('groq.translateRetry', retryErr);
          }
        }
      }
      failed = batch.length - received.size;
    } catch (e) {
      if (e && e.message === 'Cancelled by user.') throw e;
      diag.logWarn('groq.translate', e);
      failed = batch.length;
    }

    const distributeFn = subtitlesMod ? subtitlesMod.distributeWords : null;
    for (let i = 0; i < batch.length; i++) {
      const c = batch[i];
      if (c._translated && distributeFn) distributeFn(c, origWordsByIdx[i]);
      delete c._translated;
    }
    return failed;
  }

  const TRANSLATE_BATCH_SIZE = 35;

  async function translateCuesDirect(batch, prevContext, targetLang, signal, ctx = {}) {
    if (!batch || !batch.length) return 0;
    if (batch.length <= TRANSLATE_BATCH_SIZE) {
      return translateCuesDirectSingle(batch, prevContext, targetLang, signal, ctx);
    }
    const subBatches = [];
    for (let i = 0; i < batch.length; i += TRANSLATE_BATCH_SIZE) {
      const slice = batch.slice(i, i + TRANSLATE_BATCH_SIZE);
      const subPrev = i >= 1 ? batch.slice(Math.max(0, i - 5), i).map((c) => c.text) : prevContext;
      subBatches.push({ slice, subPrev });
    }
    const counts = await runWithConcurrency(subBatches, 2, async ({ slice, subPrev }) => {
      if (signal && signal.aborted) throw new Error('Cancelled by user.');
      return translateCuesDirectSingle(slice, subPrev, targetLang, signal, ctx);
    });
    return counts.reduce((acc, n) => acc + (Number(n) || 0), 0);
  }

  async function translateSegments(cueArr, targetLang, statusElRef, signal, concurrency = 6, ctx = {}) {
    const batchSize = TRANSLATE_BATCH_SIZE;
    let failedLines = 0;

    const batches = [];
    for (let i = 0; i < cueArr.length; i += batchSize) {
      const batch = cueArr.slice(i, i + batchSize);
      const prevContext = i >= 1 ? cueArr.slice(Math.max(0, i - 5), i).map((c) => c.text) : [];
      batches.push({ batchIndex: batches.length, startLine: i, batch, prevContext });
    }

    let completedBatches = 0;
    const tr = (key, vars, fallback) => (typeof ctx.t === 'function' ? ctx.t(key, vars) : fallback);
    await runWithConcurrency(batches, Math.max(1, Number(concurrency) || 6), async (bObj) => {
      if (signal && signal.aborted) throw new Error('Cancelled by user.');
      const { batchIndex, startLine, batch, prevContext } = bObj;
      const failed = await translateCuesDirect(batch, prevContext, targetLang, signal, ctx);
      failedLines += failed;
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

    return failedLines;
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
