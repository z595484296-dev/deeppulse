/* 深脉 DeepPulse — 统一提醒中心与注意力调度 */

import { attentionDecision, makeAttentionItem, nextMorning } from './attention.js?v=2.5.14';
import { api } from './api.js?v=2.5.14';
import {
  attentionLearningContext, bus, loadAttentionInbox, loadAttentionPreferences,
  pushAttentionItem, resetAttentionLearning, saveAttentionPreferences, syncProfile,
} from './store.js?v=2.5.14';
import { esc, toast } from './util.js?v=2.5.14';

let navigate = async () => false;
let digestTimer = null;
let initialized = false;
let knownIds = new Set();
let deliverySnapshot = { channels: {}, recent: [] };
let triageSnapshot = null;
let triageRequest = null;
const relevanceDrafts = new Map();
const expandedDigestIds = new Set();
const $ = selector => document.querySelector(selector);
const KIND_LABELS = { phase: '情绪阶段', move: '盘中异动', price: '价格条件', routine: '主动日程', event: '事件影响', hypothesis_review: '假设复盘', research_watch: '研究值守', research_workflow_review: '研究流程复盘', system: '系统更新' };
const FEEDBACK_LABELS = { helpful: '有用', too_frequent: '少一点', irrelevant: '不相关' };
const DISPOSITION_LABELS = {
  pending: '待处理', opened: '已查看', in_progress: '处理中', resolved: '已处理',
  snoozed: '已稍后', dismissed: '已忽略', superseded: '目标已变化',
};

function isExpired(item, now = Date.now()) {
  return Number(item?.expiresAt) > 0 && now >= Number(item.expiresAt);
}

