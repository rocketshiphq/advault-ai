// Adapter regressions: run the real content script with a small DOM/network boundary.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const X = require('../src/lib/extract.js');
const P = require('../src/lib/platforms.js');
const adapter = fs.readFileSync(require.resolve('../src/content/others.js'), 'utf8');
const videoUrl = 'https://dms.licdn.com/playlist/vid/v2/C0X00AAExampleToken/mp4-720p-30fp-crf28/B0EXampleVid-/0/1700000000002';
const poster = 'https://media.licdn.com/dms/image/v2/C0X00AAExampleToken/videocover-high/B0EXampleImg-/0/1700000000001';
function video(attrs = {}, sources = []) {
  return { src: attrs.src || '', currentSrc: attrs.currentSrc || '', poster,
    getAttribute: key => attrs[key] || null, querySelectorAll: selector => selector === 'source' ? sources.map(src => ({src, getAttribute: () => src})) : [] };
}
function card(videos = [], label = 'Example Advertiser, Video Ad, View details') {
  const elements = { '.commentary__content': [{textContent: 'Eleven tips for a better profile'}], '[data-tracking-control-name="ad_library_ad_preview_advertiser"]': [{textContent:'Example Advertiser'}] };
  let bar;
  return { textContent: 'Ran from Nov 23, 2025 to Nov 24, 2025', matches: selector => selector === '.base-ad-preview-card',
    getAttribute: name => name === 'aria-label' ? label : null,
    querySelectorAll(selector) {
      if (selector === 'video') return videos;
      if (selector === 'img') return [{src: poster, currentSrc: poster}];
      if (selector === 'a[href]') return [];
      return elements[selector] || [];
    },
    querySelector(selector) {
      if (selector.includes('advault-bar')) return bar || null;
      if (selector.includes('a[href*="/ad-library/detail/"')) return {getAttribute: () => '/ad-library/detail/512340987', href:'https://www.linkedin.com/ad-library/detail/512340987'};
      return null;
    }, closest: () => null, appendChild: el => {bar = el;}, insertBefore: el => {bar = el;} };
}
function run({hostname = 'www.linkedin.com', pathname = '/ad-library/search', searchCard, detailCard, fetch: fetcher} = {}) {
  const timers = [], configs = [], floating = [];
  let hook, urlChange;
  const location = {hostname, pathname, href:`https://${hostname}${pathname}`};
  const document = { readyState:'complete', documentElement:{},
    querySelectorAll: selector => selector === '.base-ad-preview-card' && searchCard ? [searchCard] : [],
    querySelector: selector => /ad-detail-left-rail|^main$/.test(selector) ? detailCard || null : null };
  const window = { AdVaultExtract:X, AdVaultPlatforms:P,
    AdVault:{onHook: fn => {hook = fn;}},
    AdVaultUI:{createBar: opts => {configs.push(opts); return {addEventListener(){}};}, floating: (...args) => floating.push(args), onUrlChange: fn => {urlChange = fn;}}, addEventListener(){} };
  class DOMParser { parseFromString() { return {querySelector: selector => /ad-detail-left-rail|^main$/.test(selector) ? detailCard : null}; } }
  vm.runInNewContext(adapter, {window, document, location, URL, URLSearchParams, console, DOMParser,
    fetch: fetcher, setTimeout: fn => {timers.push(fn); return timers.length;}, MutationObserver: class {observe(){}} });
  return {configs, floating, location, hook: (...args) => hook(...args), navigate(path) {location.pathname = path; location.href = `https://${hostname}${path}`; urlChange();}, flush() {while(timers.length) timers.shift()();}};
}
test('LinkedIn source children/currentSrc yield actual video instead of its cover', async () => {
  for (const v of [video({}, [videoUrl]), video({currentSrc:videoUrl})]) {
    const env = run({pathname:'/ad-library/detail/512340987', detailCard:card([v])});
    const payload = await env.configs[0].getPayload();
    assert.equal(payload.format, 'video');
    assert.equal(payload.media[0].sources[0], videoUrl);
    assert.equal(payload.media[0].poster, poster);
  }
});
test('LinkedIn captured data-sources retain real streams without duplicates or poster images', async () => {
  // Attribute structure as LinkedIn renders it; signed query strings omitted.
  const v = video({'data-sources':JSON.stringify([{type:'video/mp4',src:videoUrl,bitrate:574494}]), src:videoUrl});
  const env = run({pathname:'/ad-library/detail/512340987', detailCard:card([v])});
  const payload = await env.configs[0].getPayload();
  assert.equal(payload.format, 'video');
  assert.deepEqual(Array.from(payload.media[0].sources), [videoUrl]);
  assert.equal(payload.media.length, 1);
});
test('LinkedIn video search cover resolves the same ad detail before saving', async () => {
  let fetched = 0;
  const env = run({searchCard:card(), detailCard:card([video({'data-sources':JSON.stringify([{src:videoUrl}])})]), fetch:async url => {
    fetched++; assert.equal(url, 'https://www.linkedin.com/ad-library/detail/512340987');
    return {ok:true, url, text:async () => '<main>captured detail</main>'};
  }});
  const payload = await env.configs[0].getPayload();
  assert.equal(fetched, 1);
  assert.equal(payload.adId, '512340987');
  assert.equal(payload.format, 'video');
  assert.equal(payload.media[0].sources[0], videoUrl);
  await env.configs[0].getPayload();
  assert.equal(fetched, 1, 'successful detail result is reused');
});
test('LinkedIn never saves a known video as its image when detail is unavailable', async () => {
  const env = run({searchCard:card(), fetch:async () => ({ok:false,status:403})});
  await assert.rejects(async () => env.configs[0].getPayload(), /video|detail/i);
});
test('LinkedIn failed detail reads can retry and never reuse a redirected ad', async () => {
  let attempts = 0;
  const env = run({searchCard:card(), detailCard:card([video({src:videoUrl})]), fetch:async url => {
    attempts++;
    return {ok:true, url:attempts === 1 ? 'https://www.linkedin.com/ad-library/detail/999999999' : attempts === 2 ? 'https://example.com/ad-library/detail/512340987' : url, text:async () => '<main>detail</main>'};
  }});
  await assert.rejects(async () => env.configs[0].getPayload(), /detail/i);
  await assert.rejects(async () => env.configs[0].getPayload(), /detail/i);
  const payload = await env.configs[0].getPayload();
  assert.equal(attempts, 3);
  assert.equal(payload.adId, '512340987');
  assert.equal(payload.format, 'video');
});
test('LinkedIn image/live-announcement cards do not invent video or fetch a detail', async () => {
  let fetched = false;
  const image = card([], 'Example Brand, Single Image Ad, View details');
  const query = image.querySelectorAll;
  image.querySelectorAll = selector => selector === 'img' ? [{src:'https://media.licdn.com/dms/image/video-liveannouncement-shrink_800_450/actual.jpg'}] : query(selector);
  const env = run({searchCard:image, fetch:async () => {fetched = true;}});
  const payload = await env.configs[0].getPayload();
  assert.equal(payload.format, 'image');
  assert.equal(fetched, false);
});
test('Pinterest SPA response arriving after URL scan mounts without another DOM mutation', () => {
  const env = run({hostname:'in.pinterest.com', pathname:'/'});
  env.navigate('/pin/691824186451490197/'); env.flush();
  assert.equal(env.floating.at(-1)[1], null);
  const data = JSON.parse(fs.readFileSync(require.resolve('./fixtures/pinterest-pin-image.json'), 'utf8'))[0].response;
  env.hook('https://in.pinterest.com/_/graphql/', JSON.stringify(data)); env.flush();
  assert.equal(env.floating.at(-1)[1], 'pinterest_691824186451490197');
  assert.equal(env.floating.at(-1)[2]().media[0].kind, 'image');
});
test('Pinterest SPA classic PinResource preserves numeric ID, video and creator data', () => {
  const env = run({hostname:'in.pinterest.com', pathname:'/'});
  env.navigate('/pin/517837113979632847/'); env.flush();
  env.hook('/resource/PinResource/get/', JSON.stringify({resource_response:{data:{id:'517837113979632847', type:'pin', images:{orig:{url:'https://i.pinimg.com/originals/actual.jpg'}}, videos:{video_list:{V_720P:{url:'https://v1.pinimg.com/videos/actual.mp4'}}}, pinner:{username:'actual',full_name:'Actual Creator'}, description:'Original pin'}}}));
  env.flush();
  assert.equal(env.floating.at(-1)[1], 'pinterest_517837113979632847');
  const payload = env.floating.at(-1)[2]();
  assert.equal(payload.adId, '517837113979632847');
  assert.equal(payload.format, 'video');
  assert.equal(payload.brand.name, 'Actual Creator');
  assert.equal(payload.media[0].sources[0], 'https://v1.pinimg.com/videos/actual.mp4');
});
