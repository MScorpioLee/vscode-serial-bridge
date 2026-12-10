'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createRequire}=require('node:module');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {promisify}=require('node:util');
const {execFileSync}=require('node:child_process');
const extensionFile=path.resolve(__dirname,'../src/extension.js'),nativeRequire=createRequire(extensionFile);
function fixture({saved={},authority,sshConfig='',directory='~/.local/share/serialbridge',explicitDirectory=false,jlinks=[],probes=[],serialBridge}={}){
 const state=new Map(Object.entries(saved)),workers=[],handlers={},commands=new Map(),clipboard=[];let processCalls=0;
 class FakeBridge extends EventEmitter{
  constructor(options){super();this.options=options;this.phase='idle';this.generation=0;workers.push(this);}
  snapshot(){return {phase:this.phase,message:'',rxBytes:0,txBytes:0,local:this.local,remote:this.remote};}
  async start(config){this.config=config;this.phase='connected';this.emit('snapshot');}
  async stop(){this.phase='idle';this.emit('snapshot');}
 }
 const disposable={dispose(){}};
 function createView(){
  let receive,close;
  const posted=[];
  const webview={options:{},html:'',postMessage(message){posted.push(message);},onDidReceiveMessage(handler){receive=handler;return disposable;}};
  return {webview,posted,reveal(){},onDidDispose(handler){close=handler;},send:message=>receive(message),close:()=>close()};
 }
 const execFile=()=>{throw Error('Use promisified fake execFile');};
 execFile[promisify.custom]=async(exe,args)=>{processCalls++;return {stdout:JSON.stringify(args.includes('--list')?[{device:'/dev/cu.fixture',label:'Test serial',vid:1234}]:args.some(x=>x.endsWith('list_jlinks.py'))?jlinks:probes),stderr:''};};
 const vscode={workspace:{workspaceFolders:authority?[{uri:{scheme:'vscode-remote',authority}}]:[],getConfiguration:()=>({get:key=>key==='remoteDirectory'?directory:'~/.local/share/serialbridge/venv/bin/python3',inspect:key=>key==='remoteDirectory'?{defaultValue:'~/.local/share/serialbridge',globalValue:explicitDirectory?directory:undefined}:undefined})},window:{createOutputChannel:()=>({appendLine(){},dispose(){}}),createStatusBarItem:()=>({show(){},dispose(){}}),registerWebviewViewProvider:(id,provider)=>{handlers.provider=provider;return disposable;}},commands:{registerCommand:(id,handler)=>{commands.set(id,handler);return disposable;}},StatusBarAlignment:{Left:1},env:{clipboard:{writeText:async text=>clipboard.push(text)}}};
 vscode.ViewColumn={One:1};
 vscode.window.createWebviewPanel=()=>{handlers.editor=createView();return handlers.editor;};
 const mod={exports:{}};
 const requireForTest=name=>{
  if(name==='vscode')return vscode;
  if(name==='node:fs')return {...fs,readFileSync:(file,...args)=>String(file).endsWith('/.ssh/config')?sshConfig:fs.readFileSync(file,...args)};
  if(name==='node:os')return {homedir:()=>'/home/test-user'};
  if(name==='node:child_process')return {execFile};
  if(name==='./bridge')return {...nativeRequire(name),Bridge:serialBridge||FakeBridge};
  if(name==='./probe')return {ProbeBridge:FakeBridge};
  if(name==='./tcp')return {TcpBridge:class extends FakeBridge{constructor(options){super(options);this.isTcp=true;}}};
  if(name==='./local_flash')return {LocalFlashBridge:class extends FakeBridge{constructor(options){super(options);this.isLocalFlash=true;}}};
  if(name==='./jlink')return {JLinkBridge:class extends FakeBridge{constructor(options){super(options);this.isJLink=true;}}};
  return nativeRequire(name);
 };
 vm.runInNewContext(fs.readFileSync(extensionFile,'utf8'),{require:requireForTest,module:mod,exports:mod.exports,Buffer,console,setInterval:()=>({unref(){}}),clearInterval, setTimeout,clearTimeout},{filename:extensionFile});
 const context={extensionPath:path.dirname(path.dirname(extensionFile)),extensionUri:{},subscriptions:[],workspaceState:{get:(key,fallback)=>state.has(key)?state.get(key):fallback,update:async(key,value)=>state.set(key,value)}};
 const api=mod.exports.activate(context);
 const openSidebar=()=>{const view=createView();handlers.provider.resolveWebviewView(view);return view;};
 const sidebar=openSidebar();handlers.message=sidebar.send;
 return {api,state,workers,handlers,vscode,clipboard,commands,openSidebar,sidebar,get processCalls(){return processCalls;}};
}
const configOf=f=>f.api.snapshot().mappings[0].config;
test('TCP channels start without USB enumeration or an applicable serial runtime directory',async()=>{
 const config={kind:'tcp',target:'ssh',host:'ssh-target',name:'lanWeb',targetHost:'192.0.2.10',targetPort:80,remotePort:19080};
 const f=fixture({saved:{mappings:[{id:'network',config}]},directory:'invalid directory',explicitDirectory:true});
 const row=f.api.snapshot().mappings[0];
 await f.handlers.message({command:'start',mappingId:row.id,session:row.session,config});
 assert.equal(f.workers.at(-1).isTcp,true);
 assert.equal(f.workers.at(-1).phase,'connected');
 assert.equal(f.workers.at(-1).config.targetHost,'192.0.2.10');
 assert.equal(f.processCalls,0);
 await f.api.stop();
});
test('new installs use generic defaults and current SSH workspace alias first',async()=>{
 const f=fixture({authority:'ssh-remote+workspace-target',sshConfig:'Host ssh-target backup-target\n  HostName example.invalid\nHost *\n'});
 const c=configOf(f);assert.equal(c.host,'workspace-target');assert.equal(c.name,'ttyBoard');assert.equal(c.baud,115200);assert.equal(c.allowRemoteBaud,false);assert.equal(c.remoteDirectory,'~/.local/share/serialbridge');assert.equal(c.device,'');assert.deepEqual(Array.from(f.api.snapshot().hosts),['workspace-target','ssh-target','backup-target']);assert.equal(f.processCalls,0);assert.ok(f.workers.every(x=>x.phase==='idle'));await f.api.stop();
});
test('without a remote workspace first safe SSH alias wins, with empty fallback',()=>{
 const a=fixture({sshConfig:'Host * !excluded\nHost ssh-target secondary # comment-not-an-alias\nHost -bad\n'});assert.equal(configOf(a).host,'ssh-target');assert.deepEqual(Array.from(a.api.snapshot().hosts),['ssh-target','secondary']);const b=fixture();assert.equal(configOf(b).host,'');assert.equal(b.api.snapshot().hosts.length,0);
});
test('saved 0.2.0 mappings keep host name baud and legacy log directory',()=>{
 const saved={mappings:[{id:'existing',config:{kind:'serial',device:'/dev/cu.fixture',host:'ssh-target',name:'ttyT3',baud:460800,dataBits:8,stopBits:1,parity:'none',flowControl:'none'}},{id:'probe',config:{kind:'probe',host:'ssh-target',probeUID:'FAKE_PROBE_001',remotePort:5555}}],selectedId:'existing'};
 const f=fixture({saved,authority:'ssh-remote+different-target'});const c=configOf(f);assert.equal(c.host,'ssh-target');assert.equal(c.name,'ttyT3');assert.equal(c.baud,460800);assert.equal(c.allowRemoteBaud,false);assert.equal(c.device,'/dev/cu.fixture');assert.equal(c.remoteDirectory,'/workspace/.serial-logs');assert.equal(f.api.snapshot().mappings[1].config.remoteDirectory,'/workspace/.serial-logs');assert.equal(f.api.snapshot().selectedId,'existing');assert.equal(f.processCalls,0);
});
test('legacy single config migrates without changing established connection parameters',()=>{
 const f=fixture({saved:{config:{host:'ssh-target',name:'ttyExisting',baud:460800,device:'/dev/cu.fixture'}},directory:'~/.local/share/serialbridge-new'});const c=configOf(f);assert.equal(c.host,'ssh-target');assert.equal(c.name,'ttyExisting');assert.equal(c.baud,460800);assert.equal(c.remoteDirectory,'/workspace/.serial-logs');
});
test('previous custom directories survive reload and new channels use machine setting',async()=>{
 const f=fixture({saved:{mappings:[{id:'existing',config:{host:'ssh-target',name:'ttyExisting',baud:460800,remoteDirectory:'/srv/own logs'}}]},directory:'~/.local/share/new-runtime',sshConfig:'Host ssh-target'});assert.equal(configOf(f).remoteDirectory,'/srv/own logs');await f.handlers.message({command:'add'});const added=f.api.snapshot().mappings[1].config;assert.equal(added.name,'ttyBoard');assert.equal(added.baud,115200);assert.equal(added.remoteDirectory,'~/.local/share/new-runtime');await f.handlers.message({command:'add'});assert.equal(f.api.snapshot().mappings[2].config.name,'ttyBoard2');
});
test('hidden runtime directory cannot be overwritten by a stale webview config',async()=>{
 const f=fixture({saved:{mappings:[{id:'existing',config:{kind:'serial',device:'/dev/cu.fixture',host:'ssh-target',name:'ttyExisting',baud:460800,dataBits:8,stopBits:1,parity:'none',flowControl:'none',remoteDirectory:'/srv/own logs'}}]}});await f.handlers.message({command:'refresh'});const row=f.api.snapshot().mappings[0];const {remoteDirectory,...webviewConfig}=row.config;await f.handlers.message({command:'start',mappingId:row.id,session:row.session,config:webviewConfig});assert.equal(f.workers.at(-1).config.remoteDirectory,'/srv/own logs');assert.equal(f.workers.at(-1).config.baud,460800);await f.api.stop();
});
test('explicit machine directory setting applies on manual start, without auto start',async()=>{
 const f=fixture({saved:{mappings:[{id:'existing',config:{kind:'serial',device:'/dev/cu.fixture',host:'ssh-target',name:'ttyExisting',baud:460800,dataBits:8,stopBits:1,parity:'none',flowControl:'none'}}]},directory:'~/custom runtime',explicitDirectory:true});assert.equal(configOf(f).remoteDirectory,'/workspace/.serial-logs');await f.handlers.message({command:'refresh'});const row=f.api.snapshot().mappings[0];await f.handlers.message({command:'start',mappingId:row.id,session:row.session,config:row.config});assert.equal(f.workers.at(-1).config.remoteDirectory,'~/custom runtime');await f.api.stop();
});

