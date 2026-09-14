import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildChanExplainSnapshot } from '../web/js/chan-explain-context.js';
import { chanExplainHtml } from '../web/js/chan-explain-view.js';
import { normalizeExternalResult } from '../web/js/chan-external.js';
const root = fileURLToPath(new URL('..', import.meta.url));
const version = '27cf32b17be5311f2d64787e6b7694aa8b1dac95';
function frame(kind = 'second_buy') {
  const rows = Array.from({ length: 121 }, (_, index) => ({
    date: new Date(Date.UTC(2025, 0, index + 1)).toISOString().slice(0, 10),
    open: 100, close: 100, high: 110, low: 90,
  }));
  const sell = kind.endsWith('sell'), third = kind.startsWith('third');
  rows[8] = { ...rows[8], open: sell ? 80 : 120, close: sell ? 80 : 120, low: sell ? 78 : 118, high: sell ? 82 : 122 };
  const marker = { id: `author-${kind}-8-${third ? 0 : 'none'}`, kind, side: sell ? 'sell' : 'buy', index: 8,
    date: rows[8].date, price: third ? sell ? 82 : 118 : sell ? 80 : 120,
    priceBasis: third ? sell ? 'bar_high' : 'bar_low' : 'stroke_endpoint', parentCenterIndex: third ? 0 : null,
    parentSupIndex: third ? 0 : null, filterApplied: false, observedAt: rows.at(-2).date, confirmationAt: null, mayRevise: true,
    center: third ? { fromIndex: 1, toIndex: 6, low: 95, high: 105, construction: 'reverse_pair_overlap' } : null };
  return { rows, result: { status: 'ready', engine: 'upstream', profile: 'upstream-default', version,
    excludedLastDate: rows.at(-1).date, fractals: [], strokes: [], segments: [], zones: [],
    markerSchemaVersion: 1, authorMarkers: [marker] },
    context: { code: 'DEMO', name: '合成合同样本', period: '日K', adjustment: '不复权', replay: true,
      firstDate: rows[0].date, evaluatedDate: rows.at(-2).date, selectedMarkerId: marker.id } };
}
function python(cases) {
  const run = spawnSync('python', ['-c', `import json,sys
from chan_explanation import validate_snapshot,build_explanation_messages,prepare_harness_explanation
out=[]
for d in json.load(sys.stdin):
 m=build_explanation_messages(d)
 p=prepare_harness_explanation({'snapshot':d,'question':'解释选中点','confirmed':True,'requestId':'author-marker-test-001'})
 out.append({'normalized':validate_snapshot(d),'system':m[0]['content'],'payload':json.loads(m[1]['content']),'hash':p['snapshotId']})
print(json.dumps(out,ensure_ascii=False))`], { cwd: root, input: JSON.stringify(cases), encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}
test('four author types and both intents freeze only the selected point and reach real Python', () => {
  const cases = [];
  for (const kind of ['second_buy', 'second_sell', 'third_buy', 'third_sell']) for (const intent of [undefined, 'trade_scenarios']) {
    const f = frame(kind), before = structuredClone(f);
    const dto = buildChanExplainSnapshot(f, 'author-points', { intent });
    assert.deepEqual(f, before);
    assert.ok(Object.isFrozen(dto.markerStudy.markers[0]));
    assert.deepEqual(dto.markerStudy.markers, f.result.authorMarkers);
    assert.deepEqual(dto.layers, { fractals: [], strokes: [], segments: [], zones: [] });
    cases.push(dto);
  }
  const outputs = python(cases);
  for (const [i, output] of outputs.entries()) {
    assert.deepEqual(output.normalized, cases[i]);
    assert.equal(output.payload.markerStudy.markers[0].confirmationAt, null);
    assert.equal(output.payload.bars.length, cases[i].context.intent ? 90 : 8);
    assert.ok(output.system.includes('普通解释允许解释这个已提供候选'));
    assert.ok(!output.system.includes('没有背驰或买卖点计算。'));
    const center = cases[i].markerStudy.markers[0].center;
    if (center) assert.deepEqual(output.payload.markerStudy.markers[0].center.geometryDates,
      { from: cases[i].bars[1].date, to: cases[i].bars[6].date });
  }
  assert.notEqual(outputs[0].hash, outputs[1].hash);
});
test('withdrawn selection, missing protocol, local engine and fabricated clocks fail before sending', () => {
  const edits = [f => f.result.authorMarkers = [], f => delete f.result.markerSchemaVersion,
    f => f.result.engine = 'local', f => f.result.authorMarkers[0].confirmationAt = f.rows[8].date,
    f => f.context.selectedMarkerId = 'author-second_buy-9-none', f => f.result.authorMarkers.push(f.result.authorMarkers[0]),
    f => f.result.authorMarkers[0].observedAt = f.rows[8].date, f => f.result.authorMarkers[0].price = 999,
    f => f.result.authorMarkers[0].index = f.rows.length - 1, f => f.result.authorMarkers[0].parentSupIndex = 0,
    f => f.result.authorMarkers[0].filterApplied = true];
  for (const edit of edits) { const f = frame(); edit(f); assert.throws(() => buildChanExplainSnapshot(f, 'author-points')); }
  for (const edit of [m => m.priceBasis = 'stroke_endpoint', m => m.center = null,
    m => m.parentSupIndex = null, m => m.center.toIndex = m.index, m => m.center.high = m.price]) {
    const f = frame('third_buy'); edit(f.result.authorMarkers[0]); assert.throws(() => buildChanExplainSnapshot(f, 'author-points'));
  }
});
test('successful empty collection is explainable but cannot be disguised as a missing calculation', () => {
  const f = frame(); f.result.authorMarkers = []; f.context.selectedMarkerId = null;
  const dto = buildChanExplainSnapshot(f, 'author-points');
  assert.equal(python([dto])[0].payload.markerStudy.markers.length, 0);
  delete f.result.markerSchemaVersion;
  assert.throws(() => buildChanExplainSnapshot(f, 'author-points'));
});
test('preview names the exact author point, not zero generic layers; model inference remains separate', () => {
  const dto = buildChanExplainSnapshot(frame('third_buy'), 'author-points', { intent: 'trade_scenarios' });
  const html = chanExplainHtml({ snapshot: dto, stage: 'preview', question: '解释', provider: {} });
  for (const text of ['作者候选点', '三买候选', '118', '2025-01-09', '95 — 105', '首次可知时点未知', '只比较回试终点', '确认发送这份快照']) assert.ok(html.includes(text), text);
  assert.ok(!html.includes('这个视图尚无结构输出'));
  const ordinary = buildChanExplainSnapshot(frame(), 'recent');
  assert.ok(!Object.hasOwn(ordinary, 'markerStudy'));
  assert.ok(!Object.hasOwn(ordinary.context, 'selectedMarkerId'));
});
test('real built pipeline nonempty marker survives external normalize, selected freeze and Python prompt', () => {
  const run = spawnSync('python', ['-c', `import json,math
from datetime import date,timedelta
from chan_engine import calculate
bars=[]
for i in range(2000):
 p=60+8*math.sin(i*.11)+2*math.sin(i*.8)
 bars.append({'time':(date(2020,1,1)+timedelta(days=i)).isoformat(),'open':p,'high':p+1,'low':p-1,'close':p})
print(json.dumps({'rows':[{'date':b['time'],**{k:b[k] for k in ('open','high','low','close')}} for b in bars],'raw':calculate(bars)}))`], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const { rows, raw } = JSON.parse(run.stdout);
  const result = normalizeExternalResult(raw, rows, 'upstream-default');
  const tailDate = new Date(Date.parse(rows.at(-1).date) + 86400000).toISOString().slice(0,10);
  result.excludedLastDate = tailDate;
  const f = { rows: [...rows, { ...rows.at(-1), date: tailDate }], result,
    context: { code: 'DEMO', name: '全链合成样本', period: '日K', adjustment: '不复权', replay: true,
      firstDate: rows[0].date, evaluatedDate: rows.at(-1).date, selectedMarkerId: result.authorMarkers[0].id } };
  const dto = buildChanExplainSnapshot(f, 'author-points', { intent: 'trade_scenarios' });
  const output = python([dto])[0];
  assert.equal(output.payload.markerStudy.markers[0].kind, 'second_buy');
  assert.equal(output.payload.markerStudy.markers[0].index, 1757);
  assert.equal(output.payload.markerStudy.markers[0].price, raw.authorMarkers[0].price);
});
