// AdVault web app: library grid, folders/boards, filters, detail view, share links.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, onIdTokenChanged, signOut } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';

import { displayCopy, hasProductTemplate } from './ad-copy.mjs';
// Written by scripts/organization.py render from the organization configuration.
import { organization as ORG } from './organization.mjs';

let authRedirecting = false;

const DOMAIN = ORG.allowedEmailDomain;
const ORG_NAME = ORG.organizationName;
// Where people open the library; share links point here.
const WEB_BASE = (ORG.webBaseURL || location.origin).replace(/\/$/, '');
const EXTENSION_URL = ORG.extensionInstallURL || '/downloads/advault-extension.zip';
let MOUNT = '';
const appPath = (path) => MOUNT + path;
const shareUrl = (path) => WEB_BASE + path;
const fb = initializeApp(ORG.firebase);
const auth = getAuth(fb);
window.__advault = { auth }; // used by automated tests to sign in a disposable test account

// ------------------------------------------------------------------ helpers
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
// Only http(s) links are ever put into href (stored data could carry javascript: URLs).
const safeHref = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '#');
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const fmtDate = (s) => { if (!s) return ''; const d = new Date(s.length === 10 ? s + 'T00:00:00Z' : s); return isNaN(d) ? s : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: s.length === 10 ? 'UTC' : undefined }); };
const PLATFORM = { meta: 'Meta', tiktok: 'TikTok Ads', tiktok_organic: 'TikTok', instagram: 'Instagram', pinterest: 'Pinterest', linkedin: 'LinkedIn', youtube: 'YouTube', manual: 'Manual upload' };
const FORMAT = { video: 'Video', image: 'Image', carousel: 'Carousel', text: 'Text', dco: 'DCO' };
const ICON = {
  search: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
  dots: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  star: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/></svg>',
  starOn: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/></svg>',
  play: '<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
  dl: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 4v11m0 0l-4-4m4 4l4-4M5 20h14"/></svg>',
  link: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
  plus: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  folder: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  board: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M4 10h16m-9 0v10"/></svg>',
  menu: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h16"/></svg>',
  chevron: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
};

function toast(msg) {
  const t = h(`<div class="toast" role="status">${esc(msg)}</div>`);
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2600);
}


async function api(path, { method = 'GET', body, auth: needAuth = true, cache, onVerified } = {}) {
  const headers = {};
  const credential = needAuth ? await auth.currentUser?.getIdTokenResult() : null;
  if (needAuth && !credential) throw new Error('Sign in required.');
  if (credential) headers.Authorization = `Bearer ${credential.token}`;
  const multipart = body instanceof FormData;
  if (body !== undefined && !multipart) headers['Content-Type'] = 'application/json';
  const r = await fetch(appPath(path), { method, headers, cache, body: multipart ? body : JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    throw Object.assign(new Error(d.error || `Error ${r.status}`), { status: r.status });
  }
  onVerified?.(credential);
  return d;
}

async function download(url, name) {
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(r.status);
    const b = await r.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  } catch (_) {
    window.open(url, '_blank', 'noopener');
  }
}

function copy(text, msg = 'Link copied') {
  navigator.clipboard.writeText(text).then(() => toast(msg), () => prompt('Copy this link', text));
}

