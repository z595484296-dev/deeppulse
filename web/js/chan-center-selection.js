import { esc } from './util.js?v=2.5.14';

// The picker value is either explicit follow-latest or an exact frame-local id.
// A disappeared explicit selection stays missing instead of jumping to a new area.
export function resolveCenterSelection(centers, choice = 'latest') {
  const list = Array.isArray(centers) ? centers : [];
  const center = choice === 'latest' ? list.at(-1) : list.find(item => item.id === choice);
  return { id: center?.id || null, center: center || null, missing: choice !== 'latest' && !center };
}

export function centerPickerHtml(centers, rows, choice = 'latest') {
  const { missing } = resolveCenterSelection(centers, choice);
  const option = (value, label) => `<option value="${esc(value)}"${choice === value ? ' selected' : ''}>${esc(label)}</option>`;
  return option('latest', '跟随最近区域')
    + (missing ? option(choice, '原区域已撤回 · 请重新选择') : '')
    + [...centers].reverse().map(center => option(center.id,
      `${rows[center.fromIndex]?.date || '—'} 起 · ${center.low}–${center.high}`)).join('');
}

export function centerZoomRange(center, rows) {
  if (!center || !Array.isArray(rows) || !Number.isInteger(center.fromIndex) || !Number.isInteger(center.toIndex)
    || center.fromIndex < 0 || center.toIndex >= rows.length || center.fromIndex > center.toIndex) return null;
  const margin = Math.max(3, Math.ceil((center.toIndex - center.fromIndex + 1) * 0.12));
  return { startValue: rows[Math.max(0, center.fromIndex - margin)].date,
    endValue: rows[Math.min(rows.length - 1, center.toIndex + margin)].date };
}
