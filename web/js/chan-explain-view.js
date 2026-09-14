import { esc } from './util.js?v=2.5.14';
import { readChanHarnessStatus, generateChanWithHarness, openChanHarnessSession } from './chan-harness-bridge.js?v=2.5.14';
import { formatAuthorPrice } from './chan-marker-view.js?v=2.5.14';
import { chanTiming } from './chan-timing.js?v=2.5.14';

const LEVELS = { recent: '最近结构', all: '分型 / 笔 / 线段', segments: '线段', bigSegments: '大段', superiorSegments: '高级段', centers: '线段区域研究', 'author-points': '作者候选点' };
const RULES = { local: '深脉实验规则', 'upstream-default': '作者默认规则', 'extensions-off': '作者规则 · 关闭扩展' };
const DEFAULT_QUESTION = '请用通俗语言解释这份结构摘要，以及接下来应核对什么。';
const TRADE_QUESTION = '请基于这份缠论结构明确给出候选买入区、卖出区、触发和失效条件，区分结构证据与模型推演。';
const isTrade = snapshot => snapshot?.context?.intent === 'trade_scenarios';
const defaultQuestion = snapshot => isTrade(snapshot) ? TRADE_QUESTION : DEFAULT_QUESTION;
const newId = () => globalThis.crypto.randomUUID();
const clone = value => JSON.parse(JSON.stringify(value));

function markerPreview(snapshot) {
  const marker = snapshot.markerStudy?.markers?.[0];
  const kinds = { second_buy: '二买', second_sell: '二卖', third_buy: '三买', third_sell: '三卖' };
  const constructions = { single_reverse_segment: '单反向段', reverse_pair_overlap: '反向对重叠', non_overlap_fallback: '不重叠回退' };
  return {
    intro: marker ? `<p>所选 <strong>${esc(kinds[marker.kind])}候选 · ${esc(formatAuthorPrice(marker.price))}</strong> · 图形落点 ${esc(marker.date)}</p>`
      : '<p>本次闭合样本未输出作者候选点；这不代表没有机会，也不能推断以后不会出现。</p>',
    scope: marker ? `<p>仅发送所选这 1 个作者候选（${esc(marker.id)}），观察截至 ${esc(marker.observedAt)}；首次可知时点未知，不把图形落点日期当作已知信号日期。原始落点价格 ${esc(marker.price)}，计算与模型使用完整精度。</p>
      ${marker.center ? `<p>作者区域 ${esc(marker.center.low)} — ${esc(marker.center.high)} · ${esc(constructions[marker.center.construction])}。三类只比较回试终点 K 线，不证明整个回试从未进入区域。</p>` : '<p>二类只有大段末笔端点，未提供完整比较链或可靠父级，不补造。</p>'}`
      : '<p>发送明确空集合，不借用未发送层级补位。</p>',
    boundary: '<p>来源为作者规则，未应用联合过滤，后续数据可能修正或撤回；不是严格缠论认证。AI 推演与作者候选分开，所有输出只供参考，不执行交易。</p>',
  };
}

