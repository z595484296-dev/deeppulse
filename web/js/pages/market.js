/* 深脉 DeepPulse — 行情页（个股K线 + 实时行情） */

import { api } from '../api.js?v=2.5.14';
import { marketState, addWatch, loadWatch, emit, state } from '../store.js?v=2.5.14';
import { klineChart, disposeChart } from '../charts.js?v=2.5.14';
import { buildChanFrame } from '../chan-view.js?v=2.5.14';
import { chanOverlaySeries, chanSummaryHtml, chanChangesHtml, centerFrameChanges } from '../chan-panel.js?v=2.5.14';
import { chanCenterStudyHtml, readChanCenter } from '../chan-center-view.js?v=2.5.14';
import { resolveCenterSelection, centerPickerHtml, centerZoomRange } from '../chan-center-selection.js?v=2.5.14';
import { resolveMarkerSelection, markerPickerHtml, markerZoomRange, readChanMarker, chanMarkerDetailsHtml } from '../chan-marker-view.js?v=2.5.14';
import { buildExternalFrame, externalSummaryHtml, createChanFrameQueue } from '../chan-external.js?v=2.5.14';
import { setChanPending } from '../chan-layout.js?v=2.5.14';
import { chanInsightHtml, chanInsightDetailsHtml, chanSourceWarning } from '../chan-insight.js?v=2.5.14';
import { buildChanExplainSnapshot } from '../chan-explain-context.js?v=2.5.14';
import { chanTiming } from '../chan-timing.js?v=2.5.14';
import { createMarketSearchController } from '../market-search.js?v=2.5.14';
import { currentPoolTags } from '../market-pool-tags.js?v=2.5.14';
import { fmtPct, fmtPrice, fmtBig, pctClass, esc, debounce, toast, UP, DOWN, phaseBandsOf } from '../util.js?v=2.5.14';

let built = false;
let timer = null;
let klineRequest = 0;
let quoteRequest = 0;
let pendingQuote = 0;
let tagQuoteReady = false;
let tagRequest = 0;
let tagEmotion = null;
let tagEmotionAt = 0;
let tagEmotionPending = null;
let chanSnapshot = null;
let activeKlineChart = null;
let chanSource = null;
let chanCenterChoice = 'latest';
let chanMarkerChoice = 'latest';
const chanFrameQueue = createChanFrameQueue();

const PERIODS = [
  { klt: 101, label: '日K', n: 320 },
  { klt: 102, label: '周K', n: 200 },
  { klt: 103, label: '月K', n: 120 },
];

