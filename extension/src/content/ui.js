/* AdVault save bar: one-click Save, saved state (green), and a board dropdown with
 * search, keyboard navigation, multi-select and "create board". Rendered in shadow DOM
 * so page CSS cannot break it and it cannot break the page. */
(function () {
  'use strict';
  if (window.AdVaultUI) return;

  const CSS = `
  :host{all:initial;display:block;font:13px/1.3 "Open Sans",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#2c3654}
  .bar{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 0;margin:0}
  .btn{display:inline-flex;align-items:center;gap:6px;border:0;border-radius:8px;padding:7px 12px;font:600 13px/1 inherit;font-family:inherit;cursor:pointer;background:#0d1b3e;color:#fff;transition:filter .15s}
  .btn:hover{filter:brightness(1.08)} .btn:disabled{opacity:.7;cursor:default}
  .btn.saved{background:#0a9f6c} .btn.error{background:#d93636} .btn.signin{background:#334}
  .drop{border:1px solid #d8dee7;background:#fff;color:#333;border-radius:8px;padding:6px 8px;cursor:pointer;font:600 12px/1 inherit;font-family:inherit;max-width:190px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .drop:hover{background:#f3f4f6}
  .msg{font-size:12px;color:#4d5a78;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
  .msg.err{color:#d93636}
  svg{width:14px;height:14px;flex:none}
  .spin{animation:s 0.8s linear infinite}@keyframes s{to{transform:rotate(360deg)}}
  `;
  const PANEL_CSS = `
  :host{all:initial}
  .panel{pointer-events:auto;box-sizing:border-box;position:fixed;z-index:2147483646;width:300px;max-height:380px;display:flex;flex-direction:column;background:#fff;color:#2c3654;border:1px solid #d8dee7;border-radius:10px;box-shadow:0 12px 32px rgba(0,0,0,.18);font:13px/1.3 "Open Sans",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;overflow:hidden}
  input{flex:none;min-width:0;margin:8px;padding:8px 10px;border:1px solid #d8dee7;border-radius:7px;font:inherit;outline:none}
  input:focus{border-color:#0d1b3e;box-shadow:0 0 0 3px rgba(13,27,62,.15)}
  ul{list-style:none;margin:0;padding:0 0 6px;overflow:auto;flex:1;min-height:0;overscroll-behavior:contain}
  li{display:flex;align-items:center;gap:8px;padding:6px 12px;cursor:pointer;user-select:none}
  li.folder{color:#4d5a78;font-weight:600;font-size:11px;text-transform:uppercase;letter-spacing:.04em;cursor:default;padding-top:10px}
  li.active{background:#e2e8f1} li.create{color:#0d1b3e;font-weight:600}
  .box{width:15px;height:15px;border:1.5px solid #9aa0a6;border-radius:4px;flex:none;display:grid;place-items:center}
  li.on .box{background:#0d1b3e;border-color:#0d1b3e}
  li.on .box::after{content:"";width:8px;height:4px;border:2px solid #fff;border-top:0;border-right:0;transform:rotate(-45deg) translate(1px,-1px)}
  .name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .context{display:block;font-size:11px;color:#4d5a78;overflow:hidden;text-overflow:ellipsis}
  .count{color:#8a8d91;font-size:11px}
  .foot{flex:none;display:flex;gap:8px;align-items:center;justify-content:space-between;border-top:1px solid #d8dee7;padding:8px 10px;background:#fafbfc}
  .foot span{color:#4d5a78;font-size:12px}
  .foot button{border:0;border-radius:7px;padding:7px 12px;background:#0d1b3e;color:#fff;font:600 12px/1 inherit;font-family:inherit;cursor:pointer}
  .empty{padding:14px;color:#4d5a78}
  `;
  const ICON = {
    save: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>',
    spin: '<svg class="spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M21 12a9 9 0 1 1-6.2-8.56"/></svg>',
    warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 8v5M12 17h.01"/><circle cx="12" cy="12" r="10"/></svg>',
  };

  const stop = (e) => { e.stopPropagation(); };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------------------------------------------------------------- dropdown (singleton)
  let panelHost = null, panelRoot = null, openFor = null;

  function ensurePanel() {
    if (panelHost) return;
    panelHost = document.createElement('advault-panel');
    for (const [key, value] of Object.entries({ position: 'fixed', inset: '0', transform: 'none', 'pointer-events': 'none', 'z-index': '2147483646' })) panelHost.style.setProperty(key, value, 'important');
    panelRoot = panelHost.attachShadow({ mode: 'open' });
    panelRoot.innerHTML = `<style>${PANEL_CSS}</style>`;
    (document.body || document.documentElement).appendChild(panelHost);
    for (const ev of ['click', 'mousedown', 'mouseup', 'pointerdown', 'keydown', 'keyup', 'keypress', 'wheel']) panelHost.addEventListener(ev, stop);
    document.addEventListener('mousedown', (e) => { if (openFor && !e.composedPath().includes(panelHost) && !e.composedPath().includes(openFor.host)) closePanel(); }, true);
    window.addEventListener('resize', () => openFor && position());
    window.addEventListener('scroll', () => openFor && position(), true);
  }

  function position() {
    const p = panelRoot.querySelector('.panel');
    if (!p || !openFor) return;
    const r = openFor.host.getBoundingClientRect();
    const maxHeight = Math.max(0, innerHeight - 16);
    const width = Math.max(0, Math.min(300, innerWidth - 16));
    p.style.width = `${width}px`;
    p.style.maxHeight = `${Math.min(380, maxHeight)}px`;
    const h = p.offsetHeight;
    let top = r.bottom + 4;
    if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 4);
    top = Math.max(8, Math.min(top, innerHeight - h - 8));
    p.style.top = `${top}px`;
    p.style.left = `${Math.max(8, Math.min(r.left, innerWidth - width - 8))}px`;
  }

  function closePanel() {
    const p = panelRoot && panelRoot.querySelector('.panel');
    if (p) p.remove();
    const was = openFor;
    openFor = null;
    if (was) was.onPanelClosed();
  }

  async function openPanel(bar) {
    ensurePanel();
    if (openFor === bar) { closePanel(); return; }
    closePanel();
    openFor = bar;
    const panel = document.createElement('div');
    panel.className = 'panel';
    panel.innerHTML = '<input placeholder="Search or create a board" aria-label="Search boards"><ul role="listbox"><li class="empty">Loading boards…</li></ul><div class="foot"><span></span><button type="button"></button></div>';
    panelRoot.appendChild(panel);
    position();
    const input = panel.querySelector('input');
    const ul = panel.querySelector('ul');
    const footText = panel.querySelector('.foot span');
    const footBtn = panel.querySelector('.foot button');
    let nodes = await window.AdVault.getTree();
    if (openFor !== bar || !panel.isConnected) return;
    bar.validBoardIds = new Set(nodes.filter(n => n.type === 'board').map(n => n.id));
    bar.selection = new Set([...bar.selection].filter(id => bar.validBoardIds.has(id)));
    bar.update();
    let active = -1;
    let rows = [];

    function flatten(filter) {
      const kids = new Map();
      for (const n of nodes) { const k = n.parentId || ''; if (!kids.has(k)) kids.set(k, []); kids.get(k).push(n); }
      const out = [], selected = [];
      const walk = (pid, depth, path) => {
        for (const n of kids.get(pid) || []) {
          if (n.type === 'folder') {
            const before = out.length;
            out.push({ folder: true, node: n, depth });
            walk(n.id, depth + 1, path.concat(n.name));
            if (out.length === before + 1) out.pop();
          } else if (!filter || n.name.toLowerCase().includes(filter) || path.join(' ').toLowerCase().includes(filter)) {
            const row = { node: n, depth, path };
            if (bar.selection.has(n.id)) selected.push({ ...row, depth: 0 });
            else out.push(row);
          }
        }
      };
      walk('', 0, []);
      return selected.concat(out);
    }

    function render() {
      const q = input.value.trim().toLowerCase();
      const activeId = rows[active] && rows[active].node && rows[active].node.id;
      rows = flatten(q);
      const exact = nodes.some((n) => n.type === 'board' && n.name.toLowerCase() === q);
      if (q && !exact) rows.push({ create: input.value.trim() });
      active = activeId ? rows.findIndex(r => r.node && r.node.id === activeId && !r.folder) : -1;
      if (active < 0) active = rows.findIndex(r => !r.folder);
      const sel = bar.selection;
      ul.innerHTML = rows.length ? rows.map((r, i) => {
        if (r.create) return `<li class="create ${i === active ? 'active' : ''}" data-i="${i}">+ Create board “${esc(r.create)}”</li>`;
        if (r.folder) return `<li class="folder" style="padding-left:${12 + r.depth * 14}px">${esc(r.node.name)}</li>`;
        return `<li role="option" aria-selected="${sel.has(r.node.id)}" title="${esc(r.path.concat(r.node.name).join(' / '))}" class="${sel.has(r.node.id) ? 'on' : ''} ${i === active ? 'active' : ''}" data-i="${i}" style="padding-left:${12 + r.depth * 14}px"><span class="box"></span><span class="name">${esc(r.node.name)}${sel.has(r.node.id) && r.path.length ? `<small class="context">${esc(r.path.join(' / '))}</small>` : ''}</span><span class="count">${r.node.count || ''}</span></li>`;
      }).join('') : '<li class="empty">No boards yet. Type a name to create one.</li>';
      const n = sel.size;
      footText.textContent = n ? `${n} board${n > 1 ? 's' : ''} selected` : 'No board (saved to library)';
      footBtn.textContent = bar.isSaved() ? 'Done' : 'Save';
      position();
      const a = ul.querySelector('li.active');
      if (a) a.scrollIntoView({ block: 'nearest' });
    }

    function selectable(i) { return rows[i] && !rows[i].folder; }
    function move(d) {
      if (!rows.length) return;
      let i = active;
      for (let k = 0; k < rows.length; k++) { i = (i + d + rows.length) % rows.length; if (selectable(i)) break; }
      active = i; render();
    }
    async function activate(i) {
      const r = rows[i];
      if (!r || r.folder) return;
      if (r.create) {
        footText.textContent = 'Creating…';
        const res = await window.AdVault.createBoard(r.create, null);
        if (res.node) {
          nodes = await window.AdVault.getTree();
          bar.validBoardIds = new Set(nodes.filter(n => n.type === 'board').map(n => n.id));
          input.value = '';
          await bar.toggleBoard(res.node.id, true);
        } else footText.textContent = res.error || 'Could not create board';
        render();
        return;
      }
      await bar.toggleBoard(r.node.id, !bar.selection.has(r.node.id));
      render();
    }

    active = rows.findIndex((_, i) => selectable(i));
    render();
    if (active < 0) active = 0;
    input.addEventListener('input', () => { active = -1; render(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
      else if (e.key === 'Enter') { e.preventDefault(); if (e.metaKey || e.ctrlKey) footBtn.click(); else activate(active); }
      else if (e.key === 'Escape') { e.preventDefault(); closePanel(); }
    });
    ul.addEventListener('click', (e) => { const li = e.target.closest('li[data-i]'); if (li) { active = +li.dataset.i; activate(active); } });
    footBtn.addEventListener('click', () => { const b = openFor; closePanel(); if (b && !b.isSaved()) b.save(); });
    input.focus();
  }

  // ---------------------------------------------------------------- bar

  /**
   * createBar({platform, key, getPayload}) -> HTMLElement (custom element host).
   * getPayload() returns (or resolves to) the platform payload for /api/ads/save,
   * or null if the ad data is not available yet.
   */
  function createBar(opts) {
    const host = document.createElement('advault-bar');
    host.setAttribute('data-advault-key', opts.key);
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style><div class="bar"><button class="btn" type="button"></button><button class="drop" type="button" title="Choose boards" aria-haspopup="listbox"></button><span class="msg"></span></div>`;
    for (const ev of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'keydown']) host.addEventListener(ev, stop);
    const btn = root.querySelector('.btn');
    const drop = root.querySelector('.drop');
    const msg = root.querySelector('.msg');

    const bar = {
      host,
      key: opts.key,
      selection: new Set(),
      busy: false,
      error: '',
      note: '',
      isSaved() { const s = window.AdVault.status(opts.key); return !!(s && s.saved); },
      async init() {
        const last = await window.AdVault.lastBoards();
        if (!this.isSaved()) this.selection = new Set(last.filter(id => !this.validBoardIds || this.validBoardIds.has(id)));
        this.update();
      },
      onPanelClosed() { this.update(); },
      async toggleBoard(id, on) {
        if (on) this.selection.add(id); else this.selection.delete(id);
        if (this.isSaved()) {
          const res = await window.AdVault.setBoards(opts.key, on ? [id] : [], on ? [] : [id]);
          this.error = res.error || '';
        }
        this.update();
      },
      async save() {
        if (!window.AdVault.session()) {
          const res = await window.AdVault.signIn();
          this.error = (res && res.error) || '';
          this.update();
          return;
        }
        if (this.busy) return;
        this.busy = true; this.error = ''; this.note = ''; this.update();
        try {
          const payload = await opts.getPayload();
          if (!payload) {
            this.error = 'Ad data not loaded yet. Scroll a little or reload, then try again.';
            return;
          }
          const res = await window.AdVault.save(opts.platform, opts.key, payload, [...this.selection]);
          if (res.error) this.error = res.error;
          else if (res.note) this.note = res.note;
        } catch (error) {
          this.error = error.message || 'Could not save ad. Try again.';
        } finally {
          this.busy = false;
          this.update();
        }
      },
      update() {
        const s = window.AdVault.status(opts.key);
        if (s && s.saved && this.error && !this.busy && this.lastStatus !== s) this.error = '';
        this.lastStatus = s;
        const signedIn = !!window.AdVault.session();
        if (s && s.saved && !this.busy) this.selection = new Set((s.boardIds || []).filter(id => !this.validBoardIds || this.validBoardIds.has(id)));
        btn.className = 'btn';
        drop.style.display = signedIn ? '' : 'none';
        msg.className = 'msg';
        msg.textContent = '';
        msg.title = '';
        if (!signedIn) { btn.disabled = false; if (this.error) { msg.className = 'msg err'; msg.textContent = this.error; msg.title = this.error; } btn.classList.add('signin'); btn.innerHTML = `${ICON.save}<span>Sign in to AdVault</span>`; return; }
        if (this.busy) { btn.disabled = true; btn.innerHTML = `${ICON.spin}<span>Saving…</span>`; }
        else if (this.error) { btn.disabled = false; btn.classList.add('error'); btn.innerHTML = `${ICON.warn}<span>Retry save</span>`; msg.className = 'msg err'; msg.textContent = this.error; msg.title = this.error; }
        else if (s && s.saved) { btn.disabled = false; btn.classList.add('saved'); btn.innerHTML = `${ICON.check}<span>Saved</span>`; msg.textContent = this.note || (s.savedBy && s.savedBy.length ? `by ${s.savedBy[0].split('@')[0]}${s.savedBy.length > 1 ? ` +${s.savedBy.length - 1}` : ''}` : ''); }
        else { btn.disabled = false; btn.innerHTML = `${ICON.save}<span>Save</span>`; }
        const n = this.selection.size;
        drop.textContent = n ? `${n} board${n > 1 ? 's' : ''} ▾` : 'Boards ▾';
      },
    };
    btn.addEventListener('click', () => {
      if (!window.AdVault.session()) { bar.save(); return; }
      if (bar.isSaved()) { openPanel(bar); return; }
      bar.save();
    });
    drop.addEventListener('click', () => openPanel(bar));
    host.__advaultBar = bar;
    window.AdVault.register(opts.key, bar);
    bar.init();
    return host;
  }

  window.AdVaultUI = { createBar, closePanel };
})();

/* Floating save bar for pages that show one item at a time (an Instagram post, a TikTok
 * video, a Pinterest pin, a YouTube Short). The platform script calls
 * AdVaultUI.floating(platform, key, getPayload, label) whenever the current item changes. */
(function () {
  'use strict';
  let wrap = null, current = null;
  window.AdVaultUI.floating = function (platform, key, getPayload, label) {
    if (!key) { if (wrap) wrap.style.display = 'none'; current = null; return; }
    if (current === key && wrap) { wrap.style.display = ''; return; }
    current = key;
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.setAttribute('data-advault-floating', '');
      Object.assign(wrap.style, { position: 'fixed', right: '18px', bottom: '18px', zIndex: '2147483645', background: '#fff', borderRadius: '12px', boxShadow: '0 8px 28px rgba(0,0,0,.22)', padding: '4px 12px', display: 'flex', alignItems: 'center', gap: '10px', font: '12px/1.2 "Open Sans",-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif', color: '#555', maxWidth: '420px' });
      (document.body || document.documentElement).appendChild(wrap);
    }
    wrap.style.display = '';
    wrap.innerHTML = '';
    const tag = document.createElement('span');
    tag.textContent = label || 'AdVault';
    tag.style.fontWeight = '600';
    tag.style.whiteSpace = 'nowrap';
    wrap.appendChild(tag);
    const old = wrap.__bar;
    if (old) window.AdVault.unregister(old.key, old);
    const host = window.AdVaultUI.createBar({ platform, key, getPayload });
    wrap.__bar = host.__advaultBar;
    wrap.appendChild(host);
  };

  /** Run fn on every in-app URL change (SPA navigation). */
  window.AdVaultUI.onUrlChange = function (fn) {
    let last = location.href;
    const check = () => { if (location.href !== last) { last = location.href; fn(); } };
    setInterval(check, 500);
    window.addEventListener('popstate', check);
  };
})();
