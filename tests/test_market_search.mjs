import test from 'node:test';
import assert from 'node:assert/strict';
import { createMarketSearchController } from '../web/js/market-search.js';

const a = { code: '601138', name: '工业富联' };
const b = { code: '600519', name: '贵州茅台' };
const c = { code: '000001', name: '平安银行' };
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

function setup(overrides = {}) {
  let timerId = 0;
  const timers = new Map(), requests = [], loads = [], renders = [], names = [];
  const controller = createMarketSearchController({
    search(query) { const request = { query, ...deferred() }; requests.push(request); return request.promise; },
    load(...args) { loads.push(args); },
    render(value) { renders.push(value); },
    onName(...args) { names.push(args); },
    setTimer(fn) { timers.set(++timerId, fn); return timerId; },
    clearTimer(id) { timers.delete(id); },
    ...overrides,
  });
  async function flushTimer() {
    const callbacks = [...timers.values()]; timers.clear();
    for (const fn of callbacks) fn();
    await settle();
  }
  return { controller, timers, requests, loads, renders, names, flushTimer };
}

test('fast code Enter loads immediately, cancels debounce, and later fills only its exact name', async () => {
  const h = setup(), { controller: p } = h;
  p.input(' 601138 ');
  const selection = p.submit();
  assert.deepEqual(h.loads[0].slice(0, 2), ['601138', '601138']);
  assert.equal(h.requests.length, 0, 'the quote/data load must precede name lookup');
  assert.equal(h.timers.size, 0);
  assert.equal(p.getState().open, false);
  assert.equal(p.getState().query, '');
  await selection; await settle();
  assert.deepEqual(h.requests.map(r => r.query), ['601138']);
  h.requests[0].resolve([{ code: '601139', name: a.name }, a]);
  await settle(); await h.flushTimer();
  assert.equal(h.loads.length, 1, 'name repair must not reload chart/data');
  assert.deepEqual(h.names[0].slice(0, 2), [a.code, a.name]);
  assert.equal(h.names[0][2].selectionId, h.loads[0][2].selectionId);
  assert.equal(p.getState().open, false, 'late search must not reopen results');
});

test('code Enter while search is running reuses its lookup and never reopens the list', async () => {
  const h = setup(), p = h.controller;
  p.input(a.code); await h.flushTimer();
  await p.submit();
  assert.equal(h.loads.length, 1);
  h.requests[0].resolve([a]); await settle();
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.names[0].slice(0, 2), [a.code, a.name]);
  assert.equal(p.getState().open, false);
});

test('fast name Enter flushes debounce and loads once; repeated Enter reuses pending request', async () => {
  const h = setup(), p = h.controller;
  p.input(a.name);
  const first = p.submit(), second = p.submit();
  await settle();
  assert.equal(h.timers.size, 0);
  assert.equal(h.requests.length, 1);
  assert.equal(h.loads.length, 0);
  h.requests[0].resolve([a]);
  await Promise.all([first, second]); await h.flushTimer();
  assert.deepEqual(h.loads.map(row => row.slice(0, 2)), [[a.code, a.name]]);
  assert.equal(p.getState().open, false);
});

for (const cancel of ['escape', 'clear', 'outside']) {
  test(`${cancel} cancels the timer and prevents an in-flight search reopening the list`, async () => {
    const h = setup(), p = h.controller;
    const dismiss = () => cancel === 'escape' ? p.keydown('Escape')
      : cancel === 'clear' ? p.input('') : p.cancel('outside');
    p.input(a.name); dismiss(); await h.flushTimer();
    assert.equal(h.requests.length, 0);
    p.input(a.name); await h.flushTimer(); dismiss();
    h.requests[0].resolve([a]); await settle();
    assert.equal(p.getState().open, false);
    assert.deepEqual(p.getState().hits, []);
    assert.equal(p.getState().activeIndex, -1);
    assert.equal(h.loads.length, 0);
    if (cancel === 'clear') assert.equal(p.getState().query, '');
  });

  test(`${cancel} cancels the auto-selection implied by name Enter`, async () => {
    const h = setup(), p = h.controller;
    p.input(a.name); const submitting = p.submit(); await settle();
    if (cancel === 'escape') p.keydown('Escape');
    else if (cancel === 'clear') p.input('');
    else p.cancel('outside');
    h.requests[0].resolve([a]); await submitting;
    assert.equal(h.loads.length, 0);
    assert.equal(p.getState().open, false);
  });
}

test('a new input invalidates old responses before the new debounce starts', async () => {
  const h = setup(), p = h.controller;
  p.input('工业'); await h.flushTimer();
  p.input('茅台');
  h.requests[0].resolve([a]); await settle();
  assert.equal(p.getState().query, '茅台');
  assert.deepEqual(p.getState().hits, []);
  assert.equal(p.getState().status, 'debouncing');
  await h.flushTimer(); h.requests[1].resolve([b]); await settle();
  assert.deepEqual(p.getState().hits, [b]);
});

