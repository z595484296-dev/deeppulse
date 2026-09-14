import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createChanExplainSession, chanExplainHtml } from '../web/js/chan-explain-view.js';
import { buildChanFrame } from '../web/js/chan-view.js';
import { buildChanExplainSnapshot } from '../web/js/chan-explain-context.js';
import { centerFrame } from './fixtures/chan-explain-centers.mjs';

const ready = { connected: true, ready: true, transport: 'harness' };
const rows = Array.from({ length: 120 }, (_, i) => {
  const close = 20 + Math.sin(i / 4) * 5;
  return { date: new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10), open: close,
    close, low: close - .4, high: close + .4 };
});
const frame = () => buildChanFrame(rows, 115, { code: '601138', name: '工业富联', period: '日K', adjustment: '前复权' });
const tradeSnapshot = (source = frame(), mode = 'recent') => buildChanExplainSnapshot(source, mode, { intent: 'trade_scenarios' });
const normalSnapshot = () => buildChanExplainSnapshot(frame(), 'recent');
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

function setup(send) {
  const calls = { read: 0, send: [] };
  let id = 0;
  const session = createChanExplainSession({ makeId: () => `trade-${++id}`,
    readProvider: async () => { calls.read++; return ready; },
    send: async payload => { calls.send.push(payload); return send?.(payload) || {
      requestId: payload.requestId, context: payload.snapshot.context, model: 'Harness model',
      answer: { summary: '固定样本研究', observations: [], nextChecks: [], limits: [], scenarios: [] },
    }; }, render: () => {} });
  return { session, calls };
}