test('an invalid NAS directory leaves local workspace activation and serial start available',async()=>{
 const config={target:'local',kind:'serial',device:'/dev/cu.fixture',host:'ssh-target',name:'ttyBoard',baud:115200,dataBits:8,stopBits:1,parity:'none',flowControl:'none'};
 const f=fixture({saved:{mappings:[{id:'local',config}]},directory:'relative/nas-folder',explicitDirectory:true});
 assert.equal(f.api.snapshot().mappings[0].config.target,'local');assert.equal(f.processCalls,0);
 await f.sidebar.send({command:'refresh'});
 let row=f.api.snapshot().mappings[0];
 await f.sidebar.send({command:'start',mappingId:row.id,session:row.session,config});
 row=f.api.snapshot().mappings[0];assert.equal(row.phase,'connected');
 await f.sidebar.send({command:'stop',mappingId:row.id,session:row.session});
 row=f.api.snapshot().mappings[0];
 await f.sidebar.send({command:'start',mappingId:row.id,session:row.session,config:{...config,target:'ssh'}});
 assert.equal(f.api.snapshot().mappings[0].phase,'idle');
 assert.match(f.sidebar.posted.at(-1).message,/远端运行目录/);
});

test('copy only succeeds while the matching channel session is connected',async()=>{
 const f=fixture({saved:{mappings:[{id:'probe',config:{kind:'probe',target:'local',probeUID:'DAP1'}}]},probes:[{uid:'DAP1'}]});
 await f.sidebar.send({command:'refresh'});let row=f.api.snapshot().mappings[0];
 await f.sidebar.send({command:'start',mappingId:row.id,session:row.session,config:row.config});
 f.workers.at(-1).local={endpoint:'remote:127.0.0.1:23456'};
 row=f.api.snapshot().mappings[0];const oldSession=row.session;
 const request=(command,session)=>f.sidebar.send({command,mappingId:row.id,session});
 await request('copyPort',oldSession);assert.deepEqual(f.clipboard,['remote:127.0.0.1:23456']);
 await request('stop',oldSession);row=f.api.snapshot().mappings[0];assert.notEqual(row.session,oldSession);
 await request('copyPort',oldSession);await request('copyPort',row.session);
 assert.equal(f.clipboard.length,1);
});
test('serial remote directory is shell quoted as one literal argument',()=>{
 const {remoteCommand,validateConfig}=require('../src/bridge');const directory="~/serial logs/it's $(printf unsafe)";const config={device:'/dev/cu.fixture',host:'ssh-target',name:'ttyBoard',baud:115200,dataBits:8,stopBits:1,parity:'none',flowControl:'none',remoteDirectory:directory};const source='import json,sys; print(json.dumps(sys.argv[1:]))';const command=remoteCommand(source,validateConfig(config));const args=JSON.parse(execFileSync('/bin/sh',['-c',command],{encoding:'utf8'}));assert.equal(args[args.indexOf('--directory')+1],directory);assert.equal(args[args.indexOf('--name')+1],'ttyBoard');assert.throws(()=>validateConfig({...config,remoteDirectory:'/tmp/bad\npath'}));
});
test('public manifest and empty UI defaults are portable',()=>{
 const manifest=require('../package.json');assert.equal(manifest.repository.url,'https://github.com/MScorpioLee/vscode-serial-bridge.git');assert.equal(manifest.contributes.configuration.properties['serialBridge.remoteDirectory'].default,'~/.local/share/serialbridge');const markup=require('../src/panel').html({},{});assert.match(markup,/host:'',name:'ttyBoard',baud:115200/);assert.ok(markup.includes('芯片烧录和调试由远端工具操作'));assert.match(markup,/<option value="">选择 SSH 主机/);assert.match(markup,/id="name" value="ttyBoard"/);
});
test('J-Link uses its own device enumeration and shared Python runtime without auto starting',async()=>{
 const f=fixture({saved:{mappings:[{id:'j',config:{kind:'jlink',host:'nas-dev',probeUID:'123456789',remotePort:19020,remoteDirectory:'~/bridge'}}]},jlinks:[{uid:'123456789',label:'J-Link EDU'}],probes:[{uid:'DAP1'}]});assert.equal(f.processCalls,0);await f.handlers.message({command:'refresh'});assert.equal(f.api.snapshot().jlinks[0].uid,'123456789');const row=f.api.snapshot().mappings[0];await f.handlers.message({command:'start',mappingId:row.id,session:row.session,config:row.config});assert.equal(f.workers.at(-1).isJLink,true);assert.deepEqual(Object.keys(f.workers.at(-1).options).sort(),['python','root']);assert.equal(f.workers.at(-1).options.python,'/home/test-user/.local/share/serialbridge/venv/bin/python3');assert.equal(f.workers.at(-1).config.probeUID,'123456789');assert.equal(f.api.snapshot().mappings[0].phase,'connected');await f.api.stop();
});
test('J-Link cannot start by borrowing an ID from the CMSIS-DAP enumeration',async()=>{
 const f=fixture({saved:{mappings:[{id:'j',config:{kind:'jlink',host:'nas-dev',probeUID:'123456789',remotePort:19020}}]},probes:[{uid:'123456789'}]});await f.handlers.message({command:'refresh'});const row=f.api.snapshot().mappings[0];await f.handlers.message({command:'start',mappingId:row.id,session:row.session,config:row.config});assert.equal(f.api.snapshot().mappings[0].phase,'idle');assert.equal(f.workers.filter(x=>x.config).length,0);await f.api.stop();
});