export function init(container) {
  if (built) return;
  built = true;
  container.innerHTML = `
    <div class="grid g12">
      <div class="card span-12" style="padding:14px 18px">
        <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap">
          <div class="search-box" style="width:300px">
            <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M20 20l-3.8-3.8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
            <input id="mk-search" placeholder="输入代码或名称，如 600519 / 茅台" autocomplete="off"
              role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="mk-results">
            <div class="search-results" id="mk-results" role="listbox"></div>
          </div>
          <div class="tabs" id="mk-periods">
            ${PERIODS.map((p, i) => `<button type="button" class="tab ${i === 0 ? 'active' : ''}" data-klt="${p.klt}">${p.label}</button>`).join('')}
            <button type="button" class="tab" id="mk-fqt" title="复权方式">前复权</button>
          </div>
          <div class="tabs" id="mk-indicators" title="副图指标">
            <button type="button" class="tab active" data-ind="macd">VOL · MACD</button>
            <button type="button" class="tab" data-ind="kdj">KDJ</button>
            <button type="button" class="tab" data-ind="rsi">RSI</button>
          </div>
          <div style="display:flex;gap:8px;margin-left:auto">
            <button class="btn" id="mk-add-watch">☆ 加自选</button>
            <button class="btn" id="mk-zoom-all" title="查看全部K线">完整区间</button>
          </div>
        </div>
      </div>

      <div class="span-12 card-sub" id="mk-search-status" role="status" aria-live="polite">尚未选择股票</div>
      <div class="card span-12" id="mk-hero" style="padding:16px 20px">
        <div class="empty">输入代码或名称开始分析 · 支持 A股 / 指数 / 板块（如 BK0815 昨日涨停）</div>
      </div>

      <div class="card span-12" style="padding:10px 8px 4px">
        <div class="chan-chart-toolbar"><div class="chan-control"><label for="mk-chan-mode">结构视图</label><select id="mk-chan-mode" disabled><option value="recent">简洁 · 最近结构</option><option value="segments">骨架 · 线段</option><option value="centers">中枢研究 · 线段代理</option><option value="bigSegments" disabled>层级 · 大段</option><option value="superiorSegments" disabled>层级 · 高级段</option><option value="all">完整 · 分型/笔/线段</option><option value="off">只看 K 线</option></select></div><div class="chan-control"><label for="mk-chan-engine">计算规则</label><select id="mk-chan-engine" disabled><option value="local">深脉 · 实验规则</option><option value="upstream-default">新引擎 · 作者默认</option><option value="extensions-off">新引擎 · 关闭扩展</option></select></div><span id="mk-chan-chart-state" role="status">选择股票后显示结构</span></div>
        <div class="chan-center-controls" id="mk-chan-center-controls" hidden><label for="mk-chan-center-choice">观察区域</label><select id="mk-chan-center-choice"><option value="latest">跟随最近区域</option></select><button type="button" class="btn" id="mk-chan-center-locate" disabled>定位区域</button><small>也可点选图中区域；粗框为当前选择。</small></div>
        <div class="chan-center-controls" id="mk-chan-marker-controls" hidden><label for="mk-chan-marker-choice">作者候选点</label><select id="mk-chan-marker-choice"><option value="latest">跟随最新候选</option></select><button type="button" class="btn" id="mk-chan-marker-locate" disabled>定位候选</button><small>也可点选图中标记；实色为当前选择。</small></div>
        <div class="chan-explain-entry"><button type="button" class="btn" id="mk-chan-ask" aria-describedby="mk-chan-ask-note" disabled>让鲸小财解释这张图</button><button type="button" class="btn" id="mk-chan-trade" aria-describedby="mk-chan-ask-note" disabled>推演买卖点</button><small id="mk-chan-ask-note">先选择股票并完成结构计算。</small><button type="button" class="btn" id="mk-chan-recover" hidden>重新加载 K 线</button></div>
        <div id="mk-chan-insight" class="chan-insight-host" aria-live="polite" aria-atomic="true"><p class="chan-insight-message">选择股票后，在这里查看图中结构的简要解读。</p></div>
        <div id="mk-chart" class="chart" style="height:540px"></div>
      </div>

      <details class="card span-12 chan-observation" id="mk-chan"><summary>缠论结构观察 <span>实验版 · 从细节到线段骨架</span></summary>
        <p class="chan-legend" id="mk-chan-legend">紫线看笔，青线看线段，蓝框看笔级重叠。青色虚线仍待确认，实线仅满足实验规则；不代表买卖信号。</p>
<details class="chan-replay"><summary>逐根回放：看看当时能看见什么</summary><p>只用截止位置及之前的K线重新计算，不读取后续价格。每一步仍排除末根；这不是收益回测。复权使用当前加载版本，不等于当时可获得的复权数据。</p><label for="mk-chan-replay">观察截止位置</label><input type="range" id="mk-chan-replay" min="1" max="1" value="1" disabled><div class="chan-replay-actions"><button type="button" class="btn" id="mk-chan-prev" disabled>上一根</button><button type="button" class="btn" id="mk-chan-next" disabled>下一根</button><button type="button" class="btn" id="mk-chan-latest" disabled>回到已加载末端</button><output id="mk-chan-replay-date" for="mk-chan-replay"></output></div><small>切换标的、周期、复权或重新加载时回到已加载末端。鲸小财只解释点击时固定的前缀摘要，不混入当前行情；先预览，再确认发送。</small></details>
        <div class="chan-result-wrap" style="position:relative">
          <p id="mk-chan-pending" role="status" hidden style="position:absolute;inset:0 auto auto 0">正在重算当前结构，旧结果暂不展示…</p>
          <div id="mk-chan-body" aria-live="polite">选择股票后，复用当前周期和复权口径的 K 线计算。</div>
        </div>
      </details>
      <div class="card span-12" id="mk-disclosures" style="display:none"></div>
    </div>
  `;

  const searchEl = container.querySelector('#mk-search');
  const authorOption = document.createElement('option');
  authorOption.value = 'author-points';
  authorOption.textContent = '作者候选点 · 需新引擎';
  authorOption.disabled = true;
  container.querySelector('#mk-chan-mode').appendChild(authorOption);
  container.querySelector('#mk-chan-engine').addEventListener('change', () => {
    chanCenterChoice = 'latest'; // Frame-local ids cannot carry across algorithms.
    chanMarkerChoice = 'latest';
    const external = container.querySelector('#mk-chan-engine').value !== 'local';
    const mode = container.querySelector('#mk-chan-mode');
    for (const key of ['bigSegments', 'superiorSegments']) mode.querySelector(`option[value="${key}"]`).disabled = !external;
    mode.querySelector('option[value="author-points"]').disabled = !external;
    mode.querySelector('option[value="author-points"]').textContent = external ? '作者候选点 · 二买/二卖/三买/三卖' : '作者候选点 · 需新引擎';
    if (!external && ['bigSegments', 'superiorSegments'].includes(mode.value)) mode.value = 'recent';
    container.querySelector('#mk-chan-legend').textContent = external
      ? '新引擎：紫线为笔，青线为所选层级；全部虚线均可能修正。作者区域仅在明细中说明，不画作标准中枢。'
      : '紫线看笔，青线看线段，蓝框看笔级重叠。青色虚线仍待确认，实线仅满足实验规则；不代表买卖信号。';
    renderChanFrame(container, Number(container.querySelector('#mk-chan-replay').value));
  });
  container.querySelector('#mk-chan-mode').addEventListener('change', e => {
    if (!chanSnapshot || !activeKlineChart) return;
    renderChanContent(container);
    activeKlineChart.setOption({ series: chanOverlaySeries(chanSnapshot.result, chanSnapshot.rows, e.target.value !== 'off', e.target.value, chanSnapshot.context) });
  });
  container.querySelector('#mk-chan-center-choice').addEventListener('change', e => {
    if (!chanSnapshot) return;
    chanCenterChoice = e.target.value;
    renderChanContent(container);
    activeKlineChart?.setOption({ series: chanOverlaySeries(chanSnapshot.result, chanSnapshot.rows, true, 'centers', chanSnapshot.context) });
  });
  container.querySelector('#mk-chan-center-locate').addEventListener('click', () => {
    if (!chanSnapshot) return;
    const selected = resolveCenterSelection(chanSnapshot.result.centers, chanCenterChoice);
    const range = centerZoomRange(selected.center, chanSnapshot.rows);
    if (range) activeKlineChart?.dispatchAction({ type: 'dataZoom', ...range });
  });
  container.querySelector('#mk-chan-marker-choice').addEventListener('change', e => {
    if (!chanSnapshot || container.querySelector('#mk-chan-mode').value !== 'author-points') return;
    chanMarkerChoice = e.target.value;
    renderChanContent(container);
    activeKlineChart?.setOption({ series: chanOverlaySeries(chanSnapshot.result, chanSnapshot.rows, true, 'author-points', chanSnapshot.context) });
  });
  container.querySelector('#mk-chan-marker-locate').addEventListener('click', () => {
    if (!chanSnapshot || container.querySelector('#mk-chan-mode').value !== 'author-points') return;
    const selected = resolveMarkerSelection(chanSnapshot.result.authorMarkers, chanMarkerChoice);
    const range = markerZoomRange(selected.marker, chanSnapshot.rows);
    if (range) activeKlineChart?.dispatchAction({ type: 'dataZoom', ...range });
  });
  const replay = container.querySelector('#mk-chan-replay');
  replay.addEventListener('input', () => renderChanFrame(container, Number(replay.value)));
  container.querySelector('#mk-chan-prev').addEventListener('click', () => renderChanFrame(container, Number(replay.value) - 1));
  container.querySelector('#mk-chan-next').addEventListener('click', () => renderChanFrame(container, Number(replay.value) + 1));
  container.querySelector('#mk-chan-latest').addEventListener('click', () => renderChanFrame(container, chanSource?.rows.length));
  const openChanPreview = intent => {
    try {
      const mode = container.querySelector('#mk-chan-mode').value;
      if (mode === 'author-points' && (!chanSnapshot || !['snapshot', 'empty'].includes(readChanMarker(chanSnapshot.result, chanSnapshot.context.selectedMarkerId).state))) throw new Error('当前没有可用的作者候选点快照，请重新选择或更新数据服务');
      const snapshot = intent === 'trade_scenarios'
        ? buildChanExplainSnapshot(chanSnapshot, mode, { intent })
        : buildChanExplainSnapshot(chanSnapshot, mode);
      document.dispatchEvent(new CustomEvent('whale-chan-open', { detail: { snapshot } }));
    } catch (error) { toast(error.message || '这份结构尚不可解释，请先完成计算', 'err'); }
  };
  container.querySelector('#mk-chan-ask').addEventListener('click', () => openChanPreview());
  container.querySelector('#mk-chan-trade').addEventListener('click', () => openChanPreview('trade_scenarios'));
  const resEl = container.querySelector('#mk-results');
  container.querySelector('#mk-chan-recover').addEventListener('click', () => {
    if (chanSource) renderChanFrame(container, Number(replay.value));
    else reloadKline(container);
  });
  const search = createMarketSearchController({
    search: q => api.search(q),
    load: (code, name) => loadStock(container, code, name),
    onName: (code, name) => {
      if (marketState.code !== code || marketState.name !== code) return;
      marketState.name = name;
      container.querySelector('#mk-name').textContent = name;
      if (chanSource?.context.code === code) chanSource.context.name = name;
      if (chanSnapshot?.context.code === code) {
        chanSnapshot.context.name = name;
        renderChanContent(container); // Naming only; already-frozen AI copies do not change.
      }
      container.querySelector('#mk-search-status').textContent = marketDisplayIdentity();
    },
    render: view => {
      if (!view.query) searchEl.value = '';
      resEl.innerHTML = (view.message ? `<div class="empty" role="status">${esc(view.message)}</div>` : '') + view.hits.map((h, index) => `
        <button type="button" class="sr-item ${index === view.activeIndex ? 'active' : ''}" role="option"
          id="mk-option-${index}" aria-selected="${index === view.activeIndex}" data-code="${esc(h.code)}" data-name="${esc(h.name)}">
          <span class="sr-name">${esc(h.name)}</span><span class="sr-code">${esc(h.code)}</span>
        </button>`).join('');
      const searchMessage = view.query ? `${view.message || '请选择匹配标的'}；尚未切换。` : '';
      container.querySelector('#mk-search-status').textContent = searchMessage + marketDisplayIdentity();
      searchEl.setAttribute('aria-expanded', String(view.open));
      if (view.open && view.activeIndex >= 0) searchEl.setAttribute('aria-activedescendant', `mk-option-${view.activeIndex}`);
      else searchEl.removeAttribute('aria-activedescendant');
      resEl.classList.toggle('show', view.open);
    },
  });
  searchEl.addEventListener('input', () => search.input(searchEl.value));
  searchEl.addEventListener('keydown', e => {
    search.keydown(e);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      resEl.querySelector(`#mk-option-${search.getState().activeIndex}`)?.scrollIntoView({ block: 'nearest' });
    }
  });
  resEl.addEventListener('click', e => {
    const it = e.target.closest('.sr-item');
    if (it) {
      search.choose({ code: it.dataset.code, name: it.dataset.name });
    }
  });
  document.addEventListener('click', e => {
    if (!e.target.closest('.search-box')) {
      search.cancel();
    }
  });

  container.querySelector('#mk-periods').addEventListener('click', e => {
    const t = e.target.closest('.tab');
    if (!t || t.id === 'mk-fqt') return;
    if (t.dataset.klt) {
      container.querySelectorAll('#mk-periods .tab[data-klt]').forEach(x => x.classList.remove('active'));
      t.classList.add('active');
      marketState.klt = +t.dataset.klt;
      const p = PERIODS.find(x => x.klt === marketState.klt);
      marketState.n = p ? p.n : 320;
      reloadKline(container);
    }
  });
  container.querySelector('#mk-indicators').addEventListener('click', e => {
    const t = e.target.closest('.tab');
    if (!t) return;
    container.querySelectorAll('#mk-indicators .tab').forEach(x => x.classList.remove('active'));
    t.classList.add('active');
    marketState.ind = t.dataset.ind || 'macd';
    redrawCurrentKline(container);
  });
  container.querySelector('#mk-fqt').addEventListener('click', () => {
    marketState.fqt = marketState.fqt === 1 ? 0 : 1;
    container.querySelector('#mk-fqt').textContent = marketState.fqt === 1 ? '前复权' : '不复权';
    reloadKline(container);
  });
  container.querySelector('#mk-add-watch').addEventListener('click', () => {
    if (!marketState.code) { toast('请先选择一只股票', 'err'); return; }
    const ok = addWatch({ code: marketState.code, name: marketState.name });
    toast(ok ? `已将 ${marketState.name} 加入自选` : '该股票已在自选中', ok ? 'ok' : 'err');
    emit('watch-changed');
  });
  container.querySelector('#mk-zoom-all').addEventListener('click', () => {
    activeKlineChart?.dispatchAction({ type: 'dataZoom', start: 0, end: 100 });
  });

  // 外部打开（指数卡/榜单点击）
  document.addEventListener('open-quote', e => {
    search.choose({ code: e.detail.code, name: e.detail.name }, { source: 'external' });
    const hero = container.querySelector('#mk-hero');
    hero?.setAttribute('tabindex', '-1');
    hero?.focus({ preventScroll: true });
    e.detail?.acknowledge?.(Boolean(e.detail?.code));
  });

  // 主题切换时重建K线图表
  document.addEventListener('theme-changed', () => {
    redrawCurrentKline(container);
  });
}

