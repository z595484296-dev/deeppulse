import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../web/js/research-presentation.js', import.meta.url), 'utf8');
const { researchTaskPresentation: present, researchTimeline: timeline } = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const at = '2026-09-14T10:00:00+08:00';
const run = { id: 'run:1', ranAt: at, summary: { selected: 5, ok: 5 }, resultCard: { readiness: { status: 'review_ready' } } };
const base = { id: 'workflow:1', status: 'active', runs: [run], latestRun: run };
const draft = { id: 'job:1', workflowId: base.id, status: 'completed_draft', runId: run.id,
  trigger: 'manual_answer', finishedAt: '2026-09-14T10:02:00+08:00', output: { summary: '条件尚未充分确认。' } };

test('source reads form material for a judgment, not a completed conclusion', () => {
  assert.equal(present(base).status, 'facts_ready');
  assert.equal(present(base).filter, 'review');
  assert.equal(present({ ...base, runs: [], latestRun: null }).status, 'awaiting_sources');
  assert.equal(present({ ...base, runs: [{ ...run, summary: { selected: 5, ok: 0 } }], latestRun: null }).status, 'needs_sources');
});

test('explicit lifecycle wins over old drafts and generation jobs', () => {
  const historical = { ...base, aiDrafts: [draft], aiAnswerJobs: [{ id: 'queued', status: 'queued', createdAt: at }] };
  assert.equal(present({ ...historical, status: 'completed' }).filter, 'completed');
  assert.equal(present({ ...historical, status: 'completed' }).label, '研究已结束');
  assert.equal(present({ ...historical, status: 'paused' }).status, 'paused');
  assert.equal(present({ ...historical, effectiveStatus: 'template' }).filter, 'templates');
});

test('only a real draft for the latest exact run becomes the current judgment', () => {
  assert.equal(present({ ...base, aiDrafts: [draft] }).status, 'draft_ready');
  for (const override of [{ runId: 'older-run' }, { workflowId: 'other-workflow' }, { status: 'dismissed' }, { trigger: 'manual_test' }]) {
    assert.equal(present({ ...base, aiDrafts: [{ ...draft, ...override }] }).status, 'facts_ready');
  }
  assert.equal(present({ ...base, aiDrafts: [{ ...draft, humanVerifiedAt: at }] }).status, 'verified_draft');
});

test('deadline and in-flight generation remain distinct', () => {
  assert.equal(present({ ...base, effectiveStatus: 'review_due' }).status, 'review_due');
  assert.equal(present({ ...base, aiAnswerJobs: [{ id: 'new', status: 'running', startedAt: at }] }).status, 'generating');
});

test('partial and unknown coverage never promise all research material is ready', () => {
  const partial = { ...run, summary: { selected: 5, ok: 4 }, resultCard: { readiness: { status: 'needs_review' } } };
  assert.equal(present({ ...base, runs: [partial], latestRun: null }).status, 'partial_facts');
  assert.equal(present({ ...base, runs: [{ id: 'run:2', ranAt: at }], latestRun: null }).status, 'sources_recorded');
});

test('timeline deduplicates latestRun and distinguishes verification from an unsaved review', () => {
  const value = { ...base, aiDrafts: [{ ...draft, humanVerifiedAt: '2026-09-14T10:03:00+08:00', stagedAt: '2026-09-14T10:04:00+08:00' }] };
  const result = timeline(value);
  assert.deepEqual(result.map(event => event.kind), ['review_draft', 'verification', 'ai_draft', 'sources']);
  assert.match(result[0].summary, /尚不能确认复盘已保存/);
  assert.equal(result[2].summary, draft.output.summary);
  assert.equal(present(value).lastAt, '2026-09-14T10:04:00+08:00');
});

test('does not infer events from counters, deadlines or same-stock hypotheses', () => {
  const item = { id: 'workflow:1', status: 'completed', target: { code: '601138' }, lastRunAt: at,
    dueAt: at, hypotheses: [{ target: { code: '601138' }, reviewedAt: at }], aiDrafts: [{ status: 'running', createdAt: at }] };
  assert.deepEqual(timeline(item), []);
  assert.equal(present(item).lastAt, null);
});

test('read-only helpers tolerate malformed data and leave their input intact', () => {
  for (const value of [null, undefined, {}, { runs: [null, 'bad'], aiDrafts: {} }]) {
    assert.deepEqual(timeline(value), []);
    assert.equal(present(value).filter, 'active');
  }
  const value = { ...base, aiDrafts: [draft] };
  const before = JSON.stringify(value);
  timeline(value); present(value);
  assert.equal(JSON.stringify(value), before);
});
