import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeChan } from '../web/js/chan-analysis.js';
import { buildChanFrame, compareChanFrames } from '../web/js/chan-view.js';
import { analyzeCenterStudy } from '../web/js/chan-centers.js';
import { chanCenterStudyHtml } from '../web/js/chan-center-view.js';

// Fixed synthetic OHLC, not hand-labelled segments. Eight bars per move give
// legitimate fractal spacing; all eighth-unit values are exactly representable.
// Repeated opposing feature turns supply several genuinely rule_met segments.
const path = [3, 1, 5, 3, 7, 4, 6, 2, 5, 1, 4, 2, 5, 3, 7, 4, 6,
  2, 5, 1, 4, 2, 5, 3, 7, 4, 6, 2, 5, 1, 4, 2, 5];
const values = path.slice(1).flatMap((price, index) =>
  Array.from({ length: 8 }, (_, step) => path[index] + (price - path[index]) * step / 8));
values.push(path.at(-1));
const rows = values.map((price, index) => ({
  date: new Date(Date.UTC(2025, 0, index + 1)).toISOString().slice(0, 10),
  open: price + 10, close: price + 10, low: price + 10 - 0.125, high: price + 10 + 0.125,
}));
const context = { code: 'SYNTHETIC', name: '固定合成样本', period: '日K', adjustment: '不复权' };
function pipeline(source, count) {
  const frame = buildChanFrame(source, count, context);
  const study = analyzeCenterStudy(frame.result.segments, frame.rows.slice(0, -1));
  const { centers, centerStudy, decomposition, ...originalResult } = frame.result;
  assert.deepEqual(originalResult, analyzeChan(frame.rows));
  assert.deepEqual({ centers, centerStudy, decomposition }, study);
  return { frame, study, html: chanCenterStudyHtml(study) };
}

// Deterministic bounded swing paths chosen once after finding genuine lifecycle
// events. No search, random source, state overrides or fixture-label injection.
function lifecycleRows(seed) {
  let state = seed;
  const points = [100];
  for (let index = 0; index < 65; index++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const move = 1 + Math.floor((state / 4294967296) * 9);
    points.push(points.at(-1) + (index % 2 ? 1 : -1) * move);
  }
  const prices = points.slice(1).flatMap((value, index) =>
    Array.from({ length: 8 }, (_, step) => points[index] + (value - points[index]) * step / 8));
  prices.push(points.at(-1));
  return prices.map((value, index) => ({
    date: new Date(Date.UTC(2025, 0, index + 1)).toISOString().slice(0, 10),
    open: value, close: value, low: value - 0.125, high: value + 0.125,
  }));
}
function assertEvidenceWithinPrefix(study, count) {
  for (const center of study.centers) {
    assert.equal(center.observedIndex, count - 2);
    assert.equal(center.observedAt, rows[count - 2].date);
    assert.equal(center.strict, false);
    assert.equal(center.mayRepaint, true);
    for (const item of [center, ...center.seed, ...center.members, ...center.events]) {
      assert.ok(Number.isInteger(item.evidenceIndex));
      assert.ok(item.evidenceIndex <= count - 2);
      assert.equal(item.evidenceAt, rows[item.evidenceIndex].date);
    }
    assert.ok(center.confirmIndex >= center.formationIndex);
    assert.ok(center.confirmIndex <= count - 2);
    assert.equal(center.confirmAt, rows[center.confirmIndex].date);
    assert.equal(center.seed.length, 3);
    assert.ok(center.members.every(unit => unit.state === 'rule_met'));
  }
}

