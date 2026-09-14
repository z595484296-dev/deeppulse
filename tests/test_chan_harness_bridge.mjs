import test from 'node:test';
import assert from 'node:assert/strict';
import { createChanHarnessBridge } from '../web/js/chan-harness-bridge.js';

function setup() {
  const sent = [], listeners = new Set(), timers = new Map();
  let seq = 0;
  const host = { addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn) };
  const parent = { postMessage: (data, origin) => sent.push({ data, origin }) };
  const bridge = createChanHarnessBridge({ host, parent, origin: 'http://127.0.0.1:3080',
    makeId: () => 'status-request-' + (++seq), setTimer: fn => { timers.set(++seq, fn); return seq; }, clearTimer: id => timers.delete(id) });
  const emit = (data, options = {}) => { for (const fn of listeners) fn({ source: parent, origin: 'http://127.0.0.1:3080', data, ...options }); };
  return { bridge, sent, timers, listeners, emit };
}
const payload = { requestId: 'synthetic-chan-request-001', snapshotId: 'a'.repeat(64), prompt: '固定快照' };

test('old host without the native-skill transport is not ready', async () => {
  const h = setup(), pending = h.bridge.status();
  h.emit({ type: 'dp-chan-status-result', version: 1, requestId: h.sent[0].data.requestId,
    ready: true, revision: 'chan-harness-v1' });
  assert.equal((await pending).ready, false);
  assert.equal(h.sent.length, 1);
  h.bridge.dispose();
});

test('status uses only the owned parent and does not send a model request', async () => {
  const h = setup(), promise = h.bridge.status();
  const message = h.sent[0];
  assert.deepEqual(Object.keys(message.data), ['type', 'version', 'requestId']);
  assert.equal(message.origin, 'http://127.0.0.1:3080');
  h.emit({ type: 'dp-chan-status-result', version: 1, requestId: message.data.requestId, ready: true, revision: 'chan-harness-v2' });
  assert.equal((await promise).ready, true);
  assert.equal(h.timers.size, 0);
  h.bridge.dispose(); assert.equal(h.listeners.size, 0);
});

test('foreign sources and wrong identity or version cannot resolve a request', async () => {
  const h = setup(), promise = h.bridge.generate(payload);
  const response = { type: 'dp-chan-generate-result', version: 1, ...payload, ok: true, reply: '{}', sessionId: 'owned-session', model: 'test' };
  h.emit(response, { source: {} });
  h.emit(response, { origin: 'https://foreign.test' });
  h.emit({ ...response, version: 2 });
  h.emit({ ...response, snapshotId: 'b'.repeat(64) });
  assert.equal(h.timers.size, 1);
  assert.equal(h.bridge.open('owned-session'), false);
  h.emit(response);
  assert.equal((await promise).sessionId, 'owned-session');
  assert.equal(h.bridge.open('owned-session'), true);
  assert.equal(h.sent.at(-1).data.type, 'dp-chan-open');
  h.bridge.dispose();
});

test('duplicate, malformed and oversized requests never create another invocation', async () => {
  const h = setup(), waiting = h.bridge.generate(payload);
  assert.equal((await h.bridge.generate(payload)).ok, false);
  assert.equal((await h.bridge.generate({ ...payload, requestId: 'another-request-0001', prompt: '汉'.repeat(22000) })).ok, false);
  assert.equal((await h.bridge.generate({ ...payload, snapshotId: 'bad' })).ok, false);
  assert.equal(h.sent.length, 1);
  h.bridge.dispose(); assert.equal((await waiting).ok, false);
});

test('timeout never resends and failures retain created sessions for inspection', async () => {
  const h = setup(), waiting = h.bridge.generate(payload);
  h.timers.values().next().value();
  assert.match((await waiting).error, /仍在运行/);
  assert.equal(h.sent.length, 1);
  const other = { ...payload, requestId: 'another-chan-request-0001' }, retry = h.bridge.generate(other);
  h.emit({ type: 'dp-chan-generate-result', version: 1, ...other, ok: false, error: '模型失败', sessionId: 'created-but-failed' });
  assert.equal((await retry).sessionId, 'created-but-failed');
  assert.equal(h.bridge.open('created-but-failed'), true);
  h.bridge.dispose();
});

test('standalone page never falls back to a direct provider', async () => {
  const host = { addEventListener() {}, removeEventListener() {}, postMessage() { throw Error('must not send'); } };
  const bridge = createChanHarnessBridge({ host, parent: host, origin: 'http://127.0.0.1:8971' });
  assert.equal((await bridge.status()).ready, false);
  assert.match((await bridge.generate(payload)).error, /不会改用/);
  bridge.dispose();
});

test('progress preserves the owned session when a later timeout has no final reply', async () => {
  const h = setup(), waiting = h.bridge.generate(payload);
  h.emit({ type: 'dp-chan-progress', version: 1, ...payload, sessionId: 'owned-progress' });
  h.emit({ type: 'dp-chan-progress', version: 1, ...payload, sessionId: 'foreign-progress' }, { origin: 'https://foreign.test' });
  h.timers.values().next().value();
  assert.equal((await waiting).sessionId, 'owned-progress');
  assert.equal(h.bridge.open('foreign-progress'), false);
  assert.equal(h.bridge.open('owned-progress'), true);
  assert.equal(h.sent.filter(item => item.data.type === 'dp-chan-generate').length, 1);
  h.bridge.dispose();
});

test('disposal settles and retains created session but cannot issue or open new work', async () => {
  const h = setup(), waiting = h.bridge.generate(payload);
  h.emit({ type: 'dp-chan-progress', version: 1, ...payload, sessionId: 'owned-progress' });
  h.bridge.dispose();
  assert.equal((await waiting).sessionId, 'owned-progress');
  assert.equal((await h.bridge.status()).ready, false);
  assert.equal((await h.bridge.generate({ ...payload, requestId: 'unused-request-0001' })).ok, false);
  assert.equal(h.bridge.open('owned-progress'), false);
  assert.equal(h.sent.length, 1);
  assert.equal(h.listeners.size, 0);
});

test('final error without a session id does not lose the matching progress session', async () => {
  const h = setup(), waiting = h.bridge.generate(payload);
  h.emit({ type: 'dp-chan-progress', version: 1, ...payload, sessionId: 'owned-progress' });
  h.emit({ type: 'dp-chan-generate-result', version: 1, ...payload, ok: false, error: 'host failed' });
  assert.equal((await waiting).sessionId, 'owned-progress');
  h.bridge.dispose();
});
