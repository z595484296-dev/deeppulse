import test from 'node:test';
import assert from 'node:assert/strict';
import { createChanExplainSession, chanExplainHtml, createChanHarnessSender } from '../web/js/chan-explain-view.js';
import { buildChanFrame } from '../web/js/chan-view.js';
import { buildChanExplainSnapshot } from '../web/js/chan-explain-context.js';
import { centerFrame } from './fixtures/chan-explain-centers.mjs';

const rows = Array.from({ length: 80 }, (_, i) => {
  const close = 20 + Math.sin(i / 4) * 5;
  return { date: new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10), open: close, close, low: close - .4, high: close + .4 };
});
const snapshot = (code = '601138', count = 60) => buildChanExplainSnapshot(buildChanFrame(rows, count,
  { code, name: code === '601138' ? '工业富联' : '另一标的', period: '日K', adjustment: '前复权' }), 'recent');
const ready = { connected: true, ready: true, transport: 'harness', revision: 'chan-harness-v2', label: 'DeepSeek Harness' };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
const answer = (payload, summary = '仅解释固定快照') => ({ requestId: payload.requestId, context: payload.snapshot.context,
  model: 'configured-model', answer: { summary, observations: ['候选结构'], nextChecks: ['自行核对依据'], limits: ['可能变化'] } });

test('preview describes the native method without claiming it already ran', () => {
  const html = chanExplainHtml({ snapshot: snapshot(), stage: 'ready', provider: ready, question: '' });
  assert.match(html, /缠论研判技能 v1\.0\.0/);
  assert.match(html, /确认后由 Harness 自动加载/);
  assert.match(html, /技能加载失败或版本不一致时不调用模型/);
  assert.ok(!html.includes('技能已执行'));
});
function setup(options = {}) {
  const sent = [], rendered = [], reads = [];
  let id = 0;
  const session = createChanExplainSession({ makeId: () => `request-${++id}`,
    readProvider: () => { reads.push(true); return options.readProvider ? options.readProvider() : Promise.resolve(ready); },
    send: payload => { sent.push(payload); return options.send ? options.send(payload) : Promise.resolve(answer(payload)); },
    render: value => rendered.push(value),
  });
  return { session, sent, rendered, reads };
}

test('data warning remains visible outside collapsed scope and escaped before confirmation', async () => {
  const source = structuredClone(snapshot());
  source.context.dataWarning = '<img src=x onerror=alert(1)> 来源连续性尚未核验';
  const h = setup(); await h.session.open(source);
  const html = chanExplainHtml(h.session.getState());
  assert.ok(html.indexOf('数据缺口提示') < html.indexOf('<details class="chan-explain-scope">'));
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.ok(!html.includes('<img src=x'));
  assert.match(html, /不能据此断言完整趋势或买卖信号/);
  assert.equal(h.sent.length, 0);
  await h.session.submit('仅解释可见样本');
  assert.equal(h.sent[0].snapshot.context.dataWarning, source.context.dataWarning);
  assert.equal(h.session.getState().stage, 'answered');
  const clean = setup(); await clean.session.open(snapshot());
  assert.ok(!chanExplainHtml(clean.session.getState()).includes('chan-explain-data-warning'));
});

test('missing or changed data warning rejects otherwise matching result context', async () => {
  for (const changed of [undefined, '另一份数据警告']) {
    const source = structuredClone(snapshot()); source.context.dataWarning = '来源连续性尚未核验';
    const h = setup({ send: payload => {
      const result = answer(payload); result.context = { ...result.context };
      if (changed === undefined) delete result.context.dataWarning;
      else result.context.dataWarning = changed;
      return Promise.resolve(result);
    } });
    await h.session.open(source); await h.session.submit('解释');
    assert.equal(h.session.getState().stage, 'failed');
    assert.equal(h.session.getState().answer, null);
    assert.equal(h.sent.length, 1);
  }
});

