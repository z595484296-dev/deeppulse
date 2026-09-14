import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { buildChanInsight, chanInsightHtml, chanInsightDetailsHtml } from '../web/js/chan-insight.js';
import { chanOverlaySeries, chanSummaryHtml, chanChangesHtml, centerFrameChanges } from '../web/js/chan-panel.js';
import { externalSummaryHtml } from '../web/js/chan-external.js';
import { resolveCenterSelection, centerPickerHtml, centerZoomRange } from '../web/js/chan-center-selection.js';
import { readChanCenter, chanCenterStudyHtml } from '../web/js/chan-center-view.js';
import { resolveMarkerSelection, markerPickerHtml, markerZoomRange, readChanMarker, chanMarkerDetailsHtml } from '../web/js/chan-marker-view.js';
import { analyzeCenterStudy } from '../web/js/chan-centers.js';
import { buildChanExplainSnapshot } from '../web/js/chan-explain-context.js';
import { esc } from '../web/js/util.js';

const source = readFileSync(new URL('../web/js/pages/market.js', import.meta.url), 'utf8');
function sourceBetween(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `market integration boundary exists: ${start}`);
  return source.slice(from, to);
}
const contentFunctions = sourceBetween('function setChanInsightMessage(', 'function displayChanFrame(');
const modeRegistration = sourceBetween("container.querySelector('#mk-chan-mode').addEventListener('change'", "  const replay = container.querySelector('#mk-chan-replay');");
const askRegistration = sourceBetween('  const openChanPreview = intent => {', "  const resEl = container.querySelector('#mk-results');");