test('actual OHLC to strokes to rule-met segments produces a nonempty center and evidence view', () => {
  const result = pipeline(rows, rows.length);
  const direct = analyzeChan(rows);
  const { centers, centerStudy, decomposition, ...originalResult } = result.frame.result;
  assert.deepEqual(originalResult, direct);
  assert.deepEqual({ centers, centerStudy, decomposition }, result.study);
  assert.ok(direct.segments.filter(segment => segment.state === 'rule_met').length >= 3);
  assert.equal(direct.segments.filter(segment => segment.state === 'rule_met').length, 5);
  assert.equal(direct.segments.at(-1).state, 'forming');
  assert.equal(result.study.centers.length, 1);
  const center = result.study.centers[0];
  assert.deepEqual([center.low, center.high], [10.875, 17.125]);
  assert.equal(result.study.centerStudy.reason, 'pending_segments');
  assertEvidenceWithinPrefix(result.study, rows.length);
  assert.match(result.html, /10\.875–17\.125/);
  assert.match(result.html, /形成证据与近期变化/);
  assert.match(result.html, /尾部线段尚未就绪/);
  assert.doesNotMatch(result.html, /data-state="invalid"/);
});

test('every observed prefix recomputes actual geometry with no future evidence or invalid adapter gaps', () => {
  let nonempty = 0, pending = 0;
  for (let count = 2; count <= rows.length; count++) {
    const { frame, study, html } = pipeline(rows, count);
    assert.deepEqual(frame.result.segments, analyzeChan(rows.slice(0, count)).segments);
    assert.equal(frame.result.excludedLastDate, rows[count - 1].date);
    assert.ok(!['partial_invalid_chain', 'invalid_rows', 'invalid_segments'].includes(study.centerStudy.reason),
      `unexpected compatibility failure at ${count}: ${study.centerStudy.reason}`);
    assertEvidenceWithinPrefix(study, count);
    if (study.centers.length) {
      nonempty++;
      assert.match(html, /<details class="chan-center-evidence">/);
    }
    if (study.centerStudy.reason === 'pending_segments') pending++;
  }
  assert.ok(nonempty > 20, 'integration must include many nonempty prefixes');
  assert.ok(pending > 20, 'integration must exercise actual pending segments');
});

test('forward and backward replay jumps are deterministic and do not mutate source or cached result', () => {
  const before = structuredClone(rows);
  const counts = [rows.length, 30, 170, 80, rows.length, 170, 20, 80];
  const saved = new Map();
  for (const count of counts) {
    const actual = pipeline(rows, count);
    if (saved.has(count)) assert.deepEqual(actual, saved.get(count));
    else saved.set(count, structuredClone(actual));
  }
  assert.equal(saved.get(rows.length).study.centers.length, 1);
  assert.deepEqual(rows, before);
  assert.deepEqual(pipeline(rows, 170), saved.get(170));
});

test('perturbing the excluded observation and all future OHLC cannot alter any historical center or HTML', () => {
  let nonempty = 0;
  for (const count of [100, 140, 170, 210, rows.length]) {
    const before = pipeline(rows, count);
    const changed = rows.map((bar, index) => index >= count - 1
      ? { ...bar, open: 1000, close: 2000, low: 0.25, high: 4000 } : { ...bar });
    const after = pipeline(changed, count);
    // Top/current quote can differ; the closed-prefix structure and rendered
    // center evidence must not. Do not compare frame.rows, which includes it.
    assert.deepEqual(after.frame.result, before.frame.result);
    assert.deepEqual(after.study, before.study);
    assert.equal(after.html, before.html);
    if (before.study.centers.length) nonempty++;
  }
  assert.ok(nonempty >= 2, 'future-isolation checks must include nonempty centers');
});

