import { esc } from './util.js?v=2.5.14';
import { SEGMENT_STATES } from './chan-view.js?v=2.5.14';
import { readChanCenter, centerPricePosition } from './chan-center-view.js?v=2.5.14';
import { readChanMarker } from './chan-marker-view.js?v=2.5.14';
import { chanTiming } from './chan-timing.js?v=2.5.14';

const LEVELS = { segments: '线段', bigSegments: '大段', superiorSegments: '高级段' };
const MODES = new Set(['recent', 'all', 'off', 'centers', 'author-points', ...Object.keys(LEVELS)]);
const lastOf = value => Array.isArray(value) ? value.at(-1) : null;
const text = value => value == null || value === '' ? '—' : String(value);
const price = value => Number.isFinite(value) ? value.toFixed(2) : '—';
const direction = edge => edge?.direction === 'up' ? '上行' : edge?.direction === 'down' ? '下行' : '方向待核';
const geometry = edge => `${text(edge?.from?.date)} ${price(edge?.from?.price)} → ${text(edge?.to?.date)} ${price(edge?.to?.price)}`;
const distance = value => value > 0 && value < .01 ? '不足 0.01' : price(value);

export function chanChainNotice(result, mode = 'recent') {
  if (mode === 'off' || result?.status !== 'ready' || result.engine === 'upstream'
      || !Array.isArray(result.gaps) || !result.gaps.length) return '';
  return `结构分为 ${result.gaps.length + 1} 个独立片段；断点处不连线、不跨片段计算区域。这是结构规则的断点，不是 K 线缺失。`;
}

function centerPositionReading(center, context) {
  const position = centerPricePosition(center, context);
  if (!position) return { position: null, positionText: '同一计算时点的收盘价尚未就绪，暂不比较价格位置。', nextCondition: '' };
  const { relation, close, low, high, distanceToLow, distanceToHigh } = position;
  const where = relation === 'above' ? `在区域上方，高于上沿 ${distance(distanceToHigh)}`
    : relation === 'below' ? `在区域下方，低于下沿 ${distance(distanceToLow)}`
    : relation === 'upper_boundary' ? '恰好触及上沿'
    : relation === 'lower_boundary' ? '恰好触及下沿'
    : `在区域内，距下沿 ${distance(distanceToLow)}、距上沿 ${distance(distanceToHigh)}`;
  // Thresholds retain the same raw values as the region; display rounding must
  // not silently turn 17.125 into a different condition such as > 17.13.
  const nextCondition = relation === 'above' ? `接下来关注收盘是否回落至 ${high}，以及回试是否重新进入 ${low}–${high}。`
    : relation === 'below' ? `接下来关注收盘是否回升至 ${low}，以及回试是否重新进入 ${low}–${high}。`
    : `接下来关注收盘是否高于 ${high} 或低于 ${low}；单根触边不等于完成线段回试。`;
  return { position, positionText: `计算收盘 ${close} · ${where}。`, nextCondition };
}

/** Source continuity is not implied by a successful connection or row count. */
export function chanSourceWarning(payload) {
  if (payload?.history_quality?.selection_reason === 'tdx_suspect_gap_public_replacement') {
    return '本次使用同口径公开备用 K 线，整份替换且未与本地历史拼接；仍未经完整交易日历核验，不代表独立验证或已确认买卖点。';
  }
  if (payload?.history_quality?.selection_reason === 'tdx_suspect_gap_no_valid_replacement') {
    return '通达信历史存在较大自然日跨度，公开备用源尚未提供合格的同口径历史；当前保留原样本供回看，不代表连续完整历史或最新判断。请补齐客户端历史后重新加载。';
  }
  if (['em', 'tq'].includes(payload?.source) && payload.history_quality?.continuity === 'unverified') {
    return '公开行情历史尚未与完整交易日历核验；当前只解释已返回样本，不据自然日跨度认定缺失交易日或停牌。';
  }
  if (payload?.source !== 'tdx_local' || payload.history_quality?.continuity !== 'unverified') return '';
  // The source's whole-history gap list may include dates after a replay cutoff.
  // Only its unverified-coverage status belongs to every frozen prefix.
  return '通达信本地历史连续性尚未核验；当前结构只描述已返回样本，不代表完整历史，也不能据此认定缺失交易日或停牌。请在客户端补齐盘后历史后重新核对。';
}

