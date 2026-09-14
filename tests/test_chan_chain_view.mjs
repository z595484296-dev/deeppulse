import test from 'node:test';
import assert from 'node:assert/strict';
import { selectChanLayers, chanReading, compareChanFrames } from '../web/js/chan-view.js';
import { chanChainNotice, chanInsightHtml, chanInsightDetailsHtml, buildChanInsight } from '../web/js/chan-insight.js';
import { chanOverlaySeries, chanChangesHtml } from '../web/js/chan-panel.js';

const rows = Array.from({length: 40}, (_, i) => ({date: new Date(Date.UTC(2026, 7, i + 1)).toISOString().slice(0, 10)}));
const stroke = (from, to, chainId) => ({chainId, fromIndex: from, toIndex: to, direction: 'up',
  from: {index: from, date: rows[from].date, price: 10}, to: {index: to, date: rows[to].date, price: 15}});
const result = () => ({status: 'ready', excludedLastDate: '2026-09-14',
  fractals: [], strokes: [stroke(1, 5, 'stroke-chain-1'), stroke(5, 9, 'stroke-chain-1'),
    stroke(9, 13, 'stroke-chain-1'), stroke(20, 24, 'stroke-chain-20')],
  zones: [{chainId:'stroke-chain-1', fromIndex: 1, toIndex: 13, low: 10, high: 15}],
  segments: [], gaps: [{previousChainId: 'stroke-chain-1', nextChainId: 'stroke-chain-20',
    fromIndex:13, toIndex:20, evidenceIndex:25, evidenceAt:rows[25].date}]});

test('compact view cannot combine a new stroke with unrelated old strokes or zones', () => {
  const data = result();
  const before = structuredClone(data);
  const layers = selectChanLayers(data, 'recent');
  assert.deepEqual(layers.strokes, [data.strokes.at(-1)]);
  assert.deepEqual(layers.zones, []);
  assert.equal(chanReading(data, {evaluatedClose: 99}).relation, null);
  assert.deepEqual(selectChanLayers(data, 'all').strokes, data.strokes);
  assert.deepEqual(selectChanLayers(data, 'all').zones, data.zones);
  assert.deepEqual(data, before);
});

test('same-chain recent zones remain available and legacy single-chain frames stay compatible', () => {
  const data = result();
  const recentZone = {chainId:'stroke-chain-20', fromIndex:20, toIndex:28, low:12, high:14};
  data.zones.push(recentZone);
  assert.deepEqual(selectChanLayers(data).zones, [recentZone]);
  assert.equal(chanReading(data, {evaluatedClose:13}).relation, 'inside');
  for (const shape of [...data.strokes, ...data.zones]) delete shape.chainId;
  assert.equal(selectChanLayers(data).strokes.length, 3);
  assert.deepEqual(selectChanLayers(data).zones, [recentZone]);
});

test('all overlays draw independent pairs, never a line bridging a structural break', () => {
  const data = result();
  const overlay = chanOverlaySeries(data, rows, true, 'all').find(item => item.id === 'chan-strokes');
  assert.equal(overlay.markLine.data.length, 4);
  assert.equal(overlay.markLine.data.some(([a,b]) => a.coord[0] === rows[13].date && b.coord[0] === rows[20].date), false);
  const recent = chanOverlaySeries(data, rows, true, 'recent').find(item => item.id === 'chan-strokes');
  assert.equal(recent.markLine.data.length, 1);
  assert.equal(recent.markArea.data.length, 0);
});

test('structural gap is explained without claiming missing price data or leaking into disabled views', () => {
  const data = result();
  const context = {name:'合成测试', period:'日K', adjustment:'前复权', evaluatedDate:'2026-09-11'};
  const notice = chanChainNotice(data);
  assert.match(notice, /2 个独立片段/);
  assert.match(notice, /不是 K 线缺失/);
  assert.ok(chanInsightHtml(data, context).includes(notice));
  assert.ok(chanInsightDetailsHtml(data, context).includes(notice));
  for (const variant of [{...data, engine:'upstream'}, {...data, status:'invalid'}, {...data, gaps:[]}]) {
    assert.equal(chanChainNotice(variant), '');
  }
  assert.equal(chanChainNotice(data, 'off'), '');
  assert.doesNotMatch(chanInsightHtml(data, context, 'off'), /独立片段/);
});

test('adjacent replay records restart addition, evidence update and withdrawal explicitly', () => {
  const data = result();
  const before = {...data, gaps:[]};
  const added = compareChanFrames(before, data);
  assert.equal(added.events.at(-1).kind, 'gaps');
  assert.equal(added.events.at(-1).action, 'added');
  assert.match(chanChangesHtml(added), /新增 · 独立片段起点/);
  assert.match(chanChangesHtml(added), /第 14 根后断开，从第 21 根独立识别/);
  const later = {...data, gaps: [{...data.gaps[0], evidenceIndex:26, evidenceAt:rows[26].date}]};
  const evidence = compareChanFrames(data, later);
  assert.equal(evidence.events.at(-1).action, 'evidence');
  assert.ok(chanChangesHtml(evidence).includes(rows[26].date));
  assert.equal(compareChanFrames(data, before).events.at(-1).action, 'removed');
});

test('dead tail and historical-only segment cannot present their old direction as the current fragment', () => {
  const data = result();
  const waiting = {...data, warnings:['末端已失去续接条件，等待后续符合原规则的独立片段；旧末笔不代表当前方向。']};
  const insight = buildChanInsight(waiting, {}, 'recent');
  assert.equal(insight.state, 'waiting_recovery');
  assert.doesNotMatch(insight.title, /上行|下行/);
  data.segments = [ {...data.strokes[0], state:'forming'} ];
  assert.equal(buildChanInsight(data, {}, 'segments').state, 'empty_current_chain');
  assert.match(buildChanInsight(data, {}, 'segments').detail, /历史片段/);
});
