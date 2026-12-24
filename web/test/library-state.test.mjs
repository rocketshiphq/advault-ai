import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const sections = [
  ['function params(', '\nasync function reload('],
  ['async function reload(', '\nfunction renderChipsKeeping('],
  ['async function loadMore(', '\nasync function refreshItem('],
  ['async function shareDialog(', '\n// ------------------------------------------------------------------ public share page'],
  ['async function refreshItem(', '\nconst brandName'],
  ['function renderBoardChips(', '\nconst loadTreeCounts'],
  ['function boardPicker(', '\nfunction adMenu('],
  ['function renderDetail(', '\nfunction closeModal('],
];
const functions = sections.map(([start, end]) => source.slice(source.indexOf(start), source.indexOf(end))).join('\n');

// Exercise the real app functions with only DOM, network and timer boundaries replaced.
class Element {
  children = [];
  selectors = new Map();
  handlers = {};
  value = '';
  style = {};
  set innerHTML(value) { this.html = value; this.children = []; }
  get innerHTML() { return this.html || ''; }
  replaceChildren(...children) { this.children = children; }
  appendChild(child) { this.children.push(child); return child; }
  querySelector(selector) {
    if (!this.selectors.has(selector)) this.selectors.set(selector, new Element());
    return this.selectors.get(selector);
  }
  addEventListener(type, fn) { this.handlers[type] = fn; }
  focus() {}
}

const ad = (overrides = {}) => ({
  key: 'meta_123456', adId: '123456', platform: 'meta', brand: { name: 'Test' },
  format: 'video', text: {}, cards: [], boardIds: [], savedBy: [], favorite: false,
  media: [{ kind: 'video', status: 'hosted', url: 'https://example.invalid/video.mp4' }],
  transcript: { status: 'running' }, ...overrides,
});

function harness(initial = ad()) {
  const elements = new Map(['#grid', '#loading'].map(key => [key, new Element()]));
  const timers = [];
  const body = new Element();
  body.contains = element => body.children.includes(element);
  const state = {
    items: [initial], board: null, tab: 'team', nodes: [], total: 1, next: null,
    q: 'keep search', f: { format: ['video'] }, reqId: 0,
  };
  let current = initial;
  let reads = 0;
  const searches = [];
  const marks = [];
  const context = vm.createContext({
    auth: { currentUser: { refreshToken: 'test-refresh' } }, isExplicitlySignedOut: () => false,
    performance: { getEntriesByName: name => marks.filter(mark => mark === name), mark: name => marks.push(name) },
    S: state, document: { body, querySelector: selector => elements.get(selector) || null },
    $: selector => elements.get(selector), setTimeout: fn => { timers.push(fn); },
    h: () => new Element(), card: value => ({ ad: value }), emptyState: () => ({}),
    api: async (path, options = {}) => {
      if (path === '/api/ads/search') {
        searches.push(options.body);
        const items = (!state.board || current.boardIds.includes(state.board)) && (state.tab !== 'fav' || current.favorite) ? [current] : [];
        return { items, total: items.length, nextOffset: null, facets: {} };
      }
      if (options.method === 'PATCH') {
        if (options.body.removeBoards) current = { ...current, boardIds: current.boardIds.filter(id => !options.body.removeBoards.includes(id)) };
        if ('favorite' in options.body) current = { ...current, favorite: options.body.favorite };
      } else if (path.endsWith('/transcribe')) current = { ...current, transcript: { status: 'pending' } };
      else reads++;
      return { ad: current };
    },
    closeModal: () => { body.children = []; }, renderChips() {}, renderChipsKeeping() {}, renderHeading() {},
    closePops() {}, loadTreeCounts() {}, toast() {}, placeMenu(menu) { context.menu = menu; },
    pathOf: node => node.name, boardName: () => 'Board', esc: value => String(value ?? ''),
    slides: value => value.media, mediaView: () => new Element(), displayCopy: value => value,
    hasProductTemplate: () => false, avatar: () => '', brandName: () => 'Test',
    badge: () => 'Video', fmtDate: value => value || '', safeHref: value => value || '#',
    PLATFORM: { meta: 'Meta' }, ICON: {},
  });
  vm.runInContext(functions, context);
  return {
    context, state, body, timers, searches, elements, marks,
    setAd: value => { current = value; }, reads: () => reads,
    async tick() { const fn = timers.shift(); assert.ok(fn, 'a poll is scheduled'); await fn(); },
    modal: () => body.children.at(-1),
    async clickDetail(action) {
      const right = body.children.at(-1).querySelector('.right');
      await right.handlers.click({ target: { closest: selector => selector === '[data-a]' ? { dataset: { a: action } } : null } });
    },
  };
}