test('centers preview identifies the selected old region without latest-region or legacy layer counts', async () => {
  const frame = centerFrame(), old = frame.result.centers[0], latest = frame.result.centers.at(-1);
  frame.context.selectedCenterId = old.id;
  const h = setup(); await h.session.open(buildChanExplainSnapshot(frame, 'centers'));
  const html = chanExplainHtml(h.session.getState());
  for (const text of ['线段区域研究', '15 — 20', '回试段仍在区域外', '几何起点', frame.rows[old.fromIndex].date,
    '本次观察截至', old.observedAt, '本次形成所用证据截至', '仅发送所选这 1 个区域', old.id, '3 个形成种子',
    '最近最多 6 个生命周期事件', '样本状态：已有区域观察', '不是严格递归中枢']) assert.ok(html.includes(text), text);
  assert.ok(!html.includes(latest.id) && !html.includes('22 — 30'));
  for (const text of ['尚无结构输出', '各类最多最近 3 项', '分型 0 / 0', '笔级重叠区 0 / 0']) assert.ok(!html.includes(text), text);
  assert.equal(h.sent.length, 0);
});

test('centers empty preview explains only gaps and upstream preview keeps confirmation unknown', async () => {
  const empty = setup(); await empty.session.open(buildChanExplainSnapshot(centerFrame([10, 20, 15]), 'centers'));
  const emptyHtml = chanExplainHtml(empty.session.getState());
  assert.match(emptyHtml, /暂无可选区域/); assert.match(emptyHtml, /就绪线段不足/);
  assert.match(emptyHtml, /仅发送区域缺口原因与样本计数/);
  assert.ok(!emptyHtml.includes('仅发送所选这 1 个区域') && !emptyHtml.includes('尚无结构输出'));
  const upstream = setup(); await upstream.session.open(buildChanExplainSnapshot(centerFrame(undefined, 'upstream'), 'centers'));
  const html = chanExplainHtml(upstream.session.getState());
  assert.match(html, /上游首次确认与证据时点：未知/);
  assert.match(html, /不能用几何端点或本次观察日期代替/);
  assert.ok(!html.includes('本次形成所用证据截至'));
});

test('compact preview keeps identity and gaps visible while moving secondary center timing into scope', async () => {
  const frame = centerFrame(); frame.context.dataWarning = '连续性尚未核验';
  const h = setup(); await h.session.open(buildChanExplainSnapshot(frame, 'centers', { intent: 'trade_scenarios' }));
  const html = chanExplainHtml(h.session.getState());
  const split = html.indexOf('<details class="chan-explain-scope">');
  const primary = html.slice(0, split), secondary = html.slice(split);
  for (const text of ['计算截至', frame.context.evaluatedDate, '连续性尚未核验', '所选区域', '候选买入区']) assert.ok(primary.includes(text), text);
  assert.ok(!primary.includes('几何起点') && secondary.includes('几何起点'));
  assert.equal((html.match(/每次确认可能产生接口费用/g) || []).length, 1);
  assert.equal((html.match(/失败不会自动重试/g) || []).length, 1);
  assert.ok(!html.includes('<details class="chan-explain-scope" open'));
  assert.equal(h.sent.length, 0);
});

test('answered view leads with the answer ahead of technical scope and new question', async () => {
  const h = setup(); await h.session.open(snapshot()); await h.session.submit('解释');
  const html = chanExplainHtml(h.session.getState());
  const identity = html.indexOf('计算截至'), result = html.indexOf('<article class="chan-explain-answer">');
  assert.ok(identity >= 0 && identity < result);
  assert.ok(result < html.indexOf('<details class="chan-explain-scope">'));
  assert.ok(result < html.indexOf('<form data-chan-form>'));
  const disconnected = setup({ readProvider: async () => ({ ...ready, ready: false, error: '连接错误仅展示一次' }) });
  await disconnected.session.open(snapshot());
  assert.equal((chanExplainHtml(disconnected.session.getState()).match(/连接错误仅展示一次/g) || []).length, 1);
});

