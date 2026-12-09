'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {RemoteService,privateStore}=require('../helpers/tuya_remote_service');
class Fake extends EventEmitter {
 constructor(){super();this.session=null;this.sent=[];}
 setSession(s){this.session=s;}getSession(){return this.session;}
 async homes(){return [{id:'home',name:'Home'}];}
 async createQr(){return {qrText:'https://fixture.invalid/qr',token:'fixture-qr-token',expiresAt:Date.now()+10000};}
 async pollQr(){return {status:'success',session:{region:'cn',cookie:'SECRET-REMOTE-COOKIE',userInfo:{nickname:'Fixture'}}};}
 close(){this.closed=true;}
}
async function harness(t){const directory=await fs.mkdtemp(path.join(os.tmpdir(),'tuya-direct-'));const frames=[],client=new Fake();const service=new RemoteService({directory,client,emit:f=>frames.push(f),cliSource:'# fixture client\n',heartbeatMs:100000});t.after(async()=>{await service.close();await fs.rm(directory,{recursive:true,force:true});});await service.start();return {service,directory,frames,client};}

test('direct service owns cloud session privately and emits only QR text and sanitized snapshots',async t=>{
 const {service,directory,frames}=await harness(t);
 await service.handle({type:'command',message:{command:'startLogin',requestId:'qr'}});
 await service.controller.qrTask;
 assert.ok(frames.some(f=>f.type==='qr'&&f.qrText==='https://fixture.invalid/qr'));
 assert.ok(frames.some(f=>f.type==='snapshot'&&f.authenticated===true&&f.state.homes.length===1));
 assert.ok(!JSON.stringify(frames).includes('SECRET-REMOTE-COOKIE'));
 const filename=path.join(directory,'account-cn.json');
 assert.equal(JSON.parse(await fs.readFile(filename,'utf8')).cookie,'SECRET-REMOTE-COOKIE');
 assert.equal((await fs.stat(filename)).mode&0o777,0o600);
 const config=JSON.parse(await fs.readFile(path.join(directory,'session.json'),'utf8'));
 assert.match(config.url,/^http:\/\/127\.0\.0\.1:\d+\/rpc$/);assert.equal(config.token.length,64);
 await service.handle({type:'command',message:{command:'logout'}});
 await assert.rejects(fs.stat(filename),{code:'ENOENT'});
});

test('direct service restoration stays on remote and disconnect removes RPC credential but preserves account',async t=>{
 const {service,directory,client}=await harness(t);await privateStore(directory,'cn').save({region:'cn',cookie:'RESTORED',userInfo:{nickname:'Fixture'}});
 await service.controller.restore();assert.equal(client.session.cookie,'RESTORED');
 await service.close();assert.equal(client.closed,true);
 await assert.rejects(fs.stat(path.join(directory,'session.json')),{code:'ENOENT'});
 assert.equal(JSON.parse(await fs.readFile(path.join(directory,'account-cn.json'),'utf8')).cookie,'RESTORED');
});

test('service rejects unknown messages, oversized commands and symlinked account storage',async t=>{
 const {service,directory}=await harness(t);
 await assert.rejects(service.handle({type:'exec',text:'anything'}),/协议/);
 await assert.rejects(service.handle({type:'command',message:{command:'eval',text:'anything'}}),/命令/);
 await assert.rejects(service.handle({type:'command',message:{command:'sendDp',value:'x'.repeat(70000)}}),/上限/);
 const target=path.join(directory,'elsewhere');await fs.writeFile(target,'{}');await fs.symlink(target,path.join(directory,'account-cn.json'));
 await assert.rejects(privateStore(directory,'cn').load(),/权限|身份/);
});

test('a dead direct-service lock is recovered and a live owner is preserved',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'tuya-lock-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 await fs.writeFile(path.join(directory,'service.lock'),JSON.stringify({pid:2147483647}),{mode:0o600});
 const service=new RemoteService({directory,client:new Fake(),heartbeatMs:100000});t.after(()=>service.close());
 await service.start();assert.ok(service.controller.broker.server);
 const other=new RemoteService({directory,client:new Fake()});t.after(()=>other.close());
 await assert.rejects(other.start(),/已有/);assert.equal((await fs.stat(path.join(directory,'service.lock'))).mode&0o777,0o600);
});

test('direct NAS tail reads only selected path, handles rotation and stops on unbind',async t=>{
 const {service,directory}=await harness(t);const filename=path.join(directory,'uart.log');await fs.writeFile(filename,'old\n');
 await service.controller.bindSerial({path:filename});await service.handle({type:'tail',path:filename});
 await fs.appendFile(filename,'new line\n');await service.pollTail();
 assert.ok(service.controller.broker.history.some(e=>e.source==='serial'&&e.message.includes('new line')));
 await fs.writeFile(filename,'rotated\n');await service.pollTail();
 assert.ok(service.controller.broker.history.some(e=>e.source==='serial'&&e.message.includes('rotated')));
 await fs.appendFile(filename,'stale after unbind\n');const pending=service.pollTail();await service.controller.bindSerial({path:''});const count=service.controller.broker.history.length;await pending;await fs.appendFile(filename,'ignore\n');await service.pollTail();assert.equal(service.controller.broker.history.length,count);
 await assert.rejects(service.handle({type:'tail',path:'/unselected/path'}),/已绑定/);
});
