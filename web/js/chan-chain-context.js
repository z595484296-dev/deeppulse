// Frozen local-chain evidence only. No algorithm recomputation or external I/O.
const fail = message => { throw new Error(`缠论解释快照不可用：${message}`); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const GAP_KEYS = ['previousChainId', 'nextChainId', 'fromIndex', 'toIndex', 'evidenceIndex', 'evidenceAt', 'reason'];
const pointEqual = (a, b) => a.index === b.index && a.date === b.date && a.price === b.price;

function chainStart(value, bars) {
  if (typeof value !== 'string' || !/^stroke-chain-(0|[1-9]\d{0,3})$/.test(value)) fail('连续链身份无效');
  const index = Number(value.slice('stroke-chain-'.length));
  if (index >= bars.length) fail('连续链起点超出闭合样本');
  return index;
}

export function chainIdFields(shape, engine, bars, fromIndex) {
  if (!Object.hasOwn(shape, 'chainId')) return {};
  if (engine !== 'local' || chainStart(shape.chainId, bars) > fromIndex) fail('结构所属链无效');
  return { chainId: shape.chainId };
}

/** All normalized strokes, before selected-view cropping, are required here. */
export function buildChainEvidence(strokes, rawGaps, bars, { engine, version, hasGaps }) {
  const required = engine === 'local' && version === 'chan-experimental-v5';
  const enabled = required || hasGaps || strokes.some(stroke => Object.hasOwn(stroke, 'chainId'));
  if (!enabled) return {};
  if (engine !== 'local' || !hasGaps || !Array.isArray(rawGaps) || rawGaps.length > 5000) fail('断链集合缺失或无效');
  const chains = [], seen = new Set();
  for (const stroke of strokes) {
    if (!stroke.confirmAt) fail('本地笔链必须保留闭合识别依据');
    const id = stroke.chainId;
    const start = chainStart(id, bars);
    let chain = chains.at(-1);
    if (chain?.chainId !== id) {
      if (seen.has(id) || start !== stroke.from.index) fail('连续链顺序或首笔起点不匹配');
      if (chain && chain.lastStroke.to.index >= stroke.from.index) fail('不同链不能重叠或共享端点');
      seen.add(id);
      chain = { chainId: id, strokeCount: 0, firstStroke: stroke, lastStroke: stroke };
      chains.push(chain);
    } else if (!pointEqual(chain.lastStroke.to, stroke.from) || chain.lastStroke.direction === stroke.direction) {
      fail('同链笔端点不连续');
    }
    chain.strokeCount++;
    chain.lastStroke = stroke;
  }
  if (rawGaps.length !== Math.max(0, chains.length - 1)) fail('断链数量与完整笔链不匹配');
  let previousEvidence = -1;
  const gaps = rawGaps.map((raw, index) => {
    if (!object(raw) || Object.keys(raw).length !== GAP_KEYS.length || !GAP_KEYS.every(key => Object.hasOwn(raw, key))) fail('断链字段无效');
    const previous = chains[index], next = chains[index + 1];
    const { fromIndex, toIndex, evidenceIndex, evidenceAt } = raw;
    if (![fromIndex, toIndex, evidenceIndex].every(value => Number.isInteger(value) && value >= 0 && value < bars.length)
      || !(fromIndex < toIndex && toIndex < evidenceIndex) || evidenceIndex <= previousEvidence
      || evidenceAt !== bars[evidenceIndex].date || raw.reason !== 'terminal_anchor_breached_both_sides'
      || raw.previousChainId !== previous.chainId || raw.nextChainId !== next.chainId
      || fromIndex !== previous.lastStroke.to.index || toIndex !== next.firstStroke.from.index) fail('断链索引、链身份或闭合证据不匹配');
    const anchor = previous.lastStroke;
    const low = Math.min(anchor.from.price, anchor.to.price), high = Math.max(anchor.from.price, anchor.to.price);
    const window = bars.slice(fromIndex + 1, evidenceIndex + 1);
    if (!window.some(bar => bar.low < low) || !window.some(bar => bar.high > high)) fail('断链缺少双侧原始价格越界证据');
    if (!next.firstStroke.confirmAt || next.firstStroke.confirmAt < evidenceAt) fail('新链笔证据不能早于恢复证据');
    previousEvidence = evidenceIndex;
    return Object.fromEntries(GAP_KEYS.map(key => [key, raw[key]]));
  });
  return { chains, gaps };
}

/** Selected shapes must stay inside a verified full-chain summary. */
export function assertChainShapes(evidence, layers, centerStudy) {
  if (!Object.hasOwn(evidence, 'chains')) return;
  const chains = new Map(evidence.chains.map(chain => [chain.chainId, chain]));
  const incoming = new Map(evidence.gaps.map(gap => [gap.nextChainId, gap]));
  const check = (shape, start, end, confirmation) => {
    const chain = chains.get(shape.chainId);
    if (!chain || start < chain.firstStroke.from.index || end > chain.lastStroke.to.index) fail('所选结构跨越断点或所属链不匹配');
    const gap = incoming.get(shape.chainId);
    if (gap && confirmation != null && confirmation < gap.evidenceAt) fail('所选结构证据早于所属链恢复');
  };
  for (const key of ['strokes', 'segments', 'zones']) for (const shape of layers[key]) {
    check(shape, key === 'zones' ? shape.fromIndex : shape.from.index,
      key === 'zones' ? shape.toIndex : shape.to.index, shape.confirmAt);
    if (key === 'strokes' && !shape.confirmAt) fail('本地笔链必须保留闭合识别依据');
  }
  for (const center of centerStudy?.centers || []) {
    check(center, center.fromIndex, center.toIndex, center.confirmAt);
    for (const seed of center.seed) {
      if (seed.chainId !== center.chainId) fail('区域种子不能跨链');
      check(seed, seed.fromIndex, seed.toIndex, seed.evidenceAt);
    }
  }
}
