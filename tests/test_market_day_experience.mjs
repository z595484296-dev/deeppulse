import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { analyzeCenterStudy } from '../web/js/chan-centers.js';
import { buildChanExplainSnapshot } from '../web/js/chan-explain-context.js';

// Exercise the complete production init and its registered callbacks, not
// duplicated handlers. Only IO, DOM and ECharts are replaced by test doubles.
const source = readFileSync(new URL('../web/js/pages/market.js', import.meta.url), 'utf8');
const imports = {};
for (const match of source.matchAll(/^import\s*\{([^}]+)\}\s*from\s*'([^']+)';/gm)) {
  if (/\/(api|store|charts)\.js/.test(match[2])) continue;
  const module = await import(new URL(match[2].split('?')[0], new URL('../web/js/pages/market.js', import.meta.url)));
  for (const name of match[1].split(',').map(s => s.trim())) imports[name] = module[name];
}
const executable = source.replace(/^import[^\n]+\n/gm, '').replace(/^export /gm, '');
const tick = async () => { for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve)); };
const clone = value => JSON.parse(JSON.stringify(value));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function candles(length = 70, offset = 0) {
  return Array.from({ length }, (_, i) => {
    const close = 30 + offset + Math.sin(i / 3) * 7;
    return { date: new Date(Date.UTC(2026, 4, 1 + i)).toISOString().slice(0, 10), open: close - .2,
      high: close + 1, low: close - 1, close, volume: 1000 + i, amount: close * 1000 };
  });
}
const quote = price => ({ price, pct: 1, chg: .5, open: price, high: price, low: price,
  prev_close: price - .5, volume: 100, amount: 1000, pe: 10, pb: 1 });

