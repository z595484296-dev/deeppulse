// Client-side guidance only. The existing server preview remains authoritative.
export function validateResearchStep(draft, step) {
  if (step === 1) {
    if (!(draft.title || '').trim()) return { field: 'st-wf-title', message: '给这项研究起一个名称' };
    if ((draft.question || '').trim().length < 4) return { field: 'st-wf-question', message: '请写下具体想验证的问题（至少 4 个字）' };
    if (draft.target?.type === 'stock' && !/^\d{6}$/.test(draft.target?.code || '')) return { field: 'st-wf-code', message: '请输入 6 位股票代码' };
    if (draft.target?.type !== 'stock' && !(draft.target?.name || '').trim()) return { field: 'st-wf-name', message: '请填写研究对象名称' };
  }
  if (step === 2 && !draft.sources?.length) return { field: 'st-wf-sources', message: '至少选择一种证据来源；此时不会读取来源' };
  if (step === 3 && ![1, 3, 5, 10, 20].includes(Number(draft.reviewDays))) return { field: 'st-wf-days', message: '请选择有效的复盘窗口' };
  return null;
}

export function setResearchWizardStep(container, step, focus = false) {
  const next = Math.max(1, Math.min(3, Number(step) || 1));
  const form = container.querySelector('#st-workflow-form');
  form.dataset.step = String(next);
  container.querySelectorAll('[data-wizard-panel]').forEach(panel => { panel.hidden = Number(panel.dataset.wizardPanel) !== next; });
  container.querySelectorAll('[data-wizard-step]').forEach(label => label.setAttribute('aria-current', Number(label.dataset.wizardStep) === next ? 'step' : 'false'));
  container.querySelector('#st-wizard-prev').hidden = next === 1;
  container.querySelector('#st-wizard-next').hidden = next === 3;
  container.querySelector('#st-wf-preview').hidden = next !== 3;
  container.querySelector('#st-wf-preview-panel').hidden = next !== 3;
  container.querySelector('#st-wizard-error').textContent = '';
  if (focus) container.querySelector(`[data-wizard-panel="${next}"] h3`)?.focus();
}
