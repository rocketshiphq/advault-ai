/* AdVault service worker: session, API calls, and browser-side media fallback. */
import './config.js';

const C = globalThis.ADVAULT_CONFIG;
const SESSION_KEY = 'advaultSession';
const LAST_BOARDS_KEY = 'advaultLastBoards';
const UPLOAD_LIMIT = 31 * 1024 * 1024;
const WEB_BASES = [C.WEB_BASE, ...(C.WEB_ORIGINS || [])].filter(Boolean);
function fromAdVault(sender) {
  if (!sender.url || sender.frameId !== 0) return false;
  const url = new URL(sender.url);
  return WEB_BASES.some((base) => {
    const trusted = new URL(base);
    const prefix = trusted.pathname.replace(/\/$/, '');
    return url.origin === trusted.origin && (url.pathname === prefix || url.pathname.startsWith(prefix + '/'));
  });
}
function fromExtensionPopup(sender) {
  return sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL('popup/popup.html');
}
// Hosts the extension may fetch media from when the server could not (mirrors the server allowlist).
const MEDIA_HOSTS = ['fbcdn.net', 'cdninstagram.com', 'tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com', 'tiktokv.com', 'tiktok.com', 'byteimg.com', 'ibyteimg.com', 'pinimg.com', 'licdn.com', 'ytimg.com'];
const mediaHostOk = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && MEDIA_HOSTS.some((h) => x.hostname === h || x.hostname.endsWith('.' + h)); } catch (_) { return false; } };

// Keep the session away from content scripts: only the service worker and extension pages can read it.
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});

// ---------------------------------------------------------------- session

async function getSession() {
  const s = (await chrome.storage.local.get(SESSION_KEY))[SESSION_KEY];
  return s || null;
}

const sameCredentials = (a, b) => a?.idToken === b.idToken && a?.refreshToken === b.refreshToken;
const sessionChanged = () => ({ error: 'Your AdVault sign-in changed. Try again.' });
const signInRequired = () => ({ error: 'Sign in to AdVault first', signedOut: true });
let sessionUpdate = Promise.resolve();

function setSession(s, { expected, notify = true } = {}) {
  // Keep the credential check and storage write together when requests finish out of order.
  const update = sessionUpdate.then(async () => {
    if (expected && !sameCredentials(await getSession(), expected)) return false;
    if (s) await chrome.storage.local.set({ [SESSION_KEY]: s });
    else await chrome.storage.local.remove(SESSION_KEY);
    if (notify) await broadcast({ type: 'session', session: s ? publicSession(s) : null }).catch(() => {});
    return true;
  });
  sessionUpdate = update.catch(() => {});
  return update;
}

const publicSession = (s) => ({ email: s.email, name: s.name || '' });

function decodeJwt(t) {
  try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch (_) { return {}; }
}

async function refreshSession(s) {
  const r = await fetch(`https://securetoken.googleapis.com/v1/token?key=${C.FIREBASE_API_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(s.refreshToken)}`,
  });
  if (!r.ok) {
    if (![400, 401, 403].includes(r.status)) return { error: 'Could not refresh AdVault sign-in. Try again.' };
    return await setSession(null, { expected: s }) ? signInRequired() : sessionChanged();
  }
  const d = await r.json();
  const next = { ...s, idToken: d.id_token, refreshToken: d.refresh_token || s.refreshToken, expiresAt: Date.now() + Number(d.expires_in || 3600) * 1000 };
  if (!await setSession(next, { expected: s, notify: false })) return sessionChanged();
  return { session: next };
}

let refreshing = null;
async function requestSession() {
  await sessionUpdate;
  const s = await getSession();
  if (!s) return signInRequired();
  if (s.idToken && s.expiresAt - Date.now() > 120000) return { session: s };
  if (!refreshing || !sameCredentials(refreshing.session, s)) {
    const pending = { session: s };
    pending.result = refreshSession(s).finally(() => { if (refreshing === pending) refreshing = null; });
    refreshing = pending;
  }
  return refreshing.result;
}

async function acceptSession(incoming) {
  const claims = decodeJwt(incoming.idToken || '');
  const email = String(claims.email || '').toLowerCase();
  if (!claims.email_verified || !email.endsWith('@' + C.ALLOWED_DOMAIN)) return { ok: false, error: `Only @${C.ALLOWED_DOMAIN} accounts can use AdVault` };
  const s = { email, name: claims.name || '', uid: claims.user_id || claims.sub, idToken: incoming.idToken, refreshToken: incoming.refreshToken, expiresAt: (claims.exp || 0) * 1000 };
  await setSession(s);
  return { ok: true, email };
}

// ---------------------------------------------------------------- API