function harness() {
  const nodes = new Map(), documentEvents = new Map(), emitted = [], charts = [], calls = [], intervals = [];
  const faults = { engine: false, chart: false };
  function element(id = '') {
    const classes = new Set(), attributes = {}, options = new Map();
    let html = '';
    const node = { id, value: '', textContent: '', hidden: false, disabled: false, style: {}, dataset: {}, offsetHeight: 0,
      events: {}, details: {}, title: '',
      classList: { add: x => classes.add(x), remove: x => classes.delete(x), contains: x => classes.has(x),
        toggle(x, force) { const on = force ?? !classes.has(x); if (on) classes.add(x); else classes.delete(x); return on; } },
      setAttribute(k, v) { attributes[k] = String(v); }, removeAttribute(k) { delete attributes[k]; },
      getAttribute(k) { return attributes[k] ?? null; },
      addEventListener(type, handler) { (this.events[type] ??= []).push(handler); },
      removeEventListener() {}, focus() {}, contains() { return false; }, scrollIntoView() {},
      appendChild(child) { options.set(child.value, child); },
      querySelector(selector) {
        const option = selector.match(/^option\[value="([^"]+)"\]$/);
        if (option) { if (!options.has(option[1])) options.set(option[1], element()); return options.get(option[1]); }
        return query(selector);
      }, querySelectorAll() { return []; },
    };
    Object.defineProperty(node, 'innerHTML', { get: () => html, set(value) {
      html = String(value);
      node.details = Object.fromEntries([...html.matchAll(/<details class="([^"]+)"/g)]
        .flatMap(m => m[1].split(' ').map(key => [key, { open: false }])));
      for (const match of html.matchAll(/id="([^"]+)"/g)) if (!nodes.has(match[1])) nodes.set(match[1], element(match[1]));
    } });
    return node;
  }
  function query(selector) {
    if (selector === '#page-market' || selector === '#page-market.active') return container;
    if (selector.startsWith('#')) return nodes.get(selector.slice(1)) ?? null;
    if (selector.startsWith('.')) return [...nodes.values()].map(n => n.details[selector.slice(1)]).find(Boolean) ?? null;
    return null;
  }
  const container = element('page-market');
  const document = { querySelector: query, getElementById: id => id === 'pages' ? container : nodes.get(id),
    createElement: () => element(), addEventListener(type, handler) { (documentEvents.get(type) ?? documentEvents.set(type, []).get(type)).push(handler); },
    dispatchEvent(event) { emitted.push(event); for (const fn of documentEvents.get(event.type) ?? []) fn(event); return true; } };
  const waiting = { kline: [], quote: [], chanFrame: [], search: [] };
  const api = Object.fromEntries(Object.keys(waiting).map(method => [method, (...args) => {
    const d = deferred(); waiting[method].push({ ...d, args }); calls.push(method); return d.promise;
  }]));
  api.disclosures = async () => { calls.push('disclosures'); return { items: [] }; };
  api.emotion = async () => { calls.push('emotion'); return null; };
  const forbidden = () => { calls.push('AI'); throw new Error('Unexpected model/network invocation'); };
  for (const name of ['chanPrepare', 'chanComplete', 'chanExplain']) api[name] = forbidden;
  const marketState = { code: '', name: '', klt: 101, fqt: 1, n: 320, ind: 'macd' };
  const context = vm.createContext({ ...imports, container, document, api, marketState, state: { emotion: { history: [] } },
    buildChanFrame(...args) { calls.push('local-engine'); if (faults.engine) throw new Error('test local engine failure'); return imports.buildChanFrame(...args); },
    addWatch() {}, loadWatch: () => [], emit() {}, toast() {}, debounce: fn => fn,
    setInterval(fn) { intervals.push(fn); return intervals.length; }, clearInterval() {},
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options?.detail; } },
    fetch: forbidden, generateChanWithHarness: forbidden,
    disposeChart() { calls.push('dispose-chart'); },
    klineChart(el, rows, options) {
      if (faults.chart) throw new Error('test chart failure');
      const chart = { zoom: { start: 20, end: 80 }, actions: [], options,
        getOption() { return { dataZoom: [this.zoom], series: this.options.overlaySeries }; },
        setOption(value) { this.options = { ...this.options, ...value }; },
        dispatchAction(action) { this.actions.push(action); if ('start' in action) this.zoom = { start: action.start, end: action.end }; },
        on() {}, off() {},
      };
      charts.push({ rows, options, chart }); return chart;
    },
  });
  vm.runInContext(executable, context);
  vm.runInContext('init(container)', context);
  nodes.get('mk-chan-mode').value = 'recent';
  nodes.get('mk-chan-engine').value = 'local';
  nodes.get('mk-chan-replay').value = '1';
  const run = code => vm.runInContext(code, context);
  const fire = (id, type, detail = {}) => {
    const node = nodes.get(id);
    const event = { target: node, preventDefault() {}, ...detail };
    for (const fn of node.events[type] ?? []) fn(event);
  };
  return { nodes, context, run, fire, emitted, charts, calls, waiting, intervals, marketState, faults,
    get frame() { return run('chanSnapshot'); },
    open(code = '601138', name = `名称${code}`) { document.dispatchEvent({ type: 'open-quote', detail: { code, name } }); },
    theme() { document.dispatchEvent({ type: 'theme-changed' }); },
    indicator(ind = 'rsi') { const target = element(); target.dataset.ind = ind; target.closest = () => target; fire('mk-indicators', 'click', { target }); },
    change(id, value) { nodes.get(id).value = String(value); fire(id, 'change'); },
    replay(count) { nodes.get('mk-chan-replay').value = String(count); fire('mk-chan-replay', 'input'); },
    codeEnter(code) { nodes.get('mk-search').value = code; fire('mk-search', 'input'); fire('mk-search', 'keydown', { key: 'Enter' }); },
  };
}

test('a pending current quote never blocks day candles, replay or explicit AI preview', async () => {
  const h = harness(); h.open();
  h.waiting.kline[0].resolve({ rows: candles() }); await tick();
  assert.ok(h.frame, 'the quote is still unresolved but the calculated frame is available');
  assert.equal(h.nodes.get('mk-chan-ask').disabled, false);
  h.replay(50);
  assert.equal(h.frame.rows.length, 50);
  h.fire('mk-chan-trade', 'click');
  const snapshot = h.emitted.find(e => e.type === 'whale-chan-open').detail.snapshot;
  assert.equal(snapshot.context.intent, 'trade_scenarios');
  assert.equal(snapshot.context.replay, true);
  assert.equal(snapshot.context.evaluatedDate, candles()[48].date);
  assert.equal(h.calls.includes('AI'), false);
  h.intervals.at(-1)();
  assert.equal(h.waiting.quote.length, 1, 'poll timer must not pile up requests while a quote is pending');
});

