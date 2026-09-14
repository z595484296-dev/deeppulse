import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChanExplainSnapshot } from '../web/js/chan-explain-context.js';
import { buildChanFrame } from '../web/js/chan-view.js';
import { analyzeCenterStudy } from '../web/js/chan-centers.js';
import { centerFrame } from './fixtures/chan-explain-centers.mjs';

const rows = Array.from({ length: 130 }, (_, i) => {
  const close = 20 + Math.sin(i / 4) * 5;
  return { date: new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10),
    open: close, high: close + .4, low: close - .4, close, volume: 99999,
    account: 'PRIVATE_ACCOUNT', search: 'UNTRUSTED_SEARCH' };
});
const context = { code: '601138', name: '工业富联', period: '日K', adjustment: '前复权',
  quote: { price: 999 }, account: 'PRIVATE_ACCOUNT', search: 'UNTRUSTED_SEARCH' };
const trade = (source, count, mode = 'all') => buildChanExplainSnapshot(
  buildChanFrame(source, count, context), mode, { intent: 'trade_scenarios' });

test('trade snapshot keeps only computed closed-prefix OHLC and no live/private fields', () => {
  const snapshot = trade(rows, 80);
  assert.equal(snapshot.context.intent, 'trade_scenarios');
  assert.equal(snapshot.context.replay, true);
  assert.equal(snapshot.bars.length, 79);
  assert.equal(snapshot.context.evaluatedDate, rows[78].date);
  assert.equal(snapshot.context.excludedLastDate, rows[79].date);
  assert.deepEqual(Object.keys(snapshot.bars[0]).sort(), ['close', 'date', 'high', 'low', 'open']);
  assert.ok(snapshot.bars.every(bar => bar.date < snapshot.context.excludedLastDate));
  const serialized = JSON.stringify(snapshot);
  for (const forbidden of ['PRIVATE_ACCOUNT', 'UNTRUSTED_SEARCH', '"volume"', '"quote"']) {
    assert.ok(!serialized.includes(forbidden), forbidden);
  }
});

test('future and excluded-tail mutations cannot contaminate the historical trade snapshot', () => {
  const changed = structuredClone(rows);
  for (let i = 79; i < changed.length; i++) {
    Object.assign(changed[i], { open: 800, high: 900, low: 700, close: 850,
      volume: 9999999, futureNote: 'FUTURE_ONLY' });
  }
  const expected = trade(rows, 80);
  const actual = trade(changed, 80);
  assert.deepEqual(actual, expected);
  assert.ok(Object.isFrozen(actual) && Object.isFrozen(actual.bars));
  assert.ok(!JSON.stringify(actual).includes('FUTURE_ONLY'));
});

test('selected old center retains full-prefix index mapping even when older than 90 bars', () => {
  const old = centerFrame();
  const extended = old.rows.concat(Array.from({ length: 121 - old.rows.length }, (_, i) => {
    const index = old.rows.length + i;
    return { date: new Date(Date.UTC(2025, 0, index + 1)).toISOString().slice(0, 10),
      open: 35, high: 35, low: 35, close: 35 };
  }));
  const result = { ...old.result,
    ...analyzeCenterStudy(old.result.segments, extended.slice(0, -1), { engine: 'local' }),
    excludedLastDate: extended.at(-1).date };
  const source = { rows: extended, result,
    context: { ...old.context, selectedCenterId: result.centers[0].id,
      evaluatedDate: extended.at(-2).date, lastDate: extended.at(-1).date } };
  const snapshot = buildChanExplainSnapshot(source, 'centers', { intent: 'trade_scenarios' });
  const selected = snapshot.centerStudy.centers[0];
  assert.equal(snapshot.bars.length, 120);
  assert.ok(selected.fromIndex < snapshot.bars.length - 90);
  assert.equal(snapshot.bars[selected.fromIndex].date, extended[selected.fromIndex].date);
  assert.equal(snapshot.context.selectedCenterId, selected.id);
  assert.equal(snapshot.centerStudy.centers.length, 1);
  assert.equal(selected.seed.length, 3);
  assert.ok(selected.events.length <= 6);
  assert.ok(!Object.hasOwn(selected, 'members'));
  assert.deepEqual(Object.keys(snapshot.centerStudy.decomposition).sort(),
    ['alternativeCount', 'candidateCount', 'readyForRecursion', 'relatedAlternativeCount', 'rule', 'sharedEvidenceCount']);
  assert.ok(!JSON.stringify(snapshot).includes(result.centers.at(-1).id));
});

test('ordinary snapshots stay intent-free even beside explicit trade snapshots', () => {
  const source = buildChanFrame(rows, 80, context);
  const regular = buildChanExplainSnapshot(source, 'recent');
  const scenario = buildChanExplainSnapshot(source, 'recent', { intent: 'trade_scenarios' });
  assert.equal(Object.hasOwn(regular.context, 'intent'), false);
  assert.equal(scenario.context.intent, 'trade_scenarios');
  const normalized = structuredClone(scenario);
  delete normalized.context.intent;
  assert.deepEqual(normalized, regular);
});
