'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {JLinkBridge}=require('../src/jlink');
function fake(){const c=new EventEmitter();c.stdin=new PassThrough();c.stdout=new PassThrough();c.stderr=new PassThrough();c.kill=signal=>{c.emit('exit',0,signal);c.emit('close',0,signal);};c.stdin.on('finish',()=>setImmediate(()=>{c.emit('exit',0);c.emit('close',0);}));c.send=m=>c.stdout.write(JSON.stringify(m)+'\n');return c;}
const config={kind:'jlink',probeUID:'601012352',host:'nas-test',remotePort:19020};
function fixture(extra={}){const calls=[];const b=new JLinkBridge({root:__dirname,python:'/python',probeRemoteSource:'pass',portAllocator:async()=>23456,spawn:(exe,args)=>{const child=fake();calls.push({exe,args,child});return child;},...extra});return {b,calls};}
const tick=()=>new Promise(setImmediate);
function ready(child,uid='601012352'){child.stderr.write(`Serving debug probe J-Link (${uid}) on port 23456\n`);}
function remote(child,change={}){child.send({type:'ready',uid:'601012352',port:'127.0.0.1:19020',endpoint:'remote:127.0.0.1:19020',status:'/tmp/jlink-19020.status.json',...change});}
test('J-Link RPC is loopback only, disables target power and gates SSH on exact identity',async()=>{
 const {b,calls}=fixture();const task=b.start(config);await tick();assert.equal(calls.length,1);
 assert.deepEqual(calls[0].args,['-u',require('node:path').join(__dirname,'helpers/probe_server.py'),'--uid','601012352','--driver','jlink','--port','23456']);
 assert.equal(calls[0].exe,'/python');ready(calls[0].child);assert.equal(calls.length,2);
 const ssh=calls[1];assert.equal(ssh.exe,'/usr/bin/ssh');assert.equal(ssh.args[ssh.args.indexOf('-R')+1],'127.0.0.1:19020:127.0.0.1:23456');assert.ok(ssh.args.includes('ExitOnForwardFailure=yes'));assert.ok(ssh.args.includes('ControlMaster=no'));
 remote(ssh.child);await task;assert.equal(b.phase,'connected');assert.equal(b.snapshot().remote.endpoint,'remote:127.0.0.1:19020');assert.throws(()=>b.send('reset'),/串口/);await b.stop();assert.equal(b.phase,'idle');assert.equal(b.children.length,0);
});
test('wrong J-Link serial never exposes an SSH endpoint',async()=>{const {b,calls}=fixture();const task=b.start(config);await tick();ready(calls[0].child,'9999');await assert.rejects(task,/身份|序列号/);assert.equal(calls.length,1);await b.stop();});
test('wrong remote identity is rejected and server is released before retry',async()=>{const {b,calls}=fixture();const task=b.start(config);await tick();ready(calls[0].child);remote(calls[1].child,{uid:'9999'});await assert.rejects(task,/身份|端点/);await b.stop();assert.equal(b.children.length,0);const retry=b.start(config);await tick();ready(calls[2].child);remote(calls[3].child);await retry;await b.stop();});
test('J-Link server exit after connection removes SSH channel',async()=>{const {b,calls}=fixture();const task=b.start(config);await tick();ready(calls[0].child);remote(calls[1].child);await task;calls[0].child.emit('exit',1);await tick();assert.equal(b.phase,'error');await b.closeChildren();assert.equal(b.children.length,0);await b.stop();});
test('stop during allocation prevents launching vendor process',async()=>{let release;const {b,calls}=fixture({portAllocator:()=>new Promise(r=>release=r)});const task=b.start(config);await tick();await b.stop();release(23456);await assert.rejects(task,/停止/);assert.equal(calls.length,0);});
test('invalid serial host and port reject before launch',async()=>{for(const change of [{probeUID:'000123'},{probeUID:'other'},{host:'-evil'},{remotePort:0},{remotePort:65536}]){const {b,calls}=fixture();await assert.rejects(b.start({...config,...change}));assert.equal(calls.length,0);}});
test('remote directory is shell quoted without expansion',async()=>{const {execFileSync}=require('node:child_process');const directory="~/J-Link logs/it's $(printf unsafe)";const {b,calls}=fixture({probeRemoteSource:'import json,sys; print(json.dumps(sys.argv[1:]))'});const task=b.start({...config,remoteDirectory:directory});await tick();ready(calls[0].child);const args=JSON.parse(execFileSync('/bin/sh',['-c',calls[1].args.at(-1)],{encoding:'utf8'}));assert.equal(args[args.indexOf('--directory')+1],directory);remote(calls[1].child);await task;await b.stop();});
