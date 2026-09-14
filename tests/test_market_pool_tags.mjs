import test from 'node:test';
import assert from 'node:assert/strict';
import { currentPoolTags } from '../web/js/market-pool-tags.js';

const code = '002848';
const day = '2026-09-14';
const quote = { code, price: 15.24, pct: 10.04 };
const entry = { code, price: 15.24, pct: 10.04, lbc: 2 };
const emotion = { date: day, pools: {
  ZT: { qdate: '20260914', pool: [entry] },
  DT: { qdate: '20260914', pool: [] },
  ZB: { qdate: '20260914', pool: [] },
} };
const args = { code, klineCode: code, klineDate: day, period: 101, quote, emotion };

test('dated, cross-checked sealed status is scoped to one stock and one daily bar', () => {
  assert.deepEqual(currentPoolTags(args),
    [{ tone: 'red', text: '2026-09-14 涨停 · 2 连板' }]);
  assert.deepEqual(currentPoolTags({ ...args, code: '601138' }), []);
  assert.deepEqual(currentPoolTags({ ...args, klineCode: null }), []);
  assert.deepEqual(currentPoolTags({ ...args, klineDate: '2026-08-25' }), []);
  assert.deepEqual(currentPoolTags({ ...args, period: 102 }), []);
});

test('old, missing or future pool dates never become a current label', () => {
  assert.deepEqual(currentPoolTags({ ...args, emotion: {
    ...emotion, date: '2026-08-25' } }), []);
  assert.deepEqual(currentPoolTags({ ...args, emotion: {
    ...emotion, pools: { ...emotion.pools, ZT: { ...emotion.pools.ZT, qdate: '20260915' } } } }), []);
  assert.deepEqual(currentPoolTags({ ...args, emotion: {
    ...emotion, pools: { ...emotion.pools, ZT: { ...emotion.pools.ZT, qdate: '' } } } }), []);
  assert.deepEqual(currentPoolTags({ ...args, emotion: { ...emotion, date: null } }), []);
  assert.deepEqual(currentPoolTags({ ...args, klineDate: '2026-02-30',
    emotion: { ...emotion, date: '2026-02-30', pools: {
      ...emotion.pools, ZT: { ...emotion.pools.ZT, qdate: '20260230' } } } }), []);
  assert.deepEqual(currentPoolTags({ ...args, klineDate: '2026-13-14',
    emotion: { ...emotion, date: '2026-13-14', pools: {
      ...emotion.pools, ZT: { ...emotion.pools.ZT, qdate: '20261314' } } } }), []);
});

test('same-date pool membership cannot override contradictory quote', () => {
  assert.deepEqual(currentPoolTags({ ...args,
    quote: { code, price: 14.73, pct: -3.35 } }), []);
  assert.deepEqual(currentPoolTags({ ...args,
    quote: { code, price: 15.24, pct: -3.35 } }), []);
  assert.deepEqual(currentPoolTags({ ...args,
    quote: { code: '601138', price: 15.24, pct: 10.04 } }), []);
  assert.deepEqual(currentPoolTags({ ...args, quote: { code, price: NaN, pct: 10.04 } }), []);
});

test('touched board is never called sealed; conflicting pools suppress the label', () => {
  const zb = { ...emotion, pools: { ...emotion.pools,
    ZT: { qdate: '20260914', pool: [] },
    ZB: { qdate: '20260914', pool: [entry] } } };
  assert.deepEqual(currentPoolTags({ ...args, emotion: zb }),
    [{ tone: 'amber', text: '2026-09-14 炸板记录' }]);
  const conflict = { ...emotion, pools: { ...emotion.pools,
    ZB: { qdate: '20260914', pool: [{ ...entry, price: 14.73, pct: -3.35 }] } } };
  assert.deepEqual(currentPoolTags({ ...args, emotion: conflict }), []);
  for (const value of [null, '', false, '  ']) {
    const emptyPct = { ...zb, pools: { ...zb.pools,
      ZB: { qdate: '20260914', pool: [{ ...entry, pct: value }] } } };
    assert.deepEqual(currentPoolTags({ ...args, emotion: emptyPct }), []);
  }
});
