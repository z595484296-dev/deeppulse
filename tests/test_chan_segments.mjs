import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzeSegments} from '../web/js/chan-segments.js';

const chain=prices=>prices.slice(1).map((p,i)=>{
  const from={index:i*5,date:`p${i}`,price:prices[i]},to={index:(i+1)*5,date:`p${i+1}`,price:p};
  return {from,to,fromIndex:from.index,toIndex:to.index,direction:p>prices[i]?'up':'down',
    low:Math.min(p,prices[i]),high:Math.max(p,prices[i]),confirmIndex:to.index+1,confirmAt:`seen${i}`,mayRepaint:false,candidate:true};
});
// Hand-calculated opposite features: [3,5], [4,7], [2,6].
// The middle peak ends stroke 2; stroke 5 supplies the right feature.
const noGap=chain([1,5,3,7,4,6,2]);
// Gap 5..9 is never filled: reverse features [9,11],[8,10],[7,9],[8,10]
// form a bottom at [7,9], confirmed by stroke 10. Segment ends at stroke 2.
const gap=chain([1,5,3,12,9,11,8,10,7,9,8,10]);

test('three strokes only form a candidate, not a confirmed segment',()=>{
  const s=analyzeSegments(noGap.slice(0,3)).segments[0];
  assert.equal(s.state,'forming');assert.equal(s.strokeCount,3);
  assert.equal(analyzeSegments(noGap.slice(0,2)).segments.length,0);
});
test('no-gap feature fractal ends at the middle peak, knowledge at right feature',()=>{
  const s=analyzeSegments(noGap).segments[0];
  assert.equal(s.state,'rule_met');assert.equal(s.endStrokeIndex,2);
  assert.equal(s.to.price,7);assert.equal(s.confirmIndex,noGap[5].confirmIndex);
  assert.equal(s.evidence.case,'no_gap');assert.equal(s.candidate,true);
  assert.ok(s.confirmIndex>s.toIndex);
});
test('a mutable right feature cannot confirm the segment',()=>{
  const strokes=noGap.map((s,i)=>({...s,mayRepaint:i===5}));
  assert.equal(analyzeSegments(strokes).segments[0].state,'waiting_stroke');
});

test('rule-met time includes knowledge that its evidence stroke is no longer terminal',()=>{
  const strokes=noGap.map((s,i)=>({...s,stabilityIndex:s.confirmIndex+10,stabilityAt:`stable${i}`}));
  const s=analyzeSegments(strokes).segments[0];
  assert.equal(s.confirmIndex,strokes[5].stabilityIndex);
  assert.equal(s.confirmAt,'stable5');
  const pending=analyzeSegments(strokes.map((s,i)=>({...s,mayRepaint:i===5}))).segments[0];
  assert.equal(pending.state,'waiting_stroke');
  assert.equal(pending.confirmIndex,strokes[5].confirmIndex);
});
test('gap waits for reverse fractal and does not demand filling the price gap',()=>{
  for(let n=6;n<11;n++){
    const s=analyzeSegments(gap.slice(0,n)).segments[0];
    assert.equal(s.state,'waiting_gap',`prefix ${n}`);
  }
  const s=analyzeSegments(gap).segments[0];
  assert.equal(s.state,'rule_met');assert.equal(s.to.price,12);
  assert.equal(s.confirmIndex,gap[10].confirmIndex);
  assert.equal(s.evidence.case,'gap_reverse');assert.equal(s.evidence.reverseSequence.length,3);
  assert.ok(Math.min(...gap.slice(3).map(s=>s.low))>5,'gap remains open in this fixture');
});
test('containment merges retain peak provenance and every supporting stroke',()=>{
  const input=chain([1,5,3,7,4,6,5,6,2]);
  const s=analyzeSegments(input).segments[0];
  assert.equal(s.state,'rule_met');assert.equal(s.endStrokeIndex,2);
  assert.deepEqual(s.evidence.featureSequence[1].strokeIndexes,[3,5]);
  assert.equal(s.confirmIndex,input[7].confirmIndex);
});
test('touching feature ranges are no-gap, and equal peaks do not invent a top',()=>{
  assert.equal(analyzeSegments(chain([1,5,3,7,5,6,2])).segments[0].evidence.case,'no_gap');
  assert.ok(analyzeSegments(chain([1,5,3,7,4,7,2])).segments.every(s=>s.state!=='rule_met'));
});
test('new high before a reverse confirmation invalidates the old gap endpoint',()=>{
  const input=chain([1,5,3,12,9,11,8,13,10,12,7]);
  assert.ok(!analyzeSegments(input).segments.some(s=>s.to.price===12 && s.state==='waiting_gap'));
});
test('reflected prices produce identical boundaries, cases, states and evidence times',()=>{
  for(const input of [noGap,gap,chain([1,5,3,7,4,6,5,6,2])]){
    for(let n=1;n<=input.length;n++){
      const original=input.slice(0,n);
      const mirror=original.map(s=>({...s,direction:s.direction==='up'?'down':'up',low:30-s.high,high:30-s.low,from:{...s.from,price:30-s.from.price},to:{...s.to,price:30-s.to.price}}));
      const a=analyzeSegments(original),b=analyzeSegments(mirror);
      assert.deepEqual(a.segments.map(s=>[s.fromIndex,s.toIndex,s.state,s.confirmIndex,s.evidence.case]),b.segments.map(s=>[s.fromIndex,s.toIndex,s.state,s.confirmIndex,s.evidence.case]));
    }
  }
});
test('each rule-met shape is reproducible at its evidence prefix, not the later tail',()=>{
  const input=chain([1,5,3,7,4,6,2,5,1,4,2,5,3,7,4,6,2]);
  const before=JSON.stringify(input);
  const result=analyzeSegments(input);
  assert.ok(result.segments.filter(s=>s.state==='rule_met').length>=2);
  for(const s of result.segments.filter(s=>s.state==='rule_met')){
    const prefix=analyzeSegments(input.slice(0,s.evidence.throughStrokeIndex+1));
    assert.ok(prefix.segments.some(x=>x.fromIndex===s.fromIndex&&x.toIndex===s.toIndex&&x.state==='rule_met'));
  }
  assert.equal(JSON.stringify(input),before);
});
test('malformed or disconnected strokes fail closed without partial segments',()=>{
  for(const input of [null,[{}],[...noGap.slice(0,2),{...noGap[2],fromIndex:999}],noGap.map((s,i)=>i===3?{...s,high:NaN}:s)]){
    const r=analyzeSegments(input);assert.equal(r.status,'invalid');assert.deepEqual(r.segments,[]);
  }
});