test('all newly visible center fields are rendered as escaped text', async () => {
  const h = setup(); await h.session.open(buildChanExplainSnapshot(centerFrame(), 'centers'));
  const state = h.session.getState(), unsafe = '<img src=x onerror=alert(1)>', center = state.snapshot.centerStudy.centers[0];
  for (const key of ['id', 'low', 'high', 'state', 'confirmAt', 'evidenceAt', 'observedAt', 'memberCount', 'eventCount']) center[key] = unsafe;
  state.snapshot.context.selectedCenterId = unsafe;
  state.snapshot.centerStudy.reason = unsafe;
  state.snapshot.bars[center.fromIndex].date = unsafe;
  state.snapshot.bars[center.formationIndex].date = unsafe;
  const html = chanExplainHtml(state);
  assert.ok(!html.includes('<img'));
  assert.ok((html.match(/&lt;img/g) || []).length >= 10);
});

test('switching selected center during generation cannot backfill the old center answer', async () => {
  const frame = centerFrame(); frame.context.selectedCenterId = frame.result.centers[0].id;
  const first = buildChanExplainSnapshot(frame, 'centers');
  frame.context.selectedCenterId = frame.result.centers[1].id;
  const second = buildChanExplainSnapshot(frame, 'centers');
  const gate = deferred(), h = setup({ send: () => gate.promise });
  await h.session.open(first); const sending = h.session.submit('只解释旧框');
  await h.session.open(second); gate.resolve(answer(h.sent[0], 'OLD_CENTER_ANSWER')); await sending;
  assert.equal(h.session.getState().snapshot.context.selectedCenterId, second.context.selectedCenterId);
  assert.equal(h.session.getState().answer, null);
  assert.ok(!chanExplainHtml(h.session.getState()).includes('OLD_CENTER_ANSWER'));
  assert.equal(h.sent.length, 1);
  const forged = setup({ send: async payload => ({ ...answer(payload), context: { ...payload.snapshot.context, selectedCenterId: first.context.selectedCenterId } }) });
  await forged.session.open(second); await forged.session.submit('解释当前选区');
  assert.equal(forged.session.getState().stage, 'failed');
  assert.equal(forged.session.getState().answer, null);
});

test('opening a snapshot only checks Harness capability; it never creates a session or calls AI', async () => {
  const pending = deferred(), h = setup({ readProvider: () => pending.promise });
  const opened = h.session.open(snapshot());
  assert.equal(h.reads.length, 1);
  assert.equal(h.sent.length, 0);
  assert.equal(h.session.getState().stage, 'checking');
  await h.session.submit('未核对不能发送');
  assert.equal(h.sent.length, 0);
  pending.resolve(ready); await opened;
  assert.equal(h.session.getState().stage, 'preview');
  assert.equal(h.sent.length, 0);
  assert.ok(h.rendered.every(state => !state.answer));
});

test('disconnected or incapable Harness never submits or silently uses a direct API', async () => {
  for (const provider of [null, { ...ready, connected: false }, { ...ready, ready: false }, { ...ready, transport: 'direct' }, { verified: true, services: { chat: { enabled: true } } }]) {
    const h = setup({ readProvider: () => Promise.resolve(provider) });
    await h.session.open(snapshot());
    assert.equal(h.session.getState().stage, 'unavailable');
    await h.session.submit('解释');
    assert.equal(h.sent.length, 0);
    const html = chanExplainHtml(h.session.getState());
    assert.match(html, /不会降级为直连接口或普通聊天/);
    assert.match(html, /独立浏览器中请从桌面 App 的 Harness 内打开深脉/);
    assert.ok(!html.includes('data-chan-settings'));
    assert.match(html, /type="submit"[^>]*disabled/);
  }
});

