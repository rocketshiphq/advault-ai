/* AdVault on TikTok (Creative Center, Ad Library, tiktok.com), Instagram, Pinterest,
 * YouTube Shorts and the LinkedIn Ad Library. Data comes from the pages' own JSON
 * (intercepted responses and server-rendered scripts); the DOM is only used to decide
 * where a Save button goes. */
(function () {
  'use strict';
  if (window.__advaultOthers) return;
  window.__advaultOthers = true;
  const X = window.AdVaultExtract;
  const P = window.AdVaultPlatforms;
  const UI = window.AdVaultUI;
  const H = location.hostname;
  const store = new Map(); // id -> payload

  const ready = (fn) => (document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', fn, { once: true }) : fn());
  function every(ms, fn) { let t = null; const run = () => { t = null; try { fn(); } catch (e) { console.debug('[AdVault]', e); } }; const kick = () => { if (!t) t = setTimeout(run, ms); }; ready(() => { run(); new MutationObserver(kick).observe(document.documentElement, { childList: true, subtree: true }); }); return kick; }
  function inlineBar(container, platform, id, where, getPayload) {
    if (!container || container.querySelector(':scope advault-bar')) return;
    const bar = UI.createBar({ platform, key: `${platform}_${id}`, getPayload: getPayload || (() => store.get(id) || null) });
    if (where === 'prepend') container.insertBefore(bar, container.firstChild); else container.appendChild(bar);
    return bar;
  }
  function scanJsonScripts(selector, onJson) {
    for (const s of document.querySelectorAll(selector)) {
      if (s.__advaultSeen) continue;
      s.__advaultSeen = true;
      try { onJson(JSON.parse(s.textContent), s); } catch (_) { onJson(null, s); }
    }
  }

  // ================================================================ TikTok Creative Center
  if (H === 'ads.tiktok.com') {
    window.AdVault.onHook((url, text) => { for (const m of P.collectText(text, P.isCCMaterial)) store.set(String(m.id), P.tiktokCC(m)); });
    every(500, () => {
      scanJsonScripts('script#__NEXT_DATA__', (j) => { if (j) for (const m of P.collectFrom(j, P.isCCMaterial)) store.set(String(m.id), P.tiktokCC(m)); });
      for (const a of document.querySelectorAll('a[href*="/creativecenter/topads/"]')) {
        const id = (a.getAttribute('href').match(/topads\/(\d{6,})/) || [])[1];
        if (!id) continue;
        const card = a.closest('[class*="TopadsVideoCard_card__"]') || a.closest('[class*="cardWrapper"]');
        if (card) inlineBar(card, 'tiktok', id, 'prepend');
      }
      // Detail pages (when signed in to Creative Center): one floating bar for the ad in the URL.
      const m = location.pathname.match(/\/topads\/(\d{6,})/);
      UI.floating('tiktok', m && store.has(m[1]) ? `tiktok_${m[1]}` : null, () => store.get(m[1]), 'Save this TikTok ad');
    });
    return;
  }

  // ================================================================ TikTok Ad Library
  if (H === 'library.tiktok.com') {
    window.AdVault.onHook((url, text) => {
      for (const d of X.parseJsonDocs(text)) {
        if (d && d.data && d.data.ad && d.data.advertiser) { store.set(String(d.data.ad.id), P.tiktokLibrary(d.data.ad, d.data.advertiser)); continue; }
        for (const ad of X.collect(d, P.isLibAd)) if (!store.has(String(ad.id)) || !store.get(String(ad.id)).text.cta) store.set(String(ad.id), P.tiktokLibrary(ad, null));
      }
    });
    every(400, () => {
      for (const card of document.querySelectorAll('.ad_card, div[class*="ad_card"]')) {
        const a = card.querySelector('a[href*="ad_id="]');
        const id = a && new URL(a.href, location.href).searchParams.get('ad_id');
        if (id) inlineBar(card, 'tiktok', id, 'append');
      }
      const id = new URLSearchParams(location.search).get('ad_id');
      const host = id && (document.querySelector('.ad_unique_identifier') || document.querySelector('.detail_container'));
      if (host && !document.querySelector('.detail_container advault-bar')) inlineBar(host.parentElement || host, 'tiktok', id, 'append');
    });
    return;
  }

  // ================================================================ tiktok.com (organic)
  if (/(^|\.)tiktok\.com$/.test(H)) {
    const add = (it) => store.set(String(it.id), P.tiktokOrganic(it));
    window.AdVault.onHook((url, text) => { for (const it of P.collectText(text, P.isTTItem)) add(it); });
    const kick = every(600, () => {
      scanJsonScripts('script#__UNIVERSAL_DATA_FOR_REHYDRATION__, script#SIGI_STATE, script#__NEXT_DATA__', (j) => { if (j) for (const it of P.collectFrom(j, P.isTTItem)) add(it); });
      const m = location.pathname.match(/\/(?:video|photo)\/(\d{8,})/);
      if (m) { UI.floating('tiktok_organic', store.has(m[1]) ? `tiktok_organic_${m[1]}` : null, () => store.get(m[1]), 'Save this TikTok'); return; }
      // For You / profile feeds: the active video is the one in view.
      const vids = [...document.querySelectorAll('[data-e2e="recommend-list-item-container"], article[data-e2e*="recommend"], [id^="one-column-item"]')];
      const inView = vids.find((v) => { const r = v.getBoundingClientRect(); return r.top < innerHeight * 0.5 && r.bottom > innerHeight * 0.5; });
      const link = inView && inView.querySelector('a[href*="/video/"]');
      const id = link && (link.getAttribute('href').match(/\/video\/(\d{8,})/) || [])[1];
      UI.floating('tiktok_organic', id && store.has(id) ? `tiktok_organic_${id}` : null, () => store.get(id), 'Save this TikTok');
    });
    window.addEventListener('scroll', kick, { passive: true });
    UI.onUrlChange(kick);
    return;
  }

  // ================================================================ Instagram
  if (/(^|\.)instagram\.com$/.test(H)) {
    const add = (m) => store.set(m.code, P.instagram(m));
    window.AdVault.onHook((url, text) => { for (const m of P.collectText(text, P.isIGMedia)) add(m); });
    const kick = every(600, () => {
      scanJsonScripts('script[type="application/json"]', (j, s) => { if (j && /video_versions|image_versions2|carousel_media/.test(s.textContent)) for (const m of P.collectFrom(j, P.isIGMedia)) add(m); });
      // Feed posts (signed in): one bar per <article>, keyed by its permalink.
      for (const art of document.querySelectorAll('article')) {
        const a = art.querySelector('a[href*="/p/"], a[href*="/reel/"]');
        const code = a && (a.getAttribute('href').match(/\/(?:p|reel)\/([\w-]{5,40})/) || [])[1];
        if (code && store.has(code)) inlineBar(art, 'instagram', code, 'append');
      }
      const m = location.pathname.match(/\/(?:p|reel|reels)\/([\w-]{5,40})/);
      UI.floating('instagram', m && store.has(m[1]) ? `instagram_${m[1]}` : null, () => store.get(m[1]), 'Save this post');
    });
    UI.onUrlChange(kick);
    return;
  }

  // ================================================================ Pinterest
  if (/(^|\.)pinterest\.[a-z.]+$/.test(H)) {
    const raw = [];
    // Logged-in SPA requests can use the classic PinResource schema rather than Relay.
    const isPin = (p) => P.isPin(p) || (p && /^\d{5,}$/.test(String(p.id)) && p.type === 'pin' && (p.images || p.videos));
    const collectPins = (j) => P.collectFrom(j, isPin).map((p) => {
      if (P.isPin(p)) return p;
      const pinner = p.pinner || {};
      return { ...p, entityId: String(p.id), images_orig: (p.images || {}).orig, images_736x: (p.images || {})['736x'],
        pinner: { ...pinner, fullName: pinner.fullName || pinner.full_name, imageMediumUrl: pinner.imageMediumUrl || pinner.image_medium_url },
        createdAt: p.created_at, isPromoted: p.is_promoted, storyPinData: p.story_pin_data };
    });
    const rebuild = () => { for (const [id, p] of P.mergePins(raw)) store.set(id, P.pinterest(p)); };
    const kick = every(600, () => {
      let n = 0;
      for (const s of document.querySelectorAll('script[data-relay-completed-request]')) {
        if (s.__advaultSeen) continue;
        s.__advaultSeen = true;
        const j = P.pinterestRelayJson(s.textContent);
        if (j) { raw.push(...collectPins(j)); n++; }
      }
      scanJsonScripts('script#__PWS_INITIAL_PROPS__, script#__PWS_DATA__', (j) => { if (j) { raw.push(...collectPins(j)); n++; } });
      if (n) rebuild();
      const m = location.pathname.match(/\/pin\/(\d{5,})/);
      UI.floating('pinterest', m && store.has(m[1]) ? `pinterest_${m[1]}` : null, () => store.get(m[1]), 'Save this pin');
    });
    window.AdVault.onHook((url, text) => {
      const found = X.parseJsonDocs(text).flatMap(collectPins);
      if (found.length) { raw.push(...found); rebuild(); kick(); }
    });
    UI.onUrlChange(kick);
    return;
  }

  // ================================================================ YouTube Shorts
  if (/(^|\.)youtube\.com$/.test(H)) {
    const add = (pr) => store.set(pr.videoDetails.videoId, P.youtube(pr));
    window.AdVault.onHook((url, text) => { for (const pr of P.collectText(text, P.isYTPlayer)) add(pr); });
    const kick = every(700, () => {
      for (const s of document.querySelectorAll('script:not([src])')) {
        if (s.__advaultSeen) continue;
        s.__advaultSeen = true;
        const t = s.textContent;
        const i = t.indexOf('ytInitialPlayerResponse = {');
        if (i < 0) continue;
        const objs = X.splitObjects(t.slice(t.indexOf('{', i)));
        try { const pr = JSON.parse(objs[0]); if (P.isYTPlayer(pr)) add(pr); } catch (_) { /* ignore */ }
      }
      const m = location.pathname.match(/^\/shorts\/([\w-]{6,20})/);
      UI.floating('youtube', m && store.has(m[1]) ? `youtube_${m[1]}` : null, () => store.get(m[1]), 'Save this Short');
    });
    UI.onUrlChange(kick);
    return;
  }

  // ================================================================ LinkedIn Ad Library
  // LinkedIn serves the Ad Library as server-rendered HTML (no JSON API), so the card is read
  // from the DOM. Detail pages keep the creative and About ad metadata in separate rails.
  if (/(^|\.)linkedin\.com$/.test(H) && location.pathname.startsWith('/ad-library')) {
    const fromCard = (root, id, metadata = root) => {
      const creative = root.matches('.base-ad-preview-card') ? root : root.querySelector('.base-ad-preview-card') || root;
      // A selector list follows DOM order, not fallback priority ("Promoted" can occur first).
      const text = (...selectors) => {
        for (const selector of selectors) for (const el of creative.querySelectorAll(selector)) {
          const value = el.textContent.trim();
          if (value) return value;
        }
        return '';
      };
      const imgs = [...root.querySelectorAll('img')].map((i) => i.currentSrc || i.src).filter((u) => /licdn\.com/.test(u) && !/profile-displayphoto|company-logo/.test(u));
      const logo = [...root.querySelectorAll('img')].map((i) => i.src).find((u) => /company-logo|profile-displayphoto/.test(u));
      const media = [];
      for (const v of root.querySelectorAll('video')) {
        let sources = [];
        try { sources = JSON.parse(v.getAttribute('data-sources') || '[]').map((x) => x.src); } catch (_) { /* ignore */ }
        sources.push(v.currentSrc, v.getAttribute('src'), ...[...v.querySelectorAll('source')].map((s) => s.getAttribute('src') || s.src));
        sources = [...new Set(sources.filter((u) => typeof u === 'string' && /^https:\/\//.test(u)))];
        if (sources.length) media.push({ kind: 'video', sources, poster: v.getAttribute('data-poster-url') || v.poster });
      }
      const docPages = [...root.querySelectorAll('[class*="document"] img, .ssplayer-virus-scan-container img')].map((i) => i.src);
      for (const u of (docPages.length ? docPages : media.length ? [] : imgs).slice(0, 20)) media.push({ kind: 'image', sources: [u] });
      const multi = media.length > 1;
      if (multi) media.forEach((m, i) => { m.role = 'card'; m.card = i; });
      const link = [...root.querySelectorAll('a[href]')].map((a) => a.href).find((h) => !/linkedin\.com/.test(new URL(h, location.href).hostname));
      const ran = (metadata.textContent.match(/Ran from ([A-Za-z]{3} \d{1,2}, \d{4}) to ([A-Za-z]{3} \d{1,2}, \d{4})/) || []);
      const iso = (d) => { const t = Date.parse(d + ' UTC'); return isNaN(t) ? '' : new Date(t).toISOString().slice(0, 10); };
      return {
        adId: id, source: 'ad_library', url: `https://www.linkedin.com/ad-library/detail/${id}`,
        brand: { name: text('[data-tracking-control-name="ad_library_ad_preview_advertiser"]', '.base-ad-preview-card__header a', ':scope > div:first-child .font-bold', 'a[href*="/company/"]', 'h1, h2, h3'), avatarSource: logo || '' },
        text: { body: text('.commentary__content', '[class*="commentary"]', 'p'), title: text('.sponsored-content-headline h2', '[class*="headline"]', 'h4'), cta: text('[data-tracking-control-name="ad_library_ad_detail_cta"]', '[class*="cta"]', 'button span'), landingUrl: link || '' },
        startDate: iso(ran[1] || ''), endDate: iso(ran[2] || ''),
        platforms: ['linkedin'], format: multi ? 'carousel' : media[0] && media[0].kind === 'video' ? 'video' : 'image',
        cards: multi ? media.map(() => ({})) : [], media,
      };
    };
    const detailReads = new Map();
    const needsVideo = (card) => /\bvideo ad\b/i.test(card.getAttribute('aria-label') || '') || card.querySelectorAll('video').length > 0 || [...card.querySelectorAll('img')].some((i) => /\/videocover[-/]/.test(i.currentSrc || i.src));
    function readForSave(card, id, metadata) {
      const current = fromCard(card, id, metadata);
      if (current.media.some((m) => m.kind === 'video') || !needsVideo(card)) { store.set(id, current); return current; }
      if (!detailReads.has(id)) {
        const pending = (async () => {
          const url = `https://www.linkedin.com/ad-library/detail/${id}`;
          const res = await fetch(url, { credentials: 'same-origin' });
          if (!res.ok) throw new Error('LinkedIn video detail could not load. Open View details and try again.');
          const resolved = new URL(res.url || url);
          if (resolved.origin !== 'https://www.linkedin.com' || resolved.pathname.replace(/\/$/, '') !== `/ad-library/detail/${id}`) throw new Error('LinkedIn video detail is unavailable. Open View details and try again.');
          const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
          const creative = doc.querySelector('.ad-detail-left-rail');
          if (!creative) throw new Error('LinkedIn video detail is unavailable. Open View details and try again.');
          const payload = fromCard(creative, id, doc.querySelector('.ad-detail-right-rail') || creative);
          if (!payload.media.some((m) => m.kind === 'video')) throw new Error('LinkedIn video has not loaded. Open View details and try again.');
          store.set(id, payload);
          return payload;
        })();
        detailReads.set(id, pending);
        pending.catch(() => { detailReads.delete(id); });
      }
      return detailReads.get(id);
    }
    every(700, () => {
      const detail = location.pathname.match(/\/ad-library\/detail\/(\d+)/);
      const cards = detail ? [document.querySelector('.ad-detail-left-rail') || document.querySelector('main')].filter(Boolean) : [...document.querySelectorAll('.base-ad-preview-card')];
      for (const card of cards) {
        const a = detail ? null : card.querySelector('a[href*="/ad-library/detail/"]') || card.closest('a[href*="/ad-library/detail/"]');
        const id = detail ? detail[1] : a && (a.getAttribute('href').match(/detail\/(\d+)/) || [])[1];
        if (!id || card.querySelector('advault-bar')) continue;
        const read = () => fromCard(card, id, detail ? document.querySelector('.ad-detail-right-rail') || card : card);
        store.set(id, read());
        const bar = inlineBar(card, 'linkedin', id, 'append', () => readForSave(card, id, detail ? document.querySelector('.ad-detail-right-rail') || card : card));
        if (bar) bar.addEventListener('mousedown', () => store.set(id, read()), true);
      }
    });
  }
})();
