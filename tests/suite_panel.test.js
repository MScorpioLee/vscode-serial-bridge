'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const {html}=require('../src/suite_panel');

function frameSeed(frame){const script=frame.srcdoc.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];return JSON.parse(script.slice(script.lastIndexOf('})(')+3,-2));}

function mount(saved={}) {
 const source=html({cspSource:'vscode-webview://fixture'},{},{serialHtml:'<!doctype html><html><head></head><body><script nonce="old">const api=acquireVsCodeApi();api.postMessage({command:"ready"});</script></body></html>',tuyaHtml:'<!doctype html><html><head></head><body>Tuya<script nonce="other">acquireVsCodeApi();</script></body></html>'});
 const nodes=new Map(),sent=[],states=[],listeners=new Map();
 for(const match of source.matchAll(/\bid="([^"]+)"/g)){
  const handlers=new Map(),childMessages=[];
  nodes.set(match[1],{id:match[1],hidden:false,value:'',style:{setProperty(name,value){this[name]=value;}},attributes:{},dataset:{},contentWindow:{postMessage:message=>childMessages.push(JSON.parse(JSON.stringify(message)))},childMessages,
   setAttribute(name,value){this.attributes[name]=String(value);},addEventListener:(name,handler)=>handlers.set(name,handler),fire:(name,event={})=>handlers.get(name)?.({preventDefault(){},...event}),
   getBoundingClientRect:()=>({left:0,top:0,width:1000,height:800}),setPointerCapture(){}});
 }
 const style={length:1,0:'--vscode-editor-background',getPropertyValue:()=> '#112233'};
 const document={getElementById:id=>nodes.get(id),body:{className:'vscode-dark'},documentElement:{}};
 const window={addEventListener:(name,listener)=>listeners.set(name,listener)};
 vm.runInNewContext(source.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1],{
  document,window,getComputedStyle:()=>style,MutationObserver:class{observe(){}},
  acquireVsCodeApi:()=>({getState:()=>saved,setState:state=>states.push(JSON.parse(JSON.stringify(state))),postMessage:message=>sent.push(JSON.parse(JSON.stringify(message)))})
 });
 const receive=(data,source)=>listeners.get('message')({data,source});
 const bridge=(lane,kind,payload)=>{
  const frame=nodes.get(lane+'Frame');
  const seed=frameSeed(frame);
  receive({suiteNonce:seed.nonce,suiteLane:lane,kind,...payload},frame.contentWindow);
 };
 return {source,nodes,sent,states,receive,bridge};
}

test('suite shows both full pages and routes only messages from the assigned child',()=>{
 const p=mount();
 assert.equal(p.nodes.get('serialFrame').hidden,false);
 assert.equal(p.nodes.get('tuyaFrame').hidden,false);
 p.bridge('serial','post',{message:{command:'start',mappingId:'probe'}});
 assert.deepEqual(p.sent,[{suiteLane:'serial',message:{command:'start',mappingId:'probe'}}]);
 const seed=frameSeed(p.nodes.get('serialFrame'));
 p.receive({suiteNonce:seed.nonce,suiteLane:'serial',kind:'post',message:{command:'stopAll'}},{});
 p.receive({suiteNonce:seed.nonce,suiteLane:'tuya',kind:'post',message:{command:'sendDp'}},p.nodes.get('serialFrame').contentWindow);
 assert.equal(p.sent.length,1);
 p.receive({suiteLane:'tuya',message:{type:'snapshot',state:{phase:'signedOut'}}},undefined);
 assert.equal(p.nodes.get('serialFrame').childMessages.length,0);
 assert.equal(p.nodes.get('tuyaFrame').childMessages.at(-1).message.type,'snapshot');
});

