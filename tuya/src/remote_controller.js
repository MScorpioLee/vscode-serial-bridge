'use strict';
const {EventEmitter}=require('node:events');
const {spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {StringDecoder}=require('node:string_decoder');
const HOST=/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/;
const COMMANDS=new Set(['ready','startLogin','cancelLogin','logout','refresh','selectHome','selectDevice','sendDp','bindSerial']);
const MAX_FRAME=1024*1024;
function bindingValue(value={}){
 const channelId=value.channelId??'',logPath=value.path??'',target=value.target??'ssh',host=target==='local'?'':value.host??'';
 if(typeof channelId!=='string'||channelId.length>256||/[\x00-\x1f\x7f]/.test(channelId)||typeof logPath!=='string'||logPath.length>4096||logPath&&(!path.isAbsolute(logPath)||/[\0\r\n]/.test(logPath))||!['local','ssh'].includes(target)||typeof host!=='string'||host&&!HOST.test(host))throw Error('串口日志绑定无效');
 return {channelId,path:logPath,host,target};
}
function bindingState(binding){return {serialChannelId:binding.channelId,serialPath:binding.path,serialHost:binding.host,serialTarget:binding.target};}
const quote=value=>"'"+String(value).replace(/'/g,"'\\''")+"'";
const BOOTSTRAP=String.raw`
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
let input='';process.stdin.setEncoding('utf8');function setup(chunk){input+=chunk;if(Buffer.byteLength(input)>350000)throw Error('Setup too large');const end=input.indexOf('\n');if(end<0)return;process.stdin.pause();process.stdin.removeListener('data',setup);const value=JSON.parse(input.slice(0,end));if(value.type!=='setup'||!['cn','us','eu','in'].includes(value.region))throw Error('Invalid setup');const names=['src/controller.js','src/tuya_client.js','src/broker.js','helpers/tuya_remote_service.js','helpers/tuyactl.py'];if(!value.files||names.some(n=>typeof value.files[n]!=='string'))throw Error('Missing runtime');const base=path.join(os.homedir(),'.local/share/tuya-debug/direct');fs.mkdirSync(base,{recursive:true,mode:0o700});const info=fs.lstatSync(base);if(!info.isDirectory()||info.uid!==process.getuid())throw Error('Invalid runtime owner');fs.chmodSync(base,0o700);const root=path.join(base,'runtime-'+crypto.randomUUID());fs.mkdirSync(root,{mode:0o700});for(const name of names){const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,value.files[name],{mode:0o600,flag:'wx'});}const cleanup=()=>{try{fs.rmSync(root,{recursive:true,force:true});}catch{}};process.on('exit',cleanup);require(path.join(root,'helpers/tuya_remote_service.js')).run({setup:value,directory:base}).catch(()=>{process.stderr.write('Tuya direct runtime failed\n');process.exitCode=1;});}process.stdin.on('data',setup);process.stdin.resume();
`;
function remoteCommand(){
 const payload="eval(Buffer.from('"+Buffer.from(BOOTSTRAP).toString('base64')+"','base64').toString('utf8'))";
 // SSH does not source shell profiles. Select a known executable without shell expansion.
 const selector=`import glob,os,re,shutil,subprocess,sys\n`+
 `candidates=[]\nprimary=shutil.which('node')\nif primary:candidates.append(primary)\n`+
 `home=os.path.expanduser('~')\n`+
 `for pattern in ['.vscode-server/cli/servers/*/server/node','.vscode-server/bin/*/node','.nvm/versions/node/*/bin/node']:\n candidates.extend(sorted(glob.glob(os.path.join(home,pattern)),reverse=True))\n`+
 `for candidate in dict.fromkeys(candidates):\n`+
 ` if not os.path.isfile(candidate) or not os.access(candidate,os.X_OK):continue\n`+
 ` try:\n  result=subprocess.run([candidate,'--version'],stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,timeout=2,check=False)\n  version=re.fullmatch(r'v(\\d+)\\.\\d+\\.\\d+\\s*',result.stdout[:128])\n  if result.returncode or not version or int(version.group(1))<18:continue\n  os.execv(candidate,[candidate,'-e',${JSON.stringify(payload)}])\n except (OSError,subprocess.SubprocessError,UnicodeError):continue\n`+
 `sys.stderr.write('Tuya direct login requires Node.js 18 or newer on the NAS. Install Node or connect VS Code Remote SSH once.\\n')\nsys.exit(126)\n`;
 return 'python3 -u -c '+quote(selector);
}
class RemoteController extends EventEmitter {
 constructor({root,host='nas-dev',region='cn',spawn:launch=spawn,qrEncoder=async text=>text}={}){
  super();if(!HOST.test(host))throw Error('SSH 主机名称无效');if(!['cn','us','eu','in'].includes(region))throw Error('登录区域无效');
  this.root=root;this.host=host;this.region=region;this.spawn=launch;this.qrEncoder=qrEncoder;this.generation=0;this.revision=0;this.closed=false;this.instanceId=randomUUID();
  this.state={phase:'signedOut',busy:false,message:'点击生成二维码，在远端登录智能生活',accountLabel:'',homes:[],homeId:'',devices:[],deviceId:'',schema:[],dps:{},serialPath:'',serialChannelId:'',serialHost:'',serialChannels:[],mqtt:{enabled:false,phase:'idle'},loginLocation:'remote',transport:'cloud_snapshot',remote:{running:false,host,directLogin:true}};
  this.authenticated=false;this.client={getSession:()=>this.authenticated?{remote:true}:null};this.broker={history:[],revoke:()=>{},events:()=>({events:this.broker.history})};
 }
 snapshot(){return structuredClone({...this.state,revision:this.revision});}
 publish(requestId){if(this.closed)return;this.emit('message',{type:'snapshot',state:this.snapshot(),...(requestId?{requestId}:{})});}
 loggedIn(){if(!this.authenticated)throw Error('请先在远端扫码登录');}
 fail(error,requestId){if(this.closed)return;const message=String(error?.message||'远端操作失败').slice(0,1000);this.state.busy=false;this.state.message=message;this.publish(requestId);this.emit('message',{type:'error',message,...(requestId?{requestId}:{})});}
 captureBinding(){
  if(this.bindingIntent===undefined&&(this.state.serialChannelId||this.state.serialPath)){
   try{this.bindingIntent=bindingValue({channelId:this.state.serialChannelId,path:this.state.serialPath,host:this.state.serialHost,target:this.state.serialTarget});this.bindingVersion=0;}catch{/* Invalid saved state must not become an executable NAS binding. */}
  }
  if(!this.serialCatalog)this.serialCatalog=structuredClone(this.state.serialChannels||[]);
 }
 resolvedBinding(){
  if(this.bindingIntent===undefined)return undefined;
  const desired=this.bindingIntent;
  if(!desired.channelId)return desired;
  const channel=(this.serialCatalog||[]).find(item=>item.id===desired.channelId);if(!channel)return undefined;
  return bindingValue({channelId:desired.channelId,path:channel.path||desired.path,host:channel.host||'',target:channel.target||'ssh'});
 }
 syncSerialBinding(){
  if(!this.child||!this.state.remote.running)return;
  const binding=this.resolvedBinding();
  const catalog=(this.serialCatalog||[]).map(channel=>binding?.channelId===channel.id?{...channel,path:channel.path||binding.path}:channel);
  this.send({type:'serialChannels',channels:catalog});
  if(binding){
   const identity=this.generation+':'+(this.bindingVersion||0)+':'+JSON.stringify(binding);
   if(this.bindingSent!==identity){this.send({type:'command',message:{command:'bindSerial',...binding,...(this.bindingRequestId?{requestId:this.bindingRequestId}:{})}});this.bindingSent=identity;}
  }
 }
 serialOverlay(){
  const binding=this.resolvedBinding()||this.bindingIntent;
  return {...(binding?bindingState(binding):{}),...(this.serialCatalog?{serialChannels:structuredClone(this.serialCatalog)}:{})};
 }
 setup(){const names=['src/controller.js','src/tuya_client.js','src/broker.js','helpers/tuya_remote_service.js','helpers/tuyactl.py'];return {type:'setup',region:this.region,instanceId:this.instanceId,files:Object.fromEntries(names.map(name=>[name,fs.readFileSync(path.join(this.root,name),'utf8')]))};}
 async restore(){
  if(this.connecting)return this.connecting;if(this.child&&this.state.remote.running)return;
  this.captureBinding();this.closed=false;const generation=++this.generation;this.state.remote={running:false,connecting:true,host:this.host,directLogin:true};this.publish();
  let finish;
  const pending=new Promise((resolve,reject)=>{let settled=false;finish=error=>{if(settled)return;settled=true;clearTimeout(this.startTimer);this.cancelStart=null;if(error)reject(error);else resolve();};});
  this.connecting=pending;this.cancelStart=()=>finish(Error('远端连接已取消'));
  try{
   const payload=this.setup();
   const child=this.spawn('/usr/bin/ssh',['-T','-S','none','-o','ControlMaster=no','-o','ControlPersist=no','-o','BatchMode=yes','-o','ConnectTimeout=8','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=2',this.host,remoteCommand()],{stdio:['pipe','pipe','pipe']});this.child=child;
   let buffer='',diagnostic='';const decoder=new StringDecoder('utf8');const failed=message=>{if(generation!==this.generation||this.closed)return;finish(Error(message));this.fail(Error(message));void this.stopTransport();};
   this.startTimer=setTimeout(()=>failed('远端涂鸦登录服务启动超时'),20000);this.startTimer.unref?.();
   child.on('error',()=>failed('SSH 进程启动失败'));child.on('exit',()=>failed(diagnostic.includes('Tuya direct login requires Node.js 18')?'远端需要 Node.js 18 或更新版本；可先连接一次 VS Code Remote SSH 后重试':'SSH 已断开，远端调试接口已停止'));
   child.stdin.on?.('error',()=>failed('远端控制连接已断开'));child.stderr.on('data',chunk=>{diagnostic=(diagnostic+chunk.toString('utf8')).slice(-1000);});
   child.stdout.on('data',chunk=>{
    if(generation!==this.generation||this.closed)return;buffer+=decoder.write(chunk);if(Buffer.byteLength(buffer)>MAX_FRAME){failed('远端响应超过上限');return;}
    let end;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);let frame;try{frame=JSON.parse(line);}catch{failed('远端协议无效');return;}
     if(!frame||typeof frame!=='object'||Array.isArray(frame)){failed('远端协议无效');return;}
     if(frame.type==='ready'){
      if(![frame.client,frame.status].every(value=>typeof value==='string'&&value.startsWith('/')&&value.length<4096&&!/[\0\r\n]/.test(value))){failed('远端入口路径无效');return;}
      this.state.remote={running:true,host:this.host,directLogin:true,client:frame.client,status:frame.status,command:'python3 '+quote(frame.client)};this.publish();
      this.heartbeat=setInterval(()=>this.send({type:'heartbeat'}),2000);this.heartbeat.unref?.();this.send({type:'heartbeat'});this.syncSerialBinding();finish();
     }else if(frame.type==='snapshot'&&frame.state&&typeof frame.state==='object'){
      this.authenticated=frame.authenticated===true;const remote=this.state.remote;this.state={...frame.state,...this.serialOverlay(),remote,loginLocation:'remote',mqtt:{enabled:false,phase:'idle'}};this.revision++;this.emit('message',{type:'snapshot',state:this.snapshot(),...(frame.requestId?{requestId:frame.requestId}:{})});
     }else if(frame.type==='qr'&&typeof frame.qrText==='string'&&frame.qrText.length<8192){
      const qrEpoch=this.qrEpoch=(this.qrEpoch||0)+1;
      void Promise.resolve(frame.qrText?this.qrEncoder(frame.qrText):'').then(imageDataUrl=>{if(generation!==this.generation||qrEpoch!==this.qrEpoch||this.closed)return;this.qrImage={type:'qr',imageDataUrl,expiresAt:frame.expiresAt};this.emit('message',this.qrImage);}).catch(error=>this.fail(error));
     }else if(frame.type==='events'&&Array.isArray(frame.events)){
      this.broker.history.push(...frame.events);if(this.broker.history.length>2000)this.broker.history.splice(0,this.broker.history.length-2000);this.emit('message',frame);
     }else if(frame.type==='serialBinding'&&frame.binding){
      let binding;try{binding=bindingValue(frame.binding);}catch{failed('远端串口绑定协议无效');return;}
      const expected=this.resolvedBinding()||this.bindingIntent;
      if(!expected||JSON.stringify(binding)===JSON.stringify(expected)){Object.assign(this.state,bindingState(binding));this.emit('serialBinding',binding);}
     }
     else if(frame.type==='logout'){this.authenticated=false;this.broker.history=[];this.emit('logout');}
     else if(frame.type==='error')this.fail(Error(String(frame.message||'远端调试错误').slice(0,1000)),frame.requestId);
     else{failed('远端协议无效');return;}
    }
   });
   child.stdin.write(JSON.stringify(payload)+'\n');await pending;
  }catch(error){finish(error);throw error;}finally{if(this.connecting===pending)this.connecting=null;}
 }
 send(frame){
  if(!this.child||this.closed)return false;const source=JSON.stringify(frame);if(Buffer.byteLength(source)>65536)throw Error('远端控制帧超过上限');
  if(frame.type==='serial'&&this.child.stdin.writableLength>256*1024){
   this.serialDropped=(this.serialDropped||0)+Buffer.byteLength(frame.text||'');
   if(!this.lastDropNotice||Date.now()-this.lastDropNotice>=1000){
    this.lastDropNotice=Date.now();const event={seq:0,time:Date.now(),source:'system',message:'远端串口预览繁忙，已省略 '+this.serialDropped+' 字节；完整日志请查看串口原始文件'};
    this.broker.history.push(event);if(this.broker.history.length>2000)this.broker.history.shift();this.emit('message',{type:'events',events:[event]});
   }
   return false;
  }
  if(this.child.stdin.writableLength>1024*1024)throw Error('远端连接繁忙，请等待后重试；指令未重发');
  try{this.child.stdin.write(source+'\n');return true;}catch{return false;}
 }
 async handle(message){
  if(!message||!COMMANDS.has(message.command))throw Error('远端调试命令无效');
  if(message.command==='bindSerial'){
   this.captureBinding();const candidate=bindingValue(message);if(candidate.channelId&&!(this.serialCatalog||[]).some(channel=>channel.id===candidate.channelId))throw Error('串口通道已不存在');
   this.bindingIntent=candidate;this.bindingVersion=(this.bindingVersion||0)+1;this.bindingRequestId=message.requestId;Object.assign(this.state,bindingState(this.resolvedBinding()||candidate));
  }
  if(!this.child||!this.state.remote.running)await this.restore();
  if(message.command==='bindSerial'){this.syncSerialBinding();this.publish();}else this.send({type:'command',message});
 }
 setSerialChannels(channels){this.captureBinding();this.serialCatalog=structuredClone(channels.slice(0,8));this.state.serialChannels=structuredClone(this.serialCatalog);Object.assign(this.state,this.serialOverlay());this.syncSerialBinding();this.publish();}
 serial(text,logPath,channelId=''){
  if(channelId?channelId!==this.state.serialChannelId:!logPath||logPath!==this.state.serialPath)return;
  const value=String(text);for(let i=0;i<value.length;i+=4096)this.send({type:'serial',text:value.slice(i,i+4096),path:logPath||'',channelId});
 }
 event(source,message){if(source==='system'&&this.child)this.send({type:'event',source,message:String(message).slice(0,1000)});}
 tail(logPath){if(this.child)this.send({type:'tail',path:logPath});}
 async stopTransport(){
  ++this.generation;this.cancelStart?.();this.cancelStart=null;clearTimeout(this.startTimer);clearInterval(this.heartbeat);this.heartbeat=null;
  const child=this.child;this.child=null;this.state.remote={running:false,host:this.host,directLogin:true};
  if(child){try{child.stdin.write(JSON.stringify({type:'stop'})+'\n');child.stdin.end();}catch{}await new Promise(resolve=>{const timer=setTimeout(()=>{try{child.kill('SIGKILL');}catch{}resolve();},900);child.once('exit',()=>{clearTimeout(timer);resolve();});});}
  this.publish();
 }
 async close(){if(this.closeTask)return this.closeTask;this.closed=true;this.qrImage=null;this.closeTask=this.stopTransport().finally(()=>{this.closeTask=null;});return this.closeTask;}
}
module.exports={RemoteController,remoteCommand};
