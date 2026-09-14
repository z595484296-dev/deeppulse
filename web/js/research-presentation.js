/* Read-only presentation of one explicitly identified research workflow.
 * Returned strings are plain text; HTML consumers must escape them.
 * A source read, AI draft, verified draft and saved review are different events.
 */
const rows = value => Array.isArray(value)
  ? value.filter(row => row && typeof row === 'object' && !Array.isArray(row)) : [];
const text = value => typeof value === 'string' ? value.trim() : '';
const timestamp = value => {
  const candidate = text(value);
  return candidate && Number.isFinite(Date.parse(candidate)) ? candidate : null;
};
const time = value => Date.parse(value || '') || 0;
const newest = entries => [...entries].sort((a, b) => time(b.at) - time(a.at))[0];
const unique = entries => {
  const seen = new Set();
  return entries.filter(row => {
    if (!row.id) return true;
    if (seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
};
const runsFor = item => unique([
  ...rows(item.runs), ...rows(item.latestRun ? [item.latestRun] : []),
]);
const latestRunFor = item => newest(runsFor(item).map(run => ({ ...run, at: timestamp(run.ranAt) }))) || null;
const draftsFor = item => rows(item.aiDrafts).filter(job =>
  ['completed_draft', 'dismissed'].includes(job.status)
  && (!job.workflowId || job.workflowId === item.id));

/** Only events stored on this workflow are shown, newest first, undated last.
 * humanVerifiedAt is verification, and stagedAt is an UNSAVED review draft.
 * No saved manual-review relationship exists in the current workflow schema.
 */
export function researchTimeline(value) {
  const item = value && typeof value === 'object' ? value : {};
  const events = [];
  for (const run of runsFor(item)) {
    const selected = Number(run.summary?.selected);
    const ok = Number(run.summary?.ok);
    const countsKnown = Number.isInteger(selected) && selected > 0
      && Number.isInteger(ok) && ok >= 0 && ok <= selected;
    events.push({ kind: 'sources', label: '读取研究资料', at: timestamp(run.ranAt),
      summary: countsKnown ? `${ok}/${selected} 项来源可用；可展开查看本次资料。` : '已记录一次来源读取，可展开查看结果。' });
  }
  for (const job of unique(draftsFor(item))) {
    // A rejected draft is still a real historical generation, not a new result.
    events.push({ kind: 'ai_draft', label: job.trigger === 'manual_test' ? '生成连接测试草稿' : '生成 AI 研判草稿',
      at: timestamp(job.finishedAt), summary: text(job.output?.summary).slice(0, 280) || '已生成草稿，需核对依据与推断。' });
    if (timestamp(job.humanVerifiedAt)) events.push({ kind: 'verification', label: '人工核验 AI 草稿',
      at: timestamp(job.humanVerifiedAt), summary: '已确认核验这份草稿；核验不等于复盘已保存。' });
    if (timestamp(job.stagedAt)) events.push({ kind: 'review_draft', label: '填入复盘草稿',
      at: timestamp(job.stagedAt), summary: '已填入待编辑内容，尚不能确认复盘已保存。' });
    if (job.status === 'dismissed' && timestamp(job.dismissedAt)) events.push({ kind: 'dismissed', label: '不采用这份 AI 草稿',
      at: timestamp(job.dismissedAt), summary: '保留原草稿记录，可在详情中撤销不采用。' });
  }
  return events.sort((a, b) => time(b.at) - time(a.at));
}

/** filter is one of active / review / completed / templates.
 * status is a presentation state, not a replacement for workflow.status.
 * Effective lifecycle wins over historical results and failures.
 */
export function researchTaskPresentation(value) {
  const item = value && typeof value === 'object' ? value : {};
  const lifecycle = item.effectiveStatus || item.status || 'invalid';
  const latest = latestRunFor(item);
  const lastAt = newest([
    ...researchTimeline(item).map(event => ({ at: event.at })),
    { at: timestamp(item.updatedAt) }, { at: timestamp(item.createdAt) },
  ])?.at || null;
  const result = (status, label, filter, nextStep) => ({ status, label, filter, nextStep, lastAt });
  if (lifecycle === 'template') return result('template', '可复用模板', 'templates', '用模板创建一项新的研究。');
  if (lifecycle === 'completed') return result('completed', '研究已结束', 'completed', '查看已有资料和研判记录；结束任务不代表结论已验证。');
  if (lifecycle === 'paused') return result('paused', '已暂停', 'active', '查看已有记录，准备好后继续研究。');
  if (lifecycle === 'invalid' || !['active', 'review_due'].includes(lifecycle)) {
    return result('invalid', '需要检查', 'active', '检查研究配置与记录，确认后继续。');
  }
  const jobs = unique([...rows(item.aiAnswerJobs), ...rows(item.aiDutyJobs)])
    .filter(job => !job.workflowId || job.workflowId === item.id);
  const latestJob = newest(jobs.map(job => ({ ...job,
    at: timestamp(job.finishedAt) || timestamp(job.startedAt) || timestamp(job.createdAt) })));
  if (latestJob && ['queued', 'running'].includes(latestJob.status)) {
    return result('generating', latestJob.status === 'queued' ? '研判排队中' : '正在生成研判', 'active', '生成后在这项研究中查看 AI 草稿。');
  }
  if (lifecycle === 'review_due') return result('review_due', '到了复盘时间', 'review', '对照原研究问题和已有记录，整理你的复盘。');
  const currentDraft = newest(draftsFor(item)
    .filter(job => job.status === 'completed_draft' && job.trigger !== 'manual_test'
      && latest?.id && job.runId === latest.id)
    .map(job => ({ ...job, at: timestamp(job.finishedAt) })));
  if (currentDraft) {
    return currentDraft.humanVerifiedAt
      ? result('verified_draft', '研判已核验', 'review', '查看已核验的研判，整理并保存你的复盘。')
      : result('draft_ready', 'AI 研判待核验', 'review', '查看研判回答，并核对它引用的资料。');
  }
  if (!latest) return result('awaiting_sources', '等待收集资料', 'active', '读取所选来源，为这个问题收集资料。');
  const readiness = latest.resultCard?.readiness?.status;
  const available = Number(latest.summary?.ok);
  if (readiness === 'insufficient' || available === 0) {
    return result('needs_sources', '研究资料待补充', 'active', '查看缺失来源，补齐关键资料后再生成研判。');
  }
  const selected = Number(latest.summary?.selected);
  if (readiness === 'needs_review' || (selected > 0 && available < selected)) {
    return result('partial_facts', '资料有缺口，待研判', 'review', '查看缺口，补充资料或让鲸小财说明当前能回答到什么程度。');
  }
  if (readiness !== 'review_ready' && !(selected > 0 && available === selected)) {
    return result('sources_recorded', '已有资料记录', 'review', '查看最近一次读取结果，核对资料是否足够再生成研判。');
  }
  return result('facts_ready', '资料已就绪，待研判', 'review', '让鲸小财基于这些资料回答研究问题，或自行整理判断。');
}
