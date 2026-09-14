/* 深脉 DeepPulse — 策略页（情绪周期策略引擎 · 复盘与日记） */

import { api } from '../api.js?v=2.5.14';
import { loadJournal, saveJournalEntry, deleteJournalEntry, bus, state, syncProfile } from '../store.js?v=2.5.14';
import { esc, toast, PHASE_COLORS, emptyState, downloadText } from '../util.js?v=2.5.14';
import { EMBEDDED, askDeepSeek, generateWithDeepSeek } from '../bridge.js?v=2.5.14';
import { validateResearchStep, setResearchWizardStep } from '../research-wizard.js?v=2.5.14';
import { researchTaskPresentation, researchTimeline } from '../research-presentation.js?v=2.5.14';

let built = false;
let lastEm = null;   // 最近一次情绪数据（导出复盘/日历用）
let calRender = null; // 复盘日历渲染句柄（refresh 时重绘）
let hypothesisData = null;
let researchMemoryData = null;
let researchWorkflowData = null;
let researchWorkflowPreview = null;
let activeWorkflowTemplate = null;
let activeWorkflowOrigin = null;
let researchSuggestionData = null;
let researchSuggestionsExpanded = false;
let activeResearchSuggestion = null;
let suggestionDraftBackup = null;
let pendingWorkflowFocus = '';
let activeWorkflowAttention = null;
let researchWatchPreview = null;
let researchWatchTarget = null;
let aiDutyPreview = null;
let aiDutyTarget = null;
let workflowDeletePreview = null;
let workflowDeleteTarget = null;
let selectedResearchId = '';
let researchListFilter = 'all';

const MATRIX = [
  { phase: '冰点期', color: 'blue', range: '0≤T<20', pos: '0-2成', tip: '低暴露场景 · 等修复证据' },
  { phase: '修复期', color: 'cyan', range: '20≤T<40', pos: '2-4成', tip: '验证场景 · 观察核心反馈' },
  { phase: '发酵期', color: 'amber', range: '40≤T<60', pos: '5-8成', tip: '扩散场景 · 核对主线持续性' },
  { phase: '高潮期', color: 'red', range: '60≤T<80', pos: '5-7成', tip: '分歧场景 · 核对兑现压力' },
  { phase: '亢奋期', color: 'violet', range: '80≤T≤100', pos: '≤3成', tip: '过热场景 · 观察退潮信号' },
];

const TEMPLATE = `【复盘模板 · 情绪周期版】
1. 今日温度与阶段：____°（冰点/修复/发酵/高潮/亢奋），与昨日相比：升温/降温 ____°
2. 核心数据：涨停__家、跌停__家、炸板率__%、最高__连板、昨日涨停指数__%
3. 主线题材：____（涨停最多的行业），龙头是谁，梯队是否完整？
4. 今日操作：买入/卖出/持有/空仓，是否符合当前阶段的标准打法？
5. 情绪归因：是什么事件或资金行为驱动了今天的情绪变化？
6. 明日验证：温度若升/若降，风险暴露假设如何变化？需验证哪些板块或标的？
`;

/** Harness 内优先使用当前会话生成并回填；独立版或 Harness 失败时使用本地大脑接口。 */
async function generateReviewBody(prompt, intent) {
  let harnessError = '';
  if (EMBEDDED) {
    const generated = await generateWithDeepSeek({ question: prompt, context: { intent } });
    if (generated && generated.ok && generated.reply) {
      return { reply: generated.reply.trim(), source: 'harness' };
    }
    harnessError = (generated && generated.error) || 'Harness 未返回正文';
  }

  try {
    const local = await api.chat([{ role: 'user', content: prompt }]);
    if (local && local.mode === 'llm' && local.reply) {
      return { reply: local.reply.trim(), source: 'local' };
    }
  } catch (error) {
    if (!harnessError) throw error;
  }
  throw new Error(harnessError || '尚未配置可用的 DeepSeek 大脑，请先在 Harness 打开会话或配置独立版 API');
}