const extOf = (m) => ({ 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' }[m.contentType] || 'bin');
const fileName = (ad, m) => `${(ad.brand.name || ad.platform).replace(/[^\w.-]+/g, '_').slice(0, 40)}_${ad.adId}_${m.id}.${extOf(m)}`;

/** Visual slides for an ad: one per video/image (carousel cards in order). */
function slides(ad) {
  return (ad.media || []).filter((m) => (m.kind === 'video' || m.kind === 'image') && m.status === 'hosted');
}

// ------------------------------------------------------------------ state
const S = {
  user: null, nodes: [], view: 'lib', tab: 'team', board: null, q: '',
  f: { brand: [], format: [], platform: [], status: '', savedBy: [], from: '', to: '' },
  items: [], total: 0, next: 0, facets: {}, loading: false, pageFailed: false, reqId: 0, treeRequest: 0, treeCountsRequest: 0,
  open: new Set(JSON.parse(localStorage.getItem('advault.open') || '[]')),
  treeQ: '',
};
const nodeById = (id) => S.nodes.find((n) => n.id === id);
const boardName = (id) => (nodeById(id) || {}).name || 'Deleted board';
const saveOpen = () => { try { localStorage.setItem('advault.open', JSON.stringify([...S.open])); } catch (_) { /* ignore */ } };

// ------------------------------------------------------------------ routing
function route() {
  const p = location.pathname.slice(MOUNT.length);
  let m;
  if ((m = p.match(/^\/s\/([A-Za-z0-9_-]{16,64})$/))) return { name: 'share', token: m[1] };
  if ((m = p.match(/^\/board\/([A-Za-z0-9_-]+)$/))) return { name: 'lib', board: m[1] };
  if ((m = p.match(/^\/ad\/([a-z_]+_[A-Za-z0-9_-]+)$/))) return { name: 'lib', ad: m[1], board: history.state?.board || null };
  return { name: 'lib' };
}
function go(path, replace, state = {}) {
  path = appPath(path);
  if (location.pathname + location.search === path) return;
  history[replace ? 'replaceState' : 'pushState'](state, '', path);
}
window.addEventListener('popstate', () => {
  const r = route();
  if (r.name === 'share' || !$('#libraryTop')) return location.reload();
  closeModal(true);
  closePops();
  $('.discover-dialog[open]')?.close();
  if (r.name !== S.view || (r.board || null) !== S.board) showView(r);
  if (r.ad) openDetail(r.ad, true);
});

// ------------------------------------------------------------------ boot


function clearLibrarySession() {
  S.user = null;
  S.reqId++;
  S.treeRequest++;
  S.treeCountsRequest++;
  Object.assign(S, { nodes: [], items: [], total: 0, next: null, facets: {}, loading: false, pageFailed: false,
    tab: 'team', q: '', treeQ: '', f: { brand: [], format: [], platform: [], status: '', savedBy: [], from: '', to: '' } });
  closeModal(true);
  closePops();
  $('#app').replaceChildren();
}

async function boot() {
  const initial = route();
  if (initial.name === 'share') return renderShare(initial.token);
  if (initial.ad) {
    await auth.authStateReady();
    if (!DOMAIN || !auth.currentUser || !auth.currentUser.emailVerified || !auth.currentUser.email?.toLowerCase().endsWith('@' + DOMAIN)) {
      return renderSharedAd(initial.ad);
    }
  }
  let authChange = 0;
  let activeRefreshToken;
  onIdTokenChanged(auth, async (user) => {
    const change = ++authChange;
    if (!user) {
      let notifyExtension = true;
      if (notifyExtension) postToExtension({ type:'signout' });
      clearLibrarySession();
      if (route().ad) return renderSharedAd(route().ad);
      return renderSignIn();
    }
    const email = (user.email || '').toLowerCase();
    if (!DOMAIN || !user.emailVerified || !email.endsWith('@' + DOMAIN)) {
      clearLibrarySession();
      authRedirecting = true;
      await signOut(auth);
      authRedirecting = false;
      return renderSignIn(`Only verified @${DOMAIN} accounts can use AdVault.`);
    }
    if (S.user && (S.user.uid !== user.uid || S.user.email !== email || activeRefreshToken !== user.refreshToken)) {
      clearLibrarySession();
    }
    let initialPage;
    const first = !S.user;
    S.user = {uid:user.uid,email,name:user.displayName || email,photo:user.photoURL || ''};
    activeRefreshToken = user.refreshToken;
    shareSessionWithExtension(user);
    if (first) startApp(initialPage);
  });
}
boot();

// ---------- extension session hand-off
function postToExtension(msg) { window.postMessage({ source: 'advault-web', ...msg }, location.origin); }
async function shareSessionWithExtension(user) {
  postToExtension({ type: 'session', session: { idToken: await user.getIdToken(), refreshToken: user.refreshToken } });
}
window.addEventListener('message', (e) => {
  if (e.source !== window || e.origin !== location.origin || !e.data || e.data.source !== 'advault-ext') return;
  if (e.data.type === 'session-ack' && e.data.ok && new URLSearchParams(location.search).get('connect') === 'extension') {
    toast(`Extension connected as ${e.data.email}. You can close this tab.`);
    history.replaceState({}, '', location.pathname);
  }
  if (e.data.type === 'pong' && S.user && auth.currentUser) shareSessionWithExtension(auth.currentUser);
});

function renderAccessScreen(title, message, action = '', error = '') {
  $('.discover-dialog[open]')?.close();
  $('#app').innerHTML = `<main class="signin"><div class="box">
    <img src="${appPath('/favicon.png')}" width="52" height="52" alt="">
    <h1>${esc(title)}</h1>
    <p>${esc(message)}</p>
    ${action}
    ${error ? `<div class="err" role="alert">${esc(error)}</div>` : ''}
  </div></main>`;
}

function renderSignIn(err) {
  renderAccessScreen('AdVault', `Sign in with your ${ORG_NAME || 'company'} Google account to open the creative library.`,
    '<button class="gbtn" id="g">Sign in with Google</button>', err);
  $('#g').onclick = async () => {
    const p = new GoogleAuthProvider();
    p.setCustomParameters({ hd: DOMAIN, prompt: 'select_account' });
    try { await signInWithPopup(auth, p); } catch (e) { if (e.code !== 'auth/popup-closed-by-user') renderSignIn(e.message); }
  };
}

// ------------------------------------------------------------------ app shell
function workspaceRail() {
  return '';
}

async function startApp(initialPage) {
  const r = route();
  S.view = r.name;
  S.board = r.board || null;
  $('#app').innerHTML = `<div class="shell">
    ${workspaceRail()}
    <button class="side-backdrop" id="sideBackdrop" aria-label="Close navigation" tabindex="-1" hidden></button>
    <aside class="side" id="side" aria-label="AdVault navigation">
      <div class="brand"><img src="${appPath('/favicon.png')}" alt=""><span>AdVault<small>${esc(ORG_NAME)}</small></span></div>
      <button class="node allads" id="all" type="button"><span class="tw">${ICON.board}</span><span class="nm">All saved ads</span></button>
      <div class="section"><span>Boards</span><div class="section-actions">
        <button class="icon-btn" title="New board" id="newBoard">${ICON.plus}</button>
        <button class="icon-btn" title="New folder" id="newFolder">${ICON.folder}</button>
      </div></div>
      <div class="tree-search">${ICON.search}<input class="search" id="treeQ" type="search" placeholder="Search boards" aria-label="Search boards"></div>
      <div class="tree" id="tree"></div>
      <div class="foot">
        <a class="extension-link" href="${esc(EXTENSION_URL)}">Get the Chrome extension <span aria-hidden="true">↗</span></a>
        <div class="me">${S.user.photo ? `<img src="${esc(S.user.photo)}" alt="">` : ''}<span title="${esc(S.user.email)}">${esc(S.user.email)}</span></div>
        <button class="linkbtn" id="out">Sign out</button>
      </div>
    </aside>
    <main class="main">
      <header class="top" id="libraryTop">
        <div class="toolbar">
          <button class="btn menu-toggle" id="menuToggle" aria-label="Open navigation" aria-expanded="false" aria-controls="side">${ICON.menu}</button>
          <div class="heading" id="heading"></div>
          <button class="btn primary" id="uploadAd">${ICON.plus} Upload ads</button>
        </div>
        <div class="row">
          <div class="tabs" id="tabs" role="group" aria-label="Ad scope">
            <button data-t="my"><span class="tab-wide">My Inspirations</span><span class="tab-compact">My ads</span></button>
            <button data-t="team"><span class="tab-wide">Team Inspirations</span><span class="tab-compact">Team ads</span></button>
            <button data-t="fav">Favourites</button>
          </div>
          <div class="q">${ICON.search}<input id="q" type="search" placeholder="Search brands, ad copy or transcripts" aria-label="Search ads"></div>
        </div>
        <div class="chips" id="chips"></div>
      </header>
      <div class="scroller" id="scroller"><div class="grid" id="grid"></div><div class="loading" id="loading"></div><div class="sentinel" id="sentinel"></div></div>
    </main>
  </div>`;
  $('#out').onclick = async () => {
    authRedirecting = true;
    try {
      await signOut(auth);
      authRedirecting = false;
      renderSignIn();
    } catch (error) {
      authRedirecting = false;
      return toast(error.message);
    }
  };
  $('#menuToggle').onclick = () => setBoardDrawer(!$('#side').classList.contains('open'));
  $('#sideBackdrop').onclick = () => setBoardDrawer(false);
  $('#all').onclick = () => selectBoard(null);
  $('#newBoard').onclick = () => createNode('board', null);
  $('#newFolder').onclick = () => createNode('folder', null);
  $('#uploadAd').onclick = uploadDialog;
  $('#treeQ').oninput = (e) => { S.treeQ = e.target.value.trim().toLowerCase(); renderTree(); };
  $('#tabs').onclick = (e) => { const t = e.target.closest('button'); if (t) { S.tab = t.dataset.t; renderTabs(); reload(); } };
  $('#q').oninput = debounce((e) => { S.q = e.target.value; reload(); }, 300);
  const sentinel = $('#sentinel');
  new IntersectionObserver((es, observer) => {
    if (sentinel !== $('#sentinel')) return observer.disconnect();
    if (es[0].isIntersecting) loadMore();
  }, { root: $('#scroller'), rootMargin: '600px' }).observe(sentinel);
  renderTabs();
  const initialDetailRequest = detailRequest;
  const firstPageLoad = showView(r, initialPage);
  await loadInitialTree(firstPageLoad, () => {
    if (r.ad && initialDetailRequest === detailRequest && route().ad === r.ad) openDetail(r.ad, true);
  });
}

function setBoardDrawer(open) {
  const side = $('#side');
  if (!side || side.classList.contains('open') === open) return;
  side.classList.toggle('open', open);
  $('#sideBackdrop').hidden = !open;
  document.querySelectorAll('.menu-toggle').forEach((toggle) => toggle.setAttribute('aria-expanded', String(open)));
  const discover = S.view === 'discover';
  (open ? $(discover ? '#discoverNav' : '#all') : $(discover ? '#discoverMenuToggle' : '#menuToggle')).focus();
}

function renderTabs() {
  for (const b of $('#tabs').children) {
    const active = b.dataset.t === S.tab;
    b.classList.toggle('on', active);
    b.setAttribute('aria-pressed', String(active));
  }
}

// ------------------------------------------------------------------ tree
async function loadTree({ deferCounts = false } = {}) {
  const request = ++S.treeRequest;
  S.treeCountsRequest += 1;
  try {
    const result = await api(`/api/tree${deferCounts ? '?deferCounts=1' : ''}`);
    if (request !== S.treeRequest) return;
    S.nodes = result.nodes;
  } catch (e) {
    if (request !== S.treeRequest) return;
    toast(e.message);
  }
  renderTree();
  renderHeading();
}

async function loadFreshTreeCounts() {
  const request = ++S.treeCountsRequest;
  const tree = S.nodes;
  const ids = tree.filter((node) => node.type === 'board').map((node) => node.id);
  if (!ids.length) return;
  try {
    const counts = {};
    for (let offset = 0; offset < ids.length; offset += 100) {
      const batch = ids.slice(offset, offset + 100);
      const query = batch.map((id) => `id=${encodeURIComponent(id)}`).join('&');
      Object.assign(counts, (await api(`/api/tree?view=counts&${query}`)).counts);
      if (request !== S.treeCountsRequest || tree !== S.nodes) return;
    }
    S.nodes = tree.map((node) => node.type === 'board' ? { ...node, count: counts[node.id] || 0 } : node);
    renderTree();
  } catch (e) { if (request === S.treeCountsRequest && tree === S.nodes) toast(e.message); }
}

async function loadInitialTree(firstPageLoad, onTreeReady = () => {}) {
  const tree = $('#tree');
  await loadTree({ deferCounts: true });
  if (tree !== $('#tree')) return;
  onTreeReady();
  await firstPageLoad;
  if (tree === $('#tree')) loadFreshTreeCounts();
}

function children(pid) { return S.nodes.filter((n) => (n.parentId || null) === pid).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name)); }

function treeMatches(n) {
  if (!S.treeQ) return true;
  if (n.name.toLowerCase().includes(S.treeQ)) return true;
  return n.type === 'folder' && children(n.id).some(treeMatches);
}

function renderTree() {
  const el = $('#tree');
  if (!el) return;
  const focused = el.contains(document.activeElement) && document.activeElement.closest('.node')?.dataset.id;
  const focusTarget = document.activeElement?.dataset?.a;
  const allAds = S.view === 'lib' && !S.board;
  $('#all').classList.toggle('sel', allAds);
  $('#all').setAttribute('aria-current', allAds ? 'page' : 'false');
  const discover = $('#discoverNav');
  discover?.classList.toggle('sel', S.view === 'discover');
  discover?.setAttribute('aria-current', S.view === 'discover' ? 'page' : 'false');
  el.innerHTML = '';
  const walk = (pid, depth) => {
    for (const n of children(pid)) {
      if (!treeMatches(n)) continue;
      const open = S.treeQ || S.open.has(n.id);
      const row = h(`<div class="node ${S.board === n.id ? 'sel' : ''}" draggable="true" data-id="${n.id}" style="padding-left:${8 + depth * 16}px">
        <span class="tw">${n.type === 'folder' ? `<span class="tree-folder ${open ? 'expanded' : ''}">${ICON.chevron}${ICON.folder}</span>` : ICON.board}</span>
        <button class="nm" type="button" title="${esc(n.name)}" ${n.type === 'folder' ? `aria-expanded="${!!open}"` : S.board === n.id ? 'aria-current="page"' : ''}>${esc(n.name)}</button>
        ${n.type === 'board' ? `<span class="ct">${n.count == null ? '…' : n.count}</span>` : ''}
        <span class="acts">${n.type === 'folder' ? `<button title="New board in folder" data-a="add">+</button>` : ''}<button title="More" data-a="more">⋮</button></span>
      </div>`);
      row.addEventListener('click', (e) => {
        const a = e.target.closest('button[data-a]');
        if (a) { e.stopPropagation(); return a.dataset.a === 'add' ? createNode('board', n.id) : nodeMenu(n, a); }
        if (n.type === 'folder') { S.open.has(n.id) ? S.open.delete(n.id) : S.open.add(n.id); saveOpen(); renderTree(); }
        else selectBoard(n.id);
      });
      wireDnD(row, n);
      el.appendChild(row);
      if (focused === n.id) row.querySelector(focusTarget ? `button[data-a="${focusTarget}"]` : '.nm')?.focus({ preventScroll: true });
      if (n.type === 'folder' && open) walk(n.id, depth + 1);
    }
  };
  walk(null, 0);
  if (!S.nodes.length) el.appendChild(h('<div class="empty" style="padding:16px 8px;font-size:13px">No boards yet. Use + to create a board (a client or project) or a folder.</div>'));
  const root = h('<div class="root-drop" title="Drop here to move to top level"></div>');
  wireRootDrop(root);
  el.appendChild(root);
}

