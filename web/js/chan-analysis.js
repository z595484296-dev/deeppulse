/* Experimental, deterministic chart structure, not a complete Chan system.
 * Reference: https://openclarr.com/learn/core-concepts
 * This implementation deliberately specifies one narrow rule set rather than
 * claiming consensus across alternative definitions of strokes and centres.
 */
import { analyzeSegments } from './chan-segments.js?v=2.5.14';
const VERSION = 'chan-experimental-v5';
const RULE_WARNINGS = [
  '实验性结构参考：默认排除最后一根 K 线，避免将可能未收盘的数据用于结构识别。',
  '采用方向包含合并、严格三根顶底分型、合并后端点索引差至少 4、顶底分型区间方向一致且互不包含及整笔原始极值校验；不同缠论实现的笔规则可能不同。',
  '第一笔尚未建立时，原起点不能成笔可改从已出现的有效分型起笔；重选偏好为更极端价格、同价较早位置，不连接被跳过的前缀。',
  '旧末笔两侧均被后续闭合原始价格越界且不能续接时，可按同一规则建立独立笔链；不跨断链合成笔级重叠、线段或中枢。',
  '末笔为可重绘候选；三候选笔的正宽度重叠仅称笔级重叠区候选，不是严格中枢。',
  '线段采用特征序列实验规则，依赖候选笔；满足规则不等于永久确认。未实现级别递归、背驰或买卖点。',
];
const numeric = value => typeof value === 'number' && Number.isFinite(value);
const contains = (a, b) => (a.high >= b.high && a.low <= b.low)
  || (b.high >= a.high && b.low <= a.low);
const directionBetween = (a, b) => b.high > a.high && b.low > a.low ? 'up'
  : b.high < a.high && b.low < a.low ? 'down' : null;
const rawBar = (row, index) => ({ high: row.high, low: row.low,
  highIndex: index, lowIndex: index, startIndex: index, endIndex: index });

function mergeInto(a, b, direction) {
  const chooseHigh = direction === 'up' ? b.high > a.high : b.high < a.high;
  const chooseLow = direction === 'up' ? b.low > a.low : b.low < a.low;
  return { high: chooseHigh ? b.high : a.high, low: chooseLow ? b.low : a.low,
    highIndex: chooseHigh ? b.highIndex : a.highIndex,
    lowIndex: chooseLow ? b.lowIndex : a.lowIndex,
    startIndex: a.startIndex, endIndex: b.endIndex };
}

/** All exposed indices address the original rows, never the merged sequence.
 * confirmAt / confirmIndex identify the latest raw observation used to discover
 * that shape. They are not trade timestamps. The last shape can still repaint.
 * Invalid or nonchronological data is rejected, never silently joined across gaps.
 */
