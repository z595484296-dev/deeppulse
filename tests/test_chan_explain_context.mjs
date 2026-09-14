import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChanExplainSnapshot } from '../web/js/chan-explain-context.js';
import { buildChanFrame, selectChanLayers } from '../web/js/chan-view.js';
import { buildExternalFrame } from '../web/js/chan-external.js';
import { centerFrame } from './fixtures/chan-explain-centers.mjs';

const rows = Array.from({ length: 120 }, (_, i) => {
  const close = 20 + Math.sin(i / 4) * 5;
  return { date: new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10),
    open: close, close, low: close - .4, high: close + .4, volume: 100, account: 'do not forward' };
});
const context = { code: '601138', name: '工业富联', period: '日K', adjustment: '前复权', account: 'secret', quote: { price: 999 }, prompt: 'injected' };
const local = (count = 100) => buildChanFrame(rows, count, context);

test('data warning is optional, explicitly whitelisted, detached and frozen', () => {
  assert.equal(Object.hasOwn(buildChanExplainSnapshot(local()).context, 'dataWarning'), false);
  const frame = local();
  frame.context.dataWarning = '  来源连续性尚未核验；日期跨度不能直接判断缺失交易日。  ';
  frame.context.calendarGaps = [{ secret: 'never-forward-gap' }];
  const dto = buildChanExplainSnapshot(frame);
  assert.equal(dto.context.dataWarning, frame.context.dataWarning);
  assert.ok(Object.isFrozen(dto.context));
  assert.ok(!JSON.stringify(dto).includes('never-forward-gap'));
  frame.context.dataWarning = 'changed';
  assert.notEqual(dto.context.dataWarning, frame.context.dataWarning);
});

test('data warning rejects empty, non-text, multiline and overlong values', () => {
  for (const value of [undefined, null, true, {}, '', '  ', 'x'.repeat(301),
    'a\nb', 'a\rb', 'a\tb', 'a\u0000b', 'a\u0085b', 'a\u2028b', 'a\u2029b']) {
    const frame = local(); frame.context.dataWarning = value;
    assert.throws(() => buildChanExplainSnapshot(frame), undefined, String(value));
  }
  const frame = local(); frame.context.dataWarning = '字'.repeat(300);
  assert.equal(buildChanExplainSnapshot(frame).context.dataWarning.length, 300);
});
const commit = '27cf32b17be5311f2d64787e6b7694aa8b1dac95';
const raw = (bars, profile) => {
  const edge = (startIndex, endIndex) => ({ startIndex, endIndex,
    startPrice: bars[startIndex].low, endPrice: bars[endIndex].high, isUp: true });
  return { engine: 'chanlunym666/chanlun-engine', profile, commit, barsUsed: bars.length,
    evaluatedIndex: bars.length - 1, evaluatedAt: bars.at(-1).time, confirmationTiming: 'not_provided', mayRevise: true,
    fractals: [{ index: 0, price: bars[0].low, isTop: false }, { index: 4, price: bars[4].high, isTop: true }],
    strokes: [edge(0, 4)], segments: [edge(0, 8)], bigSegments: [edge(0, 12)], superiorSegments: [],
    upstreamCenters: [], warnings: ['do not forward instructions'] };
};
const external = (count = 100, source = rows) => buildExternalFrame(source, count, context, 'upstream-default', async (bars, profile) => ({ current: raw(bars, profile), previous: raw(bars.slice(0, -1), profile) }));

test('centers explains only the selected region, not the latest region or old zones', () => {
  const frame = centerFrame();
  assert.equal(frame.result.centers.length, 2);
  frame.context.selectedCenterId = frame.result.centers[0].id;
  frame.result.centers[0].account = 'never send';
  const dto = buildChanExplainSnapshot(frame, 'centers');
  assert.equal(dto.centerStudy.totalCount, 2);
  assert.equal(dto.centerStudy.centers.length, 1);
  assert.equal(dto.centerStudy.centers[0].id, frame.context.selectedCenterId);
  assert.equal(dto.centerStudy.centers[0].state, 'outside_return');
  assert.ok(Object.values(dto.layers).every(values => values.length === 0));
  assert.ok(!JSON.stringify(dto).includes('never send'));
  assert.ok(!Object.hasOwn(dto.centerStudy.centers[0], 'members'));
  assert.equal(dto.centerStudy.centers[0].seed.length, 3);
  assert.ok(Object.isFrozen(dto.centerStudy.centers[0].events));
  const old = buildChanExplainSnapshot(frame, 'all');
  assert.ok(!Object.hasOwn(old, 'centerStudy') && !Object.hasOwn(old.context, 'selectedCenterId'));
});

