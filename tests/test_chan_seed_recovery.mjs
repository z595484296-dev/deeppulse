import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeChan } from '../web/js/chan-analysis.js';
import { buildChanFrame } from '../web/js/chan-view.js';
import { buildChanExplainSnapshot } from '../web/js/chan-explain-context.js';

const dated = (prices, start = 0) => prices.map((price, offset) => ({
  date: new Date(Date.UTC(2026, 0, start + offset + 1)).toISOString().slice(0, 10),
  open: price, close: price, high: price + 0.4, low: price - 0.4, volume: 100,
}));

// Hand-calculated closed-prefix extrema: bottom@1=2.6, top@3=9.4,
// bottom@7=3.6. bottom@1 -> top@3 fails the merged-distance >= 4 rule.
// top@3 -> bottom@7 is a valid down stroke: distance 4, descending
// three-bar ranges [4.6,9.4] -> [3.6,6.4], with every raw high/low
// between endpoints inside [3.6,9.4]. Raw index 8 confirms bottom@7;
// raw index 9 must already be present as the excluded observation.
const base = [5, 3, 5, 9, 7, 6, 5, 4, 6, 7, 8];
const signature = result => result.strokes.map(stroke => [
  stroke.fromIndex, stroke.toIndex, stroke.direction, stroke.confirmIndex,
  stroke.evidence.mergedDistance,
]);

test('short first pair does not permanently discard a later valid opposite seed', () => {
  const result = analyzeChan(dated(base));
  assert.deepEqual(result.fractals.map(f => [f.type, f.index, f.confirmIndex]),
    [['bottom', 1, 2], ['top', 3, 4], ['bottom', 7, 8]]);
  assert.deepEqual(signature(result), [[3, 7, 'down', 8, 4]]);
  assert.deepEqual(result.strokes[0].evidence.fromFractalRange, [4.6, 9.4]);
  assert.deepEqual(result.strokes[0].evidence.toFractalRange, [3.6, 6.4]);
  assert.equal(result.strokes[0].candidate, true);
  assert.equal(result.strokes[0].mayRepaint, true);
});

test('up/down mirror has the same first-seed recovery and evidence timing', () => {
  const mirrored = base.map(price => 20 - price);
  const result = analyzeChan(dated(mirrored));
  assert.deepEqual(result.fractals.map(f => [f.type, f.index, f.confirmIndex]),
    [['top', 1, 2], ['bottom', 3, 4], ['top', 7, 8]]);
  assert.deepEqual(signature(result), [[3, 7, 'up', 8, 4]]);
});

test('recovery waits for the right neighbor of the terminal fractal', () => {
  assert.deepEqual(analyzeChan(dated(base.slice(0, 9))).strokes, []);
  const recognized = analyzeChan(dated(base.slice(0, 10)));
  assert.deepEqual(signature(recognized), [[3, 7, 'down', 8, 4]]);
  assert.equal(recognized.strokes[0].confirmAt, dated(base)[8].date);
  assert.equal(recognized.excludedLastDate, dated(base)[9].date);
});

test('excluded tail and later replay data cannot enter the recovered prefix', () => {
  const original = dated(base);
  const modified = original.map(row => ({ ...row }));
  Object.assign(modified[10], { open: 80, close: 80, high: 80.4, low: 79.6, volume: 9999 });
  assert.deepEqual(analyzeChan(modified), analyzeChan(original));
  const future = modified.concat(dated([90, 100, 110], modified.length));
  const context = { code: 'DEMO001', name: '合成测试', period: '日K', adjustment: '前复权' };
  assert.deepEqual(buildChanFrame(future, 10, context).result,
    buildChanFrame(original, 10, context).result);
  assert.deepEqual(signature(buildChanFrame(future, 10, context).result),
    [[3, 7, 'down', 8, 4]]);
});

test('equal high and contained-bar variants retain earlier peak provenance', () => {
  // Adjacent 9/9 ranges merge with an upward direction; the high belongs to
  // raw index 3. The repeated bar delays top confirmation to raw index 5.
  const equal = analyzeChan(dated([5, 3, 5, 9, 9, 7, 6, 5, 4, 6, 7, 8]));
  assert.deepEqual(equal.fractals.map(f => [f.type, f.index, f.confirmIndex]),
    [['bottom', 1, 2], ['top', 3, 5], ['bottom', 8, 9]]);
  assert.deepEqual(signature(equal), [[3, 8, 'down', 9, 4]]);

  // Here raw index 4 is strictly inside raw index 3: [8.8,9.2] inside
  // [8.6,9.4]. It also cannot become a new top or rewrite high provenance.
  const containedRows = dated([5, 3, 5, 9, 8.9, 7, 6, 5, 4, 6, 7, 8]);
  Object.assign(containedRows[4], { open: 9, close: 9, high: 9.2, low: 8.8 });
  const contained = analyzeChan(containedRows);
  assert.deepEqual(contained.fractals.map(f => [f.type, f.index, f.confirmIndex]),
    [['bottom', 1, 2], ['top', 3, 5], ['bottom', 8, 9]]);
  assert.deepEqual(signature(contained), [[3, 8, 'down', 9, 4]]);
});

