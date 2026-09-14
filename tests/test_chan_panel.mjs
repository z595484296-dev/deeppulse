import test from 'node:test';
import assert from 'node:assert/strict';
import { chanOverlaySeries, chanSummaryHtml, chanSegmentHtml } from '../web/js/chan-panel.js';

const rows = [{ date: '2026-01-01' }, { date: '2026-01-02' }, { date: '2026-01-03' }];
const bottom = { type: 'bottom', index: 0, date: rows[0].date, price: 10, confirmAt: rows[1].date };
const top = { type: 'top', index: 2, date: rows[2].date, price: 15, confirmAt: '2026-01-04' };
const result = { status: 'ready', version: 'test', fractals: [bottom, top], strokes: [{ from: bottom, to: top, fromIndex: 0, toIndex: 2, direction: 'up', confirmAt: '2026-01-04' }], zones: [{ fromIndex: 0, toIndex: 2, low: 11, high: 12, confirmAt: '2026-01-04' }], warnings: ['<unsafe>'] };

test('overlays use raw dates and do not replace candle or zoom options', () => {
  const series = chanOverlaySeries(result, rows, true);
  assert.deepEqual(series[0].data, [['2026-01-03', 15]]);
  assert.deepEqual(series[1].data, [['2026-01-01', 10]]);
  assert.deepEqual(series[2].markLine.data[0][1].coord, ['2026-01-03', 15]);
  assert.equal(series[2].markArea.data[0][0].xAxis, rows[0].date);
  assert.ok(series.every(item => item.id.startsWith('chan-') && !('dataZoom' in item)));
});

test('disabled and invalid overlays clear all stable series', () => {
  for (const series of [chanOverlaySeries(result, rows, false), chanOverlaySeries({ ...result, status: 'invalid' }, rows, true)]) {
    assert.deepEqual(series.map(item => item.id), ['chan-top', 'chan-bottom', 'chan-strokes', 'chan-segments-rule_met', 'chan-segments-pending', 'chan-centers',
      'chan-author-second_buy', 'chan-author-second_sell', 'chan-author-third_buy', 'chan-author-third_sell']);
    assert.ok(series.every(item => item.data.length === 0));
    assert.deepEqual(series[2].markLine.data, []);
    assert.deepEqual(series[2].markArea.data, []);
    assert.deepEqual(series[3].markLine.data, []);
    assert.deepEqual(series[4].markLine.data, []);
    assert.deepEqual(series[5].markArea.data, []);
  }
});

test('summary escapes labels and exposes experimental and confirmation limits', () => {
  const html = chanSummaryHtml(result, { name: '<img>', period: '日K', adjustment: '前复权', firstDate: 'start', lastDate: 'end' });
  assert.ok(html.includes('&lt;img&gt;') && html.includes('&lt;unsafe&gt;'));
  assert.ok(!html.includes('<img>'));
  assert.ok(html.includes('不是严格缠论中枢') && html.includes('识别依据截至 2026-01-04'));
  assert.ok(html.includes('尚不代表完整严格缠论，不计算中枢、背驰或买卖点'));
});

test('segment-only view distinguishes pending and rule-met geometry, and clears both', () => {
  const segment = { ...result.strokes[0], state:'rule_met', strokeCount:3, evidence:{case:'no_gap',reverseSequence:[]} };
  const input = {...result,segments:[segment,{...segment,state:'waiting_gap',evidence:{case:'gap_reverse',reverseSequence:[]}}]};
  const series = chanOverlaySeries(input,rows,true,'segments');
  assert.equal(series[0].data.length,0);
  assert.equal(series[2].markLine.data.length,0);
  assert.equal(series[2].markArea.data.length,0);
  assert.deepEqual(series[3].markLine.data[0][1].coord,[rows[2].date,15]);
  assert.equal(series[3].markLine.lineStyle.type,'solid');
  assert.equal(series[4].markLine.lineStyle.type,'dashed');
  for(const mode of ['recent','off']) {
    const cleared=chanOverlaySeries(input,rows,mode!=='off',mode);
    assert.deepEqual(cleared[3].markLine.data,[]);
    assert.deepEqual(cleared[4].markLine.data,[]);
  }
  const html=chanSegmentHtml({...input,segmentRule:'<unsafe>'});
  assert.ok(html.includes('等待反向序列') && html.includes('还在等待反向特征序列分型'));
  assert.ok(html.includes('&lt;unsafe&gt;') && !html.includes('<unsafe>'));
  assert.ok(html.includes('不表示永久确认或交易信号'));
});
