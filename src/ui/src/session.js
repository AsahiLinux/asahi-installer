import { RpcClient, RpcError } from './rpc.js';

const TOKEN_KEY = 'asahi-installer-token';
const RETRY_DELAYS = [500, 1000, 2000, 4000, 8000];

export function createSession(url) {
  const rpc = new RpcClient(url);
  const events = new EventTarget();
  let token = null;
  let attempt = 0;
  let lastSeq = 0;
  let finished = false;
  let timer = null;
  let version = '';

  const emit = (type, detail) =>
    events.dispatchEvent(new CustomEvent(type, { detail }));
  const status = (state, reason) => emit('status', { state, reason });

  function storage(action, value) {
    try {
      if (action === 'get') return localStorage.getItem(TOKEN_KEY);
      if (action === 'set') localStorage.setItem(TOKEN_KEY, value);
      if (action === 'clear') localStorage.removeItem(TOKEN_KEY);
    } catch {
      // Storage may be unavailable; the token in memory is enough for now.
    }
    return null;
  }

  function log(entry) {
    if (entry.seq <= lastSeq) return;
    lastSeq = entry.seq;
    emit('log', entry);
  }

  rpc.addEventListener('notification', ({ detail }) => {
    if (detail.method === 'state') emit('state', detail.params);
    if (detail.method === 'log') log(detail.params);
  });

  rpc.addEventListener('close', ({ detail }) => {
    if (finished) return status('fatal', 'finished');
    switch (detail.code) {
      case 4001:
        return status('fatal', 'taken-over');
      case 4002:
        return status('fatal', 'bad-token');
      case 4004:
        return status('fatal', 'protocol');
      case 1000:
        return status('fatal', 'closed');
      default:
        return retry();
    }
  });

  function retry() {
    clearTimeout(timer);
    status('reconnecting');
    const delay = RETRY_DELAYS[Math.min(attempt, RETRY_DELAYS.length - 1)];
    attempt += 1;
    timer = setTimeout(open, delay);
  }

  async function open() {
    status(attempt ? 'reconnecting' : 'connecting');
    let hello;
    try {
      hello = await rpc.connect(token);
    } catch (error) {
      if (location.hash) history.replaceState(null, '', location.pathname + location.search);
      if (error instanceof RpcError) {
        storage('clear');
        return status('fatal', 'bad-token');
      }
      return retry();
    }
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    storage('set', token);
    attempt = 0;
    version = hello.serverVersion;
    try {
      const missed = await rpc.call('get_logs', { after: lastSeq });
      missed.entries.forEach(log);
    } catch {
      // Live log notifications will fill in anything that was missed.
    }
    status('open');
  }

  return {
    rpc,
    events,
    get version() {
      return version;
    },
    start() {
      token = location.hash.replace(/^#/, '') || storage('get');
      if (!token) return status('fatal', 'no-token');
      return open();
    },
    takeOver() {
      attempt = 0;
      return open();
    },
    markFinished(value = true) {
      finished = value;
    },
  };
}
