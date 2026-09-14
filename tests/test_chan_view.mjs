import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildChanFrame, chanReading, selectChanLayers } from '../web/js/chan-view.js';
import { analyzeChan } from '../web/js/chan-analysis.js';
import { analyzeCenterStudy } from '../web/js/chan-centers.js';
import { centerFrameChanges, chanChangesHtml } from '../web/js/chan-panel.js';
const rows = Array.from({ length: 100 }, (_, i) => {
  const price = 20 + Math.sin(i / 4) * 5;
  return { date: new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10), open: price, close: price, low: price - .4, high: price + .4, volume: 100 };
});

test('every historical frame is prefix-only recomputation, including chart data and dates', () => {
  const original = JSON.stringify(rows);
  for (let i = 1; i <= rows.length; i++) {
    const frame = buildChanFrame(rows, i, { name: 'example' });
    const { centers, centerStudy, decomposition, ...originalResult } = frame.result;
    assert.deepEqual(originalResult, analyzeChan(rows.slice(0, i)));
    assert.deepEqual({ centers, centerStudy, decomposition }, analyzeCenterStudy(originalResult.segments, rows.slice(0, i - 1)));
    assert.equal(frame.rows.length, i);
    assert.equal(frame.context.lastDate, rows[i - 1].date);
    assert.equal(frame.context.evaluatedDate, rows[i - 2]?.date || null);
    assert.equal(frame.context.replay, i < rows.length);
    for (const shape of [...frame.result.fractals, ...frame.result.strokes, ...frame.result.zones]) assert.ok(shape.confirmIndex < i - 1);
  }
  assert.equal(JSON.stringify(rows), original);
});

test('changing unseen future bars cannot change an earlier frame', () => {
  const changed = rows.map((row, i) => i < 40 ? row : { ...row, high: 99999, low: -1, date: 'broken future' });
  assert.deepEqual(buildChanFrame(changed, 40), buildChanFrame(rows, 40));
  assert.equal(buildChanFrame(changed, 100).result.status, 'invalid');
});

test('replay bounds, missing data and short samples remain safe', () => {
  assert.equal(buildChanFrame(rows, -1).rows.length, 0);
  assert.equal(buildChanFrame(rows, 900).rows.length, 100);
  assert.equal(buildChanFrame(rows, undefined).rows.length, 100);
  assert.equal(buildChanFrame(rows, null).rows.length, 100);
  assert.equal(buildChanFrame(null, 4).result.status, 'invalid');
  assert.equal(buildChanFrame(rows, 1).result.status, 'insufficient');
});

test('simple view reduces only display layers without changing calculated structures', () => {
  const result = analyzeChan(rows);
  const before = JSON.stringify(result);
  const simple = selectChanLayers(result);
  assert.ok(simple.strokes.length <= 3 && simple.zones.length <= 1 && simple.fractals.length <= 4);
  assert.deepEqual(selectChanLayers(result, 'all').strokes, result.strokes);
  assert.equal(JSON.stringify(result), before);
});

test('plain-language relation uses evaluated close, not the excluded last quote', () => {
  const result = { status: 'ready', strokes: [{ direction: 'up' }], zones: [{ low: 10, high: 20 }] };
  for (const [price, relation] of [[10, 'inside'], [20, 'inside'], [15, 'inside'], [21, 'above'], [9, 'below']]) assert.equal(chanReading(result, { evaluatedClose: price }).relation, relation);
  assert.equal(chanReading(result, { evaluatedClose: NaN }).relation, null);
  assert.equal(chanReading({ ...result, status: 'invalid' }, { evaluatedClose: 999 }).relation, null);
});

test('historical UI isolates live emotion and AI contexts and provides keyboard replay', () => {
  const market = readFileSync(new URL('../web/js/pages/market.js', import.meta.url), 'utf8');
  assert.ok(market.includes("bands: context.replay ? [] : chanSource.bands"));
  assert.ok(market.includes('buildChanExplainSnapshot(chanSnapshot'));
  assert.ok(market.includes("new CustomEvent('whale-chan-open'"));
  assert.ok(!market.includes("new CustomEvent('whale-command'"));
  assert.ok(market.includes("slider.setAttribute('aria-valuetext'"));
  assert.ok(market.includes('mk-chan-latest'));
});

test('center-only changes recompute all five counts after filtering every other structure kind', () => {
  const actions = ['added', 'removed', 'extended', 'revised', 'evidence'];
  const others = ['fractals', 'strokes', 'segments', 'bigSegments', 'superiorSegments', 'zones'];
  const centerEvents = actions.flatMap((action, index) => Array.from({ length: index + 1 }, () => ({ kind: 'centers', action })));
  const changes = { status: 'ready', fromDate: '2026-09-01', toDate: '2026-09-02',
    counts: Object.fromEntries(actions.map(action => [action, 999])),
    events: [...others.flatMap(kind => actions.map(action => ({ kind, action }))), ...centerEvents] };
  const before = structuredClone(changes);
  const result = centerFrameChanges(changes);
  assert.deepEqual(result.events, centerEvents);
  assert.deepEqual(result.counts, { added: 1, removed: 2, extended: 3, revised: 4, evidence: 5 });
  assert.equal(result.status, changes.status);
  assert.equal(result.fromDate, changes.fromDate);
  assert.equal(result.toDate, changes.toDate);
  assert.deepEqual(changes, before);
  const onlyOther = centerFrameChanges({ ...changes, events: changes.events.filter(event => event.kind !== 'centers') });
  assert.deepEqual(onlyOther.events, []);
  assert.deepEqual(onlyOther.counts, Object.fromEntries(actions.map(action => [action, 0])));
  assert.equal(centerFrameChanges(null), null);
});

test('center evidence-change description exposes old and new peripheral range without calling the core revised', () => {
  const changes = { status: 'ready', fromDate: '2026-09-01', toDate: '2026-09-02',
    counts: { added: 0, removed: 0, extended: 0, revised: 0, evidence: 1 },
    events: [{ kind: 'centers', label: '线段区域', action: 'evidence',
      before: { low: 15, high: 20, outerLow: 10, outerHigh: 25, state: 'extending', evidenceAt: '2026-09-01' },
      after: { low: 15, high: 20, outerLow: 9, outerHigh: 26, state: 'extending', evidenceAt: '2026-09-01' } }] };
  const html = chanChangesHtml(centerFrameChanges(changes));
  assert.match(html, /依据更新 1/);
  assert.match(html, /外围/);
  assert.match(html, /10\.00.*25\.00/);
  assert.match(html, /9\.00.*26\.00/);
  assert.doesNotMatch(html, /<b>重画/);
});
