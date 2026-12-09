'use strict';
const vscode=require('vscode');
const path=require('node:path');
const serial=require('./extension');
const tuya=require('../tuya/src/extension');
const {html}=require('./suite_panel');

function scopedState(state,prefix){
 return {get:(key,fallback)=>state.get(prefix+key,fallback),update:(key,value)=>state.update(prefix+key,value),keys:()=>state.keys?.().filter(key=>key.startsWith(prefix)).map(key=>key.slice(prefix.length))||[]};
}
function laneWebview(webview,lane){
 const listeners=new Set();
 return {cspSource:webview.cspSource,options:{},html:'',
  postMessage:message=>webview.postMessage({suiteLane:lane,message}),
  onDidReceiveMessage(listener){listeners.add(listener);return {dispose(){listeners.delete(listener);}};},
  receive(message){return Promise.allSettled([...listeners].map(listener=>Promise.resolve().then(()=>listener(message))));},
  dispose(){listeners.clear();}
 };
}
function activate(context){
 let panel;
 function open(mode='split'){
  if(panel){panel.reveal();void panel.webview.postMessage({type:'suiteMode',mode});return;}
  panel=vscode.window.createWebviewPanel('serialBridge.workbench','涂鸦联调 · 串口与探针',vscode.ViewColumn.One,{enableScripts:true,retainContextWhenHidden:true});
  const disposable=attach(panel.webview,'editor');
  // A first render defaults to the full workbench. A ready child will receive its own snapshot.
  panel.onDidDispose(()=>{disposable.dispose();panel=undefined;});
 }
 const serialApi=serial.activate(context,{embedded:true,open:()=>open('serial')});
 const tuyaContext={subscriptions:context.subscriptions,secrets:context.secrets,
  extensionPath:path.join(context.extensionPath,'tuya'),extensionUri:context.extensionUri,
  workspaceState:scopedState(context.workspaceState,'tuyaDebug.'),globalState:scopedState(context.globalState,'tuyaDebug.')};
 const tuyaApi=tuya.activate(tuyaContext,{embedded:true,serialApi});
 function attach(webview,key){
  webview.options={enableScripts:true,localResourceRoots:[context.extensionUri]};
  const lanes={serial:laneWebview(webview,'serial'),tuya:laneWebview(webview,'tuya')};
  const children=[serialApi.attachWebview(lanes.serial,key),tuyaApi.attachWebview(lanes.tuya)];
  const listener=webview.onDidReceiveMessage(value=>{
   if(!value||!Object.hasOwn(lanes,value.suiteLane)||!value.message||typeof value.message.command!=='string')return;
   return lanes[value.suiteLane].receive(value.message);
  });
  webview.html=html(webview,context.extensionUri,{serialHtml:lanes.serial.html,tuyaHtml:lanes.tuya.html});
  return {dispose(){listener.dispose();for(const child of children)child.dispose();for(const lane of Object.values(lanes))lane.dispose();}};
 }
 context.subscriptions.push(vscode.window.registerWebviewViewProvider('serialBridge.mapping',{resolveWebviewView(view){const d=attach(view.webview,'sidebar');view.onDidDispose(()=>d.dispose());}},{webviewOptions:{retainContextWhenHidden:true}}));
 context.subscriptions.push(vscode.commands.registerCommand('serialBridge.workbench',()=>open('split')),
  vscode.commands.registerCommand('serialBridge.openTuya',()=>open('tuya')));
 return {snapshot:serialApi.snapshot,subscribeData:serialApi.subscribeData,stop:serialApi.stop,tuya:{...tuyaApi,open:()=>open('tuya')},open};
}
async function deactivate(){await tuya.deactivate();await serial.deactivate();}
module.exports={activate,deactivate,scopedState,laneWebview};
