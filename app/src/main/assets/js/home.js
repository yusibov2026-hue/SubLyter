(function () {
  'use strict';
  // Home screen: compact video picker with a clear selected state & muted idle generate button.
  const root = window.SubLyter = window.SubLyter || {};
  const $ = (id) => document.getElementById(id);

  const DICT = {
    ru: { choose: 'Выберите видео' },
    en: { choose: 'Choose a video' }
  };
  function lang() {
    const l = String(document.documentElement.lang || navigator.language || 'en').slice(0, 2).toLowerCase();
    return DICT[l] ? l : 'en';
  }
  function tr(k) { return DICT[lang()][k]; }

  function notSelectedText() {
    const i18n = root.i18n;
    if (i18n && typeof i18n.t === 'function') return i18n.t('file.notSelected');
    return 'Not selected';
  }

  function syncPicker() {
    const title = $('homeDropTitle');
    if (title) title.textContent = tr('choose');
    const drop = document.querySelector('#hubPanelVideo .file-box.home-drop');
    const name = $('fileName');
    const btn = $('btn');
    if (!drop || !name) return;
    const raw = name.textContent.trim();
    const notSel = notSelectedText();
    const selected = raw !== '' && raw !== notSel && raw !== 'Not selected';
    drop.classList.toggle('has-file', selected);
    if (btn) btn.classList.toggle('is-idle', !selected);
  }

  let initialized = false;
  function init() {
    if (initialized) {
      syncPicker();
      return;
    }
    initialized = true;
    const name = $('fileName');
    if (name) {
      new MutationObserver(syncPicker).observe(name, { childList: true, characterData: true, subtree: true });
    }
    if (root.i18n && typeof root.i18n.onChange === 'function') {
      root.i18n.onChange(syncPicker);
    }
    syncPicker();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
  window.addEventListener('load', () => setTimeout(syncPicker, 250));
})();
