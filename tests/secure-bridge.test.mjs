import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_PATH = path.resolve(__dirname, '../app/src/main/assets/js/bridge.js');
const STORAGE_PATH = path.resolve(__dirname, '../app/src/main/assets/js/storage.js');

function createMockSecureBridge(handler) {
  const listeners = new Set();
  const sent = [];
  return {
    sent,
    addEventListener(type, fn) {
      if (type === 'message') listeners.add(fn);
    },
    postMessage(raw) {
      const msg = JSON.parse(raw);
      sent.push(msg);
      const reply = (payload) => {
        const evt = { data: JSON.stringify(payload) };
        for (const fn of listeners) fn(evt);
      };
      handler(msg, reply);
    }
  };
}

function loadFreshModules(mockWindow) {
  const prevWin = globalThis.window;
  const prevSub = globalThis.SubLyter;
  globalThis.window = mockWindow;
  globalThis.SubLyter = mockWindow.SubLyter || (mockWindow.SubLyter = {});
  delete require.cache[BRIDGE_PATH];
  delete require.cache[STORAGE_PATH];
  const bridge = require(BRIDGE_PATH);
  const storage = require(STORAGE_PATH);
  return {
    bridge,
    storage,
    restore() {
      delete require.cache[BRIDGE_PATH];
      delete require.cache[STORAGE_PATH];
      if (prevWin === undefined) delete globalThis.window;
      else globalThis.window = prevWin;
      if (prevSub === undefined) delete globalThis.SubLyter;
      else globalThis.SubLyter = prevSub;
    }
  };
}

test('bridge.callSecureBridge correlates replies, handles errors, and times out', async () => {
  const sb = createMockSecureBridge((msg, reply) => {
    if (msg.action === 'vault.get') {
      setTimeout(() => reply({ id: msg.id, ok: true, value: 'secret-123' }), 5);
    } else if (msg.action === 'vault.fail') {
      reply({ id: msg.id, ok: false, error: 'disallowed_alias' });
    }
    // 'vault.hang' intentionally does not reply
  });
  const ctx = loadFreshModules({ SubLyterSecureBridge: sb });
  try {
    assert.equal(ctx.bridge.hasSecureBridge(), true);
    const okRes = await ctx.bridge.callSecureBridge('vault.get', { alias: 'gemini_api_key' }, 500);
    assert.equal(okRes.value, 'secret-123');

    await assert.rejects(
      () => ctx.bridge.callSecureBridge('vault.fail', {}, 500),
      /disallowed_alias/
    );

    await assert.rejects(
      () => ctx.bridge.callSecureBridge('vault.hang', {}, 30),
      /SecureBridge timeout \(vault\.hang\)/
    );
  } finally {
    ctx.restore();
  }
});

test('bridge.readClipboardSecure reads via SubLyterSecureBridge', async () => {
  const sb = createMockSecureBridge((msg, reply) => {
    if (msg.action === 'clipboard.read') {
      reply({ id: msg.id, ok: true, value: 'https://youtu.be/dQw4w9WgXcQ' });
    }
  });
  const ctx = loadFreshModules({ SubLyterSecureBridge: sb });
  try {
    const clip = await ctx.bridge.readClipboardSecure();
    assert.equal(clip, 'https://youtu.be/dQw4w9WgXcQ');
    assert.equal(sb.sent.length, 1);
    assert.equal(sb.sent[0].action, 'clipboard.read');
  } finally {
    ctx.restore();
  }
});

test('storage.hydrateSecureKeys loads Groq legacy slots, Gemini, and Deepgram', async () => {
  const sb = createMockSecureBridge((msg, reply) => {
    if (msg.action === 'vault.getAll') {
      reply({
        id: msg.id,
        ok: true,
        data: {
          groq_api_keys: '',
          groq_api_key: 'gsk_one',
          groq_api_key_2: 'gsk_two',
          gemini_api_key: 'AIza_test',
          deepgram_api_key: 'dg_test'
        }
      });
    }
  });
  const ctx = loadFreshModules({ SubLyterSecureBridge: sb });
  try {
    const hydrated = await ctx.storage.hydrateSecureKeys();
    assert.equal(hydrated.groqKeys, 'gsk_one\ngsk_two');
    assert.equal(hydrated.geminiKey, 'AIza_test');
    assert.equal(hydrated.deepgramKey, 'dg_test');
    assert.equal(ctx.storage.getGroqApiKeysFromKeystore(), 'gsk_one\ngsk_two');
    assert.equal(ctx.storage.getGeminiKeyFromKeystore(), 'AIza_test');
    assert.equal(ctx.storage.getDeepgramApiKeyFromKeystore(), 'dg_test');
  } finally {
    ctx.restore();
  }
});

test('storage preserves user edits made before hydration resolves and clears keys cleanly', async () => {
  let releaseHydration;
  const sb = createMockSecureBridge((msg, reply) => {
    if (msg.action === 'vault.getAll') {
      releaseHydration = () => reply({
        id: msg.id,
        ok: true,
        data: {
          groq_api_keys: 'gsk_old',
          gemini_api_key: 'AIza_old',
          deepgram_api_key: 'dg_old'
        }
      });
    } else if (msg.action === 'vault.saveBatch' || msg.action === 'vault.save') {
      reply({ id: msg.id, ok: true });
    }
  });
  const ctx = loadFreshModules({ SubLyterSecureBridge: sb });
  try {
    const p = ctx.storage.hydrateSecureKeys();
    // User edits Groq and clears Gemini before vault.getAll resolves
    ctx.storage.saveGroqApiKeys('gsk_new_1, gsk_new_2');
    ctx.storage.saveGeminiKeyToKeystore('');

    releaseHydration();
    const res = await p;

    assert.equal(res.groqKeys, 'gsk_new_1\ngsk_new_2');
    assert.equal(res.geminiKey, '');
    assert.equal(res.deepgramKey, 'dg_old');
    assert.equal(ctx.storage.getGroqApiKeysFromKeystore(), 'gsk_new_1\ngsk_new_2');
    assert.equal(ctx.storage.getGeminiKeyFromKeystore(), '');

    const batchMsg = sb.sent.find((m) => m.action === 'vault.saveBatch');
    assert.deepEqual(batchMsg.entries, {
      groq_api_keys: 'gsk_new_1\ngsk_new_2',
      groq_api_key: 'gsk_new_1',
      groq_api_key_2: 'gsk_new_2'
    });
    const clearMsg = sb.sent.find((m) => m.action === 'vault.save' && m.alias === 'gemini_api_key');
    assert.equal(clearMsg.value, '');
  } finally {
    ctx.restore();
  }
});
