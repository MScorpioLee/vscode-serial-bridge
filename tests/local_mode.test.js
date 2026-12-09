'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {PassThrough} = require('node:stream');
const {Bridge, LineReader} = require('../src/bridge');
const {ProbeBridge} = require('../src/probe');
const {JLinkBridge} = require('../src/jlink');
const {LocalFlashBridge} = require('../src/local_flash');
const {MappingManager} = require('../src/mappings');

const uart = {kind:'serial',target:'local',device:'/dev/cu.fixture',name:'board',baud:115200,dataBits:8,stopBits:1,parity:'none',flowControl:'none',host:''};
const tick = () => new Promise(setImmediate);

function harness(Type, t, options={}) {
  const calls = [];
  const bridge = new Type({root:require('node:path').dirname(__dirname),python:'/fixture/python',
    portAllocator:async()=>23456,probeRemoteSource:'pass',localRoot:'/fixture/private',
    spawn(exe,args) {
      const child = new EventEmitter();
      child.stdin = new PassThrough();child.stdout = new PassThrough();child.stderr = new PassThrough();
      const received = [];
      const reader = new LineReader(frame=>received.push(frame));
      child.stdin.on('data',chunk=>reader.push(chunk));
      child.stdin.on('finish',()=>setImmediate(()=>child.emit('close',0)));
      child.kill = ()=>child.emit('close',0);
      const send = frame=>child.stdout.write(JSON.stringify(frame)+'\n');
      calls.push({exe,args,child,received,send});
      return child;
    },...options});
  t.after(()=>bridge.stop());
  return {bridge,calls};
}

test('local UART opens only the local helper and reports RX/TX and a local log',async t=>{
  const {bridge,calls}=harness(Bridge,t);
  const starting=bridge.start({...uart,allowRemoteBaud:true});
  const outcome=starting.then(()=>null, error=>error);
  await tick();
  assert.equal(calls.length,1);
  const helper=calls[0];
  assert.equal(helper.exe,'/fixture/python');
  assert.match(helper.args[1],/local_serial\.py$/);
  assert.equal(helper.args[helper.args.indexOf('--baud')+1],'115200');
  assert.ok(!helper.args.includes('--allow-remote-baud'));
  const log=helper.args[helper.args.indexOf('--local-log')+1];
  assert.match(log,/^\/fixture\/private\/local-logs\/serial-.+\.log$/);
  helper.send({type:'ready',baud:115200,log});
  assert.equal(await outcome,null);
  assert.equal(bridge.snapshot().remote,undefined);
  assert.deepEqual(bridge.snapshot().local,{port:uart.device,endpoint:uart.device,log});
  const frames=[];bridge.on('data',frame=>frames.push(frame));
  helper.send({type:'rx',data:'AP8='});bridge.send('01 FE',true,'none');
  const write=helper.received.find(frame=>frame.type==='write');
  assert.equal(write.data,'Af4=');
  helper.send({type:'tx',data:write.data,id:write.id});
  assert.deepEqual(frames,[{type:'rx',data:'AP8='},{type:'tx',data:'Af4='}]);
  assert.equal(bridge.snapshot().currentBaud,115200);
  await tick();
  await bridge.stop();
  assert.ok(helper.received.some(frame=>frame.type==='stop'));
  assert.throws(()=>bridge.send('x'),/启动/);
});

test('local and SSH UART modes share physical ownership and ignore stale remote settings for local',async()=>{
  class MemoryBridge extends EventEmitter {
    phase='idle';
    snapshot(){return {phase:this.phase};}
    async start(config){this.config=config;this.phase='connected';}
    async stop(){this.phase='idle';}
  }
  const manager=new MappingManager({createBridge:()=>new MemoryBridge()});
  const local=manager.add(uart), ssh=manager.add({...uart,target:'ssh',host:'nas'});
  const second=manager.add({...uart,device:'/dev/cu.other'});
  await manager.start(local,{...uart,allowRemoteBaud:true,remoteDirectory:'invalid NAS setting'});
  await assert.rejects(manager.start(ssh),/占用/);
  await manager.start(second);
  assert.equal(manager.get(local).config.allowRemoteBaud,false);
  await manager.stop(local);await manager.start(ssh);
  assert.equal(manager.get(ssh).config.target,'ssh');
  await manager.stopAll();
});

for(const [Type,kind,uid] of [[ProbeBridge,'probe','DAP1'],[JLinkBridge,'jlink','123456']]){
  test(kind+' direct mode exposes the verified loopback adapter without SSH',async t=>{
    const {bridge,calls}=harness(Type,t);
    const result=bridge.start({kind,target:'local',probeUID:uid}).then(()=>null, error=>error);
    await tick();assert.equal(calls.length,1);
    calls[0].child.stderr.write('INFO Serving debug probe Fixture ('+uid+') on port 23456\n');
    assert.equal(await result,null);
    assert.equal(calls.length,1);assert.equal(bridge.snapshot().remote,undefined);
    assert.equal(bridge.snapshot().local.endpoint,'remote:127.0.0.1:23456');
  });
}

test('local flash keeps the guarded service and exposes only a private status path',async t=>{
  const {bridge,calls}=harness(LocalFlashBridge,t);
  const result=bridge.start({kind:'flash',target:'local',probeUID:'DAP1'}).then(()=>null, error=>error);
  await tick();assert.equal(calls.length,1);
  const helper=calls[0];
  const directory=helper.args[helper.args.indexOf('--local-status-dir')+1];
  assert.equal(directory,'/fixture/private/local-flash');
  const session=helper.args[helper.args.indexOf('--local-session')+1];
  assert.match(session,/^[0-9a-f-]{36}$/);
  const token='a'.repeat(64),status=directory+'/local-flash-'+session+'.status.json';
  helper.send({type:'ready',uid:'DAP1',driver:'cmsisdap',port:23456,token,status,session});
  assert.equal(await result,null);
  assert.equal(calls.length,1);assert.equal(bridge.snapshot().remote,undefined);
  assert.equal(bridge.snapshot().local.status,status);
  assert.match(bridge.snapshot().local.client,/flash_client\.py$/);
  assert.ok(helper.received.some(frame=>frame.type==='heartbeat'));
  assert.ok(!JSON.stringify(bridge.snapshot()).includes(token));
  await tick();await bridge.stop();

  const second=bridge.start({kind:'flash',target:'local',probeUID:'DAP2'});
  const rejected=assert.rejects(second,/会话|状态路径/);
  await tick();assert.equal(calls.length,2);
  const next=calls[1],nextSession=next.args[next.args.indexOf('--local-session')+1];
  assert.notEqual(nextSession,session);
  next.send({type:'ready',uid:'DAP2',driver:'cmsisdap',port:23456,session:nextSession,status});
  await rejected;
  assert.equal(bridge.snapshot().local,undefined);
});
