// Deployed JS -> local HTTP preparation/backfill using synthetic data only.
// This does not contact Harness or a model and does not create a real session.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildChanFrame } from '../web/js/chan-view.js';
import { buildChanExplainSnapshot } from '../web/js/chan-explain-context.js';
import { buildExternalFrame } from '../web/js/chan-external.js';

const base = process.argv[2] || 'http://127.0.0.1:8971';
const skillManifest = JSON.parse(readFileSync(new URL('../integrations/deepseek-harness/presets/deeppulse-chan/skill-manifest.json', import.meta.url), 'utf8'));
function evidenceOf(prepared) {
  const packet = JSON.parse(prepared.body.data.prompt);
  assert.equal(packet.kind, 'deeppulse-chan-packet');
  assert.equal(packet.packetVersion, 1);
  assert.deepEqual(packet.skill, Object.fromEntries(['name', 'version', 'sha256'].map(key => [key, skillManifest[key]])));
  assert.deepEqual(packet.evidence.barColumns, ['date', 'open', 'high', 'low', 'close']);
  return packet.evidence;
}
assert.match(base, /^http:\/\/127\.0\.0\.1:89(?:7[1-9]|80)$/);
const rows = Array.from({ length: 140 }, (_, i) => {
  const price = 20 + Math.sin(i / 4) * 5;
  return { date: new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10),
    open: price, close: price, low: price - 0.4, high: price + 0.4 };
});
const snapshot = buildChanExplainSnapshot(buildChanFrame(rows, 100, {
  code: 'DEMO', name: '合成验证样本', period: '日K', adjustment: '不复权',
}), 'all');
const request = { snapshot, question: '只解释合成样本的已给定结构。', confirmed: true, requestId: randomUUID() };
async function post(path, value, origin = 'http://127.0.0.1:3080') {
  const response = await fetch(base + path, { method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(value),
    signal: AbortSignal.timeout(10000) });
  const responseText = await response.text();
  assert.ok(response.headers.get('content-type')?.includes('application/json'),
    `${path}: unexpected HTTP ${response.status} non-JSON response`);
  return { status: response.status, body: JSON.parse(responseText) };
}
const prepared = await post('/api/chan/prepare', request);
assert.equal(prepared.status, 200);
assert.equal(prepared.body.ok, true);
assert.deepEqual(prepared.body.data.context, snapshot.context);
const regularEvidence = evidenceOf(prepared);
assert.deepEqual(regularEvidence.bars, snapshot.bars.slice(-8).map(bar => regularEvidence.barColumns.map(key => bar[key])));
const reply = JSON.stringify({ summary: '这是人工构造的校验文本，不是模型回答。', observations: [],
  nextChecks: ['核对被冻结的样本范围。'], limits: ['本脚本不证明真实模型生成质量。'] });
const result = { snapshot, question: request.question, requestId: request.requestId,
  snapshotId: prepared.body.data.snapshotId, reply, sessionId: 'synthetic-not-a-real-session', model: 'synthetic-validation' };
const complete = await post('/api/chan/complete', result);
assert.equal(complete.status, 200);
assert.equal(complete.body.ok, true);
assert.deepEqual(complete.body.data.answer, JSON.parse(reply));
assert.equal(complete.body.data.unverified, true);
assert.equal(complete.body.data.transport, 'harness');
assert.equal(complete.body.data.historyIncluded, false);
const mismatched = await post('/api/chan/complete', { ...result, snapshotId: '0'.repeat(64) });
assert.equal(mismatched.body.ok, false);
assert.equal((await post('/api/chan/prepare', request, 'https://foreign.test')).status, 403);
assert.equal((await post('/api/chan/explain', request)).status, 410);
// Exercise the actual OHLC -> segment -> lifecycle -> selected AI projection.
// The path is synthetic; no hand-authored center is inserted into a frame.
const path = [3,1,5,3,7,4,6,2,5,1,4,2,5,3,7,4,6,2,5,1,4,2,5,3,7,4,6,2,5,1,4,2,5];
const values = path.slice(1).flatMap((value, i) => Array.from({length:8},(_,n) => path[i]+(value-path[i])*n/8));
values.push(path.at(-1));
const centerRows = values.map((value,i) => ({date:new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10),
  open:value+10, close:value+10, low:value+10-.125, high:value+10+.125}));
const centerFrame = buildChanFrame(centerRows,centerRows.length,{code:'DEMO',name:'合成区域样本',period:'日K',adjustment:'不复权'});
assert.ok(centerFrame.result.centers.length > 0);
centerFrame.context.selectedCenterId = centerFrame.result.centers.at(-1).id;
const centerSnapshot = buildChanExplainSnapshot(centerFrame,'centers');
const centerRequest = {...request,snapshot:centerSnapshot,requestId:randomUUID()};
const centerPrepared = await post('/api/chan/prepare',centerRequest);
assert.equal(centerPrepared.body.ok,true,JSON.stringify(centerPrepared.body));
assert.equal(centerPrepared.body.data.context.selectedCenterId,centerFrame.context.selectedCenterId);
const centerComplete = await post('/api/chan/complete',{...result,snapshot:centerSnapshot,requestId:centerRequest.requestId,
  snapshotId:centerPrepared.body.data.snapshotId});