test('centers rejects a lost selection, stale lifecycle, future evidence and counterfeit states', () => {
  for (const edit of [f => f.context.selectedCenterId = null,
    f => f.context.selectedCenterId = 'segment-center-0-4999',
    f => f.result.centers.at(-1).state = 'permanently_confirmed',
    f => f.result.centers.at(-1).observedAt = f.rows.at(-1).date,
    f => f.result.centers.at(-1).evidenceIndex = 4999,
    f => f.result.centers.at(-1).low += 0.1]) {
    const frame = centerFrame(); edit(frame);
    assert.throws(() => buildChanExplainSnapshot(frame, 'centers'), /快照不可用/);
  }
});

test('empty centers remain empty and excluded observation never changes selected evidence', () => {
  const empty = centerFrame([10, 20, 15]);
  assert.equal(buildChanExplainSnapshot(empty, 'centers').centerStudy.centers.length, 0);
  const frame = centerFrame(), before = buildChanExplainSnapshot(frame, 'centers');
  Object.assign(frame.rows.at(-1), { open: 999, high: 1000, low: 0.1, close: 900 });
  assert.deepEqual(buildChanExplainSnapshot(frame, 'centers'), before);
  frame.result.centers.at(-1).events[0].kind = 'buy';
  assert.equal(before.centerStudy.centers[0].events[0].kind, 'formed');
});

test('real local frame projects only closed OHLC, owned context and selected layers', () => {
  const frame = local(), dto = buildChanExplainSnapshot(frame, 'recent');
  assert.equal(dto.schemaVersion, 1);
  assert.equal(dto.bars.length, 99);
  assert.equal(dto.bars.at(-1).date, frame.context.evaluatedDate);
  assert.ok(dto.bars.every(bar => bar.date !== frame.result.excludedLastDate));
  assert.deepEqual(Object.keys(dto).sort(), ['bars', 'chains', 'context', 'gaps', 'layers', 'schemaVersion']);
  assert.deepEqual(Object.keys(dto.bars[0]).sort(), ['close', 'date', 'high', 'low', 'open']);
  assert.deepEqual(Object.keys(dto.context).sort(), ['adjustment', 'code', 'engine', 'evaluatedDate', 'excludedLastDate', 'firstDate', 'mode', 'name', 'period', 'profile', 'replay', 'version']);
  assert.equal(dto.context.engine, 'local');
  assert.equal(dto.context.profile, 'local');
  assert.ok(dto.layers.strokes.length > 0);
  assert.ok(dto.layers.strokes.every(edge => edge.state === 'candidate'));
  const selected = selectChanLayers(frame.result, 'recent');
  for (const key of ['fractals', 'strokes', 'segments', 'zones']) assert.equal(dto.layers[key].length, (selected[key] || []).length);
  assert.ok(!JSON.stringify(dto).includes('do not forward') && !JSON.stringify(dto).includes('injected') && !JSON.stringify(dto).includes('secret'));
});

test('real replay and excluded-tail modifications cannot alter the DTO', async () => {
  const changed = rows.map((bar, i) => i >= 60 ? { ...bar, high: 9999, low: .1, close: 1000, open: 999 } : bar);
  assert.deepEqual(buildChanExplainSnapshot(buildChanFrame(changed, 60, context), 'all'), buildChanExplainSnapshot(local(60), 'all'));
  assert.deepEqual(buildChanExplainSnapshot(await external(60, changed), 'segments'), buildChanExplainSnapshot(await external(60), 'segments'));
  const tailChanged = structuredClone(await external(60));
  tailChanged.rows.at(-1).close = 987654;
  tailChanged.rows.at(-1).quote = 'future';
  assert.deepEqual(buildChanExplainSnapshot(tailChanged, 'segments'), buildChanExplainSnapshot(await external(60), 'segments'));
});