export function init(container) {
  if (built) return;
  built = true;
  container.innerHTML = `
    <header class="research-page-head">
      <div><span class="proactive-kicker">从问题到结论</span><h2>把每次判断变成可追溯的研究</h2><p>默认先看研究任务；复盘和模型细节按需展开，不再堆在同一屏。</p></div>
      <button type="button" class="btn primary" id="st-new-research">新建研究</button>
    </header>
    <nav class="research-view-tabs" id="st-view-tabs" aria-label="研究视图">
      <button type="button" class="active" data-research-view="tasks">研究任务</button>
      <button type="button" data-research-view="review">复盘</button>
      <button type="button" data-research-view="advanced">查看依据与高级设置</button>
    </nav>
    <div class="grid g12 research-view-grid" data-active-view="tasks">
      <div class="card span-8 research-group research-advanced">
        <div class="card-head"><div class="card-title">今日情绪诊断</div><div class="card-sub" id="st-diag-date">--</div></div>
        <div id="st-diag"></div>
      </div>

      <div class="card span-4 research-group research-advanced">
        <div class="card-head"><div class="card-title">模型风险暴露矩阵</div><div class="card-sub">情景研究参考，不是用户仓位建议</div></div>
        <div class="pos-matrix" id="st-matrix"></div>
        <div style="margin-top:12px;font-size:11.5px;color:var(--text-3);line-height:1.8">
          数值区间仅描述模型在不同情绪阶段下的风险暴露假设；实际决策仍需结合个人约束、
          价格位置与反证条件，不由工作台替用户执行。
        </div>
      </div>

      <div class="card span-6 research-group research-advanced">
        <div class="card-head"><div class="card-title">风险清单</div><div class="card-sub">引擎自动扫描</div></div>
        <div id="st-risks"></div>
      </div>

      <div class="card span-6 research-group research-advanced">
        <div class="card-head"><div class="card-title">打分贡献榜</div><div class="card-sub">谁在推高/拖累情绪</div></div>
        <div id="st-contrib"></div>
      </div>

      <div class="card span-12 research-group research-advanced">
        <div class="card-head"><div class="card-title">⚙️ 引擎调教</div><div class="card-sub">先在草稿中预览温度影响，确认后才应用到引擎</div></div>
        <div class="tune-grid" id="st-tune"></div>
        <div style="margin-top:10px;display:flex;gap:8px;align-items:center">
          <button class="btn sm primary" id="st-tune-apply" disabled>应用权重</button>
          <button class="btn sm" id="st-tune-discard" disabled>放弃修改</button>
          <button class="btn sm ghost" id="st-tune-reset">载入默认草稿</button>
          <span style="font-size:11px;color:var(--text-3)" id="st-tune-hint"></span>
        </div>
      </div>

      <section class="card span-12 research-suggestion-inbox research-group research-tasks" aria-labelledby="st-suggestion-title">
        <div class="card-head research-suggestion-head">
          <div><div class="card-title" id="st-suggestion-title">📥 主动研究建议</div><div class="card-sub">基于你的明确关注与研究记录 · 默认只进入这里</div></div>
          <div class="research-suggestion-summary"><span id="st-suggestion-summary">正在整理…</span><button type="button" class="btn sm" id="st-suggestion-toggle" aria-expanded="false">查看</button><button type="button" class="btn sm ghost" id="st-suggestion-refresh">重新整理</button></div>
        </div>
        <p class="hypothesis-boundary">建议只提出值得验证的问题，不代表看多、看空或买卖判断。载入只填写草稿，不会访问来源、预览权限、创建或运行流程。</p>
        <div class="research-suggestion-layout" id="st-suggestion-layout" hidden>
          <div class="research-suggestion-list" id="st-suggestion-list"><div class="empty compact">正在读取主动研究建议…</div></div>
          <article class="research-suggestion-detail" id="st-suggestion-detail" tabindex="-1"><div class="empty compact">选择一条建议，查看它为什么出现、还缺什么证据。</div></article>
        </div>
      </section>

      <section class="card span-12 workflow-studio research-group research-tasks" aria-labelledby="st-workflow-title">
        <div class="card-head workflow-head">
          <div><div class="card-title" id="st-workflow-title">我的研究</div><div class="card-sub">围绕一个问题，查看事实、解释和下一步</div></div>
          <div class="workflow-summary" id="st-workflow-summary">正在读取…</div>
        </div>
        <details class="research-service-settings"><summary>后台 AI 连接与服务设置</summary><section class="ai-provider-banner" id="st-ai-provider-banner" data-state="loading" aria-live="polite"><div><b>后台 AI：正在读取连接状态…</b><p>Harness 会话不会被关闭页面后的 AI 值班使用。</p></div></section></details>
        <div class="workflow-origin-banner" id="st-wf-origin-banner" hidden></div>
        <div class="workflow-builder" id="st-workflow-builder" hidden>
          <form id="st-workflow-form" class="workflow-form" autocomplete="off">
            <ol class="research-wizard-progress" aria-label="创建研究进度"><li data-wizard-step="1" aria-current="step">1 研究什么</li><li data-wizard-step="2">2 用什么证据</li><li data-wizard-step="3">3 复盘与确认</li></ol>
            <section data-wizard-panel="1"><h3 tabindex="-1">你想验证什么？</h3>
            <div class="workflow-field workflow-title-field"><label for="st-wf-title">流程名称</label><input id="st-wf-title" maxlength="120" placeholder="例如：工业富联算力热点验证"></div>
            <div class="workflow-field"><label for="st-wf-target-type">研究对象</label><div class="workflow-inline"><select id="st-wf-target-type"><option value="stock">股票</option><option value="market">市场</option><option value="theme">主题</option><option value="custom">自定义</option></select><input id="st-wf-code" maxlength="6" inputmode="numeric" placeholder="601138"><input id="st-wf-name" maxlength="80" placeholder="工业富联"></div></div>
            <div class="workflow-field"><label for="st-wf-question">我想验证的问题</label><textarea id="st-wf-question" maxlength="1200" placeholder="例如：近期算力热点是否获得公司公告、行情结构和宏观背景的共同支持？"></textarea></div>
            </section>
            <section data-wizard-panel="2" hidden><h3 tabindex="-1">选择证据，不急着下结论</h3><p>现在只选择范围，不会读取来源；创建后仍由你手动运行。</p>
            <fieldset class="workflow-options" id="st-wf-sources" tabindex="-1"><legend>证据来源（创建后仍需手动执行）</legend>
              <label><input type="checkbox" name="wf-source" value="official_disclosures" checked><span><b>官方披露</b><small>巨潮公告原文</small></span></label>
              <label><input type="checkbox" name="wf-source" value="market_quote" checked><span><b>公开行情</b><small>通达信优先、双备援</small></span></label>
              <label><input type="checkbox" name="wf-source" value="tdx_local"><span><b>通达信复核</b><small>本机只读</small></span></label>
              <label><input type="checkbox" name="wf-source" value="akshare_macro" checked><span><b>AKShare</b><small>宏观与跨市场背景</small></span></label>
              <label><input type="checkbox" name="wf-source" value="event_news"><span><b>事件快讯</b><small>需已开启事件雷达</small></span></label>
            </fieldset>
            </section>
            <section data-wizard-panel="3" hidden><h3 tabindex="-1">什么时候回来复盘？</h3><p>持续值守与后台 AI 默认不开启，创建后可分别设置和授权。</p>
            <details class="research-output-options"><summary>高级：输出方式与模板</summary><fieldset class="workflow-options compact"><legend>输出方式</legend>
              <label><input type="checkbox" name="wf-output" value="dashboard_card" checked><span><b>研究卡片</b></span></label>
              <label><input type="checkbox" name="wf-output" value="review_note" checked><span><b>到期复盘</b></span></label>
              <label><input type="checkbox" name="wf-output" value="deepseek_brief" checked><span><b>DeepSeek 简报</b></span></label>
            </fieldset>
              <label>类型<select id="st-wf-kind"><option value="one_off">一次性任务</option><option value="template">可复用模板</option></select></label>
            </details>
            <div class="workflow-settings">
              <label>复盘窗口<select id="st-wf-days"><option value="1">1 个工作日</option><option value="3">3 个工作日</option><option value="5" selected>5 个工作日</option><option value="10">10 个工作日</option><option value="20">20 个工作日</option></select></label>
              <label class="workflow-check"><input type="checkbox" id="st-wf-reminder" checked><span>到期写入本机提醒</span></label>
            </div>
            </section>
            <p id="st-wizard-error" class="research-wizard-error" role="alert"></p>
            <div class="workflow-actions"><button type="button" class="btn" id="st-wizard-prev" hidden>上一步</button><button type="button" class="btn primary" id="st-wizard-next">下一步</button><button type="button" class="btn primary" id="st-wf-preview" hidden>预览范围与权限</button><button type="button" class="btn" id="st-wf-decompose">让 DeepSeek 帮我拆解</button><button type="button" class="btn ghost" id="st-wizard-close">收起，保留草稿</button><button type="button" class="btn ghost" id="st-wf-clear">清空并收起</button></div>
            <div class="workflow-ai-suggestion" id="st-wf-suggestion" hidden></div>
          </form>
          <div class="workflow-preview" id="st-wf-preview-panel"><div class="empty compact">填写研究问题后先预览。这里会显示执行步骤、数据源状态和每项待确认权限。</div></div>
        </div>
        <nav class="research-list-filters" id="st-research-filters" aria-label="研究状态筛选"></nav>
        <div class="workflow-list-head"><b>研究任务</b><span>读取完成不等于结论成立；打开任务查看依据</span></div>
        <div id="st-workflow-list"><div class="empty">正在读取研究流程…</div></div>
      </section>

      <dialog class="research-watch-dialog" id="st-watch-dialog" aria-labelledby="st-watch-dialog-title">
        <div class="research-watch-dialog-head"><div><h2 id="st-watch-dialog-title">开启研究值守</h2><p>仅重复读取这条流程已经确认的来源；无实质变化不提醒。</p></div><button type="button" class="icon-btn" data-watch-close aria-label="关闭研究值守设置">×</button></div>
        <div class="research-watch-dialog-body">
          <div class="research-watch-scope" id="st-watch-scope"></div>
          <div class="research-watch-settings">
            <label>检查频率<select id="st-watch-frequency"><option value="close">每个交易日收盘后</option><option value="daily">每个工作日一次</option></select></label>
            <label>自动结束日期<input type="date" id="st-watch-expires"></label>
            <label>变化提醒<select id="st-watch-delivery"><option value="center_only">只进入提醒中心</option><option value="digest">摘要并按已授权终端送达</option></select></label>
          </div>
          <p class="research-watch-boundary">值守默认关闭，按流程单独授权；不会新增来源、自动调用 DeepSeek、判断利好利空、修改研究结论或连接交易账户。</p>
          <div class="research-watch-preview" id="st-watch-preview"><div class="empty compact">先预览持续访问范围和到期时间，再逐项确认。</div></div>
        </div>
        <div class="research-watch-dialog-actions"><button type="button" class="btn ghost" data-watch-close>取消</button><button type="button" class="btn primary" id="st-watch-preview-btn">预览值守权限</button></div>
      </dialog>

      <dialog class="research-watch-dialog" id="st-ai-duty-dialog" aria-labelledby="st-ai-duty-title">
        <div class="research-watch-dialog-head"><div><h2 id="st-ai-duty-title" tabindex="-1">开启 AI 研判值班</h2><p>这是研究值守之外的独立、限额、可撤销授权。</p></div><button type="button" class="icon-btn" data-ai-duty-close aria-label="关闭 AI 值班设置">×</button></div>
        <div class="research-watch-dialog-body">
          <div class="research-watch-scope" id="st-ai-duty-scope"></div>
          <div class="research-watch-settings">
            <label>每日最多调用<input value="1 次 / 北京时间日" disabled></label>
            <label>单次输出上限<input value="900 tokens" disabled></label>
            <label>自动结束日期<input type="date" id="st-ai-duty-expires"></label>
          </div>
          <p class="research-watch-boundary">只在新增官方披露后整理已冻结证据。不会使用 Harness 会话、增加来源、形成事实或结论、修改研究记忆、完成流程或执行交易。</p>
          <div class="research-watch-preview" id="st-ai-duty-preview"><div class="empty compact">先预览模型、外发范围、预算和到期日，再逐项确认。</div></div>
        </div>
        <div class="research-watch-dialog-actions"><button type="button" class="btn ghost" data-ai-duty-close>取消</button><button type="button" class="btn primary" id="st-ai-duty-preview-btn">预览 AI 值班权限</button></div>
      </dialog>

      <dialog class="research-watch-dialog workflow-delete-dialog" id="st-workflow-delete-dialog" aria-labelledby="st-workflow-delete-title">
        <div class="research-watch-dialog-head"><div><h2 id="st-workflow-delete-title" tabindex="-1">删除研究流程</h2><p>先核对将被清理的内容，再进行永久删除。</p></div><button type="button" class="icon-btn" data-workflow-delete-close aria-label="关闭删除确认">×</button></div>
        <div class="research-watch-dialog-body" id="st-workflow-delete-body"><div class="empty compact">正在核对关联记录…</div></div>
        <div class="research-watch-dialog-actions"><button type="button" class="btn ghost" data-workflow-delete-close>取消</button><button type="button" class="btn danger" id="st-workflow-delete-confirm" disabled>永久删除</button></div>
      </dialog>

      <details class="card span-12 hypothesis-lab research-group research-tasks" aria-labelledby="st-hyp-title"><summary>独立事件观察与历史假设</summary><p>这些记录尚未与具体研究任务关联，不会按股票名称自动并入研究结论。</p>
        <div class="card-head">
          <div><div class="card-title" id="st-hyp-title">🧪 研究假设</div><div class="card-sub">保存当时判断 · 预设反证 · 到期主动复盘</div></div>
          <div class="hypothesis-summary" id="st-hyp-summary">正在读取…</div>
        </div>
        <p class="hypothesis-boundary">假设保存后不会随行情自动改写。到期提醒只检查本机时间，不会扩大事件数据授权；最终结论必须由你确认。</p>
        <div id="st-hyp-list"><div class="empty">正在读取研究假设…</div></div>
      </details>

      <section class="card span-12 research-memory-lab research-group research-review" aria-labelledby="st-memory-title">
        <div class="card-head research-memory-head">
          <div><div class="card-title" id="st-memory-title">🧠 研究记忆</div><div class="card-sub">只回看你明确确认的结论 · 相似结构提醒可随时关闭</div></div>
          <label class="memory-switch"><input type="checkbox" id="st-memory-enabled"><span>在新任务中提示相似经验</span></label>
        </div>
        <div class="research-memory-summary" id="st-memory-summary">正在读取…</div>
        <div class="research-memory-patterns" id="st-memory-patterns"></div>
        <div id="st-memory-list"><div class="empty">正在整理研究记忆…</div></div>
        <p class="hypothesis-boundary" id="st-memory-boundary">不统计交易胜率，不根据收益倒推因果，不会自动修改策略。</p>
      </section>

      <div class="card span-12 research-group research-review">
        <div class="card-head"><div class="card-title">📅 复盘日历</div><div class="card-sub">格子色=当日情绪阶段 · 📔=已写复盘 · 点击任意日期补写</div></div>
        <div class="grid g2">
          <div>
            <div class="cal-nav">
              <button class="btn sm ghost" id="st-cal-prev">‹ 上月</button>
              <span class="cal-title" id="st-cal-title">--</span>
              <button class="btn sm ghost" id="st-cal-next">下月 ›</button>
            </div>
            <div class="cal-grid" id="st-cal"></div>
          </div>
          <div class="cal-panel" id="st-cal-panel">
            <div class="cal-panel-head">
              <span id="st-cal-day-label">选择一天</span>
              <span id="st-cal-day-badge"></span>
            </div>
            <textarea id="st-cal-text" placeholder="该日的复盘内容…"></textarea>
            <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
              <button class="btn sm primary" id="st-cal-save">保存</button>
              <button class="btn sm" id="st-cal-ai">🤖 AI 生成该日复盘</button>
              <button class="btn sm ghost" id="st-cal-del">删除</button>
            </div>
            <div style="font-size:11px;color:var(--text-3);margin-top:8px;line-height:1.7" id="st-cal-note">
              复盘日历把「情绪周期 × 你的复盘」织在一起：格子颜色取自每日情绪快照，📔 标记你写过的日子。
            </div>
          </div>
        </div>
      </div>

      <div class="card span-12 research-group research-review">
        <div class="card-head"><div class="card-title">复盘与情绪日记</div><div class="card-sub">我的记忆 · 保存在本机并跨端共享</div></div>
        <div class="grid g2">
          <div class="journal-box">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;flex-wrap:wrap">
              <span style="font-size:12px;color:var(--text-2)" id="st-jdate">今日复盘</span>
              <div style="display:flex;gap:8px">
                <button class="btn sm" id="st-ai-review">🤖 让 DeepSeek 生成复盘</button>
                <button class="btn sm" id="st-export-md">📤 导出 Markdown</button>
                <button class="btn sm primary" id="st-save">保存日记</button>
              </div>
            </div>
            <textarea id="st-jtext" placeholder="写下今天的复盘…"></textarea>
          </div>
          <div id="st-jlist" style="max-height:300px;overflow-y:auto"></div>
        </div>
      </div>
    </div>
  `;

  const viewGrid = container.querySelector('.research-view-grid');
  const setResearchView = view => {
    const next = ['tasks', 'review', 'advanced'].includes(view) ? view : 'tasks';
    viewGrid.dataset.activeView = next;
    container.querySelectorAll('#st-view-tabs [data-research-view]').forEach(button => {
      const active = button.dataset.researchView === next;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
    });
    localStorage.setItem('dp_research_view_v2', next);
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  };
  container.querySelector('#st-view-tabs').addEventListener('click', e => {
    const button = e.target.closest('[data-research-view]');
    if (button) setResearchView(button.dataset.researchView);
  });
  container.querySelector('#st-new-research').addEventListener('click', () => {
    setResearchView('tasks');
    container.querySelector('#st-workflow-builder').hidden = false;
    setResearchWizardStep(container, Number(container.querySelector('#st-workflow-form').dataset.step) || 1);
    container.querySelector('.workflow-studio')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setResearchWizardStep(container, Number(container.querySelector('#st-workflow-form').dataset.step) || 1, true);
  });
  document.addEventListener('research-view-open', e => setResearchView(e.detail?.view));
  setResearchView(localStorage.getItem('dp_research_view_v2') || 'tasks');

  container.querySelector('#st-matrix').innerHTML = MATRIX.map(m => `
    <div class="pos-cell" data-phase="${m.phase}">
      <div class="pc-phase" style="color:${PHASE_COLORS[m.color]}">${m.phase}</div>
      <div class="pc-range num" style="color:${PHASE_COLORS[m.color]}">${m.pos}</div>
      <div class="pc-temp">${m.range}</div>
      <div class="pc-temp">${esc(m.tip)}</div>
    </div>`).join('');

  const jd = todayStr();
  container.querySelector('#st-jdate').textContent = jd + ' 复盘';
  const todayEntry = loadJournal().find(e => e.date === jd);
  container.querySelector('#st-jtext').value = todayEntry ? todayEntry.text : TEMPLATE;

  container.querySelector('#st-save').addEventListener('click', () => {
    const text = container.querySelector('#st-jtext').value.trim();
    if (!text) { toast('先写点什么再保存', 'err'); return; }
    saveJournalEntry(jd, text);
    renderJournal(container);
    toast('已存入我的情绪日记');
  });

  // 导出复盘 Markdown（引擎数据 + 风险 + 日记合订）
  container.querySelector('#st-export-md').addEventListener('click', async () => {
    let em = lastEm;
    if (!em) { try { em = await api.emotion(); } catch { /* 忽略 */ } }
    if (!em || !em.engine) { toast('暂无情绪数据，稍后再试', 'err'); return; }
    const en = em.engine || {};
    const raw = en.raw || {};
    const date = em.date || todayStr();
    const journal = loadJournal().find(e => e.date === date);
    const lines = [
      `# 深脉复盘 · ${date}`,
      '',
      '## 情绪概况',
      `- 情绪温度 **${en.temp ?? '--'}°**（${en.phase ?? '--'}）`,
      `- 涨停 ${raw.zt ?? '--'} 家 · 跌停 ${raw.dt ?? '--'} 家 · 炸板率 ${raw.zb_rate != null ? (raw.zb_rate * 100).toFixed(1) : '--'}%`,
      `- 最高 ${raw.height ?? '--'} 连板 · 连板 ${raw.lb_count ?? '--'} 家`,
      `- 昨日涨停指数 ${raw.zt_idx_pct != null ? raw.zt_idx_pct.toFixed(2) : '--'}% · 昨日连板指数 ${raw.lb_idx_pct != null ? raw.lb_idx_pct.toFixed(2) : '--'}%`,
      `- 涨跌 ${raw.up ?? '--'} : ${raw.down ?? '--'} · 成交 ${raw.turnover_yi ?? '--'} 亿 · 主力净流入 ${raw.flow_yi != null ? raw.flow_yi.toFixed(1) : '--'} 亿`,
      '',
      '## 引擎诊断',
      (en.narrative || '').replace(/<br>/g, '\n'),
      '',
      '## 风险清单',
      ...((en.risks || []).map(r => `- ${r}`)),
      '',
      '## 我的复盘',
      journal ? journal.text : '（当日未写日记）',
      '',
      '> 由深脉 DeepPulse 自动整理 · 仅供研究参考，不构成投资建议',
    ];
    downloadText(`深脉复盘_${date}.md`, lines.join('\n'), 'text/markdown');
    toast('复盘已导出');
  });

  // 让 DeepSeek 生成复盘（基于今日市场上下文 + 引擎数据）
  container.querySelector('#st-ai-review').addEventListener('click', async () => {
    const btn = container.querySelector('#st-ai-review');
    const box = container.querySelector('#st-jtext');
    btn.disabled = true;
    const prev = btn.textContent;
    btn.textContent = '生成中，完成后自动回填…';
    try {
      const PROMPT = '请基于今日市场上下文，为我生成一份结构化的 A 股情绪周期复盘，包含：'
        + '①今日情绪概况（温度/阶段/关键数据）②主线与梯队 ③风险点 ④明日策略与仓位。'
        + '用 Markdown，300 字以内，直接输出复盘正文。';
      const generated = await generateReviewBody(PROMPT, 'strategy-today-review-fill');
      box.value = generated.reply;
      toast(generated.source === 'harness'
        ? 'DeepSeek 已回填复盘，检查后可保存'
        : '复盘已由独立版大脑生成，检查后可保存');
    } catch (e) {
      toast('生成失败：' + e.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
    }
  });

  container.querySelector('#st-jlist').addEventListener('click', e => {
    const btn = e.target.closest('[data-del]');
    if (btn) {
      deleteJournalEntry(btn.dataset.date);
      renderJournal(container);
      toast('已删除该日记');
    }
  });

  // 引擎调教：草稿预览 → 明确应用，避免误触后立即改变全局引擎。
  const tuneEl = container.querySelector('#st-tune');
  const tuneHint = container.querySelector('#st-tune-hint');
  const applyBtn = container.querySelector('#st-tune-apply');
  const discardBtn = container.querySelector('#st-tune-discard');
  const INDICATOR_NAMES = {
    zt: '涨停家数', dt: '跌停家数', zb: '炸板率', height: '最高连板', lb_count: '连板家数',
    zt_idx: '昨日涨停指数', lb_idx: '昨日连板指数', breadth: '上涨家数占比',
    volume: '量能比(20日)', flow: '主力净流入', trend: '上证vs MA20',
  };
  let tuneData = null;
  const isTuneDirty = () => tuneData && tuneData.order.some(k =>
    Math.abs((tuneData.draft[k] ?? 0) - (tuneData.active[k] ?? 0)) > 0.001);
  const previewTemperature = () => {
    const signals = (lastEm && lastEm.engine && lastEm.engine.signals) || [];
    let weighted = 0;
    let totalWeight = 0;
    signals.forEach(signal => {
      const key = signal.key;
      const score = Number(signal.score);
      const weight = Number(tuneData && tuneData.draft[key]);
      if ((signal.avail === false || signal.available === false) || !Number.isFinite(score) || !Number.isFinite(weight) || weight <= 0) return;
      weighted += score * weight;
      totalWeight += weight;
    });
    if (!totalWeight) return null;
    return Math.max(0, Math.min(100, 50 + 2.5 * weighted / totalWeight));
  };
  const updateTuneState = () => {
    const dirty = isTuneDirty();
    applyBtn.disabled = !dirty;
    discardBtn.disabled = !dirty;
    const preview = previewTemperature();
    const current = lastEm && lastEm.engine && lastEm.engine.temp;
    tuneHint.textContent = dirty
      ? `草稿预览：${preview == null ? '--' : preview.toFixed(1)}°（当前 ${current ?? '--'}°），尚未应用`
      : '当前为已应用权重';
  };
  const renderTune = () => {
    if (!tuneData) { tuneEl.innerHTML = '<div class="empty" style="padding:14px">权重数据加载中…</div>'; return; }
    const { draft, defaults, order } = tuneData;
    tuneEl.innerHTML = order.map(k => {
      const w = draft[k] ?? defaults[k];
      const d = defaults[k];
      const changed = Math.abs(w - d) > 0.001;
      return `<div class="tune-row ${changed ? 'changed' : ''}">
        <span class="tr-name">${esc(INDICATOR_NAMES[k] || k)}</span>
        <input type="range" min="0" max="3" step="0.1" value="${w}" data-key="${k}" class="tr-slider">
        <span class="tr-val num">${w.toFixed(1)}</span>
        <span class="tr-default">默认 ${d.toFixed(1)}</span>
      </div>`;
    }).join('');
    updateTuneState();
  };
  tuneEl.addEventListener('input', e => {
    const slider = e.target.closest('.tr-slider');
    if (!slider || !tuneData) return;
    const k = slider.dataset.key;
    tuneData.draft[k] = parseFloat(slider.value);
    slider.closest('.tune-row').querySelector('.tr-val').textContent = slider.value;
    slider.closest('.tune-row').classList.toggle('changed', Math.abs(parseFloat(slider.value) - tuneData.defaults[k]) > 0.001);
    updateTuneState();
  });
  applyBtn.addEventListener('click', async () => {
    try {
      applyBtn.disabled = true;
      await api.saveWeights(tuneData.draft);
      tuneData.active = { ...tuneData.draft };
      renderTune();
      tuneHint.textContent = '✓ 权重已应用；刷新数据后可查看正式温度';
    } catch (e) { tuneHint.textContent = '应用失败：' + e.message; updateTuneState(); }
  });
  discardBtn.addEventListener('click', () => {
    tuneData.draft = { ...tuneData.active };
    renderTune();
  });
  container.querySelector('#st-tune-reset').addEventListener('click', () => {
    tuneData.draft = { ...tuneData.defaults };
    renderTune();
  });
  api.weights().then(d => {
    tuneData = { ...d, active: { ...d.weights }, draft: { ...d.weights } };
    renderTune();
  }).catch(() => {
    tuneEl.innerHTML = '<div class="empty" style="padding:14px">权重接口暂不可用</div>';
  });

  const workflowForm = container.querySelector('#st-workflow-form');
  setResearchWizardStep(container, 1);
  const validateWizard = step => {
    const error = validateResearchStep(workflowDraft(container), step);
    if (!error) return true;
    setResearchWizardStep(container, step);
    container.querySelector('#st-wizard-error').textContent = error.message;
    container.querySelector(`#${error.field}`)?.focus();
    return false;
  };
  container.querySelector('#st-wizard-next').addEventListener('click', () => {
    const step = Number(workflowForm.dataset.step);
    if (validateWizard(step)) setResearchWizardStep(container, step + 1, true);
  });
  container.querySelector('#st-wizard-prev').addEventListener('click', () => setResearchWizardStep(container, Number(workflowForm.dataset.step) - 1, true));
  container.querySelector('#st-wizard-close').addEventListener('click', () => {
    container.querySelector('#st-workflow-builder').hidden = true;
    container.querySelector('#st-new-research').focus();
  });
  workflowForm.addEventListener('submit', e => e.preventDefault());
  container.querySelector('#st-research-filters').addEventListener('click', e => {
    const button = e.target.closest('[data-research-filter]');
    if (!button) return;
    researchListFilter = button.dataset.researchFilter;
    selectedResearchId = '';
    renderResearchWorkflows(container);
  });
  container.querySelector('#st-ai-provider-banner').addEventListener('click', e => {
    const button = e.target.closest('[data-open-ai-provider]');
    if (button) document.dispatchEvent(new CustomEvent('ai-provider-open', { detail: { trigger: button } }));
  });
  document.addEventListener('ai-provider-status', () => refreshResearchWorkflows(container));
  const workflowPreviewPanel = container.querySelector('#st-wf-preview-panel');
  container.querySelector('#st-suggestion-refresh').addEventListener('click', async e => {
    const button = e.currentTarget;
    button.disabled = true;
    try {
      const result = await api.mutateResearchSuggestion('refresh');
      researchSuggestionData = result.suggestions;
      state.researchSuggestions = researchSuggestionData;
      renderResearchSuggestions(container);
      toast('主动研究建议已按当前记录重新整理');
    } catch (error) { toast(error.message || '研究建议整理失败', 'err'); }
    finally { button.disabled = false; }
  });
  container.querySelector('#st-suggestion-toggle').addEventListener('click', e => {
    researchSuggestionsExpanded = !researchSuggestionsExpanded;
    e.currentTarget.setAttribute('aria-expanded', String(researchSuggestionsExpanded));
    e.currentTarget.textContent = researchSuggestionsExpanded ? '收起' : '查看';
    renderResearchSuggestions(container);
  });
  container.querySelector('#st-suggestion-list').addEventListener('click', e => {
    const button = e.target.closest('[data-suggestion-id]');
    if (!button) return;
    renderResearchSuggestionDetail(container, button.dataset.suggestionId);
  });
  container.querySelector('#st-suggestion-detail').addEventListener('click', async e => {
    const button = e.target.closest('[data-suggestion-action]');
    if (!button) return;
    const suggestionId = button.dataset.suggestionId;
    const action = button.dataset.suggestionAction;
    button.disabled = true;
    try {
      if (action === 'prepare') {
        const result = await api.mutateResearchSuggestion('prepare', { suggestionId });
        applyPreparedSuggestion(container, result);
        toast('建议已载入草稿；尚未预览、授权、创建或执行');
        return;
      }
      if (action === 'open-workflow') {
        focusResearchWorkflow(container, button.dataset.workflowId);
        return;
      }
      const result = await api.mutateResearchSuggestion(action, { suggestionId });
      researchSuggestionData = result.suggestions;
      state.researchSuggestions = researchSuggestionData;
      renderResearchSuggestions(container);
      toast(action === 'dismiss' ? '这条建议已忽略，7 天后若依据仍存在可再次出现' : '建议已恢复到待处理');
    } catch (error) { toast(error.message || '研究建议操作失败', 'err'); }
    finally { button.disabled = false; }
  });
  container.querySelector('#st-wf-origin-banner').addEventListener('click', e => {
    if (!e.target.closest('[data-suggestion-undo]') || !suggestionDraftBackup) return;
    fillSuggestionDraft(container, suggestionDraftBackup);
    suggestionDraftBackup = null;
    activeResearchSuggestion = null;
    researchWorkflowPreview = null;
    renderWorkflowPreview(container);
    renderWorkflowOrigin(container);
    toast('已恢复载入建议前的研究草稿');
  });
  workflowForm.addEventListener('input', e => {
    if (researchWorkflowPreview) {
      researchWorkflowPreview = null;
      renderWorkflowPreview(container);
      toast('草稿已修改，请重新预览范围与权限');
    }
    if (activeResearchSuggestion) {
      activeResearchSuggestion = null;
      renderWorkflowOrigin(container, true);
    }
  });
  const syncWorkflowTargetFields = () => {
    const stock = container.querySelector('#st-wf-target-type').value === 'stock';
    const code = container.querySelector('#st-wf-code');
    code.disabled = !stock;
    code.placeholder = stock ? '601138' : '非股票对象无需代码';
  };
  container.querySelector('#st-wf-target-type').addEventListener('change', syncWorkflowTargetFields);
  ['#st-wf-code', '#st-wf-name'].forEach(selector => {
    container.querySelector(selector).addEventListener('input', () => renderWorkflowTemplateParameters(container));
  });
  ['#st-wf-title', '#st-wf-question'].forEach(selector => {
    container.querySelector(selector).addEventListener('input', () => { activeWorkflowTemplate = null; });
  });
  syncWorkflowTargetFields();
  container.querySelector('#st-wf-preview').addEventListener('click', async e => {
    if (![1, 2, 3].every(validateWizard)) return;
    const button = e.currentTarget;
    button.disabled = true;
    try {
      const result = await api.mutateResearchWorkflow('preview', {
        draft: workflowDraft(container), suggestionId: activeResearchSuggestion?.id || '',
      });
      researchWorkflowPreview = result.preview;
      if (result.suggestions) {
        researchSuggestionData = result.suggestions;
        state.researchSuggestions = researchSuggestionData;
        activeResearchSuggestion = (researchSuggestionData.items || [])
          .find(row => row.id === activeResearchSuggestion?.id) || activeResearchSuggestion;
        renderResearchSuggestions(container);
        renderWorkflowOrigin(container);
      }
      renderWorkflowPreview(container);
      toast(researchWorkflowPreview.ready ? '流程预览已生成；请逐项确认权限' : '请先解决预览中的缺失项', researchWorkflowPreview.ready ? 'ok' : 'err');
    } catch (error) {
      toast(error.message || '流程预览失败', 'err');
    } finally { button.disabled = false; }
  });
  container.querySelector('#st-wf-decompose').addEventListener('click', async e => {
    const button = e.currentTarget;
    const suggestion = container.querySelector('#st-wf-suggestion');
    const draft = workflowDraft(container);
    if ((draft.question || '').trim().length < 4) { toast('先写下想验证的问题', 'err'); return; }
    button.disabled = true;
    const previous = button.textContent;
    button.textContent = 'DeepSeek 正在拆解…';
    try {
      const prompt = '请把下面的研究草稿拆成 3-5 个可验证子问题，并指出每个子问题需要什么证据、哪些结论不能从现有来源推出。只提供建议，不要替用户新增来源、确认权限、创建提醒或给出买卖指令。草稿：' + JSON.stringify(draft);
      const generated = await generateReviewBody(prompt, 'research-workflow-decompose');
      suggestion.hidden = false;
      suggestion.innerHTML = `<b>DeepSeek 拆解建议（不会自动改草稿）</b><pre>${esc(generated.reply)}</pre>`;
      toast('拆解建议已返回；你决定是否修改草稿');
    } catch (error) {
      toast('拆解失败：' + error.message, 'err');
    } finally { button.disabled = false; button.textContent = previous; }
  });
  container.querySelector('#st-wf-clear').addEventListener('click', () => {
    workflowForm.reset();
    container.querySelector('#st-wf-days').value = '5';
    container.querySelector('#st-wf-kind').value = 'one_off';
    researchWorkflowPreview = null;
    activeWorkflowTemplate = null;
    activeWorkflowOrigin = null;
    activeResearchSuggestion = null;
    suggestionDraftBackup = null;
    workflowPreviewPanel.innerHTML = '<div class="empty compact">草稿已清空。重新填写后再预览，不会影响已创建流程。</div>';
    container.querySelector('#st-wf-suggestion').hidden = true;
    renderWorkflowOrigin(container);
    syncWorkflowTargetFields();
    container.querySelector('#st-workflow-builder').hidden = true;
    setResearchWizardStep(container, 1);
  });
  workflowPreviewPanel.addEventListener('change', () => updateWorkflowConfirmState(container));
  workflowPreviewPanel.addEventListener('click', async e => {
    const button = e.target.closest('[data-workflow-confirm]');
    if (!button || !researchWorkflowPreview) return;
    const confirmations = [...workflowPreviewPanel.querySelectorAll('[data-wf-permission]:checked')].map(input => input.value);
    if (workflowPreviewPanel.querySelector('[data-wf-confirm-create]:checked')) confirmations.push('confirm:create');
    button.disabled = true;
    try {
      const result = await api.mutateResearchWorkflow('confirm', {
        draft: workflowDraft(container), previewId: researchWorkflowPreview.previewId,
        confirmations,
        originWorkflowId: activeWorkflowOrigin?.workflowId || '',
        originKind: activeWorkflowOrigin?.kind || '',
        suggestionId: activeResearchSuggestion?.id || '',
      });
      researchWorkflowData = result.workflows;
      state.researchWorkflows = researchWorkflowData;
      researchWorkflowPreview = null;
      activeWorkflowOrigin = null;
      activeResearchSuggestion = null;
      suggestionDraftBackup = null;
      if (result.suggestions) {
        researchSuggestionData = result.suggestions;
        state.researchSuggestions = researchSuggestionData;
        renderResearchSuggestions(container);
      }
      renderWorkflowOrigin(container);
      renderWorkflowPreview(container);
      container.querySelector('#st-workflow-builder').hidden = true;
      selectedResearchId = result.created.id;
      renderResearchWorkflows(container);
      bus.dispatchEvent(new CustomEvent('research-workflows', { detail: researchWorkflowData }));
      toast(result.created.kind === 'template' ? '研究模板已创建' : '研究流程已创建；来源尚未执行');
    } catch (error) {
      button.disabled = false;
      toast(error.message || '创建研究流程失败', 'err');
    }
  });
  container.querySelector('#st-workflow-list').addEventListener('change', e => {
    const checkbox = e.target.closest('[data-ai-draft-verify-check]');
    if (checkbox) checkbox.closest('.workflow-ai-verify')?.querySelector('[data-wf-action="ai_draft_verify"]')?.toggleAttribute('disabled', !checkbox.checked);
  });
  container.querySelector('#st-workflow-list').addEventListener('click', async e => {
    const open = e.target.closest('[data-research-open]');
    if (open) { focusResearchWorkflow(container, open.dataset.researchOpen); return; }
    if (e.target.closest('[data-research-back]')) {
      const previousId = selectedResearchId;
      selectedResearchId = '';
      renderResearchWorkflows(container);
      [...container.querySelectorAll('[data-research-open]')].find(button => button.dataset.researchOpen === previousId)?.focus();
      return;
    }
    const attentionButton = e.target.closest('[data-workflow-attention-action]');
    if (attentionButton && activeWorkflowAttention) {
      const action = attentionButton.dataset.workflowAttentionAction;
      if (action === 'return') {
        document.dispatchEvent(new CustomEvent('attention-open', {
          detail: { id: activeWorkflowAttention.groupId || activeWorkflowAttention.attentionId },
        }));
        return;
      }
      if (action === 'show-change') {
        revealWorkflowAttentionTarget(attentionButton.closest('.workflow-item'), activeWorkflowAttention.target);
        return;
      }
      attentionButton.disabled = true;
      try {
        const result = await api.mutateAttentionTriage(
          activeWorkflowAttention.groupId, action, null, 'strategy',
          activeWorkflowAttention.target?.fingerprint || '');
        const group = (result.triage?.groups || []).find(row => row.id === activeWorkflowAttention.groupId);
        activeWorkflowAttention = { ...activeWorkflowAttention, disposition: group?.disposition || activeWorkflowAttention.disposition };
        await syncProfile();
        renderWorkflowAttentionContext(container);
        bus.dispatchEvent(new CustomEvent('attention-disposition', {
          detail: { groupId: activeWorkflowAttention.groupId, disposition: activeWorkflowAttention.disposition, target: activeWorkflowAttention.target },
        }));
        toast(action === 'resolve' ? '已标记为处理完成' : action === 'reopen' ? '已重新打开处理' : '已进入处理中', 'ok');
      } catch (error) {
        attentionButton.disabled = false;
        toast(error.message || '处置状态未保存，请重试', 'err');
      }
      return;
    }
    const button = e.target.closest('[data-wf-action]');
    if (!button) return;
    const workflow = (researchWorkflowData?.items || []).find(row => row.id === button.dataset.wfId);
    if (!workflow) return;
    const action = button.dataset.wfAction;
    if (action === 'watch-setup') {
      openResearchWatchDialog(container, workflow);
      return;
    }
    if (action === 'ai-duty-setup') {
      if (researchWorkflowData?.aiDutyProvider?.ready !== true) {
        document.dispatchEvent(new CustomEvent('ai-provider-open', { detail: { trigger: button } }));
        return;
      }
      openAiDutyDialog(container, workflow);
      return;
    }
    if (action === 'watch-change') {
      const comparison = button.closest('.workflow-item')?.querySelector('.workflow-comparison');
      if (comparison) comparison.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (action === 'harness-research') {
      const card = workflow.latestRun?.resultCard || (workflow.runs || []).slice(-1)[0]?.resultCard;
      if (!card) {
        toast('请先执行一次研究流程，形成可交接的证据底稿', 'err');
        return;
      }
      const handoff = buildHarnessResearchHandoff(workflow, card);
      const question = harnessResearchPrompt(handoff);
      button.disabled = true;
      try {
        if (EMBEDDED) {
          const requestId = askDeepSeek({
            question,
            context: { intent: 'continue-research-with-tools', researchHandoff: handoff, researchWorkflow: workflow },
          });
          if (!requestId) throw new Error('Harness 未接收研究任务');
          toast('研究任务已交给 DeepSeek Harness；正在切回会话', 'ok', 5000);
        } else {
          await navigator.clipboard.writeText(question);
          toast('研究任务已复制，可粘贴到 DeepSeek Harness 继续查证', 'ok', 6000);
        }
      } catch (error) {
        toast(error.message || '研究任务交接失败', 'err', 7000);
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (action === 'ask') {
      if (researchWorkflowData?.aiDutyProvider?.ready !== true) {
        document.dispatchEvent(new CustomEvent('ai-provider-open', { detail: { trigger: button } }));
        toast('请先连接并验证 DeepSeek API；保存连接不会自动开启 AI 值班', 'err', 6000);
        return;
      }
      button.disabled = true;
      const oldText = button.textContent;
      button.textContent = 'DeepSeek 正在研判…';
      try {
        const requestId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
        const result = await api.mutateResearchWorkflow('ai_answer', { workflowId: workflow.id, requestId });
        researchWorkflowData = result.workflows;
        state.researchWorkflows = researchWorkflowData;
        renderResearchWorkflows(container);
        bus.dispatchEvent(new CustomEvent('research-workflows', { detail: researchWorkflowData }));
        if (result.job?.status !== 'completed_draft') {
          toast(result.job?.errorCode === 'invalid_output' ? 'DeepSeek 返回结构不完整，请重新生成' : 'DeepSeek 本次研判失败，请检查连接后重试', 'err', 7000);
          return;
        }
        requestAnimationFrame(() => {
          const draft = container.querySelector(`[data-ai-job-id="${CSS.escape(result.job.id)}"]`);
          draft?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
        });
        toast('AI 研判已生成在本卡中；请核对证据后再采用', 'ok', 6000);
      } catch (error) {
        button.disabled = false;
        button.textContent = oldText;
        toast(error.message || 'AI 研判生成失败', 'err', 7000);
      }
      return;
    }
    if (action === 'evidence') {
      button.closest('.workflow-item')?.querySelector('.research-methods')?.setAttribute('open', '');
      const timeline = button.closest('.workflow-item')?.querySelector('.workflow-evidence-timeline');
      const runDetail = button.closest('.workflow-item')?.querySelector('.workflow-run');
      if (runDetail) runDetail.open = true;
      if (timeline) {
        timeline.open = true;
        timeline.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
      }
      return;
    }
    if (action === 'copy') {
      fillWorkflowDraft(container, workflow, workflow.kind === 'template');
      researchWorkflowPreview = null;
      renderWorkflowPreview(container);
      container.querySelector('#st-workflow-title').scrollIntoView({ behavior: 'smooth', block: 'start' });
      toast(workflow.kind === 'template' ? '模板方法已载入；请填写新标的并重新预览授权，旧证据不会继承' : '已复制为新草稿；原流程不变');
      return;
    }
    if (action === 'delete') {
      openWorkflowDeleteDialog(container, workflow);
      return;
    }
    if (action === 'review-draft') {
      const card = workflow.latestRun?.resultCard || (workflow.runs || []).slice(-1)[0]?.resultCard;
      if (!card?.reviewDraft) return;
      const calendarText = container.querySelector('#st-cal-text');
      const journalText = container.querySelector('#st-jtext');
      if (calendarText) calendarText.value = card.reviewDraft;
      if (journalText) journalText.value = card.reviewDraft;
      setResearchView('review');
      container.querySelector('#st-cal-panel')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      toast('研究结果已填入复盘草稿；检查并点击保存后才会写入');
      return;
    }
    if (action === 'ai_draft_evidence') {
      try {
        const result = await api.mutateResearchWorkflow('ai_draft_evidence_open', { workflowId: workflow.id, jobId: button.dataset.jobId });
        researchWorkflowData = result.workflows; state.researchWorkflows = researchWorkflowData;
        renderResearchWorkflows(container);
      } catch (error) { toast(error.message || '证据查看回执未保存', 'err'); }
      const timeline = container.querySelector(`[data-workflow-id="${CSS.escape(workflow.id)}"] .workflow-evidence-timeline`);
      if (timeline) { const methods = timeline.closest('.research-methods'); if (methods) methods.open = true; timeline.open = true; timeline.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' }); }
      return;
    }
    if (action === 'ai_draft_verify') {
      button.disabled = true;
      try {
        const result = await api.mutateResearchWorkflow('ai_draft_verify', { workflowId: workflow.id, jobId: button.dataset.jobId });
        researchWorkflowData = result.workflows; state.researchWorkflows = researchWorkflowData; renderResearchWorkflows(container);
        toast('已记录人工核验；这仍是研究草稿，不会自动成为结论', 'ok');
      } catch (error) { button.disabled = false; toast(error.message || '人工核验回执未保存', 'err'); }
      return;
    }
    if (action === 'ai_draft_review') {
      const job = (workflow.aiDrafts || []).find(row => row.id === button.dataset.jobId);
      const verified = Boolean(job?.humanVerifiedAt);
      if (!verified && !window.confirm('这份 AI 草稿尚未完成人工核验。仍要填入未保存复盘草稿吗？内容不会自动保存为研究结论。')) return;
      const output = job?.output || {};
      const lines = ['[AI 草稿，待人工核验；尚未保存为复盘结论]', output.summary || '', '',
        '事实摘录（需核对原文）：', ...(output.facts || []).map(row => `- ${row}`), '',
        'AI 推断：', ...(output.inferences || []).map(row => `- ${row}`), '',
        '待补证与反证：', ...[...(output.gaps || []), ...(output.falsifiers || [])].map(row => `- ${row}`)];
      const text = lines.join('\n').trim();
      const calendarText = container.querySelector('#st-cal-text');
      const journalText = container.querySelector('#st-jtext');
      if (calendarText) calendarText.value = text;
      if (journalText) journalText.value = text;
      try {
        const result = await api.mutateResearchWorkflow('ai_draft_stage', { workflowId: workflow.id, jobId: button.dataset.jobId });
        researchWorkflowData = result.workflows; state.researchWorkflows = researchWorkflowData;
        renderResearchWorkflows(container);
      } catch (error) { toast(error.message || '草稿接力回执未保存', 'err'); }
      setResearchView('review');
      container.querySelector('#st-cal-panel')?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
      toast('AI 内容仅填入未保存草稿；核验后由你决定是否保存');
      return;
    }
    if (action === 'ai_duty_revoke' && !window.confirm('撤销后立即停止新调用；普通研究值守仍继续，历史草稿保留。确认撤销 AI 值班？')) return;
    button.disabled = true;
    const oldText = button.textContent;
    if (['run', 'watch_check'].includes(action)) button.textContent = '正在读取来源…';
    if (action === 'ai_duty_test') button.textContent = '正在排队测试…';
    try {
      const result = await api.mutateResearchWorkflow(action, { workflowId: workflow.id, jobId: button.dataset.jobId });
      researchWorkflowData = result.workflows;
      state.researchWorkflows = researchWorkflowData;
      renderResearchWorkflows(container);
      bus.dispatchEvent(new CustomEvent('research-workflows', { detail: researchWorkflowData }));
      if (action === 'run') {
        try {
          const cockpit = await api.researchCockpit();
          state.cockpit = cockpit;
          bus.dispatchEvent(new CustomEvent('research-cockpit', { detail: cockpit }));
        } catch {
          toast('研究结果已保存；鲸小财状态将在下次同步时更新', 'err', 6000);
        }
      }
      const notices = {
        run: '本次证据读取已记录；系统没有自动生成结论', pause: '流程已暂停', resume: '流程已继续',
        watch_check: result.published ? '检查完成：发现实质变化，已写入提醒中心' : '检查完成：没有实质变化，不会打扰你',
        watch_pause: '研究值守已暂停，来源授权仍保留', watch_resume: '研究值守已恢复',
        watch_stop: '研究值守已结束；重新开启需要再次预览授权', complete: '流程已完成',
        ai_duty_test: '连接与格式测试已排队；完成后会显示未核验草稿',
        ai_duty_pause: 'AI 值班已暂停；普通研究值守仍继续', ai_duty_resume: 'AI 值班已恢复',
        ai_duty_revoke: 'AI 值班已撤销；普通研究值守仍继续',
        ai_draft_dismiss: '已标记为不采用；不会据此学习偏好',
        ai_draft_restore: '已撤销“不采用”，草稿重新回到待核验状态',
      };
      toast(notices[action] || '研究流程已更新', result.published ? 'ok' : undefined);
    } catch (error) {
      button.disabled = false;
      button.textContent = oldText;
      toast(error.message || '研究流程操作失败', 'err');
    }
  });
  const watchDialog = container.querySelector('#st-watch-dialog');
  watchDialog.addEventListener('click', e => {
    if (e.target.closest('[data-watch-close]')) watchDialog.close();
  });
  watchDialog.addEventListener('close', () => {
    researchWatchPreview = null;
    researchWatchTarget = null;
  });
  ['#st-watch-frequency', '#st-watch-expires', '#st-watch-delivery'].forEach(selector => {
    container.querySelector(selector).addEventListener('change', () => {
      researchWatchPreview = null;
      renderResearchWatchPreview(container);
    });
  });
  container.querySelector('#st-watch-preview-btn').addEventListener('click', async e => {
    if (!researchWatchTarget) return;
    const button = e.currentTarget;
    button.disabled = true;
    try {
      const result = await api.mutateResearchWorkflow('watch_preview', {
        workflowId: researchWatchTarget.id, options: researchWatchOptions(container),
      });
      researchWatchPreview = result.preview;
      renderResearchWatchPreview(container);
    } catch (error) { toast(error.message || '值守权限预览失败', 'err'); }
    finally { button.disabled = false; }
  });
  container.querySelector('#st-watch-preview').addEventListener('change', () => updateResearchWatchConfirm(container));
  container.querySelector('#st-watch-preview').addEventListener('click', async e => {
    const button = e.target.closest('[data-watch-confirm]');
    if (!button || !researchWatchPreview || !researchWatchTarget) return;
    const permissions = [...container.querySelectorAll('[data-watch-permission]:checked')].map(input => input.value);
    if (container.querySelector('[data-watch-final]:checked')) permissions.push('confirm:watch');
    button.disabled = true;
    try {
      const result = await api.mutateResearchWorkflow('watch_confirm', {
        workflowId: researchWatchTarget.id, options: researchWatchOptions(container),
        previewId: researchWatchPreview.previewId, confirmations: permissions,
      });
      researchWorkflowData = result.workflows;
      state.researchWorkflows = researchWorkflowData;
      renderResearchWorkflows(container);
      watchDialog.close();
      toast('研究值守已开启；首次检查只建立基线，无变化不会提醒', 'ok');
    } catch (error) { button.disabled = false; toast(error.message || '开启研究值守失败', 'err'); }
  });
  const aiDutyDialog = container.querySelector('#st-ai-duty-dialog');
  aiDutyDialog.addEventListener('click', e => {
    if (e.target.closest('[data-ai-duty-close]')) aiDutyDialog.close();
  });
  aiDutyDialog.addEventListener('close', () => { aiDutyPreview = null; aiDutyTarget = null; });
  container.querySelector('#st-ai-duty-expires').addEventListener('change', () => {
    aiDutyPreview = null; renderAiDutyPreview(container);
  });
  container.querySelector('#st-ai-duty-preview-btn').addEventListener('click', async e => {
    if (!aiDutyTarget) return;
    const button = e.currentTarget;
    button.disabled = true;
    try {
      const result = await api.mutateResearchWorkflow('ai_duty_preview', {
        workflowId: aiDutyTarget.id, options: aiDutyOptions(container),
      });
      aiDutyPreview = result.preview;
      renderAiDutyPreview(container);
      container.querySelector('.research-watch-preview-head')?.focus?.({ preventScroll: true });
    } catch (error) { toast(error.message || 'AI 值班权限预览失败', 'err'); }
    finally { button.disabled = false; }
  });
  container.querySelector('#st-ai-duty-preview').addEventListener('change', () => updateAiDutyConfirm(container));
  container.querySelector('#st-ai-duty-preview').addEventListener('click', async e => {
    const button = e.target.closest('[data-ai-duty-confirm]');
    if (!button || !aiDutyPreview || !aiDutyTarget) return;
    const confirmations = [...container.querySelectorAll('[data-ai-duty-permission]:checked')].map(input => input.value);
    if (container.querySelector('[data-ai-duty-final]:checked')) confirmations.push('confirm:ai-duty');
    button.disabled = true;
    try {
      const result = await api.mutateResearchWorkflow('ai_duty_confirm', {
        workflowId: aiDutyTarget.id, options: aiDutyOptions(container),
        previewId: aiDutyPreview.previewId, expectedRevision: aiDutyPreview.profileRevision, confirmations,
      });
      researchWorkflowData = result.workflows;
      state.researchWorkflows = researchWorkflowData;
      renderResearchWorkflows(container);
      aiDutyDialog.close();
      toast('AI 研判值班已开启；仅新增官方披露会消耗额度', 'ok');
    } catch (error) { button.disabled = false; toast(error.message || '开启 AI 值班失败', 'err'); }
  });
  const deleteDialog = container.querySelector('#st-workflow-delete-dialog');
  deleteDialog.addEventListener('click', e => {
    if (e.target.closest('[data-workflow-delete-close]')) deleteDialog.close();
  });
  deleteDialog.addEventListener('close', () => {
    workflowDeletePreview = null;
    workflowDeleteTarget = null;
    container.querySelector('#st-workflow-delete-body').innerHTML = '<div class="empty compact">正在核对关联记录…</div>';
    container.querySelector('#st-workflow-delete-confirm').disabled = true;
  });
  container.querySelector('#st-workflow-delete-body').addEventListener('change', e => {
    if (e.target.matches('[data-workflow-delete-check]')) {
      container.querySelector('#st-workflow-delete-confirm').disabled = !e.target.checked;
    }
  });
  container.querySelector('#st-workflow-delete-confirm').addEventListener('click', async e => {
    if (!workflowDeletePreview || !workflowDeleteTarget) return;
    const button = e.currentTarget;
    button.disabled = true;
    button.textContent = '正在删除…';
    try {
      const result = await api.mutateResearchWorkflow('delete_confirm', {
        workflowId: workflowDeleteTarget.id,
        previewId: workflowDeletePreview.previewId,
        expectedRevision: workflowDeletePreview.profileRevision,
        confirmations: [workflowDeletePreview.confirmationId],
      });
      researchWorkflowData = result.workflows;
      state.researchWorkflows = researchWorkflowData;
      researchSuggestionData = result.suggestions || researchSuggestionData;
      state.researchSuggestions = researchSuggestionData;
      renderResearchWorkflows(container);
      renderResearchSuggestions(container);
      bus.dispatchEvent(new CustomEvent('research-workflows', { detail: researchWorkflowData }));
      deleteDialog.close();
      toast(result.deleted.kind === 'template' ? '研究模板已删除' : '研究流程及其关联记录已删除', 'ok');
    } catch (error) {
      button.disabled = false;
      button.textContent = '永久删除';
      toast(error.message || '删除研究流程失败', 'err');
    }
  });
  bus.addEventListener('research-workflows', e => {
    researchWorkflowData = e.detail;
    state.researchWorkflows = researchWorkflowData;
    renderResearchWorkflows(container);
  });
  bus.addEventListener('research-suggestions', e => {
    researchSuggestionData = e.detail;
    state.researchSuggestions = researchSuggestionData;
    renderResearchSuggestions(container);
  });
  document.addEventListener('research-suggestion-prepare', e => {
    if (e.detail?.suggestion && e.detail?.draft) {
      setResearchView('tasks');
      container.querySelector('#st-workflow-builder').hidden = false;
      applyPreparedSuggestion(container, e.detail);
    }
  });
  document.addEventListener('research-intent-preview', e => {
    const draft = e.detail?.draft;
    const preview = e.detail?.preview;
    if (!draft || !preview?.ready) {
      toast('研究预览已经变化，请重新告诉鲸小财你的目标', 'err');
      return;
    }
    setResearchView('tasks');
    activeResearchSuggestion = null;
    activeWorkflowOrigin = null;
    suggestionDraftBackup = null;
    container.querySelector('#st-workflow-builder').hidden = false;
    fillSuggestionDraft(container, draft);
    setResearchWizardStep(container, 3);
    researchWorkflowPreview = preview;
    renderWorkflowPreview(container);
    container.querySelector('#st-workflow-title')?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
    container.querySelector('[data-wizard-panel="3"] h3')?.focus({ preventScroll: true });
    toast(e.detail?.continuousRequested
      ? '已载入可编辑预览；持续守望仍需创建后另行确认'
      : '已载入可编辑预览；尚未创建或运行', 'ok');
  });
  document.addEventListener('research-workflow-open', async e => {
    setResearchView('tasks');
    let target = focusResearchWorkflow(container, e.detail?.workflowId, e.detail?.target);
    if (!target) {
      await refreshResearchWorkflows(container);
      target = focusResearchWorkflow(container, e.detail?.workflowId, e.detail?.target);
    }
    if (target && e.detail?.attentionId) {
      activeWorkflowAttention = {
        groupId: e.detail.groupId || e.detail.attentionId,
        attentionId: e.detail.attentionId,
        target: e.detail.target,
        disposition: e.detail.disposition,
      };
      renderWorkflowAttentionContext(container);
    }
    e.detail?.acknowledge?.(Boolean(target));
  });
  document.addEventListener('research-hypothesis-open', async e => {
    setResearchView('tasks');
    let target = focusResearchHypothesis(container, e.detail?.hypothesisId);
    if (!target) {
      await refreshHypotheses(container);
      target = focusResearchHypothesis(container, e.detail?.hypothesisId);
    }
    e.detail?.acknowledge?.(Boolean(target));
  });
  document.addEventListener('strategy-review-open', e => {
    const panel = container.querySelector('#st-cal-panel');
    if (panel) {
      panel.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
      container.querySelector('#st-cal-text')?.focus({ preventScroll: true });
    }
    e.detail?.acknowledge?.(Boolean(panel));
  });
  bus.addEventListener('attention-disposition', e => {
    if (!activeWorkflowAttention || e.detail?.groupId !== activeWorkflowAttention.groupId) return;
    activeWorkflowAttention = { ...activeWorkflowAttention, disposition: e.detail.disposition || activeWorkflowAttention.disposition };
    renderWorkflowAttentionContext(container);
  });
  refreshResearchWorkflows(container);
  refreshResearchSuggestions(container);

  container.querySelector('#st-hyp-list').addEventListener('click', async e => {
    const button = e.target.closest('[data-hyp-action]');
    if (!button) return;
    const hypothesis = (hypothesisData?.items || []).find(row => row.id === button.dataset.hypId);
    if (!hypothesis) return;
    const action = button.dataset.hypAction;
    if (action === 'ask') {
      document.dispatchEvent(new CustomEvent('ask-research-hypothesis', { detail: { hypothesis } }));
      return;
    }
    button.disabled = true;
    try {
      if (action === 'review') {
        const card = button.closest('.hypothesis-item');
        const outcome = card.querySelector('[data-hyp-outcome]').value;
        const note = card.querySelector('[data-hyp-note]').value.trim();
        const falsifierHits = [...card.querySelectorAll('[data-hyp-falsifier]:checked')].map(input => input.value);
        const dataGaps = card.querySelector('[data-hyp-gaps]').value.split(/[\n；]+/).map(value => value.trim()).filter(Boolean);
        if (!note) throw new Error('请先写下你观察到的证据或反证');
        const result = await api.mutateResearchHypothesis('review', { id: hypothesis.id, outcome, note, falsifierHits, dataGaps });
        hypothesisData = result.hypotheses;
        toast('复盘结论已保存；原始假设仍完整保留');
        await refreshResearchMemory(container);
      } else if (action === 'evidence') {
        const result = await api.mutateResearchHypothesis('refresh_evidence', { id: hypothesis.id });
        hypothesisData = result.hypotheses;
        toast(result.added ? `新增 ${result.added} 条候选证据` : '已更新证据时间线；系统不会自动修改结论');
      } else if (action === 'archive') {
        const result = await api.mutateResearchHypothesis('archive', { id: hypothesis.id });
        hypothesisData = result.hypotheses;
        toast('研究假设已归档');
      }
      renderHypotheses(container);
      bus.dispatchEvent(new CustomEvent('research-hypotheses', { detail: hypothesisData }));
    } catch (error) {
      button.disabled = false;
      toast(error.message || '研究假设操作失败', 'err');
    }
  });
  bus.addEventListener('research-hypotheses', e => {
    hypothesisData = e.detail;
    renderHypotheses(container);
  });
  refreshHypotheses(container);

  container.querySelector('#st-memory-enabled').addEventListener('change', async e => {
    e.target.disabled = true;
    try {
      const result = await api.mutateResearchMemory('set_enabled', { enabled: e.target.checked });
      researchMemoryData = result.memory;
      state.researchMemory = researchMemoryData;
      renderResearchMemory(container);
      bus.dispatchEvent(new CustomEvent('research-memory', { detail: researchMemoryData }));
      toast(e.target.checked ? '相似研究结构提醒已开启' : '相似研究结构提醒已关闭；历史记录仍保留');
    } catch (error) {
      e.target.checked = !e.target.checked;
      toast(error.message || '研究记忆设置失败', 'err');
    } finally { e.target.disabled = false; }
  });
  container.querySelector('#st-memory-list').addEventListener('click', async e => {
    const button = e.target.closest('[data-memory-action]');
    if (!button) return;
    const memory = (researchMemoryData?.items || []).find(row => row.id === button.dataset.memoryId);
    if (!memory) return;
    const action = button.dataset.memoryAction;
    if (action === 'ask') {
      document.dispatchEvent(new CustomEvent('ask-research-memory', { detail: { memory } }));
      return;
    }
    button.disabled = true;
    try {
      const payload = { memoryId: memory.id };
      if (action === 'update_lesson') {
        payload.lesson = button.closest('.research-memory-item').querySelector('[data-memory-lesson]').value.trim();
      }
      const result = await api.mutateResearchMemory(action, payload);
      researchMemoryData = result.memory;
      state.researchMemory = researchMemoryData;
      renderResearchMemory(container);
      bus.dispatchEvent(new CustomEvent('research-memory', { detail: researchMemoryData }));
      toast(action === 'hide' ? '这条记忆已隐藏；原始复盘仍保留' : action === 'restore' ? '研究记忆已恢复' : '方法改进已保存');
    } catch (error) {
      button.disabled = false;
      toast(error.message || '研究记忆操作失败', 'err');
    }
  });
  bus.addEventListener('research-memory', e => {
    researchMemoryData = e.detail;
    state.researchMemory = researchMemoryData;
    renderResearchMemory(container);
  });
  refreshResearchMemory(container);

  bus.addEventListener('journal', () => renderJournal(container));
  renderJournal(container);

  // ---- 复盘日历 ----
  const calEl = container.querySelector('#st-cal');
  const calTitle = container.querySelector('#st-cal-title');
  const calLabel = container.querySelector('#st-cal-day-label');
  const calBadge = container.querySelector('#st-cal-day-badge');
  const calText = container.querySelector('#st-cal-text');
  const calNote = container.querySelector('#st-cal-note');
  const calMonth = new Date();
  let selDate = jd;

  const renderCal = () => {
    const y = calMonth.getFullYear(), m = calMonth.getMonth();
    calTitle.textContent = `${y} 年 ${m + 1} 月`;
    const startDow = new Date(y, m, 1).getDay();
    const days = new Date(y, m + 1, 0).getDate();
    const snapByDate = {};
    ((lastEm && lastEm.history) || []).forEach(s => { snapByDate[s.date] = s; });
    const jByDate = {};
    loadJournal().forEach(j => { jByDate[j.date] = true; });
    const cells = [];
    for (let i = 0; i < startDow; i++) cells.push('<div class="cal-cell empty"></div>');
    for (let d = 1; d <= days; d++) {
      const dstr = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const snap = snapByDate[dstr];
      const cls = ['cal-cell'];
      if (snap && snap.color) cls.push('ph-' + snap.color);
      if (jByDate[dstr]) cls.push('has-journal');
      if (dstr === selDate) cls.push('sel');
      if (dstr === jd) cls.push('today');
      cells.push(`<div class="${cls.join(' ')}" data-date="${dstr}">
        <span class="cal-d">${d}</span>
        ${snap ? `<span class="cal-temp num">${snap.temp}°</span>` : ''}
        ${jByDate[dstr] ? '<span class="cal-dot">📔</span>' : ''}
      </div>`);
    }
    calEl.innerHTML = cells.join('');
    loadDayPanel();
  };
  const loadDayPanel = () => {
    const snapByDate = {};
    ((lastEm && lastEm.history) || []).forEach(s => { snapByDate[s.date] = s; });
    const snap = snapByDate[selDate];
    const entry = loadJournal().find(e => e.date === selDate);
    const dow = '日一二三四五六'[new Date(selDate + 'T00:00:00').getDay()];
    calLabel.textContent = `${selDate} 周${dow}`;
    calBadge.innerHTML = snap
      ? `<span class="badge ${esc(snap.color || 'gray')}">${snap.temp ?? '--'}° · ${esc(snap.phase || '--')}</span>`
      : '<span class="badge gray">无情绪快照</span>';
    calText.value = entry ? entry.text : '';
  };
  calEl.addEventListener('click', e => {
    const cell = e.target.closest('.cal-cell[data-date]');
    if (!cell) return;
    selDate = cell.dataset.date;
    renderCal();
  });
  container.querySelector('#st-cal-prev').addEventListener('click', () => {
    calMonth.setMonth(calMonth.getMonth() - 1);
    renderCal();
  });
  container.querySelector('#st-cal-next').addEventListener('click', () => {
    calMonth.setMonth(calMonth.getMonth() + 1);
    renderCal();
  });
  container.querySelector('#st-cal-save').addEventListener('click', () => {
    const text = calText.value.trim();
    if (!text) { toast('先写点什么再保存', 'err'); return; }
    saveJournalEntry(selDate, text);
    renderCal();
    toast(`已保存 ${selDate} 的复盘`);
  });
  container.querySelector('#st-cal-del').addEventListener('click', () => {
    deleteJournalEntry(selDate);
    calText.value = '';
    renderCal();
    toast('已删除该日复盘');
  });
  container.querySelector('#st-cal-ai').addEventListener('click', async () => {
    const btn = container.querySelector('#st-cal-ai');
    const snapByDate = {};
    ((lastEm && lastEm.history) || []).forEach(s => { snapByDate[s.date] = s; });
    const snap = snapByDate[selDate];
    if (!snap) { toast('该日无情绪快照（收盘后自动记录），无法生成', 'err'); return; }
    const r = snap.raw || {};
    btn.disabled = true;
    const prev = btn.textContent;
    btn.textContent = '生成中，完成后自动回填…';
    try {
      const prompt = `请基于以下 ${selDate} 的情绪快照数据，生成一份结构化的 A 股情绪周期复盘`
        + `（①概况 ②主线与梯队 ③风险 ④次日策略，Markdown，250字内，直接输出正文）：`
        + `温度 ${snap.temp}°（${snap.phase}），涨停 ${r.zt} 家，跌停 ${r.dt} 家，`
        + `炸板率 ${r.zb_rate != null ? (r.zb_rate * 100).toFixed(1) : '-'}%，最高 ${r.height} 连板，连板 ${r.lb_count} 家，`
        + `昨涨停指数 ${r.zt_idx_pct ?? '-'}%，昨连板指数 ${r.lb_idx_pct ?? '-'}%，`
        + `上涨 ${r.up} / 下跌 ${r.down}，成交 ${r.turnover_yi ?? '-'} 亿，主力净流入 ${r.flow_yi ?? '-'} 亿，`
        + `上证 vs MA20 ${r.trend_pct ?? '-'}%，研究仓位区间 ${(snap.advice || {}).position || '-'}`;
      const generated = await generateReviewBody(prompt, 'strategy-calendar-review-fill');
      calText.value = generated.reply;
      toast(generated.source === 'harness'
        ? 'DeepSeek 已回填该日复盘，检查后可保存'
        : '复盘已由独立版大脑生成，检查后可保存');
    } catch (e) {
      toast('生成失败：' + e.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
    }
  });
  calNote.textContent = '格子颜色 = 当日情绪阶段（蓝冰点/青修复/金发酵/红高潮/紫亢奋），📔 = 你写过的复盘。点击任意一天，可补写或让 DeepSeek 基于当日快照生成复盘；生成期间可查看会话，正文完整后会自动回填。';
  calRender = renderCal;
  renderCal();
}

function applyPreparedSuggestion(container, result) {
  if (!result?.suggestion || !result?.draft) return;
  suggestionDraftBackup = workflowDraft(container);
  fillSuggestionDraft(container, result.draft);
  activeResearchSuggestion = result.suggestion;
  if (result.suggestions) {
    researchSuggestionData = result.suggestions;
    state.researchSuggestions = researchSuggestionData;
    renderResearchSuggestions(container);
  }
  researchWorkflowPreview = null;
  renderWorkflowPreview(container);
  renderWorkflowOrigin(container);
  container.querySelector('#st-workflow-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  container.querySelector('#st-wf-title')?.focus({ preventScroll: true });
}

function fillSuggestionDraft(container, draft) {
  container.querySelector('#st-workflow-builder').hidden = false;
  setResearchWizardStep(container, 1);
  const value = draft || {};
  const target = value.target || {};
  activeWorkflowTemplate = null;
  activeWorkflowOrigin = null;
  container.querySelector('#st-wf-kind').value = value.kind || 'one_off';
  container.querySelector('#st-wf-title').value = value.title || '';
  container.querySelector('#st-wf-target-type').value = target.type || 'stock';
  container.querySelector('#st-wf-code').value = target.code || '';
  container.querySelector('#st-wf-name').value = target.name || '';
  container.querySelector('#st-wf-question').value = value.question || '';
  container.querySelector('#st-wf-days').value = String(value.reviewDays || 5);
  container.querySelector('#st-wf-reminder').checked = value.reminderEnabled === true;
  const sources = new Set(value.sources || []);
  container.querySelectorAll('[name="wf-source"]').forEach(input => { input.checked = sources.has(input.value); });
  const outputs = new Set(value.outputs || []);
  container.querySelectorAll('[name="wf-output"]').forEach(input => { input.checked = outputs.has(input.value); });
  container.querySelector('#st-wf-target-type').dispatchEvent(new Event('change'));
  container.querySelector('#st-wf-suggestion').hidden = true;
}

function renderWorkflowOrigin(container, edited = false) {
  const root = container.querySelector('#st-wf-origin-banner');
  if (!root) return;
  if (!activeResearchSuggestion && !suggestionDraftBackup) {
    root.hidden = true;
    root.innerHTML = '';
    return;
  }
  root.hidden = false;
  const title = activeResearchSuggestion?.title || '已载入的主动研究建议';
  const stage = activeResearchSuggestion?.journey?.stage;
  const stageLabel = stage === 'previewed' ? '已完成范围预览，尚未确认创建'
    : stage === 'drafted' ? '草稿已载入，尚未预览或授权' : '尚未预览或授权';
  root.innerHTML = `<div><b>${edited ? '已编辑为独立草稿' : '研究接力进行中'}</b><span>${esc(title)} · ${edited ? '创建后不会自动关闭原建议' : stageLabel}</span></div><button type="button" class="btn sm ghost" data-suggestion-undo>撤销载入</button>`;
}

async function refreshResearchSuggestions(container) {
  try {
    researchSuggestionData = await api.researchSuggestions();
    state.researchSuggestions = researchSuggestionData;
    renderResearchSuggestions(container);
  } catch {
    container.querySelector('#st-suggestion-list').innerHTML = '<div class="empty compact">主动建议暂时不可用，不影响你手动创建研究流程。</div>';
  }
}

function renderResearchSuggestions(container) {
  const root = container.querySelector('#st-suggestion-list');
  const detail = container.querySelector('#st-suggestion-detail');
  const section = container.querySelector('.research-suggestion-inbox');
  if (!root || !researchSuggestionData) return;
  const summary = researchSuggestionData.summary || {};
  container.querySelector('#st-suggestion-summary').textContent = `鲸小财有 ${summary.pending || 0} 条建议`;
  const pending = (researchSuggestionData.items || []).filter(row => row.state === 'pending').slice(0, 5);
  const dismissed = (researchSuggestionData.items || []).filter(row => row.state === 'dismissed').slice(0, 2);
  const accepted = (researchSuggestionData.items || []).filter(row => row.state === 'accepted').slice(0, 3);
  const rows = [...pending, ...accepted, ...dismissed];
  const layout = container.querySelector('#st-suggestion-layout');
  const toggle = container.querySelector('#st-suggestion-toggle');
  if (layout) layout.hidden = !researchSuggestionsExpanded;
  if (toggle) {
    toggle.hidden = rows.length === 0;
    toggle.setAttribute('aria-expanded', String(researchSuggestionsExpanded));
    toggle.textContent = researchSuggestionsExpanded ? '收起' : '查看';
  }
  if (section) section.hidden = rows.length === 0;
  if (!rows.length) {
    root.innerHTML = '<div class="empty compact">暂时没有值得打扰你的研究建议。深脉会继续观察，不会为了显得聪明而凑数。</div>';
    detail.innerHTML = `<div class="empty compact">${esc(researchSuggestionData.boundary || '')}</div>`;
    return;
  }
  root.innerHTML = rows.map(row => `<button type="button" class="research-suggestion-row" data-suggestion-id="${esc(row.id)}" data-state="${esc(row.state)}"><span><em>${esc(row.role || '研究')}</em><time>${row.state === 'accepted' ? '已转为流程' : `${esc(formatHypothesisTime(row.expiresAt))} 前有效`}</time></span><b>${esc(row.title)}</b><small>${esc(row.reason)}</small><i>${esc(row.journey?.label || (row.state === 'dismissed' ? '已忽略 · 可恢复' : '待你决定'))}</i></button>`).join('');
  if (researchSuggestionsExpanded) {
    renderResearchSuggestionDetail(container, pending[0]?.id || accepted[0]?.id || dismissed[0]?.id);
  } else {
    detail.innerHTML = '<div class="empty compact">展开后查看建议依据；系统不会自动载入或创建研究。</div>';
  }
}

function renderResearchSuggestionDetail(container, suggestionId) {
  const detail = container.querySelector('#st-suggestion-detail');
  const item = (researchSuggestionData?.items || []).find(row => row.id === suggestionId);
  if (!detail || !item) return;
  container.querySelectorAll('[data-suggestion-id]').forEach(row => row.setAttribute('aria-current', row.dataset.suggestionId === suggestionId ? 'true' : 'false'));
  const draft = item.proposedDraft || {};
  const gaps = (item.evidenceGaps || []).map(row => `<li>${esc(row)}</li>`).join('');
  const sourceLabels = { official_disclosures: '官方披露', market_quote: '公开行情' };
  const sources = (draft.sources || []).map(id => `<span>${esc(sourceLabels[id] || id)} · 创建前需确认</span>`).join('');
  const action = item.state === 'dismissed'
    ? `<button type="button" class="btn" data-suggestion-action="restore" data-suggestion-id="${esc(item.id)}">恢复建议</button>`
    : item.state === 'accepted'
      ? `<button type="button" class="btn primary" data-suggestion-action="open-workflow" data-workflow-id="${esc(item.workflowId || '')}" data-suggestion-id="${esc(item.id)}">查看研究流程</button>`
    : `<button type="button" class="btn primary" data-suggestion-action="prepare" data-suggestion-id="${esc(item.id)}">载入为研究草稿</button><button type="button" class="btn ghost" data-suggestion-action="dismiss" data-suggestion-id="${esc(item.id)}">不需要</button>`;
  detail.innerHTML = `<header><span class="badge violet">${esc(item.role || '研究建议')}</span><time>${esc(item.journey?.label || '待你决定')}</time></header><h3>${esc(item.title)}</h3><section><h4>为什么现在提示你</h4><p>${esc(item.reason)}</p></section><section><h4>建议验证的问题</h4><p>${esc(draft.question || '')}</p></section><section><h4>拟使用来源</h4><div class="research-suggestion-sources">${sources}</div></section>${gaps ? `<details open><summary>仍需补齐的证据</summary><ul>${gaps}</ul></details>` : ''}<p class="research-suggestion-boundary">当前阶段：${esc(item.journey?.label || '待你决定')}。载入、预览、创建和运行分别记录，任何一步都不会替你执行下一步。</p><div class="research-suggestion-actions">${action}</div>`;
  detail.focus({ preventScroll: true });
}

const WORKFLOW_STATUS = {
  active: ['运行中', 'cyan'], review_due: ['待复盘', 'amber'], paused: ['已暂停', 'gray'],
  template: ['模板', 'violet'], completed: ['已完成', 'cyan'], invalid: ['需检查', 'red'],
};

function workflowDraft(container) {
  const targetType = container.querySelector('#st-wf-target-type').value;
  return {
    kind: container.querySelector('#st-wf-kind').value,
    title: container.querySelector('#st-wf-title').value.trim(),
    target: {
      type: targetType,
      code: targetType === 'stock' ? container.querySelector('#st-wf-code').value.trim() : '',
      name: container.querySelector('#st-wf-name').value.trim(),
    },
    question: container.querySelector('#st-wf-question').value.trim(),
    sources: [...container.querySelectorAll('[name="wf-source"]:checked')].map(input => input.value),
    reviewDays: Number(container.querySelector('#st-wf-days').value || 5),
    outputs: [...container.querySelectorAll('[name="wf-output"]:checked')].map(input => input.value),
    reminderEnabled: container.querySelector('#st-wf-reminder').checked,
  };
}

function parameterizeLegacyTemplate(text, target) {
  let result = String(text || '');
  if (target?.name) result = result.replaceAll(target.name, '{{target.name}}');
  if (target?.code) result = result.replaceAll(target.code, '{{target.code}}');
  return result;
}

function templateText(value, target) {
  return String(value || '')
    .replaceAll('{{target.name}}', target.name || '【标的名称】')
    .replaceAll('{{target.code}}', target.code || '【证券代码】');
}

function renderWorkflowTemplateParameters(container) {
  if (!activeWorkflowTemplate) return;
  const target = {
    code: container.querySelector('#st-wf-code').value.trim(),
    name: container.querySelector('#st-wf-name').value.trim(),
  };
  container.querySelector('#st-wf-title').value = templateText(activeWorkflowTemplate.titleTemplate, target);
  container.querySelector('#st-wf-question').value = templateText(activeWorkflowTemplate.questionTemplate, target);
}

function fillWorkflowDraft(container, workflow, fromTemplate = false) {
  container.querySelector('#st-workflow-builder').hidden = false;
  setResearchWizardStep(container, 1);
  const target = workflow.target || {};
  activeWorkflowTemplate = null;
  activeWorkflowOrigin = {
    workflowId: workflow.id,
    kind: fromTemplate ? 'template_instance' : 'copy',
  };
  container.querySelector('#st-wf-kind').value = fromTemplate ? 'one_off' : (workflow.kind || 'one_off');
  container.querySelector('#st-wf-target-type').value = target.type || 'stock';
  if (fromTemplate) {
    activeWorkflowTemplate = workflow.templateSpec || {
      titleTemplate: parameterizeLegacyTemplate(workflow.title, target),
      questionTemplate: parameterizeLegacyTemplate(workflow.question, target),
    };
    container.querySelector('#st-wf-code').value = '';
    container.querySelector('#st-wf-name').value = '';
    renderWorkflowTemplateParameters(container);
  } else {
    container.querySelector('#st-wf-title').value = workflow.title ? `${workflow.title} · 副本` : '';
    container.querySelector('#st-wf-code').value = target.code || '';
    container.querySelector('#st-wf-name').value = target.name || '';
    container.querySelector('#st-wf-question').value = workflow.question || '';
  }
  container.querySelector('#st-wf-days').value = String(workflow.reviewDays || 5);
  container.querySelector('#st-wf-reminder').checked = workflow.reminderEnabled === true;
  const sources = new Set(workflow.sources || []);
  container.querySelectorAll('[name="wf-source"]').forEach(input => { input.checked = sources.has(input.value); });
  const outputs = new Set(workflow.outputs || []);
  container.querySelectorAll('[name="wf-output"]').forEach(input => { input.checked = outputs.has(input.value); });
  container.querySelector('#st-wf-target-type').dispatchEvent(new Event('change'));
  container.querySelector('#st-wf-suggestion').hidden = true;
}

function updateWorkflowConfirmState(container) {
  const panel = container.querySelector('#st-wf-preview-panel');
  const button = panel.querySelector('[data-workflow-confirm]');
  if (!button || !researchWorkflowPreview?.ready) return;
  const required = panel.querySelectorAll('[data-wf-permission]').length;
  const checked = panel.querySelectorAll('[data-wf-permission]:checked').length;
  const create = panel.querySelector('[data-wf-confirm-create]')?.checked;
  button.disabled = checked !== required || !create;
}

function renderWorkflowPreview(container) {
  const panel = container.querySelector('#st-wf-preview-panel');
  if (!researchWorkflowPreview) {
    panel.innerHTML = '<div class="empty compact">尚未预览。已创建流程不会因编辑草稿而变化。</div>';
    return;
  }
  const preview = researchWorkflowPreview;
  const blockers = preview.blockers || [];
  if (blockers.length) {
    panel.innerHTML = `<div class="workflow-preview-title"><b>还不能创建</b><span>草稿没有保存</span></div><ul class="workflow-blockers">${blockers.map(row => `<li>${esc(row.message)}</li>`).join('')}</ul>`;
    return;
  }
  const sourceRows = (preview.sources || []).map(source => {
    const environment = source.environment || {};
    const tone = environment.available ? 'ok' : 'warn';
    return `<li><span><b>${esc(source.label)}</b><small>${esc(source.purpose)}</small></span><em class="${tone}">${esc(environment.status || 'unobserved')}</em></li>`;
  }).join('');
  panel.innerHTML = `
    <div class="workflow-preview-title"><b>执行预览</b><span>${esc(preview.previewId)}</span></div>
    <ol class="workflow-steps">${(preview.steps || []).map(step => `<li><span>${Number(step.order)}</span><div><b>${esc(step.label)}</b><small>${step.externalAccess ? '执行时可能访问外部公开来源' : '本机内部步骤'}${step.automatic ? ' · 自动整理' : ' · 需用户动作'}</small></div></li>`).join('')}</ol>
    <div class="workflow-source-preview"><b>来源状态</b><ul>${sourceRows}</ul></div>
    <fieldset class="workflow-permissions"><legend>逐项确认本流程允许的范围</legend>
      ${(preview.permissions || []).map(permission => `<label><input type="checkbox" data-wf-permission value="${esc(permission.id)}"><span><b>${esc(permission.label)}</b><small>${permission.persistent ? '持续到流程完成或暂停' : '仅限这条流程按需执行'}</small></span></label>`).join('')}
      <label class="workflow-final-confirm"><input type="checkbox" data-wf-confirm-create><span><b>我确认按以上草稿创建</b><small>创建不会立即读取来源，也不会生成交易动作</small></span></label>
    </fieldset>
    <button type="button" class="btn primary workflow-confirm-btn" data-workflow-confirm disabled>确认创建流程</button>`;
  updateWorkflowConfirmState(container);
}

function researchWatchOptions(container) {
  const date = container.querySelector('#st-watch-expires').value;
  return {
    frequency: container.querySelector('#st-watch-frequency').value,
    delivery: container.querySelector('#st-watch-delivery').value,
    expiresAt: date ? `${date}T23:59:00+08:00` : '',
  };
}

function openResearchWatchDialog(container, workflow) {
  researchWatchTarget = workflow;
  researchWatchPreview = null;
  const target = workflow.target || {};
  const dueDate = String(workflow.dueAt || '').slice(0, 10);
  const fallback = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  container.querySelector('#st-watch-frequency').value = 'close';
  container.querySelector('#st-watch-delivery').value = 'center_only';
  container.querySelector('#st-watch-expires').value = dueDate || fallback;
  container.querySelector('#st-watch-scope').innerHTML = `<b>${esc(workflow.title || '研究流程')}</b><span>${esc(target.name || target.code || target.type || '研究对象')} · ${(workflow.sources || []).length} 个已确认来源</span><p>${esc(workflow.question || '')}</p>`;
  renderResearchWatchPreview(container);
  const dialog = container.querySelector('#st-watch-dialog');
  dialog.showModal();
  container.querySelector('#st-watch-dialog-title').focus?.({ preventScroll: true });
}

function renderResearchWatchPreview(container) {
  const root = container.querySelector('#st-watch-preview');
  if (!researchWatchPreview) {
    root.innerHTML = '<div class="empty compact">先预览持续访问范围和到期时间，再逐项确认。</div>';
    return;
  }
  const preview = researchWatchPreview;
  if ((preview.blockers || []).length) {
    root.innerHTML = `<div class="workflow-preview-title"><b>暂时不能开启</b><span>草稿没有保存</span></div><ul class="workflow-blockers">${preview.blockers.map(text => `<li>${esc(text)}</li>`).join('')}</ul>`;
    return;
  }
  const frequency = preview.frequency === 'daily' ? '每个工作日一次' : '每个交易日收盘后';
  root.innerHTML = `<div class="research-watch-preview-head"><b>持续授权预览</b><span>预计最多 ${Number(preview.estimatedChecks || 0)} 次检查</span></div>
    <dl><div><dt>频率</dt><dd>${frequency}</dd></div><div><dt>自动结束</dt><dd>${esc(formatHypothesisTime(preview.expiresAt))}</dd></div><div><dt>提醒范围</dt><dd>${preview.delivery === 'center_only' ? '只进入提醒中心' : '遵循已授权终端'}</dd></div></dl>
    <fieldset class="workflow-permissions"><legend>逐项确认持续访问范围</legend>
      ${(preview.permissions || []).map(permission => `<label><input type="checkbox" data-watch-permission value="${esc(permission.id)}"><span><b>${esc(permission.label)}</b><small>持续到到期、暂停或手动结束；不会增加新来源</small></span></label>`).join('')}
      <label class="workflow-final-confirm"><input type="checkbox" data-watch-final><span><b>我确认按以上范围开启值守</b><small>首次检查只建立基线，不自动调用 DeepSeek 或形成结论</small></span></label>
    </fieldset><button type="button" class="btn primary workflow-confirm-btn" data-watch-confirm disabled>确认开启至 ${esc(String(preview.expiresAt || '').slice(5, 10))}</button>`;
  updateResearchWatchConfirm(container);
}

function aiDutyOptions(container) {
  const date = container.querySelector('#st-ai-duty-expires').value;
  return { maxRunsPerDay: 1, maxTokensPerRun: 900,
    triggerKinds: ['new_official_evidence'], expiresAt: date ? `${date}T23:59:00+08:00` : '' };
}

function openAiDutyDialog(container, workflow) {
  aiDutyTarget = workflow;
  aiDutyPreview = null;
  const target = workflow.target || {};
  const watchDate = String(workflow.watch?.expiresAt || '').slice(0, 10);
  const fallback = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  container.querySelector('#st-ai-duty-expires').value = watchDate || fallback;
  container.querySelector('#st-ai-duty-scope').innerHTML = `<b>${esc(workflow.title || '研究流程')}</b><span>${esc(target.name || target.code || '研究对象')} · 仅新增官方披露</span><p>${esc(workflow.question || '')}</p>`;
  renderAiDutyPreview(container);
  const dialog = container.querySelector('#st-ai-duty-dialog');
  dialog.showModal();
  container.querySelector('#st-ai-duty-title').focus?.({ preventScroll: true });
}

function renderAiDutyPreview(container) {
  const root = container.querySelector('#st-ai-duty-preview');
  if (!aiDutyPreview) {
    root.innerHTML = '<div class="empty compact">先预览模型、外发范围、预算和到期日，再逐项确认。</div>';
    return;
  }
  const preview = aiDutyPreview;
  if ((preview.blockers || []).length) {
    root.innerHTML = `<div class="workflow-preview-title"><b>暂时不能开启</b><span>没有写入任何授权</span></div><ul class="workflow-blockers">${preview.blockers.map(text => `<li>${esc(text)}</li>`).join('')}</ul>`;
    return;
  }
  const provider = preview.provider || {};
  root.innerHTML = `<div class="research-watch-preview-head"><b>AI 值班授权预览</b><span>${esc(provider.model || 'DeepSeek')} · 已配置，待首次验证</span></div>
    <dl><div><dt>触发</dt><dd>仅新增官方披露</dd></div><div><dt>预算</dt><dd>1 次/日 · 900 tokens/次</dd></div><div><dt>自动结束</dt><dd>${esc(formatHypothesisTime(preview.expiresAt))}</dd></div></dl>
    <div class="workflow-ai-draft-guard" role="note">发送本流程问题、标的和当次冻结的必要公告片段；不发送 API 密钥、其他流程、复盘、账户或持仓。生成物是未核验草稿，不计入证据。</div>
    <fieldset class="workflow-permissions"><legend>逐项确认 AI 值班范围</legend>
      ${(preview.permissions || []).map(permission => `<label><input type="checkbox" data-ai-duty-permission value="${esc(permission.id)}"><span><b>${esc(permission.label)}</b><small>持续到到期、暂停或撤销；不会扩大来源与动作权限</small></span></label>`).join('')}
      <label class="workflow-final-confirm"><input type="checkbox" data-ai-duty-final><span><b>我确认开启限额 AI 值班</b><small>撤销后普通研究值守仍继续；在途结果不会落库</small></span></label>
    </fieldset><button type="button" class="btn primary workflow-confirm-btn" data-ai-duty-confirm disabled>确认开启 AI 值班</button>`;
  updateAiDutyConfirm(container);
}

function updateAiDutyConfirm(container) {
  const root = container.querySelector('#st-ai-duty-preview');
  const button = root.querySelector('[data-ai-duty-confirm]');
  if (!button || !aiDutyPreview?.ready) return;
  const required = root.querySelectorAll('[data-ai-duty-permission]').length;
  button.disabled = root.querySelectorAll('[data-ai-duty-permission]:checked').length !== required
    || !root.querySelector('[data-ai-duty-final]:checked');
}

function updateResearchWatchConfirm(container) {
  const root = container.querySelector('#st-watch-preview');
  const button = root.querySelector('[data-watch-confirm]');
  if (!button || !researchWatchPreview?.ready) return;
  const required = root.querySelectorAll('[data-watch-permission]').length;
  button.disabled = root.querySelectorAll('[data-watch-permission]:checked').length !== required
    || !root.querySelector('[data-watch-final]:checked');
}

async function refreshResearchWorkflows(container) {
  try {
    researchWorkflowData = await api.researchWorkflows();
    state.researchWorkflows = researchWorkflowData;
    renderResearchWorkflows(container);
  } catch {
    container.querySelector('#st-workflow-list').innerHTML = '<div class="empty">研究流程服务暂不可用，不影响其他策略功能</div>';
  }
}

function buildHarnessResearchHandoff(workflow, card) {
  const target = workflow?.target || card?.target || {};
  const technical = card?.technicalAnalysis || {};
  const tasks = [
    {
      id: 'financial_report',
      title: '半年报关键财务指标',
      instruction: '查阅 2026 年半年度报告原文，提取营业收入、归母净利润、扣非净利润、毛利率、经营现金流及同比变化，并标注报告期与页码或章节。',
      sources: '交易所、巨潮资讯或公司官网的报告原文',
    },
    {
      id: 'buyback_progress',
      title: '回购进展',
      instruction: '检索后续回购进展公告，核对回购价格区间、累计回购股数、累计金额、占总股本比例及公告日期；若无更新，明确检索截止时间。',
      sources: '交易所、巨潮资讯或公司官网公告',
    },
    {
      id: 'earnings_briefing',
      title: '半年度业绩说明会',
      instruction: '查找 2026 年半年度业绩说明会、投资者关系活动记录或问答原文，归纳管理层对业绩驱动、风险与前景的表述，区分原话、概括和你的推断。',
      sources: '公司公告、投资者关系记录和公司官网',
    },
    {
      id: 'peer_comparison',
      title: '同行估值与股价表现',
      instruction: '选择 3–5 家业务可比公司，说明入选口径；按同一数据日比较 PE、PB、营收/利润增速和近 20/60/90 个交易日股价表现，记录估值口径和数据来源。',
      sources: '公司定期报告、交易所行情及可信市场数据源',
    },
  ];
  const completedLocally = technical.status === 'ready' ? [{
    id: 'technical_indicators',
    title: '90 日量价与技术指标',
    summary: `深脉已按截至 ${technical.asOf || '--'} 的 ${Number(technical.observations || 0)} 个交易日数据计算均线、成交量、RSI、ATR、MACD、布林带和滚动高低参考位。`,
  }] : [];
  return {
    modelVersion: 'research-search-handoff-v1',
    target: { type: target.type || 'stock', code: target.code || '', name: target.name || '' },
    evidenceAsOf: card?.generatedAt || workflow?.updatedAt || '',
    question: workflow?.question || card?.question || '',
    tasks,
    completedLocally,
    outputContract: {
      sections: ['事实', '管理层表述', '同行对比', '推断', '未核验项', '反证条件'],
      citationRequired: true,
      sourceDateRequired: true,
      noTradingRecommendation: true,
    },
  };
}

function harnessResearchPrompt(handoff) {
  const target = `${handoff.target.name || '研究对象'}${handoff.target.code ? `（${handoff.target.code}）` : ''}`;
  return [
    `请为 ${target} 继续完成以下研究任务。你可以使用可用的搜索、网页打开和阅读工具查证公开资料。`,
    `原研究问题：${handoff.question || '未填写'}`,
    `深脉证据时点：${handoff.evidenceAsOf || '未披露'}`,
    '',
    ...handoff.tasks.map((task, index) => `${index + 1}. ${task.title}：${task.instruction} 优先来源：${task.sources}。`),
    '',
    ...(handoff.completedLocally.length ? [
      '无需重复采集的本地成果：',
      ...handoff.completedLocally.map(row => `- ${row.title}：${row.summary}`),
      '',
    ] : []),
    '输出要求：逐项给出结论状态（已核验/部分核验/未找到），每项注明数据日期并附可直接打开的来源链接；严格区分公告事实、管理层表述、市场数据和你的推断；列出仍缺信息与反证条件。不要给出买卖、仓位或收益承诺。',
  ].join('\n');
}

function renderResearchWorkflows(container) {
  const root = container.querySelector('#st-workflow-list');
  if (!root || !researchWorkflowData) return;
  const openPanels = new Set([...root.querySelectorAll('details[data-research-panel][open]')].map(el => `${el.closest('[data-workflow-id]')?.dataset.workflowId}:${el.dataset.researchPanel}`));
  const summary = researchWorkflowData.summary || {};
  const dutySummary = researchWorkflowData.aiDutySummary || {};
  const provider = researchWorkflowData.aiDutyProvider || {};
  const providerBanner = container.querySelector('#st-ai-provider-banner');
  if (providerBanner) {
    const ready = provider.ready === true;
    providerBanner.dataset.state = ready ? 'verified' : (provider.configured ? 'saved_unverified' : 'unconfigured');
    providerBanner.innerHTML = ready
      ? `<div><b>后台 AI：${esc(provider.model || 'DeepSeek')} 已验证</b><p>${esc(provider.host || '--')} · ${provider.verifiedAt ? `验证于 ${esc(formatHypothesisTime(provider.verifiedAt))}` : '已通过合成结构验证'} · 每条流程仍需单独授权</p></div><button class="btn sm" data-open-ai-provider>管理连接</button>`
      : `<div><b>后台 AI：${provider.configured ? '已保存但尚未验证' : '未连接独立 DeepSeek API'}</b><p>${esc(provider.reason || '当前 Harness 会话不会用于关闭页面后的 AI 值班。')}</p></div><button class="btn sm primary" data-open-ai-provider>${provider.configured ? '完成验证' : '连接并验证'}</button>`;
  }
  const items = researchWorkflowData.items || [];
  if (selectedResearchId && !items.some(item => item.id === selectedResearchId)) selectedResearchId = '';
  const filters = [['all', '全部'], ['active', '进行中'], ['review', '待研判 / 复盘'], ['completed', '已完成'], ['templates', '模板与历史']];
  const count = key => key === 'all' ? items.length : items.filter(item => researchTaskPresentation(item).filter === key).length;
  container.querySelector('#st-workflow-summary').textContent = `进行中 ${count('active')} · 待研判 / 复盘 ${count('review')} · 已完成 ${count('completed')}`;
  container.querySelector('#st-research-filters').innerHTML = filters.map(([key, label]) => `<button type="button" class="btn sm ${key === researchListFilter ? 'active' : ''}" data-research-filter="${key}" aria-pressed="${key === researchListFilter}">${label} ${count(key)}</button>`).join('');
  container.querySelector('#st-research-filters').hidden = Boolean(selectedResearchId);
  if (!items.length) {
    root.innerHTML = '<div class="empty">还没有研究流程。可以从一个具体问题开始，先预览再创建。</div>';
    return;
  }
  const sources = researchWorkflowData.sourceDefinitions || {};
  root.innerHTML = items.map(item => {
    const presentation = researchTaskPresentation(item);
    const selected = item.id === selectedResearchId;
    const visible = selectedResearchId ? selected : researchListFilter === 'all' || presentation.filter === researchListFilter;
    const status = WORKFLOW_STATUS[item.effectiveStatus] || WORKFLOW_STATUS.invalid;
    const target = item.target || {};
    const latest = (item.runs || []).slice(-1)[0];
    const card = item.latestRun?.resultCard || latest?.resultCard;
    const results = latest?.results || [];
    const aiDrafts = item.aiDrafts || [];
    const latestManualAnswer = [...aiDrafts].reverse().find(row => row.trigger === 'manual_answer' && row.runId === latest?.id);
    const latestAnswerJob = [...(item.aiAnswerJobs || [])].reverse()[0];
    const answerButtonLabel = latestManualAnswer ? '重新生成 AI 研判' : '生成 AI 研判';
    const sourceTags = (item.sources || []).map(id => `<span>${esc(sources[id]?.label || id)}</span>`).join('');
    const runRows = results.map(row => `<li data-status="${esc(row.status)}"><b>${esc(sources[row.sourceId]?.label || row.sourceId)}</b><span>${esc(row.summary || row.error || '无摘要')}</span><em>${esc(row.upstream || row.status)}</em></li>`).join('');
    const cardSummary = card?.summary || {};
    const readiness = card?.readiness || {};
    const readinessLabels = { insufficient: 'red', needs_review: 'amber', review_ready: 'cyan' };
    const keyFacts = card?.keyFacts || [];
    const technical = card?.technicalAnalysis || {};
    const metric = (value, digits = 2) => Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : '--';
    const movingAverages = technical.movingAverages || [];
    const technicalCard = technical.status === 'ready' ? `<section class="workflow-technical" aria-label="本地技术指标">
      <div class="workflow-technical-head"><div><b>量价与技术指标</b><span>截至 ${esc(technical.asOf || '--')} · ${Number(technical.observations || 0)} 个交易日</span></div><span class="badge cyan">本地确定性计算</span></div>
      <div class="workflow-technical-grid">
        <span><small>最新收盘</small><b>${metric(technical.lastClose)}</b></span>
        ${movingAverages.map(row => `<span><small>MA${Number(row.period || 0)}</small><b>${metric(row.value)}</b><em>${Number(row.distancePct) >= 0 ? '+' : ''}${metric(row.distancePct)}%</em></span>`).join('')}
        <span><small>RSI(14)</small><b>${metric(technical.rsi14)}</b></span>
        <span><small>ATR(14)</small><b>${metric(technical.atr14)}</b><em>${metric(technical.atrPct)}%</em></span>
        <span><small>量/20日均量</small><b>${metric(technical.volume?.ratioToAverage20, 3)}</b></span>
      </div>
      <div class="workflow-technical-detail">
        <span><b>MACD</b>DIF ${metric(technical.macd?.dif, 4)} · DEA ${metric(technical.macd?.dea, 4)} · 柱 ${metric(technical.macd?.histogram, 4)}</span>
        ${technical.bollinger ? `<span><b>布林(20,2)</b>下 ${metric(technical.bollinger.lower)} · 中 ${metric(technical.bollinger.middle)} · 上 ${metric(technical.bollinger.upper)}</span>` : ''}
      </div>
      <details class="workflow-reference-levels"><summary>查看滚动高低参考位与计算口径</summary>
        <div>${(technical.referenceLevels || []).map(row => `<span><b>${Number(row.window || 0)}日</b>低 ${metric(row.low?.value)}（${esc(row.low?.date || '--')}） · 高 ${metric(row.high?.value)}（${esc(row.high?.date || '--')}）</span>`).join('')}</div>
        <small>${esc(technical.boundary || '滚动高低点仅为统计参考位，不构成买卖信号。')}</small>
      </details>
    </section>` : '';
    const handoff = card ? buildHarnessResearchHandoff(item, card) : null;
    const resultCard = card ? `<section class="workflow-result-card" data-readiness="${esc(readiness.status || 'legacy')}" aria-label="研究结果">
      <div class="workflow-result-head"><b>研究结果</b><span>${Number(cardSummary.usableSources || 0)}/${Number(cardSummary.selectedSources || 0)} 来源可用 · 数据时点 ${esc(formatHypothesisTime(card.generatedAt))}</span></div>
      <div class="workflow-result-answer">
        <span class="badge ${readinessLabels[readiness.status] || 'gray'}">${esc(readiness.label || '待人工判断')}</span>
        <div><h3>${esc(readiness.headline || '事实材料已收集，尚待人工判断')}</h3><p>${esc(readiness.summary || card.boundary || '')}</p></div>
      </div>
      ${technicalCard}
      ${keyFacts.length ? `<section class="workflow-key-facts"><h4>本次确认到的事实与线索</h4><ol>${keyFacts.map(row => `<li data-kind="${esc(row.kind || 'fact')}"><div><b>${esc(row.title)}</b><span>${esc(row.detail || '')}</span></div><small>${esc(sources[row.sourceId]?.label || row.sourceId)}${row.asOf ? ` · ${esc(formatHypothesisTime(row.asOf))}` : ''}${row.kind === 'context' ? ' · 背景线索，非因果证据' : ''}${row.url ? ` · <a href="${esc(row.url)}" target="_blank" rel="noopener noreferrer">查看原文</a>` : ''}</small></li>`).join('')}</ol></section>` : '<div class="workflow-result-empty">本次没有形成可展示的事实摘要。</div>'}
      ${(card.limitations || []).length ? `<section class="workflow-result-limitations"><h4>为什么现在还不能直接下结论</h4><ul>${card.limitations.map(row => `<li>${esc(row)}</li>`).join('')}</ul></section>` : ''}
      ${(card.nextChecks || []).length ? `<section class="workflow-next-checks"><h4>下一步最值得补什么</h4><ol>${card.nextChecks.map(row => `<li>${esc(row)}</li>`).join('')}</ol></section>` : ''}
      <section class="workflow-harness-handoff" aria-label="DeepSeek Harness 继续研究">
        <div><h4>交给 DeepSeek Harness 继续查证</h4><p>${handoff.tasks.length} 项需要联网阅读公告和同业数据；${handoff.completedLocally.length ? '90 日技术指标已由深脉完成，会随证据底稿一起带入。' : '当前技术指标尚未形成，将作为缺口说明。'}</p></div>
        <div class="workflow-handoff-tags">${handoff.tasks.map(row => `<span>${esc(row.title)}</span>`).join('')}${handoff.completedLocally.map(row => `<span data-state="done">✓ ${esc(row.title)}</span>`).join('')}</div>
        <button class="btn sm primary" data-wf-action="harness-research" data-wf-id="${esc(item.id)}">${EMBEDDED ? '在 Harness 打开研究' : '复制研究任务'}</button>
        <small>只执行公开资料的只读搜索与分析，不改变深脉来源授权、值守、研究结论或交易状态。</small>
      </section>
      ${latestAnswerJob?.status === 'failed_provider' ? `<div class="workflow-lineage-warn"><b>最近一次 AI 研判未完成</b><span>${latestAnswerJob.errorCode === 'invalid_output' ? '返回结构不完整，可重新生成' : '提供方调用失败，请检查连接后重试'}</span></div>` : ''}
      <div class="workflow-result-actions"><button class="btn sm" data-wf-action="evidence" data-wf-id="${esc(item.id)}">查看完整证据</button><button class="btn sm primary" data-wf-action="ask" data-wf-id="${esc(item.id)}">${answerButtonLabel}</button></div>
      <details class="workflow-source-health"><summary>数据采集与来源健康度</summary>
      <div class="workflow-result-metrics">
        <span><b>${Number(cardSummary.gapCount || 0)}</b>缺口</span>
        <span><b>${Number(cardSummary.staleItems || 0)}</b>陈旧项</span>
        <span><b>${Number(cardSummary.sameUpstreamGroups || 0)}</b>同源组</span>
        <span><b>${Number(cardSummary.degradedSources || 0)}</b>降级源</span>
      </div>
      ${(card.sameUpstream || []).length ? `<div class="workflow-lineage-warn"><b>同源提示</b>${card.sameUpstream.map(row => `<span>${esc(row.group)}：${(row.sourceIds || []).map(id => esc(sources[id]?.label || id)).join(' / ')}</span>`).join('')}</div>` : ''}
      ${(card.gaps || []).length ? `<details class="workflow-gaps"><summary>查看 ${Number(cardSummary.gapCount || 0)} 项待核对缺口</summary><ul>${card.gaps.map(row => `<li><b>${esc(sources[row.sourceId]?.label || row.sourceId)}</b><span>${esc(row.message)}</span></li>`).join('')}</ul></details>` : '<div class="workflow-result-ok">本次所选来源均返回了可展示证据；仍不代表研究问题已经成立。</div>'}
      </details>
      <small>${esc(card.boundary || '本卡片不自动生成结论。')}</small>
    </section>` : '';
    const comparison = item.runComparison;
    const deltaText = value => {
      const number = Number(value || 0);
      return `${number > 0 ? '+' : ''}${number}`;
    };
    const comparisonCard = comparison ? `<section class="workflow-comparison" aria-label="两次运行对比">
      <div class="workflow-comparison-head"><b>与上次运行相比</b><span>${esc(formatHypothesisTime(comparison.previousRanAt))} → ${esc(formatHypothesisTime(comparison.currentRanAt))}</span></div>
      <div class="workflow-comparison-metrics">
        <span>可用来源 <b>${deltaText(comparison.deltas?.usableSources)}</b></span>
        <span>候选证据 <b>${deltaText(comparison.deltas?.evidenceItems)}</b></span>
        <span>缺口 <b>${deltaText(comparison.deltas?.gapCount)}</b></span>
        <span>陈旧项 <b>${deltaText(comparison.deltas?.staleItems)}</b></span>
      </div>
      ${(comparison.sourceChanges || []).length ? `<details><summary>${Number(comparison.changedSourceCount || 0)} 个来源状态或数量发生变化</summary><ul>${comparison.sourceChanges.map(row => `<li><b>${esc(sources[row.sourceId]?.label || row.sourceId)}</b><span>${esc(row.previousStatus)} → ${esc(row.currentStatus)} · 证据 ${deltaText(row.evidenceDelta)} · 陈旧 ${deltaText(row.staleDelta)}</span></li>`).join('')}</ul></details>` : '<div class="workflow-comparison-steady">来源状态和证据数量没有变化。</div>'}
      <small>${esc(comparison.boundary || '数量变化不代表研究假设增强或减弱。')}</small>
    </section>` : '';
    const lineage = item.lineage || {};
    const originLabels = { new: '首次创建', copy: '复制形成', template_instance: '模板实例化' };
    const lineageCard = lineage.modelVersion ? `<section class="workflow-lineage" aria-label="研究方法版本">
      <div><b>方法 v${Number(lineage.methodVersion || 1)}</b><span>${esc(originLabels[lineage.originKind] || '历史方法')}</span>${lineage.originMethodVersion ? `<span>源自 v${Number(lineage.originMethodVersion)}</span>` : ''}</div>
      <details><summary>查看方法变更</summary><ul>${(lineage.changeSummary || ['未记录变更摘要']).map(text => `<li>${esc(text)}</li>`).join('')}</ul><small>${lineage.historyImmutable === true ? '历史方法只读保留，新版本不会覆盖旧记录。' : '旧版流程的版本信息为兼容视图。'}</small></details>
    </section>` : '';
    const timeline = item.evidenceTimeline || {};
    const timelineCard = (timeline.items || []).length ? `<details class="workflow-evidence-timeline">
      <summary>证据时间轴 · ${Number(timeline.summary?.items || 0)} 条 / ${Number(timeline.summary?.runs || 0)} 次运行</summary>
      <ol>${timeline.items.slice(0, 12).map(row => `<li><time>${esc(formatHypothesisTime(row.observedAt))}</time><div><b>${esc(sources[row.sourceId]?.label || row.sourceId || '未知来源')}</b><span>${esc(row.label || '来源执行记录')}</span><small>数据时点 ${esc(row.dataAt || '未披露')} · 状态 ${esc(row.status || '未知')}${row.upstream ? ` · 上游 ${esc(row.upstream)}` : ''}</small></div></li>`).join('')}</ol>
      <small>${esc(timeline.boundary || '时间轴不自动形成方向结论。')}</small>
    </details>` : '';
    const watch = item.watch || {};
    const watchState = watch.effectiveStatus || (watch.enabled ? 'active' : 'off');
    const watchLabels = {
      active: ['值守中', 'cyan'], paused: ['值守已暂停', 'amber'], expired: ['值守已到期', 'gray'],
      stopped: ['值守已结束', 'gray'], paused_error: ['来源故障已暂停', 'red'],
      workflow_inactive: ['流程停止，值守已停', 'gray'], reauthorization_required: ['需要重新授权', 'amber'],
      invalid: ['值守配置需检查', 'red'], off: ['未开启值守', 'gray'],
    };
    const watchLabel = watchLabels[watchState] || watchLabels.off;
    const watchActions = item.kind !== 'template' && item.status === 'active' ? (watchState === 'active'
      ? `<button class="btn sm primary" data-wf-action="watch_check" data-wf-id="${esc(item.id)}">立即检查</button><button class="btn sm" data-wf-action="watch_pause" data-wf-id="${esc(item.id)}">暂停值守</button><button class="btn sm ghost" data-wf-action="watch_stop" data-wf-id="${esc(item.id)}">结束值守</button>`
      : watchState === 'paused'
        ? `<button class="btn sm primary" data-wf-action="watch_resume" data-wf-id="${esc(item.id)}">恢复值守</button><button class="btn sm ghost" data-wf-action="watch_stop" data-wf-id="${esc(item.id)}">结束值守</button>`
        : `<button class="btn sm" data-wf-action="watch-setup" data-wf-id="${esc(item.id)}">${watchState === 'off' ? '开启值守' : '重新授权值守'}</button>`)
      : '';
    const watchCard = item.kind !== 'template' ? `<section class="workflow-watch" data-state="${esc(watchState)}">
      <div class="workflow-watch-head"><span class="badge ${watchLabel[1]}">${watchLabel[0]}</span><div>${watch.nextCheckAt ? `下次 ${esc(formatHypothesisTime(watch.nextCheckAt))}` : '不会后台读取来源'}${watch.expiresAt ? ` · 至 ${esc(formatHypothesisTime(watch.expiresAt))}` : ''}</div></div>
      <p>${esc(watch.boundary || '逐流程明确授权后，深脉才会持续检查已确认来源；无变化不提醒。')}</p>
      ${watch.lastChangeAt ? `<button class="btn sm ghost" data-wf-action="watch-change" data-wf-id="${esc(item.id)}">查看 ${esc(formatHypothesisTime(watch.lastChangeAt))} 的变化</button>` : ''}
      <div class="workflow-watch-actions">${watchActions}</div>
    </section>` : '';
    const duty = item.aiDuty || {};
    const dutyState = duty.effectiveStatus || 'off';
    const dutyLabels = { active: ['AI 研判值班中', 'violet'], paused: ['AI 值班已暂停', 'amber'],
      expired: ['AI 值班已到期', 'gray'], revoked: ['AI 值班已撤销', 'gray'],
      suspended_watch: ['随研究值守暂停', 'amber'], suspended_reconfirm: ['AI 值班需重新授权', 'amber'],
      invalid: ['AI 值班需检查', 'red'], off: ['AI 值班未开启', 'gray'] };
    const dutyLabel = dutyLabels[dutyState] || dutyLabels.invalid;
    const providerReady = researchWorkflowData.aiDutyProvider?.ready === true;
    const jobLabels = { queued: '已排队', running: '正在整理', completed_draft: '草稿待核验', failed_provider: '调用失败', interrupted: '服务重启，未自动重试', discarded_after_revocation: '授权变化，结果已丢弃', cancelled: '授权已失效', dismissed: '草稿已不采用' };
    const jobReceipts = (item.aiDutyJobs || []).length ? `<div class="workflow-ai-job-receipts"><b>最近调用回执</b>${(item.aiDutyJobs || []).slice().reverse().map(row => `<div data-status="${esc(row.status || '')}"><span>${esc(jobLabels[row.status] || row.status || '未知')}</span><time>${esc(formatHypothesisTime(row.finishedAt || row.startedAt || row.createdAt))}</time><em>${row.usage?.total_tokens ? `${Number(row.usage.total_tokens)} tokens` : row.status === 'completed_draft' ? '用量未知' : ''}</em>${row.errorCode ? `<small>${esc({ provider_failed: '提供方调用失败，可检查连接后再次明确试跑', invalid_output: '返回结构不兼容，请重新验证提供方', service_restarted: '服务重启后未自动重试，避免重复计费', authorization_changed: '授权变化后正文未保存', authorization_inactive: '授权当前不可用', global_ai_paused: '全局 AI 调用已暂停，未发送或未保存本次正文' }[row.errorCode] || '本次未生成草稿')}</small>` : ''}</div>`).join('')}</div>` : '';
    const dutyActions = dutyState === 'active'
      ? `<button class="btn sm" data-wf-action="ai_duty_test" data-wf-id="${esc(item.id)}">用最近公告试跑一次（占今日 1 次）</button><button class="btn sm" data-wf-action="ai_duty_pause" data-wf-id="${esc(item.id)}">暂停 AI 值班</button><button class="btn sm ghost" data-wf-action="ai_duty_revoke" data-wf-id="${esc(item.id)}">撤销 AI 值班</button>`
      : dutyState === 'paused'
        ? `<button class="btn sm" data-wf-action="ai_duty_resume" data-wf-id="${esc(item.id)}">恢复 AI 值班</button><button class="btn sm ghost" data-wf-action="ai_duty_revoke" data-wf-id="${esc(item.id)}">撤销 AI 值班</button>`
        : `<button class="btn sm" data-wf-action="ai-duty-setup" data-wf-id="${esc(item.id)}">${dutyState === 'off' ? (providerReady ? '开启 AI 研判值班' : '查看 AI 值班要求') : '重新授权 AI 值班'}</button>`;
    const dutyCard = item.kind !== 'template' && watchState !== 'off' ? `<section class="workflow-ai-duty" data-state="${esc(dutyState)}" aria-live="polite">
      <div class="workflow-watch-head"><span class="badge ${dutyLabel[1]}">${dutyLabel[0]}</span><span>${duty.expiresAt ? `至 ${esc(formatHypothesisTime(duty.expiresAt))}` : (providerReady ? '默认关闭，需独立授权' : '独立版 DeepSeek API 未配置')}</span></div>
      <p>${esc(duty.boundary || '只在新增官方披露后生成未核验草稿；首轮基线、无变化和来源故障均不调用。')}</p>
      <div class="workflow-ai-budget">今日这条流程最多 1 次 · 全局 ${Number(dutySummary.usedToday || 0)}/${Number(dutySummary.globalDailyLimit ?? 3)}${dutySummary.paused ? ' · 新调用已暂停' : ''} · 北京时间 00:00 重置</div>
      ${duty.lastBlockedReason ? `<small>最近未运行：${esc(duty.lastBlockedReason)}</small>` : ''}
      ${jobReceipts}
      <div class="workflow-watch-actions">${dutyActions}</div>
    </section>` : '';
    const aiDraftCards = aiDrafts.map(job => {
      const output = job.output || {};
      if (job.status === 'dismissed') return `<article class="workflow-ai-draft dismissed" data-ai-job-id="${esc(job.id)}"><div class="workflow-ai-draft-head"><div><span class="badge gray">已不采用</span><b>AI 研判草稿</b></div><span>${esc(formatHypothesisTime(job.dismissedAt))}</span></div><button class="btn sm ghost" data-wf-action="ai_draft_restore" data-wf-id="${esc(item.id)}" data-job-id="${esc(job.id)}">撤销不采用</button></article>`;
      const reviewStatus = job.reviewStatus || 'pending_review';
      const verified = Boolean(job.humanVerifiedAt);
      const reviewLabels = { pending_review: '待核验', evidence_opened: '已打开证据，尚未确认', verified: '已人工核验', staged: '已填入未保存复盘草稿' };
      const usage = job.usage || {};
      return `<article class="workflow-ai-draft" data-status="unverified_draft" data-ai-job-id="${esc(job.id)}">
        <div class="workflow-ai-draft-head"><div><span class="badge violet">AI 研判草稿</span><b>${job.trigger === 'manual_answer' ? '本次研究综合研判' : job.trigger === 'manual_test' ? '连接与格式测试草稿' : '新增官方披露研判草稿'}</b></div><span>${verified ? '已人工核验 · 仍不计入证据' : '未核验 · 不计入证据'}</span></div>
        <div class="workflow-ai-draft-guard" role="note">以下内容由 DeepSeek 基于本次冻结证据生成，是待人工核验的草稿，不是市场事实、投资建议或交易指令。</div>
        <div class="workflow-ai-draft-meta"><span>${esc(job.model || 'DeepSeek')}</span><span>证据 ${esc(formatHypothesisTime(job.evidenceAsOf))}</span><span>生成 ${esc(formatHypothesisTime(job.finishedAt))}</span><span>${usage.total_tokens ? `${Number(usage.total_tokens)} tokens` : '服务商未返回 token 用量'}</span><b>${esc(reviewLabels[reviewStatus] || reviewStatus)}</b></div>
        <p><b>直接回答（置信度：${esc({ high: '较高', medium: '中等', low: '较低' }[output.confidence] || '较低')}）</b><br>${esc(output.summary || '')}</p>
        <details><summary>查看事实摘录、推断、缺口与反证</summary>
          <h4>事实摘录（仍需核对原文）</h4><ul>${(output.facts || []).map(row => `<li>${esc(row)}</li>`).join('') || '<li>无</li>'}</ul>
          <h4>支持依据</h4><ul>${(output.supportingEvidence || []).map(row => `<li>${esc(row)}</li>`).join('') || '<li>模型未单列</li>'}</ul>
          <h4>反对依据</h4><ul>${(output.counterEvidence || []).map(row => `<li>${esc(row)}</li>`).join('') || '<li>模型未单列</li>'}</ul>
          <h4>AI 推断</h4><ul>${(output.inferences || []).map(row => `<li>${esc(row)}</li>`).join('') || '<li>无</li>'}</ul>
          <h4>待补证与反证</h4><ul>${[...(output.gaps || []), ...(output.falsifiers || [])].map(row => `<li>${esc(row)}</li>`).join('') || '<li>无</li>'}</ul>
          <h4>下一步核验</h4><ul>${(output.nextChecks || []).map(row => `<li>${esc(row)}</li>`).join('') || '<li>无</li>'}</ul>
          <small>引用：${(output.citations || []).map(esc).join('；') || '模型未返回可验证引用，草稿已降级'}</small>
        </details>
        ${!verified ? `<label class="workflow-ai-verify"><input type="checkbox" data-ai-draft-verify-check><span>我已核对公告原文、发布日期与引用范围</span><button class="btn sm" disabled data-wf-action="ai_draft_verify" data-wf-id="${esc(item.id)}" data-job-id="${esc(job.id)}">确认人工核验</button></label>` : `<div class="workflow-ai-verified">✓ 人工核验于 ${esc(formatHypothesisTime(job.humanVerifiedAt))}</div>`}
        <div class="workflow-ai-draft-actions"><button class="btn sm ${verified ? '' : 'primary'}" data-wf-action="ai_draft_evidence" data-wf-id="${esc(item.id)}" data-job-id="${esc(job.id)}">核对原始证据</button><button class="btn sm ${verified ? 'primary' : ''}" data-wf-action="ai_draft_review" data-wf-id="${esc(item.id)}" data-job-id="${esc(job.id)}">填入复盘草稿</button><button class="btn sm ghost" data-wf-action="ai_draft_dismiss" data-wf-id="${esc(item.id)}" data-job-id="${esc(job.id)}">不采用</button></div>
      </article>`;
    }).join('');
    const canRun = item.status === 'active';
    return `<article class="workflow-item research-task-item" data-status="${esc(item.effectiveStatus)}" data-workflow-id="${esc(item.id)}" ${visible ? '' : 'hidden'}>
      <div class="research-task-row" ${selected ? 'hidden' : ''}><div><div class="research-task-meta"><span class="badge ${status[1]}">${esc(presentation.label)}</span><span>${esc(target.name || target.code || '研究对象')}</span><time>${presentation.lastAt ? esc(formatHypothesisTime(presentation.lastAt)) : '尚无读取记录'}</time></div><h3>${esc(item.title || item.question || '未命名研究')}</h3><p>${esc(item.question || '')}</p><small>下一步：${esc(presentation.nextStep)}</small></div><button type="button" class="btn" data-research-open="${esc(item.id)}">查看研究</button></div>
      <div class="research-task-detail" ${selected ? '' : 'hidden'}>
      <button type="button" class="btn ghost" data-research-back>← 返回研究列表</button>
      <div class="workflow-item-head"><div><span class="badge ${status[1]}">${esc(presentation.label)}</span><b class="workflow-title" tabindex="-1">${esc(item.title || '未命名流程')}</b></div><time>${item.dueAt ? `复盘 ${esc(formatHypothesisTime(item.dueAt))}` : '无到期时间'}</time></div>
      <div class="workflow-target"><b>${esc(target.name || target.code || target.type || '研究对象')}</b>${target.code ? `<span>${esc(target.code)}</span>` : ''}<span>${Number(item.reviewDays || 0)} 个工作日</span></div>
      <p>${esc(item.question || '')}</p>
      <p class="research-next-step">下一步：${esc(presentation.nextStep)}</p>
      ${resultCard}
      ${aiDraftCards}
      <details class="research-records" data-research-panel="records"><summary>研究记录 · 读取、AI 草稿与人工核验</summary><ol class="research-record-list">${researchTimeline(item).map(entry => `<li data-kind="${esc(entry.kind)}"><time>${entry.at ? esc(formatHypothesisTime(entry.at)) : '时间未记录'}</time><div><b>${esc(entry.label)}</b><p>${esc(entry.summary || '')}</p></div></li>`).join('') || '<li>尚无记录。查看页面不会自动执行研究。</li>'}</ol><p>这里只显示明确归属于本研究的记录；填入复盘草稿不等于已保存人工结论。</p></details>
      <details class="research-methods" data-research-panel="methods"><summary>研究方法、服务与原始证据</summary><div class="workflow-source-tags">${sourceTags}</div>${lineageCard}${watchCard}${dutyCard}
      <details class="workflow-run"><summary>${latest ? `最近执行 ${esc(formatHypothesisTime(latest.ranAt))} · 成功 ${Number(latest.summary?.ok || 0)} / ${Number(latest.summary?.selected || 0)}` : '尚未执行来源读取'}</summary>${runRows ? `<ul>${runRows}</ul>` : '<div class="empty compact">执行后会记录各来源的事实摘要、最终上游和失败原因，但不会自动下结论。</div>'}</details>${comparisonCard}${timelineCard}</details>
      <div class="workflow-item-actions">
        ${canRun ? `<button class="btn sm primary" data-wf-action="run" data-wf-id="${esc(item.id)}">执行一次</button>` : ''}
        ${item.status === 'active' ? `<button class="btn sm" data-wf-action="pause" data-wf-id="${esc(item.id)}">暂停</button>` : ''}
        ${item.status === 'paused' ? `<button class="btn sm" data-wf-action="resume" data-wf-id="${esc(item.id)}">继续</button>` : ''}
        <button class="btn sm" data-wf-action="copy" data-wf-id="${esc(item.id)}">${item.kind === 'template' ? '从模板创建' : '复制为草稿'}</button>
        ${card ? `<button class="btn sm" data-wf-action="ask" data-wf-id="${esc(item.id)}">${answerButtonLabel}</button>` : ''}
        ${card && (item.outputs || []).includes('review_note') ? `<button class="btn sm" data-wf-action="review-draft" data-wf-id="${esc(item.id)}">填入复盘草稿</button>` : ''}
        ${['active', 'paused'].includes(item.status) ? `<button class="btn sm ghost" data-wf-action="complete" data-wf-id="${esc(item.id)}">标记完成</button>` : ''}
        <button class="btn sm ghost danger" data-wf-action="delete" data-wf-id="${esc(item.id)}">删除</button>
      </div>
      </div>
    </article>`;
  }).join('');
  if (!selectedResearchId && !count(researchListFilter)) root.insertAdjacentHTML('beforeend', '<div class="empty compact">这个分类暂时没有研究，可切换“全部”查看其他记录。</div>');
  root.querySelectorAll('details[data-research-panel]').forEach(el => { el.open = openPanels.has(`${el.closest('[data-workflow-id]')?.dataset.workflowId}:${el.dataset.researchPanel}`); });
  if (activeWorkflowAttention) requestAnimationFrame(() => renderWorkflowAttentionContext(container));
  if (pendingWorkflowFocus) requestAnimationFrame(() => focusResearchWorkflow(container, pendingWorkflowFocus));
}

async function openWorkflowDeleteDialog(container, workflow) {
  workflowDeletePreview = null;
  workflowDeleteTarget = workflow;
  const dialog = container.querySelector('#st-workflow-delete-dialog');
  const body = container.querySelector('#st-workflow-delete-body');
  const confirmButton = container.querySelector('#st-workflow-delete-confirm');
  body.innerHTML = '<div class="empty compact">正在核对执行记录、AI 草稿和提醒…</div>';
  confirmButton.disabled = true;
  confirmButton.textContent = '永久删除';
  dialog.showModal();
  container.querySelector('#st-workflow-delete-title')?.focus?.({ preventScroll: true });
  try {
    const result = await api.mutateResearchWorkflow('delete_preview', { workflowId: workflow.id });
    workflowDeletePreview = result.preview;
    const preview = result.preview;
    body.innerHTML = `
      <section class="workflow-delete-summary">
        <span class="badge red">${preview.kind === 'template' ? '模板' : '研究流程'}</span>
        <h3>${esc(preview.title)}</h3>
        <div class="workflow-result-metrics"><span><b>${Number(preview.runCount || 0)}</b>次执行</span><span><b>${Number(preview.evidenceCount || 0)}</b>条候选证据</span><span><b>${Number(preview.aiJobCount || 0)}</b>份 AI 记录</span><span><b>${Number(preview.attentionCount || 0)}</b>条提醒</span></div>
        <ul>${(preview.consequences || []).map(row => `<li>${esc(row)}</li>`).join('')}</ul>
        <p>${esc(preview.boundary)}</p>
        <label class="workflow-delete-confirmation"><input type="checkbox" data-workflow-delete-check><span>我已了解以上内容将被永久删除，且无法撤销</span></label>
      </section>`;
  } catch (error) {
    body.innerHTML = `<div class="empty compact">${esc(error.message || '无法生成删除预览，请刷新后重试')}</div>`;
  }
}

function reducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

function revealWorkflowAttentionTarget(target, attentionTarget = {}) {
  if (!target) return;
  const view = attentionTarget?.view;
  if (['latest_change', 'ai_draft'].includes(view)) target.querySelector('.research-methods')?.setAttribute('open', '');
  const comparison = target.querySelector('.workflow-comparison');
  const comparisonDetails = comparison?.querySelector('details');
  const timeline = target.querySelector('.workflow-evidence-timeline');
  const watch = target.querySelector('.workflow-watch');
  const aiDraft = attentionTarget?.jobId
    ? [...target.querySelectorAll('.workflow-ai-draft')].find(row => row.dataset.aiJobId === String(attentionTarget.jobId))
    : target.querySelector('.workflow-ai-draft');
  if (view === 'latest_change') {
    if (comparisonDetails) comparisonDetails.open = true;
    if (timeline) timeline.open = true;
    (comparison || timeline || watch)?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
  } else if (view === 'ai_draft' && aiDraft) {
    aiDraft.querySelector('details')?.setAttribute('open', '');
    aiDraft.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
    aiDraft.classList.add('workflow-focus');
    setTimeout(() => aiDraft.classList.remove('workflow-focus'), 3200);
  } else if (view === 'latest_result') {
    const result = target.querySelector('.workflow-result-card');
    const run = target.querySelector('.workflow-run');
    if (!result && run) target.querySelector('.research-methods')?.setAttribute('open', '');
    if (run) run.open = true;
    (result || run)?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
    result?.classList.add('workflow-focus');
    setTimeout(() => result?.classList.remove('workflow-focus'), 3200);
  }
}

function renderWorkflowAttentionContext(container) {
  container.querySelectorAll('.workflow-attention-context').forEach(row => row.remove());
  if (!activeWorkflowAttention?.target?.entityId) return;
  const card = [...container.querySelectorAll('.workflow-item')]
    .find(row => row.dataset.workflowId === String(activeWorkflowAttention.target.entityId));
  if (!card) return;
  const status = activeWorkflowAttention.disposition?.status || 'pending';
  const labels = { pending: '尚未查看', opened: '已查看', in_progress: '处理中', resolved: '已处理' };
  const context = document.createElement('section');
  context.className = 'workflow-attention-context';
  context.dataset.state = status;
  context.innerHTML = `<div><b>来自研究值守提醒</b><span>${esc(labels[status] || status)}</span></div>
    <p>已定位到本次变化对应的研究流程；打开不等于处理完成。</p>
    <div class="workflow-attention-actions">
      <button class="btn sm primary" data-workflow-attention-action="show-change">查看证据差异</button>
      ${status === 'opened' ? '<button class="btn sm" data-workflow-attention-action="start">开始处理</button>' : ''}
      ${status === 'resolved'
        ? '<button class="btn sm ghost" data-workflow-attention-action="reopen">重新处理</button>'
        : '<button class="btn sm" data-workflow-attention-action="resolve">标记已处理</button>'}
      <button class="btn sm ghost" data-workflow-attention-action="return">返回提醒中心</button>
    </div>`;
  card.querySelector('.workflow-item-head')?.after(context);
  card.dataset.attentionState = status;
}

function focusResearchWorkflow(container, workflowId, attentionTarget = null) {
  const id = String(workflowId || '');
  if (!id) return null;
  if (selectedResearchId !== id && (researchWorkflowData?.items || []).some(item => item.id === id)) {
    selectedResearchId = id;
    pendingWorkflowFocus = '';
    renderResearchWorkflows(container);
  }
  const rows = [...container.querySelectorAll('.workflow-item[data-workflow-id]')];
  const target = rows.find(row => row.dataset.workflowId === id);
  if (!target) {
    pendingWorkflowFocus = id;
    return null;
  }
  pendingWorkflowFocus = '';
  rows.forEach(row => row.classList.toggle('workflow-focus', row === target));
  revealWorkflowAttentionTarget(target, attentionTarget || {});
  target.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
  target.querySelector('.workflow-title')?.focus({ preventScroll: true });
  setTimeout(() => target.classList.remove('workflow-focus'), 3200);
  return target;
}

function focusResearchHypothesis(container, hypothesisId) {
  const target = [...container.querySelectorAll('.hypothesis-item')]
    .find(row => row.dataset.hypothesisId === String(hypothesisId || ''));
  if (!target) return null;
  target.closest('details.hypothesis-lab')?.setAttribute('open', '');
  target.classList.add('workflow-focus');
  target.querySelector('.hypothesis-title')?.focus({ preventScroll: true });
  target.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
  target.querySelector('.hypothesis-timeline')?.setAttribute('open', '');
  setTimeout(() => target.classList.remove('workflow-focus'), 3200);
  return target;
}

const HYP_STATUS = {
  observing: ['观察中', 'cyan'], review_due: ['待复盘', 'amber'],
  completed: ['已完成', 'cyan'], archived: ['已归档', 'gray'], invalid: ['需检查', 'red'],
};
const HYP_OUTCOME = {
  supported: '支持', mixed: '混合', not_supported: '不支持', invalid: '事件失效',
};
const EVIDENCE_KIND = {
  official_disclosure: ['官方公告', 'official'],
  relative_performance: ['相对表现', 'market'],
  market_context: ['市场基准', 'control'],
};

function formatHypothesisTime(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value || '--';
  return d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

async function refreshHypotheses(container) {
  try {
    hypothesisData = await api.researchHypotheses();
    renderHypotheses(container);
  } catch {
    container.querySelector('#st-hyp-list').innerHTML = '<div class="empty">研究假设服务暂不可用，不影响其他策略功能</div>';
  }
}

function renderHypotheses(container) {
  const root = container.querySelector('#st-hyp-list');
  if (!root) return;
  const summary = hypothesisData?.summary || {};
  container.querySelector('#st-hyp-summary').innerHTML = `观察中 <b>${summary.observing || 0}</b> · 待复盘 <b>${summary.review_due || 0}</b> · 已完成 <b>${summary.completed || 0}</b> · 候选证据 <b>${summary.candidateEvidence || 0}</b>`;
  const items = (hypothesisData?.items || []).filter(row => row.effectiveStatus !== 'archived');
  if (!items.length) {
    root.innerHTML = '<div class="empty">还没有研究假设。到总览的事件影响雷达，选择观察窗口并保存一条事件。</div>';
    return;
  }
  root.innerHTML = items.map(item => {
    const baseline = item.baseline || {};
    const status = HYP_STATUS[item.effectiveStatus] || HYP_STATUS.invalid;
    const review = item.review || {};
    const watches = (baseline.watchlist || []).map(row => `<span>${esc(row.name || row.code)}</span>`).join('');
    const sectors = (baseline.sectors || []).slice(0, 6).map(row => `<span>${esc(row)}</span>`).join('');
    const candidates = (item.evidenceCandidates || []).slice(0, 16);
    const evidenceState = item.evidenceState || {};
    const marketBaseline = item.marketBaseline || {};
    const baselineWatch = (marketBaseline.watchlist || []).map(row => `${esc(row.name || row.code)} ${esc(row.price ?? '--')}`).join(' / ');
    const timeline = candidates.map(row => {
      const kind = EVIDENCE_KIND[row.kind] || ['候选事实', 'other'];
      const source = row.source || {};
      return `<li class="hypothesis-evidence-row" data-kind="${esc(kind[1])}">
        <time>${esc(formatHypothesisTime(row.knowableAt))}</time>
        <div><div class="hypothesis-evidence-title"><span>${kind[0]}</span><b>${esc(row.label || '未命名证据')}</b></div>
        <ul>${(row.facts || []).slice(0, 4).map(fact => `<li>${esc(fact)}</li>`).join('')}</ul>
        <small>${esc(source.name || '来源待确认')} · ${esc(source.tier || 'unknown')} · ${esc(row.interpretation || '')}</small></div>
      </li>`;
    }).join('');
    const due = item.effectiveStatus === 'review_due';
    return `<article class="hypothesis-item" data-status="${esc(item.effectiveStatus)}" data-hypothesis-id="${esc(item.id)}">
      <div class="hypothesis-head">
        <span class="badge ${status[1]}">${status[0]}</span>
        <b class="hypothesis-title" tabindex="-1">${esc(baseline.title || '未命名研究假设')}</b>
        <time>复盘 ${esc(formatHypothesisTime(item.reviewDueAt))}</time>
      </div>
      <p class="hypothesis-statement">${esc(item.statement)}</p>
      <div class="hypothesis-path"><span>行业</span>${sectors || '<em>待确认</em>'}<i>→</i><span>自选</span>${watches || '<em>未命中</em>'}</div>
      <details><summary>查看创建时事实、观察清单与反证条件</summary>
        <div class="hypothesis-evidence">
          <div><b>创建时来源</b>${(baseline.sources || []).map(row => esc(row.name)).join(' / ') || '待确认'} · 质量 ${esc(baseline.quality?.score ?? '--')}</div>
          <ol>${(item.observationChecklist || []).map(row => `<li>${esc(row.label)}</li>`).join('')}</ol>
          <div class="hypothesis-falsifiers"><b>出现以下情况应削弱或推翻</b><ul>${(item.falsifiers || []).map(row => `<li>${esc(row)}</li>`).join('')}</ul></div>
        </div>
      </details>
      <details class="hypothesis-timeline" ${due && candidates.length ? 'open' : ''}><summary>候选证据时间线（${candidates.length}）· 只收集事实，不自动下结论</summary>
        <div class="hypothesis-baseline"><b>对照基线</b><span>${marketBaseline.capturedAt ? esc(formatHypothesisTime(marketBaseline.capturedAt)) : '尚未建立'}</span><span>${baselineWatch || '暂无自选价格基线'}</span><span>${esc(marketBaseline.benchmark?.name || '市场基准')} ${esc(marketBaseline.benchmark?.price ?? '--')}</span></div>
        ${timeline ? `<ol class="hypothesis-timeline-list">${timeline}</ol>` : '<div class="empty compact">点击“收集候选证据”建立创建时基线；之后按日期更新相对表现与官方公告。</div>'}
        ${evidenceState.errors?.length ? `<div class="hypothesis-evidence-errors">部分来源暂不可用：${evidenceState.errors.slice(0, 3).map(esc).join('；')}</div>` : ''}
      </details>
      ${review.outcome ? `<div class="hypothesis-review-result"><b>你的结论：${esc(HYP_OUTCOME[review.outcome] || review.outcome)}</b><span>${esc(review.note || '')}</span>
        ${(review.falsifierHits || []).length ? `<small>命中反证：${review.falsifierHits.map(esc).join('；')}</small>` : ''}
        ${(review.dataGaps || []).length ? `<small>数据缺口：${review.dataGaps.map(esc).join('；')}</small>` : ''}</div>` : ''}
      ${!review.outcome ? `<details class="hypothesis-review-box" ${due ? 'open' : ''}><summary>${due ? '观察窗口已结束，填写结论' : '事件提前失效或已有充分证据？可提前复盘'}</summary><div class="hypothesis-review-form">
        <select data-hyp-outcome aria-label="假设复盘结论">
          <option value="mixed">混合：部分证据成立</option><option value="supported">支持</option>
          <option value="not_supported">不支持</option><option value="invalid">事件失效</option>
        </select>
        <textarea data-hyp-note placeholder="记录支持证据、反证，以及哪些信息是后来才知道的…"></textarea>
        <fieldset class="hypothesis-falsifier-checks"><legend>本次命中了哪些预设反证？（可多选）</legend>
          ${(item.falsifiers || []).map(row => `<label><input type="checkbox" data-hyp-falsifier value="${esc(row)}"><span>${esc(row)}</span></label>`).join('')}
        </fieldset>
        <textarea data-hyp-gaps placeholder="仍缺少哪些数据？每行一项，例如：官方公告原文、板块成交额对照…"></textarea>
        <button class="btn sm primary" data-hyp-action="review" data-hyp-id="${esc(item.id)}">确认复盘结论</button>
      </div></details>` : ''}
      <div class="hypothesis-actions">
        ${!review.outcome ? `<button class="btn sm" data-hyp-action="evidence" data-hyp-id="${esc(item.id)}">收集候选证据</button>` : ''}
        <button class="btn sm" data-hyp-action="ask" data-hyp-id="${esc(item.id)}">让 DeepSeek 按反证复盘</button>
        <button class="btn sm ghost" data-hyp-action="archive" data-hyp-id="${esc(item.id)}">归档</button>
      </div>
    </article>`;
  }).join('');
}

async function refreshResearchMemory(container) {
  try {
    researchMemoryData = await api.researchMemory();
    state.researchMemory = researchMemoryData;
    renderResearchMemory(container);
  } catch {
    container.querySelector('#st-memory-list').innerHTML = '<div class="empty">研究记忆暂不可用，不影响原始复盘与假设</div>';
  }
}

function renderResearchMemory(container) {
  const root = container.querySelector('#st-memory-list');
  if (!root || !researchMemoryData) return;
  const summary = researchMemoryData.summary || {};
  const prefs = researchMemoryData.preferences || {};
  const toggle = container.querySelector('#st-memory-enabled');
  toggle.checked = prefs.enabled !== false;
  container.querySelector('#st-memory-summary').innerHTML = `已确认记忆 <b>${summary.visible || 0}</b> · 已写方法改进 <b>${summary.withLesson || 0}</b> · 含数据缺口 <b>${summary.withDataGaps || 0}</b>${summary.hidden ? ` · 已隐藏 <b>${summary.hidden}</b>` : ''}`;
  const patterns = researchMemoryData.patterns || {};
  const patternRoot = container.querySelector('#st-memory-patterns');
  const minimum = Number(patterns.minimumSampleForPattern || 3);
  if ((summary.visible || 0) < minimum) {
    patternRoot.innerHTML = `<span>再积累 ${Math.max(0, minimum - Number(summary.visible || 0))} 条确认复盘后，才汇总重复出现的数据缺口与反证结构，避免小样本被包装成规律。</span>`;
  } else {
    const gaps = (patterns.frequentDataGaps || []).slice(0, 4);
    patternRoot.innerHTML = `<b>已确认记录中的重复结构</b><span>反证命中 ${Number(patterns.falsifierHitCount || 0)} 次</span>${gaps.map(row => `<span>${esc(row.label)} × ${Number(row.count || 0)}</span>`).join('') || '<span>暂未出现重复数据缺口</span>'}`;
  }
  container.querySelector('#st-memory-boundary').textContent = researchMemoryData.boundary || '只使用你明确确认的记录。';
  const items = researchMemoryData.items || [];
  if (!items.length) {
    root.innerHTML = '<div class="empty">完成一次研究假设复盘后，这里会形成第一条可追溯记忆。不会从收益结果自动生成经验。</div>';
    return;
  }
  root.innerHTML = items.map(memory => `<article class="research-memory-item ${memory.hidden ? 'is-hidden' : ''}">
    <div class="research-memory-title"><div><span class="badge ${memory.outcome === 'not_supported' || memory.outcome === 'invalid' ? 'amber' : 'cyan'}">${esc(memory.outcomeLabel)}</span><b>${esc(memory.title)}</b></div><time>${esc(formatHypothesisTime(memory.reviewedAt))}</time></div>
    <p>${esc(memory.conclusion || '未填写结论说明')}</p>
    <div class="research-memory-facts">
      ${(memory.falsifierHits || []).length ? `<span><b>命中反证</b>${memory.falsifierHits.map(esc).join('；')}</span>` : '<span><b>命中反证</b>未记录</span>'}
      ${(memory.dataGaps || []).length ? `<span><b>数据缺口</b>${memory.dataGaps.map(esc).join('；')}</span>` : '<span><b>数据缺口</b>未记录</span>'}
    </div>
    <label class="research-memory-lesson"><span>以后遇到相似结构，我要改进什么？</span><textarea data-memory-lesson placeholder="由你确认的方法改进；DeepSeek 可以协助起草，但不会自动保存">${esc(memory.lesson || '')}</textarea></label>
    <div class="hypothesis-actions">
      <button class="btn sm primary" data-memory-action="update_lesson" data-memory-id="${esc(memory.id)}">保存方法改进</button>
      <button class="btn sm" data-memory-action="ask" data-memory-id="${esc(memory.id)}">让 DeepSeek 帮我总结</button>
      <button class="btn sm ghost" data-memory-action="${memory.hidden ? 'restore' : 'hide'}" data-memory-id="${esc(memory.id)}">${memory.hidden ? '恢复显示' : '隐藏记忆'}</button>
    </div>
    <small>来源：你确认的假设复盘 · 原始记录不会被这里的编辑或隐藏操作修改</small>
  </article>`).join('');
}

function todayStr() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function renderJournal(container) {
  const list = loadJournal();
  const el = container.querySelector('#st-jlist');
  if (list.length) {
    el.innerHTML = list.map(e => `
      <div class="journal-entry">
        <div class="je-head"><span>${esc(e.date)}</span><button class="btn sm ghost" data-del="${esc(e.date)}" style="height:22px;font-size:10.5px">删除</button></div>
        <div class="je-body">${esc(e.text)}</div>
      </div>`).join('');
  } else {
    emptyState(el, '📔', '还没有日记', '收盘后用模板写复盘，或点「🤖 让 DeepSeek 生成复盘」——让记忆长出年轮。');
  }
}

export async function refresh(container, data) {
  init(container);
  const em = data.emotion;
  if (!em) return;
  lastEm = em;
  if (calRender) calRender();
  const engine = em.engine || {};
  const raw = engine.raw || {};
  const adv = engine.advice || {};

  container.querySelector('#st-diag-date').textContent = em.date || '--';
  const color = PHASE_COLORS[engine.color] || '#e9eef8';
  container.querySelector('#st-diag').innerHTML = `
    <div style="display:flex;gap:18px;align-items:center;flex-wrap:wrap;margin-bottom:12px">
      <div style="font-size:44px;font-weight:800;line-height:1;color:${color};text-shadow:0 0 28px ${color}55" class="num">${engine.temp ?? '--'}<span style="font-size:16px;color:var(--text-3)">°</span></div>
      <div>
        <div><span class="badge lg ${esc(engine.color || 'gray')}">${esc(engine.phase || '--')}</span></div>
        <div style="font-size:12px;color:var(--text-2);margin-top:5px">研究仓位区间 <b style="font-size:17px;color:${color}">${esc(adv.position || '--')}</b> · ${esc(adv.style || '--')}</div>
        <div style="font-size:11px;color:var(--text-3);margin-top:5px">数据覆盖 ${engine.coverage ?? 0}% · 数据质量分 ${engine.confidence ?? 0} · 信号一致度 ${engine.consensus ?? 0}%</div>
      </div>
    </div>
    <div class="advice-card">
      <div class="advice-title">引擎诊断</div>
      <div class="advice-desc">${esc(engine.narrative || '--')}</div>
    </div>
    <div style="margin-top:10px;font-size:11.5px;color:var(--text-3);line-height:1.7">
      ${esc(adv.phase_desc || '')}
    </div>
    <div style="margin-top:10px;display:flex;gap:7px;flex-wrap:wrap">
      ${(adv.scenarios || []).map(s => `<span class="badge ${s.active ? 'amber' : 'gray'}" title="${esc(s.condition)} · ${esc(s.action)}">${s.active ? '● ' : ''}${esc(s.name)}</span>`).join('')}
    </div>`;

  // 仓位矩阵高亮
  container.querySelectorAll('#st-matrix .pos-cell').forEach(c => {
    c.classList.toggle('hit', c.dataset.phase === engine.phase);
  });

  // 风险清单
  container.querySelector('#st-risks').innerHTML = (engine.risks || []).map(r =>
    `<div class="flag warn"><span class="f-dot"></span><span>${esc(r)}</span></div>`).join('') ||
    '<div class="empty">无风险信号</div>';

  // 贡献榜
  const sig = (engine.signals || []).filter(s => s.avail).sort((a, b) => b.contribution - a.contribution);
  container.querySelector('#st-contrib').innerHTML = sig.slice(0, 6).map(s => `
    <div style="display:flex;align-items:center;gap:10px;padding:7px 2px;border-bottom:1px solid rgba(148,163,184,.06)">
      <span style="font-size:12px;color:var(--text-2);flex:0 0 108px">${esc(s.name)}</span>
      <div style="flex:1;height:7px;border-radius:4px;background:rgba(148,163,184,.1);position:relative">
        <div style="position:absolute;top:0;bottom:0;left:50%;width:1px;background:rgba(148,163,184,.3)"></div>
        <div style="position:absolute;top:0;bottom:0;${s.contribution >= 0 ? 'left:50%' : 'right:50%'};width:${Math.min(50, Math.abs(s.contribution) / 40 * 50)}%;border-radius:4px;background:${s.contribution >= 0 ? 'linear-gradient(90deg,#f0b90b,#f6465d)' : 'linear-gradient(90deg,#4f8cff,#22d3ee)'}"></div>
      </div>
      <span class="num" style="flex:0 0 46px;text-align:right;font-weight:700;color:${s.contribution >= 0 ? 'var(--amber)' : 'var(--accent)'}">${s.contribution > 0 ? '+' : ''}${s.contribution}</span>
    </div>`).join('');
}