test('market exposes both preview buttons through the same frozen-snapshot event and disables them together', () => {
  const source = readFileSync(new URL('../web/js/pages/market.js', import.meta.url), 'utf8');
  assert.match(source, /id="mk-chan-ask"[^>]*disabled/);
  assert.match(source, /id="mk-chan-trade"[^>]*disabled>推演买卖点/);
  assert.match(source, /buildChanExplainSnapshot\(chanSnapshot, mode, \{ intent \}\)/);
  assert.match(source, /buildChanExplainSnapshot\(chanSnapshot, mode\)/);
  assert.match(source, /CustomEvent\('whale-chan-open', \{ detail: \{ snapshot \} \}\)/);
  for (const line of source.split('\n').filter(value => value.includes("#mk-chan-ask').disabled"))) {
    const offset = source.indexOf(line);
    assert.match(source.slice(offset, offset + 160), /#mk-chan-trade'\)\.disabled/);
  }
  assert.match(source, /result\.status !== 'ready' \|\| mode === 'off' \|\| centerUnavailable/);
});

test('trade preview requires explicit confirmation and describes the larger bounded payload', async () => {
  const h = setup();
  const snapshot = tradeSnapshot();
  assert.equal(snapshot.context.intent, 'trade_scenarios');
  await h.session.open(snapshot);
  const state = h.session.getState();
  const html = chanExplainHtml(state);
  assert.equal(state.stage, 'preview');
  assert.equal(state.question, '请基于这份缠论结构明确给出候选买入区、卖出区、触发和失效条件，区分结构证据与模型推演。');
  assert.equal(h.calls.read, 1);
  assert.equal(h.calls.send.length, 0);
  for (const text of ['鲸小财 · 买卖点推演', '最后 90 根', '各类最多最近 8 项', '模型参考建议', '不是缠论算法确认', '不会下单', '确认发送这份快照']) {
    assert.ok(html.includes(text), text);
  }
  assert.ok(!html.includes('候选买卖点 · 模型推演'));
  await h.session.submit('');
  assert.equal(h.calls.send.length, 1);
  assert.equal(h.calls.send[0].confirmed, true);
  assert.deepEqual(h.calls.send[0].snapshot, snapshot);
  assert.equal(h.calls.send[0].question, state.question);
});

test('normal explanation keeps its original intent-free snapshot and 8/3 scope', async () => {
  const h = setup();
  const snapshot = normalSnapshot();
  assert.equal(Object.hasOwn(snapshot.context, 'intent'), false);
  await h.session.open(snapshot);
  const state = h.session.getState();
  const html = chanExplainHtml(state);
  assert.equal(state.question, '请用通俗语言解释这份结构摘要，以及接下来应核对什么。');
  assert.match(html, /鲸小财 · 解释这张图/);
  assert.match(html, /最后 8 根/);
  assert.match(html, /各类最多最近 3 项/);
  assert.ok(!html.includes('候选买卖点 · 模型推演'));
});

test('trade answer renders separate buy and sell scenarios with escaped evidence and no execution action', async () => {
  const unsafe = '<img src=x onerror=alert(1)>';
  const h = setup(payload => ({ requestId: payload.requestId, context: payload.snapshot.context,
    model: 'Harness model', answer: { summary: '仅为模型推演', observations: ['结构观察'], nextChecks: ['核对量能'], limits: ['可能重画'],
      scenarios: [
        { side: 'buy', title: unsafe, priceZone: '暂不能定价：尚无足够重叠', trigger: unsafe, invalidation: unsafe, basis: unsafe, confidence: 'low' },
        { side: 'sell', title: '候选离开', priceZone: '20—22', trigger: '跌破区域', invalidation: '重新站回', basis: '固定样本线段', confidence: 'medium' },
      ] } }));
  await h.session.open(tradeSnapshot());
  await h.session.submit('推演');
  const html = chanExplainHtml(h.session.getState());
  for (const text of ['候选买入', '候选卖出', '暂不能定价：尚无足够重叠', '区域：', '触发：', '失效：', '结构依据与推演：', '模型主观把握：低', '模型主观把握：中', '图中观察', '建议核验项', '仍需注意']) {
    assert.ok(html.includes(text), text);
  }
  assert.ok(!html.includes('<img') && html.includes('&lt;img'));
  assert.ok(!html.includes('下单按钮') && !html.includes('data-chan-trade-execute'));
  assert.match(html, /不执行交易/);
});

test('center trade scope shows selected 1+3+6 envelope and decomposition counts, not full decomposition', async () => {
  const source = centerFrame();
  source.context.selectedCenterId = source.result.centers[0].id;
  const snapshot = tradeSnapshot(source, 'centers');
  const h = setup(); await h.session.open(snapshot);
  const html = chanExplainHtml(h.session.getState());
  assert.equal(snapshot.context.intent, 'trade_scenarios');
  assert.equal(typeof snapshot.centerStudy.decomposition, 'object');
  for (const text of ['最后', 'OHLC', '仅发送所选这 1 个区域', '3 个形成种子', '最近最多 6 个生命周期事件', '分解审计',
    '候选窗口', '替代窗口', '共享证据', '相关替代窗口', '严格递归就绪', '仅发送计数，不发送完整分解']) assert.ok(html.includes(text), text);
  assert.ok(!html.includes(source.result.centers.at(-1).id));
  assert.equal(h.calls.send.length, 0);
});

test('empty center and stale in-flight trade result do not invent a zone or overwrite a newer snapshot', async () => {
  const empty = setup(); await empty.session.open(tradeSnapshot(centerFrame([10, 20, 15]), 'centers'));
  assert.match(chanExplainHtml(empty.session.getState()), /暂无可选区域/);
  assert.ok(!chanExplainHtml(empty.session.getState()).includes('候选买卖点 · 模型推演'));
  const gate = deferred();
  const h = setup(() => gate.promise);
  const first = tradeSnapshot();
  await h.session.open(first);
  const pending = h.session.submit('只推演旧快照');
  const second = tradeSnapshot(buildChanFrame(rows, 110, { code: '600519', name: '另一标的', period: '日K', adjustment: '前复权' }));
  await h.session.open(second);
  gate.resolve({ requestId: h.calls.send[0].requestId, context: first.context, model: 'Harness model', answer: {
    summary: 'OLD_TRADE_ANSWER', scenarios: [], observations: [], nextChecks: [], limits: [] } });
  await pending;
  assert.equal(h.session.getState().answer, null);
  assert.ok(!chanExplainHtml(h.session.getState()).includes('OLD_TRADE_ANSWER'));
  assert.equal(h.calls.send.length, 1);
});
