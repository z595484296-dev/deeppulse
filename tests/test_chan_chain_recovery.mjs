// Independent 16-bar dead-anchor counterexample and v5 chain isolation contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeChan } from '../web/js/chan-analysis.js';
import { buildChanFrame } from '../web/js/chan-view.js';
import { analyzeSegments } from '../web/js/chan-segments.js';
import { analyzeCenterStudy } from '../web/js/chan-centers.js';

const prices = [5, 3, 5, 7, 9, 10, 6, 2, 7, 12, 10, 8, 6, 4, 6, 7];
const rows = prices.map((price, index) => ({ date: new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10),
  open: price, close: price, high: price + .4, low: price - .4 }));
const mirror = rows.map(row => ({ ...row, open: 30 - row.open, close: 30 - row.close,
  high: 30 - row.low, low: 30 - row.high }));
const recovered = output => output.strokes.find(stroke => stroke.fromIndex === 9 && stroke.toIndex === 13);

for (const [name, input] of [['down', rows], ['up mirror', mirror]]) {
  test(`recover independent ${name} tail without joining across the dead anchor`, () => {
    const output = analyzeChan(input);
    const old = output.strokes.find(stroke => stroke.fromIndex === 1 && stroke.toIndex === 5);
    assert.ok(old, 'existing valid history remains a separate legal fragment');
    const next = recovered(output);
    assert.ok(next, '9→13 passes the unchanged original rules and must not be lost forever behind 1→5');
    assert.equal(next.evidence.mergedDistance, 4);
    assert.equal(next.confirmIndex, 14);
    assert.equal(next.confirmAt, input[14].date);
    assert.ok(old.chainId && next.chainId && old.chainId !== next.chainId, 'recovery declares a separate chain');
    assert.equal(old.mayRepaint, true);
    assert.equal(old.stabilityIndex, null, 'a successor in another chain cannot stabilize the old tail');
    assert.deepEqual(output.gaps, [{ previousChainId: 'stroke-chain-1', nextChainId: 'stroke-chain-9',
      fromIndex: 5, toIndex: 9, evidenceIndex: 14, evidenceAt: input[14].date, reason: 'terminal_anchor_breached_both_sides' }]);
    assert.equal(output.zones.length, 0, 'there are not three connected strokes in either chain');
    assert.equal(output.segments.length, 0);
    const frame = buildChanFrame(input, input.length);
    assert.equal(frame.result.centers.length, 0);
    assert.equal(frame.result.decomposition.candidates.length, 0);
  });
}

test('hand-calculated independent pair satisfies distance, three-bar ranges and every raw extreme', () => {
  const result = analyzeChan(rows);
  assert.deepEqual(result.fractals.map(f => [f.type, f.index, f.confirmIndex]),
    [['bottom', 1, 2], ['top', 5, 6], ['bottom', 7, 8], ['top', 9, 10], ['bottom', 13, 14]]);
  // No containment exists; original positions equal merged positions.
  assert.equal(13 - 9, 4);
  const topRange = [Math.min(...rows.slice(8, 11).map(r => r.low)), Math.max(...rows.slice(8, 11).map(r => r.high))];
  const bottomRange = [Math.min(...rows.slice(12, 15).map(r => r.low)), Math.max(...rows.slice(12, 15).map(r => r.high))];
  assert.deepEqual(topRange, [6.6, 12.4]);
  assert.deepEqual(bottomRange, [3.6, 6.4]);
  assert.ok(topRange[0] > bottomRange[0] && topRange[1] > bottomRange[1]);
  assert.equal(Math.max(...rows.slice(9, 14).map(r => r.high)), rows[9].high);
  assert.equal(Math.min(...rows.slice(9, 14).map(r => r.low)), rows[13].low);
});

test('recovery cannot exist before its terminal right neighbor is eligible; no future or excluded bar borrowing', () => {
  for (let length = 1; length < 16; length++) assert.equal(recovered(analyzeChan(rows.slice(0, length))), undefined);
  const changed = structuredClone(rows);
  Object.assign(changed[15], { open: 100, close: 100, high: 100.4, low: 99.6 });
  assert.deepEqual(analyzeChan(changed), analyzeChan(rows));
  const future = [...changed, { date: '2026-01-17', open: 100, close: 100, high: 101, low: 99 }];
  assert.deepEqual(buildChanFrame(future, 15).result, buildChanFrame(rows, 15).result);
});

test('every emitted pair still encloses its original span at each prefix and leaves source rows unchanged', () => {
  for (const sample of [rows, mirror]) {
    const copy = structuredClone(sample);
    for (let length = 1; length <= sample.length; length++) {
      for (const stroke of analyzeChan(sample.slice(0, length)).strokes) {
        const span = sample.slice(stroke.fromIndex, stroke.toIndex + 1);
        assert.equal(Math.min(...span.map(row => row.low)), stroke.low);
        assert.equal(Math.max(...span.map(row => row.high)), stroke.high);
        assert.ok(stroke.evidence.mergedDistance >= 4);
        assert.ok(stroke.confirmIndex < length - 1);
      }
    }
    assert.deepEqual(sample, copy);
  }
});

