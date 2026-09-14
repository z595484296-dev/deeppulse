import test from 'node:test';
import assert from 'node:assert/strict';

test('replay reuses one chart registration and disposal releases it once', async () => {
  const listeners = {};
  const instances = new Map();
  let created = 0, resized = 0, disposed = 0;
  globalThis.window = { addEventListener: (event, fn) => { listeners[event] = fn; } };
  globalThis.echarts = { getInstanceByDom: el => instances.get(el), init: el => {
    created++;
    const chart = { getDom: () => el, resize: () => resized++, dispose: () => { disposed++; instances.delete(el); } };
    instances.set(el, chart);
    return chart;
  } };
  try {
    const { initChart, disposeChart } = await import('../web/js/charts.js');
    const el = {};
    const first = initChart(el);
    for (let i = 0; i < 100; i++) assert.equal(initChart(el), first);
    listeners.resize();
    assert.equal(created, 1);
    assert.equal(resized, 1);
    disposeChart(el);
    disposeChart(el);
    listeners.resize();
    assert.equal(resized, 1);
    assert.equal(disposed, 1);
  } finally { delete globalThis.window; delete globalThis.echarts; }
});
