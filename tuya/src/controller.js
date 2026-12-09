'use strict';
const {EventEmitter}=require('node:events');
const {randomUUID}=require('node:crypto');
const {Broker}=require('./broker');
const EMPTY={phase:'signedOut',busy:false,message:'请用智能生活 App 扫码授权',accountLabel:'',homes:[],homeId:'',devices:[],deviceId:'',schema:[],dps:{},serialPath:'',serialChannelId:'',serialHost:'',serialChannels:[],remote:{running:false},transport:'cloud_snapshot'};
class Controller extends EventEmitter {
 constructor({client,store,qrEncoder,pollMs=3000,instanceId=randomUUID()}={}){
  super();this.client=client;this.store=store;this.qrEncoder=qrEncoder;this.pollMs=pollMs;this.instanceId=instanceId;this.state=structuredClone(EMPTY);this.revision=0;this.epoch=0;this.closed=false;this.qrTask=null;this.deviceTask=null;this.storageTask=Promise.resolve();
  this.broker=new Broker((op,args,signal)=>this.dispatch(op,args,signal));
  client.on('sessionExpired',()=>{void this.handle({command:'logout',expired:true});});
 }
 snapshot(){return structuredClone({...this.state,revision:this.revision});}
 publish(requestId){if(this.closed)return;this.revision++;this.emit('message',{type:'snapshot',state:this.snapshot(),...(requestId?{requestId}:{})});}
 event(source,message,extra={}){const event=this.broker.append({source,message,...extra});this.emit('message',{type:'events',events:[event]});}
 fail(error,requestId){const message=String(error?.message||'操作失败').slice(0,1000);this.state.busy=false;this.state.phase=this.client.getSession()?'ready':'error';this.state.message=message;this.publish(requestId);this.emit('message',{type:'error',message,...(requestId?{requestId}:{})});}
 loggedIn(){if(!this.client.getSession())throw Error('请先扫码登录');}
 target(deviceId){this.loggedIn();if(!this.state.deviceId||deviceId&&deviceId!==this.state.deviceId||!this.state.schema.length)throw Error('请先在界面选择当前设备并读取 DP 定义');return this.state.deviceId;}
 active(epoch){return !this.closed && epoch===this.epoch;}
 persist(action){
  const task=this.storageTask.then(action);
  this.storageTask=task.catch(()=>{});
  return task;
 }
 async restore(){
  const epoch=this.epoch;
  try{
   const value=await this.store.load();
   if(!this.active(epoch))return;
   if(!value){this.publish();return;}
   this.client.setSession(value);
   await this.loadHomes();
  }catch(error){
   if(!this.active(epoch))return;
   if(['INVALID_SESSION','SESSION_EXPIRED'].includes(error.code)){
    await this.logout('保存的登录已失效，请重新扫码');
   }else{
    this.fail(error);
   }
  }
 }
 stopTimers(){clearTimeout(this.qrTimer);clearTimeout(this.pollTimer);this.qrTimer=null;this.pollTimer=null;}
 async logout(message=EMPTY.message){
  ++this.epoch;
  this.stopTimers();
  this.qrImage=null;
  this.client.setSession(null);
  this.broker.revoke();
  this.broker.history=[];
  const {serialPath,serialChannelId,serialHost,serialChannels}=this.state;
  this.state={...structuredClone(EMPTY),serialPath,serialChannelId,serialHost,serialChannels,message};
  this.emit('logout');
  this.emit('message',{type:'qr',imageDataUrl:'',expiresAt:0});
  this.publish();
  await this.persist(()=>this.store.clear());
 }
 async login(){
  const clearing=this.logout('正在生成登录二维码…');
  const epoch=this.epoch;
  await clearing;
  if(!this.active(epoch))return;
  this.state.phase='qrPending';this.state.busy=true;this.publish();
  const qr=await this.client.createQr(this.instanceId);
  if(!this.active(epoch))return;
  const imageDataUrl=await this.qrEncoder(qr.qrText);
  if(!this.active(epoch))return;
  this.state.busy=false;
  this.state.message='请用智能生活 App 扫码，并在手机确认登录';
  this.qrImage={type:'qr',imageDataUrl,expiresAt:qr.expiresAt};
  this.publish();
  this.emit('message',this.qrImage);
  const poll=async()=>{
   if(!this.active(epoch))return;
   this.qrTimer=null;
   let result;
   try{
    result=Date.now()>=qr.expiresAt ? {status:'expired'} : await this.client.pollQr(qr.token);
   }catch(error){
    if(!this.active(epoch))return;
    this.state.message=error.message;
    this.publish();
   }
   if(!this.active(epoch))return;
   if(result?.status==='success'||result?.status==='expired'){
    this.qrImage=null;
    this.emit('message',{type:'qr',imageDataUrl:'',expiresAt:0});
    if(result.status==='expired'){
     this.state.phase='expired';this.state.message='二维码已过期，请刷新二维码';this.publish();return;
    }
    try{
     this.client.setSession(result.session);
     let storageFailed=false;
     try{await this.persist(()=>this.store.save(result.session));}catch{storageFailed=true;}
     if(!this.active(epoch))return;
     await this.loadHomes();
     if(!this.active(epoch))return;
     if(storageFailed){
      this.state.message='已登录，无法保存登录信息。下次启动时请重新扫码';
      this.publish();
     }
     this.event('system','账号授权成功，请选择家庭和设备');
    }catch(error){if(this.active(epoch))this.fail(error);}
    return;
   }
   this.qrTimer=setTimeout(()=>{this.qrTask=poll();},3000);
   this.qrTimer.unref?.();
  };
  this.qrTask=poll();
 }
 async loadHomes(){
  this.loggedIn();const epoch=this.epoch;this.state.phase='loadingHomes';this.state.busy=true;this.publish();
  const homes=await this.client.homes();if(this.closed||epoch!==this.epoch)return;
  const account=this.client.getSession()?.userInfo||{};this.state.accountLabel=account.nickname||account.username||'已授权账号';this.state.homes=homes;this.state.phase='ready';this.state.busy=false;this.state.message=homes.length?'请选择家庭':'此账号没有可见家庭';this.publish();
 }
 async selectHome(id){
  this.loggedIn();if(!this.state.homes.some(h=>h.id===id))throw Error('家庭不属于当前账号');
  const epoch=++this.epoch;clearTimeout(this.pollTimer);this.state={...this.state,homeId:id,devices:[],deviceId:'',schema:[],dps:{},observedAt:null,phase:'loadingDevices',busy:true,message:'正在读取家庭设备…'};this.publish();
  const devices=await this.client.devices(id);if(this.closed||epoch!==this.epoch)return;
  this.state.devices=devices;this.state.phase='ready';this.state.busy=false;this.state.message=devices.length?'请选择调试设备':'这个家庭没有可见设备';this.publish();
 }
 async selectDevice(id){
  this.loggedIn();if(!this.state.devices.some(d=>d.id===id))throw Error('设备不属于当前家庭');
  const epoch=++this.epoch;clearTimeout(this.pollTimer);this.state={...this.state,deviceId:id,schema:[],dps:{},observedAt:null,phase:'loadingDevice',busy:true,message:'正在读取设备 DP 定义…'};this.publish();
  await this.refreshDevice(epoch);if(this.closed||epoch!==this.epoch)return;
  this.state.phase='ready';this.state.busy=false;this.state.message='云端状态每 3 秒刷新；下发成功后请结合状态与串口确认';this.publish();this.schedulePoll(epoch);
 }
 refreshDevice(epoch=this.epoch){
  const id=this.state.deviceId;
  if(!this.active(epoch)||!id)return Promise.resolve();
  if(this.deviceTask && this.deviceEpoch===epoch)return this.deviceTask;
  const task=this.readDevice(epoch,id).finally(()=>{
   if(this.deviceTask===task)this.deviceTask=null;
  });
  this.deviceEpoch=epoch;
  this.deviceTask=task;
  return task;
 }
 async readDevice(epoch,id){
  const detail=await this.client.detail(id);
  if(!this.active(epoch)||id!==this.state.deviceId)return;
  const previous=this.state.dps;
  this.state.schema=detail.schema;this.state.dps=detail.dps;this.state.observedAt=detail.observedAt;
  this.state.devices=this.state.devices.map(d=>d.id===id?{...d,...detail.device}:d);
  for(const [code,value]of Object.entries(detail.dps))if(Object.hasOwn(previous,code)&&JSON.stringify(previous[code])!==JSON.stringify(value))this.event('cloud_snapshot','云快照变化：'+code,{deviceId:id,code,value,kind:'snapshot'});
  this.publish();
  return {device:this.state.devices.find(d=>d.id===id),schema:detail.schema,dps:detail.dps,observedAt:detail.observedAt,source:'cloud_snapshot'};
 }
 schedulePoll(epoch){
  if(!this.active(epoch)||!this.state.deviceId||this.writeEpoch===epoch)return;
  clearTimeout(this.pollTimer);
  this.pollTimer=setTimeout(async()=>{try{await this.refreshDevice(epoch);}catch(error){if(this.active(epoch) && error.code!=='STALE_REQUEST'){this.state.message=error.message;this.publish();}}finally{this.schedulePoll(epoch);}},this.pollMs);this.pollTimer.unref?.();
 }
 async write(args,requestId,signal){
  signal?.throwIfAborted();
  if(typeof args.deviceId!=='string'||!args.deviceId.trim())throw Error('请指定当前设备 ID');
  const id=this.target(args.deviceId);if(Object.hasOwn(args,'homeId')&&args.homeId!==this.state.homeId)throw Error('家庭选择已更改');
  if(this.writing||this.state.busy)throw Error('设备正在处理请求，请稍后');
  const epoch=this.epoch;this.writing=true;this.writeEpoch=epoch;this.state.busy=true;clearTimeout(this.pollTimer);this.publish();
  try{
   if(this.deviceTask && signal){
    let onAbort;
    try{
     await Promise.race([
      this.deviceTask,
      new Promise((_,reject)=>{
       onAbort=()=>reject(signal.reason);
       signal.addEventListener('abort',onAbort,{once:true});
       if(signal.aborted)onAbort();
      }),
     ]);
    }finally{signal.removeEventListener('abort',onAbort);}
   }else{
    await this.deviceTask;
   }
   signal?.throwIfAborted();
   if(!this.active(epoch)||id!==this.state.deviceId)throw Error('设备选择已更改');
   const result=await this.client.sendDps(id,{[args.code]:args.value});
   if(this.active(epoch))this.event('dp-write','云端已受理 DP 下发；等待设备反馈',{deviceId:id,code:args.code,value:args.value});
   return result;
  }finally{this.writing=false;this.writeEpoch=undefined;if(this.active(epoch)){this.state.busy=false;this.publish(requestId);this.schedulePoll(epoch);}}
 }
 setSerialChannels(channels){this.state.serialChannels=channels.slice(0,8);this.publish();}
 async bindSerial({channelId='',path='',host=''}={}){
  let target='ssh';
  if(channelId){const found=this.state.serialChannels.find(c=>c.id===channelId);if(!found)throw Error('串口通道已不存在');path=found.path||'';host=found.host||'';target=found.target||'ssh';}
  if(path&&(typeof path!=='string'||!path.startsWith('/')||path.length>4096||/[\0\r\n]/.test(path)))throw Error('请输入 NAS 日志文件的绝对路径');
  this.state.serialPath=path;this.state.serialChannelId=channelId;this.state.serialHost=host;this.state.serialTarget=target;this.emit('serialBinding',{channelId,path,host,target});this.publish();
 }
 serial(text,path,channelId=''){
  if(channelId?channelId!==this.state.serialChannelId:!path||path!==this.state.serialPath)return;
  const data=String(text);
  for(let start=0;start<data.length;){
   let end=Math.min(start+4096,data.length);
   // Preserve valid UTF-16 pairs when the broker serializes each chunk.
   if(end<data.length && data.charCodeAt(end-1)>=0xd800 && data.charCodeAt(end-1)<=0xdbff)end--;
   this.event('serial',data.slice(start,end),{serialPath:path||'',channelId});
   start=end;
  }
 }
 async dispatch(op,args={},signal){
  signal?.throwIfAborted();
  if(this.closed)throw Error('服务已停止');
  if(op==='status')return this.snapshot();
  if(op==='homes'){this.loggedIn();return this.state.homes;}
  if(op==='devices'){this.loggedIn();return {homeId:this.state.homeId,devices:this.state.devices};}
  if(op==='schema'){this.target(args.deviceId);return {deviceId:this.state.deviceId,schema:this.state.schema};}
  if(op==='get'){this.target(args.deviceId);if(this.writing)throw Error('设备下发处理中，请稍后');return this.refreshDevice();}
  if(op==='set')return this.write(args,undefined,signal);
  throw Error('不支持的操作');
 }
 async handle(message){
  const {command,requestId}=message||{};
  let task;
  if(command==='startLogin')task=this.login();
  else if(command==='logout'||command==='cancelLogin')task=this.logout(message.expired?'登录已过期，请重新扫码':undefined);
  else if(command==='refresh')task=this.state.deviceId?this.refreshDevice():this.loadHomes();
  else if(command==='selectHome')task=this.selectHome(message.homeId);
  else if(command==='selectDevice')task=this.selectDevice(message.deviceId);
  else if(command==='sendDp')task=this.write(message,requestId);
  else if(command==='bindSerial')task=this.bindSerial(message);
  else if(command==='ready'){this.publish();if(this.qrImage)this.emit('message',this.qrImage);}
  else this.emit('command',message);
  const epoch=this.epoch;
  try{
   await task;
   if(command==='bindSerial'&&this.active(epoch))this.publish(requestId);
  }catch(error){
   if(this.active(epoch)&&error.code!=='STALE_REQUEST')this.fail(error,requestId);
  }
 }
 async close(){this.closed=true;++this.epoch;this.stopTimers();this.client.close();await Promise.all([this.broker.close(),this.storageTask]);this.removeAllListeners();}
}
module.exports={Controller};
