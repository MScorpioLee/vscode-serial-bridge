'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events'),{PassThrough}=require('node:stream');
const path=require('node:path');
const {RemoteController}=require('../src/remote_controller');
const tick=()=>new Promise(setImmediate);
function fixture(t){const calls=[],frames=[];const controller=new RemoteController({root:path.dirname(__dirname),host:'nas-dev',qrEncoder:async text=>'encoded:'+text,spawn(executable,args){const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>setImmediate(()=>child.emit('exit',0));child.stdin.on('finish',()=>setImmediate(()=>child.emit('exit',0)));calls.push({executable,args,child});return child;}});controller.on('message',f=>frames.push(f));t.after(()=>controller.close());return {controller,calls,frames};}
function emit(call,value){call.child.stdout.write(JSON.stringify(value)+'\n');}
test('remote facade uses a single SSH without forwarding and never constructs a local cloud client',async t=>{
 const {controller,calls,frames}=fixture(t);const start=controller.restore();await tick();assert.equal(calls.length,1);
 assert.equal(calls[0].executable,'/usr/bin/ssh');assert.ok(!calls[0].args.includes('-R'));
 emit(calls[0],{type:'ready',client:'/private/tuyactl.py',status:'/private/session.json'});await start;
 emit(calls[0],{type:'snapshot',authenticated:true,state:{phase:'ready',homes:[{id:'h'}],remote:{},serialChannels:[]}});
 emit(calls[0],{type:'qr',qrText:'https://fixture.invalid/qr',expiresAt:999});await tick();
 assert.equal(controller.snapshot().loginLocation,'remote');assert.equal(controller.snapshot().remote.host,'nas-dev');
 assert.ok(controller.client.getSession());assert.ok(frames.some(f=>f.type==='qr'&&f.imageDataUrl==='encoded:https://fixture.invalid/qr'));
 const commands=[];calls[0].child.stdin.on('data',chunk=>commands.push(chunk.toString()));await controller.handle({command:'selectHome',homeId:'h'});await tick();
 assert.ok(commands.some(x=>x.includes('selectHome')));assert.equal(calls.length,1);
});

test('facade rejects invalid host, malformed/oversized frames, and ignores late QR after close',async t=>{
 assert.throws(()=>new RemoteController({host:'-oProxyCommand=bad'}),/主机/);
 const {controller,calls,frames}=fixture(t);const start=controller.restore();await tick();emit(calls[0],{type:'ready',client:'/private/tuyactl.py',status:'/private/session.json'});await start;
 calls[0].child.stdout.write('x'.repeat(1024*1024+1));await tick();assert.equal(controller.snapshot().remote.running,false);
 assert.ok(frames.some(f=>f.type==='error'));await controller.close();const count=frames.length;
 emit(calls[0],{type:'qr',qrText:'late',expiresAt:999});await tick();assert.equal(frames.length,count);
});

test('bound shared serial remains bounded and is sent to NAS with current channel only',async t=>{
 const {controller,calls}=fixture(t);const start=controller.restore();await tick();emit(calls[0],{type:'ready',client:'/private/tuyactl.py',status:'/private/session.json'});await start;
 const chunks=[];calls[0].child.stdin.on('data',c=>chunks.push(c.toString()));
 emit(calls[0],{type:'snapshot',authenticated:true,state:{phase:'ready',serialChannelId:'a',serialPath:'/logs/a.log',serialChannels:[]}});
 controller.serial('ignored','/logs/b.log','b');controller.serial('seen','/logs/a.log','a');await tick();
 assert.ok(!chunks.join('').includes('ignored'));assert.ok(chunks.join('').includes('seen'));
});


test('staged direct runtime starts through stdin, serves NAS-local CLI, and closes without cloud access', {timeout:8000}, async t=>{
 const fs=require('node:fs/promises'),os=require('node:os'),cp=require('node:child_process');
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'tuya-staged-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 let child;const controller=new RemoteController({root:path.dirname(__dirname),host:'fixture',spawn(exe,args,options){child=cp.spawn('/bin/sh',['-c',args.at(-1)],{...options,env:{...process.env,HOME:directory}});return child;}});
 t.after(()=>controller.close());
 await controller.restore();
 assert.equal(controller.snapshot().remote.running,true);assert.ok(controller.snapshot().remote.client.startsWith(directory));
 const config=JSON.parse(await fs.readFile(controller.snapshot().remote.status,'utf8'));
 const result=await fetch(config.url,{method:'POST',headers:{authorization:'Bearer '+config.token},body:JSON.stringify({op:'status'})});
 assert.equal(result.status,200);assert.equal((await result.json()).result.loginLocation,'remote');
 await controller.close();
 await assert.rejects(fs.stat(path.join(directory,'.local/share/tuya-debug/direct/session.json')),{code:'ENOENT'});
});