function selectBoard(id) {
  go(id ? `/board/${id}` : '/');
  setBoardDrawer(false);
  const focusHeading = S.view === 'discover';
  showView({ name: 'lib', board: id });
  if (focusHeading) $('#heading h1')?.focus();
}

function showView({ name, board }, initialPage) {
  const discover = name === 'discover';
  S.view = name;
  S.board = board || null;
  $('#libraryTop').hidden = discover;
  $('#scroller').hidden = discover;
  renderTree();
  renderHeading();
  return reload(false, initialPage);
}

async function createNode(type, parentId) {
  const name = await ask(type === 'folder' ? 'New folder' : 'New board', '', type === 'folder' ? 'e.g. Ads - Competitors' : 'e.g. Client name or project');
  if (!name) return;
  try {
    const { node } = await api('/api/nodes', { method: 'POST', body: { type, name, parentId } });
    if (parentId) S.open.add(parentId);
    saveOpen();
    await loadTree();
    if (type === 'board') toast(`Board “${node.name}” created`);
  } catch (e) { toast(e.message); }
}

function nodeMenu(n, anchor) {
  const items = [
    ['Rename', async () => { const v = await ask('Rename', n.name); if (v && v !== n.name) { await api(`/api/nodes/${n.id}`, { method: 'PATCH', body: { name: v } }); loadTree(); } }],
    n.type === 'folder' ? ['New board here', () => createNode('board', n.id)] : null,
    n.type === 'folder' ? ['New folder here', () => createNode('folder', n.id)] : null,
    ['Move to…', () => moveDialog(n)],
    n.type === 'board' ? ['Share…', () => shareDialog(n)] : null,
    ['Delete', async () => {
      const msg = n.type === 'folder' ? `Delete folder “${n.name}”? Its boards move up a level; no ads are deleted.` : `Delete board “${n.name}”? Ads stay in the library; they are just removed from this board.`;
      if (await confirmBox(msg)) { await api(`/api/nodes/${n.id}`, { method: 'DELETE' }); if (S.board === n.id) selectBoard(null); loadTree(); }
    }, 'danger'],
  ].filter(Boolean);
  popMenu(anchor, items.map(([label, fn, cls]) => ({ label, fn, cls })));
}

async function moveDialog(n) {
  const folders = S.nodes.filter((x) => x.type === 'folder' && x.id !== n.id && !isDescendant(x.id, n.id));
  const opts = [{ id: '', name: 'Top level' }, ...folders.map((f) => ({ id: f.id, name: pathOf(f) }))];
  const choice = await pick(`Move “${n.name}” to`, opts);
  if (choice === null) return;
  try { await api(`/api/nodes/${n.id}`, { method: 'PATCH', body: { parentId: choice || null, order: Date.now() / 1000 } }); loadTree(); } catch (e) { toast(e.message); }
}
function pathOf(n) { const p = []; for (let x = n; x; x = x.parentId && nodeById(x.parentId)) p.unshift(x.name); return p.join(' › '); }
function isDescendant(id, ancestor) { for (let x = nodeById(id); x; x = x.parentId && nodeById(x.parentId)) if (x.id === ancestor) return true; return false; }

// ---------- drag and drop (tree nodes, and ad cards onto boards)
let drag = null;
function wireDnD(row, n) {
  row.addEventListener('dragstart', (e) => { drag = { type: 'node', id: n.id }; row.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', n.id); });
  row.addEventListener('dragend', () => { row.classList.remove('dragging'); clearDrop(); drag = null; });
  row.addEventListener('dragover', (e) => {
    if (!drag) return;
    const zone = dropZone(e, row, n);
    if (!zone) return;
    e.preventDefault();
    clearDrop();
    row.classList.add(zone === 'in' ? 'drop-in' : zone === 'before' ? 'drop-before' : 'drop-after');
  });
  row.addEventListener('dragleave', () => row.classList.remove('drop-in', 'drop-before', 'drop-after'));
  row.addEventListener('drop', async (e) => {
    e.preventDefault();
    const zone = dropZone(e, row, n);
    clearDrop();
    if (!zone || !drag) return;
    const d = drag; drag = null;
    try {
      if (d.type === 'ad') {
        await api(`/api/ads/${d.key}`, { method: 'PATCH', body: { addBoards: [n.id] } });
        toast(`Added to ${n.name}`);
        loadTree(); refreshItem(d.key);
        return;
      }
      if (zone === 'in') { await api(`/api/nodes/${d.id}`, { method: 'PATCH', body: { parentId: n.id, order: Date.now() / 1000 } }); S.open.add(n.id); saveOpen(); }
      else {
        const sibs = children(n.parentId || null).filter((x) => x.id !== d.id);
        const i = sibs.findIndex((x) => x.id === n.id);
        const before = zone === 'before' ? sibs[i - 1] : sibs[i];
        const after = zone === 'before' ? sibs[i] : sibs[i + 1];
        const order = before && after ? (before.order + after.order) / 2 : before ? before.order + 1 : after ? after.order - 1 : Date.now() / 1000;
        await api(`/api/nodes/${d.id}`, { method: 'PATCH', body: { parentId: n.parentId || null, order } });
      }
      loadTree();
    } catch (err) { toast(err.message); }
  });
}
function dropZone(e, row, n) {
  if (drag.type === 'ad') return n.type === 'board' ? 'in' : null;
  if (drag.id === n.id || isDescendant(n.id, drag.id)) return null;
  const r = row.getBoundingClientRect();
  const y = (e.clientY - r.top) / r.height;
  if (n.type === 'folder' && y > 0.25 && y < 0.75) return 'in';
  return y < 0.5 ? 'before' : 'after';
}
function wireRootDrop(el) {
  el.addEventListener('dragover', (e) => { if (drag && drag.type === 'node') { e.preventDefault(); el.classList.add('drop-in'); } });
  el.addEventListener('dragleave', () => el.classList.remove('drop-in'));
  el.addEventListener('drop', async (e) => { e.preventDefault(); el.classList.remove('drop-in'); if (drag && drag.type === 'node') { const id = drag.id; drag = null; await api(`/api/nodes/${id}`, { method: 'PATCH', body: { parentId: null, order: Date.now() / 1000 } }); loadTree(); } });
}
function clearDrop() { document.querySelectorAll('.drop-in,.drop-before,.drop-after').forEach((x) => x.classList.remove('drop-in', 'drop-before', 'drop-after')); }


// ------------------------------------------------------------------ heading + filters
function renderHeading() {
  const el = $('#heading');
  if (!el) return;
  const b = S.board && nodeById(S.board);
  const parent = b && b.parentId && nodeById(b.parentId);
  el.innerHTML = `<div class="heading-title">
    ${b ? `<p class="board-path">${esc(parent ? pathOf(parent) : 'Boards')}</p>` : ''}
    <h1 tabindex="-1">${b ? esc(b.name) : 'Creative library'}</h1>
    <p class="result-count">${S.total == null ? '' : `${S.total.toLocaleString()} ${S.total === 1 ? 'ad' : 'ads'}`}</p>
  </div>${b ? `<button class="btn" id="shareBtn">${ICON.link} Share</button>` : ''}`;
  if (b) $('#shareBtn').onclick = () => shareDialog(b);
}

const FILTERS = [
  { key: 'brand', label: 'Brand', multi: true, search: true },
  { key: 'format', label: 'Format', multi: true, names: FORMAT },
  { key: 'platform', label: 'Platform', multi: true, names: PLATFORM },
  { key: 'status', label: 'Status', multi: false, names: { active: 'Active', inactive: 'Inactive' } },
  { key: 'savedBy', label: 'Saved by', multi: true, names: null, fmt: (v) => v.split('@')[0] },
  { key: 'date', label: 'Date saved' },
];

function activeCount() {
  const f = S.f;
  return f.brand.length + f.format.length + f.platform.length + (f.status ? 1 : 0) + f.savedBy.length + (f.from || f.to ? 1 : 0);
}

function renderChips() {
  const el = $('#chips');
  el.innerHTML = '';
  for (const F of FILTERS) {
    const val = F.key === 'date' ? (S.f.from || S.f.to ? `${S.f.from || '…'} → ${S.f.to || '…'}` : '') : F.multi ? S.f[F.key] : S.f[F.key];
    const on = Array.isArray(val) ? val.length : !!val;
    const label = on ? `${F.label}: ${Array.isArray(val) ? (val.length > 1 ? `${val.length} selected` : nice(F, val[0])) : F.key === 'date' ? val : nice(F, val)}` : F.label;
    const chip = h(`<div class="chip"><button class="${on ? 'on' : ''}">${esc(label)}<span class="chip-arrow" aria-hidden="true">${ICON.chevron}</span></button></div>`);
    chip.firstElementChild.onclick = (e) => { e.stopPropagation(); openFilter(chip, F); };
    el.appendChild(chip);
  }
  const n = activeCount();
  if (n) {
    const c = h(`<button class="clear">Clear filters (${n})</button>`);
    c.onclick = () => { S.f = { brand: [], format: [], platform: [], status: '', savedBy: [], from: '', to: '' }; reload(); };
    el.appendChild(c);
  }
}
const nice = (F, v) => (F.names && F.names[v]) || (F.fmt ? F.fmt(v) : v);

function openFilter(chip, F) {
  closePops();
  const pop = h('<div class="pop" role="dialog"></div>');
  pop.onclick = (e) => e.stopPropagation();
  if (F.key === 'date') {
    pop.innerHTML = `<div class="dates"><label>From <input type="date" id="df" value="${esc(S.f.from)}"></label><label>To <input type="date" id="dt" value="${esc(S.f.to)}"></label><button class="btn" id="dapply">Apply</button></div>`;
    pop.querySelector('#dapply').onclick = () => { S.f.from = pop.querySelector('#df').value; S.f.to = pop.querySelector('#dt').value; closePops(); reload(); };
  } else {
    const facet = S.facets[F.key] || [];
    const draw = (q = '') => {
      const list = facet.filter((x) => !q || nice(F, x.value).toLowerCase().includes(q));
      pop.querySelector('.opts').innerHTML = list.length ? list.map((x) => {
        const checked = F.multi ? S.f[F.key].includes(x.value) : S.f[F.key] === x.value;
        return `<label><input type="${F.multi ? 'checkbox' : 'radio'}" name="f_${F.key}" value="${esc(x.value)}" ${checked ? 'checked' : ''}><span>${esc(nice(F, x.value))}</span><span class="c">${x.count}</span></label>`;
      }).join('') : '<div style="padding:8px;color:var(--muted)">Nothing to filter yet</div>';
    };
    pop.innerHTML = `${F.search ? '<input type="search" placeholder="Search brands">' : ''}<div class="opts"></div>${!F.multi && S.f[F.key] ? '<button class="clear" style="padding:6px 8px">Any</button>' : ''}`;
    draw();
    if (F.search) pop.querySelector('input[type=search]').oninput = (e) => draw(e.target.value.toLowerCase());
    pop.addEventListener('change', (e) => {
      const v = e.target.value;
      if (F.multi) S.f[F.key] = e.target.checked ? [...S.f[F.key], v] : S.f[F.key].filter((x) => x !== v);
      else { S.f[F.key] = v; closePops(); }
      reload(true);
    });
    const any = pop.querySelector('.clear');
    if (any) any.onclick = () => { S.f[F.key] = ''; closePops(); reload(); };
  }
  chip.appendChild(pop);
  const bounds = pop.getBoundingClientRect();
  const overhang = bounds.right - document.documentElement.clientWidth + 8;
  if (overhang > 0) pop.style.left = `${-overhang}px`;
  const s = pop.querySelector('input'); if (s) s.focus();
}
const POPUP_SELECTOR = '.pop, body > .menu, .detail-panel > .menu';
function closePops() { document.querySelectorAll(POPUP_SELECTOR).forEach((p) => p.remove()); document.querySelectorAll('.node.menu-open').forEach((n) => n.classList.remove('menu-open')); }
document.addEventListener('click', closePops);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  if ($(POPUP_SELECTOR)) {
    const anchor = $(POPUP_SELECTOR)?.anchor;
    closePops();
    anchor?.focus();
  }
  else if ($('.modal')) closeModal();
  else setBoardDrawer(false);
});

