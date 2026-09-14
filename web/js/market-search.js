/* Search lifecycle only: no DOM, quotes, model calls, or trading actions. */

const CODE = /^(?:\d{6}|BK\d{4})$/i;
const cleanCode = value => String(value ?? '').trim().toUpperCase();

function orderedHits(value, query, limit) {
  if (!Array.isArray(value)) throw new TypeError('Invalid search response');
  const unique = new Map();
  for (const item of value) {
    const code = cleanCode(item?.code);
    if (!CODE.test(code)) continue;
    const name = String(item?.name ?? '').trim() || code;
    if (!unique.has(code) || unique.get(code).name === code) unique.set(code, { code, name });
  }
  const exactCode = cleanCode(query);
  const rank = hit => hit.code === exactCode ? 0 : hit.name === query ? 1 : 2;
  return [...unique.values()].sort((a, b) => rank(a) - rank(b)).slice(0, limit);
}

/**
 * Injectable, latest-intent-wins symbol picker.
 *
 * search(query) -> Promise<Array<{code, name}>> (an array is also accepted).
 * load(code, name, {selectionId, source}) is called immediately on a selection.
 * render({query, hits, activeIndex, open, status, message, selection}) owns DOM
 * escaping, listbox/combobox ARIA, and clearing the input after a selection.
 * Do not feed render updates back into input(). Every actual input event must
 * call input(value), including clear; Escape/outside/page hide call cancel().
 * Route external selections through choose({code, name}) too, or cancel before
 * loading them, so an earlier name Enter cannot subsequently change the symbol.
 *
 * Optional onName(code, name, {selectionId}) enriches a code-only selection
 * without another load. Only an exact returned code with a real non-code name
 * is accepted, and only while that selection's intent is still current. The
 * callback must synchronously update naming metadata, not reload or change the
 * symbol, dates, period, adjustment, or chart position. The host must also keep
 * in-flight K-line/context captures from restoring the old fallback name.
 * Cancellation, new input/selection, and destroy suppress late enrichment.
 * Search/enrichment failures never substitute a guessed name or another code.
 */