function centerPreview(snapshot) {
  const c = snapshot.context, study = snapshot.centerStudy;
  const decomposition = study?.decomposition;
  const decompositionScope = decomposition ? `<p>分解审计 ${esc(decomposition.rule)}：候选窗口 ${esc(decomposition.candidateCount)} 项、替代窗口 ${esc(decomposition.alternativeCount)} 项、所选区域共享证据 ${esc(decomposition.sharedEvidenceCount)} 项、相关替代窗口 ${esc(decomposition.relatedAlternativeCount)} 项。严格递归就绪：${decomposition.readyForRecursion === true ? '是' : '否'}；本次仅发送计数，不发送完整分解、归属链或替代候选明细。</p>` : '';
  const reasons = { observed: '已有区域观察', no_overlap: '尚无三段正宽重叠', insufficient_segments: '就绪线段不足',
    pending_segments: '包含仍在形成的线段', partial_invalid_chain: '线段链有缺口，不能视为全链正常' };
  const states = { extending: '沿用固定区域，继续观察', awaiting_return: '出现离开，等待后续回试', outside_return: '回试段仍在区域外' };
  const reason = `<p>样本状态：${esc(reasons[study?.reason] || study?.reason || '尚待核对')}。</p>`;
  const boundary = `<p>这是实验线段代理，不是严格递归中枢；可能重画。几何起点不是获知时点，证据日期不是首次确认，本次观察日期也不代表当时已经获知。${isTrade(snapshot) ? '买卖点建议由模型另行推演，不代表算法认证。' : '不是买卖信号。'}</p>`;
  if (study?.totalCount === 0 && c.selectedCenterId === null && study.centers?.length === 0) return {
    intro: `<p>${isTrade(snapshot) ? '本次样本暂无可选区域；模型可推演场景成立所需的后续条件，不编造已存在区域或借用未发送层级。' : '本次样本暂无可选区域；AI 仅解释缺口，不使用其他层级补位。'}</p>${reason}`,
    scope: `<p>本次仅发送区域缺口原因与样本计数；不发送区域、种子或生命周期事件。</p>${decompositionScope}`, boundary,
  };
  const center = study?.centers?.length === 1 ? study.centers[0] : null;
  if (!center || center.id !== c.selectedCenterId) return {
    intro: '<p>所选区域需要重新核对；请返回图表明确选择，不自动改用其他区域。</p>',
    scope: `<p>未取得与选区对应的区域摘要。</p>${decompositionScope}`, boundary,
  };
  const start = snapshot.bars[center.fromIndex]?.date || '待核对';
  const formation = snapshot.bars[center.formationIndex]?.date || '待核对';
  const timing = c.engine === 'upstream'
    ? '<p>上游首次确认与证据时点：未知；不能用几何端点或本次观察日期代替。</p>'
    : `<p>本次形成所用证据截至 ${esc(center.confirmAt ?? '未知')}；累计证据截至 ${esc(center.evidenceAt ?? '未知')}。不代表全历史首次确认或永久成立。</p>`;
  return {
    intro: `<p>所选区域 <strong>${esc(center.low)} — ${esc(center.high)}</strong> · ${esc(states[center.state] || center.state || '状态待核对')}</p>`,
    scope: `<p>几何起点 ${esc(start)} · 三段交集端点 ${esc(formation)}</p><p>本次观察截至 <strong>${esc(center.observedAt ?? '未知')}</strong></p>${timing}${reason}
      <p>仅发送所选这 1 个区域（${esc(c.selectedCenterId)}）、3 个形成种子及最近最多 6 个生命周期事件；当前发送 ${esc(center.events?.length ?? 0)} 项事件，累计 ${esc(center.eventCount)} 项。观察段计数 ${esc(center.memberCount)}，不代表已完成走势的成员归属；完整观察链不发送。其他区域和旧结构层级不发送。</p>${decompositionScope}`, boundary,
  };
}

const sameContext = (actual, expected) => actual && expected
  && Object.keys(actual).length === Object.keys(expected).length
  && Object.keys(expected).every(key => actual[key] === expected[key]);

// Preparation/completion are local validation only. The sole model transport is Harness.
export function createChanHarnessSender(api, generate = generateChanWithHarness) {
  return async payload => {
    const prepared = await api.chanPrepare(payload);
    if (prepared?.requestId !== payload.requestId || !sameContext(prepared.context, payload.snapshot.context)
      || typeof prepared.snapshotId !== 'string' || !prepared.snapshotId || typeof prepared.prompt !== 'string' || !prepared.prompt.trim()) {
      throw new Error('发送准备与这份快照不一致，未调用 Harness。');
    }
    const generated = await generate({ requestId: payload.requestId, prompt: prepared.prompt, snapshotId: prepared.snapshotId });
    const sessionId = typeof generated?.sessionId === 'string' ? generated.sessionId : '';
    try {
      if (!generated?.ok || typeof generated.reply !== 'string' || !generated.reply.trim()) {
        throw new Error(generated?.error || '未取得 Harness 完整结果，可能仍在处理。不会自动重试。');
      }
      const result = await api.chanComplete({ snapshot: payload.snapshot, question: payload.question,
        requestId: payload.requestId, snapshotId: prepared.snapshotId, reply: generated.reply,
        sessionId, model: generated.model });
      if (result?.requestId !== payload.requestId || !sameContext(result.context, payload.snapshot.context)
        || (result.sessionId && result.sessionId !== sessionId)) throw new Error('返回结果与这份快照不一致，未展示回答。');
      return { ...result, sessionId, transport: 'harness' };
    } catch (error) {
      error.sessionId = sessionId;
      throw error;
    }
  };
}

