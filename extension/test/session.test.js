const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const load = f => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

function deferred() {
 let resolve;
 const promise = new Promise(done => { resolve = done; });
 return { promise, resolve };
}

function worker(initial, fetch) {
 let session = initial;
 const broadcasts = [];
 const chrome = {
  storage: { local: {
   get: async () => ({ advaultSession: structuredClone(session) }),
   set: async value => { session = structuredClone(value.advaultSession); },
   remove: async () => { session = null; },
   setAccessLevel: async () => {},
  } },
  tabs: { query: async () => [{ id: 1 }], sendMessage: async (_id, msg) => { broadcasts.push(msg); } },
  runtime: { id: 'extension-id', getURL: path => `chrome-extension://extension-id/${path}`, onMessage: { addListener() {} }, onInstalled: { addListener() {} } },
  declarativeNetRequest: { updateSessionRules: async () => {} },
 };
 const context = {
  chrome, globalThis: { ADVAULT_CONFIG: {
   ALLOWED_DOMAIN: 'example.com', API_BASE: 'https://api.example.test', WEB_BASE: 'https://web.example.test',
  } }, console, atob, Date, URL, fetch,
 };
 vm.createContext(context);
 vm.runInContext(load('background.js').replace("import './config.js';", ''), context);
 const token = 'x.' + Buffer.from(JSON.stringify({
  email: 'a@example.com', email_verified: true, sub: 'u', exp: 9999999999,
 })).toString('base64url') + '.x';
 return { context, broadcasts, reconnect: () => context.acceptSession({ idToken: token, refreshToken: 'new-refresh' }) };
}

const oldSession = {
 uid: 'u', email: 'a@example.com', idToken: 'old-token', refreshToken: 'old-refresh', expiresAt: 0,
};
const response = (status, data = {}) => ({ ok: status < 400, status, json: async () => data });

function core(schedule = setTimeout) {
 const events = {}, sent = [], replies = [];
 let listener;
 const window = {addEventListener:(name, fn)=>{events[name]=fn;},postMessage(){}};
 const chrome = {runtime:{onMessage:{addListener:fn=>{listener=fn;}},sendMessage:(msg,cb)=>{sent.push(msg);replies.push(cb);}}};
 vm.runInNewContext(load('content/core.js'), {window,chrome,location:{origin:'https://www.linkedin.com',href:'https://www.linkedin.com/ad-library'},setTimeout:schedule,clearTimeout,console});
 return {api:window.AdVault,events,sent,replies,receive:msg=>listener(msg)};
}
test('late startup response cannot overwrite a newer session broadcast', async()=>{
 const h=core();h.receive({type:'session',session:{email:'a@example.com'}});
 h.replies[0]({session:null});await tick();
 assert.equal(h.api.session()?.email,'a@example.com');
});
test('returning to a tab rereads the extension session',async()=>{
 const h=core();h.replies[0]({session:null});await tick();
 assert.equal(typeof h.events.focus,'function');h.events.focus();
 h.replies.at(-1)({session:{email:'a@example.com'}});await tick();
 assert.equal(h.api.session()?.email,'a@example.com');
});
test('late status replies cannot replace a newer account’s badges or sign it out', async () => {
 for (const old of [{ status: { k: { boardIds: ['old'] } } }, { signedOut: true, error: 'expired' }]) {
  const timers = [];
  const h = core(fn => timers.push(fn));
  h.receive({ type: 'session', session: { email: 'old@example.com' } });
  h.api.register('k', { update() {} });
  const first = timers.shift()();
  const oldReply = h.replies.at(-1);
  h.receive({ type: 'session', session: { email: 'new@example.com' } });
  const second = timers.shift()();
  h.replies.at(-1)({ status: { k: { boardIds: ['new'] } } });
  await second;
  oldReply(old);
  await first;
  assert.equal(h.api.session().email, 'new@example.com');
  assert.equal(h.api.status('k').boardIds[0], 'new');
 }
});

test('same-user website reconnection broadcasts refreshed public session', async () => {
 const h = worker(oldSession);
 await h.reconnect();
 await tick();
 assert.equal(h.broadcasts.length, 1);
 assert.equal(h.broadcasts[0].session.email, oldSession.email);
 assert.equal('idToken' in h.broadcasts[0].session, false);
});

for (const status of [200, 400]) {
 test(`an old refresh response (${status}) preserves the reconnected extension session`, async () => {
  const refreshing = deferred();
  const completion = deferred();
  const h = worker(oldSession, async url => {
   if (!url.startsWith('https://securetoken.googleapis.com/')) return response(200);
   refreshing.resolve();
   return completion.promise;
  });
  const pending = h.context.api('/api/me');
  await refreshing.promise;
  await h.reconnect();
  completion.resolve(response(status, { id_token: 'late-old-token', refresh_token: 'late-old-refresh' }));
  await pending;
  assert.equal((await h.context.getSession())?.refreshToken, 'new-refresh');
 });
}