function element() {
  let html = '';
  const node = { value: '', hidden: false, disabled: false, title: '', textContent: '', style: {}, offsetHeight: 0, details: {}, events: {},
    addEventListener(name, handler) { this.events[name] = handler; } };
  Object.defineProperty(node, 'innerHTML', {
    get: () => html,
    set(value) {
      html = value;
      node.details = Object.fromEntries([...value.matchAll(/<details class="([^"]+)"/g)]
        .flatMap(match => match[1].split(' ').map(name => [name, { open: false }])));
    },
  });
  return node;
}
const rows = Array.from({ length: 8 }, (_, index) => ({ date: `2026-09-${String(index + 1).padStart(2, '0')}` }));
function edge(direction, fromIndex, toIndex, state = 'snapshot') {
  return { direction, state, fromIndex, toIndex,
    from: { date: rows[fromIndex].date, price: direction === 'up' ? 10 : 20 },
    to: { date: rows[toIndex].date, price: direction === 'up' ? 20 : 10 },
    confirmAt: rows[toIndex].date, strokeCount: 3, evidence: { case: 'no_gap', reverseSequence: [] } };
}
function frame(external = true) {
  return { rows, context: { name: '工业富联', period: '日K', adjustment: '前复权', replay: false,
    firstDate: rows[0].date, lastDate: rows.at(-1).date, evaluatedDate: rows.at(-2).date },
    changes: { status: 'initial', events: [], counts: {} },
    result: { engine: external ? 'upstream' : 'local', profile: 'upstream-default', status: 'ready',
      version: '27cf32b17be5311f2d64787e6b7694aa8b1dac95', excludedLastDate: rows.at(-1).date,
      strokes: [edge('up', 4, 6)], segments: [edge('down', 0, 5, external ? 'snapshot' : 'rule_met')],
      bigSegments: [], superiorSegments: [], fractals: [], zones: [], warnings: [], upstreamCenters: [] } };
}
function centerFrame(external = true) {
  const points = [10, 20, 15, 25, 18, 30, 22, 35, 36];
  const rows = points.map((close, i) => ({ date: `2026-09-${String(i + 1).padStart(2, '0')}`, open: close, high: close, low: close, close }));
  const segments = points.slice(0, -2).map((price, i) => ({ fromIndex: i, toIndex: i + 1,
    from: { index: i, date: rows[i].date, price }, to: { index: i + 1, date: rows[i + 1].date, price: points[i + 1] },
    direction: price < points[i + 1] ? 'up' : 'down', state: external ? 'snapshot' : 'rule_met',
    ...(external ? {} : { confirmIndex: i + 1, confirmAt: rows[i + 1].date }) }));
  const engine = external ? 'upstream' : 'local';
  const base = frame(external);
  return { ...base, rows, context: { ...base.context, code: '601138', firstDate: rows[0].date,
    lastDate: rows.at(-1).date, evaluatedDate: rows.at(-2).date, replay: true },
    result: { ...base.result, segments, strokes: [], excludedLastDate: rows.at(-1).date,
      ...analyzeCenterStudy(segments, rows.slice(0, -1), { engine }) } };
}
function harness(snapshot = frame()) {
  const ids = ['mk-chan-mode', 'mk-chan-insight', 'mk-chan-body', 'mk-chan-legend', 'mk-chan-ask', 'mk-chan-trade', 'mk-chan-ask-note',
    'mk-chan-center-controls', 'mk-chan-center-choice', 'mk-chan-center-locate',
    'mk-chan-marker-controls', 'mk-chan-marker-choice', 'mk-chan-marker-locate'];
  const nodes = Object.fromEntries(ids.map(id => [id, element()]));
  nodes['mk-chan-mode'].value = 'recent';
  const container = { querySelector(selector) {
    if (selector.startsWith('#')) {
      assert.ok(nodes[selector.slice(1)], `known DOM node: ${selector}`);
      return nodes[selector.slice(1)];
    }
    return Object.values(nodes).map(node => node.details[selector.slice(1)]).find(Boolean) || null;
  } };
  const chart = { lastOption: null, actions: [], setOption(value) { this.lastOption = value; }, dispatchAction(value) { this.actions.push(value); } };
  const emitted = [], errors = [], modelCalls = [];
  const forbiddenModelCall = (...args) => { modelCalls.push(args); throw new Error('Preview must not invoke a model or provider API'); };
  const context = vm.createContext({ container, chanSnapshot: snapshot, activeKlineChart: chart, chanCenterChoice: 'latest', chanMarkerChoice: 'latest',
    chanInsightHtml, chanInsightDetailsHtml, chanSummaryHtml, externalSummaryHtml, chanOverlaySeries, esc,
    resolveCenterSelection, centerPickerHtml, centerZoomRange, readChanCenter, chanCenterStudyHtml, chanChangesHtml, centerFrameChanges,
    resolveMarkerSelection, markerPickerHtml, markerZoomRange, readChanMarker, chanMarkerDetailsHtml,
    buildChanExplainSnapshot, document: { dispatchEvent: event => emitted.push(event), querySelector: selector => selector === '#page-market' ? container : null },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    toast: message => errors.push(message), fetch: forbiddenModelCall, generateChanWithHarness: forbiddenModelCall,
    api: { chanPrepare: forbiddenModelCall, chanComplete: forbiddenModelCall, chanExplain: forbiddenModelCall } });
  vm.runInContext(`${contentFunctions}\n${modeRegistration}\n${askRegistration}`, context);
  return { nodes, chart, container, context, snapshot, emitted, errors, modelCalls,
    render: () => vm.runInContext('renderChanContent(container)', context),
    message(message) { context.message = message; vm.runInContext('setChanInsightMessage(container, message)', context); },
    mode(value) {
      nodes['mk-chan-mode'].value = value;
      nodes['mk-chan-mode'].events.change({ target: nodes['mk-chan-mode'] });
    },
    choose(value) {
      nodes['mk-chan-center-choice'].value = value;
      nodes['mk-chan-center-choice'].events.change({ target: nodes['mk-chan-center-choice'] });
    },
    ask() { nodes['mk-chan-ask'].events.click(); },
    trade() { nodes['mk-chan-trade'].events.click(); },
    chartClick(event) { context.chartClickEvent = event; vm.runInContext('onChanCenterClick(chartClickEvent)', context); },
  };
}
const insight = h => h.nodes['mk-chan-insight'].innerHTML;
const details = h => h.nodes['mk-chan-body'].innerHTML;
const lines = (h, id) => h.chart.lastOption.series.find(series => series.id === id).markLine.data;

function authorFrame() {
  const f = centerFrame();
  f.result.markerSchemaVersion = 1;
  f.result.authorMarkers = [2, 6].map(index => ({ id: `author-second_buy-${index}-none`, kind: 'second_buy', side: 'buy',
    index, date: f.rows[index].date, price: f.rows[index].close, priceBasis: 'stroke_endpoint', parentCenterIndex: null,
    parentSupIndex: null, filterApplied: false, observedAt: f.context.evaluatedDate, confirmationAt: null, mayRevise: true, center: null }));
  return f;
}