function marketDisplayIdentity() {
  if (!marketState.code) return '尚未选择股票';
  const identity = `${marketState.name || marketState.code}（${marketState.code}）`;
  if (chanSource?.context.code === marketState.code) {
    const source = ({ tq: '腾讯行情', em: '东方财富', tdx: '通达信 TQ-Local', tdx_local: '通达信 TQ-Local' })[chanSource.provider] || '行情源';
    return `当前图表：${identity} · ${chanSource.context.period} · ${chanSource.context.adjustment} · ${source}`;
  }
  return `所选标的：${identity} · K 线尚未就绪`;
}

function loadStock(container, code, name) {
  ++quoteRequest; // Includes re-selecting the same symbol: old polls must not land.
  tagQuoteReady = false;
  marketState.code = code;
  marketState.name = name;
  marketState.quote = null;
  marketState.disclosures = [];
  container.querySelector('#mk-search').value = '';
  renderHeroSkeleton(container);
  loadDisclosures(container);
  reloadKline(container);
  startQuoteTimer(container);
}

async function loadDisclosures(container) {
  const el = container.querySelector('#mk-disclosures');
  if (!el || !marketState.code || String(marketState.code).toUpperCase().startsWith('BK')) {
    if (el) el.style.display = 'none';
    return;
  }
  const code = marketState.code;
  el.style.display = '';
  el.innerHTML = `
    <div class="disclosure-head">
      <div class="card-title">官方公告</div>
      <span class="source-tier official">一级源 · 巨潮资讯</span>
      <span class="card-sub">正在读取公告原文索引…</span>
    </div>`;
  try {
    const data = await api.disclosures(code);
    if (marketState.code !== code) return;
    marketState.disclosures = (data.items || []).slice(0, 6).map(item => ({
      date: item.date, title: item.title, url: item.pdf_url,
    }));
    const fetched = data.fetched_at ? new Date(data.fetched_at).toLocaleString('zh-CN', { hour12: false }) : '--';
    const rows = (data.items || []).slice(0, 6).map(item => `
      <a class="disclosure-item" href="${esc(item.pdf_url)}" target="_blank" rel="noopener noreferrer">
        <span class="disclosure-date">${esc(item.date || '--')}</span>
        <span class="disclosure-title">${esc(item.title)}</span>
        ${item.focus ? '<span class="disclosure-focus">重点核验</span>' : '<span></span>'}
      </a>`).join('');
    const stateText = data.degraded
      ? `<span class="card-sub" style="color:var(--amber)">${esc(data.error || '官方源暂时不可用')}</span>`
      : `<span class="card-sub">拉取于 ${esc(fetched)} · 点击查看 PDF 原文</span>`;
    el.innerHTML = `
      <div class="disclosure-head">
        <div class="card-title">官方公告</div>
        <span class="source-tier official">一级源 · 巨潮资讯</span>
        ${stateText}
        <a class="btn sm" style="margin-left:auto" href="${esc(data.query_url)}" target="_blank" rel="noopener noreferrer">官方查验</a>
      </div>
      ${rows ? `<div class="disclosure-list">${rows}</div>` : '<div class="empty" style="padding:18px 10px">暂无匹配公告，请使用“官方查验”确认</div>'}`;
  } catch (e) {
    if (marketState.code !== code) return;
    const query = `https://www.cninfo.com.cn/new/fulltextSearch?keyWord=${encodeURIComponent(code)}`;
    marketState.disclosures = [];
    el.innerHTML = `
      <div class="disclosure-head">
        <div class="card-title">官方公告</div>
        <span class="source-tier official">一级源 · 巨潮资讯</span>
        <span class="card-sub" style="color:var(--amber)">结构化查询暂不可用，未生成替代内容</span>
        <a class="btn sm" style="margin-left:auto" href="${query}" target="_blank" rel="noopener noreferrer">前往官方查验</a>
      </div>`;
  }
}