test('local flash uses selected physical driver without starting firmware operations on activation',async()=>{
 const f=fixture({saved:{mappings:[{id:'f',config:{kind:'flash',probeDriver:'jlink',host:'nas-dev',probeUID:'123456789'}}]},jlinks:[{uid:'123456789'}],probes:[{uid:'DAP1'}]});assert.equal(f.processCalls,0);assert.equal(configOf(f).remotePort,5566);await f.handlers.message({command:'refresh'});const row=f.api.snapshot().mappings[0];await f.handlers.message({command:'start',mappingId:row.id,session:row.session,config:row.config});assert.equal(f.workers.at(-1).isLocalFlash,true);assert.equal(f.workers.at(-1).config.probeDriver,'jlink');await f.api.stop();
});

test('local flash invocation copies literal remote paths without placing the capability in a command',async()=>{
 const f=fixture({saved:{mappings:[{id:'f',config:{kind:'flash',probeDriver:'cmsisdap',host:'nas-dev',probeUID:'DAP1',remotePort:5566}}]},probes:[{uid:'DAP1'}]});await f.handlers.message({command:'refresh'});let row=f.api.snapshot().mappings[0];await f.handlers.message({command:'start',mappingId:row.id,session:row.session,config:row.config});const client="/runtime/it's $(printf unsafe)/flash.py";f.workers.at(-1).remote={client,status:'/runtime/status.json',endpoint:'flash:127.0.0.1:5566'};row=f.api.snapshot().mappings[0];await f.handlers.message({command:'copyPort',mappingId:row.id,session:row.session});const command=f.clipboard[0];const replacement="python3 -c 'import json,sys; print(json.dumps(sys.argv[1:]))' ";const args=JSON.parse(execFileSync('/bin/sh',['-c',command.replace(/^python3 /,replacement)],{encoding:'utf8'}));assert.deepEqual(args,[client,'--status','/runtime/status.json']);await f.api.stop();
});

