const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../src/background.js'), 'utf8');
const primary = 'https://video.fbcdn.net/preferred.mp4';
const fallback = 'https://video.fbcdn.net/alternate.mp4';
const limit = 31 * 1024 * 1024;

function streamed(chunks, length = null) {
  const reads = [];
  let cancelled = false;
  let released = false;
  let buffered = false;
  const cancel = async () => { cancelled = true; };
  const reader = {
    read: async () => {
      const value = chunks[reads.length];
      reads.push(value?.byteLength);
      return { value, done: value === undefined };
    },
    cancel,
    releaseLock: () => { released = true; },
  };
  const response = {
    ok: true,
    headers: new Headers({ 'Content-Type': 'video/mp4' }),
    body: { getReader: () => reader, cancel },
    blob: async () => {
      buffered = true;
      return { size: chunks.reduce((size, chunk) => size + chunk.byteLength, 0) };
    },
  };
  if (length !== null) response.headers.set('Content-Length', length);
  return { response, reads, cancelled: () => cancelled, released: () => released, buffered: () => buffered };
}

function worker(responses) {
  const noop = async () => {};
  const downloads = [];
  const uploads = [];
  const context = vm.createContext({
    ADVAULT_CONFIG: { WEB_BASE: 'https://web.example.test' },
    chrome: {
      storage: { local: { setAccessLevel: noop } },
      runtime: { onMessage: { addListener() {} }, onInstalled: { addListener() {} } },
      declarativeNetRequest: { updateSessionRules: noop },
    },
    Blob, URL,
    fetch: async (url, options) => {
      downloads.push({ url, options });
      return responses.get(url).response;
    },
  });
  vm.runInContext(source.replace("import './config.js';", ''), context);
  context.api = async (uploadPath, options) => { uploads.push({ uploadPath, ...options }); return {}; };
  return { downloads, uploads, attach: sources => context.uploadFailed('meta_example', [{ id: 'v0', sources }]) };
}

test('browser upload cancels an oversized stream without Content-Length and tries the next source', async () => {
  const tooLarge = streamed([{ byteLength: limit }, new Uint8Array([0]), new Uint8Array([1])]);
  const valid = streamed([new Uint8Array([2]), new Uint8Array([3, 4])]);
  const h = worker(new Map([[primary, tooLarge], [fallback, valid]]));

  assert.deepEqual(Array.from(await h.attach([primary, fallback])), []);
  assert.deepEqual(tooLarge.reads, [limit, 1]);
  assert.equal(tooLarge.cancelled(), true);
  assert.equal(tooLarge.released(), true);
  assert.equal(tooLarge.buffered(), false);
  assert.equal(valid.buffered(), false);
  assert.deepEqual(h.downloads.map(({ url }) => url), [primary, fallback]);
  assert.ok(h.downloads.every(({ options }) => options.credentials === 'omit'));
  assert.equal(h.uploads.length, 1);
  assert.equal(h.uploads[0].uploadPath, '/api/ads/meta_example/media/v0');
  assert.equal(h.uploads[0].contentType, 'video/mp4');
  assert.deepEqual(Array.from(new Uint8Array(await h.uploads[0].body.arrayBuffer())), [2, 3, 4]);
});

test('a declared oversized response is canceled unread and counts as one missing file', async () => {
  const tooLarge = streamed([new Uint8Array([0])], limit + 1);
  const h = worker(new Map([[primary, tooLarge]]));

  assert.deepEqual(Array.from(await h.attach([primary])), ['v0']);
  assert.deepEqual(tooLarge.reads, []);
  assert.equal(tooLarge.cancelled(), true);
  assert.deepEqual(h.uploads, []);
});
