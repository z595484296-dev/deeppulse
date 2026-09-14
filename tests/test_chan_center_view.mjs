import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCenterStudy } from '../web/js/chan-centers.js';
import { chanCenterStudyHtml } from '../web/js/chan-center-view.js';

function fixture(points = [10, 20, 15, 25], engine = 'local') {
  const rows = points.map((value, index) => ({ date: `2026-09-${String(index + 1).padStart(2, '0')}`,
    open: value, close: value, low: value, high: value }));
  const segments = points.slice(1).map((value, index) => ({ fromIndex: index, toIndex: index + 1,
    from: { index, date: rows[index].date, price: points[index] },
    to: { index: index + 1, date: rows[index + 1].date, price: value },
    direction: value > points[index] ? 'up' : 'down', state: engine === 'local' ? 'rule_met' : 'snapshot',
    ...(engine === 'local' ? { confirmIndex: index + 1, confirmAt: rows[index + 1].date } : {}) }));
  return analyzeCenterStudy(segments, rows, { engine });
}

test('real core output gives a short reading, range and natively collapsed evidence', () => {
  const html = chanCenterStudyHtml(fixture());
  assert.match(html, /三段形成重叠区域/);
  assert.match(html, /<strong>15–20<\/strong>/);
  assert.match(html, /本地实验规则/);
  assert.match(html, /不是严格递归中枢或买卖点/);
  assert.match(html, /<details class="chan-center-evidence"><summary>/);
  assert.doesNotMatch(html, /<details[^>]*\bopen\b/);
  assert.equal((html.match(/第 [123] 段/g) || []).length, 3);
  assert.match(html, /本次形成所用证据截至 2026-09-04/);
});

test('departure, outside return and boundary-touch return have distinct plain-language readings', () => {
  const waiting = chanCenterStudyHtml(fixture([10, 20, 15, 25, 18, 30]));
  assert.match(waiting, /正在等待后续回试/);
  assert.doesNotMatch(waiting, /已观察到返回/);
  const outside = chanCenterStudyHtml(fixture([10, 20, 15, 25, 18, 30, 22]));
  assert.match(outside, /整段仍未回到原区域/);
  assert.match(outside, /不是破坏确认或交易信号/);
  const returned = chanCenterStudyHtml(fixture([10, 20, 15, 25, 18, 30, 20]));
  assert.match(returned, /已观察到返回；触及边界也计作返回/);
  assert.match(returned, /触及区域边界/);
});

test('snapshot geometry never displays a fabricated confirmation date', () => {
  const result = fixture([10, 20, 15, 25, 18, 30, 22], 'upstream');
  result.centers[0].confirmAt = 'fabricated-confirmation';
  result.centers[0].seed[0].evidenceAt = 'fabricated-confirmation';
  result.centers[0].events[0].evidenceAt = 'fabricated-confirmation';
  const html = chanCenterStudyHtml(result);
  assert.match(html, /上游可变快照/);
  assert.match(html, /首次确认：未知/);
  assert.doesNotMatch(html, /fabricated-confirmation|本地实验规则/);
});

test('empty reasons are distinguished without invented fallback geometry', () => {
  for (const [reason, expected] of [
    ['insufficient_segments', '就绪线段不足'], ['no_overlap', '未出现三段正宽重叠'],
    ['pending_segments', '线段仍在形成'], ['partial_invalid_chain', '线段链存在缺口'],
  ]) {
    const result = fixture(); result.centers = []; result.centerStudy.reason = reason;
    const html = chanCenterStudyHtml(result);
    assert.ok(html.includes(expected));
    assert.doesNotMatch(html, /<strong>|<details/);
  }
});

test('invalid data and unsupported metadata suppress retained geometry', () => {
  for (const reason of ['invalid_rows', 'invalid_segments', 'invalid_engine', 'unknown']) {
    const result = fixture(); result.centerStudy.reason = reason;
    const html = chanCenterStudyHtml(result);
    assert.match(html, /数据尚未就绪或需要核对/);
    assert.doesNotMatch(html, /<strong>|<details/);
  }
  for (const input of [null, {}, { centers: [] }]) assert.match(chanCenterStudyHtml(input), /data-state="invalid"/);
});

test('pending and broken chains retain evidence with an explicit warning, not all-clear language', () => {
  for (const [reason, text] of [['pending_segments', '不使用未完成线段判断返回'],
    ['partial_invalid_chain', '不代表当前全链正常']]) {
    const result = fixture(); result.centerStudy.reason = reason;
    const html = chanCenterStudyHtml(result);
    assert.ok(html.includes(text));
    assert.match(html, /最近有效区域/);
  }
});

test('malformed latest region does not fall back to an earlier valid one', () => {
  for (const change of [{ low: NaN }, { high: 15 }, { state: 'confirmed' }, { strict: true }, { seed: [] }]) {
    const result = fixture(); result.centers.push({ ...structuredClone(result.centers[0]), ...change });
    const html = chanCenterStudyHtml(result);
    assert.match(html, /最近区域数据需要核对/);
    assert.doesNotMatch(html, /<strong>|<details/);
  }
});

test('all dynamic evidence text is escaped and unknown events cannot inject markup', () => {
  const result = fixture();
  const attack = '<img src=x onerror="alert(1)">';
  const center = result.centers[0];
  center.confirmAt = attack; center.observedAt = attack; center.seed[0].evidenceAt = attack;
  center.events.push({ kind: attack, evidenceAt: attack });
  center.events.push({ kind: 'constructor', evidenceAt: null });
  const html = chanCenterStudyHtml(result);
  assert.doesNotMatch(html, /<img|<script/);
  assert.match(html, /&lt;img/);
  assert.match(html, /事件待核对/);
  assert.doesNotMatch(html, /native code|function Object/);
});

test('rendering is immutable and limits recent event detail to six entries', () => {
  const result = fixture();
  result.centers[0].events = Array.from({ length: 20 }, () => ({ kind: 'extended', evidenceAt: '2026-09-04' }));
  const before = structuredClone(result);
  const html = chanCenterStudyHtml(result);
  assert.deepEqual(result, before);
  assert.equal((html.match(/沿用原区域；证据时点/g) || []).length, 6);
  assert.doesNotMatch(html, /<button|onclick|fetch\(/);
});
