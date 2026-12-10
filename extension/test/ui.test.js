const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
let chromium;
try { ({ chromium } = require('../../tools/e2e/node_modules/playwright')); } catch {}

async function fixture(t, viewport = { width: 800, height: 600 }) {
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  await page.setContent('<style>body{margin:0}advault-panel{position:absolute!important;transform:translate(25px,30px)!important}</style>');
  await page.evaluate(() => {
    const nodes = [{ id: 'folder', type: 'folder', name: 'Client work' }, ...Array.from({ length: 40 }, (_, i) => ({ id: `b${i}`, type: 'board', name: `Board ${i}`, parentId: 'folder' }))];
    window.AdVault = {
      session: () => ({}), status: () => null, register() {}, unregister() {},
      lastBoards: async () => ['b39', 'deleted'],
      getTree: () => new Promise(resolve => { window.finishTree = () => resolve(nodes); }),
      save: async (...args) => { window.savedArgs = args; return {}; },
    };
  });
  await page.addScriptTag({ path: path.join(__dirname, '../src/content/ui.js') });
  await page.evaluate(() => window.AdVaultUI.floating('pinterest', 'pin', () => ({ id: 'pin' })));
  await page.locator('advault-bar .drop').click();
  await page.evaluate(() => window.finishTree());
  await page.locator('advault-panel li[role=option]').first().waitFor();
  return page;
}

test('picker surfaces selected boards with path, removes stale IDs, preserves search and keyboard multi-select', { skip: !chromium && 'Install tools/e2e dependencies to run browser regression' }, async t => {
  const page = await fixture(t);
  const options = page.locator('advault-panel li[role=option]');
  assert.match(await options.first().innerText(), /Board 39/);
  assert.match(await options.first().innerText(), /Client work/);
  assert.equal(await options.count(), 40);
  assert.equal(await page.locator('advault-panel .foot span').innerText(), '1 board selected');
  assert.equal(await options.first().getAttribute('aria-selected'), 'true');
  const search = page.locator('advault-panel input');
  await search.fill('Board 2');
  assert.equal(await options.count(), 11);
  await search.press('Enter');
  await page.waitForFunction(() => document.querySelector('advault-panel').shadowRoot.querySelector('.foot span').textContent === '2 boards selected');
  await search.fill('Client work');
  assert.equal(await options.count(), 40);
  assert.match(await options.first().innerText(), /Board 2/);
  await search.fill('');
  await search.press('ArrowDown');
  await search.press('Enter');
  await page.waitForFunction(() => document.querySelector('advault-panel').shadowRoot.querySelector('.foot span').textContent === '1 board selected');
  await page.locator('advault-panel .foot button').click();
  assert.deepEqual(await page.evaluate(() => window.savedArgs[3]), ['b2']);
});

test('async picker content and footer stay within a narrow viewport on render, resize and scroll', { skip: !chromium && 'Install tools/e2e dependencies to run browser regression' }, async t => {
  const page = await fixture(t, { width: 320, height: 300 });
  async function inside() {
    const rects = await page.evaluate(() => {
      const root = document.querySelector('advault-panel').shadowRoot;
      return ['.panel', '.foot', 'input'].map(selector => {
        const r = root.querySelector(selector).getBoundingClientRect();
        return { x: r.x, y: r.y, right: r.right, bottom: r.bottom };
      });
    });
    const size = page.viewportSize();
    for (const r of rects) {
      assert.ok(r.x >= 7 && r.right <= size.width - 7, JSON.stringify(r));
      assert.ok(r.y >= 7 && r.bottom <= size.height - 7, JSON.stringify(r));
    }
  }
  await inside();
  await page.locator('advault-panel input').fill('Board');
  await inside();
  await page.setViewportSize({ width: 240, height: 220 });
  await page.evaluate(() => window.dispatchEvent(new Event('scroll')));
  await inside();
  assert.ok(await page.locator('advault-panel ul').evaluate(el => el.scrollHeight > el.clientHeight));
  await page.locator('advault-panel .foot button').click();
  assert.ok(await page.evaluate(() => !!window.savedArgs));
});