test('monitor options save and reopen independently in the sidebar and editor without controlling mappings',async()=>{
 const f=fixture();
 const idsBefore=f.api.snapshot().mappings.map(({id,phase})=>({id,phase}));
 await f.sidebar.send({command:'saveMonitor',preferences:{open:true,layout:'rows',order:[1,0,2,3],ratios:{rows:{x:50,y:67}},panes:[{binding:'default'},{binding:''}]}});
 f.commands.get('serialBridge.open')();
 const editor=f.handlers.editor;
 assert.match(editor.webview.html,/const monitorState = saved.monitor \|\| \{\};/);
 await editor.send({command:'saveMonitor',preferences:{open:true,layout:'grid',order:[3,0,1,2],ratios:{grid:{x:60,y:45}},panes:[{binding:'default'}]}});
 const sidebar=f.state.get('serialBridge.monitor.sidebar'),savedEditor=f.state.get('serialBridge.monitor.editor');
 assert.equal(sidebar.layout,'rows');assert.equal(sidebar.ratios.rows.y,67);assert.equal(sidebar.panes[1].binding,'');
 assert.equal(savedEditor.layout,'grid');assert.equal(savedEditor.ratios.grid.x,60);assert.deepEqual(savedEditor.order,[3,0,1,2]);
 editor.close();f.commands.get('serialBridge.open')();
 assert.ok(f.handlers.editor.webview.html.includes('const monitorState = saved.monitor || '+JSON.stringify(savedEditor)));
 f.sidebar.close();
 assert.ok(f.openSidebar().webview.html.includes('const monitorState = saved.monitor || '+JSON.stringify(sidebar)));
 assert.deepEqual(f.api.snapshot().mappings.map(({id,phase})=>({id,phase})),idsBefore);
 assert.equal(f.api.snapshot().selectedId,'default');assert.equal(f.processCalls,0);assert.equal(f.workers.length,1);
});