test('actual author point picker and chart click synchronize highlight, reading and both frozen previews', () => {
  const f = authorFrame(), h = harness(f), old = f.result.authorMarkers[0], latest = f.result.authorMarkers[1];
  h.mode('author-points');
  assert.equal(f.context.selectedMarkerId, latest.id);
  assert.equal(h.nodes['mk-chan-marker-controls'].hidden, false);
  const picker = h.nodes['mk-chan-marker-choice'];
  picker.value = old.id; picker.events.change({ target: picker });
  assert.equal(f.context.selectedMarkerId, old.id);
  assert.match(insight(h), new RegExp(old.date));
  const points = h.chart.lastOption.series.filter(s => s.id.startsWith('chan-author-')).flatMap(s => s.data);
  assert.equal(points.find(point => point.id === old.id).symbolSize, 16);
  h.nodes['mk-chan-marker-locate'].events.click();
  assert.equal(h.chart.actions.at(-1).type, 'dataZoom');
  h.ask(); h.trade();
  assert.deepEqual(h.errors, []);
  const [ordinary, trade] = h.emitted.map(event => event.detail.snapshot);
  assert.equal(ordinary.context.selectedMarkerId, old.id);
  assert.deepEqual(ordinary.markerStudy.markers.map(m => m.id), [old.id]);
  assert.equal(Object.hasOwn(ordinary.context, 'intent'), false);
  assert.equal(trade.context.intent, 'trade_scenarios');
  assert.equal(trade.context.evaluatedDate, f.context.evaluatedDate);
  assert.equal(ordinary.layers.strokes.length, 0);
  assert.equal(Object.isFrozen(ordinary.markerStudy.markers[0]), true);
  h.context.markerEvent = { componentType: 'series', seriesId: 'chan-author-second_buy', name: latest.id };
  vm.runInContext('onChanMarkerClick(markerEvent)', h.context);
  assert.equal(f.context.selectedMarkerId, latest.id);
  assert.equal(ordinary.context.selectedMarkerId, old.id);
  assert.deepEqual(h.modelCalls, []);
});

test('author selection withdrawn in a new prefix stays explicit, unhighlighted and cannot emit either preview', () => {
  const f = authorFrame(), h = harness(f), old = f.result.authorMarkers[0];
  h.mode('author-points');
  const picker = h.nodes['mk-chan-marker-choice'];
  picker.value = old.id; picker.events.change({ target: picker });
  f.result.authorMarkers = f.result.authorMarkers.slice(1);
  h.mode('author-points');
  assert.equal(f.context.selectedMarkerId, old.id);
  assert.match(insight(h), /本帧已不再输出/);
  assert.equal(h.nodes['mk-chan-ask'].disabled, true); assert.equal(h.nodes['mk-chan-trade'].disabled, true);
  assert.ok(h.chart.lastOption.series.filter(s => s.id.startsWith('chan-author-')).flatMap(s => s.data).every(point => point.symbolSize === 10));
  h.ask(); h.trade(); assert.equal(h.emitted.length, 0);
  picker.value = 'latest'; picker.events.change({ target: picker });
  assert.equal(h.nodes['mk-chan-ask'].disabled, false);
  assert.equal(f.context.selectedMarkerId, f.result.authorMarkers[0].id);
});

test('actual author mode distinguishes empty, missing schema, local unsupported and off without a model call', () => {
  for (const state of ['empty', 'missing-schema', 'local', 'off']) {
    const f = authorFrame(), h = harness(f);
    if (state === 'empty') f.result.authorMarkers = [];
    if (state === 'missing-schema') delete f.result.markerSchemaVersion;
    if (state === 'local') f.result.engine = 'local';
    h.mode(state === 'off' ? 'off' : 'author-points');
    assert.equal(h.nodes['mk-chan-ask'].disabled, state !== 'empty', state);
    h.ask();
    if (state === 'empty') {
      assert.deepEqual(h.errors, []); assert.equal(h.emitted.length, 1);
      assert.equal(h.emitted[0].detail.snapshot.context.selectedMarkerId, null);
      assert.deepEqual(h.emitted[0].detail.snapshot.markerStudy.markers, []);
    } else assert.equal(h.emitted.length, 0, state);
    assert.deepEqual(h.modelCalls, [], state);
    if (state === 'off') assert.equal(Object.hasOwn(f.context, 'selectedMarkerId'), false);
  }
});