test('a dead terminal with no valid replacement is visible as waiting, not a fabricated gap or updated stroke', () => {
  const short = rows.slice(0, 12);
  const result = analyzeChan(short);
  assert.deepEqual(result.strokes.map(s => [s.fromIndex, s.toIndex]), [[1, 5]]);
  assert.deepEqual(result.gaps, []);
  assert.ok(result.warnings.some(warning => warning.includes('末端已失去续接条件')));
  assert.equal(result.strokes[0].mayRepaint, true);
  assert.equal(result.strokes[0].stabilityIndex, null);
});

test('one-sided and equal-boundary movements are not sufficient proof to restart a chain', () => {
  for (const low of [3, 4]) {
    const sample = structuredClone(rows);
    sample[7] = { ...sample[7], open: low, close: low, high: low + .4, low: low - .4 };
    const result = analyzeChan(sample);
    assert.deepEqual(result.gaps, []);
    assert.ok(result.strokes.every(stroke => stroke.chainId === 'stroke-chain-1'));
    assert.equal(result.warnings.some(warning => warning.includes('末端已失去续接条件')), false);
  }
});

test('extending the recovered first stroke does not rewrite when the independent chain first became observable', () => {
  const initial = analyzeChan(rows);
  const later = [...prices, 6, 3, 5, 6].map((price, index) => ({
    date: new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10),
    open: price, close: price, high: price + .4, low: price - .4 }));
  const result = analyzeChan(later);
  assert.deepEqual(result.gaps, initial.gaps);
  const first = result.strokes.find(stroke => stroke.chainId === 'stroke-chain-9');
  assert.equal(first.fromIndex, 9);
  assert.equal(first.toIndex, 17);
  assert.equal(first.confirmIndex, 18);
  assert.ok(first.toIndex > result.gaps[0].evidenceIndex,
    'gap time records the earlier recovery, not the later extended endpoint observation');
  assert.deepEqual(buildChanFrame(later, rows.length).result, buildChanFrame(rows, rows.length).result);
});

function longSample() {
  const values = [...prices, ...Array.from({ length: 190 }, (_, i) => 9 + 5 * Math.sin(i / 4) + .6 * Math.sin(i / 17))];
  return values.map((price, index) => ({ date: new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10),
    open: price, close: price, high: price + .4, low: price - .4 }));
}

test('recovered strokes and segments inherit recovery time; terminal stability is never borrowed across a gap', () => {
  const sample = longSample();
  let recoveredStrokes = 0, segments = 0;
  for (let length = 16; length <= sample.length; length += 5) {
    const result = analyzeChan(sample.slice(0, length));
    for (const gap of result.gaps) {
      const before = result.strokes.filter(s => s.chainId === gap.previousChainId);
      const after = result.strokes.filter(s => s.chainId === gap.nextChainId);
      assert.equal(before.at(-1).toIndex, gap.fromIndex);
      assert.equal(before.at(-1).stabilityIndex, null);
      assert.equal(before.at(-1).stabilityAt, null);
      assert.equal(before.at(-1).mayRepaint, true);
      assert.equal(after[0].fromIndex, gap.toIndex);
      assert.ok(gap.evidenceIndex < length - 1);
      assert.equal(gap.evidenceAt, sample[gap.evidenceIndex].date);
      for (const stroke of after) {
        recoveredStrokes++;
        assert.ok(stroke.confirmIndex >= gap.evidenceIndex);
        if (stroke.stabilityIndex != null) assert.ok(stroke.stabilityIndex >= gap.evidenceIndex);
        assert.equal(stroke.confirmAt, sample[stroke.confirmIndex].date);
        assert.ok(stroke.to.confirmIndex <= stroke.confirmIndex);
      }
      for (const segment of result.segments.filter(s => s.chainId === gap.nextChainId)) {
        segments++;
        assert.ok(segment.confirmIndex >= gap.evidenceIndex);
      }
      const proof = analyzeChan(sample.slice(0, gap.evidenceIndex + 2));
      assert.ok(proof.gaps.some(g => g.previousChainId === gap.previousChainId && g.nextChainId === gap.nextChainId
        && g.evidenceIndex === gap.evidenceIndex), 'recovery is reproducible at its own known-time prefix');
    }
  }
  assert.ok(recoveredStrokes > 10);
  assert.ok(segments > 0, 'exercise actual downstream segments, not just empty outputs');
});