export function analyzeChan(rows) {
  const output = { version: VERSION, status: 'insufficient', fractals: [], strokes: [], zones: [], segments: [], gaps: [],
    excludedLastDate: Array.isArray(rows) && rows.length ? rows[rows.length - 1]?.date ?? null : null,
    warnings: [...RULE_WARNINGS] };
  if (!Array.isArray(rows)) {
    output.status = 'invalid';
    output.warnings.push('K 线输入必须是按时间升序排列的数组。');
    return output;
  }
  let previousTime = -Infinity;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const dateTime = typeof row?.date === 'string' && row.date.trim() ? Date.parse(row.date) : NaN;
    if (!row || !Number.isFinite(dateTime) || dateTime <= previousTime
      || ![row.open, row.close, row.high, row.low].every(numeric)
      || row.low <= 0 || row.high < row.low
      || row.open < row.low || row.open > row.high || row.close < row.low || row.close > row.high
      || (row.volume != null && (!numeric(row.volume) || row.volume < 0))) {
      output.status = 'invalid';
      output.warnings.push(`第 ${index + 1} 根 K 线包含无效值、重复日期或非升序日期，请先核对原始数据。`);
      return output;
    }
    previousTime = dateTime;
  }
  const eligible = rows.slice(0, -1);
  if (eligible.length < 3) return output;

  const merged = [];
  let unresolved = null;
  let direction = null;
  let skippedPrefix = false;
  for (let index = 0; index < eligible.length; index += 1) {
    const bar = rawBar(eligible[index], index);
    if (!merged.length) {
      if (!unresolved) { unresolved = bar; continue; }
      direction = directionBetween(unresolved, bar);
      if (!direction) {
        // Without an independent directional pair, even identical ranges do not
        // justify choosing an up/down merge. Restart from the latest raw bar.
        skippedPrefix = true;
        unresolved = bar;
        continue;
      }
      merged.push(unresolved, bar);
      unresolved = null;
      continue;
    }
    const previous = merged[merged.length - 1];
    if (contains(previous, bar)) {
      merged[merged.length - 1] = mergeInto(previous, bar, direction);
    } else {
      direction = directionBetween(previous, bar);
      merged.push(bar);
    }
  }
  if (skippedPrefix) output.warnings.push('开头存在方向未明的包含或平价 K 线；该前缀未强行合并，不跨越它构造结构。');
  if (merged.length < 3) return output;
  output.status = 'ready';

  // Keep merged positions private: spacing is measured after containment, while
  // every coordinate exposed to the chart remains tied to original input rows.
  const candidates = [];
  for (let center = 1; center < merged.length - 1; center += 1) {
    const [left, middle, right] = [merged[center - 1], merged[center], merged[center + 1]];
    const top = middle.high > left.high && middle.high > right.high
      && middle.low > left.low && middle.low > right.low;
    const bottom = middle.low < left.low && middle.low < right.low
      && middle.high < left.high && middle.high < right.high;
    if (!top && !bottom) continue;
    const index = top ? middle.highIndex : middle.lowIndex;
    const fractal = { type: top ? 'top' : 'bottom', index, date: rows[index].date,
      price: top ? middle.high : middle.low,
      fromIndex: left.startIndex, toIndex: right.endIndex,
      confirmIndex: right.endIndex, confirmAt: rows[right.endIndex].date,
      candidate: true, mayRepaint: center === merged.length - 2 };
    output.fractals.push(fractal);
    candidates.push({ center, fractal,
      rangeLow: Math.min(left.low, middle.low, right.low),
      rangeHigh: Math.max(left.high, middle.high, right.high) });
  }

  // A later, sufficiently distant fractal must not jump over an earlier more
  // extreme price. Distance alone does not establish a valid stroke. Check the
  // entire original-price span (including both endpoint bars) and require the
  // two three-bar fractal ranges to progress in the stroke direction without
  // containing each other. Partial overlap is allowed, unlike disjoint ranges.
  function validPair(from, to) {
    if (from.fractal.type === to.fractal.type || to.center - from.center < 4) return false;
    const up = from.fractal.type === 'bottom';
    if (up ? from.rangeHigh >= to.rangeHigh || from.rangeLow >= to.rangeLow
      : to.rangeHigh >= from.rangeHigh || to.rangeLow >= from.rangeLow) return false;
    const low = up ? from.fractal.price : to.fractal.price;
    const high = up ? to.fractal.price : from.fractal.price;
    if (!(low < high)) return false;
    for (let i = from.fractal.index; i <= to.fractal.index; i++) {
      if (rows[i].low < low || rows[i].high > high) return false;
    }
    return true;
  }

  // All chains use this single merged/candidate sequence. Never restart raw
  // inclusion on a suffix: that would change the geometry being validated.
  let endpoints = [];
  const chains = [{ endpoints, recoveryIndex: null }];
  const chainId = points => `stroke-chain-${points[0].fractal.index}`;
  function deadAnchorEvidence(from, to, through) {
    const low = Math.min(from.fractal.price, to.fractal.price);
    const high = Math.max(from.fractal.price, to.fractal.price);
    let below = null, above = null;
    for (let index = to.fractal.index + 1; index <= through; index++) {
      if (below == null && rows[index].low < low) below = index;
      if (above == null && rows[index].high > high) above = index;
      if (below != null && above != null) return Math.max(below, above);
    }
    return null;
  }
  for (const [candidateIndex, current] of candidates.entries()) {
    const previous = endpoints[endpoints.length - 1];
    if (!previous) { endpoints.push(current); continue; }
    if (endpoints.length === 1) {
      // A too-close opposite fractal may still be a valid start of the first
      // stroke. Do not let the initial anchor permanently discard that start.
      // This branch must run before the same-type continue below: the new end
      // can have the same type as the abandoned initial anchor.
      let seed = validPair(previous, current) ? previous : null;
      if (!seed) {
        for (let index = 0; index < candidateIndex; index++) {
          const alternative = candidates[index];
          if (alternative.fractal.type === current.fractal.type) continue;
          // Among valid alternatives prefer the extreme price; equal prices
          // keep the earlier candidate. Only already-seen fractals are used.
          if (seed && (alternative.fractal.type === 'top'
            ? alternative.fractal.price <= seed.fractal.price
            : alternative.fractal.price >= seed.fractal.price)) continue;
          if (validPair(alternative, current)) seed = alternative;
        }
      }
      if (seed) { endpoints.splice(0, 1, seed, current); continue; }
    }
    if (previous.fractal.type === current.fractal.type) {
      const moreExtreme = current.fractal.type === 'top'
        ? current.fractal.price > previous.fractal.price : current.fractal.price < previous.fractal.price;
      const anchor = endpoints[endpoints.length - 2];
      // An extension also revalidates the whole span. If intervening prices
      // broke the anchor, preserve the earlier valid pair rather than drawing
      // a cosmetically longer but invalid stroke.
      if (moreExtreme && (!anchor || validPair(anchor, current))) {
        endpoints[endpoints.length - 1] = current;
        continue;
      }
    } else if (validPair(previous, current)) {
      endpoints.push(current);
      continue;
    }
    if (endpoints.length < 2) continue;
    // Once both old boundaries have been crossed, every future extension or
    // continuation from this terminal pair must fail raw-span extrema. Mere
    // waiting, elapsed days, or one-sided breakout is not enough to abandon it.
    const brokenAt = deadAnchorEvidence(endpoints.at(-2), previous, current.fractal.confirmIndex);
    if (brokenAt == null) continue;
    let seed = null;
    for (let index = 0; index < candidateIndex; index++) {
      const alternative = candidates[index];
      if (alternative.fractal.index <= previous.fractal.index || alternative.fractal.type === current.fractal.type) continue;
      if (seed && (alternative.fractal.type === 'top'
        ? alternative.fractal.price <= seed.fractal.price : alternative.fractal.price >= seed.fractal.price)) continue;
      if (validPair(alternative, current)) seed = alternative;
    }
    if (!seed) continue;
    const previousChainId = chainId(endpoints);
    const evidenceIndex = Math.max(brokenAt, seed.fractal.confirmIndex, current.fractal.confirmIndex);
    endpoints = [seed, current];
    chains.push({ endpoints, recoveryIndex: evidenceIndex });
    output.gaps.push({ previousChainId, nextChainId: chainId(endpoints),
      fromIndex: previous.fractal.index, toIndex: seed.fractal.index,
      evidenceIndex, evidenceAt: rows[evidenceIndex].date, reason: 'terminal_anchor_breached_both_sides' });
  }
  for (const chain of chains) {
   const points = chain.endpoints;
   if (points.length < 2) continue;
   const id = chainId(points), offset = output.strokes.length;
   for (let index = 1; index < points.length; index += 1) {
    const from = { ...points[index - 1].fractal };
    const to = { ...points[index].fractal };
    const confirmIndex = Math.max(to.confirmIndex, chain.recoveryIndex ?? 0);
    const stabilityIndex = points[index + 1]
      ? Math.max(points[index + 1].fractal.confirmIndex, chain.recoveryIndex ?? 0) : null;
    output.strokes.push({ chainId: id, from, to, fromIndex: from.index, toIndex: to.index,
      direction: from.type === 'bottom' ? 'up' : 'down',
      low: Math.min(from.price, to.price), high: Math.max(from.price, to.price),
      confirmIndex, confirmAt: rows[confirmIndex].date,
      // Becoming a non-terminal candidate needs the successor's evidence.
      // Preserve this separately from discovery of the stroke's own endpoint.
      stabilityIndex, stabilityAt: stabilityIndex == null ? null : rows[stabilityIndex].date,
      candidate: true, mayRepaint: index === points.length - 1, label: '候选笔',
      evidence: { mergedDistance: points[index].center - points[index - 1].center,
        fromFractalRange: [points[index - 1].rangeLow, points[index - 1].rangeHigh],
        toFractalRange: [points[index].rangeLow, points[index].rangeHigh],
        endpointExtrema: true } });
   }
   const strokes = output.strokes.slice(offset);
   for (let index = 2; index < strokes.length; index += 1) {
    const triple = strokes.slice(index - 2, index + 1);
    if (!triple.every(stroke => stroke.chainId === id)
      || triple.slice(1).some((stroke, i) => triple[i].toIndex !== stroke.fromIndex
        || triple[i].to.price !== stroke.from.price || triple[i].to.date !== stroke.from.date
        || triple[i].direction === stroke.direction)) continue;
    const low = Math.max(...triple.map(stroke => stroke.low));
    const high = Math.min(...triple.map(stroke => stroke.high));
    if (!(low < high)) continue;
    const first = triple[0];
    const last = triple[2];
    output.zones.push({ chainId: id, low, high, fromIndex: first.fromIndex, toIndex: last.toIndex,
      pivotIndexes: [first.fromIndex, ...triple.map(stroke => stroke.toIndex)],
      confirmIndex: last.confirmIndex, confirmAt: last.confirmAt,
      candidate: true, mayRepaint: triple.some(stroke => stroke.mayRepaint), label: '笔级重叠区候选' });
   }
   // Existing segment validation remains strict; invoke it separately instead
   // of feeding a disconnected flat array (which correctly rejects the chain).
   const segmentResult = analyzeSegments(strokes);
   const sequence = features => features.map(feature => ({ ...feature,
     strokeIndexes: feature.strokeIndexes.map(index => index + offset) }));
   output.segments.push(...segmentResult.segments.map(segment => ({ ...segment, chainId: id,
     startStrokeIndex: segment.startStrokeIndex + offset, endStrokeIndex: segment.endStrokeIndex + offset,
     evidence: { ...segment.evidence, throughStrokeIndex: segment.evidence.throughStrokeIndex + offset,
       featureSequence: sequence(segment.evidence.featureSequence), reverseSequence: sequence(segment.evidence.reverseSequence) } })));
   output.segmentRule = segmentResult.rule;
   output.warnings.push(...segmentResult.warnings);
  }
  output.segmentRule ??= 'feature-sequence-v1';
  if (output.gaps.length) output.warnings.push(`检测到 ${output.gaps.length} 处实验笔链中断，后续结构独立起笔；不代表行情缺失，不跨片段连接。`);
  if (endpoints.length >= 2 && deadAnchorEvidence(endpoints.at(-2), endpoints.at(-1), eligible.length - 1) != null) {
    output.warnings.push('末端已失去续接条件，等待后续符合原规则的独立片段；旧末笔不代表当前方向。');
  }
  output.warnings = [...new Set(output.warnings)];
  return output;
}
