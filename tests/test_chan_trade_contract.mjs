import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { centerFrame } from './fixtures/chan-explain-centers.mjs';
import { buildChanExplainSnapshot } from '../web/js/chan-explain-context.js';
const root = fileURLToPath(new URL('..', import.meta.url));

test('trade intent needs explicit entry options, not page context or ordinary question data', () => {
  const frame = centerFrame();
  frame.context.intent = 'trade_scenarios';
  const ordinary = buildChanExplainSnapshot(frame, 'centers');
  assert.equal(Object.hasOwn(ordinary.context, 'intent'), false);
  const trade = buildChanExplainSnapshot(frame, 'centers', { intent: 'trade_scenarios' });
  assert.equal(trade.context.intent, 'trade_scenarios');
  assert.deepEqual(trade.centerStudy, ordinary.centerStudy);
  assert.deepEqual(trade.bars, ordinary.bars);
  assert.ok(Object.isFrozen(trade.context));
  for (const intent of ['automatic', 'trade', '', null, true, {}]) {
    assert.throws(() => buildChanExplainSnapshot(frame, 'centers', { intent }), /未知研究意图/);
  }
});

test('decomposition reaches actual Python preparation for both intentions and unknown upstream clocks', () => {
  const cases = [];
  for (const engine of ['local', 'upstream']) for (const points of [[10,20,15,25,18,30,22,35], [10,20,15,25,22,30,24]]) {
    const frame = centerFrame(points, engine);
    for (const selected of frame.result.centers) for (const intent of [undefined, 'trade_scenarios']) {
      frame.context.selectedCenterId = selected.id;
      cases.push(buildChanExplainSnapshot(frame, 'centers', { intent }));
    }
  }
  const run = spawnSync('python', ['-c', `import json,sys
from chan_explanation import validate_snapshot,build_explanation_messages
print(json.dumps([{'normalized':validate_snapshot(d),'payload':json.loads(build_explanation_messages(d)[1]['content'])} for d in json.load(sys.stdin)],ensure_ascii=False))`],
  { cwd: root, input: JSON.stringify(cases), encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  assert.equal(run.status, 0, run.stderr);
  for (const [i, output] of JSON.parse(run.stdout).entries()) {
    assert.deepEqual(output.normalized, cases[i]);
    assert.deepEqual(output.payload.centerStudy.decomposition, cases[i].centerStudy.decomposition);
  }
});

test('forged or missing decomposition cannot be frozen; only bounded counts leave the chart', () => {
  const frame = centerFrame();
  const dto = buildChanExplainSnapshot(frame, 'centers', { intent: 'trade_scenarios' });
  assert.equal(dto.centerStudy.decomposition.sharedEvidenceCount, 2);
  assert.equal(dto.centerStudy.decomposition.readyForRecursion, false);
  assert.equal(Object.hasOwn(dto.centerStudy.decomposition, 'units'), false);
  frame.result.decomposition.conflicts = [];
  assert.throws(() => buildChanExplainSnapshot(frame, 'centers'), /不匹配/);
  delete frame.result.decomposition;
  assert.throws(() => buildChanExplainSnapshot(frame, 'centers'), /分解检查/);
});
