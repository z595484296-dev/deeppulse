import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../web/js/pages/strategy.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../web/css/app.css', import.meta.url), 'utf8');

test('review handoff reveals the review view before scrolling to its editor', () => {
  for (const anchor of ["if (action === 'review-draft')", "if (action === 'ai_draft_review')"]) {
    const start = source.indexOf(anchor);
    assert.ok(start >= 0, anchor);
    const handler = source.slice(start, source.indexOf('\n      return;', start));
    assert.ok(handler.includes("setResearchView('review')"));
    assert.ok(handler.indexOf("setResearchView('review')") < handler.indexOf("querySelector('#st-cal-panel')"));
  }
});

test('deep links select workflow articles and reveal folded evidence ancestors', () => {
  const focus = source.slice(source.indexOf('function focusResearchWorkflow('), source.indexOf('function focusResearchHypothesis('));
  assert.ok(focus.includes("querySelectorAll('.workflow-item[data-workflow-id]')"));
  const evidence = source.slice(source.indexOf("if (action === 'ai_draft_evidence')"), source.indexOf("if (action === 'ai_draft_verify')"));
  assert.ok(evidence.includes("timeline.closest('.research-methods')"));
  assert.ok(evidence.includes('methods.open = true'));
});

test('empty origin and hidden research steps do not reserve visible space', () => {
  assert.match(css, /\.workflow-origin-banner\[hidden\]\s*\{\s*display:\s*none;/);
  assert.ok(css.includes('[data-wizard-panel][hidden]'));
});
