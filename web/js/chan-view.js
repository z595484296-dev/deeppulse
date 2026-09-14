import { analyzeChan } from './chan-analysis.js?v=2.5.14';
import { analyzeCenterStudy } from './chan-centers.js?v=2.5.14';

// Calculate lifecycle on the same closed prefix as the displayed segments.
// Never derive this from a full-sample result and then crop rectangles by date.
export function withCenterStudy(result, closedRows) {
  return { ...result, ...analyzeCenterStudy(result.segments || [], closedRows,
    { engine: result.engine === 'upstream' ? 'upstream' : 'local' }) };
}

// Replay is a prefix recomputation, never a filter on structures computed with
// later prices. The last observed bar remains excluded by the same live rule.
export function buildChanFrame(rows, count, context = {}) {
  const source = Array.isArray(rows) ? rows : [];
  const size = count != null && Number.isFinite(Number(count)) ? Math.trunc(Number(count)) : source.length;
  const length = Math.max(0, Math.min(source.length, size));
  const prefix = source.slice(0, length);
  const result = withCenterStudy(analyzeChan(Array.isArray(rows) ? prefix : rows), prefix.slice(0, -1));
  const observed = prefix.at(-1);
  const eligible = prefix.at(-2);
  const frameContext = { ...context, replay: length < source.length,
    firstDate: prefix[0]?.date || '—', lastDate: observed?.date || '—',
    evaluatedDate: eligible?.date || null, evaluatedClose: eligible?.close ?? null,
    sampleCount: length };
  const previous = length > 1 ? withCenterStudy(analyzeChan(prefix.slice(0, -1)), prefix.slice(0, -2)) : null;
  const changes = compareChanFrames(previous, result);
  changes.fromDate = prefix.at(-2)?.date || null;
  changes.toDate = observed?.date || null;
  return { rows: prefix, result, context: frameContext, changes };
}

// Compare adjacent observed prefixes, not UI visits: moving backwards, jumping
// the slider or reloading always gives the same explanation for the same frame.
// These events describe this algorithm's output, not market or trade events.
export function compareChanFrames(previous, current) {
  const output = { status: 'ready', events: [], counts: { added: 0, removed: 0, extended: 0, revised: 0, evidence: 0 } };
  if (!previous) return { ...output, status: 'initial' };
  if (current.status === 'invalid' || previous.status === 'invalid') return { ...output, status: 'invalid' };
  const specs = [
    ['fractals', '分型', shape => `${shape.type}:${shape.date}`],
    ['strokes', '候选笔', shape => `${shape.direction}:${shape.from.date}`],
    ['segments', current.engine === 'upstream' ? '作者规则线段' : '特征序列线段', shape => `${shape.direction}:${shape.from.date}`],
    ['bigSegments', '作者规则大段', shape => `${shape.direction}:${shape.from.date}`],
    ['superiorSegments', '作者规则高级段', shape => `${shape.direction}:${shape.from.date}`],
    ['zones', '笔级重叠区', shape => String(shape.fromIndex)],
    ['gaps', '独立片段起点', shape => `${shape.previousChainId}:${shape.nextChainId}`],
    ['centers', '线段区域', shape => shape.id],
    ['authorMarkers', '作者候选点', shape => shape.id],
  ];
  const geometry = (kind, shape) => kind === 'gaps' ? [shape.fromIndex, shape.toIndex]
    : ['fractals', 'authorMarkers'].includes(kind) ? [shape.index, shape.price, shape.center]
    : ['strokes','segments','bigSegments','superiorSegments'].includes(kind) ? [shape.fromIndex, shape.toIndex, shape.from.price, shape.to.price]
      : [shape.fromIndex, shape.toIndex, shape.low, shape.high, shape.pivotIndexes];
  const brief = (kind, shape) => kind === 'gaps' ? { fromIndex: shape.fromIndex, toIndex: shape.toIndex,
      evidenceAt: shape.evidenceAt, previousChainId: shape.previousChainId, nextChainId: shape.nextChainId }
    : kind === 'authorMarkers' ? { date: shape.date, price: shape.price, type: shape.kind, observedAt: shape.observedAt }
    : kind === 'fractals'
    ? { date: shape.date, price: shape.price, type: shape.type, confirmAt: shape.confirmAt, mayRepaint: shape.mayRepaint }
    : ['strokes','segments','bigSegments','superiorSegments'].includes(kind) ? { fromDate: shape.from.date, toDate: shape.to.date, fromPrice: shape.from.price, toPrice: shape.to.price, direction: shape.direction, confirmAt: shape.confirmAt, mayRepaint: shape.mayRepaint, state: shape.state }
      : { low: shape.low, high: shape.high, fromIndex: shape.fromIndex, toIndex: shape.toIndex, confirmAt: shape.confirmAt, mayRepaint: shape.mayRepaint,
        ...(kind === 'centers' ? { state: shape.state, evidenceAt: shape.evidenceAt, eventCount: shape.events.length,
          outerLow: shape.outerLow, outerHigh: shape.outerHigh } : {}) };
  for (const [kind, label, key] of specs) {
    const before = new Map((previous[kind] || []).map(shape => [key(shape), shape]));
    const after = new Map((current[kind] || []).map(shape => [key(shape), shape]));
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const old = before.get(id), next = after.get(id);
      let action;
      if (!old) action = 'added';
      else if (!next) action = 'removed';
      else if (JSON.stringify(geometry(kind, old)) !== JSON.stringify(geometry(kind, next))) {
        action = kind === 'centers' && next.low === old.low && next.high === old.high && next.toIndex > old.toIndex ? 'extended'
          : ['strokes','segments','bigSegments','superiorSegments'].includes(kind) && next.toIndex > old.toIndex
          && (next.direction === 'up' ? next.to.price > old.to.price : next.to.price < old.to.price) ? 'extended' : 'revised';
      } else if (old.confirmIndex !== next.confirmIndex || old.mayRepaint !== next.mayRepaint || old.state !== next.state
        || kind === 'gaps' && old.evidenceIndex !== next.evidenceIndex
        || kind === 'centers' && (old.evidenceIndex !== next.evidenceIndex || old.outerLow !== next.outerLow
          || old.outerHigh !== next.outerHigh || JSON.stringify(old.events) !== JSON.stringify(next.events))) action = 'evidence';
      if (!action) continue;
      output.counts[action]++;
      output.events.push({ kind, label, action, before: old ? brief(kind, old) : null, after: next ? brief(kind, next) : null });
    }
  }
  return output;
}