test('actual trade click opens a frozen same-frame scenario preview without invoking a model or upgrading ordinary explain', () => {
  for (const external of [true, false]) {
    const f = centerFrame(external), h = harness(f), old = f.result.centers[0];
    f.context.dataWarning = '来源连续性尚未核验';
    h.mode('centers'); h.choose(old.id);
    assert.equal(h.nodes['mk-chan-trade'].disabled, false);
    h.trade();
    assert.deepEqual(h.errors, []);
    assert.equal(h.emitted.length, 1);
    assert.equal(h.emitted[0].type, 'whale-chan-open');
    const trade = h.emitted[0].detail.snapshot;
    assert.equal(trade.context.intent, 'trade_scenarios');
    assert.equal(trade.context.selectedCenterId, old.id);
    assert.equal(trade.context.evaluatedDate, f.rows.at(-2).date);
    assert.equal(trade.context.replay, true);
    assert.equal(trade.context.dataWarning, f.context.dataWarning);
    assert.equal(Object.isFrozen(trade), true);
    assert.equal(Object.isFrozen(trade.context), true);
    assert.deepEqual(trade.centerStudy.centers.map(c => c.id), [old.id]);
    assert.equal(Object.hasOwn(f.context, 'intent'), false, 'button cannot mutate shared chart context');
    h.ask();
    const ordinary = h.emitted[1].detail.snapshot;
    assert.equal(Object.hasOwn(ordinary.context, 'intent'), false);
    const expected = structuredClone(trade); delete expected.context.intent;
    assert.deepEqual(ordinary, expected, 'both buttons use exactly the same frame, selection, evidence and warning');
    f.context.intent = 'trade_scenarios';
    h.ask();
    assert.equal(Object.hasOwn(h.emitted[2].detail.snapshot.context, 'intent'), false,
      'only explicit trade button options, not existing arbitrary context text, authorize scenario mode');
    h.choose('latest');
    assert.equal(trade.context.selectedCenterId, old.id, 'emitted scenario never follows later picker changes');
    assert.deepEqual(h.modelCalls, [], 'opening preview performs no model, prepare, completion or fetch call');
  }
});

test('actual trade callback respects off, withdrawn selection and invalid-result gates without emitting snapshots', () => {
  for (const gate of ['off', 'withdrawn', 'invalid']) {
    const h = harness(centerFrame()), old = h.snapshot.result.centers[0];
    h.mode('centers'); h.choose(old.id);
    if (gate === 'off') h.mode('off');
    else {
      if (gate === 'withdrawn') h.snapshot.result.centers = h.snapshot.result.centers.slice(1);
      else h.snapshot.result.status = 'invalid';
      h.mode('centers');
    }
    assert.equal(h.nodes['mk-chan-trade'].disabled, true, gate);
    assert.equal(h.nodes['mk-chan-ask'].disabled, true, gate);
    // Invoke the registered handler directly even though a browser suppresses disabled clicks.
    h.trade(); h.ask();
    assert.equal(h.emitted.length, 0, gate);
    assert.equal(h.errors.length, 2, gate);
    assert.deepEqual(h.modelCalls, [], gate);
  }
});

test('actual ECharts marker events with null seriesId resolve their owner by seriesIndex', () => {
  const f = centerFrame(), h = harness(f);
  h.mode('centers');
  const old = f.result.centers[0].id;
  h.chart.getOption = () => ({series:[{id:'prices'},{id:'chan-centers'}]});
  h.chartClick({componentType:'markArea',seriesId:null,seriesIndex:1,name:old});
  assert.equal(h.context.chanCenterChoice, old);
  assert.equal(f.context.selectedCenterId, old);
  h.choose('latest');
  h.chartClick({componentType:'markArea',seriesId:null,seriesIndex:0,name:old});
  assert.equal(h.context.chanCenterChoice, 'latest');
});

