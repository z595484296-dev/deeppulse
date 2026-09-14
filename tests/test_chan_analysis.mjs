import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeChan } from '../web/js/chan-analysis.js';
const bars = prices => prices.map((price, index) => ({
  date: new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10),
  open: price, close: price, high: price + 0.4, low: price - 0.4, volume: 100,
}));
const zigzag = bars([5, 6, 7, 8, 9, 10, 9, 8, 7, 6, 5, 6, 7, 8, 9, 11, 10, 9, 8, 7, 4, 5, 6, 7, 8, 10, 9, 8, 7, 6, 5, 6, 7]);

test('empty, short and invalid data do not generate structures', () => {
  assert.equal(analyzeChan([]).status, 'insufficient');
  assert.equal(analyzeChan(bars([1, 2, 1])).fractals.length, 0);
  for (const input of [null, [{ date: 'no-date' }], [{ ...bars([2])[0], close: NaN }], [{ ...bars([2])[0], high: 1 }], [{ ...bars([2])[0], volume: -1 }]]) {
    const result = analyzeChan(input);
    assert.equal(result.status, 'invalid');
    assert.deepEqual(result.strokes, []);
  }
});

test('duplicate dates and out-of-order rows are rejected without sorting', () => {
  const rows = bars([3, 4, 5, 4]);
  assert.equal(analyzeChan([rows[0], rows[1], rows[1], rows[3]]).status, 'invalid');
  assert.equal(analyzeChan([rows[1], rows[0], rows[2], rows[3]]).status, 'invalid');
});

test('last raw bar is always excluded even when it would confirm a turning point', () => {
  const rows = bars([4, 6, 4]);
  assert.equal(analyzeChan(rows).excludedLastDate, rows[2].date);
  assert.equal(analyzeChan(rows).fractals.length, 0);
  const result = analyzeChan([...rows, bars([4, 6, 4, 3])[3]]);
  assert.equal(result.fractals[0].index, 1);
  assert.equal(result.fractals[0].confirmIndex, 2);
  assert.equal(result.fractals[0].confirmAt, rows[2].date);
});

test('flat ranges cannot supply a guessed inclusion direction', () => {
  const result = analyzeChan(bars([5, 5, 5, 5, 5, 5]));
  assert.equal(result.status, 'insufficient');
  assert.deepEqual(result.fractals, []);
  assert.ok(result.warnings.some(warning => warning.includes('方向未明')));
});

test('directional inclusion uses extrema from original rows and delays confirmation', () => {
  const rows = bars([3, 5, 5, 4, 4, 3]);
  rows[2] = { ...rows[2], open: 5, close: 5, high: 5.2, low: 4.8 };
  rows[4] = { ...rows[4], open: 4, close: 4, high: 4.2, low: 3.8 };
  const result = analyzeChan(rows);
  assert.equal(result.fractals.length, 1);
  assert.equal(result.fractals[0].index, 1);
  assert.equal(result.fractals[0].price, rows[1].high);
  assert.equal(result.fractals[0].confirmIndex, 4);
  assert.equal(result.fractals[0].confirmAt, rows[4].date);
});

test('downward inclusion keeps the lower extreme and does not mirror the up rule', () => {
  const rows = bars([7, 5, 5, 6, 6, 7]);
  rows[2] = { ...rows[2], high: 5.2, low: 4.8 };
  rows[4] = { ...rows[4], high: 6.2, low: 5.8 };
  const bottom = analyzeChan(rows).fractals[0];
  assert.equal(bottom.type, 'bottom');
  assert.equal(bottom.index, 1);
  assert.equal(bottom.price, 4.6);
  assert.equal(bottom.confirmIndex, 4);
});

test('undirected containment prefix is skipped, never used as a speculative pivot', () => {
  const rows = bars([5, 5, 8, 6, 5]);
  rows[0] = { ...rows[0], high: 7, low: 3 };
  rows[1] = { ...rows[1], high: 6, low: 4 };
  const result = analyzeChan(rows);
  assert.equal(result.fractals[0].index, 2);
  assert.equal(result.fractals[0].fromIndex, 1);
  assert.ok(result.warnings.some(warning => warning.includes('前缀未强行合并')));
});

test('same-type candidates replace the endpoint only when strictly more extreme', () => {
  const greater = analyzeChan(bars([4, 6, 5, 7, 6, 5, 4, 3, 2, 3, 4]));
  assert.equal(greater.strokes[0].fromIndex, 3);
  const equal = analyzeChan(bars([4, 6, 5, 6, 5, 4, 3, 2, 1, 2, 3]));
  assert.equal(equal.strokes[0].fromIndex, 1);
});

test('alternating spaced fractals produce candidates, not strict centres or trading signals', () => {
  const result = analyzeChan(zigzag);
  assert.ok(result.strokes.length >= 4);
  assert.ok(result.zones.length >= 1);
  for (const stroke of result.strokes) {
    assert.notEqual(stroke.from.type, stroke.to.type);
    assert.ok(stroke.toIndex - stroke.fromIndex >= 4);
    assert.equal(stroke.candidate, true);
  }
  assert.equal(result.strokes.at(-1).mayRepaint, true);
  for (const zone of result.zones) {
    assert.equal(zone.label, '笔级重叠区候选');
    assert.ok(zone.low < zone.high);
  }
  assert.equal(result.buyPoints, undefined);
  assert.equal(result.divergence, undefined);
});

test('dense alternating turns cannot bypass merged-bar spacing', () => {
  const result = analyzeChan(bars([3, 6, 3, 6, 3, 6, 3, 6, 3]));
  for (const stroke of result.strokes) assert.ok(stroke.toIndex - stroke.fromIndex >= 4);
});

test('all coordinates and dependencies address eligible original rows', () => {
  const result = analyzeChan(zigzag);
  for (const shape of [...result.fractals, ...result.strokes, ...result.zones]) {
    assert.ok(shape.confirmIndex < zigzag.length - 1);
    assert.equal(shape.confirmAt, zigzag[shape.confirmIndex].date);
    assert.ok(shape.fromIndex <= shape.toIndex && shape.toIndex <= shape.confirmIndex);
    // At the discovery time plus one unclosed bar, the shape must already be
    // derivable; full-history confirmation is never backdated to its endpoint.
    const prefix = analyzeChan(zigzag.slice(0, shape.confirmIndex + 2));
    const shapes = 'pivotIndexes' in shape ? prefix.zones : 'direction' in shape ? prefix.strokes : prefix.fractals;
    assert.ok(shapes.some(prior => prior.fromIndex === shape.fromIndex && prior.toIndex === shape.toIndex));
  }
});

test('input remains unchanged, including nested date and price values', () => {
  const before = JSON.stringify(zigzag);
  analyzeChan(zigzag);
  assert.equal(JSON.stringify(zigzag), before);
});
