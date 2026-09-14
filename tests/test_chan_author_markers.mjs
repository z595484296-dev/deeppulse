import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeExternalResult, buildExternalFrame } from '../web/js/chan-external.js';
import { selectChanLayers, compareChanFrames } from '../web/js/chan-view.js';
import { chanOverlaySeries, chanChangesHtml } from '../web/js/chan-panel.js';
import { buildChanInsight } from '../web/js/chan-insight.js';
import { resolveMarkerSelection, readChanMarker, markerPickerHtml, markerZoomRange, chanMarkerDetailsHtml, formatAuthorPrice } from '../web/js/chan-marker-view.js';
import { buildChanExplainSnapshot } from '../web/js/chan-explain-context.js';

const rows = Array.from({ length: 12 }, (_, i) => ({ date: `2026-09-${String(i + 1).padStart(2, '0')}`, open: 15, high: 20, low: 10, close: 16 }));
const marker = (kind = 'second_buy', index = 2, n = 10) => ({ id: `author-${kind}-${index}-none`, kind, side: kind.endsWith('buy') ? 'buy' : 'sell', index,
  price: kind.endsWith('buy') ? 10 : 20, priceBasis: kind.startsWith('second') ? 'stroke_endpoint' : kind.endsWith('buy') ? 'bar_low' : 'bar_high',
  parentCenterIndex: null, parentSupIndex: null, filterApplied: false, date: rows[index].date, observedAt: rows[n - 1].date, confirmationAt: null, mayRevise: true, center: null });
const raw = (n = 10) => ({ engine: 'chanlunym666/chanlun-engine', commit: '27cf32b17be5311f2d64787e6b7694aa8b1dac95', profile: 'upstream-default', barsUsed: n,
  evaluatedIndex: n - 1, confirmationTiming: 'not_provided', mayRevise: true, warnings: [], fractals: [],
  strokes: [{ startIndex: 0, endIndex: 2, startPrice: 20, endPrice: 10, isUp: false }, { startIndex: 2, endIndex: 5, startPrice: 10, endPrice: 20, isUp: true }],
  segments: [], bigSegments: [], superiorSegments: [],
  upstreamCenters: [], markerSchemaVersion: 1, authorMarkers: [marker('second_buy', 2, n), marker('second_sell', 5, n)] });
const normalize = value => normalizeExternalResult(value, rows.slice(0, value.barsUsed), 'upstream-default');

test('author price display marks rounding and strips only redundant fractional zeros', () => {
  assert.equal(formatAuthorPrice(49.084018569069634), '约49.084');
  assert.equal(formatAuthorPrice(49.123456), '约49.1235');
  assert.equal(formatAuthorPrice(49.999999), '约50');
  assert.equal(formatAuthorPrice(49.08), '49.08');
  assert.equal(formatAuthorPrice(49.084), '49.084');
  assert.equal(formatAuthorPrice(49.1234), '49.1234');
  assert.equal(formatAuthorPrice(500), '500');
  assert.equal(formatAuthorPrice(NaN), '—');
});

test('compact title and picker retain exact raw price in disclosure, geometry and frozen AI snapshot', () => {
  const exact = 49.084018569069634, native = raw();
  const bars = rows.map(row => ({ ...row, low: 1, high: 60, open: 30, close: 30 }));
  native.authorMarkers[0].price = exact;
  native.strokes[0].endPrice = exact;
  const result = normalizeExternalResult(native, bars.slice(0, 10), 'upstream-default');
  result.excludedLastDate = bars[10].date;
  const context = { code: '601138', name: '工业富联', period: '日K', adjustment: '前复权', replay: false,
    firstDate: bars[0].date, evaluatedDate: bars[9].date, lastDate: bars[10].date, selectedMarkerId: result.authorMarkers[0].id };
  const before = structuredClone(result);
  assert.match(readChanMarker(result, context.selectedMarkerId).title, /约49\.084 ·/);
  assert.match(markerPickerHtml(result.authorMarkers, context.selectedMarkerId), /约49\.084/);
  const html = chanMarkerDetailsHtml(result, context);
  assert.ok(html.slice(html.indexOf('<details')).includes(`原始落点价格：${exact}`));
  const snapshot = buildChanExplainSnapshot({ result, rows: bars.slice(0, 11), context }, 'author-points');
  assert.equal(snapshot.markerStudy.markers[0].price, exact);
  assert.equal(typeof snapshot.markerStudy.markers[0].price, 'number');
  const point = chanOverlaySeries(result, bars, true, 'author-points', context).flatMap(series => series.data).find(item => item.id === context.selectedMarkerId);
  assert.equal(point.value[1], exact);
  assert.equal(native.authorMarkers[0].price, exact);
  assert.deepEqual(result, before);
});

