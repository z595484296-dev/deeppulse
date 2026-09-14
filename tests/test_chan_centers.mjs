import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCenterStudy, CENTER_RULE } from '../web/js/chan-centers.js';
import { analyzeSegments } from '../web/js/chan-segments.js';

function sequence(points, { engine = 'local', states = [] } = {}) {
  const values = [];
  for (let i = 0; i < points.length - 1; i++) {
    for (let j = 0; j < 3; j++) values.push(points[i] + (points[i + 1] - points[i]) * j / 3);
  }
  values.push(points.at(-1), points.at(-1), points.at(-1));
  const rows = values.map((price, i) => ({ date: new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10),
    open: price, high: price, low: price, close: price }));
  const segments = points.slice(0, -1).map((price, i) => {
    const fromIndex = i * 3, toIndex = (i + 1) * 3;
    return { fromIndex, toIndex, from: { index: fromIndex, date: rows[fromIndex].date, price },
      to: { index: toIndex, date: rows[toIndex].date, price: points[i + 1] },
      direction: points[i + 1] > price ? 'up' : 'down',
      state: states[i] || (engine === 'local' ? 'rule_met' : 'snapshot'),
      ...(engine === 'local' ? { confirmIndex: toIndex, confirmAt: rows[toIndex].date } : {}) };
  });
  return { rows, segments, engine };
}
const study = ({ rows, segments, engine }) => analyzeCenterStudy(segments, rows, { engine });
const kinds = center => center.events.map(event => event.kind);

test('three segments create a fixed positive core with full provenance, not a strict confirmation', () => {
  const fixture = sequence([10, 20, 15, 25]);
  const result = study(fixture), center = result.centers[0];
  assert.equal(result.centers.length, 1);
  assert.deepEqual(result.centerStudy, { rule: CENTER_RULE, qualification: 'experimental_segments', strict: false,
    inputCount: 3, eligibleCount: 3, reason: 'observed' });
  assert.equal(center.state, 'extending');
  assert.deepEqual([center.low, center.high, center.outerLow, center.outerHigh], [15, 20, 10, 25]);
  assert.deepEqual(kinds(center), ['formed']);
  assert.equal(center.seed.length, 3);
  assert.equal(center.formationIndex, 9);
  assert.equal(center.confirmIndex, 9);
  assert.equal(center.confirmAt, fixture.rows[9].date);
  assert.equal(center.strict, false);
  assert.equal(center.mayRepaint, true);
  assert.equal(center.observedIndex, fixture.rows.length - 1);
});

test('extensions retain seed bounds and identity instead of rolling a shrinking intersection', () => {
  const first = study(sequence([10, 20, 15, 25])).centers[0];
  const extended = study(sequence([10, 20, 15, 25, 18, 19, 17])).centers[0];
  assert.equal(extended.id, first.id);
  assert.equal(extended.low, 15);
  assert.equal(extended.high, 20);
  assert.equal(extended.state, 'extending');
  assert.equal(extended.members.length, 6);
  assert.deepEqual(kinds(extended), ['formed', 'extended', 'extended', 'extended']);
  assert.equal(extended.confirmIndex, first.confirmIndex);
  assert.equal(extended.evidenceIndex, 18);
});

test('departure crosses the core and waits for a separate whole-range outside return', () => {
  const leaving = study(sequence([10, 20, 15, 25, 18, 30])).centers[0];
  assert.equal(leaving.state, 'awaiting_return');
  assert.deepEqual(kinds(leaving), ['formed', 'extended', 'departed']);
  assert.ok(leaving.members.at(-1).low < leaving.high);
  const returned = study(sequence([10, 20, 15, 25, 18, 30, 22])).centers[0];
  assert.equal(returned.state, 'outside_return');
  assert.equal(returned.events.at(-1).direction, 'up');
  assert.equal(returned.events.at(-1).kind, 'outside_return');
  assert.equal(returned.toIndex, 18);
  assert.equal(returned.outerHigh, 30);
});

test('return inside resumes the original core; touching is also return with a separate event', () => {
  for (const end of [19, 20]) {
    const center = study(sequence([10, 20, 15, 25, 18, 30, end])).centers[0];
    assert.equal(center.state, 'extending');
    assert.ok(kinds(center).includes('returned'));
    assert.equal(kinds(center).includes('boundary_touch'), end === 20);
    assert.ok(!kinds(center).includes('outside_return'));
    assert.deepEqual([center.low, center.high], [15, 20]);
  }
});