test('an outstanding refresh cannot reverse an explicit website sign-out', async () => {
 const refreshing = deferred();
 const completion = deferred();
 const h = worker(oldSession, async url => {
  if (!url.startsWith('https://securetoken.googleapis.com/')) return response(200);
  refreshing.resolve();
  return completion.promise;
 });
 const pending = h.context.api('/api/me');
 await refreshing.promise;
 await h.context.handle({ type: 'signOut' }, { url: 'https://web.example.test/', frameId: 0 });
 completion.resolve(response(200, { id_token: 'late-old-token' }));
 await pending;
 assert.equal(await h.context.getSession(), null);
});

test('popup sign-out is trusted only from this exact extension popup; site sign-out remains trusted', async () => {
 const h = worker(oldSession);
 const popup = { id: 'extension-id', url: 'chrome-extension://extension-id/popup/popup.html' };
 assert.equal((await h.context.handle({ type: 'signOut' }, popup)).ok, true);
 assert.equal(await h.context.getSession(), null);
 await h.reconnect();
 assert.equal((await h.context.handle({ type: 'signOut' }, { id: 'extension-id', url: 'chrome-extension://extension-id/other.html' })).error, 'Wrong origin');
 assert.equal((await h.context.getSession()).email, oldSession.email);
 assert.equal((await h.context.handle({ type: 'signOut' }, { url: 'https://web.example.test/', frameId: 0 })).ok, true);
 assert.equal(await h.context.getSession(), null);
});

test('status requests are chunked to 300 keys and failed chunks stay unknown', async () => {
 const timers = [];
 const h = core(fn => timers.push(fn));
 h.receive({ type: 'session', session: { email: 'user@example.com' } });
 for (let i = 0; i < 650; i++) h.api.register(`key-${i}`, { update() {} });
 const flush = timers.shift()();
 for (const length of [300, 300, 50]) {
  const { keys } = h.sent.at(-1);
  assert.equal(keys.length, length);
  const first = keys[0];
  h.replies.at(-1)(first === 'key-300' ? { error: 'offline' } : { status: { [first]: { saved: true } } });
  await tick();
 }
 await flush;
 assert.equal(h.api.status('key-0').saved, true);
 assert.equal(h.api.status('key-300'), undefined);
 assert.equal(h.api.status('key-600').saved, true);
 assert.equal(h.api.status('key-649'), null);
 assert.equal(timers.length, 0);
});

test('an old API rejection cannot clear the reconnected extension session', async () => {
 const requested = deferred();
 const completion = deferred();
 const h = worker({ ...oldSession, expiresAt: 9999999999999 }, async () => {
  requested.resolve();
  return completion.promise;
 });
 const pending = h.context.api('/api/me');
 await requested.promise;
 await h.reconnect();
 completion.resolve(response(401));
 assert.notEqual((await pending).signedOut, true);
 assert.equal((await h.context.getSession())?.refreshToken, 'new-refresh');
});
test('Pinterest Relay camelCase media reaches the content adapter',async()=>{
 const events={},posted=[];
 const window={fetch:async()=>({headers:{get:()=> 'application/json'},clone:()=>({text:async()=>JSON.stringify({data:{pin:{entityId:'12345',imageLargeUrl:'https://i.pinimg.com/a.jpg'}}})})}),addEventListener:(n,f)=>events[n]=f,postMessage:m=>posted.push(m)};
 function XHR(){} XHR.prototype.open=function(){};XHR.prototype.send=function(){};
 vm.runInNewContext(load('page/hook.js'),{window,location:{hostname:'in.pinterest.com',origin:'https://in.pinterest.com',href:'https://in.pinterest.com/'},XMLHttpRequest:XHR,URL});
 events.message({source:window,data:{__advault:'ready'}});await window.fetch('/resource/PinResource/get/');await tick();await tick();
 assert.equal(posted.length,1);
});
test('browser media fallback never sends cookies and a failed fetch leaves the ad saved',async()=>{
 const session={uid:'u',email:'a@example.com',idToken:'x',expiresAt:Date.now()+3600e3};const fetches=[];
 const chrome={storage:{local:{get:async()=>({advaultSession:session}),set:async()=>{},setAccessLevel:async()=>{}}},tabs:{query:async()=>[],sendMessage:async()=>{}},runtime:{onMessage:{addListener(){}},onInstalled:{addListener(){}}},declarativeNetRequest:{updateSessionRules:async()=>{}}};
 const fetchStub=async(url,opts={})=>{fetches.push({url:String(url),credentials:opts.credentials});if(String(url).includes('fbcdn.net'))return{ok:false,status:403,headers:{get:()=>null}};throw new Error('unexpected '+url);};
 const context={chrome,fetch:fetchStub,globalThis:{ADVAULT_CONFIG:{ALLOWED_DOMAIN:'example.com',API_BASE:'https://api.test'}},console,atob,Date,URL};
 vm.createContext(context);vm.runInContext(load('background.js').replace("import './config.js';",''),context);
 const notes=await context.uploadFailed('k',[{id:'m1',sources:['https://scontent.fbcdn.net/v.mp4']}],'https://www.facebook.com/');
 const media=fetches.filter(f=>f.url.includes('fbcdn.net'));
 assert.equal(media.length,1);assert.equal(media[0].credentials,'omit');
 assert.equal(JSON.stringify(notes),'["m1"]');
 assert.equal(/credentials:\s*'include'/.test(load('background.js')),false);
});
