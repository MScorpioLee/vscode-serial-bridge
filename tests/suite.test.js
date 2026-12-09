'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {compileFunction}=require('node:vm');
const path=require('node:path');

function host(t){
 const commands=new Map(),providers=new Map(),attachments=[],received=[],posts=[];
 const disposables=[];let serialContext,tuyaContext,serialOptions,tuyaOptions,panel;
 const webview={cspSource:'fixture',options:{},postMessage(message){posts.push(message);return Promise.resolve(true);},onDidReceiveMessage(fn){this.receive=fn;return {dispose(){}};}};
 const serialApi={snapshot:()=>({mappings:[{id:'kept'}]}),subscribeData(){},attachWebview(w,key){attachments.push(['serial',key]);w.html='<serial>';const d=w.onDidReceiveMessage(m=>received.push(['serial',m]));return d;}};
 const tuyaApi={snapshot:()=>({phase:'idle'}),attachWebview(w){attachments.push(['tuya']);w.html='<tuya>';return w.onDidReceiveMessage(m=>received.push(['tuya',m]));}};
 const module={exports:{}};
 const vscode={ViewColumn:{One:1},commands:{registerCommand(id,fn){commands.set(id,fn);return {dispose(){}};}},window:{
  registerWebviewViewProvider(id,provider){providers.set(id,provider);return {dispose(){}};},
  createWebviewPanel(){panel={webview,reveal(){this.revealed=true;},onDidDispose(fn){this.close=fn;}};return panel;}
 }};
 const dependencies={vscode,'./extension':{activate(ctx,opts){serialContext=ctx;serialOptions=opts;commands.set('serialBridge.open',opts.open);return serialApi;},async deactivate(){disposables.push('serial');}},'../tuya/src/extension':{activate(ctx,opts){tuyaContext=ctx;tuyaOptions=opts;return tuyaApi;},async deactivate(){disposables.push('tuya');}},'./suite_panel':{html(_w,_u,{serialHtml,tuyaHtml}){assert.equal(serialHtml,'<serial>');assert.equal(tuyaHtml,'<tuya>');return '<suite>';}}};
 const filename=path.join(__dirname,'../src/suite.js');
 compileFunction(readFileSync(filename,'utf8'),['require','module'],{filename})(name=>dependencies[name]||require(name),module);
 const saved={mappings:[{id:'kept'}]},globalSaved={};
 const state=data=>({get(key,fallback){return data[key]??fallback;},async update(key,value){data[key]=value;}});
 const context={workspaceState:state(saved),globalState:state(globalSaved),secrets:{},extensionPath:'/fixture',extensionUri:{},subscriptions:[]};
 Object.defineProperty(context,'extensionRuntime',{enumerable:true,get(){throw Error('Proposed ExtensionContext API must never be read');}});
 const api=module.exports.activate(context);
 t.after(()=>module.exports.deactivate());
 return {api,context,commands,providers,webview,attachments,received,posts,serialApi,tuyaApi,serialOptions,tuyaOptions,get serialContext(){return serialContext;},get tuyaContext(){return tuyaContext;},saved,disposables,get panel(){return panel;}};
}
test('unified activation retains the original serial context and gives Tuya the same single manager',t=>{
 const h=host(t);
 assert.equal(h.serialContext,h.context);
 assert.equal(h.serialOptions.embedded,true);
 assert.equal(h.tuyaOptions.serialApi,h.serialApi);
 assert.equal(h.tuyaOptions.embedded,true);
 assert.deepEqual(h.api.snapshot(),{mappings:[{id:'kept'}]});
 assert.equal(h.api.subscribeData,h.serialApi.subscribeData);
 assert.equal(h.tuyaContext.extensionPath,'/fixture/tuya');
 assert.equal(h.tuyaContext.workspaceState.get('mappings'),undefined);
});
test('Tuya state writes cannot overwrite the old serial workspace mappings',async t=>{
 const h=host(t);
 await h.tuyaContext.workspaceState.update('mappings',['other']);
 assert.deepEqual(h.saved.mappings,[{id:'kept'}]);
 assert.deepEqual(h.tuyaContext.workspaceState.get('mappings'),['other']);
});
test('one host view routes commands and snapshots only to their own lane',async t=>{
 const h=host(t);let dispose;
 h.providers.get('serialBridge.mapping').resolveWebviewView({webview:h.webview,onDidDispose(fn){dispose=fn;}});
 assert.equal(h.webview.html,'<suite>');
 await h.webview.receive({suiteLane:'serial',message:{command:'refresh'}});
 await h.webview.receive({suiteLane:'tuya',message:{command:'ready'}});
 await h.webview.receive({suiteLane:'unknown',message:{command:'stopAll'}});
 await h.webview.receive({command:'stopAll'});
 assert.deepEqual(h.received,[['serial',{command:'refresh'}],['tuya',{command:'ready'}]]);
 dispose();
});
test('legacy open and new Tuya open share the same workbench panel without reopening managers',t=>{
 const h=host(t);
 h.commands.get('serialBridge.open')();
 assert.equal(h.attachments.length,2);
 h.commands.get('serialBridge.openTuya')();
 assert.equal(h.attachments.length,2);
 assert.equal(h.panel.revealed,true);
 assert.deepEqual(h.posts.at(-1),{type:'suiteMode',mode:'tuya'});
});
test('the bundled Tuya open API never depends on the old standalone extension command',t=>{
 const h=host(t);
 h.api.tuya.open();
 assert.equal(h.attachments.length,2);
 h.api.tuya.open();
 assert.deepEqual(h.posts.at(-1),{type:'suiteMode',mode:'tuya'});
});
