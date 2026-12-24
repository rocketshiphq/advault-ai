import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const start = source.indexOf('async function loadTree(');
const treeEnd = source.indexOf('\nfunction children(', start);
const countStart = source.indexOf('async function loadFreshTreeCounts(', treeEnd);
const countEnd = source.indexOf('\nasync function loadInitialTree(', countStart);
const initialStart = countEnd;
const initialEnd = source.indexOf('\nfunction children(', initialStart);
const code = source.slice(start, treeEnd) + source.slice(countStart, countEnd) + source.slice(initialStart, initialEnd);

function harness(countsResult) {
  const state = { nodes: [], treeRequest: 0, treeCountsRequest: 0 };
  const paths = [];
  const renders = [];
  const messages = [];
  const tree = {};
  const context = vm.createContext({
    $: () => tree,
    S: state,
    api: async path => {
      paths.push(path);
      if (path === '/api/tree?deferCounts=1') return { nodes: [{ id: 'board-1', type: 'board', name: 'Fictional', count: null }] };
      if (path.startsWith('/api/tree?view=counts&')) {
        if (countsResult instanceof Error) throw countsResult;
        return { counts: countsResult };
      }
      throw new Error(`Unexpected request: ${path}`);
    },
    renderTree: () => renders.push(state.nodes.map(node => node.count)),
    renderHeading() {},
    toast: message => messages.push(message),
  });
  vm.runInContext(code, context);
  return { context, state, paths, renders, messages };
}

test('tree renders before cache counts and then updates only counts', async () => {
  const h = harness({ 'board-1': 23 });
  await h.context.loadTree({ deferCounts: true });
  assert.deepEqual(JSON.parse(JSON.stringify(h.renders)), [[null]]);
  await h.context.loadFreshTreeCounts();
  assert.deepEqual(JSON.parse(JSON.stringify(h.renders)), [[null], [23]]);
  assert.deepEqual(h.paths, ['/api/tree?deferCounts=1', '/api/tree?view=counts&id=board-1']);
});

test('initial counts request waits for the first page without delaying tree paint', async () => {
  const h = harness({ 'board-1': 23 });
  let finishFirstPage;
  const firstPage = new Promise(resolve => { finishFirstPage = resolve; });
  let detailOpened = false;
  const firstDetailRequest = 4;
  let detailRequest = firstDetailRequest;
  const loading = h.context.loadInitialTree(firstPage, () => {
    if (firstDetailRequest === detailRequest) detailOpened = true;
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(JSON.parse(JSON.stringify(h.renders)), [[null]]);
  assert.deepEqual(h.paths, ['/api/tree?deferCounts=1']);
  assert.equal(detailOpened, true);
  finishFirstPage();
  await loading;
  assert.deepEqual(h.paths, ['/api/tree?deferCounts=1', '/api/tree?view=counts&id=board-1']);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(JSON.parse(JSON.stringify(h.renders)), [[null], [23]]);
});

test('failed count refresh leaves the rendered tree usable and reports the error', async () => {
  const h = harness(new Error('Counts are temporarily unavailable'));
  await h.context.loadTree({ deferCounts: true });
  await h.context.loadFreshTreeCounts();
  assert.deepEqual(h.renders, [[null]]);
  assert.equal(h.state.nodes[0].id, 'board-1');
  assert.deepEqual(h.messages, ['Counts are temporarily unavailable']);
});

test('an older counts response cannot overwrite a newer count', async () => {
  const h = harness({});
  await h.context.loadTree({ deferCounts: true });
  let finishOld;
  let calls = 0;
  h.context.api = async path => {
    h.paths.push(path);
    calls += 1;
    if (calls === 1) return new Promise(resolve => { finishOld = resolve; });
    return { counts: { 'board-1': 42 } };
  };
  const old = h.context.loadFreshTreeCounts();
  await h.context.loadFreshTreeCounts();
  finishOld({ counts: { 'board-1': 4 } });
  await old;
  assert.equal(h.state.nodes[0].count, 42);
});

test('201 boards are fetched in bounded count batches', async () => {
  const h = harness({});
  h.state.nodes = Array.from({ length: 201 }, (_, index) => ({
    id: `board-${index}`, type: 'board', name: `Board ${index}`, count: null,
  }));
  const batches = [];
  h.context.api = async path => {
    const ids = new URLSearchParams(path.split('?')[1]).getAll('id');
    batches.push(ids);
    return { counts: Object.fromEntries(ids.map(id => [id, 1])) };
  };

  await h.context.loadFreshTreeCounts();

  assert.deepEqual(batches.map(batch => batch.length), [100, 100, 1]);
  assert.ok(h.state.nodes.every(node => node.count === 1));
});

test('a late tree response cannot replace a newer tree after a mutation refresh', async () => {
  const h = harness({});
  let finishOld;
  let calls = 0;
  h.context.api = async () => {
    calls += 1;
    if (calls === 1) return new Promise(resolve => { finishOld = resolve; });
    return { nodes: [{ id: 'new-board', type: 'board', name: 'New board', count: 7 }] };
  };
  const old = h.context.loadTree({ deferCounts: true });
  await h.context.loadTree({ deferCounts: true });
  finishOld({ nodes: [{ id: 'old-board', type: 'board', name: 'Old board', count: 2 }] });
  await old;

  assert.equal(h.state.nodes[0].id, 'new-board');
});

test('a deep-link already opened before tree readiness is not opened twice', async () => {
  const h = harness({});
  let finishTree;
  h.context.api = async () => new Promise(resolve => { finishTree = resolve; });
  let firstDetailRequest = 4;
  let detailRequest = firstDetailRequest;
  let opens = 0;
  const firstPage = new Promise(resolve => { h.finishFirstPage = resolve; });
  const loading = h.context.loadInitialTree(firstPage, () => {
    if (firstDetailRequest === detailRequest) opens += 1;
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  detailRequest += 1; // The user opened the routed ad while the tree request was pending.
  finishTree({ nodes: [] });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(opens, 0);
  h.finishFirstPage();
  await loading;
});
