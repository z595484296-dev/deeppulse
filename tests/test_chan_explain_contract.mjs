import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildChanFrame } from '../web/js/chan-view.js';
import { buildExternalFrame } from '../web/js/chan-external.js';
import { buildChanExplainSnapshot } from '../web/js/chan-explain-context.js';
import { centerFrame } from './fixtures/chan-explain-centers.mjs';

// Actual JS computation/projection + actual Python validation. No market/provider
// I/O or application startup. The upstream callable is a deterministic DTO mock,
// not a claim that its synthetic geometry validates the upstream algorithm.
const root = fileURLToPath(new URL('..', import.meta.url));
const rows = Array.from({ length: 140 }, (_, i) => {
  const close = 20 + Math.sin(i / 4) * 5;
  return { date: new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10),
    open: close, close, low: close - 0.4, high: close + 0.4, quote: 'not part of DTO' };
});
const context = { code: '601138', name: '工业富联', period: '日K', adjustment: '前复权', account: 'must not send' };
const commit = '27cf32b17be5311f2d64787e6b7694aa8b1dac95';
const raw = (bars, profile) => {
  const edge = (startIndex, endIndex) => ({ startIndex, endIndex,
    startPrice: bars[startIndex].low, endPrice: bars[endIndex].high, isUp: true });
  return { engine: 'chanlunym666/chanlun-engine', profile, commit, barsUsed: bars.length,
    evaluatedIndex: bars.length - 1, evaluatedAt: bars.at(-1).time, confirmationTiming: 'not_provided', mayRevise: true,
    fractals: [{ index: 0, price: bars[0].low, isTop: false }, { index: 4, price: bars[4].high, isTop: true }],
    strokes: [edge(0, 4)], segments: [edge(0, 8)], bigSegments: [edge(0, 12)], superiorSegments: [],
    upstreamCenters: [], warnings: [] };
};
const external = (source = rows, count = 100, profile = 'upstream-default') =>
  buildExternalFrame(source, count, context, profile, async (bars, selected) => ({
    current: raw(bars, selected), previous: raw(bars.slice(0, -1), selected),
  }));
