/* AdVault on the Meta Ad Library (facebook.com/ads/library).
 * Data: ads from intercepted GraphQL responses (via the MAIN-world hook) and from the
 * server-rendered JSON scripts (search results and the single-ad deeplink view).
 * Cards: roots tagged by the hook from React fiber props (data-advault-card), with a
 * text fallback ("Library ID: N") if Meta ever changes its component props. */
(function () {
  'use strict';
  if (window.__advaultMeta) return;
  window.__advaultMeta = true;
  const X = window.AdVaultExtract;
  const ads = new Map(); // ad_archive_id -> raw collated_results object

  function addAds(list) {
    for (const a of list) {
      const prev = ads.get(a.ad_archive_id);
      if (!prev || X.dedupe([prev, a])[0] === a) ads.set(a.ad_archive_id, a);
    }
  }

  window.AdVault.onHook((url, text) => addAds(X.metaAdsFromText(text)));

  const seenScripts = new WeakSet();
  function scanScripts() {
    for (const s of document.querySelectorAll('script[type="application/json"]')) {
      if (seenScripts.has(s)) continue;
      seenScripts.add(s);
      const t = s.textContent;
      if (t && (t.includes('ad_archive_id') || t.includes('adArchiveID'))) {
        try { addAds(X.metaAdsFromJson(JSON.parse(t))); } catch (_) { addAds(X.metaAdsFromText(t)); }
      }
    }
  }

  function payloadFor(id) {
    const raw = ads.get(id);
    return raw ? raw : null;
  }

  function mount(card, id) {
    if (card.querySelector(':scope > advault-bar, :scope > div > advault-bar')) return;
    const bar = window.AdVaultUI.createBar({ platform: 'meta', key: `meta_${id}`, getPayload: () => payloadFor(id) });
    bar.style.margin = '0 12px';
    // A stable position regardless of when Meta renders its info header/separator.
    card.insertBefore(bar, card.firstChild);
  }

  let lastFallback = 0;
  let fallbackTimer = null;
  function scanCards() {
    for (const card of document.querySelectorAll('[data-advault-card]')) mount(card, card.getAttribute('data-advault-card'));
    if (fallbackTimer !== null) return;
    const wait = 2500 - (Date.now() - lastFallback);
    // An untagged card can finish rendering before the throttle expires.
    if (wait > 0) fallbackTimer = setTimeout(runFallback, wait);
    else runFallback();
  }

  function runFallback() {
    fallbackTimer = null;
    lastFallback = Date.now();
    fallbackScan();
  }

  // Fallback: a "Library ID: N" label inside an untagged card.
  function fallbackScan() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeValue && n.nodeValue.length < 80 && /\d{6,}/.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP),
    });
    const found = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const id = X.libraryIdFromText(n.nodeValue) || X.libraryIdFromText(n.parentElement && n.parentElement.textContent);
      if (id) found.push([n.parentElement, id]);
    }
    for (const [el, id] of found) {
      if (!el || el.closest('[data-advault-card], advault-bar')) continue;
      // Climb to the largest ancestor that still contains exactly one Library ID.
      let card = el;
      while (card.parentElement && card.parentElement !== document.body) {
        const ids = (card.parentElement.innerText || '').match(/\b\d{12,25}\b/g) || [];
        const libCount = ((card.parentElement.innerText || '').match(/Library ID/gi) || []).length;
        if (libCount > 1 || new Set(ids).size > 3) break;
        card = card.parentElement;
      }
      if (card.getBoundingClientRect().width < 200) continue;
      card.setAttribute('data-advault-card', id);
      card.setAttribute('data-advault-fallback', '');
      mount(card, id);
    }
  }

  let t = null;
  const tick = () => { if (!t) t = setTimeout(() => { t = null; scanScripts(); scanCards(); }, 300); };
  function start() {
    scanScripts();
    scanCards();
    new MutationObserver(tick).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-advault-card'] });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();

  // Exposed for debugging and e2e checks
  window.__advaultMetaAds = ads;
})();
