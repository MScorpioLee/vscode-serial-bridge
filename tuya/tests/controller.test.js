'use strict';
const {EventEmitter}=require('node:events');const test=require('node:test'),assert=require('node:assert/strict');
const {Controller}=require('../src/controller');
class Fake extends EventEmitter{constructor(){super();this.session=null;this.sent=[];}setSession(s){this.session=s;}getSession(){return this.session;}async homes(){return [{id:'h',name:'Home'}]}async devices(){return [{id:'d',name:'Board',online:true,pid:'p',homeId:'h'}]}async detail(){return {device:{id:'d',online:true},schema:[{id:'1',code:'power',type:'bool',mode:'rw',values:{}}],dps:{power:false},observedAt:1}}async sendDps(...args){this.sent.push(args);return {accepted:true}}close(){}}
const session={region:'cn',cookie:'ark-sid=private',userInfo:{uid:'u',nickname:'tester'}};
async function ready(){const client=new Fake(),store={load:async()=>session,save:async()=>{},clear:async()=>{}};const c=new Controller({client,store,pollMs:100000});await c.restore();await c.selectHome('h');await c.selectDevice('d');return {c,client};}
test('remote writes require current selected device and typed schema, then send exactly once',async()=>{const {c,client}=await ready();try{await assert.rejects(c.dispatch('set',{deviceId:'other',code:'power',value:true}),/设备/);assert.equal(client.sent.length,0);await c.dispatch('set',{deviceId:'d',code:'power',value:true});assert.equal(client.sent.length,1);assert.equal(c.snapshot().dps.power,false);}finally{await c.close()}});
test('logout clears view, remote identity and storage without sending a device command',async()=>{const {c,client}=await ready();await c.logout();assert.equal(c.snapshot().phase,'signedOut');assert.deepEqual(c.snapshot().devices,[]);assert.equal(client.sent.length,0);assert.equal(JSON.stringify(c.snapshot()).includes('ark-sid'),false);await assert.rejects(c.dispatch('get',{}),/扫码|设备/);await c.close();});
test('late device detail does not repopulate a logged out view',async()=>{const {c,client}=await ready();let finish;client.detail=()=>new Promise(r=>finish=r);const task=c.refreshDevice();await c.logout();finish({schema:[],dps:{power:true},device:{id:'d'}});await task;assert.equal(c.snapshot().phase,'signedOut');assert.deepEqual(c.snapshot().schema,[]);await c.close();});
test('pause and serial binding never dispatch writes and accepts only bound channel data',async()=>{const {c,client}=await ready();c.setSerialChannels([{id:'a',name:'T3',path:'/logs/a.log',host:'nas-dev',connected:true}]);await c.bindSerial({channelId:'a',path:'/logs/a.log',host:'nas-dev'});c.serial('ignored','/logs/b.log','b');c.serial('observed','/logs/a.log','a');assert.equal(c.broker.events(0).events.filter(e=>e.source==='serial').length,1);assert.equal(client.sent.length,0);await c.close();});
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {resolve=yes; reject=no;});
  return {promise,resolve,reject};
}
test('old poll cleanup cannot cancel the new selection timer', async t => {
  const {c}=await ready();
  t.after(()=>c.close());
  const current=c.pollTimer;
  c.schedulePoll(c.epoch-1);
  assert.equal(current._destroyed,false);
  assert.equal(c.pollTimer,current);
});
test('a timed-out broker set waiting for an active device read never reaches sendDps', async t => {
  const {c,client}=await ready();
  t.after(()=>c.close());
  c.broker.timeout=35;
  await c.broker.start();
  const wait=deferred();
  const detail=await client.detail();
  client.detail=()=>wait.promise;
  const refresh=c.refreshDevice();
  const r=await fetch(c.broker.url,{method:'POST',headers:{authorization:'Bearer '+c.broker.token},body:JSON.stringify({op:'set',args:{deviceId:'d',code:'power',value:true}})});
  assert.equal(r.status,504);
  wait.resolve(detail);
  await refresh;
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(client.sent,[]);
});
test('set requires explicit selected device and checks an optional home, including empty IDs',async t=>{
  const {c,client}=await ready();
  t.after(()=>c.close());
  for(const args of [{},{deviceId:''},{deviceId:'d',homeId:''},{deviceId:'d',homeId:'other'}]){
    await assert.rejects(c.dispatch('set',{code:'power',value:true,...args}));
  }
  assert.deepEqual(client.sent,[]);
});
test('restore keeps stored credentials after a temporary home lookup failure',async t=>{
  const client=new Fake();
  client.homes=async()=>{throw Error('network unavailable');};
  let clear=0;
  const c=new Controller({client,store:{load:async()=>session,clear:async()=>{clear++;}}});
  t.after(()=>c.close());
  await c.restore();
  assert.equal(clear,0);
  assert.equal(client.getSession(),session);
  assert.match(c.snapshot().message,/network unavailable/);
});
test('obsolete restore rejection cannot cancel the current QR request',async t=>{
  const client=new Fake(), pending=deferred();
  client.homes=()=>pending.promise;
  client.createQr=async()=>({token:'fixture',qrText:'qr',expiresAt:Date.now()+60_000});
  client.pollQr=async()=>({status:'pending'});
  const store={load:async()=>session,clear:async()=>{},save:async()=>{}};
  const c=new Controller({client,store,qrEncoder:async()=>'image'});
  t.after(()=>c.close());
  const restoration=c.restore();
  await new Promise(resolve=>setImmediate(resolve));
  await c.handle({command:'startLogin'});
  pending.reject(Error('outdated'));
  await restoration;
  assert.equal(c.snapshot().phase,'qrPending');
  assert.equal(c.qrImage.imageDataUrl,'image');
});
for (const failure of ['save','homes']) test('confirmed QR is consumed once after '+failure+' failure',async t=>{
  const client=new Fake();
  let polls=0;
  client.createQr=async()=>({token:'fixture',qrText:'qr',expiresAt:Date.now()+60_000});
  client.pollQr=async()=>{polls++;return {status:'success',session};};
  if(failure==='homes')client.homes=async()=>{throw Error('homes failed');};
  const store={clear:async()=>{},save:async()=>{if(failure==='save')throw Error('storage failed');}};
  const c=new Controller({client,store,qrEncoder:async()=>'image'});
  t.after(()=>c.close());
  await c.login();
  await c.qrTask;
  assert.equal(c.qrImage,null);
  assert.equal(c.qrTimer,null);
  assert.equal(polls,1);
  assert.equal(client.getSession(),session);
  assert.equal(c.snapshot().busy,false);
  assert.equal(c.snapshot().phase,'ready');
});
test('stale select failure does not overwrite a newer successful selection',async t=>{
  const {c,client}=await ready();
  t.after(()=>c.close());
  const pending=deferred();
  const detail=await client.detail();
  client.detail=id=>id==='d'?pending.promise:Promise.resolve({...detail,device:{id}});
  c.state.devices.push({id:'b',homeId:'h'});
  const earlier=c.handle({command:'selectDevice',deviceId:'d'});
  await c.handle({command:'selectDevice',deviceId:'b'});
  const current=c.snapshot();
  pending.reject(Error('old failure'));
  await earlier;
  assert.deepEqual(c.snapshot(),current);
});
test('logout signals revocation and clears previous account event data',async t=>{
  const {c}=await ready();
  t.after(()=>c.close());
  let revocations=0;
  c.on('logout',()=>revocations++);
  c.event('cloud_snapshot','old');
  await c.logout();
  assert.equal(revocations,1);
  assert.equal(c.broker.events(0).events.length,0);
});
test('normal NAS path binds and complete Unicode serial text survives chunking',async t=>{
  const {c}=await ready();
  t.after(()=>c.close());
  const path='/run/serial/channel0.log';
  const text='水🌾'.repeat(6000);
  await c.bindSerial({path});
  c.serial(text,path);
  const chunks=c.broker.events(0).events;
  assert.equal(chunks.map(x=>x.message).join(''),text);
  assert.ok(chunks.every(x=>x.message.length<=4096));
});
test('overlapping reads share one current request and revoking closes a queued set',async t=>{
  const {c,client}=await ready();t.after(()=>c.close());
  const wait=deferred(), detail=await client.detail();
  let reads=0;
  client.detail=()=>{reads++;return wait.promise;};
  const first=c.refreshDevice(),second=c.refreshDevice();
  const abort=new AbortController();
  const write=c.dispatch('set',{deviceId:'d',code:'power',value:true},abort.signal);
  abort.abort(Error('withdrawn'));
  assert.equal(reads,1);
  await assert.rejects(write,/withdrawn/);
  assert.equal(c.snapshot().busy,false);
  wait.resolve(detail);
  await Promise.all([first,second]);
  assert.equal(client.sent.length,0);
});
test('a slow save from the previous account finishes before logout clears persisted credentials',async t=>{
  const client=new Fake(), saving=deferred(), started=deferred();
  let stored=null;
  const store={save:async value=>{started.resolve();await saving.promise;stored=value;},clear:async()=>{stored=null;}};
  client.createQr=async()=>({token:'fixture',qrText:'qr',expiresAt:Date.now()+60_000});
  client.pollQr=async()=>({status:'success',session});
  const c=new Controller({client,store,qrEncoder:async()=>'image'});
  t.after(()=>c.close());
  await c.login();
  await started.promise;
  const pending=c.logout();
  assert.equal(c.snapshot().phase,'signedOut');
  saving.resolve();
  await Promise.all([pending,c.qrTask]);
  assert.equal(stored,null);
  assert.equal(c.broker.events(0).events.length,0);
});