test('ABA queries use distinct revisions, not just string equality', async () => {
  const h = setup(), p = h.controller;
  for (const name of ['A', 'B', 'A']) { p.input(name); await h.flushTimer(); }
  h.requests[2].resolve([c]); await settle();
  h.requests[0].resolve([a]); h.requests[1].reject(new Error('obsolete')); await settle();
  assert.deepEqual(p.getState().hits, [c]);
  assert.equal(p.getState().status, 'results');
});

test('name Enter cannot overwrite a later click/external selection or a new query', async () => {
  const h = setup(), p = h.controller;
  p.input(a.name); const first = p.submit(); await settle();
  p.choose(b); h.requests[0].resolve([a]); await first;
  assert.deepEqual(h.loads.map(row => row[0]), [b.code]);
  p.input(a.name); const second = p.submit(); await settle();
  p.input(c.name); h.requests[1].resolve([a]); await second;
  assert.deepEqual(h.loads.map(row => row[0]), [b.code]);
  assert.equal(p.getState().query, c.name);
});

test('an exact code wins over a same-name/fuzzy first result, including after result limiting', async () => {
  const h = setup({ maxResults: 1 }), p = h.controller;
  p.input(a.code); await h.flushTimer();
  h.requests[0].resolve([{ code: '601139', name: a.name }, a]); await settle();
  assert.deepEqual(p.getState().hits, [a]);
  await p.submit();
  assert.deepEqual(h.loads[0].slice(0, 2), [a.code, a.name]);
});

test('numeric Enter does not substitute a fuzzy result when the exact code is absent', async () => {
  const h = setup(), p = h.controller;
  p.input(a.code); await h.flushTimer();
  h.requests[0].resolve([b]); await settle(); await p.submit();
  assert.deepEqual(h.loads[0].slice(0, 2), [a.code, a.code]);
  h.requests[1].resolve([b]); await settle();
  assert.equal(h.names.length, 0, 'a different returned code cannot supply the name');
});

test('multiple exact names require choosing by code; keyboard selection resolves ambiguity', async () => {
  const h = setup(), p = h.controller;
  const other = { code: '601139', name: a.name };
  p.input(a.name); const submitting = p.submit(); await settle();
  h.requests[0].resolve([other, a]); await submitting;
  assert.equal(h.loads.length, 0);
  assert.equal(p.getState().activeIndex, -1);
  assert.match(p.getState().message, /同名/);
  await p.submit(); assert.equal(h.loads.length, 0);
  p.keydown('ArrowUp'); assert.equal(p.getState().activeIndex, 1);
  p.keydown('Enter'); await settle();
  assert.deepEqual(h.loads[0].slice(0, 2), [a.code, a.name]);
});

test('a bounded result list cannot hide same-name ambiguity and cause an automatic selection', async () => {
  const h = setup({ maxResults: 1 }), p = h.controller;
  p.input(a.name); const submitting = p.submit(); await settle();
  h.requests[0].resolve([a, { code: '601139', name: a.name }]); await submitting;
  assert.equal(p.getState().hits.length, 1);
  assert.equal(p.getState().activeIndex, -1);
  assert.match(p.getState().message, /同名/);
  assert.equal(h.loads.length, 0);
});

test('lowercase board code reuses a running lookup while loading the canonical code immediately', async () => {
  const h = setup(), p = h.controller;
  p.input('bk0815'); await h.flushTimer(); await p.submit();
  assert.deepEqual(h.loads[0].slice(0, 2), ['BK0815', 'BK0815']);
  h.requests[0].resolve([{ code: 'BK0815', name: '合成板块' }]); await settle();
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.names[0].slice(0, 2), ['BK0815', '合成板块']);
});

test('keyboard arrows wrap and an explicit alternate hit overrides default code priority', async () => {
  const h = setup(), p = h.controller;
  p.input(a.code); await h.flushTimer();
  h.requests[0].resolve([b, a, c]); await settle();
  assert.equal(p.getState().activeIndex, 0);
  let prevented = 0;
  assert.equal(p.keydown({ key: 'ArrowUp', preventDefault() { prevented++; } }), true);
  assert.equal(p.getState().activeIndex, 2);
  p.keydown('ArrowDown'); assert.equal(p.getState().activeIndex, 0);
  p.keydown('ArrowDown'); assert.equal(p.getState().activeIndex, 1);
  assert.equal(p.keydown('Tab'), false);
  assert.equal(p.keydown({ key: 'Enter', isComposing: true }), false);
  assert.equal(h.loads.length, 0);
  assert.equal(prevented, 1);
  p.keydown('Enter'); await settle();
  assert.equal(h.loads[0][0], b.code);
  assert.equal(p.getState().activeIndex, -1);
  assert.equal(p.keydown('ArrowDown'), false);
});