test('actual market mode handler keeps same-frame upward stroke and downward segment chart/readings aligned', () => {
  for (const external of [true, false]) {
    const h = harness(frame(external));
    h.mode('recent');
    assert.match(insight(h), /最近候选笔上行/);
    const strokeReading = buildChanInsight(h.snapshot.result, h.snapshot.context, 'recent');
    assert.ok(details(h).includes(esc(strokeReading.detail)));
    assert.ok(!insight(h).includes(esc(strokeReading.detail)));
    assert.doesNotMatch(insight(h), /chan-insight-detail|chan-insight-meta|<details/);
    for (const name of ['chan-insight-title', 'chan-insight-brief-meta', 'chan-insight-brief-boundary']) {
      assert.equal(insight(h).split(`class="${name}"`).length - 1, 1);
    }
    assert.equal(lines(h, 'chan-strokes')[0][1].coord[1], 20);
    assert.equal(lines(h, 'chan-segments-pending').length, 0);
    h.mode('segments');
    assert.match(insight(h), /最近线段下行/);
    assert.doesNotMatch(insight(h), /最近候选笔上行/);
    assert.equal(lines(h, 'chan-strokes').length, 0);
    assert.equal(lines(h, external ? 'chan-segments-pending' : 'chan-segments-rule_met')[0][1].coord[1], 10);
    assert.match(details(h), /全部结构明细 · 包含其他层级/);
    assert.doesNotMatch(details(h), /class="chan-reading"/);
    const segmentReading = buildChanInsight(h.snapshot.result, h.snapshot.context, 'segments');
    assert.ok(details(h).includes(esc(segmentReading.detail)));
    assert.ok(details(h).includes(esc(segmentReading.meta)));
    assert.ok(details(h).includes(esc(segmentReading.boundary)));
    assert.ok(!insight(h).includes(esc(segmentReading.detail)));
    assert.ok(details(h).indexOf('chan-selected-evidence') < details(h).indexOf('全部结构明细'));
  }
});

test('missing high-level geometry stays empty in both overlay and first-screen reading', () => {
  const h = harness();
  for (const [mode, label] of [['bigSegments', '大段'], ['superiorSegments', '高级段']]) {
    h.mode(mode);
    assert.match(insight(h), new RegExp(`本样本尚无${label}`));
    assert.doesNotMatch(insight(h), /最近候选笔上行|最近线段下行/);
    assert.ok(h.chart.lastOption.series.every(series => !series.data.length && !series.markLine?.data.length));
  }
});

test('off removes structure details and geometry, disables AI with visible reason, and restores selected content', () => {
  for (const external of [true, false]) {
    const h = harness(frame(external));
    h.mode('segments');
    h.mode('off');
    assert.match(insight(h), /结构叠加已关闭/);
    assert.doesNotMatch(insight(h), /最近线段下行|最近候选笔上行/);
    assert.doesNotMatch(details(h), /<details|chan-metrics|全部结构明细|chan-selected-evidence|chan-insight-detail/);
    assert.equal(h.nodes['mk-chan-legend'].hidden, true);
    assert.equal(h.nodes['mk-chan-ask'].disabled, true);
    assert.match(h.nodes['mk-chan-ask-note'].textContent, /结构叠加已关闭/);
    assert.ok(h.chart.lastOption.series.every(series => !series.data.length && !series.markLine?.data.length && !series.markArea?.data.length));
    h.mode('recent');
    assert.match(insight(h), /最近候选笔上行/);
    assert.match(details(h), /全部结构明细/);
    assert.equal(h.nodes['mk-chan-legend'].hidden, false);
    assert.equal(h.nodes['mk-chan-ask'].disabled, false);
    assert.match(h.nodes['mk-chan-ask-note'].textContent, /先预览固定快照.*确认解释或买卖点推演.*不会自动下单/);
  }
});

test('pending and error messages replace rather than append stale first-screen insight; recovery renders new mode', () => {
  const h = harness();
  h.render();
  assert.match(insight(h), /最近候选笔上行/);
  h.nodes['mk-chan-insight'].offsetHeight = 184;
  for (const message of ['正在重算所选结构，旧解读暂不展示…', '新引擎本次计算未完成，仅显示 K 线。', '<img src=x onerror=bad>']) {
    h.message(message);
    assert.equal(h.nodes['mk-chan-insight'].style.minHeight, '184px');
    assert.doesNotMatch(insight(h), /最近候选笔上行|chan-insight-title|<img/);
    assert.match(insight(h), /class="chan-insight-message"/);
    assert.ok(insight(h).includes(esc(message)));
  }
  h.mode('segments');
  assert.equal(h.nodes['mk-chan-insight'].style.minHeight, '');
  assert.match(insight(h), /最近线段下行/);
  assert.doesNotMatch(insight(h), /chan-insight-message/);
});