export function createMarketSearchController({
  search, load, render = () => {}, onName,
  debounceMs = 260, maxResults = 12,
  setTimer = setTimeout, clearTimer = clearTimeout,
} = {}) {
  if (typeof search !== 'function' || typeof load !== 'function') {
    throw new TypeError('search and load callbacks are required');
  }
  const limit = Number.isInteger(maxResults) ? Math.max(1, Math.min(50, maxResults)) : 12;
  let revision = 0, timer = null, pending = null, disposed = false;
  let selected = null, explicitActive = false;
  let view = { query: '', hits: [], activeIndex: -1, open: false, status: 'idle', message: '' };

  function getState() {
    return { ...view, hits: view.hits.map(hit => ({ ...hit })), selection: selected && { ...selected } };
  }

  function publish(patch) {
    if (disposed) return;
    view = { ...view, ...patch };
    render(getState());
  }

  function invalidate() {
    ++revision; // Invalidate at intent time, not at the delayed request start.
    if (timer !== null) clearTimer(timer);
    timer = null;
    pending = null;
    explicitActive = false;
    return revision;
  }

  function current(id) { return !disposed && id === revision; }

  function cancel(reason = 'dismiss') {
    if (disposed) return;
    invalidate();
    publish({ query: reason === 'clear' ? '' : view.query,
      hits: [], activeIndex: -1, open: false, status: 'idle', message: '' });
  }

  function fail(message) {
    publish({ hits: [], activeIndex: -1, open: true, status: 'error', message });
  }

  function enrichName(hit, id, existingResult) {
    if (typeof onName !== 'function' || hit.name !== hit.code) return;
    const result = existingResult || Promise.resolve().then(() => search(hit.code));
    void result.then(rows => {
      if (!current(id) || selected?.selectionId !== id) return;
      const exact = orderedHits(rows, hit.code, limit).find(row => row.code === hit.code && row.name !== row.code);
      if (!exact) return;
      selected = { ...selected, name: exact.name };
      onName(exact.code, exact.name, { selectionId: id });
    }).catch(() => { /* A failed name lookup leaves the honest code fallback. */ });
  }

  function choose(value, { source = 'selection' } = {}) {
    if (disposed) return null;
    const raw = typeof value === 'number' ? view.hits[value] : value;
    const code = cleanCode(raw?.code);
    if (!CODE.test(code)) return null;
    const hit = { code, name: String(raw?.name ?? '').trim() || code };
    const existingResult = pending && cleanCode(pending.query) === code ? pending.result : null;
    const id = invalidate();
    selected = { ...hit, selectionId: id };
    publish({ query: '', hits: [], activeIndex: -1, open: false, status: 'idle', message: '' });
    try {
      // Invoke before starting/awaiting the optional name lookup.
      const loading = load(hit.code, hit.name, { selectionId: id, source });
      void Promise.resolve(loading).catch(() => {
        if (current(id)) fail('标的加载失败，请重新选择或重试');
      });
    } catch {
      if (current(id)) fail('标的加载失败，请重新选择或重试');
      return hit;
    }
    enrichName(hit, id, existingResult);
    return hit;
  }

  function ambiguous(hits, query) {
    return !CODE.test(query) && hits.filter(hit => hit.name === query).length > 1;
  }

  function showHits(hits, sameName) {
    publish({ hits, activeIndex: hits.length && !sameName ? 0 : -1,
      open: true, status: hits.length ? 'results' : 'empty',
      message: !hits.length ? '未找到匹配标的，请检查代码或名称'
        : sameName ? '有多个同名标的，请按代码选择' : '' });
  }

  function startSearch(query, id, selectOnResolve = false) {
    if (!current(id)) return Promise.resolve(null);
    publish({ hits: [], activeIndex: -1, open: true, status: 'loading', message: '正在搜索…' });
    const job = { query, id, selectOnResolve, result: Promise.resolve().then(() => search(query)) };
    pending = job;
    job.done = job.result.then(rows => {
      if (!current(id) || pending !== job) return null;
      pending = null;
      const allHits = orderedHits(rows, query, Number.MAX_SAFE_INTEGER);
      const sameName = ambiguous(allHits, query);
      const hits = allHits.slice(0, limit);
      if (job.selectOnResolve && hits.length && !sameName) {
        return choose(hits[0], { source: 'name-enter' });
      }
      showHits(hits, sameName);
      return null;
    }).catch(() => {
      if (current(id)) {
        pending = null;
        fail('搜索暂不可用，请稍后重试');
      }
      return null;
    });
    return job.done;
  }

  function input(value) {
    if (disposed) return;
    const query = String(value ?? '').trim();
    const id = invalidate();
    publish({ query, hits: [], activeIndex: -1, open: Boolean(query),
      status: query ? 'debouncing' : 'idle', message: query ? '正在搜索…' : '' });
    if (!query) return;
    timer = setTimer(() => {
      if (!current(id)) return;
      timer = null;
      void startSearch(query, id);
    }, debounceMs);
  }

  function submit() {
    if (disposed || !view.query) return Promise.resolve(null);
    const query = view.query;
    const code = cleanCode(query);
    if (CODE.test(query)) {
      // A service's fuzzy/same-name first hit must not override an exact code.
      // An explicit arrow-key choice is intentional and may select another hit.
      const hit = explicitActive ? view.hits[view.activeIndex]
        : view.hits.find(row => row.code === code);
      return Promise.resolve(choose(hit || { code, name: code }, { source: 'code-enter' }));
    }
    if (view.hits.length) {
      if (view.activeIndex < 0) return Promise.resolve(null);
      return Promise.resolve(choose(view.hits[view.activeIndex], { source: 'name-enter' }));
    }
    if (pending?.query === query && current(pending.id)) {
      pending.selectOnResolve = true; // Reuse, rather than race a second lookup.
      return pending.done;
    }
    return startSearch(query, invalidate(), true);
  }

  function keydown(event) {
    if (disposed) return false;
    const key = typeof event === 'string' ? event : event?.key;
    if (typeof event === 'object' && (event.isComposing || event.keyCode === 229)) return false;
    let handled = true;
    if (key === 'Escape') cancel();
    else if (key === 'Enter') void submit();
    else if ((key === 'ArrowDown' || key === 'ArrowUp') && view.open && view.hits.length) {
      const size = view.hits.length;
      const next = view.activeIndex < 0 ? (key === 'ArrowDown' ? 0 : size - 1)
        : (view.activeIndex + (key === 'ArrowDown' ? 1 : -1) + size) % size;
      explicitActive = true;
      publish({ activeIndex: next, message: '' });
    } else handled = false;
    if (handled && typeof event === 'object') event.preventDefault?.();
    return handled;
  }

  function destroy() {
    if (disposed) return;
    cancel('clear');
    disposed = true;
  }

  return { input, submit, keydown, choose, cancel, destroy, getState };
}
