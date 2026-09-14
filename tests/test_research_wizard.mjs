import test from 'node:test';
import assert from 'node:assert/strict';
import { validateResearchStep } from '../web/js/research-wizard.js';
const draft = { title: '量价验证', question: '量价结构是否改善', target: { type: 'stock', code: '601138' }, sources: ['market_quote'], reviewDays: 5 };
test('each step validates only its own fields without changing the draft', () => {
  const before = JSON.stringify(draft);
  for (const step of [1, 2, 3]) assert.equal(validateResearchStep(draft, step), null);
  assert.equal(JSON.stringify(draft), before);
  assert.equal(validateResearchStep({ ...draft, sources: [] }, 1), null);
  assert.equal(validateResearchStep({ ...draft, sources: [] }, 2).field, 'st-wf-sources');
});
test('missing objects and invalid review windows cannot progress', () => {
  assert.equal(validateResearchStep({ ...draft, target: { type: 'stock', code: 'x' } }, 1).field, 'st-wf-code');
  assert.equal(validateResearchStep({ ...draft, target: { type: 'theme', name: '' } }, 1).field, 'st-wf-name');
  assert.equal(validateResearchStep({ ...draft, target: { type: 'theme', name: '算力' } }, 1), null);
  assert.equal(validateResearchStep({ ...draft, question: ' ' }, 1).field, 'st-wf-question');
  assert.equal(validateResearchStep({ ...draft, reviewDays: 0 }, 3).field, 'st-wf-days');
});
