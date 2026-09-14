import test from 'node:test';
import assert from 'node:assert/strict';
import { setChanPending } from '../web/js/chan-layout.js';
import { createChanFrameQueue } from '../web/js/chan-external.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function fixture() {
  const attributes = {};
  const body = { style: {}, innerHTML: 'previous reading', inert: false,
    setAttribute(key, value) { attributes[key] = value; } };
  const indicator = { hidden: true };
  const container = { querySelector(id) {
    assert.ok(['#mk-chan-body', '#mk-chan-pending'].includes(id));
    return id === '#mk-chan-body' ? body : indicator;
  } };
  const queue = createChanFrameQueue();
  const publish = content => { body.innerHTML = content; setChanPending(container, false); };
  const request = job => {
    queue.invalidate();
    setChanPending(container, true);
    queue.request(() => job.promise, publish, error => publish(`explicit error: ${error.message}`));
  };
  return { body, attributes, indicator, container, queue, publish, request };
}
function assertHidden(f) {
  assert.equal(f.body.style.visibility, 'hidden');
  assert.equal(f.body.inert, true);
  assert.equal(f.attributes['aria-hidden'], 'true');
  assert.equal(f.attributes['aria-busy'], 'true');
  assert.equal(f.indicator.hidden, false);
}
function assertVisible(f, content) {
  assert.equal(f.body.innerHTML, content);
  assert.equal(f.body.style.visibility, '');
  assert.equal(f.body.inert, false);
  assert.equal(f.attributes['aria-hidden'], 'false');
  assert.equal(f.attributes['aria-busy'], 'false');
  assert.equal(f.indicator.hidden, true);
}

// Exercise the real queue and layout helper together. These tests intentionally
// do not claim browser layout, focus or market-page event wiring coverage.
test('an obsolete failure cannot uncover stale text while the next replay frame is pending', async () => {
  const f = fixture(), first = deferred(), latest = deferred();
  f.request(first);
  f.request(latest);
  first.reject(new Error('obsolete timeout'));
  await tick();
  assertHidden(f);
  assert.equal(f.body.innerHTML, 'previous reading');
  latest.resolve('latest reading');
  await tick();
  assertVisible(f, 'latest reading');
});

test('retry hides the error until the replacement frame succeeds without exposing an earlier result', async () => {
  const f = fixture(), failed = deferred(), retry = deferred();
  f.request(failed);
  failed.reject(new Error('engine unavailable'));
  await tick();
  assertVisible(f, 'explicit error: engine unavailable');
  f.request(retry);
  assertHidden(f);
  assert.equal(f.body.innerHTML, 'explicit error: engine unavailable');
  retry.resolve('recovered reading');
  await tick();
  assertVisible(f, 'recovered reading');
});

test('switching away from a pending engine leaves the replacement visible when the old engine finishes', async () => {
  const f = fixture(), oldEngine = deferred();
  f.request(oldEngine);
  assertHidden(f);
  f.queue.invalidate();
  f.publish('local engine reading');
  oldEngine.resolve('obsolete external reading');
  await tick();
  assertVisible(f, 'local engine reading');
});
