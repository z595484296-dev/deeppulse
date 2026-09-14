/* 深脉 DeepPulse — 应用主控：路由 / 轮询 / 顶栏 / 状态栏 */

import { api } from './api.js?v=2.5.14';
import { state, marketState, bus, emit, loadAlerts, markTriggered, syncProfile, refreshServiceDesk } from './store.js?v=2.5.14';
import { esc, fmtPct, fmtPrice, pctClass, tradingState, toast } from './util.js?v=2.5.14';

import * as pageOverview from './pages/overview.js?v=2.5.14';
import * as pageEmotion from './pages/emotion.js?v=2.5.14';
import * as pageMarket from './pages/market.js?v=2.5.14';
import * as pageLadder from './pages/ladder.js?v=2.5.14';
import * as pageWatch from './pages/watch.js?v=2.5.14';
import * as pageStrategy from './pages/strategy.js?v=2.5.14';
import * as pageEpaper from './pages/epaper.js?v=2.5.14';
import * as pageDatasrc from './pages/datasrc.js?v=2.5.14';
import * as pageAbout from './pages/about.js?v=2.5.14';
import { createChatView, chatStore, ensureGreeting, reconcileChatActions, setResearchChatContext } from './chat.js?v=2.5.14';
import { createChanExplainView } from './chan-explain-view.js?v=2.5.14';
import { EMBEDDED, initBridge, exitToSession, applyTheme, askDeepSeek, setBridgeContextProvider } from './bridge.js?v=2.5.14';
import { initOnboarding } from './onboarding.js?v=2.5.14';
import { applyAttentionTriageSnapshot, attentionContext, initAttentionCenter, publishAttention } from './attention-center.js?v=2.5.14';
import { initAiProviderUi } from './ai-provider-ui.js?v=2.5.14';
import {
  parseRoute, routeForView, sectionForView, titleForView, contextItemsForView,
  VIEW_LABELS,
} from './navigation-v2.js?v=2.5.14';

const PAGES = {
  overview: { title: '今日', mod: pageOverview, freq: 'emotion' },
  emotion: { title: '情绪周期', mod: pageEmotion, freq: 'emotion' },
  market: { title: '行情', mod: pageMarket, freq: 'none' },
  ladder: { title: '涨停梯队', mod: pageLadder, freq: 'ladder' },
  watch: { title: '关注', mod: pageWatch, freq: 'none' },
  strategy: { title: '研究', mod: pageStrategy, freq: 'emotion' },
  epaper: { title: '显示设备', mod: pageEpaper, freq: 'manual' },
  datasrc: { title: '数据与 AI', mod: pageDatasrc, freq: 'manual' },
  about: { title: '关于深脉', mod: pageAbout, freq: 'none' },
};

let currentPage = 'overview';
let emotionTimer = null, indicesTimer = null, newsTimer = null, alertTimer = null, routineTimer = null, eventTimer = null;
let booted = false;
let lastPhase = null;      // 情绪阶段变化提醒
let netFailures = 0;       // 连续失败计数 → 全局断线横幅

// 异动监控状态（涨停池/炸板池差分）
let prevZT = null;         // Map<code, lbc>
const moves = [];          // [{t, type, text}]

const $ = (sel) => document.querySelector(sel);

/* ---------------- 路由 ---------------- */
function renderSectionTabs(page) {
  const host = $('#section-tabs');
  const items = contextItemsForView(page);
  host.hidden = items.length === 0;
  host.innerHTML = items.map(item => item.page
    ? `<a class="section-tab nav-route${item.page === page ? ' active' : ''}" href="#${routeForView(item.page)}" data-page="${item.page}"${item.page === page ? ' aria-current="page"' : ''}>${item.label}</a>`
    : `<button type="button" class="section-tab" data-settings-action="${item.action}">${item.label}</button>`).join('');
}

function updateWhaleContext(page) {
  const context = $('#mxc-context');
  if (!context) return;
  const dataDate = state.emotion?.date || state.emotion?.asOf || state.lastUpdate || '';
  context.textContent = `正在查看：${titleForView(page)}${dataDate ? ` · 数据 ${String(dataDate).slice(0, 16)}` : ''}`;
}

function goto(target, force = false) {
  const resolved = parseRoute(target);
  const page = resolved.page;
  if (!PAGES[page]) return;
  if (currentPage === page && !force) return;
  currentPage = page;
  document.body.dataset.page = page;
  const section = sectionForView(page);
  document.querySelectorAll('#nav .nav-item').forEach(n => {
    const active = n.dataset.section === section;
    n.classList.toggle('active', active);
    if (active) n.setAttribute('aria-current', 'page');
    else n.removeAttribute('aria-current');
  });
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  const el = $('#page-' + page);
  el.classList.add('active');
  $('#page-title').textContent = titleForView(page);
  renderSectionTabs(page);
  updateWhaleContext(page);
  document.dispatchEvent(new CustomEvent('deeppulse-context', {
    detail: { page, section, route: routeForView(page), title: titleForView(page) },
  }));
  PAGES[page].mod.init(el);
  const canonicalHash = '#' + routeForView(page);
  if (location.hash !== canonicalHash) history.replaceState(null, '', canonicalHash);
  pushDataToPage(page);
}

function requestTargetFocus(eventName, detail, timeoutMs = 12000) {
  return new Promise(resolve => {
    let settled = false;
    const finish = found => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(found === true);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    document.dispatchEvent(new CustomEvent(eventName, {
      detail: { ...detail, acknowledge: finish },
    }));
  });
}

async function navigateAttentionTarget(target, group) {
  const page = String(target?.page || 'overview');
  if (!PAGES[page]) return false;
  goto(page, true);
  await new Promise(resolve => requestAnimationFrame(() => resolve()));
  const detail = {
    target, groupId: group?.id || target.attentionId, attentionId: target.attentionId,
    disposition: group?.disposition || null,
  };
  if (target.entityType === 'attention_digest') {
    return requestTargetFocus('attention-digest-open', { ...detail, batchId: target.entityId });
  }
  if (target.entityType === 'research_workflow') {
    return requestTargetFocus('research-workflow-open', { ...detail, workflowId: target.entityId, runId: target.runId });
  }
  if (target.entityType === 'research_hypothesis') {
    return requestTargetFocus('research-hypothesis-open', { ...detail, hypothesisId: target.entityId });
  }
  if (target.entityType === 'security') {
    return requestTargetFocus(page === 'watch' ? 'watch-security-open' : 'open-quote', {
      ...detail, code: target.entityId, name: target.entityId,
    });
  }
  if (target.entityType === 'data_component') {
    return requestTargetFocus('datasource-component-open', { ...detail, componentId: target.entityId });
  }
  if (target.entityType === 'service_recommendation') {
    return requestTargetFocus('service-recommendation-open', { ...detail, recommendationId: target.entityId });
  }
  if (target.entityType === 'observation_rule') {
    return requestTargetFocus('observation-rule-open', { ...detail, ruleId: target.entityId });
  }
  if (target.entityType === 'review_day') {
    return requestTargetFocus('strategy-review-open', { ...detail, dataDate: target.entityId });
  }
  return target.entityType === 'attention';
}

