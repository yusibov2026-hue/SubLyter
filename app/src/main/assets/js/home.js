(function () {
  'use strict';
  // Home screen: compact video picker with a clear selected state.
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
    if (!drop || !name) return;
    const selected = name.textContent.trim() !== '' && name.textContent.trim() !== notSelectedText();
    drop.classList.toggle('has-file', selected);
  }

  function init() {
    const name = $('fileName');
    if (name) {
      new MutationObserver(syncPicker).observe(name, { childList: true, characterData: true, subtree: true });
    }
    syncPicker();
  }

  // Let i18n apply first so the picker reflects the UI language.
  window.addEventListener('load', () => setTimeout(init, 400));
})();
