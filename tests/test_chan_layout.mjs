import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setChanPending } from '../web/js/chan-layout.js';

test('pending preserves result geometry and details state, while hiding stale text from users and accessibility', () => {
  const attributes = {};
  const body = { style: {}, innerHTML: '<details open>old result</details>', inert: false,
    setAttribute: (key, value) => { attributes[key] = value; } };
  const pending = { hidden: true };
  const container = { querySelector: id => id === '#mk-chan-body' ? body : pending };
  setChanPending(container, true);
  setChanPending(container, true); // coalesced replay requests retain the same layout
  assert.equal(body.innerHTML, '<details open>old result</details>');
  assert.equal(body.style.visibility, 'hidden');
  assert.equal(body.inert, true);
  assert.equal(attributes['aria-hidden'], 'true');
  assert.equal(attributes['aria-busy'], 'true');
  assert.equal(pending.hidden, false);
  body.innerHTML = 'new result or explicit error';
  setChanPending(container, false);
  assert.equal(body.style.visibility, '');
  assert.equal(body.inert, false);
  assert.equal(attributes['aria-hidden'], 'false');
  assert.equal(pending.hidden, true);
});

test('replay controls precede variable-height results; completion and error both clear pending', () => {
  const source = readFileSync(new URL('../web/js/pages/market.js', import.meta.url), 'utf8');
  assert.ok(source.indexOf('class="chan-replay"') < source.indexOf('id="mk-chan-body"'));
  for (const [start, end] of [
    ['async function reloadKline(', 'function setChanControls('],
    ['function renderChanFrame(', 'function showLocalFrameFailure('],
    ['function showLocalFrameFailure(', 'function setChanInsightMessage('],
    ['function displayChanFrame(', 'function redrawCurrentKline('],
  ]) {
    const from = source.indexOf(start), to = source.indexOf(end, from);
    assert.ok(from >= 0 && to > from, `locate ${start}`);
    assert.ok(source.slice(from, to).includes('setChanPending(container, false)'), `${start} clears pending`);
  }
  assert.ok(!source.includes(".textContent = '正在计算所选引擎"));
});

test('retry from the result moves keyboard focus before hiding its ancestor; replay focus is untouched', () => {
  const retry = {}, slider = {};
  let focused = 0;
  const body = { style: {}, ownerDocument: { activeElement: retry },
    contains: element => element === retry, setAttribute() {} };
  const pending = {};
  const engine = { focus() { assert.notEqual(body.inert, true); focused++; } };
  const elements = { '#mk-chan-body': body, '#mk-chan-pending': pending, '#mk-chan-engine': engine };
  const container = { querySelector: id => elements[id] };
  setChanPending(container, true);
  assert.equal(focused, 1);
  setChanPending(container, false);
  body.ownerDocument.activeElement = slider;
  setChanPending(container, true);
  assert.equal(focused, 1);
});
