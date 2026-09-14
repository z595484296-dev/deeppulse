import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCenterStudy } from '../web/js/chan-centers.js';

// Explicit synthetic geometry; these units are not claimed to be completed Chan types.
function sequence(points, engine = 'local') {
  const rows = [...points, points.at(-1)].map((price, index) => ({
    date: new Date(Date.UTC(2025, 0, index + 1)).toISOString().slice(0, 10),
    open: price, high: price, low: price, close: price,
  }));
  const segments = points.slice(0, -1).map((price, index) => ({
    fromIndex: index, toIndex: index + 1,
    from: { index, date: rows[index].date, price },
    to: { index: index + 1, date: rows[index + 1].date, price: points[index + 1] },
    direction: points[index + 1] > price ? 'up' : 'down',
    state: engine === 'local' ? 'rule_met' : 'snapshot',
    ...(engine === 'local' ? { confirmIndex: index + 1, confirmAt: rows[index + 1].date } : {}),
  }));
  return { rows, segments, engine };
}
const study = f => analyzeCenterStudy(f.segments, f.rows, { engine: f.engine });
const candidateId = (from, to) => `segment-center-${from}-${to}`;
const unitId = (from, to, engine = 'local') => `${engine}-segment-${from}-${to}`;

function checkLedger(result) {
  const d = result.decomposition;
  assert.equal(d.rule, 'segment-decomposition-audit-v1');
  assert.equal(d.strict, false);
  assert.equal(d.readyForRecursion, false);
  assert.equal(d.scope, 'three-unit-geometric-seeds');
  assert.equal(d.reason, result.centerStudy.reason);
  const ids = d.candidates.map(c => c.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(d.units.map(u => u.id)).size, d.units.length);
  assert.deepEqual(d.alternatives, d.candidates.filter(c => !c.displayed).map(c => c.id));
  for (const c of d.candidates) {
    assert.equal(c.id, candidateId(c.fromIndex, c.toIndex));
    assert.equal(c.unitIds.length, 3);
    assert.equal(new Set(c.unitIds).size, 3);
    assert.ok(c.low < c.high);
    const units = c.unitIds.map(id => d.units.find(u => u.id === id));
    assert.ok(units.every(u => u && u.chainId === c.chainId));
    assert.equal(units[0].fromIndex, c.fromIndex);
    assert.equal(units[2].toIndex, c.toIndex);
    assert.equal(units[0].toIndex, units[1].fromIndex);
    assert.equal(units[1].toIndex, units[2].fromIndex);
    assert.equal(c.displayed, result.centers.some(center => center.id === c.id));
  }
  for (const u of d.units) {
    const seedFor = result.centers.filter(c => c.seed.some(s => s.id === u.id)).map(c => c.id);
    const evidenceFor = result.centers.filter(c => c.members.some(s => s.id === u.id)).map(c => c.id);
    assert.deepEqual(u.seedFor, seedFor);
    assert.deepEqual(u.evidenceFor, evidenceFor);
    assert.deepEqual(u.candidateFor, d.candidates.filter(c => c.unitIds.includes(u.id)).map(c => c.id));
    assert.equal(u.role, evidenceFor.length > 1 ? 'shared_evidence' : seedFor.length ? 'center_seed'
      : evidenceFor.length ? 'context_only' : 'unassigned');
  }
  assert.deepEqual(d.conflicts, d.units.filter(u => u.evidenceFor.length > 1)
    .map(u => ({ unitId: u.id, centerIds: u.evidenceFor })));
  return d;
}

test('departure and return shared by two displayed centers remain explicit evidence conflicts', () => {
  const result = study(sequence([10, 20, 15, 25, 18, 30, 22, 35]));
  assert.deepEqual(result.centers.map(c => [c.low, c.high, c.state]), [[15, 20, 'outside_return'], [22, 30, 'extending']]);
  const d = checkLedger(result);
  assert.deepEqual(d.conflicts.map(c => c.unitId), [unitId(4, 5), unitId(5, 6)]);
  assert.ok(d.conflicts.every(c => c.centerIds.length === 2));
});

test('outside waiting unit survives in an undisplayed candidate without changing old center geometry', () => {
  const result = study(sequence([10, 20, 15, 25, 22, 30, 24]));
  assert.deepEqual(result.centers.map(c => [c.low, c.high, c.state]), [[15, 20, 'outside_return']]);
  const d = checkLedger(result), skipped = d.candidates.find(c => c.id === candidateId(3, 6));
  assert.deepEqual([skipped.low, skipped.high], [24, 25]);
  assert.equal(skipped.displayed, false);
  assert.ok(d.alternatives.includes(skipped.id));
  assert.deepEqual(skipped.unitIds, [unitId(3, 4), unitId(4, 5), unitId(5, 6)]);
});

test('adjacent windows inside an active core are alternatives, not new displayed centers', () => {
  const result = study(sequence([10, 20, 15, 25, 18, 19, 17]));
  assert.equal(result.centers.length, 1);
  assert.deepEqual([result.centers[0].low, result.centers[0].high], [15, 20]);
  const d = checkLedger(result);
  assert.equal(d.candidates.length, 4);
  assert.equal(d.alternatives.length, 3);
  assert.deepEqual([d.candidates[1].low, d.candidates[1].high], [18, 20]);
});