// ------------------------------------------------------------------ grid
function params(offset, board = S.board) {
  return { tab: S.tab, boards: board ? [board] : [], q: S.q, ...S.f, offset, limit: offset === 0 ? 18 : 36 };
}

function currentLibraryRequest(id, user, refreshToken) {
  if (id !== S.reqId || auth.currentUser !== user || user?.refreshToken !== refreshToken) return false;
  return true;
}

async function reload(keepPop, initialPage) {
  const id = ++S.reqId;
  const user = auth.currentUser, refreshToken = user?.refreshToken;
  const body = params(0);
  const page = initialPage?.key === JSON.stringify(body) ? initialPage : null;
  Object.assign(S, { items: [], total: null, next: null, facets: {}, pageFailed: false, loading: true });
  $('#grid').replaceChildren();
  $('#loading').textContent = 'Loading…';
  renderHeading();
  try {
    if (page?.error) throw page.error;
    const d = page ? page.data : await api('/api/ads/search', { method: 'POST', body, cache: 'no-store' });
    if (!currentLibraryRequest(id, user, refreshToken)) return;
    if (!Array.isArray(d.items) || typeof d.total !== 'number' || !d.facets) throw new Error('Invalid library response.');
    S.items = d.items; S.total = d.total; S.next = d.nextOffset; S.facets = d.facets;
    const grid = $('#grid');
    for (const ad of d.items) grid.appendChild(card(ad));
    if (!d.items.length) grid.appendChild(emptyState());
  } catch (e) {
    if (!currentLibraryRequest(id, user, refreshToken)) return;
    Object.assign(S, { items: [], total: null, next: null, facets: {}, loading: false });
    $('#grid').replaceChildren();
    const retry = h('<button type="button" class="btn">Retry loading ads</button>');
    retry.onclick = () => { if (currentLibraryRequest(id, user, refreshToken)) return reload(); };
    $('#loading').replaceChildren(retry);
    toast(e.message);
    closePops();
    renderChips();
    renderHeading();
    return;
  }
  S.loading = false;
  $('#loading').textContent = '';
  if (!keepPop) renderChips(); else { const open = document.querySelector('.chip .pop'); renderChipsKeeping(open); }
  renderHeading();
  if (!performance.getEntriesByName('advault:list-ready').length) performance.mark('advault:list-ready');
  continueVisiblePage();
}
function renderChipsKeeping(openPop) {
  // Re-render chips but keep the open filter popover (multi-select) in place.
  const label = openPop && openPop.parentElement.firstElementChild.textContent.split(':')[0];
  renderChips();
  if (label) {
    const F = FILTERS.find((x) => x.label === label);
    const chip = [...$('#chips').children].find((c) => c.firstElementChild && c.firstElementChild.textContent.startsWith(label));
    if (F && chip) openFilter(chip, F);
  }
}

function emptyState() {
  const filtered = S.q || activeCount();
  const favourites = !filtered && S.tab === 'fav';
  return h(`<div class="empty library-empty">
    <div class="empty-icon">${filtered ? ICON.search : favourites ? ICON.star : ICON.board}</div>
    <h2>${filtered ? 'No ads match' : favourites ? 'No favourites yet' : 'No saved ads yet'}</h2>
    <p>${filtered ? 'Try clearing a filter or changing your search.' : favourites ? 'Star an ad to find it here later.' : 'Upload an ad or use the Chrome extension to save ads as you browse.'}</p>
    ${filtered || favourites ? '' : `<a class="btn" href="${esc(EXTENSION_URL)}">Get the Chrome extension</a>`}
  </div>`);
}

async function loadMore() {
  if (S.view === 'discover' || S.loading || S.pageFailed || S.next == null || !S.items.length) return;
  S.loading = true;
  const id = S.reqId;
  const user = auth.currentUser, refreshToken = user?.refreshToken;
  $('#loading').textContent = 'Loading more…';
  try {
    const d = await api('/api/ads/search', { method: 'POST', body: params(S.next), cache: 'no-store' });
    if (!currentLibraryRequest(id, user, refreshToken)) return;
    // Offsets can shift when teammates save while you scroll; skip anything already shown.
    const have = new Set(S.items.map((x) => x.key));
    const fresh = d.items.filter((x) => !have.has(x.key));
    S.items.push(...fresh); S.next = d.nextOffset;
    for (const ad of fresh) $('#grid').appendChild(card(ad));
  } catch (e) {
    if (!currentLibraryRequest(id, user, refreshToken)) return;
    S.loading = false;
    S.pageFailed = true;
    const retry = h('<button type="button" class="btn">Retry loading more ads</button>');
    retry.onclick = () => {
      if (!currentLibraryRequest(id, user, refreshToken)) return;
      S.pageFailed = false;
      return loadMore();
    };
    $('#loading').replaceChildren(retry);
    toast(e.message);
    return;
  }
  S.loading = false;
  $('#loading').textContent = '';
  continueVisiblePage();
}

