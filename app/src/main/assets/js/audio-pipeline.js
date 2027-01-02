(function () {
  'use strict';

  const root = window.SubLyter = window.SubLyter || {};
  const diag = root.diagnostics || { logWarn() {}, logError() {} };
  const bridgeMod = root.bridge;
  const subtitlesMod = root.subtitles;
  const groqMod = root.groq;
  const deepgramMod = root.deepgram;
  const storageMod = root.storage;
  const localWhisperMod = root.tinyasr || root.localWhisper;

  const BATCH_1024_CONCURRENCY = 4;

  function extractMonoChannelData(audioBuffer) {
    const numChannels = audioBuffer.numberOfChannels || 1;
    if (numChannels <= 1) return audioBuffer.getChannelData(0);
    const length = audioBuffer.length;
    const mono = new Float32Array(length);
    const scale = 1 / numChannels;
    for (let ch = 0; ch < numChannels; ch++) {
      const chData = audioBuffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        mono[i] += chData[i] * scale;
      }
    }
    return mono;
  }

  function encodeWAV(samples, sampleRate) {
    const numSamples = samples.length;
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);
    const writeString = (offset, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };
    writeString(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, numSamples * 2, true);

    const pcm16 = new Int16Array(buffer, 44, numSamples);
    for (let i = 0; i < numSamples; i++) {
      const s = samples[i];
      pcm16[i] = s <= -1 ? -32768 : (s >= 1 ? 32767 : (s * 32767) | 0);
    }
    return new Blob([buffer], { type: 'audio/wav' });
  }

  /**
   * Общий конвейер потокового перевода и живых субтитров (без дублирования
   * между нативным MediaExtractor и браузерным WebAudio).
   */
  function createLivePipeline(opts) {
    const {
      file,
      isBatchMode,
      signal,
      streamingTranslate,
      targetLang,
      dualLang,
      smartSplitEnabled,
      pipelineTranslatedCuesMap,
      pipelineDualCuesMap,
      setCues,
      onLivePublish,
      onLiveOriginalCues,
      onLiveDualCues,
      onStreamTranslated,
      setStatus,
      t,
      groqCtx
    } = opts;

    const completedChunkMap = new Map();
    const liveChunkCuesMap = new Map();
    const liveOriginalChunkMap = new Map();
    const liveDualChunkMap = new Map();
    const streamTranslationPromises = [];
    let highestChunkIdx = -1;
    let highestTranslatedIdx = -1;
    let streamContextLines = [];
    let livePlayerStarted = false;
    let lastLiveSig = '';
    let lastLiveOrigSig = '';
    let lastLiveDualSig = '';

    function flushLiveOriginalCues(drainAll = false) {
      void drainAll;
      if (isBatchMode || signal.aborted || typeof onLiveOriginalCues !== 'function') return;
      if (liveOriginalChunkMap.size === 0) return;
      const sortedKeys = Array.from(liveOriginalChunkMap.keys()).sort((a, b) => a - b);
      const assembled = [];
      for (const k of sortedKeys) {
        const arr = liveOriginalChunkMap.get(k);
        if (arr && arr.length) assembled.push(...arr);
      }
      const sig = `${assembled.length}:${sortedKeys.join(',')}`;
      if (sig === lastLiveOrigSig || assembled.length === 0) return;
      lastLiveOrigSig = sig;
      const normalizedOrig = typeof subtitlesMod.normalizeCueSequence === 'function'
        ? subtitlesMod.normalizeCueSequence(subtitlesMod.cloneCues(assembled))
        : assembled.slice();
      onLiveOriginalCues(normalizedOrig);
    }

    function flushLiveDualCues(drainAll = false) {
      void drainAll;
      if (isBatchMode || signal.aborted || typeof onLiveDualCues !== 'function') return;
      if (liveDualChunkMap.size === 0) return;
      const sortedKeys = Array.from(liveDualChunkMap.keys()).sort((a, b) => a - b);
      const assembled = [];
      for (const k of sortedKeys) {
        const arr = liveDualChunkMap.get(k);
        if (arr && arr.length) assembled.push(...arr);
      }
      const sig = `${assembled.length}:${sortedKeys.join(',')}`;
      if (sig === lastLiveDualSig || assembled.length === 0) return;
      lastLiveDualSig = sig;
      const normalizedDual = typeof subtitlesMod.normalizeCueSequence === 'function'
        ? subtitlesMod.normalizeCueSequence(subtitlesMod.cloneCues(assembled))
        : assembled.slice();
      onLiveDualCues(normalizedDual);
    }

    const liveRightSeamMap = new Map();
    const liveEmittedIntervalsMap = new Map();

    function sliceChunkToCues(chunkItem) {
      const cSegs = [];
      const cWords = [];
      const flatIntervals = [];
      const rightSeamCands = [];
      const leftSeamCands = [];
      const cIdx = Number(chunkItem.index);

      (chunkItem.segments || []).forEach((seg) => {
        const segStart = seg.start + chunkItem.pos;
        const segEnd = seg.end + chunkItem.pos;
        const absMid = (seg.start + seg.end) / 2 + chunkItem.pos;
        const hasInline = Array.isArray(seg.words) && seg.words.length > 0;
        if (hasInline) {
          const shiftedWords = [];
          seg.words.forEach((w) => {
            const wMid = (w.start + w.end) / 2 + chunkItem.pos;
            if (wMid < chunkItem.cutoff || wMid >= chunkItem.nextCutoff) return;
            const wObj = { word: w.word, start: w.start + chunkItem.pos, end: w.end + chunkItem.pos };
            if (typeof w.speaker === 'number') wObj.speaker = w.speaker;
            shiftedWords.push(wObj);
          });
          if (shiftedWords.length) {
            const sObj = {
              start: shiftedWords[0].start,
              end: Math.max(shiftedWords[shiftedWords.length - 1].end, shiftedWords[0].start + 0.05),
              text: shiftedWords.map((x) => x.word).join(' ').trim(),
              words: shiftedWords
            };
            if (typeof seg.speaker === 'number') sObj.speaker = seg.speaker;
            cSegs.push(sObj);
          }
          return;
        }
        if (absMid < chunkItem.cutoff || absMid >= chunkItem.nextCutoff) {
          const isRightSeam = isFinite(chunkItem.nextCutoff) &&
            absMid >= chunkItem.nextCutoff &&
            segStart < chunkItem.nextCutoff + 3.0 &&
            segEnd > chunkItem.nextCutoff - 3.0;
          const isLeftSeam = cIdx > 0 &&
            isFinite(chunkItem.cutoff) &&
            absMid < chunkItem.cutoff &&
            segEnd > chunkItem.cutoff - 3.0 &&
            segStart < chunkItem.cutoff + 3.0;
          if ((isRightSeam || isLeftSeam) && String(seg.text || '').trim()) {
            const cand = {
              start: segStart,
              end: Math.max(segEnd, segStart + 0.1),
              text: seg.text,
              _candWords: []
            };
            if (typeof seg.speaker === 'number') cand.speaker = seg.speaker;
            if (isRightSeam) rightSeamCands.push(cand);
            else leftSeamCands.push(cand);
          }
          return;
        }
        const sObj = { start: segStart, end: segEnd, text: seg.text };
        if (typeof seg.speaker === 'number') sObj.speaker = seg.speaker;
        flatIntervals.push({ start: sObj.start - 0.12, end: sObj.end + 0.12 });
        cSegs.push(sObj);
      });

      const allItemCands = rightSeamCands.concat(leftSeamCands);
      (chunkItem.words || []).forEach((w) => {
        const wStart = w.start + chunkItem.pos;
        const wEnd = w.end + chunkItem.pos;
        const absMid = (wStart + wEnd) / 2;
        const inCut = absMid >= chunkItem.cutoff && absMid < chunkItem.nextCutoff;
        const inKeptSeg = !inCut && flatIntervals.some((iv) => absMid >= iv.start && absMid <= iv.end);
        const wObj = { word: w.word, start: wStart, end: wEnd };
        if (typeof w.speaker === 'number') wObj.speaker = w.speaker;
        if (inCut || inKeptSeg) {
          cWords.push(wObj);
        } else if (allItemCands.length) {
          for (let ci = 0; ci < allItemCands.length; ci++) {
            const cand = allItemCands[ci];
            if (absMid >= cand.start - 0.15 && absMid <= cand.end + 0.15) {
              cand._candWords.push(wObj);
              break;
            }
          }
        }
      });

      if (rightSeamCands.length) {
        liveRightSeamMap.set(cIdx, rightSeamCands);
      }

      // Rescue any phrase at the seam between chunk (cIdx - 1) and chunk cIdx dropped by both sides
      const seamPool = [];
      if (cIdx > 0) {
        const prevRight = liveRightSeamMap.get(cIdx - 1);
        if (prevRight && prevRight.length) {
          seamPool.push(...prevRight);
          liveRightSeamMap.delete(cIdx - 1);
        }
      }
      if (leftSeamCands.length) seamPool.push(...leftSeamCands);

      if (seamPool.length) {
        const prevEmitted = (cIdx > 0 ? liveEmittedIntervalsMap.get(cIdx - 1) : null) || [];
        let rescuedAny = false;
        for (const cand of seamPool) {
          const minOverlap = Math.min(0.15, (cand.end - cand.start) * 0.3);
          const coveredCur = cSegs.some((kept) => (Math.min(cand.end, kept.end) - Math.max(cand.start, kept.start)) > minOverlap);
          const coveredPrev = prevEmitted.some((kept) => (Math.min(cand.end, kept.end) - Math.max(cand.start, kept.start)) > minOverlap);
          if (!coveredCur && !coveredPrev) {
            const rescuedWords = cand._candWords || [];
            const cleanSeg = { start: cand.start, end: cand.end, text: cand.text };
            if (typeof cand.speaker === 'number') cleanSeg.speaker = cand.speaker;
            cSegs.push(cleanSeg);
            if (rescuedWords.length) cWords.push(...rescuedWords);
            rescuedAny = true;
          }
        }
        if (rescuedAny) {
          cSegs.sort((a, b) => a.start - b.start);
          cWords.sort((a, b) => a.start - b.start);
        }
      }

      liveEmittedIntervalsMap.set(cIdx, cSegs.map((s) => ({ start: s.start, end: s.end })));
      if (cIdx > 1) liveEmittedIntervalsMap.delete(cIdx - 2);

      return cSegs.length > 0 ? subtitlesMod.buildCues(cSegs, cWords, smartSplitEnabled) : [];
    }

    function flushLiveCues(drainAll = false) {
      void drainAll;
      if (isBatchMode || signal.aborted) return;
      if (targetLang && !streamingTranslate) return;
      if (liveChunkCuesMap.size === 0) return;
      const sortedKeys = Array.from(liveChunkCuesMap.keys()).sort((a, b) => a - b);
      const assembled = [];
      for (const k of sortedKeys) {
        const arr = liveChunkCuesMap.get(k);
        if (arr && arr.length) assembled.push(...arr);
      }
      const sig = `${assembled.length}:${sortedKeys.join(',')}`;
      if (sig === lastLiveSig || assembled.length === 0) return;
      lastLiveSig = sig;
      const published = typeof subtitlesMod.normalizeCueSequence === 'function'
        ? subtitlesMod.normalizeCueSequence(subtitlesMod.cloneCues(assembled))
        : assembled.slice();
      setCues(published);
      const isFirstStart = !livePlayerStarted;
      livePlayerStarted = true;
      onLivePublish(file, isFirstStart);
    }

    const liveKeyCount = (groqCtx && groqCtx.keyPool && typeof groqCtx.keyPool.getKeys === 'function')
      ? Math.max(1, groqCtx.keyPool.getKeys().length)
      : 1;
    const maxStreamTranslateConcurrent = Math.min(10, Math.max(3, liveKeyCount * 3));
    let activeStreamTranslations = 0;
    const streamTranslateQueue = [];

    function runInTranslateSlot(fn) {
      return new Promise((resolve, reject) => {
        const start = () => {
          activeStreamTranslations++;
          Promise.resolve().then(fn).then(
            (val) => {
              activeStreamTranslations--;
              if (streamTranslateQueue.length > 0) {
                const next = streamTranslateQueue.shift();
                if (next) next();
              }
              resolve(val);
            },
            (err) => {
              activeStreamTranslations--;
              if (streamTranslateQueue.length > 0) {
                const next = streamTranslateQueue.shift();
                if (next) next();
              }
              reject(err);
            }
          );
        };
        if (activeStreamTranslations < maxStreamTranslateConcurrent) {
          start();
        } else {
          streamTranslateQueue.push(start);
        }
      });
    }

    function translateChunkCues(cIdx, chunkItem) {
      const chunkCues = sliceChunkToCues(chunkItem);
      const origClone = chunkCues.length > 0 ? subtitlesMod.cloneCues(chunkCues) : [];
      if (!isBatchMode && origClone.length > 0 && typeof onLiveOriginalCues === 'function') {
        liveOriginalChunkMap.set(cIdx, origClone);
        flushLiveOriginalCues();
      }
      if (chunkCues.length > 0) {
        const origTexts = origClone.map((c) => String((c && c.text) || ''));
        const dualClone = dualLang ? subtitlesMod.cloneCues(origClone) : null;
        const p = runInTranslateSlot(async () => {
          if (signal.aborted) return 0;
          const prevCtx = streamContextLines.slice(-5);
          if (cIdx >= highestTranslatedIdx) {
            highestTranslatedIdx = cIdx;
            streamContextLines = origTexts.slice();
          }
          const mainFailedSet = new Set();
          const dualFailedSet = new Set();
          const mainCtx = Object.assign({}, groqCtx, { _failedCueSet: mainFailedSet });
          const dualCtx = Object.assign({}, groqCtx, { _failedCueSet: dualFailedSet });
          const mainPromise = targetLang
            ? groqMod.translateCuesDirect(chunkCues, prevCtx, targetLang, signal, mainCtx)
            : Promise.resolve(0);
          const dualPromise = dualClone
            ? groqMod.translateCuesDirect(dualClone, prevCtx, dualLang, signal, dualCtx).catch((err) => {
                if (err && err.message === 'Cancelled by user.') throw err;
                diag.logWarn('pipeline.liveDualTranslate', err);
                dualClone.forEach((c) => dualFailedSet.add(c));
                return dualClone.length;
              })
            : Promise.resolve(0);
          const [failedCount, dualFailedCount] = await Promise.all([mainPromise, dualPromise]);
          if (signal.aborted) return failedCount;
          if (!isBatchMode) {
            liveChunkCuesMap.set(cIdx, chunkCues);
            if (dualClone) {
              liveDualChunkMap.set(cIdx, dualClone);
              flushLiveDualCues();
            }
          }
          if (targetLang && failedCount < chunkCues.length) {
            pipelineTranslatedCuesMap.set(cIdx, { cues: chunkCues, origTexts, failedSet: mainFailedSet });
          }
          if (dualClone && pipelineDualCuesMap && dualFailedCount < dualClone.length) {
            pipelineDualCuesMap.set(cIdx, { cues: dualClone, origTexts, failedSet: dualFailedSet });
          }
          onStreamTranslated();
          flushLiveCues();
          return failedCount;
        }).catch((err) => {
          if (err && err.message === 'Cancelled by user.') throw err;
          if (!signal.aborted && !isBatchMode) {
            liveChunkCuesMap.set(cIdx, chunkCues);
            flushLiveCues();
          }
          throw err;
        });
        streamTranslationPromises.push(p);
      } else {
        if (!isBatchMode) {
          liveChunkCuesMap.set(cIdx, []);
          if (dualLang) liveDualChunkMap.set(cIdx, []);
        }
        flushLiveCues();
      }
    }

    function checkAndTriggerStreamTranslations() {
      if (!streamingTranslate && !dualLang) return;
      const pendingKeys = Array.from(completedChunkMap.keys()).sort((a, b) => a - b);
      for (const cIdx of pendingKeys) {
        const chunkItem = completedChunkMap.get(cIdx);
        completedChunkMap.delete(cIdx);
        translateChunkCues(cIdx, chunkItem);
      }
    }

    function handleCompletedChunk(chunkIdx, chunkItem) {
      if (chunkIdx > highestChunkIdx) highestChunkIdx = chunkIdx;
      const shouldStreamChunk = streamingTranslate || (!isBatchMode && Boolean(dualLang));
      if (isBatchMode && !shouldStreamChunk) return;
      if (shouldStreamChunk) {
        completedChunkMap.set(chunkIdx, chunkItem);
        checkAndTriggerStreamTranslations();
      } else if (!isBatchMode) {
        liveChunkCuesMap.set(chunkIdx, sliceChunkToCues(chunkItem));
        flushLiveCues();
      }
    }

    async function awaitPendingTranslations(statusEl) {
      checkAndTriggerStreamTranslations();
      if ((streamingTranslate || Boolean(dualLang)) && streamTranslationPromises.length > 0) {
        const msg = typeof t === 'function' ? t('status.streamTranslating') : '⚡ Streaming translation of final chunks...';
        if (typeof setStatus === 'function') setStatus(msg);
        else if (statusEl) statusEl.innerText = msg;
        await Promise.all(streamTranslationPromises);
      }
      flushLiveCues(true);
      flushLiveOriginalCues(true);
      flushLiveDualCues(true);
    }

    return {
      handleCompletedChunk,
      awaitPendingTranslations
    };
  }

  function createGenerationController(deps) {
    const {
      btn,
      statusEl,
      actionRow,
      vttPanel,
      openBtn,
      videoEl,
      translateLangEl,
      whisperPromptEl,
      fastAudioCompressEl,
      genModeEl,
      autoPlayToggle,
      smartSplitToggleEl,
      hallucinationFilterEl,
      tinyAsrSyncToggleEl,
      llmModelEl,
      keyPool,
      dgKeyPool,
      getActiveMedia,
      getActiveWhisperModel,
      getApiKeys,
      getDeepgramApiKey,
      getDeepgramApiKeys,
      getGeminiApiKey,
      getActiveGeminiModel,
      getFileSignature,
      openFilePicker,
      showMissingApiStatus,
      beginProgress,
      setProgress,
      getActiveAbortCtrl,
      setActiveAbortCtrl,
      getCachedWhisper,
      setCachedWhisper,
      getCachedPartialChunks,
      setCachedPartialChunks,
      getCues,
      setCues,
      setLiveOriginalCues,
      setLiveDualCues,
      getDualSubEnabled,
      getDualSubLang,
      setCurrentFileName,
      refreshAllExports,
      setupPlayer,
      updateSubtitleFrame,
      updateButtonLabel,
      onGenerationComplete,
      generateVideoAiInsights,
      requestWakeLock,
      releaseWakeLock,
      formatTime,
      t: tArg,
      syncForegroundStatus
    } = deps;

    const t = typeof tArg === 'function'
      ? tArg
      : (key, vars) => (root.i18n && typeof root.i18n.t === 'function' ? root.i18n.t(key, vars) : key);

    const setStatus = (text, pct) => {
      if (statusEl) statusEl.innerText = text;
      if (pct !== undefined) {
        setProgress(pct);
      } else if (typeof syncForegroundStatus === 'function') {
        syncForegroundStatus(text);
      }
    };

    const getBatchConcurrency = () => {
      const dgLen = typeof getDeepgramApiKeys === 'function' ? getDeepgramApiKeys().length : 0;
      const keyCount = Math.max(1, getApiKeys().length, dgLen);
      return Math.min(10, Math.max(BATCH_1024_CONCURRENCY, keyCount * 3));
    };
    const getProgressiveConcurrency = () => {
      const dgLen = typeof getDeepgramApiKeys === 'function' ? getDeepgramApiKeys().length : 0;
      const keyCount = Math.max(1, getApiKeys().length, dgLen);
      return Math.min(8, Math.max(3, keyCount * 3));
    };
    const getTranslateConcurrency = () => Math.min(10, Math.max(3, Math.max(1, getApiKeys().length) * 3));

    let streamTranslatedChunks = 0;
    let updateStreamProgress = () => {};

    function markStreamChunkTranslated() {
      streamTranslatedChunks++;
      updateStreamProgress();
    }

    function cancelActiveGeneration() {
      const ctrl = getActiveAbortCtrl();
      if (!ctrl) return false;
      try { ctrl.abort(); } catch (_) {}
      const lw = localWhisperMod || (window.SubLyter && (window.SubLyter.tinyasr || window.SubLyter.localWhisper));
      if (lw && typeof lw.cancelActive === 'function') {
        try { lw.cancelActive(); } catch (e) { diag.logWarn('cancel.tinyasr', e); }
      }
      const b = bridgeMod.getBridge();
      if (b) {
        try { if (typeof b.cancelNativeAudioExtraction === 'function') b.cancelNativeAudioExtraction(); } catch (e) { diag.logWarn('cancel.extract', e); }
        try { if (typeof b.clearAudioCache === 'function') b.clearAudioCache(); } catch (e) { diag.logWarn('cancel.cache', e); }
        try { if (typeof b.stopForegroundService === 'function') b.stopForegroundService(); } catch (e) { diag.logWarn('cancel.fg', e); }
      }
      return true;
    }

    async function generateSubtitles() {
      if (getActiveAbortCtrl()) {
        cancelActiveGeneration();
        setStatus(t('status.cancelled'), null);
        return;
      }

      const file = getActiveMedia();
      if (!file) {
        setStatus(t('status.selectFile'));
        if (typeof openFilePicker === 'function') openFilePicker();
        return;
      }

      const model = getActiveWhisperModel();
      const targetLang = translateLangEl.value;
      const fileSig = getFileSignature(file);
      const langCode = subtitlesMod.LANG_CODES[targetLang] || '';
      const cachedWhisper = getCachedWhisper();

      if (
        file &&
        cachedWhisper.fileSig === fileSig &&
        cachedWhisper.model === model &&
        cachedWhisper.rawSegments.length &&
        cachedWhisper.activeLang === targetLang
      ) {
        await generateVideoAiInsights();
        return;
      }

      const keys = getApiKeys();
      const dgMod = deepgramMod || (window.SubLyter && window.SubLyter.deepgram);
      const isDeepgramModel = Boolean(dgMod && dgMod.isDeepgramModel(model));
      const deepgramKey = typeof getDeepgramApiKey === 'function' ? String(getDeepgramApiKey() || '').trim() : '';
      const geminiKey = typeof getGeminiApiKey === 'function' ? String(getGeminiApiKey() || '').trim() : '';
      const geminiModel = typeof getActiveGeminiModel === 'function' ? getActiveGeminiModel() : 'gemini-2.5-flash';
      const customPrompt = whisperPromptEl.value.trim();
      const lwMod = localWhisperMod || (window.SubLyter && (window.SubLyter.tinyasr || window.SubLyter.localWhisper));
      const isLocalModel = Boolean(lwMod && (typeof lwMod.isLocalModel === 'function' ? lwMod.isLocalModel(model) : lwMod.isLocalWhisperModel(model)));
      const tinyasrSession = { lockedLang: null, lockedPack: null };
      let useTinyAsrWordSync = false;
      let downloadedSyncPacks = [];
      if (
        !isLocalModel &&
        !isDeepgramModel &&
        (!tinyAsrSyncToggleEl || tinyAsrSyncToggleEl.checked) &&
        lwMod &&
        typeof lwMod.getDownloadedPacks === 'function' &&
        typeof subtitlesMod.alignGroqWithTinyAsr === 'function'
      ) {
        try {
          const dlPacks = await lwMod.getDownloadedPacks();
          downloadedSyncPacks = Array.isArray(dlPacks) ? dlPacks : [];
          useTinyAsrWordSync = downloadedSyncPacks.length > 0;
        } catch (e) {
          diag.logWarn('pipeline.tinyAsrSyncCheck', e);
        }
      }
      const tinySyncGlossaryTerms = new Set();
      const baseLangCode = (code) => String(code || '').trim().toLowerCase().split(/[-_]/)[0];
      const langCodesMapLower = {};
      if (subtitlesMod && subtitlesMod.LANG_CODES) {
        for (const [langName, langCode] of Object.entries(subtitlesMod.LANG_CODES)) {
          langCodesMapLower[langName.toLowerCase()] = String(langCode || '').trim();
        }
      }
      const resolveTinyAsrLangFromGroq = (groqLang) => {
        const raw = String(groqLang || '').trim().toLowerCase();
        if (!raw || !downloadedSyncPacks.length || !lwMod || !Array.isArray(lwMod.PACKS)) return null;
        const mapped = langCodesMapLower[raw] || raw;
        const targetBase = baseLangCode(mapped);
        if (!targetBase) return null;
        for (const packFile of downloadedSyncPacks) {
          const pack = lwMod.PACKS.find((p) => p && p.file === packFile);
          if (!pack || !Array.isArray(pack.langs)) continue;
          const exact = pack.langs.find((l) => String(l).toLowerCase() === mapped);
          if (exact) return { pack: pack.file, lang: exact };
          const byBase = pack.langs.find((l) => baseLangCode(l) === targetBase);
          if (byBase) return { pack: pack.file, lang: byBase };
        }
        return null;
      };
      const buildTinyAsrGlossary = () => {
        const parts = [];
        if (customPrompt) parts.push(customPrompt);
        if (tinySyncGlossaryTerms.size > 0) {
          parts.push(Array.from(tinySyncGlossaryTerms).join(', '));
        }
        const joined = parts.join(', ').trim();
        return joined.length > 220 ? joined.slice(-220).replace(/^[^,\s]*,\s*/, '') : joined;
      };
      const syncTinyAsrSessionFromGroq = (groqRes, tinyRes, aligned) => {
        if (!groqRes) return;
        const resolved = resolveTinyAsrLangFromGroq(groqRes.language);
        if (resolved) {
          const tinyLangMismatch = Boolean(
            tinyRes &&
            tinyRes.language &&
            baseLangCode(tinyRes.language) !== baseLangCode(resolved.lang)
          );
          if (!tinyasrSession.lockedLang || (!(aligned && aligned.aligned) && tinyLangMismatch)) {
            tinyasrSession.lockedLang = resolved.lang;
            tinyasrSession.lockedPack = resolved.pack;
          }
        }
        if (Array.isArray(groqRes.segments)) {
          for (const seg of groqRes.segments) {
            const tokens = String((seg && seg.text) || '').split(/\s+/);
            for (const rawTok of tokens) {
              if (tinySyncGlossaryTerms.size >= 24) break;
              const cleaned = rawTok.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}-]+$/gu, '');
              if (cleaned.length < 4 || cleaned.length > 28) continue;
              const isCapitalized = /^\p{Lu}/u.test(cleaned);
              const isLongTerm = cleaned.length >= 10 || /[A-Z].*[A-Z]/.test(cleaned) || /[a-z][A-Z]/.test(cleaned);
              if (isCapitalized || isLongTerm) {
                tinySyncGlossaryTerms.add(cleaned);
              }
            }
            if (tinySyncGlossaryTerms.size >= 24) break;
          }
        }
      };
      const TINYASR_SYNC_TIMEOUT_MS = 12000;
      const awaitGroqWithTinyTimeout = async (groqPromise, tinyPromise, onTimeout, timeoutMs = TINYASR_SYNC_TIMEOUT_MS, signal = null) => {
        const groqRes = await groqPromise;
        let timerId = null;
        let abortHandler = null;
        let timedOut = false;
        const timeoutPromise = new Promise((resolve) => {
          timerId = setTimeout(() => {
            timedOut = true;
            if (typeof onTimeout === 'function') onTimeout();
            diag.logWarn('pipeline.tinyAsrSyncTimeout', `TinyASR sync exceeded ${timeoutMs}ms; falling back to Groq timings`);
            resolve(null);
          }, timeoutMs);
          if (signal && typeof signal.addEventListener === 'function') {
            if (signal.aborted) {
              clearTimeout(timerId);
              timerId = null;
              resolve(null);
              return;
            }
            abortHandler = () => {
              if (timerId !== null) {
                clearTimeout(timerId);
                timerId = null;
              }
              resolve(null);
            };
            signal.addEventListener('abort', abortHandler, { once: true });
          }
        });
        let tinyRes = null;
        try {
          tinyRes = await Promise.race([tinyPromise, timeoutPromise]);
        } finally {
          if (timerId !== null) {
            clearTimeout(timerId);
            timerId = null;
          }
          if (abortHandler && signal && typeof signal.removeEventListener === 'function') {
            signal.removeEventListener('abort', abortHandler);
          }
        }
        return { groqRes, tinyRes: timedOut ? null : tinyRes, timedOut };
      };
      let tinySyncQueue = Promise.resolve();
      const enqueueTinyAsrSync = (taskFn) => {
        const next = tinySyncQueue.then(
          () => taskFn(),
          () => taskFn()
        );
        tinySyncQueue = next.catch(() => null);
        return next;
      };

      const hasYtSource = file.linkKind === 'youtube' && Boolean(file.youtubeId);
      if (!hasYtSource) {
        if (isDeepgramModel && !deepgramKey) {
          showMissingApiStatus(true, 'deepgram');
          return;
        }
        if (!isDeepgramModel && !isLocalModel && !keys.length) {
          showMissingApiStatus(true, 'groq');
          return;
        }
      }
      if (Boolean(targetLang) && !keys.length && !geminiKey) {
        showMissingApiStatus(true, 'groq');
        return;
      }

      const myAbortCtrl = new AbortController();
      setActiveAbortCtrl(myAbortCtrl);
      const signal = myAbortCtrl.signal;
      beginProgress();
      if (typeof requestWakeLock === 'function') {
        try { await requestWakeLock(); } catch (_) {}
      }
      streamTranslatedChunks = 0;
      updateStreamProgress = () => {};

      btn.classList.add('cancel-mode');
      btn.innerText = t('btn.cancel');
      actionRow.style.display = 'none';
      vttPanel.classList.add('hidden');
      openBtn.innerText = t('btn.text');
      const bridge = bridgeMod.getBridge();
      if (bridge) {
        try {
          if (typeof bridge.startForegroundServiceLocalized === 'function') {
            bridge.startForegroundServiceLocalized(t('status.generating'), t('notif.cancel'));
          } else if (typeof bridge.startForegroundService === 'function') {
            bridge.startForegroundService(t('status.generating'));
          }
        } catch (e) { diag.logWarn('gen.fgStart', e); }
      }
      setStatus(t('status.generating'), 5);

      setCurrentFileName(file.name.replace(/\.[^/.]+$/, '') + (langCode ? `_${langCode}` : ''));
      const isBatchMode = Boolean(genModeEl && genModeEl.value === 'all');
      const progressiveChunkSec = (!isLocalModel && !isDeepgramModel) ? 90 : 60;
      const startFromSec = (Number(videoEl.currentTime) || 0) >= 30 ? Number(videoEl.currentTime) : 0;
      let generationDoneForHistory = false;

      let estimatedTotalChunks = 0;
      try {
        let durationSec = Number(videoEl.duration) || 0;
        if (!durationSec && bridge && typeof bridge.getDuration === 'function') {
          durationSec = Number(bridge.getDuration()) || 0;
        }
        if (durationSec > startFromSec) {
          const remSec = durationSec - startFromSec;
          if (isBatchMode) {
            estimatedTotalChunks = Math.max(1, Math.ceil(remSec / 294));
          } else {
            estimatedTotalChunks = Math.max(1, Math.ceil(remSec / Math.max(20, progressiveChunkSec - 4)));
          }
        }
      } catch (e) {
        diag.logWarn('gen.estimate', e);
      }

      if (bridge && typeof bridge.startForegroundService === 'function' && statusEl && !statusEl.innerText) {
        try { bridge.startForegroundService(t('status.generating')); } catch (e) { diag.logWarn('gen.fgStart', e); }
      }

      if (typeof setLiveOriginalCues === 'function') setLiveOriginalCues([]);
      if (typeof setLiveDualCues === 'function') setLiveDualCues([]);
      let totalChunks = 0;
      const pipelineTranslatedCuesMap = new Map();
      const pipelineDualCuesMap = new Map();
      const dualEnabled = typeof getDualSubEnabled === 'function' && getDualSubEnabled();
      const configuredDualLang = typeof getDualSubLang === 'function' ? (getDualSubLang() || 'original') : 'original';
      const activeSecondDualLang = (
        dualEnabled &&
        configuredDualLang &&
        configuredDualLang !== 'original' &&
        configuredDualLang !== targetLang &&
        (keys.length > 0 || Boolean(geminiKey))
      ) ? configuredDualLang : '';
      const chunkIndicesWithSpeech = new Set();
      const smartSplitEnabled = Boolean(smartSplitToggleEl && smartSplitToggleEl.checked);
      let lastPartialSaveAt = 0;
      let partialSavedCount = 0;
      const maybeSavePartialChunks = (completedChunksObj) => {
        if (isBatchMode || startFromSec !== 0 || generationDoneForHistory || signal.aborted) return;
        partialSavedCount++;
        const now = Date.now();
        if (partialSavedCount > 1 && (partialSavedCount % 3 !== 0) && (now - lastPartialSaveAt < 6000)) {
          return;
        }
        lastPartialSaveAt = now;
        storageMod.saveProjectToHistory({
          fileSig,
          fileName: file.name,
          fileSize: file.size,
          fileUri: file.uri || (bridge && typeof bridge.getStoredMediaUri === 'function' ? bridge.getStoredMediaUri() : '') || '',
          fileMime: file.type || '',
          isStream: Boolean(file.isStream),
          linkKind: file.linkKind || '',
          youtubeId: file.youtubeId || '',
          vimeoId: file.vimeoId || '',
          resolvedUrl: file.resolvedUrl || '',
          audioUrl: file.audioUrl || '',
          embedUrl: file.embedUrl || '',
          isPortrait: Boolean(file.isPortrait),
          width: Number(file.width) || 0,
          height: Number(file.height) || 0,
          httpHeaders: file.httpHeaders || null,
          updatedAt: now,
          model,
          isComplete: false,
          partialChunks: { ...completedChunksObj }
        });
      };
      const groqCtx = {
        keyPool,
        t,
        onStatus: (txt) => setStatus(txt),
        hallucinationFilter: Boolean(hallucinationFilterEl && hallucinationFilterEl.checked),
        primaryModel: (llmModelEl && llmModelEl.value) || 'llama-3.3-70b-versatile',
        mediaTitle: (file && file.name ? String(file.name).replace(/\.[^/.]+$/, '') : ''),
        geminiKey,
        geminiModel,
        skipNormalize: isBatchMode,
        setProgress
      };

      let generationCompletedOk = false;
      try {
        if (cachedWhisper.fileSig !== fileSig || cachedWhisper.model !== model || !cachedWhisper.rawSegments.length || startFromSec > 0) {
          let allSegments = [];
          let allWords = [];
          let usedEmbeddedSubtitles = false;

          if (file.youtubeId && startFromSec === 0) {
            setStatus(t('status.ytLoadingCaptions'), 15);
            try {
              const ytRaw = bridge
                ? await bridgeMod.callNativeAsync('requestYouTubeSubtitlesAsync', null, 20000, file.youtubeId)
                : null;
              const ytCap = ytRaw ? JSON.parse(ytRaw) : null;
              if (ytCap && ytCap.ok && Array.isArray(ytCap.segments) && ytCap.segments.length) {
                ytCap.segments.forEach((s) => {
                  if (s && s.text) {
                    const item = { start: Number(s.start) || 0, end: Number(s.end) || 0, text: String(s.text).trim() };
                    if (Array.isArray(s.words) && s.words.length) item.words = s.words;
                    allSegments.push(item);
                  }
                });
                if (Array.isArray(ytCap.words)) {
                  ytCap.words.forEach((w) => {
                    if (w && w.word) allWords.push(w);
                  });
                }
                if (allSegments.length) {
                  usedEmbeddedSubtitles = true;
                  setStatus(t('status.ytCaptionsLoaded', { n: allSegments.length }), 50);
                }
              } else if (!file.audioUrl && ytCap && ytCap.audioStreamUrl && bridge) {
                const hdrs = ytCap.audioHeaders ? JSON.stringify(ytCap.audioHeaders) : '';
                if (file.linkKind !== 'youtube' && file.resolvedUrl && typeof bridge.setMediaUriWithHeadersAndAudio === 'function') {
                  bridge.setMediaUriWithHeadersAndAudio(
                    file.resolvedUrl,
                    file.type || 'video/mp4',
                    hdrs,
                    ytCap.audioStreamUrl
                  );
                } else if (typeof bridge.setMediaUriWithHeaders === 'function') {
                  bridge.setMediaUriWithHeaders(ytCap.audioStreamUrl, 'audio/mp4', hdrs);
                } else if (typeof bridge.setMediaUri === 'function') {
                  bridge.setMediaUri(ytCap.audioStreamUrl, 'audio/mp4');
                }
              }
            } catch (e) {
              diag.logWarn('gen.ytCaptions', e);
              if (!bridge || !bridge.hasNativeVideo()) {
                throw e;
              }
            }

            if (!usedEmbeddedSubtitles) {
              if (!bridge || !bridge.hasNativeVideo()) {
                throw new Error(t('status.ytNoCaptions'));
              }
              if (isDeepgramModel && !deepgramKey) {
                throw new Error(t('status.missingDeepgramKey'));
              }
              if (!isDeepgramModel && !isLocalModel && !keys.length) {
                throw new Error(t('status.missingApiGen'));
              }
            }
          }

          if (
            !usedEmbeddedSubtitles &&
            Array.isArray(file.preloadedCaptions) &&
            file.preloadedCaptions.length &&
            startFromSec === 0
          ) {
            file.preloadedCaptions.forEach((s) => {
              if (s && s.text) {
                allSegments.push({ start: Number(s.start) || 0, end: Number(s.end) || 0, text: String(s.text).trim() });
              }
            });
            if (allSegments.length) {
              usedEmbeddedSubtitles = true;
              setStatus(t('status.embeddedExtracted', { n: allSegments.length }), 50);
            }
          }

          if (
            !usedEmbeddedSubtitles &&
            !isLocalModel &&
            !isBatchMode &&
            !file.isStream &&
            startFromSec === 0 &&
            bridge &&
            (typeof bridge.requestEmbeddedSubtitlesAsync === 'function' || typeof bridge.extractEmbeddedSubtitleSegmentsJson === 'function') &&
            bridge.hasNativeVideo()
          ) {
            try {
              const embRaw = await bridgeMod.callNativeAsync('requestEmbeddedSubtitlesAsync', 'extractEmbeddedSubtitleSegmentsJson', 10000);
              const embSegs = JSON.parse(embRaw || '[]');
              if (Array.isArray(embSegs) && embSegs.length >= 5) {
                embSegs.forEach((s) => {
                  if (s && s.text) {
                    allSegments.push({ start: Number(s.start) || 0, end: Number(s.end) || 0, text: String(s.text).trim() });
                  }
                });
                if (allSegments.length >= 5) {
                  usedEmbeddedSubtitles = true;
                  setStatus(t('status.embeddedExtracted', { n: allSegments.length }), 50);
                }
              }
            } catch (e) {
              diag.logWarn('gen.embeddedSubs', e);
            }
          }

          if (!usedEmbeddedSubtitles) {
            if (file.linkKind === 'embed' && (!bridge || !bridge.hasNativeVideo())) {
              throw new Error(t('status.embedNoAudioStream'));
            }
            if (isLocalModel && !(await lwMod.isModelDownloaded(model))) {
              setStatus(t('status.downloadingModel', { model }));
              await lwMod.downloadModel(model, {
                signal,
                onProgress: (ev) => {
                  const pct = Number(ev && (ev.percent != null ? ev.percent : ev.pct)) || 0;
                  if (!signal.aborted && statusEl) {
                    setStatus(
                      t('status.downloadingModelPct', { model, pct }),
                      Math.min(40, 5 + Math.round((pct / 100) * 35))
                    );
                  }
                }
              });
              if (signal.aborted) throw new Error('Cancelled by user.');
            }

            const cachedPartial = getCachedPartialChunks();
            const resumeChunks = (!startFromSec && cachedPartial.fileSig === fileSig && cachedPartial.model === model && cachedPartial.chunks)
              ? cachedPartial.chunks
              : {};
            const completedChunksObj = {};
            const isExtOrStream = Boolean(file.isExternalMedia) || Boolean(file.isStream);
            const hasNativeCompressed = Boolean(
              bridge &&
              typeof bridge.startNativeAudioExtractionCompressed === 'function' &&
              (typeof bridge.readChunkBase64 === 'function' || typeof fetch === 'function') &&
              bridge.hasNativeVideo()
            );
            const useNativeAacForGroq = Boolean(
              !isLocalModel &&
              !isDeepgramModel &&
              !file.isStream &&
              hasNativeCompressed
            );
            const shouldCompress = (isLocalModel || useNativeAacForGroq)
              ? true
              : (isBatchMode
                ? (isExtOrStream || file.size > 24 * 1024 * 1024 || (fastAudioCompressEl.checked && file.size > 14 * 1024 * 1024))
                : (isExtOrStream || file.size > 24 * 1024 * 1024 || fastAudioCompressEl.checked));
            const canUseNativeExtractor = Boolean(
              shouldCompress &&
              bridge &&
              typeof bridge.startNativeAudioExtraction === 'function' &&
              (typeof bridge.readChunkBase64 === 'function' || typeof fetch === 'function') &&
              bridge.hasNativeVideo()
            );
            const preferNativeFirst = canUseNativeExtractor && (isExtOrStream || isLocalModel || !isBatchMode || useNativeAacForGroq);
            const dgCtx = {
              keyPool: dgKeyPool,
              apiKey: deepgramKey,
              onStatus: (txt) => setStatus(txt),
              t,
              skipNormalize: isBatchMode
            };

            const streamingTranslate = !isBatchMode && !useNativeAacForGroq && Boolean(targetLang && (keys.length > 0 || Boolean(geminiKey)) && !(cachedWhisper.translations && cachedWhisper.translations[targetLang]));
            const liveSecondDualLang = (!isBatchMode && !useNativeAacForGroq && activeSecondDualLang && !(cachedWhisper.translations && cachedWhisper.translations[activeSecondDualLang]))
              ? activeSecondDualLang
              : '';
            const livePipeline = createLivePipeline({
              file,
              isBatchMode: isBatchMode,
              signal,
              streamingTranslate,
              targetLang,
              dualLang: liveSecondDualLang,
              smartSplitEnabled,
              pipelineTranslatedCuesMap,
              pipelineDualCuesMap,
              setCues,
              onLiveOriginalCues: setLiveOriginalCues,
              onLiveDualCues: setLiveDualCues,
              setStatus,
              t,
              onLivePublish: (f, isFirstStart) => {
                if (isFirstStart) {
                  setupPlayer(f);
                  setStatus(t('status.firstSubsReady'));
                  if (autoPlayToggle.checked) videoEl.play().catch(() => {});
                }
                refreshAllExports();
                updateSubtitleFrame();
              },
              onStreamTranslated: markStreamChunkTranslated,
              groqCtx
            });

            const runNativeExtractorFlow = async () => {
              if (isLocalModel) {
                setStatus(t('status.offlineExtracting', { model }));
              } else if (useNativeAacForGroq) {
                setStatus(
                  startFromSec > 0
                    ? t('status.preparingAudioFrom', { from: formatTime(startFromSec) })
                    : t('status.preparingAudio')
                );
              } else if (isBatchMode) {
                setStatus(
                  startFromSec > 0
                    ? t('status.extractingAllFrom', { from: formatTime(startFromSec) })
                    : t('status.extractingAll')
                );
              } else {
                setStatus(
                  startFromSec > 0
                    ? t('status.extractingProgFrom', { from: formatTime(startFromSec) })
                    : t('status.extractingProg')
                );
              }

              const incomingQueue = [];
              const nativeOrderedResults = [];
              let nativeExtractionFinished = false;
              let nativeError = null;
              let totalChunksSeen = 0;
              let completedChunks = 0;
              const chunkWaiters = [];

              const updateNativeProgress = (recognitionDone) => {
                const total = Math.max(1, estimatedTotalChunks, totalChunksSeen, recognitionDone);
                if (streamingTranslate) {
                  const units = Math.min(recognitionDone + streamTranslatedChunks, total * 2);
                  setProgress(5 + Math.round((units / (total * 2)) * 93));
                } else {
                  setProgress(5 + Math.round((Math.min(recognitionDone, total) / total) * 50));
                }
              };
              updateStreamProgress = () => updateNativeProgress(completedChunks);

              const notifyWaiters = () => {
                if (nativeError || nativeExtractionFinished) {
                  while (chunkWaiters.length > 0) {
                    const w = chunkWaiters.shift();
                    if (w) w();
                  }
                  return;
                }
                while (chunkWaiters.length > 0 && incomingQueue.length > 0) {
                  const w = chunkWaiters.shift();
                  if (w) w();
                }
              };

              window.__onNativeExtractProgress = (pct, curSec, totalSec, phase) => {
                if (signal.aborted) return;
                const clampedPct = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
                const barPct = 5 + Math.round((clampedPct / 100) * 37);
                if (phase === 'remux') {
                  setStatus(t('status.remuxingAudioPct', { pct: clampedPct }), barPct);
                } else if (Number(totalSec) > 0) {
                  setStatus(
                    t('status.compressingAudioTimePct', {
                      pct: clampedPct,
                      cur: formatTime(Number(curSec) || 0),
                      total: formatTime(Number(totalSec))
                    }),
                    barPct
                  );
                } else {
                  setStatus(t('status.compressingAudioPct', { pct: clampedPct }), barPct);
                }
              };

              window.__onNativeChunkReady = (chunkObj, isLast) => {
                incomingQueue.push({ chunkObj, isLast });
                if (incomingQueue.length > 1) {
                  incomingQueue.sort((a, b) => a.chunkObj.index - b.chunkObj.index);
                }
                totalChunksSeen = Math.max(totalChunksSeen, chunkObj.index + 1);
                totalChunks = totalChunksSeen;
                if (isLast) nativeExtractionFinished = true;
                notifyWaiters();
              };

              window.__onNativeChunkDone = (count) => {
                nativeExtractionFinished = true;
                if (typeof count === 'number' && count > 0) {
                  totalChunksSeen = Math.max(totalChunksSeen, count);
                  totalChunks = totalChunksSeen;
                }
                notifyWaiters();
              };

              window.__onNativeChunkError = (errMsg) => {
                nativeError = new Error(errMsg || 'Native audio extraction error');
                nativeExtractionFinished = true;
                notifyWaiters();
              };

              const onSignalAbort = () => {
                if (bridge && typeof bridge.cancelNativeAudioExtraction === 'function') {
                  try { bridge.cancelNativeAudioExtraction(); } catch (e) { diag.logWarn('pipeline.abortCancel', e); }
                }
                notifyWaiters();
              };
              signal.addEventListener('abort', onSignalAbort, { once: true });

              if (bridge && typeof bridge.clearAudioCache === 'function') {
                try { bridge.clearAudioCache(); } catch (e) { diag.logWarn('pipeline.clearCache', e); }
              }

              const nativeBatchFlag = !isLocalModel && isBatchMode;
              const startedOk = (isLocalModel && typeof bridge.startNativeAudioExtractionLinear === 'function')
                ? bridge.startNativeAudioExtractionLinear(startFromSec)
                : ((useNativeAacForGroq && typeof bridge.startNativeAudioExtractionCompressed === 'function')
                  ? bridge.startNativeAudioExtractionCompressed(startFromSec, nativeBatchFlag, true)
                  : ((typeof bridge.startNativeAudioExtractionTimed === 'function')
                    ? bridge.startNativeAudioExtractionTimed(startFromSec, nativeBatchFlag, progressiveChunkSec)
                    : ((typeof bridge.startNativeAudioExtractionMode === 'function')
                      ? bridge.startNativeAudioExtractionMode(startFromSec, nativeBatchFlag)
                      : ((typeof bridge.startNativeAudioExtractionFrom === 'function')
                        ? bridge.startNativeAudioExtractionFrom(startFromSec)
                        : bridge.startNativeAudioExtraction()))));
              if (!startedOk) {
                throw new Error('Failed to start native audio extractor');
              }

              const getNextIncomingChunk = async () => {
                while (true) {
                  if (signal.aborted) throw new Error('Cancelled by user.');
                  if (nativeError) throw nativeError;
                  if (incomingQueue.length > 0) return incomingQueue.shift();
                  if (nativeExtractionFinished) return null;
                  await new Promise((resolve) => chunkWaiters.push(resolve));
                }
              };

              const processSingleChunk = async (chunkItem) => {
                if (signal.aborted) throw new Error('Cancelled by user.');
                const { chunkObj } = chunkItem;
                const cachedChunk = resumeChunks[String(chunkObj.index)] || null;
                let r;
                if (cachedChunk && Array.isArray(cachedChunk.segments)) {
                  if (bridge && typeof bridge.deleteChunkFile === 'function' && chunkObj.path) {
                    try { bridge.deleteChunkFile(chunkObj.path); } catch (e) { diag.logWarn('pipeline.deleteChunk', e); }
                  }
                  r = { segments: cachedChunk.segments, words: cachedChunk.words || [] };
                } else {
                  if (isLocalModel && typeof lwMod.canTranscribeNativeChunk === 'function' && lwMod.canTranscribeNativeChunk()) {
                    r = await lwMod.transcribeChunk(model, chunkObj, {
                      signal,
                      glossary: customPrompt,
                      session: tinyasrSession
                    });
                  } else {
                    const isM4aChunk = Boolean(
                      chunkObj && (
                        chunkObj.mime === 'audio/mp4' ||
                        /\.m4a$/i.test(String(chunkObj.fileName || chunkObj.path || ''))
                      )
                    );
                    const canNativeTinySync = Boolean(
                      useTinyAsrWordSync &&
                      !isLocalModel &&
                      !isDeepgramModel &&
                      !isM4aChunk &&
                      chunkObj &&
                      chunkObj.path &&
                      typeof lwMod.canTranscribeNativeChunk === 'function' &&
                      lwMod.canTranscribeNativeChunk()
                    );
                    const wavBlob = await bridgeMod.loadChunkBlob(bridge, chunkObj, { keepFile: canNativeTinySync });
                    if (!wavBlob) {
                      if (canNativeTinySync && bridge && typeof bridge.deleteChunkFile === 'function') {
                        try { bridge.deleteChunkFile(chunkObj.path); } catch (_) {}
                      }
                      throw new Error(`Failed to read chunk ${chunkObj.index}`);
                    }
                    if (isLocalModel) {
                      r = await lwMod.transcribeBlob(model, wavBlob, {
                        signal,
                        glossary: customPrompt,
                        session: tinyasrSession
                      });
                    } else if (isDeepgramModel) {
                      const chunkPeak = typeof chunkObj.peak === 'number' ? chunkObj.peak : undefined;
                      r = await dgMod.sendToDeepgram(
                        wavBlob,
                        chunkObj.fileName || `chunk_${chunkObj.index}.wav`,
                        model,
                        signal,
                        chunkPeak !== undefined ? Object.assign({}, dgCtx, { chunkPeak }) : dgCtx
                      );
                    } else {
                      const chunkPeak = typeof chunkObj.peak === 'number' ? chunkObj.peak : undefined;
                      const groqFileName = chunkObj.fileName || `chunk_${chunkObj.index}.${isM4aChunk ? 'm4a' : 'wav'}`;
                      if (isM4aChunk) {
                        const sizeMb = (wavBlob.size / (1024 * 1024)).toFixed(1);
                        setStatus(t('status.uploadingAudioSize', { mb: sizeMb }), 46);
                      }
                      const reqGroqCtx = Object.assign(
                        {},
                        groqCtx,
                        chunkPeak !== undefined ? { chunkPeak } : {},
                        isM4aChunk ? { skipNormalize: true, timeoutMs: 180000 } : {}
                      );
                      const groqPromise = groqMod.sendToGroq(
                        wavBlob,
                        groqFileName,
                        model,
                        customPrompt,
                        signal,
                        reqGroqCtx
                      );
                      if (useTinyAsrWordSync && !isM4aChunk) {
                        const syncGlossary = buildTinyAsrGlossary();
                        let skippedByTimeout = false;
                        const tinyPromise = enqueueTinyAsrSync(async () => {
                          if (signal.aborted || skippedByTimeout) return null;
                          try {
                            if (canNativeTinySync) {
                              return await lwMod.transcribeChunk('local-tinyasr', chunkObj, {
                                signal,
                                glossary: syncGlossary,
                                session: tinyasrSession,
                                keepFile: true
                              });
                            }
                            return await lwMod.transcribeBlob('local-tinyasr', wavBlob, {
                              signal,
                              glossary: syncGlossary,
                              session: tinyasrSession
                            });
                          } catch (syncErr) {
                            diag.logWarn('pipeline.tinyAsrSync', syncErr);
                            return null;
                          }
                        });
                        if (canNativeTinySync && bridge && typeof bridge.deleteChunkFile === 'function') {
                          tinyPromise.finally(() => {
                            try { bridge.deleteChunkFile(chunkObj.path); } catch (_) {}
                          });
                        }
                        try {
                          const { groqRes, tinyRes } = await awaitGroqWithTinyTimeout(
                            groqPromise,
                            tinyPromise,
                            () => {
                              skippedByTimeout = true;
                              if (lwMod && typeof lwMod.cancelActive === 'function') {
                                try { lwMod.cancelActive(); } catch (_) {}
                              }
                            },
                            TINYASR_SYNC_TIMEOUT_MS,
                            signal
                          );
                          r = groqRes;
                          let aligned = null;
                          if (tinyRes && Array.isArray(tinyRes.words) && tinyRes.words.length) {
                            aligned = subtitlesMod.alignGroqWithTinyAsr(groqRes, tinyRes.words);
                            if (aligned && aligned.aligned) {
                              r = Object.assign({}, groqRes, { segments: aligned.segments, words: aligned.words });
                            }
                          }
                          syncTinyAsrSessionFromGroq(groqRes, tinyRes, aligned);
                        } catch (groqErr) {
                          skippedByTimeout = true;
                          throw groqErr;
                        }
                      } else {
                        r = await groqPromise;
                      }
                    }
                  }
                }

                completedChunks++;
                const startSec = chunkObj.pos !== undefined ? chunkObj.pos : chunkObj.startSec;
                const endSec = chunkObj.chunkEnd !== undefined ? chunkObj.chunkEnd : chunkObj.endSec;
                const cutoffSec = chunkObj.cutoff !== undefined ? chunkObj.cutoff : chunkObj.cutoffSec;
                const nextCutoffSec = chunkObj.nextCutoff !== undefined ? chunkObj.nextCutoff : chunkObj.nextCutoffSec;

                if (useNativeAacForGroq && completedChunks === 1 && nativeExtractionFinished) {
                  setStatus(t('status.transcribedSingle'), targetLang ? 54 : 90);
                } else {
                  setStatus(
                    isLocalModel
                      ? t('status.offlineProgress', { done: completedChunks, start: Math.round(startSec), end: Math.round(endSec) })
                      : t('status.transcribedChunks', { done: completedChunks, start: Math.round(startSec), end: Math.round(endSec) })
                  );
                  updateNativeProgress(completedChunks);
                }

                const resItem = {
                  index: chunkObj.index,
                  pos: startSec,
                  cutoff: cutoffSec,
                  nextCutoff: nextCutoffSec,
                  segments: r.segments || [],
                  words: r.words || []
                };

                completedChunksObj[String(chunkObj.index)] = {
                  pos: startSec,
                  cutoff: cutoffSec,
                  nextCutoff: nextCutoffSec,
                  segments: resItem.segments,
                  words: resItem.words
                };
                if (resItem.segments.length > 0) chunkIndicesWithSpeech.add(chunkObj.index);
                maybeSavePartialChunks(completedChunksObj);

                nativeOrderedResults[chunkObj.index] = resItem;
                livePipeline.handleCompletedChunk(chunkObj.index, resItem);
                return resItem;
              };

              try {
                const workerCount = isLocalModel
                  ? 1
                  : (isBatchMode ? getBatchConcurrency() : getProgressiveConcurrency());
                const staggerMs = (isBatchMode || isLocalModel) ? 0 : 25;
                const workers = Array.from({ length: workerCount }, async (_, workerSlot) => {
                  if (staggerMs > 0 && workerSlot > 0) await groqMod.abortableDelay(workerSlot * staggerMs, signal);
                  while (true) {
                    const item = await getNextIncomingChunk();
                    if (!item) break;
                    await processSingleChunk(item);
                  }
                });
                await Promise.all(workers);
                if (nativeError) throw nativeError;
                if (signal.aborted) throw new Error('Cancelled by user.');
                await livePipeline.awaitPendingTranslations(statusEl);

                const merged = subtitlesMod.mergeChunkResults(nativeOrderedResults);
                allSegments = merged.allSegments;
                allWords = merged.allWords;
                nativeOrderedResults.length = 0;
              } finally {
                window.__onNativeExtractProgress = null;
                window.__onNativeChunkReady = null;
                window.__onNativeChunkDone = null;
                window.__onNativeChunkError = null;
                signal.removeEventListener('abort', onSignalAbort);
                if ((!nativeExtractionFinished || nativeError || signal.aborted) &&
                    bridge && typeof bridge.cancelNativeAudioExtraction === 'function') {
                  try { bridge.cancelNativeAudioExtraction(); } catch (e) { diag.logWarn('pipeline.finalNativeCancel', e); }
                }
                while (chunkWaiters.length > 0) {
                  const w = chunkWaiters.shift();
                  if (w) w();
                }
              }
            };

            if (preferNativeFirst) {
              await runNativeExtractorFlow();
            } else {
              // Точный механизм 1.0.24 ("All at once") / WebAudio + авто-откат на Native Extractor для неподдерживаемых кодеков
              let audioBuffer = null;
              let codecDecodeFailed = false;
              if (shouldCompress) {
                setStatus(
                  isLocalModel
                    ? t('status.offlineDecoding', { model })
                    : t('status.extractingAudio'),
                  10
                );
                let decodeCtx = null;
                try {
                  let ab = await file.arrayBuffer();
                  const targetRate = (!isLocalModel && isBatchMode) ? 12000 : 16000;
                  decodeCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: targetRate });
                  audioBuffer = await decodeCtx.decodeAudioData(ab);
                  ab = null;
                } catch (e) {
                  diag.logWarn('gen.webAudioDecode', e);
                  codecDecodeFailed = true;
                } finally {
                  if (decodeCtx && typeof decodeCtx.close === 'function') {
                    try { decodeCtx.close(); } catch (_) {}
                  }
                }
              }

              if (codecDecodeFailed && canUseNativeExtractor) {
                await runNativeExtractorFlow();
              } else if (codecDecodeFailed && !isDeepgramModel && file.size > 24 * 1024 * 1024) {
                throw new Error('Browser does not support this file codec (>24 MB). Convert to MP4/MP3.');
              } else if (isLocalModel) {
                if (!audioBuffer) throw new Error('Failed to decode audio for TinyASR.');
                if (signal.aborted) throw new Error('Cancelled by user.');
                setStatus(t('status.offlineTranscribing', { model }), 35);
                const monoData = extractMonoChannelData(audioBuffer);
                audioBuffer = null;
                const localRes = await lwMod.transcribeFloat32(model, monoData, {
                  signal,
                  glossary: customPrompt,
                  session: tinyasrSession,
                  onProgress: (ev) => {
                    const p = Number(ev && ev.percent) || 0;
                    if (!signal.aborted) setProgress(35 + Math.round((p / 100) * 55));
                  }
                });
                allSegments = localRes.segments || [];
                allWords = localRes.words || [];
              } else if (!audioBuffer) {
                if (isDeepgramModel) {
                  setStatus(t('status.deepgramUploading'), 25);
                  const r = await dgMod.sendToDeepgram(file, file.name, model, signal, Object.assign({}, dgCtx, { timeoutMs: 300000 }));
                  (r.segments || []).forEach((s) => {
                    const seg = { start: s.start, end: s.end, text: s.text };
                    if (typeof s.speaker === 'number') seg.speaker = s.speaker;
                    if (Array.isArray(s.words) && s.words.length) seg.words = s.words;
                    allSegments.push(seg);
                  });
                  (r.words || []).forEach((w) => {
                    const wordObj = { word: w.word, start: w.start, end: w.end };
                    if (typeof w.speaker === 'number') wordObj.speaker = w.speaker;
                    allWords.push(wordObj);
                  });
                } else {
                  setStatus(t('status.directUpload'), 25);
                  const r = await groqMod.sendToGroq(file, file.name, model, customPrompt, signal, groqCtx);
                  r.segments.forEach((s) => allSegments.push({ start: s.start, end: s.end, text: s.text }));
                  r.words.forEach((w) => allWords.push({ word: w.word, start: w.start, end: w.end }));
                }
              } else {
                if (signal.aborted) throw new Error('Cancelled by user.');
                const channelData = isBatchMode ? audioBuffer.getChannelData(0) : extractMonoChannelData(audioBuffer);
                const sampleRate = audioBuffer.sampleRate;
                const totalDuration = channelData.length / sampleRate;
                const effectiveStart = (startFromSec > 0 && startFromSec < totalDuration - 1) ? startFromSec : 0;
                const chunkDuration = isBatchMode ? 300 : progressiveChunkSec;
                const overlap = isBatchMode ? 6 : 4;
                const advance = chunkDuration - overlap;

                const chunkTasks = [];
                let pos = effectiveStart;
                let cutoff = effectiveStart;
                let c = 0;

                while (pos < totalDuration - 0.1) {
                  const chunkEnd = Math.min(pos + chunkDuration, totalDuration);
                  const isLast = chunkEnd >= totalDuration - 0.1;
                  const nextCutoff = isLast ? totalDuration + 10 : (pos + chunkDuration - overlap / 2);
                  const startSample = Math.floor(pos * sampleRate);
                  const endSample = Math.min(Math.floor(chunkEnd * sampleRate), channelData.length);
                  if (endSample - startSample >= sampleRate) {
                    chunkTasks.push({ index: c, pos, chunkEnd, cutoff, nextCutoff, startSample, endSample });
                  }
                  cutoff = nextCutoff;
                  pos += advance;
                  c++;
                }

                totalChunks = chunkTasks.length;
                let completedChunks = 0;
                const webConcurrency = isBatchMode ? getBatchConcurrency() : getProgressiveConcurrency();
                setStatus(
                  t('status.parallelUpload', {
                    streams: Math.min(webConcurrency, Math.max(1, totalChunks)),
                    total: totalChunks
                  }),
                  16
                );

                const updateWebProgress = (recognitionDone) => {
                  const total = Math.max(1, totalChunks, recognitionDone);
                  if (streamingTranslate) {
                    const units = Math.min(recognitionDone + streamTranslatedChunks, total * 2);
                    setProgress(5 + Math.round((units / (total * 2)) * 93));
                  } else {
                    setProgress(16 + Math.round((Math.min(recognitionDone, total) / total) * 42));
                  }
                };
                updateStreamProgress = () => updateWebProgress(completedChunks);

                const orderedResults = await groqMod.runWithConcurrency(
                  chunkTasks,
                  webConcurrency,
                  async (task, _taskIdx, workerSlot, isFirstForWorker) => {
                    if (signal.aborted) throw new Error('Cancelled by user.');
                    if (!isBatchMode && isFirstForWorker && workerSlot > 0) {
                      await groqMod.abortableDelay(workerSlot * 25, signal);
                    }
                    if (signal.aborted) throw new Error('Cancelled by user.');

                    const cachedChunk = resumeChunks[String(task.index)] || null;
                    let r;
                    if (cachedChunk && Array.isArray(cachedChunk.segments)) {
                      r = { segments: cachedChunk.segments, words: cachedChunk.words || [] };
                    } else {
                      const chunkSamples = channelData.subarray(task.startSample, task.endSample);
                      const wavBlob = encodeWAV(chunkSamples, sampleRate);
                      if (isDeepgramModel) {
                        r = await dgMod.sendToDeepgram(wavBlob, `chunk_${task.index}.wav`, model, signal, dgCtx);
                      } else if (useTinyAsrWordSync) {
                        const syncGlossary = buildTinyAsrGlossary();
                        let skippedByTimeout = false;
                        const groqPromise = groqMod.sendToGroq(wavBlob, `chunk_${task.index}.wav`, model, customPrompt, signal, groqCtx);
                        const tinyPromise = enqueueTinyAsrSync(async () => {
                          if (signal.aborted || skippedByTimeout) return null;
                          try {
                            return await lwMod.transcribeBlob('local-tinyasr', wavBlob, {
                              signal,
                              glossary: syncGlossary,
                              session: tinyasrSession
                            });
                          } catch (syncErr) {
                            diag.logWarn('pipeline.tinyAsrSyncWeb', syncErr);
                            return null;
                          }
                        });
                        try {
                          const { groqRes, tinyRes } = await awaitGroqWithTinyTimeout(
                            groqPromise,
                            tinyPromise,
                            () => { skippedByTimeout = true; },
                            TINYASR_SYNC_TIMEOUT_MS,
                            signal
                          );
                          r = groqRes;
                          let aligned = null;
                          if (tinyRes && Array.isArray(tinyRes.words) && tinyRes.words.length) {
                            aligned = subtitlesMod.alignGroqWithTinyAsr(groqRes, tinyRes.words);
                            if (aligned && aligned.aligned) {
                              r = Object.assign({}, groqRes, { segments: aligned.segments, words: aligned.words });
                            }
                          }
                          syncTinyAsrSessionFromGroq(groqRes, tinyRes, aligned);
                        } catch (groqErr) {
                          skippedByTimeout = true;
                          throw groqErr;
                        }
                      } else {
                        r = await groqMod.sendToGroq(wavBlob, `chunk_${task.index}.wav`, model, customPrompt, signal, groqCtx);
                      }
                    }

                    completedChunks++;
                    setStatus(t('status.transcribedOf', {
                      done: completedChunks,
                      total: totalChunks,
                      start: Math.round(task.pos),
                      end: Math.round(task.chunkEnd)
                    }));
                    updateWebProgress(completedChunks);

                    const chunkItem = {
                      index: task.index,
                      pos: task.pos,
                      cutoff: task.cutoff,
                      nextCutoff: task.nextCutoff,
                      segments: r.segments || [],
                      words: r.words || []
                    };

                    if (!isBatchMode) {
                      completedChunksObj[String(task.index)] = {
                        pos: task.pos,
                        cutoff: task.cutoff,
                        nextCutoff: task.nextCutoff,
                        segments: chunkItem.segments,
                        words: chunkItem.words
                      };
                      if (chunkItem.segments.length > 0) chunkIndicesWithSpeech.add(task.index);
                      maybeSavePartialChunks(completedChunksObj);
                      livePipeline.handleCompletedChunk(task.index, chunkItem);
                    }

                    return chunkItem;
                  }
                );

                if (signal.aborted) throw new Error('Cancelled by user.');
                await livePipeline.awaitPendingTranslations(statusEl);

                const merged = subtitlesMod.mergeChunkResults(orderedResults);
                allSegments = merged.allSegments;
                allWords = merged.allWords;
                orderedResults.length = 0;
                audioBuffer = null;
              }
            }
          }

          if (!allSegments.length) throw new Error('Could not recognize speech.');

          setCachedWhisper({
            fileSig,
            model,
            rawSegments: allSegments,
            rawWords: allWords,
            translations: {},
            activeLang: null,
            aiSummary: null
          });
        } else {
          setStatus(t('status.usingCache'), 55);
        }

        const latestCached = getCachedWhisper();
        let translationWarn = '';

        const normMatchText = (s) => String(s || '')
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]+/gu, ' ')
          .replace(/\s+/g, ' ')
          .trim();

        const reconcileStreamedTrack = async (baseCues, chunkMap, langName, concurrency) => {
          if (!baseCues.length) return 0;
          const verifiedPool = [];
          const sortedKeys = Array.from(chunkMap.keys()).sort((a, b) => a - b);
          for (const k of sortedKeys) {
            const entry = chunkMap.get(k);
            if (!entry) continue;
            const list = Array.isArray(entry) ? entry : entry.cues;
            const origTexts = Array.isArray(entry.origTexts) ? entry.origTexts : null;
            const failedSet = entry.failedSet instanceof Set ? entry.failedSet : null;
            if (!Array.isArray(list)) continue;
            for (let i = 0; i < list.length; i++) {
              const sc = list[i];
              if (!sc || !String(sc.text || '').trim()) continue;
              if (failedSet && failedSet.has(sc)) continue;
              verifiedPool.push({
                start: Number(sc.start) || 0,
                end: Number(sc.end) || 0,
                origNorm: origTexts ? normMatchText(origTexts[i]) : '',
                text: String(sc.text).trim(),
                used: false
              });
            }
          }

          if (!verifiedPool.length) {
            return groqMod.translateSegments(baseCues, langName, statusEl, signal, concurrency, groqCtx);
          }

          const origBaseTexts = baseCues.map((c) => String((c && c.text) || ''));
          const missingIdxs = [];
          let poolCursor = 0;
          for (let i = 0; i < baseCues.length; i++) {
            const bc = baseCues[i];
            const bStart = Number(bc.start) || 0;
            const bEnd = Number(bc.end) || bStart;
            const bOrigNorm = normMatchText(bc.text);
            while (poolCursor < verifiedPool.length && verifiedPool[poolCursor].end < bStart - 1.5) {
              poolCursor++;
            }
            let bestMatch = null;
            let bestScore = Infinity;
            for (let j = poolCursor; j < verifiedPool.length; j++) {
              const cand = verifiedPool[j];
              if (cand.start > bEnd + 1.5) break;
              if (cand.used) continue;
              const startDiff = Math.abs(cand.start - bStart);
              const endDiff = Math.abs(cand.end - bEnd);
              if (startDiff > 0.5 || endDiff > 0.65) continue;
              if (cand.origNorm && bOrigNorm && cand.origNorm !== bOrigNorm) continue;
              const score = startDiff + endDiff;
              if (score < bestScore) {
                bestScore = score;
                bestMatch = cand;
              }
            }
            if (bestMatch) {
              bestMatch.used = true;
              const origWords = Array.isArray(bc.words) && bc.words.length
                ? bc.words.map((w) => ({ start: w.start, end: w.end }))
                : null;
              bc.text = bestMatch.text;
              if (typeof subtitlesMod.distributeWords === 'function') {
                subtitlesMod.distributeWords(bc, origWords);
              }
            } else {
              missingIdxs.push(i);
            }
          }

          if (!missingIdxs.length) return 0;
          if (missingIdxs.length >= Math.ceil(baseCues.length * 0.65)) {
            const freshBase = subtitlesMod.buildCues(latestCached.rawSegments, latestCached.rawWords, smartSplitEnabled);
            const failedAll = await groqMod.translateSegments(freshBase, langName, statusEl, signal, concurrency, groqCtx);
            baseCues.length = 0;
            baseCues.push(...freshBase);
            return failedAll;
          }

          // Translate ONLY missing/seam/failed cues while preserving surrounding context
          const missingFailedSet = new Set();
          const repairCtx = Object.assign({}, groqCtx, { _failedCueSet: missingFailedSet });
          const groups = [];
          let curGrp = [];
          for (let k = 0; k < missingIdxs.length; k++) {
            const idx = missingIdxs[k];
            if (curGrp.length >= 60 || (curGrp.length > 0 && idx - curGrp[curGrp.length - 1] > 3)) {
              groups.push(curGrp);
              curGrp = [];
            }
            curGrp.push(idx);
          }
          if (curGrp.length) groups.push(curGrp);

          for (let gi = 0; gi < groups.length; gi++) {
            if (signal.aborted) throw new Error('Cancelled by user.');
            const grp = groups[gi];
            const firstIdx = grp[0];
            const prevCtx = firstIdx > 0 ? origBaseTexts.slice(Math.max(0, firstIdx - 5), firstIdx) : [];
            const slice = grp.map((idx) => baseCues[idx]);
            await groqMod.translateCuesDirect(slice, prevCtx, langName, signal, repairCtx);
          }
          return missingFailedSet.size;
        };

        if (!targetLang) {
          setCues(subtitlesMod.buildCues(latestCached.rawSegments, latestCached.rawWords, smartSplitEnabled));
        } else if (latestCached.translations[targetLang]) {
          setCues(subtitlesMod.cloneCues(latestCached.translations[targetLang]));
        } else if (pipelineTranslatedCuesMap.size > 0) {
          const expectedCues = subtitlesMod.buildCues(latestCached.rawSegments, latestCached.rawWords, smartSplitEnabled);
          const translateConcurrency = getTranslateConcurrency();
          const failed = await reconcileStreamedTrack(expectedCues, pipelineTranslatedCuesMap, targetLang, translateConcurrency);
          pipelineTranslatedCuesMap.clear();
          if (failed > 0) translationWarn = t('status.untranslatedWarn', { n: failed });
          if (failed < expectedCues.length) {
            latestCached.translations[targetLang] = subtitlesMod.cloneCues(expectedCues);
          }
          setCues(expectedCues);
        } else {
          const translateConcurrency = getTranslateConcurrency();
          const freshCues = subtitlesMod.buildCues(latestCached.rawSegments, latestCached.rawWords, smartSplitEnabled);
          let translateCtx = groqCtx;
          if (!isBatchMode) {
            if (typeof setLiveOriginalCues === 'function') {
              setLiveOriginalCues(subtitlesMod.cloneCues(freshCues));
            }
            const BATCH_SIZE = 60;
            const doneBatchSet = new Set();
            let contiguousBatches = 0;
            let livePublishedOnce = false;
            translateCtx = Object.assign({}, groqCtx, {
              onBatchTranslated: (batchIndex) => {
                if (signal.aborted) return;
                doneBatchSet.add(batchIndex);
                let advanced = false;
                while (doneBatchSet.has(contiguousBatches)) {
                  contiguousBatches++;
                  advanced = true;
                }
                if (!advanced) return;
                const endIdx = Math.min(contiguousBatches * BATCH_SIZE, freshCues.length);
                if (endIdx <= 0) return;
                const slice = subtitlesMod.cloneCues(freshCues.slice(0, endIdx));
                const published = typeof subtitlesMod.normalizeCueSequence === 'function'
                  ? subtitlesMod.normalizeCueSequence(slice)
                  : slice;
                setCues(published);
                if (!livePublishedOnce) {
                  livePublishedOnce = true;
                  setupPlayer(file);
                  if (autoPlayToggle.checked) videoEl.play().catch(() => {});
                }
                refreshAllExports();
                updateSubtitleFrame();
              }
            });
          }
          const failed = await groqMod.translateSegments(freshCues, targetLang, statusEl, signal, translateConcurrency, translateCtx);
          if (failed > 0) translationWarn = t('status.untranslatedWarn', { n: failed });
          if (failed < freshCues.length) {
            latestCached.translations[targetLang] = subtitlesMod.cloneCues(freshCues);
          }
          setCues(freshCues);
        }
        pipelineTranslatedCuesMap.clear();

        // Unified Dual Subtitles: if a 2nd translation language is enabled, generate/finalize it right now
        // from the exact same rawSegments/rawWords so both tracks share 1-to-1 identical timestamps.
        if (
          !signal.aborted &&
          activeSecondDualLang &&
          !(latestCached.translations && latestCached.translations[activeSecondDualLang]) &&
          latestCached.rawSegments &&
          latestCached.rawSegments.length
        ) {
          const dualBaseCues = subtitlesMod.buildCues(latestCached.rawSegments, latestCached.rawWords, smartSplitEnabled);
          const dualConcurrency = getTranslateConcurrency();
          const dFailed = pipelineDualCuesMap.size > 0
            ? await reconcileStreamedTrack(dualBaseCues, pipelineDualCuesMap, activeSecondDualLang, dualConcurrency)
            : await groqMod.translateSegments(dualBaseCues, activeSecondDualLang, statusEl, signal, dualConcurrency, groqCtx);
          if (dFailed < dualBaseCues.length && dualBaseCues.length > 0) {
            latestCached.translations[activeSecondDualLang] = subtitlesMod.cloneCues(dualBaseCues);
          }
        }
        pipelineDualCuesMap.clear();

        if (signal.aborted) throw new Error('Cancelled by user.');
        if (!getCues().length) throw new Error('Failed to build subtitles.');

        generationDoneForHistory = true;
        setCachedPartialChunks({ fileSig: '', model: '', chunks: {} });
        latestCached.activeLang = targetLang;
        setProgress(100);
        refreshAllExports();

        if (startFromSec === 0) {
          storageMod.saveProjectToHistory({
            fileSig,
            fileName: file.name,
            fileSize: file.size,
            fileUri: file.uri || (bridge && typeof bridge.getStoredMediaUri === 'function' ? bridge.getStoredMediaUri() : '') || '',
            fileMime: file.type || '',
            isStream: Boolean(file.isStream),
            linkKind: file.linkKind || '',
            youtubeId: file.youtubeId || '',
            vimeoId: file.vimeoId || '',
            resolvedUrl: file.resolvedUrl || '',
            audioUrl: file.audioUrl || '',
            embedUrl: file.embedUrl || '',
            isPortrait: Boolean(file.isPortrait),
            width: Number(file.width) || 0,
            height: Number(file.height) || 0,
            httpHeaders: file.httpHeaders || null,
            updatedAt: Date.now(),
            model,
            isComplete: true,
            partialChunks: null,
            rawSegments: latestCached.rawSegments,
            rawWords: latestCached.rawWords,
            translations: latestCached.translations,
            activeLang: latestCached.activeLang,
            cues: getCues()
          });
        }

        actionRow.style.display = 'flex';
        setStatus((startFromSec === 0 ? t('status.doneSaved') : t('status.doneLoaded')) + translationWarn);
        if (typeof setLiveOriginalCues === 'function') setLiveOriginalCues([]);
        if (typeof setLiveDualCues === 'function') {
          if (!activeSecondDualLang || (latestCached.translations && latestCached.translations[activeSecondDualLang])) {
            setLiveDualCues([]);
          }
        }
        setupPlayer(file);
        generationCompletedOk = true;

        if (autoPlayToggle.checked && videoEl.paused) {
          videoEl.play().catch(() => {});
        }
      } catch (e) {
        diag.logError('gen.pipeline', e);
        statusEl.innerText = 'Status: ' + (e && e.message ? e.message : e);
      } finally {
        if (getActiveAbortCtrl() === myAbortCtrl) {
          if (bridge && typeof bridge.cancelNativeAudioExtraction === 'function') {
            try { bridge.cancelNativeAudioExtraction(); } catch (e) { diag.logWarn('pipeline.finalCancel', e); }
          }
          if (bridge && typeof bridge.clearAudioCache === 'function') {
            try { bridge.clearAudioCache(); } catch (e) { diag.logWarn('pipeline.finalClearCache', e); }
          }
          if (bridge && typeof bridge.stopForegroundService === 'function') {
            try { bridge.stopForegroundService(); } catch (e) { diag.logWarn('pipeline.finalStopFg', e); }
          }
          setActiveAbortCtrl(null);
          if (generationCompletedOk && !signal.aborted && typeof onGenerationComplete === 'function') {
            onGenerationComplete();
          }
          btn.classList.remove('cancel-mode');
          updateButtonLabel();
          if (signal.aborted) {
            if (getCues().length) {
              refreshAllExports();
              actionRow.style.display = 'flex';
            }
            setStatus(t('status.cancelled'));
          }
          setTimeout(() => { if (!getActiveAbortCtrl()) setProgress(null); }, 1200);
          if (btn.blur) btn.blur();
          if (videoEl.paused) releaseWakeLock();
        }
      }
    }

    return {
      generateSubtitles,
      cancelActiveGeneration
    };
  }

  root.audioPipeline = {
    createGenerationController,
    encodeWAV,
    extractMonoChannelData
  };
})();
