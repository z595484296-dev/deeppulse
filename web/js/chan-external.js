import { compareChanFrames, withCenterStudy } from './chan-view.js?v=2.5.14';
import { esc } from './util.js?v=2.5.14';
import { chanChangesHtml } from './chan-panel.js?v=2.5.14';
import { AUTHOR_MARKER_LABELS, AUTHOR_CENTER_LABELS } from './chan-marker-view.js?v=2.5.14';

export const CHAN_PROFILES = {
  'upstream-default': '新引擎 · 作者默认',
  'extensions-off': '新引擎 · 关闭扩展',
};
const COMMIT = '27cf32b17be5311f2d64787e6b7694aa8b1dac95';
const number = n => Number.isFinite(n) ? n.toFixed(2) : '—';

function empty(profile, status = 'insufficient') {
  return { engine: 'upstream', profile, status, version: COMMIT, fractals: [], strokes: [],
    segments: [], bigSegments: [], superiorSegments: [], zones: [], upstreamCenters: [], markerSchemaVersion: null, authorMarkers: [], warnings: [] };
}

export function normalizeExternalResult(raw, closedRows, profile) {
  if (!raw || raw.commit !== COMMIT || raw.profile !== profile || raw.barsUsed !== closedRows.length
    || raw.engine !== 'chanlunym666/chanlun-engine' || raw.confirmationTiming !== 'not_provided'
    || raw.mayRevise !== true || raw.evaluatedIndex !== closedRows.length - 1)
    throw new Error('新引擎结果口径不匹配，请更新数据服务');
  const point = (index, price) => {
    if (!Number.isInteger(index) || index < 0 || index >= closedRows.length || !Number.isFinite(price))
      throw new Error('新引擎结构超出回放区间');
    return { index, date: closedRows[index].date, price };
  };
  const result = { ...empty(profile, 'ready'), warnings: raw.warnings || [], evaluatedAt: raw.evaluatedAt,
    inputHash: raw.inputHash, upstreamCenters: raw.upstreamCenters || [] };
  if (!Array.isArray(raw.fractals)) throw new Error('缺少分型结果');
  result.fractals = raw.fractals.map(f => ({ ...point(f.index, f.price),
    type: f.isTop ? 'top' : 'bottom', mayRepaint: true }));
  for (const key of ['strokes', 'segments', 'bigSegments', 'superiorSegments']) {
    if (!Array.isArray(raw[key])) throw new Error('缺少层级结果');
    result[key] = raw[key].map(edge => {
      const from = point(edge.startIndex, edge.startPrice), to = point(edge.endIndex, edge.endPrice);
      if (from.index >= to.index) throw new Error('结构时序不正确');
      return { from, to, fromIndex: from.index, toIndex: to.index,
        direction: edge.isUp ? 'up' : 'down', state: 'snapshot', mayRepaint: true,
        childStart: edge.childStart, childEnd: edge.childEnd };
    });
  }
  // An older response remains usable for its existing layers, but must never
  // masquerade as a successful empty candidate-point calculation.
  if (raw.markerSchemaVersion !== undefined) {
    if (raw.markerSchemaVersion !== 1 || !Array.isArray(raw.authorMarkers) || raw.authorMarkers.length > 20000) throw new Error('作者候选点版本或集合不匹配');
    const seen = new Set();
    result.authorMarkers = raw.authorMarkers.map(marker => {
      const fail = () => { throw new Error('作者候选点口径或回放范围不匹配'); };
      if (!marker || !Object.hasOwn(AUTHOR_MARKER_LABELS, marker.kind)) return fail();
      const p = point(marker.index, marker.price);
      const nullableIndex = value => value === null || Number.isInteger(value) && value >= 0;
      if (!nullableIndex(marker.parentCenterIndex) || !nullableIndex(marker.parentSupIndex)
        || marker.id !== `author-${marker.kind}-${marker.index}-${marker.parentCenterIndex ?? 'none'}` || seen.has(marker.id)
        || marker.side !== (marker.kind.endsWith('_buy') ? 'buy' : 'sell') || marker.filterApplied !== false
        || marker.date !== p.date || marker.observedAt !== closedRows.at(-1)?.date
        || marker.confirmationAt !== null || marker.mayRevise !== true || marker.price <= 0 || marker.price > 1e12
        || !['stroke_endpoint', 'bar_low', 'bar_high'].includes(marker.priceBasis)) return fail();
      const bar = closedRows[marker.index];
      if (marker.priceBasis === 'bar_low' && marker.price !== bar.low || marker.priceBasis === 'bar_high' && marker.price !== bar.high
        || marker.price < bar.low || marker.price > bar.high) return fail();
      if (marker.kind.startsWith('second_') && marker.priceBasis !== 'stroke_endpoint') return fail();
      if (marker.kind.startsWith('second_') && (marker.center !== null || marker.parentCenterIndex !== null || marker.parentSupIndex !== null
        || !raw.strokes.some(edge => edge.endIndex === marker.index && edge.endPrice === marker.price && edge.isUp === (marker.side === 'sell')))) return fail();
      if (marker.kind.startsWith('third_') && (marker.center == null || marker.parentCenterIndex === null || marker.parentSupIndex === null
        || marker.priceBasis !== (marker.side === 'buy' ? 'bar_low' : 'bar_high'))) return fail();
      let center = null;
      if (marker.center !== null) {
        const c = marker.center;
        if (!c || !Number.isInteger(c.fromIndex) || !Number.isInteger(c.toIndex) || c.fromIndex < 0
          || c.toIndex <= c.fromIndex || c.toIndex >= marker.index || !Number.isFinite(c.low)
          || !Number.isFinite(c.high) || c.low <= 0 || c.low >= c.high || c.high > 1e12 || !Object.hasOwn(AUTHOR_CENTER_LABELS, c.construction)
          || marker.parentCenterIndex === null) return fail();
        const native = result.upstreamCenters[marker.parentCenterIndex];
        const source = closedRows.slice(c.fromIndex, c.toIndex + 1);
        if (!native || native.parentIndex !== marker.parentSupIndex || native.startIndex !== c.fromIndex || native.endIndex !== c.toIndex
          || native.zd !== c.low || native.zg !== c.high || native.construction !== c.construction
          || c.low < Math.min(...source.map(row => row.low)) || c.high > Math.max(...source.map(row => row.high))
          || (marker.side === 'buy' ? marker.price <= c.high : marker.price >= c.low)) return fail();
        center = { fromIndex: c.fromIndex, toIndex: c.toIndex, low: c.low, high: c.high, construction: c.construction };
      }
      if (marker.parentCenterIndex !== null && marker.parentCenterIndex >= result.upstreamCenters.length
        || marker.parentSupIndex !== null && marker.parentSupIndex >= result.superiorSegments.length) return fail();
      seen.add(marker.id);
      return { id: marker.id, kind: marker.kind, side: marker.side, ...p, priceBasis: marker.priceBasis,
        parentCenterIndex: marker.parentCenterIndex, parentSupIndex: marker.parentSupIndex,
        filterApplied: false, observedAt: marker.observedAt, confirmationAt: null, mayRevise: true, center };
    });
    result.markerSchemaVersion = 1;
  }
  return result;
}