function renderHeroSkeleton(container) {
  container.querySelector('#mk-hero').innerHTML = `
    <div class="quote-hero">
      <div>
        <div style="display:flex;align-items:baseline;gap:8px">
          <span class="quote-name" id="mk-name">${esc(marketState.name || marketState.code)}</span>
          <span class="quote-code">${esc(marketState.code)}</span>
          <span id="mk-tags"></span>
        </div>
        <small id="mk-quote-status" role="status">正在获取报价… K 线独立加载</small>
        <div style="display:flex;align-items:baseline;gap:12px;margin-top:6px">
          <span class="quote-price num" id="mk-price">--</span>
          <span class="quote-delta num" id="mk-delta">--</span>
        </div>
      </div>
      <div class="quote-meta" id="mk-meta" style="margin-left:auto"></div>
    </div>`;
}

function renderQuote(container, q) {
  const cls = pctClass(q.pct);
  container.querySelector('#mk-price').textContent = fmtPrice(q.price);
  container.querySelector('#mk-price').className = 'quote-price num ' + cls;
  container.querySelector('#mk-delta').innerHTML =
    `${fmtPct(q.pct)} <span style="font-size:12.5px;color:var(--text-3)">${Number(q.chg) > 0 ? '+' : ''}${fmtPrice(Number(q.chg))}</span>`;
  container.querySelector('#mk-delta').className = 'quote-delta num ' + cls;
  const M = [
    ['今开', fmtPrice(q.open)], ['最高', fmtPrice(q.high)], ['最低', fmtPrice(q.low)],
    ['昨收', fmtPrice(q.prev_close)], ['成交量', fmtBig(q.volume * 100) + '股'],
    ['成交额', fmtBig(q.amount)], ['换手率', (q.turnover ?? 0) + '%'],
    ['量比', q.vol_ratio || '--'], ['市盈率TTM', q.pe > 0 ? q.pe.toFixed(2) : '--'],
    ['市净率', q.pb > 0 ? q.pb.toFixed(2) : '--'],
    ['总市值', fmtBig(q.mktcap)], ['流通市值', fmtBig(q.float_mktcap)],
  ];
  container.querySelector('#mk-meta').innerHTML = M.map(([k, v]) => `
    <div class="qm-item"><span class="qm-label">${k}</span><span class="qm-value num">${v}</span></div>`).join('');
}