test('monitor persistence strips non-layout fields, keeps missing bindings and caps all stored values',async()=>{
 const key='serialBridge.monitor.sidebar';
 const f=fixture({saved:{[key]:{panes:[{binding:'removed-mapping'}]}}});
 await f.sidebar.send({command:'saveMonitor',mappingId:'bad',session:'bad',preferences:{
  open:1,layout:'unknown',order:[0,0,2,3],ratios:{columns:{x:Infinity,y:999},grid:{x:25,y:75}},
  panes:[{binding:'removed-mapping',search:'query'},{binding:'invented-id'},{binding:'x'.repeat(1000)},{binding:'default',log:'payload'},{binding:'default'}],
  log:'serial data',send:'sender draft',
 }});
 assert.deepEqual(f.state.get(key),{
  open:false,layout:'columns',order:[0,1,2,3],ratios:{columns:{x:50,y:50},rows:{x:50,y:50},grid:{x:25,y:75}},
  panes:[{binding:'removed-mapping'},{},{},{binding:'default'}],
 });
});

test('an added mapping is offered for selection only to its originating view',async()=>{
 const f=fixture();
 f.commands.get('serialBridge.open')();
 const editor=f.handlers.editor;
 await editor.send({command:'add'});
 const added=f.api.snapshot().mappings.at(-1).id;
 assert.equal(editor.posted.at(-1).addedId,added);
 assert.equal(f.sidebar.posted.at(-1).addedId,undefined);
 assert.equal(f.sidebar.posted.at(-1).mappings.at(-1).id,added);
});