test('fallback still rejects too-close pairs and original-span extreme violations', () => {
  // top@3 -> bottom@6 is only three merged positions apart.
  const tooClose = analyzeChan(dated([5, 3, 5, 9, 7, 6, 4, 6, 7]));
  assert.deepEqual(tooClose.fractals.map(f => [f.type, f.index]),
    [['bottom', 1], ['top', 3], ['bottom', 6]]);
  assert.deepEqual(tooClose.strokes, []);

  // top@3 -> bottom@8 is distant enough, but raw bottom@5=2.6 is below
  // proposed endpoint bottom@8=3.6. Recovery must not jump over that low.
  const brokenExtrema = analyzeChan(dated([5, 3, 5, 9, 7, 3, 6, 5, 4, 6, 7, 8]));
  assert.ok(brokenExtrema.fractals.some(f => f.type === 'bottom' && f.index === 8));
  assert.deepEqual(brokenExtrema.strokes, []);
});

test('an already valid original first anchor keeps priority over fallback candidates', () => {
  // top@3 is too close to bottom@1, but the higher top@5 is four positions
  // away and respects the raw extrema. The first stroke must stay bottom@1.
  const result = analyzeChan(dated([5, 3, 5, 9, 7, 10, 8, 7, 6, 4, 6, 7]));
  assert.deepEqual(signature(result)[0], [1, 5, 'up', 6, 4]);
});

test('equal-height fallback starts at the earliest already observed valid top', () => {
  // bottom@1 cannot connect to top@3 (distance 2), nor top@5 because its
  // three-bar bottom range includes the opening high 20.4 > top@5 9.4.
  // Both top@3 and top@5
  // can connect down to bottom@10; their 9.4 highs tie, so keep top@3.
  const result = analyzeChan(dated([20, 3, 5, 9, 7, 9, 8, 7, 6, 5, 4, 6, 7, 8]));
  assert.deepEqual(result.fractals.map(f => [f.type, f.index]),
    [['bottom', 1], ['top', 3], ['bottom', 4], ['top', 5], ['bottom', 10]]);
  assert.deepEqual(result.strokes.map(s => [s.fromIndex, s.toIndex, s.confirmIndex]),
    [[3, 10, 11]]);
});

test('more extreme earlier fallback beats a nearer weaker top', () => {
  // The same bottom three-bar range invalidates bottom@1 -> top@5. Top@3=10.4
  // is more extreme than top@5=9.4, and both can reach bottom@10.
  const result = analyzeChan(dated([20, 3, 5, 10, 7, 9, 8, 7, 6, 5, 4, 6, 7, 8]));
  assert.deepEqual(result.strokes.map(s => [s.fromIndex, s.toIndex, s.confirmIndex]),
    [[3, 10, 11]]);
});

test('initial anchor still wins when its own first stroke is valid', () => {
  const result = analyzeChan(dated([5, 3, 5, 9, 7, 10, 8, 7, 6, 5, 4, 6, 7, 8]));
  assert.deepEqual(result.strokes.map(s => [s.fromIndex, s.toIndex, s.confirmIndex]),
    [[1, 5, 6], [5, 10, 11]]);
});

test('replay and frozen trade snapshot retain recovered dates and v5 rule identity', () => {
  const source = dated(base).concat(dated(Array.from({ length: 100 }, (_, i) => i + 9), base.length));
  const context = { code: 'DEMO001', name: '合成测试', period: '日K', adjustment: '前复权' };
  const frame = buildChanFrame(source, source.length, context);
  const first = frame.result.strokes[0];
  assert.equal(frame.result.version, 'chan-experimental-v5');
  assert.deepEqual([first.fromIndex, first.toIndex, first.from.date, first.to.date],
    [3, 7, source[3].date, source[7].date]);
  const dto = buildChanExplainSnapshot(frame, 'recent', { intent: 'trade_scenarios' });
  assert.equal(dto.context.version, 'chan-experimental-v5');
  assert.equal(dto.context.intent, 'trade_scenarios');
  assert.ok(dto.bars.length > 90); // The server's bounded prompt selects 90; the owned DTO keeps the validated prefix.
  assert.deepEqual([dto.layers.strokes[0].from.date, dto.layers.strokes[0].to.date],
    [source[3].date, source[7].date]);
  assert.equal(dto.bars.at(-1).date, source.at(-2).date);
});

test('analysis leaves every input row unchanged', () => {
  for (const rows of [dated(base), dated(base.map(price => 20 - price))]) {
    const before = structuredClone(rows);
    analyzeChan(rows);
    assert.deepEqual(rows, before);
  }
});
