/* AdVault content-script core: background messaging, saved-state batching, board tree,
 * and the bridge from the MAIN-world hook. Platform scripts call AdVault.register(). */
(function () {
  'use strict';
  if (window.AdVault) return;

  const listeners = { hook: [] };
  const bars = new Map(); // key -> Set<bar>
  const status = new Map(); // key -> {saved, boardIds,...} | null
  const pending = new Set();
  let statusTimer = null;
  let tree = null;
  let treePromise = null;
  let session = null;
  let sessionVersion = 0;
  let statusVersion = 0;

  function send(type, data) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type, ...data }, (res) => {
          if (chrome.runtime.lastError) resolve({ error: chrome.runtime.lastError.message });
          else resolve(res || {});
        });
      } catch (e) { resolve({ error: 'Extension was updated. Reload this page.' }); }
    });
  }

  // ---- hook bridge (MAIN world -> here)
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__advault !== 'hook') return;
    for (const fn of listeners.hook) { try { fn(e.data.url, e.data.text); } catch (err) { console.debug('[AdVault]', err); } }
  });
  function onHook(fn) {
    listeners.hook.push(fn);
    if (listeners.hook.length === 1) window.postMessage({ __advault: 'ready' }, location.origin);
  }

  // ---- saved state
  function queueStatus(key) {
    if (status.has(key) || pending.has(key)) return;
    pending.add(key);
    if (!statusTimer) statusTimer = setTimeout(flushStatus, 350);
  }
  async function flushStatus() {
    statusTimer = null;
    const version = statusVersion;
    const keys = [...pending];
    pending.clear();
    // The status API accepts at most 300 keys and returns only saved ads.
    for (let i = 0; i < keys.length; i += 300) {
      const chunk = keys.slice(i, i + 300);
      const res = await send('status', { keys: chunk });
      if (version !== statusVersion) return;
      if (res.error) {
        if (res.signedOut) { setSession(null); return; }
        // Failed chunks stay unknown and may be retried on a later registration or session change.
        continue;
      }
      for (const k of chunk) setStatus(k, (res.status || {})[k] || null);
    }
  }
  function setStatus(key, st) {
    status.set(key, st);
    for (const b of bars.get(key) || []) b.update();
  }

  // ---- boards
  function getTree(force) {
    if (tree && !force) return Promise.resolve(tree);
    if (!treePromise || force) {
      treePromise = send('tree').then((res) => { treePromise = null; if (res.nodes) tree = res.nodes; return tree || []; });
    }
    return treePromise;
  }

  function setSession(s) {
    statusVersion++;
    status.clear();
    tree = null;
    session = s;
    for (const set of bars.values()) for (const b of set) b.update();
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'adUpdated') setStatus(msg.key, msg.status);
    if (msg.type === 'treeChanged') { tree = null; getTree(true); }
    if (msg.type === 'session') {
      sessionVersion++;
      setSession(msg.session);
      if (session) for (const k of bars.keys()) queueStatus(k);
    }
  });

  async function refreshSession() {
    const version = ++sessionVersion;
    const r = await send('session');
    if (version !== sessionVersion || r.error) return;
    const next = r.session || null;
    const changed = JSON.stringify(next) !== JSON.stringify(session);
    if (changed) {
      setSession(next);
      if (session) for (const k of bars.keys()) queueStatus(k);
    }
  }
  refreshSession();
  window.addEventListener('focus', refreshSession);

  /** Register a bar element for an ad key. */
  function register(key, bar) {
    if (!bars.has(key)) bars.set(key, new Set());
    bars.get(key).add(bar);
    queueStatus(key);
  }
  function unregister(key, bar) { const s = bars.get(key); if (s) s.delete(bar); }

  async function save(platform, key, payload, boardIds) {
    const res = await send('save', { platform, key, payload, boardIds, referer: location.href });
    if (res.status) setStatus(key, res.status);
    return res;
  }
  async function setBoards(key, add, remove) {
    const res = await send('updateBoards', { key, add, remove });
    if (res.status) setStatus(key, res.status);
    return res;
  }
  async function createBoard(name, parentId) {
    const res = await send('createBoard', { name, parentId });
    if (res.node) { tree = null; await getTree(true); }
    return res;
  }

  window.AdVault = {
    send, onHook, register, unregister, save, setBoards, createBoard, getTree,
    status: (k) => status.get(k),
    session: () => session,
    signIn: () => send('signIn'),
    lastBoards: () => send('getLastBoards').then((r) => r.boardIds || []),
  };
})();
