import { analyzeCenterStudy } from '../../web/js/chan-centers.js';

// Synthetic geometry, never a claim about a real security or engine accuracy.
export function centerFrame(points = [10, 20, 15, 25, 18, 30, 22, 35], engine = 'local') {
  const values = [];
  for (let i = 0; i < points.length - 1; i++) for (let j = 0; j < 3; j++) values.push(points[i] + (points[i + 1] - points[i]) * j / 3);
  values.push(points.at(-1), points.at(-1), points.at(-1));
  const rows = values.map((price, index) => ({ date: new Date(Date.UTC(2025, 0, index + 1)).toISOString().slice(0, 10), open: price, high: price, low: price, close: price }));
  const segments = points.slice(0, -1).map((price, index) => {
    const fromIndex = index * 3, toIndex = (index + 1) * 3;
    return { fromIndex, toIndex, from: { index: fromIndex, date: rows[fromIndex].date, price },
      to: { index: toIndex, date: rows[toIndex].date, price: points[index + 1] },
      direction: points[index + 1] > price ? 'up' : 'down', state: engine === 'local' ? 'rule_met' : 'snapshot',
      ...(engine === 'local' ? { confirmIndex: toIndex, confirmAt: rows[toIndex].date } : {}) };
  });
  const computed = analyzeCenterStudy(segments, rows.slice(0, -1), { engine });
  return { rows, result: { status: 'ready', engine, profile: engine === 'local' ? 'local' : 'upstream-default', version: 'synthetic-test',
    excludedLastDate: rows.at(-1).date, fractals: [], strokes: [], segments, zones: [], bigSegments: [], superiorSegments: [], ...computed },
  context: { code: 'DEMO001', name: '合成测试', period: '日K', adjustment: '前复权', replay: true,
    firstDate: rows[0].date, evaluatedDate: rows.at(-2).date, lastDate: rows.at(-1).date,
    selectedCenterId: computed.centers.at(-1)?.id ?? null } };
}
