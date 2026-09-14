import { esc } from './util.js?v=2.5.14';
import { CENTER_RULE } from './chan-centers.js?v=2.5.14';
import { centerDecompositionSummary } from './chan-decomposition.js?v=2.5.14';

const QUALIFICATIONS = new Set(['experimental_segments', 'snapshot_segments']);
const REASONS = new Set(['observed', 'no_overlap', 'insufficient_segments', 'pending_segments', 'partial_invalid_chain']);
const STATES = new Set(['extending', 'awaiting_return', 'outside_return']);
export const CENTER_STATES = { extending: '区域延伸', awaiting_return: '等待回试', outside_return: '已记录区域外回试' };
const EVENTS = { formed: '三段重叠形成区域', extended: '沿用原区域', departed: '出现离开段',
  returned: '回到区域', boundary_touch: '触及区域边界', outside_return: '回试段仍在区域外' };
const number = value => typeof value === 'number' && Number.isFinite(value);
const price = value => number(value) ? String(value) : '待核对';
const label = value => value == null || value === '' ? '未知' : String(value);
const validCenter = (center, qualification) => center && center.rule === CENTER_RULE
  && center.qualification === qualification && center.strict === false && center.mayRepaint === true
  && STATES.has(center.state) && number(center.low) && number(center.high) && center.low > 0 && center.low < center.high
  && Array.isArray(center.seed) && center.seed.length === 3 && Array.isArray(center.events);

/** Price location is separate from the region's historical lifecycle. Use the
 * same closed-prefix date; never borrow a current quote during replay. */
export function centerPricePosition(center, context = {}) {
  const close = context?.evaluatedClose;
  if (!center || !number(close) || close <= 0 || !number(center.low) || !number(center.high)
    || center.low <= 0 || center.low >= center.high || typeof context.evaluatedDate !== 'string'
    || !/^\d{4}-\d{2}-\d{2}$/.test(context.evaluatedDate) || center.observedAt !== context.evaluatedDate) return null;
  const relation = close > center.high ? 'above' : close < center.low ? 'below'
    : close === center.high ? 'upper_boundary' : close === center.low ? 'lower_boundary' : 'inside';
  return { relation, close, low: center.low, high: center.high, evaluatedAt: context.evaluatedDate,
    distanceToLow: Math.abs(close - center.low), distanceToHigh: Math.abs(close - center.high) };
}

function notice(title, detail, state = 'empty') {
  return `<section class="chan-center-study" data-state="${esc(state)}"><h3>线段区域观察</h3><p>${esc(title)}</p><small>${esc(detail)}</small></section>`;
}

function decompositionHtml(result, center) {
  const summary = centerDecompositionSummary(result, center.id);
  if (!summary) return '<p>分解检查尚未就绪；不能把这些区域直接合并为更高级别走势。</p>';
  const shared = summary.sharedEvidenceCount;
  const members = new Set((center.members || []).map(unit => unit.id));
  const alternatives = result.decomposition.candidates.filter(candidate => !candidate.displayed
    && candidate.unitIds.some(id => members.has(id)));
  const items = alternatives.slice(0, 12).map(candidate => `<li>样本第 ${esc(candidate.fromIndex + 1)}–${esc(candidate.toIndex + 1)} 根：${esc(price(candidate.low))}–${esc(price(candidate.high))}；证据截至 ${esc(label(candidate.evidenceAt))}</li>`).join('');
  return `<details class="chan-decomposition"><summary>分解检查 · 尚不能向上递归</summary>
    <p>${shared ? `所选区域有 ${esc(shared)} 段也被其他区域引用为观察证据，不能重复当作两个已完成走势的组成。` : '所选区域暂未发现跨区域共享的观察段；这不等于已完成走势。'}</p>
    <p>扫描本次有效链的全部相邻三段，得到 ${esc(summary.candidateCount)} 个正宽重叠窗口，其中 ${esc(summary.alternativeCount)} 个未单独画框。它们是待裁决的分解备选，不是遗漏中枢，也不是额外交易信号。</p>
    <p>与所选区域关联的备选有 ${esc(summary.relatedAlternativeCount)} 个${alternatives.length > 12 ? '，下方仅展示前 12 个' : ''}。${items ? '' : '当前没有可列出的关联备选。'}</p>${items ? `<ul>${items}</ul>` : ''}
    <p>尚缺次级走势的完成依据、互不重复的成员归属与级别；共享证据不等于共同成员。不会把画出的矩形或外围重叠直接判为趋势或级别扩张。</p></details>`;
}

