import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChanInsight, chanInsightHtml, chanInsightDetailsHtml, chanSourceWarning } from '../web/js/chan-insight.js';

const edge = (direction, tag, state = 'snapshot') => ({ direction, state,
  from: { date: `${tag}-start`, price: 10 }, to: { date: `${tag}-end`, price: 20 } });
const context = { name: '工业富联', period: '日K', adjustment: '前复权',
  evaluatedDate: '2026-09-10', lastDate: '2026-09-11', replay: false };
const fixture = () => ({ engine: 'upstream', status: 'ready', excludedLastDate: '2026-09-11',
  strokes: [edge('up', 'stroke')], segments: [edge('down', 'segment')],
  bigSegments: [edge('up', 'big')], superiorSegments: [edge('down', 'superior')] });

test('local source continuity warnings remain visible without inventing missing sessions', () => {
  assert.equal(chanSourceWarning({source:'em'}), '');
  assert.equal(chanSourceWarning({source:'tdx_local'}), '');
  const ordinary = chanSourceWarning({source:'tdx_local',history_quality:{continuity:'unverified',calendar_gaps:[]}});
  assert.match(ordinary, /不代表完整历史/);
  const gap = chanSourceWarning({source:'tdx_local',history_quality:{continuity:'unverified',calendar_gaps:[{}]}});
  assert.match(gap, /不能据此认定缺失交易日或停牌/);
  assert.equal(gap, ordinary, 'whole-history future gaps must not leak into a replay prefix');
  assert.doesNotMatch(gap, /已确认缺失|缺失 \d+ 个交易日/);
  for (const mode of ['recent','segments','centers']) {
    assert.ok(buildChanInsight(fixture(),{...context,dataWarning:gap},mode).briefBoundary.includes(gap));
    assert.match(chanInsightHtml(fixture(),{...context,dataWarning:'<script>x</script>'},mode), /&lt;script&gt;/);
  }
});

test('each selected layer describes its own last structure, never the latest stroke', () => {
  for (const [mode, tag, title] of [['segments', 'segment', '线段下行'], ['bigSegments', 'big', '大段上行'], ['superiorSegments', 'superior', '高级段下行']]) {
    const result = fixture();
    result[mode].unshift(edge('up', 'old'));
    const insight = buildChanInsight(result, context, mode);
    assert.equal(insight.kind, mode);
    assert.ok(insight.title.includes(title));
    assert.ok(insight.detail.includes(`${tag}-end`));
    assert.ok(!insight.detail.includes('stroke-end') && !insight.detail.includes('old-end'));
    assert.equal(insight.state, 'snapshot');
    assert.match(insight.boundary, /所有结构均可能变化.*首次确认时点未知/);
  }
});

test('empty selected layers are explicit and do not fall back to strokes or lower layers', () => {
  for (const [mode, label] of [['segments', '线段'], ['bigSegments', '大段'], ['superiorSegments', '高级段']]) {
    const result = fixture(); result[mode] = [];
    const insight = buildChanInsight(result, context, mode);
    assert.equal(insight.title, `本样本尚无${label}`);
    assert.equal(insight.state, 'empty');
    assert.ok(!insight.detail.includes('stroke-end'));
  }
});

test('local engine explicitly lacks big and superior layers even with residual arrays', () => {
  const result = { ...fixture(), engine: undefined };
  for (const mode of ['bigSegments', 'superiorSegments']) {
    const insight = buildChanInsight(result, context, mode);
    assert.equal(insight.state, 'unsupported');
    assert.match(insight.title, /当前算法不支持/);
    assert.ok(!insight.detail.includes('-end'));
  }
});

test('invalid dominates every view; insufficient dominates residual geometry except an explicit off view', () => {
  for (const status of ['invalid', 'insufficient']) for (const mode of ['recent', 'all', 'segments', 'bigSegments', 'superiorSegments', 'off']) {
    const insight = buildChanInsight({ ...fixture(), status }, context, mode);
    assert.equal(insight.state, status === 'insufficient' && mode === 'off' ? 'off' : status);
    assert.ok(!insight.detail.includes('-end'));
  }
});

test('local segment states remain distinct and rule_met never means permanent confirmation', () => {
  for (const [state, label] of [['forming', '正在形成'], ['waiting_gap', '等待反向序列'], ['waiting_stroke', '等待末笔稳定'], ['rule_met', '已满足实验规则']]) {
    const result = { ...fixture(), engine: undefined, segments: [edge('down', 'local', state)] };
    const insight = buildChanInsight(result, context, 'segments');
    assert.equal(insight.state, state);
    assert.ok(insight.title.includes(label));
    assert.match(insight.boundary, /不等于永久确认/);
    if (state === 'rule_met') assert.match(insight.detail, /不表示永久确认/);
  }
});

test('recent describes only latest candidate stroke; all identifies its displayed layers', () => {
  const recent = buildChanInsight(fixture(), context);
  assert.equal(recent.kind, 'strokes');
  assert.match(recent.title, /候选笔上行/);
  assert.ok(recent.detail.includes('stroke-end') && !recent.detail.includes('segment-end'));
  const all = buildChanInsight(fixture(), context, 'all');
  assert.equal(all.kind, 'all');
  assert.equal(all.title, '显示全部结构');
  assert.match(all.detail, /其中最近候选笔上行/);
  assert.match(all.detail, /大段与高级段需单独选择/);
});