test('quote failure is isolated and a later successful quote does not change the structure snapshot', async () => {
  const h = harness(); h.open();
  h.waiting.quote[0].reject(new Error('quote offline'));
  h.waiting.kline[0].resolve({ rows: candles() }); await tick();
  assert.ok(h.frame);
  assert.equal(h.nodes.get('mk-chan-trade').disabled, false);
  const snapshot = buildChanExplainSnapshot(h.frame);
  assert.ok(h.nodes.get('mk-quote-status').textContent.length > 0);
  h.intervals.at(-1)(); h.waiting.quote[1].resolve(quote(999)); await tick();
  assert.equal(h.marketState.quote.price, 999);
  assert.deepEqual(buildChanExplainSnapshot(h.frame), snapshot);
  assert.equal(h.waiting.kline.length, 1);
});

test('K failure removes old evidence, disables both AI actions and offers a working local retry', async () => {
  const h = harness(); h.open(); h.waiting.kline[0].resolve({ rows: candles() }); await tick();
  h.open('000001'); h.waiting.kline[1].reject(new Error('day candles unavailable')); await tick();
  assert.equal(h.frame, null);
  for (const id of ['mk-chan-ask', 'mk-chan-trade', 'mk-chan-replay']) assert.equal(h.nodes.get(id).disabled, true);
  assert.equal(h.nodes.get('mk-chan-recover').hidden, false);
  const quotesBefore = h.waiting.quote.length;
  h.fire('mk-chan-recover', 'click');
  assert.equal(h.waiting.kline.length, 3);
  assert.equal(h.waiting.quote.length, quotesBefore);
  assert.equal(h.nodes.get('mk-chan-recover').hidden, true);
  h.waiting.kline[2].resolve({ rows: candles(65) }); await tick();
  assert.equal(h.frame.context.code, '000001');
  assert.equal(h.nodes.get('mk-chan-ask').disabled, false);
  assert.equal(h.calls.includes('AI'), false);
});

test('an older same-symbol quote cannot overwrite a newer response or its failure status', async () => {
  const h = harness(); h.open();
  h.run('refreshQuote(container)');
  h.waiting.quote[1].resolve(quote(62)); await tick();
  h.waiting.quote[0].resolve(quote(12)); await tick();
  assert.equal(h.marketState.quote.price, 62);
  const receipt = h.nodes.get('mk-quote-status').textContent;
  h.run('refreshQuote(container)'); h.run('refreshQuote(container)');
  h.waiting.quote[3].resolve(quote(63)); await tick();
  h.waiting.quote[2].reject(new Error('old failure')); await tick();
  assert.equal(h.marketState.quote.price, 63);
  assert.equal(h.nodes.get('mk-quote-status').textContent.includes('未更新'), false);
  assert.ok(receipt.length > 0);
});

test('A → B → A candle responses are generation-isolated even when the stale A completes last', async () => {
  const h = harness(); h.open('601138'); h.open('000001'); h.open('601138');
  h.waiting.kline[2].resolve({ rows: candles(70, 30) }); await tick();
  const current = buildChanExplainSnapshot(h.frame);
  h.waiting.kline[1].reject(new Error('obsolete B'));
  h.waiting.kline[0].resolve({ rows: candles(60, 0) }); await tick();
  assert.deepEqual(buildChanExplainSnapshot(h.frame), current);
  assert.equal(h.frame.rows.length, 70);
  assert.equal(h.nodes.get('mk-chan-recover').hidden, true);
  assert.equal(h.charts.length, 1);
  h.waiting.quote[2].resolve(quote(70)); await tick();
  h.waiting.quote[0].resolve(quote(10)); h.waiting.quote[1].resolve(quote(20)); await tick();
  assert.equal(h.marketState.quote.price, 70);
});