function timeLabel(timestamp) {
  const date = new Date(Number(timestamp) || Date.now());
  return date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

function readableText(value) {
  const text = String(value || '').trim();
  return !!text && !text.includes('\ufffd') && (text.match(/\?/g) || []).length < Math.max(3, Math.floor(text.length * .12));
}

function safeFallbackItem(item) {
  const row = { ...item };
  const bad = ['title', 'detail', 'reason'].filter(key => String(row[key] || '').trim() && !readableText(row[key]));
  if (!bad.length) return { ...row, displayState: 'readable', actionable: true };
  if (bad.includes('title')) row.title = '一条历史提醒需要整理';
  if (bad.includes('detail')) row.detail = '原始说明无法正确解码。可核对现有来源和时间，或将其标记为已处理。';
  if (bad.includes('reason')) row.reason = '历史文本异常；系统没有猜测或补写原始含义';
  return { ...row, displayState: 'legacy_unreadable', actionable: false };
}

function deliveryTrace(itemId) {
  const labels = { desktop: 'Windows', epaper: '墨水屏' };
  const statusLabels = { queued: '等待重试', claimed: '发送中', delivered: '已送达', failed: '失败', dismissed: '已忽略' };
  const latest = new Map();
  (deliverySnapshot.recent || []).forEach(row => {
    const matches = String(itemId) === String(row?.itemId || row?.batchId || '');
    if (matches && !latest.has(row.channel)) latest.set(row.channel, row);
  });
  if (!latest.size) return '';
  return `<div class="attention-delivery-trace" aria-label="终端送达记录">${[...latest.values()].map(row => {
    const when = row.deliveredAt || row.acknowledgedAt || row.claimedAt;
    const failed = row.status === 'failed';
    return `<div class="attention-delivery-chip ${esc(row.status || '')}">
      <span>${esc(labels[row.channel] || row.channel)} · ${esc(statusLabels[row.status] || row.status || '未知')}${when ? ` · ${timeLabel(when)}` : ''}${Number(row.attempts) > 1 ? ` · 第 ${Number(row.attempts)} 次` : ''}</span>
      ${failed ? `<button class="attention-retry" data-delivery-retry="${esc(row.channel)}" data-delivery-item="${esc(row.itemId)}" title="重新排队投递">重试${row.kind === 'digest' ? '本摘要' : ''}</button>` : ''}
      ${failed && row.error ? `<small>${esc(row.error)}</small>` : ''}
    </div>`;
  }).join('')}</div>`;
}

function digestBatches() {
  const batches = new Map();
  (deliverySnapshot.recent || []).forEach(row => {
    if (row?.kind !== 'digest') return;
    const id = String(row.batchId || row.itemId || '');
    if (!id) return;
    const current = batches.get(id) || { ...row, id, receipts: [] };
    current.receipts.push(row);
    if ((Number(row.windowEnd) || 0) > (Number(current.windowEnd) || 0)) Object.assign(current, row, { id });
    batches.set(id, current);
  });
  return [...batches.values()].sort((a, b) => Number(b.windowEnd || b.claimedAt || 0) - Number(a.windowEnd || a.claimedAt || 0)).slice(0, 12);
}

function digestCard(batch, groups) {
  const memberIds = Array.isArray(batch.memberIds) ? batch.memberIds.map(String) : [];
  const rawItems = new Map(loadAttentionInbox().map(item => [String(item?.id || ''), item]));
  const groupFor = memberId => groups.find(group => String(group.id) === memberId
    || (group.memberIds || []).map(String).includes(memberId));
  const resolved = memberIds.map(memberId => ({ memberId, group: groupFor(memberId), raw: rawItems.get(memberId) }));
  const activeCount = resolved.filter(row => row.group && row.group.actionable !== false && !isExpired(row.group)).length;
  const expanded = expandedDigestIds.has(batch.id);
  const domId = `digest-members-${batch.id.replace(/[^a-z0-9_-]/gi, '-')}`;
  const categoryText = Object.entries(batch.categoryCounts || {})
    .map(([kind, count]) => `${KIND_LABELS[kind] || '其他事项'} ${Number(count) || 0}`).join(' · ');
  const count = Number(batch.memberCount) || memberIds.length;
  const rows = resolved.map(({ memberId, group, raw }) => {
    const title = group?.title || raw?.title || `历史事项 ${memberId.slice(-8)}`;
    const status = group ? (isExpired(group) ? '已过期' : (DISPOSITION_LABELS[dispositionStatus(group)] || '当前可用')) : '已进入历史';
    return `<li><div><b>${esc(title)}</b><small>${esc(status)}${group?.createdAt || raw?.createdAt ? ` · ${timeLabel(group?.createdAt || raw?.createdAt)}` : ''}</small></div>
      ${group?.target?.fingerprint ? `<button class="btn sm" data-digest-member="${esc(group.id)}">查看</button>` : '<span class="attention-digest-archived">仅留档</span>'}</li>`;
  }).join('');
  return `<article class="attention-digest-card" data-digest-id="${esc(batch.id)}">
    <button class="attention-digest-toggle" data-digest-toggle aria-expanded="${expanded}" aria-controls="${esc(domId)}">
      <span><b>${esc(batch.title || `市场摘要 · ${count} 项`)}</b><small>${esc(categoryText || `${count} 项关注更新`)} · ${timeLabel(batch.windowStart)}–${timeLabel(batch.windowEnd)}</small></span>
      <span>${expanded ? '收起' : `展开 ${count} 项`}</span>
    </button>
    <div class="attention-digest-meta">原 ${count} 项 · 当前 ${activeCount} 项可继续查看</div>
    ${deliveryTrace(batch.id)}
    <ol id="${esc(domId)}" class="attention-digest-members" ${expanded ? '' : 'hidden'}>${rows || '<li><div><b>这份摘要已进入历史记录</b><small>当前无法恢复成员详情，不会补发或改动事项状态。</small></div></li>'}</ol>
  </article>`;
}

function rawFallbackGroups() {
  return loadAttentionInbox().slice().reverse().map(item => {
    const display = safeFallbackItem(item);
    return {
      ...display, type: 'item', memberIds: [item.id], count: 1,
      unreadCount: !display.actionable || item.readAt || isExpired(item) ? 0 : 1, items: [display],
    };
  });
}

function clusterEvidence(group) {
  if (group.type !== 'cluster') return '';
  return `<details class="attention-cluster-evidence">
    <summary>展开 ${Number(group.count) || 0} 条原始事件</summary>
    <div>${(group.items || []).map(item => `<article>
      <b>${esc(item.title || '市场事件')}</b>
      <time>${timeLabel(item.createdAt)}</time>
      <p>${esc(item.detail || '')}</p>
      <small>${esc(item.reason || '')}</small>
    </article>`).join('')}</div>
    <small class="attention-cluster-boundary">聚合只整理信息，不代表这些来源相互独立，也不构成因果或交易判断。</small>
  </details>`;
}

function dispositionStatus(group) {
  return group?.disposition?.status || (group?.feedback === 'done' ? 'resolved' : group?.unreadCount ? 'pending' : 'opened');
}

function openLabel(group) {
  const type = group?.target?.entityType;
  if (type === 'research_workflow') return '查看本次变化';
  if (type === 'research_hypothesis') return '查看复盘';
  if (type === 'data_component') return '查看数据问题';
  if (type === 'security') return '查看标的';
  return '查看详情';
}

function dispositionActions(group, status) {
  if (isExpired(group) || ['dismissed', 'superseded'].includes(status)) return '';
  if (status === 'resolved') {
    return `<button class="btn sm ghost" data-attention-disposition="reopen">重新处理</button>`;
  }
  return `${status === 'opened' ? '<button class="btn sm" data-attention-disposition="start">开始处理</button>' : ''}
    ${status === 'in_progress' ? '' : group.unreadCount ? '<button class="btn sm ghost" data-attention-read>标记已查看</button>' : ''}
    <button class="btn sm ghost" data-attention-disposition="resolve">标记已处理</button>`;
}

function activeRelevanceControl(group) {
  const scope = group?.relevanceScope;
  if (!scope?.targetCode || !scope?.topicId) return null;
  return (attentionLearningContext().relevanceControls || []).find(row => row?.status === 'active'
    && Number(row.expiresAt || 0) > Date.now()
    && row.targetCode === scope.targetCode && row.topicId === scope.topicId) || null;
}

function relevanceReceipt(group) {
  const control = activeRelevanceControl(group);
  if (!control) return '';
  const effect = control.mode === 'mute_indirect' ? '间接关联不再进入提醒中心' : '间接关联只留在提醒中心';
  return `<div class="attention-noise-receipt" aria-live="polite">
    <span><b>精准降噪已生效</b>${esc(group.relevanceScope.targetLabel)} · ${esc(group.relevanceScope.topicLabel)}：${effect}，${timeLabel(control.expiresAt)} 自动恢复。直接提及公司或代码的事件仍会保留。</span>
    <button class="btn sm ghost" data-relevance-restore="${esc(control.id)}">撤销</button>
  </div>`;
}

function relevanceDraft(group) {
  const preview = relevanceDrafts.get(String(group.id));
  if (!preview) return '';
  const scope = preview.scope || {};
  const effect = preview.mode === 'mute_indirect'
    ? '未来不再把间接关联放入提醒中心；事件仍保留在事件雷达。'
    : '未来间接关联只留在提醒中心，不再主动推送到 Windows 或墨水屏。';
  return `<section class="attention-noise-draft" aria-labelledby="noise-title-${esc(group.id)}">
    <b id="noise-title-${esc(group.id)}">确认精准降噪</b>
    <p>仅调整 <strong>${esc(scope.targetLabel)} · ${esc(scope.topicLabel)}</strong></p>
    <div class="attention-noise-impact"><b>确认后</b><span>${effect}</span>
      <small>持续 ${Number(preview.durationDays) || 30} 天；不影响其他股票、其他主题、价格提醒和原始证据。直接提及公司或代码的事件不会被隐藏。</small>
    </div>
    ${preview.existingControl ? '<small class="attention-noise-warning">已有相同范围的设置，确认后将以本次选择替换。</small>' : ''}
    <div class="attention-noise-actions">
      <button class="btn sm primary" data-relevance-confirm="${esc(preview.previewId)}">确认降噪</button>
      <button class="btn sm ghost" data-relevance-once>只记录这一次</button>
      <button class="btn sm ghost" data-relevance-cancel>取消</button>
    </div>
  </section>`;
}

async function refreshTriage() {
  if (triageRequest) return triageRequest;
  triageRequest = api.attentionTriage().then(snapshot => {
    triageSnapshot = snapshot;
    render();
    return snapshot;
  }).catch(() => null).finally(() => { triageRequest = null; });
  return triageRequest;
}

function render() {
  if (!initialized) return;
  const groups = triageSnapshot?.groups || rawFallbackGroups();
  const unread = triageSnapshot?.unreadGroupCount ?? groups.filter(group => group.unreadCount).length;
  const activeGroups = groups.filter(group => group.actionable !== false);
  const historicalGroups = groups.filter(group => group.actionable === false);
  const pending = activeGroups.filter(group => !isExpired(group)
    && !['resolved', 'dismissed', 'superseded'].includes(dispositionStatus(group))).length;
  const badge = $('#attention-badge');
  badge.textContent = unread > 99 ? '99+' : String(unread);
  badge.hidden = unread === 0;
  const toggleButton = $('#btn-attention');
  toggleButton?.setAttribute('aria-label', unread
    ? `打开提醒中心，${unread} 个未查看`
    : '打开提醒中心，没有未查看事项');
  const rawUnread = triageSnapshot?.unreadRawCount;
  $('#attention-count').textContent = pending
    ? `${pending} 个待处理 · ${unread} 个未查看${Number(rawUnread) > unread ? ` · 含 ${rawUnread} 条原始事件` : ''}`
    : unread ? `${unread} 个未查看事项` : historicalGroups.length ? `当前无待处理 · ${historicalGroups.length} 项历史待整理` : '当前没有待处理事项';
  const list = $('#attention-list');
  const groupCard = group => {
    const status = dispositionStatus(group);
    const target = group.target?.fingerprint ? group.target : null;
    const historical = group.actionable === false;
    return `
    <article class="attention-item ${group.unreadCount ? 'unread' : ''} ${isExpired(group) ? 'expired' : ''} ${historical ? 'history-review' : ''} ${group.type === 'cluster' ? 'cluster' : ''}" data-id="${esc(group.id)}" data-members="${esc((group.memberIds || []).join(','))}" data-task-state="${esc(status)}">
      <div class="attention-item-head"><b>${esc(group.title)}</b>${historical ? '<span class="attention-task-state">历史文本异常</span>' : `<span class="attention-task-state">${esc(DISPOSITION_LABELS[status] || status)}</span>`}<time>${isExpired(group) ? '已过期 · ' : ''}${timeLabel(group.createdAt)}</time></div>
      <p>${esc(group.detail)}</p>
      <small>为什么提醒我：${esc(group.reason)}</small>
      ${deliveryTrace(group.id)}
      ${clusterEvidence(group)}
      ${relevanceReceipt(group)}
      <div class="attention-item-actions">
        ${historical ? (target ? '<button class="btn sm" data-attention-open>查看可用信息</button>' : '') : (target ? `<button class="btn sm primary" data-attention-open>${openLabel(group)}</button>` : '<button class="btn sm" disabled>正在生成落点…</button>')}
        ${dispositionActions(group, status)}
      </div>
      ${historical ? '' : `<div class="attention-item-feedback" aria-label="告诉深脉这条提醒是否有用">
        ${['helpful', ...(group.kind === 'price' ? [] : ['too_frequent', 'irrelevant'])].map(signal => `
          <button class="attention-feedback-btn ${group.feedback === signal ? 'selected' : ''}" data-attention-feedback="${signal}" aria-pressed="${group.feedback === signal}">${FEEDBACK_LABELS[signal]}</button>
        `).join('')}
      </div>`}
      ${relevanceDraft(group)}
    </article>`;
  };
  const digestHtml = digestBatches().map(batch => digestCard(batch, groups)).join('');
  const activeHtml = activeGroups.map(groupCard).join('');
  const historyHtml = historicalGroups.length ? `<details class="attention-history-review"><summary>历史与待整理 ${historicalGroups.length}</summary><p>这些旧记录的部分文字无法正确解码，不计入待办，也不会主动推送；原始档案保持不变。</p>${historicalGroups.map(groupCard).join('')}</details>` : '';
  list.innerHTML = digestHtml + activeHtml + historyHtml || '<div class="attention-empty"><b>现在很安静</b><span>价格到达、阶段变化和重要异动会统一出现在这里。</span></div>';
  renderLearning();
}

function renderLearning() {
  const learning = attentionLearningContext();
  const controls = learning.controls || [];
  const relevanceControls = (learning.relevanceControls || []).filter(row => row?.status === 'active'
    && Number(row.expiresAt || 0) > Date.now());
  $('#attention-learning-summary').textContent = learning.feedbackCount
    ? `已根据 ${learning.feedbackCount} 次明确反馈调整；当前 ${learning.activeControls + relevanceControls.length} 项降噪设置生效。`
    : '还没有学习记录。你的明确反馈才会改变提醒方式。';
  const kindRows = controls.map(control => `
    <div class="attention-learning-row">
      <span><b>${esc(KIND_LABELS[control.kind] || control.kind)}</b><small>${control.delivery === 'center_only' ? '仅收入中心' : '合并为摘要'}</small></span>
      <button class="btn sm ghost" data-learning-reset="${esc(control.kind)}">恢复</button>
    </div>`).join('');
  const relevanceRows = relevanceControls.map(control => `<div class="attention-learning-row precise">
    <span><b>${esc(control.targetLabel || control.targetCode)} · ${esc(control.topicLabel || control.topicId)}</b>
      <small>${control.mode === 'mute_indirect' ? '间接关联不提醒' : '间接关联只收入中心'} · ${timeLabel(control.expiresAt)} 自动恢复</small></span>
    <button class="btn sm ghost" data-relevance-restore="${esc(control.id)}">恢复</button>
  </div>`).join('');
  $('#attention-learning-controls').innerHTML = kindRows + relevanceRows
    || '<span class="attention-learning-empty">没有生效中的降噪调整</span>';
  $('#attention-learning-reset').disabled = controls.length === 0 && relevanceControls.length === 0;
  $('#attention-learning-clear').disabled = learning.feedbackCount === 0;
}

function renderPreferences() {
  const prefs = loadAttentionPreferences();
  $('#attention-mode').value = prefs.mode;
  $('#attention-quiet').checked = prefs.quietEnabled;
  $('#attention-quiet-start').value = prefs.quietStart;
  $('#attention-quiet-end').value = prefs.quietEnd;
  $('#attention-desktop-system').checked = prefs.desktopSystemEnabled;
  $('#attention-epaper-delivery').checked = prefs.epaperDeliveryEnabled;
  $('#attention-pause').textContent = prefs.pausedUntil && Date.now() < prefs.pausedUntil ? '恢复提醒' : '暂停到明早';
}

async function renderDeliveryStatus() {
  const target = $('#attention-delivery-status');
  try {
    const status = await api.deliveryStatus();
    deliverySnapshot = status || { channels: {}, recent: [] };
    const desktop = status.channels?.desktop || {};
    const epaper = status.channels?.epaper || {};
    const held = Number(status.heldInCenter) || 0;
    target.textContent = `Windows：${desktop.enabled ? `已开启 · 已送达 ${desktop.delivered || 0} 批` : '关闭'}；墨水屏：${epaper.enabled ? `已开启 · 已显示 ${epaper.delivered || 0} 批` : '关闭'}。${held ? `${held} 项按你的设置只留在中心；` : ''}摘要成员会冻结，各终端独立确认；送达不等于已查看或已处理。`;
    if (initialized) render();
  } catch {
    target.textContent = '投递状态暂时不可用；设置仍会保存在本机。';
  }
}

function collectPreferences() {
  const previous = loadAttentionPreferences();
  const now = Date.now();
  const desktopEnabled = $('#attention-desktop-system').checked;
  const epaperEnabled = $('#attention-epaper-delivery').checked;
  return saveAttentionPreferences({
    ...previous,
    mode: $('#attention-mode').value,
    quietEnabled: $('#attention-quiet').checked,
    quietStart: $('#attention-quiet-start').value,
    quietEnd: $('#attention-quiet-end').value,
    desktopSystemEnabled: desktopEnabled,
    desktopSystemEnabledAt: desktopEnabled
      ? (previous.desktopSystemEnabled ? previous.desktopSystemEnabledAt : now) : null,
    epaperDeliveryEnabled: epaperEnabled,
    epaperDeliveryEnabledAt: epaperEnabled
      ? (previous.epaperDeliveryEnabled ? previous.epaperDeliveryEnabledAt : now) : null,
  });
}

function scheduleDigest(preferences) {
  if (digestTimer) return;
  digestTimer = setTimeout(() => {
    digestTimer = null;
    // The backend owns the immutable cross-device digest. The web view only
    // refreshes its center instead of emitting a second, untracked toast.
    render();
    renderDeliveryStatus();
  }, preferences.systemDigestMinutes * 60 * 1000);
}

function deliverItem(item) {
  const prefs = loadAttentionPreferences();
  const decision = attentionDecision(item, prefs);
  if (decision.interrupt) toast(`${item.title}：${item.detail}`, item.priority === 'high' ? 'err' : 'ok', 9000);
  else if (decision.reason === 'digest') scheduleDigest(prefs);
  return decision;
}

export function publishAttention(input) {
  const item = makeAttentionItem(input);
  pushAttentionItem(item);
  return { item, decision: attentionDecision(item, loadAttentionPreferences()) };
}

export function applyAttentionTriageSnapshot(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.groups)) return false;
  triageSnapshot = snapshot;
  render();
  return true;
}