/** Shared selection and reading for the chart, evidence and accessible picker.
 * undefined follows the latest; explicit null never silently selects another area.
 */
export function readChanCenter(result = {}, selectedCenterId) {
  const study = result?.centerStudy;
  if (!study || study.rule !== CENTER_RULE || study.strict !== false || !QUALIFICATIONS.has(study.qualification)
    || !REASONS.has(study.reason) || !Array.isArray(result.centers) || result.status === 'invalid') {
    return { state: 'invalid', title: '区域数据需要核对', detail: '暂不展示残留区域，也不使用其他结构补齐。', center: null };
  }
  const center = selectedCenterId === undefined ? result.centers.at(-1) : result.centers.find(item => item.id === selectedCenterId);
  const snapshot = study.qualification === 'snapshot_segments';
  if (!center && result.centers.length) return { state: 'selection_missing', title: '原区域已不在当前计算结果中',
    detail: '区域可能因回放或重算撤回。请选择另一区域，或切回“跟随最近区域”；不会自动换框。', center: null };
  if (!center) {
    const title = study.reason === 'pending_segments' ? '线段仍在形成，暂未形成区域'
      : study.reason === 'partial_invalid_chain' ? '线段链有缺口，暂不拼接区域'
      : study.reason === 'no_overlap' ? '当前样本未出现三段有效重叠' : '就绪线段不足，暂未形成区域';
    return { state: study.reason, title, detail: `当前 ${study.eligibleCount} 段几何就绪，共 ${study.inputCount} 段。等待连续三段形成正宽重叠，不以笔级区域补齐。`, center: null };
  }
  if (!validCenter(center, study.qualification)) return { state: 'invalid', title: '所选区域需要核对',
    detail: '不回退到其他区域。请重新计算后再查看。', center: null };
  const caution = study.reason === 'partial_invalid_chain' ? '线段链有缺口，仅保留有效连续片段。'
    : study.reason === 'pending_segments' ? '尾部线段尚未就绪，本说明仅依据已就绪前缀。' : '';
  const detail = center.state === 'awaiting_return' ? '已出现离开段，等待后续就绪线段判断是否返回。'
    : center.state === 'outside_return' ? '已记录的该次回试整段位于原区域外；当前价格位置另行比较。'
    : center.events.some(event => event.kind === 'returned') ? '回试已回到原区域，仍沿用最初三段的固定范围。'
    : '连续三段形成重叠，后续延伸不滚动缩窄原范围。';
  return { state: center.state, title: `${CENTER_STATES[center.state]} · ${price(center.low)}–${price(center.high)}`,
    detail: `${detail}${caution}`, center, snapshot, caution };
}

/** Display only an already calculated result; no fetching, mutation, AI or trading actions.
 * Native details/summary keeps evidence keyboard-accessible and collapsed by default.
 */