// Shared chat and current quotes are deliberately not inputs to this state machine.
export function createChanExplainSession({ readProvider, send, render, makeId = newId }) {
  let current = { snapshot: null, stage: 'empty', question: DEFAULT_QUESTION };
  let epoch = 0, inFlight = false;
  const publish = () => render(clone({ ...current, inFlight }));
  const review = async () => {
    if (!current.snapshot || inFlight) return;
    const ticket = ++epoch;
    current = { ...current, stage: 'checking', error: '', provider: null, requestId: makeId() };
    publish();
    try {
      const provider = await readProvider(); // capability status only; no session creation or model probe
      if (ticket !== epoch) return;
      const ready = provider?.transport === 'harness' && provider?.connected === true && provider?.ready === true;
      current = { ...current, provider, stage: ready ? 'preview' : 'unavailable' };
    } catch {
      if (ticket !== epoch) return;
      current = { ...current, stage: 'unavailable', error: '未能确认 Harness 连接。未发送快照，也未创建会话。' };
    }
    publish();
  };
  return {
    getState: () => clone({ ...current, inFlight }),
    editQuestion: value => { if (!inFlight) current.question = String(value).slice(0, 500); },
    async open(snapshot) {
      if (current.snapshot && JSON.stringify(current.snapshot) === JSON.stringify(snapshot)) { publish(); return; }
      ++epoch;
      current = { snapshot: clone(snapshot), stage: 'preview', question: defaultQuestion(snapshot), answer: null, error: '' };
      publish();
      if (!inFlight) await review();
    },
    review,
    async submit(question) {
      if (inFlight || !['preview', 'answered'].includes(current.stage) || !current.provider) return;
      const text = String(question ?? '').trim() || defaultQuestion(current.snapshot);
      if (text.length > 500) { current.error = '问题最多 500 字，请缩短后发送。'; publish(); return; }
      const ticket = epoch;
      const payload = { snapshot: clone(current.snapshot), question: text, confirmed: true, requestId: current.requestId };
      current = { ...current, stage: 'sending', question: text, error: '', requestSessionId: '' };
      inFlight = true; publish();
      try {
        const result = await send(payload);
        if (ticket !== epoch) return;
        // Object key order is not part of the protocol; identity and the whole context are.
        if (result?.requestId !== payload.requestId
          || !sameContext(result?.context, payload.snapshot.context)) {
          throw new Error('返回结果与这份快照不一致，未展示回答。');
        }
        current = { ...current, stage: 'answered', answer: result, answeredQuestion: text, requestId: makeId() };
      } catch (error) {
        if (ticket !== epoch) return;
        current = { ...current, stage: 'failed', requestSessionId: typeof error.sessionId === 'string' ? error.sessionId : '',
          error: error.message || '未取得结果，Harness 可能已处理。不会自动重试。' };
      } finally {
        inFlight = false;
        if (ticket !== epoch) {
          current = { ...current, stage: 'unavailable', error: '上一份快照请求已结束。请重新核对本次发送目标，才会调用新快照。' };
        }
        publish();
      }
    },
  };
}

