'use strict';
// Direct NAS-owned Tuya login. Only presentation/state frames cross SSH.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {constants}=require('node:fs');
const {Controller}=require('../src/controller');
const {TuyaClient}=require('../src/tuya_client');
const REGIONS=new Set(['cn','us','eu','in']);
const COMMANDS=new Set(['ready','startLogin','cancelLogin','logout','refresh','selectHome','selectDevice','sendDp','bindSerial']);
const MAX_FRAME=65536;
async function checkedFile(filename){
 try{const info=await fs.lstat(filename);if(!info.isFile()||info.uid!==process.getuid?.()||info.mode&0o077)throw Error('远端运行文件权限或身份无效');return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}
}
async function atomic(filename,value){
 await checkedFile(filename);const temporary=filename+'.'+randomUUID()+'.tmp';
 try{await fs.writeFile(temporary,value,{mode:0o600,flag:'wx'});await fs.rename(temporary,filename);}finally{await fs.unlink(temporary).catch(()=>{});}
}
function privateStore(directory,region){
 if(!REGIONS.has(region))throw Error('登录区域无效');const filename=path.join(directory,'account-'+region+'.json');
 return {async load(){if(!await checkedFile(filename))return null;const source=await fs.readFile(filename,'utf8');if(source.length>32768)throw Error('远端登录文件超过上限');return JSON.parse(source);},save:session=>atomic(filename,JSON.stringify(session)),async clear(){if(await checkedFile(filename))await fs.unlink(filename);}};
}
class RemoteService {
 constructor({directory=path.join(os.homedir(),'.local/share/tuya-debug/direct'),region='cn',client,emit=()=>{},cliSource='',heartbeatMs=2000,instanceId=randomUUID()}={}){
  if(!REGIONS.has(region))throw Error('登录区域无效');
  this.directory=directory;this.region=region;this.emit=emit;this.cliSource=cliSource;this.heartbeatMs=heartbeatMs;this.closed=false;this.configTask=Promise.resolve();
  this.controller=new Controller({client:client||new TuyaClient({region}),store:privateStore(directory,region),instanceId,qrEncoder:async text=>text});
  this.controller.state.loginLocation='remote';this.controller.state.mqtt={enabled:false,phase:'idle'};
  this.controller.on('message',message=>{
   if(this.closed)return;
   if(message.type==='qr')this.emit({type:'qr',qrText:message.imageDataUrl||'',expiresAt:message.expiresAt});
   else if(message.type==='snapshot')this.emit({...message,authenticated:!!this.controller.client.getSession(),state:{...message.state,loginLocation:'remote',remote:this.remoteState()}});
   else this.emit(message);
  });
  this.controller.on('serialBinding',binding=>this.emit({type:'serialBinding',binding}));
  this.controller.on('logout',()=>this.emit({type:'logout'}));
 }
 remoteState(){return {running:!this.closed&&!!this.controller.broker.server,directLogin:true,client:path.join(this.directory,'tuyactl.py'),status:path.join(this.directory,'session.json'),command:'python3 '+quote(path.join(this.directory,'tuyactl.py'))};}
 async start(){
  await fs.mkdir(this.directory,{recursive:true,mode:0o700});const info=await fs.lstat(this.directory);
  if(!info.isDirectory()||info.uid!==process.getuid?.())throw Error('远端运行目录身份无效');await fs.chmod(this.directory,0o700);
  this.lockPath=path.join(this.directory,'service.lock');
  if(await checkedFile(this.lockPath)){
   let owner;try{owner=JSON.parse(await fs.readFile(this.lockPath,'utf8'));}catch{throw Error('此 NAS 已有直接登录会话，请先关闭原连接');}
   if(!Number.isSafeInteger(owner.pid)||owner.pid<1)throw Error('远端会话锁身份无效');
   let alive=true;try{process.kill(owner.pid,0);}catch(error){if(error.code==='ESRCH')alive=false;}
   if(alive)throw Error('此 NAS 已有直接登录会话，请先关闭原连接');
   await fs.unlink(this.lockPath);
  }
  try{this.lock=await fs.open(this.lockPath,'wx',0o600);await this.lock.writeFile(JSON.stringify({pid:process.pid}));}catch(error){if(error.code==='EEXIST')throw Error('此 NAS 已有直接登录会话，请先关闭原连接');throw error;}
  try{
   await atomic(path.join(this.directory,'tuyactl.py'),this.cliSource);
   await this.controller.broker.start();await this.touchConfig();
   this.emit({type:'ready',client:path.join(this.directory,'tuyactl.py'),status:path.join(this.directory,'session.json')});
   this.heartbeat=setInterval(()=>{void this.touchConfig().then(()=>this.pollTail()).catch(()=>this.close());},this.heartbeatMs);this.heartbeat.unref?.();
   await this.controller.restore();
  }catch(error){await this.close();throw error;}
 }
 touchConfig(){
  this.configTask=this.configTask.catch(()=>{}).then(async()=>{if(this.closed||!this.controller.broker.server)return;await atomic(path.join(this.directory,'session.json'),JSON.stringify({url:this.controller.broker.url,token:this.controller.broker.token}));});return this.configTask;
 }
 async pollTail(){
  if(this.tailReading||this.closed||!this.tailPath||this.tailPath!==this.controller.state.serialPath)return;
  this.tailReading=true;let file;const selectedPath=this.tailPath,selectedChannel=this.controller.state.serialChannelId||'';
  try{
   file=await fs.open(selectedPath,constants.O_RDONLY|(constants.O_NOFOLLOW||0));const info=await file.stat();if(!info.isFile())throw Error('请选择普通日志文件');
   const identity=info.dev+':'+info.ino;
   if(identity!==this.tailIdentity||info.size<this.tailOffset){this.tailIdentity=identity;this.tailOffset=Math.max(0,info.size-16384);this.tailDecoder=new TextDecoder('utf8');}
   const buffer=Buffer.alloc(16384);const {bytesRead}=await file.read(buffer,0,buffer.length,this.tailOffset);this.tailOffset+=bytesRead;
   if(bytesRead&&this.tailPath===selectedPath&&this.controller.state.serialPath===selectedPath&&(this.controller.state.serialChannelId||'')===selectedChannel){const text=this.tailDecoder.decode(buffer.subarray(0,bytesRead),{stream:true});if(text)this.controller.serial(text,selectedPath,selectedChannel);}
   this.tailError='';
  }catch(error){const message=error.code||error.message;if(this.tailError!==message){this.tailError=message;this.controller.event('system','远端串口日志暂不可读：'+String(message).slice(0,100));}}
  finally{await file?.close().catch(()=>{});this.tailReading=false;}
 }
 async handle(frame){
  if(this.closed)throw Error('远端服务已关闭');
  if(!frame||typeof frame!=='object'||Array.isArray(frame)||Buffer.byteLength(JSON.stringify(frame))>MAX_FRAME)throw Error('远端控制帧超过上限');
  if(frame.type==='heartbeat')return;
  if(frame.type==='stop'){await this.close();return;}
  if(frame.type==='command'){
   if(!frame.message||!COMMANDS.has(frame.message.command))throw Error('远端调试命令无效');
   await this.controller.handle(frame.message);await this.touchConfig();return;
  }
  if(frame.type==='serialChannels'){
   if(!Array.isArray(frame.channels)||frame.channels.length>8)throw Error('串口通道列表无效');
   this.controller.setSerialChannels(frame.channels);return;
  }
  if(frame.type==='tail'){
   if(typeof frame.path!=='string'||frame.path.length>4096||/[\0\r\n]/.test(frame.path)||frame.path&&(frame.path!==this.controller.state.serialPath||!path.isAbsolute(frame.path)))throw Error('只能读取已绑定的远端串口日志');
   if(this.tailPath!==frame.path){this.tailPath=frame.path;this.tailIdentity='';this.tailOffset=0;this.tailError='';}await this.pollTail();return;
  }
  if(frame.type==='serial'){
   if(typeof frame.text!=='string'||frame.text.length>16384||typeof frame.path!=='string'||typeof frame.channelId!=='string')throw Error('串口预览无效');
   this.controller.serial(frame.text,frame.path,frame.channelId);return;
  }
  if(frame.type==='event'){
   if(frame.source!=='system'||typeof frame.message!=='string'||frame.message.length>1000)throw Error('状态事件无效');this.controller.event('system',frame.message);return;
  }
  throw Error('远端协议无效');
 }
 async close(){
  if(this.closeTask)return this.closeTask;this.closed=true;clearInterval(this.heartbeat);
  this.closeTask=(async()=>{await this.controller.close();await this.configTask.catch(()=>{});if(this.lock){await fs.unlink(path.join(this.directory,'session.json')).catch(()=>{});await this.lock.close();this.lock=null;await fs.unlink(this.lockPath).catch(()=>{});}})();
  return this.closeTask;
 }
}
const quote=value=>"'"+String(value).replace(/'/g,"'\\''")+"'";
async function run({setup,directory}={}){
 const emit=frame=>{if(frame.type==='events'&&process.stdout.writableLength>256*1024)return;const source=JSON.stringify(frame);if(Buffer.byteLength(source)<=1024*1024)process.stdout.write(source+'\n');};
 const service=new RemoteService({directory,region:setup.region,instanceId:setup.instanceId,cliSource:setup.files['helpers/tuyactl.py'],emit});
 let buffer='',lastBeat=Date.now(),queue=Promise.resolve(),stopping=false,pending=0,dropped=0;
 const stop=async()=>{if(stopping)return;stopping=true;clearInterval(watchdog);process.stdin.pause();await service.close();process.exitCode=0;};
 const watchdog=setInterval(()=>{if(Date.now()-lastBeat>10000)void stop();},1000);watchdog.unref?.();
 const fail=()=>{emit({type:'error',message:'远端控制协议已中止'});void stop();};
 process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>{
  buffer+=chunk;if(Buffer.byteLength(buffer)>2*MAX_FRAME){fail();return;}
  let end;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);let frame;try{frame=JSON.parse(line);}catch{fail();return;}
   if(Buffer.byteLength(line)>MAX_FRAME){fail();return;}
   if(frame.type==='heartbeat')lastBeat=Date.now();
   if(frame.type==='serial'&&pending>=32){dropped++;continue;}
   if(pending>=64){fail();return;}
   pending++;
   queue=queue.then(async()=>{if(dropped){service.controller.event('system','远端串口预览省略 '+dropped+' 帧，请查看原始日志');dropped=0;}await service.handle(frame);}).then(()=>{if(frame.type==='stop')return stop();}).catch(fail).finally(()=>{pending--;});
  }
  if(Buffer.byteLength(buffer)>MAX_FRAME)fail();
 });
 process.stdin.on('end',()=>{void stop();});process.stdin.on('error',()=>{void stop();});
 for(const signal of ['SIGTERM','SIGINT','SIGHUP'])process.on(signal,()=>{void stop();});
 await service.start();process.stdin.resume();
}
module.exports={RemoteService,privateStore,run};
