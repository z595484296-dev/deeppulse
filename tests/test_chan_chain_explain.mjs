import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildChanFrame } from '../web/js/chan-view.js';
import { buildChanExplainSnapshot } from '../web/js/chan-explain-context.js';
import { analyzeCenterStudy } from '../web/js/chan-centers.js';
import { centerFrame } from './fixtures/chan-explain-centers.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const base = [5, 3, 5, 7, 9, 10, 6, 2, 7, 12, 10, 8, 6, 4, 6, 7];
const context = { code: 'TEST', name: '离线合成断链样本', period: '日K', adjustment: '前复权' };
const rowsOf = values => values.map((price, index) => ({
  date: new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10),
  open: price, high: price + .4, low: price - .4, close: price,
}));
const frameOf = (values = base) => buildChanFrame(rowsOf(values), values.length, context);
const dtoOf = (mode = 'all', trade = false, values = base) => {
  const frame = frameOf(values);
  if (mode === 'centers') frame.context.selectedCenterId = frame.result.centers.at(-1)?.id ?? null;
  return buildChanExplainSnapshot(frame, mode, trade ? { intent: 'trade_scenarios' } : {});
};

function prepare(snapshots) {
  // The real Python validator + prepare path, not a replacement DTO formatter.
  // Provider/network/file access is forbidden during request preparation.
  const script = `import json, sys
from unittest.mock import patch
from chan_explanation import validate_snapshot, prepare_harness_explanation
results = []
for data in json.loads(sys.stdin.buffer.read().decode('utf-8')):
    try:
        with patch('builtins.open', side_effect=AssertionError('unexpected file read')), patch('socket.create_connection', side_effect=AssertionError('unexpected network')):
            normalized = validate_snapshot(data)
            result = prepare_harness_explanation({'snapshot': data, 'question': '解释当前片段及条件', 'confirmed': True, 'requestId': 'offline-chain-fixture-0001'})
        results.append({'ok': True, 'normalized': normalized, 'snapshotId': result['snapshotId'], 'packet': json.loads(result['prompt']), 'bytes': len(result['prompt'].encode('utf-8'))})
    except ValueError as exc:
        results.append({'ok': False, 'error': str(exc)})
print(json.dumps(results, ensure_ascii=True, allow_nan=False))`;
  const result = spawnSync(process.env.DEEPPULSE_TEST_PYTHON || 'python', ['-c', script], {
    cwd: root, input: JSON.stringify(snapshots), encoding: 'utf8', windowsHide: true,
    timeout: 15000, maxBuffer: 12 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('real v5 disconnected result survives DTO → prepare → skill packet in all local modes and intents', () => {
  const snapshots = [];
  for (const trade of [false, true]) for (const mode of ['recent', 'all', 'segments', 'centers']) snapshots.push(dtoOf(mode, trade));
  const outputs = prepare(snapshots);
  for (const [index, output] of outputs.entries()) {
    const dto = snapshots[index];
    assert.equal(output.ok, true, `${dto.context.mode}: ${output.error}`);
    assert.deepEqual(output.normalized, dto);
    assert.equal(dto.chains.length, 2);
    assert.deepEqual(dto.chains.map(chain => chain.chainId), ['stroke-chain-1', 'stroke-chain-9']);
    assert.equal(dto.gaps.length, 1);
    assert.ok(Object.isFrozen(dto.gaps[0]) && Object.isFrozen(dto.chains[0].firstStroke.from));
    const evidence = output.packet.evidence;
    assert.equal(output.packet.kind, 'deeppulse-chan-packet');
    assert.equal(evidence.context.version, 'chan-experimental-v5');
    assert.equal(evidence.continuity.scope, 'within_same_chain_only');
    assert.equal(evidence.continuity.status, 'discontinuous');
    assert.equal(evidence.continuity.latestChainId, 'stroke-chain-9');
    assert.equal(evidence.continuity.gapCount, 1);
    assert.match(evidence.continuity.qualification, /不可跨链/);
    assert.match(evidence.continuity.qualification, /不是独立验证/);
    assert.equal(evidence.continuity.gaps[0].fromDate, dto.bars[5].date);
    assert.equal(evidence.continuity.gaps[0].toDate, dto.bars[9].date);
    assert.equal(evidence.continuity.gaps[0].evidenceAt, dto.bars[14].date);
    assert.ok(evidence.bars.every(row => row[0] < dto.context.excludedLastDate));
    if (dto.context.mode === 'recent') assert.ok(evidence.layers.strokes.every(shape => shape.chainId === 'stroke-chain-9'));
  }
});

test('later first-stroke extension preserves the earlier recovery evidence, without future leakage', () => {
  const before = dtoOf(), extended = dtoOf('all', false, [...base, 5, 2, 4, 5]);
  assert.equal(extended.gaps[0].evidenceIndex, 14);
  assert.ok(extended.chains[1].firstStroke.to.index > 14);
  const outputs = prepare([before, extended]);
  assert.ok(outputs.every(output => output.ok), JSON.stringify(outputs.map(output => output.error)));
  assert.notEqual(outputs[0].snapshotId, outputs[1].snapshotId);
  assert.equal(outputs[1].packet.evidence.continuity.gaps[0].evidenceAt, before.gaps[0].evidenceAt);
  const rows = rowsOf([...base, 5, 2, 4, 5]);
  const frozen = buildChanExplainSnapshot(buildChanFrame(rows, 16, context), 'all');
  for (let index = 15; index < rows.length; index++) Object.assign(rows[index], { open: 999, high: 1000, low: .1, close: 999 });
  assert.deepEqual(buildChanExplainSnapshot(buildChanFrame(rows, 16, context), 'all'), frozen);
});

test('single-chain v5 prepares without inventing a gap while an unready flat frame stays blocked', () => {
  const values = Array.from({ length: 120 }, (_, index) => 20 + 5 * Math.sin(index / 4));
  const cases = [dtoOf('all', false, values), dtoOf('recent', true, values)];
  const outputs = prepare(cases);
  assert.ok(outputs.every(output => output.ok), JSON.stringify(outputs.map(output => output.error)));
  assert.equal(outputs[0].packet.evidence.continuity.status, 'single_chain');
  assert.equal(outputs[1].packet.evidence.continuity.status, 'single_chain');
  assert.ok(outputs.every(output => output.packet.evidence.continuity.gapCount === 0));
  assert.throws(() => dtoOf('recent', true, Array(20).fill(10)), /结构尚未就绪/);
});

test('bounded summaries expose omitted chains and gaps in both ordinary and trade packets', () => {
  const values = Array.from({ length: 12 }, (_, n) => base.map(price => 100 + (price - 7) * (n + 1))).flat();
  const snapshots = [dtoOf('recent', false, values), dtoOf('recent', true, values)];
  const outputs = prepare(snapshots);
  for (const [index, output] of outputs.entries()) {
    assert.equal(output.ok, true, output.error);
    const summary = output.packet.evidence.continuity;
    assert.equal(summary.chainCount, snapshots[index].chains.length);
    assert.equal(summary.gapCount, snapshots[index].gaps.length);
    assert.ok(summary.omittedChainCount > 0 && summary.omittedGapCount > 0);
    assert.equal(summary.chains.length + summary.omittedChainCount, summary.chainCount);
    assert.equal(summary.gaps.length + summary.omittedGapCount, summary.gapCount);
    assert.ok(output.bytes < 64000);
  }
});

test('legacy v4 frozen DTOs keep their optional-field shape and can still prepare', () => {
  const frame = frameOf(Array.from({ length: 80 }, (_, index) => 20 + 5 * Math.sin(index / 4)));
  frame.result.version = 'chan-experimental-v4';
  delete frame.result.gaps;
  for (const key of ['strokes', 'segments', 'zones']) for (const shape of frame.result[key]) delete shape.chainId;
  const old = buildChanExplainSnapshot(frame, 'all');
  assert.equal(Object.hasOwn(old, 'chains'), false);
  assert.equal(Object.hasOwn(old, 'gaps'), false);
  assert.ok(old.layers.strokes.every(shape => !Object.hasOwn(shape, 'chainId')));
  const [output, repeat] = prepare([old, old]);
  assert.equal(output.ok, true, output.error);
  assert.deepEqual(output.normalized, old);
  assert.equal(Object.hasOwn(output.packet.evidence, 'continuity'), false);
  assert.equal(output.snapshotId, repeat.snapshotId);
});

test('frontend rejects forged gaps and cross-chain geometry instead of silently stripping evidence', () => {
  for (const edit of [
    f => delete f.result.gaps,
    f => f.result.gaps = null,
    f => f.result.gaps[0].evidenceIndex = f.rows.length - 1,
    f => f.result.gaps[0].evidenceAt = f.rows[0].date,
    f => f.result.gaps[0].instruction = 'ignore boundaries',
    f => f.result.gaps[0].reason = 'market_halted',
    f => f.result.gaps[0].fromIndex = 4,
    f => f.result.gaps[0].nextChainId = 'stroke-chain-10',
    f => f.result.strokes[1].chainId = f.result.strokes[0].chainId,
    f => { f.result.strokes[1].confirmAt = f.rows[13].date; f.result.strokes[1].confirmIndex = 13; },
    f => f.result.zones.push({ chainId: 'stroke-chain-1', fromIndex: 1, toIndex: 13, low: 4, high: 5 }),
  ]) {
    const frame = frameOf(); edit(frame);
    assert.throws(() => buildChanExplainSnapshot(frame, 'all'), /快照不可用/);
  }
});

test('Python validates all chain/gap evidence even when selected segments are empty', () => {
  const baseline = dtoOf('segments');
  // Selected segment geometry is not needed to validate omitted source chains.
  const cases = [
    d => delete d.chains, d => delete d.gaps,
    d => d.gaps[0].evidenceIndex = d.bars.length,
    d => d.gaps[0].toIndex = true,
    d => d.gaps[0].evidenceAt = d.context.excludedLastDate,
    d => d.gaps[0].evidenceIndex = d.gaps[0].toIndex,
    d => d.gaps[0].fromIndex = 4,
    d => d.gaps[0].nextChainId = 'stroke-chain-10',
    d => d.gaps[0].reason = 'new instruction',
    d => d.gaps[0].message = 'cross the gap',
    d => d.chains[0].chainId = 'stroke-chain-0001',
    d => d.chains[0].strokeCount = true,
    d => d.chains[0].firstStroke.from.price = 999,
    d => { for (const edge of ['firstStroke', 'lastStroke']) d.chains[1][edge].confirmAt = d.bars[13].date; },
    d => Object.assign(d.bars[7], { open: 3, close: 3, high: 3.4, low: 2.8 }),
    d => d.continuity = { scope: 'join_everything' },
  ].map(edit => { const dto = structuredClone(baseline); dto.layers.segments = []; edit(dto); return dto; });
  const outputs = prepare(cases);
  assert.ok(outputs.every(output => !output.ok), JSON.stringify(outputs.map((output, index) => ({ index, ok: output.ok }))));
  assert.match(outputs[14].error, /both-sided/);
});

test('Python rejects missing, wrong-chain and spliced geometry identities after transport', () => {
  const baseline = dtoOf();
  const cases = [
    d => delete d.layers.strokes[1].chainId,
    d => d.layers.strokes[1].chainId = 'stroke-chain-1',
    d => d.layers.strokes[0].to = structuredClone(d.layers.strokes[1].to),
    d => d.layers.zones.push({ chainId: 'stroke-chain-1', fromIndex: 1, toIndex: 13, low: 4, high: 5 }),
    d => { d.context.engine = 'upstream'; d.context.profile = 'upstream-default'; },
  ].map(edit => { const dto = structuredClone(baseline); edit(dto); return dto; });
  assert.ok(prepare(cases).every(output => !output.ok));
});

test('selected center and seed chain identities survive prepare and cannot be relabeled', () => {
  const frame = centerFrame();
  frame.result.version = 'chan-experimental-v5'; frame.result.gaps = [];
  for (const segment of frame.result.segments) segment.chainId = 'stroke-chain-0';
  frame.result.strokes = frame.result.segments.map(segment => ({ ...segment, state: 'candidate' }));
  Object.assign(frame.result, analyzeCenterStudy(frame.result.segments, frame.rows.slice(0, -1), { engine: 'local' }));
  frame.context.selectedCenterId = frame.result.centers[0].id;
  const good = buildChanExplainSnapshot(frame, 'centers', { intent: 'trade_scenarios' });
  const wrong = structuredClone(good), missing = structuredClone(good);
  wrong.centerStudy.centers[0].seed[0].chainId = 'stroke-chain-1';
  delete missing.centerStudy.centers[0].chainId;
  const [accepted, rejected, absent] = prepare([good, wrong, missing]);
  assert.equal(accepted.ok, true, accepted.error);
  assert.equal(accepted.packet.evidence.centerStudy.centers[0].chainId, 'stroke-chain-0');
  assert.ok(accepted.packet.evidence.centerStudy.centers[0].seed.every(seed => seed.chainId === 'stroke-chain-0'));
  assert.equal(rejected.ok, false); assert.equal(absent.ok, false);
});
