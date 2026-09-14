// Frame-local time labels. Reaching the loaded tail is not proof of freshness.
// No wall clock, current quote or later source rows enter this calculation.
const isoDay = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : null;
};

export function chanTiming(context = {}) {
  const end = context.excludedLastDate ?? context.lastDate;
  const evaluated = isoDay(context.evaluatedDate), excluded = isoDay(end);
  const valid = evaluated !== null && excluded !== null && evaluated < excluded;
  const gapDays = valid && context.period === '日K' ? (excluded - evaluated) / 86400000 : 0;
  return {
    label: `${context.replay ? '历史回放' : '样本观察'} · 结构截至 ${evaluated !== null ? context.evaluatedDate : '—'}`,
    detail: excluded !== null ? `图中末根 ${end} 未参与计算；顶部报价不参与结构判断。` : '尚无可用末根日期。',
    gapWarning: gapDays > 10 ? `末两根相隔 ${gapDays} 个自然日，连续性待核；不能把这份历史结构当作最新判断，也不能据此认定缺失交易日或停牌。` : '',
  };
}
