(function () {
  'use strict';
  // Temporarily disabled: donate UI hidden, code kept for future re-enable.
  const DONATE_DISABLED = true;
  // Donation: header heart button, tap-to-copy Bitcoin address, wallet deep link,
  // and a gentle reminder at most once every 2 days.
  const root = window.SubLyter = window.SubLyter || {};
  const $ = (id) => document.getElementById(id);

  const NETWORKS = {
    btc: {
      address: 'bc1q0m69grlhvyz68h4hcykpgkkyl443xvfets0exx',
      uri: 'bitcoin:bc1q0m69grlhvyz68h4hcykpgkkyl443xvfets0exx',
      label: 'Bitcoin (BTC)',
      qr: true,
      qrSrc: 'img/btc-qr.png'
    },
    tron: {
      address: 'TCFBng5qA5wT46TvXuqk7zKTKSFAAUDtrY',
      uri: 'tron:TCFBng5qA5wT46TvXuqk7zKTKSFAAUDtrY',
      label: 'Tron (TRC-20)',
      qr: true,
      qrSrc: 'img/tron-qr.png'
    },
    ton: {
      address: 'UQDGGYufAyDRUuH4KwANanNqPv3m6xqFCttFc8i00SBRCXmj',
      uri: 'ton://transfer/UQDGGYufAyDRUuH4KwANanNqPv3m6xqFCttFc8i00SBRCXmj',
      label: 'TON',
      qr: true,
      qrSrc: 'img/ton-qr.png'
    },
    sol: {
      address: '9L1eomHNKCbdSWpch6KjirLM6bNFsFczNM8rm5sKaJgj',
      uri: 'solana:9L1eomHNKCbdSWpch6KjirLM6bNFsFczNM8rm5sKaJgj',
      label: 'Solana (SOL)',
      qr: true,
      qrSrc: 'img/sol-qr.png'
    },
    bnb: {
      address: '0x8e6fFFF7966124f0CDcb0bC3625837Ff00FcfFb0',
      uri: 'bnb:0x8e6fFFF7966124f0CDcb0bC3625837Ff00FcfFb0',
      label: 'BNB Smart Chain',
      qr: true,
      qrSrc: 'img/bnb-qr.png'
    },
    ltc: {
      address: 'ltc1q5atk3eqrx8f9a5t7sfyjlc27dvk2fgynpqhqp7',
      uri: 'litecoin:ltc1q5atk3eqrx8f9a5t7sfyjlc27dvk2fgynpqhqp7',
      label: 'Litecoin (LTC)',
      qr: true,
      qrSrc: 'img/ltc-qr.png'
    }
  };
  const ADDRESS = NETWORKS.ton.address;
  const WALLET_URI = NETWORKS.ton.uri;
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
  let addressEl = null;
  let netLabelEl = null;
  let qrWrapEl = null;
  let qrImgEl = null;
  let netBtns = [];
  let currentNet = 'ton';

  function renderNet() {
    const net = NETWORKS[currentNet] || NETWORKS.btc;
    if (addressEl) addressEl.textContent = net.address;
    if (netLabelEl) netLabelEl.textContent = net.label;
    if (qrWrapEl) qrWrapEl.hidden = !net.qr;
    if (qrImgEl && net.qrSrc) {
      qrImgEl.src = net.qrSrc;
      qrImgEl.alt = net.label + ' QR';
    }
    netBtns.forEach((btn) => {
      const active = btn.dataset.net === currentNet;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    if (statusEl) statusEl.textContent = '';
  }

  async function openWallet() {
    markDonateDone();
    const net = NETWORKS[currentNet] || NETWORKS.btc;
    const uri = net.uri;
    const bridge = root.bridge && typeof root.bridge.getBridge === 'function' ? root.bridge.getBridge() : null;
    let opened = false;
    if (bridge && typeof bridge.openUri === 'function') {
      try { opened = bridge.openUri(uri) === true; } catch (_) { opened = false; }
    }
    if (!opened) {
      try { window.location.href = uri; } catch (_) {}
      // Give the OS a moment to hand off to a wallet app.
      await new Promise((resolve) => setTimeout(resolve, 700));
      if (typeof document !== 'undefined' && !document.hidden) {
        await copyTextBestEffort(net.address);
        if (statusEl) statusEl.textContent = t('donate.walletHint');
        return;
      }
    }
    if (statusEl) statusEl.textContent = t('donate.thanks');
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
    currentNet = 'ton';
    renderNet();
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
    if (DONATE_DISABLED) return;
    if (!isPromptDue() || !welcomeSeen()) return;
    if (isBlockingOpen()) return;
    openPrompt();
  }

  function initUI() {
    if (DONATE_DISABLED) {
      const t = $('donateToggle'); if (t) t.style.display = 'none';
      return;
    }
    if (uiReady || typeof document === 'undefined') return;
    uiReady = true;

    toggleEl = $('donateToggle');
    promptModal = $('m3DonatePromptModal');
    promptBackdrop = $('donatePromptBackdrop');
    modal = $('m3DonateModal');
    backdrop = $('donateBackdrop');
    statusEl = $('donateStatus');
    addressEl = $('donateAddress');
    netLabelEl = $('donateNetLabel');
    qrWrapEl = $('donateQrWrap');
    qrImgEl = $('donateQr');
    netBtns = Array.from(document.querySelectorAll('#m3DonateModal .m3-donate-net'));
    const copyBtn = $('donateCopyBtn');
    const openBtn = $('donateOpenBtn');
    const closeBtn = $('donateCloseBtn');
    const promptOpenBtn = $('donatePromptOpenBtn');
    const promptLaterBtn = $('donatePromptLaterBtn');

    if (!toggleEl || !modal) return;

    async function copyAddress() {
      const net = NETWORKS[currentNet] || NETWORKS.btc;
      const ok = await copyTextBestEffort(net.address);
      if (ok) {
        markDonateDone();
        if (statusEl) statusEl.textContent = t('donate.thanks');
      } else if (statusEl) {
        statusEl.textContent = t('donate.copyBtn');
      }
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
    netBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        currentNet = NETWORKS[btn.dataset.net] ? btn.dataset.net : 'btc';
        renderNet();
      });
    });
    renderNet();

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
    NETWORKS,
    isPromptDue,
    maybeShowPrompt,
    openModal
  };
})();
