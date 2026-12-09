'use strict';

const {EventEmitter} = require('node:events');
const net = require('node:net');
const test = require('node:test');
const assert = require('node:assert/strict');
const {MqttReportStream, decodeReport} = require('../src/tuya_mqtt');
const target = {deviceId:'fixture',schema:[{id:'1',code:'switch'}]};
const config = {url:'mqtts://report.example',clientId:'fixture-reader',topic:'fixture/report'};
const frame = {protocol:4,data:{devId:'fixture',status:[{dpId:1,value:true,t:1700000000000}]}};

test('accepts only selected-device reports matching known schema, preserves repeats and timestamps', () => {
  const parse = obj => decodeReport(Buffer.from(JSON.stringify(obj)),target.deviceId,target.schema);
  assert.deepEqual(parse(frame), [{deviceId:'fixture',code:'switch',value:true,retained:false,reportedAt:1700000000000}]);
  for (const body of [{...frame,protocol:5},{...frame,data:{...frame.data,devId:'other'}},{...frame,data:{...frame.data,status:[{code:'switch',dpId:2,value:true}]}}]) {
    assert.deepEqual(parse(body),[]);
  }
  const repeats = parse({...frame,data:{...frame.data,status:[{code:'switch',value:false},{code:'switch',value:false}]}});
  assert.equal(repeats.length,2);
  assert.deepEqual(decodeReport(Buffer.alloc(300*1024),target.deviceId,target.schema),[]);
});
test('validates broker, exact topic and grant expiry before connection', () => {
  const stream = new MqttReportStream({connect:() => assert.fail('unexpected network call')});
  for (const change of [{url:'mqtt://example.com'},{url:'mqtts://user:pass@example.com'},{topic:'d/#'},{topic:'a/+'},{expiresAt:Date.now()-1}]) {
    assert.throws(()=>stream.start({...config,...change},target));
  }
});
test('revoking a connection before SUBACK settles start and discards late replies', async () => {
  let cb;
  const connection = new EventEmitter();
  connection.subscribe = (_, __, ack) => {cb=ack;};
  connection.end = () => {};
  const stream = new MqttReportStream({connect:() => connection});
  const pending = stream.start(config,target);
  connection.emit('connect');
  stream.close();
  cb(null,[{topic:config.topic,qos:0}]);
  await assert.rejects(pending,/停止/);
});
test('MQTT 3.1.1 loopback server observes only CONNECT and SUBSCRIBE, then two broker reports reach the listener', async t => {
  const mqtt = require('mqtt');
  const received = [];
  const packets = [];
  const topicBytes = Buffer.from(config.topic);
  const body = Buffer.from(JSON.stringify(frame));
  const topicPrefixed = Buffer.alloc(2+topicBytes.length);
  topicPrefixed.writeUInt16BE(topicBytes.length);
  topicBytes.copy(topicPrefixed,2);
  const size = topicPrefixed.length+body.length;
  assert.ok(size<128);
  const publication = Buffer.concat([Buffer.from([0x30,size]),topicPrefixed,body]);
  const sockets=new Set();
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.once('close',()=>sockets.delete(socket));
    let pending=Buffer.alloc(0);
    socket.on('data',buf=>{
      pending=Buffer.concat([pending,buf]);
      while (pending.length>=2 && pending.length>=pending[1]+2) {
        const n=pending[1];
        assert.ok(n<128);
        const packet=pending.subarray(0,n+2);
        pending=pending.subarray(n+2);
        const kind=packet[0]>>4;
        packets.push(kind);
        if(kind===1)socket.write(Buffer.from([0x20,2,0,0]));
        if(kind===8) {
          assert.equal(packet.subarray(6,packet.length-1).toString(),config.topic);
          socket.write(Buffer.concat([Buffer.from([0x90,3,packet[2],packet[3],0]), publication, publication]));
        }
      }
    });
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  // Use a local plain socket only inside this injected test adapter. The
  // production adapter always receives the verified TLS URL and options.
  const stream=new MqttReportStream({connect:(url,options)=>{
    assert.ok(url.startsWith('mqtts://'));
    assert.equal(options.rejectUnauthorized,true);
    return mqtt.connect('mqtt://127.0.0.1:'+server.address().port,options);
  }});
  t.after(async()=>{
    stream.close();
    for(const socket of sockets)socket.destroy();
    await new Promise(resolve=>server.close(resolve));
  });
  const done=new Promise(resolve=>stream.on('report',report=>{
    received.push(report);
    if(received.length===2)resolve();
  }));
  const phases=[],publications=[];
  stream.on('packet',packet=>publications.push(packet));
  stream.on('state',event=>phases.push(event.phase));
  await stream.start(config,target);
  await Promise.race([done,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('missing MQTT reports')),3000);timer.unref();})]);
  assert.deepEqual(phases,['connecting','subscribing','subscribed']);
  assert.deepEqual(packets,[1,8]);
  assert.deepEqual(received[0],received[1]);
  assert.equal(publications.length,2);
  assert.deepEqual(publications[0],{direction:'rx',topic:config.topic,deviceId:'fixture',qos:0,retained:false,bytes:body.length,message:'收到 MQTT PUBLISH'});
});
test('opaque PUBLISH is metadata only; other topics and mismatched device messages never enter the log',async()=>{
  const sock=new EventEmitter();
  sock.end=()=>{};
  sock.subscribe=(topic,_,ack)=>ack(null,[{topic,qos:0}]);
  const stream=new MqttReportStream({connect:()=>sock});
  const packets=[],reports=[];
  stream.on('packet',event=>packets.push(event));
  stream.on('report',event=>reports.push(event));
  const ready=stream.start(config,target);
  sock.emit('connect');
  await ready;
  sock.emit('message','different-topic',Buffer.from('private'),{qos:1});
  sock.emit('message',config.topic,Buffer.from(JSON.stringify({protocol:4,data:{devId:'different',status:[]}})),{qos:1});
  sock.emit('message',config.topic,Buffer.from('opaque-private-content'),{qos:1,retain:true});
  assert.equal(packets.length,1);
  assert.equal(packets[0].qos,1);
  assert.equal(packets[0].retained,true);
  assert.equal(JSON.stringify(packets).includes('private'),false);
  assert.equal(reports.length,0);
  stream.close();
});
