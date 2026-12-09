'use strict';
const fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {Bridge,validateProbeRouting}=require('./bridge');
const quote=s=>"'"+String(s).replace(/'/g,"'\\''")+"'";
function validateFlash(c){
 if(!c||c.kind!=='flash')throw Error('本机烧录与调试通道类型无效');
 const probeDriver=c.probeDriver??'cmsisdap';
 if(!['cmsisdap','jlink'].includes(probeDriver))throw Error('烧录探针驱动无效');
 const pattern=probeDriver==='jlink'?/^[1-9][0-9]{0,19}$/:/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/;
 if(typeof c.probeUID!=='string'||!pattern.test(c.probeUID))throw Error('烧录探针身份无效');
 return {...c,probeDriver,...validateProbeRouting(c,5566)};
}
function command(source,client,c){
 const combined=`CLIENT_SOURCE_B64='${Buffer.from(client).toString('base64')}'\n${source}`;
 const code=`import base64;exec(compile(base64.b64decode('${Buffer.from(combined).toString('base64')}'),'local_flash_remote.py','exec'))`;
 return ['python3','-u','-c',code,'--directory',c.remoteDirectory,'--port',String(c.remotePort),'--uid',c.probeUID,'--driver',c.probeDriver].map(quote).join(' ');
}
const safePath=value=>typeof value==='string'&&value.startsWith('/')&&value.length<=4096&&!/[\r\n\0]/.test(value);
class LocalFlashBridge extends Bridge{
 constructor({flashRemoteSource,flashClientSource,...options}={}){super(options);this.flashRemoteSource=flashRemoteSource;this.flashClientSource=flashClientSource;}
 async start(input){
  if(['starting','connected'].includes(this.phase))throw Error('本机烧录与调试通道已启动');
  const config=validateFlash(input),request=++this.request;
  this.phase='starting';this.message='正在启动本机烧录与调试服务…';this.update();
  await this.closeChildren();if(request!==this.request)throw Error('映射已停止');
  this.config=config;this.local=undefined;this.remote=undefined;this.rxBytes=0;this.txBytes=0;const gen=++this.generation;
  this.localSession=config.target==='local'?randomUUID():undefined;
  const localArgs=this.localSession?['--local-status-dir',path.join(this.localRoot,'local-flash'),'--local-session',this.localSession]:[];
  return new Promise((resolve,reject)=>{
   this.resolveStart=resolve;this.rejectStart=reject;
   this.startTimer=setTimeout(()=>this.fail(config.target==='local'?'本机烧录与调试服务启动超时，请检查 Python 环境':'本机烧录与调试服务连接超时，请检查 SSH 和 Python 环境',gen),20000);this.startTimer.unref?.();
   try{
    this.localChild=this.launch(this.python,['-u',path.join(this.root,'helpers/local_flash_server.py'),'--uid',config.probeUID,'--driver',config.probeDriver,...localArgs],'本机烧录与调试服务',msg=>this.onFlashLocal(msg,gen),gen);
    this.localWriter=this.localChild.writer;
   }catch(error){this.fail(error.message,gen);}
  });
 }
 onFlashLocal(msg,gen){
  if(msg.type==='error'){this.fail(msg.message||'本机烧录与调试服务失败',gen);return;}
  if(msg.type==='job'&&this.phase==='connected'){
   if(typeof msg.message==='string'){this.message=msg.message.slice(0,1000);this.update();}return;
  }
  if(msg.type!=='ready'||this.phase!=='starting'||this.remoteChild)return;
  if(msg.uid!==this.config.probeUID||msg.driver!==this.config.probeDriver)throw Error('本机烧录与调试服务身份不符');
  if(!Number.isInteger(msg.port)||msg.port<1024||msg.port>65535)throw Error('本机烧录与调试服务端口无效');
  if(this.config.target==='local'){
   if(msg.session!==this.localSession)throw Error('本机烧录与调试服务会话不符');
   const status=path.join(this.localRoot,'local-flash',`local-flash-${this.localSession}.status.json`);
   if(msg.status!==status||!safePath(msg.status))throw Error('本机烧录与调试状态路径无效');
   const port=`127.0.0.1:${msg.port}`;
   this.local={port,endpoint:`flash:${port}`,status,client:path.join(this.root,'helpers','flash_client.py'),python:this.python};
   this.flashReady('本机烧录与调试服务已就绪，等待本机提交任务',gen);return;
  }
  if(typeof msg.token!=='string'||!/^[0-9a-f]{64}$/.test(msg.token))throw Error('本机烧录与调试服务认证无效');
  const source=this.flashRemoteSource??fs.readFileSync(path.join(this.root,'helpers/local_flash_remote.py'),'utf8');
  const client=this.flashClientSource??fs.readFileSync(path.join(this.root,'helpers/flash_client.py'),'utf8');
  this.message='正在建立 NAS 本机烧录与调试调用入口…';this.update();
  this.remoteChild=this.launch('/usr/bin/ssh',['-T','-S','none','-o','ControlMaster=no','-o','ControlPersist=no','-o','BatchMode=yes','-o','ConnectTimeout=8','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=2','-o','ExitOnForwardFailure=yes','-R',`127.0.0.1:${this.config.remotePort}:127.0.0.1:${msg.port}`,this.config.host,command(source,client,this.config)],'远端烧录入口',m=>this.onFlashRemote(m,gen),gen);
  this.remoteWriter=this.remoteChild.writer;
  // Send the per-channel capability only over authenticated SSH stdin.
  this.remoteWriter.send({type:'setup',token:msg.token});
 }
 onFlashRemote(msg,gen){
  if(msg.type==='error'){this.fail(msg.message||'远端烧录入口失败',gen);return;}
  if(msg.type!=='ready'||this.phase!=='starting')return;
  const port=`127.0.0.1:${this.config.remotePort}`;
  if(msg.uid!==this.config.probeUID||msg.driver!==this.config.probeDriver||msg.port!==port||msg.endpoint!==`flash:${port}`)throw Error('远端烧录身份或端点无效');
  if(![msg.status,msg.client,msg.log].every(safePath))throw Error('远端烧录路径无效');
  this.remote={port,endpoint:msg.endpoint,status:msg.status,client:msg.client,log:msg.log};
  this.flashReady('本机烧录与调试服务已就绪，等待 NAS 提交任务',gen);
 }
 flashReady(message,gen){
  this.phase='connected';this.message=message;clearTimeout(this.startTimer);
  this.heartbeats=new Map();this.heartbeatSeq=0;this.sendHeartbeat();
  this.heartbeatTimer=setInterval(()=>{try{this.sendHeartbeat();}catch(error){this.fail(error.message,gen);}},1000);this.heartbeatTimer.unref?.();
  this.finishStart();
 }
 sendHeartbeat(){
  if(this.config.target==='ssh')super.sendHeartbeat();
  else this.heartbeatSeq+=1;
  if(this.phase==='connected')this.localWriter.send({type:'heartbeat',id:`${this.generation}-${this.heartbeatSeq}`});
 }
 send(){throw Error('本机烧录与调试通道不支持串口发送');}
}
module.exports={LocalFlashBridge};