/** Pure, mode-aligned reading. Never infer a different layer when this one is absent. */
export function buildChanInsight(result = {}, context = {}, mode = 'recent') {
  result = result || {};
  context = context || {};
  const external = result.engine === 'upstream';
  const knownMode = MODES.has(mode);
  const kind = ['off', 'centers', 'author-points'].includes(mode) ? mode : Object.hasOwn(LEVELS, mode) ? mode : mode === 'all' ? 'all' : 'strokes';
  const timing = chanTiming(context);
  const briefMeta = `${context.replay ? '历史回放' : '样本观察'} · ${text(context.name)} · ${text(context.period)} · ${text(context.adjustment)} · 计算截至 ${text(context.evaluatedDate)}`;
  const meta = `${briefMeta} · 排除末根 ${text(result.excludedLastDate)}${context.replay ? ` · 观察截止 ${text(context.lastDate)}；顶部报价仍为当前行情` : ''}`;
  const boundary = external
    ? '作者规则下的所有结构均可能变化，首次确认时点未知；候选结构不等于买卖信号。'
    : '实验结构依赖当前样本，满足规则不等于永久确认；候选结构不等于买卖信号。';
  const dataBoundary = `${timing.gapWarning ? ` ${timing.detail} ${timing.gapWarning}` : ''}${context.dataWarning ? ` 数据提醒：${text(context.dataWarning)}` : ''}`;
  const briefBoundary = `结构观察，不是买卖信号。${external ? '新引擎首次确认时点未知。' : ''}${context.replay ? '顶部报价仍为当前行情。' : ''}${dataBoundary}`;
  const reading = (title, detail, state) => ({ title, detail, briefMeta, briefBoundary, meta, boundary: boundary + dataBoundary, state, kind });

  // Validation is authoritative even if a caller accidentally retains old geometry.
  if (result.status === 'invalid') return reading('数据需要核对', '本次数据未通过校验，暂不解释或展示残留结构。请查看数据校验原因。', 'invalid');
  if (mode === 'off') return reading('结构叠加已关闭', '当前只看 K 线，不对隐藏的缠论线条作解读。可切换结构视图恢复观察。', 'off');
  if (result.status === 'insufficient') return reading('样本尚不足', '当前可参与计算的样本不足，暂不解读结构；可以增加样本或继续回放。', 'insufficient');
  if (!knownMode) return reading('结构视图需要核对', '当前视图尚不支持，暂不使用其他层级代替。', 'unsupported');
  if (result.status !== 'ready') return reading('结构尚未就绪', '暂未获得可解读的计算结果，不以旧结构补齐。', 'unavailable');

  if (!external && (mode === 'recent' || mode === 'all')
      && result.warnings?.some(warning => warning.startsWith('末端已失去续接条件'))) {
    return reading('末端结构等待重新识别', '旧片段仍保留供回看；其末端已不能按原规则继续连接，后续尚无合格的新首笔。不要把旧末笔方向当作当前方向。', 'waiting_recovery');
  }

  if (mode === 'author-points') {
    const selected = readChanMarker(result, context.selectedMarkerId);
    return { ...reading(selected.title, selected.detail, selected.state),
      briefBoundary: `作者规则候选，不是已确认买卖点。首次确认时点未知。${dataBoundary}` };
  }
  if (mode === 'centers') {
    const selected = readChanCenter(result, context.selectedCenterId);
    return { ...reading(selected.title, selected.detail, selected.state),
      ...(selected.center ? centerPositionReading(selected.center, context) : {}),
      briefBoundary: `线段代理观察，非严格中枢或买卖信号。${external ? '首次确认时点未知。' : ''}${context.replay ? '顶部报价仍为当前行情。' : ''}${dataBoundary}`,
      boundary: `${boundary}本区域由连续线段作代理，不等于已完成次级别走势类型的严格递归中枢。${dataBoundary}` };
  }

  if (Object.hasOwn(LEVELS, mode)) {
    const label = LEVELS[mode];
    if (!external && mode !== 'segments') return reading(`当前算法不支持${label}`, '深脉实验规则尚未计算这一层级；可切换新引擎，或选择已有结构视图。不会用末笔或线段代替。', 'unsupported');
    const edge = lastOf(result[mode]);
    if (!edge) return reading(`本样本尚无${label}`, `当前算法在这份样本内没有输出${label}，不以候选笔或其他层级补齐。`, 'empty');
    if (external) return reading(`最近${label}${direction(edge)} · 仍可变化`, `${geometry(edge)}。这是作者规则的${label}层级，不表示端点发生当时已确认。`, 'snapshot');
    const latestChainId = lastOf(result.strokes)?.chainId;
    if (latestChainId && edge.chainId && edge.chainId !== latestChainId) {
      return reading('新片段尚无线段', `图中保留的是历史片段的线段：${geometry(edge)}。当前独立片段尚未形成这一层级，不能借用历史线段判断当前方向。`, 'empty_current_chain');
    }
    const stateLabel = Object.hasOwn(SEGMENT_STATES, edge.state) ? SEGMENT_STATES[edge.state] : '状态待核对';
    const state = Object.hasOwn(SEGMENT_STATES, edge.state) ? edge.state : 'unknown';
    return reading(`最近线段${direction(edge)} · ${stateLabel}`, `${geometry(edge)}。${state === 'rule_met' ? '仅满足当前特征序列实验规则，不表示永久确认。' : '仍依赖候选笔及后续特征序列证据，划分可能变化。'}`, state);
  }

  const stroke = lastOf(result.strokes);
  if (mode === 'all') return reading('显示全部结构', `${external ? '当前叠加分型、笔和线段；大段与高级段需单独选择层级。' : '当前叠加分型、候选笔、线段与笔级重叠区候选。'}${stroke ? `其中最近候选笔${direction(stroke)}：${geometry(stroke)}，后续仍可能延伸或重画。` : '本样本尚无候选笔，不补造结构。'}`, external ? 'snapshot' : 'candidate');
  if (!stroke) return reading('本样本尚无候选笔', '当前样本尚未形成候选笔；可以增加样本或继续回放。不改用其他层级推断方向。', 'empty');
  return reading(`最近候选笔${direction(stroke)} · 仍可变化`, `${geometry(stroke)}。这里只解释最近候选笔，后续可能延伸或重画，不代表更高层级的方向。`, external ? 'snapshot' : 'candidate');
}