test('lane state and shell selection persist independently without remounting',()=>{
 const p=mount({mode:'serial',split:60,laneStates:{serial:{channel:'old'},tuya:{follow:false}}});
 const serial=p.nodes.get('serialFrame'),tuya=p.nodes.get('tuyaFrame');
 const serialDocument=serial.srcdoc,tuyaDocument=tuya.srcdoc;
 assert.equal(tuya.hidden,true);
 assert.deepEqual(frameSeed(serial).state,{channel:'old'});
 p.bridge('tuya','state',{state:{follow:true}});
 p.nodes.get('tabSplit').fire('click');
 assert.equal(serial.hidden,false);assert.equal(tuya.hidden,false);
 assert.equal(serial.srcdoc,serialDocument);assert.equal(tuya.srcdoc,tuyaDocument);
 assert.deepEqual(p.states.at(-1).laneStates,{serial:{channel:'old'},tuya:{follow:true}});
 p.nodes.get('splitter').fire('keydown',{key:'ArrowRight'});
 assert.equal(p.states.at(-1).split,62);
 p.receive({type:'suiteMode',mode:'tuya'},undefined);
 assert.equal(serial.hidden,true);assert.equal(tuya.hidden,false);
 assert.equal(tuya.srcdoc,tuyaDocument);
 p.bridge('serial','state',{state:undefined});
 assert.equal(p.states.at(-1).laneStates.serial,undefined,'clearing inner webview state must clear its saved lane');
 assert.deepEqual(p.states.at(-1).laneStates.tuya,{follow:true});
});

test('embedded pages share the inherited nonce and cannot break out of the shell script',()=>{
 const p=mount();
 const nonce=p.source.match(/<script nonce="([^"]+)"/)[1];
 for(const lane of ['serial','tuya']){
  const doc=p.nodes.get(lane+'Frame').srcdoc;
  assert.ok(doc.includes('nonce="'+nonce+'"'));
  assert.doesNotMatch(doc,/nonce="(?:old|other)"/);
  assert.match(doc,/__suiteAcquireVsCodeApi/);
 }
 assert.match(p.source,/sandbox="allow-scripts allow-same-origin"/);
 assert.match(p.source,/frame-src 'self'/);
 const escaped=html({}, {}, {serialHtml:'</script><script>untrusted',tuyaHtml:''});
 assert.equal((escaped.match(/<script nonce=/g)||[]).length,1);
 const draft='</script><script>device output $& $1 $$';
 const withDraft=mount({laneStates:{serial:{draft}}});
 assert.equal(frameSeed(withDraft.nodes.get('serialFrame')).state.draft,draft);
});

test('child bridge exposes only its own saved state and accepts host delivery from its parent',()=>{
 const p=mount({laneStates:{serial:{channel:'probe'},tuya:{accountTab:'private'}}});
 const frame=p.nodes.get('serialFrame'),outgoing=[],incoming=[],listeners=new Map(),variables={};
 const parent={postMessage:message=>outgoing.push(JSON.parse(JSON.stringify(message)))};
 const child={parent,addEventListener:(name,listener)=>listeners.set(name,listener),dispatchEvent:event=>incoming.push(event)};
 const document={body:{},documentElement:{style:{setProperty:(name,value)=>variables[name]=value}}};
 vm.runInNewContext(frame.srcdoc.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1],{
  window:child,document,MessageEvent:class{constructor(type,data){this.type=type;Object.assign(this,data);}}
 });
 const api=child.__suiteAcquireVsCodeApi();
 assert.deepEqual(JSON.parse(JSON.stringify(api.getState())),{channel:'probe'});
 assert.equal(document.body.className,'vscode-dark');
 assert.equal(variables['--vscode-editor-background'],'#112233');
 api.postMessage({command:'ready'});api.setState({channel:'new'});
 assert.equal(outgoing[0].suiteLane,'serial');assert.equal(outgoing[1].kind,'state');
 const seed=frameSeed(frame),host={suiteNonce:seed.nonce,suiteLane:'serial',kind:'host',message:{type:'snapshot'}};
 listeners.get('message')({source:{},data:host});assert.equal(incoming.length,0);
 listeners.get('message')({source:parent,data:{...host,suiteLane:'tuya'}});assert.equal(incoming.length,0);
 listeners.get('message')({source:parent,data:host});
 assert.equal(incoming[0].data.type,'snapshot');
});