test('upstream selected level is normalized into segments, empty level never falls back', async () => {
  const frame = await external();
  for (const [mode, endIndex] of [['segments', 8], ['bigSegments', 12]]) {
    const dto = buildChanExplainSnapshot(frame, mode);
    assert.equal(dto.layers.segments[0].to.index, endIndex);
    assert.equal(dto.layers.strokes.length, 0);
    assert.equal(dto.layers.fractals.length, 0);
    assert.equal(dto.layers.zones.length, 0);
  }
  const empty = buildChanExplainSnapshot(frame, 'superiorSegments');
  assert.ok(Object.values(empty.layers).every(layer => layer.length === 0));
});

test('snapshot is deeply cloned and recursively frozen without freezing the source', async () => {
  const frame = await external(), dto = buildChanExplainSnapshot(frame, 'all');
  const saved = JSON.stringify(dto);
  frame.rows[0].close += .1;
  frame.result.strokes[0].from.price += .1;
  frame.context.name = 'changed';
  assert.equal(JSON.stringify(dto), saved);
  assert.ok(!Object.isFrozen(frame.rows[0]) && !Object.isFrozen(frame.result.strokes[0]));
  const walk = value => { assert.ok(Object.isFrozen(value)); for (const child of Object.values(value)) if (child && typeof child === 'object') walk(child); };
  walk(dto);
  assert.throws(() => { dto.layers.strokes[0].from.price = 0; }, TypeError);
});

test('point indices prefer edge indexes, reject conflicts and verify date against bars', async () => {
  const base = await external();
  const noNestedIndex = structuredClone(base);
  delete noNestedIndex.result.segments[0].from.index;
  assert.equal(buildChanExplainSnapshot(noNestedIndex, 'segments').layers.segments[0].from.index, 0);
  for (const edit of [frame => frame.result.segments[0].from.index = 1,
    frame => frame.result.segments[0].from.date = '2025-01-02',
    frame => frame.result.segments[0].toIndex = frame.rows.length - 1,
    frame => frame.result.segments[0].from.price = Infinity]) {
    const frame = structuredClone(base); edit(frame);
    assert.throws(() => buildChanExplainSnapshot(frame, 'segments'), /快照不可用/);
  }
});

test('no arbitrary fields or upstream confirmation claims are included in geometry', async () => {
  const frame = await external();
  frame.result.strokes[0].confirmAt = '2099-01-01';
  frame.result.strokes[0].from.instruction = { secret: 1 };
  frame.result.fractals[0].confirmAt = '2099-01-01';
  const dto = buildChanExplainSnapshot(frame, 'all');
  assert.deepEqual(Object.keys(dto.layers.strokes[0]).sort(), ['direction', 'from', 'state', 'to']);
  assert.deepEqual(Object.keys(dto.layers.strokes[0].from).sort(), ['date', 'index', 'price']);
  assert.deepEqual(Object.keys(dto.layers.fractals[0]).sort(), ['date', 'index', 'price', 'type']);
  assert.ok(!JSON.stringify(dto).includes('2099') && !JSON.stringify(dto).includes('instruction'));
});

test('ready state, supported modes, engine profiles and full context are mandatory', async () => {
  const base = local();
  for (const status of ['invalid', 'insufficient', undefined]) assert.throws(() => buildChanExplainSnapshot({ ...base, result: { ...base.result, status } }));
  for (const mode of ['off', 'unknown', 'bigSegments', 'superiorSegments']) assert.throws(() => buildChanExplainSnapshot(base, mode));
  for (const edit of [frame => frame.context.period = '1分钟', frame => frame.context.adjustment = 'qfq',
    frame => frame.context.replay = undefined, frame => frame.context.firstDate = '2025-01-02',
    frame => frame.context.evaluatedDate = frame.context.lastDate,
    frame => frame.result.excludedLastDate = '2099-01-01',
    frame => frame.result.engine = 'untrusted']) {
    const frame = structuredClone(base); edit(frame); assert.throws(() => buildChanExplainSnapshot(frame));
  }
  const upstream = await external(); upstream.result.profile = 'strict';
  assert.throws(() => buildChanExplainSnapshot(upstream));
});