function selectedCenterFrame() {
  const points = [10, 20, 15, 25, 18, 30, 22, 35, 36];
  const rows = points.map((close, i) => ({ date: `2026-09-${String(i + 1).padStart(2, '0')}`, open: close, high: close, low: close, close }));
  const segments = points.slice(0, -2).map((price, i) => ({ chainId: 'stroke-chain-0', fromIndex: i, toIndex: i + 1,
    from: { index: i, date: rows[i].date, price }, to: { index: i + 1, date: rows[i + 1].date, price: points[i + 1] },
    direction: price < points[i + 1] ? 'up' : 'down', state: 'rule_met', confirmIndex: i + 1, confirmAt: rows[i + 1].date,
    strokeCount: 3, evidence: { case: 'no_gap', reverseSequence: [] } }));
  const future = candles(3).map((row, i) => ({ ...row, date: `2026-09-${10 + i}` }));
  const frame = imports.buildChanFrame([...rows, ...future], rows.length,
    { code: '601138', name: '工业富联', period: '日K', adjustment: '前复权' });
  // Complete synthetic chain bounds accompany the injected center proxies;
  // this UI-preservation fixture does not certify the production segment rule.
  frame.result = { ...frame.result, status: 'ready', segments,
    strokes: segments.map(segment => ({ ...segment, state: 'candidate' })), zones: [], gaps: [],
    ...analyzeCenterStudy(segments, rows.slice(0, -1), { engine: 'local' }) };
  return frame;
}

test('indicator, theme and full-range actions preserve replay and selected center without fetching or recomputing', async () => {
  const h = harness(); h.open(); h.waiting.kline[0].resolve({ rows: candles() }); await tick();
  const frame = selectedCenterFrame();
  assert.ok(frame.result.centers.length > 1, 'fixture has a real non-latest selectable region');
  h.context.testFrame = frame;
  h.context.testFuture = candles(3).map((row, i) => ({ ...row, date: `2026-09-${10 + i}` }));
  h.run('chanSource = { rows: [...testFrame.rows, ...testFuture], context: { ...testFrame.context, replay: false }, bands: [] }; displayChanFrame(container, testFrame)');
  h.change('mk-chan-mode', 'centers');
  const old = frame.result.centers[0].id;
  h.change('mk-chan-center-choice', old);
  const snapshot = buildChanExplainSnapshot(h.frame, 'centers');
  const calls = [...h.calls];
  for (const indicator of ['kdj', 'rsi', 'macd']) {
    h.indicator(indicator);
    assert.equal(h.charts.at(-1).options.indicator, indicator);
    assert.equal(h.frame, frame);
    assert.equal(h.frame.context.selectedCenterId, old);
    assert.deepEqual(buildChanExplainSnapshot(h.frame, 'centers'), snapshot);
    assert.deepEqual(clone(h.charts.at(-1).chart.zoom), { start: 20, end: 80 });
  }
  h.theme();
  const chartCount = h.charts.length;
  h.fire('mk-zoom-all', 'click');
  assert.equal(h.charts.length, chartCount, 'full range must zoom the current chart, not rebuild it');
  assert.deepEqual(clone(h.charts.at(-1).chart.zoom), { start: 0, end: 100 });
  assert.deepEqual(buildChanExplainSnapshot(h.frame, 'centers'), snapshot);
  assert.equal(h.nodes.get('mk-chan-center-choice').value, old);
  assert.deepEqual(h.calls, calls);
  assert.ok(h.charts.at(-1).options.bands.length === 0, 'replay does not project current emotion bands');
});

test('presentation changes during an external pending frame neither reenter its engine nor enable stale AI', async () => {
  const h = harness(); h.open(); h.waiting.kline[0].resolve({ rows: candles() }); await tick();
  h.replay(45);
  h.change('mk-chan-engine', 'upstream-default'); await tick();
  assert.equal(h.waiting.chanFrame.length, 1);
  const calls = [...h.calls];
  h.indicator('rsi'); h.theme(); h.fire('mk-zoom-all', 'click');
  assert.equal(h.frame, null);
  assert.equal(h.charts.at(-1).rows.length, 45);
  assert.equal(h.nodes.get('mk-chan-replay').value, '45');
  assert.equal(h.nodes.get('mk-chan-pending').hidden, false);
  assert.equal(h.nodes.get('mk-chan-ask').disabled, true);
  assert.equal(h.nodes.get('mk-chan-trade').disabled, true);
  assert.deepEqual(h.calls, calls);
  h.waiting.chanFrame[0].reject(new Error('test engine offline')); await tick();
  assert.equal(h.nodes.get('mk-chan-recover').hidden, false);
  assert.equal(h.nodes.get('mk-chan-pending').hidden, true);
  const kCalls = h.waiting.kline.length;
  h.fire('mk-chan-recover', 'click'); await tick();
  assert.equal(h.waiting.chanFrame.length, 2, 'nearby retry retries the same structure instead of fetching candles');
  assert.equal(h.waiting.kline.length, kCalls);
  assert.equal(h.calls.includes('AI'), false);
});

