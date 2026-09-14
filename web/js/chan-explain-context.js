import { selectChanLayers, SEGMENT_STATES } from './chan-view.js?v=2.5.14';
import { analyzeCenterStudy, CENTER_RULE } from './chan-centers.js?v=2.5.14';
import { centerDecompositionSummary } from './chan-decomposition.js?v=2.5.14';
import { chainIdFields, buildChainEvidence, assertChainShapes } from './chan-chain-context.js?v=2.5.14';

const MODES = new Set(['recent', 'all', 'segments', 'bigSegments', 'superiorSegments', 'centers', 'author-points']);
const PERIODS = new Set(['日K', '周K', '月K']);
const ADJUSTMENTS = new Set(['不复权', '前复权', '后复权']);
const PROFILES = new Set(['upstream-default', 'extensions-off']);
const fail = reason => { throw new Error(`缠论解释快照不可用：${reason}`); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = value => typeof value === 'number' && Number.isFinite(value);
const requiredText = (value, label, max = 80) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\r\n\u0000]/.test(value)) fail(`${label}无效`);
  return value;
};
const dateOf = (value, label) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(`${label}日期无效`);
  const instant = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0, 10) !== value) fail(`${label}日期无效`);
  return value;
};
function freezeDeep(value) {
  for (const child of Object.values(value)) if (object(child) || Array.isArray(child)) freezeDeep(child);
  return Object.freeze(value);
}

// Snapshot-only bounded evidence. Members and unrelated application fields never
// leave the page. Recalculation rejects stale or edited lifecycle claims before
// reduction; server validation remains a shape boundary, not a second engine.
function centerStudyOf(result, bars, engine, selectedCenterId) {
  const pick = (value, keys) => {
    if (!object(value)) fail('区域证据对象无效');
    return { ...Object.fromEntries(keys.map(key => [key, value[key]])),
      ...(Object.hasOwn(value, 'chainId') ? { chainId: value.chainId } : {}) };
  };
  const unitKeys = ['fromIndex', 'toIndex', 'fromPrice', 'toPrice', 'direction', 'low', 'high', 'state', 'evidenceIndex', 'evidenceAt'];
  const eventKeys = ['kind', 'atIndex', 'evidenceIndex', 'evidenceAt', 'direction'];
  const centerKeys = ['id', 'state', 'fromIndex', 'toIndex', 'low', 'high', 'outerLow', 'outerHigh', 'formationIndex',
    'confirmIndex', 'confirmAt', 'evidenceIndex', 'evidenceAt', 'observedIndex', 'observedAt'];
  const project = source => {
    if (!object(source.centerStudy) || !Array.isArray(source.centers) || source.centers.length > 5000) fail('区域结果尚未就绪');
    const study = pick(source.centerStudy, ['rule', 'qualification', 'strict', 'inputCount', 'eligibleCount', 'reason']);
    if (study.rule !== CENTER_RULE || !['observed', 'no_overlap', 'insufficient_segments', 'pending_segments', 'partial_invalid_chain'].includes(study.reason)) fail('区域输入需要核对');
    const selected = source.centers.filter(center => center?.id === selectedCenterId);
    if ((source.centers.length && selected.length !== 1) || (!source.centers.length && selectedCenterId !== null)) fail('请明确选择一个仍存在的区域');
    const decomposition = centerDecompositionSummary(source, selectedCenterId);
    if (!decomposition) fail('分解检查尚未就绪，请重新计算');
    return { ...study, totalCount: source.centers.length, decomposition, centers: selected.map(center => {
      if (!object(center) || center.rule !== CENTER_RULE || center.qualification !== study.qualification
        || center.strict !== false || center.mayRepaint !== true || !Array.isArray(center.seed) || center.seed.length !== 3
        || !Array.isArray(center.members) || center.members.length < 3 || center.members.length > 5000
        || !Array.isArray(center.events) || !center.events.length || center.events.length > 10000) fail('区域生命周期无效');
      return { ...pick(center, centerKeys), seed: center.seed.map(unit => pick(unit, unitKeys)),
        memberCount: center.members.length, eventCount: center.events.length,
        events: center.events.slice(-6).map(event => pick(event, eventKeys)) };
    }) };
  };
  const actual = project(result);
  const expected = project(analyzeCenterStudy(result.segments, bars, { engine }));
  if (JSON.stringify(actual) !== JSON.stringify(expected)) fail('区域证据与当前闭合线段不匹配');
  return actual;
}

