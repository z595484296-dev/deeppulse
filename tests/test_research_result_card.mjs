import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const strategy = await readFile(new URL('../web/js/pages/strategy.js', import.meta.url), 'utf8');
const workflow = await readFile(new URL('../research_workflow.py', import.meta.url), 'utf8');

test('research result leads with an answer and readable evidence instead of counters', () => {
  assert.match(strategy, /研究结果<\/b>/);
  assert.match(strategy, /本次确认到的事实与线索/);
  assert.match(strategy, /为什么现在还不能直接下结论/);
  assert.match(strategy, /下一步最值得补什么/);
  assert.match(strategy, /data-wf-action="evidence"/);
  assert.match(strategy, /生成 AI 研判/);
  assert.match(strategy, /mutateResearchWorkflow\('ai_answer'/);
  assert.match(strategy, /本次研究综合研判/);
  assert.match(strategy, /直接回答（置信度/);
  assert.match(strategy, /数据采集与来源健康度/);
  assert.match(strategy, /量价与技术指标/);
  assert.match(strategy, /本地确定性计算/);
  assert.match(strategy, /滚动高低参考位与计算口径/);
  assert.match(strategy, /data-wf-action="harness-research"/);
  assert.match(strategy, /在 Harness 打开研究/);
  assert.match(strategy, /半年报关键财务指标/);
  assert.match(strategy, /回购进展/);
  assert.match(strategy, /半年度业绩说明会/);
  assert.match(strategy, /同行估值与股价表现/);
  assert.match(strategy, /无需重复采集的本地成果/);
  assert.match(strategy, /intent: 'continue-research-with-tools'/);
});

test('result contract distinguishes facts context limitations and readiness', () => {
  assert.match(workflow, /research-result-card-v3/);
  assert.match(workflow, /'technicalAnalysis': technical_analysis/);
  assert.match(workflow, /'readiness': readiness/);
  assert.match(workflow, /'keyFacts': highlights/);
  assert.match(workflow, /'limitations':/);
  assert.match(workflow, /'nextChecks':/);
  assert.match(workflow, /本次证据不足以判断买卖点/);
  assert.match(workflow, /不会自动把线索升级为因果、买卖点或投资建议/);
});