test('invalid and pending units split candidate chains rather than bridging over a gap', () => {
  for (const invalid of [true, false]) {
    const f = sequence([10, 20, 15, 25, 18, 30, 22, 35]);
    if (invalid) f.segments[3].from.date = 'bad';
    else f.segments[3].state = 'forming';
    const result = study(f), d = checkLedger(result);
    assert.equal(d.reason, invalid ? 'partial_invalid_chain' : 'pending_segments');
    assert.deepEqual(d.candidates.map(c => c.id), [candidateId(0, 3), candidateId(4, 7)]);
    assert.notEqual(d.candidates[0].chainId, d.candidates[1].chainId);
    assert.ok(d.candidates.every(c => !c.unitIds.includes(unitId(3, 4))));
  }
});

test('duplicate and out-of-order units cannot duplicate identities or form cross-gap windows', () => {
  const f = sequence([10, 20, 15, 25, 18, 30, 22, 35]);
  f.segments.splice(3, 0, structuredClone(f.segments[1]));
  const d = checkLedger(study(f));
  assert.equal(d.reason, 'partial_invalid_chain');
  assert.ok(!d.candidates.some(c => c.fromIndex < 3 && c.toIndex > 3));
});

test('candidate evidence is the maximum actual dependency date and does not invent upstream clocks', () => {
  const f = sequence([10, 20, 15, 25, 18]);
  f.segments[0].confirmIndex = 4; f.segments[0].confirmAt = f.rows[4].date;
  const d = checkLedger(study(f)), c = d.candidates[0];
  assert.equal(c.evidenceIndex, 4); assert.equal(c.evidenceAt, f.rows[4].date);
  assert.equal(c.observedIndex, f.rows.length - 1); assert.equal(c.observedAt, f.rows.at(-1).date);
  const upstream = sequence([10, 20, 15, 25, 18], 'upstream');
  const ud = checkLedger(study(upstream));
  assert.ok(ud.candidates.every(x => x.evidenceIndex === null && x.evidenceAt === null));
  assert.ok(ud.candidates.every(x => x.observedIndex === upstream.rows.length - 1));
});

test('future or forged evidence rejects its unit and cannot be used by any candidate', () => {
  for (const engine of ['local', 'upstream']) {
    const f = sequence([10, 20, 15, 25, 18, 30, 22], engine);
    f.segments[2].confirmIndex = f.rows.length;
    f.segments[2].confirmAt = '2099-01-01';
    const d = checkLedger(study(f));
    assert.equal(d.reason, 'partial_invalid_chain');
    assert.ok(d.candidates.every(c => !c.unitIds.includes(unitId(2, 3, engine))));
  }
});

test('mirror preserves provenance and membership while reflecting all candidate ranges', () => {
  const points = [10, 20, 15, 25, 18, 30, 22, 35];
  const a = checkLedger(study(sequence(points))), b = checkLedger(study(sequence(points.map(x => 100 - x))));
  assert.deepEqual(a.alternatives, b.alternatives);
  assert.deepEqual(a.units, b.units); assert.deepEqual(a.conflicts, b.conflicts);
  assert.equal(a.candidates.length, b.candidates.length);
  a.candidates.forEach((c, i) => assert.deepEqual(b.candidates[i], { ...c, low: 100 - c.high, high: 100 - c.low }));
});

test('point-touch windows never become positive-width candidates; unassigned units remain visible', () => {
  for (const end of [9, 10]) {
    const d = checkLedger(study(sequence([10, 20, 5, end])));
    assert.equal(d.reason, 'no_overlap');
    assert.equal(d.candidates.length, 0);
    assert.equal(d.units.length, 3);
    assert.ok(d.units.every(u => u.role === 'unassigned'));
  }
});

test('closed-prefix results are deterministic, detached and do not mutate source inputs', () => {
  const f = sequence([10, 20, 15, 25, 18, 30, 22, 35]);
  const original = structuredClone(f), first = study(f);
  assert.deepEqual(f, original);
  assert.deepEqual(study(f), first);
  first.decomposition.units[0].candidateFor.push('injected');
  first.decomposition.candidates[0].unitIds[0] = 'injected';
  assert.deepEqual(f, original);
  assert.ok(!JSON.stringify(study(f)).includes('injected'));
});

test('candidate ranges use eligible units full OHLC envelopes, not endpoint-only shortcuts', () => {
  const f = sequence([10, 20, 5, 9]);
  assert.equal(study(f).decomposition.candidates.length, 0);
  f.rows[2].high = 15;
  const d = checkLedger(study(f));
  assert.equal(d.candidates.length, 1);
  assert.deepEqual([d.candidates[0].low, d.candidates[0].high], [10, 15]);
});

test('invalid whole-input categories expose no eligible candidates', () => {
  const f = sequence([10, 20, 15, 25]);
  for (const result of [analyzeCenterStudy(f.segments, [], { engine: 'local' }),
    analyzeCenterStudy(null, f.rows), analyzeCenterStudy(f.segments, f.rows, { engine: 'other' })]) {
    const d = checkLedger(result);
    assert.deepEqual(d.candidates, []); assert.deepEqual(d.units, []);
    assert.deepEqual(d.conflicts, []); assert.deepEqual(d.alternatives, []);
  }
});

test('largest allowed bar sample has at most n-2 distinct adjacent-window candidates', () => {
  const f = sequence(Array.from({ length: 4999 }, (_, i) => i % 2 ? 20 : 10));
  assert.equal(f.rows.length, 5000);
  const result = study(f), d = result.decomposition;
  assert.equal(d.units.length, 4998);
  assert.equal(d.candidates.length, 4996);
  assert.equal(new Set(d.candidates.map(c => c.id)).size, 4996);
  assert.equal(d.alternatives.length, 4995);
  assert.ok(d.candidates.every(c => c.unitIds.length === 3));
  assert.equal(d.readyForRecursion, false);
});
