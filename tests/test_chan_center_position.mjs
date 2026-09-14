import test from 'node:test';
import assert from 'node:assert/strict';
import { centerPricePosition } from '../web/js/chan-center-view.js';
import { buildChanInsight, chanInsightHtml } from '../web/js/chan-insight.js';
import { buildChanFrame } from '../web/js/chan-view.js';
import { buildChanExplainSnapshot } from '../web/js/chan-explain-context.js';
import { centerFrame } from './fixtures/chan-explain-centers.mjs';

const region = { low: 15, high: 20, observedAt: '2025-02-01' };
const context = close => ({ evaluatedClose: close, evaluatedDate: region.observedAt });

test('closed price distinguishes both sides, interior and exact boundaries with raw distances', () => {
  for (const [close, relation, low, high] of [[23,'above',8,3], [12,'below',3,8],
    [17,'inside',2,3], [20,'upper_boundary',5,0], [15,'lower_boundary',0,5]]) {
    assert.deepEqual(centerPricePosition(region, context(close)), {
      relation, close, low:15, high:20, evaluatedAt:region.observedAt, distanceToLow:low, distanceToHigh:high,
    });
  }
  assert.equal(centerPricePosition(region, context(20.001)).relation, 'above', 'display rounding cannot change the comparison');
});

test('missing or mismatched closed price never falls back to a live quote', () => {
  for (const value of [null, undefined, NaN, Infinity, '18', -1, 0]) {
    assert.equal(centerPricePosition(region, {...context(value), quote:{price:999}, close:999}), null);
  }
  assert.equal(centerPricePosition(region, {...context(18), evaluatedDate:'2025-02-02'}), null);
  assert.equal(centerPricePosition(region, null), null);
  for (const center of [null, {...region,low:20}, {...region,high:NaN}, {...region,observedAt:null}]) {
    assert.equal(centerPricePosition(center, context(18)), null);
  }
});

test('mirroring swaps sides and boundary distances without lifecycle inference', () => {
  const mirrorRelations = {above:'below',below:'above',inside:'inside',upper_boundary:'lower_boundary',lower_boundary:'upper_boundary'};
  for (const close of [12,15,17,20,23]) {
    const a = centerPricePosition(region, context(close));
    const b = centerPricePosition({...region,low:100-region.high,high:100-region.low},context(100-close));
    assert.equal(b.relation, mirrorRelations[a.relation]);
    assert.equal(b.distanceToLow, a.distanceToHigh);
    assert.equal(b.distanceToHigh, a.distanceToLow);
  }
});

test('changing selected region changes position while its historical state stays independent', () => {
  const frame = centerFrame();
  const ctx = {...frame.context,evaluatedClose:23,quote:{price:999}};
  const first = frame.result.centers[0], last = frame.result.centers.at(-1);
  const before = JSON.stringify(frame);
  const a = buildChanInsight(frame.result,{...ctx,selectedCenterId:first.id},'centers');
  const b = buildChanInsight(frame.result,{...ctx,selectedCenterId:last.id},'centers');
  assert.equal(a.position.relation,'above');
  assert.equal(b.position.relation,'inside');
  assert.equal(a.state,'outside_return');
  const returnedPrice = buildChanInsight(frame.result,{...ctx,selectedCenterId:first.id,evaluatedClose:17},'centers');
  assert.equal(returnedPrice.position.relation,'inside');
  assert.equal(returnedPrice.state,'outside_return', 'a single close must not rewrite old lifecycle events');
  assert.match(returnedPrice.title,/已记录区域外回试/);
  assert.match(returnedPrice.positionText,/在区域内/);
  assert.equal(JSON.stringify(frame),before);
  assert.doesNotMatch(a.positionText,/999|买入|趋势确认/);
});

test('withdrawn selection, hidden layer and invalid result cannot retain price positions', () => {
  const frame = centerFrame(), ctx={...frame.context,evaluatedClose:23};
  assert.equal(buildChanInsight(frame.result,{...ctx,selectedCenterId:'missing'},'centers').position,undefined);
  for (const mode of ['off','recent','segments']) assert.equal(buildChanInsight(frame.result,ctx,mode).position,undefined);
  assert.equal(buildChanInsight({...frame.result,status:'invalid'},ctx,'centers').position,undefined);
});

test('brief displays actionable observation boundaries without rounding a tiny distance to zero', () => {
  const frame = centerFrame([10,20,15,25,18]);
  const ctx={...frame.context,evaluatedClose:20.001};
  const html=chanInsightHtml(frame.result,ctx,'centers');
  assert.match(html,/计算收盘 20.001/);
  assert.match(html,/高于上沿 不足 0.01/);
  assert.match(html,/回落至 20/);
  assert.match(html,/重新进入 15–20/);
  assert.equal((html.match(/chan-insight-position/g)||[]).length,1);
  assert.doesNotMatch(html,/已确认突破|建议买入/);
  assert.match(chanInsightHtml(frame.result,frame.context,'centers'),/收盘价尚未就绪/);
});

test('real closed-prefix calculation and frozen AI share the same price; future tail and live quote cannot leak', () => {
  const points=[3,1,5,3,7,4,6,2,5,1,4,2,5,3,7,4,6,2,5,1,4,2,5,3,7,4,6,2,5,1,4,2,5];
  const values=points.slice(1).flatMap((v,i)=>Array.from({length:8},(_,j)=>points[i]+(v-points[i])*j/8));
  values.push(points.at(-1));
  const rows=values.map((v,i)=>({date:new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10),
    open:v+10,close:v+10,high:v+10+.125,low:v+10-.125}));
  const frame=buildChanFrame(rows,rows.length,{code:'DEMO',name:'合成测试',period:'日K',adjustment:'不复权',quote:{price:999}});
  assert.ok(frame.result.centers.length>0);
  frame.context.selectedCenterId=frame.result.centers.at(-1).id;
  const insight=buildChanInsight(frame.result,frame.context,'centers');
  const dto=buildChanExplainSnapshot(frame,'centers',{intent:'trade_scenarios'});
  assert.equal(insight.position.close,rows.at(-2).close);
  assert.equal(insight.position.close,dto.bars.at(-1).close);
  assert.equal(insight.position.evaluatedAt,dto.context.evaluatedDate);
  assert.equal(insight.position.high,dto.centerStudy.centers[0].high);
  assert.ok(insight.nextCondition.includes(String(insight.position.high)));
  assert.ok(insight.nextCondition.includes(String(insight.position.low)));
  const altered=structuredClone(rows); altered.at(-1).open=altered.at(-1).close=altered.at(-1).high=altered.at(-1).low=999;
  const changed=buildChanFrame(altered,altered.length,frame.context);
  assert.deepEqual(buildChanInsight(changed.result,changed.context,'centers').position,insight.position);
});