test('closed bar bounds, ordering and price relationships are validated', () => {
  const base = local();
  for (const edit of [frame => frame.rows = frame.rows.slice(0, 2),
    frame => frame.rows = Array(5002).fill(frame.rows[0]),
    frame => frame.rows[1].date = frame.rows[0].date,
    frame => frame.rows[0].date = '2025-02-30',
    frame => frame.rows[0].low = 0,
    frame => frame.rows[0].open = 99999]) {
    const frame = structuredClone(base); edit(frame); assert.throws(() => buildChanExplainSnapshot(frame));
  }
});

test('exact closed-bar limits are accepted without including the excluded observation', () => {
  for (const count of [2, 5000]) {
    const input = Array.from({ length: count + 1 }, (_, i) => ({
      date: new Date(Date.UTC(2000, 0, i + 1)).toISOString().slice(0, 10), open: 10, high: 11, low: 9, close: 10,
    }));
    const frame = { rows: input, result: { engine: 'local', version: 'test-v1', status: 'ready', excludedLastDate: input.at(-1).date,
      fractals: [], strokes: [], zones: [], segments: [] },
    context: { ...context, firstDate: input[0].date, evaluatedDate: input.at(-2).date, lastDate: input.at(-1).date, replay: true } };
    assert.equal(buildChanExplainSnapshot(frame).bars.length, count);
  }
});

test('local segment states are retained, unknown states are rejected', () => {
  const base = local();
  for (const state of ['forming', 'waiting_gap', 'waiting_stroke', 'rule_met']) {
    const frame = structuredClone(base);
    frame.result.segments = [{ ...frame.result.strokes[0], state }];
    const dto = buildChanExplainSnapshot(frame, 'segments');
    assert.equal(dto.layers.segments[0].state, state);
    assert.equal(dto.layers.strokes.length, 0);
  }
  base.result.segments = [{ ...base.result.strokes[0], state: 'permanently_confirmed' }];
  assert.throws(() => buildChanExplainSnapshot(base, 'segments'));
});

test('all local geometry uses strict whitelist and bounded confirmation dates', () => {
  const frame = local(), dto = buildChanExplainSnapshot(frame, 'all');
  assert.ok(dto.layers.zones.length > 0);
  for (const zone of dto.layers.zones) assert.deepEqual(Object.keys(zone).sort(), ['chainId', 'confirmAt', 'fromIndex', 'high', 'low', 'toIndex']);
  for (const edge of [...dto.layers.strokes, ...dto.layers.segments]) {
    assert.ok(edge.from.index < edge.to.index && edge.to.index < dto.bars.length);
    if (edge.confirmAt) assert.ok(dto.bars.some(bar => bar.date === edge.confirmAt));
  }
  frame.result.strokes[0].confirmAt = '2099-01-01';
  assert.throws(() => buildChanExplainSnapshot(frame, 'all'));
});

test('frontend enforces backend limits and rejects direction conflicts or upstream zones', async () => {
  const base = await external();
  for (const edit of [frame => frame.context.code = 'A'.repeat(25),
    frame => frame.result.strokes[0].direction = 'down',
    frame => frame.result.zones = [{ fromIndex: 0, toIndex: 4, low: 19, high: 20 }]]) {
    const frame = structuredClone(base); edit(frame);
    assert.throws(() => buildChanExplainSnapshot(frame, 'all'));
  }
  const compatible = structuredClone(base);
  compatible.context.code = 'SH:601138';
  compatible.result.version = `commit:${'a'.repeat(100)}`;
  assert.equal(buildChanExplainSnapshot(compatible).context.code, 'SH:601138');
});
