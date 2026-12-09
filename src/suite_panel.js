'use strict';
const {randomBytes}=require('node:crypto');

// Static, extension-owned pages only. They keep their own document and state so
// their existing DOM IDs, bounded log queues and keyboard handlers stay isolated.
function childBootstrap(seed) {
 let state=seed.state;
 const send=(kind,payload)=>window.parent.postMessage({suiteNonce:seed.nonce,suiteLane:seed.lane,kind,...payload},'*');
 function theme(value){
  if(!value||typeof value!=='object')return;
  document.body.className=value.className||'';
  for(const [name,text] of Object.entries(value.variables||{}))if(name.startsWith('--vscode-'))document.documentElement.style.setProperty(name,text);
 }
 window.__suiteAcquireVsCodeApi=()=>Object.freeze({getState:()=>state,setState:value=>{state=value;send('state',{state:value});return value;},postMessage:message=>send('post',{message})});
 window.addEventListener('message',event=>{
  if(event.source!==window.parent||event.data?.suiteNonce!==seed.nonce||event.data?.suiteLane!==seed.lane)return;
  if(event.data.kind==='theme')theme(event.data.theme);
  if(event.data.kind==='host')window.dispatchEvent(new MessageEvent('message',{data:event.data.message}));
 });
 if(seed.theme)theme(seed.theme);
}

const scriptValue=value=>JSON.stringify(value).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');