function continueVisiblePage() {
  // An observer initially triggered while the first page was loading may stay visible.
  const sr = $('#sentinel') && $('#sentinel').getBoundingClientRect();
  const id = S.reqId;
  if (S.next != null && sr && sr.top < innerHeight + 600) setTimeout(() => {
    if (id === S.reqId) return loadMore();
  }, 0);
}

async function refreshItem(key) {
  try {
    const { ad } = await api(`/api/ads/${key}`);
    const i = S.items.findIndex((x) => x.key === key);
    if (i >= 0) {
      S.items[i] = ad;
      if ((S.board && !(ad.boardIds || []).includes(S.board)) || (S.tab === 'fav' && !ad.favorite)) {
        await reload();
        return ad;
      }
    }
    const old = document.querySelector(`.card[data-key="${key}"]`);
    if (old) old.replaceWith(card(ad));
    return ad;
  } catch (e) { toast(e.message); }
}

const brandName = (ad) => ad.brand.name || (ad.platform === 'tiktok' && ad.source === 'creative_center' ? 'Advertiser not supplied' : '') || (ad.text.title || '').slice(0, 60) || '(unknown brand)';

function avatar(ad) {
  const n = ad.brand.name || PLATFORM[ad.platform] || '?';
  return ad.brand.avatarUrl ? `<img class="av" src="${esc(ad.brand.avatarUrl)}" alt="" loading="lazy" draggable="false">` : `<span class="av">${esc(n[0].toUpperCase())}</span>`;
}

function badge(ad) {
  return `${FORMAT[ad.format] || 'Ad'}${ad.isDco ? ' · DCO' : ''}`;
}

// Fetch a frame only when a video without a stored poster becomes visible.
let videoPreviewObserver;
function observeVideoPreview(video) {
  videoPreviewObserver ??= new IntersectionObserver((entries, observer) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) target.preload = 'metadata';
      if (isIntersecting || !target.isConnected) observer.unobserve(target);
    }
  });
  videoPreviewObserver.observe(video);
}

/** Media viewer used by cards and the detail view. */
function mediaView(ad, { big = false, onIndex, onDetails, explicitPlay = false } = {}) {
  const list = slides(ad);
  const wrap = h(`<div class="media"></div>`);
  let i = 0;
  const draw = (autoplay) => {
    wrap.innerHTML = '';
    const m = list[i];
    if (!m) {
      wrap.appendChild(h(`<div class="noimg">${ad.format === 'text' ? esc((ad.text.body || '').slice(0, 220)) : ad.mediaStatus === 'failed' ? 'Media could not be copied' : 'No media'}</div>`));
    } else if (ad.extra && ad.extra.videoNotStored) {
      // YouTube Shorts: only the thumbnail can be stored; play on YouTube.
      wrap.appendChild(h(`<img src="${esc(m.url)}" alt="" loading="lazy" draggable="${!big}">`));
      const a = h(`<a class="play" href="${esc(safeHref(ad.url))}" target="_blank" rel="noopener" title="Watch on YouTube" style="pointer-events:auto">${ICON.play}</a>`);
      a.onclick = (e) => e.stopPropagation();
      wrap.appendChild(a);
    } else if (m.kind === 'video' && (autoplay || big)) {
      const v = h(`<video controls playsinline preload="metadata" ${autoplay ? 'autoplay' : ''} poster="${esc(m.poster || '')}"></video>`);
      v.src = m.url;
      wrap.appendChild(v);
    } else if (m.kind === 'video') {
      if (m.poster) {
        wrap.appendChild(h(`<img src="${esc(m.poster)}" alt="" loading="lazy" draggable="true">`));
      } else {
        const video = h('<video class="preview-frame" aria-hidden="true" muted playsinline preload="none"></video>');
        video.src = m.url.split('#')[0] + '#t=0.1';
        wrap.appendChild(video);
        observeVideoPreview(video);
      }
      if (explicitPlay) {
        const play = h(`<button class="play" type="button" aria-label="Play video">${ICON.play}</button>`);
        play.onclick = (event) => {
          event.stopPropagation();
          const hadFocus = document.activeElement === play;
          draw(true);
          if (hadFocus) $('video', wrap).focus();
        };
        wrap.appendChild(play);
      } else {
        wrap.appendChild(h(`<span class="play">${ICON.play}</span>`));
      }
    } else {
      wrap.appendChild(h(`<img src="${esc(m.url)}" alt="" loading="lazy" draggable="${!big}">`));
    }
    wrap.appendChild(h(`<span class="badge">${esc(badge(ad))}</span>`));
    if (list.length > 1) {
      const l = h('<button class="nav l" aria-label="Previous">‹</button>');
      const r = h('<button class="nav r" aria-label="Next">›</button>');
      l.onclick = (e) => { e.stopPropagation(); i = (i - 1 + list.length) % list.length; draw(); onIndex && onIndex(i); };
      r.onclick = (e) => { e.stopPropagation(); i = (i + 1) % list.length; draw(); onIndex && onIndex(i); };
      wrap.append(l, r);
      wrap.appendChild(h(`<div class="dots">${list.map((_, k) => `<i class="${k === i ? 'on' : ''}"></i>`).join('')}</div>`));
      if (!big) wrap.appendChild(h(`<span class="badge left">${i + 1}/${list.length}</span>`));
    }
  };
  draw();
  if (!big && !explicitPlay) wrap.addEventListener('click', (event) => {
    // Let the browser handle clicks on the video and its playback controls.
    if (event.target.closest('video')) return;
    if (list[i]?.kind === 'video' && !wrap.querySelector('video:not(.preview-frame)')) draw(true);
    else onDetails();
  });
  wrap.setIndex = (k) => { i = k; draw(true); };
  wrap.current = () => list[i];
  return wrap;
}

function card(ad) {
  const name = brandName(ad);
  const c = h(`<article class="card" data-key="${esc(ad.key)}" draggable="true">
    <div class="hd">${avatar(ad)}<div class="who"><button class="card-details" type="button" aria-haspopup="dialog" aria-label="Open details for ${esc(name)}" title="${esc(name)}">${esc(name)}</button><div class="card-source"><span>${esc(ad.source === 'creative_center' ? 'TikTok Creative Center' : PLATFORM[ad.platform] || ad.platform)}</span>${ad.isActive === true ? '<span class="dot-act">Active</span>' : ad.isActive === false ? '<span class="dot-inact">Inactive</span>' : ''}</div></div>
      <button class="icon-btn ${ad.favorite ? 'fav-on' : ''}" data-a="fav" aria-pressed="${ad.favorite}" title="${ad.favorite ? 'Remove from favourites' : 'Add to favourites'}">${ad.favorite ? ICON.starOn : ICON.star}</button>
      <button class="icon-btn" data-a="more" title="More">${ICON.dots}</button></div>
  </article>`);
  c.classList.add('library-card');
  c.appendChild(mediaView(ad, { explicitPlay: true }));
  const body = ad.text.body || ad.text.title || (ad.cards[0] && (ad.cards[0].body || ad.cards[0].title)) || '';
  if (body && body !== name) c.appendChild(h(`<div class="txt">${esc(displayCopy(body, ad.platform))}</div>`));
  const saver = ad.savedBy[0];
  c.appendChild(h(`<div class="meta">${ad.startDate ? `<span>Started ${esc(fmtDate(ad.startDate))}</span>` : ad.source === 'creative_center' ? '<span>Date not supplied</span>' : ''}${ad.text.cta ? `<span>${esc(ad.text.cta)}</span>` : ''}${saver ? `<span>Saved by ${esc(saver.name || saver.email.split('@')[0])} · ${esc(fmtDate(ad.firstSavedAt))}</span>` : ''}${ad.transcript && ad.transcript.status === 'done' ? '<span>Transcribed</span>' : ''}</div>`));
  const ft = h(`<div class="ft"><div class="acts">
      <button class="btn" data-a="dl">${ICON.dl} Download</button><button class="btn" data-a="copy">${ICON.link} Copy link</button>
    </div><div class="boards"></div></div>`);
  c.appendChild(ft);
  renderBoardChips(ft.querySelector('.boards'), ad);
  c.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) {
      if (e.target.closest('.card-details') || !e.target.closest('button, a, video, input')) openDetail(ad.key);
      return;
    }
    e.stopPropagation();
    if (a.dataset.a === 'fav') { await api(`/api/ads/${ad.key}`, { method: 'PATCH', body: { favorite: !ad.favorite } }); await refreshItem(ad.key); }
    if (a.dataset.a === 'dl') downloadAd(ad, c.querySelector('.media').current());
    if (a.dataset.a === 'copy') copy(shareUrl(`/ad/${ad.key}`));
    if (a.dataset.a === 'more') adMenu(ad, a);
  });
  c.addEventListener('dragstart', (e) => { drag = { type: 'ad', key: ad.key }; e.dataTransfer.setData('text/plain', ad.key); e.dataTransfer.effectAllowed = 'copy'; });
  c.addEventListener('dragend', () => { drag = null; clearDrop(); });
  return c;
}

