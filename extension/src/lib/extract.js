/* AdVault: pure extraction helpers (no DOM, no chrome APIs).
 * Loaded as a classic content script (exposes globalThis.AdVaultExtract) and by
 * node:test (module.exports). Keep this file dependency-free.
 */
(function (root) {
  'use strict';

  /** Parse one JSON document, or several (one per line, "for (;;);" prefixes,
   *  or back-to-back objects as Meta streams them in text/html GraphQL bodies). */
  function parseJsonDocs(text) {
    if (typeof text !== 'string' || !text) return [];
    let t = text.trim();
    if (t.startsWith('for (;;);')) t = t.slice(9);
    try { return [JSON.parse(t)]; } catch (_) { /* fall through */ }
    const out = [];
    for (const line of t.split('\n')) {
      const s = line.trim();
      if (!s) continue;
      try { out.push(JSON.parse(s)); continue; } catch (_) { /* split further */ }
      for (const chunk of splitObjects(s)) {
        try { out.push(JSON.parse(chunk)); } catch (_) { /* ignore fragment */ }
      }
    }
    return out;
  }

  /** Split "{...}{...}" into top-level balanced objects, string-aware. */
  function splitObjects(s) {
    const out = [];
    let depth = 0, start = -1, inStr = false, esc = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === '{') { if (depth === 0) start = i; depth++; }
      else if (c === '}') { depth--; if (depth === 0 && start >= 0) { out.push(s.slice(start, i + 1)); start = -1; } }
    }
    return out;
  }

  /** Iterative DFS over parsed JSON, collecting objects that satisfy pred. */
  function collect(value, pred, limit) {
    const out = [];
    const stack = [value];
    const max = limit || 5000;
    let steps = 0;
    while (stack.length && steps++ < 2e6) {
      const v = stack.pop();
      if (!v || typeof v !== 'object') continue;
      if (Array.isArray(v)) { for (let i = v.length - 1; i >= 0; i--) stack.push(v[i]); continue; }
      if (pred(v)) { out.push(v); if (out.length >= max) break; continue; }
      for (const k in v) if (Object.prototype.hasOwnProperty.call(v, k)) stack.push(v[k]);
    }
    return out;
  }

  // ------------------------------------------------------------- Meta

  const isMetaAd = (o) => (o.ad_archive_id || o.adArchiveID) && o.snapshot && typeof o.snapshot === 'object';

  /** All full ad objects (with snapshot) in a GraphQL/SSR/legacy text body. */
  function metaAdsFromText(text) {
    if (!text || text.indexOf('ad_archive_id') === -1 && text.indexOf('adArchiveID') === -1) return [];
    const ads = [];
    for (const doc of parseJsonDocs(text)) ads.push(...collect(doc, isMetaAd));
    return dedupe(ads.map(fixMetaIds));
  }

  function metaAdsFromJson(obj) {
    return dedupe(collect(obj, isMetaAd).map(fixMetaIds));
  }

  function fixMetaIds(a) {
    if (!a.ad_archive_id && a.adArchiveID) a.ad_archive_id = String(a.adArchiveID);
    a.ad_archive_id = String(a.ad_archive_id);
    return a;
  }

  function dedupe(ads) {
    const seen = new Map();
    for (const a of ads) {
      const prev = seen.get(a.ad_archive_id);
      // Prefer the richer object (more snapshot keys / more cards)
      if (!prev || richness(a) > richness(prev)) seen.set(a.ad_archive_id, a);
    }
    return [...seen.values()];
  }

  function richness(a) {
    const s = a.snapshot || {};
    return Object.keys(s).length + (s.cards || []).length * 2 + (s.videos || []).length * 3 + (s.images || []).length;
  }

  /** "Library ID: 123" (and a few locales) -> "123". */
  const LIB_ID_RE = /(?:Library ID|ID de la biblioteca|ID da biblioteca|ID de bibliothèque|Bibliotheks-ID|ID libreria|Library-ID)\s*[:：]\s*(\d{6,25})/i;
  function libraryIdFromText(t) {
    const m = LIB_ID_RE.exec(t || '');
    return m ? m[1] : null;
  }

  /** Ad ID from an Ad Library URL (?id=123). */
  function metaIdFromUrl(u) {
    try { const id = new URL(u).searchParams.get('id'); return id && /^\d{6,25}$/.test(id) ? id : null; } catch (_) { return null; }
  }

  const api = { parseJsonDocs, splitObjects, collect, metaAdsFromText, metaAdsFromJson, libraryIdFromText, metaIdFromUrl, dedupe };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.AdVaultExtract = Object.assign(root.AdVaultExtract || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