test('transcript polling survives unchanged statuses until completion', async () => {
  const h = harness(ad({ transcript: { status: 'pending' } }));
  h.context.renderDetail(h.state.items[0], false);
  await h.tick();
  await h.tick();
  h.setAd(ad({ transcript: { status: 'running' } }));
  await h.tick();
  await h.tick();
  h.setAd(ad({ transcript: { status: 'done', text: 'Finished', segments: [] } }));
  await h.tick();
  assert.equal(h.reads(), 5);
  assert.equal(h.timers.length, 0);
  assert.doesNotMatch(h.modal().querySelector('.right').innerHTML, /Transcribing/);
});

test('rerunning a completed transcript starts polling again', async () => {
  const h = harness(ad({ transcript: { status: 'done', text: 'Old', segments: [] } }));
  h.context.renderDetail(h.state.items[0], false);
  assert.equal(h.timers.length, 0);
  await h.clickDetail('retx');
  assert.match(h.modal().querySelector('.right').innerHTML, /Transcribing/);
  assert.equal(h.timers.length, 1);
  await h.tick();
  assert.equal(h.timers.length, 1);
});

test('closed and replaced detail modals stop their old polls', async () => {
  const h = harness();
  h.context.renderDetail(h.state.items[0], false);
  h.body.children = [];
  await h.tick();
  assert.equal(h.reads(), 0);
  h.context.renderDetail(h.state.items[0], false);
  h.context.renderDetail(ad({ transcript: { status: 'done' } }), false);
  await h.tick();
  assert.equal(h.reads(), 0);
  assert.equal(h.timers.length, 0);
});

test('a poll response cannot reopen a closed or replaced modal', async () => {
  for (const replace of [false, true]) {
    const h = harness();
    let respond;
    h.context.refreshItem = () => new Promise(resolve => { respond = resolve; });
    h.context.renderDetail(h.state.items[0], false);
    const pending = h.tick();
    if (replace) h.context.renderDetail(ad({ transcript: { status: 'done' } }), false);
    else h.body.children = [];
    const replacement = h.modal();
    respond(ad({ transcript: { status: 'done' } }));
    await pending;
    assert.equal(h.modal(), replacement);
    assert.equal(h.timers.length, 0);
  }
});