/** Owned closed-prefix projection. No quote, account, prompt, network or AI access. */
export function buildChanExplainSnapshot(frame, mode = 'recent', { intent } = {}) {
  if (!object(frame) || !object(frame.result) || !object(frame.context)) fail('缺少结构结果或样本口径');
  const { result, context } = frame;
  if (result.status !== 'ready') fail('结构尚未就绪');
  if (!MODES.has(mode)) fail('当前视图不支持解释');
  if (intent !== undefined && intent !== 'trade_scenarios') fail('未知研究意图');
  const engine = result.engine == null || result.engine === 'local' ? 'local' : result.engine;
  if (!['local', 'upstream'].includes(engine)) fail('未知计算引擎');
  const profile = engine === 'local' ? 'local' : result.profile;
  if (engine === 'upstream' && !PROFILES.has(profile)) fail('未知引擎规则');
  if (engine === 'local' && ['bigSegments', 'superiorSegments', 'author-points'].includes(mode)) fail('本地规则不支持此层级');
  if (!PERIODS.has(context.period) || !ADJUSTMENTS.has(context.adjustment)) fail('周期或复权口径无效');
  if (typeof context.replay !== 'boolean') fail('缺少回放标志');
  const code = requiredText(context.code, '标的代码', 24);
  if (!/^[A-Za-z0-9._:-]+$/.test(code)) fail('标的代码无效');
  const name = requiredText(context.name, '标的名称');
  const warningContext = {};
  if (Object.hasOwn(context, 'dataWarning')) {
    const warning = requiredText(context.dataWarning, '数据缺口提示', 300);
    if (/[\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(warning)) fail('数据缺口提示须为单行文本');
    warningContext.dataWarning = warning;
  }
  const version = requiredText(result.version, '规则版本', 128);
  if (!/^[A-Za-z0-9._:-]+$/.test(version)) fail('规则版本无效');
  const selectedCenterId = context.selectedCenterId;
  if (mode === 'centers' && selectedCenterId !== null
    && (typeof selectedCenterId !== 'string' || !/^segment-center-\d{1,4}-\d{1,4}$/.test(selectedCenterId))) fail('区域选择无效');
  const selectedMarkerId = context.selectedMarkerId;
  if (mode === 'author-points' && selectedMarkerId !== null
    && (typeof selectedMarkerId !== 'string' || !/^author-(second|third)_(buy|sell)-\d{1,4}-(none|\d{1,4})$/.test(selectedMarkerId))) fail('候选点选择无效');
  if (!Array.isArray(frame.rows) || frame.rows.length < 3 || frame.rows.length > 5001) fail('闭合样本应为 2 至 5000 根');
  let previousDate = '';
  const bars = frame.rows.slice(0, -1).map(row => {
    if (!object(row)) fail('K线格式无效');
    const date = dateOf(row.date, 'K线');
    if (date <= previousDate) fail('K线日期不递增');
    previousDate = date;
    const { open, high, low, close } = row;
    if (![open, high, low, close].every(finite) || low <= 0 || high < low || open < low || open > high || close < low || close > high) fail('K线价格无效');
    return { date, open, high, low, close };
  });
  const firstDate = dateOf(context.firstDate, '样本起点');
  const evaluatedDate = dateOf(context.evaluatedDate, '计算截止');
  const excludedLastDate = dateOf(result.excludedLastDate, '排除末根');
  if (firstDate !== bars[0].date || evaluatedDate !== bars.at(-1).date
    || excludedLastDate !== frame.rows.at(-1)?.date || excludedLastDate <= evaluatedDate
    || (context.lastDate != null && context.lastDate !== excludedLastDate)) fail('首尾日期或计算截止不匹配');

  const indexOf = value => {
    if (!Number.isInteger(value) || value < 0 || value >= bars.length) fail('图形索引超出闭合样本');
    return value;
  };
  const pointOf = (point, index) => {
    if (!object(point)) fail('缺少结构端点');
    index = indexOf(index);
    if (point.index != null && point.index !== index) fail('结构端点索引冲突');
    if (point.date !== bars[index].date) fail('结构索引与日期不匹配');
    if (!finite(point.price) || point.price < bars[index].low || point.price > bars[index].high) fail('结构端点价格无效');
    return { index, date: point.date, price: point.price };
  };
  const confirmation = (shape, endIndex) => {
    // Upstream provides no first-confirmation timing: never forward an injected one.
    if (engine === 'upstream' || shape.confirmAt == null) return {};
    const confirmAt = dateOf(shape.confirmAt, '识别依据');
    const index = bars.findIndex(bar => bar.date === confirmAt);
    if (index < endIndex || index < 0 || (shape.confirmIndex != null && shape.confirmIndex !== index)) fail('识别依据超出样本或索引不匹配');
    return { confirmAt };
  };
  const fractalOf = shape => {
    if (!object(shape) || !['top', 'bottom'].includes(shape.type)) fail('分型类型无效');
    const point = pointOf(shape, shape.index);
    return { ...point, type: shape.type, ...confirmation(shape, point.index) };
  };
  const edgeOf = (shape, layer) => {
    if (!object(shape) || !['up', 'down'].includes(shape.direction)) fail('结构方向无效');
    const from = pointOf(shape.from, shape.fromIndex ?? shape.from?.index);
    const to = pointOf(shape.to, shape.toIndex ?? shape.to?.index);
    if (from.index >= to.index) fail('结构端点时序无效');
    if (shape.direction === 'up' ? to.price <= from.price : to.price >= from.price) fail('结构方向与端点价格不匹配');
    let state;
    if (engine === 'upstream') {
      if (shape.state !== 'snapshot') fail('上游结构状态无效');
      state = 'snapshot';
    } else if (layer === 'strokes') {
      if (shape.state != null && shape.state !== 'candidate') fail('候选笔状态无效');
      state = 'candidate';
    } else {
      if (!Object.hasOwn(SEGMENT_STATES, shape.state)) fail('本地线段状态无效');
      state = shape.state;
    }
    return { from, to, direction: shape.direction, state, ...confirmation(shape, to.index),
      ...chainIdFields(shape, engine, bars, from.index) };
  };
  const zoneOf = shape => {
    if (engine === 'upstream') fail('上游作者区域不能作为标准重叠区发送');
    if (!object(shape)) fail('重叠区格式无效');
    const fromIndex = indexOf(shape.fromIndex), toIndex = indexOf(shape.toIndex);
    if (fromIndex >= toIndex || !finite(shape.low) || !finite(shape.high) || shape.low <= 0 || shape.low >= shape.high) fail('重叠区范围无效');
    return { fromIndex, toIndex, low: shape.low, high: shape.high, ...confirmation(shape, toIndex),
      ...chainIdFields(shape, engine, bars, fromIndex) };
  };
  const arrays = {};
  for (const key of ['fractals', 'strokes', 'segments', 'zones', 'bigSegments', 'superiorSegments']) {
    if (result[key] != null && !Array.isArray(result[key])) fail('结构集合格式无效');
    arrays[key] = result[key] || [];
  }
  let markerStudy;
  if (mode === 'author-points') {
    if (result.markerSchemaVersion !== 1 || !Array.isArray(result.authorMarkers) || result.authorMarkers.length > 20000) fail('作者候选点尚未就绪，请更新数据服务');
    const matches = result.authorMarkers.filter(marker => marker?.id === selectedMarkerId);
    if ((selectedMarkerId === null && result.authorMarkers.length) || (selectedMarkerId !== null && matches.length !== 1)) fail('所选候选点本帧已不再输出，请重新选择');
    const kinds = { second_buy: ['buy', 'stroke_endpoint'], second_sell: ['sell', 'stroke_endpoint'], third_buy: ['buy', 'bar_low'], third_sell: ['sell', 'bar_high'] };
    const markers = matches.map(marker => {
      if (!Object.hasOwn(kinds, marker.kind) || marker.side !== kinds[marker.kind][0] || marker.priceBasis !== kinds[marker.kind][1]) fail('作者候选类型或价格口径无效');
      const point = pointOf(marker, marker.index);
      if (marker.observedAt !== evaluatedDate || marker.confirmationAt !== null || marker.mayRevise !== true || marker.filterApplied !== false) fail('作者候选时点或过滤口径无效');
      const parent = marker.parentCenterIndex, sup = marker.parentSupIndex;
      let center = null;
      if (marker.kind.startsWith('second_')) {
        if (parent !== null || sup !== null || marker.center !== null) fail('二类候选不能补造父级来源');
      } else {
        if (![parent, sup].every(value => Number.isInteger(value) && value >= 0 && value < 5000) || !object(marker.center)) fail('三类候选缺少作者区域');
        const raw = marker.center, fromIndex = indexOf(raw.fromIndex), toIndex = indexOf(raw.toIndex);
        if (!(fromIndex < toIndex && toIndex < point.index) || ![raw.low, raw.high].every(finite) || raw.low <= 0 || raw.low >= raw.high
          || !['single_reverse_segment', 'reverse_pair_overlap', 'non_overlap_fallback'].includes(raw.construction)) fail('作者区域范围无效');
        const source = bars.slice(fromIndex, toIndex + 1);
        if (raw.low < Math.min(...source.map(bar => bar.low)) || raw.high > Math.max(...source.map(bar => bar.high))) fail('作者区域超出来源范围');
        if (marker.kind === 'third_buy' ? point.price !== bars[point.index].low || point.price <= raw.high
          : point.price !== bars[point.index].high || point.price >= raw.low) fail('三类候选终点条件不成立');
        center = { fromIndex, toIndex, low: raw.low, high: raw.high, construction: raw.construction };
      }
      if (marker.id !== `author-${marker.kind}-${point.index}-${parent ?? 'none'}`) fail('作者候选身份不匹配');
      return { id: marker.id, kind: marker.kind, side: marker.side, ...point, priceBasis: marker.priceBasis,
        parentCenterIndex: parent, parentSupIndex: sup, filterApplied: false,
        observedAt: evaluatedDate, confirmationAt: null, mayRevise: true, center };
    });
    markerStudy = { schemaVersion: 1, ruleVersion: 'upstream-markers-v1', selectedMarkerId, markers };
  }
  const selected = ['centers', 'author-points'].includes(mode) ? { fractals: [], strokes: [], segments: [], zones: [] } : selectChanLayers(arrays, mode);
  const layers = {
    fractals: selected.fractals.map(fractalOf),
    strokes: selected.strokes.map(shape => edgeOf(shape, 'strokes')),
    segments: (selected.segments || []).map(shape => edgeOf(shape, 'segments')),
    zones: selected.zones.map(zoneOf),
  };
  // Continuity belongs to the full frozen result, not just the visible tail.
  const hasGaps = Object.hasOwn(result, 'gaps');
  const usesChains = version === 'chan-experimental-v5' || hasGaps
    || ['strokes', 'segments', 'zones'].some(key => arrays[key].some(shape => object(shape) && Object.hasOwn(shape, 'chainId')));
  const chainEvidence = usesChains ? buildChainEvidence(arrays.strokes.map(shape => edgeOf(shape, 'strokes')), result.gaps,
    bars, { engine, version, hasGaps }) : {};
  const centerStudy = mode === 'centers' ? centerStudyOf(result, bars, engine, selectedCenterId) : undefined;
  assertChainShapes(chainEvidence, layers, centerStudy);
  return freezeDeep({ schemaVersion: 1,
    context: { code, name, period: context.period, adjustment: context.adjustment,
      firstDate, evaluatedDate, excludedLastDate, replay: context.replay,
        engine, profile, version, mode, ...warningContext, ...(intent ? { intent } : {}), ...(mode === 'centers' ? { selectedCenterId } : {}), ...(mode === 'author-points' ? { selectedMarkerId } : {}) }, bars, layers,
    ...chainEvidence, ...(centerStudy ? { centerStudy } : {}), ...(markerStudy ? { markerStudy } : {}) });
}