test('author DTO copies only bounded fields and distinguishes missing schema from actual empty output', () => {
  const r = raw(); r.authorMarkers[0].unsafe = '<script>';
  const out = normalize(r);
  assert.equal(out.markerSchemaVersion, 1); assert.equal(out.authorMarkers.length, 2);
  assert.equal(Object.hasOwn(out.authorMarkers[0], 'unsafe'), false);
  assert.notEqual(out.authorMarkers[0], r.authorMarkers[0]);
  delete r.markerSchemaVersion;
  assert.equal(readChanMarker(normalize(r)).state, 'unavailable');
  r.markerSchemaVersion = 1; r.authorMarkers = [];
  assert.equal(readChanMarker(normalize(r)).state, 'empty');
});

test('author DTO rejects wrong schema, identity, side, clocks, pricing, parents and unknown confirmation', () => {
  const edits = [r => r.markerSchemaVersion = 2, r => r.authorMarkers = null, r => r.authorMarkers.push(r.authorMarkers[0]),
    r => r.authorMarkers[0].id = 'bad', r => r.authorMarkers[0].kind = 'first_buy', r => r.authorMarkers[0].side = 'sell',
    r => r.authorMarkers[0].index = 10, r => r.authorMarkers[0].date = rows[3].date, r => r.authorMarkers[0].observedAt = rows[10].date,
    r => r.authorMarkers[0].confirmationAt = rows[5].date, r => r.authorMarkers[0].filterApplied = true,
    r => r.authorMarkers[0].mayRevise = false, r => r.authorMarkers[0].price = 0, r => r.authorMarkers[0].price = 25,
    r => r.authorMarkers[0].priceBasis = 'bar_low', r => r.authorMarkers[1].price = 19, r => r.authorMarkers[0].price = 1e13,
    r => r.authorMarkers[0].parentSupIndex = 0, r => r.authorMarkers[0].center = { fromIndex: 0, toIndex: 10, low: 10, high: 20, construction: 'strict' }];
  for (const edit of edits) { const r = raw(); edit(r); assert.throws(() => normalize(r)); }
});

test('third candidates require exact native region provenance and strictly outside endpoint conditions', () => {
  for (const side of ['buy', 'sell']) for (const construction of ['single_reverse_segment', 'reverse_pair_overlap', 'non_overlap_fallback']) {
    const r = raw(), bars = structuredClone(rows);
    bars[5] = side === 'buy' ? { ...bars[5], open: 23, high: 24, low: 22, close: 23 } : { ...bars[5], open: 8, high: 9, low: 7, close: 8 };
    const c = { fromIndex: 0, toIndex: 3, low: 12, high: 18, construction };
    r.upstreamCenters = [{ parentIndex: 0, startIndex: 0, endIndex: 3, zd: 12, zg: 18, construction }];
    r.superiorSegments = [{ startIndex: 0, endIndex: 4, startPrice: 10, endPrice: 20, isUp: true }];
    r.authorMarkers = [{ ...marker(`third_${side}`, 5), id: `author-third_${side}-5-0`, price: side === 'buy' ? 22 : 9, parentCenterIndex: 0, parentSupIndex: 0, center: c }];
    const go = value => normalizeExternalResult(value, bars.slice(0, 10), 'upstream-default');
    assert.equal(go(r).authorMarkers[0].center.construction, construction);
    for (const edit of [v => v.authorMarkers[0].center.low = 13, v => v.authorMarkers[0].center.high = 12,
      v => v.upstreamCenters[0].parentIndex = 1, v => v.authorMarkers[0].center.toIndex = 5,
      v => v.authorMarkers[0].center = null, v => v.authorMarkers[0].priceBasis = 'stroke_endpoint',
      v => v.authorMarkers[0].parentSupIndex = null, v => v.authorMarkers[0].center.high = 1e13]) {
      const changed = structuredClone(r); edit(changed); assert.throws(() => go(changed));
    }
    const equality = structuredClone(r);
    const nativeKey = side === 'buy' ? 'zg' : 'zd', key = side === 'buy' ? 'high' : 'low';
    equality.authorMarkers[0].center[key] = equality.authorMarkers[0].price;
    equality.upstreamCenters[0][nativeKey] = equality.authorMarkers[0].price;
    assert.throws(() => go(equality));
  }
});