function currentHarnessContext() {
  const em = state.emotion || {};
  const engine = em.engine || {};
  const tdx = em.tdx_local || {};
  const quote = marketState.quote || {};
  const raw = engine.raw || {};
  const rawKeys = [
    'zt', 'dt', 'zb', 'zb_rate', 'zt_equiv', 'dt_equiv', 'universe',
    'height', 'lb_count', 'zt_idx_pct', 'lb_idx_pct', 'up', 'down', 'flat',
    'up_ratio', 'turnover_yi', 'vol_ratio', 'volume_basis', 'flow_yi',
    'trend_pct', 'ma20', 'close',
  ];
  const rawMetrics = Object.fromEntries(rawKeys
    .filter(key => raw[key] !== undefined && raw[key] !== null)
    .map(key => [key, raw[key]]));
  const tdxFields = Object.entries(tdx.fields || {}).slice(0, 20).map(([key, value]) => {
    const row = value && typeof value === 'object' ? value : { value };
    const fieldValue = row.value;
    return {
      key: String(key).slice(0, 60),
      label: String(row.label || key).slice(0, 80),
      value: typeof fieldValue === 'number' || typeof fieldValue === 'boolean'
        ? fieldValue : String(fieldValue ?? '').slice(0, 120),
    };
  });
  const recentHistory = (em.history || []).slice(-20).map(s => ({
    date: s.date, temp: s.temp, phase: s.phase,
    coverage: s.coverage, confidence: s.confidence,
  }));
  const activeResearchTask = state.cockpit?.continuity?.resumeTask?.taskResult
    || state.cockpit?.nudge?.taskResult
    || null;
  return {
    page: currentPage,
    section: sectionForView(currentPage),
    route: routeForView(currentPage),
    pageTitle: titleForView(currentPage),
    asOf: state.lastUpdate ? new Date(state.lastUpdate).toISOString() : null,
    selectedSecurity: marketState.code ? {
      code: marketState.code, name: marketState.name,
      price: quote.price, pct: quote.pct,
      officialDisclosures: (marketState.disclosures || []).slice(0, 6),
    } : null,
    market: {
      dataDate: em.date || null,
      temperature: engine.temp ?? null,
      phase: engine.phase || null,
      phaseCandidate: engine.phase_candidate || null,
      direction: engine.dynamics && engine.dynamics.direction,
      delta1: engine.dynamics && engine.dynamics.delta1,
      delta3: engine.dynamics && engine.dynamics.delta3,
      coverage: engine.coverage ?? null,
      confidence: engine.confidence ?? null,
      consensus: engine.consensus ?? null,
      dimensions: (engine.dimensions || []).map(d => ({ name: d.name, value: d.value, coverage: d.coverage })),
      transition: engine.transition || null,
      divergences: engine.divergences || [],
      position: engine.advice && engine.advice.position,
      actionable: !!engine.actionable,
      riskSignals: (engine.flags || []).slice(0, 6).map(f => f.text),
      degraded: !!engine.degraded,
      sourceVerification: {
        tdxLocal: {
          status: tdx.status || 'unavailable',
          fieldsAvailable: Object.keys(tdx.fields || {}).length,
          readOnly: true,
          asOf: tdx.as_of || null,
          reason: tdx.reason || null,
          error: tdx.error || null,
          fields: tdxFields,
        },
      },
    },
    emotionAnalysis: {
      modelVersion: engine.model_version || null,
      formula: 'temperature = clamp(50 + 2.5 × weightedMean(score), 0, 100)',
      scoreRange: [-20, 20],
      phaseThresholds: [
        { name: '冰点期', min: 0, max: 20, condition: '0 ≤ temp < 20' },
        { name: '修复期', min: 20, max: 40, condition: '20 ≤ temp < 40' },
        { name: '发酵期', min: 40, max: 60, condition: '40 ≤ temp < 60' },
        { name: '高潮期', min: 60, max: 80, condition: '60 ≤ temp < 80' },
        { name: '亢奋期', min: 80, max: 100, condition: '80 ≤ temp ≤ 100' },
      ],
      positionNature: '模型风险暴露区间；由阶段映射，并受数据质量门控，不构成投资建议',
      transitionCalibrated: engine.transition ? engine.transition.calibrated === true : false,
      raw: rawMetrics,
      signals: (engine.signals || []).slice(0, 16).map(s => ({
        key: s.key, name: s.name, value: s.value, display: s.display, unit: s.unit,
        score: s.score, weight: s.weight, contribution: s.contribution,
        available: !!s.avail, note: s.note,
      })),
      history: recentHistory,
      missing: (engine.missing || []).slice(0, 16),
    },
    indices: (state.indices || []).slice(0, 5).map(i => ({
      code: i.code, name: i.name, price: i.price, pct: i.pct,
    })),
    attention: {
      ...attentionContext(),
      backgroundMonitor: state.monitor ? {
        enabled: !!state.monitor.config?.enabled,
        state: state.monitor.runtime?.state || null,
        pendingAlerts: state.monitor.pending_alerts ?? null,
        lastCheckAt: state.monitor.runtime?.last_check_at || null,
        lastError: state.monitor.runtime?.last_error || null,
        pageClosedCoverage: state.monitor.service_continues_when_page_closed === true,
      } : null,
      marketRoutine: state.routine ? {
        enabled: !!state.routine.config?.enabled,
        tasks: state.routine.config?.tasks || {},
        state: state.routine.runtime?.state || null,
        completedToday: state.routine.completed_today || [],
        nextService: state.routine.next_service || null,
        lastRunAt: state.routine.runtime?.last_run_at || null,
        lastRunKind: state.routine.runtime?.last_run_kind || null,
        lastError: state.routine.runtime?.last_error || null,
        pageClosedCoverage: state.routine.service_continues_when_page_closed === true,
        effectiveness: state.routine.effectiveness ? {
          totals: state.routine.effectiveness.totals || {},
          periods: (state.routine.effectiveness.periods || []).slice(0, 3),
          recommendations: (state.routine.effectiveness.recommendations || []).slice(0, 3)
            .map(row => ({ id: row.id, kind: row.kind, title: row.title, reason: row.reason,
              requiresConfirmation: row.requiresConfirmation === true, reversible: row.reversible === true })),
          basis: state.routine.effectiveness.basis || null,
          measurementBoundary: state.routine.effectiveness.measurementBoundary || null,
          automaticChanges: state.routine.effectiveness.automaticChanges === true,
        } : null,
      } : null,
    },
    eventImpact: state.eventImpact && state.eventImpact.impact ? {
      enabled: !!state.eventImpact.enabled,
      state: state.eventImpact.state,
      authorization: state.eventImpact.authorization,
      modelVersion: state.eventImpact.impact.modelVersion,
      dataDate: state.eventImpact.impact.dataDate,
      generatedAt: state.eventImpact.impact.generatedAt,
      summary: state.eventImpact.impact.summary,
      method: state.eventImpact.impact.method,
      items: (state.eventImpact.impact.items || []).slice(0, 8),
      errors: state.eventImpact.errors || [],
    } : null,
    researchHypotheses: state.hypotheses ? {
      modelVersion: state.hypotheses.modelVersion,
      summary: state.hypotheses.summary,
      boundary: state.hypotheses.boundary,
      items: (state.hypotheses.items || []).slice(0, 10),
    } : null,
    researchCockpit: state.cockpit ? {
      generatedAt: state.cockpit.generatedAt,
      summary: state.cockpit.summary,
      map: state.cockpit.map,
      focus: (state.cockpit.focus || []).slice(0, 5).map(row => ({
        id: row.id, sourceType: row.sourceType, sourceId: row.sourceId,
        title: row.title, subtitle: row.subtitle, score: row.score, level: row.level,
        pinned: row.pinned === true, userAdjusted: row.userAdjusted === true,
        reasons: (row.reasons || []).slice(0, 6), evidence: row.evidence,
        nextAction: row.nextAction, origin: row.origin,
        handoff: row.handoff,
        memoryHints: (row.memoryHints || []).slice(0, 3),
      })),
      method: state.cockpit.method, boundary: state.cockpit.boundary,
      automaticGoalInference: state.cockpit.automaticGoalInference === true,
      automaticTradingActions: state.cockpit.automaticTradingActions === true,
    } : null,
    // 独立保留当前研究结果，避免完整驾驶舱上下文被压缩时丢失用户正在追问的任务。
    activeResearchTask,
    researchMemory: state.researchMemory ? {
      modelVersion: state.researchMemory.modelVersion,
      summary: state.researchMemory.summary,
      preferences: { enabled: state.researchMemory.preferences?.enabled !== false },
      items: (state.researchMemory.items || []).filter(row => !row.hidden).slice(0, 20),
      relatedByHypothesis: state.researchMemory.relatedByHypothesis || {},
      patterns: state.researchMemory.patterns,
      boundary: state.researchMemory.boundary,
      automaticCausalInference: state.researchMemory.automaticCausalInference === true,
      automaticStrategyChange: state.researchMemory.automaticStrategyChange === true,
      automaticTradingAction: state.researchMemory.automaticTradingAction === true,
    } : null,
    researchWorkflows: state.researchWorkflows ? {
      modelVersion: state.researchWorkflows.modelVersion,
      summary: state.researchWorkflows.summary,
      items: (state.researchWorkflows.items || []).slice(0, 12).map(row => ({
        id: row.id, title: row.title, kind: row.kind, status: row.status,
        effectiveStatus: row.effectiveStatus, target: row.target, question: row.question,
        sources: row.sources, outputs: row.outputs, reviewDays: row.reviewDays,
        dueAt: row.dueAt, lastRunAt: row.lastRunAt,
        latestRun: (row.runs || []).slice(-1)[0] || null,
        watch: row.watch ? {
          modelVersion: row.watch.modelVersion, enabled: row.watch.enabled === true,
          status: row.watch.effectiveStatus || row.watch.status,
          sources: row.watch.sources, frequency: row.watch.frequency,
          delivery: row.watch.delivery, startedAt: row.watch.startedAt,
          expiresAt: row.watch.expiresAt, nextCheckAt: row.watch.nextCheckAt,
          lastCheckedAt: row.watch.lastCheckedAt, lastChangeAt: row.watch.lastChangeAt,
          pausedSources: row.watch.pausedSources, lastChange: row.watch.lastChange,
          boundary: row.watch.boundary,
        } : null,
        contract: row.contract,
      })),
      watchSummary: state.researchWorkflows.watchSummary,
      boundary: state.researchWorkflows.boundary,
      permissions: state.researchWorkflows.permissions,
    } : null,
    researchSuggestions: state.researchSuggestions ? {
      modelVersion: state.researchSuggestions.modelVersion,
      generatedAt: state.researchSuggestions.generatedAt,
      summary: state.researchSuggestions.summary,
      items: (state.researchSuggestions.visible || []).slice(0, 5).map(row => ({
        id: row.id, role: row.role, title: row.title, reason: row.reason,
        sourceType: row.sourceType, sourceId: row.sourceId,
        evidenceGaps: row.evidenceGaps, proposedDraft: row.proposedDraft,
        expiresAt: row.expiresAt, state: row.state, journey: row.journey, contract: row.contract,
      })),
      boundary: state.researchSuggestions.boundary,
      contract: state.researchSuggestions.contract,
    } : null,
    akshareResearch: state.akshareResearch && state.akshareResearch.status !== 'not_loaded' ? {
      modelVersion: state.akshareResearch.modelVersion,
      provider: state.akshareResearch.provider,
      generatedAt: state.akshareResearch.generatedAt,
      status: state.akshareResearch.status,
      selection: state.akshareResearch.selection,
      summary: state.akshareResearch.summary,
      modules: (state.akshareResearch.modules || []).map(module => ({
        id: module.id, label: module.label, purpose: module.purpose, status: module.status,
        metrics: (module.metrics || []).map(metric => ({
          id: metric.id, label: metric.label, value: metric.value, unit: metric.unit,
          asOf: metric.asOf, stalenessDays: metric.stalenessDays, status: metric.status,
          frequency: metric.frequency, note: metric.note, reference: metric.reference, source: metric.source,
          includedInEmotionScore: metric.includedInEmotionScore === true,
        })),
      })),
      errors: state.akshareResearch.errors || [],
      interfaceHealth: state.akshareResearch.interfaceHealth || [],
      sourceGroups: state.akshareResearch.sourceGroups || [],
      marketBreadth: state.akshareResearch.marketBreadth,
      lineagePolicy: state.akshareResearch.lineagePolicy,
      boundary: state.akshareResearch.boundary,
      includedInEmotionScore: state.akshareResearch.includedInEmotionScore === true,
      automaticTradingAction: state.akshareResearch.automaticTradingAction === true,
    } : null,
    sources: [
      { name: '巨潮资讯', tier: 'official', role: '公司公告原文' },
      { name: '上交所/深交所/证监会', tier: 'official', role: '官方查验入口' },
      { name: '通达信 TQ-Local', tier: 'local', role: '本地只读行情与市场统计交叉验证', status: tdx.status || 'unavailable' },
      { name: '东方财富/腾讯行情', tier: 'market', role: '行情与市场线索' },
      { name: 'AKShare', tier: 'enrichment', role: '交易日历、宏观与跨市场公开数据补充，不作为官方或实时主源' },
    ],
    disclaimer: '数据仅供研究参考，不构成投资建议。',
  };
}