test('serial preview observes a bounded SSH write queue instead of growing memory',async t=>{
 const {controller,calls}=fixture(t);const start=controller.restore();await tick();emit(calls[0],{type:'ready',client:'/private/tuyactl.py',status:'/private/session.json'});await start;
 emit(calls[0],{type:'snapshot',authenticated:true,state:{phase:'ready',serialChannelId:'a',serialPath:'/logs/a.log',serialChannels:[]}});
 // A slow pipe without a reader fills; arbitrary previews cannot grow it forever.
 calls[0].child.stdin.pause();for(let i=0;i<1000;i++)controller.serial('x'.repeat(4096),'/logs/a.log','a');
 assert.ok(calls[0].child.stdin.writableLength<=256*1024+65536);assert.ok(controller.serialDropped>0);assert.ok(controller.broker.history.some(e=>e.source==='system'&&e.message.includes('省略')));
});

test('split UTF-8 remote frames preserve Chinese and late QR encoding cannot repopulate a cleared login',async t=>{
 const {controller,calls,frames}=fixture(t);let finish;controller.qrEncoder=()=>new Promise(resolve=>{finish=resolve;});
 const start=controller.restore();await tick();emit(calls[0],{type:'ready',client:'/private/tuyactl.py',status:'/private/session.json'});await start;
 const source=Buffer.from(JSON.stringify({type:'snapshot',state:{phase:'signedOut',message:'远端扫码',serialChannels:[]}})+'\n');const split=source.indexOf(Buffer.from('远'))+1;
 calls[0].child.stdout.write(source.subarray(0,split));calls[0].child.stdout.write(source.subarray(split));assert.equal(controller.snapshot().message,'远端扫码');
 emit(calls[0],{type:'qr',qrText:'pending',expiresAt:999});emit(calls[0],{type:'qr',qrText:'',expiresAt:0});await tick();finish('late-image');await tick();
 assert.equal(frames.filter(f=>f.type==='qr').at(-1).imageDataUrl,'');
});

test('direct runtime finds a supported VS Code server Node when noninteractive PATH lacks node', {timeout:8000}, async t=>{
 const fs=require('node:fs/promises'),os=require('node:os'),cp=require('node:child_process');
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'tuya-node-fallback-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const bin=path.join(directory,'bin');await fs.mkdir(bin);const python=cp.execFileSync('/usr/bin/which',['python3'],{encoding:'utf8'}).trim();await fs.symlink(python,path.join(bin,'python3'));
 const old=path.join(directory,'.vscode-server/cli/servers/Stable-old/server/node');await fs.mkdir(path.dirname(old),{recursive:true});await fs.writeFile(old,'#!/bin/sh\necho v16.0.0\n',{mode:0o700});
 const fallback=path.join(directory,'.vscode-server/cli/servers/Stable-current/server/node');await fs.mkdir(path.dirname(fallback),{recursive:true});await fs.symlink(process.execPath,fallback);
 const controller=new RemoteController({root:path.dirname(__dirname),host:'fixture',spawn(exe,args,options){return cp.spawn('/bin/sh',['-c',args.at(-1)],{...options,env:{...process.env,HOME:directory,PATH:bin}});}});t.after(()=>controller.close());
 await controller.restore();assert.equal(controller.snapshot().remote.running,true);await controller.close();
});

test('remote command reports a fixed clear error when no supported Node is installed',async t=>{
 const fs=require('node:fs/promises'),os=require('node:os'),cp=require('node:child_process');
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'tuya-node-missing-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const bin=path.join(directory,'bin');await fs.mkdir(bin);const python=cp.execFileSync('/usr/bin/which',['python3'],{encoding:'utf8'}).trim();await fs.symlink(python,path.join(bin,'python3'));
 const result=cp.spawnSync('/bin/sh',['-c',require('../src/remote_controller').remoteCommand()],{env:{...process.env,HOME:directory,PATH:bin},encoding:'utf8',timeout:4000});
 assert.notEqual(result.status,0);assert.match(result.stderr,/Node(?:\.js)? 18/);assert.ok(!result.stderr.includes(directory));
});

test('missing remote Node produces the clear UI prerequisite without exposing arbitrary stderr',async t=>{
 const {controller,calls}=fixture(t);const start=controller.restore();await tick();calls[0].child.stderr.write('private path and shell details\nTuya direct login requires Node.js 18 or newer on the NAS.\n');calls[0].child.emit('exit',126);
 await assert.rejects(start,/Node\.js 18/);assert.ok(!controller.snapshot().message.includes('private path'));
});