export function chanExplainHtml(state) {
  const snapshot = state.snapshot;
  if (!snapshot) return '';
  const c = snapshot.context, rows = snapshot.bars, layers = snapshot.layers;
  const trade = isTrade(snapshot);
  const barLimit = trade ? 90 : 8;
  const layerLimit = trade ? 8 : 3;
  const center = c.mode === 'centers' ? centerPreview(snapshot) : c.mode === 'author-points' ? markerPreview(snapshot) : null;
  const names = { fractals: '分型', strokes: '笔', segments: LEVELS[c.mode] || '线段', zones: '笔级重叠区' };
  if (['recent', 'all'].includes(c.mode)) names.segments = '线段';
  const counts = Object.entries(layers).map(([key, values]) => `${names[key]} ${Math.min(layerLimit, values.length)} / ${values.length}`).join('，');
  const ready = ['preview', 'answered'].includes(state.stage) && !state.inFlight && Boolean(state.provider);
  const result = state.answer;
  const answer = result?.answer;
  const list = (label, values) => Array.isArray(values) && values.length
    ? `<section><h4>${esc(label)}</h4><ul>${values.map(value => `<li>${esc(value)}</li>`).join('')}</ul></section>` : '';
  const scenarios = trade && Array.isArray(answer?.scenarios) ? answer.scenarios.slice(0, 4) : [];
  const confidenceLabels = { low: '低', medium: '中', high: '高' };
  const scenarioCards = trade && answer ? `<section class="chan-trade-scenarios"><h4>候选买卖点 · 模型推演</h4>
    ${scenarios.length ? scenarios.map(item => `<article class="chan-trade-scenario">
      <h5>${item.side === 'buy' ? '候选买入' : item.side === 'sell' ? '候选卖出' : '候选情景'} · ${esc(item.title)}</h5>
      <p><b>区域：</b>${esc(item.priceZone)}</p><p><b>触发：</b>${esc(item.trigger)}</p>
      <p><b>失效：</b>${esc(item.invalidation)}</p><p><b>结构依据与推演：</b>${esc(item.basis)}</p>
      <small>模型主观把握：${esc(confidenceLabels[item.confidence] || item.confidence || '未说明')} · 不是概率或算法确认</small>
    </article>`).join('') : '<p>这份固定样本暂未形成可核对的候选买卖区；不要补造价格。</p>'}
    </section>` : '';
  const answerHtml = answer ? `<article class="chan-explain-answer"><small>${state.stage === 'answered' ? trade ? 'AI 买卖点推演' : 'AI 解释' : '上次完成的解释'} · 未核验 · ${esc(result.model)} · 截至 ${esc(c.evaluatedDate)}</small><p>对应问题：${esc(state.answeredQuestion || defaultQuestion(snapshot))}</p><p class="chan-answer-cutoff"><strong>以下判断仅基于截至 ${esc(c.evaluatedDate)} 的固定样本</strong>，不随顶部行情更新。</p><h3>${esc(answer.summary)}</h3>${scenarioCards}${list('图中观察', answer.observations)}${list('建议核验项 · 尚未代查', answer.nextChecks)}${list('仍需注意', answer.limits)}<small>${trade ? '买卖点是模型推演参考，非算法确认；不构成投资建议，不执行交易。' : '结构摘要不等于研究结论或买卖信号。'}</small>${result.sessionId ? `<button type="button" class="btn" data-chan-session="${esc(result.sessionId)}">打开这份解释的 Harness 会话</button>` : ''}</article>` : '';
  const connectionError = state.error || (state.stage === 'unavailable' ? state.provider?.error : '');
  return `<div class="chan-explain-top"><h2 tabindex="-1" data-chan-title>${trade ? '鲸小财 · 买卖点推演' : '鲸小财 · 解释这张图'}</h2><button type="button" class="btn ghost" data-chan-back>返回普通对话</button></div>
    <section class="chan-explain-snapshot"><b>${esc(c.name === c.code ? c.code : `${c.name} ${c.code}`)} · ${esc(LEVELS[c.mode])}</b>
      <p>${esc(c.period)} · ${esc(c.adjustment)} · ${esc(RULES[c.profile])}</p>
      <p>${c.replay ? '历史回放' : '固定快照'} · 计算截至 <strong>${esc(c.evaluatedDate)}</strong></p>
      <p class="chan-explain-timing">${esc(chanTiming(c).detail)}${chanTiming(c).gapWarning ? ` ${esc(chanTiming(c).gapWarning)}` : ''}</p>
      ${c.dataWarning ? `<p class="chan-explain-data-warning"><strong>数据缺口提示：</strong>${esc(c.dataWarning)}<br><small>${trade ? '来源连续性尚未核验；推演仅参考可见样本，不代表已验证的买卖点。' : '来源连续性尚未核验；仅解释可见样本，不能据此断言完整趋势或买卖信号。'}</small></p>` : ''}
      ${trade && !answer ? '<p>获取候选买入区、卖出区、触发和失效条件。模型参考建议，不是缠论算法确认，也不会下单。</p>' : ''}
      ${center ? center.intro : Object.values(layers).every(values => !values.length) ? `<p>${trade ? '这个视图尚无结构输出；模型可以提出场景成立所需的后续条件，但不能编造已存在的结构和价位。' : '这个视图尚无结构输出；AI 只能说明样本与规则限制，不会借用其他层级。'}</p>` : ''}
    </section>
    <p class="chan-explain-method">分析方法：缠论研判技能 v1.0.0 · 确认后由 Harness 自动加载</p>
    <div role="status" aria-live="polite">${state.inFlight ? '<p>正在准备并等待 Harness 解释固定快照…收起面板不会取消已发出的调用。</p>' : ''}${connectionError && state.stage !== 'unavailable' ? `<p class="chan-explain-error">${esc(connectionError)}</p>` : ''}</div>
    ${state.stage === 'failed' ? '<p>未取得完整回填不等于会话未执行。请先查看已有会话；不会自动重发，重新确认可能创建另一会话并再次计费。</p>' : ''}
    ${state.requestSessionId ? `<button type="button" class="btn" data-chan-session="${esc(state.requestSessionId)}">查看本次 Harness 会话</button>` : ''}
    ${answerHtml}
    <details class="chan-explain-scope"><summary>本次发送范围 · 结构摘要，不是完整图表</summary>
      <p>不随页面切换更新。想换图，请回到图表重新点击“${trade ? '推演买卖点' : '解释这张图'}”。</p>
      ${c.replay ? '<p>复权使用当前加载版本，不等于当时可获得的数据；不混入当前报价。</p>' : ''}
      <p>计算样本 ${esc(c.firstDate)} — ${esc(c.evaluatedDate)}，共 ${rows.length} 根；排除末根 ${esc(c.excludedLastDate)}。</p>
      ${center ? `<p>模型接收最后 ${Math.min(barLimit, rows.length)} 根已计算 OHLC K 线（${esc(rows.slice(-barLimit)[0]?.date)} — ${esc(c.evaluatedDate)}）。</p>${center.scope}${center.boundary}<p>版本 ${esc(c.version)}。模型不重算完整样本，不补造截断的成员或事件。</p>` : `<p>模型接收最后 ${Math.min(barLimit, rows.length)} 根已计算 OHLC K 线（${esc(rows.slice(-barLimit)[0]?.date)} — ${esc(c.evaluatedDate)}），各类最多最近 ${layerLimit} 项结构及全量计数：${esc(counts)}（发送数 / 当前视图总数）。</p><p>版本 ${esc(c.version)}。模型不重算完整样本，不补画缺失层级；结构为空只说明这份样本未输出，不能据此断言原因。</p>`}
      <p>深脉只发送所选结构、必要价格、数据时点与本次问题；缠论方法和输出要求由 Harness 的专用技能提供，无需重复输入。技能加载失败或版本不一致时不调用模型。</p>
      <p>不包含当前行情、账户、聊天历史或搜索；不执行任何 App 操作。确认后在 Harness 创建专用会话，使用摘要与本次问题独立解释；结果回填本面板，也保留在对应 Harness 会话，不混入普通聊天。</p>
      ${trade ? '<p>另附已发送结构的几何端点日期及 K 线窗口索引，均来自同份冻结样本；旧端点日期不代表首次确认，也不补齐旧端点周围的走势。</p>' : ''}
    </details>
    <p class="chan-explain-destination">发送目标：DeepSeek Harness · ${state.stage === 'checking' ? '正在检查连接能力…' : state.provider?.connected && state.provider?.ready ? '专用会话连接就绪' : '尚未就绪'}</p>
    ${state.stage === 'unavailable' ? '<p>独立浏览器中请从桌面 App 的 Harness 内打开深脉，再重新检查连接。不会降级为直连接口或普通聊天。</p>' : ''}
    ${state.stage === 'unavailable' && connectionError ? `<details class="chan-explain-scope chan-explain-connection-detail"><summary>查看连接原因</summary><p class="chan-explain-error">${esc(connectionError)}</p></details>` : ''}
    <form data-chan-form><label for="chan-explain-question">${answer ? '针对这份快照再问一个完整问题' : '想了解什么'}</label>
      <textarea id="chan-explain-question" rows="3" maxlength="500" ${state.inFlight ? 'disabled' : ''}>${esc(state.question)}</textarea>
      ${answer ? '<small>每个新问题创建独立 Harness 会话，不携带此前对话。请明确所指结构和日期。</small>' : ''}
      <small class="chan-explain-consent">确认后发送这份摘要与问题，每次确认可能产生接口费用。失败不会自动重试；重新发送可能再次计费。仅供参考，不构成投资建议。</small>
      <button type="submit" class="btn primary" ${ready ? '' : 'disabled'}>${answer ? '发送新问题与同一快照' : '确认发送这份快照'}</button>
    </form>
    <div class="chan-explain-actions"><button type="button" class="btn" data-chan-review ${state.inFlight || state.stage === 'checking' ? 'disabled' : ''}>重新检查 Harness 连接</button></div>`;
}

export function createChanExplainView(root, api, { onBack = () => {} } = {}) {
  const session = createChanExplainSession({ readProvider: readChanHarnessStatus, send: createChanHarnessSender(api),
    render: state => { root.innerHTML = chanExplainHtml(state); } });
  root.addEventListener('submit', event => {
    if (!event.target.matches('[data-chan-form]')) return;
    event.preventDefault();
    session.submit(root.querySelector('#chan-explain-question').value);
  });
  root.addEventListener('input', event => {
    if (event.target.id === 'chan-explain-question') session.editQuestion(event.target.value);
  });
  root.addEventListener('click', event => {
    if (event.target.closest('[data-chan-review]')) session.review();
    if (event.target.closest('[data-chan-back]')) onBack();
    const target = event.target.closest('[data-chan-session]');
    if (target) openChanHarnessSession(target.dataset.chanSession);
  });
  return { open: async snapshot => {
    await session.open(snapshot);
    if (!root.hidden) root.querySelector('[data-chan-title]')?.focus({ preventScroll: true });
  }, hasSnapshot: () => Boolean(session.getState().snapshot) };
}