function downloadAd(ad, current) {
  const list = slides(ad);
  if (!list.length) return toast('No media to download');
  if (list.length === 1 || !current) return download(list[0].url, fileName(ad, list[0]));
  popMenu(document.querySelector(`.card[data-key="${ad.key}"] [data-a=dl]`) || document.body, [
    { label: 'This item', fn: () => download(current.url, fileName(ad, current)) },
    { label: `All ${list.length} items`, fn: async () => { for (const m of list) { await download(m.url, fileName(ad, m)); } } },
  ]);
}

function renderBoardChips(el, ad) {
  el.innerHTML = '';
  for (const b of ad.boardIds) {
    const chip = h(`<span class="bchip">${esc(boardName(b))}<button title="Remove from board" aria-label="Remove from ${esc(boardName(b))}">×</button></span>`);
    chip.querySelector('button').onclick = async (e) => {
      e.stopPropagation();
      const panel = document.querySelector('.detail-panel');
      await api(`/api/ads/${ad.key}`, { method: 'PATCH', body: { removeBoards: [b] } });
      const n = await refreshItem(ad.key);
      if (panel?.contains(el) && document.body.contains(panel) && n) renderDetail(n, false);
      S.treeCountsRequest += 1;
      loadTreeCounts();
    };
    el.appendChild(chip);
  }
  const add = h(`<button class="addb">+ Board</button>`);
  add.onclick = (e) => { e.stopPropagation(); boardPicker(add, ad); };
  el.appendChild(add);
}
const loadTreeCounts = debounce(loadFreshTreeCounts, 400);

/** Board picker with search, keyboard navigation and create-new. */
function boardPicker(anchor, ad, onSave) {
  closePops();
  const panel = document.querySelector('.detail-panel');
  const menu = h(`<div class="menu" role="${onSave ? 'dialog' : 'listbox'}"${onSave ? ' aria-label="Save to board"' : ''}><input placeholder="Search or create a board" aria-label="Search boards"><div class="list"></div></div>`);
  menu.onclick = (e) => e.stopPropagation();
  const input = menu.querySelector('input');
  const list = menu.querySelector('.list');
  let active = 0, rows = [], saving = false;
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    rows = S.nodes.filter((n) => n.type === 'board' && (!q || pathOf(n).toLowerCase().includes(q))).sort((a, b) => pathOf(a).localeCompare(pathOf(b))).map((n) => ({ n }));
    if (q && !S.nodes.some((n) => n.type === 'board' && n.name.toLowerCase() === q)) rows.push({ create: input.value.trim() });
    active = Math.min(active, Math.max(0, rows.length - 1));
    list.innerHTML = rows.map((r, i) => r.create ? `<button class="${i === active ? 'active' : ''}" data-i="${i}">+ Create board “${esc(r.create)}”</button>`
      : `<button class="${i === active ? 'active' : ''}" data-i="${i}">${ad.boardIds.includes(r.n.id) ? '✓ ' : ''}${esc(pathOf(r.n))}</button>`).join('') || '<div class="grp">No boards yet</div>';
  };
  const choose = async (i) => {
    const r = rows[i]; if (!r || saving) return;
    saving = true;
    try {
      let id = r.n && r.n.id;
      if (r.create) {
        const { node } = await api('/api/nodes', { method: 'POST', body: { type: 'board', name: r.create, parentId: null } });
        r.n = node;
        r.create = null;
        id = node.id;
        await loadTree();
        draw();
      }
      const on = ad.boardIds.includes(id);
      if (onSave) {
        if (on) toast(`Already saved to ${boardName(id)}`);
        else await onSave(id);
        if (menu.isConnected) { menu.remove(); anchor.focus(); }
        return;
      }
      await api(`/api/ads/${ad.key}`, { method: 'PATCH', body: on ? { removeBoards: [id] } : { addBoards: [id] } });
      closePops();
      const n = await refreshItem(ad.key);
      if (n) Object.assign(ad, n);
      S.treeCountsRequest += 1;
      loadTreeCounts();
      if (panel?.contains(anchor) && document.body.contains(panel) && n) renderDetail(n, false);
    } catch (e) {
      toast(e.message);
    } finally { saving = false; }
  };
  input.oninput = () => { active = 0; draw(); };
  input.onkeydown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); active = (active + 1) % Math.max(rows.length, 1); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = (active - 1 + rows.length) % Math.max(rows.length, 1); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(active); }
  };
  list.onclick = (e) => { const b = e.target.closest('button[data-i]'); if (b) choose(+b.dataset.i); };
  draw();
  placeMenu(menu, anchor);
  input.focus();
}

function adMenu(ad, anchor) {
  popMenu(anchor, [
    { label: 'Open details', fn: () => openDetail(ad.key) },
    { label: 'Open original', fn: () => window.open(safeHref(ad.url), '_blank', 'noopener') },
    { label: 'Copy link', fn: () => copy(shareUrl(`/ad/${ad.key}`)) },
    { label: 'Copy original link', fn: () => copy(ad.url) },
    { label: 'Remove from library', cls: 'danger', fn: async () => { if (await confirmBox('Remove this ad from the team library? It is removed from every board.')) { await api(`/api/ads/${ad.key}`, { method: 'DELETE' }); reload(); loadTree(); } } },
  ]);
}

