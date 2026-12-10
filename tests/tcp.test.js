'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {TcpBridge,validateTcpConfig,forwardSpec}=require('../src/tcp');

const config={kind:'tcp',target:'ssh',host:'nas-dev',name:'webPanel',targetHost:'192.168.1.20',targetPort:80,remotePort:19080};
const tick=()=>new Promise(setImmediate);
function fake(){
 const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();
 child.kill=()=>{child.emit('exit',0);child.emit('close',0);return true;};
 child.stdin.on('finish',()=>setImmediate(()=>child.kill()));
 child.send=frame=>child.stdout.write(JSON.stringify(frame)+'\n');
 return child;
}
function harness(t){
 const calls=[];
 const bridge=new TcpBridge({root:'/fixture',remoteSource:'pass',spawn(exe,args,options){const child=fake();calls.push({exe,args,options,child});return child;}});
 t.after(()=>bridge.stop());return {bridge,calls};
}
function ready(child,patch={}){child.send({type:'ready',port:19080,addresses:['127.0.0.1'],...patch});}

test('TCP validation accepts DNS, IPv4 and bracketed IPv6 without invoking a shell',()=>{
 assert.equal(validateTcpConfig({...config,targetPort:'1883'}).targetPort,1883);
 assert.equal(validateTcpConfig({...config,targetHost:'device.local'}).targetHost,'device.local');
 assert.equal(validateTcpConfig({...config,targetHost:'[2001:db8::1]'}).targetHost,'2001:db8::1');
 assert.equal(validateTcpConfig({...config,targetHost:'fe80::1%en0'}).targetHost,'fe80::1%en0');
 assert.equal(forwardSpec(validateTcpConfig({...config,targetHost:'::1'})),'127.0.0.1:19080:[::1]:80');
});

test('TCP configuration rejects URL paths, option injection and ambiguous port values',()=>{
 for(const patch of [{host:'-oProxyCommand=x'},{target:'local'},{targetHost:'http://device.local'},{targetHost:'device.local/path'},
  {targetHost:'device.local;touch /tmp/x'},{targetHost:'$(whoami)'},{targetHost:'1.2.3.999'},{targetHost:'2001:db8::1%bad zone'},
  {targetHost:'[::1]:80'},{targetHost:'bad\nhost'},{targetPort:0},{targetPort:true},{targetPort:'80.0'},{targetPort:65536},
  {remotePort:80},{remotePort:' 19080 '},{name:'../invalid'}])assert.throws(()=>validateTcpConfig({...config,...patch}),JSON.stringify(patch));
});

test('TCP uses one native SSH reverse forward and becomes connected only after actual listener verification',async t=>{
 const {bridge,calls}=harness(t);const opening=bridge.start(config);await tick();
 assert.equal(calls.length,1);assert.equal(calls[0].exe,'/usr/bin/ssh');assert.equal(calls[0].options.shell,false);
 const args=calls[0].args;
 assert.equal(args[args.indexOf('-R')+1],'127.0.0.1:19080:192.168.1.20:80');
 for(const flag of ['ExitOnForwardFailure=yes','ControlMaster=no','ControlPersist=no','BatchMode=yes'])assert.ok(args.includes(flag));
 assert.equal(bridge.snapshot().phase,'starting');assert.equal(bridge.snapshot().remote,undefined);
 ready(calls[0].child);await opening;
 assert.equal(bridge.snapshot().phase,'connected');assert.match(bridge.snapshot().message,/目标服务尚未验证/);
 assert.deepEqual(bridge.snapshot().remote,{port:'127.0.0.1:19080',endpoint:'127.0.0.1:19080',target:'192.168.1.20:80'});
 assert.equal(bridge.snapshot().rxBytes,undefined);assert.equal(bridge.snapshot().txBytes,undefined);
 assert.throws(()=>bridge.send('arbitrary payload'),/TCP/);
});

test('TCP refuses a ready frame for another port, wildcard binding or no requested IPv4 loopback',async t=>{
 for(const patch of [{port:19081},{addresses:['0.0.0.0']},{addresses:['127.0.0.1','0.0.0.0']},{addresses:['::1']},{addresses:[]}]){
  const {bridge,calls}=harness(t);const opening=bridge.start(config);const rejected=assert.rejects(opening,/监听|端口|地址/);await tick();
  ready(calls[0].child,patch);await rejected;await bridge.stop();
 }
});

test('TCP stop during startup cancels readiness and never reconnects automatically',async t=>{
 const {bridge,calls}=harness(t);const opening=bridge.start(config);const rejected=assert.rejects(opening,/停止/);await tick();
 await bridge.stop();await rejected;ready(calls[0].child);
 assert.equal(bridge.snapshot().phase,'idle');assert.equal(calls.length,1);
});

test('TCP SSH disconnect clears live endpoint and closes helper without retry',async t=>{
 const {bridge,calls}=harness(t);const opening=bridge.start(config);await tick();ready(calls[0].child);await opening;
 calls[0].child.stderr.write('connect failed: Connection refused');calls[0].child.emit('exit',255);await tick();
 assert.equal(bridge.snapshot().phase,'error');assert.equal(bridge.snapshot().remote,undefined);assert.equal(calls.length,1);
 await bridge.stop();assert.equal(bridge.snapshot().cleanupPending,false);
});

test('TCP stop owns process exit rather than waiting for inherited output pipes',async t=>{
 const cp=require('node:child_process');const children=[],holders=[];
 const bridge=new TcpBridge({root:'/fixture',remoteSource:'pass',spawn(){
  const source=`const cp=require('node:child_process');const holder=cp.spawn(process.execPath,['-e','setTimeout(()=>{},15000)'],{stdio:['ignore',1,2]});console.log(JSON.stringify({type:'holder',pid:holder.pid}));console.log(JSON.stringify({type:'ready',port:19080,addresses:['127.0.0.1']}));process.stdin.resume();process.stdin.on('end',()=>process.exit(0));`;
  const child=cp.spawn(process.execPath,['-e',source]);children.push(child);
  let buffer='';child.stdout.on('data',chunk=>{buffer+=chunk.toString();let end;while((end=buffer.indexOf('\n'))>=0){const frame=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);if(frame.type==='holder')holders.push(frame.pid);}});
  return child;
 }});
 t.after(async()=>{for(const pid of holders)try{process.kill(pid,'SIGKILL');}catch{};for(const child of children)if(child.exitCode===null)child.kill('SIGKILL');await bridge.stop().catch(()=>{});});
 await bridge.start(config);const begin=Date.now();await bridge.stop();assert.ok(Date.now()-begin<1000);assert.equal(bridge.snapshot().cleanupPending,false);
});