test('local engine or chart failure retains acquired candles and the retry never refetches or calls AI', async () => {
  for (const fault of ['engine', 'chart']) {
    const h = harness(); h.faults[fault] = true; h.open();
    const rows = candles(); h.waiting.kline[0].resolve({ rows }); await tick();
    assert.equal(h.frame, null, `${fault} failure cannot leave an explainable partial frame`);
    assert.equal(h.run('chanSource.rows'), rows, 'retains the acquired immutable source instead of discarding it');
    assert.equal(h.nodes.get('mk-chan-recover').hidden, false);
    assert.equal(h.nodes.get('mk-chan-ask').disabled, true);
    assert.equal(h.nodes.get('mk-chan-trade').disabled, true);
    assert.equal(h.nodes.get('mk-chan-pending').hidden, true);
    const fetches = h.calls.filter(call => ['kline', 'quote', 'chanFrame', 'emotion'].includes(call));
    h.faults[fault] = false; h.fire('mk-chan-recover', 'click'); await tick();
    assert.ok(h.frame);
    assert.equal(h.nodes.get('mk-chan-recover').hidden, true);
    assert.equal(h.nodes.get('mk-chan-trade').disabled, false);
    assert.deepEqual(h.calls.filter(call => ['kline', 'quote', 'chanFrame', 'emotion'].includes(call)), fetches);
    assert.equal(h.calls.includes('AI'), false);
  }
});

test('code Enter loads immediately and its optional name enrichment preserves candles, cutoff and existing frozen copies', async () => {
  for (const nameFirst of [false, true]) {
    const h = harness(); h.codeEnter('601138');
    assert.equal(h.waiting.kline.length, 1, 'code selection must not await a name lookup');
    assert.equal(h.waiting.kline[0].args[0], '601138');
    await tick();
    assert.equal(h.waiting.search.length, 1);
    const rows = candles();
    let frozen = null, frozenText = null, beforeContext = null;
    if (!nameFirst) {
      h.waiting.kline[0].resolve({ rows }); await tick();
      h.fire('mk-chan-ask', 'click');
      frozen = h.emitted.find(event => event.type === 'whale-chan-open').detail.snapshot;
      frozenText = JSON.stringify(frozen);
      beforeContext = clone(h.frame.context);
    }
    const beforeCalls = [...h.calls];
    h.waiting.search[0].resolve([{ code: '601138', name: '工业富联' }]); await tick();
    assert.equal(h.marketState.name, '工业富联');
    assert.equal(h.nodes.get('mk-name').textContent, '工业富联');
    assert.deepEqual(h.calls, beforeCalls, 'enrichment is not another data/engine/AI request');
    if (nameFirst) { h.waiting.kline[0].resolve({ rows }); await tick(); }
    assert.equal(h.run('chanSource.context.name'), '工业富联');
    assert.equal(h.frame.context.name, '工业富联');
    assert.deepEqual(h.frame.rows, rows);
    assert.equal(h.frame.context.evaluatedDate, rows.at(-2).date);
    if (frozen) {
      assert.equal(JSON.stringify(frozen), frozenText);
      assert.equal(frozen.context.name, '601138');
      const { name: _oldName, ...oldEvidence } = beforeContext;
      const { name: _newName, ...newEvidence } = clone(h.frame.context);
      assert.deepEqual(newEvidence, oldEvidence);
    }
    assert.equal(h.calls.includes('AI'), false);
  }
});

test('a quote slower than several polling periods is not superseded and can still commit', async () => {
  const h = harness(); h.open(); h.waiting.kline[0].resolve({ rows: candles() }); await tick();
  const snapshot = buildChanExplainSnapshot(h.frame);
  // The captured interval callback is exactly the production 5-second poll;
  // advance several periods deterministically without wall-clock sleeps.
  for (let i = 0; i < 4; i++) h.intervals.at(-1)();
  assert.equal(h.waiting.quote.length, 1);
  h.waiting.quote[0].resolve(quote(61.8)); await tick();
  assert.equal(h.marketState.quote.price, 61.8);
  assert.deepEqual(buildChanExplainSnapshot(h.frame), snapshot);
  h.intervals.at(-1)();
  assert.equal(h.waiting.quote.length, 2, 'polling resumes after the slow response finishes');
  h.waiting.quote[1].reject(new Error('next poll failed')); await tick();
  assert.equal(h.marketState.quote.price, 61.8, 'last good quote remains when the following poll fails');
  h.intervals.at(-1)();
  assert.equal(h.waiting.quote.length, 3, 'failure releases the in-flight guard');
  assert.deepEqual(buildChanExplainSnapshot(h.frame), snapshot);
});

