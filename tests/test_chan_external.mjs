import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExternalFrame, normalizeExternalResult, externalSummaryHtml, createChanFrameQueue } from '../web/js/chan-external.js';
import { chanOverlaySeries } from '../web/js/chan-panel.js';
const commit = '27cf32b17be5311f2d64787e6b7694aa8b1dac95';
const rows = Array.from({length:20}, (_, i) => ({date: `2025-01-${String(i+1).padStart(2,'0')}`, open:20,high:22,low:18,close:21}));
const raw = (n, profile = 'upstream-default') => ({
  engine:'chanlunym666/chanlun-engine', commit, profile, barsUsed:n, evaluatedIndex:n-1,
  confirmationTiming:'not_provided',mayRevise:true, warnings:['<unsafe>'],
  fractals:[{index:0,price:18,isTop:false},{index:2,price:22,isTop:true}],
  strokes:[{startIndex:0,endIndex:2,startPrice:18,endPrice:22,isUp:true}],
  segments:[{startIndex:0,endIndex:2,startPrice:18,endPrice:22,isUp:true}],
  bigSegments:[{startIndex:0,endIndex:2,startPrice:18,endPrice:22,isUp:true}],
  superiorSegments:[], upstreamCenters:[{zd:19,zg:20,construction:'non_overlap_fallback'}],
});
const request = async (bars, profile) => ({current:raw(bars.length,profile),previous:bars.length>3?raw(bars.length-1,profile):null});

test('new engine sends only closed prefix, never excluded tail or future', async () => {
  for (const profile of ['upstream-default','extensions-off']) {
    let received;
    const result = await buildExternalFrame(rows, 10, {}, profile, async (bars,p) => {
      received = bars; return request(bars,p);
    });
    assert.equal(received.length,9);
    assert.equal(received.at(-1).time,rows[8].date);
    assert.ok(received.every(b=>b.closed === true));
    assert.equal(result.context.lastDate, rows[9].date);
    assert.equal(result.context.evaluatedDate, rows[8].date);
    assert.equal(result.context.replay,true);
    const changed = rows.map((r,i)=>i>=10?{...r,high:999999}:r);
    assert.deepEqual(result,await buildExternalFrame(changed,10,{},profile,request));
    changed[9] = {...changed[9],high:999999};
    assert.deepEqual(result.result,(await buildExternalFrame(changed,10,{},profile,request)).result);
  }
});
test('insufficient sample never launches engine, service failure does not fall back', async () => {
  let calls=0;
  const frame=await buildExternalFrame(rows,3,{},'upstream-default',()=>calls++);
  assert.equal(calls,0);assert.equal(frame.result.status,'insufficient');
  await assert.rejects(buildExternalFrame(rows,10,{},'upstream-default',()=>Promise.reject(new Error('unavailable'))),/unavailable/);
});
test('upstream geometry never invents confirmation or standard zones', () => {
  const result=normalizeExternalResult(raw(10),rows.slice(0,10),'upstream-default');
  assert.deepEqual(result.zones,[]);
  assert.ok(result.strokes.every(s=>s.mayRepaint && !s.confirmAt && s.state==='snapshot'));
  const series=chanOverlaySeries(result,rows,true,'segments');
  assert.equal(series[3].markLine.data.length,0);
  assert.equal(series[4].markLine.data.length,1);
  assert.equal(series[4].markLine.lineStyle.type,'dashed');
  assert.equal(chanOverlaySeries(result,rows,true,'bigSegments')[4].markLine.data.length,1);
  const cleared=chanOverlaySeries(result,rows,false,'bigSegments');
  assert.ok(cleared.every(s=>!s.data.length && (!s.markLine || !s.markLine.data.length)));
});
test('incompatible and out-of-prefix results are rejected', () => {
  for(const edit of [r=>r.commit='bad',r=>r.profile='strict',r=>r.barsUsed=2,
    r=>r.strokes[0].endIndex=10,r=>r.strokes[0].startPrice=NaN]) {
    const r=raw(10);edit(r);
    assert.throws(()=>normalizeExternalResult(r,rows.slice(0,10),'upstream-default'));
  }
});
test('summary escapes content and distinguishes fallback from standard centre', async () => {
  const frame=await buildExternalFrame(rows,10,{name:'<img>'},'extensions-off',request);
  const html=externalSummaryHtml(frame.result,frame.context,frame.changes);
  assert.ok(html.includes('&lt;img&gt;') && html.includes('&lt;unsafe&gt;') && !html.includes('<img>'));
  assert.ok(html.includes('关闭 Case3/Case4') && html.includes('仍不是严格版'));
  assert.ok(html.includes('不重叠后的回退区域（非标准中枢）'));
  assert.ok(html.includes('没有提供首次确认时点'));
});
const tick = () => new Promise(resolve=>setImmediate(resolve));
test('queue coalesces slider moves and ignores old response after stock change', async () => {
  const queue=createChanFrameQueue(),commits=[],calls=[];
  let resolveFirst;
  queue.request(()=>{calls.push(1);return new Promise(resolve=>resolveFirst=resolve);},r=>commits.push(r),assert.fail);
  queue.request(async()=>{calls.push(2);return 2;},r=>commits.push(r),assert.fail);
  queue.request(async()=>{calls.push(3);return 3;},r=>commits.push(r),assert.fail);
  resolveFirst(1);await tick();
  assert.deepEqual(calls,[1,3]);assert.deepEqual(commits,[3]);
  let rejectOld;
  queue.request(()=>new Promise((_,reject)=>rejectOld=reject),assert.fail,assert.fail);
  queue.invalidate();
  rejectOld(new Error('old stock'));await tick();
  queue.request(async()=>4,r=>commits.push(r),assert.fail);await tick();
  assert.deepEqual(commits,[3,4]);
});
test('queue surfaces latest failure and permits retry',async()=>{
  const queue=createChanFrameQueue(),errors=[],results=[];
  queue.request(async()=>{throw new Error('busy');},assert.fail,e=>errors.push(e.message));await tick();
  queue.request(async()=>9,r=>results.push(r),assert.fail);await tick();
  assert.deepEqual(errors,['busy']);assert.deepEqual(results,[9]);
});