test('a return crossing the whole core can begin the opposite departure without confirming it', () => {
  const center = study(sequence([10, 20, 15, 25, 18, 30, 12])).centers[0];
  assert.equal(center.state, 'awaiting_return');
  assert.deepEqual(kinds(center).slice(-2), ['returned', 'departed']);
  assert.equal(center.events.at(-1).direction, 'down');
});

test('actual internal OHLC extrema prevent an endpoint-only false outside return', () => {
  const fixture = sequence([10, 20, 15, 25, 18, 30, 22]);
  fixture.rows[17].low = 19;
  // Deliberately misleading upstream endpoint envelope must not be trusted.
  fixture.segments.at(-1).low = 22;
  fixture.segments.at(-1).high = 30;
  const center = study(fixture).centers[0];
  assert.equal(center.members.at(-1).low, 19);
  assert.equal(center.state, 'extending');
  assert.equal(center.events.at(-1).kind, 'returned');
});

test('touch-only and disjoint seeds never fall back to a one-segment rectangle', () => {
  for (const points of [[10, 20, 20], [10, 20, 25, 30]]) {
    // Invalid same-direction chains or flat units also must not be patched up.
    assert.equal(study(sequence(points)).centers.length, 0);
  }
  const fixture = sequence([10, 20, 15, 25]);
  // Valid alternating chain with disjoint first/third raw ranges is possible
  // using two opposing moves around a shared endpoint: 10->20->5->8.
  assert.equal(study(sequence([10, 20, 5, 8])).centers.length, 0);
  assert.equal(study(sequence([10, 20, 5, 10])).centers.length, 0);
  assert.equal(study(fixture).centers.length, 1);
});

test('active cores do not duplicate overlapping triples; later departure/return can seed another core', () => {
  const active = study(sequence([10, 20, 15, 25, 18, 19, 17, 19, 16]));
  assert.equal(active.centers.length, 1);
  const later = study(sequence([10, 20, 15, 25, 18, 30, 22, 35]));
  assert.equal(later.centers.length, 2);
  assert.equal(later.centers[0].state, 'outside_return');
  assert.deepEqual([later.centers[1].low, later.centers[1].high], [22, 30]);
  assert.equal(later.centers[1].seed[0].fromIndex, 12);
  assert.notEqual(later.centers[0].id, later.centers[1].id);
});

test('unready local tails cannot form a seed or complete an outside return', () => {
  for (const state of ['forming', 'waiting_gap', 'waiting_stroke']) {
    const seed = sequence([10, 20, 15, 25], { states: ['rule_met', 'rule_met', state] });
    assert.equal(study(seed).centers.length, 0);
    assert.equal(study(seed).centerStudy.reason, 'pending_segments');
    const fixture = sequence([10, 20, 15, 25, 18, 30, 22]);
    fixture.segments.at(-1).state = state;
    const result = study(fixture);
    assert.equal(result.centers[0].state, 'awaiting_return');
    assert.ok(!kinds(result.centers[0]).includes('outside_return'));
    assert.equal(result.centerStudy.eligibleCount, 5);
  }
});

test('real analyzeSegments pending output and nullable timing remain pending, not invalid', () => {
  for (const [points, expected, mutable] of [
    [[1, 5, 3, 7], 'forming', false],
    [[1, 5, 3, 7, 4, 6, 2], 'waiting_stroke', true],
    [[1, 5, 3, 12, 9, 11, 8], 'waiting_gap', false],
  ]) {
    const fixture = sequence(points);
    const strokes = fixture.segments.map((unit, index) => ({ ...unit,
      low: Math.min(unit.from.price, unit.to.price), high: Math.max(unit.from.price, unit.to.price),
      mayRepaint: mutable && index === fixture.segments.length - 1 }));
    const actual = analyzeSegments(strokes).segments;
    assert.equal(actual.length, 1);
    assert.equal(actual[0].state, expected);
    const checkPending = segments => {
      const result = analyzeCenterStudy(segments, fixture.rows);
      assert.equal(result.centerStudy.reason, 'pending_segments');
      assert.equal(result.centerStudy.eligibleCount, 0);
      assert.deepEqual(result.centers, []);
    };
    checkPending(actual);
    checkPending(actual.map(unit => ({ ...unit, confirmIndex: null, confirmAt: null })));
    checkPending(actual.map(({ confirmIndex, confirmAt, ...unit }) => unit));
    for (const timing of [
      { confirmIndex: fixture.rows.length, confirmAt: '2099-01-01' },
      { confirmIndex: null, confirmAt: fixture.rows.at(-1).date },
      { confirmIndex: fixture.rows.length - 1, confirmAt: null },
    ]) {
      const invalid = actual.map(unit => ({ ...unit, ...timing }));
      assert.equal(analyzeCenterStudy(invalid, fixture.rows).centerStudy.reason, 'partial_invalid_chain');
    }
  }
});

