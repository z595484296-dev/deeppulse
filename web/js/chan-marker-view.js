import { esc } from './util.js?v=2.5.14';

export const AUTHOR_MARKER_LABELS = { second_buy: '二买候选', second_sell: '二卖候选', third_buy: '三买候选', third_sell: '三卖候选' };
export const AUTHOR_CENTER_LABELS = { single_reverse_segment: '单反向段区域（非标准中枢）', non_overlap_fallback: '不重叠后的回退区域（非标准中枢）', reverse_pair_overlap: '反向段对重叠（作者规则）' };

// Presentation only: never use this text as geometry, evidence or a threshold.
export function formatAuthorPrice(value) {
  if (!Number.isFinite(value)) return '—';
  const original = String(value);
  const [coefficient, exponent = '0'] = original.toLowerCase().split('e');
  const decimals = Math.max(0, (coefficient.split('.')[1]?.length || 0) - Number(exponent));
  if (decimals <= 4) return original;
  return `约${value.toFixed(4).replace(/\.?0+$/, '')}`;
}

export function resolveMarkerSelection(markers, choice = 'latest') {
  const list = Array.isArray(markers) ? markers : [];
  const marker = choice === 'latest' ? [...list].sort((a, b) => a.index - b.index || a.id.localeCompare(b.id)).at(-1) : list.find(item => item.id === choice);
  return { id: marker?.id || (choice === 'latest' ? null : choice), marker: marker || null, missing: choice !== 'latest' && !marker };
}

export function readChanMarker(result, selectedId) {
  if (result?.engine !== 'upstream') return { state: 'unsupported', title: '当前规则未提供作者候选点', detail: '请在计算规则中选择新引擎；不会自动切换算法或用模型推演代替。' };
  if (result.status !== 'ready' || result.markerSchemaVersion !== 1 || !Array.isArray(result.authorMarkers)) return { state: 'unavailable', title: '作者候选点尚未就绪', detail: '尚未收到版本匹配的候选点结果，请更新数据服务后重试；这不表示样本没有候选。' };
  const selected = resolveMarkerSelection(result.authorMarkers, selectedId == null ? 'latest' : selectedId);
  if (selected.missing) return { state: 'missing', title: '所选候选点本帧已不再输出', detail: '原选择保持不变，请重新选择或跟随最新候选；不以其他点替代。' };
  if (!selected.marker) return { state: 'empty', title: '本样本暂无作者候选点', detail: '当前闭合前缀未输出二买、二卖、三买或三卖候选；可解释这个缺口，不补造点位。' };
  const marker = selected.marker;
  return { state: 'snapshot', marker, title: `${AUTHOR_MARKER_LABELS[marker.kind]} · ${formatAuthorPrice(marker.price)} · ${marker.date}`, detail: `作者规则落点，观察截至 ${marker.observedAt}；首次确认时点未知，后续前缀可能撤回或移动。` };
}

export function markerPickerHtml(markers, choice = 'latest') {
  const option = (id, title) => `<option value="${esc(id)}"${id === choice ? ' selected' : ''}>${esc(title)}</option>`;
  const { missing } = resolveMarkerSelection(markers, choice);
  return option('latest', '跟随最新候选') + (missing ? option(choice, '原候选本帧已不输出 · 请重选') : '')
    + [...markers].sort((a, b) => b.index - a.index || a.id.localeCompare(b.id)).map(m => option(m.id, `${m.date} · ${AUTHOR_MARKER_LABELS[m.kind]} · ${formatAuthorPrice(m.price)}`)).join('');
}

export function markerZoomRange(marker, rows) {
  if (!marker || !rows[marker.index]) return null;
  return { startValue: rows[Math.max(0, marker.index - 8)].date, endValue: rows[Math.min(rows.length - 1, marker.index + 8)].date };
}

export function chanMarkerDetailsHtml(result, context) {
  const reading = readChanMarker(result, context.selectedMarkerId), marker = reading.marker;
  const basis = { stroke_endpoint: '作者笔端点', bar_low: '落点 K 线最低价', bar_high: '落点 K 线最高价' };
  const condition = marker?.center ? marker.side === 'buy'
    ? `端点最低价 ${marker.price} > 作者区域上沿 ${marker.center.high}`
    : `端点最高价 ${marker.price} < 作者区域下沿 ${marker.center.low}` : '';
  return `<section class="chan-selected-evidence"><h3>${esc(reading.title)}</h3><p>${esc(reading.detail)}</p>${marker ? `<p>落点依据：${esc(basis[marker.priceBasis])}；${esc(marker.date)} 是图形落点日，不是首次可知日。当前未应用上游联合过滤。</p><p>${marker.center ? `关联作者区域：${esc(AUTHOR_CENTER_LABELS[marker.center.construction])} · ${esc(marker.center.low)}–${esc(marker.center.high)}。${esc(condition)}；只检验该端点，不证明整个回试过程从未进入区域。` : '本点未提供关联作者区域或完整 A/B/C 比较链，不补用本地线段代理区域。'}</p>` : ''}<details class="chan-rules"><summary>作者规则与落点说明</summary>${marker ? `<p>原始落点价格：${esc(marker.price)}。标题及选择器的“约”仅为简洁展示，图形坐标、条件比较与 AI 快照仍使用原值。</p>` : ''}<p>二买/二卖使用作者笔端点规则；三买/三卖按作者区域及对应回试端点规则输出，不是本地中枢研究的计算结果，也不是自动下单指令。</p><p>作者区域分为：${Object.values(AUTHOR_CENTER_LABELS).map(esc).join('；')}。保留原始类别，不统一称为严格中枢。</p><p>候选落点与确认时点不同。回放仅比较已计算前缀，新增、移动或撤回不证明首次出现；模型的买卖点推演与这些作者规则候选分别标注。</p></details></section>`;
}