function serialFixture(t){
 const {Bridge,LineReader}=require('../src/bridge');
 const children=[];
 class SerialBridge extends Bridge{
  constructor(options){
   super({...options,remoteSource:'pass',spawn:exe=>{
    const child=new EventEmitter();
    child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();
    child.incoming=[];
    const reader=new LineReader(message=>child.incoming.push(message));
    child.stdin.on('data',data=>reader.push(data));
    child.kill=()=>child.emit('close',0);
    child.stdin.on('finish',()=>setImmediate(child.kill));
    child.send=message=>child.stdout.write(JSON.stringify(message)+'\n');
    const ready=exe==='/usr/bin/ssh'?{type:'ready',port:'/tmp/fixture',log:'/tmp/log',status:'/tmp/status'}:{type:'ready'};
    children.push(child);setImmediate(()=>child.send(ready));return child;
   }});
  }
 }
 const f=fixture({serialBridge:SerialBridge,sshConfig:'Host preview-host'});
 t.after(()=>f.api.stop());
 async function start(){
  await f.handlers.message({command:'refresh'});
  const target=f.api.snapshot().mappings[0];
  await f.handlers.message({command:'start',mappingId:target.id,session:target.session,config:target.config});
  const row=f.api.snapshot().mappings[0];assert.equal(row.phase,'connected');
  return {row,remote:children.at(-2),local:children.at(-1)};
 }
 return {api:f.api,sidebar:f.sidebar,start};
}

async function until(check){
 const deadline=Date.now()+2000;
 while(!check()&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));
 assert.ok(check(),'timed out waiting for the preview timer');
}

test('throwing and rejecting serial observers cannot stop forwarding and peers receive with all views closed',async t=>{
 const f=serialFixture(t);
 const {local,remote}=await f.start();
 f.sidebar.close();
 let throws=0,rejections=0;
 const failed=f.api.subscribeData(()=>{throws++;throw Error('observer failed');});
 const rejected=f.api.subscribeData(async()=>{rejections++;throw Error('observer rejected');});
 const received=[];
 const good=f.api.subscribeData(frame=>received.push(frame));
 const payload=Buffer.from('first sample').toString('base64');
 local.send({type:'rx',data:payload});
 assert.ok(remote.incoming.some(item=>item.type==='rx'&&item.data===payload));
 assert.deepEqual([throws,rejections,received.length],[0,0,0]);
 await until(()=>throws===1&&rejections===1&&received.length===1);
 assert.equal(received[0].data,payload);
 assert.equal(f.api.snapshot().mappings[0].phase,'connected');

 good.dispose();
 const next=Buffer.from('still forwarding').toString('base64');
 local.send({type:'tx',data:next});
 await until(()=>throws===2&&rejections===2);
 assert.equal(received.length,1);
 assert.ok(remote.incoming.some(item=>item.type==='tx'&&item.data===next));
 assert.equal(f.api.snapshot().mappings[0].phase,'connected');
 failed.dispose();rejected.dispose();
});

test('a blocked observer gets bounded fresh preview and drops old-session frames while other observers continue',async t=>{
 const f=serialFixture(t);
 const first=await f.start();
 let release;
 const gate=new Promise(resolve=>{release=resolve;});
 const slow=[],fast=[];
 const slowSubscription=f.api.subscribeData(frame=>{slow.push(frame);if(slow.length===1)return gate;});
 const fastSubscription=f.api.subscribeData(frame=>fast.push(frame));
 t.after(()=>{release();slowSubscription.dispose();fastSubscription.dispose();});
 first.local.send({type:'rx',data:Buffer.from('first').toString('base64')});
 first.local.send({type:'tx',data:Buffer.from('obsolete').toString('base64')});
 await until(()=>slow.length===1&&fast.length===2);
 await f.api.stop();
 const next=await f.start();
 for(let i=0;i<300;i++)next.local.send({type:'rx',data:'eA=='});
 await until(()=>fast.some(frame=>frame.session===next.row.session&&frame.type==='rx'));
 assert.equal(slow.length,1);assert.notEqual(first.row.session,next.row.session);
 assert.equal(next.remote.incoming.filter(item=>item.type==='rx').length,300);
 release();
 await until(()=>slow.some(frame=>frame.session===next.row.session&&frame.type==='rx'));
 assert.equal(slow.filter(frame=>frame.session===first.row.session).length,1);
 assert.ok(slow.some(frame=>frame.type==='dropped'&&frame.session===next.row.session));
 assert.equal(Buffer.from(slow.at(-1).data,'base64').length,256);
 assert.equal(f.api.snapshot().mappings[0].phase,'connected');
});