export function attentionContext() {
  const inbox = loadAttentionInbox();
  return {
    unread: triageSnapshot?.unreadGroupCount ?? inbox.filter(item => !item.readAt && !isExpired(item)).length,
    unreadRaw: triageSnapshot?.unreadRawCount ?? null,
    triagePolicy: triageSnapshot?.policy || null,
    preferences: loadAttentionPreferences(),
    learning: attentionLearningContext(),
    recent: (triageSnapshot?.groups || rawFallbackGroups()).slice(0, 8).map(item => ({
      kind: item.kind, priority: item.priority, title: item.title, detail: item.detail,
      reason: item.reason, createdAt: item.createdAt, expiresAt: item.expiresAt, rawCount: item.count,
      read: !item.unreadCount, expired: isExpired(item), feedback: item.feedback || null,
      disposition: item.disposition || null, target: item.target || null,
    })),
  };
}

export function initAttentionCenter(options = {}) {
  if (initialized) return;
  initialized = true;
  knownIds = new Set(loadAttentionInbox().map(item => item && item.id).filter(Boolean));
  navigate = typeof options.navigate === 'function' ? options.navigate : navigate;
  const panel = $('#attention-panel');
  let returnFocus = null;
  let returnToWhale = false;
  const toggle = (open, trigger = null, reopenWhale = false) => {
    if (open) {
      returnFocus = trigger?.isConnected ? trigger : document.activeElement;
      returnToWhale = reopenWhale;
    }
    panel.classList.toggle('open', open);
    panel.setAttribute('aria-hidden', String(!open));
    $('#btn-attention').setAttribute('aria-expanded', String(open));
    if (open) {
      render(); renderDeliveryStatus(); refreshTriage();
      setTimeout(() => $('#attention-close')?.focus({ preventScroll: true }), 0);
    } else if (returnFocus) {
      const target = returnFocus;
      const reopen = returnToWhale;
      returnFocus = null;
      returnToWhale = false;
      if (reopen) document.dispatchEvent(new CustomEvent('whale-focus-return', { detail: { target } }));
      else setTimeout(() => (target?.isConnected ? target : $('#btn-attention'))?.focus({ preventScroll: true }), 0);
    }
  };
  $('#btn-attention').addEventListener('click', () => toggle(!panel.classList.contains('open')));
  $('#attention-close').addEventListener('click', () => toggle(false));
  document.addEventListener('attention-center-open', event => {
    toggle(true, event.detail?.returnFocus, event.detail?.returnToWhale === true);
  });
  $('#attention-read-all').addEventListener('click', () => {
    api.mutateAttentionTriage(null, 'mark_all_read', null, 'web').then(async result => {
      triageSnapshot = result.triage;
      await syncProfile();
      render();
    }).catch(error => toast(`未能全部标记已读：${error.message}`, 'err'));
  });
  $('#attention-list').addEventListener('click', event => {
    const retryButton = event.target.closest('[data-delivery-retry]');
    if (retryButton) {
      const retryChannel = retryButton.dataset.deliveryRetry;
      retryButton.disabled = true;
      api.retryDelivery(retryChannel, retryButton.dataset.deliveryItem)
        .then(() => {
          toast(`${retryChannel === 'desktop' ? 'Windows' : '墨水屏'}提醒已重新排队`, 'ok');
          return renderDeliveryStatus();
        })
        .catch(error => { retryButton.disabled = false; toast(`重试失败：${error.message}`, 'err'); });
      return;
    }
    const digest = event.target.closest('.attention-digest-card');
    const digestToggle = event.target.closest('[data-digest-toggle]');
    if (digestToggle && digest) {
      const id = String(digest.dataset.digestId || '');
      if (expandedDigestIds.has(id)) expandedDigestIds.delete(id); else expandedDigestIds.add(id);
      render();
      const next = [...document.querySelectorAll('.attention-digest-card')].find(row => row.dataset.digestId === id);
      next?.querySelector('[data-digest-toggle]')?.focus();
      return;
    }
    const digestMemberId = event.target.closest('[data-digest-member]')?.dataset.digestMember;
    if (digestMemberId) {
      const button = event.target.closest('[data-digest-member]');
      const group = (triageSnapshot?.groups || rawFallbackGroups()).find(row => String(row.id) === String(digestMemberId));
      if (!group?.target) { toast('这项内容已进入历史记录，不会自动重做', 'err'); return; }
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      Promise.resolve(navigate(group.target, group)).then(found => {
        if (!found) throw new Error('目标已变化，事项仍保持原状态');
        return api.mutateAttentionTriage(group.id, 'open', null, 'web', group.target.fingerprint);
      }).then(result => {
        triageSnapshot = result.triage;
        render();
        $('#mxc-action-status').textContent = '已查看这项提醒，仍待你处理。';
        syncProfile().catch(() => toast('已记录查看状态；本机档案稍后会自动重试同步', 'err', 5000));
        if (group.target.entityType !== 'attention') toggle(false);
      }).catch(error => {
        button.disabled = false;
        button.removeAttribute('aria-busy');
        $('#mxc-action-status').textContent = `未能打开：${error.message || '目标暂不可用'}。原任务仍保持待处理。`;
        toast(error.message || '暂时无法打开这项内容', 'err');
      });
      return;
    }
    const card = event.target.closest('.attention-item');
    if (!card) return;
    const group = (triageSnapshot?.groups || rawFallbackGroups())
      .find(row => String(row.id) === String(card.dataset.id));
    const restoreControl = event.target.closest('[data-relevance-restore]')?.dataset.relevanceRestore;
    if (restoreControl) {
      const button = event.target.closest('[data-relevance-restore]');
      button.disabled = true;
      api.mutateEventRelevance(restoreControl, 'restore').then(async () => {
        await syncProfile();
        render();
        toast('这组事件已恢复默认提醒方式；历史反馈和原始事件仍保留。', 'ok');
      }).catch(error => { button.disabled = false; toast(`恢复失败：${error.message}`, 'err'); });
      return;
    }
    if (event.target.closest('[data-relevance-cancel]')) {
      relevanceDrafts.delete(String(card.dataset.id));
      render();
      return;
    }
    if (event.target.closest('[data-relevance-once]')) {
      const preview = relevanceDrafts.get(String(card.dataset.id));
      if (!preview) return;
      api.mutateAttentionTriage(card.dataset.id, 'feedback', preview.signal, 'web').then(async result => {
        relevanceDrafts.delete(String(card.dataset.id));
        triageSnapshot = result.triage;
        await syncProfile();
        render();
        toast('已记录本次反馈，没有改变未来提醒。', 'ok');
      }).catch(error => toast(`反馈未保存：${error.message}`, 'err'));
      return;
    }
    const confirmPreview = event.target.closest('[data-relevance-confirm]')?.dataset.relevanceConfirm;
    if (confirmPreview) {
      const preview = relevanceDrafts.get(String(card.dataset.id));
      const button = event.target.closest('[data-relevance-confirm]');
      if (!preview || preview.previewId !== confirmPreview) return;
      button.disabled = true;
      api.confirmEventRelevance(preview.previewId, preview.profileRevision, 'web').then(async result => {
        relevanceDrafts.delete(String(card.dataset.id));
        triageSnapshot = result.triage;
        await syncProfile();
        render();
        toast(`已只调整 ${preview.scope.targetLabel} · ${preview.scope.topicLabel}，可随时撤销。`, 'ok', 5500);
      }).catch(error => { button.disabled = false; toast(`降噪未生效：${error.message}`, 'err', 6000); });
      return;
    }
    if (event.target.closest('[data-attention-read]')) {
      api.mutateAttentionTriage(card.dataset.id, 'mark_read', null, 'web').then(async result => {
        triageSnapshot = result.triage;
        await syncProfile();
        render();
      }).catch(error => toast(`未能标记已读：${error.message}`, 'err'));
      return;
    }
    const dispositionAction = event.target.closest('[data-attention-disposition]')?.dataset.attentionDisposition;
    if (dispositionAction) {
      const button = event.target.closest('[data-attention-disposition]');
      button.disabled = true;
      api.mutateAttentionTriage(card.dataset.id, dispositionAction, null, 'web', group?.target?.fingerprint || '')
        .then(async result => {
          triageSnapshot = result.triage;
          await syncProfile();
          render();
          const next = (result.triage?.groups || []).find(row => String(row.id) === String(card.dataset.id));
          bus.dispatchEvent(new CustomEvent('attention-disposition', {
            detail: { groupId: card.dataset.id, disposition: next?.disposition, target: next?.target || group?.target },
          }));
          const messages = { start: '已进入处理中', resolve: '已标记为处理完成', reopen: '已重新打开处理' };
          toast(messages[dispositionAction] || '处置状态已更新', 'ok');
        })
        .catch(error => { button.disabled = false; toast(error.message || '处置状态未保存，请重试', 'err'); });
      return;
    }
    const signal = event.target.closest('[data-attention-feedback]')?.dataset.attentionFeedback;
    if (signal) {
      if (group?.kind === 'event' && ['too_frequent', 'irrelevant'].includes(signal)) {
        const button = event.target.closest('[data-attention-feedback]');
        button.disabled = true;
        api.previewEventRelevance(card.dataset.id, signal, group?.target?.fingerprint || '').then(preview => {
          relevanceDrafts.set(String(card.dataset.id), preview);
          render();
          const title = card.querySelector('.attention-noise-draft > b');
          if (title) title.setAttribute('tabindex', '-1'), title.focus();
        }).catch(error => {
          button.disabled = false;
          toast(`${error.message}；未修改未来提醒。`, 'err', 6500);
        });
        return;
      }
      api.mutateAttentionTriage(card.dataset.id, 'feedback', signal, 'web').then(async result => {
        triageSnapshot = result.triage;
        await syncProfile();
        const message = signal === 'too_frequent' ? '同类提醒以后合并为摘要，可随时恢复'
          : signal === 'irrelevant' ? '同类提醒以后只收入中心，可随时恢复'
            : '已记住这类提醒对你有用';
        toast(message, 'ok', 4500);
      }).catch(error => toast(`反馈未保存：${error.message}`, 'err'));
      return;
    }
    const open = event.target.closest('[data-attention-open]');
    if (open && group?.target) {
      open.disabled = true;
      open.setAttribute('aria-busy', 'true');
      const oldText = open.textContent;
      open.textContent = '正在定位…';
      Promise.resolve(navigate(group.target, group)).then(found => {
        if (!found) throw new Error('目标已变化或暂时无法定位，事项仍保持待处理');
        return api.mutateAttentionTriage(card.dataset.id, 'open', null, 'web', group.target.fingerprint);
      }).then(result => {
        triageSnapshot = result.triage;
        render();
        const next = (result.triage?.groups || []).find(row => String(row.id) === String(card.dataset.id));
        bus.dispatchEvent(new CustomEvent('attention-disposition', {
          detail: { groupId: card.dataset.id, disposition: next?.disposition, target: next?.target || group.target },
        }));
        $('#mxc-action-status').textContent = '已查看这项提醒，仍待你处理。';
        syncProfile().catch(() => toast('已记录查看状态；本机档案稍后会自动重试同步', 'err', 5000));
        if (group.target.entityType !== 'attention') toggle(false);
      }).catch(error => {
        open.disabled = false;
        open.removeAttribute('aria-busy');
        open.textContent = oldText;
        $('#mxc-action-status').textContent = `未能打开：${error.message || '目标暂不可用'}。原任务仍保持待处理。`;
        toast(error.message || '没有找到提醒对应的对象', 'err', 6000);
        refreshTriage();
      });
    }
  });
  ['attention-mode', 'attention-quiet', 'attention-quiet-start', 'attention-quiet-end',
    'attention-desktop-system', 'attention-epaper-delivery']
    .forEach(id => $('#' + id).addEventListener('change', () => {
      collectPreferences();
      window.setTimeout(renderDeliveryStatus, 350);
    }));
  $('#attention-pause').addEventListener('click', () => {
    const prefs = loadAttentionPreferences();
    saveAttentionPreferences({ ...prefs, pausedUntil: prefs.pausedUntil && Date.now() < prefs.pausedUntil ? null : nextMorning() });
  });
  $('#attention-learning-controls').addEventListener('click', event => {
    const relevanceId = event.target.closest('[data-relevance-restore]')?.dataset.relevanceRestore;
    if (relevanceId) {
      const button = event.target.closest('[data-relevance-restore]');
      button.disabled = true;
      api.mutateEventRelevance(relevanceId, 'restore').then(async () => {
        await syncProfile();
        render();
        toast('精准降噪已撤销，未来提醒恢复默认方式。', 'ok');
      }).catch(error => { button.disabled = false; toast(`恢复失败：${error.message}`, 'err'); });
      return;
    }
    const kind = event.target.closest('[data-learning-reset]')?.dataset.learningReset;
    if (!kind) return;
    resetAttentionLearning(kind).then(() => toast(`${KIND_LABELS[kind] || kind}已恢复默认提醒方式`, 'ok'))
      .catch(error => toast(`恢复失败：${error.message}`, 'err'));
  });
  $('#attention-learning-reset').addEventListener('click', () => {
    resetAttentionLearning().then(() => toast('全部分类调整已恢复，反馈记录仍保留', 'ok'))
      .catch(error => toast(`恢复失败：${error.message}`, 'err'));
  });
  $('#attention-learning-clear').addEventListener('click', () => {
    if (!window.confirm('清除全部学习记录并恢复默认提醒方式？此操作不可撤销。')) return;
    resetAttentionLearning(null, true).then(() => toast('学习记录已清除', 'ok'))
      .catch(error => toast(`清除失败：${error.message}`, 'err'));
  });
  bus.addEventListener('attention', event => {
    const items = Array.isArray(event.detail) ? event.detail : loadAttentionInbox();
    const fresh = items.filter(item => item && item.id && !knownIds.has(item.id));
    items.forEach(item => { if (item && item.id) knownIds.add(item.id); });
    fresh.forEach(deliverItem);
    render();
    refreshTriage();
  });
  bus.addEventListener('attention-preferences', () => { renderPreferences(); renderDeliveryStatus(); });
  bus.addEventListener('attention-learning', renderLearning);
  document.addEventListener('attention-open', event => {
    const id = String(event.detail?.id || '');
    if (!id) return;
    if (id.startsWith('digest:')) {
      document.dispatchEvent(new CustomEvent('attention-digest-open', { detail: { batchId: id } }));
      return;
    }
    toggle(true);
    window.setTimeout(() => {
      const card = [...document.querySelectorAll('.attention-item')]
        .find(row => row.dataset.id === id || (row.dataset.members || '').split(',').includes(id));
      if (!card) { toast('这条提醒已不在最近记录中', 'err'); return; }
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      card.classList.add('attention-target');
      window.setTimeout(() => card.classList.remove('attention-target'), 2600);
    }, 120);
  });
  document.addEventListener('attention-digest-open', async event => {
    const id = String(event.detail?.batchId || event.detail?.target?.entityId || '');
    const acknowledge = typeof event.detail?.acknowledge === 'function' ? event.detail.acknowledge : () => {};
    if (!id) { acknowledge(false); return; }
    toggle(true);
    await renderDeliveryStatus();
    expandedDigestIds.add(id);
    render();
    const card = [...document.querySelectorAll('.attention-digest-card')].find(row => row.dataset.digestId === id);
    if (!card) {
      toast('这份摘要已归档，已为你打开当前提醒；不会补发或改动事项状态', 'err', 6000);
      acknowledge(false);
      return;
    }
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.add('attention-target');
    card.querySelector('[data-digest-toggle]')?.focus();
    window.setTimeout(() => card.classList.remove('attention-target'), 2600);
    acknowledge(true);
  });
  document.addEventListener('click', event => {
    if (panel.classList.contains('open') && !panel.contains(event.target) && !event.target.closest('#btn-attention')) toggle(false);
  });
  renderPreferences();
  renderDeliveryStatus();
  render();
  refreshTriage();
}