function searchStatus(h) {
  const node = h.nodes.get('mk-search-status');
  assert.ok(node, 'search outcome has a persistent status outside the transient result list');
  assert.equal(node.hidden, false);
  return node.textContent;
}

test('unsuccessful Gaussbell name Enter keeps Industrial Fulian explicit rather than claiming a switch', async () => {
  for (const outcome of ['empty', 'error']) {
    const h = harness(); h.open('601138', '工业富联');
    h.waiting.kline[0].resolve({ code: '601138', rows: candles() }); await tick();
    const original = buildChanExplainSnapshot(h.frame);
    const chartCount = h.charts.length;
    h.codeEnter('高斯贝尔'); await tick(); // Executes actual input + Enter name-search path.
    assert.equal(h.waiting.search.at(-1).args[0], '高斯贝尔');
    if (outcome === 'empty') h.waiting.search.at(-1).resolve([]);
    else h.waiting.search.at(-1).reject(new Error('directory offline'));
    await tick();
    assert.equal(h.marketState.code, '601138');
    assert.equal(h.marketState.name, '工业富联');
    assert.equal(h.waiting.kline.length, 1, 'an unresolved name must not issue a guessed-symbol candle request');
    assert.equal(h.charts.length, chartCount);
    assert.deepEqual(buildChanExplainSnapshot(h.frame), original);
    const status = searchStatus(h);
    assert.match(status, /601138/);
    assert.match(status, /未找到|无结果|失败|不可用/);
    assert.match(status, /仍|未切换/);
    h.fire('mk-search', 'keydown', { key: 'Escape' });
    assert.equal(h.nodes.get('mk-results').classList.contains('show'), false);
    assert.match(searchStatus(h), /601138/, 'closing suggestions does not erase the displayed chart identity');
    h.fire('mk-chan-ask', 'click');
    assert.equal(h.emitted.find(event => event.type === 'whale-chan-open').detail.snapshot.context.code, '601138');
    assert.equal(h.calls.includes('AI'), false);
  }
});

test('reselecting the same code and failing candles clears its previous frame rather than recycling it', async () => {
  const h = harness(); h.open('601138', '工业富联');
  h.waiting.kline[0].resolve({ code: '601138', rows: candles() }); await tick();
  assert.ok(h.frame);
  h.codeEnter('601138'); await tick();
  assert.equal(h.frame, null, 'even same-code reload invalidates the old evidence immediately');
  h.waiting.kline[1].reject(new Error('same-code reload failed')); await tick();
  assert.equal(h.marketState.code, '601138');
  assert.equal(h.frame, null);
  assert.equal(h.run('chanSource'), null);
  assert.equal(h.run('activeKlineChart'), null);
  assert.equal(h.nodes.get('mk-chan-ask').disabled, true);
  assert.equal(h.nodes.get('mk-chan-trade').disabled, true);
  assert.equal(h.nodes.get('mk-chan-recover').hidden, false);
  const previews = h.emitted.filter(event => event.type === 'whale-chan-open').length;
  // A stale/programmatic click must also fail closed, beyond native disabled UI.
  h.fire('mk-chan-ask', 'click'); h.fire('mk-chan-trade', 'click');
  assert.equal(h.emitted.filter(event => event.type === 'whale-chan-open').length, previews);
  assert.equal(h.calls.includes('AI'), false);
});

