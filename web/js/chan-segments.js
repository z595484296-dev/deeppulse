// Independent feature-sequence implementation. Rule specification and limits:
// docs/CHAN_SEGMENT_RULES.md. No trading actions or future data are accessed.
export const SEGMENT_RULE = 'feature-sequence-v1';
const finite = n => typeof n === 'number' && Number.isFinite(n);
const includes = (a,b) => (a.high >= b.high && a.low <= b.low) || (b.high >= a.high && b.low <= a.low);
const normalized = (stroke, sign) => sign === 1 ? { high: stroke.high, low: stroke.low }
  : { high: -stroke.low, low: -stroke.high };

// Treat opposite-direction strokes as intervals. Normalize down segments by
// reflection, so precisely the same rules and equality policy apply both ways.
function featureTurns(strokes, start, sign) {
  const seq = [], turns = [];
  for (let i = start + 1; i < strokes.length; i += 2) {
    const next = { ...normalized(strokes[i], sign), peak: i, members: [i] };
    const last = seq.at(-1);
    if (last && includes(last,next)) {
      // Direction before a prospective top is upward. Equal extrema retain
      // the earlier provenance; all merged members remain dependencies.
      seq[seq.length-1] = { high: Math.max(last.high,next.high), low: Math.max(last.low,next.low),
        peak: next.high > last.high ? next.peak : last.peak, members: [...last.members,i] };
    } else seq.push(next);
    if (seq.length < 3) continue;
    const [left,middle,right] = seq.slice(-3);
    if (!(middle.high > left.high && middle.high > right.high && middle.low > left.low && middle.low > right.low)) continue;
    // Avoid a synthetic break caused only by raising the middle interval's
    // lower bound in a containment merge. Wait for a real lower raw feature.
    if (!(next.low < normalized(strokes[middle.members.at(-1)],sign).low)) continue;
    turns.push({ end: middle.peak-1, evidence: i, gap: middle.low > left.high,
      features: [left,middle,right].map(f => ({ high: sign===1?f.high:-f.low, low:sign===1?f.low:-f.high, strokeIndexes:[...f.members] })) });
  }
  return turns;
}

function legalSpan(strokes,start,end,sign) {
  if (end-start < 2 || (end-start)%2 !== 0) return false;
  const triple=strokes.slice(start,start+3);
  if (!(Math.max(...triple.map(s=>s.low)) < Math.min(...triple.map(s=>s.high)))) return false;
  const begin=sign*strokes[start].from.price, finish=sign*strokes[end].to.price;
  if (!(finish>begin)) return false;
  return strokes.slice(start,end+1).every(s=>{ const r=normalized(s,sign);return r.low>=begin && r.high<=finish; });
}

function pastPeak(strokes,end,through,sign) {
  const peak=sign*strokes[end].to.price;
  return strokes.slice(end+1,through+1).some(s=>normalized(s,sign).high>peak);
}

function shape(strokes,start,end,evidence,state,turn=null,reverse=null) {
  const deps=strokes.slice(start,evidence+1);
  const observations=deps.flatMap(s=>[{index:s.confirmIndex,date:s.confirmAt},
    ...(state==='rule_met' && s.stabilityIndex!=null?[{index:s.stabilityIndex,date:s.stabilityAt}]:[])]);
  const last=observations.reduce((a,b)=>a.index>=b.index?a:b);
  const from={...strokes[start].from},to={...strokes[end].to};
  return { from,to,fromIndex:from.index,toIndex:to.index, direction:strokes[start].direction,
    low:Math.min(from.price,to.price),high:Math.max(from.price,to.price),
    startStrokeIndex:start,endStrokeIndex:end,strokeCount:end-start+1,
    confirmIndex:last.index,confirmAt:last.date,
    state,candidate:true,mayRepaint:state!=='rule_met',label:'特征序列线段（实验）',rule:SEGMENT_RULE,
    evidence:{ case:turn?(turn.gap?'gap_reverse':'no_gap'):'forming',
      featureSequence:turn?.features||[],reverseSequence:reverse?.features||[],
      throughStrokeIndex:evidence,dependsOnCandidateStrokes:true } };
}

/** rule_met is conditional on the supplied candidate stroke chain. It does
 * NOT mean permanent confirmation or a standard validated trading signal.
 * Recompute from each K-line prefix; never backdate knowledge to the peak.
 */