test('local evidence is not backdated; future, missing and mismatched confirmations break eligibility', () => {
  const fixture = sequence([10, 20, 15, 25]);
  fixture.segments[0].confirmIndex = 10;
  fixture.segments[0].confirmAt = fixture.rows[10].date;
  const center = study(fixture).centers[0];
  assert.equal(center.formationIndex, 9);
  assert.equal(center.confirmIndex, 10);
  assert.equal(center.events[0].evidenceIndex, 10);
  for (const edit of [s => delete s.confirmIndex, s => s.confirmIndex = 999,
    s => s.confirmIndex = 0, s => s.confirmAt = '2099-01-01', s => s.confirmIndex = true]) {
    const invalid = sequence([10, 20, 15, 25]);
    edit(invalid.segments[1]);
    assert.equal(study(invalid).centers.length, 0);
    assert.equal(study(invalid).centerStudy.reason, 'partial_invalid_chain');
  }
});

test('upstream snapshot geometry never invents confirmation or event evidence dates', () => {
  const fixture = sequence([10, 20, 15, 25, 18, 30, 22], { engine: 'upstream' });
  const result = study(fixture), center = result.centers[0];
  assert.equal(result.centerStudy.qualification, 'snapshot_segments');
  assert.equal(center.state, 'outside_return');
  for (const key of ['confirmIndex', 'confirmAt', 'evidenceIndex', 'evidenceAt']) assert.equal(center[key], null);
  for (const object of [...center.seed, ...center.members, ...center.events]) {
    assert.equal(object.evidenceIndex, null);
    assert.equal(object.evidenceAt, null);
  }
  assert.equal(center.observedAt, fixture.rows.at(-1).date);
  fixture.segments[1].confirmIndex = 6;
  fixture.segments[1].confirmAt = fixture.rows[6].date;
  const invalidated = study(fixture);
  assert.equal(invalidated.centerStudy.reason, 'partial_invalid_chain');
  assert.ok(invalidated.centers.every(item => item.fromIndex >= 6));
  assert.ok(invalidated.centers.every(item => item.members.every(unit => unit.fromIndex !== 3)));
});

test('invalid gaps, index/date/price mismatch and duplicate time ranges are not stitched together', () => {
  for (const edit of [f => f.segments[1] = null, f => f.segments[1].fromIndex++,
    f => f.segments[1].from.date = '2099-01-01', f => f.segments[1].from.price = 999,
    f => f.segments[1].direction = 'up', f => f.segments[1].toIndex = 999,
    f => f.segments[1].state = 'confirmed']) {
    const fixture = sequence([10, 20, 15, 25]); edit(fixture);
    const result = study(fixture);
    assert.equal(result.centers.length, 0);
    assert.equal(result.centerStudy.reason, 'partial_invalid_chain');
  }
  const duplicate = sequence([10, 20, 15, 25]);
  duplicate.segments.push(...structuredClone(duplicate.segments));
  assert.equal(study(duplicate).centers.length, 1);
  assert.equal(study(duplicate).centerStudy.reason, 'partial_invalid_chain');
});

test('a bad segment partitions chains but does not erase independent earlier valid evidence', () => {
  const fixture = sequence([10, 20, 15, 25, 18, 30, 22, 35]);
  fixture.segments[3] = null;
  const result = study(fixture);
  assert.equal(result.centers.length, 2);
  assert.equal(result.centers[0].members.length, 3);
  assert.equal(result.centers[1].seed[0].fromIndex, 12);
  assert.equal(result.centerStudy.reason, 'partial_invalid_chain');
});