test('hidden or not-yet-measured overview does not preserve an invalid pending height', () => {
  const h = harness();
  h.nodes['mk-chan-insight'].style.minHeight = '184px';
  h.message('等待初次计算');
  assert.equal(h.nodes['mk-chan-insight'].style.minHeight, '');
});

test('market exposes a visible described reason and calls shared rendering for committed frames', () => {
  assert.match(source, /id="mk-chan-ask"[^>]*aria-describedby="mk-chan-ask-note"/);
  assert.match(source, /<small id="mk-chan-ask-note"[^>]*>/);
  assert.doesNotMatch(source.match(/<small id="mk-chan-ask-note"[^>]*>/)[0], /hidden|aria-hidden/);
  const display = sourceBetween('function displayChanFrame(', 'async function renderTags(');
  assert.match(display, /chanSnapshot = frame;[\s\S]*renderChanContent\(container\)/);
  assert.match(display, /overlaySeries: chanOverlaySeries\(result, rows, mode !== 'off', mode, context\)/);
  const h = harness(frame(false));
  h.snapshot.context.replay = true;
  h.render();
  assert.equal(h.nodes['mk-chan-ask'].disabled, false);
  assert.match(h.nodes['mk-chan-ask-note'].textContent, /先预览固定快照.*确认解释或买卖点推演.*不会自动下单/);
});

const selectedAreas = h => h.chart.lastOption.series.find(series => series.id === 'chan-centers').markArea.data
  .filter(([area]) => area.label.show);

test('actual picker handler synchronizes old-region highlight, reading and emitted frozen AI snapshot', () => {
  for (const external of [true, false]) {
    const h = harness(centerFrame(external));
    assert.equal(h.snapshot.result.centers.length, 2);
    const [old, latest] = h.snapshot.result.centers;
    h.mode('centers');
    assert.equal(h.snapshot.context.selectedCenterId, latest.id);
    assert.equal(h.nodes['mk-chan-center-controls'].hidden, false);
    assert.deepEqual(selectedAreas(h).map(([a]) => a.name), [latest.id]);
    h.choose(old.id);
    assert.equal(h.snapshot.context.selectedCenterId, old.id);
    assert.deepEqual(selectedAreas(h).map(([a]) => a.name), [old.id]);
    assert.equal(selectedAreas(h)[0][0].yAxis, old.low);
    assert.equal(selectedAreas(h)[0][1].yAxis, old.high);
    assert.ok(insight(h).includes(`${old.low}–${old.high}`));
    assert.ok(details(h).includes(`<strong>${old.low}–${old.high}</strong>`));
    assert.doesNotMatch(details(h), /全部结构明细 · 包含其他层级/);
    assert.equal(h.nodes['mk-chan-ask'].disabled, false);
    h.ask();
    assert.deepEqual(h.errors, []);
    assert.equal(h.emitted.length, 1);
    const frozen = h.emitted[0].detail.snapshot;
    assert.equal(frozen.context.selectedCenterId, old.id);
    assert.equal(frozen.context.replay, true);
    assert.equal(frozen.context.evaluatedDate, h.snapshot.rows.at(-2).date);
    assert.deepEqual(frozen.centerStudy.centers.map(c => c.id), [old.id]);
    assert.ok(Object.values(frozen.layers).every(layer => layer.length === 0));
    assert.equal(Object.isFrozen(frozen), true);
    h.choose('latest');
    assert.equal(h.snapshot.context.selectedCenterId, latest.id);
    assert.equal(frozen.context.selectedCenterId, old.id, 'already emitted snapshot never follows picker changes');
  }
});