export async function buildExternalFrame(rows, count, context, profile, request) {
  if (!Object.hasOwn(CHAN_PROFILES, profile)) throw new Error('未知缠论规则');
  const size = Number.isFinite(Number(count)) ? Math.trunc(Number(count)) : rows.length;
  const prefix = rows.slice(0, Math.max(1, Math.min(rows.length, size)));
  const closedRows = prefix.slice(0, -1); // Never send the tail or unseen future to the service.
  const frameContext = { ...context, replay: prefix.length < rows.length, engine: profile,
    firstDate: prefix[0]?.date || '—', lastDate: prefix.at(-1)?.date || '—',
    evaluatedDate: closedRows.at(-1)?.date || null, evaluatedClose: closedRows.at(-1)?.close ?? null,
    sampleCount: prefix.length };
  let result = empty(profile), previous = null;
  if (closedRows.length >= 3) {
    const payload = closedRows.map(row => ({ time: row.date, open: row.open, high: row.high,
      low: row.low, close: row.close, closed: true }));
    const response = await request(payload, profile);
    result = normalizeExternalResult(response.current, closedRows, profile);
    if (closedRows.length > 3 && !response.previous) throw new Error('缺少上一根结构，无法完成回放比较');
    if (response.previous) previous = normalizeExternalResult(response.previous, closedRows.slice(0, -1), profile);
  }
  result = withCenterStudy(result, closedRows);
  if (previous) previous = withCenterStudy(previous, closedRows.slice(0, -1));
  result.excludedLastDate = prefix.at(-1)?.date || null;
  const changes = compareChanFrames(previous, result);
  changes.fromDate = prefix.at(-2)?.date || null;
  changes.toDate = prefix.at(-1)?.date || null;
  return { rows: prefix, result, context: frameContext, changes };
}

