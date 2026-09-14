import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { chanTiming } from '../web/js/chan-timing.js';
import { buildChanFrame } from '../web/js/chan-view.js';
import { buildChanExplainSnapshot } from '../web/js/chan-explain-context.js';
import { buildChanInsight, chanSourceWarning } from '../web/js/chan-insight.js';
import { chanExplainHtml } from '../web/js/chan-explain-view.js';

const context = { code: '601138', name: '工业富联', period: '日K', adjustment: '前复权' };
const rows = Array.from({ length: 60 }, (_, i) => {
  const close = 20 + Math.sin(i / 4) * 5;
  return { date: new Date(Date.UTC(2026, 5, 24 + i)).toISOString().slice(0, 10),
    open: close, high: close + 1, low: close - 1, close };
});
// A deterministic reproduction of the observed TDX tail: Aug 21 -> Sep 14.
rows.at(-1).date = '2026-09-14';

test('loaded tail does not masquerade as the calculation cutoff', () => {
  const frame = buildChanFrame(rows, rows.length, context);
  assert.equal(frame.context.replay, false);
  assert.equal(frame.context.evaluatedDate, '2026-08-21');
  const timing = chanTiming(frame.context);
  assert.match(timing.label, /结构截至 2026-08-21/);
  assert.doesNotMatch(timing.label, /09-14|最新|当前/);
  assert.match(timing.detail, /末根 2026-09-14 未参与计算/);
  assert.match(timing.gapWarning, /24 个自然日/);
  assert.match(timing.gapWarning, /不能据此认定缺失交易日或停牌/);
  for (const mode of ['recent', 'all', 'segments', 'centers', 'author-points']) {
    const insight = buildChanInsight(frame.result, frame.context, mode);
    assert.match(insight.briefMeta, /计算截至 2026-08-21/);
    assert.match(insight.briefBoundary, /24 个自然日/);
  }
});

test('weekends, ten-day gaps, weekly/monthly spacing and invalid dates are not flagged as missing sessions', () => {
  const base = { ...context, evaluatedDate: '2026-09-04', lastDate: '2026-09-07' };
  assert.equal(chanTiming(base).gapWarning, '');
  assert.equal(chanTiming({ ...base, lastDate: '2026-09-14' }).gapWarning, '');
  for (const period of ['周K', '月K']) assert.equal(chanTiming({ ...base, lastDate: '2026-10-14', period }).gapWarning, '');
  for (const evaluatedDate of [null, '2026-02-30', '<script>', '2026-10-01', '2026-09-07']) {
    assert.equal(chanTiming({ ...base, evaluatedDate }).gapWarning, '');
  }
});

test('replay timing and explanation remain invariant to later gap dates and current quote changes', () => {
  const changed = structuredClone(rows);
  changed.at(-1).date = '2099-09-14';
  changed.at(-1).close = 999999;
  const a = buildChanFrame(rows, 40, context);
  const b = buildChanFrame(changed, 40, { ...context, quote: { close: 99999 } });
  assert.deepEqual(chanTiming(a.context), chanTiming(b.context));
  assert.equal(chanTiming(a.context).gapWarning, '');
  assert.doesNotMatch(JSON.stringify(chanTiming(a.context)), /2026-09-14|2099|99999/);
  assert.deepEqual(buildChanExplainSnapshot(a), buildChanExplainSnapshot(b));
});

test('failed public replacement stays an explicit historical-only warning, without forwarding future metadata', () => {
  const payload = { source: 'tdx_local', history_quality: {
    continuity: 'unverified', selection_reason: 'tdx_suspect_gap_no_valid_replacement',
    local_calendar_gaps: [{ from: '2099-01-01', to: '2099-02-01' }], note: '<script>unsafe source</script>' } };
  const warning = chanSourceWarning(payload);
  assert.match(warning, /公开备用源尚未提供合格/);
  assert.match(warning, /不代表连续完整历史或最新判断/);
  assert.doesNotMatch(warning, /2099|script/);
});

test('public-source quality warning stays visible without leaking whole-source future gaps', () => {
  for (const source of ['em', 'tq']) {
    const quality = { continuity: 'unverified', calendar_gaps: [{ from: '2099-01-01', to: '2099-02-01' }] };
    const warning = chanSourceWarning({ source, history_quality: quality });
    assert.match(warning, /公开行情历史尚未与完整交易日历核验/);
    assert.doesNotMatch(warning, /2099/);
    const replaced = chanSourceWarning({ source, history_quality: { ...quality,
      selection_reason: 'tdx_suspect_gap_public_replacement' } });
    assert.match(replaced, /整份替换且未与本地历史拼接/);
    assert.doesNotMatch(replaced, /2099/);
  }
});

test('both AI intentions expose excluded-tail dates before scope and anchor returned summaries to the frozen cutoff', () => {
  const frame = buildChanFrame(rows, rows.length, context);
  for (const intent of [undefined, 'trade_scenarios']) {
    const snapshot = buildChanExplainSnapshot(frame, 'recent', { intent });
    const state = { snapshot, stage: 'answered', provider: { ready: true },
      answer: { model: 'test-only', answer: { summary: 'MODEL_SUMMARY', observations: [], nextChecks: [], limits: [] } } };
    const html = chanExplainHtml(state);
    assert.ok(html.indexOf('末根 2026-09-14 未参与计算') < html.indexOf('<details class="chan-explain-scope"'));
    assert.ok(html.indexOf('以下判断仅基于截至 2026-08-21 的固定样本') < html.indexOf('MODEL_SUMMARY'));
    assert.match(html, /不随顶部行情更新/);
    assert.match(html, /24 个自然日/);
    assert.equal(snapshot.context.evaluatedDate, '2026-08-21');
    assert.ok(!JSON.stringify(snapshot.bars).includes('2026-09-14'));
  }
});

test('actual market display commits calculated date, not the excluded tail, to the toolbar', () => {
  const source = readFileSync(new URL('../web/js/pages/market.js', import.meta.url), 'utf8');
  const display = source.slice(source.indexOf('function displayChanFrame('), source.indexOf('async function renderTags('));
  const nodes = new Map();
  const container = { querySelector(id) {
    if (!nodes.has(id)) nodes.set(id, { value: '', setAttribute() {}, textContent: '', disabled: false });
    return nodes.get(id);
  } };
  nodes.set('#mk-chan-mode', { value: 'recent' });
  const frame = buildChanFrame(rows, rows.length, context);
  const sandbox = vm.createContext({ container, frame, chanTiming, chanSource: { rows, bands: [] },
    chanSnapshot: null, activeKlineChart: null, marketState: {},
    renderChanContent() {}, setChanPending() {}, chanOverlaySeries() { return []; },
    onChanCenterClick() {}, onChanMarkerClick() {}, klineChart() { return { off() {}, on() {}, dispatchAction() {} }; } });
  vm.runInContext(`${display}\ndisplayChanFrame(container, frame);`, sandbox);
  const label = nodes.get('#mk-chan-chart-state').textContent;
  assert.match(label, /结构截至 2026-08-21/);
  assert.match(label, /末根 2026-09-14 未参与/);
  assert.match(label, /尾部跨度待核/);
  assert.doesNotMatch(label, /最近观察 · 2026-09-14/);
  assert.match(source, /id="mk-chan-latest"[^>]*>回到已加载末端/);
});