async function refreshQuote(container) {
  const code = marketState.code;
  if (!code) return;
  const ticket = ++quoteRequest;
  pendingQuote = ticket;
  try {
    const q = await api.quote(code);
    if (ticket !== quoteRequest || marketState.code !== code) return;
    if (!q || !Number.isFinite(q.price) || q.price <= 0
      || (q.code && String(q.code).toUpperCase() !== String(code).toUpperCase())) throw new Error('报价尚未就绪');
    marketState.quote = q;
    renderQuote(container, q);
    tagQuoteReady = true;
    renderTags(container);
    // This is receipt time, not the provider's market-data timestamp.
    container.querySelector('#mk-quote-status').textContent = `报价获取于 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })} · 与结构快照分开`;
  } catch {
    if (ticket !== quoteRequest || marketState.code !== code) return;
    tagQuoteReady = false;
    ++tagRequest;
    const tags = container.querySelector('#mk-tags');
    if (tags) tags.innerHTML = '';
    container.querySelector('#mk-quote-status').textContent = marketState.quote
      ? '报价未更新，暂留上次值 · 不影响已加载 K 线'
      : '报价暂不可用 · K 线独立加载';
  } finally {
    if (pendingQuote === ticket) pendingQuote = 0;
  }
}

function startQuoteTimer(container) {
  if (timer) clearInterval(timer);
  refreshQuote(container);
  timer = setInterval(() => {
    if (!pendingQuote && document.getElementById('pages').querySelector('#page-market.active')) refreshQuote(container);
  }, 5000);
}

async function reloadKline(container, zoomAll = false) {
  if (!marketState.code) return;
  const requestId = ++klineRequest;
  chanFrameQueue.invalidate();
  const requested = { code: marketState.code, name: marketState.name, klt: marketState.klt, fqt: marketState.fqt, n: marketState.n };
  chanSnapshot = null;
  chanSource = null;
  ++tagRequest;
  const tags = container.querySelector('#mk-tags');
  if (tags) tags.innerHTML = '';
  container.querySelector('#mk-search-status').textContent = marketDisplayIdentity();
  chanCenterChoice = 'latest'; // A new symbol, period or adjustment is a new selection space.
  chanMarkerChoice = 'latest';
  activeKlineChart = null;
  setChanControls(container, false);
  container.querySelector('#mk-chan-chart-state').textContent = '正在加载结构…';
  container.querySelector('#mk-chan-body').textContent = '正在读取当前标的K线，旧结构已清除…';
  setChanInsightMessage(container, '正在读取当前标的 K 线，旧解读已清除…');
  setChanPending(container, false);
  container.querySelector('#mk-chan-ask').disabled = true;
  container.querySelector('#mk-chan-trade').disabled = true;
  container.querySelector('#mk-chan-recover').hidden = true;
  container.querySelector('#mk-chan-ask-note').textContent = '等待当前标的 K 线与结构计算完成。';
  const el = container.querySelector('#mk-chart');
  disposeChart(el);
  el.innerHTML = '<div class="skeleton" style="height:100%"></div>';
  try {
    // A delayed or failed current quote must not block historical candles.
    const k = await api.kline(requested.code, requested.klt, requested.fqt, requested.n);
    if (requestId !== klineRequest) return;
    if (!Array.isArray(k?.rows) || !k.rows.length) throw new Error('未取得可用 K 线');
    if (k.code && String(k.code).toUpperCase() !== String(requested.code).toUpperCase()) {
      throw new Error('行情返回的股票代码与所选标的不一致，已拒绝显示');
    }
    // 情绪阶段色带（日K时叠加，来自收盘快照历史）
    const bands = marketState.klt === 101
      ? phaseBandsOf((state.emotion && state.emotion.history) || [])
      : [];
    const context = { code: requested.code, name: marketState.name || requested.name, period: PERIODS.find(p => p.klt === requested.klt)?.label || '未知周期', adjustment: ({ 0: '不复权', 1: '前复权', 2: '后复权' })[requested.fqt] || '未知复权', firstDate: k.rows[0]?.date || '—', lastDate: k.rows.at(-1)?.date || '—' };
    const dataWarning = chanSourceWarning(k);
    if (dataWarning) context.dataWarning = dataWarning;
    chanSource = { rows: k.rows, context, bands, provider: k.source, klineCode: k.code || null };
    container.querySelector('#mk-search-status').textContent = marketDisplayIdentity();
    setChanControls(container, k.rows.length > 0);
    renderChanFrame(container, k.rows.length, zoomAll);
    renderTags(container);
  } catch (e) {
    if (requestId !== klineRequest) return;
    chanSnapshot = null;
    chanSource = null;
    container.querySelector('#mk-search-status').textContent = `${marketDisplayIdentity()} · 旧图已清除`;
    setChanControls(container, false);
    container.querySelector('#mk-chan-chart-state').textContent = '暂无可用结构';
    container.querySelector('#mk-chan-body').textContent = 'K线暂不可用，无法生成结构；请刷新后重试。';
    setChanInsightMessage(container, 'K 线暂不可用，尚无可解读的结构。请重新加载。');
    container.querySelector('#mk-chan-ask').disabled = true;
    container.querySelector('#mk-chan-trade').disabled = true;
    container.querySelector('#mk-chan-ask-note').textContent = 'K 线不可用，暂不发送旧结构给 AI。';
    container.querySelector('#mk-chan-recover').textContent = '重新加载 K 线';
    container.querySelector('#mk-chan-recover').hidden = false;
    el.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
  }
}

function setChanControls(container, enabled) {
  for (const id of ['mk-chan-engine', 'mk-chan-mode', 'mk-chan-replay', 'mk-chan-prev', 'mk-chan-next', 'mk-chan-latest']) container.querySelector(`#${id}`).disabled = !enabled;
  if (!enabled) container.querySelector('#mk-chan-replay-date').textContent = '';
  container.querySelector('#mk-chan-center-choice').disabled = !enabled;
  container.querySelector('#mk-chan-center-locate').disabled = true;
  container.querySelector('#mk-chan-marker-choice').disabled = !enabled;
  container.querySelector('#mk-chan-marker-locate').disabled = true;
}

