(function (root, factory) {
  const api = factory(
    root.SubLyter && root.SubLyter.groq,
    root.SubLyter && root.SubLyter.diagnostics
  );
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.SubLyter = root.SubLyter || {};
  root.SubLyter.deepgram = api;
})(typeof globalThis !== 'undefined' ? globalThis : window, function (groqMod, diagMod) {
  'use strict';

  const diag = diagMod || { logWarn() {}, logError() {} };

  const DEEPGRAM_MODELS = {
    'deepgram-nova-3': 'nova-3',
    'deepgram-nova-2': 'nova-2'
  };

  function isDeepgramModel(modelId) {
    return Object.prototype.hasOwnProperty.call(DEEPGRAM_MODELS, String(modelId || ''));
  }

  function getDeepgramApiModel(modelId) {
    return DEEPGRAM_MODELS[String(modelId || '')] || 'nova-3';
  }

  function inferMimeFromFilename(filename) {
    const ext = String(filename || '').toLowerCase().split('.').pop();
    const map = {
      mp4: 'video/mp4',
      m4v: 'video/mp4',
      mov: 'video/quicktime',
      mkv: 'video/x-matroska',
      webm: 'video/webm',
      avi: 'video/x-msvideo',
      mp3: 'audio/mpeg',
      m4a: 'audio/mp4',
      aac: 'audio/aac',
      ogg: 'audio/ogg',
      opus: 'audio/ogg',
      wav: 'audio/wav',
      flac: 'audio/flac'
    };
    return map[ext] || 'application/octet-stream';
  }

  function buildPrerecordedUrl(modelId, opts = {}) {
    const apiModel = getDeepgramApiModel(modelId);
    const params = new URLSearchParams({
      model: apiModel,
      smart_format: 'true',
      punctuate: 'true',
      utterances: 'true',
      utt_split: String(opts.uttSplit || '0.8'),
      diarize: 'true'
    });
    if (opts.language && opts.language !== 'auto') {
      params.set('language', String(opts.language));
    } else {
      params.set('detect_language', 'true');
    }
    return `https://api.deepgram.com/v1/listen?${params.toString()}`;
  }

  function buildStreamingUrl(modelId, opts = {}) {
    const apiModel = getDeepgramApiModel(modelId);
    const params = new URLSearchParams({
      model: apiModel,
      language: String(opts.language || 'multi'),
      smart_format: 'true',
      punctuate: 'true',
      interim_results: 'true',
      endpointing: String(opts.endpointing || '300'),
      utterance_end_ms: String(opts.utteranceEndMs || '1200'),
      diarize: 'true'
    });
    if (opts.encoding) {
      params.set('encoding', String(opts.encoding));
      params.set('sample_rate', String(opts.sampleRate || 16000));
      params.set('channels', String(opts.channels || 1));
    }
    return `wss://api.deepgram.com/v1/listen?${params.toString()}`;
  }

  function normalizeDgWord(w) {
    if (!w) return null;
    const text = String(w.punctuated_word || w.word || '').trim();
    const start = Number(w.start);
    let end = Number(w.end);
    if (!text || !Number.isFinite(start) || !Number.isFinite(end)) return null;
    if (!(end > start)) end = start + 0.08;
    const out = { word: text, start, end };
    if (typeof w.speaker === 'number' && Number.isFinite(w.speaker)) {
      out.speaker = w.speaker;
    }
    return out;
  }

  function expandDgWords(rawWords) {
    if (!Array.isArray(rawWords) || !rawWords.length) return [];
    const expanded = [];
    for (let i = 0; i < rawWords.length; i++) {
      const base = normalizeDgWord(rawWords[i]);
      if (!base) continue;
      const parts = base.word.split(/\s+/).filter(Boolean);
      if (parts.length <= 1) {
        expanded.push(base);
        continue;
      }
      const weights = parts.map((p) => {
        const core = p.replace(/[^\p{L}\p{N}]/gu, '');
        return Math.max(1, core.length);
      });
      const totalW = weights.reduce((a, b) => a + b, 0) || 1;
      const dur = Math.max(0.05 * parts.length, base.end - base.start);
      let acc = 0;
      for (let pi = 0; pi < parts.length; pi++) {
        const ws = base.start + (acc / totalW) * dur;
        acc += weights[pi];
        const we = Math.max(ws + 0.03, base.start + (acc / totalW) * dur);
        const tok = { word: parts[pi], start: ws, end: we };
        if (typeof base.speaker === 'number') tok.speaker = base.speaker;
        expanded.push(tok);
      }
    }
    expanded.sort((a, b) => a.start - b.start);
    for (let i = 1; i < expanded.length; i++) {
      if (expanded[i].start < expanded[i - 1].start) {
        expanded[i].start = expanded[i - 1].start;
      }
      if (!(expanded[i].end > expanded[i].start)) {
        expanded[i].end = expanded[i].start + 0.05;
      }
    }
    return expanded;
  }

  function groupWordsIntoSegments(words) {
    if (!words || !words.length) return [];
    const segs = [];
    let cur = [];

    const flush = () => {
      if (!cur.length) return;
      const start = cur[0].start;
      const end = Math.max(cur[cur.length - 1].end, start + 0.05);
      const text = cur.map((w) => w.word).join(' ').trim();
      const spWord = cur.find((w) => typeof w.speaker === 'number');
      const seg = { start, end, text, words: cur.slice() };
      if (spWord) seg.speaker = spWord.speaker;
      segs.push(seg);
      cur = [];
    };

    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      cur.push(w);
      const isLast = i === words.length - 1;
      if (isLast) {
        flush();
        break;
      }
      const next = words[i + 1];
      const speakerChanged = typeof w.speaker === 'number' && typeof next.speaker === 'number' && w.speaker !== next.speaker;
      const pause = next.start - w.end;
      const strongPunct = /[.!?…]$/.test(w.word) && cur.length >= 5;
      if (speakerChanged || pause >= 0.8 || strongPunct || cur.length >= 14) {
        flush();
      }
    }
    return segs;
  }

  function splitUtteranceBySpeaker(utt) {
    const uWords = expandDgWords(utt && utt.words);
    if (uWords.length) {
      const runs = [];
      let cur = [];
      let curSpeaker = uWords[0].speaker;
      for (const w of uWords) {
        if (cur.length && typeof w.speaker === 'number' && typeof curSpeaker === 'number' && w.speaker !== curSpeaker) {
          runs.push({
            start: cur[0].start,
            end: Math.max(cur[cur.length - 1].end, cur[0].start + 0.05),
            text: cur.map((x) => x.word).join(' ').trim(),
            words: cur.slice(),
            speaker: curSpeaker
          });
          cur = [w];
          curSpeaker = w.speaker;
        } else {
          if (curSpeaker === undefined && typeof w.speaker === 'number') curSpeaker = w.speaker;
          cur.push(w);
        }
      }
      if (cur.length) {
        const seg = {
          start: cur[0].start,
          end: Math.max(cur[cur.length - 1].end, cur[0].start + 0.05),
          text: cur.map((x) => x.word).join(' ').trim(),
          words: cur.slice()
        };
        if (typeof curSpeaker === 'number') seg.speaker = curSpeaker;
        else if (typeof utt.speaker === 'number') seg.speaker = utt.speaker;
        runs.push(seg);
      }
      return runs.filter((s) => s.text && s.end > s.start);
    }

    const start = Number(utt.start);
    let end = Number(utt.end);
    const text = String(utt.transcript || '').trim();
    if (!text || !Number.isFinite(start) || !Number.isFinite(end)) return [];
    if (!(end > start)) end = start + 0.1;
    const seg = { start, end, text };
    if (typeof utt.speaker === 'number' && Number.isFinite(utt.speaker)) {
      seg.speaker = utt.speaker;
    }
    return [seg];
  }

  function parseDeepgramPrerecordedResponse(data) {
    const results = (data && data.results) || {};
    const channel = (results.channels && results.channels[0]) || {};
    const alt = (channel.alternatives && channel.alternatives[0]) || {};
    const words = expandDgWords(alt.words);
    const utterances = Array.isArray(results.utterances) ? results.utterances : [];

    let segments = [];
    if (utterances.length) {
      const uttRanges = [];
      utterances.forEach((utt) => {
        const split = splitUtteranceBySpeaker(utt);
        split.forEach((s) => {
          segments.push(s);
          uttRanges.push({ start: s.start - 0.05, end: s.end + 0.05 });
        });
      });
      if (words.length) {
        const uncovered = words.filter((w) => {
          const mid = (w.start + w.end) * 0.5;
          return !uttRanges.some((r) => mid >= r.start && mid <= r.end);
        });
        if (uncovered.length) {
          groupWordsIntoSegments(uncovered).forEach((s) => segments.push(s));
          segments.sort((a, b) => a.start - b.start);
        }
      }
    } else if (words.length) {
      segments = groupWordsIntoSegments(words);
    } else {
      const fullTranscript = String(alt.transcript || '').trim();
      if (fullTranscript) {
        const dur = Math.max(0.5, Number(data && data.metadata && data.metadata.duration) || 5);
        segments.push({ start: 0, end: dur, text: fullTranscript });
      }
    }

    const detectedLanguage = String(channel.detected_language || (alt.languages && alt.languages[0]) || '').trim();
    return { segments, words, detectedLanguage };
  }

  async function abortableFetch(url, opts, timeoutMs, signal) {
    if (groqMod && typeof groqMod.fetchWithTimeout === 'function') {
      return groqMod.fetchWithTimeout(url, opts, timeoutMs, signal);
    }
    const ctrl = new AbortController();
    let timedOut = false;
    const onAbort = () => ctrl.abort();
    if (signal) {
      if (signal.aborted) ctrl.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs) : null;
    try {
      return await fetch(url, Object.assign({}, opts, { signal: ctrl.signal }));
    } catch (e) {
      if (timedOut) throw new Error(`Request timeout after ${Math.round(timeoutMs / 1000)}s`);
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  async function delayWithAbort(ms, signal) {
    if (groqMod && typeof groqMod.abortableDelay === 'function') {
      return groqMod.abortableDelay(ms, signal);
    }
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) { reject(new Error('Cancelled by user.')); return; }
      const onAbort = () => { clearTimeout(tm); reject(new Error('Cancelled by user.')); };
      const tm = setTimeout(() => { if (signal) signal.removeEventListener('abort', onAbort); resolve(); }, ms);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  async function sendToDeepgram(blob, filename, modelId, signal, ctx = {}) {
    const peak = typeof ctx.chunkPeak === 'number' ? ctx.chunkPeak : null;
    const peakAlreadyGood = peak !== null && (peak >= 3500 || (peak > 0 && peak < 8));
    if (!ctx.skipNormalize && !peakAlreadyGood && groqMod && typeof groqMod.normalizeWavBlob === 'function') {
      blob = await groqMod.normalizeWavBlob(blob);
    }

    const keyPool = ctx.keyPool && typeof ctx.keyPool.pickKey === 'function' ? ctx.keyPool : null;
    const usePool = Boolean(keyPool && typeof keyPool.getKeys === 'function' && keyPool.getKeys().length > 0);
    const singleKey = String(typeof ctx.getApiKey === 'function' ? ctx.getApiKey() : (ctx.apiKey || '')).trim();
    if (!usePool && !singleKey) throw new Error('Missing Deepgram API key.');

    const url = buildPrerecordedUrl(modelId, ctx);
    const contentType = (blob && blob.type && blob.type !== 'application/octet-stream')
      ? blob.type
      : inferMimeFromFilename(filename);
    const timeoutMs = Number(ctx.timeoutMs) || 300000;
    const onStatus = typeof ctx.onStatus === 'function' ? ctx.onStatus : () => {};
    const tr = (key, vars, fallback) => (typeof ctx.t === 'function' ? ctx.t(key, vars) : fallback);

    const retries = 3;
    const totalKeys = usePool ? Math.max(1, keyPool.getKeys().length) : 1;
    let rotatedCount = 0;
    let invalidSwitches = 0;
    let res = null;
    let lastErr = null;

    for (let attempt = 0; attempt <= retries; attempt++) {
      if (signal && signal.aborted) throw new Error('Cancelled by user.');
      let activeKey = singleKey;
      if (usePool) {
        let picked = keyPool.pickKey();
        if (picked.allInvalid || !picked.key) {
          throw new Error('Invalid Deepgram API key.');
        }
        if (picked.allLimited && picked.waitMs > 0) {
          const waitSec = Math.max(1, Math.ceil(picked.waitMs / 1000));
          onStatus(tr('status.rateLimitAll', { sec: waitSec }, `⏳ Rate limit on all keys. Waiting ${waitSec}s...`));
          await delayWithAbort(picked.waitMs, signal);
          picked = keyPool.pickKey();
          if (picked.allInvalid || !picked.key) {
            throw new Error('Invalid Deepgram API key.');
          }
        }
        activeKey = picked.key;
      }

      try {
        res = await abortableFetch(url, {
          method: 'POST',
          headers: {
            Authorization: 'Token ' + activeKey,
            'Content-Type': contentType
          },
          body: blob
        }, timeoutMs, signal);

        if ((res.status === 401 || res.status === 402) && usePool) {
          keyPool.markInvalid(activeKey);
          if (keyPool.hasValidKeys() && invalidSwitches < totalKeys) {
            invalidSwitches++;
            attempt--;
            onStatus(tr('status.keyRejectedSwitch', null, '🔑 Key rejected (401). Switching key...'));
            continue;
          }
          break;
        }

        if (res.status === 429) {
          const ra = parseInt(res.headers.get('retry-after') || '0', 10);
          const waitSec = Math.max(1, ra > 0 ? ra : Math.ceil(Math.pow(2, attempt + 1)));
          if (usePool) {
            keyPool.markRateLimited(activeKey, waitSec);
            if (rotatedCount < totalKeys - 1) {
              rotatedCount++;
              attempt--;
              onStatus(tr('status.keyRateLimitedSwitch', null, '🔄 Key rate-limited. Trying another key...'));
              continue;
            }
          }
          if (attempt < retries) {
            rotatedCount = 0;
            onStatus(tr('status.rateLimitWait', { sec: waitSec, attempt: attempt + 1, max: retries }, `⏳ Rate limit. Waiting ${waitSec}s...`));
            await delayWithAbort(waitSec * 1000, signal);
            continue;
          }
        }
        if ((res.status === 502 || res.status === 503) && attempt < retries) {
          rotatedCount = 0;
          const waitSec = Math.max(1, Math.ceil(Math.pow(2, attempt + 1)));
          onStatus(tr('status.serverBusyRetry', { code: res.status, sec: waitSec }, `⏳ Server busy (${res.status}). Retrying in ${waitSec}s...`));
          await delayWithAbort(waitSec * 1000, signal);
          continue;
        }
        break;
      } catch (e) {
        if ((signal && signal.aborted) || (e && e.name === 'AbortError')) {
          throw new Error('Cancelled by user.');
        }
        diag.logWarn('deepgram.fetch', e);
        lastErr = e;
        if (attempt < retries) {
          onStatus(tr('status.networkRetry', null, '🌐 Network error. Retrying...'));
          await delayWithAbort(2000, signal);
        }
      }
    }

    if (!res) {
      if (lastErr) throw lastErr;
      throw new Error('Network unavailable');
    }

    if (!res.ok) {
      if (res.status === 401) throw new Error('Invalid Deepgram API key.');
      if (res.status === 402) throw new Error('Deepgram account balance exhausted.');
      if (res.status === 413) throw new Error('File too large for Deepgram (>2 GB).');
      if (res.status === 429) throw new Error('Deepgram rate limit reached. Try again in a moment.');
      throw new Error(`Deepgram server error (Code ${res.status}).`);
    }

    const data = await res.json();
    return parseDeepgramPrerecordedResponse(data);
  }

  function createDeepgramLiveStream(opts = {}) {
    const apiKey = String(opts.apiKey || '').trim();
    const WS = opts.WebSocketImpl || (typeof WebSocket !== 'undefined' ? WebSocket : null);
    if (!apiKey || !WS) {
      throw new Error(!apiKey ? 'Missing Deepgram API key.' : 'WebSocket is unavailable.');
    }

    const url = buildStreamingUrl(opts.model || 'deepgram-nova-3', {
      language: opts.language || 'multi',
      encoding: opts.encoding,
      sampleRate: opts.sampleRate,
      channels: opts.channels
    });

    const ws = new WS(url, ['token', apiKey]);
    ws.binaryType = 'arraybuffer';

    const pendingChunks = [];
    const finalSegments = [];
    let interimText = '';
    let opened = false;
    let closed = false;
    let hadError = false;
    let lastAudioSentAt = Date.now();
    let keepAliveTimer = null;
    let finishResolve = null;

    function buildCombinedState(isFinal) {
      const finalText = finalSegments.map((s) => s.text).filter(Boolean).join(' ').trim();
      const fullText = [finalText, interimText].filter(Boolean).join(' ').trim();
      return {
        finalText,
        interimText,
        fullText,
        segments: finalSegments.slice(),
        isFinal
      };
    }

    function flushQueue() {
      while (pendingChunks.length > 0 && ws.readyState === 1) {
        const chunk = pendingChunks.shift();
        try {
          ws.send(chunk);
          lastAudioSentAt = Date.now();
        } catch (e) {
          diag.logWarn('deepgram.wsSend', e);
          break;
        }
      }
    }

    ws.onopen = () => {
      opened = true;
      flushQueue();
      keepAliveTimer = setInterval(() => {
        if (ws.readyState === 1 && Date.now() - lastAudioSentAt >= 6000) {
          try { ws.send(JSON.stringify({ type: 'KeepAlive' })); } catch (_) {}
        }
      }, 8000);
      if (typeof opts.onOpen === 'function') opts.onOpen();
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : '{}');
        if (msg.type === 'Results' && msg.channel && Array.isArray(msg.channel.alternatives) && msg.channel.alternatives[0]) {
          const alt = msg.channel.alternatives[0];
          const text = String(alt.transcript || '').trim();
          const words = Array.isArray(alt.words) ? alt.words.map(normalizeDgWord).filter(Boolean) : [];
          if (msg.is_final) {
            if (text) {
              const firstSp = words.find((w) => typeof w.speaker === 'number');
              finalSegments.push({
                text,
                words,
                speaker: firstSp ? firstSp.speaker : undefined
              });
            }
            interimText = '';
            if (typeof opts.onTranscript === 'function') opts.onTranscript(buildCombinedState(true));
          } else {
            interimText = text;
            if (typeof opts.onTranscript === 'function') opts.onTranscript(buildCombinedState(false));
          }
        }
      } catch (e) {
        diag.logWarn('deepgram.wsMsg', e);
      }
    };

    ws.onerror = (err) => {
      hadError = true;
      diag.logWarn('deepgram.wsError', err && err.message ? err.message : 'WebSocket error');
      if (typeof opts.onError === 'function') opts.onError(err);
    };

    ws.onclose = () => {
      closed = true;
      if (keepAliveTimer) {
        clearInterval(keepAliveTimer);
        keepAliveTimer = null;
      }
      if (finishResolve) {
        const res = finishResolve;
        finishResolve = null;
        res();
      }
      if (typeof opts.onClose === 'function') opts.onClose();
    };

    function sendAudio(data) {
      if (closed || !data) return;
      if (ws.readyState === 1) {
        flushQueue();
        try {
          ws.send(data);
          lastAudioSentAt = Date.now();
        } catch (e) {
          diag.logWarn('deepgram.wsSend', e);
        }
      } else if (ws.readyState === 0) {
        if (pendingChunks.length >= 64) pendingChunks.shift();
        pendingChunks.push(data);
      }
    }

    async function finish() {
      if (keepAliveTimer) {
        clearInterval(keepAliveTimer);
        keepAliveTimer = null;
      }
      if (!closed && ws.readyState === 1) {
        flushQueue();
        try { ws.send(JSON.stringify({ type: 'Finalize' })); } catch (_) {}
        try { ws.send(JSON.stringify({ type: 'CloseStream' })); } catch (_) {}
        await new Promise((resolve) => {
          finishResolve = resolve;
          setTimeout(() => {
            if (finishResolve === resolve) {
              finishResolve = null;
              resolve();
            }
          }, 1200);
        });
      }
      if (!closed && ws.readyState !== 3) {
        try { ws.close(); } catch (_) {}
      }
      const state = buildCombinedState(true);
      return {
        transcript: state.fullText,
        segments: state.segments,
        hadError,
        opened
      };
    }

    function abort() {
      closed = true;
      if (keepAliveTimer) {
        clearInterval(keepAliveTimer);
        keepAliveTimer = null;
      }
      pendingChunks.length = 0;
      try { ws.close(); } catch (_) {}
    }

    return {
      sendAudio,
      finish,
      abort,
      isOpen: () => opened && !closed
    };
  }

  return {
    DEEPGRAM_MODELS,
    isDeepgramModel,
    getDeepgramApiModel,
    inferMimeFromFilename,
    buildPrerecordedUrl,
    buildStreamingUrl,
    parseDeepgramPrerecordedResponse,
    sendToDeepgram,
    createDeepgramLiveStream
  };
});