test('workspace serial seed survives empty remote snapshots and is rebound only after its catalog',async t=>{
 const {controller,calls}=fixture(t);Object.assign(controller.state,{serialChannelId:'saved',serialPath:'/logs/board.log',serialHost:'nas-dev',serialTarget:'ssh'});
 controller.setSerialChannels([{id:'saved',name:'Board',path:'/logs/board.log',host:'nas-dev',target:'ssh',connected:true}]);
 const start=controller.restore();await tick();const outgoing=[];calls[0].child.stdin.on('data',chunk=>outgoing.push(...chunk.toString().split('\n').filter(Boolean).map(line=>JSON.parse(line))));
 emit(calls[0],{type:'ready',client:'/private/tuyactl.py',status:'/private/session.json'});await start;
 emit(calls[0],{type:'snapshot',state:{phase:'signedOut',serialChannelId:'',serialPath:'',serialHost:'',serialChannels:[]}});await tick();
 assert.equal(controller.state.serialChannelId,'saved');assert.equal(controller.state.serialPath,'/logs/board.log');assert.equal(controller.state.serialHost,'nas-dev');assert.equal(controller.state.serialTarget,'ssh');
 const catalog=outgoing.findIndex(f=>f.type==='serialChannels');const binding=outgoing.findIndex(f=>f.type==='command'&&f.message.command==='bindSerial');assert.ok(catalog>=0&&binding>catalog);
 controller.serial('correlated','/logs/board.log','saved');await tick();assert.ok(outgoing.some(f=>f.type==='serial'&&f.text==='correlated'));
});

test('a late catalog can restore a validated seed but explicit unbind defeats late old acknowledgements',async t=>{
 const {controller,calls}=fixture(t);const bindings=[];controller.on('serialBinding',binding=>bindings.push(binding));
 Object.assign(controller.state,{serialChannelId:'saved',serialPath:'/logs/board.log',serialHost:'nas-dev',serialTarget:'ssh'});
 const start=controller.restore();await tick();const outgoing=[];calls[0].child.stdin.on('data',chunk=>outgoing.push(...chunk.toString().split('\n').filter(Boolean).map(line=>JSON.parse(line))));
 emit(calls[0],{type:'ready',client:'/private/tuyactl.py',status:'/private/session.json'});await start;await tick();
 assert.equal(outgoing.filter(f=>f.type==='command'&&f.message.command==='bindSerial').length,0);
 controller.setSerialChannels([{id:'saved',name:'Board',path:'/logs/board.log',host:'nas-dev',target:'ssh'}]);await tick();
 assert.ok(outgoing.some(f=>f.type==='command'&&f.message.channelId==='saved'));
 await controller.handle({command:'bindSerial',channelId:'',path:'',host:'',requestId:'explicit-unbind'});
 emit(calls[0],{type:'serialBinding',binding:{channelId:'saved',path:'/logs/board.log',host:'nas-dev',target:'ssh'}});
 emit(calls[0],{type:'snapshot',state:{phase:'signedOut',serialChannelId:'saved',serialPath:'/logs/board.log',serialHost:'nas-dev',serialTarget:'ssh',serialChannels:[]}});
 assert.equal(controller.state.serialChannelId,'');assert.equal(controller.state.serialPath,'');assert.deepEqual(bindings,[]);
});

test('a real staged NAS service resumes seeded local UART correlation and keeps an explicit unbind on reconnect', {timeout:8000}, async t=>{
 const fs=require('node:fs/promises'),os=require('node:os'),cp=require('node:child_process');
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'tuya-binding-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const controller=new RemoteController({root:path.dirname(__dirname),host:'fixture',spawn(exe,args,options){return cp.spawn('/bin/sh',['-c',args.at(-1)],{...options,env:{...process.env,HOME:directory}});}});t.after(()=>controller.close());
 Object.assign(controller.state,{serialChannelId:'board',serialPath:'/local/board.log',serialHost:'',serialTarget:'local'});
 controller.setSerialChannels([{id:'board',name:'Board',path:'/local/board.log',host:'',target:'local',connected:true}]);
 let bound=new Promise(resolve=>controller.once('serialBinding',resolve));await controller.restore();assert.equal((await bound).channelId,'board');
 const rpc=async op=>{const config=JSON.parse(await fs.readFile(controller.state.remote.status,'utf8'));const response=await fetch(config.url,{method:'POST',headers:{authorization:'Bearer '+config.token},body:JSON.stringify({op})});assert.equal(response.status,200);return (await response.json()).result;};
 const status=await rpc('status');assert.equal(status.serialChannelId,'board');assert.equal(status.serialTarget,'local');
 controller.serial('correlation resumed','/local/board.log','board');await new Promise(resolve=>setTimeout(resolve,30));assert.ok((await rpc('serial')).events.some(event=>event.message.includes('correlation resumed')));
 bound=new Promise(resolve=>controller.once('serialBinding',resolve));await controller.handle({command:'bindSerial',channelId:'',path:'',host:''});assert.equal((await bound).channelId,'');
 await controller.close();bound=new Promise(resolve=>controller.once('serialBinding',resolve));await controller.restore();assert.equal((await bound).channelId,'');assert.equal((await rpc('status')).serialChannelId,'');
});