function renderChanFrame(container, count, zoomAll = false) {
  if (!chanSource) return;
  container.querySelector('#mk-chan-recover').hidden = true;
  const source = chanSource;
  const engine = container.querySelector('#mk-chan-engine').value;
  chanFrameQueue.invalidate();
  if (engine === 'local') {
    try {
      displayChanFrame(container, buildChanFrame(source.rows, count, source.context), zoomAll);
    } catch {
      showLocalFrameFailure(container, count);
    }
    return;
  }
  // Clear old geometry immediately. Keep the cutoff and candle data truthful
  // while the local process is busy or unavailable.
  const length = Math.max(1, Math.min(source.rows.length, Math.trunc(count) || 1));
  const rows = source.rows.slice(0, length);
  chanSnapshot = null;
  container.querySelector('#mk-chan-center-choice').disabled = true;
  container.querySelector('#mk-chan-center-locate').disabled = true;
  container.querySelector('#mk-chan-marker-choice').disabled = true;
  container.querySelector('#mk-chan-marker-locate').disabled = true;
  container.querySelector('#mk-chan-ask').disabled = true;
  container.querySelector('#mk-chan-trade').disabled = true;
  container.querySelector('#mk-chan-ask').title = '等待当前结构计算完成';
  container.querySelector('#mk-chan-ask-note').textContent = '正在重算结构，暂不发送旧快照。';
  const slider = container.querySelector('#mk-chan-replay');
  slider.max = String(source.rows.length);
  slider.value = String(length);
  slider.setAttribute('aria-valuetext', `截止 ${rows.at(-1)?.date || '—'}，${length} 根，计算中`);
  container.querySelector('#mk-chan-prev').disabled = length <= 1;
  container.querySelector('#mk-chan-next').disabled = length >= source.rows.length;
  container.querySelector('#mk-chan-latest').disabled = length >= source.rows.length;
  container.querySelector('#mk-chan-replay-date').textContent = `${rows.at(-1)?.date || '—'} · ${length} 根 · 计算中`;
  setChanPending(container, true);
  setChanInsightMessage(container, '正在重算所选结构，旧解读暂不展示…');
  container.querySelector('#mk-chan-chart-state').textContent = '新引擎计算中…';
  const zoom = activeKlineChart?.getOption()?.dataZoom?.[0];
  activeKlineChart = klineChart(container.querySelector('#mk-chart'), rows, {
    name: source.context.name, indicator: marketState.ind || 'macd',
    bands: length < source.rows.length ? [] : source.bands,
    overlaySeries: chanOverlaySeries(null, rows, false),
  });
  if (zoom) activeKlineChart.dispatchAction({ type: 'dataZoom', start: zoom.start, end: zoom.end });
  chanFrameQueue.request(
    () => buildExternalFrame(source.rows, length, source.context, engine, api.chanFrame),
    frame => { if (chanSource === source) displayChanFrame(container, frame, zoomAll); },
    error => {
      container.querySelector('#mk-chan-body').innerHTML = `<p>新引擎暂不可用：${esc(error.message)}。</p><p>没有自动切换规则，也没有保留旧线条。可切换回深脉算法，或更新数据服务后重试。</p><button type="button" class="btn" id="mk-chan-retry">重试新引擎</button>`;
      setChanPending(container, false);
      setChanInsightMessage(container, '新引擎本次计算未完成，仅显示 K 线。可在下方结构观察中重试。');
      container.querySelector('#mk-chan-retry').addEventListener('click', () => renderChanFrame(container, length, zoomAll));
      container.querySelector('#mk-chan-chart-state').textContent = '新引擎未完成 · 仅显示 K 线';
      container.querySelector('#mk-chan-recover').textContent = '重算结构';
      container.querySelector('#mk-chan-recover').hidden = false;
      container.querySelector('#mk-chan-replay-date').textContent = `${rows.at(-1)?.date || '—'} · ${length} 根 · 计算失败`;
    });
}

function showLocalFrameFailure(container, count) {
  if (!chanSource) return;
  chanSnapshot = null;
  const length = Math.max(1, Math.min(chanSource.rows.length, Math.trunc(count) || 1));
  const rows = chanSource.rows.slice(0, length);
  const slider = container.querySelector('#mk-chan-replay');
  slider.max = String(chanSource.rows.length);
  slider.value = String(length);
  slider.setAttribute('aria-valuetext', `截止 ${rows.at(-1)?.date || '—'}，${length} 根，结构未完成`);
  container.querySelector('#mk-chan-ask').disabled = true;
  container.querySelector('#mk-chan-trade').disabled = true;
  container.querySelector('#mk-chan-center-controls').hidden = true;
  container.querySelector('#mk-chan-marker-controls').hidden = true;
  container.querySelector('#mk-chan-chart-state').textContent = 'K 线已取得 · 结构计算或显示未完成';
  container.querySelector('#mk-chan-body').textContent = '保留已取得的 K 线，可重算结构；不使用旧解读。';
  container.querySelector('#mk-chan-ask-note').textContent = '结构未完成，暂不发送给 AI。重算不会重新取行情或调用模型。';
  container.querySelector('#mk-chan-recover').textContent = '重算结构';
  container.querySelector('#mk-chan-recover').hidden = false;
  setChanPending(container, false);
  setChanInsightMessage(container, 'K 线已取得，结构暂未完成。可直接重算，不必重新选股。');
  try {
    activeKlineChart = klineChart(container.querySelector('#mk-chart'), rows, {
      name: chanSource.context.name, indicator: marketState.ind || 'macd',
      bands: length < chanSource.rows.length ? [] : chanSource.bands,
      overlaySeries: chanOverlaySeries(null, rows, false),
    });
  } catch {
    activeKlineChart = null;
    container.querySelector('#mk-chart').innerHTML = '<div class="empty">图表显示暂不可用，已保留数据。请点击“重算结构”重试。</div>';
  }
}

function setChanInsightMessage(container, message) {
  const host = container.querySelector('#mk-chan-insight');
  const height = host.offsetHeight;
  host.style.minHeight = height > 0 ? `${height}px` : '';
  host.innerHTML = `<p class="chan-insight-message">${esc(message)}</p>`;
}