// One request at a time, coalesce slider moves, never commit obsolete responses.
export function createChanFrameQueue() {
  let revision = 0, pending = null, running = false;
  async function drain() {
    if (running) return;
    running = true;
    try {
      while (pending) {
        const job = pending; pending = null;
        try {
          const frame = await job.work();
          if (job.id === revision) job.commit(frame);
        } catch (error) { if (job.id === revision) job.fail(error); }
      }
    } finally { running = false; }
  }
  return {
    invalidate() { revision++; pending = null; },
    request(work, commit, fail) { pending = { id: ++revision, work, commit, fail }; void drain(); },
  };
}

export function externalSummaryHtml(result, context, changes, { showReading = true } = {}) {
  const last = result.strokes.at(-1);
  const label = CHAN_PROFILES[result.profile] || '新引擎';
  const summary = last ? `最近一笔${last.direction === 'up' ? '向上' : '向下'} · 结构仍可变化` : '样本内尚未形成笔';
  const centers = { single_reverse_segment: '单反向段区域（非标准中枢）',
    non_overlap_fallback: '不重叠后的回退区域（非标准中枢）',
    reverse_pair_overlap: '反向段对重叠（作者规则）' };
  const reading = `<section class="chan-reading"><span class="chan-eyebrow">${esc(label)} · ${context.replay ? '历史回放' : '当前观察'} · ${esc(context.name)} · ${esc(context.period)} · ${esc(context.adjustment)}</span>
    <h3>${esc(summary)}</h3><p>${last ? `${esc(last.from.date)} ${number(last.from.price)} → ${esc(last.to.date)} ${number(last.to.price)}。` : '可以增加样本或继续回放。'}这些是截止当前样本画出的结构，不表示转折当时已经确认。</p>
    <small>计算截至 ${esc(context.evaluatedDate || '—')} · 收盘 ${number(context.evaluatedClose)}；排除末根 ${esc(result.excludedLastDate || '—')}。${context.replay ? '顶部报价仍是当前行情。' : ''}</small></section>`;
  return `${showReading ? reading : ''}
    <div class="chan-metrics"><span><b>${result.strokes.length}</b>笔</span><span><b>${result.segments.length}</b>线段</span><span><b>${result.bigSegments.length}</b>大段</span><span><b>${result.superiorSegments.length}</b>高级段</span></div>
    ${chanChangesHtml(changes)}
    <details class="chan-rules"><summary>算法口径与区域明细</summary><p>${result.profile === 'extensions-off' ? '仅关闭 Case3/Case4 扩展，仍不是严格版缠论。' : '采用作者默认规则，启用 Case3/Case4 扩展。'}“大段/高级段”是同一份 K 线的结构层级，不是多个行情周期。</p>
    <p>所有结构均用虚线。引擎没有提供首次确认时点；“这一根新增”仅表示相邻前缀的输出不同，不保证这是整个历史中的首次出现。没有计算背驰或可执行买卖点。</p>
    <p>作者区域仅作为明细，不在 K 线中画成标准中枢：</p>
    ${result.upstreamCenters.length ? `<ul>${result.upstreamCenters.slice(-4).map(c => `<li>${esc(centers[c.construction] || '未识别规则')}：${number(c.zd)}–${number(c.zg)}</li>`).join('')}</ul>` : '<p>当前没有该层级区域，不以近似图形补齐。</p>'}
    <p>源码版本 ${esc(result.version.slice(0, 12))}；输入校验 ${esc(result.inputHash?.slice(0, 12) || '样本不足')}。</p>
    <ul>${result.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul>
    <a href="https://github.com/chanlunym666/chanlun-engine" target="_blank" rel="noopener noreferrer">查看引擎与开源许可</a></details>`;
}