test('provider read failure remains unavailable and does not probe AI', async () => {
  const h = setup({ readProvider: () => Promise.reject(new Error('offline')) });
  await h.session.open(snapshot());
  assert.equal(h.session.getState().stage, 'unavailable');
  assert.match(h.session.getState().error, /未发送快照/);
  assert.equal(h.sent.length, 0);
});

test('first explicit send captures authority and double-click emits only one request', async () => {
  const gate = deferred(), h = setup({ send: () => gate.promise });
  const source = snapshot(); await h.session.open(source);
  const first = h.session.submit('  解释末筆的依据  ');
  await h.session.submit('重复点击');
  assert.equal(h.sent.length, 1);
  assert.deepEqual(Object.keys(h.sent[0]).sort(), ['confirmed', 'question', 'requestId', 'snapshot']);
  assert.equal(h.sent[0].confirmed, true);
  assert.equal(h.sent[0].question, '解释末筆的依据');
  assert.equal(h.session.getState().inFlight, true);
  assert.deepEqual(h.sent[0].snapshot, source);
  assert.notEqual(h.sent[0].snapshot, source);
  gate.resolve(answer(h.sent[0])); await first;
  assert.equal(h.session.getState().stage, 'answered');
  assert.equal(h.session.getState().inFlight, false);
});

test('send failure never retries automatically or on repeated submit/open', async () => {
  const h = setup({ send: () => Promise.reject(new Error('provider may have processed')) });
  const source = snapshot(); await h.session.open(source); await h.session.submit('解释');
  assert.equal(h.session.getState().stage, 'failed');
  assert.equal(h.sent.length, 1);
  await tick(); await h.session.submit('重复'); await h.session.open(structuredClone(source));
  assert.equal(h.sent.length, 1);
  assert.equal(h.reads.length, 1);
  assert.match(chanExplainHtml(h.session.getState()), /失败不会自动重试/);
  // Re-check is configuration-only; only another explicit confirmation may resend.
  await h.session.review();
  assert.equal(h.sent.length, 1);
  await h.session.submit('显式重新发送');
  assert.equal(h.sent.length, 2);
  assert.notEqual(h.sent[0].requestId, h.sent[1].requestId);
});

test('opening the same snapshot retains the existing answer and question without re-reading provider', async () => {
  const h = setup(), source = snapshot();
  await h.session.open(source); await h.session.submit('完整问题');
  const before = h.session.getState();
  await h.session.open(structuredClone(source));
  assert.deepEqual(h.session.getState(), before);
  assert.equal(h.reads.length, 1);
  assert.equal(h.sent.length, 1);
});

test('switching snapshots during an in-flight response cannot overwrite the new snapshot', async () => {
  const gate = deferred(), h = setup({ send: () => gate.promise });
  const first = snapshot(), second = snapshot('600519');
  await h.session.open(first);
  const request = h.session.submit('只解释第一张');
  await h.session.open(second);
  await h.session.submit('不可越过在途请求');
  assert.equal(h.sent.length, 1);
  gate.resolve(answer(h.sent[0], '来自旧图的回答')); await request;
  const state = h.session.getState();
  assert.deepEqual(state.snapshot, second);
  assert.equal(state.answer, null);
  assert.equal(state.stage, 'unavailable');
  assert.match(state.error, /重新核对/);
  assert.ok(!chanExplainHtml(state).includes('来自旧图的回答'));
  await h.session.review();
  assert.equal(h.session.getState().stage, 'preview');
  assert.equal(h.sent.length, 1);
});

test('stale provider status cannot authorize a different snapshot', async () => {
  const a = deferred(), b = deferred(); let checks = 0;
  const h = setup({ readProvider: () => (++checks === 1 ? a.promise : b.promise) });
  const firstOpen = h.session.open(snapshot());
  const secondOpen = h.session.open(snapshot('600519'));
  a.resolve(ready); await firstOpen;
  assert.equal(h.session.getState().stage, 'checking');
  await h.session.submit('仍不可发送'); assert.equal(h.sent.length, 0);
  b.resolve({ ...ready, ready: false }); await secondOpen;
  assert.equal(h.session.getState().stage, 'unavailable');
  assert.equal(h.session.getState().snapshot.context.code, '600519');
});

