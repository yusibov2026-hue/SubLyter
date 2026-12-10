(function (root) {
  'use strict';

  const subRoot = root.SubLyter = root.SubLyter || {};
  const diag = subRoot.diagnostics || { logWarn() {}, logError() {} };

  function getBridge() {
    const win = root.window || root;
    return win.AndroidBridge || win.ExoPlayerManager || root.AndroidBridge || root.ExoPlayerManager || null;
  }

  function getSecureBridge() {
    const win = root.window || root;
    return win.SubLyterSecureBridge || root.SubLyterSecureBridge || null;
  }

  function hasSecureBridge() {
    const sb = getSecureBridge();
    return Boolean(sb && typeof sb.postMessage === 'function');
  }

  let nextSecureReqId = 1;
  const pendingSecure = new Map();
  let secureListenerAttached = false;

  function ensureSecureListener() {
    const sb = getSecureBridge();
    if (!sb || secureListenerAttached) return;
    if (typeof sb.addEventListener === 'function') {
      sb.addEventListener('message', (event) => {
        let data = null;
        try {
          data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
        } catch (e) {
          diag.logWarn('secureBridge.parse', e);
          return;
        }
        if (!data || typeof data.id !== 'number') return;
        const entry = pendingSecure.get(data.id);
        if (!entry) return;
        pendingSecure.delete(data.id);
        clearTimeout(entry.timer);
        if (data.ok) entry.resolve(data);
        else entry.reject(new Error(data.error || 'SecureBridge error'));
      });
      secureListenerAttached = true;
    }
  }

  function callSecureBridge(action, payload = {}, timeoutMs = 6000) {
    const sb = getSecureBridge();
    if (!sb || typeof sb.postMessage !== 'function') {
      return Promise.reject(new Error('SecureBridge unavailable'));
    }
    ensureSecureListener();
    const id = nextSecureReqId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingSecure.delete(id);
        reject(new Error(`SecureBridge timeout (${action})`));
      }, timeoutMs);
      pendingSecure.set(id, { resolve, reject, timer });
      try {
        sb.postMessage(JSON.stringify(Object.assign({ id, action }, payload)));
      } catch (e) {
        pendingSecure.delete(id);
        clearTimeout(timer);
        diag.logError('secureBridge.' + action, e);
        reject(e);
      }
    });
  }

  async function readClipboardSecure() {
    if (hasSecureBridge()) {
      try {
        const res = await callSecureBridge('clipboard.read', {}, 3000);
        return (res && typeof res.value === 'string') ? res.value : '';
      } catch (e) {
        diag.logWarn('secureBridge.clipboard', e);
        return '';
      }
    }
    const b = getBridge();
    if (b && typeof b.getClipboardText === 'function') {
      try {
        return String(b.getClipboardText() || '');
      } catch (e) {
        diag.logWarn('bridge.clipboard', e);
      }
    }
    return '';
  }

  /* ---- Асинхронный RPC для тяжёлых вызовов моста ---- */
  let nextReqId = 1;
  const pendingAsync = new Map();

  window.__onNativeAsyncResult = function (reqId, ok, payload) {
    const entry = pendingAsync.get(reqId);
    if (!entry) return;
    pendingAsync.delete(reqId);
    clearTimeout(entry.timer);
    if (ok) entry.resolve(payload);
    else entry.reject(new Error(payload || 'Native async error'));
  };

  function callNativeAsync(asyncMethod, fallbackSyncMethod, timeoutMs = 15000, ...args) {
    const bridge = getBridge();
    if (!bridge) return Promise.resolve(null);
    if (typeof bridge[asyncMethod] === 'function') {
      const reqId = nextReqId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingAsync.delete(reqId);
          reject(new Error(`Native timeout (${asyncMethod})`));
        }, timeoutMs);
        pendingAsync.set(reqId, { resolve, reject, timer });
        try {
          bridge[asyncMethod](reqId, ...args);
        } catch (e) {
          pendingAsync.delete(reqId);
          clearTimeout(timer);
          diag.logError('bridge.' + asyncMethod, e);
          reject(e);
        }
      });
    }
    if (fallbackSyncMethod && typeof bridge[fallbackSyncMethod] === 'function') {
      try {
        return Promise.resolve(bridge[fallbackSyncMethod](...args));
      } catch (e) {
        diag.logWarn('bridge.' + fallbackSyncMethod, e);
        return Promise.resolve(null);
      }
    }
    return Promise.resolve(null);
  }

  function b64ToBlob(b64, type = 'audio/wav') {
    const bin = atob(b64);
    const len = bin.length;
    const u8 = new Uint8Array(len);
    for (let i = 0; i < len; i++) u8[i] = bin.charCodeAt(i);
    return new Blob([u8], { type });
  }

  async function loadChunkBlob(bridge, chunkObj) {
    const streamUrl = `https://sublater-chunks.local/chunk?path=${encodeURIComponent(chunkObj.path)}`;
    try {
      const resp = await fetch(streamUrl);
      if (resp.ok) {
        const blob = await resp.blob();
        if (blob && blob.size > 44) {
          if (bridge && typeof bridge.deleteChunkFile === 'function') {
            try { bridge.deleteChunkFile(chunkObj.path); } catch (e) { diag.logWarn('bridge.deleteChunk', e); }
          }
          return blob;
        }
      }
    } catch (e) {
      diag.logWarn('bridge.streamChunkFallback', e);
    }
    if (!bridge || typeof bridge.readChunkBase64 !== 'function') return null;
    const b64 = bridge.readChunkBase64(chunkObj.path);
    if (!b64) return null;
    if (typeof bridge.deleteChunkFile === 'function') {
      try { bridge.deleteChunkFile(chunkObj.path); } catch (e) { diag.logWarn('bridge.deleteChunk', e); }
    }
    return b64ToBlob(b64, 'audio/wav');
  }

  function deactivateNativeExoFallback(videoEl) {
    if (!videoEl) return;
    ['currentTime', 'duration', 'paused', 'videoWidth', 'videoHeight', 'play', 'pause'].forEach((prop) => {
      if (Object.prototype.hasOwnProperty.call(videoEl, prop)) {
        try {
          delete videoEl[prop];
        } catch (e) {
          diag.logWarn('bridge.restoreVideoProp.' + prop, e);
        }
      }
    });
  }

  subRoot.bridge = {
    getBridge,
    hasSecureBridge,
    callSecureBridge,
    readClipboardSecure,
    callNativeAsync,
    loadChunkBlob,
    deactivateNativeExoFallback
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = subRoot.bridge;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
