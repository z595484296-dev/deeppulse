import test from 'node:test';
import assert from 'node:assert/strict';
import { klineChangeDescription, klineChart } from '../web/js/charts.js';

const bar = (date, close, more = {}) => ({date, open: close, close, high: close + 1,
  low: close - 1, volume: 100, ...more});
const sample = () => [bar('2026-09-11', 15.24, {pct: null}), bar('2026-09-14', 14.73, {pct: null})];

test('missing percentage derives only from the previous displayed close and names its basis', () => {
  const rows = sample();
  const before = structuredClone(rows);
  const value = klineChangeDescription(rows, 1);
  assert.match(value.label, /图中口径计算/);
  assert.equal(value.referenceDate, '2026-09-11');
  assert.ok(Math.abs(value.value - (-3.346456692913386)) < 1e-10);
  assert.deepEqual(rows, before);
});

test('first missing bar is unknown, while an actual provider zero stays zero', () => {
  assert.equal(klineChangeDescription(sample(), 0).value, null);
  const rows = sample(); rows[1].pct = 0;
  assert.deepEqual(klineChangeDescription(rows, 1), {label: '涨跌幅', value: 0, referenceDate: null});
});

test('TDX computed percentage is labelled even if its reference precedes the returned slice', () => {
  const result = klineChangeDescription([bar('2026-09-14', 11, {pct: 10,
    pct_basis: 'previous_adjusted_close', pct_reference_date: '2026-09-11'})], 0);
  assert.equal(result.value, 10);
  assert.match(result.label, /图中口径计算/);
  assert.equal(result.referenceDate, '2026-09-11');
});

test('invalid values cannot masquerade as a source zero or usable reference', () => {
  for (const pct of [undefined, null, '', false, NaN, Infinity, -Infinity]) {
    assert.equal(klineChangeDescription([bar('2026-09-14', 11, {pct})], 0).value, null);
  }
  for (const close of [undefined, null, '', false, 0, -1, NaN, Infinity]) {
    assert.equal(klineChangeDescription([bar('2026-09-11', close), sample()[1]], 1).value, null);
  }
  for (const date of ['', 'bad', '2026-09-14', '2026-09-15']) {
    assert.equal(klineChangeDescription([bar(date, 15.24), sample()[1]], 1).value, null);
  }
});

test('gap changes are explicitly against the observed reference, not claimed daily changes', () => {
  const result = klineChangeDescription([bar('2026-08-21', 10), bar('2026-09-14', 11)], 1);
  assert.match(result.label, /较前收/);
  assert.equal(result.referenceDate, '2026-08-21');
  assert.ok(Math.abs(result.value - 10) < 1e-10);
});

test('replay prefix does not use a later quote or a future bar for the percentage', () => {
  const rows = sample();
  const frozen = klineChangeDescription(rows.slice(0, 1), 0);
  rows[1].close = 99;
  rows.push(bar('2026-09-15', 999));
  assert.deepEqual(klineChangeDescription(rows.slice(0, 1), 0), frozen);
});

test('actual chart formatter distinguishes missing, calculated and supplied values', () => {
  let option;
  const chart = {setOption(value) { option = value; }, getDom() { return element; }};
  const element = {};
  globalThis.echarts = {getInstanceByDom: () => chart};
  try {
    const rows = sample(); rows[0].volume = null;
    klineChart(element, rows);
    const format = option.tooltip.formatter;
    assert.match(format([{dataIndex: 0}]), /涨跌幅 --（源未提供）/);
    assert.match(format([{dataIndex: 0}]), /量 --/);
    assert.doesNotMatch(format([{dataIndex: 0}]), /0\.00%/);
    assert.match(format([{dataIndex: 1}]), /图中口径计算） -3\.35%/);
    assert.match(format([{dataIndex: 1}]), /对比 2026-09-11/);
    rows[1].pct = 0;
    assert.match(format([{dataIndex: 1}]), /涨跌幅 0\.00%/);
    assert.equal(format([]), '');
    assert.equal(format([{dataIndex: 999}]), '');
  } finally { delete globalThis.echarts; }
});
