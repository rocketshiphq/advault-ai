// Run: node --test extension/test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const X = require('../src/lib/extract.js');
const P = require('../src/lib/platforms.js');

const fx = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8');
const json = (f) => JSON.parse(fx(f));

// ------------------------------------------------------------------ Meta
test('GraphQL pagination body (text/html, one JSON per line) yields full ad objects', () => {
  const ads = X.metaAdsFromText(fx('graphql-pagination.txt'));
  assert.equal(ads.length >= 3, true);
  for (const a of ads) {
    assert.match(a.ad_archive_id, /^\d+$/);
    assert.equal(typeof a.snapshot, 'object');
  }
});

test('Server-rendered ScheduledServerJS script yields ads without a hard-coded path', () => {
  const ads = X.metaAdsFromJson(json('ssr-search.json'));
  assert.equal(ads.length >= 1, true);
  assert.ok(ads[0].snapshot.display_format);
});

test('Concatenated objects, for (;;); prefix and garbage are handled', () => {
  const a = { ad_archive_id: '111111111', snapshot: { cards: [] } };
  const b = { ad_archive_id: '222222222', snapshot: { cards: [{}, {}] } };
  const text = 'for (;;);' + JSON.stringify({ payload: { results: [[a]] } }) + JSON.stringify({ data: { x: b } }) + '{"broken":';
  const ids = X.metaAdsFromText(text).map((x) => x.ad_archive_id).sort();
  assert.deepEqual(ids, ['111111111', '222222222']);
  assert.deepEqual(X.metaAdsFromText('{"nothing":1}'), []);
  assert.deepEqual(X.metaAdsFromText(''), []);
});

test('legacy adArchiveID objects are normalised and the richer duplicate wins', () => {
  const thin = { adArchiveID: 333333333, snapshot: { cards: [] } };
  const rich = { ad_archive_id: '333333333', snapshot: { cards: [{}, {}], videos: [{}] } };
  const out = X.dedupe([thin, rich].map((o) => X.metaAdsFromJson({ o })[0]));
  assert.equal(out.length, 1);
  assert.equal(out[0].snapshot.videos.length, 1);
});

test('Library ID text and Ad Library URLs', () => {
  assert.equal(X.libraryIdFromText('Library ID: 1430460357322830'), '1430460357322830');
  assert.equal(X.libraryIdFromText('ID de la biblioteca: 123456789'), '123456789');
  assert.equal(X.libraryIdFromText('Started running on Oct 2'), null);
  assert.equal(X.metaIdFromUrl('https://www.facebook.com/ads/library/?id=337690484654807'), '337690484654807');
  assert.equal(X.metaIdFromUrl('https://www.facebook.com/ads/library/?id=abc'), null);
});

test('splitObjects is string-aware', () => {
  assert.deepEqual(X.splitObjects('{"a":"}{"}{"b":1}'), ['{"a":"}{"}', '{"b":1}']);
});

// ------------------------------------------------------------------ TikTok
test('TikTok Creative Center top ads list', () => {
  const mats = P.collectFrom(json('cc-topads-list.json'), P.isCCMaterial);
  assert.ok(mats.length >= 1);
  const p = P.tiktokCC(mats[0]);
  assert.match(p.adId, /^\d+$/);
  assert.equal(p.format, 'video');
  assert.equal(p.media[0].kind, 'video');
  assert.ok(p.media[0].sources.length >= 1 && p.media[0].sources.every((u) => u.startsWith('https://')));
  assert.ok(p.media[0].poster);
  assert.ok(p.url.includes(p.adId));
});

test('TikTok Ad Library search and detail', () => {
  const ads = P.collectFrom(json('library-search.json'), P.isLibAd);
  assert.ok(ads.length >= 1);
  const d = json('library-detail.json');
  const adv = P.tiktokLibrary(d.video_ad_example.data.ad, d.video_ad_example.data.advertiser);
  assert.equal(adv.brand.name, 'Example Brand 5');
  assert.equal(adv.text.cta, 'Learn more');
  assert.match(adv.text.landingUrl, /^https:\/\/www\.example\.com/);
  assert.equal(adv.format, 'video');
  assert.ok(adv.brand.avatarSource);
  const img = P.tiktokLibrary(d.image_ad_example.data.ad, d.image_ad_example.data.advertiser);
  assert.ok(['image', 'carousel'].includes(img.format));
  assert.ok(img.media.every((m) => m.kind === 'image'));
});

test('TikTok organic item', () => {
  const it = json('organic-item.json').itemInfo.itemStruct;
  assert.ok(P.isTTItem(it));
  const p = P.tiktokOrganic(it);
  assert.equal(p.adId, '3394392574626973284');
  assert.equal(p.brand.id, 'examplebrand');
  assert.equal(p.url, 'https://www.tiktok.com/@examplebrand/video/3394392574626973284');
  assert.ok(p.media[0].sources.length >= 1);
  assert.equal(p.stats.likes, 67900);
});

// ------------------------------------------------------------------ Instagram
test('Instagram reel and carousel (logged-out SSR shape)', () => {
  const reel = P.collectFrom(json('instagram-reel-xig_polaris_media.json').result, P.isIGMedia);
  const r = P.instagram(reel.find((m) => m.code === 'wb1gri2p23v') || reel[0]);
  assert.equal(r.format, 'video');
  assert.equal(r.brand.id, 'examplebrand');
  assert.ok(r.media[0].sources[0].includes('fbcdn.net'));
  const car = P.collectFrom(json('instagram-carousel-xig_polaris_media.json').result, P.isIGMedia).find((m) => m.carousel_media);
  const c = P.instagram(car);
  assert.equal(c.format, 'carousel');
  assert.equal(c.media.length, car.carousel_media.length);
  assert.equal(c.cards.length, car.carousel_media.length);
});

// ------------------------------------------------------------------ Pinterest
test('Pinterest pins: partial objects merge; video, image and idea pins', () => {
  const build = (f) => {
    const docs = json(f).map((x) => x.response);
    const pins = P.mergePins(docs.flatMap((d) => P.collectFrom(d, P.isPin)));
    return [...pins.values()].map(P.pinterest);
  };
  const [v] = build('pinterest-pin-video.json');
  assert.equal(v.format, 'video');
  assert.ok(v.media[0].sources[0].endsWith('.mp4'));
  assert.equal(v.brand.id, 'examplebrand12');
  assert.equal(v.stats.saves, 14877);
  const [i] = build('pinterest-pin-image.json');
  assert.equal(i.format, 'image');
  assert.match(i.media[0].sources[0], /pinimg\.com/);
  const [idea] = build('pinterest-pin-idea.json');
  assert.ok(idea.media.length >= 1);
  const relay = 'window.__PWS_RELAY_REGISTER_COMPLETED_REQUEST__("x", ' + JSON.stringify(json('pinterest-pin-image.json')[0].response) + ');';
  assert.ok(P.pinterestRelayJson(relay).data);
});

// ------------------------------------------------------------------ YouTube
test('YouTube Short: metadata plus a re-hostable thumbnail (no video stream)', () => {
  const pr = json('youtube-player-response.json');
  assert.ok(P.isYTPlayer(pr));
  const y = P.youtube(pr);
  assert.equal(y.adId, '525jf60hrkk');
  assert.equal(y.url, 'https://www.youtube.com/shorts/525jf60hrkk');
  assert.equal(y.media[0].kind, 'image');
  assert.ok(y.media[0].sources.every((u) => u.includes('ytimg.com')));
  assert.equal(y.extra.videoNotStored, true);
});
