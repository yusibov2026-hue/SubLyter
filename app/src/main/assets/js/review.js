(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.SubLyter = window.SubLyter || {};
    window.SubLyter.review = api;
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => api.initReviewUI());
    } else {
      api.initReviewUI();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const PROMPT_DAY_KEY = 'sublyter_review_prompt_last_day';
  const REVIEW_DONE_KEY = 'sublyter_review_done_v1';
  const DONATE_DONE_KEY = 'sublyter_donate_done_v1';
  const DRAFT_KEY = 'sublyter_user_review_draft_v1';
  const ISSUE_BASE_URL = 'https://github.com/yusibov2026-hue/SubLyter/issues/new';

  function getLocalDateKey(date = new Date()) {
    const d = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(d.getTime())) return '';
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function shouldShowDailyPrompt({ lastShownDay, todayKey, welcomeSeen, isWelcomeOpen }) {
    return Boolean(welcomeSeen && !isWelcomeOpen && todayKey && lastShownDay !== todayKey);
  }

  function formatReviewMarkdown({ rating = 0, pros = '', cons = '', ideas = '', lang = 'en', appVersion = '' } = {}) {
    const safeRating = Math.max(0, Math.min(5, Number(rating) || 0));
    const stars = safeRating > 0
      ? `${'★'.repeat(safeRating)}${'☆'.repeat(5 - safeRating)} (${safeRating}/5)`
      : '—';
    const clean = (v) => String(v || '').trim() || '—';
    const meta = [appVersion ? `SubLyter ${appVersion}` : 'SubLyter', `lang=${lang || 'en'}`].join(' | ');
    return [
      `Rating: ${stars}`,
      '',
      `+ Pros:\n${clean(pros)}`,
      '',
      `- Cons:\n${clean(cons)}`,
      '',
      `* What to add:\n${clean(ideas)}`,
      '',
      `(${meta})`
    ].join('\n');
  }

  function buildReviewIssueUrl(payload = {}) {
    const safeRating = Math.max(0, Math.min(5, Number(payload.rating) || 0));
    const title = safeRating > 0
      ? `Review (${safeRating}/5 stars)`
      : 'User Review';
    let body = formatReviewMarkdown(payload);
    if (body.length > 3500) {
      body = body.slice(0, 3497) + '...';
    }
    return `${ISSUE_BASE_URL}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
  }

  function copyTextBestEffort(text) {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopyText(text));
    }
    return Promise.resolve(fallbackCopyText(text));
  }

  function fallbackCopyText(text) {
    if (typeof document === 'undefined') return false;
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'true');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return Boolean(ok);
    } catch (_) {
      return false;
    }
  }

  function openExternalUrl(url) {
    if (typeof document === 'undefined' || !url) return;
    try {
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (_) {}
  }

  let initialized = false;

  function initReviewUI() {
    if (initialized || typeof document === 'undefined') return;
    initialized = true;

    const appNs = (root.SubLyter = root.SubLyter || {});
    const storage = appNs.storage || {
      safeGetStorage: (k, d = '') => {
        try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (_) { return d; }
      },
      safeSetStorage: (k, v) => {
        try { localStorage.setItem(k, String(v)); } catch (_) {}
      }
    };
    const t = (key, vars) => (appNs.i18n && typeof appNs.i18n.t === 'function' ? appNs.i18n.t(key, vars) : key);

    const reviewToggle = document.getElementById('reviewToggle');
    const promptBackdrop = document.getElementById('reviewPromptBackdrop');
    const promptModal = document.getElementById('m3ReviewPromptModal');
    const promptOpenBtn = document.getElementById('reviewPromptOpenBtn');
    const promptLaterBtn = document.getElementById('reviewPromptLaterBtn');
    const reviewBackdrop = document.getElementById('reviewBackdrop');
    const reviewModal = document.getElementById('m3ReviewModal');
    const closeBtn = document.getElementById('reviewCloseBtn');
    const ratingCardEl = document.getElementById('reviewRatingCard');
    const ratingValEl = document.getElementById('reviewRatingValue');
    const starBtns = Array.from(document.querySelectorAll('#reviewStarsGroup .m3-review-star-btn'));
    const quickStarBtns = Array.from(document.querySelectorAll('#reviewPromptStars .m3-review-qstar'));
    const prosEl = document.getElementById('reviewProsInput');
    const consEl = document.getElementById('reviewConsInput');
    const ideasEl = document.getElementById('reviewIdeasInput');
    const statusEl = document.getElementById('reviewStatusMsg');
    const sendBtn = document.getElementById('reviewSendBtn');
    const thanksEl = document.getElementById('reviewThanks');

    if (!reviewToggle || !reviewModal || !promptModal) return;

    let selectedRating = 0;
    let thanksCloseTimer = null;
    let thanksIconTimer = null;

    function resetThanks() {
      if (thanksCloseTimer) { clearTimeout(thanksCloseTimer); thanksCloseTimer = null; }
      if (thanksEl) {
        thanksEl.classList.remove('show');
        thanksEl.hidden = true;
        thanksEl.textContent = '';
      }
    }

    function hideThanksIcon() {
      if (thanksIconTimer) { clearTimeout(thanksIconTimer); thanksIconTimer = null; }
      reviewToggle.classList.remove('thanks');
    }

    function showThanksIcon() {
      if (thanksIconTimer) clearTimeout(thanksIconTimer);
      reviewToggle.classList.add('thanks');
      thanksIconTimer = setTimeout(() => reviewToggle.classList.remove('thanks'), 2400);
    }

    function animateThanks() {
      const text = String(t('review.thanks') || '').trim();
      if (!thanksEl || !text) {
        setStatus(text, false);
        return 0;
      }
      resetThanks();
      const words = text.split(/\s+/);
      words.forEach((word, i) => {
        const span = document.createElement('span');
        span.className = 'm3-review-thanks-word';
        span.textContent = word;
        span.style.animationDelay = (i * 85) + 'ms';
        thanksEl.appendChild(span);
        if (i < words.length - 1) thanksEl.appendChild(document.createTextNode(' '));
      });
      thanksEl.hidden = false;
      requestAnimationFrame(() => thanksEl.classList.add('show'));
      return words.length * 85 + 950;
    }

    function syncPlayerBounds() {
      if (typeof window !== 'undefined' && typeof window.__syncNativePlayerBounds === 'function') {
        window.__syncNativePlayerBounds();
      }
    }

    function isReviewOpen() {
      return Boolean(
        reviewModal.classList.contains('show') ||
        promptModal.classList.contains('show')
      );
    }

    function syncBodyModalClass() {
      document.body.classList.toggle('review-modal-open', isReviewOpen());
      reviewToggle.classList.toggle('open', reviewModal.classList.contains('show'));
      syncPlayerBounds();
    }

    function setStatus(msg, isError = false) {
      if (!statusEl) return;
      statusEl.textContent = msg || '';
      statusEl.classList.toggle('error', Boolean(isError));
    }

    function triggerHaptic(kind = 'tick') {
      try {
        if (appNs.bridge && typeof appNs.bridge.haptic === 'function') {
          appNs.bridge.haptic(kind);
        }
      } catch (_) {}
    }

    function autoGrowTextarea(el) {
      if (!el) return;
      el.style.height = 'auto';
      const next = Math.min(124, Math.max(44, el.scrollHeight || 44));
      el.style.height = next + 'px';
    }

    function renderStars(popStar = 0) {
      starBtns.forEach((btn) => {
        const val = Number(btn.dataset.star) || 0;
        const active = val <= selectedRating;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-checked', val === selectedRating ? 'true' : 'false');
        btn.classList.remove('just-selected');
        if (popStar && val === popStar && active) {
          void btn.offsetWidth;
          btn.classList.add('just-selected');
        }
      });
      quickStarBtns.forEach((btn) => {
        const val = Number(btn.dataset.qstar) || 0;
        btn.classList.toggle('active', val <= selectedRating);
      });
      if (ratingCardEl) {
        ratingCardEl.classList.toggle('has-rating', selectedRating > 0);
      }
      if (ratingValEl) {
        ratingValEl.textContent = selectedRating > 0 ? `★ ${selectedRating} / 5` : '';
        ratingValEl.classList.toggle('visible', selectedRating > 0);
      }
    }

    function saveDraft() {
      const data = {
        rating: selectedRating,
        pros: prosEl ? prosEl.value : '',
        cons: consEl ? consEl.value : '',
        ideas: ideasEl ? ideasEl.value : '',
        updatedAt: Date.now()
      };
      try {
        storage.safeSetStorage(DRAFT_KEY, JSON.stringify(data));
      } catch (_) {}
    }

    function loadDraft() {
      try {
        const raw = storage.safeGetStorage(DRAFT_KEY, '');
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          selectedRating = Math.max(0, Math.min(5, Number(parsed.rating) || 0));
          if (prosEl && typeof parsed.pros === 'string') prosEl.value = parsed.pros;
          if (consEl && typeof parsed.cons === 'string') consEl.value = parsed.cons;
          if (ideasEl && typeof parsed.ideas === 'string') ideasEl.value = parsed.ideas;
        }
      } catch (_) {}
    }

    function closePromptModal() {
      if (promptBackdrop) promptBackdrop.classList.remove('show');
      promptModal.classList.remove('show');
      syncBodyModalClass();
    }

    function openPromptModal() {
      const todayKey = getLocalDateKey(new Date());
      if (todayKey) storage.safeSetStorage(PROMPT_DAY_KEY, todayKey);
      if (promptBackdrop) promptBackdrop.classList.add('show');
      promptModal.classList.add('show');
      syncBodyModalClass();
    }

    function openReviewModal() {
      const settingsPanel = document.getElementById('globalSettings');
      const settingsBackdrop = document.getElementById('settingsBackdrop');
      const settingsToggle = document.getElementById('settingsToggle');
      if (settingsPanel && settingsPanel.classList.contains('show')) {
        settingsPanel.classList.remove('show');
        if (settingsBackdrop) settingsBackdrop.classList.remove('show');
        if (settingsToggle) settingsToggle.classList.remove('open');
        document.body.classList.remove('global-settings-open');
      }
      closePromptModal();
      setStatus('');
      resetThanks();
      if (reviewBackdrop) reviewBackdrop.classList.add('show');
      reviewModal.classList.add('show');
      requestAnimationFrame(() => {
        [prosEl, consEl, ideasEl].forEach((el) => {
          if (el && el.value) autoGrowTextarea(el);
        });
      });
      syncBodyModalClass();
    }

    function closeReviewModal() {
      const ae = document.activeElement;
      if (ae && reviewModal.contains(ae) && typeof ae.blur === 'function') {
        try { ae.blur(); } catch (_) {}
      }
      if (reviewBackdrop) reviewBackdrop.classList.remove('show');
      reviewModal.classList.remove('show');
      resetThanks();
      syncBodyModalClass();
    }

    function getCurrentPayload() {
      return {
        rating: selectedRating,
        pros: prosEl ? prosEl.value.trim() : '',
        cons: consEl ? consEl.value.trim() : '',
        ideas: ideasEl ? ideasEl.value.trim() : '',
        lang: appNs.i18n && typeof appNs.i18n.getLang === 'function' ? appNs.i18n.getLang() : 'en',
        appVersion: '1.6.11'
      };
    }

    function hasContent(p) {
      return Boolean(p.rating > 0 || p.pros || p.cons || p.ideas);
    }

    loadDraft();
    renderStars();

    reviewToggle.addEventListener('click', () => {
      if (reviewModal.classList.contains('show')) closeReviewModal();
      else openReviewModal();
    });

    if (promptOpenBtn) {
      promptOpenBtn.addEventListener('click', () => {
        openReviewModal();
      });
    }
    quickStarBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = Number(btn.dataset.qstar) || 0;
        if (val > 0) {
          selectedRating = val;
          renderStars(val);
          saveDraft();
          triggerHaptic('tick');
        }
        openReviewModal();
      });
    });
    if (promptLaterBtn) promptLaterBtn.addEventListener('click', closePromptModal);
    if (promptBackdrop) promptBackdrop.addEventListener('click', closePromptModal);

    if (closeBtn) closeBtn.addEventListener('click', closeReviewModal);
    if (reviewBackdrop) reviewBackdrop.addEventListener('click', closeReviewModal);

    starBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = Number(btn.dataset.star) || 0;
        selectedRating = selectedRating === val ? 0 : val;
        renderStars(selectedRating);
        saveDraft();
        setStatus('');
        triggerHaptic(selectedRating > 0 ? 'tick' : 'light');
      });
    });

    [prosEl, consEl, ideasEl].forEach((el) => {
      if (!el) return;
      el.addEventListener('input', () => {
        autoGrowTextarea(el);
        saveDraft();
        setStatus('');
      });
    });

    if (sendBtn) {
      sendBtn.addEventListener('click', async () => {
        if (sendBtn.disabled) return;
        const payload = getCurrentPayload();
        if (!hasContent(payload)) {
          setStatus(t('review.emptyHint'), true);
          return;
        }
        sendBtn.disabled = true;
        saveDraft();
        storage.safeSetStorage(PROMPT_DAY_KEY, getLocalDateKey(new Date()));
        storage.safeSetStorage(REVIEW_DONE_KEY, '1');
        setStatus('');
        const duration = animateThanks();
        try {
          await copyTextBestEffort(formatReviewMarkdown(payload));
          openExternalUrl(buildReviewIssueUrl(payload));
        } catch (_) {}
        sendBtn.disabled = false;
        if (thanksEl && duration > 0) {
          thanksCloseTimer = setTimeout(() => {
            closeReviewModal();
            showThanksIcon();
          }, duration);
        } else {
          closeReviewModal();
          showThanksIcon();
        }
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (reviewModal.classList.contains('show')) {
        closeReviewModal();
      } else if (promptModal.classList.contains('show')) {
        closePromptModal();
      }
    });

    function checkAndShowDailyPrompt() {
      if (storage.safeGetStorage(REVIEW_DONE_KEY, '') === '1') return;
      if (storage.safeGetStorage(DONATE_DONE_KEY, '') === '1') return;
      if (isReviewOpen()) return;
      if (document.body.classList.contains('global-settings-open')) return;
      if (document.body.classList.contains('player-fullscreen-open')) return;
      const welcomeModal = document.getElementById('m3WelcomeModal');
      const isWelcomeOpen = Boolean(
        document.body.classList.contains('welcome-modal-open') ||
        (welcomeModal && welcomeModal.classList.contains('show'))
      );
      const welcomeSeen = storage.safeGetStorage('sublater_welcome_seen_v2', '') === '1';
      const todayKey = getLocalDateKey(new Date());
      const lastShownDay = storage.safeGetStorage(PROMPT_DAY_KEY, '');
      if (shouldShowDailyPrompt({ lastShownDay, todayKey, welcomeSeen, isWelcomeOpen })) {
        openPromptModal();
      }
    }

    setTimeout(checkAndShowDailyPrompt, 1100);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) checkAndShowDailyPrompt();
    });
  }

  return {
    getLocalDateKey,
    shouldShowDailyPrompt,
    formatReviewMarkdown,
    buildReviewIssueUrl,
    initReviewUI
  };
});
