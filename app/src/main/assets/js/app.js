(function () {
  'use strict';

  const root = window.SubLyter = window.SubLyter || {};
  const diag = root.diagnostics || { logWarn() {}, logError() {} };
  const bridgeMod = root.bridge;
  const storageMod = root.storage;
  const subtitlesMod = root.subtitles;
  const linkMediaMod = root.linkMedia;
  const groqMod = root.groq;
  const geminiMod = root.gemini;
  const themeMod = root.theme;
  const playerMod = root.player;
  const pipelineMod = root.audioPipeline;
  const i18nMod = root.i18n || {
    getLang: () => 'en',
    setLang: () => 'en',
    t: (k) => k,
    getAiOutputLanguageName: (l) => l || 'English',
    applyTranslations: () => {},
    onChange: () => () => {}
  };
  const t = i18nMod.t;

  const studioMod = root.studio;

  const $ = (id) => document.getElementById(id);

  /* ---- Wake Lock ---- */
  let wakeLock = null;
  async function requestWakeLock() {
    if ('wakeLock' in navigator && !wakeLock) {
      try {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } catch (e) {
        diag.logWarn('wakeLock.request', e);
      }
    }
  }
  function releaseWakeLock() {
    if (wakeLock) {
      wakeLock.release().catch(() => {});
      wakeLock = null;
    }
  }

  /* ---- Инициализация темы, обоев и пикеров цвета ---- */
  const themeCtrl = themeMod.initThemeModule(storageMod);

  /* ---- DOM-элементы ---- */
  const settingsToggle = $('settingsToggle');
  const globalSettings = $('globalSettings');
  const settingsBackdrop = $('settingsBackdrop');
  const closeSettingsBtn = $('closeSettingsBtn');
  const accentColorEl = $('accentColor');
  const apiKeysListEl = $('apiKeysList');
  const keysCountBadge = $('keysCountBadge');
  const dgKeysCountBadge = $('dgKeysCountBadge');
  const keyInput = $('apiKey');
  const keyInput2 = $('apiKey2');
  const deepgramKeyInput = $('deepgramApiKey');
  const geminiKeyInput = $('geminiApiKey');
  const geminiModelSelect = $('geminiModel');
  const aiActiveModelBadge = $('aiActiveModelBadge');

  const videoEl = $('videoPlayer');
  const playerBox = $('playerContainer');
  const overlayEl = $('subtitleOverlay');
  const subtitleEl = $('subtitleText');
  const statusEl = $('status');
  const btn = $('btn');
  const progressWrap = $('progressWrap');
  const progressBar = $('progressBar');
  const actionRow = $('actionRow');
  const exportFormat = $('exportFormat');
  const dlBtn = $('dlBtn');
  const openBtn = $('openBtn');
  const vttPanel = $('vttPanel');
  const aiSummaryBox = $('aiSummaryBox');
  const aiSummaryText = $('aiSummaryText');
  const aiChaptersList = $('aiChaptersList');
  const retryBtn = $('retryBtn');
  const dlWrap = $('dlWrap');
  const dlFormatMenu = $('dlFormatMenu');
  const shareFmtItem = $('shareFmtItem');
  const shareFmtExt = $('shareFmtExt');

  const sizeEl = $('subSize');
  const widthEl = $('subWidth');
  const bottomEl = $('subBottom');
  const bgToggle = $('bgToggle');
  const wordModeSelect = $('wordModeSelect');
  const fitModeSelect = $('fitModeSelect');
  const speedSlider = $('speedSlider');
  const speedVal = $('speedVal');
  const subOffsetEl = $('subOffset');
  const subOffsetVal = $('subOffsetVal');
  const subHoldEl = $('subHold');
  const subHoldVal = $('subHoldVal');
  const sizeVal = $('subSizeVal');
  const widthVal = $('subWidthVal');
  const bottomVal = $('subBottomVal');
  const volSlider = $('volSlider');
  const volVal = $('volVal');
  const subTextColorEl = $('subTextColor');
  const bgOpacityEl = $('bgOpacity');
  const autoPlayToggle = $('autoPlayToggle');
  const smoothHzEl = $('smoothHz');
  const boostSlider = $('boostSlider');
  const boostVal = $('boostVal');
  const llmModelEl = $('llmModel');
  const hallucinationFilterEl = $('hallucinationFilter');
  const smartSplitToggleEl = $('smartSplitToggle');
  const tinyAsrSyncToggleEl = $('tinyAsrSyncToggle');
  const tinyAsrSyncInfoEl = $('tinyAsrSyncInfo');
  const tinyAsrSyncNeedDownloadEl = $('tinyAsrSyncNeedDownload');
  const tinyAsrSyncOpenModelBtn = $('tinyAsrSyncOpenModelBtn');
  const fastAudioCompressEl = $('fastAudioCompress');
  const genModeEl = $('genMode');
  const genModeAllBtn = $('genModeAllBtn');
  const genModeProgressiveBtn = $('genModeProgressiveBtn');
  const whisperPromptEl = $('whisperPrompt');
  const audioTrackAccItem = $('audioTrackAccItem');
  const audioTrackSelect = $('audioTrackSelect');
  const audioTrackVal = $('audioTrackVal');

  /* ---- Состояние приложения ---- */
  let exportData = { vtt: null, srt: null, ass: null, txt: null };
  let currentFileName = 'subtitles';
  let cues = [];
  let cachedWhisper = {
    fileSig: '',
    model: '',
    rawSegments: [],
    rawWords: [],
    translations: {},
    activeLang: null,
    aiSummary: null
  };
  let cachedPartialChunks = { fileSig: '', model: '', chunks: {} };
  let activeAbortCtrl = null;
  let audioBoost = 100;
  let progressMaxReached = -1;
  let externalMedia = null;
  let lastPickedMediaUri = '';
  let pendingHistoryProject = null;
  let pendingHistoryRelinkArmed = false;
  let cachedApiKeys = null;
  let cachedDgApiKeys = null;
  let settingsSaveTimer = null;

  function syncDgKeysBadge(keys) {
    if (!dgKeysCountBadge) return;
    const count = keys.length;
    dgKeysCountBadge.style.color = '';
    dgKeysCountBadge.classList.toggle('keys-empty', count === 0);
    dgKeysCountBadge.classList.toggle('keys-ready', count > 0);
    dgKeysCountBadge.textContent = count === 0 ? t('keys.zero') : (count === 1 ? t('keys.one') : t('keys.many', { n: count }));
  }

  function getDeepgramApiKeys() {
    if (cachedDgApiKeys !== null) return cachedDgApiKeys;
    const raw = (deepgramKeyInput && deepgramKeyInput.value.trim()) || storageMod.getDeepgramApiKeyFromKeystore();
    const keys = storageMod.parseKeyList(raw);
    cachedDgApiKeys = keys;
    syncDgKeysBadge(keys);
    return keys;
  }

  function getDeepgramApiKey() {
    return getDeepgramApiKeys()[0] || '';
  }

  function getActiveWhisperModel() {
    const modelEl = $('model');
    const raw = modelEl ? modelEl.value : 'auto';
    if (raw === 'auto') {
      if (!getApiKeys().length && Boolean(getDeepgramApiKey())) return 'deepgram-nova-3';
      return 'whisper-large-v3-turbo';
    }
    return raw;
  }

  function getFileSignature(file) {
    if (!file) return '';
    if (file.savedSig) return file.savedSig;
    if (file.youtubeId) return `yt_${file.youtubeId}`;
    if (file.uri && file.isStream) return `url_${file.uri}`;
    if (file.uri && file.isExternalMedia) return `${file.name}_${file.size || 0}_${file.uri}`;
    return `${file.name}_${file.size || 0}_${file.lastModified || 0}`;
  }

  function getActiveFileUri(file) {
    if (!file) return '';
    if (file.uri) return file.uri;
    if (lastPickedMediaUri) return lastPickedMediaUri;
    const b = bridgeMod.getBridge();
    if (b && typeof b.getStoredMediaUri === 'function') return b.getStoredMediaUri() || '';
    return '';
  }

  function __virtualExternalFile(info) {
    return {
      name: info.name,
      size: info.size,
      mime: info.mime || 'video/*',
      type: info.mime || 'video/*',
      lastModified: Number(info.lastModified) || 0,
      uri: info.uri || '',
      resolvedUrl: info.resolvedUrl || '',
      audioUrl: info.audioUrl || '',
      embedUrl: info.embedUrl || '',
      linkKind: info.linkKind || '',
      youtubeId: info.youtubeId || '',
      vimeoId: info.vimeoId || '',
      isPortrait: Boolean(info.isPortrait),
      width: Number(info.width) || 0,
      height: Number(info.height) || 0,
      httpHeaders: info.httpHeaders || null,
      preloadedCaptions: Array.isArray(info.preloadedCaptions) ? info.preloadedCaptions : null,
      savedSig: info.savedSig || '',
      isExternalMedia: true,
      isStream: Boolean(info.isStream)
    };
  }

  function getActiveMedia() {
    const picked = $('mediaFile').files[0];
    if (picked) {
      const uri = getActiveFileUri(picked);
      if (uri && !picked.uri) {
        try { picked.uri = uri; } catch (_) {}
      }
      return picked;
    }
    const info = externalMedia;
    if (!info) return null;
    if (!info.file) info.file = __virtualExternalFile(info);
    return info.file;
  }

  /* ---- Модальное окно настроек и 4 вкладки Material You ---- */
  const SETTINGS_TABS = ['design', 'subtitles', 'style', 'advanced'];
  let activeSettingsTab = 'design';
  const settingsTabsEl = $('settingsTabs');
  const settingsTabIndicator = $('settingsTabIndicator');
  const settingsViewport = $('settingsViewport');
  const settingsTrack = $('settingsTrack');
  const settingsTabButtons = settingsTabsEl ? Array.from(settingsTabsEl.querySelectorAll('.m3-settings-tab')) : [];
  const settingsPanels = settingsTrack ? Array.from(settingsTrack.querySelectorAll('.m3-settings-panel')) : [];
  let cachedTabRects = [];
  let baseIndicatorW = 0;

  if (settingsViewport) {
    settingsViewport.addEventListener('scroll', () => {
      if (settingsViewport.scrollLeft !== 0) settingsViewport.scrollLeft = 0;
    }, { passive: true });
  }

  function cacheSettingsTabMetrics() {
    if (!settingsTabsEl || !settingsTabButtons.length) return;
    cachedTabRects = settingsTabButtons.map((btn) => ({
      left: btn.offsetLeft,
      width: btn.offsetWidth
    }));
    const w0 = cachedTabRects[0] && cachedTabRects[0].width;
    if (settingsTabIndicator && w0 > 0) {
      baseIndicatorW = w0;
      settingsTabIndicator.style.width = `${w0}px`;
    }
  }

  function positionSettingsIndicator(floatIdx, instant = false) {
    if (!settingsTabIndicator || !settingsTabButtons.length) return;
    if (!cachedTabRects.length || !(cachedTabRects[0] && cachedTabRects[0].width > 0)) {
      cacheSettingsTabMetrics();
    }
    if (!cachedTabRects.length) return;
    const maxIdx = cachedTabRects.length - 1;
    const clamped = Math.max(0, Math.min(maxIdx, Number(floatIdx) || 0));
    const i0 = Math.floor(clamped);
    const i1 = Math.min(maxIdx, i0 + 1);
    const frac = clamped - i0;
    const r0 = cachedTabRects[i0];
    const r1 = cachedTabRects[i1] || r0;
    if (!r0 || !(r0.width > 0)) return;
    const x = r0.left + (r1.left - r0.left) * frac;
    const w = r0.width + (r1.width - r0.width) * frac;
    const sx = baseIndicatorW > 0 ? (w / baseIndicatorW) : 1;
    if (instant) settingsTabIndicator.classList.add('dragging');
    settingsTabIndicator.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0) scaleX(${sx.toFixed(4)})`;
    if (instant) {
      void settingsTabIndicator.offsetWidth;
      settingsTabIndicator.classList.remove('dragging');
    }
  }

  function switchSettingsTab(tabName, opts = {}) {
    const next = SETTINGS_TABS.includes(tabName) ? tabName : 'design';
    const nextIdx = SETTINGS_TABS.indexOf(next);
    activeSettingsTab = next;
    if (settingsViewport && settingsViewport.scrollLeft !== 0) settingsViewport.scrollLeft = 0;

    settingsTabButtons.forEach((tabBtn) => {
      const on = tabBtn.dataset.settingsTab === next;
      tabBtn.classList.toggle('active', on);
      tabBtn.setAttribute('aria-selected', on ? 'true' : 'false');
    });

    settingsPanels.forEach((panel) => {
      const isNext = panel.dataset.settingsPanel === next;
      panel.classList.toggle('active', isNext);
      if (panel.style.transform) panel.style.transform = '';
      if (panel.style.opacity) panel.style.opacity = '';
      if (isNext && opts && opts.scrollTop === 0) {
        panel.scrollTop = 0;
      }
    });

    if (settingsTrack) {
      if (opts && opts.instant) {
        settingsTrack.classList.add('dragging');
        if (settingsTabIndicator) settingsTabIndicator.classList.add('dragging');
        settingsTrack.style.transform = `translate3d(-${nextIdx * 100}%, 0, 0)`;
        positionSettingsIndicator(nextIdx, true);
        void settingsTrack.offsetWidth;
        settingsTrack.classList.remove('dragging');
        if (settingsTabIndicator) settingsTabIndicator.classList.remove('dragging');
      } else {
        settingsTrack.classList.remove('dragging');
        if (settingsTabIndicator) settingsTabIndicator.classList.remove('dragging');
        settingsTrack.style.transform = `translate3d(-${nextIdx * 100}%, 0, 0)`;
        positionSettingsIndicator(nextIdx);
      }
    } else {
      positionSettingsIndicator(nextIdx, Boolean(opts && opts.instant));
    }
  }

  settingsTabButtons.forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => switchSettingsTab(tabBtn.dataset.settingsTab));
  });

  (function setupSettingsSwipe() {
    if (!globalSettings || !settingsViewport || !settingsTrack) return;
    let startX = 0;
    let startY = 0;
    let startT = 0;
    let lockStartX = 0;
    let lastX = 0;
    let prevX = 0;
    let lastT = 0;
    let prevT = 0;
    let dragBasePx = 0;
    let viewportW = 360;
    let mode = 'none';

    function isSettingsSwipeBlocked(target) {
      if (!target || !target.closest) return false;
      if (target.closest('input[type="range"]')) return true;
      const activeEl = document.activeElement;
      if (activeEl && target === activeEl && activeEl.matches && activeEl.matches('input[type="text"], input[type="password"], textarea')) {
        return true;
      }
      return false;
    }

    function readLiveTrackX(fallbackIdx) {
      try {
        const tf = getComputedStyle(settingsTrack).transform;
        if (tf && tf !== 'none') {
          if (typeof DOMMatrix === 'function') {
            const m = new DOMMatrix(tf);
            if (Number.isFinite(m.m41)) return m.m41;
          }
          const match = tf.match(/matrix\([^,]+,[^,]+,[^,]+,[^,]+,\s*([^,]+),/);
          if (match) {
            const v = parseFloat(match[1]);
            if (Number.isFinite(v)) return v;
          }
        }
      } catch (_) {}
      return -fallbackIdx * viewportW;
    }

    globalSettings.addEventListener('touchstart', (e) => {
      if (!globalSettings.classList.contains('show')) return;
      if (!e.touches || e.touches.length !== 1) return;
      if (isSettingsSwipeBlocked(e.target)) return;
      const touch = e.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;
      startT = Date.now();
      lockStartX = startX;
      prevX = lastX = startX;
      prevT = lastT = startT;
      viewportW = Math.max(200, settingsViewport.clientWidth || 360);
      const curIdx = SETTINGS_TABS.indexOf(activeSettingsTab);
      dragBasePx = readLiveTrackX(curIdx);
      mode = 'none';
    }, { passive: true });

    globalSettings.addEventListener('touchmove', (e) => {
      if (!globalSettings.classList.contains('show')) return;
      if (!e.touches || e.touches.length !== 1) return;
      if (mode === 'scroll') return;
      const touch = e.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (mode === 'none') {
        if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.08) {
          mode = 'horiz';
          lockStartX = touch.clientX;
          prevX = lastX = touch.clientX;
          prevT = lastT = Date.now();
          settingsTrack.classList.add('dragging');
          if (settingsTabIndicator) settingsTabIndicator.classList.add('dragging');
        } else if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx) * 1.12) {
          if (e.target && e.target.closest && e.target.closest('.m3-settings-viewport')) {
            mode = 'scroll';
            return;
          }
          mode = 'vert';
        } else {
          return;
        }
      }

      if (mode === 'vert') {
        if (e.cancelable) e.preventDefault();
        return;
      }
      if (e.cancelable) e.preventDefault();
      const now = Date.now();
      if (now - lastT >= 16) {
        prevX = lastX;
        prevT = lastT;
        lastX = touch.clientX;
        lastT = now;
      } else {
        lastX = touch.clientX;
        lastT = now;
      }
      const rawOffset = dragBasePx + (touch.clientX - lockStartX);
      const minOffset = -(SETTINGS_TABS.length - 1) * viewportW;
      let offsetPx = rawOffset;
      if (rawOffset > 0) {
        offsetPx = rawOffset * 0.24;
      } else if (rawOffset < minOffset) {
        offsetPx = minOffset + (rawOffset - minOffset) * 0.24;
      }
      settingsTrack.style.transform = `translate3d(${offsetPx}px, 0, 0)`;
      positionSettingsIndicator(-offsetPx / viewportW);
    }, { passive: false });

    function endSettingsSwipe(e) {
      const curMode = mode;
      mode = 'none';
      if (curMode === 'vert') {
        const touch = e.changedTouches && e.changedTouches[0];
        const endY = touch ? touch.clientY : startY;
        const dragDy = endY - startY;
        const curIdx = SETTINGS_TABS.indexOf(activeSettingsTab);
        if (Math.abs(dragDy) > 40) {
          const nextIdx = dragDy < 0
            ? Math.min(SETTINGS_TABS.length - 1, curIdx + 1)
            : Math.max(0, curIdx - 1);
          switchSettingsTab(SETTINGS_TABS[nextIdx]);
        }
        return;
      }
      if (curMode !== 'horiz') return;

      const touch = e.changedTouches && e.changedTouches[0];
      const endX = touch ? touch.clientX : lastX;
      const dragDx = endX - lockStartX;
      const recentDt = lastT - prevT;
      const vel = recentDt > 0
        ? Math.abs(lastX - prevX) / recentDt
        : Math.abs(dragDx) / Math.max(1, Date.now() - startT);
      const baseIdx = Math.round(-dragBasePx / viewportW);
      let nextIdx = Math.max(0, Math.min(SETTINGS_TABS.length - 1, baseIdx));
      const distThreshold = Math.max(36, viewportW * 0.18);
      if (Math.abs(dragDx) > distThreshold || (Math.abs(dragDx) > 14 && vel > 0.25)) {
        nextIdx = dragDx < 0
          ? Math.min(SETTINGS_TABS.length - 1, nextIdx + 1)
          : Math.max(0, nextIdx - 1);
      } else {
        const liveIdx = Math.round(-(dragBasePx + dragDx) / viewportW);
        nextIdx = Math.max(0, Math.min(SETTINGS_TABS.length - 1, liveIdx));
      }
      switchSettingsTab(SETTINGS_TABS[nextIdx]);
    }

    globalSettings.addEventListener('touchend', endSettingsSwipe, { passive: true });
    globalSettings.addEventListener('touchcancel', endSettingsSwipe, { passive: true });
  })();

  let resizeFitTimer = null;
  window.addEventListener('resize', () => {
    if (globalSettings && globalSettings.classList.contains('show')) {
      cacheSettingsTabMetrics();
      positionSettingsIndicator(SETTINGS_TABS.indexOf(activeSettingsTab), true);
    }
    clearTimeout(resizeFitTimer);
    resizeFitTimer = setTimeout(() => { fitAllInlineSelects(); }, 100);
  });

  let resumePlayerAfterSettings = false;
  function blurActiveInput(scopeEl) {
    const ae = document.activeElement;
    if (!ae || typeof ae.blur !== 'function') return;
    const tag = (ae.tagName || '').toUpperCase();
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && !ae.isContentEditable) return;
    if (!scopeEl || scopeEl.contains(ae)) {
      try { ae.blur(); } catch (_) {}
    }
  }
  let inlineSelectMeasureCtx = null;
  function fitInlineSelectWidth(sel) {
    if (!sel || !sel.options || sel.selectedIndex < 0) return;
    const row = sel.closest ? sel.closest('.global-row') : null;
    if (row && row.classList.contains('global-row-stack')) return;
    const opt = sel.options[sel.selectedIndex];
    const label = (opt && opt.textContent ? opt.textContent : '').trim();
    if (!label) return;
    if (!inlineSelectMeasureCtx) {
      const c = document.createElement('canvas');
      inlineSelectMeasureCtx = c.getContext ? c.getContext('2d') : null;
    }
    const cs = window.getComputedStyle ? window.getComputedStyle(sel) : null;
    const padL = cs ? (parseFloat(cs.paddingLeft) || 13) : 13;
    const padR = cs ? (parseFloat(cs.paddingRight) || 32) : 32;
    let textW = label.length * 7.6;
    if (inlineSelectMeasureCtx) {
      const fStyle = (cs && cs.fontStyle) || 'normal';
      const fWeight = (cs && cs.fontWeight) || '600';
      const fSize = (cs && cs.fontSize) || '13px';
      const fFamily = (cs && cs.fontFamily) || 'Inter, sans-serif';
      inlineSelectMeasureCtx.font = `${fStyle} ${fWeight} ${fSize} ${fFamily}`;
      textW = inlineSelectMeasureCtx.measureText(label).width;
    }
    const rowW = row && row.clientWidth > 0 ? row.clientWidth : 0;
    const maxW = rowW > 0 ? Math.min(210, Math.max(120, Math.floor(rowW * 0.62))) : 205;
    const targetW = Math.max(76, Math.min(maxW, Math.ceil(textW + padL + padR + 8)));
    sel.style.width = `${targetW}px`;
  }
  function fitAllInlineSelects() {
    if (!globalSettings) return;
    globalSettings.querySelectorAll('.global-row:not(.global-row-stack) select').forEach(fitInlineSelectWidth);
  }
  function openSettings(initialTab) {
    if (settingsViewport) settingsViewport.scrollLeft = 0;
    document.body.classList.add('global-settings-open');
    if (window.__syncNativePlayerBounds) window.__syncNativePlayerBounds(true);
    globalSettings.classList.add('show');
    settingsBackdrop.classList.add('show');
    settingsToggle.classList.add('open');
    const targetTab = (typeof initialTab === 'string' && SETTINGS_TABS.includes(initialTab))
      ? initialTab
      : activeSettingsTab;
    switchSettingsTab(targetTab, { instant: true });
    updateTinyAsrSyncInfoUI();
    if (tinyAsrSyncToggleEl && tinyAsrSyncToggleEl.checked) {
      refreshTinyAsrState();
    }
    requestAnimationFrame(() => {
      cacheSettingsTabMetrics();
      positionSettingsIndicator(SETTINGS_TABS.indexOf(activeSettingsTab), true);
      themeCtrl.syncAllM3Sliders();
      fitAllInlineSelects();
    });
  }
  function closeSettings() {
    blurActiveInput(globalSettings);
    document.body.classList.remove('global-settings-open');
    globalSettings.classList.remove('show');
    settingsBackdrop.classList.remove('show');
    settingsToggle.classList.remove('open');
    if (playerCtrl && playerCtrl.isPlayerActive()) {
      playerCtrl.updateOverlayGeometry();
      playerCtrl.updateSubtitleFrame();
    }
    if (window.__syncNativePlayerBounds) {
      window.__syncNativePlayerBounds(true);
      requestAnimationFrame(() => {
        if (window.__syncNativePlayerBounds) window.__syncNativePlayerBounds(true);
      });
    }
    if (resumePlayerAfterSettings) {
      resumePlayerAfterSettings = false;
      setTimeout(() => {
        if (playerCtrl && playerCtrl.isPlayerActive() && videoEl.paused) {
          try {
            const p = videoEl.play();
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch (_) {}
        }
      }, 80);
    }
  }
  settingsToggle.addEventListener('click', () => openSettings());
  settingsBackdrop.addEventListener('click', closeSettings);
  closeSettingsBtn.addEventListener('click', closeSettings);

  function openApiSettingsFocus(provider = 'groq') {
    openSettings('advanced');
    setTimeout(() => {
      const advPanel = $('settingsPanelAdvanced');
      if (advPanel) advPanel.scrollTop = 0;
      if (settingsViewport && settingsViewport.scrollLeft !== 0) settingsViewport.scrollLeft = 0;
      const targetEl = provider === 'deepgram' ? (deepgramKeyInput || apiKeysListEl) : apiKeysListEl;
      if (targetEl) {
        try {
          targetEl.focus({ preventScroll: true });
        } catch (_) {
          try { targetEl.focus(); } catch (__) {}
        }
        if (settingsViewport && settingsViewport.scrollLeft !== 0) settingsViewport.scrollLeft = 0;
      }
    }, 180);
  }

  /* ---- Управление API-ключами ---- */
  function syncKeysBadge(keys) {
    if (!keysCountBadge) return;
    const count = keys.length;
    keysCountBadge.style.color = '';
    keysCountBadge.classList.toggle('keys-empty', count === 0);
    keysCountBadge.classList.toggle('keys-ready', count > 0);
    keysCountBadge.textContent = count === 0 ? t('keys.zero') : (count === 1 ? t('keys.one') : t('keys.many', { n: count }));
  }

  function getApiKeys() {
    if (cachedApiKeys !== null) return cachedApiKeys;
    const raw = (apiKeysListEl && apiKeysListEl.value.trim()) || storageMod.getGroqApiKeysFromKeystore();
    const keys = storageMod.parseKeyList(raw);
    cachedApiKeys = keys;
    syncKeysBadge(keys);
    return keys;
  }

  const keyPool = new groqMod.KeyPool(getApiKeys);
  const dgKeyPool = new groqMod.KeyPool(getDeepgramApiKeys);

  function showMissingApiStatus(fromGenerate = false, provider = 'groq') {
    if (!statusEl) return;
    const msg = provider === 'deepgram'
      ? t('status.missingDeepgramKey')
      : (fromGenerate ? t('status.missingApiGen') : t('status.missingApiIdle'));
    statusEl.innerHTML = '';
    const wrap = document.createElement('span');
    wrap.className = 'status-api-hint';
    const txt = document.createElement('span');
    txt.textContent = msg;
    const goBtn = document.createElement('button');
    goBtn.type = 'button';
    goBtn.className = 'status-settings-btn';
    goBtn.textContent = t('status.openSettings');
    goBtn.addEventListener('click', () => openApiSettingsFocus(provider));
    wrap.appendChild(txt);
    wrap.appendChild(goBtn);
    statusEl.appendChild(wrap);
  }

  function refreshMissingApiStatusHint() {
    if (!statusEl) return;
    const hasAnyKey = getApiKeys().length > 0 || Boolean(getDeepgramApiKey());
    const hasMissingBtn = Boolean(statusEl.querySelector('.status-settings-btn'));
    if (!hasAnyKey) {
      if (!statusEl.textContent.trim() || hasMissingBtn) showMissingApiStatus(false, 'groq');
    } else if (hasMissingBtn) {
      statusEl.innerHTML = '';
    }
  }

  const initialGroqKeys = storageMod.getGroqApiKeysFromKeystore();
  if (apiKeysListEl) {
    apiKeysListEl.value = initialGroqKeys;
    const onKeysEdit = () => {
      const keys = storageMod.saveGroqApiKeys(apiKeysListEl.value);
      cachedApiKeys = keys;
      keyPool.reset();
      syncKeysBadge(keys);
      if (keyInput) keyInput.value = keys[0] || '';
      if (keyInput2) keyInput2.value = keys[1] || '';
      refreshMissingApiStatusHint();
      syncModelPickerUI();
    };
    apiKeysListEl.addEventListener('input', onKeysEdit);
    apiKeysListEl.addEventListener('change', onKeysEdit);
  }
  syncKeysBadge(getApiKeys());

  if (deepgramKeyInput) {
    deepgramKeyInput.value = storageMod.getDeepgramApiKeyFromKeystore();
    const onDgKeyEdit = () => {
      const dgKeys = storageMod.saveDeepgramApiKeys(deepgramKeyInput.value);
      cachedDgApiKeys = dgKeys;
      dgKeyPool.reset();
      syncDgKeysBadge(dgKeys);
      refreshMissingApiStatusHint();
      syncModelPickerUI();
    };
    deepgramKeyInput.addEventListener('input', onDgKeyEdit);
    deepgramKeyInput.addEventListener('change', onDgKeyEdit);
  }
  syncDgKeysBadge(getDeepgramApiKeys());
  refreshMissingApiStatusHint();

  geminiKeyInput.value = storageMod.getGeminiKeyFromKeystore();
  geminiKeyInput.addEventListener('input', () => storageMod.saveGeminiKeyToKeystore(geminiKeyInput.value));
  geminiKeyInput.addEventListener('change', () => storageMod.saveGeminiKeyToKeystore(geminiKeyInput.value));

  const savedGeminiModel = storageMod.safeGetStorage('gemini_model', 'gemini-helium');
  const hasGeminiOpt = savedGeminiModel && Array.from(geminiModelSelect.options).some((o) => o.value === savedGeminiModel);
  geminiModelSelect.value = hasGeminiOpt ? savedGeminiModel : 'gemini-helium';
  function syncModelBadge() {
    const opt = geminiModelSelect.options[geminiModelSelect.selectedIndex];
    aiActiveModelBadge.textContent = opt ? opt.textContent : 'Gemini 4 Hydrogen';
    storageMod.safeSetStorage('gemini_model', geminiModelSelect.value);
  }
  geminiModelSelect.addEventListener('change', syncModelBadge);
  syncModelBadge();

  /* ---- Прогресс ---- */
  function stripStatusEmojis(raw) {
    return String(raw || '')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0E}\u{FE0F}\u{200D}]/gu, '')
      .replace(/^[✓✔✕✖•·\-–—\s]+/, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  let cleaningStatusDom = false;
  function syncMinimalStatusUI() {
    if (!statusEl || cleaningStatusDom) return;
    cleaningStatusDom = true;
    try {
      const hasInteractive = Boolean(statusEl.children && statusEl.children.length > 0);
      if (!hasInteractive) {
        const cur = statusEl.textContent || '';
        const cleaned = stripStatusEmojis(cur);
        if (cleaned !== cur) statusEl.textContent = cleaned;
      }
      const isBusy = Boolean(activeAbortCtrl) && progressMaxReached >= 0 && progressMaxReached < 100;
      const isDone = !isBusy && !hasInteractive && progressMaxReached >= 100 && Boolean((statusEl.textContent || '').trim());
      statusEl.classList.toggle('is-busy', isBusy);
      statusEl.classList.toggle('is-done', isDone);
    } finally {
      cleaningStatusDom = false;
    }
  }

  if (statusEl && typeof MutationObserver === 'function') {
    const statusCleanObserver = new MutationObserver(() => syncMinimalStatusUI());
    statusCleanObserver.observe(statusEl, { childList: true, characterData: true, subtree: true });
  }

  function beginProgress() {
    progressMaxReached = 0;
    progressWrap.style.display = 'block';
    progressBar.style.width = '0%';
    syncMinimalStatusUI();
  }

  function syncForegroundStatus(text) {
    if (!activeAbortCtrl) return;
    const b = bridgeMod.getBridge();
    if (b && typeof b.updateForegroundProgress === 'function') {
      try {
        const msg = text || (statusEl && statusEl.innerText) || t('status.generating');
        b.updateForegroundProgress(msg, Math.max(0, Math.round(progressMaxReached)));
      } catch (_) {}
    }
  }

  function setProgress(pct) {
    if (pct === null) {
      progressWrap.style.display = 'none';
      progressBar.style.width = '0%';
      progressMaxReached = -1;
      syncMinimalStatusUI();
      return;
    }
    if (progressMaxReached < 0) {
      progressMaxReached = 0;
      progressWrap.style.display = 'block';
    }
    const value = Math.min(100, Math.max(0, Number(pct) || 0));
    progressMaxReached = Math.max(progressMaxReached, value);
    progressBar.style.width = progressMaxReached + '%';
    syncMinimalStatusUI();

    if (activeAbortCtrl) {
      const b = bridgeMod.getBridge();
      if (b && typeof b.updateForegroundProgress === 'function') {
        try {
          const msg = (statusEl && statusEl.innerText) ? statusEl.innerText : t('status.generating');
          b.updateForegroundProgress(msg, Math.round(progressMaxReached));
        } catch (_) {}
      }
    }
  }

  /* ---- Экспорт субтитров ---- */
  const STYLE_PRESETS = {
    classic: {
      size: 18, width: 85, bottom: 5,
      subAlign: 'center', subPos: 'bottom', dualOrder: 'trans-top', wordMode: 'hidden',
      fontFamily: "'Inter', -apple-system, sans-serif",
      textColor: '#ffffff', bg: true, bgOpacity: 62, bgStyle: 'black', subOutline: true
    },
    cinema: {
      size: 20, width: 88, bottom: 10,
      subAlign: 'center', subPos: 'bottom', dualOrder: 'trans-top', wordMode: 'full',
      fontFamily: "'Plus Jakarta Sans', 'Inter', sans-serif",
      textColor: '#fde047', bg: false, bgOpacity: 40, bgStyle: 'black', subOutline: true
    },
    minimal: {
      size: 17, width: 82, bottom: 11,
      subAlign: 'center', subPos: 'bottom', dualOrder: 'trans-top', wordMode: 'full',
      fontFamily: "'DM Sans', 'Inter', sans-serif",
      textColor: '#ffffff', bg: false, bgOpacity: 35, bgStyle: 'black', subOutline: true
    },
    glass: {
      size: 18, width: 86, bottom: 12,
      subAlign: 'center', subPos: 'bottom', dualOrder: 'trans-top', wordMode: 'hidden',
      fontFamily: "'Outfit', 'Inter', sans-serif",
      textColor: '#ffffff', bg: true, bgOpacity: 55, bgStyle: 'glass', subOutline: true
    },
    karaoke: {
      size: 21, width: 90, bottom: 13,
      subAlign: 'center', subPos: 'bottom', dualOrder: 'trans-top', wordMode: 'karaoke',
      fontFamily: "'Sora', 'Inter', sans-serif",
      textColor: '#38bdf8', bg: true, bgOpacity: 68, bgStyle: 'accent', subOutline: true
    },
    bold: {
      size: 26, width: 92, bottom: 14,
      subAlign: 'center', subPos: 'bottom', dualOrder: 'trans-top', wordMode: 'full',
      fontFamily: "'Montserrat', 'Inter', sans-serif",
      textColor: '#ffffff', bg: true, bgOpacity: 78, bgStyle: 'black', subOutline: true
    }
  };

  let styleSubAlign = 'center';
  let styleSubPos = 'bottom';
  let styleDualOrder = 'trans-top';
  let styleBgStyle = 'black';
  let styleSubOutline = true;
  let styleSpeakerSep = false;

  function buildSpeakerExportOpts() {
    return {
      showSpeakers: styleSpeakerSep,
      formatSpeaker: (n) => {
        const lbl = t('style.speakerLabel', { n });
        return lbl === 'style.speakerLabel' ? `Speaker ${n}` : lbl;
      }
    };
  }

  function buildAssStyleOpts() {
    const opEl = $('styleBgOpacity') || bgOpacityEl;
    return Object.assign({
      size: sizeEl.value,
      bottom: bottomEl.value,
      textColor: subTextColorEl.value,
      accentColor: accentColorEl.value,
      bgOpacity: opEl ? opEl.value : '62',
      bgEnabled: bgToggle.checked
    }, buildSpeakerExportOpts());
  }

  function getExportContent(fmt) {
    const key = fmt || 'vtt';
    if (!cues.length) return '';
    if (exportData[key] !== null && exportData[key] !== undefined) return exportData[key];
    const expOpts = buildSpeakerExportOpts();
    let out = '';
    if (key === 'vtt') out = subtitlesMod.generateVTT(cues, expOpts);
    else if (key === 'srt') out = subtitlesMod.generateSRT(cues, expOpts);
    else if (key === 'ass') out = subtitlesMod.generateASS(cues, buildAssStyleOpts());
    else if (key === 'txt') out = subtitlesMod.generateTXT(cues, expOpts);
    exportData[key] = out;
    return out;
  }

  function updateExportPreview() {
    const fmt = exportFormat.value || 'vtt';
    if (shareFmtExt) shareFmtExt.textContent = '.' + fmt.toUpperCase();
    if (vttPanel.classList.contains('hidden')) return;
    vttPanel.innerText = getExportContent(fmt);
  }
  exportFormat.addEventListener('change', updateExportPreview);

  function refreshAllExports() {
    exportData = { vtt: null, srt: null, ass: null, txt: null };
    updateExportPreview();
  }

  function downloadSubtitle(fmtOverride) {
    const fmt = fmtOverride || exportFormat.value || 'vtt';
    exportFormat.value = fmt;
    updateExportPreview();
    const content = getExportContent(fmt);
    if (!content) return;
    const b = bridgeMod.getBridge();
    if (b && typeof b.saveSubtitleFile === 'function') {
      const ok = b.saveSubtitleFile(`${currentFileName}.${fmt}`, content, fmt);
      if (ok) {
        statusEl.innerText = t('status.savedDownloads', { name: `${currentFileName}.${fmt}` });
        return;
      }
    }
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${currentFileName}.${fmt}`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  async function shareSubtitles(fmtOverride) {
    const fmt = fmtOverride || exportFormat.value || 'vtt';
    exportFormat.value = fmt;
    updateExportPreview();
    const content = getExportContent(fmt);
    if (!content) {
      statusEl.innerText = t('status.genFirst');
      return;
    }
    const safeFileName = `${currentFileName}.${fmt}`;
    const b = bridgeMod.getBridge();
    if (b && typeof b.shareSubtitleFile === 'function') {
      const ok = b.shareSubtitleFile(safeFileName, content, fmt);
      if (ok) return;
    }
    if (navigator.share) {
      try {
        const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
        const file = new File([blob], safeFileName, { type: 'text/plain' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: safeFileName, text: content });
          return;
        }
        await navigator.share({ title: safeFileName, text: content });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    downloadSubtitle(fmt);
  }

  /* ---- Контроллер плеера и Studio (1, 2, 3) ---- */
  let playerCtrl = null;
  let studioCtrl = null;
  let liveOriginalCues = [];
  let liveDualCues = [];
  let origCuesCache = { ref: null, len: -1, smart: null, list: [] };
  function getOriginalCues() {
    const raw = cachedWhisper.rawSegments || [];
    const smart = Boolean(smartSplitToggleEl && smartSplitToggleEl.checked);
    if (!raw.length) {
      origCuesCache = { ref: raw, len: 0, smart, list: [] };
      return liveOriginalCues.length ? liveOriginalCues : origCuesCache.list;
    }
    if (origCuesCache.ref === raw && origCuesCache.len === raw.length && origCuesCache.smart === smart) {
      return origCuesCache.list;
    }
    const built = subtitlesMod.buildCues(raw, cachedWhisper.rawWords || [], smart);
    origCuesCache = { ref: raw, len: raw.length, smart, list: built };
    return built;
  }

  function syncSubtitleAppearanceClasses(el, fontFamily, bgEnabled, wordMode) {
    if (!el) return;
    el.style.fontFamily = fontFamily;
    el.classList.toggle('bg-on', bgEnabled);
    el.classList.toggle('bg-off', !bgEnabled);
    el.classList.toggle('bg-style-black', styleBgStyle === 'black');
    el.classList.toggle('bg-style-glass', styleBgStyle === 'glass');
    el.classList.toggle('bg-style-accent', styleBgStyle === 'accent');
    el.classList.toggle('sub-outline-off', !styleSubOutline);
    el.classList.toggle('mode-karaoke', wordMode === 'karaoke');
    el.classList.toggle('mode-full', wordMode === 'full');
    el.classList.toggle('dual-orig-top', styleDualOrder === 'orig-top');
  }

  function syncOverlayPositionClasses(ovEl, enableSplit = true) {
    if (!ovEl) return;
    ovEl.dataset.subPos = styleSubPos;
    ovEl.dataset.dualOrder = styleDualOrder;
    ovEl.classList.toggle('pos-bottom', styleSubPos === 'bottom');
    ovEl.classList.toggle('pos-middle', styleSubPos === 'middle');
    ovEl.classList.toggle('pos-top', styleSubPos === 'top');
    const isSplit = Boolean(enableSplit) && (styleDualOrder === 'split-orig-top' || styleDualOrder === 'split-trans-top');
    ovEl.classList.toggle('dual-split', isSplit);
    ovEl.classList.toggle('dual-split-orig-top', isSplit && styleDualOrder === 'split-orig-top');
    ovEl.classList.toggle('dual-split-trans-top', isSplit && styleDualOrder === 'split-trans-top');
  }

  function syncStyleDesignerControls(opts) {
    const sizeInp = $('styleSubSize');
    const psSizeInp = $('psSubSize');
    const widthInp = $('styleSubWidth');
    const psWidthInp = $('psSubWidth');
    const bottomInp = $('styleSubBottom');
    const psBottomInp = $('psSubBottom');
    const opInp = $('styleBgOpacity');
    const psOpInp = $('psBgOpacity');
    const bgChk = $('styleBgToggle');
    const psBgChk = $('psBgToggle');
    const outChk = $('styleOutlineToggle');
    const psOutChk = $('psOutlineToggle');
    const spChk = $('styleSpeakerToggle');
    const psSpChk = $('psSpeakerToggle');
    const prevMainLines = document.querySelectorAll('#stylePreviewText .sub-main-line, #psPreviewText .sub-main-line');
    const fontSel = $('styleSubFont');
    const psFontSel = $('psSubFont');
    const colorCust = $('styleSubColorCustom');
    const psColorCust = $('psSubColorCustom');

    if (sizeInp) { sizeInp.value = String(opts.size); themeCtrl.syncM3RangeSlider(sizeInp); }
    if (psSizeInp) { psSizeInp.value = String(opts.size); themeCtrl.syncM3RangeSlider(psSizeInp); }
    if ($('styleSubSizeVal')) $('styleSubSizeVal').textContent = opts.size + 'px';
    if ($('psSubSizeVal')) $('psSubSizeVal').textContent = opts.size + 'px';
    if ($('psQuickSizeVal')) $('psQuickSizeVal').textContent = opts.size + 'px';

    if (widthInp) { widthInp.value = String(opts.width); themeCtrl.syncM3RangeSlider(widthInp); }
    if (psWidthInp) { psWidthInp.value = String(opts.width); themeCtrl.syncM3RangeSlider(psWidthInp); }
    if ($('styleSubWidthVal')) $('styleSubWidthVal').textContent = opts.width + '%';
    if ($('psSubWidthVal')) $('psSubWidthVal').textContent = opts.width + '%';

    if (bottomInp) { bottomInp.value = String(opts.bottom); themeCtrl.syncM3RangeSlider(bottomInp); }
    if (psBottomInp) { psBottomInp.value = String(opts.bottom); themeCtrl.syncM3RangeSlider(psBottomInp); }
    if ($('styleSubBottomVal')) $('styleSubBottomVal').textContent = opts.bottom + '%';
    if ($('psSubBottomVal')) $('psSubBottomVal').textContent = opts.bottom + '%';

    if (opInp) { opInp.value = String(opts.bgOpacity); themeCtrl.syncM3RangeSlider(opInp); }
    if (psOpInp) { psOpInp.value = String(opts.bgOpacity); themeCtrl.syncM3RangeSlider(psOpInp); }
    if ($('styleBgOpacityVal')) $('styleBgOpacityVal').textContent = opts.bgOpacity + '%';
    if ($('psBgOpacityVal')) $('psBgOpacityVal').textContent = opts.bgOpacity + '%';

    if (bgChk) bgChk.checked = opts.bgEnabled;
    if (psBgChk) psBgChk.checked = opts.bgEnabled;
    if ($('psQuickBgBtn')) $('psQuickBgBtn').classList.toggle('active', opts.bgEnabled);
    if (outChk) outChk.checked = styleSubOutline;
    if (psOutChk) psOutChk.checked = styleSubOutline;
    if (spChk) spChk.checked = styleSpeakerSep;
    if (psSpChk) psSpChk.checked = styleSpeakerSep;
    prevMainLines.forEach((lineEl) => {
      lineEl.classList.toggle('speaker-color-preview', styleSpeakerSep);
    });
    if (fontSel && Array.from(fontSel.options).some((o) => o.value === opts.fontFamily)) {
      fontSel.value = opts.fontFamily;
    }
    if (psFontSel && Array.from(psFontSel.options).some((o) => o.value === opts.fontFamily)) {
      psFontSel.value = opts.fontFamily;
    }
    if (colorCust) colorCust.value = opts.textColor;
    if (psColorCust) psColorCust.value = opts.textColor;

    [$('styleBgOpacityBlock'), $('styleBgStyleBlock'), $('psBgOpacityBlock'), $('psBgStyleBlock')].forEach((blk) => {
      if (!blk) return;
      blk.style.opacity = opts.bgEnabled ? '1' : '0.45';
      blk.style.pointerEvents = opts.bgEnabled ? 'auto' : 'none';
    });

    const colorNorm = String(opts.textColor || '').toLowerCase();
    document.querySelectorAll('#styleColorSwatches [data-sub-color], #psColorSwatches [data-sub-color]').forEach((btn) => {
      btn.classList.toggle('active', String(btn.dataset.subColor || '').toLowerCase() === colorNorm);
    });
    document.querySelectorAll('#styleAlignGroup [data-sub-align], #psAlignGroup [data-sub-align]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.subAlign === styleSubAlign);
    });
    document.querySelectorAll('#stylePosGroup [data-sub-pos], #psPosGroup [data-sub-pos]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.subPos === styleSubPos);
    });
    document.querySelectorAll('#styleDualOrderGroup [data-dual-order], #psDualOrderGroup [data-dual-order]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.dualOrder === styleDualOrder);
    });
    document.querySelectorAll('#styleWordModeGroup [data-word-mode], #psWordModeGroup [data-word-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.wordMode === opts.wordMode);
    });
    document.querySelectorAll('#styleBgStyleGroup [data-bg-style], #psBgStyleGroup [data-bg-style]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.bgStyle === styleBgStyle);
    });
    document.querySelectorAll('#stylePresetsGrid [data-style-preset], #psPresetsGrid [data-style-preset]').forEach((btn) => {
      const p = STYLE_PRESETS[btn.dataset.stylePreset];
      const matches = Boolean(p) &&
        Number(opts.size) === p.size &&
        Number(opts.width) === p.width &&
        Number(opts.bottom) === p.bottom &&
        styleSubAlign === p.subAlign &&
        opts.wordMode === p.wordMode &&
        opts.fontFamily === p.fontFamily &&
        colorNorm === p.textColor.toLowerCase() &&
        Boolean(opts.bgEnabled) === p.bg &&
        Number(opts.bgOpacity) === p.bgOpacity &&
        styleBgStyle === p.bgStyle &&
        Boolean(styleSubOutline) === p.subOutline;
      btn.classList.toggle('active', matches);
    });
  }

  function applySettings() {
    const size = Math.min(48, Math.max(12, parseInt(sizeEl.value, 10) || 18));
    const width = Math.min(100, Math.max(30, parseInt(widthEl.value, 10) || 85));
    const parsedBottom = parseInt(bottomEl.value, 10);
    const bottom = Math.min(35, Math.max(0, Number.isFinite(parsedBottom) ? parsedBottom : 5));
    const wordMode = wordModeSelect.value || 'full';
    const fitMode = fitModeSelect.value || 'contain';
    const textColor = subTextColorEl.value;
    const styleFontEl = $('styleSubFont');
    const fontFamily = (styleFontEl && styleFontEl.value) ? styleFontEl.value : "'Inter', -apple-system, sans-serif";
    const styleOpEl = $('styleBgOpacity');
    const bgOpacity = String(Math.min(95, Math.max(10, parseInt((styleOpEl || bgOpacityEl || {}).value, 10) || 62)));
    const smoothHz = smoothHzEl ? Math.min(144, Math.max(15, parseInt(smoothHzEl.value, 10) || 90)) : 90;
    const boost = Math.min(200, Math.max(100, parseInt(boostSlider.value, 10) || 100));
    audioBoost = boost;
    window.__nativeSyncHz = smoothHz;
    if (boostVal) boostVal.textContent = boost + '%';

    const parsedOffset = parseInt(subOffsetEl.value, 10);
    const subOffset = Number.isFinite(parsedOffset) ? parsedOffset : 100;
    const parsedHold = parseInt(subHoldEl.value, 10);
    const subHold = Number.isFinite(parsedHold) ? parsedHold : 150;

    const justifyMap = { left: 'flex-start', center: 'center', right: 'flex-end' };
    const styleRoot = document.documentElement.style;
    styleRoot.setProperty('--sub-size', size + 'px');
    styleRoot.setProperty('--preview-sub-size', Math.max(10, Math.round(size * 0.72)) + 'px');
    styleRoot.setProperty('--sub-width', width + '%');
    styleRoot.setProperty('--sub-bottom', bottom + '%');
    styleRoot.setProperty('--preview-sub-bottom', bottom + '%');
    styleRoot.setProperty('--sub-justify', justifyMap[styleSubAlign] || 'center');
    styleRoot.setProperty('--sub-align', styleSubAlign);
    styleRoot.setProperty('--sub-color', textColor);
    styleRoot.setProperty('--sub-font', fontFamily);
    styleRoot.setProperty('--bg-opacity', bgOpacity);

    sizeVal.textContent = size + 'px';
    widthVal.textContent = width + '%';
    bottomVal.textContent = bottom + '%';
    subOffsetVal.textContent = subOffset + ' ms';
    subHoldVal.textContent = subHold + ' ms';
    const fitModeValEl = $('fitModeVal');
    if (fitModeValEl && fitModeSelect.selectedIndex >= 0) {
      fitModeValEl.textContent = fitModeSelect.options[fitModeSelect.selectedIndex].textContent;
    }
    const wordModeValEl = $('wordModeVal');
    if (wordModeValEl && wordModeSelect.selectedIndex >= 0) {
      wordModeValEl.textContent = wordModeSelect.options[wordModeSelect.selectedIndex].textContent;
    }

    const dualEnabledForPlayer = studioCtrl && typeof studioCtrl.isDualSubEnabled === 'function'
      ? Boolean(studioCtrl.isDualSubEnabled())
      : true;
    videoEl.classList.toggle('fill-crop', fitMode === 'cover');
    videoEl.classList.toggle('fill-stretch', fitMode === 'fill');
    syncOverlayPositionClasses(overlayEl, dualEnabledForPlayer);
    syncOverlayPositionClasses($('stylePreviewOverlay'), true);
    syncOverlayPositionClasses($('psPreviewOverlay'), true);
    syncSubtitleAppearanceClasses(subtitleEl, fontFamily, bgToggle.checked, wordMode);
    syncSubtitleAppearanceClasses($('subtitleSecondaryText'), fontFamily, bgToggle.checked, wordMode);
    syncSubtitleAppearanceClasses($('stylePreviewText'), fontFamily, bgToggle.checked, wordMode);
    syncSubtitleAppearanceClasses($('stylePreviewSecondaryText'), fontFamily, bgToggle.checked, wordMode);
    syncSubtitleAppearanceClasses($('psPreviewText'), fontFamily, bgToggle.checked, wordMode);
    syncSubtitleAppearanceClasses($('psPreviewSecondaryText'), fontFamily, bgToggle.checked, wordMode);
    syncStyleDesignerControls({ size, width, bottom, wordMode, fontFamily, textColor, bgEnabled: bgToggle.checked, bgOpacity });

    exportData.ass = null;
    if (!vttPanel.classList.contains('hidden') && exportFormat.value === 'ass') {
      updateExportPreview();
    }
    if (playerCtrl) {
      if (typeof playerCtrl.syncSubPrefs === 'function') playerCtrl.syncSubPrefs();
      if (playerCtrl.isPlayerActive()) {
        playerCtrl.updateOverlayGeometry();
        playerCtrl.updateSubtitleFrame();
      }
    }

    const payload = JSON.stringify({
      size, width, bottom,
      bg: bgToggle.checked,
      wordMode, fitMode,
      textColor, fontFamily, bgOpacity, smoothHz, boost,
      subAlign: styleSubAlign,
      subPos: styleSubPos,
      dualOrder: styleDualOrder,
      bgStyle: styleBgStyle,
      subOutline: styleSubOutline,
      speakerSeparation: styleSpeakerSep,
      subOffset, subHold,
      autoPlay: autoPlayToggle.checked,
      llmModel: llmModelEl.value,
      hallucinationFilter: hallucinationFilterEl.checked,
      smartSplit: smartSplitToggleEl.checked,
      tinyAsrSync: tinyAsrSyncToggleEl ? tinyAsrSyncToggleEl.checked : true,
      fastAudioCompress: fastAudioCompressEl.checked,
      genMode: genModeEl ? genModeEl.value : 'progressive',
      whisperPrompt: whisperPromptEl.value
    });
    if (settingsSaveTimer) clearTimeout(settingsSaveTimer);
    settingsSaveTimer = setTimeout(() => {
      settingsSaveTimer = null;
      storageMod.safeSetStorage('groq_sub_settings', payload);
    }, 250);
  }

  const playerStyleSheetEl = $('playerStyleSheet');
  const playerStyleBackdropEl = $('playerStyleBackdrop');
  const closePlayerStyleBtn = $('closePlayerStyleBtn');
  let resumePlayerAfterStyle = false;

  function openPlayerStyleSheet() {
    if (!playerStyleSheetEl || !playerStyleBackdropEl) {
      openSettings('style');
      return;
    }
    playerStyleBackdropEl.classList.add('show');
    playerStyleSheetEl.classList.add('show');
    applySettings();
    requestAnimationFrame(() => {
      [$('psSubSize'), $('psSubWidth'), $('psSubBottom'), $('psBgOpacity')].forEach((r) => {
        if (r) themeCtrl.syncM3RangeSlider(r);
      });
    });
  }

  function closePlayerStyleSheet() {
    if (playerStyleBackdropEl) playerStyleBackdropEl.classList.remove('show');
    if (playerStyleSheetEl) playerStyleSheetEl.classList.remove('show');
    if (playerCtrl && playerCtrl.isPlayerActive()) {
      playerCtrl.updateOverlayGeometry();
      playerCtrl.updateSubtitleFrame();
    }
    if (resumePlayerAfterStyle) {
      resumePlayerAfterStyle = false;
      setTimeout(() => {
        if (playerCtrl && playerCtrl.isPlayerActive() && videoEl.paused) {
          try {
            const p = videoEl.play();
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch (_) {}
        }
      }, 80);
    }
  }

  if (playerStyleBackdropEl) playerStyleBackdropEl.addEventListener('click', closePlayerStyleSheet);
  if (closePlayerStyleBtn) closePlayerStyleBtn.addEventListener('click', closePlayerStyleSheet);
  document.querySelectorAll('#playerStyleTabs [data-ps-tab]').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      const target = tabBtn.dataset.psTab || 'look';
      document.querySelectorAll('#playerStyleTabs [data-ps-tab]').forEach((b) => {
        const on = b === tabBtn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      document.querySelectorAll('#playerStyleSheet [data-ps-pane]').forEach((pane) => {
        pane.classList.toggle('active', pane.dataset.psPane === target);
      });
      requestAnimationFrame(() => {
        [$('psSubSize'), $('psSubWidth'), $('psSubBottom'), $('psBgOpacity')].forEach((r) => {
          if (r) themeCtrl.syncM3RangeSlider(r);
        });
      });
    });
  });

  playerCtrl = playerMod.createPlayerController({
    videoEl,
    playerBox,
    overlayEl,
    subtitleEl,
    statusEl,
    seekBar: $('seekBar'),
    timeText: $('timeText'),
    fsBtn: $('fsBtn'),
    settingsBtn: $('settingsBtn'),
    settingsMenu: $('settingsMenu'),
    controlsEl: $('playerControls'),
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
    autoPlayToggle,
    audioTrackAccItem,
    audioTrackSelect,
    audioTrackVal,
    getCues: () => cues,
    getOriginalCues: () => {
      const dualLang = (studioCtrl && typeof studioCtrl.getDualSubLang === 'function')
        ? studioCtrl.getDualSubLang()
        : 'original';
      const activeTargetLang = ($('translateLang') && $('translateLang').value) || '';
      const mainLang = cachedWhisper.activeLang || (liveOriginalCues.length ? activeTargetLang : '');
      if (!dualLang || dualLang === 'original') {
        return mainLang ? getOriginalCues() : [];
      }
      if (mainLang && dualLang === mainLang) {
        return getOriginalCues();
      }
      return (cachedWhisper.translations && cachedWhisper.translations[dualLang]) || (liveDualCues.length ? liveDualCues : []);
    },
    getDualSubEnabled: () => (studioCtrl ? studioCtrl.isDualSubEnabled() : false),
    getSpeakerSepEnabled: () => styleSpeakerSep,
    t,
    onWordTap: (info) => {
      if (studioCtrl) studioCtrl.openWordLookup(info);
    },
    subMenuBtn: $('subMenuBtn'),
    subMenu: $('subMenu'),
    onSubMenuOpened: () => syncDualSubState(true),
    playerStyleBtn: $('playerStyleBtn'),
    onOpenStyleSettings: () => {
      if (playerCtrl && playerCtrl.isPlayerActive() && !videoEl.paused) {
        resumePlayerAfterStyle = true;
        try { videoEl.pause(); } catch (_) {}
      } else {
        resumePlayerAfterStyle = false;
      }
      openPlayerStyleSheet();
    },
    getAudioBoost: () => audioBoost,
    setAudioBoost: (v) => { audioBoost = v; },
    applySettings,
    syncM3RangeSlider: themeCtrl.syncM3RangeSlider,
    getFileSignature,
    requestWakeLock,
    releaseWakeLock
  });

  let dualAbortCtrl = null;
  function formatDualTrackLabel(langVal) {
    if (!langVal || langVal === 'original') return t('subMenu.origSpeech');
    return langVal;
  }

  function syncDualSubState(triggerTranslate = false) {
    const statusRef = $('dualSubStatus');
    const dualEnabled = Boolean(studioCtrl && typeof studioCtrl.isDualSubEnabled === 'function' && studioCtrl.isDualSubEnabled());
    const dualLang = (studioCtrl && typeof studioCtrl.getDualSubLang === 'function')
      ? studioCtrl.getDualSubLang()
      : 'original';
    if (!dualEnabled) {
      if (statusRef) statusRef.textContent = '';
      if (playerCtrl && playerCtrl.isPlayerActive()) playerCtrl.updateSubtitleFrame();
      return;
    }
    const sourceCues = getOriginalCues().length ? getOriginalCues() : cues;
    if (!sourceCues.length) {
      if (statusRef) statusRef.textContent = '';
      return;
    }
    const mainLang = cachedWhisper.activeLang || '';
    const mainLabel = formatDualTrackLabel(mainLang);
    if (!dualLang || dualLang === 'original' || (mainLang && dualLang === mainLang)) {
      if (statusRef) {
        statusRef.textContent = mainLang ? `✓ ${mainLabel} + ${t('subMenu.origSpeech')}` : '';
      }
      if (playerCtrl && playerCtrl.isPlayerActive()) playerCtrl.updateSubtitleFrame();
      return;
    }
    if (cachedWhisper.translations && cachedWhisper.translations[dualLang]) {
      if (statusRef) statusRef.textContent = `✓ ${mainLabel} + ${dualLang}`;
      if (playerCtrl && playerCtrl.isPlayerActive()) playerCtrl.updateSubtitleFrame();
      return;
    }
    if (triggerTranslate && !activeAbortCtrl) {
      ensureDualSubTrackReady(dualLang, statusRef);
    }
  }

  async function ensureDualSubTrackReady(dualLang, statusElRef) {
    const sourceCues = getOriginalCues().length ? getOriginalCues() : cues;
    const mainLang = cachedWhisper.activeLang || '';
    if (!dualLang || dualLang === 'original' || (mainLang && dualLang === mainLang) || !sourceCues.length) {
      if (statusElRef) {
        statusElRef.textContent = (sourceCues.length && mainLang)
          ? `✓ ${formatDualTrackLabel(mainLang)} + ${t('subMenu.origSpeech')}`
          : '';
      }
      if (playerCtrl && playerCtrl.isPlayerActive()) playerCtrl.updateSubtitleFrame();
      return;
    }
    if (cachedWhisper.translations && cachedWhisper.translations[dualLang]) {
      if (statusElRef) statusElRef.textContent = `✓ ${formatDualTrackLabel(mainLang)} + ${dualLang}`;
      if (playerCtrl && playerCtrl.isPlayerActive()) playerCtrl.updateSubtitleFrame();
      return;
    }
    const geminiKey = (geminiKeyInput && geminiKeyInput.value.trim()) || storageMod.getGeminiKeyFromKeystore();
    const geminiModel = (geminiModelSelect && geminiModelSelect.value) || 'gemini-2.5-flash';
    if (!getApiKeys().length && !geminiKey) {
      if (statusElRef) statusElRef.textContent = t('status.missingApiGen');
      return;
    }
    if (dualAbortCtrl) {
      try { dualAbortCtrl.abort(); } catch (_) {}
    }
    dualAbortCtrl = new AbortController();
    if (statusElRef) statusElRef.textContent = t('subMenu.translating');
    try {
      const cloned = subtitlesMod.cloneCues(sourceCues);
      const dualConcurrency = getApiKeys().length ? Math.min(10, Math.max(2, getApiKeys().length * 3)) : 2;
      const failed = await groqMod.translateSegments(
        cloned,
        dualLang,
        null,
        dualAbortCtrl.signal,
        dualConcurrency,
        {
          keyPool,
          t,
          primaryModel: (llmModelEl && llmModelEl.value) || 'llama-3.3-70b-versatile',
          mediaTitle: currentFileName || '',
          geminiKey,
          geminiModel
        }
      );
      cachedWhisper.translations[dualLang] = cloned;
      if (statusElRef) {
        statusElRef.textContent = failed > 0
          ? `Partial (${failed})`
          : `✓ ${formatDualTrackLabel(mainLang)} + ${dualLang}`;
      }
      if (cachedWhisper.fileSig && cachedWhisper.rawSegments && cachedWhisper.rawSegments.length) {
        const media = getActiveMedia();
        storageMod.saveProjectToHistory({
          fileSig: cachedWhisper.fileSig,
          fileName: (media && media.name) || currentFileName || 'subtitles',
          fileSize: (media && media.size) || 0,
          fileUri: getActiveFileUri(media),
          fileMime: (media && media.type) || '',
          isStream: Boolean(media && media.isStream),
          linkKind: (media && media.linkKind) || '',
          youtubeId: (media && media.youtubeId) || '',
          vimeoId: (media && media.vimeoId) || '',
          embedUrl: (media && media.embedUrl) || '',
          resolvedUrl: (media && media.resolvedUrl) || '',
          audioUrl: (media && media.audioUrl) || '',
          isPortrait: Boolean(media && media.isPortrait),
          width: Number(media && media.width) || 0,
          height: Number(media && media.height) || 0,
          httpHeaders: (media && media.httpHeaders) || null,
          updatedAt: Date.now(),
          model: cachedWhisper.model || getActiveWhisperModel(),
          isComplete: true,
          partialChunks: null,
          rawSegments: cachedWhisper.rawSegments,
          rawWords: cachedWhisper.rawWords || [],
          translations: cachedWhisper.translations,
          activeLang: cachedWhisper.activeLang || '',
          cues
        });
      }
      if (playerCtrl && playerCtrl.isPlayerActive()) playerCtrl.updateSubtitleFrame();
    } catch (e) {
      if (e && e.message === 'Cancelled by user.') return;
      diag.logWarn('dualSub.translate', e);
      if (statusElRef) statusElRef.textContent = e && e.message ? e.message : String(e);
    }
  }

  function getProjectExportCues(project) {
    if (!project || typeof project !== 'object') return [];
    const smartSplit = Boolean(smartSplitToggleEl && smartSplitToggleEl.checked);
    if (Array.isArray(project.cues) && project.cues.length) return project.cues;
    if (project.activeLang && project.translations && Array.isArray(project.translations[project.activeLang]) && project.translations[project.activeLang].length) {
      return project.translations[project.activeLang];
    }
    if (Array.isArray(project.rawSegments) && project.rawSegments.length) {
      return subtitlesMod.buildCues(project.rawSegments, project.rawWords || [], smartSplit);
    }
    return [];
  }

  function renderHistoryMissingStatus(displayName) {
    if (!statusEl) return;
    statusEl.textContent = '';
    const msgSpan = document.createElement('span');
    msgSpan.textContent = t('history.videoMissing', { name: displayName });
    statusEl.appendChild(msgSpan);
    statusEl.appendChild(document.createElement('br'));
    const relinkBtn = document.createElement('button');
    relinkBtn.type = 'button';
    relinkBtn.className = 'history-relink-btn';
    const pickLabel = ($('homeDropTitle') && $('homeDropTitle').textContent.trim()) || t('file.pill');
    relinkBtn.textContent = `${pickLabel} · ${displayName}`;
    relinkBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      pendingHistoryRelinkArmed = true;
      const inp = $('mediaFile');
      if (inp) inp.click();
    });
    statusEl.appendChild(relinkBtn);
  }

  function hidePlayerIfMissing() {
    if (playerCtrl && typeof playerCtrl.deactivatePlayer === 'function') {
      playerCtrl.deactivatePlayer();
    } else {
      if (playerBox) playerBox.style.display = 'none';
      const b = bridgeMod.getBridge();
      if (b && typeof b.setPlayerVisibility === 'function') {
        try { b.setPlayerVisibility(false); } catch (e) { diag.logWarn('history.hidePlayer', e); }
      }
    }
  }

  function activateRestoredMedia(targetMedia, { forceReload = false } = {}) {
    applySettings();
    playerCtrl.setupPlayer(targetMedia, { forceReload });
    playerCtrl.resetCueCursor();
    playerCtrl.updateSubtitleFrame();
    if (window.__syncNativePlayerBounds) window.__syncNativePlayerBounds(true);
    requestAnimationFrame(() => {
      if (playerCtrl && typeof playerCtrl.syncPlayerAspectRatio === 'function') {
        playerCtrl.syncPlayerAspectRatio();
      }
      if (window.__syncNativePlayerBounds) window.__syncNativePlayerBounds(true);
      if (playerBox && typeof playerBox.scrollIntoView === 'function') {
        try { playerBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (_) {}
      }
    });
    setTimeout(() => {
      if (playerCtrl && playerCtrl.isPlayerActive()) {
        if (typeof playerCtrl.syncPlayerAspectRatio === 'function') {
          playerCtrl.syncPlayerAspectRatio();
        }
        if (window.__syncNativePlayerBounds) window.__syncNativePlayerBounds(true);
      }
    }, 260);
  }

  async function tryRelinkPendingHistory(f) {
    if (!f || !pendingHistoryProject) return false;
    const proj = pendingHistoryProject;
    const sameName = Boolean(
      proj.fileName &&
      f.name &&
      String(f.name).trim().toLowerCase() === String(proj.fileName).trim().toLowerCase()
    );
    if (!pendingHistoryRelinkArmed && !sameName) return false;

    pendingHistoryProject = null;
    pendingHistoryRelinkArmed = false;

    const oldSig = proj.fileSig || '';
    const newSig = getFileSignature(f);
    const newUri = getActiveFileUri(f);
    const displayName = f.name || proj.fileName || 'subtitles';
    currentFileName = String(displayName).replace(/\.[^/.]+$/, '') || 'subtitles';
    if ($('fileName')) $('fileName').innerText = displayName;

    if (cachedWhisper && (cachedWhisper.rawSegments.length || cues.length)) {
      cachedWhisper.fileSig = newSig;
    }
    if (cachedPartialChunks && cachedPartialChunks.chunks && Object.keys(cachedPartialChunks.chunks).length) {
      cachedPartialChunks.fileSig = newSig;
    }

    const updatedProject = Object.assign({}, proj, {
      fileSig: newSig,
      fileName: displayName,
      fileSize: Number(f.size) || Number(proj.fileSize) || 0,
      fileUri: newUri || proj.fileUri || '',
      fileMime: f.type || proj.fileMime || '',
      isStream: Boolean(f.isStream),
      updatedAt: Date.now()
    });
    if (storageMod && typeof storageMod.saveProjectToHistory === 'function') {
      await storageMod.saveProjectToHistory(updatedProject);
      if (oldSig && oldSig !== newSig && typeof storageMod.deleteProjectFromHistory === 'function') {
        await storageMod.deleteProjectFromHistory(oldSig);
      }
    }

    activateRestoredMedia(f, { forceReload: true });
    syncDualSubState(true);
    updateButtonLabel();
    if (statusEl) statusEl.innerText = t('history.opened', { name: currentFileName });
    return true;
  }

  root.openHistoryProject = (p) => openHistoryProject(p);
  async function openHistoryProject(project) {
    if (!project || typeof project !== 'object') return;
    genCtrl.cancelActiveGeneration();
    resetGenerationResults();
    pendingHistoryProject = null;
    pendingHistoryRelinkArmed = false;

    const displayName = project.fileName || currentFileName || 'subtitles';
    currentFileName = String(displayName).replace(/\.[^/.]+$/, '') || 'subtitles';
    if ($('fileName')) $('fileName').innerText = displayName;

    const smartSplit = Boolean(smartSplitToggleEl && smartSplitToggleEl.checked);
    const activeMedia = getActiveMedia();
    const activeUri = getActiveFileUri(activeMedia);
    const activeNameNorm = activeMedia && activeMedia.name ? String(activeMedia.name).trim().toLowerCase() : '';
    const projNameNorm = project.fileName ? String(project.fileName).trim().toLowerCase() : '';
    const mediaMatches = Boolean(
      activeMedia && (
        (project.fileSig && getFileSignature(activeMedia) === project.fileSig) ||
        (project.fileUri && activeUri && activeUri === project.fileUri) ||
        (projNameNorm && activeNameNorm === projNameNorm && (!project.fileSize || Number(activeMedia.size) === Number(project.fileSize)))
      )
    );
    let uriRestored = false;
    let videoMissing = false;

    const isYouTubeProj = project.linkKind === 'youtube' || Boolean(project.youtubeId);
    const isStreamProj = Boolean(project.isStream) ||
      isYouTubeProj ||
      project.linkKind === 'vimeo' ||
      project.linkKind === 'embed';
    if (!mediaMatches && (project.fileUri || isYouTubeProj)) {
      const b = bridgeMod.getBridge();
      let canSetUri = false;
      let targetResolvedUrl = project.resolvedUrl || project.fileUri || '';
      let targetAudioUrl = project.audioUrl || '';
      let targetMime = project.fileMime || '';
      let targetHeaders = project.httpHeaders || null;
      let targetWidth = Number(project.width) || 0;
      let targetHeight = Number(project.height) || 0;
      let targetPortrait = Boolean(project.isPortrait);
      let targetLinkKind = isYouTubeProj
        ? 'youtube'
        : (isStreamProj && (!project.linkKind || project.linkKind === 'vimeo' || project.linkKind === 'embed')
          ? 'direct'
          : (project.linkKind || ''));

      if (isYouTubeProj) {
        canSetUri = true;
      } else {
        if (isStreamProj && /^https?:\/\//i.test(project.fileUri || '') && b && typeof b.requestResolveMediaUrlAsync === 'function') {
          try {
            const freshRaw = await bridgeMod.callNativeAsync('requestResolveMediaUrlAsync', null, 18000, project.fileUri);
            const fresh = freshRaw ? JSON.parse(freshRaw) : null;
            if (fresh && fresh.ok && fresh.kind === 'direct') {
              targetResolvedUrl = fresh.resolvedUrl || targetResolvedUrl;
              targetAudioUrl = fresh.audioUrl || targetAudioUrl;
              targetMime = fresh.mime || targetMime;
              targetHeaders = fresh.headers || targetHeaders;
              targetWidth = Number(fresh.width) || targetWidth;
              targetHeight = Number(fresh.height) || targetHeight;
              targetPortrait = fresh.isPortrait !== undefined ? Boolean(fresh.isPortrait) : targetPortrait;
              targetLinkKind = 'direct';
            }
          } catch (e) {
            diag.logWarn('history.reResolveStream', e);
          }
        }

        if (b && typeof b.setMediaUriWithHeadersAndAudio === 'function') {
          canSetUri = Boolean(b.setMediaUriWithHeadersAndAudio(
            targetResolvedUrl,
            targetMime,
            targetHeaders ? JSON.stringify(targetHeaders) : '',
            targetAudioUrl
          ));
        } else if (targetHeaders && b && typeof b.setMediaUriWithHeaders === 'function') {
          canSetUri = Boolean(b.setMediaUriWithHeaders(targetResolvedUrl, targetMime, JSON.stringify(targetHeaders)));
        } else if (b && typeof b.setMediaUri === 'function') {
          canSetUri = Boolean(b.setMediaUri(targetResolvedUrl, targetMime));
        } else {
          canSetUri = /^https?:\/\//i.test(targetResolvedUrl);
        }
      }

      if (canSetUri) {
        uriRestored = true;
        externalMedia = {
          name: displayName,
          size: Number(project.fileSize) || 0,
          mime: targetMime || 'video/*',
          lastModified: 0,
          uri: project.fileUri || '',
          resolvedUrl: targetResolvedUrl,
          audioUrl: targetAudioUrl,
          embedUrl: project.embedUrl || '',
          linkKind: targetLinkKind,
          youtubeId: project.youtubeId || '',
          vimeoId: project.vimeoId || '',
          isPortrait: targetPortrait,
          width: targetWidth,
          height: targetHeight,
          httpHeaders: targetHeaders,
          savedSig: project.fileSig || '',
          isStream: isStreamProj
        };
        externalMedia.file = __virtualExternalFile(externalMedia);
        const pickedInput = $('mediaFile');
        if (pickedInput) pickedInput.value = '';
        lastPickedMediaUri = '';
        window.externalMediaUri = project.fileUri || '';
      } else {
        videoMissing = true;
        externalMedia = null;
        window.externalMediaUri = '';
      }
    } else if (!mediaMatches) {
      videoMissing = true;
      externalMedia = null;
      window.externalMediaUri = '';
    }

    if (project.isComplete !== false && ((Array.isArray(project.rawSegments) && project.rawSegments.length) || (Array.isArray(project.cues) && project.cues.length))) {
      cachedWhisper = {
        fileSig: project.fileSig || '',
        model: project.model || getActiveWhisperModel(),
        rawSegments: project.rawSegments || [],
        rawWords: project.rawWords || [],
        translations: project.translations || {},
        activeLang: project.activeLang || null,
        aiSummary: project.aiSummary || null
      };
      const translateEl = $('translateLang');
      if (translateEl) {
        const targetProjLang = typeof project.activeLang === 'string' ? project.activeLang : '';
        if (Array.from(translateEl.options).some((o) => o.value === targetProjLang)) {
          translateEl.value = targetProjLang;
        }
      }
      const selectedLang = translateEl ? translateEl.value : '';
      if (selectedLang && cachedWhisper.translations[selectedLang]) {
        cues = subtitlesMod.cloneCues(cachedWhisper.translations[selectedLang]);
      } else if (project.activeLang && cachedWhisper.translations[project.activeLang]) {
        cues = subtitlesMod.cloneCues(cachedWhisper.translations[project.activeLang]);
      } else if (cachedWhisper.rawSegments.length) {
        cues = subtitlesMod.buildCues(cachedWhisper.rawSegments, cachedWhisper.rawWords, smartSplit);
      } else {
        cues = subtitlesMod.cloneCues(project.cues || []);
      }

      refreshAllExports();
      actionRow.style.display = 'flex';
      const targetMedia = mediaMatches ? activeMedia : (uriRestored ? getActiveMedia() : null);
      if (targetMedia && !videoMissing) {
        activateRestoredMedia(targetMedia, { forceReload: uriRestored || !playerCtrl.isPlayerActive() });
        if (statusEl) statusEl.innerText = t('history.opened', { name: currentFileName });
      } else {
        pendingHistoryProject = project;
        hidePlayerIfMissing();
        renderHistoryMissingStatus(displayName);
      }
    } else if (project.isComplete === false && project.partialChunks && Object.keys(project.partialChunks).length) {
      cachedPartialChunks = {
        fileSig: project.fileSig || '',
        model: project.model || getActiveWhisperModel(),
        chunks: project.partialChunks
      };
      const targetMedia = mediaMatches ? activeMedia : (uriRestored ? getActiveMedia() : null);
      if (targetMedia && !videoMissing) {
        activateRestoredMedia(targetMedia, { forceReload: uriRestored || !playerCtrl.isPlayerActive() });
        if (statusEl) statusEl.innerText = t('status.unfinishedHistory');
      } else {
        pendingHistoryProject = project;
        hidePlayerIfMissing();
        renderHistoryMissingStatus(displayName);
      }
    }
    syncDualSubState(true);
    updateButtonLabel();
  }

  function exportHistoryProject(project, fmt = 'srt') {
    const projectCues = getProjectExportCues(project);
    if (!projectCues.length) return;
    const ext = String(fmt || 'srt').toLowerCase();
    const expOpts = buildSpeakerExportOpts();
    let content = '';
    if (ext === 'vtt') content = subtitlesMod.generateVTT(projectCues, expOpts);
    else if (ext === 'ass') content = subtitlesMod.generateASS(projectCues, buildAssStyleOpts());
    else if (ext === 'txt') content = subtitlesMod.generateTXT(projectCues, expOpts);
    else content = subtitlesMod.generateSRT(projectCues, expOpts);
    if (!content) return;

    const baseName = String((project && (project.fileName || project.fileSig)) || 'subtitles').replace(/\.[^/.]+$/, '') || 'subtitles';
    const fileName = `${baseName}.${ext}`;
    const b = bridgeMod.getBridge();
    const hStatus = $('historyStatus') || statusEl;
    if (b && typeof b.saveSubtitleFile === 'function') {
      const ok = b.saveSubtitleFile(fileName, content, ext);
      if (ok) {
        if (hStatus) hStatus.textContent = t('status.savedDownloads', { name: fileName });
        return;
      }
    }
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    if (hStatus) hStatus.textContent = t('status.savedDownloads', { name: fileName });
  }

  studioCtrl = studioMod ? studioMod.createStudioController({
    keyPool,
    dgKeyPool,
    getApiKeys,
    getDeepgramApiKey,
    getSpeakerSepEnabled: () => styleSpeakerSep,
    getGeminiKeys: () => {
      const k = (geminiKeyInput && geminiKeyInput.value.trim()) || storageMod.getGeminiKeyFromKeystore();
      return k ? [k] : [];
    },
    getActiveWhisperModel,
    getActiveLlmModel: () => (llmModelEl ? llmModelEl.value : 'llama-3.3-70b-versatile'),
    getActiveGeminiModel: () => (geminiModelSelect ? geminiModelSelect.value : 'gemini-2.5-flash'),
    getTranslateLang: () => ($('translateLang') && $('translateLang').value) || '',
    getAiOutputLang: () => i18nMod.getAiOutputLanguageName($('translateLang') && $('translateLang').value),
    getCues: () => cues,
    getCurrentFileName: () => currentFileName,
    getPlayerCtrl: () => playerCtrl,
    onDualSubToggled: (enabled, isUserAction) => {
      if (enabled) {
        if (wordModeSelect && wordModeSelect.value !== 'full') {
          if (isUserAction || wordModeSelect.value === 'hidden') {
            wordModeSelect.value = 'full';
          }
        }
        if (bottomEl && (bottomEl.value === '' || Number(bottomEl.value) === 5)) {
          bottomEl.value = '1';
        }
      }
      if (playerCtrl) playerCtrl.resetCueCursor();
      applySettings();
      if (enabled) syncDualSubState(true);
    },
    onDualSubLangChanged: ensureDualSubTrackReady,
    onOpenHistoryProject: openHistoryProject,
    onExportHistoryProject: exportHistoryProject,
    showMissingApiStatus,
    openApiSettingsFocus,
    formatTime: playerCtrl.formatTime
  }) : null;

  /* ---- Контроллер AI видео ---- */
  const geminiCtrl = geminiMod.createController({
    aiChatList: $('aiChatList'),
    aiQuestionInput: $('aiQuestionInput'),
    aiSendBtn: $('aiSendBtn'),
    clearAiChatBtn: $('clearAiChatBtn'),
    aiQuickPrompts: $('aiQuickPrompts'),
    aiSummaryBox,
    aiActiveModelBadge,
    geminiKeyInput,
    geminiModelSelect,
    videoEl,
    playerBox,
    getCues: () => cues,
    getAiOutputLang: () => i18nMod.getAiOutputLanguageName($('translateLang') && $('translateLang').value),
    t,
    formatTime: playerCtrl.formatTime,
    syncTimeUI: playerCtrl.syncTimeUI,
    updateSubtitleFrame: playerCtrl.updateSubtitleFrame,
    togglePlay: playerCtrl.togglePlay,
    openSettings: () => openSettings('advanced'),
    getGeminiKeyFromKeystore: storageMod.getGeminiKeyFromKeystore
  });
  $('closeAiBox').addEventListener('click', () => aiSummaryBox.classList.remove('show'));

  /* ---- Настройки режима генерации и сохранение ---- */
  function setGenMode(mode, save = true) {
    const m = (mode === 'all') ? 'all' : 'progressive';
    if (genModeEl) genModeEl.value = m;
    if (genModeAllBtn) genModeAllBtn.classList.toggle('active', m === 'all');
    if (genModeProgressiveBtn) genModeProgressiveBtn.classList.toggle('active', m === 'progressive');
    if (save) applySettings();
  }
  if (genModeAllBtn) genModeAllBtn.addEventListener('click', () => setGenMode('all'));
  if (genModeProgressiveBtn) genModeProgressiveBtn.addEventListener('click', () => setGenMode('progressive'));

  function applyStylePreset(presetName) {
    const p = STYLE_PRESETS[presetName];
    if (!p) return;
    sizeEl.value = String(p.size);
    widthEl.value = String(p.width);
    bottomEl.value = String(p.bottom);
    wordModeSelect.value = p.wordMode;
    subTextColorEl.value = p.textColor;
    bgToggle.checked = p.bg;
    styleSubAlign = p.subAlign;
    styleSubPos = p.subPos || 'bottom';
    styleDualOrder = p.dualOrder || 'trans-top';
    styleBgStyle = p.bgStyle;
    styleSubOutline = p.subOutline;
    if ($('styleSubFont')) $('styleSubFont').value = p.fontFamily;
    if ($('psSubFont')) $('psSubFont').value = p.fontFamily;
    if ($('styleBgOpacity')) $('styleBgOpacity').value = String(p.bgOpacity);
    if ($('psBgOpacity')) $('psBgOpacity').value = String(p.bgOpacity);
    if (bgOpacityEl) bgOpacityEl.value = String(p.bgOpacity);
    if ($('styleSubColorCustom')) $('styleSubColorCustom').value = p.textColor;
    if ($('psSubColorCustom')) $('psSubColorCustom').value = p.textColor;
    if (playerCtrl) playerCtrl.resetCueCursor();
    themeCtrl.syncColorPickers();
    applySettings();
    themeCtrl.syncAllM3Sliders();
  }

  (function loadSettings() {
    try {
      const parsedSaved = JSON.parse(storageMod.safeGetStorage('groq_sub_settings', '{}'));
      const s = (parsedSaved && typeof parsedSaved === 'object') ? parsedSaved : {};
      if (s.size !== undefined) sizeEl.value = s.size;
      if (s.width !== undefined) widthEl.value = s.width;
      if (s.bottom !== undefined) bottomEl.value = s.bottom;
      if (typeof s.bg === 'boolean') bgToggle.checked = s.bg;
      else if (typeof s.bg === 'string') bgToggle.checked = (s.bg !== 'none');
      if (s.wordMode) wordModeSelect.value = s.wordMode;
      if (s.fitMode) fitModeSelect.value = s.fitMode;
      if (s.textColor) subTextColorEl.value = s.textColor;
      if (s.fontFamily) {
        if ($('styleSubFont')) $('styleSubFont').value = s.fontFamily;
        if ($('psSubFont')) $('psSubFont').value = s.fontFamily;
      }
      if (s.subAlign && (s.subAlign === 'left' || s.subAlign === 'center' || s.subAlign === 'right')) styleSubAlign = s.subAlign;
      if (s.subPos && (s.subPos === 'bottom' || s.subPos === 'middle' || s.subPos === 'top')) styleSubPos = s.subPos;
      if (s.dualOrder && (s.dualOrder === 'trans-top' || s.dualOrder === 'orig-top' || s.dualOrder === 'split-orig-top' || s.dualOrder === 'split-trans-top')) styleDualOrder = s.dualOrder;
      if (s.bgStyle && (s.bgStyle === 'black' || s.bgStyle === 'glass' || s.bgStyle === 'accent')) styleBgStyle = s.bgStyle;
      if (typeof s.subOutline === 'boolean') styleSubOutline = s.subOutline;
      if (typeof s.speakerSeparation === 'boolean') styleSpeakerSep = s.speakerSeparation;
      if (s.bgOpacity !== undefined) {
        if (bgOpacityEl) bgOpacityEl.value = s.bgOpacity;
        if ($('styleBgOpacity')) $('styleBgOpacity').value = s.bgOpacity;
        if ($('psBgOpacity')) $('psBgOpacity').value = s.bgOpacity;
      }
      if (smoothHzEl && s.smoothHz) smoothHzEl.value = s.smoothHz;
      if (s.boost !== undefined) boostSlider.value = s.boost;
      if (s.subOffset !== undefined) subOffsetEl.value = s.subOffset;
      if (s.subHold !== undefined) subHoldEl.value = s.subHold;
      if (s.autoPlay !== undefined) autoPlayToggle.checked = s.autoPlay;
      if (s.llmModel) llmModelEl.value = s.llmModel;
      const llamaDefaultMigrated = storageMod.safeGetStorage('sublater_llm_llama33_default_v1', '') === '1';
      if (!llamaDefaultMigrated) {
        if (!s.llmModel || s.llmModel === 'openai/gpt-oss-120b') {
          llmModelEl.value = 'llama-3.3-70b-versatile';
        }
        storageMod.safeSetStorage('sublater_llm_llama33_default_v1', '1');
      }
      if (s.hallucinationFilter !== undefined) hallucinationFilterEl.checked = s.hallucinationFilter;
      if (s.smartSplit !== undefined) smartSplitToggleEl.checked = s.smartSplit;
      if (s.tinyAsrSync !== undefined && tinyAsrSyncToggleEl) tinyAsrSyncToggleEl.checked = s.tinyAsrSync;
      if (s.fastAudioCompress !== undefined) fastAudioCompressEl.checked = s.fastAudioCompress;
      if (s.genMode) setGenMode(s.genMode, false);
      if (s.whisperPrompt !== undefined) whisperPromptEl.value = s.whisperPrompt;

      if (storageMod.safeGetStorage('sublater_timing_bottom_defaults_v2', '') !== '1') {
        if (s.subOffset === undefined || Number(s.subOffset) === 0) subOffsetEl.value = '100';
        if (s.subHold === undefined || Number(s.subHold) === 400) subHoldEl.value = '150';
        if (s.bottom === undefined || Number(s.bottom) === 12) bottomEl.value = '5';
        storageMod.safeSetStorage('sublater_timing_bottom_defaults_v2', '1');
      }
      const dualOnLoad = storageMod.safeGetStorage('sublater_dual_sub', '1') !== '0';
      if (dualOnLoad) {
        const dualFullMigrated = storageMod.safeGetStorage('sublater_dual_full_line_v1', '') === '1';
        if (s.wordMode === undefined || (!dualFullMigrated && wordModeSelect.value === 'hidden')) {
          wordModeSelect.value = 'full';
        }
        if (!dualFullMigrated) {
          storageMod.safeSetStorage('sublater_dual_full_line_v1', '1');
        }
        const dualBottomMigrated = storageMod.safeGetStorage('sublater_dual_bottom_1_v1', '') === '1';
        if (!dualBottomMigrated && bottomEl && (s.bottom === undefined || Number(bottomEl.value) === 5 || Number(bottomEl.value) === 12)) {
          bottomEl.value = '1';
        }
        if (!dualBottomMigrated) {
          storageMod.safeSetStorage('sublater_dual_bottom_1_v1', '1');
        }
      }
    } catch (e) {
      diag.logWarn('settings.load', e);
    }
    applySettings();
    themeCtrl.syncColorPickers();
    themeCtrl.syncAllM3Sliders();
  })();

  [
    sizeEl, widthEl, bottomEl, bgToggle, wordModeSelect,
    fitModeSelect, subTextColorEl, subOffsetEl, subHoldEl,
    boostSlider, autoPlayToggle, llmModelEl, hallucinationFilterEl,
    fastAudioCompressEl, whisperPromptEl
  ].forEach((el) => {
    if (!el) return;
    el.addEventListener('input', () => {
      if (el.type === 'range') themeCtrl.syncM3RangeSlider(el);
      applySettings();
    });
    el.addEventListener('change', () => {
      if (el.type === 'range') themeCtrl.syncM3RangeSlider(el);
      applySettings();
    });
  });

  [
    [$('styleSubSize'), sizeEl],
    [$('psSubSize'), sizeEl],
    [$('styleSubWidth'), widthEl],
    [$('psSubWidth'), widthEl],
    [$('styleSubBottom'), bottomEl],
    [$('psSubBottom'), bottomEl]
  ].forEach(([styleRange, mirrorRange]) => {
    if (!styleRange || !mirrorRange) return;
    const onRangeUpdate = () => {
      mirrorRange.value = styleRange.value;
      themeCtrl.syncM3RangeSlider(styleRange);
      themeCtrl.syncM3RangeSlider(mirrorRange);
      applySettings();
    };
    styleRange.addEventListener('input', onRangeUpdate);
    styleRange.addEventListener('change', onRangeUpdate);
  });

  if ($('psSizeMinus')) {
    $('psSizeMinus').addEventListener('click', () => {
      sizeEl.value = String(Math.max(12, (parseInt(sizeEl.value, 10) || 18) - 2));
      applySettings();
    });
  }
  if ($('psSizePlus')) {
    $('psSizePlus').addEventListener('click', () => {
      sizeEl.value = String(Math.min(48, (parseInt(sizeEl.value, 10) || 18) + 2));
      applySettings();
    });
  }
  if ($('psQuickBgBtn')) {
    $('psQuickBgBtn').addEventListener('click', () => {
      bgToggle.checked = !bgToggle.checked;
      applySettings();
    });
  }

  [$('styleBgOpacity'), $('psBgOpacity')].forEach((opEl) => {
    if (!opEl) return;
    const onOpUpdate = () => {
      if (bgOpacityEl) bgOpacityEl.value = opEl.value;
      if ($('styleBgOpacity') && $('styleBgOpacity') !== opEl) $('styleBgOpacity').value = opEl.value;
      if ($('psBgOpacity') && $('psBgOpacity') !== opEl) $('psBgOpacity').value = opEl.value;
      themeCtrl.syncM3RangeSlider(opEl);
      applySettings();
    };
    opEl.addEventListener('input', onOpUpdate);
    opEl.addEventListener('change', onOpUpdate);
  });

  [$('styleBgToggle'), $('psBgToggle')].forEach((el) => {
    if (!el) return;
    el.addEventListener('change', (e) => {
      bgToggle.checked = Boolean(e.target.checked);
      applySettings();
    });
  });
  [$('styleOutlineToggle'), $('psOutlineToggle')].forEach((el) => {
    if (!el) return;
    el.addEventListener('change', (e) => {
      styleSubOutline = Boolean(e.target.checked);
      applySettings();
    });
  });
  [$('styleSpeakerToggle'), $('psSpeakerToggle')].forEach((el) => {
    if (!el) return;
    el.addEventListener('change', (e) => {
      styleSpeakerSep = Boolean(e.target.checked);
      applySettings();
      refreshAllExports();
      if (playerCtrl) {
        playerCtrl.resetCueCursor();
        playerCtrl.updateSubtitleFrame();
      }
    });
  });
  [$('styleSubFont'), $('psSubFont')].forEach((fontSel) => {
    if (!fontSel) return;
    fontSel.addEventListener('change', () => {
      if ($('styleSubFont') && $('styleSubFont') !== fontSel) $('styleSubFont').value = fontSel.value;
      if ($('psSubFont') && $('psSubFont') !== fontSel) $('psSubFont').value = fontSel.value;
      applySettings();
    });
  });
  [$('styleSubColorCustom'), $('psSubColorCustom')].forEach((pickerEl) => {
    if (!pickerEl) return;
    const onColorPick = (e) => {
      subTextColorEl.value = e.target.value;
      themeCtrl.syncColorPickers(e.target);
      applySettings();
    };
    pickerEl.addEventListener('input', onColorPick);
    pickerEl.addEventListener('change', onColorPick);
  });
  if (subTextColorEl) {
    const syncCustomPicker = () => {
      if ($('styleSubColorCustom')) $('styleSubColorCustom').value = subTextColorEl.value;
      if ($('psSubColorCustom')) $('psSubColorCustom').value = subTextColorEl.value;
      themeCtrl.syncColorPickers(subTextColorEl);
    };
    subTextColorEl.addEventListener('input', syncCustomPicker);
    subTextColorEl.addEventListener('change', syncCustomPicker);
  }
  document.querySelectorAll('#styleColorSwatches [data-sub-color], #psColorSwatches [data-sub-color]').forEach((btn) => {
    btn.addEventListener('click', () => {
      subTextColorEl.value = btn.dataset.subColor;
      if ($('styleSubColorCustom')) $('styleSubColorCustom').value = btn.dataset.subColor;
      if ($('psSubColorCustom')) $('psSubColorCustom').value = btn.dataset.subColor;
      themeCtrl.syncColorPickers();
      applySettings();
    });
  });
  document.querySelectorAll('#styleAlignGroup [data-sub-align], #psAlignGroup [data-sub-align]').forEach((btn) => {
    btn.addEventListener('click', () => {
      styleSubAlign = btn.dataset.subAlign || 'center';
      applySettings();
    });
  });
  document.querySelectorAll('#stylePosGroup [data-sub-pos], #psPosGroup [data-sub-pos]').forEach((btn) => {
    btn.addEventListener('click', () => {
      styleSubPos = btn.dataset.subPos || 'bottom';
      if (styleDualOrder === 'split-orig-top') styleDualOrder = 'orig-top';
      else if (styleDualOrder === 'split-trans-top') styleDualOrder = 'trans-top';
      if (playerCtrl) playerCtrl.resetCueCursor();
      applySettings();
    });
  });
  document.querySelectorAll('#styleDualOrderGroup [data-dual-order], #psDualOrderGroup [data-dual-order]').forEach((btn) => {
    btn.addEventListener('click', () => {
      styleDualOrder = btn.dataset.dualOrder || 'trans-top';
      if (playerCtrl) playerCtrl.resetCueCursor();
      applySettings();
    });
  });
  document.querySelectorAll('#styleWordModeGroup [data-word-mode], #psWordModeGroup [data-word-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      wordModeSelect.value = btn.dataset.wordMode || 'hidden';
      if (playerCtrl) playerCtrl.resetCueCursor();
      applySettings();
    });
  });
  document.querySelectorAll('#styleBgStyleGroup [data-bg-style], #psBgStyleGroup [data-bg-style]').forEach((btn) => {
    btn.addEventListener('click', () => {
      styleBgStyle = btn.dataset.bgStyle || 'black';
      applySettings();
    });
  });
  document.querySelectorAll('#stylePresetsGrid [data-style-preset], #psPresetsGrid [data-style-preset]').forEach((btn) => {
    btn.addEventListener('click', () => applyStylePreset(btn.dataset.stylePreset));
  });
  [$('styleResetBtn'), $('psResetBtn')].forEach((rstBtn) => {
    if (rstBtn) rstBtn.addEventListener('click', () => applyStylePreset('classic'));
  });

  accentColorEl.addEventListener('input', (e) => {
    const color = e.target.value;
    storageMod.safeSetStorage('sublater_accent', color);
    themeCtrl.applyMaterialYouSettingsTheme();
    if ((!themeCtrl.wallpaperFollowAccentInput || themeCtrl.wallpaperFollowAccentInput.checked) && themeCtrl.isWhiteColorHex(color)) {
      themeCtrl.setWallpaperOpacityMax();
    }
    exportData.ass = null;
    if (!vttPanel.classList.contains('hidden') && exportFormat.value === 'ass') {
      updateExportPreview();
    }
  });

  smartSplitToggleEl.addEventListener('change', () => {
    applySettings();
    if (cachedWhisper.rawSegments.length && cachedWhisper.activeLang === '') {
      cues = subtitlesMod.buildCues(cachedWhisper.rawSegments, cachedWhisper.rawWords, smartSplitToggleEl.checked);
      refreshAllExports();
      playerCtrl.resetCueCursor();
      playerCtrl.updateSubtitleFrame();
    }
  });

  if (tinyAsrSyncToggleEl) {
    tinyAsrSyncToggleEl.addEventListener('change', () => {
      applySettings();
      updateTinyAsrSyncInfoUI();
      if (tinyAsrSyncToggleEl.checked) {
        refreshTinyAsrState();
      }
    });
  }
  if (tinyAsrSyncOpenModelBtn) {
    tinyAsrSyncOpenModelBtn.addEventListener('click', () => {
      closeSettings();
      openModelPicker();
    });
  }

  /* ---- Кнопка генерации и пайплайн ---- */
  function updateButtonLabel() {
    if (activeAbortCtrl) return;
    const f = getActiveMedia();
    const sig = getFileSignature(f);
    const model = getActiveWhisperModel();
    const tLang = $('translateLang').value;

    if (f && cachedWhisper.fileSig === sig && cachedWhisper.model === model && cachedWhisper.rawSegments.length) {
      if (!tLang) {
        btn.innerText = cachedWhisper.activeLang === '' ? t('btn.aiVideo') : t('btn.restoreOrig');
      } else if (cachedWhisper.activeLang === tLang) {
        btn.innerText = t('btn.aiVideo');
      } else if (cachedWhisper.translations[tLang]) {
        btn.innerText = t('btn.openCachedTrans');
      } else {
        btn.innerText = t('btn.quickTranslate');
      }
    } else {
      btn.innerText = t('btn.generate');
    }
  }

  const genCtrl = pipelineMod.createGenerationController({
    btn,
    statusEl,
    actionRow,
    vttPanel,
    openBtn,
    videoEl,
    translateLangEl: $('translateLang'),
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
    getGeminiApiKey: () => (geminiKeyInput && geminiKeyInput.value.trim()) || storageMod.getGeminiKeyFromKeystore(),
    getActiveGeminiModel: () => (geminiModelSelect ? geminiModelSelect.value : 'gemini-2.5-flash'),
    getFileSignature,
    openFilePicker: () => {
      if (typeof openMediaSourceSheet === 'function') openMediaSourceSheet();
      else {
        const inp = $('mediaFile');
        if (inp) inp.click();
      }
    },
    showMissingApiStatus,
    beginProgress,
    setProgress,
    getActiveAbortCtrl: () => activeAbortCtrl,
    setActiveAbortCtrl: (v) => { activeAbortCtrl = v; },
    getCachedWhisper: () => cachedWhisper,
    setCachedWhisper: (v) => { cachedWhisper = v; },
    getCachedPartialChunks: () => cachedPartialChunks,
    setCachedPartialChunks: (v) => { cachedPartialChunks = v; },
    getCues: () => cues,
    setCues: (v) => { cues = v; },
    setLiveOriginalCues: (v) => { liveOriginalCues = Array.isArray(v) ? v : []; },
    setLiveDualCues: (v) => { liveDualCues = Array.isArray(v) ? v : []; },
    getDualSubEnabled: () => (studioCtrl ? studioCtrl.isDualSubEnabled() : false),
    getDualSubLang: () => (studioCtrl && typeof studioCtrl.getDualSubLang === 'function' ? studioCtrl.getDualSubLang() : 'original'),
    setCurrentFileName: (v) => { currentFileName = v; },
    refreshAllExports,
    setupPlayer: playerCtrl.setupPlayer,
    updateSubtitleFrame: playerCtrl.updateSubtitleFrame,
    updateButtonLabel,
    onGenerationComplete: () => {
      syncDualSubState(true);
      const b = bridgeMod.getBridge();
      try { b?.performHaptic?.('confirm'); } catch (_) {}
    },
    generateVideoAiInsights: geminiCtrl.generateVideoAiInsights,
    requestWakeLock,
    releaseWakeLock,
    formatTime: playerCtrl.formatTime,
    t,
    syncForegroundStatus
  });

  btn.addEventListener('click', genCtrl.generateSubtitles);

  window.__cancelFromNotification = () => {
    if (activeAbortCtrl) {
      genCtrl.cancelActiveGeneration();
      setProgress(null);
      if (statusEl) statusEl.innerText = t('status.cancelled');
    }
  };

  function resetGenerationResults() {
    if (dualAbortCtrl) {
      try { dualAbortCtrl.abort(); } catch (_) {}
      dualAbortCtrl = null;
    }
    cues = [];
    liveOriginalCues = [];
    liveDualCues = [];
    playerCtrl.resetOverlayState();
    geminiCtrl.cancelActiveRequest();
    exportData = { vtt: null, srt: null, ass: null, txt: null };
    cachedWhisper = {
      fileSig: '',
      model: '',
      rawSegments: [],
      rawWords: [],
      translations: {},
      activeLang: null,
      aiSummary: null
    };
    cachedPartialChunks = { fileSig: '', model: '', chunks: {} };
    actionRow.style.display = 'none';
    vttPanel.classList.add('hidden');
    aiSummaryBox.classList.remove('show');
    if (geminiCtrl && typeof geminiCtrl.resetChat === 'function') {
      geminiCtrl.resetChat(true);
    }
    aiChaptersList.innerHTML = '';
    setProgress(null);
    refreshAllExports();
  }

  async function restoreHistoryForMedia(f) {
    if (!f) return;
    const sig = getFileSignature(f);
    const uri = getActiveFileUri(f);
    try {
      const saved = typeof storageMod.findHistoryProjectByMedia === 'function'
        ? await storageMod.findHistoryProjectByMedia(sig, uri, f.name, f.size)
        : await storageMod.getProjectFromHistory(sig);
      if (getFileSignature(getActiveMedia()) !== sig || activeAbortCtrl || !saved) return;
      const smartSplit = Boolean(smartSplitToggleEl && smartSplitToggleEl.checked);
      if (saved.isComplete !== false && ((saved.rawSegments && saved.rawSegments.length) || (saved.cues && saved.cues.length))) {
        cachedWhisper = {
          fileSig: sig,
          model: saved.model || getActiveWhisperModel(),
          rawSegments: saved.rawSegments || [],
          rawWords: saved.rawWords || [],
          translations: saved.translations || {},
          activeLang: saved.activeLang || null,
          aiSummary: saved.aiSummary || null
        };
        const translateEl = $('translateLang');
        if (translateEl && saved.activeLang && cachedWhisper.translations[saved.activeLang] &&
            Array.from(translateEl.options).some((o) => o.value === saved.activeLang)) {
          translateEl.value = saved.activeLang;
        }
        const tLang = translateEl ? translateEl.value : '';
        if (!tLang && cachedWhisper.rawSegments.length) {
          cues = subtitlesMod.buildCues(cachedWhisper.rawSegments, cachedWhisper.rawWords, smartSplit);
        } else if (tLang && cachedWhisper.translations[tLang]) {
          cues = subtitlesMod.cloneCues(cachedWhisper.translations[tLang]);
        } else if (cachedWhisper.rawSegments.length) {
          cues = subtitlesMod.buildCues(cachedWhisper.rawSegments, cachedWhisper.rawWords, smartSplit);
        } else {
          cues = subtitlesMod.cloneCues(saved.cues || []);
        }
        refreshAllExports();
        actionRow.style.display = 'flex';
        statusEl.innerText = t('status.restoredHistory');
        if (playerCtrl) {
          playerCtrl.resetCueCursor();
          playerCtrl.updateSubtitleFrame();
        }
        syncDualSubState(true);
        updateButtonLabel();
        if ((uri && saved.fileUri !== uri) || (saved.fileSig && saved.fileSig !== sig)) {
          const oldSig = saved.fileSig;
          const refreshed = Object.assign({}, saved, {
            fileSig: sig,
            fileName: f.name || saved.fileName,
            fileSize: Number(f.size) || Number(saved.fileSize) || 0,
            fileUri: uri || saved.fileUri || '',
            fileMime: f.type || saved.fileMime || '',
            updatedAt: Date.now()
          });
          storageMod.saveProjectToHistory(refreshed);
          if (oldSig && oldSig !== sig && typeof storageMod.deleteProjectFromHistory === 'function') {
            storageMod.deleteProjectFromHistory(oldSig);
          }
        }
      } else if (saved.isComplete === false && saved.partialChunks && Object.keys(saved.partialChunks).length) {
        cachedPartialChunks = {
          fileSig: sig,
          model: saved.model || getActiveWhisperModel(),
          chunks: saved.partialChunks
        };
        statusEl.innerText = t('status.unfinishedHistory');
      }
    } catch (e) {
      diag.logWarn('history.restore', e);
    }
  }

  window.__onExternalMedia = async function (json) {
    try {
      const info = typeof json === 'string' ? JSON.parse(json) : json;
      if (!info || !info.name) return;
      externalMedia = {
        name: info.name,
        size: Number(info.size) || 0,
        mime: info.mime || 'video/*',
        lastModified: Number(info.lastModified) || 0,
        uri: info.uri || '',
        isStream: Boolean(info.isStream)
      };
      externalMedia.file = __virtualExternalFile(externalMedia);
      const pickedInput = $('mediaFile');
      if (pickedInput) pickedInput.value = '';
      lastPickedMediaUri = '';
      window.externalMediaUri = info.uri || '';
    } catch (e) {
      diag.logWarn('externalMedia.parse', e);
      return;
    }

    genCtrl.cancelActiveGeneration();
    const media = getActiveMedia();
    if (media && await tryRelinkPendingHistory(media)) {
      return;
    }
    pendingHistoryProject = null;
    pendingHistoryRelinkArmed = false;
    resetGenerationResults();
    currentFileName = externalMedia.name.replace(/\.[^/.]+$/, '');
    $('fileName').innerText = externalMedia.name;
    applySettings();

    if (media) playerCtrl.setupPlayer(media, { forceReload: true });
    if (statusEl) {
      statusEl.innerText = externalMedia.isStream
        ? t('status.streamOpened')
        : t('status.externalOpened');
    }
    updateButtonLabel();
    if (media) await restoreHistoryForMedia(media);
  };

  async function updateFileName() {
    const wasGenerating = genCtrl.cancelActiveGeneration();
    const f = getActiveMedia();
    if (f && await tryRelinkPendingHistory(f)) {
      aiSummaryBox.classList.remove('show');
      return;
    }
    pendingHistoryProject = null;
    pendingHistoryRelinkArmed = false;
    if (wasGenerating) {
      statusEl.innerText = t('status.fileStopped');
    }
    resetGenerationResults();

    $('fileName').innerText = f ? f.name : t('file.notSelected');
    if (f) {
      currentFileName = f.name.replace(/\.[^/.]+$/, '');
      applySettings();
      playerCtrl.setupPlayer(f, { forceReload: true });
      await restoreHistoryForMedia(f);
    }
    aiSummaryBox.classList.remove('show');
    updateButtonLabel();
  }

  $('mediaFile').addEventListener('change', () => {
    if ($('mediaFile').files[0]) {
      externalMedia = null;
      const b = bridgeMod.getBridge();
      lastPickedMediaUri = (b && typeof b.getStoredMediaUri === 'function') ? (b.getStoredMediaUri() || '') : '';
      window.externalMediaUri = '';
    }
    updateFileName();
  });

  /* ---- Выбор источника медиа: Галерея/Файлы или Вставить ссылку ---- */
  const mediaSourceTrigger = $('mediaSourceTrigger');
  const mediaSourceBackdrop = $('mediaSourceBackdrop');
  const mediaSourceSheet = $('mediaSourceSheet');
  const closeMediaSourceBtn = $('closeMediaSourceBtn');
  const sourcePickFileBtn = $('sourcePickFileBtn');
  const sourceLinkCard = $('sourceLinkCard');
  const sourcePasteLinkBtn = $('sourcePasteLinkBtn');
  const mediaUrlForm = $('mediaUrlForm');
  const mediaUrlInput = $('mediaUrlInput');
  const mediaUrlPasteBtn = $('mediaUrlPasteBtn');
  const mediaUrlSubmitBtn = $('mediaUrlSubmitBtn');
  const mediaUrlStatus = $('mediaUrlStatus');
  const mediaIgLoginBtn = $('mediaIgLoginBtn');

  function setIgLoginVisible(show) {
    if (mediaIgLoginBtn) mediaIgLoginBtn.hidden = !show;
  }

  function setLinkPanelOpen(open) {
    if (sourceLinkCard) sourceLinkCard.classList.toggle('open', Boolean(open));
    if (sourcePasteLinkBtn) sourcePasteLinkBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  async function readClipboardLink() {
    const lm = linkMediaMod || (root && root.linkMedia);
    const extract = lm && typeof lm.extractUrlFromText === 'function' ? lm.extractUrlFromText : (s) => String(s || '').trim();
    const b = bridgeMod.getBridge();
    if (b && typeof b.getClipboardText === 'function') {
      try {
        const clip = b.getClipboardText() || '';
        const url = extract(clip);
        if (url) return url;
      } catch (_) {}
    }
    if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      try {
        const clip = await navigator.clipboard.readText();
        const url = extract(clip);
        if (url) return url;
      } catch (_) {}
    }
    return '';
  }

  function closeMediaSourceSheet() {
    blurActiveInput(mediaSourceSheet);
    setIgLoginVisible(false);
    document.body.classList.remove('media-source-open');
    if (mediaSourceBackdrop) mediaSourceBackdrop.classList.remove('show');
    if (mediaSourceSheet) mediaSourceSheet.classList.remove('show');
    if (window.__syncNativePlayerBounds) window.__syncNativePlayerBounds(true);
  }
  window.__closeMediaSourceSheet = closeMediaSourceSheet;

  async function openMediaSourceSheet() {
    if (!mediaSourceSheet || !mediaSourceBackdrop) {
      const inp = $('mediaFile');
      if (inp) inp.click();
      return;
    }
    if (mediaUrlStatus) mediaUrlStatus.textContent = '';
    setIgLoginVisible(false);
    document.body.classList.add('media-source-open');
    if (window.__syncNativePlayerBounds) window.__syncNativePlayerBounds(true);
    mediaSourceBackdrop.classList.add('show');
    mediaSourceSheet.classList.add('show');

    const detected = await readClipboardLink();
    if (detected && mediaUrlInput && !mediaUrlInput.value.trim()) {
      mediaUrlInput.value = detected;
      setLinkPanelOpen(true);
    }
  }

  if (mediaSourceTrigger) {
    mediaSourceTrigger.addEventListener('click', () => openMediaSourceSheet());
    mediaSourceTrigger.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openMediaSourceSheet();
      }
    });
  }
  if (mediaSourceBackdrop) mediaSourceBackdrop.addEventListener('click', closeMediaSourceSheet);
  if (closeMediaSourceBtn) closeMediaSourceBtn.addEventListener('click', closeMediaSourceSheet);

  if (sourcePickFileBtn) {
    sourcePickFileBtn.addEventListener('click', () => {
      closeMediaSourceSheet();
      const inp = $('mediaFile');
      if (inp) inp.click();
    });
  }

  if (sourcePasteLinkBtn) {
    sourcePasteLinkBtn.addEventListener('click', async () => {
      const nextOpen = !(sourceLinkCard && sourceLinkCard.classList.contains('open'));
      setLinkPanelOpen(nextOpen);
      if (nextOpen && mediaUrlInput) {
        if (!mediaUrlInput.value.trim()) {
          const clipUrl = await readClipboardLink();
          if (clipUrl) mediaUrlInput.value = clipUrl;
        }
        setTimeout(() => { try { mediaUrlInput.focus(); } catch (_) {} }, 40);
      }
    });
  }

  if (mediaUrlPasteBtn) {
    mediaUrlPasteBtn.addEventListener('click', async () => {
      if (mediaUrlStatus) mediaUrlStatus.textContent = '';
      const clipUrl = await readClipboardLink();
      if (clipUrl && mediaUrlInput) {
        mediaUrlInput.value = clipUrl;
        mediaUrlInput.focus();
      } else if (mediaUrlStatus) {
        mediaUrlStatus.textContent = t('source.clipboardEmpty');
      }
    });
  }

  async function openMediaFromUrl(rawInput) {
    const lm = linkMediaMod || (root && root.linkMedia);
    const extracted = lm && typeof lm.extractUrlFromText === 'function'
      ? lm.extractUrlFromText(rawInput)
      : String(rawInput || '').trim();
    if (!extracted) {
      if (mediaUrlStatus) mediaUrlStatus.textContent = t('source.invalidUrl');
      return false;
    }

    if (mediaUrlStatus) mediaUrlStatus.textContent = t('source.resolving');
    setIgLoginVisible(false);
    if (mediaUrlSubmitBtn) mediaUrlSubmitBtn.disabled = true;

    let resolved = null;
    try {
      const b = bridgeMod.getBridge();
      if (b && typeof b.requestResolveMediaUrlAsync === 'function') {
        const resRaw = await bridgeMod.callNativeAsync('requestResolveMediaUrlAsync', null, 18000, extracted);
        resolved = resRaw ? JSON.parse(resRaw) : null;
      }
    } catch (e) {
      diag.logWarn('link.resolveNative', e);
    }
    if (!resolved && lm && typeof lm.classifyMediaUrl === 'function') {
      resolved = lm.classifyMediaUrl(extracted);
    }
    if (mediaUrlSubmitBtn) mediaUrlSubmitBtn.disabled = false;

    const okKind = resolved && (resolved.kind === 'direct' || resolved.kind === 'youtube');
    if (!resolved || !resolved.ok || !okKind) {
      const errCode = resolved && resolved.error;
      let errMsg = t('source.resolveFailed');
      if (errCode === 'instagram_login_required') {
        errMsg = t('source.instagramBlocked');
        setIgLoginVisible(true);
      } else if (errCode === 'torrent_engine_missing') {
        errMsg = t('source.torrentEngineMissing');
      } else if (errCode === 'no_direct_video' || (resolved && resolved.ok)) {
        errMsg = t('source.noDirectVideo');
      }
      if (mediaUrlStatus) mediaUrlStatus.textContent = errMsg;
      if (statusEl) statusEl.innerText = errMsg;
      return false;
    }

    const isYouTube = resolved.kind === 'youtube';
    const b = bridgeMod.getBridge();
    const kind = isYouTube ? 'youtube' : 'direct';
    const headersJson = resolved.headers ? JSON.stringify(resolved.headers) : '';
    const streamTarget = resolved.resolvedUrl || resolved.originalUrl || extracted;
    const audioTarget = resolved.audioUrl || '';

    if (!isYouTube && b) {
      if (typeof b.setMediaUriWithHeadersAndAudio === 'function') {
        b.setMediaUriWithHeadersAndAudio(streamTarget, resolved.mime || '', headersJson, audioTarget);
      } else if (typeof b.setMediaUriWithHeaders === 'function') {
        b.setMediaUriWithHeaders(streamTarget, resolved.mime || '', headersJson);
      } else if (typeof b.setMediaUri === 'function') {
        b.setMediaUri(streamTarget, resolved.mime || '');
      }
    }

    externalMedia = {
      name: resolved.title || (isYouTube ? 'YouTube Video' : 'Video'),
      size: 0,
      mime: resolved.mime || 'video/*',
      lastModified: 0,
      uri: resolved.originalUrl || extracted,
      resolvedUrl: isYouTube ? '' : (resolved.resolvedUrl || ''),
      audioUrl: audioTarget,
      embedUrl: resolved.embedUrl || '',
      linkKind: kind,
      youtubeId: resolved.youtubeId || '',
      vimeoId: resolved.vimeoId || '',
      isPortrait: Boolean(resolved.isPortrait),
      width: Number(resolved.width) || 0,
      height: Number(resolved.height) || 0,
      httpHeaders: resolved.headers || null,
      preloadedCaptions: Array.isArray(resolved.captions) ? resolved.captions : null,
      isStream: true
    };
    externalMedia.file = __virtualExternalFile(externalMedia);

    const pickedInput = $('mediaFile');
    if (pickedInput) pickedInput.value = '';
    lastPickedMediaUri = '';
    window.externalMediaUri = externalMedia.uri;

    genCtrl.cancelActiveGeneration();
    pendingHistoryProject = null;
    pendingHistoryRelinkArmed = false;
    resetGenerationResults();

    const media = getActiveMedia();
    currentFileName = String(externalMedia.name || 'video').replace(/\.[^/.]+$/, '') || 'video';
    if ($('fileName')) $('fileName').innerText = externalMedia.name;
    applySettings();
    if (media) playerCtrl.setupPlayer(media, { forceReload: true });

    if (statusEl) {
      statusEl.innerText = resolved.youtubeId ? t('status.ytOpened') : t('status.streamOpened');
    }
    try { b?.performHaptic?.('confirm'); } catch (_) {}
    updateButtonLabel();
    closeMediaSourceSheet();
    if (media) await restoreHistoryForMedia(media);
    return true;
  }

  window.__onExternalLink = (rawUrl) => {
    if (rawUrl) openMediaFromUrl(rawUrl);
  };

  window.__onNativePlaybackError = (msg) => {
    diag.logWarn('player.nativeError', msg || 'unknown');
    if (statusEl) {
      statusEl.innerText = t('source.playbackError');
    }
  };

  if (mediaUrlInput) {
    mediaUrlInput.addEventListener('input', () => {
      setIgLoginVisible(false);
      if (mediaUrlStatus) mediaUrlStatus.textContent = '';
    });
  }

  if (mediaIgLoginBtn) {
    mediaIgLoginBtn.addEventListener('click', () => {
      const b = bridgeMod.getBridge();
      if (b && typeof b.openInstagramLogin === 'function') {
        try { b.performHaptic?.('click'); } catch (_) {}
        b.openInstagramLogin();
      }
    });
  }

  /* ---- Универсальная тактильная вибрация для всех элементов интерфейса ---- */
  (function initGlobalHaptics() {
    const fire = (kind) => {
      try { bridgeMod.haptic ? bridgeMod.haptic(kind) : root.haptic?.(kind); } catch (_) {}
    };
    const SEGMENT_SEL = [
      '.m3-hub-tab', '.m3-settings-tab', '.m3-seg-btn', '.m3-accent-dot',
      '.m3-style-preset', '.m3-sub-option', '.m3-model-card', '.m3-review-star',
      '.m3-chip', '.ai-chip', '.m3-style-swatch', '.m3-dual-opt', '.m3-filter-pill',
      '.m3-voice-chip', '.sub-word'
    ].join(',');
    const CLICK_SEL = [
      'button', '[role="button"]', 'label.file-pill', '.home-drop',
      '.m3-source-option', '.m3-history-card', '.dl-item', '.close-btn',
      '.m3-close-btn', '.m3-icon-btn', '.m3-card-action', 'a[href]'
    ].join(',');

    document.addEventListener('click', (e) => {
      const t = e.target;
      if (!t || typeof t.closest !== 'function') return;
      if (t.closest('input[type="checkbox"], input[type="radio"], select, input[type="range"]')) return;
      const seg = t.closest(SEGMENT_SEL);
      if (seg) {
        if (!seg.disabled && seg.getAttribute('aria-disabled') !== 'true') fire('segment');
        return;
      }
      const btn = t.closest(CLICK_SEL);
      if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
        fire('click');
      }
    }, true);

    document.addEventListener('change', (e) => {
      const t = e.target;
      if (!t) return;
      if (t.matches && t.matches('input[type="checkbox"], input[type="radio"], select')) {
        fire('segment');
      }
    }, true);

    const lastRangeEdge = new WeakMap();
    document.addEventListener('input', (e) => {
      const t = e.target;
      if (!t || t.type !== 'range') return;
      const val = Number(t.value);
      const minV = Number(t.min);
      const maxV = Number(t.max);
      const atEdge = (Number.isFinite(minV) && val <= minV) ? -1
        : (Number.isFinite(maxV) && val >= maxV) ? 1 : 0;
      const prevEdge = lastRangeEdge.get(t) || 0;
      lastRangeEdge.set(t, atEdge);
      if (atEdge !== 0 && atEdge !== prevEdge) {
        fire('tick');
      } else {
        fire('slider');
      }
    }, true);
  })();

  window.__onInstagramLoginSuccess = () => {
    setIgLoginVisible(false);
    if (mediaUrlInput && mediaUrlInput.value.trim()) {
      openMediaFromUrl(mediaUrlInput.value);
    }
  };

  let currentImeInsetPx = 0;
  let imeScrollTimer = null;

  function findScrollableAncestor(el) {
    let p = el ? el.parentElement : null;
    while (p && p !== document.body && p !== document.documentElement) {
      const st = getComputedStyle(p);
      const oy = st ? st.overflowY : '';
      if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight + 4) {
        return p;
      }
      p = p.parentElement;
    }
    return null;
  }

  function ensureFocusedInputVisible(el) {
    if (!el || !el.isConnected) return;
    const tag = (el.tagName || '').toUpperCase();
    if (tag !== 'INPUT' && tag !== 'TEXTAREA') return;
    if (el.type === 'file' || el.type === 'checkbox' || el.type === 'radio' || el.type === 'range') return;
    const rect = el.getBoundingClientRect();
    if (!rect || rect.height === 0) return;
    if (currentImeInsetPx <= 40) {
      try { el.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (_) {}
      return;
    }
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    if (!vh) return;
    const visBottom = vh - currentImeInsetPx - 20;
    const scroller = findScrollableAncestor(el);
    if (rect.bottom > visBottom) {
      const delta = rect.bottom - visBottom;
      if (scroller) {
        scroller.scrollBy({ top: delta, behavior: 'smooth' });
      } else {
        window.scrollBy({ top: delta, behavior: 'smooth' });
      }
    } else if (rect.top < 24 && scroller) {
      scroller.scrollBy({ top: rect.top - 24, behavior: 'smooth' });
    }
  }

  window.__onImeInsetChange = (dp, isOpen) => {
    const nextPx = Math.max(0, Number(dp) || 0);
    const grew = nextPx > currentImeInsetPx;
    currentImeInsetPx = nextPx;
    if (isOpen && grew) {
      if (imeScrollTimer) clearTimeout(imeScrollTimer);
      imeScrollTimer = setTimeout(() => {
        ensureFocusedInputVisible(document.activeElement);
      }, 80);
    }
  };

  document.addEventListener('focusin', (e) => {
    const el = e && e.target;
    if (!el) return;
    if (imeScrollTimer) clearTimeout(imeScrollTimer);
    imeScrollTimer = setTimeout(() => ensureFocusedInputVisible(el), 140);
  }, { passive: true });

  if (mediaUrlForm) {
    mediaUrlForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (mediaUrlInput) openMediaFromUrl(mediaUrlInput.value);
    });
  }

  $('translateLang').addEventListener('change', updateButtonLabel);
  $('model').addEventListener('change', updateButtonLabel);

  /* ---- Загрузка готового .vtt / .srt без API ---- */
  $('subFile').addEventListener('change', async (e) => {
    const subF = e.target.files[0];
    if (!subF) return;
    const text = await subF.text();
    const parsedCues = subtitlesMod.parseSubtitleText(text);
    if (!parsedCues.length) {
      statusEl.innerText = t('status.subLoadErr');
      return;
    }
    cues = parsedCues;
    refreshAllExports();
    actionRow.style.display = 'flex';
    closeSettings();

    const mediaF = getActiveMedia();
    const displayName = (mediaF && mediaF.name) || subF.name || currentFileName || 'subtitles';
    if (!mediaF) {
      currentFileName = String(displayName).replace(/\.[^/.]+$/, '') || 'subtitles';
      if ($('fileName')) $('fileName').innerText = displayName;
    }

    storageMod.saveProjectToHistory({
      fileSig: mediaF ? getFileSignature(mediaF) : `sub_${subF.name}_${subF.size || 0}_${subF.lastModified || 0}`,
      fileName: displayName,
      fileSize: (mediaF && mediaF.size) || subF.size || 0,
      fileUri: getActiveFileUri(mediaF),
      fileMime: (mediaF && mediaF.type) || '',
      isStream: Boolean(mediaF && mediaF.isStream),
      linkKind: (mediaF && mediaF.linkKind) || '',
      youtubeId: (mediaF && mediaF.youtubeId) || '',
      vimeoId: (mediaF && mediaF.vimeoId) || '',
      embedUrl: (mediaF && mediaF.embedUrl) || '',
      resolvedUrl: (mediaF && mediaF.resolvedUrl) || '',
      isPortrait: Boolean(mediaF && mediaF.isPortrait),
      width: Number(mediaF && mediaF.width) || 0,
      height: Number(mediaF && mediaF.height) || 0,
      httpHeaders: (mediaF && mediaF.httpHeaders) || null,
      updatedAt: Date.now(),
      model: 'subtitles',
      isComplete: true,
      partialChunks: null,
      rawSegments: parsedCues.map((c) => ({ start: c.start, end: c.end, text: c.text })),
      rawWords: [],
      translations: {},
      activeLang: '',
      cues: parsedCues
    });

    if (mediaF) {
      playerCtrl.setupPlayer(mediaF);
      statusEl.innerText = t('status.subLoadedPlay', { n: cues.length });
    } else {
      statusEl.innerText = t('status.subLoadedNoVid', { n: cues.length });
    }
  });

  /* ---- Меню Скачать / Поделиться / Повтор / Текст ---- */
  dlBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const openNow = dlFormatMenu.classList.toggle('show');
    if (dlWrap) dlWrap.classList.toggle('open', openNow);
  });

  dlFormatMenu.querySelectorAll('.dl-fmt-item[data-fmt]').forEach((item) => {
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      const fmt = item.dataset.fmt || 'vtt';
      dlFormatMenu.classList.remove('show');
      if (dlWrap) dlWrap.classList.remove('open');
      downloadSubtitle(fmt);
    });
  });

  if (shareFmtItem) {
    shareFmtItem.addEventListener('click', (e) => {
      e.stopPropagation();
      dlFormatMenu.classList.remove('show');
      if (dlWrap) dlWrap.classList.remove('open');
      shareSubtitles(exportFormat.value || 'vtt');
    });
  }

  document.addEventListener('click', (e) => {
    if (dlFormatMenu.classList.contains('show') && !dlFormatMenu.contains(e.target) && !dlBtn.contains(e.target)) {
      dlFormatMenu.classList.remove('show');
      if (dlWrap) dlWrap.classList.remove('open');
    }
  });

  retryBtn.addEventListener('click', () => {
    cachedWhisper = {
      fileSig: '',
      model: '',
      rawSegments: [],
      rawWords: [],
      translations: {},
      activeLang: null,
      aiSummary: null
    };
    genCtrl.generateSubtitles();
  });

  openBtn.addEventListener('click', () => {
    const isHidden = vttPanel.classList.toggle('hidden');
    openBtn.innerText = isHidden ? t('btn.text') : t('btn.hide');
    if (!isHidden) updateExportPreview();
  });

  /* ---- Кастомный Material You выбор Speech-модели ---- */
  const modelSelectEl = $('model');
  const modelPickerBtn = $('modelPickerBtn');
  const modelPickerBackdrop = $('modelPickerBackdrop');
  const modelPickerSheet = $('modelPickerSheet');
  const closeModelPickerBtn = $('closeModelPickerBtn');
  const modelPickerLabel = $('modelPickerLabel');
  const modelPickerBadge = $('modelPickerBadge');
  const voiceModelPickerBtn = $('voiceModelPickerBtn');
  const voiceModelPickerLabel = $('voiceModelPickerLabel');
  const voiceModelPickerBadge = $('voiceModelPickerBadge');

  const MODEL_META = {
    'auto': { titleKey: 'model.auto.title', badgeKey: 'model.auto.badge' },
    'whisper-large-v3-turbo': { titleKey: 'model.turbo.title', badgeKey: 'model.turbo.badge' },
    'whisper-large-v3': { titleKey: 'model.v3.title', badgeKey: 'model.v3.badge' },
    'deepgram-nova-3': { titleKey: 'model.dgNova3.title', badgeKey: 'model.dgNova3.badge' },
    'deepgram-nova-2': { titleKey: 'model.dgNova2.title', badgeKey: 'model.dgNova2.badge' },
    'local-tinyasr': { titleKey: 'model.tinyasr.title', badgeKey: 'model.tinyasr.badge' }
  };

  const tinyasrPackListEl = $('tinyasrPackList');
  const tinyasrPackSearchEl = $('tinyasrPackSearch');
  const tinyasrToggleAllBtn = $('tinyasrToggleAllBtn');
  const tinyasrLangRowEl = $('tinyasrLangRow');
  const tinyasrLangSelectEl = $('tinyasrLangSelect');
  const tinyasrDlBtn = $('tinyasrDlBtn');
  const tinyasrDelAllBtn = $('tinyasrDelAllBtn');
  const tinyasrDlBar = $('tinyasrDlBar');
  const tinyasrDlFill = $('tinyasrDlFill');
  const tinyasrDlStatus = $('tinyasrDlStatus');

  let tinyasrShowAllPacks = false;
  let tinyasrSearchQuery = '';
  let tinyasrDownloadedSet = new Set();
  let tinyasrLastInfo = { packs: [], backend: 'wasm', threads: 1, nativeAvailable: false, crossOriginIsolated: false };
  let tinyasrDownloading = false;

  const getTinyAsrMod = () => root.tinyasr || root.localWhisper || null;

  function formatTinyAsrBadge(info, meta) {
    if (!info || !Array.isArray(info.packs) || info.packs.length === 0) {
      return t(meta.badgeKey);
    }
    const n = info.packs.length;
    if (info.threads && info.threads > 1) {
      return t('model.tinyasr.downloadedThreads', { n, threads: info.threads });
    }
    return t('model.tinyasr.downloadedCount', { n });
  }

  function renderTinyAsrPackGrid() {
    const mod = getTinyAsrMod();
    if (!mod || !tinyasrPackListEl) return;
    const selectedSet = new Set(mod.getSelectedPacks());
    const allPacks = mod.PACKS || [];
    const uiLang = (i18nMod && typeof i18nMod.getLang === 'function' ? i18nMod.getLang() : 'en') || 'en';
    const defaultPack = mod.getDefaultPackForUiLang(uiLang);

    let visiblePacks;
    const q = tinyasrSearchQuery.trim().toLowerCase();
    if (q) {
      visiblePacks = allPacks.filter((p) => (
        p.name.toLowerCase().includes(q) ||
        p.file.toLowerCase().includes(q) ||
        p.langs.some((l) => l.toLowerCase().includes(q) || mod.getLangDisplayName(l).toLowerCase().includes(q))
      ));
    } else if (tinyasrShowAllPacks) {
      visiblePacks = allPacks;
    } else {
      const keep = new Set([defaultPack, 'en-ru-uk.tzf', 'en-es-it-pt.tzf', 'fr-de.tzf', ...selectedSet, ...tinyasrDownloadedSet]);
      visiblePacks = allPacks.filter((p) => keep.has(p.file));
    }

    tinyasrPackListEl.innerHTML = '';
    visiblePacks.forEach((p) => {
      const isDl = tinyasrDownloadedSet.has(p.file);
      const isSel = selectedSet.has(p.file);
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'm3-tinyasr-pack-chip' + (isSel ? ' selected' : '') + (isDl ? ' downloaded' : '');
      chip.dataset.packFile = p.file;

      const labelSpan = document.createElement('span');
      labelSpan.className = 'm3-tinyasr-pack-name';
      const shortNames = p.langs.slice(0, 3).map((l) => l.split('-')[0].toUpperCase()).join('/');
      labelSpan.textContent = (isDl ? '✓ ' : '') + (p.langs.length > 3 ? `${shortNames}+` : shortNames) + ` · ${Math.round(p.mb)} MB`;
      labelSpan.title = p.name;
      chip.appendChild(labelSpan);

      if (isDl) {
        const rm = document.createElement('span');
        rm.className = 'm3-tinyasr-pack-rm';
        rm.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>';
        rm.dataset.rmPack = p.file;
        rm.setAttribute('role', 'button');
        rm.setAttribute('aria-label', t('model.delete'));
        chip.appendChild(rm);
      }
      tinyasrPackListEl.appendChild(chip);
    });

    if (tinyasrToggleAllBtn) {
      tinyasrToggleAllBtn.textContent = tinyasrShowAllPacks
        ? t('model.tinyasr.lessLangs')
        : t('model.tinyasr.moreLangs', { n: allPacks.length });
    }
    if (tinyasrPackSearchEl) {
      tinyasrPackSearchEl.style.display = tinyasrShowAllPacks ? 'block' : 'none';
    }

    if (tinyasrLangRowEl && tinyasrLangSelectEl) {
      const dlPacks = allPacks.filter((p) => tinyasrDownloadedSet.has(p.file));
      if (dlPacks.length > 0) {
        tinyasrLangRowEl.style.display = 'flex';
        const curLang = mod.getRecognitionLang();
        tinyasrLangSelectEl.innerHTML = '';
        const autoOpt = document.createElement('option');
        autoOpt.value = 'auto';
        autoOpt.textContent = t('model.tinyasr.autoLang');
        tinyasrLangSelectEl.appendChild(autoOpt);
        const seen = new Set();
        dlPacks.forEach((p) => {
          p.langs.forEach((code) => {
            if (seen.has(code)) return;
            seen.add(code);
            const opt = document.createElement('option');
            opt.value = code;
            opt.textContent = mod.getLangDisplayName(code);
            tinyasrLangSelectEl.appendChild(opt);
          });
        });
        tinyasrLangSelectEl.value = (curLang === 'auto' || seen.has(curLang)) ? curLang : 'auto';
      } else {
        tinyasrLangRowEl.style.display = 'none';
      }
    }

    if (tinyasrDlBtn && !tinyasrDownloading) {
      const missingSelected = Array.from(selectedSet).filter((f) => !tinyasrDownloadedSet.has(f));
      if (missingSelected.length > 0) {
        const totalMb = Math.round(missingSelected.reduce((sum, f) => {
          const info = mod.getPackInfo(f);
          return sum + (info ? info.mb : 35);
        }, 0) + (tinyasrDownloadedSet.size === 0 ? 6 : 0));
        tinyasrDlBtn.disabled = false;
        tinyasrDlBtn.textContent = t('model.tinyasr.downloadSelected', { n: missingSelected.length, mb: totalMb });
      } else {
        tinyasrDlBtn.disabled = true;
        tinyasrDlBtn.textContent = t('model.downloaded');
      }
    }
    if (tinyasrDelAllBtn) {
      tinyasrDelAllBtn.style.display = tinyasrDownloadedSet.size > 0 ? 'inline-flex' : 'none';
    }
  }

  function updateTinyAsrSyncInfoUI() {
    const enabled = Boolean(tinyAsrSyncToggleEl && tinyAsrSyncToggleEl.checked);
    if (tinyAsrSyncInfoEl) tinyAsrSyncInfoEl.hidden = !enabled;
    if (tinyAsrSyncNeedDownloadEl) tinyAsrSyncNeedDownloadEl.hidden = !enabled || tinyasrDownloadedSet.size > 0;
  }

  async function refreshTinyAsrState() {
    const mod = getTinyAsrMod();
    if (!mod) return;
    try {
      const info = await mod.getDownloadedPacksInfo();
      tinyasrLastInfo = info || tinyasrLastInfo;
      tinyasrDownloadedSet = new Set((info && info.packs) || []);
    } catch (_) {}
    syncTinyAsrBadgesOnly();
    renderTinyAsrPackGrid();
    updateTinyAsrSyncInfoUI();
  }

  function syncTinyAsrBadgesOnly() {
    const meta = MODEL_META['local-tinyasr'];
    const badgeEl = $('localModelBadge_tinyasr');
    const txt = formatTinyAsrBadge(tinyasrLastInfo, meta);
    if (badgeEl) badgeEl.textContent = txt;
    if (modelSelectEl && modelSelectEl.value === 'local-tinyasr') {
      if (modelPickerBadge) modelPickerBadge.textContent = txt;
      if (voiceModelPickerBadge) voiceModelPickerBadge.textContent = txt;
    }
  }

  function syncLocalModelCardsUI() {
    syncTinyAsrBadgesOnly();
    renderTinyAsrPackGrid();
  }

  function syncModelPickerUI() {
    if (!modelSelectEl) return;
    const mod = getTinyAsrMod();
    const rawVal = mod && typeof mod.normalizeModelId === 'function'
      ? mod.normalizeModelId(modelSelectEl.value)
      : modelSelectEl.value;
    const val = MODEL_META[rawVal] ? rawVal : 'auto';
    if (modelSelectEl.value !== val) modelSelectEl.value = val;
    const meta = MODEL_META[val];
    const titleTxt = t(meta.titleKey);
    const badgeTxt = val === 'local-tinyasr'
      ? formatTinyAsrBadge(tinyasrLastInfo, meta)
      : t(meta.badgeKey);
    if (modelPickerLabel) modelPickerLabel.textContent = titleTxt;
    if (modelPickerBadge) modelPickerBadge.textContent = badgeTxt;
    if (voiceModelPickerLabel) voiceModelPickerLabel.textContent = titleTxt;
    if (voiceModelPickerBadge) voiceModelPickerBadge.textContent = badgeTxt;
    document.querySelectorAll('#modelPickerList .m3-model-option').forEach((opt) => {
      opt.classList.toggle('active', opt.dataset.model === val);
    });
    syncLocalModelCardsUI();
    if (studioCtrl && typeof studioCtrl.syncVoiceModelUI === 'function') {
      studioCtrl.syncVoiceModelUI();
    }
  }

  function openModelPicker() {
    syncModelPickerUI();
    refreshTinyAsrState();
    if (modelPickerBackdrop) modelPickerBackdrop.classList.add('show');
    if (modelPickerSheet) modelPickerSheet.classList.add('show');
    if (modelPickerBtn) modelPickerBtn.setAttribute('aria-expanded', 'true');
    if (voiceModelPickerBtn) voiceModelPickerBtn.setAttribute('aria-expanded', 'true');
  }

  function closeModelPicker() {
    if (modelPickerBackdrop) modelPickerBackdrop.classList.remove('show');
    if (modelPickerSheet) modelPickerSheet.classList.remove('show');
    if (modelPickerBtn) modelPickerBtn.setAttribute('aria-expanded', 'false');
    if (voiceModelPickerBtn) voiceModelPickerBtn.setAttribute('aria-expanded', 'false');
  }

  if (modelSelectEl) {
    const mod = getTinyAsrMod();
    let savedSpeechModel = storageMod.safeGetStorage('sublater_whisper_model', 'auto');
    if (mod && typeof mod.normalizeModelId === 'function') {
      const normalized = mod.normalizeModelId(savedSpeechModel);
      if (normalized !== savedSpeechModel) {
        savedSpeechModel = normalized;
        storageMod.safeSetStorage('sublater_whisper_model', normalized);
      }
    }
    if (MODEL_META[savedSpeechModel]) modelSelectEl.value = savedSpeechModel;
    if (modelSelectEl.value === 'deepgram-nova-3' && !styleSpeakerSep && storageMod.safeGetStorage('sublater_nova3_speaker_auto_v1', '') !== '1') {
      styleSpeakerSep = true;
      storageMod.safeSetStorage('sublater_nova3_speaker_auto_v1', '1');
      applySettings();
    }
  }
  {
    const mod = getTinyAsrMod();
    if (mod && typeof mod.cleanupLegacyWhisperCache === 'function') {
      mod.cleanupLegacyWhisperCache().catch(() => {});
    }
    refreshTinyAsrState();
    updateTinyAsrSyncInfoUI();
  }
  if (modelPickerBtn) modelPickerBtn.addEventListener('click', openModelPicker);
  if (voiceModelPickerBtn) voiceModelPickerBtn.addEventListener('click', openModelPicker);
  if (modelPickerBackdrop) modelPickerBackdrop.addEventListener('click', closeModelPicker);
  if (closeModelPickerBtn) closeModelPickerBtn.addEventListener('click', closeModelPicker);

  if (tinyasrToggleAllBtn) {
    tinyasrToggleAllBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      tinyasrShowAllPacks = !tinyasrShowAllPacks;
      if (!tinyasrShowAllPacks) {
        tinyasrSearchQuery = '';
        if (tinyasrPackSearchEl) tinyasrPackSearchEl.value = '';
      }
      renderTinyAsrPackGrid();
    });
  }

  if (tinyasrPackSearchEl) {
    tinyasrPackSearchEl.addEventListener('click', (e) => e.stopPropagation());
    tinyasrPackSearchEl.addEventListener('input', (e) => {
      e.stopPropagation();
      tinyasrSearchQuery = tinyasrPackSearchEl.value || '';
      renderTinyAsrPackGrid();
    });
  }

  if (tinyasrPackListEl) {
    tinyasrPackListEl.addEventListener('click', async (e) => {
      e.stopPropagation();
      const mod = getTinyAsrMod();
      if (!mod) return;
      const rmEl = e.target.closest && e.target.closest('[data-rm-pack]');
      if (rmEl) {
        const pf = rmEl.dataset.rmPack;
        await mod.deletePacks([pf]);
        await refreshTinyAsrState();
        return;
      }
      const chip = e.target.closest && e.target.closest('[data-pack-file]');
      if (!chip) return;
      const pf = chip.dataset.packFile;
      const cur = new Set(mod.getSelectedPacks());
      if (cur.has(pf)) {
        if (cur.size > 1 || tinyasrDownloadedSet.has(pf)) cur.delete(pf);
      } else {
        cur.add(pf);
      }
      mod.setSelectedPacks(Array.from(cur));
      renderTinyAsrPackGrid();
    });
  }

  if (tinyasrLangSelectEl) {
    tinyasrLangSelectEl.addEventListener('click', (e) => e.stopPropagation());
    tinyasrLangSelectEl.addEventListener('change', (e) => {
      e.stopPropagation();
      const mod = getTinyAsrMod();
      if (mod) mod.setRecognitionLang(tinyasrLangSelectEl.value || 'auto');
    });
  }

  if (tinyasrDlBtn) {
    tinyasrDlBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const mod = getTinyAsrMod();
      if (!mod || tinyasrDownloading) return;
      const selected = mod.getSelectedPacks();
      const missing = selected.filter((f) => !tinyasrDownloadedSet.has(f));
      if (!missing.length) return;
      tinyasrDownloading = true;
      tinyasrDlBtn.disabled = true;
      tinyasrDlBtn.textContent = t('model.downloading', { pct: 0 });
      if (tinyasrDlBar) tinyasrDlBar.style.display = 'block';
      if (tinyasrDlFill) tinyasrDlFill.style.width = '4%';
      if (tinyasrDlStatus) {
        tinyasrDlStatus.style.display = 'block';
        tinyasrDlStatus.textContent = missing.join(', ');
      }
      try {
        await mod.downloadPacks(missing, {
          onProgress: (ev) => {
            const p = Math.max(0, Math.min(100, Number(ev && ev.percent) || 0));
            tinyasrDlBtn.textContent = t('model.downloading', { pct: p });
            if (tinyasrDlFill) tinyasrDlFill.style.width = `${Math.max(4, p)}%`;
            if (tinyasrDlStatus && ev && ev.file) {
              tinyasrDlStatus.textContent = `${ev.file} · ${p}%`;
            }
          }
        });
        if (modelSelectEl) {
          modelSelectEl.value = 'local-tinyasr';
          storageMod.safeSetStorage('sublater_whisper_model', 'local-tinyasr');
          modelSelectEl.dispatchEvent(new Event('change'));
        }
        if (tinyasrDlStatus) tinyasrDlStatus.style.display = 'none';
      } catch (err) {
        diag.logWarn('tinyasr.download', err);
        const msg = err && err.message ? err.message : String(err);
        if (tinyasrDlStatus) {
          tinyasrDlStatus.style.display = 'block';
          tinyasrDlStatus.textContent = msg;
        }
        if (statusEl) statusEl.textContent = msg;
      } finally {
        tinyasrDownloading = false;
        if (tinyasrDlBar) tinyasrDlBar.style.display = 'none';
        if (tinyasrDlFill) tinyasrDlFill.style.width = '0%';
        await refreshTinyAsrState();
        syncModelPickerUI();
      }
    });
  }

  if (tinyasrDelAllBtn) {
    tinyasrDelAllBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const mod = getTinyAsrMod();
      if (!mod) return;
      await mod.deleteAllPacks();
      if (tinyasrDlStatus) tinyasrDlStatus.style.display = 'none';
      await refreshTinyAsrState();
      syncModelPickerUI();
    });
  }

  document.querySelectorAll('#modelPickerList .m3-model-option').forEach((opt) => {
    const selectOption = (e) => {
      if (e.target && e.target.closest && e.target.closest('.m3-tinyasr-picker, .m3-tinyasr-lang-row, .m3-model-dl-row, .m3-model-dl-btn, .m3-model-del-btn')) return;
      const m = opt.dataset.model || 'auto';
      const lw = getTinyAsrMod();
      if (lw && !lw.isLocalWhisperModel(m) && typeof lw.disposeAllPipelines === 'function') {
        lw.disposeAllPipelines();
      }
      if (modelSelectEl) {
        modelSelectEl.value = m;
        storageMod.safeSetStorage('sublater_whisper_model', m);
        modelSelectEl.dispatchEvent(new Event('change'));
      }
      if (m === 'deepgram-nova-3' && !styleSpeakerSep) {
        styleSpeakerSep = true;
        storageMod.safeSetStorage('sublater_nova3_speaker_auto_v1', '1');
        applySettings();
        refreshAllExports();
        if (playerCtrl) {
          playerCtrl.resetCueCursor();
          playerCtrl.updateSubtitleFrame();
        }
      }
      syncModelPickerUI();
      closeModelPicker();
    };
    opt.addEventListener('click', selectOption);
    opt.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectOption(e);
      }
    });
  });

  /* ---- Выбор языка интерфейса (Auto по системе + 54 языка) ---- */
  const appLangSelect = $('appLangSelect');

  function populateAppLanguageSelect() {
    if (!appLangSelect) return;
    const langs = Array.isArray(i18nMod.LANGUAGES) ? i18nMod.LANGUAGES : [];
    const sysCode = typeof i18nMod.detectSystemLang === 'function' ? i18nMod.detectSystemLang() : 'en';
    const sysMeta = typeof i18nMod.getLangMeta === 'function' ? i18nMod.getLangMeta(sysCode) : { nativeName: 'English' };
    const currentPref = typeof i18nMod.getPref === 'function' ? i18nMod.getPref() : 'auto';

    appLangSelect.innerHTML = '';
    const autoOpt = document.createElement('option');
    autoOpt.value = 'auto';
    autoOpt.textContent = t('settings.langAuto', { lang: (sysMeta && sysMeta.nativeName) || 'English' });
    appLangSelect.appendChild(autoOpt);

    langs.forEach((l) => {
      const opt = document.createElement('option');
      opt.value = l.code;
      opt.textContent = l.nativeName === l.name ? l.nativeName : `${l.nativeName} (${l.name})`;
      appLangSelect.appendChild(opt);
    });
    appLangSelect.value = currentPref;
  }

  function syncAppLanguageUI() {
    populateAppLanguageSelect();
    i18nMod.applyTranslations();
    fitAllInlineSelects();
    syncModelPickerUI();
    syncKeysBadge(getApiKeys());
    syncDgKeysBadge(getDeepgramApiKeys());
    refreshMissingApiStatusHint();
    updateButtonLabel();
    const f = getActiveMedia();
    if ($('fileName') && !f && !pendingHistoryProject) $('fileName').innerText = t('file.notSelected');
    if (openBtn) openBtn.innerText = vttPanel.classList.contains('hidden') ? t('btn.text') : t('btn.hide');
    applySettings();
    if (studioCtrl && typeof studioCtrl.onLanguageChanged === 'function') studioCtrl.onLanguageChanged();
    if (globalSettings && globalSettings.classList.contains('show')) {
      requestAnimationFrame(() => {
        cacheSettingsTabMetrics();
        positionSettingsIndicator(SETTINGS_TABS.indexOf(activeSettingsTab), true);
      });
    }
  }

  if (appLangSelect) {
    appLangSelect.addEventListener('change', async () => {
      await i18nMod.setLang(appLangSelect.value || 'auto');
      syncAppLanguageUI();
    });
  }
  syncAppLanguageUI();
  if (globalSettings) {
    globalSettings.querySelectorAll('.global-row:not(.global-row-stack) select').forEach((sel) => {
      sel.addEventListener('change', () => fitInlineSelectWidth(sel));
    });
    fitAllInlineSelects();
    if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === 'function') {
      document.fonts.ready.then(fitAllInlineSelects).catch(() => {});
    }
  }
  if (typeof i18nMod.init === 'function') {
    i18nMod.init().then(syncAppLanguageUI).catch(() => {});
  }

  vttPanel.addEventListener('click', () => {
    if (!vttPanel.innerText) return;
    navigator.clipboard?.writeText(vttPanel.innerText).then(() => {
      const prev = statusEl.innerText;
      statusEl.innerText = t('status.subCopied');
      setTimeout(() => { statusEl.innerText = prev; }, 2000);
    }).catch(() => {});
  });

  const copyDiagLogBtn = $('copyDiagLogBtn');
  if (copyDiagLogBtn) {
    let copyResetTimer = null;
    copyDiagLogBtn.addEventListener('click', async () => {
      const text = (typeof diag.formatLogsText === 'function' ? diag.formatLogsText() : '') || 'No warnings or errors recorded.';
      let copied = false;
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text);
          copied = true;
        }
      } catch (e) {
        diag.logWarn('diag.copyClipboard', e);
      }
      if (!copied) {
        try {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          copied = document.execCommand('copy');
          ta.remove();
        } catch (e) {
          diag.logWarn('diag.copyFallback', e);
        }
      }
      if (copyResetTimer) clearTimeout(copyResetTimer);
      copyDiagLogBtn.textContent = copied ? t('settings.copied') : t('settings.copyFailed');
      copyResetTimer = setTimeout(() => {
        copyDiagLogBtn.textContent = t('settings.copyLog');
      }, 1800);
    });
  }

  /* ---- Приветствие Material You ---- */
  const welcomeModalEl = $('m3WelcomeModal');
  const welcomeBackdropEl = $('welcomeBackdrop');
  const welcomeOpenSettingsBtn = $('welcomeOpenSettingsBtn');
  const welcomeStartBtn = $('welcomeStartBtn');

  function openWelcomeModal() {
    if (!welcomeModalEl || !welcomeBackdropEl) return;
    document.body.classList.add('welcome-modal-open');
    if (window.__syncNativePlayerBounds) window.__syncNativePlayerBounds(true);
    if (welcomeOpenSettingsBtn) {
      const hasAnyApi = getApiKeys().length > 0 || Boolean(getDeepgramApiKey());
      welcomeOpenSettingsBtn.textContent = hasAnyApi ? t('welcome.openSettingsBtn') : t('welcome.addKeyBtn');
    }
    welcomeBackdropEl.classList.add('show');
    welcomeModalEl.classList.add('show');
  }

  function closeWelcomeModal(markSeen = true) {
    if (markSeen) {
      storageMod.safeSetStorage('sublater_welcome_seen_v2', '1');
      storageMod.safeSetStorage('sublater_welcome_seen_v3', '1');
    }
    document.body.classList.remove('welcome-modal-open');
    if (welcomeBackdropEl) welcomeBackdropEl.classList.remove('show');
    if (welcomeModalEl) welcomeModalEl.classList.remove('show');
    if (window.__syncNativePlayerBounds) window.__syncNativePlayerBounds(true);
  }

  const openWelcomeGuideBtn = $('openWelcomeGuideBtn');
  if (openWelcomeGuideBtn) {
    openWelcomeGuideBtn.addEventListener('click', () => {
      closeSettings();
      openWelcomeModal();
    });
  }

  if (welcomeStartBtn) welcomeStartBtn.addEventListener('click', () => closeWelcomeModal(true));
  if (welcomeBackdropEl) welcomeBackdropEl.addEventListener('click', () => closeWelcomeModal(true));
  if (welcomeOpenSettingsBtn) {
    welcomeOpenSettingsBtn.addEventListener('click', () => {
      closeWelcomeModal(true);
      openApiSettingsFocus(!getApiKeys().length && Boolean(getDeepgramApiKey()) ? 'deepgram' : 'groq');
    });
  }

  if (storageMod.safeGetStorage('sublater_welcome_seen_v3', '') !== '1') {
    setTimeout(openWelcomeModal, 120);
  }

  window.__onAppVisibilityChanged = (visible) => {
    const isVis = Boolean(visible);
    document.body.classList.toggle('app-hidden', !isVis);
    if (!isVis) {
      if (playerCtrl && playerCtrl.isPlayerActive() && !videoEl.paused) {
        try { videoEl.pause(); } catch (_) {}
      }
      const lw = getTinyAsrMod();
      if (lw && typeof lw.disposeAllPipelines === 'function') {
        lw.disposeAllPipelines();
      }
    }
  };

  document.addEventListener('visibilitychange', () => {
    if (typeof window.__onAppVisibilityChanged === 'function') {
      window.__onAppVisibilityChanged(!document.hidden);
    }
  });

  window.__onLowMemoryTrim = () => {
    exportData = { vtt: null, srt: null, ass: null, txt: null };
    origCuesCache = { ref: null, len: -1, smart: null, list: [] };
    const lw = getTinyAsrMod();
    if (lw && typeof lw.disposeAllPipelines === 'function') {
      lw.disposeAllPipelines();
    }
  };
})();