test('price reflection preserves every prefix lifecycle and evidence while swapping segment direction and bounds', () => {
  const reflected = rows.map(bar => ({ ...bar, open: 40 - bar.open, close: 40 - bar.close,
    low: 40 - bar.high, high: 40 - bar.low }));
  let nonempty = 0;
  for (let count = 2; count <= rows.length; count++) {
    const original = pipeline(rows, count), mirror = pipeline(reflected, count);
    assert.deepEqual(mirror.study.centerStudy, original.study.centerStudy);
    assert.equal(mirror.study.centers.length, original.study.centers.length);
    assert.deepEqual(mirror.frame.result.segments.map(unit => [unit.fromIndex, unit.toIndex, unit.state, unit.confirmIndex]),
      original.frame.result.segments.map(unit => [unit.fromIndex, unit.toIndex, unit.state, unit.confirmIndex]));
    for (let index = 0; index < original.study.centers.length; index++) {
      nonempty++;
      const a = original.study.centers[index], b = mirror.study.centers[index];
      assert.equal(a.id, b.id);
      assert.equal(a.state, b.state);
      assert.equal(a.low, 40 - b.high);
      assert.equal(a.high, 40 - b.low);
      assert.equal(a.outerLow, 40 - b.outerHigh);
      assert.equal(a.confirmIndex, b.confirmIndex);
      assert.equal(a.evidenceAt, b.evidenceAt);
      assert.deepEqual(a.events.map(event => [event.kind, event.atIndex, event.evidenceIndex]),
        b.events.map(event => [event.kind, event.atIndex, event.evidenceIndex]));
      assert.ok(a.members.every((unit, i) => unit.direction !== b.members[i].direction));
      assert.match(mirror.html, /本地实验规则/);
      assert.doesNotMatch(mirror.html, /data-state="invalid"/);
    }
  }
  assert.ok(nonempty > 20);
});

test('real OHLC produces departure, return and outside-return evidence reproducible at its closed prefix', () => {
  for (const [seed, expected] of [[6, 'departed'], [12, 'outside_return'], [52, 'returned']]) {
    const source = lifecycleRows(seed);
    const full = pipeline(source, source.length);
    assert.ok(full.frame.result.segments.filter(unit => unit.state === 'rule_met').length >= 3);
    const pair = full.study.centers.flatMap(center => center.events.map(event => ({ center, event })))
      .find(pair => pair.event.kind === expected);
    assert.ok(pair, `seed ${seed} must produce actual ${expected}`);
    const { center, event } = pair;
    const whenKnown = event.evidenceIndex + 2; // one excluded observation after evidence
    const atEvidence = pipeline(source, whenKnown);
    const reproduced = atEvidence.study.centers.find(item => item.id === center.id);
    assert.ok(reproduced, `seed ${seed}, ${expected}: center present at evidence prefix ${whenKnown}`);
    assert.ok(reproduced.events.some(item => item.kind === expected && item.unitId === event.unitId
      && item.evidenceIndex === event.evidenceIndex));
    const beforeEvidence = pipeline(source, whenKnown - 1);
    assert.ok(!beforeEvidence.study.centers.some(item => item.events.some(prior =>
      prior.kind === expected && prior.unitId === event.unitId)), 'must not backdate knowledge');
    assert.ok(atEvidence.study.centers.every(item => item.members.every(unit => unit.state === 'rule_met')));
    assert.match(atEvidence.html, /形成证据与近期变化/);
    const changed = source.map((bar, index) => index >= whenKnown - 1
      ? { ...bar, open: 1000, high: 5000, low: 1, close: 1500 } : { ...bar });
    assert.deepEqual(pipeline(changed, whenKnown).study, atEvidence.study);
  }
});

test('changing the loaded sample requires fresh local coordinates and never reuses old centers', () => {
  const full = pipeline(rows, rows.length);
  const shortened = rows.slice(64);
  const fresh = pipeline(shortened, shortened.length);
  assert.deepEqual(fresh.frame.result.segments, analyzeChan(shortened).segments);
  assert.ok(!['partial_invalid_chain', 'invalid_rows'].includes(fresh.study.centerStudy.reason));
  for (const center of fresh.study.centers) {
    assert.equal(center.observedAt, shortened.at(-2).date);
    for (const unit of center.members) assert.equal(unit.evidenceAt, shortened[unit.evidenceIndex].date);
  }
  const stale = analyzeCenterStudy(full.frame.result.segments, shortened.slice(0, -1));
  assert.equal(stale.centerStudy.reason, 'partial_invalid_chain');
  assert.deepEqual(stale.centers, []);
});

