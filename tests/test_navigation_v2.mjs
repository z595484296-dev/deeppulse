import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseRoute, routeForView, sectionForView, titleForView, contextItemsForView,
} from '../web/js/navigation-v2.js';

test('v2 primary routes resolve to the existing single page modules', () => {
  assert.deepEqual(parseRoute('#today'), { page: 'overview', section: 'today', route: 'today', legacy: false });
  assert.equal(parseRoute('#market/emotion').page, 'emotion');
  assert.equal(parseRoute('#market/structure').page, 'ladder');
  assert.equal(parseRoute('#market/quote').page, 'market');
  assert.equal(parseRoute('#focus').page, 'watch');
  assert.equal(parseRoute('#research').page, 'strategy');
});

test('legacy hashes remain compatible and market keeps its old quote meaning', () => {
  for (const page of ['overview', 'emotion', 'market', 'ladder', 'watch', 'strategy', 'epaper', 'datasrc', 'about']) {
    assert.equal(parseRoute(`#${page}`).page, page);
    assert.equal(parseRoute(`#${page}`).legacy, true);
  }
  assert.equal(parseRoute('#market').page, 'market');
  assert.equal(routeForView('emotion'), 'market/emotion');
});

test('invalid routes fail closed to today', () => {
  assert.equal(parseRoute('#../../trade').page, 'overview');
  assert.equal(parseRoute('#account/orders').route, 'today');
});

test('labels and context tabs express product spaces rather than internal pages', () => {
  assert.equal(sectionForView('ladder'), 'market');
  assert.equal(titleForView('ladder'), '市场 · 赚钱结构');
  assert.equal(titleForView('datasrc'), '设置 · 数据与 AI');
  assert.deepEqual(contextItemsForView('market').filter(item => item.page).map(item => item.page), ['emotion', 'ladder', 'market']);
});