test('malformed OHLC, calendar dates and unsupported engines fail closed', () => {
  for (const edit of [f => f.rows[0].high = NaN, f => f.rows[0].low = 0,
    f => f.rows[0].open = true, f => f.rows[0].date = '2025-02-30',
    f => f.rows[1].date = f.rows[0].date, f => f.rows[0].close = 999]) {
    const fixture = sequence([10, 20, 15, 25]); edit(fixture);
    assert.equal(study(fixture).centerStudy.reason, 'invalid_rows');
    assert.deepEqual(study(fixture).centers, []);
  }
  assert.equal(analyzeCenterStudy(null, sequence([10, 20]).rows).centerStudy.reason, 'invalid_segments');
  assert.equal(analyzeCenterStudy([], sequence([10, 20]).rows, { engine: 'unknown' }).centerStudy.reason, 'invalid_engine');
});

test('mirroring price geometry preserves lifecycle timing and swaps only up/down and bounds', () => {
  const points = [10, 20, 15, 25, 18, 30, 22, 35];
  const up = study(sequence(points));
  const down = study(sequence(points.map(price => 100 - price)));
  assert.equal(up.centers.length, down.centers.length);
  for (let index = 0; index < up.centers.length; index++) {
    const a = up.centers[index], b = down.centers[index];
    assert.equal(a.id, b.id);
    assert.equal(a.state, b.state);
    assert.equal(a.low, 100 - b.high);
    assert.equal(a.high, 100 - b.low);
    assert.equal(a.outerLow, 100 - b.outerHigh);
    assert.equal(a.confirmIndex, b.confirmIndex);
    assert.deepEqual(kinds(a), kinds(b));
    for (let i = 0; i < a.events.length; i++) {
      assert.equal(a.events[i].atIndex, b.events[i].atIndex);
      assert.equal(a.events[i].direction, b.events[i].direction === 'up' ? 'down' : b.events[i].direction === 'down' ? 'up' : null);
    }
  }
});

test('analysis never mutates source or aliases shape objects and does not read a supplied future suffix', () => {
  const fixture = sequence([10, 20, 15, 25, 18, 30, 22]);
  const prefix = { rows: fixture.rows.slice(0, 13), segments: fixture.segments.slice(0, 4), engine: 'local' };
  const saved = structuredClone(prefix);
  const before = study(prefix);
  fixture.rows.slice(13).forEach(row => { row.high = 99999; row.low = -1; });
  assert.deepEqual(study(prefix), before);
  assert.deepEqual(prefix, saved);
  before.centers[0].seed[0].fromPrice = 999;
  assert.deepEqual(prefix, saved);
});

test('seed third segment is not reused as a completed post-formation departure', () => {
  const result = study(sequence([10, 20, 15, 25, 22]));
  assert.equal(result.centers[0].state, 'awaiting_return');
  assert.ok(!kinds(result.centers[0]).includes('outside_return'));
});

test('recomputed snapshot withdrawals remove old regions rather than retaining historical confirmation', () => {
  for (const engine of ['local', 'upstream']) {
    const fixture = sequence([10, 20, 15, 25, 18, 30, 22], { engine });
    const first = study(fixture);
    assert.equal(first.centers[0].state, 'outside_return');
    const withdrawn = engine === 'upstream'
      ? { ...fixture, segments: fixture.segments.slice(0, 2) }
      : { ...fixture, segments: fixture.segments.slice(0, 3).map((unit, index) => index === 2
        ? { ...unit, state: 'forming', confirmIndex: null, confirmAt: null } : unit) };
    const revised = study(withdrawn);
    assert.deepEqual(revised.centers, []);
    assert.equal(revised.centerStudy.reason, engine === 'upstream' ? 'insufficient_segments' : 'pending_segments');
    assert.equal(first.centers[0].state, 'outside_return', 'independent old value is not mutated');
    assert.deepEqual(study(fixture), first, 'replaying the same input is deterministic');
  }
});

test('only explicit shape and evidence fields leave the pure core, never provider payload or bar extras', () => {
  const fixture = sequence([10, 20, 15, 25]);
  fixture.rows.forEach(row => { row.privatePayload = 'PRIVATE_SENTINEL'; });
  fixture.segments.forEach(unit => {
    unit.providerPayload = 'PRIVATE_SENTINEL';
    unit.from.extra = 'PRIVATE_SENTINEL';
    unit.actions = [{ secret: 'PRIVATE_SENTINEL' }];
  });
  const result = study(fixture);
  assert.equal(result.centers.length, 1);
  assert.ok(!JSON.stringify(result).includes('PRIVATE_SENTINEL'));
});