test('wrong request ID or changed/missing/extra context hides the returned answer', async () => {
  for (const edit of [value => value.requestId = 'other-request', value => value.context = { ...value.context, code: 'other-code' }, value => delete value.context,
    value => value.context = { ...value.context, unexpectedLiveQuote: 999 }]) {
    const h = setup({ send: async payload => { const value = answer(payload, 'must never be shown'); edit(value); return value; } });
    await h.session.open(snapshot()); await h.session.submit('解释');
    const state = h.session.getState();
    assert.equal(state.stage, 'failed');
    assert.equal(state.answer, null);
    assert.match(state.error, /不一致/);
    assert.ok(!chanExplainHtml(state).includes('must never be shown'));
  }
});

test('editing a draft preserves it across same-snapshot reopen and provider review without sending', async () => {
  const h = setup(), source = snapshot();
  await h.session.open(source);
  const rendersBeforeEdit = h.rendered.length;
  h.session.editQuestion('尚未发送的完整草稿');
  assert.equal(h.session.getState().question, '尚未发送的完整草稿');
  assert.equal(h.rendered.length, rendersBeforeEdit); // no textarea replacement while typing
  await h.session.open(structuredClone(source));
  assert.equal(h.session.getState().question, '尚未发送的完整草稿');
  await h.session.review();
  assert.equal(h.session.getState().question, '尚未发送的完整草稿');
  assert.match(chanExplainHtml(h.session.getState()), /尚未发送的完整草稿/);
  assert.equal(h.sent.length, 0);
  h.session.editQuestion('问'.repeat(501));
  assert.equal(h.session.getState().question.length, 500);
});

test('in-flight and failed follow-up retain the previous answer with its original question label', async () => {
  const gate = deferred(); let sendCount = 0;
  const h = setup({ send: payload => ++sendCount === 1 ? Promise.resolve(answer(payload, '已完成的第一份解释')) : gate.promise });
  await h.session.open(snapshot()); await h.session.submit('第一份解释对应的问题');
  const previousAnswer = h.session.getState().answer;
  assert.equal(h.session.getState().answeredQuestion, '第一份解释对应的问题');
  const followUp = h.session.submit('新的完整追问');
  h.session.editQuestion('在途时不该改写草稿');
  const sending = h.session.getState();
  assert.equal(sending.stage, 'sending');
  assert.equal(sending.question, '新的完整追问');
  assert.deepEqual(sending.answer, previousAnswer);
  assert.equal(sending.answeredQuestion, '第一份解释对应的问题');
  const waitingHtml = chanExplainHtml(sending);
  assert.match(waitingHtml, /上次完成的解释/);
  assert.match(waitingHtml, /对应问题：第一份解释对应的问题/);
  assert.match(waitingHtml, /已完成的第一份解释/);
  gate.reject(new Error('本次请求失败，可能已处理')); await followUp;
  const failed = h.session.getState();
  assert.equal(failed.stage, 'failed');
  assert.equal(failed.question, '新的完整追问');
  assert.deepEqual(failed.answer, previousAnswer);
  assert.equal(failed.answeredQuestion, '第一份解释对应的问题');
  assert.match(chanExplainHtml(failed), /上次完成的解释/);
  assert.match(chanExplainHtml(failed), /对应问题：第一份解释对应的问题/);
  assert.ok(!JSON.stringify(h.sent[1]).includes('已完成的第一份解释'));
  assert.equal(h.sent.length, 2);
});