test('selection follows actual latest index and preserves withdrawn exact IDs without fallback', () => {
  const list = normalize(raw()).authorMarkers.reverse();
  assert.equal(resolveMarkerSelection(list).marker.index, 5);
  const choice = list[1].id;
  assert.equal(resolveMarkerSelection(list, choice).marker.index, 2);
  const missing = resolveMarkerSelection(list.slice(0, 1), choice);
  assert.equal(missing.id, choice); assert.equal(missing.missing, true); assert.equal(missing.marker, null);
  assert.equal(readChanMarker({ ...normalize(raw()), authorMarkers: [] }, choice).state, 'missing');
  assert.equal(resolveMarkerSelection([]).id, null);
  assert.match(markerPickerHtml([], '<img>'), /&lt;img&gt;/);
});

test('fixed author series clear in off, local, other layers and invalid states; selection matches scatter', () => {
  const r = normalize(raw()), selectedMarkerId = r.authorMarkers[0].id;
  const points = chanOverlaySeries(r, rows, true, 'author-points', { selectedMarkerId });
  const author = points.filter(s => s.id.startsWith('chan-author-'));
  assert.equal(author.length, 4); assert.equal(author.flatMap(s => s.data).length, 2);
  assert.equal(author.flatMap(s => s.data).find(d => d.id === selectedMarkerId).symbolSize, 16);
  assert.ok(points.filter(s => !s.id.startsWith('chan-author-')).every(s => !s.data.length && !s.markLine?.data.length && !s.markArea?.data.length));
  for (const [result, mode, enabled] of [[r, 'off', true], [r, 'recent', true], [r, 'author-points', false], [{ ...r, status: 'invalid' }, 'author-points', true], [{ ...r, engine: 'local' }, 'author-points', true]]) {
    assert.ok(chanOverlaySeries(result, rows, enabled, mode).filter(s => s.id.startsWith('chan-author-')).every(s => s.data.length === 0));
  }
  assert.equal(selectChanLayers(r, 'author-points').strokes.length, 0);
});

test('reading remains selection aligned and separates candidate occurrence from observation or execution', () => {
  const r = normalize(raw()), context = { selectedMarkerId: r.authorMarkers[0].id, evaluatedDate: rows[9].date };
  const reading = buildChanInsight(r, context, 'author-points');
  assert.equal(reading.kind, 'author-points'); assert.match(reading.title, /二买候选.*2026-09-03/);
  assert.match(reading.detail, /观察截至 2026-09-10/); assert.match(reading.detail, /首次确认时点未知/);
  assert.equal(buildChanInsight({ ...r, engine: 'local' }, context, 'author-points').state, 'unsupported');
  assert.equal(buildChanInsight(r, context, 'off').state, 'off');
  const html = chanMarkerDetailsHtml(r, context);
  assert.match(html, /单反向段区域/); assert.match(html, /不重叠后的回退区域/); assert.match(html, /反向段对重叠/);
  assert.match(html, /不补用本地线段代理区域/); assert.match(html, /不是首次可知日/);
  assert.deepEqual(markerZoomRange(r.authorMarkers[0], rows), { startValue: rows[0].date, endValue: rows[10].date });
});

test('adjacent prefix changes expose candidate addition and withdrawal without confirmation claims', () => {
  const previous = normalize(raw()), current = normalize(raw());
  current.authorMarkers = current.authorMarkers.slice(1);
  const changes = compareChanFrames(previous, current);
  assert.equal(changes.events.length, 1); assert.equal(changes.events[0].action, 'removed');
  assert.match(chanChangesHtml(changes), /二买候选/); assert.match(chanChangesHtml(changes), /首次确认未知/);
});

test('external replay recomputes candidate prefix and never sends the excluded tail or future', async () => {
  const sent = [];
  const request = async bars => { sent.push(bars); return { current: raw(bars.length), previous: raw(bars.length - 1) }; };
  const frame = await buildExternalFrame(rows, 10, {}, 'upstream-default', request);
  assert.equal(sent[0].length, 9); assert.equal(sent[0].at(-1).time, rows[8].date);
  assert.ok(frame.result.authorMarkers.every(m => m.observedAt === rows[8].date));
  const changed = rows.map((row, i) => i >= 9 ? { ...row, close: 999 } : row);
  assert.deepEqual((await buildExternalFrame(changed, 10, {}, 'upstream-default', request)).result, frame.result);
});
