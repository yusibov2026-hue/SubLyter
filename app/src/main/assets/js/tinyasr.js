(function (global) {
  'use strict';

  const PRIMARY_MODEL_BASE = 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/';
  const MIRROR_MODEL_BASE = 'https://dkaraush.github.io/tinyasr/models/';
  const WASM_BASE = 'vendor/tinyasr/';
  const VAD_FILE = 'silero_vad.onnx';
  const LID_FILE = 'tinylid.bin';
  const PARA_FILE = 'tinypar.tpar';
  const SUPPORT_FILES = [
    { file: VAD_FILE, mb: 1.8, optional: false },
    { file: LID_FILE, mb: 3.7, optional: false },
    { file: PARA_FILE, mb: 0.7, optional: true }
  ];

  const MODEL_ID = 'local-tinyasr';
  const LEGACY_MODEL_IDS = ['local-whisper-base', 'local-whisper-small'];
  const STORAGE_SELECTED_KEY = 'sublyter_tinyasr_selected_packs';
  const STORAGE_LANG_KEY = 'sublyter_tinyasr_lang';
  const STORAGE_VARIANT_PREFIX = 'sublyter_tinyasr_variant_';
  const IDB_NAME = 'sublyter-tinyasr-models';
  const IDB_STORE = 'files';
  const IDLE_DISPOSE_MS = 60000;

  const PACKS = [
    { file: 'en-ru-uk.tzf', name: 'English, Russian, Ukrainian', langs: ['en', 'ru', 'uk'], mb: 33.4 },
    { file: 'en-es-it-pt.tzf', name: 'Spanish, Italian, Portuguese', langs: ['es', 'it', 'pt'], mb: 32.2 },
    { file: 'uz.tzf', name: 'Uzbek', langs: ['uz-Latn', 'uz-Latin-Russian', 'uz-Cyrl'], mb: 34.2 },
    { file: 'fa.tzf', name: 'Persian', langs: ['fa'], mb: 35.8 },
    { file: 'en-km.tzf', name: 'Khmer', langs: ['km'], mb: 30.1 },
    { file: 'ar.tzf', name: 'Arabic (standard + 11 dialects)', langs: ['ar', 'ar-EG', 'ar-Levantine', 'ar-Gulf', 'ar-IQ', 'ar-MA', 'ar-DZ', 'ar-TN', 'ar-LY', 'ar-SD', 'ar-YE', 'ar-MR'], mb: 31.3 },
    { file: 'id-ms.tzf', name: 'Indonesian, Malay', langs: ['id', 'ms'], mb: 31.3 },
    { file: 'fr-de.tzf', name: 'French, German', langs: ['fr', 'de'], mb: 32.3 },
    { file: 'zh.tzf', name: 'Chinese (Simplified, Traditional)', langs: ['zh-Hans', 'zh-Hant'], mb: 37.2 },
    { file: 'tr-az.tzf', name: 'Turkish, Azerbaijani', langs: ['tr', 'az'], mb: 31.3 },
    { file: 'hi-mr-ur.tzf', name: 'Hindi, Marathi, Urdu', langs: ['hi', 'hi-Deva', 'mr', 'mr-Deva', 'ur'], mb: 31.8 },
    { file: 'pl-cs-sk.tzf', name: 'Polish, Czech, Slovak', langs: ['pl', 'cs', 'sk'], mb: 31.8 },
    { file: 'bg-sr-hr-bs-sl-mk.tzf', name: 'Bulgarian, Serbian, Croatian, Bosnian, Slovenian, Macedonian', langs: ['bg', 'sr', 'sr_latn', 'hr', 'bs', 'sl', 'mk'], mb: 35.8 },
    { file: 'ko.tzf', name: 'Korean', langs: ['ko'], mb: 36.0 },
    { file: 'vi.tzf', name: 'Vietnamese', langs: ['vi'], mb: 35.1 },
    { file: 'nl-sv-no-da-is-af.tzf', name: 'Dutch, Swedish, Norwegian, Danish, Icelandic, Afrikaans', langs: ['nl', 'sv', 'no-Bokmål', 'no-Nynorsk', 'da', 'is', 'af'], mb: 36.5 },
    { file: 'ja.tzf', name: 'Japanese (Standard, Hiragana, Katakana)', langs: ['ja', 'ja-Hira', 'ja-Kana'], mb: 37.0 },
    { file: 'he.tzf', name: 'Hebrew', langs: ['he'], mb: 36.1 },
    { file: 'kk-ky.tzf', name: 'Kazakh, Kyrgyz', langs: ['kk', 'ky'], mb: 36.0 },
    { file: 'th-lo.tzf', name: 'Thai, Lao', langs: ['th', 'lo'], mb: 35.1 },
    { file: 'my.tzf', name: 'Burmese', langs: ['my'], mb: 34.2 },
    { file: 'gu-bn-pa-si-or-as.tzf', name: 'Gujarati, Bengali, Punjabi, Sinhala, Odia, Assamese', langs: ['gu', 'bn', 'pa', 'si', 'or', 'as'], mb: 36.5 },
    { file: 'ta-te-kn-ml.tzf', name: 'Tamil, Telugu, Kannada, Malayalam', langs: ['ta', 'te', 'kn', 'ml'], mb: 37.0 },
    { file: 'hu-fi-et.tzf', name: 'Hungarian, Finnish, Estonian', langs: ['hu', 'fi', 'et'], mb: 36.2 },
    { file: 'ro-sq.tzf', name: 'Romanian, Albanian', langs: ['ro', 'sq'], mb: 35.1 },
    { file: 'el.tzf', name: 'Greek', langs: ['el'], mb: 34.2 },
    { file: 'ka-hy.tzf', name: 'Georgian, Armenian', langs: ['ka', 'hy'], mb: 35.1 },
    { file: 'yue.tzf', name: 'Cantonese', langs: ['yue'], mb: 37.9 },
    { file: 'lt-lv.tzf', name: 'Lithuanian, Latvian', langs: ['lt', 'lv'], mb: 35.1 },
    { file: 'ku.tzf', name: 'Kurdish (Kurmanji, Sorani)', langs: ['ku-Kurmanji', 'ku-Sorani'], mb: 35.1 },
    { file: 'tt-ba.tzf', name: 'Tatar, Bashkir', langs: ['tt', 'ba'], mb: 36.0 },
    { file: 'mn.tzf', name: 'Mongolian', langs: ['mn'], mb: 35.0 },
    { file: 'tg.tzf', name: 'Tajik', langs: ['tg'], mb: 35.0 },
    { file: 'tk.tzf', name: 'Turkmen', langs: ['tk'], mb: 35.0 },
    { file: 'am.tzf', name: 'Amharic', langs: ['am'], mb: 35.0 },
    { file: 'be.tzf', name: 'Belarusian', langs: ['be'], mb: 35.1 },
    { file: 'bn.tzf', name: 'Bengali', langs: ['bn'], mb: 34.2 }
  ];

  const LANG_NAMES = {
    en: 'English', ru: 'Русский', uk: 'Українська', es: 'Español', it: 'Italiano', pt: 'Português',
    uz: 'Oʻzbekcha', fa: 'فارسی', km: 'ខ្មែរ', ar: 'العربية', id: 'Bahasa Indonesia', ms: 'Bahasa Melayu',
    fr: 'Français', de: 'Deutsch', zh: '中文', tr: 'Türkçe', az: 'Azərbaycan dili', hi: 'हिन्दी',
    mr: 'मराठी', ur: 'اردو', pl: 'Polski', cs: 'Čeština', sk: 'Slovenčina', bg: 'Български',
    sr: 'Српски', sr_latn: 'Srpski (Latinica)', hr: 'Hrvatski', bs: 'Bosanski', sl: 'Slovenščina',
    mk: 'Македонски', gu: 'ગુજરાતી', bn: 'বাংলা', pa: 'ਪੰਜਾਬੀ', si: 'සිංහල', or: 'ଓଡ଼ିଆ',
    as: 'অসমীয়া', ta: 'தமிழ்', te: 'తెలుగు', kn: 'ಕನ್ನಡ', ml: 'മലയാളം', hu: 'Magyar',
    fi: 'Suomi', et: 'Eesti', ro: 'Română', sq: 'Shqip', el: 'Ελληνικά', ka: 'ქართული',
    hy: 'Հայերեն', yue: '廣東話', lt: 'Lietuvių', lv: 'Latviešu', ku: 'Kurdî',
    kmr: 'Kurmancî', ckb: 'کوردیی ناوەندی', tt: 'Татарча', ba: 'Башҡортса', mn: 'Монгол',
    tg: 'Тоҷикӣ', tk: 'Türkmençe', am: 'አማርኛ', be: 'Беларуская', ko: '한국어', vi: 'Tiếng Việt',
    nl: 'Nederlands', sv: 'Svenska', no: 'Norsk', nn: 'Nynorsk', da: 'Dansk', is: 'Íslenska',
    af: 'Afrikaans', ja: '日本語', he: 'עברית', kk: 'Қазақша', ky: 'Кыргызча', th: 'ไทย',
    lo: 'ລາວ', my: 'မြန်မာ'
  };

  const CODES = {
    nn: 'no-Nynorsk',
    kmr: 'ku-Kurmanji',
    ckb: 'ku-Sorani'
  };

  const PACK_BY_FILE = Object.create(null);
  const MODEL_OF = Object.create(null);
  for (let i = 0; i < PACKS.length; i++) {
    const p = PACKS[i];
    PACK_BY_FILE[p.file] = p;
    for (let j = 0; j < p.langs.length; j++) {
      const code = p.langs[j];
      const base = baseLang(code);
      if (!(base in MODEL_OF) || p.file === 'bn.tzf') {
        MODEL_OF[base] = p.file;
      }
      MODEL_OF[code.toLowerCase()] = p.file;
    }
  }
  MODEL_OF.nn = 'nl-sv-no-da-is-af.tzf';
  MODEL_OF.kmr = 'ku.tzf';
  MODEL_OF.ckb = 'ku.tzf';

  function baseLang(tag) {
    return String(tag || '').split(/[-_]/)[0].toLowerCase();
  }

  function isLocalModel(id) {
    const v = String(id || '').trim().toLowerCase();
    return v === MODEL_ID || v === 'tinyasr' || LEGACY_MODEL_IDS.includes(v);
  }

  function normalizeModelId(id) {
    if (isLocalModel(id)) return MODEL_ID;
    return id;
  }

  function getDefaultPackForUiLang(uiLang) {
    const raw = String(uiLang || 'en').trim().toLowerCase();
    const base = baseLang(raw);
    if (base === 'ru' || base === 'en' || base === 'uk') return 'en-ru-uk.tzf';
    if (base === 'zh') return 'zh.tzf';
    if (base === 'nb' || base === 'nn' || base === 'no') return 'nl-sv-no-da-is-af.tzf';
    if (base === 'bn') return 'bn.tzf';
    if (base in MODEL_OF) return MODEL_OF[base];
    return 'en-ru-uk.tzf';
  }

  function getPackInfo(file) {
    return PACK_BY_FILE[file] || null;
  }

  function getPackDisplayName(packOrFile) {
    const p = typeof packOrFile === 'string' ? PACK_BY_FILE[packOrFile] : packOrFile;
    if (!p) return String(packOrFile || '');
    return p.name;
  }

  function getLangDisplayName(code) {
    if (!code || code === 'auto') return 'Auto';
    const b = baseLang(code);
    const baseName = LANG_NAMES[b] || b.toUpperCase();
    const parts = String(code).split('-').slice(1);
    return parts.length ? `${baseName} (${parts.join(', ')})` : baseName;
  }

  function getPreferredVariant(langBase) {
    try {
      return global.localStorage && global.localStorage.getItem(STORAGE_VARIANT_PREFIX + langBase);
    } catch (_) {
      return null;
    }
  }

  function getSelectedPacks() {
    try {
      const raw = global.localStorage && global.localStorage.getItem(STORAGE_SELECTED_KEY);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          const valid = arr.filter((f) => typeof f === 'string' && Boolean(PACK_BY_FILE[f]));
          if (valid.length > 0) return Array.from(new Set(valid));
        }
      }
    } catch (_) {}
    const uiLang = (global.SubLyter && global.SubLyter.i18n && global.SubLyter.i18n.getLang)
      ? global.SubLyter.i18n.getLang()
      : (global.navigator && global.navigator.language) || 'en';
    return [getDefaultPackForUiLang(uiLang)];
  }

  function setSelectedPacks(files) {
    const valid = Array.from(new Set((Array.isArray(files) ? files : []).filter((f) => Boolean(PACK_BY_FILE[f]))));
    try {
      if (global.localStorage) {
        global.localStorage.setItem(STORAGE_SELECTED_KEY, JSON.stringify(valid));
      }
    } catch (_) {}
    return valid;
  }

  function getRecognitionLang() {
    try {
      const v = global.localStorage && global.localStorage.getItem(STORAGE_LANG_KEY);
      if (v) return v;
    } catch (_) {}
    return 'auto';
  }

  function setRecognitionLang(lang) {
    const val = String(lang || 'auto').trim() || 'auto';
    try {
      if (global.localStorage) {
        global.localStorage.setItem(STORAGE_LANG_KEY, val);
      }
    } catch (_) {}
    if (val.includes('-')) {
      try {
        if (global.localStorage) {
          global.localStorage.setItem(STORAGE_VARIANT_PREFIX + baseLang(val), val);
        }
      } catch (_) {}
    }
    return val;
  }

  function getBridge() {
    return (global.SubLyter && global.SubLyter.bridge && global.SubLyter.bridge.getBridge)
      ? global.SubLyter.bridge.getBridge()
      : (global.AndroidBridge || global.ExoPlayerManager || null);
  }

  function callNativeAsync(asyncMethod, fallbackSyncMethod, timeoutMs, ...args) {
    if (global.SubLyter && global.SubLyter.bridge && typeof global.SubLyter.bridge.callNativeAsync === 'function') {
      return global.SubLyter.bridge.callNativeAsync(asyncMethod, fallbackSyncMethod, timeoutMs, ...args);
    }
    return Promise.resolve(null);
  }

  let cachedNativeStatus = null;

  function getNativeStatus(forceRefresh) {
    if (!forceRefresh && cachedNativeStatus && Date.now() - cachedNativeStatus._ts < 1500) {
      return cachedNativeStatus;
    }
    const bridge = getBridge();
    if (!bridge || typeof bridge.getTinyAsrStatusJson !== 'function') {
      cachedNativeStatus = { nativeAvailable: false, version: 0, threads: 0, bigCores: 0, files: [], totalBytes: 0, _ts: Date.now() };
      return cachedNativeStatus;
    }
    try {
      const parsed = JSON.parse(bridge.getTinyAsrStatusJson() || '{}');
      parsed._ts = Date.now();
      cachedNativeStatus = parsed;
      return parsed;
    } catch (_) {
      cachedNativeStatus = { nativeAvailable: false, version: 0, threads: 0, bigCores: 0, files: [], totalBytes: 0, _ts: Date.now() };
      return cachedNativeStatus;
    }
  }

  function isNativeAvailable() {
    return Boolean(getNativeStatus(false).nativeAvailable);
  }

  function canTranscribeNativeChunk() {
    const b = getBridge();
    return isNativeAvailable() && Boolean(b && typeof b.transcribeTinyAsrChunkAsync === 'function');
  }

  // ---- IndexedDB storage (for WASM fallback) ----
  let idbPromise = null;

  function openIdb() {
    if (idbPromise) return idbPromise;
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    idbPromise = new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
      } catch (e) {
        resolve(null);
      }
    });
    return idbPromise;
  }

  async function idbGet(name) {
    const db = await openIdb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(name);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
  }

  async function idbSet(name, arrayBuffer) {
    const db = await openIdb();
    if (!db) return false;
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(arrayBuffer, name);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
      } catch (e) {
        reject(e);
      }
    });
  }

  async function idbDelete(names) {
    const db = await openIdb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const st = tx.objectStore(IDB_STORE);
        for (const n of names) st.delete(n);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) {
        resolve(false);
      }
    });
  }

  async function idbListKeys() {
    const db = await openIdb();
    if (!db) return [];
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).getAllKeys();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result.map(String) : []);
        req.onerror = () => resolve([]);
      } catch (_) {
        resolve([]);
      }
    });
  }

  async function cleanupLegacyWhisperCache() {
    try {
      if (global.caches && typeof global.caches.keys === 'function') {
        const keys = await global.caches.keys();
        for (const k of keys) {
          if (/transformers|whisper/i.test(k)) {
            await global.caches.delete(k).catch(() => {});
          }
        }
      }
    } catch (_) {}
    try {
      if (typeof indexedDB !== 'undefined' && typeof indexedDB.databases === 'function') {
        const dbs = await indexedDB.databases();
        for (const info of dbs) {
          if (info && info.name && /transformers|whisper/i.test(info.name)) {
            indexedDB.deleteDatabase(info.name);
          }
        }
      }
    } catch (_) {}
  }

  async function getDownloadedFiles() {
    if (isNativeAvailable()) {
      const st = getNativeStatus(true);
      return (Array.isArray(st.files) ? st.files : []).map((f) => f.name);
    }
    return idbListKeys();
  }

  async function getDownloadedPacks() {
    const files = await getDownloadedFiles();
    const fileSet = new Set(files);
    const hasVad = fileSet.has(VAD_FILE);
    if (!hasVad) return [];
    return PACKS.map((p) => p.file).filter((f) => fileSet.has(f));
  }

  async function getDownloadedPacksInfo() {
    const packs = await getDownloadedPacks();
    const st = isNativeAvailable() ? getNativeStatus(false) : null;
    return {
      packs,
      backend: isNativeAvailable() ? 'native' : 'wasm',
      threads: isNativeAvailable()
        ? (st && st.threads) || 2
        : (workerThreads || getDefaultWasmThreads()),
      nativeAvailable: isNativeAvailable(),
      crossOriginIsolated: Boolean(global.crossOriginIsolated)
    };
  }

  async function isModelDownloaded(modelId) {
    if (modelId && !isLocalModel(modelId)) return false;
    const packs = await getDownloadedPacks();
    return packs.length > 0;
  }

  function buildCandidatesForPacks(packFiles) {
    const out = [];
    const seen = new Set();
    for (const file of packFiles) {
      const info = PACK_BY_FILE[file];
      if (!info) continue;
      for (const code of info.langs) {
        if (!seen.has(code)) {
          seen.add(code);
          out.push(code);
        }
      }
    }
    return out;
  }

  function resolveCodeInPack(pack, langTag) {
    if (!pack) return langTag;
    const mapped = CODES[langTag] || langTag;
    if (pack.langs.includes(mapped)) return mapped;
    const lower = mapped.toLowerCase();
    const exactCI = pack.langs.find((c) => c.toLowerCase() === lower);
    if (exactCI) return exactCI;
    const b = baseLang(mapped);
    const variants = pack.langs.filter((c) => baseLang(c) === b);
    if (variants.length === 1) return variants[0];
    if (variants.length > 1) {
      const pref = getPreferredVariant(b);
      if (pref && variants.includes(pref)) return pref;
      return variants[0];
    }
    return pack.langs[0] || mapped;
  }

  function resolveLangFromLid(probs, lidLangs, downloadedPacks, preferredVariants) {
    const packs = (Array.isArray(downloadedPacks) ? downloadedPacks : [])
      .map((f) => (typeof f === 'string' ? PACK_BY_FILE[f] : f))
      .filter(Boolean);
    if (!packs.length) return null;
    if (!Array.isArray(probs) && !(probs instanceof Float32Array)) return null;
    if (!Array.isArray(lidLangs) || !lidLangs.length) return null;

    let best = null;
    const len = Math.min(probs.length, lidLangs.length);
    for (let i = 0; i < len; i++) {
      const rawLang = String(lidLangs[i] || '').trim();
      if (!rawLang || rawLang === 'other' || rawLang === 'nospeech') continue;
      const prob = Number(probs[i]) || 0;
      const mapped = CODES[rawLang] || rawLang;
      const b = baseLang(mapped);

      let matchedPack = null;
      let matchedCode = null;
      for (const pack of packs) {
        if (pack.langs.includes(mapped)) {
          matchedPack = pack;
          matchedCode = mapped;
          break;
        }
        const variants = pack.langs.filter((c) => baseLang(c) === b);
        if (variants.length > 0) {
          matchedPack = pack;
          const pref = (preferredVariants && preferredVariants[b]) || getPreferredVariant(b);
          matchedCode = pref && variants.includes(pref) ? pref : variants[0];
          break;
        }
      }
      if (!matchedPack) continue;
      if (!best || prob > best.prob) {
        best = { pack: matchedPack.file, lang: matchedCode, prob };
      }
    }
    return best;
  }

  // ---- Download ----
  global.__onTinyAsrDownloadProgress = null;

  async function gunzipBuffer(buf) {
    const u8 = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
    if (u8.length < 2 || u8[0] !== 0x1f || u8[1] !== 0x8b) return buf;
    if (typeof DecompressionStream === 'function') {
      const ds = new DecompressionStream('gzip');
      const stream = new Blob([buf]).stream().pipeThrough(ds);
      return new Response(stream).arrayBuffer();
    }
    throw new Error('DecompressionStream(gzip) is not supported in this WebView');
  }

  async function fetchModelBuffer(fileName, expectedMb, onProgress, signal) {
    const urls = [
      `${PRIMARY_MODEL_BASE}${fileName}.gz`,
      `${PRIMARY_MODEL_BASE}${fileName}`,
      `${MIRROR_MODEL_BASE}${fileName}.gz`,
      `${MIRROR_MODEL_BASE}${fileName}`
    ];
    let lastErr = null;
    for (const url of urls) {
      try {
        const resp = await fetch(url, { signal });
        if (!resp.ok) {
          lastErr = new Error(`HTTP ${resp.status} for ${fileName}`);
          continue;
        }
        const total = Number(resp.headers.get('content-length')) || Math.round((expectedMb || 35) * 1e6);
        if (resp.body && typeof resp.body.getReader === 'function') {
          const reader = resp.body.getReader();
          const parts = [];
          let got = 0;
          for (;;) {
            if (signal && signal.aborted) throw new Error('Cancelled');
            const { done, value } = await reader.read();
            if (done) break;
            parts.push(value);
            got += value.byteLength;
            if (onProgress) onProgress(got, total);
          }
          const combined = new Uint8Array(got);
          let off = 0;
          for (const part of parts) {
            combined.set(part, off);
            off += part.byteLength;
          }
          return await gunzipBuffer(combined.buffer);
        }
        const raw = await resp.arrayBuffer();
        if (onProgress) onProgress(raw.byteLength, raw.byteLength);
        return await gunzipBuffer(raw);
      } catch (e) {
        if (signal && signal.aborted) throw e;
        lastErr = e;
      }
    }
    throw lastErr || new Error(`Failed to download ${fileName}`);
  }

  async function downloadPacks(packFiles, opts) {
    const options = opts || {};
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const signal = options.signal || null;
    const targets = Array.from(new Set(
      (Array.isArray(packFiles) && packFiles.length ? packFiles : getSelectedPacks())
        .filter((f) => Boolean(PACK_BY_FILE[f]))
    ));
    if (!targets.length) throw new Error('Select at least one language pack');

    const queue = [
      { file: VAD_FILE, mb: 1.8, optional: false },
      { file: LID_FILE, mb: 3.7, optional: false },
      { file: PARA_FILE, mb: 0.7, optional: true },
      ...targets.map((f) => ({ file: f, mb: PACK_BY_FILE[f].mb, optional: false }))
    ];

    if (isNativeAvailable()) {
      const bridge = getBridge();
      const existing = new Set((getNativeStatus(true).files || []).map((f) => f.name));
      const missing = queue.filter((item) => !existing.has(item.file));
      if (!missing.length) {
        if (onProgress) onProgress({ percent: 100, progress: 1, file: targets[0], status: 'ready' });
        return { ok: true, packs: targets, backend: 'native' };
      }

      const totalExpectedBytes = missing.reduce((s, it) => s + Math.round(it.mb * 1e6), 0) || 1;
      const fileBytes = new Map();
      const fileTotals = new Map();
      for (const it of missing) fileTotals.set(it.file, Math.round(it.mb * 1e6));

      await new Promise((resolve, reject) => {
        if (!bridge || typeof bridge.downloadTinyAsrFilesAsync !== 'function') {
          reject(new Error('Native download bridge unavailable'));
          return;
        }
        const progressHandler = (ev) => {
          if (!ev || !ev.file) return;
          fileBytes.set(ev.file, ev.loaded || 0);
          if (ev.total && ev.total > 0) fileTotals.set(ev.file, ev.total);
          let sumLoaded = 0;
          let sumTotal = 0;
          for (const it of missing) {
            sumLoaded += fileBytes.get(it.file) || 0;
            sumTotal += fileTotals.get(it.file) || Math.round(it.mb * 1e6);
          }
          const frac = Math.min(1, sumTotal > 0 ? sumLoaded / sumTotal : 0);
          if (onProgress) {
            onProgress({
              file: ev.file,
              loaded: sumLoaded,
              total: sumTotal || totalExpectedBytes,
              progress: frac,
              percent: Math.round(frac * 100)
            });
          }
        };
        const origHandler = global.__onTinyAsrDownloadProgress;
        global.__onTinyAsrDownloadProgress = progressHandler;
        callNativeAsync(
          'downloadTinyAsrFilesAsync',
          null,
          15 * 60 * 1000,
          JSON.stringify(missing.map((m) => m.file))
        ).then(
          (res) => {
            global.__onTinyAsrDownloadProgress = origHandler;
            resolve(res);
          },
          (err) => {
            global.__onTinyAsrDownloadProgress = origHandler;
            reject(err);
          }
        );
      });
      cachedNativeStatus = null;
      if (onProgress) onProgress({ percent: 100, progress: 1, file: targets[targets.length - 1], status: 'ready' });
      return { ok: true, packs: targets, backend: 'native' };
    }

    // WASM + IndexedDB backend
    const existingKeys = new Set(await idbListKeys());
    const missing = queue.filter((it) => !existingKeys.has(it.file));
    if (!missing.length) {
      if (onProgress) onProgress({ percent: 100, progress: 1, file: targets[0], status: 'ready' });
      return { ok: true, packs: targets, backend: 'wasm' };
    }

    const totalExpected = missing.reduce((s, it) => s + Math.round(it.mb * 1e6), 0) || 1;
    let completedBytes = 0;
    for (const item of missing) {
      if (signal && signal.aborted) throw new Error('Cancelled');
      const est = Math.round(item.mb * 1e6);
      try {
        const buf = await fetchModelBuffer(
          item.file,
          item.mb,
          (got, tot) => {
            const loadedAll = completedBytes + got;
            const denom = Math.max(totalExpected, completedBytes + (tot || est));
            const frac = Math.min(1, loadedAll / denom);
            if (onProgress) {
              onProgress({
                file: item.file,
                loaded: loadedAll,
                total: denom,
                progress: frac,
                percent: Math.round(frac * 100)
              });
            }
          },
          signal
        );
        await idbSet(item.file, buf);
        completedBytes += est;
      } catch (e) {
        if (item.optional) {
          console.warn('[TinyASR] Optional file skipped:', item.file, e);
          continue;
        }
        throw e;
      }
    }
    if (onProgress) onProgress({ percent: 100, progress: 1, file: targets[targets.length - 1], status: 'ready' });
    return { ok: true, packs: targets, backend: 'wasm' };
  }

  async function downloadModel(modelId, opts) {
    void modelId;
    const files = (opts && Array.isArray(opts.packs) && opts.packs.length)
      ? opts.packs
      : getSelectedPacks();
    return downloadPacks(files, opts);
  }

  async function deletePacks(packFiles) {
    const files = Array.isArray(packFiles) ? packFiles.filter(Boolean) : [];
    if (!files.length) return true;
    if (isNativeAvailable()) {
      const bridge = getBridge();
      if (bridge && typeof bridge.deleteTinyAsrFiles === 'function') {
        try { bridge.deleteTinyAsrFiles(JSON.stringify(files)); } catch (_) {}
      }
      cachedNativeStatus = null;
      return true;
    }
    if (worker) {
      for (const f of files) {
        workerRpc({ type: 'freeModel', file: f }).catch(() => {});
      }
    }
    await idbDelete(files);
    return true;
  }

  async function deleteAllPacks() {
    const all = [VAD_FILE, LID_FILE, PARA_FILE, ...PACKS.map((p) => p.file)];
    if (isNativeAvailable()) {
      const bridge = getBridge();
      if (bridge && typeof bridge.deleteTinyAsrFiles === 'function') {
        try { bridge.deleteTinyAsrFiles(JSON.stringify(all)); } catch (_) {}
      }
      cachedNativeStatus = null;
      return true;
    }
    await disposeAllPipelines();
    await idbDelete(all);
    return true;
  }

  async function deleteModel(modelId) {
    void modelId;
    return deleteAllPacks();
  }

  // ---- Audio decoding / normalization ----
  function decodeWavToFloat32(buffer) {
    const u8 = buffer instanceof Uint8Array
      ? buffer
      : new Uint8Array(buffer instanceof ArrayBuffer ? buffer : buffer.buffer, buffer.byteOffset || 0, buffer.byteLength);
    if (u8.byteLength < 44) return new Float32Array(0);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);

    const ascii = (off, len) => {
      let s = '';
      for (let i = 0; i < len; i++) s += String.fromCharCode(u8[off + i]);
      return s;
    };
    if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') {
      throw new Error('Invalid WAV header');
    }

    let audioFormat = 1;
    let channels = 1;
    let sampleRate = 16000;
    let bitsPerSample = 16;
    let dataOff = -1;
    let dataLen = 0;

    let pos = 12;
    while (pos + 8 <= u8.byteLength) {
      const id = ascii(pos, 4);
      const size = dv.getUint32(pos + 4, true);
      if (id === 'fmt ' && pos + 24 <= u8.byteLength) {
        audioFormat = dv.getUint16(pos + 8, true);
        channels = Math.max(1, dv.getUint16(pos + 10, true));
        sampleRate = Math.max(1, dv.getUint32(pos + 12, true));
        bitsPerSample = dv.getUint16(pos + 22, true);
      } else if (id === 'data') {
        dataOff = pos + 8;
        dataLen = Math.min(size, u8.byteLength - dataOff);
        break;
      }
      pos += 8 + size + (size & 1);
    }

    if (dataOff < 0 || dataLen <= 0) return new Float32Array(0);

    const bytesPerSample = Math.max(1, bitsPerSample >> 3);
    const frameBytes = bytesPerSample * channels;
    const frames = Math.floor(dataLen / frameBytes);
    if (frames <= 0) return new Float32Array(0);

    const mono = new Float32Array(frames);
    let off = dataOff;
    for (let i = 0; i < frames; i++) {
      let sum = 0;
      for (let c = 0; c < channels; c++) {
        let s = 0;
        if (audioFormat === 3 && bitsPerSample === 32) {
          s = dv.getFloat32(off, true);
          if (s > 1) s = 1;
          else if (s < -1) s = -1;
        } else if (bitsPerSample === 16) {
          s = dv.getInt16(off, true) / 32768;
        } else if (bitsPerSample === 24) {
          const b0 = u8[off];
          const b1 = u8[off + 1];
          const b2 = u8[off + 2];
          let v = (b2 << 16) | (b1 << 8) | b0;
          if (v & 0x800000) v |= 0xff000000;
          s = v / 8388608;
        } else if (bitsPerSample === 32) {
          s = dv.getInt32(off, true) / 2147483648;
        } else if (bitsPerSample === 8) {
          s = (u8[off] - 128) / 128;
        }
        sum += s;
        off += bytesPerSample;
      }
      mono[i] = sum / channels;
    }

    if (sampleRate === 16000 || frames < 2) return mono;

    const ratio = sampleRate / 16000;
    let src = mono;
    if (ratio >= 2) {
      src = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        const a = i > 0 ? mono[i - 1] : mono[0];
        const b = mono[i];
        const d = i + 1 < frames ? mono[i + 1] : mono[frames - 1];
        src[i] = (a + b + d) / 3;
      }
    }
    const outLen = Math.max(1, Math.floor(frames / ratio));
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const t = i * ratio;
      const k = Math.min(frames - 1, Math.floor(t));
      const k2 = Math.min(frames - 1, k + 1);
      const frac = t - k;
      out[i] = src[k] + (src[k2] - src[k]) * frac;
    }
    return out;
  }

  async function blobTo16kFloat32(blob) {
    const arr = await blob.arrayBuffer();
    const u8 = new Uint8Array(arr, 0, Math.min(12, arr.byteLength));
    if (u8.length >= 12 &&
        u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 &&
        u8[8] === 0x57 && u8[9] === 0x41 && u8[10] === 0x56 && u8[11] === 0x45) {
      return decodeWavToFloat32(arr);
    }
    const AC = global.AudioContext || global.webkitAudioContext;
    if (!AC) throw new Error('AudioContext not available for decoding');
    const ctx = new AC();
    try {
      const dec = await ctx.decodeAudioData(arr.slice(0));
      const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(dec.duration * 16000)), 16000);
      const src = off.createBufferSource();
      src.buffer = dec;
      src.connect(off.destination);
      src.start();
      const rendered = await off.startRendering();
      return rendered.getChannelData(0).slice();
    } finally {
      try { await ctx.close(); } catch (_) {}
    }
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    const chunk = 0x8000;
    let out = '';
    for (let i = 0; i < bytes.length; i += chunk) {
      out += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(out);
  }

  function normalizeTinyAsrWordsToResult(rawWords, offsetSec, lang) {
    const offset = Number(offsetSec) || 0;
    const list = Array.isArray(rawWords) ? rawWords : [];
    const words = [];
    const segments = [];
    let curSeg = null;
    let fullText = '';

    const pushSeg = () => {
      if (curSeg && curSeg.text.trim()) {
        curSeg.text = curSeg.text.trim();
        segments.push(curSeg);
      }
      curSeg = null;
    };

    for (let i = 0; i < list.length; i++) {
      const w = list[i];
      if (!w) continue;
      const token = String(w.text != null ? w.text : (w.word != null ? w.word : ''));
      if (!token) continue;
      if (token === '\n' || token === '\n\n') {
        pushSeg();
        if (fullText && !fullText.endsWith('\n')) fullText += '\n';
        continue;
      }
      const start = Math.max(0, (Number(w.start) || 0) + offset);
      const end = Math.max(start, (Number(w.end) || start) + offset);
      const join = Boolean(w.join);

      const wordObj = { word: token, start, end };
      if (join) wordObj.join = true;
      words.push(wordObj);

      if (fullText && !fullText.endsWith('\n') && !join) fullText += ' ';
      fullText += token;

      if (!curSeg) {
        curSeg = { start, end, text: token, words: [wordObj] };
      } else {
        if (!join) curSeg.text += ' ';
        curSeg.text += token;
        curSeg.end = Math.max(curSeg.end, end);
        curSeg.words.push(wordObj);
      }

      if (/[.!?。？！۔।]$/.test(token) && curSeg.words.length >= 3) {
        pushSeg();
      }
    }
    pushSeg();

    return {
      text: fullText.trim(),
      language: lang || '',
      words,
      segments
    };
  }

  // ---- WASM Worker manager ----
  let worker = null;
  let workerReadyPromise = null;
  let workerThreads = 1;
  let workerLidLangs = [];
  let workerRpcSeq = 1;
  const workerPending = new Map();
  let idleDisposeTimer = null;

  function getDefaultWasmThreads() {
    const coi = Boolean(global.crossOriginIsolated) && typeof SharedArrayBuffer === 'function';
    if (!coi) return 1;
    const hw = (global.navigator && global.navigator.hardwareConcurrency) || 4;
    return Math.min(4, Math.max(2, Math.floor(hw / 2)));
  }

  function scheduleIdleDispose() {
    if (idleDisposeTimer) clearTimeout(idleDisposeTimer);
    idleDisposeTimer = setTimeout(() => {
      idleDisposeTimer = null;
      disposeAllPipelines().catch(() => {});
    }, IDLE_DISPOSE_MS);
  }

  function workerRpc(msg, transferList, onProgress) {
    if (!worker) return Promise.reject(new Error('TinyASR worker not started'));
    const id = workerRpcSeq++;
    return new Promise((resolve, reject) => {
      workerPending.set(id, { resolve, reject, onProgress });
      try {
        worker.postMessage(Object.assign({}, msg, { id }), transferList || []);
      } catch (e) {
        workerPending.delete(id);
        reject(e);
      }
    });
  }

  async function fetchWasmBytes(file) {
    const r = await fetch(WASM_BASE + file);
    if (!r.ok) throw new Error(`Failed to fetch ${file}: HTTP ${r.status}`);
    return r.arrayBuffer();
  }

  async function pickWasmPair(threads) {
    const plainRelaxed = fetchWasmBytes('tinyasr-relaxed.wasm').catch(() => null);
    const plain = plainRelaxed.then((b) => (b && WebAssembly.validate(b) ? b : fetchWasmBytes('tinyasr.wasm')));

    let mt = Promise.resolve(null);
    if (threads > 1) {
      mt = fetchWasmBytes('tinyasr-mt-relaxed.wasm')
        .catch(() => null)
        .then((b) => (b && WebAssembly.validate(b) ? b : fetchWasmBytes('tinyasr-mt.wasm').catch(() => null)));
    }
    const [wasmBuf, mtBuf] = await Promise.all([plain, mt]);
    return { wasm: wasmBuf, mt: mtBuf };
  }

  async function ensureWasmWorker() {
    if (workerReadyPromise) return workerReadyPromise;
    workerReadyPromise = (async () => {
      const threads = getDefaultWasmThreads();
      const [wasmPair, vadBuf, paraBuf, lidBuf] = await Promise.all([
        pickWasmPair(threads),
        idbGet(VAD_FILE),
        idbGet(PARA_FILE),
        idbGet(LID_FILE)
      ]);
      if (!vadBuf) throw new Error('TinyASR VAD file is not downloaded yet');

      worker = new Worker('js/tinyasr-worker.js');
      worker.onmessage = (ev) => {
        const d = ev.data || {};
        const entry = workerPending.get(d.id);
        if (!entry) return;
        if (d.type === 'progress') {
          if (entry.onProgress) entry.onProgress(d.fraction || 0);
          return;
        }
        workerPending.delete(d.id);
        if (d.type === 'error') {
          entry.reject(new Error(d.error || 'TinyASR worker error'));
        } else {
          entry.resolve(d);
        }
      };
      worker.onerror = (err) => {
        const e = new Error((err && err.message) || 'TinyASR worker crashed');
        for (const entry of workerPending.values()) entry.reject(e);
        workerPending.clear();
      };

      const helperUrl = new URL('js/tinyasr-helper.js', global.location.href).href;
      const transfer = [wasmPair.wasm, vadBuf.slice(0)];
      const vadCopy = transfer[1];
      const payload = {
        type: 'init',
        wasm: wasmPair.wasm,
        vad: vadCopy,
        threads,
        helperUrl
      };
      if (wasmPair.mt) {
        payload.mt = wasmPair.mt;
        transfer.push(wasmPair.mt);
      }
      if (paraBuf) {
        const pCopy = paraBuf.slice(0);
        payload.para = pCopy;
        transfer.push(pCopy);
      }
      if (lidBuf) {
        const lCopy = lidBuf.slice(0);
        payload.lid = lCopy;
        transfer.push(lCopy);
      }
      const res = await workerRpc(payload, transfer);
      workerThreads = res.threads || 1;
      workerLidLangs = Array.isArray(res.lidLangs) ? res.lidLangs : [];
      return worker;
    })();

    workerReadyPromise.catch(() => {
      workerReadyPromise = null;
      if (worker) {
        try { worker.terminate(); } catch (_) {}
        worker = null;
      }
    });
    return workerReadyPromise;
  }

  async function ensureWasmModelLoaded(file) {
    await ensureWasmWorker();
    const check = await workerRpc({ type: 'hasModel', file });
    if (check && check.loaded) return;
    const buf = await idbGet(file);
    if (!buf) throw new Error(`TinyASR language pack not downloaded: ${file}`);
    const copy = buf.slice(0);
    await workerRpc({ type: 'ensureModel', file, buf: copy }, [copy]);
  }

  async function disposeAllPipelines() {
    if (idleDisposeTimer) {
      clearTimeout(idleDisposeTimer);
      idleDisposeTimer = null;
    }
    if (isNativeAvailable()) {
      const b = getBridge();
      if (b && typeof b.releaseTinyAsrModels === 'function') {
        try { b.releaseTinyAsrModels(); } catch (_) {}
      }
    }
    if (worker) {
      const w = worker;
      worker = null;
      workerReadyPromise = null;
      for (const entry of workerPending.values()) {
        entry.reject(new Error('TinyASR disposed'));
      }
      workerPending.clear();
      try { w.terminate(); } catch (_) {}
    }
  }

  function cancelActive() {
    if (isNativeAvailable()) {
      const b = getBridge();
      if (b && typeof b.cancelTinyAsr === 'function') {
        try { b.cancelTinyAsr(); } catch (_) {}
      }
    }
  }

  // ---- High-level transcription ----
  let activeNativeTranscribeProgress = null;
  global.__onTinyAsrTranscribeProgress = (_reqId, pct) => {
    if (activeNativeTranscribeProgress) {
      try {
        const p = Math.max(0, Math.min(100, Number(pct) || 0));
        activeNativeTranscribeProgress({ percent: p, progress: p / 100 });
      } catch (_) {}
    }
  };

  async function resolvePackListForRun(downloadedPacks, session) {
    const valid = downloadedPacks.filter((f) => Boolean(PACK_BY_FILE[f]));
    if (!valid.length) throw new Error('No TinyASR language packs downloaded');
    if (session && session.lockedPack && valid.includes(session.lockedPack)) {
      return [session.lockedPack, ...valid.filter((f) => f !== session.lockedPack)];
    }
    return valid;
  }

  async function transcribeChunk(modelId, chunkObj, opts) {
    void modelId;
    const options = opts || {};
    const offsetSec = Number(options.offsetSec) || 0;
    const glossary = String(options.glossary || '');
    const session = options.session || null;
    const reqLang = String((session && session.lockedLang) || options.language || getRecognitionLang() || 'auto').trim();

    if (!canTranscribeNativeChunk() || !chunkObj || !chunkObj.path) {
      const blob = await global.SubLyter.bridge.loadChunkBlob(getBridge(), chunkObj);
      if (!blob) throw new Error('Chunk audio unavailable');
      return transcribeBlob(MODEL_ID, blob, options);
    }

    const downloaded = await getDownloadedPacks();
    const ordered = await resolvePackListForRun(downloaded, session);
    const packEntries = ordered.map((f) => ({ file: f, langs: PACK_BY_FILE[f].langs }));
    const candidates = buildCandidatesForPacks(ordered).join(',');
    const chunkDurSec = Math.max(
      0,
      (Number(chunkObj && (chunkObj.endSec ?? chunkObj.chunkEnd)) || 0) -
      (Number(chunkObj && (chunkObj.startSec ?? chunkObj.pos)) || 0)
    );
    const timeoutMs = Math.max(120000, Math.min(25 * 60 * 1000, Math.round(chunkDurSec * 1500) + 120000));

    let raw = null;
    activeNativeTranscribeProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    try {
      raw = await callNativeAsync(
        'transcribeTinyAsrChunkAsync',
        null,
        timeoutMs,
        chunkObj.path,
        JSON.stringify(packEntries),
        reqLang,
        candidates,
        glossary
      );
    } finally {
      activeNativeTranscribeProgress = null;
    }
    const bridge = getBridge();
    if (!options.keepFile && bridge && typeof bridge.deleteChunkFile === 'function') {
      try { bridge.deleteChunkFile(chunkObj.path); } catch (_) {}
    }
    if (!raw) throw new Error('Cancelled');
    const parsed = JSON.parse(raw);
    if (session && parsed.lang && parsed.pack && !session.lockedLang && reqLang === 'auto') {
      session.lockedLang = parsed.lang;
      session.lockedPack = parsed.pack;
    }
    scheduleIdleDispose();
    const res = normalizeTinyAsrWordsToResult(parsed.words, offsetSec, parsed.lang);
    res.pack = parsed.pack;
    res.threads = parsed.threads || 0;
    res.backend = 'native';
    return res;
  }

  async function transcribeBlob(modelId, blob, opts) {
    void modelId;
    const options = opts || {};
    const signal = options.signal || null;
    if (signal && signal.aborted) throw new Error('Cancelled');

    if (isNativeAvailable()) {
      const bridge = getBridge();
      if (bridge && typeof bridge.transcribeTinyAsrWavBase64Async === 'function') {
        const ab = await blob.arrayBuffer();
        const u8 = new Uint8Array(ab, 0, Math.min(12, ab.byteLength));
        const isWav = u8.length >= 12 &&
          u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 &&
          u8[8] === 0x57 && u8[9] === 0x41 && u8[10] === 0x56 && u8[11] === 0x45;
        if (isWav) {
          const downloaded = await getDownloadedPacks();
          const session = options.session || null;
          const ordered = await resolvePackListForRun(downloaded, session);
          const reqLang = String((session && session.lockedLang) || options.language || getRecognitionLang() || 'auto').trim();
          const packEntries = ordered.map((f) => ({ file: f, langs: PACK_BY_FILE[f].langs }));
          const candidates = buildCandidatesForPacks(ordered).join(',');
          const b64 = arrayBufferToBase64(ab);
          const raw = await callNativeAsync(
            'transcribeTinyAsrWavBase64Async',
            null,
            120000,
            b64,
            JSON.stringify(packEntries),
            reqLang,
            candidates,
            String(options.glossary || '')
          );
          if (!raw) throw new Error('Cancelled');
          const parsed = JSON.parse(raw);
          if (session && parsed.lang && parsed.pack && !session.lockedLang && reqLang === 'auto') {
            session.lockedLang = parsed.lang;
            session.lockedPack = parsed.pack;
          }
          scheduleIdleDispose();
          const res = normalizeTinyAsrWordsToResult(parsed.words, options.offsetSec || 0, parsed.lang);
          res.pack = parsed.pack;
          res.threads = parsed.threads || 0;
          res.backend = 'native';
          return res;
        }
      }
    }

    const pcm = await blobTo16kFloat32(blob);
    return transcribeFloat32(MODEL_ID, pcm, options);
  }

  async function transcribeFloat32(modelId, pcmFloat32, opts) {
    void modelId;
    const options = opts || {};
    const offsetSec = Number(options.offsetSec) || 0;
    const glossary = String(options.glossary || '');
    const session = options.session || null;
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const signal = options.signal || null;

    if (signal && signal.aborted) throw new Error('Cancelled');
    const pcm = pcmFloat32 instanceof Float32Array ? pcmFloat32 : new Float32Array(pcmFloat32 || 0);
    if (!pcm.length) return { text: '', language: '', words: [], segments: [], backend: 'wasm' };

    const downloaded = await getDownloadedPacks();
    const ordered = await resolvePackListForRun(downloaded, session);
    const reqLang = String((session && session.lockedLang) || options.language || getRecognitionLang() || 'auto').trim();

    await ensureWasmWorker();

    let chosenPack = ordered[0];
    let chosenLang = resolveCodeInPack(PACK_BY_FILE[chosenPack], PACK_BY_FILE[chosenPack].langs[0]);

    if (reqLang === 'auto') {
      try {
        const lidPcm = pcm.slice(0, Math.min(pcm.length, 30 * 16000));
        const lidRes = await workerRpc({ type: 'detectLang', pcm: lidPcm }, [lidPcm.buffer]);
        const picked = resolveLangFromLid(lidRes.probs, lidRes.lidLangs || workerLidLangs, ordered);
        if (picked) {
          chosenPack = picked.pack;
          chosenLang = picked.lang;
          if (session && picked.prob >= 0.45) {
            session.lockedLang = chosenLang;
            session.lockedPack = chosenPack;
          }
        }
      } catch (_) {}
    } else {
      const targetPack = ordered.find((f) => {
        const p = PACK_BY_FILE[f];
        const b = baseLang(CODES[reqLang] || reqLang);
        return p.langs.includes(reqLang) || p.langs.some((c) => baseLang(c) === b);
      }) || ordered[0];
      chosenPack = targetPack;
      chosenLang = resolveCodeInPack(PACK_BY_FILE[targetPack], reqLang);
    }

    if (signal && signal.aborted) throw new Error('Cancelled');
    await ensureWasmModelLoaded(chosenPack);
    if (signal && signal.aborted) throw new Error('Cancelled');

    const WIN = 90 * 16000;
    let out = { words: [], lang: chosenLang, threads: workerThreads };
    if (pcm.length > WIN) {
      const mergedWords = [];
      const totalWindows = Math.ceil(pcm.length / WIN);
      for (let wIdx = 0; wIdx < totalWindows; wIdx++) {
        if (signal && signal.aborted) throw new Error('Cancelled');
        const startPos = wIdx * WIN;
        const endPos = Math.min(pcm.length, startPos + WIN);
        const slice = pcm.slice(startPos, endPos);
        const winStartSec = startPos / 16000;
        const winOut = await workerRpc(
          {
            type: 'transcribe',
            file: chosenPack,
            lang: chosenLang,
            pcm: slice,
            glossary,
            beam: 1
          },
          [slice.buffer],
          onProgress
            ? (frac) => {
                const overall = (wIdx + Math.max(0, Math.min(1, Number(frac) || 0))) / totalWindows;
                onProgress({ progress: overall, percent: Math.round(overall * 100) });
              }
            : null
        );
        if (Array.isArray(winOut.words)) {
          for (let j = 0; j < winOut.words.length; j++) {
            const w = winOut.words[j];
            if (!w) continue;
            mergedWords.push(Object.assign({}, w, {
              start: (Number(w.start) || 0) + winStartSec,
              end: (Number(w.end) || 0) + winStartSec
            }));
          }
        }
        out.threads = winOut.threads || out.threads;
        if (winOut.lang) out.lang = winOut.lang;
      }
      out.words = mergedWords;
    } else {
      const pcmCopy = pcm.slice();
      out = await workerRpc(
        {
          type: 'transcribe',
          file: chosenPack,
          lang: chosenLang,
          pcm: pcmCopy,
          glossary,
          beam: 1
        },
        [pcmCopy.buffer],
        onProgress ? (frac) => onProgress({ progress: frac, percent: Math.round(frac * 100) }) : null
      );
    }

    scheduleIdleDispose();
    const res = normalizeTinyAsrWordsToResult(out.words, offsetSec, out.lang || chosenLang);
    res.pack = chosenPack;
    res.threads = out.threads || workerThreads;
    res.backend = 'wasm';
    return res;
  }

  const api = {
    MODEL_ID,
    LEGACY_MODEL_IDS,
    PACKS,
    LANG_NAMES,
    CODES,
    VAD_FILE,
    LID_FILE,
    PARA_FILE,
    SUPPORT_FILES,
    PRIMARY_MODEL_BASE,
    MIRROR_MODEL_BASE,
    isLocalModel,
    isLocalWhisperModel: isLocalModel,
    normalizeModelId,
    getDefaultPackForUiLang,
    getPackInfo,
    getPackDisplayName,
    getLangDisplayName,
    getSelectedPacks,
    setSelectedPacks,
    getRecognitionLang,
    setRecognitionLang,
    getNativeStatus,
    isNativeAvailable,
    canTranscribeNativeChunk,
    cleanupLegacyWhisperCache,
    getDownloadedFiles,
    getDownloadedPacks,
    getDownloadedPacksInfo,
    isModelDownloaded,
    downloadPacks,
    downloadModel,
    deletePacks,
    deleteAllPacks,
    deleteModel,
    decodeWavToFloat32,
    normalizeTinyAsrWordsToResult,
    resolveLangFromLid,
    buildCandidatesForPacks,
    transcribeChunk,
    transcribeBlob,
    transcribeFloat32,
    cancelActive,
    disposeModel: disposeAllPipelines,
    disposeAllPipelines
  };

  global.SubLyter = global.SubLyter || {};
  global.SubLyter.tinyasr = api;
  global.SubLyter.localWhisper = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