export function chanCenterStudyHtml(result = {}, { selectedCenterId } = {}) {
  const study = result?.centerStudy;
  if (!study || study.rule !== CENTER_RULE || study.strict !== false || !QUALIFICATIONS.has(study.qualification)
    || !REASONS.has(study.reason) || !Array.isArray(result.centers)) {
    return notice('区域数据尚未就绪或需要核对', '暂不展示残留区域，也不使用其他结构补齐。', 'invalid');
  }
  const snapshot = study.qualification === 'snapshot_segments';
  const boundary = snapshot
    ? '上游可变快照：首次确认时点未知，后续可能重画。仅作线段区域观察，不是严格递归中枢或买卖点。'
    : '本地实验规则：满足当前条件不等于永久确认。仅作线段区域观察，不是严格递归中枢或买卖点。';
  if (!result.centers.length) {
    const title = study.reason === 'pending_segments' ? '线段仍在形成，暂未形成可观察区域'
      : study.reason === 'partial_invalid_chain' ? '线段链存在缺口，暂不拼接区域'
      : study.reason === 'no_overlap' ? '本次样本未出现三段正宽重叠区域' : '就绪线段不足，暂未形成可观察区域';
    return notice(title, boundary, study.reason);
  }
  const center = selectedCenterId === undefined ? result.centers.at(-1) : result.centers.find(item => item.id === selectedCenterId);
  if (!center) return notice('原区域已不在当前计算结果中', '请选择另一区域；不会悄悄改用最近区域。', 'selection_missing');
  if (!validCenter(center, study.qualification)) {
    return notice('最近区域数据需要核对', '暂不回退显示更早区域，避免把旧结果误作当前结果。', 'invalid');
  }
  const returned = center.events.some(event => event?.kind === 'returned');
  const summary = center.state === 'awaiting_return' ? '出现离开区域的线段，正在等待后续回试'
    : center.state === 'outside_return' ? '已观察到离开后的回试，但整段仍未回到原区域'
    : returned ? '已观察到回到原区域，继续沿用最初的价格范围' : '三段形成重叠区域，仍沿用最初的价格范围';
  const returnText = center.state === 'awaiting_return' ? '等待后续就绪线段；不提前判断是否返回。'
    : center.state === 'outside_return' ? '本次回试整段在区域外；只是观察，不是破坏确认或交易信号。'
    : returned ? '已观察到返回；触及边界也计作返回。' : '尚无形成后的有效离开与回试组合。';
  const caution = study.reason === 'partial_invalid_chain'
    ? '部分线段无效或不连续；以下仅为最近有效区域，不代表当前全链正常。'
    : study.reason === 'pending_segments' ? '尾部线段尚未就绪；以下保留有效前缀，不使用未完成线段判断返回。' : '';
  const timing = snapshot ? '首次确认：未知；不能从几何端点推断当时已知。'
    : `本次形成所用证据截至 ${label(center.confirmAt)}；不是全历史首次确认。`;
  const seed = center.seed.map((unit, index) => `<li>第 ${index + 1} 段：${esc(unit?.direction === 'up' ? '上行' : unit?.direction === 'down' ? '下行' : '方向待核')}，完整行情范围 ${esc(price(unit?.low))}–${esc(price(unit?.high))}；证据时点 ${esc(snapshot ? '未知' : label(unit?.evidenceAt))}</li>`).join('');
  const events = center.events.slice(-6).map(event => `<li>${esc(Object.hasOwn(EVENTS, event?.kind) ? EVENTS[event.kind] : '事件待核对')}；证据时点 ${esc(snapshot ? '未知' : label(event?.evidenceAt))}</li>`).join('');
  return `<section class="chan-center-study" data-state="${esc(center.state)}" data-qualification="${esc(study.qualification)}"><h3>线段区域观察</h3><p class="chan-center-summary">${esc(summary)}</p>${caution ? `<p class="chan-center-caution">${esc(caution)}</p>` : ''}<p>${selectedCenterId === undefined ? '最近' : '所选'}${caution ? '有效' : ''}区域：<strong>${esc(price(center.low))}–${esc(price(center.high))}</strong>。${esc(returnText)}</p><small>${esc(boundary)}</small><details class="chan-center-evidence"><summary>查看形成证据与近期变化</summary><p>核心范围由最初三段的完整行情范围交集得到，后续延伸不滚动收窄。</p><ol>${seed}</ol><p>${esc(timing)}</p><p>此次观察截至 ${esc(label(center.observedAt))}；观察段数 ${esc(Array.isArray(center.members) ? center.members.length : '待核对')}。</p>${events ? `<ul>${events}</ul>` : ''}<p>外围范围 ${esc(price(center.outerLow))}–${esc(price(center.outerHigh))} 仅表示参与段覆盖范围，不代表扩张或趋势已成立。</p>${decompositionHtml(result, center)}</details></section>`;
}