test('selecting 002848 prevents late 601138 candles and quote from replacing the new chart', async () => {
  const h = harness(); h.open('601138', '工业富联');
  h.codeEnter('002848'); await tick();
  h.waiting.search.at(-1).resolve([{ code: '002848', name: '高斯贝尔' }]);
  const correctRows = candles(64, 50);
  h.waiting.kline[1].resolve({ code: '002848', rows: correctRows });
  h.waiting.quote[1].resolve(quote(80)); await tick();
  const current = buildChanExplainSnapshot(h.frame);
  const chartCount = h.charts.length;
  h.waiting.kline[0].resolve({ code: '601138', rows: candles(70, 0) });
  h.waiting.quote[0].resolve(quote(10)); await tick();
  assert.equal(h.marketState.code, '002848');
  assert.equal(h.marketState.quote.price, 80);
  assert.equal(h.frame.context.code, '002848');
  assert.deepEqual(buildChanExplainSnapshot(h.frame), current);
  assert.deepEqual(h.charts.at(-1).rows, correctRows);
  assert.equal(h.charts.length, chartCount);
  assert.match(searchStatus(h), /002848/);
  assert.doesNotMatch(searchStatus(h), /601138/);
});

test('a 002848 request carrying 601138 response identity is rejected before charts or AI can consume it', async () => {
  const h = harness(); h.open('601138', '工业富联');
  h.waiting.kline[0].resolve({ code: '601138', rows: candles() }); await tick();
  const chartCount = h.charts.length;
  const calculations = h.calls.filter(call => call === 'local-engine').length;
  h.codeEnter('002848'); await tick();
  h.waiting.search.at(-1).resolve([{ code: '002848', name: '高斯贝尔' }]);
  h.waiting.kline[1].resolve({ code: '601138', rows: candles(60, 500) }); await tick();
  assert.equal(h.marketState.code, '002848');
  assert.equal(h.frame, null);
  assert.equal(h.run('chanSource'), null);
  assert.equal(h.run('activeKlineChart'), null);
  assert.equal(h.charts.length, chartCount, 'incorrectly labelled rows are never rendered as the selected stock');
  assert.equal(h.calls.filter(call => call === 'local-engine').length, calculations);
  assert.equal(h.nodes.get('mk-chan-ask').disabled, true);
  assert.equal(h.nodes.get('mk-chan-trade').disabled, true);
  assert.equal(h.nodes.get('mk-chan-recover').hidden, false);
  assert.match(h.nodes.get('mk-chart').innerHTML, /代码|标的|不一致|不匹配/);
  h.fire('mk-chan-ask', 'click'); h.fire('mk-chan-trade', 'click');
  assert.equal(h.emitted.some(event => event.type === 'whale-chan-open'), false);
  assert.equal(h.calls.includes('AI'), false);
});

test('successful Gaussbell name Enter aligns visible stock, new candles and both explicit frozen AI previews', async () => {
  const h = harness(); h.open('601138', '工业富联');
  h.waiting.kline[0].resolve({ code: '601138', rows: candles() }); await tick();
  h.codeEnter('高斯贝尔'); await tick();
  h.waiting.search.at(-1).resolve([{ code: '002848', name: '高斯贝尔' }]); await tick();
  assert.equal(h.waiting.kline.at(-1).args[0], '002848');
  assert.equal(h.frame, null);
  assert.equal(h.nodes.get('mk-chan-ask').disabled, true);
  const rows = candles(65, 40);
  h.waiting.kline.at(-1).resolve({ code: '002848', rows }); await tick();
  assert.equal(h.frame.context.code, '002848');
  assert.equal(h.frame.context.name, '高斯贝尔');
  assert.deepEqual(h.charts.at(-1).rows, rows);
  assert.match(h.charts.at(-1).options.name, /高斯贝尔/);
  assert.match(searchStatus(h), /002848/);
  assert.doesNotMatch(searchStatus(h), /601138/);
  const previewsBefore = h.emitted.filter(event => event.type === 'whale-chan-open').length;
  assert.equal(previewsBefore, 0, 'selecting a stock does not automatically open an AI request');
  h.fire('mk-chan-ask', 'click'); h.fire('mk-chan-trade', 'click');
  const previews = h.emitted.filter(event => event.type === 'whale-chan-open').map(event => event.detail.snapshot);
  assert.equal(previews.length, 2);
  for (const snapshot of previews) {
    assert.equal(snapshot.context.code, '002848');
    assert.equal(snapshot.context.name, '高斯贝尔');
    assert.equal(snapshot.context.evaluatedDate, rows.at(-2).date);
  }
  assert.equal(Object.hasOwn(previews[0].context, 'intent'), false);
  assert.equal(previews[1].context.intent, 'trade_scenarios');
  assert.equal(h.calls.includes('AI'), false);
});

