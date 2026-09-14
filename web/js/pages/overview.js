/* 深脉 DeepPulse — 总览页 */

import { api } from '../api.js?v=2.5.14';
import { state, bus, syncProfile, refreshServiceDesk } from '../store.js?v=2.5.14';
import { loadJournal, loadWatch, loadAlerts } from '../store.js?v=2.5.14';
import { gaugeChart, breadthChart, flowChart, sparkChart, hbarChart } from '../charts.js?v=2.5.14';
import { fmtPct, fmtPrice, fmtBig, pctClass, esc, UP, DOWN, FLAT, PHASE_COLORS, fmtSeal, tradingState, toast } from '../util.js?v=2.5.14';
import { buildProactiveBrief } from '../proactive.js?v=2.5.14';
import { buildServiceCenterStatus } from '../service-center.js?v=2.5.14';

let built = false;
let sparksAt = 0;
let sectorTab = 'up';
let currentBrief = null;
let servicePlanDraft = null;
let routineTrial = null;
let routineEffectiveness = null;
let observationStatus = null;
let observationDraft = null;
let observationPreview = null;
let aiServiceStatus = null;
let aiServicePlan = null;
let serviceInventoryStatus = null;
let serviceInventoryRefreshTimer = null;
let serviceInventoryGeneration = 0;

const INDEX_CODES = [
  { code: '000001', name: '上证指数' },
  { code: '399001', name: '深证成指' },
  { code: '399006', name: '创业板指' },
  { code: '000688', name: '科创50' },
  { code: '899050', name: '北证50' },
];