function renderChanCenterPicker(container) {
  const mode = container.querySelector('#mk-chan-mode').value;
  container.querySelector('#mk-chan-center-controls').hidden = mode !== 'centers';
  if (!chanSnapshot) return;
  const { result, rows, context } = chanSnapshot;
  const centers = result.status === 'ready' ? result.centers || [] : [];
  const selected = resolveCenterSelection(centers, chanCenterChoice);
  context.selectedCenterId = selected.id;
  const picker = container.querySelector('#mk-chan-center-choice');
  picker.innerHTML = centerPickerHtml(centers, rows, chanCenterChoice);
  picker.value = chanCenterChoice;
  picker.disabled = result.status !== 'ready';
  container.querySelector('#mk-chan-center-locate').disabled = !selected.center;
}

function renderChanMarkerPicker(container) {
  const mode = container.querySelector('#mk-chan-mode').value;
  container.querySelector('#mk-chan-marker-controls').hidden = mode !== 'author-points';
  if (!chanSnapshot) return;
  const { result, context } = chanSnapshot;
  const ready = result.status === 'ready' && result.engine === 'upstream' && result.markerSchemaVersion === 1;
  const markers = ready ? result.authorMarkers || [] : [];
  const selected = resolveMarkerSelection(markers, chanMarkerChoice);
  if (mode === 'author-points') context.selectedMarkerId = selected.id;
  else delete context.selectedMarkerId;
  const picker = container.querySelector('#mk-chan-marker-choice');
  picker.innerHTML = markerPickerHtml(markers, chanMarkerChoice);
  picker.value = chanMarkerChoice;
  picker.disabled = !ready;
  container.querySelector('#mk-chan-marker-locate').disabled = !ready || !selected.marker;
}

function onChanMarkerClick(event) {
  const container = document.querySelector('#page-market');
  if (!container || !chanSnapshot || container.querySelector('#mk-chan-mode').value !== 'author-points'
    || event.componentType !== 'series' || !String(event.seriesId).startsWith('chan-author-')
    || !(chanSnapshot.result.authorMarkers || []).some(marker => marker.id === event.name)) return;
  chanMarkerChoice = event.name;
  renderChanContent(container);
  activeKlineChart?.setOption({ series: chanOverlaySeries(chanSnapshot.result, chanSnapshot.rows, true, 'author-points', chanSnapshot.context) });
}

function onChanCenterClick(event) {
  const container = document.querySelector('#page-market');
  // ECharts marker events have seriesIndex but seriesId=null (their model is
  // markArea, not series). Resolve the owner instead of rejecting actual clicks.
  const ownerId = event.seriesId ?? activeKlineChart?.getOption?.().series?.[event.seriesIndex]?.id;
  if (!container || !chanSnapshot || container.querySelector('#mk-chan-mode').value !== 'centers'
    || event.componentType !== 'markArea' || ownerId !== 'chan-centers'
    || !(chanSnapshot.result.centers || []).some(center => center.id === event.name)) return;
  chanCenterChoice = event.name;
  renderChanContent(container);
  activeKlineChart?.setOption({ series: chanOverlaySeries(chanSnapshot.result, chanSnapshot.rows, true, 'centers', chanSnapshot.context) });
}

// Chart overlays and visible reading must consume the same frame and mode.
// The full evidence stays in a separate, explicitly labelled disclosure.
function renderChanContent(container) {
  if (!chanSnapshot) return;
  const { result, context, changes } = chanSnapshot;
  const mode = container.querySelector('#mk-chan-mode').value;
  const rulesOpen = Boolean(container.querySelector('.chan-rules')?.open);
  const changesOpen = Boolean(container.querySelector('.chan-changes')?.open);
  const segmentOpen = Boolean(container.querySelector('.chan-segment')?.open);
  const centerOpen = Boolean(container.querySelector('.chan-center-evidence')?.open);
  const external = result.engine === 'upstream';
  renderChanCenterPicker(container);
  renderChanMarkerPicker(container);
  container.querySelector('#mk-chan-insight').innerHTML = chanInsightHtml(result, context, mode);
  container.querySelector('#mk-chan-insight').style.minHeight = '';
  container.querySelector('#mk-chan-body').innerHTML = mode === 'off'
    ? '<p>结构叠加已关闭，结构明细与 AI 解释暂不展示。切换结构视图后恢复；回放截止位置不变。</p>'
    : mode === 'centers' ? `${chanCenterStudyHtml(result, context)}${chanChangesHtml(centerFrameChanges(changes))}`
    : mode === 'author-points' ? `${chanMarkerDetailsHtml(result, context)}${chanChangesHtml({ ...changes, events: changes.events.filter(event => event.kind === 'authorMarkers'), counts: Object.fromEntries(Object.keys(changes.counts).map(key => [key, changes.events.filter(event => event.kind === 'authorMarkers' && event.action === key).length])) })}`
    : `${chanInsightDetailsHtml(result, context, mode)}<p class="chan-evidence-label">全部结构明细 · 包含其他层级，不随图表视图筛选</p>${external ? externalSummaryHtml(result, context, changes, { showReading: false }) : chanSummaryHtml(result, context, changes, { showReading: false })}`;
  if (rulesOpen && container.querySelector('.chan-rules')) container.querySelector('.chan-rules').open = true;
  if (changesOpen && container.querySelector('.chan-changes')) container.querySelector('.chan-changes').open = true;
  if (segmentOpen && container.querySelector('.chan-segment')) container.querySelector('.chan-segment').open = true;
  if (centerOpen && container.querySelector('.chan-center-evidence')) container.querySelector('.chan-center-evidence').open = true;
  container.querySelector('#mk-chan-legend').hidden = mode === 'off';
  container.querySelector('#mk-chan-legend').textContent = mode === 'centers'
    ? '虚线框为线段代理区域，不是严格递归中枢。粗框为所选区域，淡框保留其他区域；青线为当前算法的线段。'
    : mode === 'author-points' ? '2买/2卖/3买/3卖为作者规则候选，实色标记是当前选择；不是本地中枢信号，也不是模型推演结果。'
    : external ? '新引擎：紫线为笔，青线为所选层级；全部虚线均可能修正。作者原有区域仅在明细中说明。'
    : '紫线看笔，青线看线段，蓝框看笔级重叠。实线仅满足实验规则；不代表永久确认或买卖信号。';
  const centerUnavailable = mode === 'centers' && (resolveCenterSelection(result.centers, chanCenterChoice).missing
    || readChanCenter(result, context.selectedCenterId).state === 'invalid');
  const markerUnavailable = mode === 'author-points' && !['snapshot', 'empty'].includes(readChanMarker(result, context.selectedMarkerId).state);
  const explanationDisabled = result.status !== 'ready' || mode === 'off' || centerUnavailable || markerUnavailable;
  container.querySelector('#mk-chan-ask').disabled = explanationDisabled;
  container.querySelector('#mk-chan-trade').disabled = explanationDisabled;
  const reason = mode === 'off' ? '结构叠加已关闭，切回结构视图后再解释。'
    : markerUnavailable ? readChanMarker(result, context.selectedMarkerId).detail
    : centerUnavailable ? '当前没有有效选区。请重新选择区域或切回“跟随最近区域”，不发送旧框。'
    : result.status !== 'ready' ? '当前没有可用结构，暂不发送给 AI。'
    : '先预览固定快照，再确认解释或买卖点推演；不会自动下单。';
  container.querySelector('#mk-chan-ask').title = reason;
  container.querySelector('#mk-chan-trade').title = explanationDisabled ? reason
    : '先预览固定快照；确认后请模型推演候选买卖区与失效条件，不下单。';
  container.querySelector('#mk-chan-ask-note').textContent = reason;
}

