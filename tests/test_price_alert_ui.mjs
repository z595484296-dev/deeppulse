import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const chat = await readFile(new URL('../web/js/chat.js', import.meta.url), 'utf8');
const store = await readFile(new URL('../web/js/store.js', import.meta.url), 'utf8');
const watch = await readFile(new URL('../web/js/pages/watch.js', import.meta.url), 'utf8');
const app = await readFile(new URL('../web/js/app.js', import.meta.url), 'utf8');
const api = await readFile(new URL('../web/js/api.js', import.meta.url), 'utf8');
const css = await readFile(new URL('../web/css/app.css', import.meta.url), 'utf8');

test('natural-language price reminders are deterministic and ambiguous scope is clarified', async () => {
  const start = chat.indexOf('const INDEX_MAP');
  const end = chat.indexOf('async function getEmotion');
  const pure = chat.slice(start, end).replace('export function classify', 'function classify')
    + '\nexport { classify };';
  const rules = await import(`data:text/javascript;base64,${Buffer.from(pure).toString('base64')}`);
  assert.equal(rules.classify('工业富联涨到70元提醒我').intent, 'price_alert_create');
  assert.equal(rules.classify('601138 下破58通知我').intent, 'price_alert_create');
  assert.equal(rules.classify('暂停主动服务到明早').intent, 'service_scope_clarify');
  assert.equal(rules.classify('暂停主动日程到明早').intent, 'routine_control');
});

test('price alerts use the server-owned action plan and never optimistic whole-list writes', () => {
  assert.match(api, /price_alert_action_plan === 1/);
  assert.match(api, /migratePriceAlerts:/);
  assert.match(api, /checkPriceAlert:/);
  assert.match(store, /export function applyServerAlerts/);
  assert.doesNotMatch(store, /persistProfile\('alerts'/);
  assert.doesNotMatch(store, /export function addAlert|export function removeAlert|export function saveAlerts/);
  assert.match(watch, /api\.previewChatActions\(\[\{/);
  assert.match(watch, /type: 'price_alert_create'/);
  assert.match(watch, /type: 'price_alert_remove'/);
  assert.match(watch, /api\.mutateChatAction\(action, plan\.id\)/);
  assert.match(watch, /applyServerAlerts\(result\.alerts\)/);
  assert.doesNotMatch(watch, /addAlert\(|removeAlert\(/);
});

test('failure preserves the input and pending plan while success applies canonical alerts', () => {
  const success = watch.indexOf("if (Array.isArray(result.alerts)) applyServerAlerts(result.alerts)");
  const clear = watch.indexOf("querySelector('#wt-alert-price').value = ''", success);
  const failure = watch.indexOf("toast(error.message || '暂时无法确认结果；输入内容仍保留'", success);
  assert.ok(success > 0 && clear > success && failure > clear);
  assert.match(watch, /api\.chatActionStatus\(\[plan\.id\]\)/);
  assert.match(watch, /aria-busy=/);
  assert.match(css, /\.alert-plan-actions \.btn \{ min-height: 44px/);
});

test('lost confirm or undo responses reconcile terminal state and canonical alerts', () => {
  assert.match(watch, /\['executed', 'undone'\]\.includes\(actual\?\.status\)/);
  assert.match(watch, /const profile = await api\.profile\(\);[\s\S]*applyServerAlerts\(profile\?\.data\?\.alerts \|\| \[\]\)/);
  assert.match(chat, /\['price_alert_create', 'price_alert_remove', 'service_object_control'\]\.includes\(actual\.action\?\.type\)[\s\S]*\['executed', 'undone'\]\.includes\(actual\.status\)[\s\S]*await syncProfile\(\)/);
  assert.match(watch, /actual\?\.status === 'dismissed'/);
  assert.match(watch, /操作已完成，提醒列表暂未同步/);
  assert.match(chat, /alertSyncFailed/);
  assert.match(chat, /\['executed', 'undone', 'dismissed'\]\.includes\(actual\.status\)/);
});

test('browser fallback delegates trigger truth and attention commit to the server', () => {
  assert.match(store, /const result = await api\.checkPriceAlert\(id\)/);
  const poll = app.slice(app.indexOf('async function pollAlerts'), app.indexOf('let lastRoutineRunAt'));
  assert.match(poll, /const result = await markTriggered\(al\.id\)/);
  assert.doesNotMatch(poll, /publishAttention\(/);
});

test('an empty browser never claims the one-time legacy alert migration', () => {
  assert.match(store, /Array\.isArray\(legacyAlerts\) && legacyAlerts\.length/);
  assert.doesNotMatch(store, /migratePriceAlerts\(Array\.isArray\(legacyAlerts\) \? legacyAlerts : \[\]\)/);
});

test('Whale cards use explicit labels, whole-card busy state, receipts and focus recovery', () => {
  assert.match(chat, /actionType === 'price_alert_create' \? '确认创建提醒'/);
  assert.match(chat, /actionType === 'price_alert_create' \? '撤销这条提醒'/);
  assert.match(chat, /aria-busy="\$\{busy \? 'true' : 'false'\}"/);
  assert.match(chat, /chatStore\.updateActionPlan\(planId, \{ uiBusy: true \}\)/);
  assert.match(chat, /role="status"/);
  assert.match(chat, /requestAnimationFrame\(\(\) => msgsEl\.querySelector/);
  assert.match(chat, /pause_until_morning' \? '确认暂停到明早'/);
  assert.match(chat, /pause_until_morning' \? '撤销这次暂停'/);
  assert.match(chat, /actionPlans: message\.actionPlans\.map\(plan => \(\{ \.\.\.plan, uiBusy: false \}\)\)/);
});