test('multiple chain segment geometry equals independent strict calls, with global evidence indices restored', () => {
  const result = analyzeChan(longSample());
  const groups = Map.groupBy(result.strokes, stroke => stroke.chainId);
  assert.ok(groups.size >= 2);
  let count = 0;
  for (const [chainId, strokes] of groups) {
    const offset = result.strokes.indexOf(strokes[0]);
    const expected = analyzeSegments(strokes).segments;
    const actual = result.segments.filter(segment => segment.chainId === chainId);
    assert.equal(actual.length, expected.length);
    for (let i = 0; i < actual.length; i++) {
      count++;
      assert.deepEqual([actual[i].fromIndex, actual[i].toIndex, actual[i].confirmIndex],
        [expected[i].fromIndex, expected[i].toIndex, expected[i].confirmIndex]);
      assert.equal(actual[i].startStrokeIndex, expected[i].startStrokeIndex + offset);
      assert.equal(actual[i].endStrokeIndex, expected[i].endStrokeIndex + offset);
      assert.equal(actual[i].evidence.throughStrokeIndex, expected[i].evidence.throughStrokeIndex + offset);
      for (const key of ['featureSequence', 'reverseSequence']) {
        assert.deepEqual(actual[i].evidence[key].flatMap(f => f.strokeIndexes),
          expected[i].evidence[key].flatMap(f => f.strokeIndexes.map(index => index + offset)));
      }
      const dependencies = result.strokes.slice(actual[i].startStrokeIndex, actual[i].evidence.throughStrokeIndex + 1);
      assert.ok(dependencies.every(stroke => stroke.chainId === chainId));
    }
  }
  assert.ok(count > 0);
  for (const zone of result.zones) {
    const strokes = result.strokes.filter(stroke => stroke.chainId === zone.chainId
      && stroke.fromIndex >= zone.fromIndex && stroke.toIndex <= zone.toIndex);
    assert.equal(strokes.length, 3);
    assert.deepEqual(zone.pivotIndexes, [strokes[0].fromIndex, ...strokes.map(s => s.toIndex)]);
  }
});

test('explicit chain changes isolate centers and their decomposition even if adjacent endpoint coordinates touch', () => {
  const points = [10, 20, 15, 25, 18, 30, 22];
  const sample = points.map((price, index) => ({ date: `2026-01-${String(index + 1).padStart(2, '0')}`,
    open: price, close: price, high: price, low: price }));
  const segments = points.slice(0, -1).map((price, index) => ({
    chainId: index < 3 ? 'stroke-chain-0' : 'stroke-chain-3', fromIndex: index, toIndex: index + 1,
    from: { index, date: sample[index].date, price }, to: { index: index + 1, date: sample[index + 1].date, price: points[index + 1] },
    direction: price < points[index + 1] ? 'up' : 'down', state: 'rule_met', confirmIndex: index + 1, confirmAt: sample[index + 1].date,
  }));
  const study = analyzeCenterStudy(segments, sample, { engine: 'local' });
  assert.equal(study.centers.length, 2);
  assert.equal(study.decomposition.candidates.length, 2);
  for (const center of study.centers) {
    assert.ok(center.seed.every(unit => unit.chainId === center.chainId));
    assert.ok(center.members.every(unit => unit.chainId === center.chainId));
    assert.ok(center.toIndex <= 3 || center.fromIndex >= 3);
  }
  const tooShort = segments.slice(0, 3).map((segment, i) => ({ ...segment, chainId: i < 2 ? 'stroke-chain-0' : 'stroke-chain-2' }));
  const isolated = analyzeCenterStudy(tooShort, sample, { engine: 'local' });
  assert.deepEqual(isolated.centers, []);
  assert.deepEqual(isolated.decomposition.candidates, []);
  const units = new Map(study.decomposition.units.map(unit => [unit.id, unit]));
  for (const candidate of study.decomposition.candidates) {
    assert.ok(candidate.unitIds.every(id => units.get(id).chainId === candidate.chainId));
  }
});

test('recovery, gaps, centers and decomposition remain mirror symmetric and independent of later replay rows', () => {
  const sample = longSample();
  for (const length of [16, 35, 70, 120, sample.length]) {
    const original = buildChanFrame(sample, length);
    const inverse = sample.map(row => ({ ...row, open: 40 - row.open, close: 40 - row.close, high: 40 - row.low, low: 40 - row.high }));
    const mirrored = buildChanFrame(inverse, length);
    assert.deepEqual(original.result.gaps, mirrored.result.gaps);
    assert.deepEqual(original.result.strokes.map(s => [s.chainId, s.fromIndex, s.toIndex, s.confirmIndex, s.stabilityIndex]),
      mirrored.result.strokes.map(s => [s.chainId, s.fromIndex, s.toIndex, s.confirmIndex, s.stabilityIndex]));
    const changed = sample.map((row, i) => i >= length ? { ...row, date: 'future-is-not-read' } : row);
    assert.deepEqual(buildChanFrame(changed, length), original);
  }
});
