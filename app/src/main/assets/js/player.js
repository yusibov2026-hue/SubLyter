(function () {
  'use strict';

  const root = window.SubLyter = window.SubLyter || {};
  const diag = root.diagnostics || { logWarn() {} };
  const bridgeMod = root.bridge;
  const subtitlesMod = root.subtitles;
  const linkMediaMod = root.linkMedia;

  function createPlayerController(deps) {
    const {
      videoEl,
      playerBox,
      overlayEl,
      subtitleEl,
      statusEl,
      seekBar,
      timeText,
      fsBtn,
      settingsBtn,
      settingsMenu,
      controlsEl,
      fitModeSelect,
      wordModeSelect,
      bottomEl,
      subOffsetEl,
      subHoldEl,
      volSlider,
      volVal,
      speedSlider,
      speedVal,
      boostSlider,
      boostVal,
      audioTrackAccItem,
      audioTrackSelect,
      audioTrackVal,
      getCues,
      getOriginalCues,
      getDualSubEnabled,
      getSpeakerSepEnabled,
      t: tArg,
      onWordTap,
      subMenuBtn,
      subMenu,
      playerStyleBtn,
      onOpenStyleSettings,
      repeatLineBtn,
      shadowSpeedBtn,
      getAudioBoost,
      setAudioBoost,
      applySettings,
      syncM3RangeSlider,
      getFileSignature,
      requestWakeLock,
      releaseWakeLock
    } = deps;

    const t = typeof tArg === 'function'
      ? tArg
      : (key, vars) => (root.i18n && typeof root.i18n.t === 'function' ? root.i18n.t(key, vars) : key);

    const TRANSPARENT_POSTER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    const secondarySubtitleEl = document.getElementById('subtitleSecondaryText');

    let mediaObjectURL = null;
    let wordSpans = [];
    let secondaryWordSpans = [];
    let currentCueIdx = -2;
    let lastRenderedCueKey = '';
    let lastValidCue = null;
    let currentOrigLine = '';
    let currentSecondaryCue = null;
    let rafId = null;
    let boxVisible = null;
    let secBoxVisible = null;
    let playerActive = false;
    let lastCuesRef = null;
    let lastCuesLen = -1;
    let cachedFullCuesSrc = null;
    let cachedFullCuesLen = -1;
    let cachedFullCuesResult = null;
    let cachedFullOrigSrc = null;
    let cachedFullOrigLen = -1;
    let cachedFullOrigResult = null;
    let cachedDualMainSrc = null;
    let cachedDualMainLen = -1;
    let cachedDualOrigSrc = null;
    let cachedDualOrigLen = -1;
    let cachedDualMode = '';
    let cachedDualSig = '';
    let cachedDualResult = null;
    let overlayGeoRetryScheduled = false;
    let lastVideoWidth = 0;
    let lastVideoHeight = 0;
    let usingNativeExoFallback = false;
    let usingWebEmbed = false;
    let ytPlayer = null;
    let ytReady = false;
    let ytSyncTimer = null;
    let ytPlaySeq = 0;
    let embedPaused = true;
    let embedCurrentTime = 0;
    let embedDuration = 0;
    let embedPlaybackRate = 1;
    let embedVolume = 1;
    let embedMuted = false;
    let embedAnchorPerfMs = 0;
    let embedPendingSeekSec = null;
    let embedPendingPlay = false;
    const webEmbedHostEl = document.getElementById('webEmbedHost');
    let hideControlsTimer = null;
    let audioTracksRefreshTimer = null;
    let lastTimeLabel = '';
    let lastSeekPct = -1;
    let lastRenderTs = 0;
    const parseIntOr = (el, fallback) => {
      if (!el) return fallback;
      const v = parseInt(el.value, 10);
      return Number.isFinite(v) ? v : fallback;
    };
    let cachedOffsetSec = parseIntOr(subOffsetEl, 100) / 1000;
    let cachedHoldSec = parseIntOr(subHoldEl, 150) / 1000;
    let cachedWordMode = wordModeSelect.value || 'full';

    const syncCachedSubPrefs = () => {
      cachedOffsetSec = parseIntOr(subOffsetEl, 100) / 1000;
      cachedHoldSec = parseIntOr(subHoldEl, 150) / 1000;
      const nextWordMode = wordModeSelect.value || 'full';
      if (nextWordMode !== cachedWordMode) {
        currentCueIdx = -2;
        lastRenderedCueKey = '';
        lastCuesRef = null;
        lastCuesLen = -1;
      }
      cachedWordMode = nextWordMode;
    };
    const syncSubPrefs = () => syncCachedSubPrefs();
    subOffsetEl.addEventListener('input', syncCachedSubPrefs);
    subOffsetEl.addEventListener('change', syncCachedSubPrefs);
    subHoldEl.addEventListener('input', syncCachedSubPrefs);
    subHoldEl.addEventListener('change', syncCachedSubPrefs);
    wordModeSelect.addEventListener('change', syncCachedSubPrefs);

    /* ---- Web Audio (локальный boost для HTML5 <video>) ---- */
    let audioCtx, gainNode, compressorNode, sourceNode;

    function triggerHaptic(kind = 'tick') {
      try {
        if (typeof bridgeMod.haptic === 'function') {
          bridgeMod.haptic(kind);
          return;
        }
        const b = bridgeMod.getBridge();
        if (b && typeof b.performHaptic === 'function') {
          b.performHaptic(kind);
        }
      } catch (_) {}
    }

    function initAudio() {
      if (usingNativeExoFallback || usingWebEmbed) return;
      const vol = parseInt(volSlider.value, 10) || 100;
      const boost = getAudioBoost();
      if (!audioCtx && vol <= 100 && boost <= 100) return;
      if (!audioCtx) {
        try {
          const AudioContext = window.AudioContext || window.webkitAudioContext;
          audioCtx = new AudioContext();
          sourceNode = audioCtx.createMediaElementSource(videoEl);
          gainNode = audioCtx.createGain();
          compressorNode = audioCtx.createDynamicsCompressor();

          compressorNode.threshold.value = -3.0;
          compressorNode.knee.value = 6.0;
          compressorNode.ratio.value = 20.0;
          compressorNode.attack.value = 0.002;
          compressorNode.release.value = 0.15;

          sourceNode.connect(gainNode);
          gainNode.connect(compressorNode);
          compressorNode.connect(audioCtx.destination);
          gainNode.gain.value = (vol / 100) * (boost / 100);
        } catch (e) {
          diag.logWarn('player.webAudio', e);
        }
      }
      if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
    }

    volSlider.addEventListener('input', (e) => {
      const val = parseInt(e.target.value, 10);
      volVal.textContent = val + '%';
      if (usingNativeExoFallback) {
        const b = bridgeMod.getBridge();
        if (b && typeof b.setVolume === 'function') {
          try { b.setVolume(val || 100); } catch (err) { diag.logWarn('native.setVolume', err); }
        }
        return;
      }
      if (usingWebEmbed) {
        if (ytPlayer && ytReady && typeof ytPlayer.setVolume === 'function') {
          try { ytPlayer.setVolume(Math.min(100, val || 0)); } catch (_) {}
        }
        return;
      }
      const boost = getAudioBoost();
      if (val > 100 || boost > 100) initAudio();
      if (gainNode) {
        gainNode.gain.value = (val / 100) * (boost / 100);
      } else {
        videoEl.volume = Math.min(val / 100, 1.0);
      }
    });

    boostSlider.addEventListener('input', (e) => {
      syncM3RangeSlider(boostSlider);
      const val = Math.min(200, Math.max(100, parseInt(e.target.value, 10) || 100));
      boostVal.textContent = val + '%';
      setAudioBoost(val);
      applySettings();
      if (!usingNativeExoFallback && !usingWebEmbed) {
        if (val > 100) initAudio();
        if (gainNode) {
          gainNode.gain.value = ((parseInt(volSlider.value, 10) || 100) / 100) * (val / 100);
        }
      }
      const b = bridgeMod.getBridge();
      if (b && typeof b.setBoost === 'function') {
        try { b.setBoost(val); } catch (err) { diag.logWarn('native.setBoost', err); }
      }
    });

    function setPlaybackSpeed(spd) {
      const clamped = Math.min(2.0, Math.max(0.5, Number(spd) || 1));
      videoEl.playbackRate = clamped;
      nativePlaybackRate = clamped;
      embedPlaybackRate = clamped;
      if (speedSlider) speedSlider.value = String(clamped);
      if (speedVal) speedVal.textContent = clamped.toFixed(clamped % 1 === 0 ? 1 : 2) + 'x';
      if (shadowSpeedBtn) {
        const isSlow = Math.abs(clamped - 0.75) < 0.05;
        shadowSpeedBtn.classList.toggle('active', isSlow);
        shadowSpeedBtn.textContent = isSlow ? '0.75×' : '1.0×';
      }
      if (usingNativeExoFallback) {
        const b = bridgeMod.getBridge();
        if (b && typeof b.setSpeed === 'function') {
          try { b.setSpeed(clamped); } catch (err) { diag.logWarn('native.setSpeed', err); }
        }
      } else if (usingWebEmbed && ytPlayer && ytReady && typeof ytPlayer.setPlaybackRate === 'function') {
        try { ytPlayer.setPlaybackRate(clamped); } catch (_) {}
      }
      return clamped;
    }

    speedSlider.addEventListener('input', (e) => {
      setPlaybackSpeed(parseFloat(e.target.value) || 1);
    });

    fitModeSelect.addEventListener('change', (e) => {
      if (!usingNativeExoFallback) return;
      const b = bridgeMod.getBridge();
      if (b && typeof b.setResizeMode === 'function') {
        try { b.setResizeMode(e.target.value || 'contain'); } catch (err) { diag.logWarn('native.setResizeMode', err); }
      }
    });

    function formatTime(sec) {
      if (isNaN(sec) || !isFinite(sec)) return '0:00';
      const m = Math.floor(sec / 60);
      const s = Math.floor(sec % 60);
      return `${m}:${String(s).padStart(2, '0')}`;
    }

    function syncTimeUI() {
      if (controlsEl && controlsEl.classList.contains('hidden-controls') && !seekBar.dataset.dragging) {
        return;
      }
      const cur = videoEl.currentTime;
      const dur = videoEl.duration;
      if (!seekBar.dataset.dragging) {
        const pct = dur > 0 ? (cur / dur) * 100 : 0;
        if (Math.abs(pct - lastSeekPct) >= 0.1 || (pct === 0 && lastSeekPct !== 0)) {
          lastSeekPct = pct;
          seekBar.value = pct;
          seekBar.style.setProperty('--progress', pct.toFixed(1) + '%');
        }
      }
      const nextLabel = `${formatTime(cur)} / ${formatTime(dur)}`;
      if (nextLabel !== lastTimeLabel) {
        lastTimeLabel = nextLabel;
        timeText.textContent = nextLabel;
      }
    }

    function showControls() {
      controlsEl.classList.remove('hidden-controls');
      syncTimeUI();
      clearTimeout(hideControlsTimer);
      if (!videoEl.paused) {
        hideControlsTimer = setTimeout(() => {
          if (!settingsMenu.classList.contains('show') && !(subMenu && subMenu.classList.contains('show'))) {
            controlsEl.classList.add('hidden-controls');
          }
        }, 2500);
      }
    }

    function buildWordSpansInto(container, wordsList, tappable, speakerColorOn = false) {
      const spans = [];
      wordsList.forEach((w, i) => {
        if (i > 0) container.appendChild(document.createTextNode(' '));
        const span = document.createElement('span');
        span.className = tappable ? 'word tappable' : 'word';
        span.textContent = w.word;
        span.dataset.state = 'h';
        if (speakerColorOn && typeof w.speaker === 'number') {
          span.dataset.speaker = String(Math.max(0, Math.floor(w.speaker)) % 6);
        }
        container.appendChild(span);
        spans.push(span);
      });
      return spans;
    }

    function rebuildCueDOM(cue, origCue, mainCueSame = false) {
      if (!mainCueSame) {
        subtitleEl.innerHTML = '';
        wordSpans = [];
        boxVisible = false;
        subtitleEl.style.opacity = '0';
      } else {
        const oldDualOrig = subtitleEl.querySelector('.sub-dual-orig');
        if (oldDualOrig) oldDualOrig.remove();
      }
      if (secondarySubtitleEl) {
        secondarySubtitleEl.innerHTML = '';
        secondarySubtitleEl.style.opacity = '0';
        secondarySubtitleEl.classList.remove('has-dual-text');
      }
      if (overlayEl) overlayEl.classList.remove('has-secondary');
      secondaryWordSpans = [];
      currentSecondaryCue = null;
      secBoxVisible = false;
      if (!cue) return;

      const tappable = typeof onWordTap === 'function';
      const speakerColorOn = Boolean(typeof getSpeakerSepEnabled === 'function' && getSpeakerSepEnabled());
      if (!mainCueSame) {
        const mainWrap = document.createElement('div');
        mainWrap.className = 'sub-main-line';
        if (speakerColorOn && typeof cue.speaker === 'number') {
          const spNum = Math.max(0, Math.floor(cue.speaker));
          mainWrap.dataset.speaker = String(spNum % 6);
          mainWrap.classList.add('has-speaker-color');
        }
        const cueWords = (Array.isArray(cue.words) && cue.words.length)
          ? cue.words
          : (cue.text ? [{ word: cue.text, start: cue.start, end: cue.end }] : []);
        wordSpans = buildWordSpansInto(mainWrap, cueWords, tappable, speakerColorOn);
        subtitleEl.appendChild(mainWrap);
      }

      const origText = origCue && typeof origCue === 'object'
        ? String(origCue.text || '').trim()
        : String(origCue || '').trim();

      if (origText && origCue !== cue) {
        let secCue;
        if (origCue && typeof origCue === 'object' && Array.isArray(origCue.words) && origCue.words.length) {
          secCue = origCue;
        } else {
          const fallbackStart = (origCue && typeof origCue === 'object' && isFinite(origCue.start)) ? origCue.start : cue.start;
          const fallbackEnd = (origCue && typeof origCue === 'object' && isFinite(origCue.end)) ? origCue.end : cue.end;
          secCue = { start: fallbackStart, end: fallbackEnd, text: origText, words: [] };
          if (subtitlesMod && typeof subtitlesMod.distributeWords === 'function') {
            subtitlesMod.distributeWords(secCue, cue.words || null);
          } else {
            secCue.words = origText.split(/\s+/).filter(Boolean).map((w) => ({ word: w, start: fallbackStart, end: fallbackEnd }));
          }
        }
        currentSecondaryCue = secCue;

        const origDiv = document.createElement('div');
        origDiv.className = 'sub-dual-orig';
        secondaryWordSpans = buildWordSpansInto(origDiv, secCue.words || [], tappable);
        if (overlayEl && overlayEl.classList.contains('dual-split') && secondarySubtitleEl) {
          secondarySubtitleEl.appendChild(origDiv);
          secondarySubtitleEl.classList.add('has-dual-text');
          overlayEl.classList.add('has-secondary');
        } else {
          subtitleEl.appendChild(origDiv);
        }
      }
    }

    function makeCueKey(cue) {
      if (!cue) return '';
      return `${Number(cue.start).toFixed(3)}_${Number(cue.end).toFixed(3)}_${cue.text || ''}`;
    }

    function getRenderCues(rawCues, isOrig = false) {
      if (!Array.isArray(rawCues) || !rawCues.length) return [];
      if (cachedWordMode === 'full' && subtitlesMod && typeof subtitlesMod.groupCuesIntoSentences === 'function') {
        if (isOrig) {
          if (rawCues === cachedFullOrigSrc && rawCues.length === cachedFullOrigLen && cachedFullOrigResult) {
            return cachedFullOrigResult;
          }
          cachedFullOrigSrc = rawCues;
          cachedFullOrigLen = rawCues.length;
          cachedFullOrigResult = subtitlesMod.groupCuesIntoSentences(rawCues);
          return cachedFullOrigResult;
        }
        if (rawCues === cachedFullCuesSrc && rawCues.length === cachedFullCuesLen && cachedFullCuesResult) {
          return cachedFullCuesResult;
        }
        cachedFullCuesSrc = rawCues;
        cachedFullCuesLen = rawCues.length;
        cachedFullCuesResult = subtitlesMod.groupCuesIntoSentences(rawCues);
        return cachedFullCuesResult;
      }
      return rawCues;
    }

    function makeTrackFingerprint(list) {
      if (!Array.isArray(list) || !list.length) return '';
      const first = list[0];
      const mid = list[list.length >> 1];
      const last = list[list.length - 1];
      return `${list.length}|${first && first.text || ''}|${mid && mid.text || ''}|${last && last.text || ''}`;
    }

    function getActiveSubtitleTracks() {
      const rawMain = getCues();
      const dualOn = Boolean(typeof getDualSubEnabled === 'function' && getDualSubEnabled());
      const rawOrig = (dualOn && typeof getOriginalCues === 'function') ? getOriginalCues() : [];
      if (
        dualOn &&
        Array.isArray(rawMain) && rawMain.length &&
        Array.isArray(rawOrig) && rawOrig.length &&
        subtitlesMod && typeof subtitlesMod.groupDualCuePairs === 'function'
      ) {
        const modeKey = cachedWordMode === 'full' ? 'full' : 'word';
        const sig = `${makeTrackFingerprint(rawMain)}::${makeTrackFingerprint(rawOrig)}`;
        if (
          rawMain === cachedDualMainSrc &&
          rawMain.length === cachedDualMainLen &&
          rawOrig === cachedDualOrigSrc &&
          rawOrig.length === cachedDualOrigLen &&
          modeKey === cachedDualMode &&
          sig === cachedDualSig &&
          cachedDualResult
        ) {
          return cachedDualResult;
        }
        cachedDualMainSrc = rawMain;
        cachedDualMainLen = rawMain.length;
        cachedDualOrigSrc = rawOrig;
        cachedDualOrigLen = rawOrig.length;
        cachedDualMode = modeKey;
        cachedDualSig = sig;
        cachedDualResult = subtitlesMod.groupDualCuePairs(rawMain, rawOrig, { noMerge: modeKey !== 'full' });
        return cachedDualResult;
      }
      return {
        main: getRenderCues(rawMain, false),
        orig: null
      };
    }

    function updateSubtitleFrame() {
      const tracks = getActiveSubtitleTracks();
      const cues = tracks.main;
      if (!playerActive || !cues.length) return;

      const cuesUpdated = cues !== lastCuesRef || cues.length !== lastCuesLen;
      if (cuesUpdated) {
        lastCuesRef = cues;
        lastCuesLen = cues.length;
      }

      const t = videoEl.currentTime;
      const offsetSec = cachedOffsetSec;
      const holdSec = cachedHoldSec;

      const idx = subtitlesMod.findActiveCueIndex(cues, t, offsetSec, holdSec, cuesUpdated ? -1 : currentCueIdx);
      if (idx >= 0 && cues[idx]) lastValidCue = cues[idx];

      let origCue = null;
      if (idx >= 0 && typeof getDualSubEnabled === 'function' && getDualSubEnabled()) {
        if (tracks.orig && idx < tracks.orig.length) {
          origCue = tracks.orig[idx] || null;
        }
        if (!origCue) {
          const origCues = typeof getOriginalCues === 'function' ? getOriginalCues() : [];
          if (origCues && origCues.length) {
            if (typeof subtitlesMod.findBestDualCue === 'function') {
              origCue = subtitlesMod.findBestDualCue(origCues, cues[idx], t, offsetSec, holdSec, cachedWordMode === 'full' ? -1 : idx);
            } else {
              const origIdx = subtitlesMod.findActiveCueIndex(origCues, t, offsetSec, holdSec, -1);
              if (origIdx >= 0 && origCues[origIdx]) origCue = origCues[origIdx];
            }
          }
        }
      }

      const origKey = origCue ? `${origCue.start}_${origCue.text || ''}` : '';
      const mode = cachedWordMode;
      const nextCueKey = idx >= 0 ? makeCueKey(cues[idx]) : '';
      const mainCueChanged = nextCueKey !== lastRenderedCueKey;
      const cueChanged = mainCueChanged || origKey !== currentOrigLine;
      if (cueChanged) {
        const mainCueSame = idx >= 0 && !mainCueChanged;
        currentCueIdx = idx;
        lastRenderedCueKey = nextCueKey;
        currentOrigLine = origKey;
        rebuildCueDOM(idx >= 0 ? cues[idx] : null, origCue, mainCueSame);
      } else {
        currentCueIdx = idx;
      }
      if (idx < 0) return;

      const isSplit = Boolean(overlayEl && overlayEl.classList.contains('dual-split') && secondarySubtitleEl && currentSecondaryCue);
      if (mode === 'full' && !cueChanged && boxVisible && (!isSplit || secBoxVisible)) {
        return;
      }

      const cue = cues[idx];
      let anyMainSpoken = mode !== 'hidden';
      let anySecSpoken = Boolean(currentSecondaryCue) && mode !== 'hidden';

      if (mode !== 'full') {
        const words = cue.words || [];
        for (let i = 0; i < words.length; i++) {
          const w = words[i];
          const span = wordSpans[i];
          if (!span) continue;

          const spoken = t >= (w.start + offsetSec);
          if (spoken) anyMainSpoken = true;

          const state = spoken ? 'v' : 'h';
          if (span.dataset.state !== state) {
            span.dataset.state = state;
            if (spoken) span.classList.add('spoken');
            else span.classList.remove('spoken');
          }
        }
        // Если реплика уже активна по времени, но первое слово слегка опережает t из-за offset/jitter, показываем его сразу
        if (mode === 'hidden' && !anyMainSpoken && wordSpans.length > 0 && t >= Math.max(0, cue.start + offsetSec) - 0.05) {
          const firstSpan = wordSpans[0];
          firstSpan.dataset.state = 'v';
          firstSpan.classList.add('spoken');
          anyMainSpoken = true;
        }

        const secWords = (currentSecondaryCue && currentSecondaryCue.words) ? currentSecondaryCue.words : [];
        for (let i = 0; i < secWords.length; i++) {
          const sw = secWords[i];
          const span = secondaryWordSpans[i];
          if (!span) continue;

          const spoken = t >= (sw.start + offsetSec);
          if (spoken) anySecSpoken = true;

          const state = spoken ? 'v' : 'h';
          if (span.dataset.state !== state) {
            span.dataset.state = state;
            if (spoken) span.classList.add('spoken');
            else span.classList.remove('spoken');
          }
        }
        if (mode === 'hidden' && anyMainSpoken && currentSecondaryCue && !anySecSpoken) {
          if (secondaryWordSpans.length > 0) {
            const firstSecSpan = secondaryWordSpans[0];
            firstSecSpan.dataset.state = 'v';
            firstSecSpan.classList.add('spoken');
          }
          anySecSpoken = true;
        }
      }

      const nextBoxVisible = isSplit ? anyMainSpoken : (anyMainSpoken || anySecSpoken);
      if (nextBoxVisible !== boxVisible) {
        boxVisible = nextBoxVisible;
        subtitleEl.style.opacity = nextBoxVisible ? '1' : '0';
      }
      if (secondarySubtitleEl) {
        const nextSecVisible = isSplit && Boolean(currentSecondaryCue) && anySecSpoken;
        if (nextSecVisible !== secBoxVisible) {
          secBoxVisible = nextSecVisible;
          secondarySubtitleEl.style.opacity = nextSecVisible ? '1' : '0';
        }
      }
    }

    function handleSubtitleWordClick(e, fromSecondary = false) {
      const wordEl = e.target && e.target.closest ? e.target.closest('.word.tappable') : null;
      if (!wordEl || typeof onWordTap !== 'function') return;
      e.stopPropagation();
      e.preventDefault();
      const tracks = getActiveSubtitleTracks();
      const cues = tracks.main;
      const cue = (currentCueIdx >= 0 && cues[currentCueIdx]) ? cues[currentCueIdx] : lastValidCue;
      const wasPlaying = !videoEl.paused;
      if (wasPlaying) videoEl.pause();
      const t = videoEl.currentTime || 0;
      const offsetSec = parseIntOr(subOffsetEl, 100) / 1000;
      const holdSec = parseIntOr(subHoldEl, 150) / 1000;
      const matchedOrig = (tracks.orig && currentCueIdx >= 0 && currentCueIdx < tracks.orig.length)
        ? tracks.orig[currentCueIdx]
        : (() => {
            const origCues = typeof getOriginalCues === 'function' ? getOriginalCues() : [];
            return (origCues && origCues.length && typeof subtitlesMod.findBestDualCue === 'function')
              ? subtitlesMod.findBestDualCue(origCues, cue, t, offsetSec, holdSec, cachedWordMode === 'full' ? -1 : currentCueIdx)
              : null;
          })();
      const tappedSecondary = fromSecondary || Boolean(wordEl.closest && wordEl.closest('.sub-dual-orig'));
      const mainText = cue ? cue.text : '';
      const origText = matchedOrig ? matchedOrig.text : '';
      onWordTap({
        word: wordEl.textContent || '',
        sentence: tappedSecondary ? (origText || mainText) : mainText,
        originalSentence: tappedSecondary ? mainText : origText,
        timeSec: t,
        wasPlaying
      });
    }

    subtitleEl.addEventListener('click', (e) => handleSubtitleWordClick(e, false));
    if (secondarySubtitleEl) {
      secondarySubtitleEl.addEventListener('click', (e) => handleSubtitleWordClick(e, true));
    }

    function startRenderLoop() {
      if (rafId) return;
      lastRenderTs = 0;
      const loop = (now) => {
        const minInterval = cachedWordMode === 'full' ? 66 : 16;
        if (!lastRenderTs || (now - lastRenderTs) >= minInterval) {
          lastRenderTs = now;
          syncTimeUI();
          updateSubtitleFrame();
        }
        if (!videoEl.paused) {
          rafId = requestAnimationFrame(loop);
        } else {
          rafId = null;
        }
      };
      rafId = requestAnimationFrame(loop);
    }

    function stopRenderLoop() {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    }

    function updatePlayState() {
      const paused = videoEl.paused;
      document.body.classList.toggle('player-playing', !paused);
      if (paused) {
        controlsEl.classList.remove('hidden-controls');
        syncTimeUI();
        clearTimeout(hideControlsTimer);
        stopRenderLoop();
        if (audioCtx && audioCtx.state === 'running') {
          audioCtx.suspend().catch(() => {});
        }
        releaseWakeLock();
      } else {
        initAudio();
        requestWakeLock();
        showControls();
        startRenderLoop();
      }
    }

    function showPlayFlash(isPlaying) {
      const old = playerBox.querySelector('.play-flash');
      if (old) old.remove();
      const el = document.createElement('div');
      el.className = 'play-flash ' + (isPlaying ? 'is-play' : 'is-pause');
      el.innerHTML = isPlaying
        ? '<svg class="play-flash-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.14c-1.15-.68-2.6.15-2.6 1.49v10.74c0 1.34 1.45 2.17 2.6 1.49l9.2-5.37c1.13-.66 1.13-2.32 0-2.98L8 5.14z"/></svg>'
        : '<svg class="play-flash-svg" viewBox="0 0 24 24" aria-hidden="true"><rect class="pause-bar left" x="6" y="4.8" width="4.4" height="14.4" rx="2.2"/><rect class="pause-bar right" x="13.6" y="4.8" width="4.4" height="14.4" rx="2.2"/></svg>';
      playerBox.appendChild(el);
      setTimeout(() => el.remove(), 660);
    }

    function togglePlay() {
      initAudio();
      if (videoEl.paused) {
        videoEl.play().catch(() => {});
        showPlayFlash(true);
      } else {
        videoEl.pause();
        showPlayFlash(false);
      }
    }

    function updateOverlayGeometry() {
      const cw = playerBox.clientWidth;
      const ch = playerBox.clientHeight;
      if (!cw || !ch) {
        if (playerActive && !overlayGeoRetryScheduled) {
          overlayGeoRetryScheduled = true;
          requestAnimationFrame(() => {
            overlayGeoRetryScheduled = false;
            updateOverlayGeometry();
          });
        }
        return;
      }

      const vw = videoEl.videoWidth || lastVideoWidth || cw;
      const vh = videoEl.videoHeight || lastVideoHeight || ch;
      const fitMode = fitModeSelect.value || 'contain';

      let dw = cw;
      let dh = ch;
      if (fitMode === 'contain') {
        const scale = Math.min(cw / vw, ch / vh);
        dw = Math.round(vw * scale);
        dh = Math.round(vh * scale);
      }

      const left = Math.round((cw - dw) / 2);
      const top = Math.round((ch - dh) / 2);

      overlayEl.style.left = left + 'px';
      overlayEl.style.width = dw + 'px';
      overlayEl.style.right = 'auto';
      overlayEl.style.top = top + 'px';
      overlayEl.style.height = dh + 'px';
      overlayEl.style.bottom = 'auto';
      const rawBottomPct = parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue('--sub-bottom')
      );
      const bottomPct = Number.isFinite(rawBottomPct) ? Math.max(0, rawBottomPct) : 5;
      const marginPx = (dh * bottomPct / 100) + 'px';
      const subPos = overlayEl.dataset.subPos || 'bottom';
      const dualOrder = overlayEl.dataset.dualOrder || 'trans-top';
      const dualEnabled = typeof getDualSubEnabled === 'function' && Boolean(getDualSubEnabled());
      const isSplitOrder = (dualOrder === 'split-orig-top' || dualOrder === 'split-trans-top') && dualEnabled;
      if (isSplitOrder) {
        overlayEl.style.alignItems = '';
        overlayEl.style.paddingTop = marginPx;
        overlayEl.style.paddingBottom = marginPx;
      } else if (subPos === 'top') {
        overlayEl.style.alignItems = 'flex-start';
        overlayEl.style.paddingTop = marginPx;
        overlayEl.style.paddingBottom = '0px';
      } else if (subPos === 'middle') {
        overlayEl.style.alignItems = 'center';
        overlayEl.style.paddingTop = '0px';
        overlayEl.style.paddingBottom = '0px';
      } else {
        overlayEl.style.alignItems = 'flex-end';
        overlayEl.style.paddingTop = '0px';
        overlayEl.style.paddingBottom = marginPx;
      }
    }

    function syncPlayerAspectRatio(rawW, rawH) {
      if (!playerBox) return;
      const isFs = document.body.classList.contains('player-fullscreen-open') ||
        Boolean(document.fullscreenElement || document.webkitFullscreenElement);
      if (!isFs && playerBox.style.display === 'none') {
        if (window.__syncNativePlayerBounds) window.__syncNativePlayerBounds();
        return;
      }
      if (isFs) {
        playerBox.style.width = '';
        playerBox.style.height = '';
        playerBox.style.aspectRatio = '';
        updateOverlayGeometry();
        if (window.__syncNativePlayerBounds) window.__syncNativePlayerBounds();
        return;
      }

      const vw = Number(rawW) > 0 ? Number(rawW) : (Number(videoEl.videoWidth) || lastVideoWidth);
      const vh = Number(rawH) > 0 ? Number(rawH) : (Number(videoEl.videoHeight) || lastVideoHeight);

      if (vw > 0 && vh > 0) {
        lastVideoWidth = vw;
        lastVideoHeight = vh;
        const parentEl = playerBox.parentElement || document.body;
        const pStyle = getComputedStyle(parentEl);
        const padX = (parseFloat(pStyle.paddingLeft) || 0) + (parseFloat(pStyle.paddingRight) || 0);
        const maxAvailW = Math.max(160, (parentEl.clientWidth || window.innerWidth || 360) - padX);
        const availW = Math.min(maxAvailW, window.innerWidth || maxAvailW);
        const maxH = Math.max(220, Math.round((window.innerHeight || 720) * 0.76));

        const ar = vw / vh;
        let targetW = availW;
        let targetH = Math.round(targetW / ar);
        if (targetH > maxH) {
          targetH = maxH;
          targetW = Math.max(1, Math.round(targetH * ar));
        }

        playerBox.style.setProperty('--video-ar', `${vw} / ${vh}`);
        playerBox.style.aspectRatio = `${vw} / ${vh}`;
        playerBox.style.width = targetW + 'px';
        playerBox.style.height = Math.max(1, targetH) + 'px';
      } else {
        playerBox.style.width = '';
        playerBox.style.height = '';
        playerBox.style.aspectRatio = '';
      }

      updateOverlayGeometry();
      if (window.__syncNativePlayerBounds) window.__syncNativePlayerBounds();
    }

    async function applyRealVideoPreviewPoster() {
      const b = bridgeMod.getBridge();
      if (!b) return false;
      try {
        const b64 = await bridgeMod.callNativeAsync('requestCurrentFrameAsync', 'getCurrentFrameBase64', 4000);
        if (b64 && b64.length > 32) {
          videoEl.poster = 'data:image/jpeg;base64,' + b64;
          return true;
        }
      } catch (e) {
        diag.logWarn('player.poster', e);
      }
      return false;
    }

    async function refreshAudioTracks() {
      if (!audioTrackAccItem || !audioTrackSelect) return;
      if (usingWebEmbed) {
        audioTrackAccItem.style.display = 'none';
        return;
      }
      const b = bridgeMod.getBridge();
      if (!b || (typeof b.requestAudioTracksAsync !== 'function' && typeof b.getAudioTracksJson !== 'function')) {
        audioTrackAccItem.style.display = 'none';
        return;
      }

      let tracks = [];
      try {
        const raw = await bridgeMod.callNativeAsync('requestAudioTracksAsync', 'getAudioTracksJson', 4000);
        tracks = JSON.parse(raw || '[]');
      } catch (e) {
        diag.logWarn('player.audioTracks', e);
        tracks = [];
      }
      if (!Array.isArray(tracks) || tracks.length <= 1) {
        audioTrackAccItem.style.display = 'none';
        return;
      }

      audioTrackSelect.innerHTML = '';
      tracks.forEach((track, i) => {
        const opt = document.createElement('option');
        const rawIndex = Number(track.index);
        opt.value = String(Number.isFinite(rawIndex) ? rawIndex : i);
        opt.textContent = track.title || ('Track ' + (i + 1));
        if (track.selected) opt.selected = true;
        audioTrackSelect.appendChild(opt);
      });

      const selected = audioTrackSelect.options[audioTrackSelect.selectedIndex];
      if (audioTrackVal) audioTrackVal.textContent = selected ? selected.textContent : 'Track 1';
      audioTrackAccItem.style.display = '';
    }

    function scheduleAudioTracksRefresh(delay = 250) {
      if (audioTracksRefreshTimer) clearTimeout(audioTracksRefreshTimer);
      audioTracksRefreshTimer = setTimeout(() => {
        audioTracksRefreshTimer = null;
        refreshAudioTracks();
      }, delay);
    }

    audioTrackSelect.addEventListener('change', () => {
      const idx = parseInt(audioTrackSelect.value, 10) || 0;
      const b = bridgeMod.getBridge();
      if (b && typeof b.selectAudioTrack === 'function') {
        try { b.selectAudioTrack(idx); } catch (e) { diag.logWarn('player.selectTrack', e); }
      }
      const selected = audioTrackSelect.options[audioTrackSelect.selectedIndex];
      if (audioTrackVal) audioTrackVal.textContent = selected ? selected.textContent : ('Track ' + (idx + 1));
    });

    /* ---- Мост нативного ExoPlayer (событийная синхронизация, ноль опроса в простое) ---- */
    let nativeSyncTimer = null;
    let scheduleNativeSyncTick = () => {};
    let resetNativeMirrorState = () => {};
    let pauseNativeIfActive = () => {};
    let nativeSyncAnchorPerfMs = 0;
    let nativePlaybackRate = 1;

    const nativeBridge = bridgeMod.getBridge();
    if (nativeBridge) {
      let nativePaused = true;
      let nativeCurrentTime = 0;
      let nativeDuration = 0;
      let lastUserPlayActionAt = 0;
      let boundsRafPending = false;
      let forceBoundsNext = false;
      let lastSentBoundsKey = '';

      resetNativeMirrorState = () => {
        nativePaused = true;
        nativeCurrentTime = 0;
        nativeDuration = 0;
        lastUserPlayActionAt = 0;
        lastSentBoundsKey = '';
        nativeSyncAnchorPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      };

      pauseNativeIfActive = () => {
        try {
          if (typeof nativeBridge.pause === 'function') nativeBridge.pause();
        } catch (e) {
          diag.logWarn('native.pause', e);
        }
        resetNativeMirrorState();
      };

      try {
        if (typeof nativeBridge.setPlayerVisibility === 'function') {
          nativeBridge.setPlayerVisibility(false);
        }
      } catch (_) {}

      const syncWallpaperCutout = (rectOrNull) => {
        const wp = document.getElementById('appWallpaper');
        if (!wp) return;
        if (!rectOrNull || rectOrNull.width < 2 || rectOrNull.height < 2) {
          if (wp.style.clipPath) wp.style.clipPath = '';
          if (wp.style.webkitClipPath) wp.style.webkitClipPath = '';
          return;
        }
        const vw = window.innerWidth || 1;
        const vh = window.innerHeight || 1;
        const l = Math.max(0, Math.floor(rectOrNull.left));
        const t = Math.max(0, Math.floor(rectOrNull.top));
        const r = Math.min(vw, Math.ceil(rectOrNull.right));
        const b = Math.min(vh, Math.ceil(rectOrNull.bottom));
        if (r <= l || b <= t) {
          wp.style.clipPath = '';
          wp.style.webkitClipPath = '';
          return;
        }
        const poly = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${l}px ${t}px, ${r}px ${t}px, ${r}px ${b}px, ${l}px ${b}px, ${l}px ${t}px)`;
        if (wp.style.clipPath !== poly) {
          wp.style.clipPath = poly;
          wp.style.webkitClipPath = poly;
        }
      };

      const flushNativePlayerBounds = () => {
        boundsRafPending = false;
        const force = forceBoundsNext;
        forceBoundsNext = false;
        if (force) lastSentBoundsKey = '';
        const inVideoTab = !document.body.classList.contains('hub-non-video-tab') ||
          document.body.classList.contains('player-fullscreen-open');
        const visible = Boolean(
          playerActive &&
          usingNativeExoFallback &&
          !usingWebEmbed &&
          inVideoTab &&
          playerBox.style.display !== 'none' &&
          !document.body.classList.contains('global-settings-open') &&
          !document.body.classList.contains('welcome-modal-open') &&
          !document.body.classList.contains('review-modal-open') &&
          !document.body.classList.contains('media-source-open')
        );
        if (!visible) {
          syncWallpaperCutout(null);
          if (lastSentBoundsKey !== 'hidden') {
            lastSentBoundsKey = 'hidden';
            try {
              if (typeof nativeBridge.setPlayerVisibility === 'function') {
                nativeBridge.setPlayerVisibility(false);
              }
            } catch (_) {}
          }
          return;
        }
        try {
          const rect = playerBox.getBoundingClientRect();
          if (rect.width < 2 || rect.height < 2) {
            syncWallpaperCutout(null);
            if (lastSentBoundsKey !== 'hidden') {
              lastSentBoundsKey = 'hidden';
              try {
                if (typeof nativeBridge.setPlayerVisibility === 'function') {
                  nativeBridge.setPlayerVisibility(false);
                }
              } catch (_) {}
            }
            return;
          }
          const vw = window.innerWidth || 1;
          const vh = window.innerHeight || 1;
          const isFs = Boolean(
            document.body.classList.contains('player-fullscreen-open') ||
            document.fullscreenElement ||
            document.webkitFullscreenElement
          );
          syncWallpaperCutout(isFs ? null : rect);
          const nextKey = `${Math.round(rect.left)}_${Math.round(rect.top)}_${Math.round(rect.width)}_${Math.round(rect.height)}_${vw}_${vh}_${isFs ? 1 : 0}`;
          if (nextKey === lastSentBoundsKey) return;
          lastSentBoundsKey = nextKey;
          if (typeof nativeBridge.setPlayerVisibility === 'function') {
            nativeBridge.setPlayerVisibility(true);
          }
          nativeBridge.setPlayerBounds(rect.left, rect.top, rect.width, rect.height, vw, vh, isFs);
        } catch (e) {
          diag.logWarn('native.bounds', e);
        }
      };

      const syncNativePlayerBounds = (force = false) => {
        if (force) {
          forceBoundsNext = true;
          lastSentBoundsKey = '';
        }
        if (boundsRafPending) return;
        boundsRafPending = true;
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(flushNativePlayerBounds);
        } else {
          flushNativePlayerBounds();
        }
      };

      window.__syncNativePlayerBounds = syncNativePlayerBounds;
      window.addEventListener('scroll', syncNativePlayerBounds, { passive: true });
      window.addEventListener('resize', syncNativePlayerBounds);

      const syncNativeNowOnce = () => {
        if (!playerActive || !usingNativeExoFallback) return;
        try {
          if (Date.now() - lastUserPlayActionAt >= 320) {
            const playingNow = Boolean(nativeBridge.isPlaying());
            if (playingNow === nativePaused) {
              nativePaused = !playingNow;
              videoEl.dispatchEvent(new Event(playingNow ? 'play' : 'pause'));
            }
          }
          nativeCurrentTime = Number(nativeBridge.getCurrentTime()) || 0;
          nativeSyncAnchorPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
          const dur = Number(nativeBridge.getDuration()) || 0;
          if (dur > 0 && Math.abs(dur - nativeDuration) > 0.1) {
            nativeDuration = dur;
            updateOverlayGeometry();
            videoEl.dispatchEvent(new Event('loadedmetadata'));
          }
          const nw = Number(nativeBridge.getVideoWidth()) || 0;
          const nh = Number(nativeBridge.getVideoHeight()) || 0;
          if (nw > 0 && nh > 0 && (nw !== lastVideoWidth || nh !== lastVideoHeight)) {
            syncPlayerAspectRatio(nw, nh);
          }
          syncTimeUI();
          updateSubtitleFrame();
        } catch (e) {
          diag.logWarn('native.syncTick', e);
        }
      };

      scheduleNativeSyncTick = (immediate = false) => {
        if (nativeSyncTimer) {
          clearTimeout(nativeSyncTimer);
          nativeSyncTimer = null;
        }
        if (!playerActive || !usingNativeExoFallback) return;
        if (immediate) syncNativeNowOnce();
        // Опрос только пока не пришли метаданные/размеры; при воспроизведении позиция пушится из ExoPlayer (120 мс) + интерполяция в JS
        const awaitingMetadata = nativeDuration <= 0 || lastVideoWidth <= 0;
        if (!awaitingMetadata) return;
        nativeSyncTimer = setTimeout(() => {
          nativeSyncTimer = null;
          syncNativeNowOnce();
          scheduleNativeSyncTick(false);
        }, 250);
      };

      window.__onNativePlaybackStateChanged = (isPlaying, posSec, durSec, speed) => {
        if (!playerActive || !usingNativeExoFallback) return;
        try {
          if (Number.isFinite(posSec) && posSec >= 0) {
            nativeCurrentTime = posSec;
            nativeSyncAnchorPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
          }
          if (Number.isFinite(speed) && speed > 0) {
            nativePlaybackRate = speed;
          }
          if (Number.isFinite(durSec) && durSec > 0 && Math.abs(durSec - nativeDuration) > 0.1) {
            nativeDuration = durSec;
            updateOverlayGeometry();
            videoEl.dispatchEvent(new Event('loadedmetadata'));
          }
          const wantPlaying = Boolean(isPlaying);
          if (wantPlaying === nativePaused) {
            if (wantPlaying || Date.now() - lastUserPlayActionAt >= 320) {
              nativePaused = !wantPlaying;
              videoEl.dispatchEvent(new Event(wantPlaying ? 'play' : 'pause'));
            }
          }
          if (!nativePaused && !rafId) {
            startRenderLoop();
          }
          syncTimeUI();
          updateSubtitleFrame();
          scheduleNativeSyncTick(false);
        } catch (e) {
          diag.logWarn('native.playbackEvent', e);
        }
      };

      window.__activateNativeExoFallback = function () {
        usingNativeExoFallback = true;
        resetNativeMirrorState();
        document.documentElement.classList.add('native-exo-fallback');
        document.body.classList.add('native-exo-fallback');
        try {
          if (typeof nativeBridge.prepareStoredVideo === 'function') {
            nativeBridge.prepareStoredVideo();
          }
          Object.defineProperty(videoEl, 'currentTime', {
            get() {
              if (nativePaused) return nativeCurrentTime;
              const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
              const elapsed = Math.max(0, (nowMs - nativeSyncAnchorPerfMs) / 1000) * nativePlaybackRate;
              const est = nativeCurrentTime + elapsed;
              return nativeDuration > 0 ? Math.min(nativeDuration, est) : est;
            },
            set(val) {
              const sec = Math.max(0, Number(val) || 0);
              nativeCurrentTime = sec;
              nativeSyncAnchorPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
              lastUserPlayActionAt = Date.now();
              try { nativeBridge.seekTo(sec); } catch (e) { diag.logWarn('native.seekTo', e); }
            },
            configurable: true
          });

          Object.defineProperty(videoEl, 'duration', {
            get() {
              return nativeDuration || 0;
            },
            configurable: true
          });

          Object.defineProperty(videoEl, 'paused', {
            get() {
              return nativePaused;
            },
            configurable: true
          });

          Object.defineProperty(videoEl, 'videoWidth', {
            get() {
              return lastVideoWidth || 0;
            },
            configurable: true
          });

          Object.defineProperty(videoEl, 'videoHeight', {
            get() {
              return lastVideoHeight || 0;
            },
            configurable: true
          });

          videoEl.play = function () {
            try {
              nativePaused = false;
              nativeSyncAnchorPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
              lastUserPlayActionAt = Date.now();
              nativeBridge.play();
              videoEl.dispatchEvent(new Event('play'));
              scheduleNativeSyncTick(false);
            } catch (e) {
              diag.logWarn('native.play', e);
            }
            return Promise.resolve();
          };

          videoEl.pause = function () {
            try {
              try {
                const pos = Number(nativeBridge.getCurrentTime());
                if (Number.isFinite(pos) && pos >= 0) nativeCurrentTime = pos;
              } catch (_) {}
              nativePaused = true;
              nativeSyncAnchorPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
              lastUserPlayActionAt = Date.now();
              nativeBridge.pause();
              videoEl.dispatchEvent(new Event('pause'));
              scheduleNativeSyncTick(true);
            } catch (e) {
              diag.logWarn('native.pause', e);
            }
          };

          syncNativePlayerBounds();
          try { nativeBridge.setBoost(getAudioBoost()); } catch (e) { diag.logWarn('native.setBoost', e); }
          scheduleNativeSyncTick(true);
        } catch (e) {
          diag.logWarn('native.activateFallback', e);
        }
      };
    }

    function clearWallpaperCutout() {
      const wp = document.getElementById('appWallpaper');
      if (!wp) return;
      wp.style.clipPath = '';
      wp.style.webkitClipPath = '';
    }

    function stopYtSyncTimer() {
      if (ytSyncTimer) {
        clearInterval(ytSyncTimer);
        ytSyncTimer = null;
      }
    }

    function deactivateWebEmbed() {
      ytPlaySeq++;
      stopYtSyncTimer();
      usingWebEmbed = false;
      embedPaused = true;
      embedCurrentTime = 0;
      embedDuration = 0;
      embedAnchorPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      embedPendingSeekSec = null;
      embedPendingPlay = false;

      if (ytPlayer) {
        try {
          if (typeof ytPlayer.destroy === 'function') ytPlayer.destroy();
        } catch (e) {
          diag.logWarn('yt.destroy', e);
        }
        ytPlayer = null;
      }
      ytReady = false;

      if (webEmbedHostEl) {
        webEmbedHostEl.innerHTML = '';
      }
      if (playerBox) {
        playerBox.classList.remove('web-embed-active', 'web-embed-controlled');
      }
      try {
        delete videoEl.playbackRate;
        delete videoEl.volume;
        delete videoEl.muted;
      } catch (_) {}
      bridgeMod.deactivateNativeExoFallback(videoEl);
    }

    function patchVideoElForWebEmbed(onPlayCmd, onPauseCmd, onSeekCmd, defaultW = 1280, defaultH = 720, onRateCmd = null, onVolumeCmd = null) {
      lastVideoWidth = defaultW;
      lastVideoHeight = defaultH;
      embedPaused = true;
      embedCurrentTime = 0;
      embedDuration = 0;
      const initVol = parseInt(volSlider ? volSlider.value : '100', 10);
      embedVolume = Number.isFinite(initVol) ? Math.min(1, Math.max(0, initVol / 100)) : 1;
      embedMuted = false;
      embedAnchorPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();

      Object.defineProperty(videoEl, 'currentTime', {
        get() {
          if (embedPaused) return embedCurrentTime;
          const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
          const elapsed = Math.max(0, (nowMs - embedAnchorPerfMs) / 1000) * embedPlaybackRate;
          const est = embedCurrentTime + elapsed;
          return embedDuration > 0 ? Math.min(embedDuration, est) : est;
        },
        set(val) {
          const sec = Math.max(0, Number(val) || 0);
          embedCurrentTime = sec;
          embedAnchorPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
          if (typeof onSeekCmd === 'function') onSeekCmd(sec);
        },
        configurable: true
      });

      Object.defineProperty(videoEl, 'duration', {
        get() { return embedDuration || 0; },
        configurable: true
      });
      Object.defineProperty(videoEl, 'paused', {
        get() { return embedPaused; },
        configurable: true
      });
      Object.defineProperty(videoEl, 'videoWidth', {
        get() { return lastVideoWidth || defaultW; },
        configurable: true
      });
      Object.defineProperty(videoEl, 'videoHeight', {
        get() { return lastVideoHeight || defaultH; },
        configurable: true
      });
      Object.defineProperty(videoEl, 'playbackRate', {
        get() { return embedPlaybackRate; },
        set(val) {
          const next = Math.min(2, Math.max(0.25, Number(val) || 1));
          const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
          if (!embedPaused) {
            const elapsed = Math.max(0, (nowMs - embedAnchorPerfMs) / 1000) * embedPlaybackRate;
            embedCurrentTime = embedDuration > 0 ? Math.min(embedDuration, embedCurrentTime + elapsed) : (embedCurrentTime + elapsed);
            embedAnchorPerfMs = nowMs;
          }
          embedPlaybackRate = next;
          if (typeof onRateCmd === 'function') onRateCmd(next);
        },
        configurable: true
      });
      Object.defineProperty(videoEl, 'volume', {
        get() { return embedVolume; },
        set(val) {
          embedVolume = Math.min(1, Math.max(0, Number(val) || 0));
          if (typeof onVolumeCmd === 'function') onVolumeCmd(embedVolume, embedMuted);
        },
        configurable: true
      });
      Object.defineProperty(videoEl, 'muted', {
        get() { return embedMuted; },
        set(val) {
          embedMuted = Boolean(val);
          if (typeof onVolumeCmd === 'function') onVolumeCmd(embedVolume, embedMuted);
        },
        configurable: true
      });

      videoEl.play = function () {
        embedPaused = false;
        embedAnchorPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (typeof onPlayCmd === 'function') onPlayCmd();
        videoEl.dispatchEvent(new Event('play'));
        return Promise.resolve();
      };

      videoEl.pause = function () {
        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (!embedPaused) {
          const elapsed = Math.max(0, (nowMs - embedAnchorPerfMs) / 1000) * embedPlaybackRate;
          embedCurrentTime = embedDuration > 0 ? Math.min(embedDuration, embedCurrentTime + elapsed) : (embedCurrentTime + elapsed);
        }
        embedPaused = true;
        embedAnchorPerfMs = nowMs;
        if (typeof onPauseCmd === 'function') onPauseCmd();
        videoEl.dispatchEvent(new Event('pause'));
      };
    }

    function activateYouTubeEmbed(file) {
      usingWebEmbed = true;
      const seq = ++ytPlaySeq;
      const w = Number(file.width) || (file.isPortrait ? 720 : 1280);
      const h = Number(file.height) || (file.isPortrait ? 1280 : 720);

      if (playerBox) {
        playerBox.classList.add('web-embed-active', 'web-embed-controlled');
      }
      if (webEmbedHostEl) {
        webEmbedHostEl.innerHTML = '<div id="ytPlayerMount"></div>';
      }

      patchVideoElForWebEmbed(
        () => {
          embedPendingPlay = true;
          if (ytPlayer && ytReady && typeof ytPlayer.playVideo === 'function') {
            try { ytPlayer.playVideo(); } catch (_) {}
          }
        },
        () => {
          embedPendingPlay = false;
          if (ytPlayer && ytReady && typeof ytPlayer.pauseVideo === 'function') {
            try { ytPlayer.pauseVideo(); } catch (_) {}
          }
        },
        (sec) => {
          embedPendingSeekSec = sec;
          if (ytPlayer && ytReady && typeof ytPlayer.seekTo === 'function') {
            try { ytPlayer.seekTo(sec, true); } catch (_) {}
            embedPendingSeekSec = null;
          }
        },
        w,
        h,
        (rate) => {
          if (ytPlayer && ytReady && typeof ytPlayer.setPlaybackRate === 'function') {
            try { ytPlayer.setPlaybackRate(rate); } catch (_) {}
          }
        },
        (vol, muted) => {
          if (ytPlayer && ytReady) {
            try {
              if (muted && typeof ytPlayer.mute === 'function') ytPlayer.mute();
              else if (!muted && typeof ytPlayer.unMute === 'function') ytPlayer.unMute();
              if (typeof ytPlayer.setVolume === 'function') ytPlayer.setVolume(Math.round(vol * 100));
            } catch (_) {}
          }
        }
      );

      syncPlayerAspectRatio(w, h);
      const lm = linkMediaMod || (window.SubLyter && window.SubLyter.linkMedia);
      if (!lm || typeof lm.loadYouTubeIframeApi !== 'function') {
        diag.logWarn('yt.init', 'YouTube API loader unavailable');
        return;
      }

      lm.loadYouTubeIframeApi().then((YT) => {
        if (seq !== ytPlaySeq || !usingWebEmbed) return;
        const mount = document.getElementById('ytPlayerMount');
        if (!mount) return;
        const origin = (window.location && /^https?:/i.test(window.location.origin)) ? window.location.origin : undefined;
        ytPlayer = new YT.Player(mount, {
          videoId: file.youtubeId,
          width: '100%',
          height: '100%',
          host: 'https://www.youtube.com',
          playerVars: {
            autoplay: 0,
            controls: 0,
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            iv_load_policy: 3,
            cc_load_policy: 0,
            fs: 0,
            disablekb: 1,
            enablejsapi: 1,
            ...(origin ? { origin } : {})
          },
          events: {
            onReady: () => {
              if (seq !== ytPlaySeq) return;
              ytReady = true;
              try {
                const dur = Number(ytPlayer.getDuration && ytPlayer.getDuration()) || 0;
                if (dur > 0) {
                  embedDuration = dur;
                  videoEl.dispatchEvent(new Event('loadedmetadata'));
                }
                const volValNow = parseInt(volSlider.value, 10);
                if (Number.isFinite(volValNow) && typeof ytPlayer.setVolume === 'function') {
                  ytPlayer.setVolume(Math.min(100, Math.max(0, volValNow)));
                } else if (typeof ytPlayer.setVolume === 'function') {
                  ytPlayer.setVolume(Math.round(embedVolume * 100));
                }
                if (embedMuted && typeof ytPlayer.mute === 'function') {
                  ytPlayer.mute();
                } else if (!embedMuted && typeof ytPlayer.unMute === 'function') {
                  ytPlayer.unMute();
                }
                if (embedPlaybackRate !== 1 && typeof ytPlayer.setPlaybackRate === 'function') {
                  ytPlayer.setPlaybackRate(embedPlaybackRate);
                }
                if (embedPendingSeekSec !== null && typeof ytPlayer.seekTo === 'function') {
                  ytPlayer.seekTo(embedPendingSeekSec, true);
                  embedPendingSeekSec = null;
                }
                if (embedPendingPlay && typeof ytPlayer.playVideo === 'function') {
                  ytPlayer.playVideo();
                }
              } catch (e) {
                diag.logWarn('yt.onReady', e);
              }
              syncTimeUI();
              updateSubtitleFrame();
            },
            onStateChange: (ev) => {
              if (seq !== ytPlaySeq || !ytPlayer) return;
              const st = ev && ev.data;
              const YTState = YT.PlayerState || { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };
              const dur = Number(ytPlayer.getDuration && ytPlayer.getDuration()) || 0;
              if (dur > 0 && Math.abs(dur - embedDuration) > 0.1) {
                embedDuration = dur;
                videoEl.dispatchEvent(new Event('loadedmetadata'));
              }
              const pos = Number(ytPlayer.getCurrentTime && ytPlayer.getCurrentTime());
              if (Number.isFinite(pos) && pos >= 0) {
                embedCurrentTime = pos;
                embedAnchorPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
              }
              if (st === YTState.PLAYING) {
                embedPaused = false;
                embedPendingPlay = false;
                stopYtSyncTimer();
                ytSyncTimer = setInterval(() => {
                  if (!usingWebEmbed || !ytPlayer || !ytReady) return;
                  try {
                    const tNow = Number(ytPlayer.getCurrentTime());
                    if (Number.isFinite(tNow) && tNow >= 0) {
                      embedCurrentTime = tNow;
                      embedAnchorPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
                    }
                    const dNow = Number(ytPlayer.getDuration());
                    if (Number.isFinite(dNow) && dNow > 0 && Math.abs(dNow - embedDuration) > 0.2) {
                      embedDuration = dNow;
                    }
                  } catch (_) {}
                }, 150);
                videoEl.dispatchEvent(new Event('play'));
                startRenderLoop();
              } else if (st === YTState.PAUSED || st === YTState.ENDED || st === YTState.CUED) {
                embedPaused = true;
                stopYtSyncTimer();
                videoEl.dispatchEvent(new Event('pause'));
              }
              syncTimeUI();
              updateSubtitleFrame();
            },
            onError: (ev) => {
              diag.logWarn('yt.playerError', ev && ev.data);
              if (statusEl) {
                statusEl.innerText = t('status.ytEmbedBlocked', { code: (ev && ev.data) || 0 });
              }
            }
          }
        });
      }).catch((e) => {
        diag.logWarn('yt.apiLoad', e);
        if (statusEl) statusEl.innerText = 'YouTube Player error: ' + (e && e.message ? e.message : String(e));
      });
    }

    function setupPlayer(file, opts = {}) {
      const newSig = getFileSignature(file);
      const forceReload = Boolean(opts && opts.forceReload);
      const isNewMedia = Boolean(file && (forceReload || videoEl.dataset.fileSig !== newSig));
      if (isNewMedia) {
        lastVideoWidth = 0;
        lastVideoHeight = 0;
        lastTimeLabel = '';
        lastSeekPct = -1;
        if (seekBar) {
          seekBar.value = 0;
          seekBar.style.setProperty('--progress', '0%');
        }
        if (timeText) timeText.textContent = '0:00 / 0:00';
        playerBox.style.width = '';
        playerBox.style.height = '';
        playerBox.style.aspectRatio = '';
        playerBox.style.removeProperty('--video-ar');

        if (usingWebEmbed) {
          deactivateWebEmbed();
        }
        if (usingNativeExoFallback) {
          usingNativeExoFallback = false;
          if (nativeSyncTimer) {
            clearTimeout(nativeSyncTimer);
            nativeSyncTimer = null;
          }
          pauseNativeIfActive();
          // Удаляем monkey-patch свойства с <video>, чтобы обычные файлы играли нативно в WebView
          try {
        delete videoEl.playbackRate;
        delete videoEl.volume;
        delete videoEl.muted;
      } catch (_) {}
      bridgeMod.deactivateNativeExoFallback(videoEl);
        }
        clearWallpaperCutout();
        try { videoEl.pause(); } catch (_) {}
        if (mediaObjectURL) {
          URL.revokeObjectURL(mediaObjectURL);
          mediaObjectURL = null;
        }
        try {
          videoEl.removeAttribute('src');
          videoEl.load();
        } catch (_) {}

        document.documentElement.classList.remove('native-exo-fallback');
        document.body.classList.remove('native-exo-fallback');
        const b = bridgeMod.getBridge();
        if (b && typeof b.setPlayerVisibility === 'function') {
          try { b.setPlayerVisibility(false); } catch (e) { diag.logWarn('native.setVisibility', e); }
        }
        videoEl.poster = TRANSPARENT_POSTER;
      }

      playerBox.style.display = 'flex';
      playerActive = true;

      if (isNewMedia) {
        if (file.linkKind === 'youtube' && file.youtubeId) {
          activateYouTubeEmbed(file);
        } else if (file.isExternalMedia) {
          const b = bridgeMod.getBridge();
          if (b && window.__activateNativeExoFallback) {
            try {
              window.__activateNativeExoFallback();
            } catch (e) {
              diag.logWarn('player.externalFallback', e);
            }
          } else {
            videoEl.src = file.resolvedUrl || file.uri || '';
          }
        } else {
          mediaObjectURL = URL.createObjectURL(file);
          videoEl.src = mediaObjectURL + '#t=0.1';
          setTimeout(applyRealVideoPreviewPoster, 200);
        }
        videoEl.dataset.fileSig = newSig;
      }

      videoEl.playbackRate = parseFloat(speedSlider.value) || 1;
      syncPlayerAspectRatio(videoEl.videoWidth, videoEl.videoHeight);
      if (usingNativeExoFallback) {
        if (window.__syncNativePlayerBounds) {
          try { window.__syncNativePlayerBounds(true); } catch (_) {}
        }
        scheduleNativeSyncTick(true);
      }

      currentCueIdx = -2;
      lastRenderedCueKey = '';
      wordSpans = [];
      secondaryWordSpans = [];
      currentOrigLine = '';
      currentSecondaryCue = null;
      boxVisible = false;
      secBoxVisible = false;
      subtitleEl.innerHTML = '';
      subtitleEl.style.opacity = '0';
      if (secondarySubtitleEl) {
        secondarySubtitleEl.innerHTML = '';
        secondarySubtitleEl.style.opacity = '0';
        secondarySubtitleEl.classList.remove('has-dual-text');
      }
      if (overlayEl) overlayEl.classList.remove('has-secondary');

      updatePlayState();
      updateOverlayGeometry();
      updateSubtitleFrame();
      showControls();
      scheduleAudioTracksRefresh(200);

      if (isNewMedia && deps.autoPlayToggle && deps.autoPlayToggle.checked && getCues().length > 0) {
        try {
          const playRet = videoEl.play();
          if (playRet && typeof playRet.catch === 'function') playRet.catch(() => {});
        } catch (_) {}
      }
    }

    function deactivatePlayer() {
      stopRenderLoop();
      clearTimeout(hideControlsTimer);
      if (settingsMenu) settingsMenu.classList.remove('show');
      if (settingsBtn) settingsBtn.classList.remove('open');
      if (subMenu) subMenu.classList.remove('show');
      if (document.body.classList.contains('player-fullscreen-open') || document.fullscreenElement || document.webkitFullscreenElement) {
        exitFullscreenPlayer();
      }
      if (usingWebEmbed) {
        deactivateWebEmbed();
      }
      if (usingNativeExoFallback) {
        usingNativeExoFallback = false;
        if (nativeSyncTimer) {
          clearTimeout(nativeSyncTimer);
          nativeSyncTimer = null;
        }
        pauseNativeIfActive();
        try {
        delete videoEl.playbackRate;
        delete videoEl.volume;
        delete videoEl.muted;
      } catch (_) {}
      bridgeMod.deactivateNativeExoFallback(videoEl);
      }
      try { videoEl.pause(); } catch (_) {}
      if (mediaObjectURL) {
        URL.revokeObjectURL(mediaObjectURL);
        mediaObjectURL = null;
      }
      try {
        videoEl.removeAttribute('src');
        videoEl.load();
      } catch (_) {}
      delete videoEl.dataset.fileSig;
      lastVideoWidth = 0;
      lastVideoHeight = 0;
      playerActive = false;
      playerBox.style.display = 'none';
      playerBox.style.width = '';
      playerBox.style.height = '';
      playerBox.style.aspectRatio = '';
      playerBox.style.removeProperty('--video-ar');
      document.documentElement.classList.remove('native-exo-fallback');
      document.body.classList.remove('native-exo-fallback');
      clearWallpaperCutout();
      const b = bridgeMod.getBridge();
      if (b && typeof b.setPlayerVisibility === 'function') {
        try { b.setPlayerVisibility(false); } catch (e) { diag.logWarn('native.hide', e); }
      }
      if (seekBar) {
        seekBar.value = 0;
        seekBar.style.setProperty('--progress', '0%');
      }
      if (timeText) timeText.textContent = '0:00 / 0:00';
      lastTimeLabel = '';
      lastSeekPct = -1;
      wordSpans = [];
      secondaryWordSpans = [];
      currentCueIdx = -2;
      lastRenderedCueKey = '';
      lastValidCue = null;
      currentOrigLine = '';
      currentSecondaryCue = null;
      boxVisible = false;
      secBoxVisible = false;
      document.body?.classList.remove('player-playing');
      subtitleEl.innerHTML = '';
      subtitleEl.style.opacity = '0';
      if (secondarySubtitleEl) {
        secondarySubtitleEl.innerHTML = '';
        secondarySubtitleEl.style.opacity = '0';
        secondarySubtitleEl.classList.remove('has-dual-text');
      }
      if (overlayEl) overlayEl.classList.remove('has-secondary');
      releaseWakeLock();
    }

    function enterFullscreenPlayer() {
      document.documentElement.classList.add('player-fullscreen-open');
      document.body.classList.add('player-fullscreen-open');
      syncPlayerAspectRatio();
      const b = bridgeMod.getBridge();
      if (b && typeof b.setImmersiveFullscreen === 'function') {
        try { b.setImmersiveFullscreen(true); } catch (e) { diag.logWarn('native.immersiveEnter', e); }
      }
      setTimeout(() => syncPlayerAspectRatio(), 60);
    }

    function exitFullscreenPlayer() {
      settingsMenu.classList.remove('show');
      if (subMenu) subMenu.classList.remove('show');
      if (document.fullscreenElement || document.webkitFullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      }
      document.documentElement.classList.remove('player-fullscreen-open', 'player-fullscreen-portrait');
      document.body.classList.remove('player-fullscreen-open', 'player-fullscreen-portrait');
      syncPlayerAspectRatio();
      const b = bridgeMod.getBridge();
      if (b && typeof b.setImmersiveFullscreen === 'function') {
        try { b.setImmersiveFullscreen(false); } catch (e) { diag.logWarn('native.immersiveExit', e); }
      }
      if (b && typeof b.toggleLandscape === 'function') {
        try { b.toggleLandscape(false); } catch (e) { diag.logWarn('native.landscapeExit', e); }
      }
      setTimeout(() => syncPlayerAspectRatio(), 60);
    }

    function positionPlayerSettingsMenu() {
      if (!settingsMenu.classList.contains('show')) return;
      const isFs = document.body.classList.contains('player-fullscreen-open') || Boolean(document.fullscreenElement || document.webkitFullscreenElement);
      if (isFs) {
        settingsMenu.style.right = '14px';
        settingsMenu.style.bottom = '54px';
        settingsMenu.style.maxHeight = 'calc(100dvh - 68px)';
        return;
      }
      const rect = settingsBtn.getBoundingClientRect();
      const pRect = playerBox ? playerBox.getBoundingClientRect() : rect;
      const vw = window.innerWidth || document.documentElement.clientWidth || 360;
      const vh = window.innerHeight || document.documentElement.clientHeight || 780;
      let rightPx = Math.max(12, Math.round(vw - pRect.right + 8));
      if (vw - rightPx - 288 < 12) rightPx = 12;
      const bottomPx = Math.max(12, Math.round(vh - rect.top + 8));
      const availH = Math.max(180, Math.round(rect.top - 16));
      settingsMenu.style.right = rightPx + 'px';
      settingsMenu.style.bottom = bottomPx + 'px';
      settingsMenu.style.maxHeight = Math.min(380, availH) + 'px';
    }

    function positionPlayerSubMenu() {
      if (!subMenu || !subMenu.classList.contains('show') || !subMenuBtn) return;
      const isFs = document.body.classList.contains('player-fullscreen-open') || Boolean(document.fullscreenElement || document.webkitFullscreenElement);
      if (isFs) {
        subMenu.style.right = '14px';
        subMenu.style.bottom = '54px';
        subMenu.style.maxHeight = 'calc(100dvh - 68px)';
        return;
      }
      const rect = subMenuBtn.getBoundingClientRect();
      const pRect = playerBox ? playerBox.getBoundingClientRect() : rect;
      const vw = window.innerWidth || document.documentElement.clientWidth || 360;
      const vh = window.innerHeight || document.documentElement.clientHeight || 780;
      let rightPx = Math.max(12, Math.round(vw - pRect.right + 8));
      if (vw - rightPx - 288 < 12) rightPx = 12;
      const bottomPx = Math.max(12, Math.round(vh - rect.top + 8));
      const availH = Math.max(180, Math.round(rect.top - 16));
      subMenu.style.right = rightPx + 'px';
      subMenu.style.bottom = bottomPx + 'px';
      subMenu.style.maxHeight = Math.min(380, availH) + 'px';
    }

    function showSeekFlash(direction, totalDelta) {
      const old = playerBox.querySelector('.seek-flash.' + direction);
      if (old) old.remove();
      const el = document.createElement('div');
      el.className = 'seek-flash ' + direction;
      const chevSvg = direction === 'left'
        ? '<svg viewBox="0 0 24 24"><polyline points="15 6 9 12 15 18"/></svg>'
        : '<svg viewBox="0 0 24 24"><polyline points="9 6 15 12 9 18"/></svg>';
      const label = totalDelta < 0 ? `−${Math.abs(totalDelta)}s` : `+${totalDelta}s`;
      el.innerHTML = `<div class="seek-chevrons" aria-hidden="true"><i>${chevSvg}</i><i>${chevSvg}</i><i>${chevSvg}</i></div><span class="seek-sec">${label}</span>`;
      playerBox.appendChild(el);
      setTimeout(() => el.remove(), 760);
    }

    function seekBy(delta) {
      const maxT = isFinite(videoEl.duration) ? videoEl.duration : Infinity;
      videoEl.currentTime = Math.max(0, Math.min(maxT, videoEl.currentTime + delta));
      syncTimeUI();
      updateSubtitleFrame();
    }

    /* ---- Слушатели плеера ---- */
    window.__onNativeVideoSizeChanged = (w, h) => syncPlayerAspectRatio(w, h);
    window.__onNativeAudioTracksUpdated = () => scheduleAudioTracksRefresh(120);

    videoEl.addEventListener('play', updatePlayState);
    videoEl.addEventListener('playing', updatePlayState);
    videoEl.addEventListener('pause', updatePlayState);
    videoEl.addEventListener('canplay', () => {
      updateOverlayGeometry();
      updateSubtitleFrame();
    });
    videoEl.addEventListener('timeupdate', () => {
      if (!playerActive) return;
      if (!videoEl.paused && !rafId) startRenderLoop();
      updateSubtitleFrame();
      syncTimeUI();
    });
    videoEl.addEventListener('loadedmetadata', () => {
      syncTimeUI();
      syncPlayerAspectRatio(videoEl.videoWidth, videoEl.videoHeight);
    });
    videoEl.addEventListener('loadeddata', () => {
      updateOverlayGeometry();
      if (videoEl.paused && videoEl.currentTime === 0) {
        try { videoEl.currentTime = 0.1; } catch (_) {}
      }
    });
    videoEl.addEventListener('resize', () => syncPlayerAspectRatio(videoEl.videoWidth, videoEl.videoHeight));
    videoEl.addEventListener('seeked', () => {
      syncTimeUI();
      updateSubtitleFrame();
      if (videoEl.paused && videoEl.currentTime > 0 && videoEl.currentTime <= 0.5 && videoEl.poster === TRANSPARENT_POSTER) {
        try {
          if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
            const c = document.createElement('canvas');
            const scale = Math.min(1, 640 / videoEl.videoWidth);
            c.width = Math.max(1, Math.round(videoEl.videoWidth * scale));
            c.height = Math.max(1, Math.round(videoEl.videoHeight * scale));
            c.getContext('2d').drawImage(videoEl, 0, 0, c.width, c.height);
            const dataUrl = c.toDataURL('image/jpeg', 0.82);
            if (dataUrl && dataUrl.length > 64) videoEl.poster = dataUrl;
          }
        } catch (e) {
          diag.logWarn('player.posterCapture', e);
        }
      }
    });
    videoEl.addEventListener('error', () => {
      if (usingWebEmbed) return;
      const b = bridgeMod.getBridge();
      if (b && !usingNativeExoFallback) {
        usingNativeExoFallback = true;
        if (window.__activateNativeExoFallback) window.__activateNativeExoFallback();
        return;
      }
      if (videoEl.error) {
        let msg = 'Playback error.';
        if (videoEl.error.code === 4) {
          msg = 'Browser does not support this video codec (e.g., MKV). Convert the file to MP4 (H.264).';
        }
        statusEl.innerText = msg;
      }
    });

    seekBar.addEventListener('input', () => {
      seekBar.dataset.dragging = 'true';
      seekBar.style.setProperty('--progress', seekBar.value + '%');
    });
    seekBar.addEventListener('change', () => {
      videoEl.currentTime = (seekBar.value / 100) * (videoEl.duration || 0);
      delete seekBar.dataset.dragging;
      syncTimeUI();
      updateSubtitleFrame();
    });

    fsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const isFull = document.body.classList.contains('player-fullscreen-open') || Boolean(document.fullscreenElement || document.webkitFullscreenElement);
      const b = bridgeMod.getBridge();
      if (!isFull) {
        const vw = Number(videoEl.videoWidth) || lastVideoWidth || 0;
        const vh = Number(videoEl.videoHeight) || lastVideoHeight || 0;
        const isPortraitVideo = vh > 0 && vw > 0 && vh > vw;
        document.documentElement.classList.toggle('player-fullscreen-portrait', isPortraitVideo);
        document.body.classList.toggle('player-fullscreen-portrait', isPortraitVideo);
        enterFullscreenPlayer();
        if (b && typeof b.toggleLandscape === 'function') {
          try { b.toggleLandscape(!isPortraitVideo); } catch (e) { diag.logWarn('native.landscapeEnter', e); }
        } else if (playerBox.requestFullscreen && !b) {
          playerBox.requestFullscreen().catch(() => {});
        }
      } else {
        exitFullscreenPlayer();
      }
    });

    const advGroup = settingsMenu.querySelector('#playerAdvancedGroup');
    const advBtn = settingsMenu.querySelector('#playerAdvancedBtn');
    if (advBtn && advGroup) {
      advBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = !advGroup.classList.contains('open');
        advGroup.classList.toggle('open', willOpen);
        advBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        if (willOpen) {
          if (typeof syncM3RangeSlider === 'function') {
            if (subOffsetEl) syncM3RangeSlider(subOffsetEl);
            if (subHoldEl) syncM3RangeSlider(subHoldEl);
          }
          setTimeout(() => {
            try { advGroup.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (_) {}
          }, 120);
        }
        showControls();
      });
    }

    settingsMenu.querySelectorAll('.yt-acc-header').forEach((hdr) => {
      hdr.addEventListener('click', (e) => {
        e.stopPropagation();
        const item = hdr.closest('.yt-acc-item');
        if (!item) return;
        const wasOpen = item.classList.contains('open');
        settingsMenu.querySelectorAll('.yt-acc-item.open').forEach((other) => other.classList.remove('open'));
        if (!wasOpen) {
          item.classList.add('open');
          setTimeout(() => {
            try { item.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (_) {}
          }, 120);
        }
      });
    });

    window.addEventListener('resize', positionPlayerSettingsMenu);
    window.addEventListener('scroll', positionPlayerSettingsMenu, { passive: true });
    window.addEventListener('resize', positionPlayerSubMenu);
    window.addEventListener('scroll', positionPlayerSubMenu, { passive: true });
    window.addEventListener('resize', () => syncPlayerAspectRatio());
    window.addEventListener('orientationchange', () => setTimeout(() => syncPlayerAspectRatio(), 160));
    document.addEventListener('fullscreenchange', () => setTimeout(() => syncPlayerAspectRatio(), 80));
    if (window.ResizeObserver) {
      const ro = new ResizeObserver(() => {
        updateOverlayGeometry();
        if (window.__syncNativePlayerBounds) window.__syncNativePlayerBounds();
      });
      ro.observe(playerBox);
      const topSecEl = document.getElementById('appTopSection');
      if (topSecEl) ro.observe(topSecEl);
    }
    bottomEl.addEventListener('input', updateOverlayGeometry);

    settingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (subMenu) subMenu.classList.remove('show');
      const willShow = !settingsMenu.classList.contains('show');
      settingsMenu.classList.toggle('show', willShow);
      settingsBtn.classList.toggle('open', willShow);
      if (willShow) positionPlayerSettingsMenu();
      showControls();
    });

    if (playerStyleBtn) {
      playerStyleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        settingsMenu.classList.remove('show');
        settingsBtn.classList.remove('open');
        if (subMenu) subMenu.classList.remove('show');
        if (typeof onOpenStyleSettings === 'function') {
          onOpenStyleSettings();
        }
      });
    }

    if (subMenuBtn && subMenu) {
      subMenuBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        settingsMenu.classList.remove('show');
        settingsBtn.classList.remove('open');
        const willShow = !subMenu.classList.contains('show');
        subMenu.classList.toggle('show', willShow);
        if (willShow) {
          positionPlayerSubMenu();
          if (typeof deps.onSubMenuOpened === 'function') {
            try { deps.onSubMenuOpened(); } catch (_) {}
          }
        }
        showControls();
      });
    }

    document.addEventListener('click', (e) => {
      if (settingsMenu.classList.contains('show')
        && !settingsMenu.contains(e.target)
        && !settingsBtn.contains(e.target)) {
        settingsMenu.classList.remove('show');
        settingsBtn.classList.remove('open');
        showControls();
      }
      if (subMenu && subMenu.classList.contains('show')
        && !subMenu.contains(e.target)
        && (!subMenuBtn || !subMenuBtn.contains(e.target))) {
        subMenu.classList.remove('show');
        showControls();
      }
    });

    playerBox.addEventListener('mousemove', showControls);
    playerBox.addEventListener('touchstart', showControls, { passive: true });

    let tapTimer = null;
    let lastTapSide = null;
    let seekAccum = 0;
    let firstTapPlayState = null;

    function replayCurrentCue() {
      const cues = getRenderCues(getCues(), false);
      if (!cues.length) return false;
      const cue = (currentCueIdx >= 0 && cues[currentCueIdx]) ? cues[currentCueIdx] : (lastValidCue || cues[0]);
      if (!cue) return false;
      const offsetSec = parseIntOr(subOffsetEl, 100) / 1000;
      videoEl.currentTime = Math.max(0, cue.start + offsetSec);
      syncTimeUI();
      updateSubtitleFrame();
      if (videoEl.paused) {
        videoEl.play().catch(() => {});
        showPlayFlash(true);
      }
      return true;
    }

    if (repeatLineBtn) {
      repeatLineBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        replayCurrentCue();
        showControls();
      });
    }

    if (shadowSpeedBtn) {
      shadowSpeedBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isSlow = Math.abs((videoEl.playbackRate || 1) - 0.75) < 0.05;
        setPlaybackSpeed(isSlow ? 1.0 : 0.75);
        showControls();
      });
    }

    playerBox.addEventListener('click', (e) => {
      if (controlsEl.contains(e.target) || settingsMenu.contains(e.target) || (subMenu && subMenu.contains(e.target)) || (e.target.closest && e.target.closest('#subtitleText .word.tappable, #subtitleSecondaryText .word.tappable'))) return;
      const rect = playerBox.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const side = x < rect.width / 2 ? 'left' : 'right';

      if (tapTimer && lastTapSide === side) {
        clearTimeout(tapTimer);
        tapTimer = null;

        if (firstTapPlayState === 'paused' && !videoEl.paused) {
          videoEl.pause();
          showPlayFlash(false);
        } else if (firstTapPlayState === 'playing' && videoEl.paused) {
          videoEl.play().catch(() => {});
          showPlayFlash(true);
        }

        const step = side === 'left' ? -10 : 10;
        seekAccum += step;
        seekBy(step);
        triggerHaptic('tick');
        showSeekFlash(side, seekAccum);

        firstTapPlayState = null;
        tapTimer = setTimeout(() => {
          tapTimer = null;
          lastTapSide = null;
          seekAccum = 0;
        }, 380);
        return;
      }

      if (tapTimer) {
        clearTimeout(tapTimer);
        tapTimer = null;
        seekAccum = 0;
      }

      lastTapSide = side;
      firstTapPlayState = videoEl.paused ? 'paused' : 'playing';
      togglePlay();
      triggerHaptic('click');
      showControls();

      tapTimer = setTimeout(() => {
        tapTimer = null;
        lastTapSide = null;
        firstTapPlayState = null;
        seekAccum = 0;
      }, 280);
    });

    document.addEventListener('keydown', (e) => {
      if (!playerActive) return;
      const tag = document.activeElement && document.activeElement.tagName;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(tag)) return;

      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
        showControls();
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        seekBy(5);
        showControls();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        seekBy(-5);
        showControls();
      } else if (e.code === 'Escape') {
        e.preventDefault();
        exitFullscreenPlayer();
      } else if (e.code === 'KeyF') {
        e.preventDefault();
        if (!document.fullscreenElement) playerBox.requestFullscreen?.();
        else document.exitFullscreen?.();
      }
    });

    return {
      setupPlayer,
      deactivatePlayer,
      syncPlayerAspectRatio,
      syncSubPrefs,
      updateOverlayGeometry,
      updateSubtitleFrame,
      syncTimeUI,
      togglePlay,
      replayCurrentCue,
      setPlaybackSpeed,
      getPlaybackSpeed: () => Number(videoEl.playbackRate) || 1,
      getCurrentCue: () => {
        const cues = getRenderCues(getCues(), false);
        return (currentCueIdx >= 0 && cues[currentCueIdx]) ? cues[currentCueIdx] : lastValidCue;
      },
      formatTime,
      isPlayerActive: () => playerActive,
      resetOverlayState() {
        wordSpans = [];
        secondaryWordSpans = [];
        currentCueIdx = -2;
        lastRenderedCueKey = '';
        lastCuesRef = null;
        lastCuesLen = -1;
        cachedFullCuesSrc = null;
        cachedFullCuesLen = -1;
        cachedFullCuesResult = null;
        cachedFullOrigSrc = null;
        cachedFullOrigLen = -1;
        cachedFullOrigResult = null;
        cachedDualMainSrc = null;
        cachedDualMainLen = -1;
        cachedDualOrigSrc = null;
        cachedDualOrigLen = -1;
        cachedDualMode = '';
        cachedDualResult = null;
        lastValidCue = null;
        currentOrigLine = '';
        currentSecondaryCue = null;
        boxVisible = false;
        secBoxVisible = false;
        lastTimeLabel = '';
        lastSeekPct = -1;
        document.body?.classList.remove('player-playing');
        subtitleEl.innerHTML = '';
        subtitleEl.style.opacity = '0';
        if (secondarySubtitleEl) {
          secondarySubtitleEl.innerHTML = '';
          secondarySubtitleEl.style.opacity = '0';
          secondarySubtitleEl.classList.remove('has-dual-text');
        }
        if (overlayEl) overlayEl.classList.remove('has-secondary');
      },
      resetCueCursor() {
        currentCueIdx = -2;
        lastRenderedCueKey = '';
      }
    };
  }

  root.player = { createPlayerController };
})();