function html(webview,extensionUri,{serialHtml='',tuyaHtml=''}={}) {
 const nonce=randomBytes(18).toString('base64');
 return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src 'self'; img-src data:; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<title>涂鸦硬件联调工作台</title><style nonce="${nonce}">
*{box-sizing:border-box}html,body{height:100%;margin:0}body{display:flex;flex-direction:column;color:var(--vscode-foreground);background:var(--vscode-editor-background);font:13px/1.5 var(--vscode-font-family,system-ui)}
header{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px 16px;padding:9px 14px;border-bottom:1px solid var(--vscode-panel-border);background:var(--vscode-editorWidget-background)}h1{font-size:13px;margin:0;font-weight:600;white-space:nowrap}nav{display:flex;gap:3px;flex-wrap:wrap;padding:3px;border:1px solid var(--vscode-panel-border);border-radius:6px;background:var(--vscode-editor-background)}button{font:inherit;min-height:30px;border:1px solid transparent;border-radius:4px;padding:4px 10px;background:transparent;color:var(--vscode-foreground);cursor:pointer}button[aria-selected=true]{color:var(--vscode-button-foreground);background:var(--vscode-button-background)}button:hover{border-color:var(--vscode-focusBorder)}:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:2px}
#panes{display:grid;grid-template-columns:minmax(0,var(--split,50%)) 8px minmax(0,1fr);flex:1;min-height:0}iframe{width:100%;height:100%;border:0;min-width:0;min-height:0;background:var(--vscode-editor-background)}[hidden]{display:none!important}#panes[data-mode=serial],#panes[data-mode=tuya]{display:block}#splitter{cursor:col-resize;background:var(--vscode-panel-border);position:relative;touch-action:none}#splitter:focus-visible,#splitter:hover{background:var(--vscode-focusBorder)}
@media(max-width:850px){#panes{grid-template-columns:1fr;grid-template-rows:minmax(0,var(--split,50%)) 8px minmax(0,1fr)}#splitter{cursor:row-resize}}
@media(max-width:420px){header{padding:8px 10px;gap:7px}nav{width:100%;flex-wrap:nowrap}nav button{flex:1;padding-inline:6px;font-size:12px}}
</style></head><body><header><h1>涂鸦联调</h1><nav aria-label="工作台页面" role="tablist"><button id="tabSplit" type="button" role="tab" aria-controls="panes">联调工作台</button><button id="tabTuya" type="button" role="tab" aria-controls="tuyaFrame">涂鸦设备</button><button id="tabSerial" type="button" role="tab" aria-controls="serialFrame">串口与探针</button></nav></header>
<main id="panes" data-mode="split"><iframe id="tuyaFrame" title="涂鸦设备与 DP 调试" sandbox="allow-scripts allow-same-origin allow-forms"></iframe><div id="splitter" tabindex="0" role="separator" aria-label="调整涂鸦和串口面板大小" aria-orientation="vertical" aria-valuemin="20" aria-valuemax="80"></div><iframe id="serialFrame" title="串口与探针通道管理及日志" sandbox="allow-scripts allow-same-origin allow-forms"></iframe></main>
<script nonce="${nonce}">
'use strict';
const vscode=acquireVsCodeApi(),nonce=${scriptValue(nonce)},pages=${scriptValue({serial:serialHtml,tuya:tuyaHtml})},bootstrap=${scriptValue(childBootstrap.toString())};
const $=id=>document.getElementById(id),saved=vscode.getState()||{},frames={serial:$('serialFrame'),tuya:$('tuyaFrame')};
let mode=['split','serial','tuya'].includes(saved.mode)?saved.mode:'split',split=Number.isFinite(saved.split)?Math.min(80,Math.max(20,saved.split)):50;
const laneStates={serial:saved.laneStates?.serial,tuya:saved.laneStates?.tuya};
function persist(){vscode.setState({mode,split,laneStates});}
function render(){
 $('panes').dataset.mode=mode;$('panes').style.setProperty('--split',split+'%');
 for(const lane of ['serial','tuya'])frames[lane].hidden=mode!=='split'&&mode!==lane;
 $('splitter').hidden=mode!=='split';$('splitter').setAttribute('aria-valuenow',split);
 $('splitter').setAttribute('aria-orientation',$('panes').getBoundingClientRect().width<=850?'horizontal':'vertical');
 for(const [id,value] of [['tabSplit','split'],['tabSerial','serial'],['tabTuya','tuya']])$(id).setAttribute('aria-selected',mode===value);
}
function setMode(value){if(!['split','serial','tuya'].includes(value))return;mode=value;render();persist();}
function theme(){const style=getComputedStyle(document.documentElement),variables={};for(let i=0;i<style.length;i++){const name=style[i];if(name.startsWith('--vscode-'))variables[name]=style.getPropertyValue(name);}return {className:document.body.className,variables};}
function deliver(lane,kind,payload){frames[lane].contentWindow.postMessage({suiteNonce:nonce,suiteLane:lane,kind,...payload},'*');}
window.addEventListener('message',event=>{
 const from=Object.keys(frames).find(lane=>event.source===frames[lane].contentWindow),data=event.data;
 if(from){
  if(!data||data.suiteNonce!==nonce||data.suiteLane!==from)return;
  if(data.kind==='post'&&data.message&&typeof data.message==='object')vscode.postMessage({suiteLane:from,message:data.message});
  if(data.kind==='state'){try{const encoded=JSON.stringify(data.state);if(encoded!==undefined&&encoded.length>262144)return;laneStates[from]=data.state;persist();}catch{}}
  return;
 }
 if(!data||typeof data!=='object'||Object.hasOwn(data,'suiteNonce'))return;
 if(data.type==='suiteMode'){setMode(data.mode);return;}
 if(Object.hasOwn(frames,data.suiteLane)&&data.message&&typeof data.message==='object')deliver(data.suiteLane,'host',{message:data.message});
});
for(const [id,value] of [['tabSplit','split'],['tabSerial','serial'],['tabTuya','tuya']])$(id).addEventListener('click',()=>setMode(value));
window.addEventListener('resize',render);
let dragging;
$('splitter').addEventListener('pointerdown',event=>{dragging=event.pointerId;$('splitter').setPointerCapture(event.pointerId);event.preventDefault();});
$('splitter').addEventListener('pointermove',event=>{if(dragging!==event.pointerId)return;const box=$('panes').getBoundingClientRect(),vertical=box.width<=850;split=Math.min(80,Math.max(20,100*(vertical?event.clientY-box.top:event.clientX-box.left)/(vertical?box.height:box.width)));render();});
function endDrag(){if(dragging===undefined)return;dragging=undefined;persist();}
$('splitter').addEventListener('pointerup',endDrag);$('splitter').addEventListener('pointercancel',endDrag);$('splitter').addEventListener('lostpointercapture',endDrag);
$('splitter').addEventListener('keydown',event=>{const change={ArrowLeft:-2,ArrowUp:-2,ArrowRight:2,ArrowDown:2}[event.key];if(change===undefined)return;event.preventDefault();split=Math.min(80,Math.max(20,split+change));render();persist();});
const observer=new MutationObserver(()=>{const value=theme();for(const lane of Object.keys(frames))deliver(lane,'theme',{theme:value});});observer.observe(document.body,{attributes:true,attributeFilter:['class','style']});observer.observe(document.documentElement,{attributes:true,attributeFilter:['class','style']});
render();
for(const lane of ['serial','tuya']){
 const frame=frames[lane],seed=JSON.stringify({lane,nonce,state:laneStates[lane],theme:theme()}).replace(/</g,()=>String.fromCharCode(92)+'u003c');
 let source=pages[lane].replace(/nonce="[^"]*"/g,'nonce="'+nonce+'"').replace(/nonce-[^']+/g,'nonce-'+nonce).replace(/acquireVsCodeApi/g,'window.__suiteAcquireVsCodeApi');
 const script='<'+'script nonce="'+nonce+'">('+bootstrap+')('+seed+');<'+'/script>';
 // The shim must precede each page's own application script, but follows body
 // creation so theme propagation can safely update body.className.
 source=source.replace(/<body[^>]*>/i,body=>body+script);
 frame.srcdoc=source;
}
</script></body></html>`;
}
module.exports={html};
