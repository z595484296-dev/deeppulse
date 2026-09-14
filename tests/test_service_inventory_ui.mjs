import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const chat = await readFile(new URL('../web/js/chat.js', import.meta.url), 'utf8');
const api = await readFile(new URL('../web/js/api.js', import.meta.url), 'utf8');
const app = await readFile(new URL('../web/js/app.js', import.meta.url), 'utf8');
const overview = await readFile(new URL('../web/js/pages/overview.js', import.meta.url), 'utf8');
const attention = await readFile(new URL('../web/js/attention-center.js', import.meta.url), 'utf8');
const css = await readFile(new URL('../web/css/app.css', import.meta.url), 'utf8');

test('service inventory questions use the authoritative local read-only endpoint', () => {
  assert.match(api, /whale_service_inventory === 1/);
  assert.match(api, /serviceInventory: \(\) => request\('\/api\/service-inventory', 5000\)/);
  const inventoryIntent = chat.indexOf("intent: 'service_inventory'");
  const attentionIntent = chat.indexOf("intent: 'open_attention'");
  const manageIntent = chat.indexOf("intent: 'service_center'");
  assert.ok(inventoryIntent > 0 && attentionIntent > inventoryIntent && manageIntent > attentionIntent);
  assert.match(chat, /const localOnly = \['research_watch', 'service_inventory', 'service_object_control', 'price_alert_create'\]/);
  assert.match(chat, /const inventory = await api\.serviceInventory\(\)/);
});

test('promised natural-language questions classify as service inventory', async () => {
  const start = chat.indexOf('const INDEX_MAP');
  const end = chat.indexOf('async function getEmotion');
  const pure = chat.slice(start, end).replace('export function classify', 'function classify')
    + '\nexport { classify };';
  const rules = await import(`data:text/javascript;base64,${Buffer.from(pure).toString('base64')}`);
  assert.equal(rules.classify('你现在替我做什么').intent, 'service_inventory');
  assert.equal(rules.classify('有哪些主动服务').intent, 'service_inventory');
  assert.equal(rules.classify('我开了什么提醒').intent, 'service_inventory');
  assert.equal(rules.classify('暂停工业富联研究值守').intent, 'service_object_control');
  assert.equal(rules.classify('恢复研究值守').intent, 'service_object_control');
  assert.deepEqual(rules.classify('解释研究值守的当前状态'),
    { intent: 'service_inventory', serviceGroup: 'research_watch' });
  assert.deepEqual(rules.classify('为什么事件雷达受到影响'),
    { intent: 'service_inventory', serviceGroup: 'event' });
  assert.deepEqual(rules.classify('解释AI值班的当前状态'),
    { intent: 'service_inventory', serviceGroup: 'ai_duty' });
});

test('Whale renders one compact five-family card with confirmable single-watch controls', () => {
  assert.match(chat, /function serviceInventoryCard\(value\)/);
  assert.match(chat, /<details class="whale-service-details">/);
  assert.match(chat, /<section class="whale-service-card" aria-label="你的主动服务">/);
  assert.match(chat, /groups\.map\(group =>/);
  assert.match(chat, /slice\(0, 3\)/);
  assert.match(chat, /只读查询，不包含交易/);
  assert.match(chat, /view: 'services', manual: true/);
  assert.match(chat, /filter\(action => action\.manual !== true\)\.forEach\(runAction\)/);
  assert.match(css, /\.chat-act\{min-height:44px;padding:8px 12px\}/);
  assert.match(chat, /data-service-object-ref/);
  assert.match(chat, /type: 'service_object_control'/);
  assert.match(chat, /暂停这项值守/);
  assert.match(chat, /恢复这项值守/);
  assert.doesNotMatch(chat.slice(chat.indexOf('function serviceInventoryCard'), chat.indexOf('function resultFollowupWatchOptions')), /data-confirm/);
  assert.match(css, /\.whale-service-details>summary\{min-height:44px\}/);
});

test('service center uses the same catalog and preserves focus when Whale opens it', () => {
  assert.match(overview, /const result = await api\.serviceInventory\(\)/);
  assert.match(overview, /generation !== serviceInventoryGeneration/);
  assert.match(overview, /const inventory = serviceInventoryStatus/);
  assert.match(overview, /service-center-open/);
  assert.match(overview, /whale-focus-return/);
  const services = app.slice(app.indexOf("if (view === 'services')"), app.indexOf("if (view === 'ai_provider')"));
  assert.match(services, /closeDrawerAfterNavigation\(\)/);
  assert.match(services, /returnFocus/);
  assert.match(app, /attention-center-open/);
  assert.match(attention, /attention-close'\)\?\.focus/);
  assert.match(attention, /whale-focus-return/);
});