test('dated pool badge waits for the matching quote and disappears when that quote contradicts a seal', async () => {
  const h = harness();
  const rows = candles(60);
  const day = rows.at(-1).date;
  h.context.api.emotion = async () => ({ date: day, pools: {
    ZT: { qdate: day.replaceAll('-', ''), pool: [{ code: '002848', price: 15.24, pct: 10.04, lbc: 1 }] },
    DT: { qdate: day.replaceAll('-', ''), pool: [] },
    ZB: { qdate: day.replaceAll('-', ''), pool: [] },
  } });
  h.open('002848', '高斯贝尔');
  h.waiting.kline[0].resolve({ code: '002848', rows }); await tick();
  assert.equal(h.nodes.get('mk-tags').innerHTML, '', 'K line alone is not a current seal');
  h.waiting.quote[0].resolve({ ...quote(15.24), code: '002848', pct: 10.04 }); await tick();
  assert.match(h.nodes.get('mk-tags').innerHTML, new RegExp(`${day} 涨停`));
  h.run('refreshQuote(container)');
  h.waiting.quote[1].resolve({ ...quote(14.73), code: '002848', pct: -3.35 }); await tick();
  assert.equal(h.nodes.get('mk-tags').innerHTML, '');
  assert.equal(h.marketState.quote.price, 14.73);
});

test('late emotion response for A cannot put its badge onto switched B', async () => {
  const h = harness();
  const rows = candles(60);
  const day = rows.at(-1).date;
  const pending = deferred();
  h.context.api.emotion = () => pending.promise;
  h.open('601138', '工业富联');
  h.waiting.quote[0].resolve({ ...quote(15.24), code: '601138', pct: 10.04 });
  h.waiting.kline[0].resolve({ code: '601138', rows }); await tick();
  h.open('002848', '高斯贝尔');
  h.waiting.quote[1].resolve({ ...quote(14.73), code: '002848', pct: -3.35 });
  h.waiting.kline[1].resolve({ code: '002848', rows }); await tick();
  pending.resolve({ date: day, pools: {
    ZT: { qdate: day.replaceAll('-', ''), pool: [{ code: '601138', price: 15.24, pct: 10.04 }] },
    DT: { qdate: day.replaceAll('-', ''), pool: [] },
    ZB: { qdate: day.replaceAll('-', ''), pool: [] },
  } });
  await tick();
  assert.equal(h.marketState.code, '002848');
  assert.equal(h.nodes.get('mk-tags').innerHTML, '');
});

test('failed quote keeps the retained price visible but blocks badges through a later K reload', async () => {
  const h = harness();
  const rows = candles(60);
  const day = rows.at(-1).date;
  h.context.api.emotion = async () => ({ date: day, pools: {
    ZT: { qdate: day.replaceAll('-', ''), pool: [{ code: '002848', price: 15.24, pct: 10.04 }] },
    DT: { qdate: day.replaceAll('-', ''), pool: [] },
    ZB: { qdate: day.replaceAll('-', ''), pool: [] },
  } });
  h.open('002848', '高斯贝尔');
  h.waiting.kline[0].resolve({ code: '002848', rows });
  h.waiting.quote[0].resolve({ ...quote(15.24), code: '002848', pct: 10.04 }); await tick();
  assert.match(h.nodes.get('mk-tags').innerHTML, /涨停/);

  h.run('refreshQuote(container)');
  h.waiting.quote[1].reject(new Error('temporarily offline')); await tick();
  assert.equal(h.marketState.quote.price, 15.24, 'the visible quote remains for context');
  assert.equal(h.nodes.get('mk-tags').innerHTML, '');
  h.run('reloadKline(container)');
  h.waiting.kline[1].resolve({ code: '002848', rows }); await tick();
  assert.equal(h.nodes.get('mk-tags').innerHTML, '', 'a fresh K cannot certify a stale retained quote');

  h.run('refreshQuote(container)');
  h.waiting.quote[2].resolve({ ...quote(15.24), code: '002848', pct: 10.04 }); await tick();
  assert.match(h.nodes.get('mk-tags').innerHTML, /涨停/, 'a new verified quote may restore the dated badge');
});