function askCurrentPage() {
  const target = marketState.code ? `${marketState.name || marketState.code}（${marketState.code}）` : '当前市场';
  const emotionFocus = currentPage === 'emotion'
    ? '请完整使用 emotionAnalysis 中的模型公式、阶段阈值、原始指标、11项信号、维度、历史与缺失项；当前未选中个股时，不要把公告为空误判为公告源故障。'
    : '';
  return askDeepSeek({
    question: `请基于深脉当前的「${PAGES[currentPage].title}」页面，分析${target}。${emotionFocus}请区分事实与推断，优先核对适用的官方披露，指出数据时点、风险、反证条件和下一步应查的数据。`,
    context: { intent: 'analyze-current-page' },
  });
}

function pushDataToPage(page) {
  const el = $('#page-' + page);
  if (!el) return;
  const mod = PAGES[page].mod;
  if (state.emotion && mod.refresh) {
    if (page === 'ladder' || page === 'emotion' || page === 'strategy' || page === 'overview') {
      mod.refresh(el, { emotion: state.emotion, indices: state.indices }).catch(() => {});
    }
  }
  if (page === 'overview' && state.emotion) {
    pageOverview.refreshSecondary(el).catch(() => {});
  }
  if (page === 'datasrc') {
    pageDatasrc.refresh(el).catch(() => {});
  }
}

/* ---------------- 顶栏：指数走马灯 ---------------- */
function renderTape() {
  const idx = state.indices || [];
  if (!idx.length) return;
  const items = idx.filter(i => i && i.name).map(i => {
    const cls = pctClass(i.pct);
    return `<span class="tape-item"><span class="t-name">${esc(i.name)}</span>
      <span class="t-price num ${cls}">${fmtPrice(i.price)}</span>
      <span class="num ${cls}">${fmtPct(i.pct)}</span></span>`;
  }).join('');
  const track = $('#tape-track');
  const clone = items.replaceAll('<span class="tape-item"', '<span aria-hidden="true" class="tape-item"');
  track.innerHTML = items + clone; // 双份实现无缝循环；复制段不重复朗读
  track.style.animationDuration = Math.max(24, idx.length * 7) + 's';
}