test('actual chart click accepts only owned center markAreas and drives picker, reading, AI and locate action', () => {
  const h = harness(centerFrame()), [old, latest] = h.snapshot.result.centers;
  h.mode('centers');
  for (const event of [{ componentType: 'series', seriesId: 'chan-centers', name: old.id },
    { componentType: 'markArea', seriesId: 'chan-strokes', name: old.id },
    { componentType: 'markArea', seriesId: 'chan-centers', name: 'unknown' }]) h.chartClick(event);
  assert.equal(h.snapshot.context.selectedCenterId, latest.id);
  h.chartClick({ componentType: 'markArea', seriesId: 'chan-centers', name: old.id });
  assert.equal(h.nodes['mk-chan-center-choice'].value, old.id);
  assert.deepEqual(selectedAreas(h).map(([a]) => a.name), [old.id]);
  h.ask(); assert.equal(h.emitted[0].detail.snapshot.context.selectedCenterId, old.id);
  h.nodes['mk-chan-center-locate'].events.click();
  assert.deepEqual(JSON.parse(JSON.stringify(h.chart.actions[0])), { type: 'dataZoom', ...centerZoomRange(old, h.snapshot.rows) });
  h.mode('off');
  h.chartClick({ componentType: 'markArea', seriesId: 'chan-centers', name: latest.id });
  assert.equal(h.nodes['mk-chan-center-choice'].value, old.id);
  assert.equal(h.nodes['mk-chan-center-controls'].hidden, true);
  assert.equal(h.nodes['mk-chan-ask'].disabled, true);
  assert.equal(selectedAreas(h).length, 0);
  assert.doesNotMatch(details(h), /chan-center-study|chan-center-evidence/);
});

test('withdrawn explicit selection remains null, unhighlighted and AI-disabled instead of silently choosing newest', () => {
  const h = harness(centerFrame()), [old] = h.snapshot.result.centers;
  h.mode('centers'); h.choose(old.id);
  h.snapshot.result.centers = h.snapshot.result.centers.slice(1);
  h.mode('centers');
  assert.equal(h.snapshot.context.selectedCenterId, null);
  assert.equal(selectedAreas(h).length, 0);
  assert.equal(h.nodes['mk-chan-ask'].disabled, true);
  assert.equal(h.nodes['mk-chan-center-locate'].disabled, true);
  assert.match(insight(h), /原区域已不在当前计算结果中/);
  assert.match(h.nodes['mk-chan-center-choice'].innerHTML, /原区域已撤回/);
  h.ask();
  assert.equal(h.emitted.length, 0);
  assert.equal(h.errors.length, 1);
  h.choose('latest');
  assert.equal(h.snapshot.context.selectedCenterId, h.snapshot.result.centers.at(-1).id);
  assert.equal(selectedAreas(h).length, 1);
});

test('empty follow-latest can explain the actual gap without borrowing strokes, but missing explicit choice stays disabled', () => {
  const input = centerFrame();
  input.result.segments = input.result.segments.slice(0, 2);
  Object.assign(input.result, analyzeCenterStudy(input.result.segments, input.rows.slice(0, -1), { engine: 'upstream' }));
  const h = harness(input);
  h.mode('centers');
  assert.equal(h.snapshot.context.selectedCenterId, null);
  assert.equal(h.nodes['mk-chan-ask'].disabled, false);
  assert.equal(selectedAreas(h).length, 0);
  assert.match(insight(h), /就绪线段不足/);
  h.ask();
  assert.deepEqual(h.errors, []);
  assert.equal(h.emitted[0].detail.snapshot.centerStudy.reason, 'insufficient_segments');
  assert.deepEqual(h.emitted[0].detail.snapshot.centerStudy.centers, []);
  h.choose('segment-center-0-3');
  assert.equal(h.nodes['mk-chan-ask'].disabled, true);
  assert.equal(h.nodes['mk-chan-center-locate'].disabled, true);
});

test('invalid region calculation does not authorize AI or retain a previous selected highlight', () => {
  const h = harness(centerFrame()); h.mode('centers');
  h.snapshot.result.status = 'invalid';
  h.mode('centers');
  assert.equal(h.snapshot.context.selectedCenterId, null);
  assert.equal(selectedAreas(h).length, 0);
  assert.equal(h.nodes['mk-chan-ask'].disabled, true);
  assert.equal(h.nodes['mk-chan-center-choice'].disabled, true);
  h.ask(); assert.equal(h.emitted.length, 0);
});