export function chanReading(result, context) {
  const stroke = result.strokes.at(-1);
  const zone = result.zones.filter(item => !stroke?.chainId || item.chainId === stroke.chainId).at(-1);
  const price = context.evaluatedClose;
  if (result.status === 'invalid') return { title: '数据需要核对', detail: '本次不画结构，先查看下方校验原因。', relation: null };
  if (!stroke) return { title: '结构还在形成', detail: '当前样本尚不足以形成候选笔；可以增加样本或继续回放。', relation: null };
  const direction = stroke.direction === 'up' ? '上行' : '下行';
  let relation = null;
  if (zone && Number.isFinite(price)) relation = price > zone.high ? 'above' : price < zone.low ? 'below' : 'inside';
  const label = { above: '位于最近重叠区上方', below: '位于最近重叠区下方', inside: '处于最近重叠区内' }[relation];
  return { title: label || `最近候选笔${direction}`, relation,
    detail: `末笔候选${direction}，后续可能延伸或重画。${label ? '这里只比较最后参与计算的收盘价与该区间，不代表有效突破或买卖时机。' : '当前未形成可比较的笔级重叠区。'}` };
}

export function selectChanLayers(result, mode = 'recent') {
  if (mode === 'author-points') return { fractals: [], strokes: [], zones: [], segments: [], centers: [],
    authorMarkers: result.engine === 'upstream' && result.markerSchemaVersion === 1 ? result.authorMarkers || [] : [] };
  if (mode === 'off') return { fractals: [], strokes: [], zones: [], segments: [], centers: [] };
  if (mode === 'centers') return { fractals: [], strokes: [], zones: [], segments: result.segments || [], centers: result.centers || [] };
  if (['bigSegments', 'superiorSegments'].includes(mode)) return { fractals: [], strokes: [], zones: [], segments: result[mode] || [] };
  if (mode === 'segments') return { fractals: [], strokes: [], zones: [], segments: result.segments || [] };
  if (mode === 'all') return { fractals: result.fractals, strokes: result.strokes, zones: result.zones, segments: result.segments || [] };
  // The compact view is one current structural fragment, not a montage of the
  // last three strokes/last zone from unrelated historical chains.
  const chainId = result.strokes.at(-1)?.chainId;
  const strokes = (chainId ? result.strokes.filter(stroke => stroke.chainId === chainId) : result.strokes).slice(-3);
  const indexes = new Set(strokes.flatMap(stroke => [stroke.fromIndex, stroke.toIndex]));
  return { strokes, zones: (chainId ? result.zones.filter(zone => zone.chainId === chainId) : result.zones).slice(-1), segments: [],
    fractals: strokes.length ? result.fractals.filter(point => indexes.has(point.index)) : result.fractals.slice(-2) };
}

export const SEGMENT_STATES = { forming: '正在形成', waiting_gap: '等待反向序列', waiting_stroke: '等待末笔稳定', rule_met: '已满足实验规则' };