async function api(path, { method = 'GET', body, raw, contentType } = {}) {
  const auth = await requestSession();
  if (!auth.session) return auth;
  const headers = { Authorization: `Bearer ${auth.session.idToken}` };
  if (body !== undefined && !raw) headers['Content-Type'] = 'application/json';
  if (raw && contentType) headers['Content-Type'] = contentType;
  let r;
  try {
    r = await fetch(C.API_BASE + path, { method, headers, body: raw ? body : body !== undefined ? JSON.stringify(body) : undefined });
  } catch (e) {
    return { error: 'AdVault is unreachable. Check your connection and try again.' };
  }
  let d = {};
  try { d = await r.json(); } catch (_) { /* empty */ }
  if (r.status === 401) {
    if (!await setSession(null, { expected: auth.session })) return sessionChanged();
    return { error: 'Session expired. Sign in again.', signedOut: true };
  }
  if (!r.ok) return { error: d.error || `AdVault error ${r.status}` };
  return d;
}

function statusFromAd(ad) {
  return { saved: true, boardIds: ad.boardIds || [], savedByMe: !!ad.savedByMe, savedBy: (ad.savedBy || []).map((x) => x.email) };
}

async function broadcast(msg) {
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) chrome.tabs.sendMessage(t.id, msg).catch(() => {});
}

async function readUploadBlob(response) {
  if (!response.body) return null;
  if (Number(response.headers.get('content-length')) > UPLOAD_LIMIT) {
    await response.body.cancel();
    return null;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > UPLOAD_LIMIT) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return bytes ? new Blob(chunks, { type: response.headers.get('content-type') || '' }) : null;
}

/** The server could not fetch some files. Fetch them here from the browser and upload them. */
async function uploadFailed(key, failed, referer) {
  const notes = [];
  for (const f of failed || []) {
    let done = false;
    for (const src of (f.sources || []).filter(mediaHostOk)) {
      try {
        // Never send the user's cookies: media behind a login must not become viewable through share links.
        const r = await fetch(src, { credentials: 'omit' });
        if (!r.ok) continue;
        const blob = await readUploadBlob(r);
        if (!blob) continue;
        const res = await api(`/api/ads/${key}/media/${f.id}`, { method: 'POST', body: blob, raw: true, contentType: blob.type || 'application/octet-stream' });
        if (!res.error) { done = true; break; }
      } catch (_) { /* try next */ }
    }
    if (!done) notes.push(f.id);
  }
  return notes;
}

async function handle(msg, sender) {
  switch (msg.type) {
    case 'session': {
      const s = await getSession();
      return { session: s ? publicSession(s) : null };
    }
    case 'setSession':
      if (!fromAdVault(sender)) return { ok: false, error: 'Wrong origin' };
      return acceptSession(msg.session || {});
    case 'signOut':
      if (!fromAdVault(sender) && !fromExtensionPopup(sender)) return { ok: false, error: 'Wrong origin' };
      await setSession(null);
      return { ok: true };
    case 'signIn':
      await chrome.tabs.create({ url: `${C.WEB_BASE}/?connect=extension` });
      return { ok: true };
    case 'status': {
      const d = await api('/api/ads/status', { method: 'POST', body: { keys: msg.keys || [] } });
      return d;
    }
    case 'tree':
      return api('/api/tree');
    case 'createBoard': {
      const d = await api('/api/nodes', { method: 'POST', body: { type: 'board', name: msg.name, parentId: msg.parentId || null } });
      if (d.node) broadcast({ type: 'treeChanged' });
      return d;
    }
    case 'getLastBoards':
      return { boardIds: (await chrome.storage.local.get(LAST_BOARDS_KEY))[LAST_BOARDS_KEY] || [] };
    case 'save': {
      await chrome.storage.local.set({ [LAST_BOARDS_KEY]: msg.boardIds || [] });
      const d = await api('/api/ads/save', { method: 'POST', body: { platform: msg.platform, payload: msg.payload, boardIds: msg.boardIds || [], referer: msg.referer } });
      if (d.error) return d;
      let note = '';
      if (d.failed && d.failed.length) {
        const left = await uploadFailed(d.key, d.failed, msg.referer);
        note = left.length ? `Saved, but ${left.length} file(s) could not be copied` : '';
      }
      const st = statusFromAd(d.ad);
      broadcast({ type: 'adUpdated', key: d.key, status: st });
      return { status: st, created: d.created, note };
    }
    case 'updateBoards': {
      const d = await api(`/api/ads/${msg.key}`, { method: 'PATCH', body: { addBoards: msg.add || [], removeBoards: msg.remove || [] } });
      if (d.error) return d;
      const st = statusFromAd(d.ad);
      broadcast({ type: 'adUpdated', key: msg.key, status: st });
      if ((msg.add || []).length) await chrome.storage.local.set({ [LAST_BOARDS_KEY]: st.boardIds });
      return { status: st };
    }
    default:
      return { error: 'Unknown message' };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  handle(msg, sender).then(sendResponse, (e) => sendResponse({ error: String(e && e.message || e) }));
  return true;
});

chrome.runtime.onInstalled.addListener(async (d) => {
  if (d.reason === 'install' && !(await getSession())) chrome.tabs.create({ url: `${C.WEB_BASE}/?connect=extension` });
});