test('off does not interpret any hidden geometry', () => {
  const insight = buildChanInsight(fixture(), context, 'off');
  assert.equal(insight.state, 'off');
  assert.equal(insight.kind, 'off');
  assert.equal(insight.title, '结构叠加已关闭');
  assert.ok(!insight.detail.includes('-end') && !insight.detail.includes('上行') && !insight.detail.includes('下行'));
  const insufficient = buildChanInsight({ ...fixture(), status: 'insufficient' }, context, 'off');
  assert.equal(insufficient.title, '结构叠加已关闭');
  assert.ok(!insufficient.detail.includes('增加样本') && !insufficient.detail.includes('继续回放'));
});

test('meta distinguishes actual computation date, excluded tail and historical observation', () => {
  const insight = buildChanInsight(fixture(), { ...context, replay: true }, 'segments');
  for (const value of ['历史回放', '工业富联', '日K', '前复权', '计算截至 2026-09-10', '排除末根 2026-09-11', '观察截止 2026-09-11', '顶部报价仍为当前行情']) assert.ok(insight.meta.includes(value));
  assert.match(buildChanInsight(fixture(), context).meta, /^样本观察/);
  assert.match(buildChanInsight(fixture(), {}).meta, /计算截至 —/);
  assert.equal(insight.briefMeta, '历史回放 · 工业富联 · 日K · 前复权 · 计算截至 2026-09-10');
});

test('overview has three text blocks with identity, full-year cutoff and safety while evidence is separate', () => {
  const result = fixture(), replay = { ...context, replay: true };
  const insight = buildChanInsight(result, replay);
  const overview = chanInsightHtml(result, replay);
  const details = chanInsightDetailsHtml(result, replay);
  assert.ok(overview.includes(insight.title) && !overview.includes(insight.detail));
  assert.ok(overview.includes(insight.briefMeta));
  assert.ok(overview.includes('结构观察，不是买卖信号。'));
  assert.ok(overview.includes('新引擎首次确认时点未知。'));
  assert.ok(overview.includes('顶部报价仍为当前行情。'));
  assert.ok(!overview.includes(insight.meta) && !overview.includes(insight.boundary));
  assert.ok(!overview.includes('<details') && !overview.includes('<summary'));
  assert.equal((overview.match(/<(?:h3|small|p)\b/g) || []).length, 3);
  assert.ok(details.includes('class="chan-selected-evidence"'));
  assert.ok(details.includes(insight.title) && details.includes(insight.detail));
  assert.ok(details.includes(insight.meta) && details.includes(insight.boundary));
  assert.equal(details.split(insight.meta).length - 1, 1);
  const live = chanInsightHtml({ ...result, engine: undefined }, context);
  assert.ok(!live.includes('首次确认时点未知') && !live.includes('顶部报价仍为当前行情'));
});

test('HTML escapes every contextual and geometry value and exposes no uncontrolled attributes', () => {
  const result = fixture();
  result.strokes[0].from.date = '<img src=x onerror=alert(1)>';
  result.excludedLastDate = '<script>tail</script>';
  const unsafeContext = { ...context, name: '<svg onload=alert(1)>', period: '" onclick="bad', adjustment: '<b>', evaluatedDate: '<i>' };
  for (const render of [chanInsightHtml, chanInsightDetailsHtml]) {
    const html = render(result, unsafeContext);
    assert.ok(!html.includes('<img') && !html.includes('<svg') && !html.includes('<script') && !html.includes('<b>') && !html.includes('<i>'));
    assert.ok(html.includes('&lt;svg') && html.includes('&lt;b&gt;') && html.includes('&lt;i&gt;'));
    assert.ok(html.includes('data-kind="strokes"') && html.includes('data-state="snapshot"'));
  }
  const details = chanInsightDetailsHtml(result, unsafeContext);
  assert.ok(details.includes('&lt;img') && details.includes('&lt;script'));
  assert.match(details, /候选结构不等于买卖信号/);
});

test('detailed evidence stays aligned with the selected layer', () => {
  for (const [mode, tag] of [['segments', 'segment'], ['bigSegments', 'big'], ['superiorSegments', 'superior']]) {
    const html = chanInsightDetailsHtml(fixture(), context, mode);
    assert.ok(html.includes(`${tag}-end`) && !html.includes('stroke-end'));
    assert.ok(html.includes(`data-kind="${mode}"`));
  }
});

test('unknown mode, missing result and absent arrays fail closed without mutating inputs', () => {
  assert.equal(buildChanInsight(fixture(), context, '<unsafe>').state, 'unsupported');
  assert.equal(buildChanInsight(null, null).state, 'unavailable');
  assert.equal(buildChanInsight({ status: 'ready' }, context).state, 'empty');
  const result = fixture(), saved = JSON.stringify(result), before = JSON.stringify(context);
  buildChanInsight(result, context, 'segments');
  assert.equal(JSON.stringify(result), saved);
  assert.equal(JSON.stringify(context), before);
});