function displayChanFrame(container, frame, zoomAll = false) {
  const zoom = activeKlineChart?.getOption()?.dataZoom?.[0];
  chanSnapshot = frame;
  const { rows, result, context } = chanSnapshot;
  const mode = container.querySelector('#mk-chan-mode').value;
  const external = result.engine === 'upstream';
  renderChanContent(container);
  setChanPending(container, false);
  const slider = container.querySelector('#mk-chan-replay');
  slider.max = String(Math.max(1, chanSource.rows.length));
  slider.value = String(Math.max(1, rows.length));
  slider.setAttribute('aria-valuetext', `截止 ${context.lastDate}，${rows.length} 根`);
  container.querySelector('#mk-chan-prev').disabled = rows.length <= 1;
  container.querySelector('#mk-chan-next').disabled = rows.length >= chanSource.rows.length;
  container.querySelector('#mk-chan-latest').disabled = !context.replay;
  container.querySelector('#mk-chan-replay-date').textContent = `${context.lastDate} · ${rows.length} 根`;
  const timing = chanTiming(context);
  container.querySelector('#mk-chan-chart-state').textContent = result.status === 'invalid'
    ? '数据需核对 · 未画结构' : `${timing.label} · ${timing.detail}${timing.gapWarning ? ' 尾部跨度待核。' : ''}`;
  if (external) container.querySelector('#mk-chan-chart-state').textContent =
    `${result.profile === 'extensions-off' ? '新引擎（关闭扩展）' : '新引擎（作者默认）'} · ${container.querySelector('#mk-chan-chart-state').textContent}`;
  activeKlineChart = klineChart(container.querySelector('#mk-chart'), rows, {
    name: `${context.name}${context.replay ? '（历史回放）' : ''}`,
    pct: rows.at(-1)?.close > 100 ? 2 : 3,
    indicator: marketState.ind || 'macd',
    // Current emotion snapshots must never be projected into a historical frame.
    bands: context.replay ? [] : chanSource.bands,
    overlaySeries: chanOverlaySeries(result, rows, mode !== 'off', mode, context),
  });
  activeKlineChart?.off('click', onChanCenterClick);
  activeKlineChart?.on('click', onChanCenterClick);
  activeKlineChart?.off('click', onChanMarkerClick);
  activeKlineChart?.on('click', onChanMarkerClick);
  if (activeKlineChart && (zoomAll || zoom)) activeKlineChart.dispatchAction({ type: 'dataZoom', start: zoomAll ? 0 : zoom.start, end: zoomAll ? 100 : zoom.end });
}

// Indicator/theme changes are presentation-only. Never advance replay, change
// a selected region/marker, fetch quotes/candles or invoke the structure engine.
function redrawCurrentKline(container) {
  if (!activeKlineChart || !chanSource) return;
  if (chanSnapshot) {
    displayChanFrame(container, chanSnapshot);
    return;
  }
  // While an external frame is in flight, repaint only the displayed prefix.
  // Do not invalidate or start another frame request.
  const count = Math.max(1, Math.min(chanSource.rows.length, Number(container.querySelector('#mk-chan-replay').value) || 1));
  const rows = chanSource.rows.slice(0, count);
  const zoom = activeKlineChart.getOption()?.dataZoom?.[0];
  activeKlineChart = klineChart(container.querySelector('#mk-chart'), rows, {
    name: chanSource.context.name, indicator: marketState.ind || 'macd',
    bands: count < chanSource.rows.length ? [] : chanSource.bands,
    overlaySeries: chanOverlaySeries(null, rows, false),
  });
  if (zoom) activeKlineChart.dispatchAction({ type: 'dataZoom', start: zoom.start, end: zoom.end });
}

async function renderTags(container) {
  const tags = container.querySelector('#mk-tags');
  if (!tags) return;
  const ticket = ++tagRequest;
  tags.innerHTML = '';
  const code = marketState.code;
  const quote = marketState.quote;
  const source = chanSource;
  if (!source || !quote || !tagQuoteReady || marketState.klt !== 101) return;
  try {
    if (!tagEmotion || Date.now() - tagEmotionAt > 45000) {
      if (!tagEmotionPending) tagEmotionPending = api.emotion().then(value => {
        tagEmotion = value;
        tagEmotionAt = Date.now();
        return value;
      }).finally(() => { tagEmotionPending = null; });
      await tagEmotionPending;
    }
    if (ticket !== tagRequest || !tagQuoteReady || marketState.code !== code || marketState.quote !== quote
        || chanSource !== source || container.querySelector('#mk-tags') !== tags) return;
    const hits = currentPoolTags({ code, klineCode: source.klineCode,
      klineDate: source.context.lastDate, period: marketState.klt,
      quote, emotion: tagEmotion });
    tags.innerHTML = hits.map(hit => `<span class="badge ${hit.tone}">${esc(hit.text)}</span>`).join('');
  } catch { /* 静默 */ }
}

export async function refresh(container, data) {
  init(container);
  // 行情页主要依赖自身定时器与用户交互，此处置空
}
