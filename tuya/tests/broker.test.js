'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Broker}=require('../src/broker');
test('private broker rejects missing capability and does not dispatch requests',async()=>{let calls=0;const b=new Broker(async()=>{calls++;return {ok:true}});await b.start();try{const r=await fetch(b.url,{method:'POST',body:JSON.stringify({op:'status'})});assert.equal(r.status,401);assert.equal(calls,0);}finally{await b.close()}});
test('selected device writes dispatch exactly once and unknown operations are rejected',async()=>{const seen=[];const b=new Broker(async(op,args)=>{seen.push([op,args]);return {accepted:true}});await b.start();try{const invoke=(op,args)=>fetch(b.url,{method:'POST',headers:{authorization:'Bearer '+b.token,'content-type':'application/json'},body:JSON.stringify({op,args})});assert.equal((await invoke('execute',{script:'bad'})).status,400);assert.equal(seen.length,0);const r=await invoke('set',{deviceId:'one',code:'power',value:true});assert.equal(r.status,200);assert.deepEqual(await r.json(),{ok:true,result:{accepted:true}});assert.equal(seen.length,1);}finally{await b.close()}});
test('broker bounds its event history and identifies gaps without retaining secret fields',async()=>{const b=new Broker(async()=>({}));for(let i=0;i<2100;i++)b.append({source:'serial',message:'line '+i,token:'secret'});const r=b.events(0);assert.equal(b.history.length,2000);assert.equal(r.events.length,200);assert.equal(r.gap,true);assert.equal(r.events[0].seq,101);assert.equal('token' in r.events[0],false);assert.equal(b.events(2099).events.length,1);await b.close()});
test('broker close invalidates endpoint and pending operation has a bounded response',async()=>{const b=new Broker(()=>new Promise(()=>{}),{timeout:30});await b.start();const r=await fetch(b.url,{method:'POST',headers:{authorization:'Bearer '+b.token},body:JSON.stringify({op:'get'})});assert.equal(r.status,504);assert.match((await r.json()).error,/超时/);await b.close();await assert.rejects(fetch(b.url));});
test('paginated events preserve sequence and gaps within byte and count limits',async t=>{
  const broker=new Broker(async()=>({}));
  t.after(()=>broker.close());
  for(let i=0;i<2010;i++)broker.append({source:i%3?'serial':'cloud_snapshot',message:'汉'.repeat(5000)});
  for(const filter of [undefined,'serial']) {
    let cursor=0;
    const received=[];
    for(;;) {
      const page=broker.events(cursor,filter);
      assert.ok(Buffer.byteLength(JSON.stringify({ok:true,result:page}))<=512*1024);
      assert.ok(page.events.length<=200);
      if(!page.events.length) break;
      assert.equal(page.gap,cursor===0);
      assert.equal(page.next,page.events.at(-1).seq);
      received.push(...page.events.map(x=>x.seq));
      cursor=page.next;
    }
    assert.deepEqual(received,broker.history.filter(x=>!filter||x.source===filter).map(x=>x.seq));
  }
});
test('revocation invalidates partial authenticated requests before dispatch', async t=>{
  const http=require('node:http');
  let calls=0;
  const broker=new Broker(async()=>{calls++;return true;});
  await broker.start();t.after(()=>broker.close());
  const token=broker.token;
  let reply;
  const response=new Promise(resolve=>{reply=resolve;});
  const req=http.request(broker.url,{method:'POST',headers:{authorization:'Bearer '+token}},reply);
  const seen=new Promise(resolve=>broker.server.once('request',resolve));
  req.write('{"op":');
  await seen;
  broker.revoke();
  req.end('"status"}');
  const res=await response;
  res.resume();
  assert.equal(res.statusCode,401);
  assert.notEqual(broker.token,token);
  assert.equal(calls,0);
});
test('client disconnect aborts the signal delivered to an in-flight RPC', async t=>{
  const http=require('node:http');
  let entered;
  const started=new Promise(resolve=>{entered=resolve;});
  let done;
  const aborted=new Promise(resolve=>{done=resolve;});
  const broker=new Broker((_,args,signal)=>{
    entered();
    return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{done();reject(signal.reason);},{once:true}));
  });
  await broker.start();t.after(()=>broker.close());
  const req=http.request(broker.url,{method:'POST',headers:{authorization:'Bearer '+broker.token}});
  req.on('error',()=>{});
  req.end('{"op":"set","args":{"deviceId":"d"}}');
  await started;
  req.destroy();
  await aborted;
});