test('signed out saved ads prioritize enabled sign-in and show sign-in failures', { skip: !chromium && 'Install tools/e2e dependencies to run browser regression' }, async t => {
  const page = await fixture(t);
  await page.evaluate(() => {
    window.AdVaultUI.closePanel();
    window.AdVault.status = () => ({ saved: true, boardIds: ['b39'] });
    window.AdVault.session = () => null;
    window.AdVault.signIn = async () => { window.signInCalls = (window.signInCalls || 0) + 1; return { error: 'Could not open sign-in' }; };
    const bar = document.querySelector('advault-bar').__advaultBar;
    bar.busy = true;
    bar.update();
  });
  const button = page.locator('advault-bar .btn');
  assert.equal(await button.isEnabled(), true);
  // A stale in-flight flag must not prevent sign-in after expiry.
  await button.click();
  await page.waitForFunction(() => window.signInCalls === 1);
  assert.equal(await page.locator('advault-panel .panel').count(), 0);
  assert.equal(await page.locator('advault-bar .msg').innerText(), 'Could not open sign-in');
});

test('save awaits asynchronous payload once and recovers from payload failure', { skip: !chromium && 'Install tools/e2e dependencies to run browser regression' }, async t => {
  const page = await fixture(t);
  await page.evaluate(() => {
    window.AdVaultUI.closePanel();
    window.payloadCalls = 0;
    const host = window.AdVaultUI.createBar({ platform: 'linkedin', key: 'async', getPayload: () => { window.payloadCalls++; return new Promise(resolve => { window.finishPayload = resolve; }); } });
    document.body.append(host);
    host.__advaultBar.save();
    host.__advaultBar.save();
  });
  assert.equal(await page.evaluate(() => window.payloadCalls), 1);
  assert.equal(await page.evaluate(() => window.savedArgs), undefined);
  await page.evaluate(() => window.finishPayload({ mediaUrl: 'https://example.com/video.mp4' }));
  await page.waitForFunction(() => !!window.savedArgs);
  assert.deepEqual(await page.evaluate(() => window.savedArgs[2]), { mediaUrl: 'https://example.com/video.mp4' });
  await page.evaluate(async () => {
    const host = window.AdVaultUI.createBar({ platform: 'linkedin', key: 'failed', getPayload: async () => { throw new Error('Video unavailable'); } });
    document.body.append(host);
    await host.__advaultBar.save();
  });
  const failed = page.locator('advault-bar[data-advault-key=failed]');
  assert.equal(await failed.locator('.btn').isEnabled(), true);
  assert.equal(await failed.locator('.msg').innerText(), 'Video unavailable');
});

test('creating a board from a saved ad refreshes valid IDs and keeps the new selection', { skip: !chromium && 'Install tools/e2e dependencies to run browser regression' }, async t => {
  const page = await fixture(t);
  await page.evaluate(() => {
    const saved = { saved: true, boardIds: ['b39'] };
    const created = { id: 'new', name: 'New campaign', type: 'board' };
    window.AdVault.status = () => saved;
    window.AdVault.createBoard = async () => ({ node: created });
    window.AdVault.getTree = async () => [{ id: 'b39', name: 'Board 39', type: 'board' }, created];
    window.AdVault.setBoards = async (_, add) => { saved.boardIds.push(...add); return {}; };
  });
  await page.locator('advault-panel input').fill('New campaign');
  await page.locator('advault-panel input').press('Enter');
  await page.waitForFunction(() => document.querySelector('advault-panel').shadowRoot.querySelector('.foot span').textContent === '2 boards selected');
  assert.equal(await page.locator('advault-panel li[aria-selected=true]').count(), 2);
  assert.equal(await page.locator('advault-panel .foot button').innerText(), 'Done');
});

test('Meta mounts bars for untagged cards rendered during the fallback throttle', { skip: !chromium && 'Install tools/e2e dependencies to run browser regression' }, async t => {
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<main></main>');
  await page.evaluate(() => {
    window.AdVault = {
      onHook() {}, register() {}, unregister() {},
      session: () => null, status: () => null,
    };
  });
  for (const script of ['lib/extract.js', 'content/ui.js', 'content/meta.js']) {
    await page.addScriptTag({ path: path.join(__dirname, '../src', script) });
  }
  await page.evaluate(() => {
    document.querySelector('main').innerHTML = [
      '<section><div>Library ID: 1951333178816274</div></section>',
      '<section><div>Library ID: 1396472042226540</div></section>',
    ].join('');
  });
  await page.waitForFunction(() => document.querySelectorAll('section > advault-bar').length === 2, null, { timeout: 4000 });
  const bars = page.locator('section > advault-bar');
  assert.deepEqual(await bars.evaluateAll(elements => elements.map(el => el.dataset.advaultKey)),
    ['meta_1951333178816274', 'meta_1396472042226540']);
});