export function init(container) {
  if (built) return;
  built = true;
  container.innerHTML = `
    <section class="card proactive-card whale-desk" id="ov-proactive" aria-labelledby="ov-proactive-title">
      <div class="proactive-head">
        <div>
          <div class="proactive-kicker"><span class="proactive-pulse" aria-hidden="true"></span><span>鲸小财 · 今日服务台</span><span class="proactive-status" id="ov-proactive-status">正在汇总</span></div>
          <h2 id="ov-proactive-title">今天，鲸小财正在为你做这些</h2>
        </div>
        <span class="whale-desk-asof" id="ov-whale-asof">正在核对本机状态</span>
      </div>
      <div class="proactive-body" id="ov-proactive-body">
        <div class="whale-desk-grid">
          <article class="whale-primary" id="ov-whale-primary" data-state="loading" aria-live="polite">
            <div class="whale-primary-kicker"><span>现在先处理</span><em>正在整理</em></div>
            <h3>正在核对你的明确关注…</h3>
            <p>正在读取你的研究、提醒和服务安排。</p>
          </article>
          <section class="service-status-strip whale-services" id="ov-service-status" aria-labelledby="ov-service-status-title" data-state="loading">
            <div class="service-status-main">
              <span class="service-status-dot" aria-hidden="true"></span>
              <div class="service-status-copy">
                <div><b id="ov-service-status-title">正在替你做</b><span class="routine-state" id="ov-service-status-state">正在读取</span></div>
                <p><span id="ov-service-status-summary">正在汇总已授权服务</span><span aria-hidden="true"> · </span><span id="ov-service-status-next">下一次服务时间待确认</span></p>
              </div>
            </div>
            <div class="service-status-actions">
              <span class="service-status-alert" id="ov-service-status-alert" hidden></span>
              <button class="btn sm" id="ov-service-manage" aria-haspopup="dialog" aria-controls="ov-service-dialog">查看全部主动服务</button>
            </div>
          </section>
        </div>
        <form class="whale-command" id="ov-whale-command">
          <label for="ov-whale-command-input"><b>告诉鲸小财你想完成什么</b><span>查询可直接回答；写入、持续访问和外部调用都会先让你确认</span></label>
          <div><input id="ov-whale-command-input" maxlength="180" autocomplete="off" placeholder="例如：我现在该先看什么？"><button class="btn primary" type="submit">交给鲸小财</button></div>
          <div class="whale-command-chips" aria-label="快捷问题">
            <button type="button" data-whale-prompt="今天先看什么">今天先看什么</button>
            <button type="button" data-whale-prompt="我开了哪些主动服务">我开了哪些服务</button>
            <button type="button" data-whale-prompt="暂停主动日程到明早">日程暂停到明早</button>
          </div>
        </form>
        <details class="whale-market-brief" id="ov-market-brief">
          <summary><span><b>今日市场事实</b><small id="ov-proactive-summary">正在整理市场背景</small></span><span>查看依据</span></summary>
          <div class="whale-market-brief-body">
            <div class="proactive-facts" id="ov-proactive-facts"></div>
            <div class="proactive-evidence" id="ov-proactive-evidence"></div>
            <button class="btn sm ghost" id="ov-open-assistant" type="button">问鲸小财这意味着什么</button>
          </div>
        </details>
        <p class="whale-desk-boundary">深脉只整理你明确留下的关注与授权；查看不等于完成，也不会执行交易。</p>
      </div>
    </section>

    <section class="card research-cockpit-card" id="ov-research-cockpit" aria-labelledby="ov-cockpit-title">
      <details id="ov-cockpit-details">
        <summary><span><b id="ov-cockpit-title">完整研究队列</b><small id="ov-cockpit-summary">正在汇总你的研究任务…</small></span><span class="today-details-action">展开查看</span></summary>
        <div class="research-cockpit-details-body">
          <div class="research-cockpit-head">
            <div><div class="proactive-kicker">你的明确关注与研究记录</div><p>这里保留完整排序依据；首页只突出一项。</p></div>
            <button class="btn sm ghost" id="ov-cockpit-refresh">重新整理</button>
          </div>
          <details class="research-map-details">
            <summary>查看任务构成</summary>
            <div class="research-map" id="ov-cockpit-map"></div>
          </details>
          <div class="research-focus-list" id="ov-cockpit-focus"><div class="empty compact">正在生成研究队列</div></div>
          <p class="research-cockpit-boundary" id="ov-cockpit-boundary">只整理明确记录，不推断未记录目标，不执行交易。</p>
        </div>
      </details>
    </section>

    <dialog class="service-center-dialog" id="ov-service-dialog" aria-labelledby="ov-service-dialog-title">
      <div class="service-center-shell">
        <header class="service-center-head">
          <div>
            <span class="proactive-kicker">主动服务管理中心</span>
            <h2 id="ov-service-dialog-title">决定深脉何时主动、关注什么、如何提醒</h2>
            <p>所有持续访问均逐项授权；打开此页面不会自动开启任何服务。</p>
          </div>
          <button class="btn sm ghost" id="ov-service-close" aria-label="关闭主动服务管理中心">关闭</button>
        </header>
        <div class="service-center-content">
    <section class="card ai-service-card" id="ov-ai-service" aria-labelledby="ov-ai-service-title" data-state="loading">
      <div class="ai-service-head">
        <div>
          <div class="proactive-kicker">AI 主动服务 <span class="tag">独立授权 · 限额 · 可暂停</span></div>
          <h2 id="ov-ai-service-title">让 DeepSeek 在实质变化后先整理一份待核验草稿</h2>
          <p id="ov-ai-service-state">正在读取独立 API、研究流程和今日调用状态…</p>
        </div>
        <button class="btn sm" id="ov-ai-provider-manage">管理独立 API</button>
      </div>
      <div class="ai-service-metrics" id="ov-ai-service-metrics"></div>
      <section class="ai-onboarding" aria-labelledby="ov-ai-onboarding-title">
        <div><b id="ov-ai-onboarding-title">第一次获得 AI 值班草稿</b><span id="ov-ai-onboarding-progress">正在检查步骤</span></div>
        <ol id="ov-ai-onboarding-steps"></ol>
        <button class="btn sm primary" id="ov-ai-onboarding-next">查看下一步</button>
      </section>
      <div class="ai-service-controls">
        <label><span>每日全局调用上限</span><select id="ov-ai-daily-limit"><option value="0">0（停止新调用）</option><option value="1">1 次</option><option value="2">2 次</option><option value="3">3 次（硬上限）</option></select></label>
        <label class="ai-global-pause"><input type="checkbox" id="ov-ai-paused"><span><b>暂停所有新的 AI 调用</b><small>研究值守和原始变化提醒仍继续</small></span></label>
        <button class="btn sm" id="ov-ai-settings-preview">预览调整</button>
      </div>
      <div class="ai-service-plan" id="ov-ai-service-plan" hidden></div>
      <div class="ai-service-jobs" id="ov-ai-service-jobs"></div>
      <p class="ai-service-boundary" id="ov-ai-service-boundary">AI 草稿不会自动保存为研究结论、写入记忆或触发交易。</p>
    </section>

    <section class="card routine-card" id="ov-routine" aria-labelledby="ov-routine-title">
      <div class="routine-main">
        <div class="routine-heading">
          <div><span class="routine-dot" aria-hidden="true"></span><b id="ov-routine-title">主动服务日程</b></div>
          <span class="routine-state" id="ov-routine-state">正在读取</span>
          <span class="routine-next" id="ov-routine-next">下一次服务时间待确认</span>
        </div>
        <div class="routine-options" role="group" aria-label="选择深脉主动服务时段">
          <article class="routine-service-item" data-routine-service="pre_market"><label><input type="checkbox" data-routine-task="pre_market"><span><b>盘前准备</b><small>08:45 后整理观察清单</small></span></label><button type="button" class="btn sm ghost" data-routine-trial="pre_market">用当前数据试一次</button></article>
          <article class="routine-service-item" data-routine-service="intraday"><label><input type="checkbox" data-routine-task="intraday"><span><b>盘中检查</b><small>只做一次结构检查</small></span></label><button type="button" class="btn sm ghost" data-routine-trial="intraday">用当前数据试一次</button></article>
          <article class="routine-service-item" data-routine-service="close_review"><label><input type="checkbox" data-routine-task="close_review"><span><b>收盘复盘</b><small>15:10 后生成复盘待办</small></span></label><button type="button" class="btn sm ghost" data-routine-trial="close_review">用当前数据试一次</button></article>
        </div>
      </div>
      <section class="routine-trial" id="ov-routine-trial" aria-live="polite" aria-busy="false" hidden></section>
      <div class="service-plan-composer">
        <label for="ov-service-intent"><b>用一句话安排深脉</b><span>先生成透明草稿，确认后才生效</span></label>
        <div class="service-plan-input"><input id="ov-service-intent" maxlength="300" placeholder="例如：盘前提醒我准备，盘中只报重要变化，晚上 22:30 到 8:00 别打扰"><button class="btn sm primary" id="ov-service-preview">生成草稿</button></div>
        <div class="service-plan-draft" id="ov-service-draft" hidden></div>
      </div>
      <div class="routine-timeline-wrap">
        <div class="routine-timeline-head"><b>服务时间线</b><div><button class="btn sm ghost" id="ov-routine-skip">跳过下一次</button><button class="btn sm ghost" id="ov-routine-pause">暂停到明早</button></div></div>
        <div class="routine-timeline" id="ov-routine-timeline"><span class="muted">等待读取日程</span></div>
      </div>
      <div class="routine-effect" id="ov-routine-effect">
        <div class="routine-effect-head"><div><b>这些主动服务真的有帮助吗？</b><span id="ov-effect-summary">等待明确反馈</span></div><span class="tag">只看你的明确反馈</span></div>
        <div class="routine-effect-periods" id="ov-effect-periods"><span class="muted">正在读取效果记录</span></div>
        <div class="routine-effect-suggestions" id="ov-effect-suggestions"></div>
        <p id="ov-effect-boundary">未反馈、打开页面和停留时间都不会被当成负面或完成。</p>
      </div>
      <p class="routine-boundary">逐项授权，关闭网页后仍由本机服务执行；关闭本机服务即停止。按北京时间工作日窗口运行，每条提醒都会注明数据日，不会把旧数据冒充实时行情。</p>
    </section>

    <section class="card observation-rules-card" id="ov-observation-rules" aria-labelledby="ov-observation-title">
      <div class="observation-rules-head">
        <div>
          <div class="proactive-kicker">组合观察规则 <span class="tag">本机确定性判断</span></div>
          <h2 id="ov-observation-title">多个事实条件满足时，再提醒我复盘</h2>
          <p>支持情绪温度、阶段、炸板率与一只自选股的价格或涨跌幅；不会自动形成买卖结论。</p>
        </div>
        <button class="btn sm primary" id="ov-observation-create" aria-expanded="false">新建观察规则</button>
      </div>
      <div class="observation-composer" id="ov-observation-composer" hidden>
        <label for="ov-observation-intent"><b>用一句话描述条件</b><span>最多 3 条，统一选择“全部”或“任一”</span></label>
        <div class="service-plan-input"><input id="ov-observation-intent" maxlength="300" placeholder="例如：情绪温度低于 45，并且工业富联股价跌破 60 元时提醒我复盘"><button class="btn sm primary" id="ov-observation-parse">整理草稿</button></div>
        <div class="observation-examples" aria-label="观察规则示例">
          <button class="btn sm ghost" data-observation-example="情绪温度低于 45，并且工业富联股价跌破 60 元时提醒我复盘">低温 + 价格</button>
          <button class="btn sm ghost" data-observation-example="情绪阶段进入退潮期，或者工业富联跌幅超过 4% 时提醒我复盘">退潮 + 跌幅</button>
        </div>
        <div class="observation-draft" id="ov-observation-draft" aria-live="polite"></div>
      </div>
      <div class="observation-list" id="ov-observation-list"><div class="empty compact">正在读取观察规则…</div></div>
      <p class="observation-boundary">确认前不创建、不检查；运行时不调用 DeepSeek，不连接交易账户。单一价格条件仍使用自选页的价格提醒。</p>
    </section>

    <section class="card event-radar-card" id="ov-event-radar" aria-labelledby="ov-event-title">
      <div class="event-radar-head">
        <div>
          <div class="event-radar-kicker">事件影响雷达 <span class="tag" id="ov-event-state">未开启</span></div>
          <h2 id="ov-event-title">让深脉理解“这件事为什么与你有关”</h2>
          <p>宏观日历与市场事件 → 敏感行业 → 你的自选；每一步都展示来源、时间和规则依据。</p>
        </div>
        <button class="btn sm primary" id="ov-event-toggle">授权开启</button>
      </div>
      <div class="event-radar-consent" id="ov-event-consent">
        默认关闭。开启后，本机后台会访问 AKShare 宏观日历与市场快讯；关闭网页后仍可生成提醒，关闭本机服务即停止。不会连接交易账户或自动下单。
      </div>
      <div class="event-radar-controls" id="ov-event-controls" hidden>
        <label><input type="checkbox" data-event-scope="macro"> 宏观日历</label>
        <label><input type="checkbox" data-event-scope="market_news"> 市场快讯</label>
        <label><input type="checkbox" data-event-link="watchlist"> 关联我的自选</label>
        <select id="ov-event-delivery" aria-label="事件提醒方式">
          <option value="digest">重要事件进入摘要</option>
          <option value="center_only">只收入提醒中心</option>
        </select>
        <select id="ov-event-horizon" aria-label="研究假设观察窗口">
          <option value="1">假设窗口：1个工作日</option>
          <option value="3">假设窗口：3个工作日</option>
          <option value="5" selected>假设窗口：5个工作日</option>
          <option value="10">假设窗口：10个工作日</option>
          <option value="20">假设窗口：20个工作日</option>
        </select>
      </div>
      <div class="event-radar-summary" id="ov-event-summary" hidden></div>
      <div class="event-radar-list" id="ov-event-list">
        <div class="event-radar-empty">尚未授权，因此没有访问事件数据源。</div>
      </div>
      <div class="event-radar-boundary">事实层与规则层分开呈现 · 相关性不等于因果 · 质量分不代表预测准确率</div>
    </section>
        </div>
      </div>
    </dialog>

    <details class="today-details" id="ov-market-details">
      <summary><span><b>市场快照与详细依据</b><small>指数、市场宽度、资金、榜单与板块</small></span><span class="today-details-action">展开查看</span></summary>
      <div class="today-details-body">
    <div class="grid idx-grid" id="ov-indices"></div>

    <div class="grid g12" style="margin-top:14px">
      <div class="card span-4">
        <div class="card-head"><div class="card-title">情绪温度计</div><div class="card-sub" id="ov-temp-date">--</div></div>
        <div class="gauge-wrap">
          <div class="gauge-chart" id="ov-gauge"></div>
          <div class="temp-big num" id="ov-temp">--<span class="temp-unit">°</span></div>
          <div id="ov-phase"></div>
          <div class="temp-trend" id="ov-trend">--</div>
        </div>
      </div>

      <div class="card span-3">
        <div class="card-head"><div class="card-title">情绪核心指标</div></div>
        <div class="grid g2" id="ov-stats"></div>
      </div>

      <div class="card span-5">
        <div class="card-head"><div class="card-title">今日研究框架</div><div class="card-sub">引擎自动整理 · 非投资建议</div></div>
        <div class="advice-card">
          <div class="advice-title">风险暴露参考区间</div>
          <div class="advice-line"><span id="ov-position" style="font-size:26px;font-weight:800">--</span>
            <span style="margin-left:12px" id="ov-style"></span></div>
          <div class="advice-desc" id="ov-advice-desc">--</div>
        </div>
        <div style="margin-top:12px;font-size:12px;color:var(--text-2);line-height:1.8" id="ov-narrative">--</div>
      </div>
    </div>

    <div class="grid g12" style="margin-top:14px">
      <div class="card span-7">
        <div class="card-head"><div class="card-title">市场宽度与主力资金</div><div class="card-sub" id="ov-turnover">--</div></div>
        <div class="grid g2" style="align-items:center">
          <div>
            <div style="height:52px" id="ov-breadth"></div>
            <div class="grid g3" style="margin-top:10px;text-align:center">
              <div><div class="up num" style="font-size:18px;font-weight:750" id="ov-up">--</div><div class="stat-label">上涨</div></div>
              <div><div class="num flat" style="font-size:18px;font-weight:750" id="ov-flat">--</div><div class="stat-label">平盘</div></div>
              <div><div class="down num" style="font-size:18px;font-weight:750" id="ov-down">--</div><div class="stat-label">下跌</div></div>
            </div>
          </div>
          <div>
            <div style="font-size:11.5px;color:var(--text-3);margin-bottom:2px">两市主力净流入（近30日 / 亿）</div>
            <div class="chart h220" id="ov-flow"></div>
          </div>
        </div>
      </div>

      <div class="card span-5">
        <div class="card-head"><div class="card-title">风险与信号</div><div class="card-sub" id="ov-flags-n">--</div></div>
        <div id="ov-flags"></div>
        <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--line)">
          <div class="card-sub" style="margin-bottom:6px">今日异动 · 盘中自动播报</div>
          <div id="ov-moves"></div>
        </div>
      </div>
    </div>

    <div class="grid g12" style="margin-top:14px">
      <div class="card span-6">
        <div class="card-head"><div class="card-title">今日涨幅榜</div><div class="card-sub" id="ov-rank-sub">全A · 实时</div></div>
        <div class="table-scroll" style="max-height:400px"><table class="tbl">
          <thead><tr><th>#</th><th>名称</th><th class="r">现价</th><th class="r">涨跌幅</th><th class="r">换手率</th><th class="r">主力净流入</th></tr></thead>
          <tbody id="ov-rank"></tbody>
        </table></div>
      </div>
      <div class="card span-6">
        <div class="card-head"><div class="card-title">板块雷达</div>
          <div class="tabs" id="ov-sector-tabs">
            <button type="button" class="tab active" data-tab="up">涨幅</button>
            <button type="button" class="tab" data-tab="flow">资金流</button>
          </div>
        </div>
        <div class="chart h220" id="ov-sectors"></div>
        <div style="margin-top:8px;font-size:11.5px;color:var(--text-3)">
          <b style="color:var(--text-2)">主线题材</b>（来自涨停池行业聚合）：
          <span id="ov-themes" style="color:var(--amber)">--</span>
        </div>
      </div>
    </div>
      </div>
    </details>
  `;

  container.querySelector('#ov-market-details').addEventListener('toggle', e => {
    e.currentTarget.querySelector('.today-details-action').textContent = e.currentTarget.open ? '收起' : '展开查看';
    if (e.currentTarget.open) requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  });

  // 指数卡点击 → 行情页
  container.querySelector('#ov-indices').addEventListener('click', e => {
    const card = e.target.closest('.idx-card');
    if (card) {
      document.dispatchEvent(new CustomEvent('nav', { detail: { page: 'market' } }));
      document.dispatchEvent(new CustomEvent('open-quote', { detail: { code: card.dataset.code, name: card.dataset.name } }));
    }
  });
  container.querySelector('#ov-rank').addEventListener('click', e => {
    const tr = e.target.closest('tr');
    if (tr && tr.dataset.code) {
      document.dispatchEvent(new CustomEvent('nav', { detail: { page: 'market' } }));
      document.dispatchEvent(new CustomEvent('open-quote', { detail: { code: tr.dataset.code, name: tr.dataset.name } }));
    }
  });
  container.querySelector('#ov-rank').addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const tr = e.target.closest('tr[data-code]');
    if (tr) { e.preventDefault(); tr.click(); }
  });

  // 板块雷达：涨幅 / 资金流 切换
  container.querySelector('#ov-sector-tabs').addEventListener('click', e => {
    const t = e.target.closest('.tab');
    if (!t) return;
    container.querySelectorAll('#ov-sector-tabs .tab').forEach(x => x.classList.remove('active'));
    t.classList.add('active');
    sectorTab = t.dataset.tab || 'up';
    renderSectors(container);
  });

  container.querySelector('#ov-open-assistant').addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('whale-command', {
      detail: { text: '结合今天的市场事实，这对我的明确关注意味着什么？' },
    }));
  });
  const sendWhaleCommand = text => document.dispatchEvent(new CustomEvent('whale-command', { detail: { text } }));
  container.querySelector('#ov-whale-command').addEventListener('submit', event => {
    event.preventDefault();
    const input = container.querySelector('#ov-whale-command-input');
    const text = input.value.trim();
    if (!text) return input.focus();
    input.value = '';
    sendWhaleCommand(text);
  });
  container.querySelector('.whale-command-chips').addEventListener('click', event => {
    const button = event.target.closest('[data-whale-prompt]');
    if (button) sendWhaleCommand(button.dataset.whalePrompt || '');
  });
  container.querySelector('#ov-whale-primary').addEventListener('click', event => {
    const button = event.target.closest('[data-whale-task-open]');
    const task = state.serviceDesk?.primaryTask;
    if (button && task) document.dispatchEvent(new CustomEvent('whale-task-open', { detail: { task } }));
  });
  const rerenderBrief = () => renderProactiveBrief(container, { emotion: state.emotion, indices: state.indices });
  bus.addEventListener('watch', rerenderBrief);
  bus.addEventListener('alerts', rerenderBrief);
  bus.addEventListener('journal', rerenderBrief);
  bus.addEventListener('brief-receipts', rerenderBrief);
  bus.addEventListener('market-routine', e => renderRoutine(container, e.detail));
  bus.addEventListener('attention-learning', () => refreshRoutineEffectiveness(container));
  bus.addEventListener('event-impact', e => renderEventImpact(container, e.detail));
  bus.addEventListener('research-hypotheses', e => {
    state.hypotheses = e.detail;
    renderEventImpact(container, state.eventImpact);
    refreshResearchCockpit(container);
  });
  bus.addEventListener('research-cockpit', e => {
    state.cockpit = e.detail;
    renderResearchCockpit(container, e.detail);
  });
  bus.addEventListener('whale-service-desk', e => {
    state.serviceDesk = e.detail;
    renderWhaleServiceDesk(container, e.detail);
  });
  bus.addEventListener('attention', () => refreshResearchCockpit(container));
  bus.addEventListener('profile-sync', event => {
    if (event.detail?.ok) scheduleServiceInventoryRefresh(container);
  });
  bus.addEventListener('research-workflows', () => scheduleServiceInventoryRefresh(container));
  document.addEventListener('profile-synced', () => scheduleServiceInventoryRefresh(container));

  const serviceDialog = container.querySelector('#ov-service-dialog');
  let serviceReturnFocus = null;
  const openServiceCenter = returnFocus => {
    serviceReturnFocus = returnFocus?.isConnected ? returnFocus : null;
    if (typeof serviceDialog.showModal === 'function') serviceDialog.showModal();
    else serviceDialog.setAttribute('open', '');
    container.querySelector('#ov-service-close')?.focus();
  };
  const closeServiceCenter = () => {
    if (typeof serviceDialog.close === 'function') serviceDialog.close();
    else serviceDialog.removeAttribute('open');
    if (serviceReturnFocus) {
      document.dispatchEvent(new CustomEvent('whale-focus-return', {
        detail: { target: serviceReturnFocus },
      }));
      serviceReturnFocus = null;
    } else {
      container.querySelector('#ov-service-manage')?.focus();
    }
  };
  container.querySelector('#ov-service-manage').addEventListener('click', () => openServiceCenter());
  container.querySelector('#ov-service-close').addEventListener('click', closeServiceCenter);
  document.addEventListener('service-center-open', e => openServiceCenter(e.detail?.returnFocus));
  document.addEventListener('service-recommendation-open', async e => {
    openServiceCenter();
    await refreshRoutineEffectiveness(container);
    const target = [...container.querySelectorAll('[data-effect-apply]')]
      .find(row => row.dataset.effectApply === String(e.detail?.recommendationId || ''));
    const card = target?.closest('.routine-effect-suggestion');
    if (card) {
      card.classList.add('attention-target');
      card.scrollIntoView({ behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
      target.focus({ preventScroll: true });
      setTimeout(() => card.classList.remove('attention-target'), 3200);
    }
    e.detail?.acknowledge?.(Boolean(card));
  });
  document.addEventListener('observation-rule-open', async e => {
    openServiceCenter();
    await refreshObservationRules(container);
    const card = container.querySelector(`[data-observation-rule-id="${CSS.escape(String(e.detail?.ruleId || ''))}"]`);
    if (card) {
      card.classList.add('attention-target');
      card.scrollIntoView({ behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
      card.querySelector('button')?.focus({ preventScroll: true });
      setTimeout(() => card.classList.remove('attention-target'), 3200);
    }
    e.detail?.acknowledge?.(Boolean(card));
  });
  serviceDialog.addEventListener('click', e => {
    if (e.target === serviceDialog) closeServiceCenter();
  });
  container.querySelector('#ov-ai-provider-manage').addEventListener('click', e => {
    document.dispatchEvent(new CustomEvent('ai-provider-open', { detail: { trigger: e.currentTarget } }));
  });
  document.addEventListener('ai-provider-status', () => refreshAiService(container));
  container.querySelector('#ov-ai-onboarding-next').addEventListener('click', () => {
    const next = aiServiceStatus?.onboarding?.next || {};
    if (next.action === 'open_provider') {
      document.dispatchEvent(new CustomEvent('ai-provider-open', {
        detail: { trigger: container.querySelector('#ov-ai-onboarding-next') },
      }));
      return;
    }
    closeServiceCenter();
    document.dispatchEvent(new CustomEvent('nav', {
      detail: { page: next.page || 'strategy', target: { view: next.action || 'open_workflow' } },
    }));
  });
  container.querySelector('#ov-ai-settings-preview').addEventListener('click', async e => {
    const button = e.currentTarget;
    button.disabled = true;
    try {
      const result = await api.previewAiDutySettings({
        dailyLimit: Number(container.querySelector('#ov-ai-daily-limit').value),
        paused: container.querySelector('#ov-ai-paused').checked,
      });
      aiServicePlan = result.preview;
      renderAiServicePlan(container);
      if (!aiServicePlan?.ready) toast('AI 主动服务设置没有变化');
    } catch (error) { toast(error.message || '无法预览 AI 主动服务调整', 'err'); }
    finally { button.disabled = false; }
  });
  container.querySelector('#ov-ai-service-plan').addEventListener('click', async e => {
    if (e.target.closest('[data-ai-service-cancel]')) {
      aiServicePlan = null; renderAiServicePlan(container); return;
    }
    const confirm = e.target.closest('[data-ai-service-confirm]');
    if (!confirm || !aiServicePlan?.ready) return;
    const checks = [...container.querySelectorAll('[data-ai-service-confirmation]:checked')].map(row => row.value);
    if (checks.length !== (aiServicePlan.confirmations || []).length) {
      toast('请先确认 AI 调用预算与暂停边界'); return;
    }
    confirm.disabled = true;
    try {
      const result = await api.confirmAiDutySettings(
        aiServicePlan.planId, aiServicePlan.profileRevision, [...checks, 'confirm:ai-service']);
      aiServiceStatus = result.status; aiServicePlan = null;
      renderAiService(container); renderAiServicePlan(container);
      await syncProfile();
      toast('AI 主动服务全局设置已更新，可随时再次调整', 'ok');
    } catch (error) { confirm.disabled = false; toast(error.message || 'AI 主动服务调整未生效', 'err'); }
  });

  const previewServiceIntent = async (text, { focus = false } = {}) => {
    const cleanText = String(text || '').trim().slice(0, 300);
    if (!cleanText) throw new Error('先用一句话描述你希望深脉怎么服务');
    const preview = await api.previewChatActions([
      { type: 'service_configure', text: cleanText },
    ], 'service-center');
    servicePlanDraft = preview.actionPlans?.[0] || null;
    if (!servicePlanDraft) {
      throw new Error(preview.rejectedActions?.[0]?.reason || '没有识别出可调整的主动服务设置');
    }
    renderServicePlanDraft(container, servicePlanDraft);
    if (focus) {
      const target = container.querySelector('#ov-service-draft');
      target.scrollIntoView({ behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
      target.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
    }
    return servicePlanDraft;
  };

  document.addEventListener('service-plan-handoff', async e => {
    const planId = String(e.detail?.planId || '').trim().slice(0, 120);
    if (!planId) return;
    openServiceCenter();
    try {
      const status = await api.chatActionStatus([planId]);
      servicePlanDraft = status.plans?.[0] || null;
      if (!servicePlanDraft) throw new Error('原服务行动单已归档，请重新提出安排');
      container.querySelector('#ov-service-intent').value = servicePlanDraft.action?.text || '';
      renderServicePlanDraft(container, servicePlanDraft);
      const target = container.querySelector('#ov-service-draft');
      target.scrollIntoView({ behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
      target.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
      e.detail?.acknowledge?.(true);
    } catch (error) {
      toast(error.message || '未能承接这条服务安排', 'err');
      e.detail?.acknowledge?.(false);
    }
  });

  const runRoutineTrial = async (kind, trigger, parentPlanId = null) => {
    if (!kind) return;
    if (trigger) trigger.disabled = true;
    routineTrial = null;
    renderRoutineTrial(container, null, kind);
    try {
      routineTrial = { ...(await api.previewRoutineTrial(kind)), parentPlanId };
      renderRoutineTrial(container, routineTrial);
    } catch (error) {
      renderRoutineTrial(container, null);
      toast(error.message || '试运行失败；现有设置没有改变', 'err');
    } finally {
      if (trigger) trigger.disabled = false;
    }
  };

  container.querySelector('#ov-routine').addEventListener('click', async e => {
    const trialButton = e.target.closest('[data-routine-trial]');
    if (trialButton) {
      const parentPlanId = trialButton.closest('#ov-service-draft') ? servicePlanDraft?.id : null;
      await runRoutineTrial(trialButton.dataset.routineTrial, trialButton, parentPlanId);
      return;
    }
    if (e.target.closest('[data-routine-dismiss]')) {
      const kind = routineTrial?.routineKind;
      routineTrial = null;
      renderRoutineTrial(container, null);
      container.querySelector(`.routine-options [data-routine-trial="${kind}"]`)?.focus();
      return;
    }
    if (e.target.closest('[data-routine-adjust]')) {
      const label = routineTrial?.routineLabel || '主动服务';
      const input = container.querySelector('#ov-service-intent');
      input.value = `${label}持续开启，只进入提醒中心`;
      input.focus();
      return;
    }
    if (e.target.closest('[data-routine-manage-delivery]')) {
      closeServiceCenter();
      document.querySelector('#btn-attention')?.click();
      return;
    }
    const confirm = e.target.closest('[data-routine-confirm]');
    if (!confirm || !routineTrial) return;
    confirm.disabled = true;
    try {
      const clientRequestId = routineTrial.confirmRequestId || globalThis.crypto?.randomUUID?.()
        || `trial-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      routineTrial = { ...routineTrial, confirmRequestId: clientRequestId };
      const confirmTrial = () => api.confirmRoutineTrial(
        routineTrial.trialId, routineTrial.profileRevision, routineTrial.parentPlanId, clientRequestId);
      let result;
      try { result = await confirmTrial(); }
      catch { result = await confirmTrial(); }
      state.routine = result.routine;
      routineTrial = { ...routineTrial, authorizationReceipt: {
        ...(result.authorizationReceipt || {}),
        nextRunAt: result.routine?.next_service?.at || null,
      } };
      if (result.plan || result.routine?.latestServiceAction) {
        servicePlanDraft = result.routine?.latestServiceAction || {
          ...result.plan, receipt: result.actionReceipt || null,
        };
      }
      await syncProfile();
      renderRoutine(container, state.routine);
      renderRoutineTrial(container, routineTrial);
      renderServicePlanDraft(container, servicePlanDraft);
      bus.dispatchEvent(new CustomEvent('market-routine', { detail: state.routine }));
      document.dispatchEvent(new CustomEvent('chat-action-reconcile'));
      const nextStatus = servicePlanDraft?.status;
      toast(nextStatus === 'trial_required'
        ? `${routineTrial.routineLabel}已授权；整句安排还需一次试运行`
        : nextStatus === 'pending'
          ? `${routineTrial.routineLabel}已授权；请确认整句中的剩余设置`
          : nextStatus === 'executed'
            ? '整句服务安排已完成，可在回执期限内一起撤销'
            : `${routineTrial.routineLabel}已持续开启，仅进入提醒中心`, 'ok');
    } catch (error) {
      confirm.disabled = false;
      toast(error.message || '未能持续开启；现有设置没有改变', 'err');
    }
  });

  container.querySelector('#ov-routine').addEventListener('change', async e => {
    const input = e.target.closest('[data-routine-task]');
    if (!input) return;
    if (input.checked) {
      input.checked = false;
      await runRoutineTrial(input.dataset.routineTask,
        container.querySelector(`.routine-options [data-routine-trial="${input.dataset.routineTask}"]`));
      return;
    }
    const inputs = [...container.querySelectorAll('[data-routine-task]')];
    const tasks = Object.fromEntries(inputs.map(node => [node.dataset.routineTask, node.checked]));
    inputs.forEach(node => { node.disabled = true; });
    try {
      const result = await api.saveRoutineConfig({ tasks });
      state.routine = result.routine;
      await syncProfile();
      renderRoutine(container, result.routine);
      const label = input.closest('.routine-service-item')?.querySelector('b')?.textContent || '主动服务';
      toast(`${label}已关闭`);
    } catch {
      input.checked = !input.checked;
      toast('主动服务设置失败，请确认本机深脉服务正在运行', 'err');
      renderRoutine(container, state.routine);
    } finally {
      inputs.forEach(node => { node.disabled = false; });
    }
  });
  container.querySelector('#ov-service-preview').addEventListener('click', async () => {
    const input = container.querySelector('#ov-service-intent');
    const button = container.querySelector('#ov-service-preview');
    if (!input.value.trim()) { toast('先用一句话描述你希望深脉怎么服务'); return; }
    button.disabled = true;
    try {
      await previewServiceIntent(input.value.trim(), { focus: true });
    } catch (error) {
      toast(error.message || '暂时无法理解这条安排', 'err');
    } finally { button.disabled = false; }
  });
  container.querySelector('#ov-service-draft').addEventListener('click', async e => {
    if (e.target.closest('[data-service-discard]')) {
      const discardable = servicePlanDraft
        && ['pending', 'trial_required'].includes(servicePlanDraft.status);
      if (!discardable) {
        servicePlanDraft = null;
        renderServicePlanDraft(container, null);
        return;
      }
      try {
        await api.mutateChatAction('dismiss', servicePlanDraft.id);
        await syncProfile();
        state.routine = await api.routineStatus();
        renderRoutine(container, state.routine);
        servicePlanDraft = null;
        renderServicePlanDraft(container, null);
        bus.dispatchEvent(new CustomEvent('market-routine', { detail: state.routine }));
        document.dispatchEvent(new CustomEvent('chat-action-reconcile'));
        toast('已取消整句安排；本轮试运行授权也已恢复', 'ok');
      } catch (error) {
        try {
          const status = await api.chatActionStatus([servicePlanDraft.id]);
          if (status.plans?.[0]?.status === 'dismissed') {
            await syncProfile();
            state.routine = await api.routineStatus();
            renderRoutine(container, state.routine);
            servicePlanDraft = null;
            renderServicePlanDraft(container, null);
            bus.dispatchEvent(new CustomEvent('market-routine', { detail: state.routine }));
            document.dispatchEvent(new CustomEvent('chat-action-reconcile'));
            toast('已核对，整句安排已经取消', 'ok');
            return;
          }
          if (status.plans?.[0]) {
            servicePlanDraft = status.plans[0];
            renderServicePlanDraft(container, servicePlanDraft);
          }
        } catch { /* 保留行动单，避免把未知结果伪装成已取消 */ }
        toast(error.message || '未能取消，请刷新后核对当前设置', 'err');
      }
      return;
    }
    const undo = e.target.closest('[data-service-undo]');
    if (undo && servicePlanDraft) {
      undo.disabled = true;
      try {
        const result = await api.mutateChatAction('undo', servicePlanDraft.id);
        await syncProfile();
        state.routine = await api.routineStatus();
        renderRoutine(container, state.routine);
        servicePlanDraft = { ...(result.plan || servicePlanDraft), receipt: result.receipt || null };
        renderServicePlanDraft(container, servicePlanDraft);
        bus.dispatchEvent(new CustomEvent('market-routine', { detail: state.routine }));
        toast(result.receipt?.summary || '已撤销这次服务调整', 'ok');
      } catch (error) {
        try {
          const status = await api.chatActionStatus([servicePlanDraft.id]);
          if (status.plans?.[0]?.status === 'undone') {
            servicePlanDraft = status.plans[0];
            await syncProfile();
            state.routine = await api.routineStatus();
            renderRoutine(container, state.routine);
            renderServicePlanDraft(container, servicePlanDraft);
            document.dispatchEvent(new CustomEvent('chat-action-reconcile'));
            toast(servicePlanDraft.receipt?.summary || '已核对，这次服务调整已撤销', 'ok');
            return;
          }
        } catch { /* 保留原行动单，明确显示本次错误 */ }
        undo.disabled = false;
        toast(error.message || '撤销失败；当前设置没有改变', 'err');
      }
      return;
    }
    if (!e.target.closest('[data-service-apply]') || !servicePlanDraft) return;
    const button = e.target.closest('[data-service-apply]');
    button.disabled = true;
    try {
      const result = await api.mutateChatAction('confirm', servicePlanDraft.id);
      await syncProfile();
      state.routine = await api.routineStatus();
      renderRoutine(container, state.routine);
      servicePlanDraft = { ...(result.plan || servicePlanDraft), receipt: result.receipt || null };
      renderServicePlanDraft(container, servicePlanDraft);
      bus.dispatchEvent(new CustomEvent('market-routine', { detail: state.routine }));
      toast(result.receipt?.summary || '服务安排已确认并生效', 'ok');
    } catch (error) {
      try {
        const status = await api.chatActionStatus([servicePlanDraft.id]);
        if (status.plans?.[0]) {
          servicePlanDraft = status.plans[0];
          renderServicePlanDraft(container, servicePlanDraft);
          if (['executed', 'undone', 'no_change'].includes(servicePlanDraft.status)) {
            await syncProfile();
            state.routine = await api.routineStatus();
            renderRoutine(container, state.routine);
            toast(servicePlanDraft.receipt?.summary || '已核对，服务安排已生效', 'ok');
            return;
          }
        }
      } catch { /* 保留原行动单，明确显示本次错误 */ }
      toast(error.message || '应用服务安排失败', 'err');
    } finally { button.disabled = false; }
  });
  const routineAction = async action => {
    const result = await api.mutateRoutine(action);
    state.routine = result.routine;
    await syncProfile();
    renderRoutine(container, result.routine);
  };
  container.querySelector('#ov-routine-skip').addEventListener('click', async e => {
    e.currentTarget.disabled = true;
    try { await routineAction('skip_next'); toast('下一次服务已跳过，本次之后自动恢复', 'ok'); }
    catch (error) { toast(error.message || '当前没有可跳过的服务', 'err'); }
    finally { e.currentTarget.disabled = false; }
  });
  container.querySelector('#ov-routine-pause').addEventListener('click', async e => {
    const paused = state.routine && state.routine.runtime && state.routine.runtime.state === 'paused';
    e.currentTarget.disabled = true;
    try { await routineAction(paused ? 'resume' : 'pause_until_morning'); toast(paused ? '主动服务已恢复' : '已暂停到明早', 'ok'); }
    catch (error) { toast(error.message || '调整日程失败', 'err'); }
    finally { e.currentTarget.disabled = false; }
  });
  const composer = container.querySelector('#ov-observation-composer');
  container.querySelector('#ov-observation-create').addEventListener('click', e => {
    const open = composer.hidden;
    composer.hidden = !open;
    e.currentTarget.setAttribute('aria-expanded', String(open));
    if (open) container.querySelector('#ov-observation-intent').focus();
  });
  container.querySelector('#ov-observation-rules').addEventListener('click', async e => {
    const example = e.target.closest('[data-observation-example]');
    if (example) {
      container.querySelector('#ov-observation-intent').value = example.dataset.observationExample;
      container.querySelector('#ov-observation-intent').focus();
      return;
    }
    const parse = e.target.closest('#ov-observation-parse');
    if (parse) {
      const text = container.querySelector('#ov-observation-intent').value.trim();
      if (!text) { toast('先描述希望观察的条件'); return; }
      parse.disabled = true;
      try {
        observationDraft = await api.parseObservationRule(text);
        observationPreview = null;
        renderObservationDraft(container);
      } catch (error) { toast(error.message || '这条观察条件暂时无法整理', 'err'); }
      finally { parse.disabled = false; }
      return;
    }
    if (e.target.closest('[data-observation-discard]')) {
      observationDraft = null; observationPreview = null;
      renderObservationDraft(container);
      return;
    }
    const previewButton = e.target.closest('[data-observation-preview]');
    if (previewButton && observationDraft?.draft) {
      previewButton.disabled = true;
      try {
        observationPreview = await api.previewObservationRule(observationDraft.draft);
        renderObservationDraft(container);
      } catch (error) { toast(error.message || '读取当前值失败', 'err'); }
      finally { previewButton.disabled = false; }
      return;
    }
    const confirmButton = e.target.closest('[data-observation-confirm]');
    if (confirmButton && observationPreview) {
      confirmButton.disabled = true;
      try {
        const result = await api.confirmObservationRule(
          observationPreview.previewId, observationPreview.profileRevision);
        observationDraft = null; observationPreview = null;
        renderObservationDraft(container);
        renderObservationRules(container, result.status);
        await syncProfile();
        toast('观察规则已确认；已建立当前基线，不会补发旧提醒', 'ok');
      } catch (error) { toast(error.message || '确认观察规则失败', 'err'); }
      finally { confirmButton.disabled = false; }
      return;
    }
    const actionButton = e.target.closest('[data-observation-action]');
    if (!actionButton) return;
    const card = actionButton.closest('[data-observation-rule-id]');
    const rule = (observationStatus?.rules || []).find(row => row.id === card?.dataset.observationRuleId);
    if (!rule) return;
    actionButton.disabled = true;
    try {
      const result = await api.mutateObservationRule(rule.id, actionButton.dataset.observationAction, rule.configFingerprint);
      renderObservationRules(container, result.status);
      const check = result.check?.outcomes?.[0];
      if (actionButton.dataset.observationAction === 'check_now') {
        toast(check?.truth === true ? '当前条件已满足；是否触发仍遵循基线与复位规则'
          : check?.truth === false ? '当前条件未全部满足' : '数据不足，暂时无法判断', check?.truth == null ? 'err' : 'ok');
      } else toast('观察规则状态已更新', 'ok');
    } catch (error) { toast(error.message || '观察规则操作失败', 'err'); }
    finally { actionButton.disabled = false; }
  });
  container.querySelector('#ov-effect-suggestions').addEventListener('click', async e => {
    const apply = e.target.closest('[data-effect-apply]');
    const undo = e.target.closest('[data-effect-undo]');
    if (!apply && !undo) return;
    const button = apply || undo;
    button.disabled = true;
    try {
      const result = await api.mutateRoutineEffect(
        apply ? 'apply_suggestion' : 'undo',
        apply ? apply.dataset.effectApply : null,
        undo ? undo.dataset.effectUndo : null);
      routineEffectiveness = result.effectiveness;
      state.routine = result.routine;
      await syncProfile();
      renderRoutine(container, result.routine);
      renderRoutineEffectiveness(container, routineEffectiveness);
      toast(apply ? '节奏调整已确认，需要时可随时撤销' : '已恢复调整前的服务时段', 'ok');
    } catch (error) {
      toast(error.message || '调整主动服务效果设置失败', 'err');
    } finally { button.disabled = false; }
  });
  refreshRoutine(container);
  refreshRoutineEffectiveness(container);
  refreshObservationRules(container);
  refreshAiService(container);
  refreshServiceInventory(container);

  container.querySelector('#ov-cockpit-refresh').addEventListener('click', async e => {
    e.currentTarget.disabled = true;
    try { await refreshResearchCockpit(container); toast('研究地图已刷新', 'ok'); }
    catch (error) { toast(error.message || '研究地图刷新失败', 'err'); }
    finally { e.currentTarget.disabled = false; }
  });
  container.querySelector('#ov-cockpit-focus').addEventListener('click', async e => {
    const navigate = e.target.closest('[data-cockpit-page]');
    const ask = e.target.closest('[data-cockpit-ask]');
    const control = e.target.closest('[data-cockpit-action]');
    const itemId = navigate?.dataset.cockpitId || ask?.dataset.cockpitAsk || control?.dataset.cockpitId;
    const item = (state.cockpit?.items || []).find(row => row.id === itemId);
    if (navigate) {
      if (item?.nextAction?.type === 'load_suggestion' && item.nextAction.suggestionId) {
        navigate.disabled = true;
        try {
          const prepared = await api.mutateResearchSuggestion('prepare', {
            suggestionId: item.nextAction.suggestionId,
          });
          if (prepared.suggestions) {
            state.researchSuggestions = prepared.suggestions;
            bus.dispatchEvent(new CustomEvent('research-suggestions', { detail: prepared.suggestions }));
          }
          document.dispatchEvent(new CustomEvent('nav', { detail: { page: 'strategy' } }));
          document.dispatchEvent(new CustomEvent('research-suggestion-prepare', { detail: prepared }));
          await refreshResearchCockpit(container);
          toast('研究草稿已载入；下一步仍由你检查并预览');
        } catch (error) {
          toast(error.message || '研究草稿载入失败', 'err');
        } finally { navigate.disabled = false; }
        return;
      }
      if (item?.sourceType === 'workflow' && item.nextAction?.workflowId) {
        document.dispatchEvent(new CustomEvent('nav', { detail: { page: 'strategy' } }));
        document.dispatchEvent(new CustomEvent('research-workflow-open', {
          detail: { workflowId: item.nextAction.workflowId },
        }));
        return;
      }
      if (item?.sourceType === 'attention' && item.sourceId) {
        e.stopPropagation();
        if (item.nextAction?.target) {
          document.dispatchEvent(new CustomEvent('attention-target-open', {
            detail: { id: item.sourceId, target: item.nextAction.target },
          }));
        } else {
          document.dispatchEvent(new CustomEvent('attention-open', { detail: { id: item.sourceId } }));
        }
        return;
      }
      document.dispatchEvent(new CustomEvent('nav', { detail: { page: navigate.dataset.cockpitPage } }));
      return;
    }
    if (ask) {
      document.dispatchEvent(new CustomEvent('ask-research-cockpit', { detail: { item } }));
      return;
    }
    if (!control) return;
    control.disabled = true;
    try {
      const action = control.dataset.cockpitAction;
      const patch = action === 'toggle_pin' ? { pinned: !Boolean(item?.pinned) }
        : action === 'raise_priority' ? { priorityAdjustment: Math.min(30, Number(item?.adjustment || 0) + 10) }
        : action === 'lower_priority' ? { priorityAdjustment: Math.max(-30, Number(item?.adjustment || 0) - 10) }
        : action === 'snooze' ? { snoozePreset: 'tomorrow_0900' }
        : { priorityAdjustment: 0, pinned: false, snoozePreset: 'clear' };
      const clientRequestId = `cockpit-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const result = await api.mutateResearchCockpit('set_task_preference', itemId, {
        taskKey: item?.taskKey || itemId, stateFingerprint: item?.stateFingerprint,
        clientRequestId, patch, surface: 'today',
      });
      state.cockpit = result.cockpit;
      bus.dispatchEvent(new CustomEvent('research-cockpit', { detail: result.cockpit }));
      const messages = {
        raise_priority: '已提高优先级 10 分', lower_priority: '已降低优先级 10 分',
        toggle_pin: item?.pinned ? '已取消置顶' : '已置顶', snooze: '已稍后到明天 09:00',
        reset: '已恢复系统默认排序',
      };
      toast(messages[control.dataset.cockpitAction] || '研究队列已更新', 'ok');
    } catch (error) { toast(error.message || '研究队列调整失败', 'err'); }
    finally { control.disabled = false; }
  });
  refreshResearchCockpit(container);

  container.querySelector('#ov-event-toggle').addEventListener('click', async e => {
    const button = e.currentTarget;
    const current = state.eventImpact && state.eventImpact.config || {};
    const enabled = current.enabled === true;
    button.disabled = true;
    try {
      await api.saveEventServiceConfig({ ...current, enabled: !enabled });
      state.eventImpact = await api.eventImpact();
      renderEventImpact(container, state.eventImpact);
      await syncProfile();
      toast(enabled ? '事件影响雷达已关闭，不再进行新检查' : '事件影响雷达已开启，将从可核验事件开始学习', 'ok');
    } catch {
      toast('事件服务设置失败，请确认本机深脉服务正在运行', 'err');
    } finally {
      button.disabled = false;
    }
  });
  container.querySelector('#ov-event-controls').addEventListener('change', async () => {
    const current = state.eventImpact && state.eventImpact.config || {};
    const scopes = Object.fromEntries([...container.querySelectorAll('[data-event-scope]')]
      .map(input => [input.dataset.eventScope, input.checked]));
    const watchlistLink = container.querySelector('[data-event-link="watchlist"]').checked;
    const delivery = container.querySelector('#ov-event-delivery').value;
    localStorage.setItem('dp_event_horizon_v1', container.querySelector('#ov-event-horizon').value);
    try {
      await api.saveEventServiceConfig({ ...current, enabled: true, scopes, watchlist_link: watchlistLink, delivery });
      state.eventImpact = await api.eventImpact();
      renderEventImpact(container, state.eventImpact);
      await syncProfile();
    } catch { toast('事件雷达设置未保存，请稍后重试', 'err'); }
  });
  container.querySelector('#ov-event-list').addEventListener('click', e => {
    const askButton = e.target.closest('[data-event-ask]');
    const saveButton = e.target.closest('[data-event-save]');
    const eventId = askButton?.dataset.eventAsk || saveButton?.dataset.eventSave;
    if (!eventId) return;
    const item = ((state.eventImpact && state.eventImpact.impact && state.eventImpact.impact.items) || [])
      .find(row => row.event && row.event.id === eventId);
    if (askButton) {
      document.dispatchEvent(new CustomEvent('ask-event-impact', { detail: { item } }));
      return;
    }
    saveButton.disabled = true;
    const horizonDays = Number(container.querySelector('#ov-event-horizon').value || 5);
    api.mutateResearchHypothesis('create', { eventItem: item, horizonDays }).then(result => {
      state.hypotheses = result.hypotheses;
      bus.dispatchEvent(new CustomEvent('research-hypotheses', { detail: result.hypotheses }));
      syncProfile().catch(() => {});
      toast(result.created ? `已保存 ${horizonDays} 个工作日研究假设，到期会提醒复盘` : '这条事件已有观察中的研究假设');
    }).catch(error => {
      saveButton.disabled = false;
      toast('保存研究假设失败：' + error.message, 'err');
    });
  });
  renderEventImpact(container, state.eventImpact);

  // 今日异动流（新涨停/炸板，app.js 差分后推送）
  const movesEl = container.querySelector('#ov-moves');
  const renderMoves = (list) => {
    if (!movesEl) return;
    if (!list || !list.length) {
      movesEl.innerHTML = '<div class="empty" style="padding:10px">交易时段出现新涨停 / 炸板时，会自动播报到这里</div>';
      return;
    }
    movesEl.innerHTML = list.slice(0, 8).map(m => `
      <div class="move-item">
        <span class="move-t num">${esc(m.t)}</span>
        <span class="move-text">${esc(m.text)}</span>
      </div>`).join('');
  };
  renderMoves([]);
  bus.addEventListener('moves', e => renderMoves(e.detail));
}

const EVENT_STATE_LABELS = {
  disabled: '未开启', starting: '启动中', ok: '已连接', degraded: '部分降级',
  unavailable: '暂无可用来源', error: '需要检查', stopped: '已停止',
};

const COCKPIT_LEVELS = {
  now: ['现在处理', 'hot'], next: ['接下来', 'next'], later: ['稍后研究', 'later'],
};

async function refreshResearchCockpit(container) {
  const desk = await refreshServiceDesk();
  renderWhaleServiceDesk(container, desk);
  renderResearchCockpit(container, desk.research);
  return desk.research;
}

function compactDeskTime(value) {
  if (!value) return '时点见原始任务';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 16);
  return date.toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

function renderWhaleServiceDesk(container, desk) {
  const root = container.querySelector('#ov-whale-primary');
  if (!root) return;
  const value = desk || {};
  const task = value.primaryTask;
  const services = value.services || {};
  const summary = services.summary || {};
  const issue = services.issue;
  const card = container.querySelector('#ov-proactive');
  card.dataset.tone = issue ? 'warn' : 'neutral';
  container.querySelector('#ov-proactive-status').textContent = issue ? '有服务需要核对' : '事项已核对';
  const asOf = container.querySelector('#ov-whale-asof');
  if (asOf) asOf.textContent = value.asOf ? `核对于 ${compactDeskTime(value.asOf)}` : '本机状态待核对';
  if (!task) {
    root.dataset.state = issue ? 'degraded' : 'quiet';
    root.innerHTML = issue ? `
      <div class="whale-primary-kicker"><span>有服务需要你留意</span><em>${esc(issue.statusLabel || '需要检查')}</em></div>
      <h3>${esc(issue.label || '一项服务')}受到影响</h3>
      <p>${esc(issue.health?.reason || issue.summary || '打开服务详情查看当前状态。')}</p>
      <div class="whale-primary-actions"><button class="btn primary" type="button" id="ov-whale-service-issue">查看受影响服务</button><button class="btn ghost" type="button" data-whale-chat>问鲸小财解释</button></div>` : `
      <div class="whale-primary-kicker"><span>现在先处理</span><em>安静观察中</em></div>
      <h3>目前没有必须处理的事项</h3>
      <p>${summary.activeCount ? `深脉仍在替你运行 ${Number(summary.activeCount)} 项服务，有实质变化再提醒。` : '还没有持续运行的服务；任何持续访问都会先让你确认。'}</p>
      <div class="whale-primary-actions"><button class="btn primary" type="button" data-whale-chat>${summary.activeCount ? '问鲸小财' : '看看能做什么'}</button></div>`;
  } else {
    const evidence = task.evidence || {};
    const result = task.role === 'result' || task.taskResult;
    root.dataset.state = task.sourceType === 'data_health' ? 'degraded' : 'task';
    root.innerHTML = `
      <div class="whale-primary-kicker"><span>${result ? '新研究结果' : task.role === 'continuity' ? '继续上次任务' : '现在先处理'}</span><em>${esc(evidence.status || '等待核对')}</em></div>
      <h3>${esc(task.title || '有一项研究任务需要处理')}</h3>
      <p><b>为什么现在：</b>${esc(task.reason || '来自你的明确关注。')}</p>
      <div class="whale-primary-meta">核对于 ${esc(compactDeskTime(task.dataAsOf))} · ${esc(task.sourceLabel || '本机研究记录')}${Number(evidence.available || 0) ? ` · ${Number(evidence.available)} 条候选依据` : ''}</div>
      <div class="whale-primary-actions"><button class="btn primary" type="button" data-whale-task-open>${esc(task.nextAction?.label || '查看并继续')}</button><button class="btn ghost" type="button" data-whale-task-open>稍后处理或问原因</button></div>`;
  }
  root.querySelector('[data-whale-chat]')?.addEventListener('click', () => {
    if (issue) {
      document.dispatchEvent(new CustomEvent('whale-command', {
        detail: { text: `解释${issue.label}的当前状态` },
      }));
    } else {
      document.dispatchEvent(new CustomEvent('open-assistant'));
    }
  });
  root.querySelector('#ov-whale-service-issue')?.addEventListener('click', () => {
    container.querySelector('#ov-service-manage')?.click();
  });
  serviceInventoryStatus = {
    summary, groups: services.groups || [], delivery: services.delivery || {},
  };
  renderServiceCenterStatus(container);
}

function renderResearchCockpit(container, snapshot) {
  const root = container.querySelector('#ov-research-cockpit');
  if (!root) return;
  const value = snapshot || {};
  const summary = value.summary || {};
  root.querySelector('#ov-cockpit-summary').textContent = summary.total
    ? `另外 ${Math.max(0, Number(summary.total) - (state.serviceDesk?.primaryTask ? 1 : 0))} 项 · 展开后可查看完整排序与调整`
    : '当前没有必须处理的研究任务；新增自选、保存假设或开启提醒后会自动汇总。';
  const map = value.map || {};
  root.querySelector('#ov-cockpit-map').innerHTML = [
    ['自选', map.watchlist?.total || 0, `${map.watchlist?.withOpenHypothesis || 0} 项已有假设`],
    ['观察中', map.hypotheses?.observing || 0, `${map.hypotheses?.candidateEvidence || 0} 条候选证据`],
    ['待复盘', map.hypotheses?.reviewDue || 0, '到期后由你确认结论'],
    ['研究记忆', map.researchMemory?.visible || 0, map.researchMemory?.enabled === false ? '相似提醒已关闭' : '只含你确认的复盘'],
    ['待处理提醒', map.pendingReminders || 0, '按未完成主题计数'],
    ['研究建议', map.researchSuggestions || 0, '只在你点击后载入草稿'],
    ['研究流程', map.researchWorkflows || 0, '创建与运行分开确认'],
    ['数据健康', map.healthAttention || 0, '仅显示影响研究的问题'],
  ].map(([label, count, note]) => `<div><b class="num">${Number(count)}</b><span>${esc(label)}</span><small>${esc(note)}</small></div>`).join('');
  const list = root.querySelector('#ov-cockpit-focus');
  const focus = value.focus || [];
  if (!focus.length) {
    list.innerHTML = `<div class="empty compact">${summary.snoozed ? `当前任务已稍后 ${summary.snoozed} 项，明天会自动恢复。` : '研究队列为空，深脉不会为了显得“主动”而凭空制造任务。'}</div>`;
  } else {
    list.innerHTML = focus.map(item => {
      const level = COCKPIT_LEVELS[item.level] || COCKPIT_LEVELS.later;
      const reasons = (item.reasons || []).slice(0, 4)
        .map(reason => `<li><span>+${Number(reason.points || 0)}</span>${esc(reason.label)}</li>`).join('');
      const missing = (item.evidence?.missing || []).slice(0, 2).map(esc).join('；');
      const memoryHints = (item.memoryHints || []).slice(0, 2);
      return `<article class="research-focus-item" data-level="${level[1]}">
        <div class="research-focus-rank"><span>${esc(level[0])}</span><b class="num">${Number(item.score || 0)}</b><small>优先分</small></div>
        <div class="research-focus-main">
          <div class="research-focus-title"><b>${esc(item.title)}</b>${item.pinned ? '<span class="tag">已置顶</span>' : ''}${item.userAdjusted ? '<span class="tag user">你已调整</span>' : ''}</div>
          <p>${esc(item.subtitle || item.origin || '')}</p>
          <div class="research-evidence-line"><span>${esc(item.evidence?.status || '依据待确认')}</span><span>候选依据 ${Number(item.evidence?.available || 0)}</span>${missing ? `<span>缺口：${missing}</span>` : ''}</div>
          ${memoryHints.length ? `<div class="research-memory-hint"><b>过去遇到过相似研究结构</b>${memoryHints.map(memory => `<span>${esc(memory.title)} · ${esc(memory.outcomeLabel)} · ${memory.reasons.map(esc).join('、')}</span>`).join('')}<small>仅作方法回看，不改变本任务优先级或结论</small></div>` : ''}
          <details class="research-priority-why"><summary>为什么排在这里？</summary><ul>${reasons || '<li>等待明确依据</li>'}${item.adjustment ? `<li class="user-adjust"><span>${item.adjustment > 0 ? '+' : ''}${Number(item.adjustment)}</span>你的优先级调整</li>` : ''}</ul></details>
        </div>
        <div class="research-focus-actions">
          <button class="btn sm primary" data-cockpit-page="${esc(item.nextAction?.page || 'overview')}" data-cockpit-id="${esc(item.id)}">${esc(item.nextAction?.label || '查看')}</button>
          <button class="btn sm" data-cockpit-ask="${esc(item.id)}">让 DeepSeek 梳理</button>
          <div class="research-adjust-row" aria-label="调整研究任务优先级">
            <button class="btn sm ghost" data-cockpit-action="toggle_pin" data-cockpit-id="${esc(item.id)}">${item.pinned ? '取消置顶' : '置顶'}</button>
            <button class="btn sm ghost" data-cockpit-action="raise_priority" data-cockpit-id="${esc(item.id)}">提高</button>
            <button class="btn sm ghost" data-cockpit-action="lower_priority" data-cockpit-id="${esc(item.id)}">降低</button>
            <button class="btn sm ghost" data-cockpit-action="snooze" data-cockpit-id="${esc(item.id)}">明天再看</button>
            ${item.userAdjusted ? `<button class="btn sm ghost" data-cockpit-action="reset" data-cockpit-id="${esc(item.id)}">恢复默认</button>` : ''}
          </div>
        </div>
      </article>`;
    }).join('');
  }
  root.querySelector('#ov-cockpit-boundary').textContent = value.boundary
    || '只整理明确记录，不推断未记录目标，不执行交易。';
}

function eventTime(value) {
  if (!value) return '时点待确认';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 16);
  return date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

function renderAiServicePlan(container) {
  const root = container.querySelector('#ov-ai-service-plan');
  if (!root) return;
  const plan = aiServicePlan;
  root.hidden = !plan;
  if (!plan) { root.innerHTML = ''; return; }
  if (!plan.ready) {
    root.innerHTML = '<p>当前设置没有变化，不会写入用户档案或影响后台任务。</p>';
    return;
  }
  root.innerHTML = `<div class="ai-service-plan-head"><b>确认前预览</b><span>${esc(eventTime(plan.expiresAt))} 前有效</span></div>
    <ul>${(plan.changes || []).map(row => `<li>${esc(row.label)}</li>`).join('')}</ul>
    <div class="ai-service-confirmations">${(plan.confirmations || []).map(row => `<label><input type="checkbox" value="${esc(row.id)}" data-ai-service-confirmation><span>${esc(row.label)}</span></label>`).join('')}</div>
    <div class="ai-service-plan-actions"><button class="btn sm primary" data-ai-service-confirm>确认调整</button><button class="btn sm ghost" data-ai-service-cancel>放弃</button></div>`;
}

function renderAiService(container) {
  const root = container.querySelector('#ov-ai-service');
  if (!root || !aiServiceStatus) return;
  const value = aiServiceStatus;
  const provider = value.provider || {};
  const summary = value.summary || {};
  const preferences = value.preferences || {};
  const onboarding = value.onboarding || {};
  root.dataset.state = preferences.paused ? 'paused' : provider.ready ? 'ready' : 'setup';
  root.querySelector('#ov-ai-service-state').textContent = provider.ready
    ? `${provider.model || 'DeepSeek'} 已验证 · ${preferences.paused ? '新的 AI 调用已暂停' : '每条流程仍需单独授权'}`
    : `${provider.configured ? '独立 API 已保存但尚未验证' : '尚未连接独立 DeepSeek API'} · 本地智脑与 Harness 会话不会被后台冒用`;
  root.querySelector('#ov-ai-provider-manage').textContent = provider.ready ? '管理独立 API' : '连接并验证';
  root.querySelector('#ov-ai-service-metrics').innerHTML = `
    <div><b>${Number(summary.active || 0)}</b><span>AI 值班流程</span></div>
    <div><b>${Number(summary.usedToday || 0)} / ${Number(summary.userDailyLimit ?? preferences.dailyLimit ?? 3)}</b><span>今日调用</span></div>
    <div><b>${Number(summary.tokensToday || 0)}</b><span>今日 tokens</span></div>
    <div><b>${Number(summary.drafts || 0)}</b><span>待核验草稿</span></div>`;
  root.querySelector('#ov-ai-onboarding-progress').textContent = `${Number(onboarding.completed || 0)} / ${Number(onboarding.total || 6)} 已完成`;
  root.querySelector('#ov-ai-onboarding-steps').innerHTML = (onboarding.steps || []).map(row => `
    <li data-done="${row.done ? 'true' : 'false'}"><span>${row.done ? '✓' : '○'}</span>${esc(row.label)}</li>`).join('');
  root.querySelector('#ov-ai-onboarding-next').textContent = onboarding.next?.label || '查看下一步';
  root.querySelector('#ov-ai-daily-limit').value = String(preferences.dailyLimit ?? 3);
  root.querySelector('#ov-ai-paused').checked = preferences.paused === true;
  const labels = { queued: '等待调用', running: '正在整理', completed_draft: '草稿待核验',
    failed_provider: '调用失败', interrupted: '服务重启后中断', cancelled: '调用前已取消',
    discarded_after_revocation: '授权变化后已丢弃', dismissed: '已不采用' };
  const jobs = value.recentJobs || [];
  root.querySelector('#ov-ai-service-jobs').innerHTML = jobs.length ? `<b>最近调用回执</b>${jobs.slice(0, 4).map(job => `
    <div data-status="${esc(job.status || '')}"><span>${esc(job.workflowTitle || '研究流程')}</span><em>${esc(labels[job.status] || job.status || '未知')}</em><time>${esc(eventTime(job.finishedAt || job.startedAt || job.createdAt))}</time>${job.usage?.total_tokens ? `<small>${Number(job.usage.total_tokens)} tokens</small>` : ''}</div>`).join('')}` : '<span class="muted">还没有 AI 值班调用；完成上方步骤后，回执会出现在这里。</span>';
  root.querySelector('#ov-ai-service-boundary').textContent = value.boundary || 'AI 草稿不会自动保存为研究结论或触发交易。';
  renderServiceCenterStatus(container, state.routine, state.eventImpact);
  scheduleServiceInventoryRefresh(container);
}

async function refreshAiService(container) {
  try {
    aiServiceStatus = await api.aiDutyStatus();
    renderAiService(container);
  } catch (error) {
    const root = container.querySelector('#ov-ai-service');
    if (root) {
      root.dataset.state = 'error';
      root.querySelector('#ov-ai-service-state').textContent = 'AI 主动服务状态暂时无法读取，请确认本机 DeepPulse 服务正在运行。';
    }
  }
}

function renderServiceCenterStatus(container, routine = state.routine, eventImpact = state.eventImpact) {
  const root = container.querySelector('#ov-service-status');
  if (!root) return;
  const inventory = serviceInventoryStatus;
  const groups = Array.isArray(inventory?.groups) ? inventory.groups : [];
  const blocked = groups.find(row => row.status === 'blocked');
  const degraded = groups.find(row => row.status === 'degraded');
  const issue = blocked || degraded;
  const paused = groups.some(row => row.status === 'paused');
  const next = groups.filter(row => row.nextAt)
    .sort((left, right) => Date.parse(left.nextAt) - Date.parse(right.nextAt))[0];
  const fallback = buildServiceCenterStatus(routine, eventImpact, observationStatus, aiServiceStatus);
  const status = inventory ? {
    state: blocked ? 'error' : degraded ? 'warning'
      : Number(inventory.summary?.activeCount || 0) ? 'active' : paused ? 'paused' : 'off',
    stateLabel: blocked ? '需要处理' : degraded ? '部分降级'
      : Number(inventory.summary?.activeCount || 0) ? '服务中' : paused ? '已暂停' : '未开启',
    summary: inventory.summary?.text || '主动服务状态已核对',
    next: next?.nextAt ? `下一次 ${eventTime(next.nextAt)} · ${next.label}` : '当前没有已安排的下一次服务',
    alert: issue?.health?.reason || '',
  } : fallback;
  root.dataset.state = status.state;
  root.querySelector('#ov-service-status-state').textContent = status.stateLabel;
  root.querySelector('#ov-service-status-summary').textContent = status.summary;
  root.querySelector('#ov-service-status-next').textContent = status.next;
  const alert = root.querySelector('#ov-service-status-alert');
  alert.hidden = !status.alert;
  alert.textContent = status.alert;
  root.querySelector('#ov-service-manage').textContent = '管理全部服务';
}

async function refreshServiceInventory(container) {
  const generation = ++serviceInventoryGeneration;
  try {
    const result = await api.serviceInventory();
    if (generation !== serviceInventoryGeneration) return;
    serviceInventoryStatus = result;
  } catch {
    if (generation !== serviceInventoryGeneration) return;
    serviceInventoryStatus = null;
  }
  renderServiceCenterStatus(container);
}

function scheduleServiceInventoryRefresh(container) {
  clearTimeout(serviceInventoryRefreshTimer);
  serviceInventoryRefreshTimer = setTimeout(() => refreshServiceInventory(container), 120);
}

function renderEventImpact(container, snapshot) {
  const root = container.querySelector('#ov-event-radar');
  if (!root) return;
  const value = snapshot || {};
  const config = value.config || {};
  const enabled = config.enabled === true;
  const runtimeState = value.state || value.runtime && value.runtime.state || (enabled ? 'starting' : 'disabled');
  renderServiceCenterStatus(container, state.routine, value);
  scheduleServiceInventoryRefresh(container);
  root.dataset.state = runtimeState;
  root.querySelector('#ov-event-state').textContent = EVENT_STATE_LABELS[runtimeState] || runtimeState;
  root.querySelector('#ov-event-toggle').textContent = enabled ? '关闭事件雷达' : '授权开启';
  root.querySelector('#ov-event-toggle').classList.toggle('primary', !enabled);
  root.querySelector('#ov-event-consent').hidden = enabled;
  root.querySelector('#ov-event-controls').hidden = !enabled;
  root.querySelectorAll('[data-event-scope]').forEach(input => {
    input.checked = !config.scopes || config.scopes[input.dataset.eventScope] !== false;
  });
  const link = root.querySelector('[data-event-link="watchlist"]');
  if (link) link.checked = config.watchlist_link !== false;
  root.querySelector('#ov-event-delivery').value = config.delivery || 'digest';
  root.querySelector('#ov-event-horizon').value = localStorage.getItem('dp_event_horizon_v1') || '5';
  const impact = value.impact || {};
  const summary = impact.summary || {};
  const summaryEl = root.querySelector('#ov-event-summary');
  summaryEl.hidden = !enabled;
  summaryEl.innerHTML = enabled ? `
    <div><b class="num">${Number(summary.events || 0)}</b><span>今日事件</span></div>
    <div><b class="num">${Number(summary.linkedEvents || 0)}</b><span>建立行业路径</span></div>
    <div><b class="num">${Number(summary.watchMatches || 0)}</b><span>命中自选</span></div>
    <div><b class="num">${Number(summary.highImportance || 0)}</b><span>高重要性</span></div>` : '';
  const list = root.querySelector('#ov-event-list');
  if (!enabled) {
    list.innerHTML = '<div class="event-radar-empty">尚未授权，因此没有访问事件数据源。</div>';
    return;
  }
  const items = (impact.items || []).filter(item => item.sectors?.length || item.watchlist?.length).slice(0, 5);
  if (!items.length) {
    const errors = (value.errors || []).join('；');
    list.innerHTML = `<div class="event-radar-empty">${esc(errors || '正在等待能建立可核验影响路径的新事件。')}</div>`;
    return;
  }
  list.innerHTML = items.map(item => {
    const event = item.event || {};
    const quality = item.quality || {};
    const sources = (event.sources || []).map(source => source.name).filter(Boolean).join(' / ') || '来源待确认';
    const watches = (item.watchlist || []).map(row => `<span class="event-watch">${esc(row.name || row.code)}</span>`).join('');
    const sectors = (item.sectors || []).slice(0, 5).map(name => `<span>${esc(name)}</span>`).join('');
    const saved = (state.hypotheses?.items || []).some(row => row.baseline?.eventId === event.id
      && ['observing', 'review_due'].includes(row.effectiveStatus));
    return `<article class="event-path-item">
      <div class="event-path-main">
        <div class="event-path-meta"><span>${event.type === 'macro' ? '宏观事件' : '市场快讯'}</span><time>${esc(eventTime(event.scheduledAt))}</time><span>质量 ${esc(quality.score ?? '--')}</span></div>
        <b>${esc(event.title)}</b>
        <div class="event-path-flow"><span class="fact">事实</span><i>→</i><span class="rules">敏感行业</span>${sectors}<i>→</i>${watches || '<em>未命中自选</em>'}</div>
        <p>${esc(item.explanation || '')}</p>
        <small>来源：${esc(sources)} · 观测：${esc(eventTime(event.observedAt))}</small>
      </div>
      <div class="event-path-actions">
        <button class="btn sm" data-event-ask="${esc(event.id)}">让 DeepSeek 核对</button>
        <button class="btn sm ${saved ? 'ghost' : 'primary'}" data-event-save="${esc(event.id)}" ${saved ? 'disabled' : ''}>${saved ? '已保存假设' : '保存研究假设'}</button>
      </div>
    </article>`;
  }).join('');
}

const ROUTINE_STATES = {
  disabled: '未开启',
  waiting: '等待下一时段',
  non_trading_day: '非交易日等待',
  due: '正在准备',
  published: '已生成提醒',
  completed_window: '本时段已完成',
  error: '需要检查',
  stopped: '服务已停止',
  paused: '已暂停',
};

const ROUTINE_TASK_LABELS = {
  pre_market: '盘前准备', intraday: '盘中检查', close_review: '收盘复盘',
};

const ROUTINE_TIMELINE_STATES = {
  completed: '已完成', skipped: '已跳过', paused: '暂停中', missed: '已错过', upcoming: '待执行',
};

function renderServicePlanDraft(container, plan) {
  const target = container.querySelector('#ov-service-draft');
  if (!target) return;
  target.hidden = !plan;
  if (!plan) { target.innerHTML = ''; return; }
  const action = plan.action || {};
  const understood = (action.understood || []).map(row => `<li>${esc(row)}</li>`).join('');
  const unresolved = (action.unresolved || []).map(row => `<li class="unresolved">${esc(row)}</li>`).join('');
  const changes = action.changes || [];
  const noChanges = !changes.length || plan.status === 'no_change';
  const trialRequired = plan.status === 'trial_required';
  const firstEnabledKind = changes.find(row =>
    row?.to === true && String(row?.field || '').startsWith('marketRoutine.tasks.'))
    ?.field?.split('.').pop();
  const completed = plan.status === 'executed' || plan.status === 'undone';
  const statusLabels = {
    pending: '待你确认', executed: plan.receipt?.summary || '已生效', undone: plan.receipt?.summary || '已撤销',
    dismissed: '已放弃', expired: '行动单已过期，请重新生成', stale: '设置已变化，请重新生成',
    failed: plan.failure || '应用失败', unknown: '结果待核对，请刷新状态', unavailable: '行动单已归档',
    no_change: '当前设置已符合这句话', trial_required: '首次开启前需先试运行', executing: '正在应用',
  };
  const statusText = statusLabels[plan.status] || '当前状态待核对';
  const canUndo = plan.status === 'executed' && plan.reversible && plan.undoUntil
    && Date.parse(plan.undoUntil) > Date.now();
  target.innerHTML = `
    <div class="service-plan-summary"><b>${completed ? '行动回执' : '我理解的是'}</b><span role="status" aria-live="polite">${esc(statusText)}</span></div>
    <ul>${understood || '<li>暂未识别出可应用设置</li>'}${unresolved}</ul>
    <p>${esc(plan.detail || '确认前不会修改设置，也不会执行交易。')}</p>
    <div class="service-plan-actions">${trialRequired && firstEnabledKind ? `<button class="btn sm primary" data-routine-trial="${esc(firstEnabledKind)}">先试运行“${esc(ROUTINE_TASK_LABELS[firstEnabledKind] || '主动服务')}”</button>` : ''}${plan.status === 'pending' ? `<button class="btn sm primary" data-service-apply ${noChanges ? 'disabled' : ''}>确认应用 (${changes.length} 项变化)</button>` : ''}${canUndo ? '<button class="btn sm" data-service-undo>撤销这次调整</button>' : ''}<button class="btn sm ghost" data-service-discard>${['pending', 'trial_required'].includes(plan.status) ? '取消整句安排' : '关闭'}</button></div>`;
}

const OBS_SIGNAL_LABELS = {
  'emotion.temperature': '情绪温度', 'emotion.phase': '情绪阶段',
  'emotion.break_rate': '炸板率', 'quote.price': '现价', 'quote.pct': '涨跌幅',
};
const OBS_STATE_LABELS = {
  baseline: '已建立基线', armed: '等待触发', triggered: '刚刚触发',
  waiting_reset: '等待条件复位', degraded: '数据不足', paused: '已暂停',
  expired: '已到期', retired: '已结束',
};

function observationClauseText(clause, target) {
  const prefix = clause.signal?.startsWith('quote.') && target ? `${target.name || target.code} ` : '';
  const operator = { gte: '≥', lte: '≤', eq: '是', neq: '不是' }[clause.operator] || '?';
  let value = clause.value;
  if (clause.signal === 'emotion.break_rate') value = `${(Number(value) * 100).toFixed(1)}%`;
  if (clause.signal === 'quote.pct') value = `${Number(value).toFixed(1)}%`;
  return `${prefix}${OBS_SIGNAL_LABELS[clause.signal] || clause.signal} ${operator} ${value}`;
}

function renderObservationDraft(container) {
  const root = container.querySelector('#ov-observation-draft');
  if (!root) return;
  if (!observationDraft && !observationPreview) { root.innerHTML = ''; return; }
  const parsed = observationDraft || {};
  const preview = observationPreview;
  const draft = preview?.draft || parsed.draft || {};
  const blockers = preview?.blockers || parsed.blockers || [];
  const target = draft.target;
  const clauses = draft.clauses || [];
  const evidence = preview?.evidence || [];
  const current = new Map(evidence.map(row => [row.signal, row]));
  root.innerHTML = `<article class="observation-rule-draft ${blockers.length ? 'blocked' : ''}">
    <div class="observation-draft-head"><b>${preview ? '开启前检查' : '我理解的是'}</b><span>${draft.logic === 'any' ? '任一满足' : '全部满足'} · ${clauses.length} 项</span></div>
    <div class="observation-clause-list">${clauses.map(row => {
      const fact = current.get(row.signal);
      return `<div><b>${esc(observationClauseText(row, target))}</b>${preview ? `<small>当前 ${fact?.value ?? '不可用'} · ${esc(fact?.sourceId || '来源待核')}</small>` : ''}</div>`;
    }).join('') || '<div>尚未识别到条件</div>'}</div>
    <dl class="observation-preview-facts">
      <div><dt>对象</dt><dd>${target ? `${esc(target.name)} ${esc(target.code)}` : '全市场情绪'}</dd></div>
      <div><dt>检查</dt><dd>交易时段 · 每 ${draft.schedule?.intervalSeconds || 60} 秒</dd></div>
      <div><dt>提醒</dt><dd>${draft.delivery === 'digest' ? '进入摘要' : '只进入提醒中心'}</dd></div>
      <div><dt>结束</dt><dd>${draft.expiresAt ? new Date(draft.expiresAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '待确认'}</dd></div>
    </dl>
    ${blockers.length ? `<div class="observation-blockers" id="ov-observation-blockers"><b>还不能开启</b>${blockers.map(row => `<span>${esc(row)}</span>`).join('')}</div>` : ''}
    <p class="observation-rule-boundary">${esc(preview?.boundary || parsed.boundary || '确认前不会生效。')}</p>
    <div class="observation-draft-actions">
      ${!preview ? `<button class="btn sm primary" data-observation-preview ${blockers.length ? 'disabled aria-describedby="ov-observation-blockers"' : ''}>读取当前值并预览</button>`
        : `<button class="btn sm primary" data-observation-confirm ${blockers.length ? 'disabled aria-describedby="ov-observation-blockers"' : ''}>确认并开启</button>`}
      <button class="btn sm ghost" data-observation-discard>放弃草稿</button>
    </div>
  </article>`;
}

function renderObservationRules(container, snapshot) {
  observationStatus = snapshot || { rules: [] };
  renderServiceCenterStatus(container);
  scheduleServiceInventoryRefresh(container);
  const root = container.querySelector('#ov-observation-list');
  if (!root) return;
  const rows = observationStatus.rules || [];
  root.innerHTML = rows.length ? rows.map(rule => {
    const runtime = rule.runtime || {};
    const active = rule.status === 'active';
    const joiner = rule.logic === 'any' ? ' 或 ' : ' 且 ';
    const evidence = (rule.lastEvidence || []).map(row => `${OBS_SIGNAL_LABELS[row.signal] || row.signal} ${row.value ?? '不可用'}`).join(' · ');
    return `<article class="observation-rule-item ${esc(rule.status || '')}" data-observation-rule-id="${esc(rule.id)}">
      <div class="observation-rule-item-head"><div><b>${esc(rule.title || '组合观察规则')}</b><span>${esc((rule.clauses || []).map(row => observationClauseText(row, rule.target)).join(joiner))}</span></div><em>${esc(OBS_STATE_LABELS[runtime.state] || rule.status || '未知')}</em></div>
      <small>${runtime.lastEvaluatedAt ? `最近检查 ${new Date(runtime.lastEvaluatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}` : '等待首次检查'}${evidence ? ` · ${esc(evidence)}` : ''}</small>
      <div class="observation-rule-actions">
        ${active ? `<button class="btn sm" data-observation-action="check_now">立即检查</button><button class="btn sm ghost" data-observation-action="pause">暂停</button>` : ''}
        ${rule.status === 'paused' ? '<button class="btn sm" data-observation-action="resume">恢复</button>' : ''}
        ${runtime.state === 'waiting_reset' ? '<button class="btn sm ghost" data-observation-action="rearm">重新布防</button>' : ''}
        ${!['retired', 'expired'].includes(rule.status) ? '<button class="btn sm ghost" data-observation-action="retire">结束</button>' : ''}
      </div>
    </article>`;
  }).join('') : '<div class="empty compact">还没有组合观察规则。现有价格提醒、主动日程和研究值守仍会照常运行；从示例开始也只会生成草稿。</div>';
}

async function refreshObservationRules(container) {
  try { renderObservationRules(container, await api.observationRules()); }
  catch { container.querySelector('#ov-observation-list').innerHTML = '<div class="empty compact">观察规则暂时无法读取，请确认本机服务正在运行。</div>'; }
}

function routineTrialTime(value) {
  if (!value) return '等待下一个交易日窗口';
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return '等待下一个交易日窗口';
  return at.toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

function renderRoutineTrial(container, trial, loadingKind = '') {
  const root = container.querySelector('#ov-routine-trial');
  if (!root) return;
  if (loadingKind) {
    root.hidden = false;
    root.setAttribute('aria-busy', 'true');
    root.innerHTML = `<div class="routine-trial-loading"><span class="spinner" aria-hidden="true"></span><b>正在用当前数据试运行“${esc(ROUTINE_TASK_LABELS[loadingKind] || '主动服务')}”</b><p>只生成页面内样例，不会写入提醒、修改设置或发送到设备。</p></div>`;
    return;
  }
  root.setAttribute('aria-busy', 'false');
  root.hidden = !trial;
  if (!trial) { root.innerHTML = ''; return; }
  const output = trial.output || {};
  const auth = trial.proposedAuthorization || {};
  const receipt = trial.authorizationReceipt;
  const status = output.degraded ? '部分数据降级' : '数据可用';
  const dateText = output.dataDate || '数据日待确认';
  if (receipt) {
    root.innerHTML = `<article class="routine-trial-result confirmed">
      <header><div><span class="tag">持续授权已生效</span><h3 id="ov-routine-trial-title" tabindex="-1">已开启“${esc(receipt.routineLabel || trial.routineLabel)}”</h3></div><em>仅进入提醒中心</em></header>
      <p>下次 ${esc(routineTrialTime(receipt.nextRunAt))}。关闭网页后继续运行，关闭本机深脉服务即停止。</p>
      <div class="routine-trial-actions"><button class="btn sm ghost" data-routine-dismiss>知道了</button><button class="btn sm ghost" data-routine-manage-delivery>管理投递</button></div>
    </article>`;
    root.querySelector('#ov-routine-trial-title')?.focus({ preventScroll: true });
    return;
  }
  root.innerHTML = `<article class="routine-trial-result ${output.degraded ? 'degraded' : ''}">
    <header><div><span class="tag">试运行结果 · 不会发送</span><h3 id="ov-routine-trial-title" tabindex="-1">${esc(output.title || trial.routineLabel || '主动服务样例')}</h3></div><em>${esc(status)}</em></header>
    <p class="routine-trial-detail">${esc(output.detail || '暂时没有可展示内容')}</p>
    <dl class="routine-trial-facts">
      <div><dt>数据时点</dt><dd>${esc(dateText)}${output.degraded ? ' · 非实时结论' : ''}</dd></div>
      <div><dt>使用依据</dt><dd>${esc(output.evidence || '当前已授权的本机数据')}</dd></div>
      <div><dt>持续开启后</dt><dd>${esc(auth.deliveryLabel || '仅进入提醒中心')} · ${esc(routineTrialTime(auth.nextRunAt))}</dd></div>
      <div><dt>运行方式</dt><dd>网页关闭后继续；本机服务停止即停止</dd></div>
    </dl>
    <p class="routine-trial-boundary">${esc(trial.boundary || '')}</p>
    <div class="routine-trial-actions">
      ${trial.alreadyActive ? '<span class="muted">该时段已经持续开启，本次只预览下一次内容。</span>' : '<button class="btn sm primary" data-routine-confirm>持续开启，仅进入中心</button>'}
      <button class="btn sm ghost" data-routine-adjust>调整后再开启</button>
      <button class="btn sm ghost" data-routine-dismiss>不用了</button>
    </div>
  </article>`;
  root.querySelector('#ov-routine-trial-title')?.focus({ preventScroll: true });
}

function renderRoutine(container, routine) {
  const root = container.querySelector('#ov-routine');
  if (!root) return;
  const value = routine || {};
  const tasks = value.config && value.config.tasks || {};
  root.querySelectorAll('[data-routine-task]').forEach(input => {
    input.checked = tasks[input.dataset.routineTask] === true;
  });
  root.querySelectorAll('.routine-options [data-routine-trial]').forEach(button => {
    const active = tasks[button.dataset.routineTrial] === true;
    button.textContent = active ? '预览下一次' : '用当前数据试一次';
  });
  const stateName = value.runtime && value.runtime.state || 'disabled';
  root.dataset.state = stateName;
  root.querySelector('#ov-routine-state').textContent = ROUTINE_STATES[stateName] || '等待服务';
  const next = value.next_service;
  if (next && next.at) {
    const at = new Date(next.at);
    const day = at.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
    const time = at.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
    root.querySelector('#ov-routine-next').textContent = `下一次：${day} ${time} · ${next.label}`;
  } else {
    root.querySelector('#ov-routine-next').textContent = value.config && value.config.enabled
      ? '等待下一个已授权时段' : '选择时段后由本机主动服务';
  }
  const timeline = value.timeline || [];
  root.querySelector('#ov-routine-timeline').innerHTML = timeline.length ? timeline.map(item => {
    const at = new Date(item.at);
    const when = `${at.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })} ${at.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
    return `<div class="routine-time-item ${esc(item.state)}"><i></i><span><b>${esc(item.label)}</b><small>${esc(when)}</small></span><em>${ROUTINE_TIMELINE_STATES[item.state] || ''}</em></div>`;
  }).join('') : '<span class="muted">开启至少一个服务时段后，这里会显示未来安排</span>';
  root.querySelector('#ov-routine-skip').disabled = !value.next_service;
  root.querySelector('#ov-routine-pause').disabled = !(value.config && value.config.enabled);
  root.querySelector('#ov-routine-pause').textContent = stateName === 'paused' ? '恢复服务' : '暂停到明早';
  renderServiceCenterStatus(container, value, state.eventImpact);
  scheduleServiceInventoryRefresh(container);
}

async function refreshRoutine(container) {
  try {
    const routine = await api.routineStatus();
    state.routine = routine;
    renderRoutine(container, routine);
    if (routine.latestServiceAction) {
      servicePlanDraft = routine.latestServiceAction;
      renderServicePlanDraft(container, servicePlanDraft);
    }
  } catch {
    const root = container.querySelector('#ov-routine');
    if (root) {
      root.dataset.state = 'error';
      root.querySelector('#ov-routine-state').textContent = '连接失败';
      root.querySelector('#ov-routine-next').textContent = '请确认本机深脉服务正在运行';
    }
    renderServiceCenterStatus(container, {
      ...(state.routine || {}), runtime: { state: 'error' },
    }, state.eventImpact);
  }
}

function renderRoutineEffectiveness(container, value) {
  const root = container.querySelector('#ov-routine-effect');
  if (!root) return;
  const data = value || {};
  const totals = data.totals || {};
  root.querySelector('#ov-effect-summary').textContent = totals.feedbackCount
    ? `已帮助 ${totals.helpedCount || 0} 次 · 其中完成研究 ${totals.completedCount || 0} 次 · ${totals.feedbackCount} 次明确反馈`
    : `已生成 ${totals.generated || 0} 次服务，等待你告诉深脉是否有用`;
  root.querySelector('#ov-effect-periods').innerHTML = (data.periods || []).map(period => `
    <article class="routine-effect-period ${period.feedbackCount ? '' : 'empty'}">
      <div><b>${esc(period.label)}</b><span>${esc(period.outcome)}</span></div>
      <strong>${period.helpedCount || 0}<small> 次有帮助</small></strong>
      <p>生成 ${period.generated || 0} · 完成 ${period.completedCount || 0} · 少一点/不相关 ${period.negativeCount || 0}</p>
    </article>`).join('') || '<span class="muted">还没有主动服务效果记录</span>';
  const suggestions = (data.recommendations || []).map(row => `
    <article class="routine-effect-suggestion">
      <div><b>${esc(row.title)}</b><p>${esc(row.reason)}</p></div>
      <button class="btn sm" data-effect-apply="${esc(row.id)}">确认关闭${esc(row.label)}</button>
    </article>`);
  const actions = (data.activeActions || []).map(row => `
    <article class="routine-effect-action">
      <div><b>已按你的确认关闭${esc(row.label)}</b><p>${esc(row.reason || '')}</p></div>
      <button class="btn sm ghost" data-effect-undo="${esc(row.id)}">撤销并恢复</button>
    </article>`);
  root.querySelector('#ov-effect-suggestions').innerHTML = [...suggestions, ...actions].join('');
  root.querySelector('#ov-effect-boundary').textContent = data.measurementBoundary
    || '未反馈、打开页面和停留时间都不会被当成负面或完成。';
}

async function refreshRoutineEffectiveness(container) {
  try {
    routineEffectiveness = await api.routineEffectiveness();
    renderRoutineEffectiveness(container, routineEffectiveness);
  } catch {
    const root = container.querySelector('#ov-routine-effect');
    if (root) root.querySelector('#ov-effect-summary').textContent = '效果记录暂时无法读取';
  }
}

function renderProactiveBrief(container, data) {
  const card = container.querySelector('#ov-proactive');
  if (!card) return;
  const brief = buildProactiveBrief({
    emotion: data && data.emotion,
    indices: data && data.indices,
    watchlist: loadWatch(),
    alerts: loadAlerts(),
    journal: loadJournal(),
    marketState: tradingState().state,
    asOf: state.lastUpdate,
  });
  currentBrief = brief;
  container.querySelector('#ov-proactive-summary').textContent = brief.summary;
  container.querySelector('#ov-proactive-facts').innerHTML = brief.facts.length
    ? brief.facts.map(item => `<div class="proactive-fact"><span>${esc(item.label)}</span><b class="num">${esc(item.value)}</b></div>`).join('')
    : '<div class="proactive-fact"><span>状态</span><b>等待首轮数据</b></div>';
  container.querySelector('#ov-proactive-evidence').innerHTML = brief.evidence
    .map(item => `<span>${esc(item)}</span>`).join('');
}

function renderIndices(el, indices) {
  el.innerHTML = (indices || []).map((ix, i) => {
    if (!ix || ix.error) return '';
    const cls = pctClass(ix.pct);
    return `<button type="button" class="card idx-card" data-code="${esc(ix.code)}" data-name="${esc(ix.name)}" aria-label="查看${esc(ix.name)}行情">
      <div class="idx-name">${esc(ix.name)}</div>
      <div class="idx-price num ${cls}">${fmtPrice(ix.price)}</div>
      <div class="idx-row"><span class="num ${cls}">${fmtPct(ix.pct)}</span><span class="num ${cls}">${ix.chg > 0 ? '+' : ''}${fmtPrice(ix.chg)}</span></div>
      <div class="spark" id="ov-spark-${i}"></div>
    </button>`;
  }).join('');
}

export async function refresh(container, data) {
  init(container);
  const safeData = data || {};
  const em = safeData.emotion;
  renderProactiveBrief(container, safeData);
  if (!em) return;
  const engine = em.engine || {};
  const raw = engine.raw || {};

  // ---- 指数卡
  const idxEl = container.querySelector('#ov-indices');
  const idxData = data.indices && data.indices.length ? data.indices : (em.indices || []);
  if (idxEl) renderIndices(idxEl, idxData);
  // 迷你K线（5分钟刷新一次）
  if (Date.now() - sparksAt > 300000) {
    sparksAt = Date.now();
    INDEX_CODES.forEach((ix, i) => {
      api.kline(ix.code, 101, 1, 30).then(k => {
        const el = container.querySelector('#ov-spark-' + i);
        const color = (idxData[i] && idxData[i].pct >= 0) ? UP : DOWN;
        if (el) sparkChart(el, k.rows, color);
      }).catch(() => {});
    });
  }

  // ---- 温度计
  container.querySelector('#ov-temp-date').textContent = em.date || '--';
  const tempEl = container.querySelector('#ov-temp');
  tempEl.innerHTML = (engine.temp ?? '--') + '<span class="temp-unit">°</span>';
  const tc = PHASE_COLORS[engine.color] || '#e9eef8';
  tempEl.style.color = tc;
  const gaugeEl = container.querySelector('#ov-gauge');
  if (gaugeEl) gaugeChart(gaugeEl, engine.temp);
  container.querySelector('#ov-phase').innerHTML =
    `<span class="badge lg ${esc(engine.color || 'gray')}">${esc(engine.phase || '--')}</span>`;
  const trendEl = container.querySelector('#ov-trend');
  const dynamics = engine.dynamics || {};
  if (dynamics.delta1 != null) {
    const d = dynamics.delta1;
    trendEl.innerHTML = `${esc(dynamics.direction || '变化')} <b class="${d > 0 ? 'up' : d < 0 ? 'down' : 'flat'}">${dynamics.arrow || '→'} ${Math.abs(d)}°</b> · 覆盖率 ${engine.coverage ?? 0}% · 数据质量分 ${engine.confidence ?? 0}`;
  } else {
    trendEl.textContent = '历史温度将随每个交易日收盘自动累积';
  }

  // ---- 核心指标
  const statsEl = container.querySelector('#ov-stats');
  const S = [
    ['涨停家数', raw.zt, '', raw.zt >= 60 ? 'up' : raw.zt >= 30 ? 'flat' : 'down'],
    ['跌停家数', raw.dt, '', raw.dt <= 5 ? 'down' : raw.dt <= 15 ? 'flat' : 'up'],
    ['炸板率', raw.zb_rate != null ? (raw.zb_rate * 100).toFixed(0) + '%' : '--', '', raw.zb_rate < 0.25 ? 'down' : raw.zb_rate < 0.35 ? 'flat' : 'up'],
    ['最高连板', raw.height, '板', raw.height >= 4 ? 'up' : 'flat'],
    ['连板家数', raw.lb_count, '家', raw.lb_count >= 8 ? 'up' : 'flat'],
    ['昨日涨停指数', raw.zt_idx_pct != null ? fmtPct(raw.zt_idx_pct) : '--', '', (raw.zt_idx_pct ?? 0) >= 0 ? 'up' : 'down'],
    ['昨日连板指数', raw.lb_idx_pct != null ? fmtPct(raw.lb_idx_pct) : '--', '', (raw.lb_idx_pct ?? 0) >= 0 ? 'up' : 'down'],
    ['上涨占比', raw.up_ratio != null ? (raw.up_ratio * 100).toFixed(1) + '%' : '--', '', raw.up_ratio >= 0.6 ? 'up' : raw.up_ratio >= 0.4 ? 'flat' : 'down'],
    ['数据质量分', engine.confidence != null ? engine.confidence : '--', '', engine.confidence >= 80 ? 'down' : engine.confidence >= 60 ? 'flat' : 'up'],
    ['昨日涨停均涨', '<span id="ov-prem-avg" style="color:var(--flat)">--</span>', '', 'flat'],
  ];
  statsEl.innerHTML = S.map(([label, v, unit, cls]) => `
    <div class="stat" style="padding:9px 10px;background:var(--panel-2);border:1px solid var(--line);border-radius:10px">
      <div class="stat-label">${label}</div>
      <div class="num ${cls}" style="font-size:19px;font-weight:750">${v ?? '--'}${v != null && unit ? `<span style="font-size:11px;color:var(--text-3)">${unit}</span>` : ''}</div>
    </div>`).join('');

  // ---- 作战指令
  const adv = engine.advice || {};
  container.querySelector('#ov-position').textContent = adv.position || '--';
  const styleEl = container.querySelector('#ov-style');
  styleEl.innerHTML = `<span class="badge ${esc(engine.color || 'gray')}">${esc(adv.style || '--')}</span>`;
  container.querySelector('#ov-advice-desc').textContent = adv.plan || '--';
  container.querySelector('#ov-narrative').textContent = engine.narrative || '--';

  // ---- 宽度与资金
  const b = em.breadth || {};
  container.querySelector('#ov-turnover').textContent =
    raw.turnover_yi ? `两市成交 ${fmtBig(raw.turnover_yi * 1e8)}` : '';
  breadthChart(container.querySelector('#ov-breadth'), b.up || 0, b.flat || 0, b.down || 0);
  container.querySelector('#ov-up').textContent = b.up ?? '--';
  container.querySelector('#ov-flat').textContent = b.flat ?? '--';
  container.querySelector('#ov-down').textContent = b.down ?? '--';
  const flows = em.flows || {};
  if (flows.sh && flows.sz) {
    const rows = flows.sh.map((r, i) => ({
      date: r.date, main: r.main + (flows.sz[i] ? flows.sz[i].main : 0),
    }));
    flowChart(container.querySelector('#ov-flow'), rows.slice(-22));
  } else {
    container.querySelector('#ov-flow').innerHTML = '<div class="empty">主力资金数据暂不可用</div>';
  }

  // ---- 风险信号
  const flags = [...new Map((engine.flags || []).map(flag => [`${flag.type}|${flag.text}`, flag])).values()];
  // 收盘复盘提醒（快照已记录但今日还没写复盘）
  const closedNow = tradingState().state !== 'open';
  const hasTodaySnap = (em.history || []).some(s => s.date === em.date);
  const hasTodayJournal = loadJournal().some(j => j.date === em.date);
  if (closedNow && hasTodaySnap && !hasTodayJournal && !flags.some(flag => flag.text.includes('复盘还没写'))) {
    flags.push({ type: 'info', text: '📝 今日已收盘、情绪快照已记录，但复盘还没写——去研究页一键生成' });
  }
  container.querySelector('#ov-flags-n').textContent = flags.length ? flags.length + ' 条' : '';
  const warns = flags.filter(f => f.type === 'warn' || f.type === 'risk');
  const others = flags.filter(f => f.type !== 'warn' && f.type !== 'risk');
  const flagHtml = (list) => list.map(f => `<div class="flag ${esc(f.type)}"><span class="f-dot"></span><span>${esc(f.text)}</span></div>`).join('');
  container.querySelector('#ov-flags').innerHTML =
    (warns.length ? `<div style="font-size:11px;color:var(--text-3);margin-bottom:6px">风险预警</div>` + flagHtml(warns) : '') +
    (others.length ? `<div style="font-size:11px;color:var(--text-3);margin:8px 0 6px">信号观察</div>` + flagHtml(others) : '') ||
    '<div class="empty">今日无异常信号，按计划执行</div>';
}

/* ---- 板块雷达（涨幅/资金流） ---- */
async function renderSectors(container) {
  const el = container.querySelector('#ov-sectors');
  if (!el) return;
  if (sectorTab === 'flow') {
    const f = await api.sectorsFlow();
    const items = [
      ...(f.inflow || []).map(s => ({ name: s.name, v: s.flow_yi })),
      ...(f.outflow || []).map(s => ({ name: s.name, v: s.flow_yi })),
    ];
    if (items.length) {
      hbarChart(el,
        items.map(s => s.name),
        items.map(s => s.v),
        (label, v) => (v >= 0 ? UP : DOWN));
    } else {
      el.innerHTML = '<div class="empty">板块资金数据暂不可用</div>';
    }
  } else {
    const sectors = await api.sectors();
    if (sectors.length) {
      hbarChart(el,
        sectors.slice(0, 10).map(s => s.name),
        sectors.slice(0, 10).map(s => +s.pct.toFixed(2)),
        (label, v) => (v >= 0 ? UP : DOWN));
    }
  }
}

/* ---- 涨幅榜 & 行业（低频数据） ---- */
let premAtOv = 0;
export async function refreshSecondary(container) {
  if (!built) return;
  // 打板溢价均涨（低频）
  if (Date.now() - premAtOv > 120000) {
    premAtOv = Date.now();
    api.premium().then(p => {
      const el = container.querySelector('#ov-prem-avg');
      if (el && p.stats && p.stats.avg_pct != null) {
        el.textContent = (p.stats.avg_pct > 0 ? '+' : '') + p.stats.avg_pct + '%';
        el.className = '';
        el.style.color = p.stats.avg_pct >= 0 ? 'var(--up)' : 'var(--down)';
        const tile = el.closest('.stat');
        if (tile) tile.querySelector('.stat-label').title = `基准日 ${p.prev_date} 的涨停股今日平均表现`;
      }
    }).catch(() => {});
  }
  try {
    const rank = await api.rank('up');
    const tb = container.querySelector('#ov-rank');
    tb.innerHTML = rank.slice(0, 10).map((r, i) => `
      <tr data-code="${esc(r.code)}" data-name="${esc(r.name)}" tabindex="0" role="link" aria-label="查看${esc(r.name)}行情" style="cursor:pointer">
        <td class="c" style="color:var(--text-3)">${i + 1}</td>
        <td><div class="name-cell"><b>${esc(r.name)}</b><span class="code-sub">${r.code}</span></div></td>
        <td class="r num">${fmtPrice(r.price)}</td>
        <td class="r num up" style="font-weight:650">${fmtPct(r.pct)}</td>
        <td class="r num">${(r.turnover ?? 0).toFixed(2)}%</td>
        <td class="r num ${r.main_flow >= 0 ? 'up' : 'down'}">${fmtBig(r.main_flow)}</td>
      </tr>`).join('');
  } catch { /* 静默 */ }

  try {
    await renderSectors(container);
  } catch { /* 静默 */ }

  try {
    const pool = (await api.ladder('ZT')).pool || [];
    const agg = {};
    pool.forEach(it => { const k = it.hybk || '其他'; agg[k] = (agg[k] || 0) + 1; });
    const top = Object.entries(agg).sort((a, b) => b[1] - a[1]).slice(0, 4)
      .map(([k, v]) => `${k} ×${v}`);
    container.querySelector('#ov-themes').textContent = top.length ? top.join('　') : '今日暂无涨停';
  } catch { /* 静默 */ }
}
