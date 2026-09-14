import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeChan } from '../web/js/chan-analysis.js';
import { buildChanFrame, compareChanFrames } from '../web/js/chan-view.js';
import { chanChangesHtml } from '../web/js/chan-panel.js';
const bars = prices => prices.map((p, i) => ({ date: new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10), open: p, close: p, high: p + .4, low: p - .4 }));
const fixture = bars([47,48,50,48,44,47,46,51,52,52,50,54,52,54,50,51,56,53,50,54,59,60,58,61,63,58,57,56,58,61,60,55,50,46,45,48,47,51,56,51,56,53,49,50,45,40,45,40,36,35,38,39,35,32,34,35,38,37,33,37,40,41,36,31,26,27,22,19,20,23]);

function checkStrokes(rows) {
  const result = analyzeChan(rows);
  for (const s of result.strokes) {
    const span = rows.slice(s.fromIndex, s.toIndex + 1);
    assert.equal(Math.min(...span.map(r => r.low)), s.low);
    assert.equal(Math.max(...span.map(r => r.high)), s.high);
    assert.ok(s.evidence.mergedDistance >= 4);
    const [a, b] = [s.evidence.fromFractalRange, s.evidence.toFractalRange];
    assert.ok(s.direction === 'up' ? a[0] < b[0] && a[1] < b[1] : a[0] > b[0] && a[1] > b[1]);
    assert.ok(s.confirmIndex < rows.length - 1);
  }
  return result;
}

test('regression: spacing cannot connect over an intervening lower low', () => {
  const result = checkStrokes(fixture);
  assert.ok(!result.strokes.some(s => s.fromIndex === 2 && s.toIndex === 6));
  assert.ok(result.fractals.some(f => f.index === 6), 'the fractal remains visible even though it cannot form this stroke');
});

test('up/down symmetry: every emitted stroke encloses its full raw span at every prefix', () => {
  for (let n = 1; n <= fixture.length; n++) {
    checkStrokes(fixture.slice(0, n));
    const inverse = fixture.slice(0, n).map(r => ({ ...r, open: 100-r.open, close: 100-r.close, high: 100-r.low, low: 100-r.high }));
    const a = analyzeChan(fixture.slice(0, n)), b = checkStrokes(inverse);
    assert.deepEqual(a.strokes.map(s => [s.fromIndex,s.toIndex]), b.strokes.map(s => [s.fromIndex,s.toIndex]));
  }
});

test('seeded containment and extension fuzz preserves extrema and input immutability', () => {
  let seed = 31;
  let total = 0;
  for (let trial = 0; trial < 120; trial++) {
    let price = 80;
    const rows = bars(Array.from({ length: 90 }, () => { seed = (Math.imul(seed,1664525)+1013904223) >>> 0; price = Math.max(10,price+(seed%11)-5); return price; }));
    const copy = JSON.stringify(rows);
    for (const n of [20,45,90]) total += checkStrokes(rows.slice(0,n)).strokes.length;
    assert.equal(JSON.stringify(rows), copy);
  }
  assert.ok(total > 50, 'non-vacuous: the engine must still emit valid strokes');
});

test('segment knowledge is reproducible from raw candles through its evidence date', () => {
  let seen=0;
  for(let phase=0;phase<8;phase++){
    const sample=bars(Array.from({length:260},(_,i)=>80+14*Math.sin(i/5)+9*Math.sin(i/23+phase)));
    for(let n=40;n<=sample.length;n+=7){
      const result=analyzeChan(sample.slice(0,n));
      for(const s of result.segments){
        assert.ok(s.confirmIndex<n-1);
        assert.equal(s.confirmAt,sample[s.confirmIndex].date);
        assert.equal(s.from.date,sample[s.fromIndex].date);
        assert.equal(s.to.date,sample[s.toIndex].date);
        if(s.state!=='rule_met')continue;
        seen++;
        const proof=analyzeChan(sample.slice(0,s.confirmIndex+2));
        assert.ok(proof.segments.some(p=>p.state==='rule_met'&&p.fromIndex===s.fromIndex&&p.toIndex===s.toIndex),
          `phase ${phase}, observed ${n}, proof ${s.confirmIndex}`);
      }
    }
  }
  assert.ok(seen>10,'must test actual rule-met segments, not only empty output');
});

const empty = () => ({status:'ready',fractals:[],strokes:[],zones:[]});
const point = (index, price) => ({type:'top',index,date:`d${index}`,price,confirmIndex:index+1,confirmAt:`d${index+1}`,mayRepaint:true});
const stroke = (i,p) => ({from:{date:'d0',price:10},to:{date:`d${i}`,price:p},fromIndex:0,toIndex:i,direction:'up',confirmIndex:i+1,confirmAt:`d${i+1}`,mayRepaint:true});

test('lifecycle distinguishes addition, withdrawal, extension, redraw and evidence change', () => {
  const a=empty(), b=empty(); b.fractals=[point(5,20)]; b.strokes=[stroke(5,20)];
  assert.equal(compareChanFrames(a,b).counts.added,2);
  assert.equal(compareChanFrames(b,a).counts.removed,2);
  const c={...b,strokes:[stroke(8,22)]};
  assert.equal(compareChanFrames(b,c).counts.extended,1);
  const d={...c,strokes:[stroke(8,21)]};
  assert.equal(compareChanFrames(c,d).counts.revised,1);
  const e={...d,strokes:[{...d.strokes[0],confirmIndex:12,confirmAt:'d12',mayRepaint:false}]};
  assert.equal(compareChanFrames(d,e).counts.evidence,1);
  const html=chanChangesHtml(compareChanFrames(d,e));
  assert.ok(html.includes('之前：末端可变') && html.includes('现在：非末端候选'));
  assert.ok(html.includes('d12'));
  assert.equal(compareChanFrames(e,e).events.length,0);
  assert.equal(compareChanFrames(null,e).status,'initial');
  assert.equal(compareChanFrames(e,{...e,status:'invalid'}).status,'invalid');
});

test('replay lifecycle is deterministic adjacent-prefix evidence, independent of navigation/future', () => {
  const visits=[60,30,61,4,30,fixture.length];
  for(const n of visits){
    const frame=buildChanFrame(fixture,n);
    const expected=compareChanFrames(n>1?analyzeChan(fixture.slice(0,n-1)):null,analyzeChan(fixture.slice(0,n)));
    assert.deepEqual(frame.changes.events,expected.events);
    assert.equal(frame.changes.toDate,fixture[n-1].date);
    const changed=fixture.map((r,i)=>i<n?r:{...r,date:'invalid future'});
    assert.deepEqual(buildChanFrame(changed,n).changes,frame.changes);
  }
});

test('rendered change evidence escapes content and never calls evidence an irreversible confirmation', () => {
  const current={...empty(),fractals:[{...point(1,3),date:'<img src=x>'}]};
  const changes=compareChanFrames(empty(),current);
  const html=chanChangesHtml({...changes,fromDate:'<script>',toDate:'end'});
  assert.ok(html.includes('&lt;img src=x&gt;') && html.includes('&lt;script&gt;'));
  assert.ok(!html.includes('<img') && !html.includes('<script>'));
  assert.ok(html.includes('不代表永久确认') && html.includes('不是与上次刷新'));
});