for (const control of ['chip', 'picker']) {
  test(`${control} removal reconciles the selected board grid and count`, async () => {
    const value = ad({ boardIds: ['board1'] });
    const h = harness(value);
    h.state.board = 'board1';
    h.state.nodes = [{ id: 'board1', type: 'board', name: 'Board' }];
    h.elements.get('#grid').children = [{ ad: value }];
    if (control === 'chip') {
      const chips = new Element();
      h.context.renderBoardChips(chips, value);
      await chips.children[0].querySelector('button').onclick({ stopPropagation() {} });
    } else {
      h.context.boardPicker(new Element(), value);
      h.context.menu.querySelector('.list').onclick({ target: { closest: () => ({ dataset: { i: '0' } }) } });
      // The DOM click handler does not return its asynchronous choose operation.
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(h.state.total, 0);
    assert.equal(h.state.items.length, 0);
    assert.equal(h.elements.get('#grid').children.some(child => child.ad), false);
    assert.equal(h.searches.length, 1);
    assert.equal(h.searches[0].q, 'keep search');
    assert.equal(h.searches[0].format[0], 'video');
    assert.equal(h.state.board, 'board1');
  });
}

test('detail unfavorite reconciles Favourites and keeps the detail open', async () => {
  const h = harness(ad({ favorite: true, transcript: { status: 'done' } }));
  h.state.tab = 'fav';
  h.context.renderDetail(h.state.items[0], false);
  await h.clickDetail('fav');
  assert.equal(h.state.total, 0);
  assert.equal(h.state.items.length, 0);
  assert.equal(h.searches.length, 1);
  assert.equal(h.body.children.length, 1);
});

test('a failed library page waits for an explicit retry and uses the same offset', async () => {
  const { context, state, timers, elements } = harness();
  state.next = 36;
  elements.set('#sentinel', { getBoundingClientRect: () => ({ top: 0 }) });
  context.innerHeight = 800;
  const offsets = [];
  context.api = async (_, { body }) => {
    offsets.push(body.offset);
    if (offsets.length === 1) throw new Error('offline');
    return { items: [ad({ key: 'meta_2' })], nextOffset: null };
  };
  await context.loadMore();
  await context.loadMore();
  assert.deepEqual(offsets, [36]);
  assert.equal(timers.length, 0);
  await elements.get('#loading').children[0].onclick();
  assert.deepEqual(offsets, [36, 36]);
  assert.equal(state.next, null);
  assert.equal(state.items.length, 2);
});

test('an old failed page cannot replace the loading state of a new search', async () => {
  const { context, state, elements } = harness();
  state.next = 36;
  context.api = async () => { throw new Error('offline'); };
  const request = context.loadMore();
  state.reqId++;
  await request;
  assert.equal(state.loading, true);
  assert.equal(elements.get('#loading').children.length, 0);
});

test('a failed change restores the last confirmed share state in either direction', async () => {
  for (const enabled of [false, true]) {
    const { context, body } = harness();
    Object.assign(context, { ORG_NAME: 'Example', shareUrl: path => path,
      api: async () => { throw new Error('offline'); } });
    const board = { id: 'board', name: 'Board', share: { enabled, token: 'example' } };
    await context.shareDialog(board);
    const toggle = body.children[0].querySelector('#pub');
    toggle.checked = !enabled;
    const request = toggle.onchange();
    assert.equal(toggle.disabled, true);
    await request;
    assert.equal(toggle.checked, enabled);
    assert.equal(toggle.disabled, false);
    assert.equal(board.share.enabled, enabled);
    assert.match(body.children[0].querySelector('#pubrow').innerHTML, enabled ? /example/ : /Off\./);
  }
});

test('an initially visible sentinel fills a tall viewport after the smaller first page', async () => {
  const h = harness(), pages = [];
  h.context.innerHeight = 1200;
  h.elements.set('#sentinel', { getBoundingClientRect: () => ({ top: 900 }) });
  h.context.api = async (_path, { body }) => {
    pages.push([body.offset, body.limit]);
    const items = Array.from({ length: body.limit }, (_, i) => ad({ key: String(body.offset + i) }));
    return { items, total: 54, nextOffset: body.offset ? null : 18, facets: {} };
  };
  await h.context.reload();
  assert.equal(h.state.items.length, 18);
  await h.tick();
  assert.deepEqual(pages, [[0, 18], [18, 36]]);
  assert.equal(new Set(h.state.items.map(x => x.key)).size, 54);
  assert.equal(h.timers.length, 0);
});

test('a matching initial page renders without a second search and marks readiness once', async () => {
  const h = harness();
  const page = { key: JSON.stringify(h.context.params(0)), data: {
    items: [ad({ key: 'synthetic-initial' })], total: 1, nextOffset: null, facets: {},
  } };
  await h.context.reload(false, page);
  assert.equal(h.searches.length, 0);
  assert.equal(h.elements.get('#grid').children[0].ad.key, 'synthetic-initial');
  assert.deepEqual(h.marks, ['advault:list-ready']);
  await h.context.reload();
  assert.equal(h.searches.length, 1);
  assert.deepEqual(h.marks, ['advault:list-ready']);
});

test('a changed filter cannot consume a previously authorized first page', async () => {
  const h = harness();
  const page = { key: JSON.stringify(h.context.params(0)), data: {
    items: [ad({ key: 'old-filter' })], total: 1, nextOffset: null, facets: {},
  } };
  h.state.q = 'new filter';
  await h.context.reload(false, page);
  assert.equal(h.searches.length, 1);
  assert.notEqual(h.elements.get('#grid').children[0].ad.key, 'old-filter');
});

test('the first-page failure clears the list, never marks readiness and requires retry', async () => {
  const h = harness();
  const page = { key: JSON.stringify(h.context.params(0)), error: new Error('offline') };
  await h.context.reload(false, page);
  assert.equal(h.searches.length, 0);
  assert.equal(h.state.items.length, 0);
  assert.equal(h.elements.get('#grid').children.length, 0);
  assert.deepEqual(h.marks, []);
  await h.elements.get('#loading').children[0].onclick();
  assert.equal(h.searches.length, 1);
  assert.deepEqual(h.marks, ['advault:list-ready']);
});

test('an invalidated first-page response cannot render or mark readiness', async () => {
  const h = harness();
  let resolve;
  h.context.api = () => new Promise(done => { resolve = done; });
  const pending = h.context.reload();
  h.state.reqId++;
  resolve({ items: [ad()], total: 1, nextOffset: null, facets: {} });
  await pending;
  assert.equal(h.state.items.length, 0);
  assert.equal(h.elements.get('#grid').children.length, 0);
  assert.deepEqual(h.marks, []);
});

test('a confirmed empty list marks readiness without stale cards', async () => {
  const h = harness();
  h.context.api = async () => ({ items: [], total: 0, nextOffset: null, facets: {} });
  await h.context.reload();
  assert.equal(h.state.items.length, 0);
  assert.equal(h.elements.get('#grid').children.length, 1);
  assert.deepEqual(h.marks, ['advault:list-ready']);
});

test('an account replacement before the auth notification cannot render the pending page', async () => {
  const h = harness();
  let resolve;
  h.context.api = () => new Promise(done => { resolve = done; });
  const pending = h.context.reload();
  h.context.auth.currentUser = { refreshToken: 'another-session' };
  resolve({ items: [ad()], total: 1, nextOffset: null, facets: {} });
  await pending;
  assert.equal(h.elements.get('#grid').children.length, 0);
  assert.deepEqual(h.marks, []);
});