test('Harness sender runs local preparation, one isolated generation, and local completion only', async () => {
  const calls = [], payload = { snapshot: snapshot(), question: '解释这份图', confirmed: true, requestId: 'request-isolated' };
  const api = {
    chanPrepare: async value => { calls.push(['prepare', value]); return { requestId: value.requestId, context: value.snapshot.context, snapshotId: 'frozen-1', prompt: 'bounded prompt' }; },
    chanComplete: async value => { calls.push(['complete', value]); return { ...answer(payload), sessionId: 'session-1' }; },
    aiProvider: () => { throw new Error('must not read direct provider'); },
    chanExplain: () => { throw new Error('must not invoke direct API'); },
  };
  const send = createChanHarnessSender(api, async value => { calls.push(['harness', value]); return { ok: true, reply: 'synthetic answer', sessionId: 'session-1', model: 'Harness model' }; });
  const result = await send(payload);
  assert.deepEqual(calls.map(([stage]) => stage), ['prepare', 'harness', 'complete']);
  assert.deepEqual(calls[1][1], { requestId: payload.requestId, prompt: 'bounded prompt', snapshotId: 'frozen-1' });
  assert.deepEqual(calls[2][1], { snapshot: payload.snapshot, question: payload.question, requestId: payload.requestId,
    snapshotId: 'frozen-1', reply: 'synthetic answer', sessionId: 'session-1', model: 'Harness model' });
  assert.equal(result.transport, 'harness');
  assert.equal(result.sessionId, 'session-1');
});

test('invalid local preparation cannot call Harness or complete', async () => {
  const payload = { snapshot: snapshot(), question: '解释', confirmed: true, requestId: 'r' };
  for (const change of [v => v.requestId = 'wrong', v => v.context = {}, v => v.context = { ...v.context, extra: true }, v => v.snapshotId = '', v => v.prompt = ' ']) {
    let calls = 0;
    const send = createChanHarnessSender({ chanPrepare: async () => {
      const value = { requestId: 'r', context: payload.snapshot.context, snapshotId: 's', prompt: 'p' }; change(value); return value;
    }, chanComplete: async () => { calls++; } }, async () => { calls++; });
    await assert.rejects(send(payload), /未调用 Harness/);
    assert.equal(calls, 0);
  }
});

test('Harness failure preserves its session receipt and never falls back or retries', async () => {
  let generations = 0, completions = 0;
  const api = { chanPrepare: async p => ({ requestId: p.requestId, context: p.snapshot.context, snapshotId: 's', prompt: 'p' }),
    chanComplete: async () => { completions++; }, chanExplain: () => { throw new Error('forbidden'); } };
  const h = setup({ send: createChanHarnessSender(api, async () => { generations++; return { ok: false, error: '等待超时，可能仍在执行', sessionId: 'pending-session' }; }) });
  await h.session.open(snapshot()); await h.session.submit('解释');
  await tick(); await h.session.submit('不得重发');
  assert.equal(generations, 1); assert.equal(completions, 0);
  assert.equal(h.session.getState().requestSessionId, 'pending-session');
  const html = chanExplainHtml(h.session.getState());
  assert.match(html, /data-chan-session="pending-session"/);
  assert.match(html, /未取得完整回填不等于会话未执行/);
});

test('completion failure retains Harness session and does not regenerate', async () => {
  let generations = 0;
  const send = createChanHarnessSender({ chanPrepare: async p => ({ requestId: p.requestId, context: p.snapshot.context, snapshotId: 's', prompt: 'p' }),
    chanComplete: async () => { throw new Error('local completion unavailable'); } }, async () => { generations++; return { ok: true, reply: 'done', sessionId: 'done-session' }; });
  const h = setup({ send }); await h.session.open(snapshot()); await h.session.submit('解释');
  assert.equal(generations, 1);
  assert.equal(h.session.getState().requestSessionId, 'done-session');
});

test('success links to its own Harness session while failed follow-up keeps distinct receipts', async () => {
  let n = 0;
  const h = setup({ send: async p => { if (++n === 1) return { ...answer(p), sessionId: 'first-session' };
    const error = new Error('第二次未取得回填'); error.sessionId = 'second-session'; throw error; } });
  await h.session.open(snapshot()); await h.session.submit('问题一'); await h.session.submit('问题二');
  const html = chanExplainHtml(h.session.getState());
  assert.match(html, /data-chan-session="first-session">打开这份解释的 Harness 会话/);
  assert.match(html, /data-chan-session="second-session">查看本次 Harness 会话/);
  assert.match(html, /对应问题：问题一/);
});