assert.equal(centerComplete.body.ok,true,JSON.stringify(centerComplete.body));
const altered = structuredClone(centerSnapshot);
altered.centerStudy.centers[0].high += 1;
assert.equal((await post('/api/chan/prepare',{...centerRequest,snapshot:altered})).body.ok,false);
const tradeSnapshot = buildChanExplainSnapshot(centerFrame, 'centers', { intent: 'trade_scenarios' });
const tradeRequest = { ...request, snapshot: tradeSnapshot, requestId: randomUUID() };
const tradePrepared = await post('/api/chan/prepare', tradeRequest);
assert.equal(tradePrepared.body.ok, true, JSON.stringify(tradePrepared.body));
assert.equal(tradePrepared.body.data.context.intent, 'trade_scenarios');
assert.ok(tradePrepared.body.data.prompt.includes('readyForRecursion'));
const tradePromptData = evidenceOf(tradePrepared);
assert.equal(tradePromptData.context.intent, 'trade_scenarios');
assert.deepEqual(tradePromptData.bars, tradeSnapshot.bars.slice(-90).map(bar => tradePromptData.barColumns.map(key => bar[key])));
assert.equal(tradePromptData.barWindow.startIndex, Math.max(0, tradeSnapshot.bars.length - 90));
assert.equal(tradePromptData.barWindow.endIndex, tradeSnapshot.bars.length - 1);
assert.equal(tradePromptData.barWindow.indexBasis, 'snapshot_zero_based');
for (const center of tradePromptData.centerStudy.centers) {
  assert.equal(center.geometryDates.from, tradeSnapshot.bars[center.fromIndex].date);
  assert.equal(center.geometryDates.formation, tradeSnapshot.bars[center.formationIndex].date);
  for (const seed of center.seed) assert.equal(seed.geometryDates.to, tradeSnapshot.bars[seed.toIndex].date);
}
const tradeReply = JSON.stringify({ ...JSON.parse(reply), scenarios: [
  { side: 'buy', title: '合成回踩场景', priceZone: '10.875附近（合成校验）', trigger: '仅校验字段',
    invalidation: '非真实建议，不可执行', basis: '人工构造的校验文本', confidence: 'low' },
  { side: 'sell', title: '合成风险场景', priceZone: '17.125附近（合成校验）', trigger: '仅校验字段',
    invalidation: '非真实建议，不可执行', basis: '人工构造的校验文本', confidence: 'low' },
] });
const tradeResult = { ...result, snapshot: tradeSnapshot, requestId: tradeRequest.requestId,
  snapshotId: tradePrepared.body.data.snapshotId, reply: tradeReply };
const tradeComplete = await post('/api/chan/complete', tradeResult);
assert.equal(tradeComplete.body.ok, true, JSON.stringify(tradeComplete.body));
assert.equal(tradeComplete.body.data.answer.scenarios.length, 2);
assert.equal((await post('/api/chan/complete', { ...tradeResult, snapshotId: centerPrepared.body.data.snapshotId })).body.ok, false);
assert.equal((await post('/api/chan/complete', { ...tradeResult, reply })).body.ok, false);
// A short initial swing cannot hide a later valid first stroke from Harness.
// Geometry and its actual evidence date come from the live algorithm, not a
// manually inserted layer. The last observation is excluded as in replay.
const recoveryRows = [5,3,5,9,7,6,5,4,6,7,8].map((price, index) => ({
  date: new Date(Date.UTC(2025,0,index+1)).toISOString().slice(0,10),
  open: price, close: price, low: price-.4, high: price+.4,
}));
const recoveryFrame = buildChanFrame(recoveryRows, 10, {
  code: 'DEMO', name: '合成首笔恢复样本', period: '日K', adjustment: '不复权',
});
const recovered = recoveryFrame.result.strokes[0];
assert.deepEqual([recovered.fromIndex, recovered.toIndex, recovered.confirmIndex], [3,7,8]);
const recoverySnapshot = buildChanExplainSnapshot(recoveryFrame, 'recent', { intent: 'trade_scenarios' });
const recoveryRequest = { ...request, snapshot: recoverySnapshot, requestId: randomUUID() };
const recoveryPrepared = await post('/api/chan/prepare', recoveryRequest);
assert.equal(recoveryPrepared.body.ok, true, JSON.stringify(recoveryPrepared.body));
const recoveryPrompt = evidenceOf(recoveryPrepared);
assert.equal(recoveryPrompt.context.version, 'chan-experimental-v5');
assert.equal(recoveryPrompt.layers.strokes.length, 1);
assert.deepEqual(recoveryPrompt.layers.strokes[0].geometryDates,
  { from: recoveryRows[3].date, to: recoveryRows[7].date });
const recoveryComplete = await post('/api/chan/complete', { ...tradeResult, snapshot: recoverySnapshot,
  requestId: recoveryRequest.requestId, snapshotId: recoveryPrepared.body.data.snapshotId });