export function analyzeSegments(strokes) {
  const output={rule:SEGMENT_RULE,status:'insufficient',segments:[],warnings:[]};
  if (!Array.isArray(strokes)) return {...output,status:'invalid'};
  for(let i=0;i<strokes.length;i++){
    const s=strokes[i],prev=strokes[i-1];
    if (!s || !['up','down'].includes(s.direction) || ![s.low,s.high,s.from?.price,s.to?.price].every(finite)
      || !(s.high>s.low) || !Number.isInteger(s.fromIndex) || !Number.isInteger(s.toIndex)
      || s.fromIndex<0 || s.toIndex<=s.fromIndex || s.from?.index!==s.fromIndex || s.to?.index!==s.toIndex
      || typeof s.from?.date!=='string' || typeof s.to?.date!=='string' || typeof s.confirmAt!=='string'
      || !Number.isInteger(s.confirmIndex) || s.confirmIndex<s.toIndex
      || (s.stabilityIndex!=null && (!Number.isInteger(s.stabilityIndex) || s.stabilityIndex<s.confirmIndex || typeof s.stabilityAt!=='string'))
      || s.low!==Math.min(s.from.price,s.to.price) || s.high!==Math.max(s.from.price,s.to.price)
      || (s.direction==='up' ? s.to.price<=s.from.price : s.to.price>=s.from.price)
      || (prev && (prev.direction===s.direction || prev.toIndex!==s.fromIndex || prev.to.price!==s.from.price || prev.to.date!==s.from.date))) {
      return {...output,status:'invalid',warnings:['笔链不连续或坐标无效，暂停线段识别。']};
    }
  }
  if(strokes.length<3)return output;
  output.status='ready';
  let start=0;
  // The loaded range may start mid-segment. Seek a legal three-stroke seed,
  // never invent a connection across the skipped initial prefix.
  while(start+2<strokes.length && !legalSpan(strokes,start,start+2,strokes[start].direction==='up'?1:-1))start++;
  if(start)output.warnings.push('起始笔不足以建立方向段，已跳过未定位前缀；更换样本区间可能改变首段。');
  while(start+2<strokes.length){
    const sign=strokes[start].direction==='up'?1:-1;
    let accepted=null,pending=null;
    for(const turn of featureTurns(strokes,start,sign)){
      if(!legalSpan(strokes,start,turn.end,sign))continue;
      let through=turn.evidence,reverse=null;
      if(turn.gap){
        reverse=featureTurns(strokes,turn.end+1,-sign).find(r=>legalSpan(strokes,turn.end+1,r.end,-sign)
          && !pastPeak(strokes,turn.end,Math.max(turn.evidence,r.evidence),sign));
        if(!reverse){
          if(!pastPeak(strokes,turn.end,strokes.length-1,sign))pending=shape(strokes,start,turn.end,turn.evidence,'waiting_gap',turn);
          continue;
        }
        through=Math.max(through,reverse.evidence);
      }
      if(pastPeak(strokes,turn.end,through,sign))continue;
      const unstable=strokes.slice(start,through+1).some(s=>s.mayRepaint!==false);
      const current=shape(strokes,start,turn.end,through,unstable?'waiting_stroke':'rule_met',turn,reverse);
      if(unstable){pending=current;continue;}
      accepted=current;break;
    }
    // A later segment's starting boundary is known no earlier than the
    // previous segment's ending evidence, even when the shapes overlap in time.
    const inheritBoundary = segment => {
      const previous=output.segments.at(-1);
      if(previous && segment.confirmIndex<previous.confirmIndex){
        segment.confirmIndex=previous.confirmIndex;segment.confirmAt=previous.confirmAt;
      }
      return segment;
    };
    if(accepted){output.segments.push(inheritBoundary(accepted));start=accepted.endStrokeIndex+1;continue;}
    if(!pending){
      let end=start;
      for(let i=start+2;i<strokes.length;i+=2){
        if(sign*strokes[i].to.price>sign*strokes[end].to.price && legalSpan(strokes,start,i,sign))end=i;
      }
      if(end>=start+2)pending=shape(strokes,start,end,strokes.length-1,'forming');
    }
    if(pending)output.segments.push(inheritBoundary(pending));
    break;
  }
  return output;
}