test('equivalent context with reordered keys remains valid', async () => {
  const h = setup({ send: async payload => { const value = answer(payload); value.context = Object.fromEntries(Object.entries(value.context).reverse()); return value; } });
  await h.session.open(snapshot()); await h.session.submit('解释');
  assert.equal(h.session.getState().stage, 'answered');
});

test('each follow-up is stateless and sends no previous answer, question or transcript', async () => {
  const h = setup({ send: async payload => answer(payload, 'PREVIOUS_ANSWER_SENTINEL') });
  await h.session.open(snapshot()); await h.session.submit('PREVIOUS_QUESTION_SENTINEL');
  await h.session.submit('新的完整问题');
  assert.equal(h.sent.length, 2);
  const body = JSON.stringify(h.sent[1]);
  assert.ok(!body.includes('PREVIOUS_ANSWER_SENTINEL') && !body.includes('PREVIOUS_QUESTION_SENTINEL'));
  assert.ok(!Object.hasOwn(h.sent[1], 'history') && !Object.hasOwn(h.sent[1], 'messages'));
  assert.notEqual(h.sent[0].requestId, h.sent[1].requestId);
  assert.deepEqual(h.sent[0].snapshot, h.sent[1].snapshot);
});

test('500-character limit rejects oversized questions without sending and accepts the boundary', async () => {
  const h = setup(); await h.session.open(snapshot());
  await h.session.submit('问'.repeat(501));
  assert.equal(h.sent.length, 0);
  assert.match(h.session.getState().error, /最多 500 字/);
  await h.session.submit('问'.repeat(500));
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].question.length, 500);
  assert.match(chanExplainHtml(h.session.getState()), /maxlength="500"/);
});

test('HTML escapes all answer fields, provider identity, question and contextual strings', async () => {
  const h = setup(); await h.session.open(snapshot()); await h.session.submit('解释');
  const state = h.session.getState();
  const unsafe = '<img src=x onerror=alert(1)>';
  for (const key of ['name', 'code', 'period', 'adjustment', 'firstDate', 'evaluatedDate', 'excludedLastDate', 'version']) state.snapshot.context[key] = unsafe;
  state.provider.error = unsafe; state.stage = 'unavailable'; state.provider.label = unsafe;
  state.question = '</textarea><script>alert(1)</script>'; state.error = unsafe;
  state.answer.model = unsafe;
  state.answer.answer = { summary: unsafe, observations: [unsafe], nextChecks: [unsafe], limits: [unsafe] };
  const html = chanExplainHtml(state);
  assert.ok(!html.includes('<img') && !html.includes('<script>'));
  assert.ok(html.includes('&lt;img') && html.includes('&lt;/textarea&gt;&lt;script&gt;'));
  assert.equal((html.match(/<textarea\b/g) || []).length, 1);
});

test('scope explains exact historical cutoff, excluded tail, truncation and empty selected layers', async () => {
  const h = setup(); const source = structuredClone(snapshot());
  source.context.mode = 'bigSegments'; source.context.engine = 'upstream'; source.context.profile = 'extensions-off';
  source.layers = { fractals: [], strokes: [], segments: [], zones: [] };
  await h.session.open(source);
  const html = chanExplainHtml(h.session.getState());
  for (const value of ['历史回放', source.context.evaluatedDate, source.context.excludedLastDate, '复权使用当前加载版本', '最后 8 根', '各类最多最近 3 项', '大段 0 / 0', '结构为空只说明这份样本未输出', '不包含当前行情、账户、聊天历史或搜索']) assert.ok(html.includes(value), value);
  assert.equal(h.sent.length, 0);
});
