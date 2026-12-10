// Build canonical payloads with the extension's builders so the backend tests can check the
// contract between extension and API. Usage: node tools/gen-canonical-fixtures.js
const fs = require('node:fs');
const path = require('node:path');
const P = require('../extension/src/lib/platforms.js');
const F = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '../extension/test/fixtures', f), 'utf8'));
const lib = F('library-detail.json');
const pins = (f) => [...P.mergePins(F(f).flatMap((x) => P.collectFrom(x.response, P.isPin))).values()].map(P.pinterest)[0];
const out = {
  tiktok_cc: ['tiktok', P.tiktokCC(P.collectFrom(F('cc-topads-list.json'), P.isCCMaterial)[0])],
  tiktok_library_video: ['tiktok', P.tiktokLibrary(lib.video_ad_example.data.ad, lib.video_ad_example.data.advertiser)],
  tiktok_library_image: ['tiktok', P.tiktokLibrary(lib.image_ad_example.data.ad, lib.image_ad_example.data.advertiser)],
  tiktok_organic: ['tiktok_organic', P.tiktokOrganic(F('organic-item.json').itemInfo.itemStruct)],
  instagram_reel: ['instagram', P.instagram(P.collectFrom(F('instagram-reel-xig_polaris_media.json').result, P.isIGMedia).find((m) => m.code === 'wb1gri2p23v'))],
  instagram_carousel: ['instagram', P.instagram(P.collectFrom(F('instagram-carousel-xig_polaris_media.json').result, P.isIGMedia).find((m) => m.carousel_media))],
  pinterest_video: ['pinterest', pins('pinterest-pin-video.json')],
  pinterest_image: ['pinterest', pins('pinterest-pin-image.json')],
  youtube: ['youtube', P.youtube(F('youtube-player-response.json'))],
};
fs.writeFileSync(path.join(__dirname, '../backend/tests/fixtures/canonical_payloads.json'), JSON.stringify(out, null, 1));
console.log(Object.keys(out).join(', '));