test('complete frame changes include actual center additions and extensions against the adjacent prefix', () => {
  const counts = new Map();
  const independent = count => {
    const original = analyzeChan(rows.slice(0, count));
    return { ...original, ...analyzeCenterStudy(original.segments, rows.slice(0, count - 1)) };
  };
  for (let count = 2; count <= rows.length; count++) {
    const frame = buildChanFrame(rows, count, context);
    const expected = compareChanFrames(independent(count - 1), independent(count));
    expected.fromDate = rows[count - 2].date;
    expected.toDate = rows[count - 1].date;
    assert.deepEqual(frame.changes, expected);
    for (const event of frame.changes.events.filter(item => item.kind === 'centers')) {
      counts.set(event.action, (counts.get(event.action) || 0) + 1);
      assert.equal(event.label, '线段区域');
      assert.ok(event.after?.mayRepaint);
    }
  }
  assert.ok(counts.get('added') > 0, 'nonempty frame must announce the actual new region');
  assert.ok(counts.get('extended') > 0, 'new ready members must extend the existing region');
  const jumps = [rows.length, 170, 40, 230, 170, rows.length];
  for (const count of jumps) {
    const frame = buildChanFrame(rows, count, context);
    const expected = compareChanFrames(independent(count - 1), independent(count));
    assert.deepEqual(frame.changes.events, expected.events);
    assert.deepEqual(frame.changes.counts, expected.counts);
    assert.equal(frame.changes.fromDate, rows[count - 2].date);
  }
});

test('center comparison separately reports added, extended, revised, evidence and removed with before/after payloads', () => {
  const base = structuredClone(pipeline(rows, rows.length).study.centers[0]);
  const frame = centers => ({ status: 'ready', centers, fractals: [], strokes: [], segments: [], zones: [] });
  const changed = change => ({ ...structuredClone(base), ...change });
  // These are controlled revisions of a genuinely calculated region, to test
  // diff serialization, not claims that every branch occurs in this OHLC path.
  const cases = [
    ['added', [], [base]],
    ['extended', [base], [changed({ toIndex: base.toIndex + 1 })]],
    ['revised', [base], [changed({ high: base.high + 0.125 })]],
    ['evidence', [base], [changed({ evidenceIndex: base.evidenceIndex + 1, evidenceAt: '2026-01-01' })]],
    ['evidence', [base], [changed({ outerLow: base.outerLow - 1 })]],
    ['evidence', [base], [changed({ outerHigh: base.outerHigh + 1 })]],
    ['evidence', [base], [changed({ state: 'awaiting_return' })]],
    ['evidence', [base], [changed({ events: [...base.events, { kind: 'boundary_touch', atIndex: base.toIndex }] })]],
    ['removed', [base], []],
  ];
  for (const [action, before, after] of cases) {
    const result = compareChanFrames(frame(before), frame(after));
    assert.equal(result.events.length, 1);
    assert.equal(result.events[0].kind, 'centers');
    assert.equal(result.events[0].action, action);
    assert.deepEqual(result.counts, { added: 0, removed: 0, extended: 0, revised: 0, evidence: 0, [action]: 1 });
    assert.equal(result.events[0].before === null, before.length === 0);
    assert.equal(result.events[0].after === null, after.length === 0);
    if (before.length) {
      assert.equal(result.events[0].before.low, before[0].low);
      assert.equal(result.events[0].before.eventCount, before[0].events.length);
      assert.equal(result.events[0].before.outerLow, before[0].outerLow);
      assert.equal(result.events[0].before.outerHigh, before[0].outerHigh);
    }
    if (after.length) {
      assert.equal(result.events[0].after.state, after[0].state);
      assert.equal(result.events[0].after.evidenceAt, after[0].evidenceAt);
      assert.equal(result.events[0].after.outerLow, after[0].outerLow);
      assert.equal(result.events[0].after.outerHigh, after[0].outerHigh);
    }
  }
  assert.deepEqual(compareChanFrames(frame([base]), frame([structuredClone(base)])).events, []);
});
