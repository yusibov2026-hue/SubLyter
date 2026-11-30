(function () {
  'use strict';
  // Home screen: friendlier file picker + "Recent" projects strip.
  const root = window.SubLyter = window.SubLyter || {};
  const $ = (id) => document.getElementById(id);

  const DICT = {
    ru: { choose: 'Выберите видео', recent: 'Недавние', all: 'Все', lines: 'строк' },
    en: { choose: 'Choose a video', recent: 'Recent', all: 'All', lines: 'lines' }
  };
  function lang() {
    const l = String(document.documentElement.lang || navigator.language || 'en').slice(0, 2).toLowerCase();
    return DICT[l] ? l : 'en';
  }
  function tr(k) { return DICT[lang()][k]; }

  function fmtDur(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    const m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + String(s).padStart(2, '0');
  }
  function fmtAgo(ts) {
    ts = Number(ts) || 0; if (!ts) return '';
    try {
      const rtf = new Intl.RelativeTimeFormat(lang(), { numeric: 'auto' });
      const diff = (ts - Date.now()) / 1000;
      const abs = Math.abs(diff);
      if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
      if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
      return rtf.format(Math.round(diff / 86400), 'day');
    } catch (_) { return ''; }
  }

  let placeholder = '';
  function fileSelected() {
    const el = $('fileName');
    return !!(el && placeholder && el.textContent.trim() !== placeholder);
  }

  async function render() {
    const box = $('homeRecent'), list = $('homeRecentList');
    if (!box || !list) return;
    $('homeRecentTitle').textContent = tr('recent');
    $('homeRecentAll').textContent = tr('all');
    if ($('homeDropTitle')) $('homeDropTitle').textContent = tr('choose');
    const st = root.storage;
    if (fileSelected() || !st || typeof st.listHistoryProjects !== 'function') { box.hidden = true; return; }
    let items = [];
    try { items = (await st.listHistoryProjects()) || []; } catch (_) {}
    items = items.slice(0, 4);
    list.textContent = '';
    if (!items.length) { box.hidden = true; return; }
    items.forEach((p) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'home-recent-card';
      const name = String(p.fileName || 'subtitles').replace(/\.[^/.]+$/, '');
      const meta = [fmtDur(p.durationSec), (p.languages || []).slice(0, 2).join(' · ').toUpperCase(), fmtAgo(p.updatedAt)]
        .filter(Boolean).join('  •  ');
      card.innerHTML = '<span class="hr-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></span>' +
        '<span class="hr-txt"><span class="hr-name"></span><span class="hr-meta"></span></span>';
      card.querySelector('.hr-name').textContent = name;
      card.querySelector('.hr-meta').textContent = meta;
      card.addEventListener('click', async () => {
        let full = p;
        try { full = (await st.getProjectFromHistory(p.fileSig)) || p; } catch (_) {}
        if (typeof root.openHistoryProject === 'function') root.openHistoryProject(full);
      });
      list.appendChild(card);
    });
    box.hidden = false;
  }

  function init() {
    const fn = $('fileName');
    placeholder = fn ? fn.textContent.trim() : '';
    if (fn) new MutationObserver(() => { const b = $('homeRecent'); if (b && fileSelected()) b.hidden = true; })
      .observe(fn, { childList: true, characterData: true, subtree: true });
    const all = $('homeRecentAll');
    if (all) all.addEventListener('click', () => {
      const t = document.querySelector('[data-hub-tab="history"]'); if (t) t.click();
    });
    const prev = window.__onHistoryUpdated;
    window.__onHistoryUpdated = function () {
      try { if (typeof prev === 'function') prev.apply(this, arguments); } catch (_) {}
      render();
    };
    render();
  }

  // Let i18n apply first so the placeholder text is captured in the UI language.
  window.addEventListener('load', () => setTimeout(init, 400));
})();
