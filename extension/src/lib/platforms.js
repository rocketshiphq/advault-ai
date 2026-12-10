/* AdVault: pure builders that turn each platform's own JSON into AdVault's canonical
 * payload ({adId, source, url, brand, text, startDate, endDate, stats, extra, media,
 * cards, format}). The backend re-validates everything. No DOM or chrome APIs here.
 * Field paths come from research/probe/* (observed 2026-10-21). */
(function (root) {
  'use strict';
  const X = root.AdVaultExtract || (typeof require === 'function' ? require('./extract.js') : null);
  const s = (v) => (v == null ? '' : String(v));
  const num = (v) => (v == null || v === '' ? undefined : Number(String(v).replace(/[^\d.]/g, '')) || undefined);
  const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  const uniq = (a) => [...new Set(a.filter(Boolean))];

  // ------------------------------------------------------------ TikTok Creative Center (Top Ads)
  function isCCMaterial(o) { return o && o.video_info && o.id && ('ad_title' in o || 'industry_key' in o); }
  function tiktokCC(m) {
    const v = m.video_info || {};
    const urls = v.video_url || {};
    return {
      adId: s(m.id), source: 'creative_center',
      url: `https://ads.tiktok.com/business/creativecenter/topads/${m.id}/pc/en`,
      brand: { name: s(m.brand_name) },
      text: { body: s(m.ad_title) },
      stats: compact({ likes: num(m.like), ctr: m.ctr, budgetLevel: m.cost, durationSeconds: v.duration }),
      extra: compact({ industry: m.industry_key, objective: m.objective_key, videoId: v.vid }),
      platforms: ['tiktok'],
      format: 'video',
      media: [{ kind: 'video', sources: uniq(['1080p', '720p', '540p', '480p', '360p'].map((k) => urls[k])), poster: v.cover }],
    };
  }

  // ------------------------------------------------------------ TikTok Ad Library (EU DSA)
  function isLibAd(o) { return o && o.id && /^\d{6,}$/.test(String(o.id)) && 'first_shown_date' in o && ('videos' in o || 'image_urls' in o); }
  function tiktokLibrary(ad, advertiser) {
    const vids = (ad.videos || []).filter((v) => v && v.video_url);
    const imgs = vids.length ? [] : (ad.image_urls || []).filter(Boolean);
    const u = (advertiser && advertiser.tt_user) || {};
    const media = vids.map((v) => ({ kind: 'video', sources: [v.video_url], poster: v.cover_img }))
      .concat(imgs.map((url, i) => ({ kind: 'image', sources: [url], role: imgs.length > 1 ? 'card' : 'main', card: imgs.length > 1 ? i : undefined })));
    return {
      adId: s(ad.id), source: 'ad_library',
      url: `https://library.tiktok.com/ads/detail/?ad_id=${ad.id}`,
      brand: compact({ name: s((advertiser && advertiser.name) || ad.name), id: s((advertiser && advertiser.adv_biz_ids) || ''), avatarSource: u.avatar_url, profileUrl: u.username ? `https://www.tiktok.com/@${u.username}` : '' }),
      text: compact({ body: s(ad.title), cta: s(ad.call_to_action), landingUrl: s(ad.external_url || ad.download_url) }),
      startDate: ad.first_shown_date, endDate: ad.last_shown_date,
      stats: compact({ reach: ad.estimated_audience, impressions: ad.impression || undefined, spend: ad.spent }),
      extra: compact({ objective: ad.advertising_objective, sponsor: advertiser && advertiser.sponsor, registryLocation: advertiser && advertiser.registry_location }),
      platforms: ['tiktok'],
      format: vids.length ? 'video' : imgs.length > 1 ? 'carousel' : 'image',
      cards: imgs.length > 1 ? imgs.map(() => ({})) : [],
      media,
    };
  }

  // ------------------------------------------------------------ TikTok organic (tiktok.com)
  function isTTItem(o) { return o && o.id && o.video && o.author && ('desc' in o) && (o.video.playAddr || o.video.downloadAddr || o.video.bitrateInfo); }
  function tiktokOrganic(it) {
    const v = it.video || {};
    const ladder = (v.bitrateInfo || []).flatMap((b) => ((b.PlayAddr || {}).UrlList || []));
    const a = it.author || {};
    const images = ((it.imagePost || {}).images || []).map((im) => ((im.imageURL || {}).urlList || [])[0]).filter(Boolean);
    const media = images.length
      ? images.map((url, i) => ({ kind: 'image', sources: [url], role: 'card', card: i }))
      : [{ kind: 'video', sources: uniq([v.downloadAddr, v.playAddr, ...ladder]), poster: v.originCover || v.cover }];
    return {
      adId: s(it.id), source: it.isAd ? 'organic_ad' : 'organic',
      url: `https://www.tiktok.com/@${a.uniqueId}/video/${it.id}`,
      brand: compact({ name: s(a.nickname || a.uniqueId), id: s(a.uniqueId), avatarSource: a.avatarLarger || a.avatarMedium || a.avatarThumb, profileUrl: a.uniqueId ? `https://www.tiktok.com/@${a.uniqueId}` : '' }),
      text: { body: s(it.desc) },
      startDate: num(it.createTime),
      stats: compact({ plays: num((it.stats || {}).playCount), likes: num((it.stats || {}).diggCount), comments: num((it.stats || {}).commentCount), shares: num((it.stats || {}).shareCount), saves: num((it.stats || {}).collectCount), durationSeconds: v.duration }),
      extra: compact({ music: (it.music || {}).title, isAd: !!it.isAd }),
      platforms: ['tiktok'],
      format: images.length > 1 ? 'carousel' : images.length ? 'image' : 'video',
      cards: images.length > 1 ? images.map(() => ({})) : [],
      media,
    };
  }

  // ------------------------------------------------------------ Instagram
  function isIGMedia(o) { return o && o.code && /^[\w-]{5,40}$/.test(o.code) && (o.video_versions || o.image_versions2 || o.carousel_media) && (o.user || o.owner || o.taken_at); }
  function igBest(o) {
    if (o.video_versions && o.video_versions.length) return { kind: 'video', sources: uniq(o.video_versions.map((v) => v.url)), poster: ((o.image_versions2 || {}).candidates || [])[0]?.url };
    const c = ((o.image_versions2 || {}).candidates || []).slice().sort((a, b) => (b.width || 0) - (a.width || 0));
    const url = (c[0] && c[0].url) || o.display_uri;
    return url ? { kind: 'image', sources: [url] } : null;
  }
  function instagram(m) {
    const u = m.user || m.owner || {};
    const kids = (m.carousel_media || []).map(igBest).filter(Boolean).map((x, i) => ({ ...x, role: 'card', card: i }));
    const main = kids.length ? kids : [igBest(m)].filter(Boolean);
    const isReel = m.product_type === 'clips' || m.media_type === 2;
    return {
      adId: s(m.code), source: 'organic',
      url: `https://www.instagram.com/${isReel ? 'reel' : 'p'}/${m.code}/`,
      brand: compact({ name: s(u.full_name || u.username), id: s(u.username), avatarSource: u.profile_pic_url, profileUrl: u.username ? `https://www.instagram.com/${u.username}/` : '' }),
      text: { body: s((m.caption || {}).text || '') },
      startDate: num(m.taken_at),
      stats: compact({ likes: num(m.like_count), comments: num(m.comment_count), plays: num(m.play_count || m.view_count) }),
      extra: compact({ productType: m.product_type, isPaidPartnership: m.is_paid_partnership }),
      platforms: ['instagram'],
      format: kids.length > 1 ? 'carousel' : main[0] && main[0].kind === 'video' ? 'video' : 'image',
      cards: kids.length > 1 ? kids.map(() => ({})) : [],
      media: main,
    };
  }

  // ------------------------------------------------------------ Pinterest
  function isPin(o) { return o && o.entityId && /^\d{5,}$/.test(String(o.entityId)) && (o.__typename === 'Pin' || o.images_orig || o.imageLargeUrl || o.videos !== undefined) && !o.username; }
  /** Pins arrive as several partial objects (basic + closeup). Merge them. */
  function mergePins(list) {
    const out = new Map();
    for (const p of list) out.set(String(p.entityId), Object.assign(out.get(String(p.entityId)) || {}, ...Object.entries(p).filter(([, v]) => v != null).map(([k, v]) => ({ [k]: v }))));
    return out;
  }
  function pinVideo(v) {
    if (!v) return null;
    const list = v.videoList || v.video_list || {};
    const mp4 = [list.v720P, list.V_720P, list.vEXP7, list.V_EXP7].map((x) => x && x.url).filter((u) => u && /\.mp4/.test(u));
    const fromUrls = (v.videoUrls || []).filter((u) => /\.mp4/.test(u)).sort((a, b) => (/expMp4/.test(b) ? 1 : 0) - (/expMp4/.test(a) ? 1 : 0));
    const sources = uniq([...mp4, ...fromUrls]);
    const anyList = Object.values(list).find((x) => x && x.thumbnail);
    return sources.length ? { kind: 'video', sources, poster: anyList && anyList.thumbnail } : null;
  }
  function pinterest(p) {
    const pinner = p.pinner || {};
    const img = (p.images_orig && p.images_orig.url) || p.imageLargeUrl || (p.images_736x && p.images_736x.url);
    const vid = pinVideo(p.videos);
    const pages = ((p.storyPinData || {}).pages || []);
    const story = pages.map((pg) => {
      const b = (pg.blocks || [])[0] || {};
      const vb = pinVideo(b.video || (pg.video || null));
      if (vb) return vb;
      const u = (b.image && (b.image.images || {}).originals && b.image.images.originals.url) || (b.images_750x && b.images_750x.url) || (b.image && b.image.url);
      return u ? { kind: 'image', sources: [u] } : null;
    }).filter(Boolean).map((x, i) => ({ ...x, role: 'card', card: i }));
    const media = story.length > 1 ? story : vid ? [{ ...vid, poster: vid.poster || img }] : img ? [{ kind: 'image', sources: [img] }] : [];
    const title = s(p.title || p.gridTitle || p.closeupUnifiedTitle);
    return {
      adId: s(p.entityId), source: p.isPromoted ? 'promoted' : 'organic',
      url: `https://www.pinterest.com/pin/${p.entityId}/`,
      brand: compact({ name: s(pinner.fullName || pinner.username || (p.linkDomain || {}).name || p.domain), id: s(pinner.username), avatarSource: pinner.imageMediumUrl || pinner.imageLargeUrl || pinner.imageSmallUrl, profileUrl: pinner.username ? `https://www.pinterest.com/${pinner.username}/` : '' }),
      text: compact({ title, body: s(p.description || p.seoDescription), landingUrl: s(p.link || ''), caption: s(p.domain || '') }),
      startDate: p.createdAt,
      stats: compact({ saves: num(((p.aggregatedPinData || {}).aggregatedStats || {}).saves), reactions: num(p.totalReactionCount) }),
      extra: compact({ board: (p.board || {}).name, isPromoted: !!p.isPromoted }),
      platforms: ['pinterest'],
      format: media.length > 1 ? 'carousel' : media[0] && media[0].kind === 'video' ? 'video' : 'image',
      cards: media.length > 1 ? media.map(() => ({})) : [],
      media,
    };
  }
  /** `window.__PWS_RELAY_REGISTER_COMPLETED_REQUEST__("<req>", {json})` script bodies. */
  function pinterestRelayJson(text) {
    const i = (text || '').indexOf('{"data"');
    if (i < 0) return null;
    const objs = X.splitObjects(text.slice(i));
    try { return objs.length ? JSON.parse(objs[0]) : null; } catch (_) { return null; }
  }

  // ------------------------------------------------------------ YouTube Shorts
  function isYTPlayer(o) { return o && o.videoDetails && o.videoDetails.videoId && (o.microformat || o.streamingData || o.playabilityStatus); }
  function youtube(pr) {
    const d = pr.videoDetails || {};
    const mf = (pr.microformat || {}).playerMicroformatRenderer || {};
    const thumbs = ((d.thumbnail || {}).thumbnails || []).slice().sort((a, b) => (b.width || 0) - (a.width || 0)).map((t) => t.url);
    const vertical = ((mf.thumbnail || {}).thumbnails || []).map((t) => t.url);
    return {
      adId: s(d.videoId), source: 'shorts',
      url: `https://www.youtube.com/shorts/${d.videoId}`,
      brand: compact({ name: s(d.author || mf.ownerChannelName), id: s(d.channelId || mf.externalChannelId), profileUrl: s(mf.ownerProfileUrl) }),
      text: compact({ title: s(d.title), body: s(d.shortDescription) }),
      startDate: mf.publishDate || mf.uploadDate,
      stats: compact({ views: num(d.viewCount || mf.viewCount), likes: num(mf.likeCount), durationSeconds: num(d.lengthSeconds) }),
      // The Short's video stream cannot be downloaded (signed, PO-token protected), so only the
      // thumbnail is re-hosted; the record keeps the link to watch it on YouTube.
      extra: { videoNotStored: true },
      platforms: ['youtube'],
      format: 'video',
      media: [{ kind: 'image', sources: uniq([...vertical, `https://i.ytimg.com/vi/${d.videoId}/maxresdefault.jpg`, ...thumbs]) }],
    };
  }

  // ------------------------------------------------------------ generic collection
  function collectFrom(json, pred) { return X.collect(json, pred); }
  function collectText(text, pred) {
    const out = [];
    for (const d of X.parseJsonDocs(text)) out.push(...X.collect(d, pred));
    return out;
  }

  const api = { tiktokCC, tiktokLibrary, tiktokOrganic, instagram, pinterest, youtube, mergePins, pinterestRelayJson,
    isCCMaterial, isLibAd, isTTItem, isIGMedia, isPin, isYTPlayer, collectFrom, collectText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.AdVaultPlatforms = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