/* ---------------- 快讯条 ---------------- */
function renderNewsline() {
  const news = state.news || [];
  const items = news.slice(0, 18).map(n =>
    `<span class="news-item" data-url="${esc(n.url)}" title="市场聚合资讯 · ${esc(n.source_name || '来源未标注')}"><span class="n-time">${esc(n.time)}</span>${esc(n.title)}<span class="n-source"> · ${esc(n.source_name || '市场资讯')}</span></span>`).join('');
  const track = $('#newsline-track');
  const clone = items.replaceAll('<span class="news-item"', '<span aria-hidden="true" class="news-item"');
  track.innerHTML = items ? items + clone : '<span class="news-item">快讯加载中…</span>';
}
$('#newsline-track')?.addEventListener('click', e => {
  const it = e.target.closest('.news-item');
  if (!it || !it.dataset.url) return;
  // 应用内弹层：不再跳出新标签页
  let modal = document.getElementById('news-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'news-modal';
    modal.className = 'seats-modal';
    modal.innerHTML = `
      <div class="seats-panel" style="width:520px">
        <div class="seats-head"><b>📰 快讯详情</b><button class="seats-close">✕</button></div>
        <div class="seats-body">
          <div id="news-modal-title" style="font-size:13.5px;line-height:1.8"></div>
          <div id="news-modal-time" style="font-size:11px;color:var(--text-3);margin-top:6px"></div>
          <div style="display:flex;gap:8px;margin-top:14px">
            <button class="btn sm primary" id="news-modal-open">在浏览器打开</button>
            <button class="btn sm ghost" id="news-modal-copy">复制链接</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', ev => {
      if (ev.target === modal || ev.target.closest('.seats-close')) modal.style.display = 'none';
    });
    modal.querySelector('#news-modal-open').addEventListener('click', () => {
      const url = modal.dataset.url;
      if (url) window.open(url, '_blank');
      modal.style.display = 'none';
    });
    modal.querySelector('#news-modal-copy').addEventListener('click', () => {
      navigator.clipboard?.writeText(modal.dataset.url || '').then(() => toast('链接已复制'));
      modal.style.display = 'none';
    });
  }
  modal.dataset.url = it.dataset.url;
  const timeEl = it.querySelector('.n-time');
  const timeText = timeEl ? timeEl.textContent : '';
  modal.querySelector('#news-modal-title').textContent = it.textContent.replace(timeText, '').trim();
  modal.querySelector('#news-modal-time').textContent = timeText;
  modal.style.display = 'grid';
});

/* ---------------- 状态栏与市场状态 ---------------- */
function renderMarketState() {
  const ts = tradingState();
  const el = $('#market-state');
  el.classList.toggle('open', ts.state === 'open');
  $('#state-text').textContent = ts.label + (state.emotion ? ` · ${state.emotion.date}` : '');
}

function renderStatus() {
  const set = (dot, txt, val, cls) => {
    const d = $(dot); if (d) d.className = 'dot ' + (cls || 'ok');
    const t = $(txt); if (t) t.textContent = val;
  };
  const ok = state.emotion != null;
  set('#dot-em', '#st-em', ok ? (state.degraded ? '部分降级' : '正常') : '连接中', ok ? (state.degraded ? 'warn' : 'ok') : 'warn');
  set('#dot-idx', '#st-idx', state.indices && state.indices.length ? '正常' : '--', state.indices && state.indices.length ? 'ok' : 'warn');
  set('#dot-news', '#st-news', state.news && state.news.length ? '正常' : '--', state.news && state.news.length ? 'ok' : 'warn');
  if (state.lastUpdate) {
    const d = new Date(state.lastUpdate);
    $('#st-updated').textContent = '最后更新 ' + d.toLocaleTimeString('zh-CN', { hour12: false });
  }
}

/* ---------------- 数据轮询 ---------------- */
function netBanner(show, label) {
  const el = $('#net-banner');
  if (!el) return;
  if (show) {
    el.textContent = '⚠ ' + (label || '数据连接中断') + '，正在自动重试…';
    el.classList.add('show');
  } else {
    el.classList.remove('show');
  }
}

async function pollEmotion() {
  try {
    const data = await api.emotion();
    state.emotion = data;
    state.degraded = !!(data.engine && data.engine.degraded);
    state.lastUpdate = Date.now();
    netFailures = 0;
    netBanner(false);
    emit('emotion', data);
    renderMarketState();
    renderStatus();
    diffMoves(data);
    trackIntraday(data.engine);
    // 独立窗口：标题实时反映市场体温（嵌入态由壳层设置标题）
    if (!EMBEDDED) {
      document.title = data.engine && data.engine.temp != null
        ? `深脉 ${data.engine.temp}° ${data.engine.phase} · 金融工作台`
        : '深脉 DeepPulse · AI 金融工作台';
    }
    // 情绪阶段变化提醒（周期切换是重要事件）
    const phase = data.engine && data.engine.phase;
    if (lastPhase && phase && phase !== lastPhase) {
      publishAttention({
        kind: 'phase', priority: 'medium', delivery: 'digest', page: 'emotion',
        fingerprint: `phase:${lastPhase}:${phase}:${data.date || ''}`,
        title: `情绪阶段从${lastPhase}切换到${phase}`,
        detail: `当前温度 ${data.engine.temp}°，已收入本轮市场摘要。`,
        reason: '情绪周期引擎检测到阶段标签发生变化',
      });
    }
    if (phase) lastPhase = phase;
    $('#identity-sub').textContent = data.engine && data.engine.phase
      ? `心跳 ${data.engine.temp ?? '--'}° · ${data.engine.phase}` : '神经已连接';
    pushDataToPage(currentPage);
    pulseRefresh();
  } catch (e) {
    state.degraded = true;
    netFailures++;
    if (netFailures >= 2) netBanner(true, '情绪数据');
    renderStatus();
    $('#identity-sub').textContent = '神经连接中断，重试中…';
  }
}

async function pollIndices() {
  try {
    state.indices = await api.indices();
    netFailures = 0;
    netBanner(false);
    renderTape();
    renderStatus();
    if (currentPage === 'overview' && state.emotion) {
      pushDataToPage('overview');
    }
  } catch { /* 静默重试 */ }
}

/** 刷新感知：状态栏时间微闪 */
function pulseRefresh() {
  const el = $('#st-updated');
  if (!el) return;
  el.classList.remove('pulse');
  void el.offsetWidth;
  el.classList.add('pulse');
}

/** 价格提醒轮询（全局，自选页未打开也生效） */
async function pollAlerts() {
  try {
    const monitor = await api.monitorStatus();
    state.monitor = monitor;
    if (monitor && monitor.config && monitor.config.enabled) {
      await syncProfile();
      return;
    }
  } catch { /* 后台监控不可用时继续使用当前页面轮询兜底 */ }
  const pending = loadAlerts().filter(a => !a.triggered);
  if (!pending.length) return;
  for (const al of pending) {
    try {
      const q = await api.quote(al.code);
      if ((al.dir === 'up' && q.price >= al.price)
          || (al.dir === 'down' && q.price <= al.price)) {
        const result = await markTriggered(al.id);
        if (result?.triggered) await syncProfile();
      }
    } catch { /* 单只失败不影响其他 */ }
  }
}

let lastRoutineRunAt = null;
async function pollRoutine() {
  try {
    const routine = await api.routineStatus();
    const runAt = routine.runtime && routine.runtime.last_run_at;
    state.routine = routine;
    emit('market-routine', routine);
    if (runAt && runAt !== lastRoutineRunAt) await syncProfile();
    lastRoutineRunAt = runAt || lastRoutineRunAt;
  } catch { /* 主行情与页面交互不受主动日程状态影响 */ }
}

let lastEventPublished = 0;
async function pollEventImpact() {
  try {
    const snapshot = await api.eventImpact();
    state.eventImpact = snapshot;
    emit('event-impact', snapshot);
    const published = Number(snapshot.runtime && snapshot.runtime.published_count || 0);
    if (published > lastEventPublished) await syncProfile();
    lastEventPublished = Math.max(lastEventPublished, published);
  } catch { /* 可选事件服务失败不影响行情主链路 */ }
}

async function pollHypotheses() {
  try {
    state.hypotheses = await api.researchHypotheses();
    emit('research-hypotheses', state.hypotheses);
  } catch { /* 本地研究记录失败不影响行情主链路 */ }
}

async function pollResearchCockpit() {
  try {
    await refreshServiceDesk();
  } catch { /* 驾驶舱聚合失败不影响底层研究记录 */ }
}

async function pollResearchMemory() {
  try {
    state.researchMemory = await api.researchMemory();
    emit('research-memory', state.researchMemory);
  } catch { /* 研究记忆失败不影响原始研究记录 */ }
}

async function pollResearchWorkflows() {
  try {
    state.researchWorkflows = await api.researchWorkflows();
    emit('research-workflows', state.researchWorkflows);
  } catch { /* 研究流程失败不影响行情与原始研究记录 */ }
}

async function pollResearchSuggestions() {
  try {
    state.researchSuggestions = await api.researchSuggestions();
    emit('research-suggestions', state.researchSuggestions);
  } catch { /* 主动建议失败不影响手动研究流程 */ }
}

/** 异动差分：新涨停 / 炸板（仅交易时段播报，防止盘后修订误报） */
function diffMoves(data) {
  const ztPool = (data.pools && data.pools.ZT && data.pools.ZT.pool) || [];
  const zbPool = (data.pools && data.pools.ZB && data.pools.ZB.pool) || [];
  const zt = new Map(ztPool.map(it => [it.code, it.lbc || 1]));
  const zb = new Map(zbPool.map(it => [it.code, it.name || it.code]));
  const trading = tradingState().state === 'open';
  if (prevZT && trading) {
    for (const [code, lbc] of zt) {
      if (!prevZT.has(code)) {
        const it = ztPool.find(x => x.code === code);
        addMove('zt', `🔥 新涨停：${it ? it.name : code}${lbc >= 2 ? '（' + lbc + '连板）' : ''}`);
      }
    }
    for (const [code] of prevZT) {
      if (!zt.has(code) && zb.has(code)) {
        addMove('zb', `💥 炸板：${zb.get(code)}`);
      }
    }
  }
  prevZT = zt;
}

function addMove(type, text) {
  moves.unshift({ t: new Date().toLocaleTimeString('zh-CN', { hour12: false }), type, text });
  if (moves.length > 30) moves.pop();
  emit('moves', moves.slice());
  publishAttention({
    kind: 'move', priority: 'medium', delivery: 'digest', page: 'ladder',
    fingerprint: `move:${type}:${text}:${new Date().toLocaleDateString('sv')}`,
    title: type === 'zt' ? '出现新的涨停异动' : '出现炸板异动',
    detail: text, reason: '盘中涨停池差分监测发现新的市场结构变化',
  });
}

/** 盘中温度轨迹：交易时段每 5 分钟记录一点（localStorage 持久，按日重置） */
let intradayLast = '';
function trackIntraday(engine) {
  if (tradingState().state !== 'open' || !engine || engine.temp == null) return;
  try {
    const d = new Date();
    const hm = d.toLocaleTimeString('zh-CN', { hour12: false }).slice(0, 5);
    const date = d.toLocaleDateString('sv');
    const key = 'dp_intraday_v1';
    let store = JSON.parse(localStorage.getItem(key) || '{"date":"","points":[]}');
    if (store.date !== date) { store = { date, points: [] }; intradayLast = ''; }
    if (hm === intradayLast) return;
    intradayLast = hm;
    store.points.push({ t: hm, temp: engine.temp });
    if (store.points.length > 120) store.points.shift();
    localStorage.setItem(key, JSON.stringify(store));
    emit('intraday', store.points.slice());
  } catch { /* 忽略 */ }
}

async function pollNews() {
  try {
    state.news = await api.news();
    renderNewsline();
    renderStatus();
  } catch { /* 静默 */ }
}

function schedule() {
  if (emotionTimer) clearInterval(emotionTimer);
  if (indicesTimer) clearInterval(indicesTimer);
  if (newsTimer) clearInterval(newsTimer);
  if (alertTimer) clearInterval(alertTimer);
  if (routineTimer) clearInterval(routineTimer);
  if (eventTimer) clearInterval(eventTimer);
  const open = tradingState().state === 'open';
  emotionTimer = setInterval(pollEmotion, open ? 30000 : 120000);
  indicesTimer = setInterval(pollIndices, open ? 8000 : 60000);
  newsTimer = setInterval(pollNews, open ? 60000 : 300000);
  alertTimer = setInterval(pollAlerts, 10000);
  routineTimer = setInterval(pollRoutine, 30000);
  eventTimer = setInterval(() => { pollEventImpact(); pollHypotheses(); pollResearchCockpit(); pollResearchMemory(); pollResearchWorkflows(); pollResearchSuggestions(); }, 300000);
  if (open) pollAlerts();
  pollRoutine();
  pollEventImpact();
  pollHypotheses();
  pollResearchCockpit();
  pollResearchMemory();
  pollResearchWorkflows();
  pollResearchSuggestions();
}

/* ---------------- 时钟 ---------------- */
function tickClock() {
  const d = new Date();
  $('#clock').textContent = d.toLocaleTimeString('zh-CN', { hour12: false });
}

/* ---------------- 启动 ---------------- */
async function boot() {
  // 构建页面容器
  const pages = $('#pages');
  pages.innerHTML = Object.keys(PAGES).map(p => `<section class="page" id="page-${p}"></section>`).join('');
  initAttentionCenter({ navigate: navigateAttentionTarget });
  initAiProviderUi();

  document.addEventListener('attention-target-open', async event => {
    const detail = event.detail || {};
    const target = detail.target || {};
    const attentionId = String(detail.id || '').slice(0, 160);
    if (!attentionId || target.entityType === 'attention') {
      document.dispatchEvent(new CustomEvent('attention-open', { detail: { id: attentionId } }));
      return;
    }
    const found = await navigateAttentionTarget(target, { id: attentionId, target });
    if (!found) {
      // 摘要处理器已打开提醒中心并给出“已归档”的准确说明，不再触发第二次泛化查找。
      if (target.entityType === 'attention_digest') return;
      document.dispatchEvent(new CustomEvent('attention-open', { detail: { id: attentionId } }));
      toast('没有找到对应对象，已为你打开提醒中心；该事项不会被误记为已打开', 'err', 6000);
      return;
    }
    // 摘要只是投递容器：打开或展开摘要不能把任何成员误记为已查看。
    if (target.entityType === 'attention_digest') return;
    try {
      const result = await api.mutateAttentionTriage(attentionId, 'open', null, 'desktop-deeplink', target.fingerprint);
      applyAttentionTriageSnapshot(result.triage);
      const next = (result.triage?.groups || []).find(row => String(row.id) === attentionId);
      bus.dispatchEvent(new CustomEvent('attention-disposition', {
        detail: { groupId: attentionId, disposition: next?.disposition, target: next?.target || target },
      }));
      syncProfile().catch(() => toast('已记录查看状态；本机档案稍后会自动重试同步', 'err', 5000));
      pollResearchCockpit();
    } catch (error) {
      toast(error.message || '已定位目标，但处置回执暂未同步', 'err', 5000);
    }
  });

  bus.addEventListener('profile-sync', e => {
    const result = e.detail || {};
    if (!result.ok) toast('本端已记录，但本机档案同步失败；请检查服务后重试', 'err', 6000);
  });

  document.addEventListener('click', e => {
    const route = e.target.closest('.nav-route');
    if (!route) return;
    e.preventDefault();
    goto(route.dataset.page || route.getAttribute('href'));
  });

  $('#section-tabs').addEventListener('click', e => {
    const action = e.target.closest('[data-settings-action]')?.dataset.settingsAction;
    if (action === 'notifications') $('#btn-attention')?.click();
    if (action === 'services') {
      goto('overview');
      setTimeout(() => $('#ov-service-manage')?.click(), 80);
    }
  });

  window.addEventListener('hashchange', () => {
    goto(location.hash);
  });

  // ---- 鲸小财：全局调度事件（对话里一句话跳页/刷数据） ----
  document.addEventListener('nav', e => {
    if (e.detail && e.detail.page) goto(e.detail.page);
  });
  document.addEventListener('refresh-all', () => {
    pollEmotion(); pollIndices(); pollNews();
  });
  document.addEventListener('whale-view-open', e => {
    const view = e.detail?.view;
    if (view === 'attention' || view === 'notifications') {
      const returnFocus = e.detail?.returnFocus;
      closeDrawerAfterNavigation();
      document.dispatchEvent(new CustomEvent('attention-center-open', {
        detail: { returnFocus, returnToWhale: Boolean(returnFocus) },
      }));
      return;
    }
    if (view === 'research_new' || view === 'research_review' || view === 'research_advanced') {
      goto('strategy', true);
      const researchView = view === 'research_review' ? 'review' : view === 'research_advanced' ? 'advanced' : 'tasks';
      document.dispatchEvent(new CustomEvent('research-view-open', { detail: { view: researchView } }));
      if (view === 'research_new') $('#st-new-research')?.click();
      return;
    }
    if (view === 'services') {
      const returnFocus = e.detail?.returnFocus;
      closeDrawerAfterNavigation();
      goto('overview', true);
      setTimeout(() => document.dispatchEvent(new CustomEvent('service-center-open', {
        detail: { returnFocus },
      })), 80);
      return;
    }
    if (view === 'ai_provider') {
      document.dispatchEvent(new CustomEvent('ai-provider-open'));
      return;
    }
    if (view === 'display') {
      goto('epaper', true);
      return;
    }
    if (view === 'data_health' || view === 'diagnostics') {
      goto('datasrc', true);
      $('#ds-diagnostics')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });

  // ---- 鲸小财：全局命令台 ----
  const drawer = $('#mxc-drawer');
  const fab = $('#mxc-fab');
  const nudgeEl = $('#mxc-nudge');
  const taskEl = $('#mxc-task');
  const chatEl = $('#mxc-body');
  const chanEl = document.createElement('section');
  chanEl.className = 'chan-explain-view';
  chanEl.hidden = true;
  drawer.appendChild(chanEl);
  let drawerView = 'chat';
  const chanView = createChanExplainView(chanEl, api, {
    onBack: () => showChat(),
  });
  const chanReturn = document.createElement('button');
  chanReturn.type = 'button';
  chanReturn.className = 'btn ghost chan-explain-return';
  chanReturn.textContent = '返回上次结构解释';
  chanReturn.hidden = true;
  drawer.insertBefore(chanReturn, chatEl);
  $('#mxc-body').innerHTML = '';
  let chatView = null;
  let activeNudge = null;
  let activeTask = null;
  let selectedTask = null;
  let drawerOpen = false;
  const requestId = prefix => globalThis.crypto?.randomUUID?.()
    || `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const ensureChatView = () => {
    if (!chatView) chatView = createChatView(chatEl);
    return chatView;
  };
  const showChat = () => {
    drawerView = 'chat';
    chanEl.hidden = true;
    chanReturn.hidden = !chanView.hasSnapshot();
    $('#mxc-context').hidden = false;
    taskEl.hidden = true;
    chatEl.hidden = false;
    ensureChatView();
    ensureGreeting();
  };
  const nudgeKindLabel = nudge => nudge?.taskResult ? '研究结果' : ({
    attention: '重要提醒', hypothesis: '待复盘', workflow: '研究到期',
  })[nudge?.kind] || '待处理';
  const normalizeWhaleTask = (task, isNudge = false) => task ? ({
    ...task,
    itemId: task.itemId || task.taskKey,
    taskKey: task.taskKey || task.itemId,
    fingerprint: task.fingerprint || null,
    stateFingerprint: task.stateFingerprint || null,
    isNudge,
  }) : null;
  const currentWhaleTask = () => {
    if (activeNudge?.taskResult) return { task: activeNudge, role: 'result', label: '研究结果' };
    if (activeTask) return { task: activeTask, role: 'continuity', label: '继续任务' };
    if (activeNudge) return { task: activeNudge, role: 'nudge', label: '处理任务' };
    if (selectedTask) return { task: selectedTask, role: 'selected', label: '查看任务' };
    return { task: null, role: 'chat', label: '鲸小财' };
  };
  const formatNudgeTime = value => {
    if (!value) return '时点见原始任务';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value).slice(0, 16);
    return date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  };
  const renderWhaleNudge = cockpit => {
    const nudge = cockpit?.nudge;
    activeNudge = nudge && nudge.state === 'new' ? normalizeWhaleTask(nudge, true) : null;
    const continuity = cockpit?.continuity;
    if (continuity?.resumeTask && ['ready', 'changed'].includes(continuity.status)) {
      activeTask = normalizeWhaleTask({ ...continuity.resumeTask, changed: continuity.status === 'changed' }, false);
    } else if (['none', 'snoozed', 'source_closed', 'disabled'].includes(continuity?.status)) {
      activeTask = null;
    }
    if (selectedTask && !(cockpit?.items || []).some(item => item.taskKey === selectedTask.taskKey)) {
      selectedTask = null;
    }
    const duplicateOnToday = currentPage === 'overview' && activeNudge
      && (cockpit?.focus || []).some(item => item.taskKey === activeNudge.taskKey);
    nudgeEl.hidden = !activeNudge || duplicateOnToday;
    const primary = currentWhaleTask();
    const label = fab.querySelector('.mxc-fab-label');
    if (label) label.textContent = primary.label;
    fab.setAttribute('aria-label', primary.task ? `${primary.label}：${primary.task.title || '待处理事项'}` : '打开鲸小财');
    if (!activeNudge) return;
    $('#mxc-nudge-kind').textContent = nudgeKindLabel(activeNudge);
    $('#mxc-nudge-title').textContent = activeNudge.title || '有一项需要你处理';
  };
  const targetForTask = nudge => {
    if (nudge?.target) return nudge.target;
    const item = (state.cockpit?.items || []).find(row => row.id === nudge?.itemId);
    if (!item) return null;
    if (item.sourceType === 'attention') return item.nextAction?.target || null;
    if (item.sourceType === 'hypothesis') return {
      page: 'strategy', entityType: 'research_hypothesis', entityId: item.sourceId, view: 'review',
    };
    if (item.sourceType === 'workflow') return {
      page: 'strategy', entityType: 'research_workflow', entityId: item.sourceId, view: 'latest_result',
    };
    return null;
  };
  const attentionSourceIdForTask = task => {
    if (!task || !['attention'].includes(task.sourceType || task.kind)) return null;
    if (task.target?.entityType === 'attention_digest') return null;
    const direct = String(task.sourceId || '').trim();
    if (direct) return direct.slice(0, 160);
    const itemId = String(task.itemId || '');
    return itemId.startsWith('attention:') ? itemId.slice('attention:'.length, 180) : null;
  };
  const recordWhaleAttentionOpen = async (task, target) => {
    const attentionId = attentionSourceIdForTask(task);
    if (!attentionId) return null;
    const result = await api.mutateAttentionTriage(
      attentionId, 'open', null, EMBEDDED ? 'harness-whale' : 'standalone-whale', target.fingerprint);
    applyAttentionTriageSnapshot(result.triage);
    const next = (result.triage?.groups || []).find(row => String(row.id) === attentionId);
    bus.dispatchEvent(new CustomEvent('attention-disposition', {
      detail: { groupId: attentionId, disposition: next?.disposition, target: next?.target || target },
    }));
    const maintenance = await Promise.allSettled([syncProfile(), pollResearchCockpit()]);
    if (maintenance.some(row => row.status === 'rejected')) {
      toast('已记录查看状态；其余界面稍后会自动同步', 'err', 5000);
    }
    return result;
  };
  const closeDrawerAfterNavigation = () => {
    const focusWasInside = drawer.contains(document.activeElement);
    toggleDrawer(false);
    if (!focusWasInside) return;
    const page = $(`#page-${currentPage}`);
    page?.setAttribute('tabindex', '-1');
    page?.focus({ preventScroll: true });
  };
  const showTask = async nudge => {
    if (!nudge) return;
    drawerView = 'task';
    chanEl.hidden = true;
    chanReturn.hidden = true;
    $('#mxc-context').hidden = false;
    selectedTask = nudge;
    chatEl.hidden = true;
    taskEl.hidden = false;
    const taskResult = nudge.taskResult || null;
    const resultSummary = taskResult?.summary || {};
    const readiness = taskResult?.readiness || {};
    $('#mxc-task-kind').textContent = taskResult ? '研究结果' : nudgeKindLabel(nudge);
    $('#mxc-task-state').textContent = taskResult
      ? (Number(resultSummary.degradedSources || 0) || Number(resultSummary.gapCount || 0) ? '来源读取部分完成' : '来源读取完成')
      : nudge.changed ? '任务有新变化' : '来自你的明确关注';
    $('#mxc-task-title').textContent = nudge.title || '有一项需要处理';
    $('#mxc-task-reason').textContent = taskResult
      ? (readiness.headline || '这次研究的来源读取已经结束。')
      : (nudge.reason || '这项任务已达到你预先设置的处理条件。');
    const resultEl = $('#mxc-task-result');
    resultEl.hidden = !taskResult;
    resultEl.innerHTML = taskResult ? `<p>${esc(readiness.summary || '结果已经保存，等待你核对。')}</p>
      <div class="mxc-result-metrics"><span><b>${Number(resultSummary.usableSources || 0)}/${Number(resultSummary.selectedSources || 0)}</b>来源可用</span><span><b>${Number(resultSummary.evidenceItems || 0)}</b>条候选证据</span><span><b>${Number(resultSummary.gapCount || 0)}</b>项缺口</span></div>
      ${(taskResult.keyFacts || []).length ? `<ul>${taskResult.keyFacts.slice(0, 2).map(row => `<li><b>${esc(row.title || '事实线索')}</b><span>${esc(row.detail || '')}</span></li>`).join('')}</ul>` : ''}
      ${(taskResult.limitations || []).length ? `<div class="mxc-result-gap"><b>先注意</b><span>${esc(taskResult.limitations[0])}</span></div>` : ''}` : '';
    const evidence = nudge.evidence || {};
    $('#mxc-task-meta').textContent = taskResult
      ? `本次运行 ${formatNudgeTime(taskResult.dataAsOf)} · ${readiness.label || '待核对'} · 打开不代表研究问题成立`
      : `状态核对于 ${formatNudgeTime(nudge.dataAsOf)} · 来源：${nudge.sourceLabel || '本机研究记录'} · ${evidence.status || '等待核对'}${evidence.available ? ` · ${evidence.available} 条候选依据` : ''}`;
    $('#mxc-task-primary').textContent = taskResult ? '查看完整结果' : nudge.changed ? '先查看新状态' : (nudge.nextAction?.label || '查看详情');
    $('#mxc-task-continue').textContent = taskResult ? '继续追问' : activeTask?.taskKey === nudge.taskKey ? '继续处理' : '继续这项任务';
    $('#mxc-task-chat').hidden = Boolean(taskResult);
    $('#mxc-task-boundary').textContent = taskResult
      ? '来源读取完成不等于研究问题成立。继续追问只绑定这次已保存结果，真正发送问题时才会调用已授权的 DeepSeek；不会执行交易。'
      : '查看和稍后都不会完成原任务。只有你点“继续这项任务”才会跨页面接力；仍不会调用外部 AI 或执行交易。';
    $('#mxc-task-stop').hidden = activeTask?.taskKey !== nudge.taskKey;
    taskEl.querySelectorAll('button').forEach(button => { button.disabled = false; });
    $('#mxc-task-resume-preset').disabled = false;
    drawer.classList.add('open');
    drawer.setAttribute('aria-hidden', 'false');
    fab.setAttribute('aria-expanded', 'true');
    drawerOpen = true;
    if (!nudge.isNudge || !nudge.fingerprint) return;
    try {
      const result = await api.mutateResearchCockpit('open_nudge', nudge.itemId, {
        fingerprint: nudge.fingerprint,
        clientRequestId: requestId('open'),
        surface: EMBEDDED ? 'harness' : 'standalone',
      });
      state.cockpit = result.cockpit;
      emit('research-cockpit', result.cockpit);
    } catch (error) {
      toast(error.message || '这项任务已变化，请刷新后再看', 'err', 5000);
    }
  };
  const toggleDrawer = (open, preferTask = false) => {
    drawerOpen = open;
    drawer.classList.toggle('open', open);
    drawer.setAttribute('aria-hidden', String(!open));
    fab.setAttribute('aria-expanded', String(open));
    if (!open) return;
    reconcileChatActions();
    const primary = currentWhaleTask();
    if (preferTask && primary.task) showTask(primary.task);
    else showChat();
  };
  const showChan = () => {
    drawerView = 'chan';
    chanReturn.hidden = true;
    taskEl.hidden = true;
    chatEl.hidden = true;
    // The ordinary context label follows current quotes. It must not label a frozen reply.
    $('#mxc-context').hidden = true;
    chanEl.hidden = false;
    drawer.classList.add('open');
    drawer.setAttribute('aria-hidden', 'false');
    fab.setAttribute('aria-expanded', 'true');
    drawerOpen = true;
  };
  chanReturn.addEventListener('click', showChan);
  fab.addEventListener('click', () => {
    if (!drawerOpen && drawerView === 'chan' && chanView.hasSnapshot()) showChan();
    else toggleDrawer(!drawerOpen, true);
  });
  $('#mxc-nudge-open').addEventListener('click', () => showTask(activeNudge));
  $('#mxc-close').addEventListener('click', () => toggleDrawer(false));
  chanEl.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    toggleDrawer(false);
    fab.focus({ preventScroll: true });
  });
  document.addEventListener('whale-focus-return', e => {
    toggleDrawer(true);
    const target = e.detail?.target;
    setTimeout(() => (target?.isConnected ? target : fab).focus({ preventScroll: true }), 0);
  });
  $('#mxc-task-chat').addEventListener('click', () => {
    if (selectedTask?.taskResult) setResearchChatContext(selectedTask.taskResult);
    showChat();
  });
  $('#mxc-task-snooze').addEventListener('click', async () => {
    if (!selectedTask) return;
    const button = $('#mxc-task-snooze');
    button.disabled = true;
    try {
      const preset = $('#mxc-task-resume-preset').value;
      const surface = EMBEDDED ? 'harness' : 'standalone';
      const result = selectedTask.isNudge
        ? await api.mutateResearchCockpit('snooze_nudge', selectedTask.itemId, {
            fingerprint: selectedTask.fingerprint, clientRequestId: requestId('snooze'),
            resumePreset: preset, surface,
          })
        : await api.mutateResearchCockpit('set_task_preference', selectedTask.taskKey, {
            stateFingerprint: selectedTask.stateFingerprint, clientRequestId: requestId('snooze'),
            patch: { snoozePreset: preset }, surface,
          });
      state.cockpit = result.cockpit;
      emit('research-cockpit', result.cockpit);
      $('#mxc-task-meta').textContent = `已稍后至 ${formatNudgeTime(result.receipt?.snoozedUntil)}；原研究任务没有被完成或修改。`;
      taskEl.querySelectorAll('button').forEach(control => { control.disabled = true; });
      $('#mxc-task-resume-preset').disabled = true;
      toast(preset === 'one_hour' ? '已安排 1 小时后再看；原任务仍保留' : '已安排明天 9:00 再看；原任务仍保留', 'ok');
    } catch (error) {
      button.disabled = false;
      toast(error.message || '稍后处理失败，请重试', 'err');
    }
  });
  $('#mxc-task-primary').addEventListener('click', async () => {
    if (!selectedTask) return;
    const button = $('#mxc-task-primary');
    const originalLabel = button.textContent;
    const target = targetForTask(selectedTask);
    if (!target) {
      toast('目标已变化，请刷新后重试', 'err');
      return;
    }
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.textContent = '正在定位…';
    try {
      const found = await navigateAttentionTarget(target, { id: selectedTask.itemId, target });
      if (!found) throw new Error('没有找到对应对象，原任务不会被误记为已查看');
      const receipt = await recordWhaleAttentionOpen(selectedTask, target);
      $('#mxc-action-status').textContent = receipt ? '已查看这项提醒，仍待你处理。' : '已打开对应内容。';
      closeDrawerAfterNavigation();
      toast(receipt ? '已查看，事项仍保留为待处理' : '已打开对应内容', 'ok');
    } catch (error) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      button.textContent = originalLabel;
      $('#mxc-action-status').textContent = `未能打开：${error.message || '目标暂不可用'}。原任务仍保持待处理。`;
      toast(error.message || '定位失败，原任务不会被误记为已查看', 'err', 5000);
    }
  });
  $('#mxc-task-continue').addEventListener('click', async () => {
    if (!selectedTask) return;
    if (selectedTask.taskResult) {
      setResearchChatContext(selectedTask.taskResult);
      showChat();
      toast('已带上这次研究结果；选择问题不会自动发送', 'ok');
      return;
    }
    const target = targetForTask(selectedTask);
    if (!target) return toast('目标已变化，请刷新后重试', 'err');
    const found = await navigateAttentionTarget(target, { id: selectedTask.itemId, target });
    if (!found) return toast('没有找到对应对象，未开启任务接力', 'err', 5000);
    try {
      const result = await api.mutateResearchCockpit('activate_task', selectedTask.taskKey, {
        stateFingerprint: selectedTask.stateFingerprint,
        clientRequestId: requestId('activate'),
        surface: EMBEDDED ? 'harness' : 'standalone',
      });
      state.cockpit = result.cockpit;
      activeTask = normalizeWhaleTask(result.cockpit?.continuity?.resumeTask || selectedTask, false);
      emit('research-cockpit', result.cockpit);
      toggleDrawer(false);
      toast('已记住这项任务，下次打开会继续接力', 'ok');
    } catch (error) {
      toast(error.message || '任务已变化，请重新打开后继续', 'err', 5000);
    }
  });
  $('#mxc-task-stop').addEventListener('click', async () => {
    if (!selectedTask || activeTask?.taskKey !== selectedTask.taskKey) return;
    try {
      const result = await api.mutateResearchCockpit('clear_active_task', selectedTask.taskKey, {
        clientRequestId: requestId('clear'), surface: EMBEDDED ? 'harness' : 'standalone',
      });
      state.cockpit = result.cockpit;
      activeTask = null;
      emit('research-cockpit', result.cockpit);
      $('#mxc-task-stop').hidden = true;
      toast('已结束接力，原研究任务仍保留', 'ok');
    } catch (error) {
      toast(error.message || '结束接力失败，请重试', 'err');
    }
  });
  bus.addEventListener('research-cockpit', event => renderWhaleNudge(event.detail));
  document.addEventListener('deeppulse-context', () => renderWhaleNudge(state.cockpit));
  renderWhaleNudge(state.cockpit);
  document.addEventListener('open-assistant', () => toggleDrawer(true, false));
  document.addEventListener('whale-chan-open', event => {
    if (!event.detail?.snapshot) return;
    showChan();
    chanView.open(event.detail.snapshot);
  });
  document.addEventListener('whale-task-open', event => {
    const task = normalizeWhaleTask(event.detail?.task, event.detail?.task?.isNudge === true);
    if (task) showTask(task);
  });
  document.addEventListener('whale-command', event => {
    const text = String(event.detail?.text || '').trim().slice(0, 180);
    setResearchChatContext(null);
    toggleDrawer(true, false);
    if (text) ensureChatView().send(text);
  });
  document.addEventListener('open-quote', e => {
    const code = e.detail?.code || '';
    const name = e.detail?.name || code;
    const context = $('#mxc-context');
    if (context && code) context.textContent = `正在查看：${name} ${code} · 个股详情`;
  });
  // 大脑状态（DeepSeek 云端 / 本地智脑兜底）
  api.brain().then(b => {
    const el = $('#mxc-brain');
    if (el) el.textContent = b && b.mode === 'llm'
      ? `${b.model} 本体 · 调度全局` : '本地智脑在线 · 调度全局';
  }).catch(() => {
    const el = $('#mxc-brain');
    if (el) el.textContent = '本地智脑在线 · 调度全局';
  });

  // ---- 全局断线横幅 ----
  const banner = document.createElement('div');
  banner.id = 'net-banner';
  document.body.appendChild(banner);

  // ---- 快捷键体系 + 帮助面板 ----
  const PAGE_KEYS = ['overview', 'emotion', 'watch', 'strategy'];
  const PAGE_NAMES = { overview: '今日', emotion: '市场', watch: '关注', strategy: '研究' };
  const helpEl = document.createElement('div');
  helpEl.id = 'help-overlay';
  helpEl.innerHTML = `
    <div class="help-panel">
      <div class="help-head"><b>键盘快捷键</b><button class="help-close">✕</button></div>
      <div class="help-grid">
        ${PAGE_KEYS.map((k, i) => `<div class="help-row"><kbd>${i + 1}</kbd><span>切换到${PAGE_NAMES[k]}</span></div>`).join('')}
        <div class="help-row"><kbd>?</kbd><span>打开/关闭本面板</span></div>
        <div class="help-row"><kbd>Esc</kbd><span>关闭面板/鲸小财命令台</span></div>
        <div class="help-row"><kbd>Ctrl J</kbd><span>打开鲸小财</span></div>
        <div class="help-row"><kbd>Ctrl K</kbd><span>搜索股票或主题</span></div>
        <div class="help-row"><kbd>/</kbd><span>聚焦个股搜索</span></div>
      </div>
      <div class="help-tip">💡 在会话里提到深脉链接，点击可直接打开工作台对应页面</div>
    </div>`;
  document.body.appendChild(helpEl);
  helpEl.addEventListener('click', e => { if (e.target === helpEl || e.target.closest('.help-close')) helpEl.classList.remove('show'); });
  window.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || (e.target.isContentEditable);
    if (typing) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
      e.preventDefault(); toggleDrawer(true); return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault(); goto('market'); setTimeout(() => $('#mk-search')?.focus(), 80); return;
    }
    if (e.key === 'Escape') {
      if (helpEl.classList.contains('show')) helpEl.classList.remove('show');
      else if (drawerOpen) toggleDrawer(false);
      return;
    }
    if (e.key === '?') { helpEl.classList.toggle('show'); return; }
    if (e.key === '/') {
      e.preventDefault();
      const inp = $('#mk-search');
      if (inp) { goto('market'); setTimeout(() => inp.focus(), 80); }
      return;
    }
    if (e.key >= '1' && e.key <= '4' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      goto(PAGE_KEYS[Number(e.key) - 1]);
    }
  });

  const openSettings = () => goto('datasrc');
  $('#btn-settings')?.addEventListener('click', openSettings);
  $('#btn-sidebar-settings')?.addEventListener('click', openSettings);
  $('#btn-search')?.addEventListener('click', () => {
    goto('market');
    setTimeout(() => $('#mk-search')?.focus(), 80);
  });

  $('#btn-refresh').addEventListener('click', async () => {
    const btn = $('#btn-refresh');
    btn.classList.add('spin');
    try {
      await Promise.all([pollEmotion(), pollIndices(), pollNews()]);
      toast('数据已刷新');
    } catch { toast('刷新失败，请检查网络', 'err'); }
    setTimeout(() => btn.classList.remove('spin'), 500);
  });

  const harnessBtn = $('#btn-harness');
  setBridgeContextProvider(currentHarnessContext);
  if (EMBEDDED && harnessBtn) {
    harnessBtn.style.display = '';
    harnessBtn.addEventListener('click', () => {
      harnessBtn.classList.add('pending');
      if (!askCurrentPage()) {
        harnessBtn.classList.remove('pending');
        toast('当前未连接 DeepSeek Harness', 'err');
      }
    });
  }
  document.addEventListener('ask-harness', () => {
    if (!askCurrentPage()) toast('请在 DeepSeek Harness 中打开深脉后使用', 'err');
  });
  document.addEventListener('ask-proactive-brief', e => {
    const brief = e.detail && e.detail.brief;
    const request = askDeepSeek({
      question: '请解释当前主动简报的优先级，并给出反证条件和下一步应查的数据。',
      context: {
        intent: 'expand-proactive-brief',
        proactiveBrief: brief ? {
          id: brief.id, contentHash: brief.contentHash, period: brief.period, dataDate: brief.dataDate,
          headline: brief.headline, summary: brief.summary,
          status: brief.status, degraded: brief.degraded, stale: brief.stale,
          triggerReason: brief.triggerReason, missing: brief.missing,
          facts: brief.facts, actions: brief.actions, evidence: brief.evidence,
        } : null,
      },
    });
    if (!request) toast('请在 DeepSeek Harness 中打开深脉后使用；独立模式可先打开深脉助手', 'err', 6000);
  });
  document.addEventListener('ask-event-impact', e => {
    const item = e.detail && e.detail.item;
    const request = askDeepSeek({
      question: '请核对这条事件影响路径：先复述事实和数据时点，再解释规则关联，明确哪些只是相关性，并给出反证条件与应查的一手来源。',
      context: { intent: 'verify-event-impact', eventImpactItem: item || null },
    });
    if (!request) toast('请在 DeepSeek Harness 中打开深脉后使用', 'err', 6000);
  });
  document.addEventListener('ask-research-hypothesis', e => {
    const hypothesis = e.detail && e.detail.hypothesis;
    askDeepSeek({
      question: '请基于这条预先登记的研究假设做复盘：严格区分创建时已知事实与候选证据的可知时间；把相对大盘表现只作为对照，不用价格结果倒推事件因果；逐项检查观察清单和反证条件，并给出“支持/混合/不支持/事件失效”四选一建议及仍需核验的一级来源。',
      context: { intent: 'review-research-hypothesis', researchHypothesis: hypothesis || null },
    });
  });
  document.addEventListener('ask-research-cockpit', e => {
    const item = e.detail && e.detail.item;
    const request = askDeepSeek({
      question: '请帮我梳理这条个人研究任务：先解释它为什么出现在当前优先级、哪些依据来自我的明确关注、哪些只是系统规则，再给出一个最小可执行的下一步和需要核验的来源。不要替我改变优先级、改写假设或执行交易。',
      context: { intent: 'review-research-cockpit-item', researchCockpitItem: item || null },
    });
    if (!request) toast('请在 DeepSeek Harness 中打开深脉后使用', 'err', 6000);
  });
  document.addEventListener('ask-research-memory', e => {
    const memory = e.detail && e.detail.memory;
    const request = askDeepSeek({
      question: '请基于这条由我明确确认的研究记忆，总结以后遇到相似研究结构时可以改进的方法：区分当时已知事实、后来证据、反证命中与数据缺口；不要统计交易胜率，不要根据收益倒推因果，也不要自动修改策略。',
      context: { intent: 'review-research-memory', researchMemoryItem: memory || null },
    });
    if (!request) toast('请在 DeepSeek Harness 中打开深脉后使用', 'err', 6000);
  });
  document.addEventListener('ask-research-workflow', e => {
    const workflow = e.detail && e.detail.workflow;
    const request = askDeepSeek({
      question: '请按这条用户已确认的研究流程进行解释：先复述研究问题、已授权来源和最近执行结果，再区分事实、推断、数据缺口与反证条件。可以建议下一步，但不得替我新增来源、扩大权限、改变提醒、改写流程或执行交易。',
      context: { intent: 'review-research-workflow', researchWorkflow: workflow || null },
    });
    if (!request) toast('请在 DeepSeek Harness 中打开深脉后使用', 'err', 6000);
  });
  document.addEventListener('ask-akshare-research', e => {
    const snapshot = e.detail && e.detail.snapshot;
    const request = askDeepSeek({
      question: '请解读这份由我选择数据包后生成的 AKShare 研究增强快照：先检查本次选择、每项数据日期、最终上游和接口健康，再区分可用、陈旧、缺失与接口失败。说明这些背景能支持哪些研究线索、不能支持哪些结论；相同独立来源组不得当作交叉验证，不得据此修改情绪温度、仓位、提醒或生成交易动作；最后列出应优先补查的一手来源。',
      context: { intent: 'explain-akshare-research', akshareResearch: snapshot || null },
    });
    if (!request) toast('请在 DeepSeek Harness 中打开深脉后使用', 'err', 6000);
  });
  document.addEventListener('harness-ask-result', e => {
    harnessBtn?.classList.remove('pending');
    const result = e.detail || {};
    if (result.ok) toast('已把当前页面与来源上下文交给 DeepSeek', 'ok');
    else toast(result.error || '发送失败，请先打开一个 Harness 会话', 'err', 6000);
  });

  tickClock();
  setInterval(tickClock, 1000);
  setInterval(() => { renderMarketState(); schedule(); }, 60000);

  // 双向桥：壳层导航指令 + 返回会话按钮（嵌入模式专属）
  initBridge();
  // 主题：嵌入态由壳层 dp-theme 推送；独立窗口跟随系统偏好（?theme= 参数优先）
  const tp = new URLSearchParams(location.search).get('theme');
  const wantLight = tp ? tp === 'light' : (window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches);
  applyTheme(wantLight);
  // 主题切换后重渲染当前页图表（ECharts 在 setOption 时取色，重渲染即生效）
  document.addEventListener('theme-changed', () => {
    pushDataToPage(currentPage);
  });
  if (EMBEDDED) {
    const sessionBtn = $('#btn-session');
    if (sessionBtn) {
      sessionBtn.style.display = '';
      sessionBtn.addEventListener('click', () => exitToSession());
    }
  }

  try {
    await syncProfile();
  } catch (error) {
    toast('本机档案暂未同步，将继续使用当前端数据', 'err', 5000);
  }

  goto(location.hash || 'today', true);
  await Promise.allSettled([pollEmotion(), pollIndices(), pollNews(), pollEventImpact(), pollHypotheses(), pollResearchCockpit(), pollResearchMemory(), pollResearchWorkflows(), pollResearchSuggestions()]);
  booted = true;
  schedule();

  // 首次启动引导（四步闭环，仅一次）
  setTimeout(initOnboarding, 900);

  // 页面隐藏时暂停轮询，回来立即补一次
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (emotionTimer) clearInterval(emotionTimer);
      if (indicesTimer) clearInterval(indicesTimer);
      if (newsTimer) clearInterval(newsTimer);
      if (eventTimer) clearInterval(eventTimer);
    } else {
      pollEmotion(); pollIndices(); pollNews(); pollEventImpact(); pollHypotheses(); pollResearchCockpit(); pollResearchMemory(); pollResearchWorkflows(); pollResearchSuggestions();
      schedule();
    }
  });
}

boot();