test('current errors are visible and distinct from empty results; retry works', async () => {
  const h = setup(), p = h.controller;
  p.input('工业'); await h.flushTimer();
  h.requests[0].reject(new Error('internal detail must not reach HTML')); await settle();
  assert.equal(p.getState().status, 'error');
  assert.match(p.getState().message, /暂不可用/);
  assert.doesNotMatch(p.getState().message, /internal/);
  const retry = p.submit(); await settle();
  h.requests[1].resolve([]); await retry;
  assert.equal(p.getState().status, 'empty');
  assert.match(p.getState().message, /未找到/);
  assert.equal(h.loads.length, 0);
});

test('malformed responses and synchronous errors produce a visible search failure', async () => {
  for (const search of [() => ({ hits: [a] }), () => { throw new Error('failed'); }]) {
    const h = setup({ search }), p = h.controller;
    p.input(a.name); await p.submit();
    assert.equal(p.getState().status, 'error');
    assert.equal(h.loads.length, 0);
  }
});

test('name enrichment is optional and failure keeps a code fallback without reopening search', async () => {
  const h = setup(), p = h.controller;
  p.input(a.code); await p.submit(); await settle();
  h.requests[0].reject(new Error('no name service')); await settle();
  assert.equal(h.names.length, 0);
  assert.equal(p.getState().selection.name, a.code);
  assert.equal(p.getState().open, false);
  const bare = setup({ onName: undefined });
  bare.controller.input('bk0815'); await bare.controller.submit(); await settle();
  assert.deepEqual(bare.loads[0].slice(0, 2), ['BK0815', 'BK0815']);
  assert.equal(bare.requests.length, 0);
});

test('late name enrichment cannot touch a newer selection, even A to B to A', async () => {
  const h = setup(), p = h.controller;
  p.input(a.code); await p.submit(); await settle();
  p.choose(b); p.choose({ code: a.code }); await settle();
  h.requests[0].resolve([{ ...a, name: '旧名' }]); await settle();
  assert.equal(h.names.length, 0);
  h.requests[1].resolve([a]); await settle();
  assert.equal(h.names.length, 1);
  assert.equal(h.names[0][1], a.name);
  assert.equal(h.names[0][2].selectionId, h.loads[2][2].selectionId);
});

test('cancelling or typing suppresses a pending name repair', async () => {
  for (const stop of [p => p.cancel('outside'), p => p.input(b.name)]) {
    const h = setup(), p = h.controller;
    p.input(a.code); await p.submit(); await settle(); stop(p);
    h.requests[0].resolve([a]); await settle();
    assert.equal(h.names.length, 0);
  }
});

test('state snapshots and service rows cannot mutate the controller', async () => {
  const h = setup(), p = h.controller;
  const rows = [{ ...a }, { ...a }, { code: 'bad', name: 'invalid' }, { ...b }];
  p.input('公司'); await h.flushTimer(); h.requests[0].resolve(rows); await settle();
  assert.deepEqual(p.getState().hits, [a, b]);
  rows[0].name = 'changed';
  const snapshot = p.getState(); snapshot.hits[0].name = 'also changed';
  assert.equal(p.getState().hits[0].name, a.name);
  assert.equal(p.choose(-1), null);
  assert.equal(p.choose({ code: 'not-a-code' }), null);
  assert.equal(h.loads.length, 0);
});

test('destroy clears timers and makes in-flight completion and future events inert', async () => {
  const h = setup(), p = h.controller;
  p.input(a.name); const submitting = p.submit(); await settle();
  p.destroy(); const renderCount = h.renders.length;
  h.requests[0].resolve([a]); await submitting;
  p.input(b.name); p.choose(b); await p.submit(); p.cancel(); p.destroy();
  assert.equal(p.keydown('Enter'), false);
  assert.equal(h.renders.length, renderCount);
  assert.equal(h.loads.length, 0);
  assert.equal(h.timers.size, 0);
});

test('load callback failures are bounded and an old load failure cannot overwrite new intent', async () => {
  const waiting = deferred();
  const h = setup({ load: () => waiting.promise }), p = h.controller;
  p.choose(a); p.input(b.name);
  waiting.reject(new Error('old load')); await settle();
  assert.equal(p.getState().status, 'debouncing');
  const broken = setup({ load() { throw new Error('load failed'); } });
  broken.controller.choose(a);
  assert.equal(broken.controller.getState().status, 'error');
  assert.match(broken.controller.getState().message, /加载失败/);
});
