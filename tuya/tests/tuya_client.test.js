'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { TuyaClient } = require('../src/tuya_client');

const session = { region: 'cn', cookie: 'ark-sid=test-cookie', userInfo: { uid: 'customer' } };
const schema = [
  { id: 1, code: 'switch', type: 'obj', mode: 'rw', property: { type: 'bool' } },
  { id: 4, code: 'timer', mode: 'rw', property: { type: 'value', min: 5, max: 25, step: 5 } },
  { id: 5, code: 'alarm', mode: 'ro', property: { type: 'bool' } },
  { id: 8, code: 'frame', type: 'raw', mode: 'wr' },
  { id: 9, code: 'channel', mode: 'rw', property: { type: 'enum', range: ['a', 'b'] } },
  { id: 10, code: 'label', mode: 'rw', property: { type: 'string', maxlen: 4 } },
  { id: 11, code: 'flags', mode: 'rw', property: { type: 'bitmap', maxlen: 3 } },
];
const json = (body, status = 200, headers) => Response.json(body, { status, headers });
function setup(override) {
  const writes = [];
  const client = new TuyaClient({ request: async (url, init) => {
    const request = JSON.parse(init.body);
    const alternative = await override?.(request, init);
    if (alternative) return alternative;
    assert.equal(init.headers.cookie, session.cookie);
    let result;
    switch (request.api) {
      case 'tuya.m.location.list': result = [{ groupId: 12, name: 'home' }, { groupId: 13, name: 'office' }]; break;
      case 'm.life.my.group.device.list': result = [{ devId: 'dev'+request.params.gid, name: 'device', productId: 'pid', isOnline: true, localKey: 'private' }]; break;
      case 'tuya.m.device.get': result = { devId: request.params.devId, productId: 'pid', localKey: 'private', dps: { 1: true, 4: 20, 8: 'DQo=' }, schema: JSON.stringify(schema) }; break;
      case 'tuya.m.device.dp.publish': writes.push(request); result = true; break;
      default: throw new Error('Unexpected API');
    }
    return json({ success: true, result });
  } });
  client.setSession(session);
  return { client, writes };
}
async function select(client) {
  await client.homes();
  await client.devices('12');
  return client.detail('dev12');
}
test('fresh QR, pending and confirmation with scoped cookie and sanitized customer', async () => {
  let n = 0;
  const c = new TuyaClient({ request: async (url, init) => {
    assert.equal(init.headers.cookie, undefined);
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/get-qr-code-with-deviceId')) {
      assert.equal(searchParams.get('deviceId'), 'own-instance');
      return json({ success: true, result: 'demo-qr' });
    }
    assert.equal(pathname, '/check-qr-token');
    assert.deepEqual(JSON.parse(init.body), { token: 'demo-qr' });
    return ++n === 1 ? json({ result: false, atop: {} }) : json({ result: true, atop: { uid: 'customer', ecode: 'unneeded', nickname: 'mine' } }, 200, { 'set-cookie': 'ark-sid=fixture; Path=/; Secure' });
  } });
  const qr = await c.createQr('own-instance');
  assert.match(qr.qrText, /tuyaSmart--qrLogin\?token=demo-qr/);
  assert.ok(qr.expiresAt > Date.now());
  assert.deepEqual(await c.pollQr(qr.token), { status: 'pending' });
  const { status, session } = await c.pollQr(qr.token);
  assert.equal(status, 'success');
  assert.equal(session.cookie, 'ark-sid=fixture');
  assert.deepEqual(session.userInfo, { uid: 'customer', nickname: 'mine' });
  assert.equal(c.getSession(), null);
  c.close();
});
test('homes, devices and detail expose projected fields and raw hex keyed by code', async () => {
  const {client} = setup();
  const detail = await select(client);
  assert.deepEqual(detail.dps, { switch: true, timer: 20, frame: '0d0a' });
  assert.deepEqual(detail.device, {id: 'dev12', name: 'device', online: true, onlineSources:[{source:'list',isOnline:true},{source:'detail1'},{source:'detail41'}], pid: 'pid', homeId: '12'});
  assert.equal(detail.schema.find(x => x.code === 'timer').values.step, 5);
  assert.ok(detail.observedAt <= Date.now());
  await client.devices('13');
  await assert.rejects(client.detail('dev12'));
  await assert.rejects(client.sendDps('dev12', { switch: true }));
  await assert.rejects(client.devices('99'));
  client.close();
});
test('write uses one exact request and validated wire values across custom schema', async () => {
  const {client,writes} = setup();
  await select(client);
  for (const invalid of [{switch:1},{timer:3},{timer:7},{timer:30},{alarm:false},{frame:'0'},{frame:'xz'},{channel:'z'},{label:'abcde'},{flags:8},{alien:true},{}]) {
    await assert.rejects(client.sendDps('dev12',invalid));
  }
  assert.equal(writes.length, 0);
  assert.deepEqual(await client.sendDps('dev12',{switch:false,timer:15,frame:'00aF',channel:'a',label:'abc',flags:7}), {accepted:true});
  assert.equal(writes.length,1);
  assert.deepEqual(writes[0].params.dps, {1:false,4:15,8:'AK8=',9:'a',10:'abc',11:7});
  assert.equal(writes[0].params.devId,'dev12');
  assert.equal(writes[0].params.gwId,'dev12');
  client.close();
});
test('ambiguous network failure never replays control and does not expose network details', async () => {
  let sends = 0;
  const {client} = setup(req => { if (req.api.endsWith('.publish')) { sends++; throw Error('private: test-cookie'); } });
  await select(client);
  await assert.rejects(client.sendDps('dev12',{switch:true}), err => !err.message.includes('test-cookie'));
  assert.equal(sends, 1);
  client.close();
});
test('expiry clears session; local malformed response does not falsely invalidate an account', async () => {
  for (const response of [json({success:false,errorCode:'USER_SESSION_LOSS'},401),json({success:true, result:'bad'})]) {
    const {client} = setup(() => response);
    let expired = 0;
    client.on('sessionExpired', () => expired++);
    await assert.rejects(client.homes());
    assert.equal(expired,response.status === 401 ? 1 : 0);
    assert.equal(Boolean(client.getSession()),response.status !== 401);
    client.close();
  }
});
test('logout makes a delayed response unusable', async () => {
  let release;
  const {client} = setup(() => new Promise(resolve => {release = resolve;}));
  const homes = client.homes();
  await new Promise(resolve => setImmediate(resolve));
  client.setSession(null);
  release(json({success:true,result:[{groupId:12,name:'old'}]}));
  await assert.rejects(homes);
  await assert.rejects(client.devices('12'));
  client.close();
});
test('server error codes distinguish explicit refusal, throttle and QR expiry', async () => {
  const {client} = setup(() => json({success:false,errorCode:'TOO_MANY_REQUESTS',errorMsg:'personal details'},429));
  await assert.rejects(client.homes(), err => err.code === 'TOO_MANY_REQUESTS' && err.message.includes('429') && !err.message.includes('personal'));
  assert.ok(client.getSession());
  client.close();
  let n = 0;
  const qrClient = new TuyaClient({request:async () => ++n === 1 ? json({success:true,result:'own-qr'}) : json({success:false,errorCode:'QR_TOKEN_EXPIRED'})});
  const qr = await qrClient.createQr('own');
  assert.deepEqual(await qrClient.pollQr(qr.token),{status:'expired'});
  qrClient.close();
});
test('device type spec fallback uses the listed product and rejects duplicate ambiguous IDs', async () => {
  let duplicate = false;
  const {client} = setup(req => {
    if (req.api === 'tuya.m.device.get') return json({success:true,result:{devId:'dev12',productId:'pid',dps:{1:true}}});
    if (req.api === 'tuya.m.device.ref.info.list') {
      assert.deepEqual(req.params.productIds,['pid']);
      assert.deepEqual(req.meta,{gid:'12'});
      const rows = duplicate ? [schema[0],{...schema[0],code:'another'}] : [schema[0]];
      return json({success:true,result:[{productId:'pid',schemaInfo:{schema:JSON.stringify(rows)}}]});
    }
  });
  const detail = await select(client);
  assert.deepEqual(detail.dps,{switch:true});
  duplicate = true;
  await assert.rejects(client.detail('dev12'),err=>err.code === 'INVALID_RESPONSE');
  await assert.rejects(client.sendDps('dev12',{switch:true}),err=>err.code === 'SCHEMA_REQUIRED');
  client.close();
});
test('reset invalidates the QR and a delayed old family cannot replace new selection', async () => {
  let release;
  const {client} = setup(req => {
    if (req.api === 'm.life.my.group.device.list' && req.params.gid === '12') return new Promise(resolve => {release=resolve;});
  });
  await client.homes();
  const old = client.devices('12');
  await client.devices('13');
  release(json({success:true,result:[{devId:'dev12'}]}));
  await assert.rejects(old,err=>err.code === 'STALE_REQUEST');
  await assert.rejects(client.detail('dev12'));
  await client.detail('dev13');
  client.close();
  let calls = 0;
  const qrClient = new TuyaClient({request:async () => (++calls,json({success:true,result:'old'}))});
  await qrClient.createQr('own-instance');
  qrClient.setSession(null);
  assert.deepEqual(await qrClient.pollQr('old'),{status:'expired'});
  assert.equal(calls,1);
  qrClient.close();
});
test('explicit server refusal of a write is surfaced once and false acknowledgment stays unknown', async () => {
  const outputs=[json({success:false,errorCode:'PERMISSION_DENY'},403),json({success:true,result:false})];
  let writes=0;
  const {client} = setup(req => req.api.endsWith('.publish') ? outputs[writes++] : undefined);
  await select(client);
  await assert.rejects(client.sendDps('dev12',{switch:true}),err=>err.code==='PERMISSION_DENY');
  assert.equal(writes,1);
  await assert.rejects(client.sendDps('dev12',{switch:false}),err=>err.code==='WRITE_UNCONFIRMED');
  assert.equal(writes,2);
  client.close();
});
test('expired persisted sessions are cleared before network access', async () => {
  const client = new TuyaClient({request:async () => {assert.fail('unexpected cloud request');}});
  client.setSession({...session,expiresAt:Date.now()-1});
  await assert.rejects(client.homes(),err=>err.code==='SESSION_EXPIRED');
  assert.equal(client.getSession(),null);
  client.close();
});
test('malformed success without the login cookie is an error; pending login is never adopted', async () => {
  const client = new TuyaClient({request:async url => new URL(url).pathname === '/check-qr-token'
    ? json({result:true,atop:{uid:'customer'}}) : json({success:true,result:'own'})});
  const qr = await client.createQr('standalone');
  await assert.rejects(client.pollQr(qr.token),err=>err.code==='INVALID_RESPONSE');
  assert.equal(client.getSession(),null);
  client.close();
});
test('production control transport never follows or replays HTTP 421', async t => {
  const { Writable, Readable } = require('node:stream');
  const https = require('node:https');
  const reads = [
    [{groupId:'12'}],
    [{devId:'target'}],
    {devId:'target',schema:[schema[0]],dps:{}},
    {devId:'target'},
  ];
  t.mock.method(globalThis, 'fetch', async () => json({success:true,result:reads.shift()}));
  let requests = 0;
  t.mock.method(https, 'request', (url, options, callback) => {
    assert.equal(new URL(url).pathname,'/proxycatop');
    assert.equal(options.agent,false);
    assert.equal(options.headers.cookie,session.cookie);
    requests++;
    return new Writable({
      write(chunk, _, done) {
        assert.deepEqual(JSON.parse(chunk).params.dps, {1:true});
        done();
      },
      final(done) {
        const response = Readable.from([Buffer.from('{"success":false}')]);
        response.statusCode = 421;
        callback(response);
        done();
      },
    });
  });
  const client = new TuyaClient();
  client.setSession(session);
  await client.homes();
  await client.devices('12');
  await client.detail('target');
  await assert.rejects(client.sendDps('target',{switch:true}), err=>err.message.includes('421'));
  assert.equal(requests,1);
  assert.equal(reads.length,0);
  client.close();
});
test('LoRa child in the family list can be online through its gateway with cloudOnline false', async () => {
  const {client}=setup(req=>req.api==='m.life.my.group.device.list' ? json({success:true,result:[
    {devId:'child',online:true,cloudOnline:false,parentId:'private-parent',localKey:'private-key'},
    {devId:'other',isOnline:false,cloudOnline:true},
    {devId:'missing',online:'false'},
    {devId:'off',online:false,cloudOnline:false},
  ]}) : undefined);
  await client.homes();
  const rows=await client.devices('12');
  assert.deepEqual(rows.map(x=>x.online),[true,true,null,false]);
  assert.deepEqual(rows[0].onlineSources,[{source:'list',online:true,cloudOnline:false}]);
  client.close();
});
test('LoRa detail combines aggregate and cloud flags, prefers fresh aggregate and exposes only boolean evidence', async () => {
  let aggregate;
  const {client}=setup(req=>{
    if(req.api==='m.life.my.group.device.list')return json({success:true,result:[{devId:'dev12',online:true,cloudOnline:false}]});
    if(req.api==='tuya.m.device.get') {
      const record=req.version==='4.1'?{cloudOnline:false,deviceTopo:{parentDevId:'private'}}:
        {devId:'dev12',isOnline:aggregate,dps:{},schema:[schema[0]],localKey:'hidden'};
      return json({success:true,result:record});
    }
  });
  await client.homes();await client.devices('12');
  assert.equal((await client.detail('dev12')).device.online,true);
  aggregate=true;
  const device=(await client.detail('dev12')).device;
  assert.equal(device.online,true);
  assert.deepEqual(client.onlineDiagnostics(),[
    {source:'list',online:true,cloudOnline:false},{source:'detail1',isOnline:true},{source:'detail41',cloudOnline:false},
  ]);
  aggregate=false;
  assert.equal((await client.detail('dev12')).device.online,false);
  client.setSession(null);
  assert.deepEqual(client.onlineDiagnostics(),[]);
  client.close();
});
test('4.1 alone can supply cloud status and its failure does not discard a valid 1.0 snapshot', async () => {
  let online=true;
  const {client}=setup(req=>{
    if(req.api==='m.life.my.group.device.list')return json({success:true,result:[{devId:'dev12'}]});
    if(req.api==='tuya.m.device.get'&&req.version==='1.0')return json({success:true,result:{devId:'dev12',schema:[schema[0]],dps:{1:true}}});
    if(req.api==='tuya.m.device.get'&&req.version==='4.1')return online ? json({success:true,result:{cloudOnline:true}}) : json({success:false,errorCode:'UNSUPPORTED_API'},400);
  });
  const info=await select(client);
  assert.equal(info.device.online,true);
  online=false;
  const next=await client.detail('dev12');
  assert.equal(next.device.online,null);
  assert.deepEqual(next.dps,{switch:true});
  client.close();
});
