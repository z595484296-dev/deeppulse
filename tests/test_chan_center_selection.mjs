import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveCenterSelection, centerPickerHtml, centerZoomRange } from '../web/js/chan-center-selection.js';
import { readChanCenter } from '../web/js/chan-center-view.js';
import { chanOverlaySeries } from '../web/js/chan-panel.js';
import { analyzeCenterStudy } from '../web/js/chan-centers.js';

function fixture() {
  const points = [10, 20, 15, 25, 18, 30, 22, 35];
  const rows = points.map((close, i) => ({ date: `2026-09-${String(i + 1).padStart(2, '0')}`, open: close, high: close, low: close, close }));
  const segments = points.slice(0, -1).map((price, i) => ({ fromIndex: i, toIndex: i + 1,
    from: { index: i, date: rows[i].date, price }, to: { index: i + 1, date: rows[i + 1].date, price: points[i + 1] },
    direction: price < points[i + 1] ? 'up' : 'down', state: 'snapshot' }));
  return { rows, result: { status: 'ready', engine: 'upstream', segments, fractals: [], strokes: [], zones: [],
    ...analyzeCenterStudy(segments, rows, { engine: 'upstream' }) } };
}

test('follow-latest resolves the latest frame-local area while explicit history stays selected', () => {
  const { result } = fixture(), before = structuredClone(result.centers);
  assert.equal(result.centers.length, 2);
  const latest = resolveCenterSelection(result.centers);
  assert.equal(latest.id, result.centers[1].id);
  assert.equal(latest.missing, false);
  const history = resolveCenterSelection(result.centers, result.centers[0].id);
  assert.equal(history.center, result.centers[0]);
  assert.equal(history.missing, false);
  assert.deepEqual(result.centers, before);
});

test('withdrawn explicit selection remains missing even when a newer area exists; empty latest is not missing', () => {
  const { result } = fixture(), old = result.centers[0].id;
  assert.deepEqual(resolveCenterSelection(result.centers.slice(1), old), { id: null, center: null, missing: true });
  assert.deepEqual(resolveCenterSelection([], old), { id: null, center: null, missing: true });
  assert.deepEqual(resolveCenterSelection([], 'latest'), { id: null, center: null, missing: false });
  assert.deepEqual(resolveCenterSelection(null), { id: null, center: null, missing: false });
});

test('picker distinguishes follow-latest from explicit selection and preserves a missing option without mutation', () => {
  const { rows, result } = fixture(), saved = structuredClone(result.centers);
  const old = result.centers[0].id;
  assert.match(centerPickerHtml(result.centers, rows), /value="latest" selected/);
  const html = centerPickerHtml(result.centers, rows, old);
  assert.ok(html.includes(`value="${old}" selected`));
  assert.ok(html.indexOf(result.centers[1].id) < html.indexOf(old));
  assert.match(centerPickerHtml(result.centers.slice(1), rows, old), /原区域已撤回 · 请重新选择/);
  const unsafe = centerPickerHtml([], rows, '"><img src=x onerror=bad>');
  assert.ok(!unsafe.includes('<img') && unsafe.includes('&lt;img'));
  assert.deepEqual(result.centers, saved);
});

test('resolved area drives the same overlay highlight and lifecycle reading; null never highlights latest', () => {
  const { rows, result } = fixture();
  for (const center of result.centers) {
    const selection = resolveCenterSelection(result.centers, center.id);
    const reading = readChanCenter(result, selection.id);
    const areas = chanOverlaySeries(result, rows, true, 'centers', { selectedCenterId: selection.id })
      .find(series => series.id === 'chan-centers').markArea.data;
    assert.equal(reading.center.id, selection.id);
    assert.deepEqual(areas.filter(([a]) => a.label.show).map(([a]) => a.name), [selection.id]);
    assert.equal(areas.find(([a]) => a.label.show)[0].yAxis, reading.center.low);
    assert.equal(areas.find(([a]) => a.label.show)[1].yAxis, reading.center.high);
  }
  assert.equal(readChanCenter(result, null).state, 'selection_missing');
  assert.ok(chanOverlaySeries(result, rows, true, 'centers', { selectedCenterId: null })
    .find(series => series.id === 'chan-centers').markArea.data.every(([area]) => !area.label.show));
});

test('locate zoom uses selected geometry with bounded padding and rejects absent or invalid indices', () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ date: `row-${i}` }));
  assert.deepEqual(centerZoomRange({ fromIndex: 10, toIndex: 20 }, rows), { startValue: 'row-7', endValue: 'row-23' });
  assert.deepEqual(centerZoomRange({ fromIndex: 0, toIndex: 39 }, rows), { startValue: 'row-0', endValue: 'row-39' });
  for (const center of [null, {}, { fromIndex: -1, toIndex: 4 }, { fromIndex: 4, toIndex: 3 },
    { fromIndex: 1, toIndex: 40 }, { fromIndex: 1.5, toIndex: 4 }]) assert.equal(centerZoomRange(center, rows), null);
});