/** Compact chart overview: three text blocks, with time and limitations visible. */
export function chanInsightHtml(result, context, mode = 'recent') {
  const insight = buildChanInsight(result, context, mode);
  const chainNotice = chanChainNotice(result, mode);
  const position = insight.positionText ? `<p class="chan-insight-position">${esc(insight.positionText)}${insight.nextCondition ? ` ${esc(insight.nextCondition)}` : ''}</p>` : '';
  return `<section class="chan-insight" data-kind="${esc(insight.kind)}" data-state="${esc(insight.state)}"><h3 class="chan-insight-title">${esc(insight.title)}</h3>${['centers', 'author-points'].includes(mode) ? `<p class="chan-insight-detail">${esc(insight.detail)}</p>${position}` : ''}<small class="chan-insight-brief-meta">${esc(insight.briefMeta)}</small>${chainNotice ? `<p class="chan-chain-notice">${esc(chainNotice)}</p>` : ''}<p class="chan-insight-brief-boundary">${esc(insight.briefBoundary)}</p></section>`;
}

/** Complete selected-layer evidence for the existing observation area. */
export function chanInsightDetailsHtml(result, context, mode = 'recent') {
  const insight = buildChanInsight(result, context, mode);
  const chainNotice = chanChainNotice(result, mode);
  const position = insight.positionText ? `<p class="chan-insight-position">${esc(insight.positionText)} ${esc(insight.nextCondition)}</p>` : '';
  return `<section class="chan-selected-evidence" data-kind="${esc(insight.kind)}" data-state="${esc(insight.state)}"><h3 class="chan-insight-title">${esc(insight.title)}</h3><p class="chan-insight-detail">${esc(insight.detail)}</p>${position}<small class="chan-insight-meta">${esc(insight.meta)}</small>${chainNotice ? `<p class="chan-chain-notice">${esc(chainNotice)}</p>` : ''}<p class="chan-insight-boundary">${esc(insight.boundary)}</p></section>`;
}