// Opt in to a real Chromium boundary check without downloading any browser or
// touching the user's browser profile: SERIALBRIDGE_BROWSER_TEST=1 node --test ...
test('Chromium renders srcdoc under inherited CSP and preserves document state across tabs', {skip:process.env.SERIALBRIDGE_BROWSER_TEST!=='1'}, ()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
 const chrome=process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
 assert.ok(fs.existsSync(chrome),'Provide an existing CHROME_BIN; this test never downloads a browser');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'serial-suite-browser-'));
 try {
  const page=lane=>`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-old'; script-src 'nonce-old';"><style nonce="old">body{color:var(--vscode-foreground)}</style></head><body><h2>${lane}</h2><script nonce="old">const api=acquireVsCodeApi();document.body.dataset.saved=api.getState().lane;window.addEventListener('message',event=>{if(event.data.type==='snapshot')document.body.dataset.host='received';});api.postMessage({command:'ready'});<`+`/script></body></html>`;
  let source=html({}, {}, {serialHtml:page('serial'),tuyaHtml:page('tuya')});
  const nonce=source.match(/<script nonce="([^"]+)"/)[1];
  const setup=`document.body.className='vscode-dark';document.documentElement.style.setProperty('--vscode-foreground','rgb(12, 34, 56)');window.received=[];window.acquireVsCodeApi=()=>({getState:()=>({laneStates:{serial:{lane:'serial'},tuya:{lane:'tuya'}}}),setState:()=>{},postMessage:message=>{window.received.push(message);setTimeout(()=>window.postMessage({suiteLane:message.suiteLane,message:{type:'snapshot'}},'*'),0);}});`;
  const verify=`setTimeout(()=>{try{const serial=document.getElementById('serialFrame'),tuya=document.getElementById('tuyaFrame'),before=serial.contentDocument;document.getElementById('tabSerial').click();document.getElementById('tabSplit').click();const result={ready:window.received.map(x=>x.suiteLane).sort(),serialSaved:serial.contentDocument.body.dataset.saved,tuyaSaved:tuya.contentDocument.body.dataset.saved,serialHost:serial.contentDocument.body.dataset.host,tuyaHost:tuya.contentDocument.body.dataset.host,sameDocument:before===serial.contentDocument,color:getComputedStyle(serial.contentDocument.body).color,theme:serial.contentDocument.body.className};document.body.setAttribute('data-browser-result',JSON.stringify(result));}catch(error){document.body.setAttribute('data-browser-result',JSON.stringify({error:error.message}));}},900);`;
  const script=code=>'<script nonce="'+nonce+'">'+code+'<'+'/script>';
  source=source.replace('<script nonce="'+nonce+'">',script(setup)+'<script nonce="'+nonce+'">').replace(/<\/body><\/html>$/,script(verify)+'</body></html>');
  const file=path.join(dir,'suite.html');fs.writeFileSync(file,source);
  const result=spawnSync(chrome,['--headless','--enable-logging=stderr','--disable-gpu','--no-first-run','--disable-extensions','--disable-background-networking','--user-data-dir='+path.join(dir,'profile'),'--dump-dom','--virtual-time-budget=1800','file://'+file],{encoding:'utf8',timeout:20000,maxBuffer:2*1024*1024});
  assert.equal(result.status,0,result.stderr);
  const raw=result.stdout.match(/data-browser-result="([^"]+)"/);
  assert.ok(raw,'Browser did not complete: '+result.stderr);
  const actual=JSON.parse(raw[1].replace(/&quot;/g,'"').replace(/&amp;/g,'&'));
  assert.deepEqual(actual,{ready:['serial','tuya'],serialSaved:'serial',tuyaSaved:'tuya',serialHost:'received',tuyaHost:'received',sameDocument:true,color:'rgb(12, 34, 56)',theme:'vscode-dark'},result.stderr);
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