function popMenu(anchor, items) {
  closePops();
  const menu = h('<div class="menu" role="menu"></div>');
  menu.onclick = (e) => e.stopPropagation();
  for (const it of items) {
    const b = h(`<button class="${it.cls || ''}" role="menuitem">${esc(it.label)}</button>`);
    b.onclick = () => { closePops(); it.fn(); };
    menu.appendChild(b);
  }
  placeMenu(menu, anchor);
  const node = anchor.closest && anchor.closest('.node'); if (node) node.classList.add('menu-open');
}
function placeMenu(menu, anchor) {
  (anchor.closest('.detail-panel') || document.body).appendChild(menu);
  menu.anchor = anchor;
  menu.style.position = 'fixed';
  const r = anchor.getBoundingClientRect();
  const mh = Math.min(300, menu.offsetHeight);
  menu.style.top = `${r.bottom + mh + 8 > innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4}px`;
  menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8))}px`;
}

// ------------------------------------------------------------------ detail
let detailRequest = 0;

async function openDetail(key, noPush, preloaded) {
  const request = ++detailRequest;
  const path = location.pathname + location.search;
  let ad = preloaded;
  if (!ad) {
    try { ad = (await api(`/api/ads/${key}`)).ad; } catch (e) {
      if (request === detailRequest) toast(e.message);
      return;
    }
  }
  if (request !== detailRequest || path !== location.pathname + location.search) return;
  if (!noPush) go(`/ad/${key}`, false, { board: S.board });
  renderDetail(ad, false);
}

function renderDetail(ad, readOnly, standalone = false) {
  const previous = $('.detail-panel');
  const scrollTop = previous?.dataset.key === ad.key ? $('.sheet', previous).scrollTop : 0;
  closeModal(true);
  const list = slides(ad);
  const modal = h(`<div class="modal${standalone ? ' standalone' : readOnly ? '' : ' detail-panel'}" data-key="${esc(ad.key)}" ${standalone ? '' : 'role="dialog" aria-modal="true" aria-labelledby="ad-detail-title"'}><div class="sheet">${readOnly ? '' : '<div class="detail-heading"></div>'}<div class="left"></div><div class="right"></div></div></div>`);
  if (!readOnly) {
    modal.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab') return;
      const focusable = [...modal.querySelectorAll('button:not(:disabled), a[href], input, video[controls]')];
      const first = focusable[0];
      const last = focusable.at(-1);
      if (event.shiftKey ? document.activeElement !== first : document.activeElement !== last) return;
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    });
  }
  modal.onclick = (e) => { if (!standalone && e.target === modal) closeModal(); };
  const left = modal.querySelector('.left');
  const viewer = mediaView(ad, { big: true, onIndex: (i) => syncThumbs(i) });
  left.appendChild(viewer);
  let thumbs;
  if (list.length > 1) {
    thumbs = h(`<div class="thumbs">${list.map((m, i) => `<img data-i="${i}" class="${i ? '' : 'on'}" src="${esc(m.kind === 'video' ? m.poster || '' : m.url)}" alt="Item ${i + 1}">`).join('')}</div>`);
    thumbs.onclick = (e) => { const t = e.target.closest('img'); if (t) { viewer.setIndex(+t.dataset.i); syncThumbs(+t.dataset.i); } };
    left.appendChild(thumbs);
  }
  function syncThumbs(i) { if (thumbs) thumbs.querySelectorAll('img').forEach((x, k) => x.classList.toggle('on', k === i)); }

  const right = modal.querySelector('.right');
  const t = Object.fromEntries(Object.entries(ad.text).map(([k, v]) => [k, k === 'landingUrl' ? v : displayCopy(v, ad.platform)]));
  const tr = ad.transcript || {};
  const rows = [
    ['Platform', PLATFORM[ad.platform] || ad.platform],
    ['Format', badge(ad)],
    [ad.platform === 'meta' ? 'Library ID' : 'Ad ID', ad.platform === 'manual' ? '' : ad.adId],
    ['Status', ad.isActive === true ? 'Active' : ad.isActive === false ? 'Inactive' : ''],
    ['Started', fmtDate(ad.startDate)],
    ['Ended', ad.isActive ? '' : fmtDate(ad.endDate)],
    ['Placements', (ad.platforms || []).join(', ')],
    ['CTA', t.cta],
    ['Landing page', t.landingUrl ? `<a href="${esc(safeHref(t.landingUrl))}" target="_blank" rel="noopener noreferrer">${esc(t.landingUrl)}</a>` : '', true],
    ['Headline', t.title],
    ['Description', t.description],
    ['Caption', t.caption],
    ...Object.entries(ad.stats || {}).map(([k, v]) => [k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()), String(v)]),
    ...(readOnly ? [] : [['Saved by', ad.savedBy.map((s) => `${esc(s.name || s.email)} (${esc(fmtDate(s.at))})`).join('<br>'), true]]),
  ].filter((r) => r[1]);
  const headingTag = standalone ? 'h1' : 'h3';
  const heading = `<${headingTag} id="ad-detail-title">${avatar(ad)}${esc(brandName(ad))}</${headingTag}>${standalone ? '' : '<button class="btn close" aria-label="Close">✕</button>'}`;
  if (!readOnly) modal.querySelector('.detail-heading').innerHTML = heading;
  right.innerHTML = `
    ${readOnly ? `<div class="detail-heading">${heading}</div>` : ''}
    <div class="detail-actions">
      ${ad.url ? `<a class="btn primary" href="${esc(safeHref(ad.url))}" target="_blank" rel="noopener">Open original${ad.platform === 'meta' ? ' in Ad Library' : ''}</a>` : ''}
      <button class="btn" data-a="dl">${ICON.dl} Download</button>
      ${readOnly ? '' : `<button class="btn" data-a="copy">${ICON.link} Copy link</button><button class="btn" data-a="fav">${ad.favorite ? ICON.starOn + ' Favourited' : ICON.star + ' Favourite'}</button>`}
    </div>
    ${readOnly ? '' : '<div><div class="kv" style="margin-bottom:6px"><dt>Boards</dt><dd></dd></div><div class="boards"></div></div>'}
    ${ad.extra && ad.extra.videoNotStored ? '<div class="copy">YouTube does not allow downloading Shorts, so AdVault keeps the thumbnail, the details and the link. Use “Open original” to watch it.</div>' : ''}
    ${ad.source === 'creative_center' && (!ad.brand.name || !ad.startDate) ? '<div class="copy">TikTok Creative Center did not supply ' + [!ad.brand.name && 'the advertiser name', !ad.startDate && 'the ad start date'].filter(Boolean).join(' or ') + ' for this ad.</div>' : ''}
    ${[...Object.values(ad.text), ...(ad.cards || []).flatMap(c => [c.body, c.title, c.description])].some(v => hasProductTemplate(v, ad.platform)) ? '<div class="copy">[Dynamic product text] marks a catalogue field left unresolved by Meta. The original source copy is preserved.</div>' : ''}
    ${t.body ? `<div><div class="kv"><dt>Ad copy</dt></div><div class="copy">${esc(t.body)}</div></div>` : ''}
    <dl class="kv">${rows.map(([k, v, raw]) => `<dt>${esc(k)}</dt><dd>${raw ? v : esc(v)}</dd>`).join('')}</dl>
    ${list.some((m) => m.kind === 'video') ? `<div><div class="kv"><dt>Transcript</dt><dd>${tr.status === 'done' ? esc(tr.language ? `Language: ${tr.language}` : '') : esc(tr.status === 'no_speech' ? 'No speech detected' : tr.status === 'no_audio' ? 'No audio track' : tr.status === 'manual' ? 'Not transcribed' : tr.status === 'error' ? 'Transcription failed' : 'Transcribing… (usually under a minute)')}
      ${!readOnly && tr.status && tr.status !== 'pending' && tr.status !== 'running' ? ' <button class="linkbtn" data-a="retx">' + (tr.status === 'manual' ? 'Transcribe' : 'Re-run') + '</button>' : ''}</dd></div>
      ${tr.segments && tr.segments.length ? `<div class="transcript">${tr.segments.map((s) => `<p><time data-t="${s.start}">${Math.floor(s.start / 60)}:${String(Math.floor(s.start % 60)).padStart(2, '0')}</time>${esc(s.text)}</p>`).join('')}</div>` : ''}</div>` : ''}
    ${ad.cards && ad.cards.length > 1 ? `<div><div class="kv"><dt>${ad.isDco ? 'Variants' : 'Cards'} (${ad.cards.length})</dt></div><div class="cardlist">${ad.cards.map((c, i) => `<div class="c"><b>${i + 1}. ${esc(displayCopy(c.title, ad.platform))}</b>${c.body ? `<div>${esc(displayCopy(c.body, ad.platform))}</div>` : ''}${c.cta ? `<div style="color:var(--muted)">${esc(c.cta)}${c.landingUrl ? ' · ' + esc(c.landingUrl) : ''}</div>` : ''}</div>`).join('')}</div></div>` : ''}
  `;
  const close = standalone ? null : modal.querySelector('.close');
  if (close) close.onclick = () => closeModal();
  if (!readOnly) renderBoardChips(right.querySelector('.boards'), ad);
  right.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]');
    const tm = e.target.closest('time[data-t]');
    if (tm) { const v = viewer.querySelector('video'); if (v) { v.currentTime = +tm.dataset.t; v.play(); } }
    if (!a) return;
    if (a.dataset.a === 'dl') { const cur = viewer.current(); if (cur) download(cur.url, fileName(ad, cur)); else toast('No media'); }
    if (a.dataset.a === 'copy') copy(shareUrl(`/ad/${ad.key}`));
    if (a.dataset.a === 'fav') {
      await api(`/api/ads/${ad.key}`, { method: 'PATCH', body: { favorite: !ad.favorite } });
      const n = await refreshItem(ad.key);
      if (n && document.body.contains(modal)) renderDetail(n, false);
    }
    if (a.dataset.a === 'retx') {
      await api(`/api/ads/${ad.key}/transcribe`, { method: 'POST' });
      toast('Transcription queued');
      const n = await refreshItem(ad.key);
      if (n && document.body.contains(modal)) renderDetail(n, false);
    }
  });
  (standalone ? $('#publicAd') : document.body).appendChild(modal);
  if (!readOnly) {
    const app = $('#app');
    if (app) app.inert = true;
    close.focus({ preventScroll: true });
    modal.querySelector('.sheet').scrollTop = scrollTop;
  }
  if (!readOnly && (!tr.status || tr.status === 'pending' || tr.status === 'running') && list.some((m) => m.kind === 'video')) {
    const poll = async () => {
      if (!document.body.contains(modal)) return;
      const n = await refreshItem(ad.key);
      if (!document.body.contains(modal)) return;
      if (n && (n.transcript || {}).status !== tr.status) renderDetail(n, false);
      else setTimeout(poll, 8000);
    };
    setTimeout(poll, 8000);
  }
}

function closeModal(silent) {
  if (!silent && document.querySelector('.modal.standalone')) return;
  detailRequest++;
  const panel = $('.detail-panel');
  document.querySelectorAll('.modal').forEach((m) => m.remove());
  if (panel) {
    $('#app').inert = false;
    const opener = $(`.card[data-key="${CSS.escape(panel.dataset.key)}"] .card-details`) || $('#q');
    opener?.focus({ preventScroll: true });
  }
  if (!silent && route().ad) go(S.board ? `/board/${S.board}` : '/');
}

// ------------------------------------------------------------------ dialogs
function uploadDialog() {
  const boards = S.nodes.filter((n) => n.type === 'board').sort((a, b) => pathOf(a).localeCompare(pathOf(b)));
  const dialog = h(`<dialog class="upload-dialog" aria-labelledby="upload-title">
    <form>
      <h2 id="upload-title">Upload ads</h2>
      <label>Images or videos <input name="file" type="file" multiple accept=".jpg,.jpeg,.png,.webp,.gif,.avif,.mp4,.webm,.mov" required></label>
      <small>Select one or more files, up to 30 MiB each. Each file becomes a separate ad visible to the team.</small>
      <label>Title <input name="title" type="text" maxlength="120" required></label>
      <label>Advertiser (optional) <input name="brand" type="text" maxlength="120"></label>
      <label>Board <select name="boardId" aria-label="Board"><option value="">No board</option>${boards.map((n) => `<option value="${esc(n.id)}">${esc(pathOf(n))}</option>`).join('')}</select></label>
      <p class="upload-error" role="alert" hidden></p>
      <div class="row"><button class="btn" type="button">Cancel</button><button class="btn primary" type="submit">Upload</button></div>
    </form>
  </dialog>`);
  const form = dialog.querySelector('form');
  const fields = form.elements;
  const error = dialog.querySelector('.upload-error');
  const submit = form.querySelector('[type=submit]');
  let uploads = [];
  fields.boardId.value = boards.some((n) => n.id === S.board) ? S.board : '';
  fields.file.onchange = () => {
    uploads = Array.from(fields.file.files, (file) => ({
      file, title: (file.name.replace(/\.[^.]+$/, '').trim() || file.name).slice(0, 120),
      id: crypto.randomUUID().replaceAll('-', ''), done: false,
    }));
    const single = uploads.length === 1;
    fields.title.closest('label').hidden = !single;
    fields.title.required = single;
    fields.title.value = single ? uploads[0].title : '';
    error.hidden = true;
    submit.textContent = 'Upload';
  };
  form.querySelector('[type=button]').onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  dialog.oncancel = (event) => { if (submit.disabled) event.preventDefault(); };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled || !uploads.length) return;
    const pending = uploads.filter((item) => !item.done);
    const oversized = pending.find(({ file }) => file.size > 30 * 1024 * 1024);
    if (oversized) {
      error.textContent = oversized.file.name + ' is too large. Choose files up to 30 MiB each.';
      error.hidden = false;
      return;
    }
    const single = uploads.length === 1;
    const failures = [];
    let completed = uploads.length - pending.length;
    let savedAd;
    for (const field of fields) field.disabled = true;
    error.hidden = true;
    const progress = () => { submit.textContent = `Uploading… ${completed}/${uploads.length}`; };
    progress();
    const queue = pending.values();
    async function uploadNext() {
      for (const item of queue) {
        const data = new FormData();
        data.set('file', item.file);
        data.set('title', single ? fields.title.value : item.title);
        data.set('brand', fields.brand.value);
        data.set('boardId', fields.boardId.value);
        data.set('uploadId', item.id);
        try {
          const { ad } = await api('/api/ads/upload', { method: 'POST', body: data });
          item.done = true;
          savedAd = ad;
        } catch (e) {
          failures.push(item.file.name + ' — ' + e.message);
        }
        completed++;
        progress();
      }
    }
    await Promise.all([uploadNext(), uploadNext()]);
    if (pending.length > failures.length) {
      reload();
      loadTree();
    }
    if (failures.length) {
      error.textContent = failures.join(' · ');
      error.hidden = false;
      for (const field of fields) field.disabled = false;
      submit.textContent = single ? 'Upload' : 'Retry failed uploads';
      return;
    }
    dialog.close();
    toast(single ? 'Ad uploaded' : `${uploads.length} ads uploaded`);
    if (single) openDetail(savedAd.key, false, savedAd);
  };
  document.body.appendChild(dialog);
  dialog.showModal();
}

function ask(title, value = '', placeholder = '') {
  return new Promise((resolve) => {
    const m = h(`<div class="modal dialog"><div class="sheet"><b>${esc(title)}</b><input type="text" value="${esc(value)}" placeholder="${esc(placeholder)}" maxlength="120"><div class="row"><button class="btn" data-x>Cancel</button><button class="btn primary" data-ok>Save</button></div></div></div>`);
    const inp = m.querySelector('input');
    const done = (v) => { m.remove(); resolve(v); };
    m.querySelector('[data-x]').onclick = () => done(null);
    m.querySelector('[data-ok]').onclick = () => done(inp.value.trim() || null);
    inp.onkeydown = (e) => { if (e.key === 'Enter') done(inp.value.trim() || null); if (e.key === 'Escape') done(null); };
    m.onclick = (e) => { if (e.target === m) done(null); };
    document.body.appendChild(m);
    inp.focus(); inp.select();
  });
}
function confirmBox(msg) {
  return new Promise((resolve) => {
    const m = h(`<div class="modal dialog"><div class="sheet"><p>${esc(msg)}</p><div class="row"><button class="btn" data-x>Cancel</button><button class="btn primary" data-ok>Confirm</button></div></div></div>`);
    m.querySelector('[data-x]').onclick = () => { m.remove(); resolve(false); };
    m.querySelector('[data-ok]').onclick = () => { m.remove(); resolve(true); };
    document.body.appendChild(m);
  });
}
function pick(title, opts) {
  return new Promise((resolve) => {
    const m = h(`<div class="modal dialog"><div class="sheet"><b>${esc(title)}</b><div class="menu" style="position:static;box-shadow:none;margin:10px 0">${opts.map((o, i) => `<button data-i="${i}">${esc(o.name)}</button>`).join('')}</div><div class="row"><button class="btn" data-x>Cancel</button></div></div></div>`);
    const cancel = m.querySelector('[data-x]');
    cancel.onclick = () => { m.remove(); resolve(null); };
    m.onkeydown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancel.click();
      }
    };
    m.querySelector('.menu').onclick = (e) => { const b = e.target.closest('button'); if (b) { m.remove(); resolve(opts[+b.dataset.i].id); } };
    document.body.appendChild(m);
    cancel.focus();
  });
}

async function shareDialog(n) {
  const team = shareUrl(`/board/${n.id}`);
  const m = h(`<div class="modal dialog"><div class="sheet share-box">
    <b>Share “${esc(n.name)}”</b>
    <label>Team link (anyone at ${esc(ORG_NAME || 'your organization')}, signed in)<input readonly value="${esc(team)}"></label>
    <button class="btn" data-a="team">${ICON.link} Copy team link</button>
    <label><input type="checkbox" id="pub" ${n.share && n.share.enabled ? 'checked' : ''}> Read-only link for people outside the team (no sign-in)</label>
    <div id="pubrow"></div>
    <div class="row"><button class="btn" data-x>Close</button></div></div></div>`);
  const pubrow = m.querySelector('#pubrow');
  const drawPub = (s) => { pubrow.innerHTML = s && s.enabled ? `<input readonly value="${esc(shareUrl(`/s/${s.token}`))}"><button class="btn" data-a="pub" style="margin-top:6px">${ICON.link} Copy read-only link</button>` : '<span style="color:var(--muted)">Off. Turn it on to get a link that works without signing in.</span>'; };
  drawPub(n.share);
  m.onclick = async (e) => {
    if (e.target === m || e.target.closest('[data-x]')) return m.remove();
    const a = e.target.closest('[data-a]');
    if (a && a.dataset.a === 'team') copy(team);
    if (a && a.dataset.a === 'pub') copy(pubrow.querySelector('input').value);
  };
  const toggle = m.querySelector('#pub');
  toggle.onchange = async () => {
    toggle.disabled = true;
    try {
      const { share } = await api(`/api/nodes/${n.id}/share`, { method: 'POST', body: { enabled: toggle.checked } });
      n.share = share;
      drawPub(share);
      loadTree();
    } catch (err) {
      toast(err.message);
    } finally {
      toggle.checked = !!n.share?.enabled;
      toggle.disabled = false;
    }
  };
  document.body.appendChild(m);
}

// ------------------------------------------------------------------ public share page
function publicHeader() {
  return `<header class="public-top">
    <div class="brand"><img src="${appPath('/favicon.png')}" alt=""><span>AdVault<small>${esc(ORG_NAME)}</small></span></div>
    <span class="share-status">Read-only</span>
  </header>`;
}

async function renderSharedAd(key) {
  const app = $('#app');
  try {
    const response = await fetch(appPath(`/api/public/ads/${key}`), { cache: 'no-store' });
    if (!response.ok) throw new Error(response.status === 404 ? 'This ad link is no longer available.' : 'Reload to try again.');
    const { ad } = await response.json();
    document.title = `${brandName(ad)} · AdVault`;
    app.innerHTML = `<main class="public-page" id="publicAd">
      ${publicHeader()}
    </main>`;
    renderDetail(ad, true, true);
  } catch (error) {
    renderAccessScreen('Link unavailable', error.message);
  }
}

async function renderShare(token) {
  try {
    const r = await fetch(appPath(`/api/public/boards/${token}`));
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Not found');
    document.title = `${d.board.name} · AdVault`;
    $('#app').innerHTML = `<main class="public-page">
      ${publicHeader()}
      <div class="public-title"><h1>${esc(d.board.name)}</h1><p>${d.items.length} ${d.items.length === 1 ? 'ad' : 'ads'}</p></div>
      <div class="grid" id="grid"></div>
    </main>`;
    const grid = $('#grid');
    for (const ad of d.items) {
      const c = h(`<article class="card"><div class="hd">${avatar(ad)}<div class="who"><b>${esc(ad.brand.name)}</b><span>${esc(PLATFORM[ad.platform] || '')}</span></div></div></article>`);
      c.appendChild(mediaView(ad, { onDetails: () => renderDetail(ad, true) }));
      if (ad.text.body) c.appendChild(h(`<div class="txt">${esc(displayCopy(ad.text.body, ad.platform))}</div>`));
      const ft = h(`<div class="ft"><div class="acts"><button class="btn">Details</button></div></div>`);
      ft.querySelector('button').onclick = () => renderDetail(ad, true);
      c.appendChild(ft);
      grid.appendChild(c);
    }
    if (!d.items.length) grid.appendChild(h('<div class="empty" style="grid-column:1/-1">This board is empty.</div>'));
  } catch (e) {
    renderAccessScreen('Link unavailable', e.message);
  }
}
