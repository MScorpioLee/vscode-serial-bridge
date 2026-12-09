'use strict';
const {EventEmitter}=require('node:events');
const {randomUUID}=require('node:crypto');
const {spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path');
const quote=value=>"'"+String(value).replace(/'/g,"'\\''")+"'";
function remoteCommand(source,client,port){const code=`CLIENT_SOURCE_B64='${Buffer.from(client).toString('base64')}'\n${source}`;return ['python3','-u','-c',`import base64;exec(compile(base64.b64decode('${Buffer.from(code).toString('base64')}'),'tuya_remote','exec'))`,'--port',String(port)].map(quote).join(' ');}
const hostPattern=/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/;
class RemoteBridge extends EventEmitter {
 constructor({root,spawn:launch=spawn}={}){super();this.root=root;this.spawn=launch;this.generation=0;this.intent=0;this.state={running:false};}
 async start({host,port=19077,localPort,token}){
  if(!hostPattern.test(host||''))throw Error('SSH 主机名称无效');
  if(![port,localPort].every(n=>Number.isInteger(n)&&n>=1024&&n<=65535))throw Error('转发端口无效');
  if(!/^[0-9a-f]{64}$/.test(token))throw Error('调用凭据无效');
  const intent=++this.intent;await this.stop(true);if(intent!==this.intent)throw Error('连接已取消');const generation=++this.generation;
  const source=fs.readFileSync(path.join(this.root,'helpers/remote_bootstrap.py'),'utf8'),client=fs.readFileSync(path.join(this.root,'helpers/tuyactl.py'),'utf8');
  this.state={running:false,connecting:true,host};this.emit('state',this.state);
  return new Promise((resolve,reject)=>{
   let settled=false,buffer='',stderr='';
   const finish=(error)=>{if(settled)return;settled=true;clearTimeout(this.startTimer);if(this.cancelStart===cancel)this.cancelStart=null;if(error)reject(error);else resolve(this.state);};
   const cancel=()=>finish(Error('连接已取消'));this.cancelStart=cancel;
   const fail=message=>{if(generation!==this.generation)return;this.state={running:false,host,message};this.emit('state',this.state);finish(Error(message));void this.stop();};
   const child=this.spawn('/usr/bin/ssh',['-T','-S','none','-o','ControlMaster=no','-o','ControlPersist=no','-o','BatchMode=yes','-o','ConnectTimeout=8','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=2','-o','ExitOnForwardFailure=yes','-R',`127.0.0.1:${port}:127.0.0.1:${localPort}`,host,remoteCommand(source,client,port)],{stdio:['pipe','pipe','pipe']});this.child=child;
   this.startTimer=setTimeout(()=>fail('NAS 调用入口连接超时'),18000);this.startTimer.unref?.();
   child.on('error',()=>fail('SSH 进程启动失败'));
   child.on('exit',()=>{if(generation!==this.generation)return;fail(stderr.trim().slice(-400)||'SSH 已断开，远端调用入口已停止');});
   child.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString('utf8')).slice(-2000);});
   child.stdout.on('data',chunk=>{
    if(generation!==this.generation)return;buffer+=chunk.toString('utf8');if(buffer.length>262144){fail('远端响应超过上限');return;}
    let end;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);try{
     const value=JSON.parse(line);
     if(value.type==='ready'){
      if(this.state.running)continue;
      if(![value.client,value.status].every(v=>typeof v==='string'&&v.startsWith('/')&&v.length<4096&&!/[\0\r\n]/.test(v)))throw Error('远端入口路径无效');
      this.state={running:true,host,client:value.client,status:value.status,command:'python3 '+quote(value.client)};this.emit('state',this.state);
      this.heartbeat=setInterval(()=>this.send({type:'heartbeat'}),2000);this.heartbeat.unref?.();this.send({type:'heartbeat'});finish();
     }else if(value.type==='error')fail(String(value.message||'远端入口错误'));
     else if(['serial','serial_boundary','serial_error'].includes(value.type)&&value.bindingId===this.tailBinding)this.emit('message',value);
    }catch(error){fail('远端协议无效：'+error.message);return;}}
   });
   child.stdin.on?.('error',()=>fail('SSH 控制通道已断开'));
   child.stdin.write(JSON.stringify({type:'setup',token})+'\n');
  });
 }
 send(frame){if(!this.child)return;try{this.child.stdin.write(JSON.stringify(frame)+'\n');}catch{void this.stop();}}
 tail(path){this.tailBinding=randomUUID();this.send({type:'tail',path,bindingId:this.tailBinding});}
 async stop(preserveIntent=false){
  if(!preserveIntent)++this.intent;this.cancelStart?.();this.cancelStart=null;
  ++this.generation;clearTimeout(this.startTimer);clearInterval(this.heartbeat);this.heartbeat=null;
  const child=this.child;this.child=null;this.state={running:false};
  if(child){try{child.stdin.write(JSON.stringify({type:'stop'})+'\n');child.stdin.end();}catch{}await new Promise(resolve=>{const timer=setTimeout(()=>{try{child.kill('SIGKILL');}catch{}resolve();},900);child.once('exit',()=>{clearTimeout(timer);resolve();});try{child.kill('SIGTERM');}catch{clearTimeout(timer);resolve();}});}
  this.emit('state',this.state);
 }
}
module.exports={RemoteBridge,remoteCommand};
