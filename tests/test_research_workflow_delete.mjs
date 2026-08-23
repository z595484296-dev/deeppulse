import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const strategy = await readFile(new URL('../web/js/pages/strategy.js', import.meta.url), 'utf8');
const server = await readFile(new URL('../server.py', import.meta.url), 'utf8');

test('every research workflow card exposes a deliberate delete action', () => {
  assert.match(strategy, /data-wf-action="delete"/);
  assert.match(strategy, /id="st-workflow-delete-dialog"/);
  assert.match(strategy, /我已了解以上内容将被永久删除，且无法撤销/);
  assert.match(strategy, /mutateResearchWorkflow\('delete_preview'/);
  assert.match(strategy, /mutateResearchWorkflow\('delete_confirm'/);
});

test('delete confirmation is revision checked and cleans linked workflow records', () => {
  assert.match(server, /'confirmationId': 'confirm:delete-workflow'/);
  assert.match(server, /expectedRevision/);
  for (const field of [
    'ai_research_delegations',
    'ai_research_jobs',
    'research_workflow_receipts',
    'attention_inbox',
    'attention_disposition_receipts',
  ]) {
    assert.match(server, new RegExp(field));
  }
  assert.match(server, /dismissReason='workflow_deleted'/);
});