assert.equal(recoveryComplete.body.ok, true, JSON.stringify(recoveryComplete.body));
// A recovered chain remains independent in both deployed skill packet paths.
const chainRows = [5,3,5,7,9,10,6,2,7,12,10,8,6,4,6,7].map((price, index) => ({
  date: new Date(Date.UTC(2025,0,index+1)).toISOString().slice(0,10),
  open: price, close: price, low: price-.4, high: price+.4,
}));
const chainFrame = buildChanFrame(chainRows, chainRows.length, {
  code: 'DEMO', name: '合成独立片段样本', period: '日K', adjustment: '不复权',
});
assert.equal(chainFrame.result.gaps.length, 1);
for (const intent of [undefined, 'trade_scenarios']) {
  const chainSnapshot = buildChanExplainSnapshot(chainFrame, 'recent', { intent });
  const chainRequest = { ...request, snapshot: chainSnapshot, requestId: randomUUID() };
  const chainPrepared = await post('/api/chan/prepare', chainRequest);
  assert.equal(chainPrepared.body.ok, true, JSON.stringify(chainPrepared.body));
  const evidence = evidenceOf(chainPrepared);
  assert.equal(evidence.continuity.scope, 'within_same_chain_only');
  assert.equal(evidence.continuity.gapCount, 1);
  assert.equal(evidence.continuity.chainCount, 2);
  assert.ok(evidence.layers.strokes.every(stroke => stroke.chainId === evidence.continuity.latestChainId));
  const forgedChain = structuredClone(chainSnapshot);
  forgedChain.gaps[0].evidenceAt = '2099-01-01';
  assert.equal((await post('/api/chan/prepare', { ...chainRequest, snapshot: forgedChain })).body.ok, false);
}
// Real local adapter -> frame -> selected marker -> prepare/complete, still
// entirely synthetic OHLC and human-written reply. Never invoke a model.
const authorRows = Array.from({ length: 2001 }, (_, i) => {
  const price = 60 + 8 * Math.sin(i * .11) + 2 * Math.sin(i * .8);
  return { date: new Date(Date.UTC(2020, 0, i + 1)).toISOString().slice(0, 10),
    open: price, close: price, low: price - 1, high: price + 1 };
});
const authorFrame = await buildExternalFrame(authorRows, authorRows.length, {
  code: 'DEMO', name: '作者候选全链合成样本', period: '日K', adjustment: '不复权',
}, 'upstream-default', async (bars, profile) => {
  const response = await post('/api/chan/frame', { bars, profile });
  assert.equal(response.body.ok, true, JSON.stringify(response.body));
  return response.body.data;
});
assert.equal(authorFrame.result.authorMarkers[0].kind, 'second_buy');
assert.equal(authorFrame.result.authorMarkers[0].index, 1757);
authorFrame.context.selectedMarkerId = authorFrame.result.authorMarkers[0].id;
for (const intent of [undefined, 'trade_scenarios']) {
  const authorSnapshot = buildChanExplainSnapshot(authorFrame, 'author-points', { intent });
  const authorRequest = { ...request, snapshot: authorSnapshot, requestId: randomUUID() };
  const authorPrepared = await post('/api/chan/prepare', authorRequest);
  assert.equal(authorPrepared.body.ok, true, JSON.stringify(authorPrepared.body));
  const authorEvidence = evidenceOf(authorPrepared);
  assert.equal(authorEvidence.markerStudy.markers[0].kind, 'second_buy');
  assert.equal(authorEvidence.markerStudy.markers[0].confirmationAt, null);
  assert.equal(authorEvidence.context.intent, intent);
  const authorComplete = await post('/api/chan/complete', { ...result, snapshot: authorSnapshot,
    requestId: authorRequest.requestId, snapshotId: authorPrepared.body.data.snapshotId,
    reply: intent ? tradeReply : reply });
  assert.equal(authorComplete.body.ok, true, JSON.stringify(authorComplete.body));
  assert.equal(authorComplete.body.data.context.selectedMarkerId, authorFrame.context.selectedMarkerId);
  const forged = structuredClone(authorSnapshot);
  forged.markerStudy.markers[0].confirmationAt = forged.markerStudy.markers[0].date;
  assert.equal((await post('/api/chan/prepare', { ...authorRequest, snapshot: forged })).body.ok, false);
}
console.log(JSON.stringify({ ok: true, computedBars: snapshot.bars.length, layers: Object.fromEntries(
  Object.entries(snapshot.layers).map(([key, values]) => [key, values.length])),
  prepared: true, validatedBackfill: true, wrongSnapshotRejected: true, foreignOriginRejected: true,
  legacyRouteGone: true, selectedCenterBackfill:true, falseCoreRejected:true, conditionalTradeBackfill: true,
  wrongIntentSnapshotRejected: true, tradeRequiresScenarios: true, tradeGeometryDates: true,
  recoveredSeedBackfill: true, recoveredChainPacket: true, forgedGapRejected: true,
  authorMarkerPipelineBackfill: true, authorMarkerFakeClockRejected: true,
  nativeSkillPacket: true, skillVersion: skillManifest.version, compactOhlcRoundTrip: true,
  modelInvocations: 0, realSessionsCreated: 0 }));
