// Frozen Chan requests have their own bridge. No current-page context is added.
const VERSION = 'chan-harness-v2';
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{16,100}$/.test(value);
const size = value => new TextEncoder().encode(value).length;

export function createChanHarnessBridge({ host, parent, origin, makeId = () => crypto.randomUUID(),
  setTimer = setTimeout, clearTimer = clearTimeout }) {
  const pending = new Map(), issued = new Set(), sessions = new Set();
  let disposed = false;
  const connected = Boolean(parent && host && parent !== host && /^http:\/\/(127\.0\.0\.1|localhost):3080$/.test(origin));
  const unavailable = '未连接 DeepSeek Harness，请从深脉桌面 App 打开；不会改用独立模型接口。';
  const finish = (id, value) => {
    const waiting = pending.get(id);
    if (!waiting) return;
    pending.delete(id); clearTimer(waiting.timer); waiting.resolve(value);
  };
  const receive = event => {
    if (!connected || event.source !== parent || event.origin !== origin) return;
    const data = event.data, waiting = pending.get(data?.requestId);
    if (!waiting || data.version !== 1) return;
    if (waiting.snapshotId && data.snapshotId !== waiting.snapshotId) return;
    if (data.type === 'dp-chan-progress' && waiting.responseType === 'dp-chan-generate-result') {
      if (typeof data.sessionId === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(data.sessionId)) {
        waiting.sessionId = data.sessionId; sessions.add(data.sessionId);
      }
      return;
    }
    if (data.type !== waiting.responseType) return;
    if (waiting.responseType === 'dp-chan-status-result') {
      finish(data.requestId, { connected: true, ready: data.ready === true && data.revision === VERSION,
        transport: 'harness', revision: VERSION, label: 'DeepSeek Harness',
        error: typeof data.error === 'string' ? data.error.slice(0, 500) : '' });
      return;
    }
    const sessionId = typeof data.sessionId === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(data.sessionId) ? data.sessionId : (waiting.sessionId || '');
    if (sessionId) sessions.add(sessionId);
    const reply = typeof data.reply === 'string' && size(data.reply) <= 48000 ? data.reply : '';
    finish(data.requestId, { ok: data.ok === true && Boolean(reply) && Boolean(sessionId), reply,
      sessionId, model: typeof data.model === 'string' ? data.model.slice(0, 160) : 'Harness',
      error: typeof data.error === 'string' ? data.error.slice(0, 500) : 'Harness 未返回可回填的解释。' });
  };
  host?.addEventListener('message', receive);
  const request = (message, responseType, timeout) => new Promise(resolve => {
    const timer = setTimer(() => finish(message.requestId, { ok: false, connected: false, ready: false,
      sessionId: pending.get(message.requestId)?.sessionId || '',
      error: '等待 Harness 响应超时；会话可能仍在运行，不会自动重复发送。' }), timeout);
    pending.set(message.requestId, { resolve, timer, responseType, snapshotId: message.snapshotId });
    try { parent.postMessage(message, origin); }
    catch { finish(message.requestId, { ok: false, connected: false, ready: false, error: unavailable }); }
  });
  return {
    status() {
      if (!connected || disposed) return Promise.resolve({ connected: false, ready: false, transport: 'harness', revision: VERSION, error: unavailable });
      return request({ type: 'dp-chan-status', version: 1, requestId: makeId() }, 'dp-chan-status-result', 5000);
    },
    generate({ requestId, prompt, snapshotId }) {
      if (!connected || disposed) return Promise.resolve({ ok: false, error: unavailable });
      if (!validId(requestId) || typeof prompt !== 'string' || !prompt.trim() || size(prompt) > 64000
        || typeof snapshotId !== 'string' || !/^[a-f0-9]{64}$/.test(snapshotId)) {
        return Promise.resolve({ ok: false, error: '结构请求无效，未发送到 Harness。' });
      }
      if (issued.has(requestId) || issued.size >= 64) return Promise.resolve({ ok: false, error: '该请求已发送或本页请求过多；没有追加调用。' });
      issued.add(requestId);
      return request({ type: 'dp-chan-generate', version: 1, confirmed: true, requestId, prompt, snapshotId },
        'dp-chan-generate-result', 190000);
    },
    open(sessionId) {
      if (!connected || disposed || !sessions.has(sessionId)) return false;
      try { parent.postMessage({ type: 'dp-chan-open', version: 1, sessionId }, origin); }
      catch { return false; }
      return true;
    },
    dispose() {
      disposed = true;
      host?.removeEventListener('message', receive);
      for (const id of [...pending.keys()]) finish(id, { ok: false, sessionId: pending.get(id)?.sessionId || '',
        error: '解释面板已卸载；已发送的 Harness 会话可能仍在运行。' });
    },
  };
}

let active;
function bridge() {
  if (!active) {
    let origin = '';
    try { origin = new URL(document.referrer || location.href).origin; } catch { /* No valid parent URL: fail closed. */ }
    active = createChanHarnessBridge({ host: window, parent: window.parent, origin });
    window.addEventListener('pagehide', () => { active?.dispose(); active = undefined; }, { once: true });
  }
  return active;
}
export const readChanHarnessStatus = () => bridge().status();
export const generateChanWithHarness = payload => bridge().generate(payload);
export const openChanHarnessSession = sessionId => bridge().open(sessionId);
