/* AdVault page hook: runs in the page's MAIN world at document_start.
 * 1. Mirrors JSON/text network responses that carry ad data to the extension's
 *    isolated content script (window.postMessage). Covers fetch and XHR.
 * 2. On the Meta Ad Library, tags each ad card's root element with
 *    data-advault-card="<ad_archive_id>" using React fiber props, so the content
 *    script can mount a button without relying on CSS class names.
 * It never changes a request or response.
 */
(() => {
  'use strict';
  if (window.__advaultHookInstalled) return;
  window.__advaultHookInstalled = true;

  const H = location.hostname;
  const RULES = [
    { host: /(^|\.)facebook\.com$/, url: /\/api\/graphql|\/ads\/library\/async|\/ads\/library\//, marker: /ad_archive_id|adArchiveID/ },
    { host: /(^|\.)tiktok\.com$/, url: /./, marker: /"(video_info|videoInfo|playAddr|play_addr|itemList|item_list|materials|ad_id|adId|videos)"/ },
    { host: /(^|\.)instagram\.com$/, url: /graphql|\/api\/v1\//, marker: /video_versions|image_versions2|carousel_media/ },
    { host: /(^|\.)pinterest\.[a-z.]+$/, url: /\/resource\/|\/_\/graphql/, marker: /"images"|images_orig|imageLargeUrl|video_list|videoList|story_pin_data|storyPinData|carousel_data|carouselData/ },
    { host: /(^|\.)youtube\.com$/, url: /\/youtubei\/v1\/(reel|player|next)/, marker: /videoDetails|reelWatchSequence|playerResponse|"videoId"/ },
    { host: /(^|\.)linkedin\.com$/, url: /ad-library/, marker: /ad-library|adLibrary/ },
  ];
  const rule = RULES.find((r) => r.host.test(H));
  if (!rule) return;

  const MAX_TEXT = 15 * 1024 * 1024;
  const buffer = [];
  let ready = false;

  let buffered = 0;
  function post(url, text) {
    if (!text || text.length > MAX_TEXT || !rule.marker.test(text)) return;
    const msg = { __advault: 'hook', url: String(url || ''), text };
    if (ready) { window.postMessage(msg, location.origin); return; }
    // Until the content script says it is listening, keep a bounded backlog.
    buffer.push(msg);
    buffered += text.length;
    while (buffer.length > 100 || buffered > 40 * 1024 * 1024) buffered -= buffer.shift().text.length;
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__advault !== 'ready') return;
    ready = true;
    for (const m of buffer.splice(0)) window.postMessage(m, location.origin);
    buffered = 0;
  });

  const okType = (ct) => !ct || /json|text|javascript/i.test(ct);

  // ---- fetch
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input, init) {
      const p = origFetch.apply(this, arguments);
      try {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const abs = new URL(url, location.href).href;
        if (rule.url.test(abs)) {
          p.then((res) => {
            try {
              if (!okType(res.headers.get('content-type'))) return;
              res.clone().text().then((t) => post(abs, t)).catch(() => {});
            } catch (_) { /* ignore */ }
          }).catch(() => {});
        }
      } catch (_) { /* ignore */ }
      return p;
    };
  }

  // ---- XHR
  const X = XMLHttpRequest.prototype;
  const origOpen = X.open;
  const origSend = X.send;
  X.open = function (method, url) {
    try { this.__advaultUrl = new URL(url, location.href).href; } catch (_) { this.__advaultUrl = ''; }
    return origOpen.apply(this, arguments);
  };
  X.send = function () {
    if (this.__advaultUrl && rule.url.test(this.__advaultUrl)) {
      this.addEventListener('load', function () {
        try {
          const rt = this.responseType;
          if (rt === '' || rt === 'text') post(this.__advaultUrl, this.responseText);
          else if (rt === 'json' && this.response) post(this.__advaultUrl, JSON.stringify(this.response));
        } catch (_) { /* ignore */ }
      });
    }
    return origSend.apply(this, arguments);
  };

  // ---- Meta: tag card roots from React fiber props (ID only; data comes from responses)
  if (!/(^|\.)facebook\.com$/.test(H) || !location.pathname.startsWith('/ads/library')) return;

  function fiberAdId(el) {
    let key = null;
    for (const k in el) { if (k.startsWith('__reactFiber')) { key = k; break; } }
    if (!key) return null;
    let f = el[key];
    for (let d = 0; f && d < 2; d++, f = f.child) {
      const p = f.memoizedProps;
      if (!p || typeof p !== 'object') continue;
      for (const k in p) {
        const v = p[k];
        if (v && typeof v === 'object' && !Array.isArray(v) && v.ad_archive_id && /^\d{6,25}$/.test(String(v.ad_archive_id))) return String(v.ad_archive_id);
      }
    }
    return null;
  }

  function scan() {
    if (!document.body) return;
    const divs = document.body.querySelectorAll('div:not([data-advault-scanned])');
    for (const el of divs) {
      el.setAttribute('data-advault-scanned', '');
      const id = fiberAdId(el);
      if (!id) continue;
      if (el.parentElement && el.parentElement.closest(`[data-advault-card="${id}"]`)) continue;
      el.setAttribute('data-advault-card', id);
    }
  }

  let timer = null;
  const schedule = () => { if (!timer) timer = setTimeout(() => { timer = null; try { scan(); } catch (_) { /* ignore */ } }, 250); };
  const start = () => { new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true }); schedule(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