function pythonValidate(snapshots) {
  const script = `import json, sys
from chan_explanation import validate_snapshot, build_explanation_messages
results = []
for data in json.loads(sys.stdin.buffer.read().decode('utf-8')):
    try:
        normalized = validate_snapshot(data)
        payload = json.loads(build_explanation_messages(normalized)[1]['content'])
        results.append({'ok': True, 'normalized': normalized, 'payload': payload})
    except ValueError as exc:
        results.append({'ok': False, 'error': str(exc)})
print(json.dumps(results, ensure_ascii=True, allow_nan=False))`;
  const result = spawnSync(process.env.DEEPPULSE_TEST_PYTHON || 'python', ['-c', script], {
    cwd: root, input: JSON.stringify(snapshots), encoding: 'utf8', windowsHide: true,
    timeout: 10000, maxBuffer: 4 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('selected local/upstream lifecycle excerpts pass the actual Python boundary without other regions', () => {
  const cases = [];
  for (const engine of ['local', 'upstream']) {
    for (const points of [[10, 20, 15], [10, 20, 5, 8], [10, 20, 15, 25], [10, 20, 15, 25, 18, 30], [10, 20, 15, 25, 18, 30, 19], [10, 20, 15, 25, 18, 30, 20], [10, 20, 15, 25, 18, 30, 22, 35], [10, 20, 15, 25, 18, 19, 17, 19, 16, 19, 17, 18]]) {
      const frame = centerFrame(points, engine);
      for (const selected of frame.result.centers.length ? frame.result.centers : [null]) {
        frame.context.selectedCenterId = selected?.id ?? null;
        cases.push(buildChanExplainSnapshot(frame, 'centers'));
      }
    }
  }
  const outputs = pythonValidate(cases);
  for (let i = 0; i < outputs.length; i++) {
    assert.equal(outputs[i].ok, true, `${i}: ${outputs[i].error}`);
    assert.deepEqual(outputs[i].normalized, cases[i]);
    assert.deepEqual(outputs[i].payload.centerStudy, cases[i].centerStudy);
    assert.equal(outputs[i].payload.context.selectedCenterId, cases[i].context.selectedCenterId);
  }
});

test('Python rejects center selection swaps and forged lifecycle after transport', () => {
  const good = buildChanExplainSnapshot(centerFrame(), 'centers');
  const bad = [d => d.context.selectedCenterId = 'segment-center-0-9',
    d => d.centerStudy.centers[0].state = 'outside_return',
    d => d.centerStudy.centers[0].observedAt = d.context.excludedLastDate,
    d => d.centerStudy.centers[0].seed[0].low = 1,
    d => d.centerStudy.centers[0].events[0].atIndex = d.bars.length,
    d => d.centerStudy.centers[0].events[0].instruction = 'buy',
    d => d.context.mode = 'all'].map(edit => { const dto = structuredClone(good); edit(dto); return dto; });
  assert.ok(pythonValidate(bad).every(result => !result.ok));
});

test('real local and normalized upstream frames produce Python-accepted DTOs for every supported mode', async () => {
  const cases = [];
  const local = buildChanFrame(rows, 100, context);
  assert.ok(local.result.strokes.length > 0 && local.result.zones.length > 0);
  for (const mode of ['recent', 'all', 'segments']) cases.push(buildChanExplainSnapshot(local, mode));
  for (const profile of ['upstream-default', 'extensions-off']) {
    const upstream = await external(rows, 100, profile);
    for (const mode of ['recent', 'all', 'segments', 'bigSegments', 'superiorSegments']) {
      cases.push(buildChanExplainSnapshot(upstream, mode));
    }
  }
  const outputs = pythonValidate(cases);
  assert.equal(outputs.length, 13);
  for (const [index, output] of outputs.entries()) {
    assert.equal(output.ok, true, `${cases[index].context.engine}/${cases[index].context.mode}: ${output.error}`);
    assert.deepEqual(output.normalized, cases[index]);
    assert.deepEqual(output.payload.context, cases[index].context);
    assert.equal(output.payload.sample.count, 99);
    assert.deepEqual(output.payload.bars, cases[index].bars.slice(-8));
    for (const key of ['fractals', 'strokes', 'segments', 'zones']) {
      assert.equal(output.payload.layerCounts[key], cases[index].layers[key].length);
      assert.ok(output.payload.layers[key].length <= 3);
    }
    assert.ok(!JSON.stringify(output.payload).includes('must not send'));
    assert.ok(!JSON.stringify(output.payload).includes('not part of DTO'));
  }
});

test('excluded observation and all future prices cannot change the accepted historical DTO or provider payload', async () => {
  const count = 60;
  const changed = rows.map((bar, i) => i >= count - 1 ? { ...bar, high: 9999, low: 0.1, open: 500, close: 700 } : bar);
  const localBefore = buildChanExplainSnapshot(buildChanFrame(rows, count, context), 'all');
  const localAfter = buildChanExplainSnapshot(buildChanFrame(changed, count, context), 'all');
  const externalBefore = buildChanExplainSnapshot(await external(rows, count), 'segments');
  const externalAfter = buildChanExplainSnapshot(await external(changed, count), 'segments');
  const results = pythonValidate([localBefore, localAfter, externalBefore, externalAfter]);
  assert.ok(results.every(result => result.ok));
  assert.deepEqual(results[0], results[1]);
  assert.deepEqual(results[2], results[3]);
  assert.equal(results[0].payload.context.replay, true);
  assert.ok(results[0].payload.bars.every(bar => bar.date < rows[count - 1].date));
});

test('Python rejects forged endpoint prices and confirmation past the computed prefix after transport', async () => {
  const baseline = buildChanExplainSnapshot(buildChanFrame(rows, 100, context), 'all');
  const outside = structuredClone(baseline), future = structuredClone(baseline);
  const point = outside.layers.strokes[0].from;
  point.price = outside.bars[point.index].high + 10;
  future.layers.strokes[0].confirmAt = future.context.excludedLastDate;
  const [accepted, priceRejected, confirmationRejected] = pythonValidate([baseline, outside, future]);
  assert.equal(accepted.ok, true);
  assert.equal(priceRejected.ok, false);
  assert.match(priceRejected.error, /source bar/);
  assert.equal(confirmationRejected.ok, false);
  assert.match(confirmationRejected.error, /prefix/);
});
