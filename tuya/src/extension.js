'use strict';
const vscode=require('vscode');
const path=require('node:path');
const {randomUUID,randomBytes}=require('node:crypto');
const QRCode=require('qrcode');
const {TuyaClient}=require('./tuya_client');
const {Controller}=require('./controller');
const {RemoteBridge}=require('./remote');
const {html}=require('./panel');
const {UiBus}=require('./ui_bus');
const {sourceMode}=require('./serial_source');
let active;
function activate(context,options={}){
 const settings=vscode.workspace.getConfiguration('tuyaDebug'),region=settings.get('region','cn');
 const output=vscode.window.createOutputChannel('涂鸦联调');
 const secretKey='tuya-debug.app-session.'+region;let secretQueue=Promise.resolve();
 const ordered=job=>{secretQueue=secretQueue.catch(()=>{}).then(job);return secretQueue;};
 const store={load:async()=>{const data=await context.secrets.get(secretKey);if(!data)return null;try{return JSON.parse(data);}catch{await context.secrets.delete(secretKey);return null;}},save:value=>ordered(()=>context.secrets.store(secretKey,JSON.stringify(value))),clear:()=>ordered(()=>context.secrets.delete(secretKey))};
 let instanceId=context.globalState.get('instanceId');if(!instanceId){instanceId=randomUUID();void context.globalState.update('instanceId',instanceId);}
 const qrEncoder=text=>QRCode.toDataURL(text,{width:280,margin:3,errorCorrectionLevel:'M'});
 let loginLocation=context.workspaceState.get('loginLocation')==='remote'?'remote':'local';
 let loginHost=context.workspaceState.get('loginHost')||settings.get('sshHost','nas-dev'),loginConnecting=false,choiceIntent=0,uiRevision=0;
 const createController=()=>loginLocation==='remote'?new (require('./remote_controller').RemoteController)({root:context.extensionPath,host:loginHost,region,qrEncoder}):new Controller({client:new TuyaClient({region}),store,instanceId,qrEncoder});
 let c=createController();
 const remote=new RemoteBridge({root:context.extensionPath});
 c.state.remote={running:false,host:settings.get('sshHost','nas-dev')};
 c.state.mqtt={enabled:false,phase:'idle'};
 const binding=context.workspaceState.get('serialBinding');if(binding&&typeof binding.path==='string')Object.assign(c.state,{serialPath:binding.path,serialChannelId:binding.channelId||'',serialHost:binding.host||'',serialTarget:binding.target||'ssh'});
 const views=new Set(),bus=new UiBus();let panel,serialApi=options.serialApi,serialSubscription,lastSerialSession,serialMode='none',remoteIntent=0;const decoders=new Map();
 const decorate=value=>value.type==='snapshot'?{...value,state:{...value.state,revision:++uiRevision,loginLocation,loginHost,loginConnecting}}:value;
 const snapshot=()=>decorate({type:'snapshot',state:c.snapshot()}).state;
 const post=value=>bus.post(decorate(value));
 const reconcileSerial=(force=false)=>{const state=loginLocation==='remote'?c.state.remote:remote.state;const mode=sourceMode({channelId:c.state.serialChannelId,path:c.state.serialPath,host:c.state.serialHost,target:c.state.serialTarget},c.state.serialChannels,!!serialSubscription,state);if(force||mode!==serialMode){serialMode=mode;decoders.clear();lastSerialSession=null;if(state.running){if(loginLocation==='remote')c.tail?.(mode==='tail'?c.state.serialPath:'');else remote.tail(mode==='tail'?c.state.serialPath:'');}c.state.serialTransport=mode;c.publish();}};
 function listen(controller){
  controller.on('message',value=>{if(controller===c)post(value);});
  controller.on('logout',()=>{if(controller===c&&loginLocation==='local'){++remoteIntent;void remote.stop();}});
  controller.on('serialBinding',selected=>{if(controller!==c)return;void context.workspaceState.update('serialBinding',selected);reconcileSerial(true);});
 }
 listen(c);
 remote.on('state',state=>{if(loginLocation==='remote')return;const previous=c.state.remote;if(!state.running&&!state.connecting&&(previous.running||previous.connecting))c.broker.revoke();c.state.remote={...state,host:state.host||settings.get('sshHost','nas-dev')};c.publish();reconcileSerial(true);});
 remote.on('message',message=>{
  if(loginLocation==='remote'||c.state.serialHost&&c.state.serialHost!==remote.state.host)return;
  if(message.type==='serial'&&serialMode==='tail')c.serial(message.text,message.path);
  else if(message.type==='serial_boundary'&&serialMode==='tail')c.event('system','串口日志开始或轮转',{serialPath:message.path});
  else if(message.type==='serial_error')c.event('system','串口日志读取失败：'+message.message);
 });
 function refreshCatalog(){if(!serialApi?.snapshot)return;const channels=(serialApi.snapshot()?.mappings||[]).filter(x=>(x.config.kind||'serial')==='serial').map(x=>{const local=x.config.target==='local';return {id:x.id,name:(local?'本机 · ':'')+x.config.name,target:local?'local':'ssh',host:local?'':x.config.host,path:(local?x.local?.log:x.remote?.log)||'',connected:x.phase==='connected'};});if(JSON.stringify(channels)!==JSON.stringify(c.state.serialChannels))c.setSerialChannels(channels);reconcileSerial();}
 async function serialChannels(){
  try{
   if(!serialApi){const extension=vscode.extensions.getExtension('leslie.serial-bridge');if(!extension)return;serialApi=extension.isActive?extension.exports:await extension.activate();}
   refreshCatalog();
   if(serialApi?.subscribeData&&!serialSubscription){
    serialSubscription=serialApi.subscribeData(frame=>{
     if(frame.id!==c.state.serialChannelId)return;
     if(frame.type==='dropped'){decoders.clear();lastSerialSession=frame.session;c.event('system','共享串口预览省略了部分数据，请查阅 NAS 原始日志');return;}
     if(!['rx','tx'].includes(frame.type))return;
     refreshCatalog();if(serialMode!=='shared')return;
     const current=serialApi.snapshot()?.mappings.find(item=>item.id===frame.id);if(!current||current.session!==frame.session||(current.config.target==='local'?'':current.config.host)!==c.state.serialHost)return;
     const identity=frame.id+':'+frame.type+':'+frame.session;
     if(lastSerialSession!==frame.session){decoders.clear();lastSerialSession=frame.session;}
     let decoder=decoders.get(identity);if(!decoder){decoder=new TextDecoder('utf8');decoders.set(identity,decoder);}
     try{const text=decoder.decode(Buffer.from(frame.data,'base64'),{stream:true});if(text)c.serial('['+frame.type.toUpperCase()+'] '+text,c.state.serialPath,frame.id);}catch{}
    });context.subscriptions.push(serialSubscription);reconcileSerial(true);
   }
  }catch{c.event('system','串口插件未提供共享日志 API，可填写 NAS 日志路径读取');}
 }
 async function handle(message,origin){
  if(!message||typeof message.command!=='string')return;
  let intent;
  try{
   if(message.command==='ready'){
    await serialChannels();bus.send(origin,{type:'snapshot',state:snapshot()});if(c.qrImage)bus.send(origin,c.qrImage);bus.send(origin,{type:'events',events:c.broker.history.slice(-200)});return;
   }
   if(loginConnecting&&message.command!=='setLoginLocation')throw Error('正在切换登录位置，请连接完成后再操作');
   if(message.command==='setLoginLocation'){
    if(!['local','remote'].includes(message.location)||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(message.host||loginHost))throw Error('登录位置或 SSH 主机名称无效');
    if(loginConnecting||c.writing||c.state.busy)throw Error('当前请求处理中，请完成后再切换登录位置');
    const choice=++choiceIntent,previous=c,location=message.location,host=message.host||loginHost;
    loginConnecting=true;post({type:'snapshot',state:c.snapshot()});++remoteIntent;
    try{
     await remote.stop();await previous.close();if(choice!==choiceIntent)return;
     loginLocation=location;loginHost=host;c=createController();
     c.state.mqtt={enabled:false,phase:'idle'};
     const saved=context.workspaceState.get('serialBinding');if(saved)Object.assign(c.state,{serialPath:saved.path||'',serialChannelId:saved.channelId||'',serialHost:saved.host||'',serialTarget:saved.target||'ssh'});
     listen(c);serialMode='none';decoders.clear();lastSerialSession=null;
     await context.workspaceState.update('loginLocation',loginLocation);await context.workspaceState.update('loginHost',loginHost);
     refreshCatalog();await c.restore();
    }finally{if(choice===choiceIntent){loginConnecting=false;post({type:'snapshot',state:c.snapshot(),requestId:message.requestId});}}
    return;
   }
   if(message.command==='startRemote'){
    if(loginLocation==='remote'){await c.restore();return;}
    c.loggedIn();intent=++remoteIntent;const valid=()=>intent===remoteIntent&&!!c.client.getSession();
    if(c.writing)throw Error('设备下发处理中，请稍后连接远端');
    if(!c.broker.server)await c.broker.start();
    if(!valid())return;await remote.stop();if(!valid())return;c.broker.revoke();
    await remote.start({host:message.host||settings.get('sshHost','nas-dev'),port:settings.get('remotePort',19077),localPort:c.broker.port,token:c.broker.token});if(!valid())await remote.stop();return;
   }
   if(message.command==='stopRemote'){++remoteIntent;if(loginLocation==='remote'){await c.close();post({type:'snapshot',state:c.snapshot()});}else{c.broker.revoke();await remote.stop();}return;}
   if(message.command==='refresh')await serialChannels();
   await c.handle(message);
  }catch(error){if(intent!==undefined&&intent!==remoteIntent)return;c.fail(error,message.requestId);output.appendLine(error.message);}
 }
 function attach(webview){webview.options={enableScripts:true,localResourceRoots:[context.extensionUri]};webview.html=html(webview,context.extensionUri,{embedded:!!options.embedded});views.add(webview);bus.add(webview);const listener=webview.onDidReceiveMessage(message=>handle(message,webview));return {dispose(){views.delete(webview);bus.remove(webview);listener.dispose();}};}
 context.subscriptions.push(output);
 if(!options.embedded){
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('tuyaDebug.devices',{resolveWebviewView(view){const disposable=attach(view.webview);view.onDidDispose(()=>disposable.dispose());}},{webviewOptions:{retainContextWhenHidden:true}}));
  context.subscriptions.push(vscode.commands.registerCommand('tuyaDebug.open',()=>{if(panel){panel.reveal();return;}panel=vscode.window.createWebviewPanel('tuyaDebug.panel','涂鸦联调 · 家庭与设备',vscode.ViewColumn.One,{enableScripts:true,retainContextWhenHidden:true});const disposable=attach(panel.webview);panel.onDidDispose(()=>{disposable.dispose();panel=null;});}));
  context.subscriptions.push(vscode.commands.registerCommand('tuyaDebug.logout',()=>c.handle({command:'logout'})));
 }
 const catalogTimer=setInterval(()=>{try{refreshCatalog();}catch{}},1000);catalogTimer.unref?.();
 active={async close(){++choiceIntent;++remoteIntent;clearInterval(catalogTimer);bus.close();await remote.stop();await c.close();}};
 context.subscriptions.push({dispose(){void active?.close();}});
 if(loginLocation==='local')void c.restore().catch(error=>c.fail(error));
 return {snapshot,attachWebview:attach,open:()=>vscode.commands.executeCommand('tuyaDebug.open')};
}
async function deactivate(){await active?.close();active=null;}
module.exports={activate,deactivate};
