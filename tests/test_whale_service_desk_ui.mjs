import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const api = await readFile(new URL('../web/js/api.js', import.meta.url), 'utf8');
const store = await readFile(new URL('../web/js/store.js', import.meta.url), 'utf8');
const app = await readFile(new URL('../web/js/app.js', import.meta.url), 'utf8');
const overview = await readFile(new URL('../web/js/pages/overview.js', import.meta.url), 'utf8');
const css = await readFile(new URL('../web/css/app.css', import.meta.url), 'utf8');
const { version } = JSON.parse(await readFile(new URL('../deeppulse.manifest.json', import.meta.url), 'utf8'));

test('all primary surfaces import the same state-store module instance', async () => {
  const files = [
    'app.js', 'chat.js', 'attention-center.js', 'pages/overview.js',
    'pages/emotion.js', 'pages/market.js', 'pages/watch.js',
    'pages/strategy.js', 'pages/datasrc.js',
  ];
  for (const file of files) {
    const source = await readFile(new URL(`../web/js/${file}`, import.meta.url), 'utf8');
    const versions = [...source.matchAll(/store\.js\?v=([\d.]+)/g)].map(match => match[1]);
    assert.ok(versions.length > 0, file);
    assert.deepEqual([...new Set(versions)], [version], file);
  }
  assert.ok(app.includes(`pages/overview.js?v=${version}`));
});

test('home and Whale share one service-desk generation and one cockpit task source', () => {
  assert.match(api, /capabilities\.whale_service_desk === 1/);
  assert.match(api, /whaleServiceDesk: \(\) => request\('\/api\/whale\/service-desk', 10000\)/);
  assert.match(store, /serviceDeskRequest = api\.whaleServiceDesk\(\)/);
  assert.match(store, /state\.serviceDesk = desk/);
  assert.match(store, /state\.cockpit = desk\.research/);
  assert.match(store, /emit\('whale-service-desk', desk\)/);
  assert.match(app, /await refreshServiceDesk\(\)/);
  assert.match(overview, /const desk = await refreshServiceDesk\(\)/);
  assert.match(overview, /const task = value\.primaryTask/);
  assert.doesNotMatch(overview.slice(
    overview.indexOf('async function refreshResearchCockpit'),
    overview.indexOf('function compactDeskTime'),
  ), /api\.researchCockpit/);
});

test('today surface has one primary task, compact services and one Whale composer', () => {
  assert.match(overview, /鲸小财 · 今日服务台/);
  assert.match(overview, /id="ov-whale-primary"/);
  assert.match(overview, /id="ov-service-status"/);
  assert.match(overview, /id="ov-whale-command"/);
  assert.match(overview, /id="ov-market-brief"/);
  assert.match(overview, /完整研究队列/);
  assert.doesNotMatch(overview, /id="ov-proactive-actions"/);
  assert.doesNotMatch(overview, /id="ov-ask-harness"/);
  assert.doesNotMatch(overview, /id="ov-proactive-handle"/);
});

test('home actions hand off to the existing Whale task and chat surfaces', () => {
  assert.match(overview, /new CustomEvent\('whale-task-open'/);
  assert.match(overview, /new CustomEvent\('whale-command'/);
  assert.match(app, /document\.addEventListener\('whale-task-open'/);
  assert.match(app, /showTask\(task\)/);
  assert.match(app, /document\.addEventListener\('whale-command'/);
  assert.match(app, /ensureChatView\(\)\.send\(text\)/);
});

test('mobile service desk is single-column with touch-sized actions', () => {
  assert.match(css, /\.whale-desk-grid \{ grid-template-columns: 1fr; \}/);
  assert.match(css, /\.whale-primary-actions \.btn \{ width: 100%; min-height: 44px; \}/);
  assert.match(css, /\.whale-command input, \.whale-command > div > \.btn \{ width: 100%; min-height: 44px; \}/);
  assert.match(css, /\.whale-command-chips button \{ min-height: 44px; \}/);
});
