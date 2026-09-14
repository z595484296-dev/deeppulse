import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const center = await readFile(new URL('../web/js/attention-center.js', import.meta.url), 'utf8');
const app = await readFile(new URL('../web/js/app.js', import.meta.url), 'utf8');
const strategy = await readFile(new URL('../web/js/pages/strategy.js', import.meta.url), 'utf8');
const bridge = await readFile(new URL('../web/js/bridge.js', import.meta.url), 'utf8');
const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8');
const css = await readFile(new URL('../web/css/app.css', import.meta.url), 'utf8');
const util = await readFile(new URL('../web/js/util.js', import.meta.url), 'utf8');
const market = await readFile(new URL('../web/js/pages/market.js', import.meta.url), 'utf8');

test('opening an attention item acknowledges only after the exact target is found', () => {
  const navigateAt = center.indexOf('Promise.resolve(navigate(group.target, group))');
  const openAt = center.indexOf("mutateAttentionTriage(card.dataset.id, 'open'");
  assert.ok(navigateAt > 0);
  assert.ok(openAt > navigateAt);
  assert.match(center, /if \(!found\) throw new Error\('目标已变化或暂时无法定位，事项仍保持待处理'\)/);
});

test('Whale records the same attention open receipt without completing the task', () => {
  const navigateAt = app.indexOf('const found = await navigateAttentionTarget(target, { id: selectedTask.itemId, target });', app.indexOf("$('#mxc-task-primary')"));
  const receiptAt = app.indexOf('await recordWhaleAttentionOpen(selectedTask, target)', navigateAt);
  assert.ok(navigateAt > 0);
  assert.ok(receiptAt > navigateAt);
  assert.match(app, /attentionId, 'open', null, EMBEDDED \? 'harness-whale' : 'standalone-whale'/);
  assert.match(app, /applyAttentionTriageSnapshot\(result\.triage\)/);
  assert.match(app, /已查看，事项仍保留为待处理/);
  assert.doesNotMatch(app.slice(navigateAt, receiptAt + 120), /'resolve'/);
  assert.match(app, /Promise\.allSettled\(\[syncProfile\(\), pollResearchCockpit\(\)\]\)/);
  assert.match(app, /closeDrawerAfterNavigation/);
  assert.match(market, /hero\?\.focus\(\{ preventScroll: true \}\)/);
});

test('attention actions expose busy, live feedback and mobile touch targets', () => {
  assert.match(center, /setAttribute\('aria-busy', 'true'\)/);
  assert.match(center, /mxc-action-status/);
  assert.match(html, /id="mxc-action-status" role="status" aria-live="polite"/);
  assert.match(util, /type === 'err' \? 'alert' : 'status'/);
  assert.match(css, /\.attention-panel \.btn\.sm[^}]*min-height:44px/);
  assert.match(css, /\.attention-panel \.attention-retry\{min-height:44px/);
  assert.match(css, /\.attention-panel \.icon-btn\{width:44px;height:44px\}/);
  assert.match(html, /id="attention-badge" aria-hidden="true"/);
  assert.match(center, /toggleButton\?\.setAttribute\('aria-label', unread/);
  assert.match(center, /打开提醒中心，\$\{unread\} 个未查看/);
  const digestMemberAt = center.indexOf("const digestMemberId = event.target.closest('[data-digest-member]')");
  const digestMemberEnd = center.indexOf("const card = event.target.closest('.attention-item')", digestMemberAt);
  assert.match(center.slice(digestMemberAt, digestMemberEnd), /if \(group\.target\.entityType !== 'attention'\) toggle\(false\)/);
});

test('quality feedback is separated from disposition', () => {
  assert.doesNotMatch(center, /FEEDBACK_LABELS[\s\S]{0,220}done\s*:/);
  assert.match(center, /data-attention-disposition="resolve"/);
  assert.match(center, /data-task-state=/);
});

test('desktop links require a typed target and current fingerprint', () => {
  assert.match(bridge, /attention-target-open/);
  assert.match(bridge, /\^\[a-f0-9\]\{24,64\}\$/i);
  assert.match(app, /navigateAttentionTarget\(target/);
  assert.match(app, /'desktop-deeplink', target\.fingerprint/);
});

test('digest links open one batch without disposing its members', () => {
  assert.match(bridge, /'attention_digest'/);
  assert.match(bridge, /'attention_center'/);
  assert.match(app, /target\.entityType === 'attention_digest'/);
  assert.match(app, /requestTargetFocus\('attention-digest-open'/);
  assert.match(center, /class="attention-digest-card"/);
  assert.match(center, /data-digest-toggle aria-expanded=/);
  assert.match(center, /document\.addEventListener\('attention-digest-open'/);
  assert.doesNotMatch(center, /mutateAttentionTriage\(batch/);
  const digestGuard = app.indexOf("if (target.entityType === 'attention_digest') return;");
  const desktopMutation = app.indexOf("mutateAttentionTriage(attentionId, 'open'");
  assert.ok(digestGuard > 0 && desktopMutation > digestGuard);
  assert.match(app, /摘要处理器已打开提醒中心/);
});

test('delivery receipts stay on the digest parent instead of every member', () => {
  const trace = center.slice(center.indexOf('function deliveryTrace'), center.indexOf('function digestBatches'));
  assert.doesNotMatch(trace, /memberIds/);
  assert.match(center, /deliveryTrace\(batch\.id\)/);
  assert.match(center, /deliveryTrace\(group\.id\)/);
});

test('workflow target expands evidence and acknowledges the concrete card', () => {
  assert.match(strategy, /research-workflow-open/);
  assert.match(strategy, /revealWorkflowAttentionTarget/);
  assert.match(strategy, /acknowledge\?\.\(Boolean\(target\)\)/);
  assert.match(strategy, /workflow-attention-context/);
});
