const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const load = f => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

function core() {
 const events = {}, sent = [], replies = [];
 let listener;
 const window = {addEventListener:(name, fn)=>{events[name]=fn;},postMessage(){}};
 const chrome = {runtime:{onMessage:{addListener:fn=>{listener=fn;}},sendMessage:(msg,cb)=>{sent.push(msg);replies.push(cb);}}};
 vm.runInNewContext(load('content/core.js'), {window,chrome,location:{origin:'https://www.linkedin.com',href:'https://www.linkedin.com/ad-library'},setTimeout,clearTimeout,console});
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
test('same-user website reconnection broadcasts refreshed public session',async()=>{
 const old={uid:'u',email:'a@example.com'};const broadcasts=[];
 const chrome={storage:{local:{get:async()=>({advaultSession:old}),set:async()=>{},setAccessLevel:async()=>{}}},tabs:{query:async()=>[{id:1}],sendMessage:async(id,msg)=>{broadcasts.push(msg);}},runtime:{onMessage:{addListener(){}},onInstalled:{addListener(){}}},declarativeNetRequest:{updateSessionRules:async()=>{}}};
 const context={chrome,globalThis:{ADVAULT_CONFIG:{ALLOWED_DOMAIN:'example.com'}},console,atob,Date,URL};
 vm.createContext(context);vm.runInContext(load('background.js').replace("import './config.js';",''),context);
 const token='x.'+Buffer.from(JSON.stringify({email:old.email,email_verified:true,sub:'u',exp:9999999999})).toString('base64url')+'.x';
 await context.acceptSession({idToken:token,refreshToken:'test-only'});await tick();
 assert.equal(broadcasts.length,1);assert.equal(broadcasts[0].session.email,old.email);
 assert.equal('idToken' in broadcasts[0].session,false);
});
test('Pinterest Relay camelCase media reaches the content adapter',async()=>{
 const events={},posted=[];
 const window={fetch:async()=>({headers:{get:()=> 'application/json'},clone:()=>({text:async()=>JSON.stringify({data:{pin:{entityId:'12345',imageLargeUrl:'https://i.pinimg.com/a.jpg'}}})})}),addEventListener:(n,f)=>events[n]=f,postMessage:m=>posted.push(m)};
 function XHR(){} XHR.prototype.open=function(){};XHR.prototype.send=function(){};
 vm.runInNewContext(load('page/hook.js'),{window,location:{hostname:'in.pinterest.com',origin:'https://in.pinterest.com',href:'https://in.pinterest.com/'},XMLHttpRequest:XHR,URL});
 events.message({source:window,data:{__advault:'ready'}});await window.fetch('/resource/PinResource/get/');await tick();await tick();
 assert.equal(posted.length,1);
});
