(function () {
  'use strict';
  // Donation: header heart button, tap-to-copy Bitcoin address, wallet deep link,
  // and a gentle reminder at most once every 2 days.
  const root = window.SubLyter = window.SubLyter || {};
  const $ = (id) => document.getElementById(id);

  const ADDRESS = 'bc1q0m69grlhvyz68h4hcykpgkkyl443xvfets0exx';
  const WALLET_URI = 'bitcoin:' + ADDRESS;
  const PROMPT_KEY = 'sublyter_donate_prompt_last_v1';
  const DONATE_DONE_KEY = 'sublyter_donate_done_v1';
  const REVIEW_DONE_KEY = 'sublyter_review_done_v1';
  const PERIOD_MS = 2 * 24 * 60 * 60 * 1000;

  function t(key) {
    const i18n = root.i18n;
    return i18n && typeof i18n.t === 'function' ? i18n.t(key) : key;
  }

  function getStorage() {
    const s = root.storage;
    if (s && typeof s.safeGetStorage === 'function' && typeof s.safeSetStorage === 'function') return s;
    return {
      safeGetStorage: (k, d = '') => {
        try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (_) { return d; }
      },
      safeSetStorage: (k, v) => {
        try { localStorage.setItem(k, String(v)); } catch (_) {}
      }
    };
  }

  function lastShownAt() {
    return Number(getStorage().safeGetStorage(PROMPT_KEY, '0')) || 0;
  }

  function isPromptDue() {
    const st = getStorage();
    if (st.safeGetStorage(DONATE_DONE_KEY, '') === '1') return false;
    if (st.safeGetStorage(REVIEW_DONE_KEY, '') === '1') return false;
    const last = lastShownAt();
    return !last || Date.now() - last >= PERIOD_MS;
  }

  function markDonateDone() {
    getStorage().safeSetStorage(DONATE_DONE_KEY, '1');
  }

  function welcomeSeen() {
    return getStorage().safeGetStorage('sublater_welcome_seen_v2', '') === '1';
  }

  function isShown(el) {
    return Boolean(el && el.classList.contains('show'));
  }

  function isBlockingOpen() {
    if (document.body.classList.contains('player-fullscreen-open')) return true;
    if (document.body.classList.contains('welcome-modal-open')) return true;
    const ids = [
      'm3WelcomeModal', 'globalSettingsPanel', 'm3ReviewPromptModal',
      'm3ReviewModal', 'm3DonatePromptModal', 'm3DonateModal'
    ];
    return ids.some((id) => isShown($(id)));
  }

  function copyTextBestEffort(text) {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopyText(text));
    }
    return Promise.resolve(fallbackCopyText(text));
  }

  function fallbackCopyText(text) {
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

  let uiReady = false;
  let toggleEl = null;
  let promptModal = null;
  let promptBackdrop = null;
  let modal = null;
  let backdrop = null;
  let statusEl = null;

  function openWallet() {
    markDonateDone();
    const bridge = root.bridge && typeof root.bridge.getBridge === 'function' ? root.bridge.getBridge() : null;
    let opened = false;
    if (bridge && typeof bridge.openUri === 'function') {
      try { opened = bridge.openUri(WALLET_URI) !== false; } catch (_) { opened = false; }
    }
    if (!opened) {
      try { window.location.href = WALLET_URI; } catch (_) {}
    }
  }

  function closePrompt() {
    if (promptBackdrop) promptBackdrop.classList.remove('show');
    if (promptModal) promptModal.classList.remove('show');
  }

  function openPrompt() {
    closePrompt();
    if (promptBackdrop) promptBackdrop.classList.add('show');
    if (promptModal) promptModal.classList.add('show');
    getStorage().safeSetStorage(PROMPT_KEY, String(Date.now()));
  }

  function closeModal() {
    if (backdrop) backdrop.classList.remove('show');
    if (modal) modal.classList.remove('show');
    if (toggleEl) toggleEl.classList.remove('open');
    if (statusEl) statusEl.textContent = '';
  }

  function openModal() {
    closePrompt();
    if (statusEl) statusEl.textContent = '';
    if (backdrop) backdrop.classList.add('show');
    if (modal) modal.classList.add('show');
    if (toggleEl) toggleEl.classList.add('open');
  }

  let checkTimer = null;
  function scheduleCheck(delay) {
    if (checkTimer) clearTimeout(checkTimer);
    checkTimer = setTimeout(() => { checkTimer = null; maybeShowPrompt(); }, delay);
  }

  function maybeShowPrompt() {
    if (!isPromptDue() || !welcomeSeen()) return;
    if (isBlockingOpen()) return;
    openPrompt();
  }

  function initUI() {
    if (uiReady || typeof document === 'undefined') return;
    uiReady = true;

    toggleEl = $('donateToggle');
    promptModal = $('m3DonatePromptModal');
    promptBackdrop = $('donatePromptBackdrop');
    modal = $('m3DonateModal');
    backdrop = $('donateBackdrop');
    statusEl = $('donateStatus');
    const copyBtn = $('donateCopyBtn');
    const openBtn = $('donateOpenBtn');
    const closeBtn = $('donateCloseBtn');
    const promptOpenBtn = $('donatePromptOpenBtn');
    const promptLaterBtn = $('donatePromptLaterBtn');
    const addressEl = $('donateAddress');

    if (!toggleEl || !modal) return;

    async function copyAddress() {
      const ok = await copyTextBestEffort(ADDRESS);
      if (ok) markDonateDone();
      if (statusEl) statusEl.textContent = ok ? t('donate.copied') : t('donate.copyBtn');
    }

    toggleEl.addEventListener('click', () => {
      if (isShown(modal)) closeModal();
      else openModal();
    });
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    if (backdrop) backdrop.addEventListener('click', closeModal);
    if (copyBtn) copyBtn.addEventListener('click', copyAddress);
    if (addressEl) addressEl.addEventListener('click', copyAddress);
    if (openBtn) openBtn.addEventListener('click', openWallet);

    if (promptOpenBtn) promptOpenBtn.addEventListener('click', openModal);
    if (promptLaterBtn) promptLaterBtn.addEventListener('click', closePrompt);
    if (promptBackdrop) promptBackdrop.addEventListener('click', closePrompt);

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (isShown(modal)) closeModal();
      else if (isShown(promptModal)) closePrompt();
    });

    const observeIds = ['m3WelcomeModal', 'globalSettingsPanel', 'm3ReviewPromptModal', 'm3ReviewModal'];
    if (typeof MutationObserver === 'function') {
      const observer = new MutationObserver(() => {
        if (!isBlockingOpen()) scheduleCheck(2500);
      });
      observeIds.forEach((id) => {
        const el = $(id);
        if (el) observer.observe(el, { attributes: true, attributeFilter: ['class'] });
      });
    }

    scheduleCheck(2800);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) scheduleCheck(1600);
    });
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initUI);
    } else {
      initUI();
    }
  }

  root.donate = {
    ADDRESS,
    WALLET_URI,
    isPromptDue,
    maybeShowPrompt,
    openModal
  };
})();
