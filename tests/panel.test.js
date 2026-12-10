'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const {html}=require('../src/panel');

// VS Code owns the outer webview; execute its actual inline script against DOM event boundaries.
function panel(initialState={},monitorPrefs={},options={}){
 const source=html({},{},monitorPrefs,options),nodes=new Map(),sent=[],paints=[];let receive,state;
 for(const match of source.matchAll(/\bid="([^"]+)"/g)){
  const handlers=new Map();
  nodes.set(match[1],{
   id:match[1],value:'',checked:false,disabled:false,hidden:false,scrollTop:0,scrollHeight:100,
   dataset:{},style:{},attributes:{},children:[],classList:{toggle(){}},
   appendChild(child){this.children=this.children.filter(node=>node!==child);this.children.push(child);},
   replaceChildren(){this.children=[];},setAttribute(name,value){this.attributes[name]=value;},
   getBoundingClientRect:()=>({left:10,top:20,width:410,height:410}),
   setPointerCapture(pointerId){this.capturedPointer=pointerId;},focus(){},reportValidity:()=>true,
   addEventListener:(name,handler)=>handlers.set(name,handler),fire:(name,event={})=>handlers.get(name)?.(event),
  });
 }
 function createTextNode(initial){
  let data=initial;
  return {paints:0,get data(){return data;},set data(value){data=value;this.paints++;},get length(){return data.length;}};
 }
 const document={getElementById:id=>nodes.get(id),createTextNode,createElement:()=>({}),activeElement:null};
 vm.runInNewContext(source.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1],{
  document,window:{addEventListener:(name,handler)=>{if(name==='message')receive=handler;}},
  acquireVsCodeApi:()=>({getState:()=>initialState,setState:s=>{state=JSON.parse(JSON.stringify(s));},postMessage:m=>sent.push(JSON.parse(JSON.stringify(m)))}),
  requestAnimationFrame:callback=>{paints.push(callback);return paints.length;},TextDecoder,Uint8Array,atob,
 });
 const snapshot=(session='current',phase='connected',extra={})=>receive({data:{type:'snapshot',selectedId:'a',devices:[{device:'/dev/mock'}],hosts:['host'],probes:[],mappings:[{id:'a',session,phase,config:{device:'/dev/mock',host:'host',name:'ttyMock',kind:'serial'},message:phase,...extra}]}});
 const textNode=id=>nodes.get(id).children[0];
 return {nodes,sent,snapshot,receive:message=>receive({data:message}),paint:()=>{while(paints.length)paints.shift()();},
  log:(id='log')=>textNode(id).data,paintCount:(id='log')=>textNode(id).paints,state:()=>state};
}
test('embedded toolbar has one device scan action and retains native start and monitor controls',()=>{
 const markup=html({}, {}, {}, {embedded:true});
 assert.equal((markup.match(/id="refreshAll"/g)||[]).length,1);
 assert.equal((markup.match(/id="refresh"/g)||[]).length,0,'no duplicate USB refresh button in the embedded device card');
 assert.match(markup,/扫描设备/);
 assert.doesNotMatch(markup,/<div class="brand-icon"/);
 const p=panel({}, {}, {embedded:true});p.snapshot('fixture','idle');
 p.nodes.get('refreshAll').fire('click');
 assert.equal(p.sent.filter(message=>message.command==='refresh').length,1);
 p.nodes.get('configuration').fire('submit',{preventDefault(){}});
 assert.equal(p.sent.filter(message=>message.command==='start').length,1);
 p.nodes.get('toggleMonitor').fire('click');
 assert.equal(p.nodes.get('monitor').hidden,false);
});
test('embedded connection row exposes one relevant start or stop action',()=>{
 const p=panel({}, {}, {embedded:true});p.snapshot('fixture','idle');
 assert.equal(p.nodes.get('start').hidden,false);assert.equal(p.nodes.get('stop').hidden,true);
 p.nodes.get('configuration').fire('submit',{preventDefault(){}});
 assert.equal(p.nodes.get('start').hidden,true);assert.equal(p.nodes.get('stop').hidden,false);
 p.snapshot('fixture','connected');
 assert.equal(p.nodes.get('start').hidden,true);assert.equal(p.nodes.get('stop').hidden,false);
 p.snapshot('fixture','idle');
 assert.equal(p.nodes.get('start').hidden,false);assert.equal(p.nodes.get('stop').hidden,true);
});
function tcpSnapshot(p,phase='idle',extra={}){
 p.receive({type:'snapshot',selectedId:'tcp',devices:[],hosts:['nas'],probes:[],jlinks:[],mappings:[{id:'tcp',session:'tcp-session',phase,message:'隧道状态',config:{kind:'tcp',target:'ssh',host:'nas',name:'lanWeb',targetHost:'192.168.1.20',targetPort:80,remotePort:19080},...extra}]});
}
test('TCP channel starts without a local USB device and sends its explicit LAN target',()=>{
 const p=panel({}, {}, {embedded:true});tcpSnapshot(p);
 assert.equal(p.nodes.get('targetHost').value,'192.168.1.20');
 assert.equal(p.nodes.get('targetPort').value,'80');assert.equal(p.nodes.get('probePort').value,'19080');
 assert.equal(p.nodes.get('serialLocal').disabled,true);assert.equal(p.nodes.get('probeLocal').disabled,true);
 assert.equal(p.nodes.get('start').disabled,false);assert.equal(p.nodes.get('start').textContent,'建立 TCP 映射');
 assert.equal(p.nodes.get('sender').hidden,true);assert.equal(p.nodes.get('counters').hidden,true);
 assert.equal(p.nodes.get('refreshAll').hidden,true,'USB scan is unrelated to a LAN-only channel');
 assert.equal(p.nodes.get('openLog').hidden,true);assert.equal(p.nodes.get('toggleMonitor').hidden,true);
 p.nodes.get('configuration').fire('submit',{preventDefault(){}});
 const start=p.sent.find(message=>message.command==='start');
 assert.equal(start.mappingId,'tcp');
 assert.deepEqual([start.config.kind,start.config.target,start.config.host,start.config.targetHost,start.config.targetPort,start.config.remotePort],['tcp','ssh','nas','192.168.1.20',80,19080]);
 assert.equal(p.nodes.get('stop').textContent,'停止 TCP 映射');
});
test('TCP endpoints are copyable only during the current live tunnel and never accept UART sends',()=>{
 const p=panel();tcpSnapshot(p,'connected',{remote:{endpoint:'127.0.0.1:19080',target:'192.168.1.20:80'}});
 assert.equal(p.nodes.get('copyPort').textContent,'复制远端地址');assert.equal(p.nodes.get('copyPort').disabled,false);
 assert.equal(p.nodes.get('remotePort').textContent,'127.0.0.1:19080');
 p.nodes.get('sendText').value='do-not-send';p.nodes.get('sendText').fire('keydown',{ctrlKey:true,key:'Enter',preventDefault(){}});
 p.nodes.get('openLog').fire('click');
 assert.equal(p.sent.filter(message=>['send','openLog'].includes(message.command)).length,0);
 p.receive({type:'dataBatch',frames:[{id:'tcp',session:'tcp-session',type:'rx',data:Buffer.from('not UART payload').toString('base64')}],dropped:[]});p.paint();
 assert.doesNotMatch(p.log(),/not UART payload/);assert.doesNotMatch(p.log(),/串口会话已连接/);
 p.nodes.get('stop').fire('click');assert.equal(p.nodes.get('copyPort').disabled,true);
});
test('TCP validates its target fields and changing back to UART restores ordinary serial controls',()=>{
 const p=panel();tcpSnapshot(p);
 change(p,'targetHost','http://192.168.1.20/path','input');assert.equal(p.nodes.get('start').disabled,true);
 change(p,'targetHost','[2001:db8::1]','input');assert.equal(p.nodes.get('start').disabled,false);
 change(p,'targetPort','0','input');assert.equal(p.nodes.get('start').disabled,true);
 change(p,'targetPort','443','input');
 change(p,'kind','serial','input');
 assert.equal(p.nodes.get('tcpLocal').hidden,true);assert.equal(p.nodes.get('serialLocal').hidden,false);
 assert.equal(p.nodes.get('sender').hidden,false);assert.equal(p.nodes.get('toggleMonitor').hidden,false);
 assert.equal(p.nodes.get('refreshAll').hidden,false);
 assert.equal(p.nodes.get('start').disabled,true,'UART still requires an enumerated physical serial device');
});
test('UART monitor selectors exclude TCP and selecting a TCP channel exits monitor mode',()=>{
 const p=panel();
 const uart={id:'uart',session:'u',phase:'connected',config:{kind:'serial',device:'/dev/mock',host:'nas',name:'UART'}};
 const tcp={id:'tcp',session:'t',phase:'connected',config:{kind:'tcp',target:'ssh',host:'nas',name:'web',targetHost:'192.168.1.20',targetPort:80,remotePort:19080}};
 p.receive({type:'snapshot',selectedId:'uart',devices:[{device:'/dev/mock'}],hosts:['nas'],mappings:[uart,tcp]});
 p.nodes.get('toggleMonitor').fire('click');
 assert.ok(p.nodes.get('pane0Channel').children.some(option=>option.value==='uart'));
 assert.ok(!p.nodes.get('pane0Channel').children.some(option=>option.value==='tcp'));
 p.nodes.get('mapping').value='tcp';p.nodes.get('mapping').fire('change');
 assert.equal(p.nodes.get('monitor').hidden,true);assert.equal(p.nodes.get('configuration').hidden,false);
 assert.equal(p.nodes.get('sender').hidden,true);
});
test('restoring an open UART monitor on a saved TCP selection keeps TCP controls reachable',()=>{
 const p=panel({selectedId:'tcp',monitor:{open:true,layout:'grid',panes:[{binding:'uart-kept'}]}});
 tcpSnapshot(p);
 assert.equal(p.nodes.get('monitor').hidden,true);
 assert.equal(p.nodes.get('configuration').hidden,false);
 assert.equal(p.nodes.get('mappingLog').hidden,false);
 assert.equal(p.nodes.get('start').disabled,false);
 assert.equal(p.state().monitor.layout,'grid');
 assert.equal(p.state().monitor.panes[0].binding,'uart-kept');
 assert.ok(!p.sent.some(message=>['start','stop','stopAll','send'].includes(message.command)));
});
test('high frequency preview paints once per animation frame and ignores an old binding',()=>{
 const p=panel();p.snapshot();const before=p.paintCount();
 for(let i=0;i<100;i++)p.receive({type:'dataBatch',frames:[{id:'a',session:'current',type:'rx',data:Buffer.from('log').toString('base64')}],dropped:[]});
 assert.equal(p.paintCount(),before,'incoming packets must not force synchronous layout');
 p.paint();assert.equal(p.paintCount(),before+1);assert.match(p.log(),/log/);
 p.snapshot('replacement');
 p.receive({type:'dataBatch',frames:[{id:'a',session:'current',type:'rx',data:Buffer.from('STALE-BOARD').toString('base64')}],dropped:[]});
 p.paint();assert.doesNotMatch(p.log(),/STALE-BOARD/);
});
test('clicking stop immediately blocks button and keyboard sends before the host replies',()=>{
 const p=panel();p.snapshot();p.nodes.get('sendText').value='command';
 p.nodes.get('sendText').fire('input');p.nodes.get('stop').fire('click');
 assert.equal(p.nodes.get('send').disabled,true);
 p.nodes.get('sendText').fire('keydown',{ctrlKey:true,key:'Enter',preventDefault(){}});
 assert.equal(p.sent.filter(m=>m.command==='stop').length,1);
 assert.equal(p.sent.filter(m=>m.command==='send').length,0);
});
test('failed cleanup lets the user retry stop while keeping the retained device configuration locked',()=>{
 const p=panel();p.snapshot('current','error',{cleanupPending:true});
 assert.equal(p.nodes.get('stop').disabled,false);
 assert.equal(p.nodes.get('start').disabled,true);
 assert.equal(p.nodes.get('configFields').disabled,true);
 p.nodes.get('stop').fire('click');
 assert.equal(p.sent.filter(m=>m.command==='stop').length,1);
 p.snapshot('finished','idle',{cleanupPending:false});
 assert.equal(p.nodes.get('configFields').disabled,false);
 assert.equal(p.nodes.get('start').disabled,false);
});
function deviceSnapshot(p,kind='probe',remotePort=5555){p.receive({type:'snapshot',selectedId:'a',devices:[{device:'/dev/mock'}],hosts:['host'],probes:[{uid:'DAP1',label:'DAPLink'}],jlinks:[{uid:'123456789',label:'J-Link EDU'}],mappings:[{id:'a',session:'current',phase:'idle',config:{kind,probeUID:kind==='jlink'?'123456789':'DAP1',remotePort,host:'host'},message:'idle'}]});}
test('switching from CMSIS-DAP to J-Link chooses only J-Link identity and default port',()=>{
 const p=panel();deviceSnapshot(p);p.nodes.get('kind').value='jlink';p.nodes.get('kind').fire('input');assert.equal(p.nodes.get('probeUID').value,'123456789');assert.equal(p.nodes.get('probePort').value,'19020');assert.equal(p.nodes.get('start').disabled,false);assert.equal(p.nodes.get('sender').hidden,true);p.nodes.get('configuration').fire('submit',{preventDefault(){}});const start=p.sent.find(m=>m.command==='start');assert.equal(start.config.kind,'jlink');assert.equal(start.config.probeUID,'123456789');assert.equal(start.config.remotePort,19020);
});
test('switching probe kinds preserves an explicitly customized port and never sends UART data',()=>{
 const p=panel();deviceSnapshot(p,'probe',20001);p.nodes.get('kind').value='jlink';p.nodes.get('kind').fire('input');assert.equal(p.nodes.get('probePort').value,'20001');p.receive({type:'snapshot',selectedId:'a',jlinks:[{uid:'123456789'}],mappings:[{id:'a',session:'current',phase:'connected',config:{kind:'jlink',probeUID:'123456789',remotePort:20001,host:'host'},remote:{endpoint:'remote:127.0.0.1:20001'}}]});p.nodes.get('sendText').value='unsafe';p.nodes.get('sendText').fire('keydown',{ctrlKey:true,key:'Enter',preventDefault(){}});assert.equal(p.sent.filter(m=>m.command==='send').length,0);assert.equal(p.nodes.get('copyPort').disabled,false);assert.equal(p.nodes.get('remotePort').textContent,'remote:127.0.0.1:20001');
});
test('switching through the serial view restores the selected probe kind default instead of a different protocol port',()=>{
 const p=panel();deviceSnapshot(p,'jlink',19020);p.nodes.get('kind').value='serial';p.nodes.get('kind').fire('input');p.nodes.get('kind').value='probe';p.nodes.get('kind').fire('input');assert.equal(p.nodes.get('probeUID').value,'DAP1');assert.equal(p.nodes.get('probePort').value,'5555');
});
test('local flash chooses its driver identity and exposes a NAS invocation instead of UART controls',()=>{const p=panel();deviceSnapshot(p);p.nodes.get('kind').value='flash';p.nodes.get('kind').fire('input');assert.equal(p.nodes.get('probeUID').value,'DAP1');assert.equal(p.nodes.get('probePort').value,'5566');assert.equal(p.nodes.get('sender').hidden,true);assert.equal(p.nodes.get('flashDriverRow').hidden,false);p.nodes.get('flashDriver').value='jlink';p.nodes.get('flashDriver').fire('input');assert.equal(p.nodes.get('probeUID').value,'123456789');p.nodes.get('configuration').fire('submit',{preventDefault(){}});const sent=p.sent.find(x=>x.command==='start');assert.equal(sent.config.probeDriver,'jlink');assert.equal(sent.config.kind,'flash');p.receive({type:'snapshot',selectedId:'a',jlinks:[{uid:'123456789'}],mappings:[{id:'a',session:'now',phase:'connected',config:sent.config,remote:{endpoint:'flash:127.0.0.1:5566',client:'/runtime/flash.py',status:'/runtime/status.json',log:'/runtime/flash.log'}}]});assert.equal(p.nodes.get('openLog').disabled,false);assert.equal(p.nodes.get('copyPort').textContent,'复制调用命令');});
test('saved flash channels expose one local programming and debugging entry without migrating the binding',()=>{
 const p=panel();deviceSnapshot(p,'flash',5566);
 assert.match(p.nodes.get('localTitle').textContent,/本机/);
 assert.match(p.nodes.get('probeModeNote').textContent,/ELF/);
 assert.match(p.nodes.get('probeModeNote').textContent,/批量调试/);
 assert.match(p.nodes.get('emptyHint').textContent,/GDB.*Mac|Mac.*GDB/);
 assert.match(p.nodes.get('probeBoundaryNote').textContent,/不会自动烧录或调试/);
 assert.equal(p.nodes.get('sender').hidden,true);
 assert.equal(p.nodes.get('start').disabled,false);
 p.nodes.get('configuration').fire('submit',{preventDefault(){}});
 const message=p.sent.find(x=>x.command==='start');
 assert.equal(message.config.kind,'flash');
 assert.equal(message.config.remotePort,5566);
 assert.equal(message.config.probeUID,'DAP1');
 assert.equal(p.nodes.get('copyPort').textContent,'复制调用命令');
});
test('generic Cortex-M guidance selects each target from the NAS project while keeping the existing flash binding',()=>{
 const p=panel();deviceSnapshot(p,'flash',5566);
 assert.match(p.nodes.get('localTitle').textContent,/通用.*Cortex-M/);
 assert.match(p.nodes.get('probeModeNote').textContent,/--chip-config/);
 assert.match(p.nodes.get('probeModeNote').textContent,/芯片.*设备包/);
 assert.match(p.nodes.get('probeBoundaryNote').textContent,/F002.*预设/);
 assert.match(p.nodes.get('copyPort').title,/--chip-config/);
 p.nodes.get('configuration').fire('submit',{preventDefault(){}});
 const start=p.sent.find(x=>x.command==='start');
 assert.equal(start.config.kind,'flash');
 assert.equal(start.config.remotePort,5566);
 assert.equal(start.config.probeUID,'DAP1');
 assert.equal(p.sent.filter(x=>['flash','debug'].includes(x.command)).length,0);
});

test('serial defaults and temporary actual baud stay separate and pending changes block button and keyboard sends',()=>{
 const p=panel();p.snapshot('current','idle',{config:{kind:'serial',device:'/dev/mock',host:'host',name:'ttyMock',baud:460800,flowControl:'none'}});
 assert.equal(p.nodes.get('allowRemoteBaud').checked,false);
 p.nodes.get('allowRemoteBaud').checked=true;p.nodes.get('allowRemoteBaud').fire('input');
 p.nodes.get('configuration').fire('submit',{preventDefault(){}});
 const start=p.sent.find(x=>x.command==='start');assert.equal(start.config.allowRemoteBaud,true);assert.equal(start.config.baud,460800);
 p.snapshot('current','connected',{config:start.config,currentBaud:921600,baudChanging:true});
 assert.equal(p.nodes.get('baud').value,'460800');assert.match(p.nodes.get('currentBaud').value,/921600/);
 p.nodes.get('sendText').value='unsafe';p.nodes.get('sendText').fire('input');assert.equal(p.nodes.get('send').disabled,true);
 p.nodes.get('sendText').fire('keydown',{ctrlKey:true,key:'Enter',preventDefault(){}});assert.equal(p.sent.filter(x=>x.command==='send').length,0);
 p.snapshot('current','connected',{config:start.config,currentBaud:921600,baudChanging:false});
 assert.equal(p.nodes.get('send').disabled,false);assert.equal(p.nodes.get('baud').value,'460800');
});
test('remote baud permission is unavailable for hardware or software flow control without disabling ordinary mapping',()=>{
 const p=panel();p.snapshot('current','idle',{config:{kind:'serial',device:'/dev/mock',host:'host',name:'ttyMock',baud:460800,flowControl:'none'}});
 p.nodes.get('allowRemoteBaud').checked=true;p.nodes.get('allowRemoteBaud').fire('input');
 p.nodes.get('flowControl').value='hardware';p.nodes.get('flowControl').fire('input');
 assert.equal(p.nodes.get('allowRemoteBaud').checked,false);assert.equal(p.nodes.get('allowRemoteBaud').disabled,true);
 assert.match(p.nodes.get('baudControlNote').textContent,/无流控/);assert.equal(p.nodes.get('start').disabled,false);
 p.nodes.get('configuration').fire('submit',{preventDefault(){}});
 const config=p.sent.find(x=>x.command==='start').config;assert.equal(config.allowRemoteBaud,false);assert.equal(config.flowControl,'hardware');
});

test('local UART controls hide SSH and temporary remote baud and open the Mac log',()=>{
 const p=panel();p.snapshot('current','idle',{config:{kind:'serial',device:'/dev/mock',host:'',name:'board',baud:460800,allowRemoteBaud:true}});
 const get=id=>p.nodes.get(id);
 assert.equal(get('target').value,'ssh');assert.equal(get('start').disabled,true);
 change(p,'target','local','input');
 assert.equal(get('hostRow').hidden,true);assert.equal(get('host').disabled,true);
 assert.equal(get('allowRemoteBaudRow').hidden,true);assert.equal(get('allowRemoteBaud').checked,false);
 assert.equal(get('start').disabled,false);assert.match(get('start').textContent,/打开本机串口/);
 get('configuration').fire('submit',{preventDefault(){}});
 const start=p.sent.find(message=>message.command==='start');
 assert.deepEqual([start.config.target,start.config.baud,start.config.allowRemoteBaud],['local',460800,false]);
 p.snapshot('current','connected',{config:start.config,currentBaud:460800,local:{port:'/dev/mock',log:'/log/board.log'}});
 assert.equal(get('copyPort').textContent,'复制本机串口路径');assert.equal(get('remotePort').textContent,'/dev/mock');
 assert.equal(get('remoteLog').textContent,'/log/board.log');assert.equal(get('openLog').disabled,false);
 assert.equal(get('openLog').textContent,'打开本机日志');assert.match(get('currentBaud').value,/460800/);
 get('openLog').fire('click');assert.equal(p.sent.at(-1).command,'openLog');
});

test('direct probe and flash choices display Mac endpoints rather than SSH fields',()=>{
 const p=panel();deviceSnapshot(p,'flash',5566);
 change(p,'target','local','input');
 assert.equal(p.nodes.get('probeRemote').hidden,true);assert.equal(p.nodes.get('start').disabled,false);
 assert.match(p.nodes.get('remoteTitle').textContent,/本机烧录/);
 assert.match(p.nodes.get('routeNote').textContent,/本机|这台 Mac/);
 p.nodes.get('configuration').fire('submit',{preventDefault(){}});
 assert.equal(p.sent.find(message=>message.command==='start').config.target,'local');
});

test('stop disables endpoint copying immediately and leaves local UART historical logs available',()=>{
 const p=panel();
 const local={endpoint:'/dev/mock',log:'/local/board.log'};
 const config={kind:'serial',target:'local',device:'/dev/mock',name:'board'};
 p.snapshot('active','connected',{config,local});
 assert.equal(p.nodes.get('copyPort').disabled,false);
 p.nodes.get('stop').fire('click');
 assert.equal(p.nodes.get('copyPort').disabled,true);
 p.snapshot('stopped','idle',{config,local});
 assert.equal(p.nodes.get('copyPort').disabled,true);
 assert.equal(p.nodes.get('directEndpoint').value,'已失效');
 assert.equal(p.nodes.get('openLog').disabled,false);
 p.nodes.get('copyPort').fire('click');
 assert.ok(!p.sent.some(message=>message.command==='copyPort'));
 p.nodes.get('openLog').fire('click');
 assert.equal(p.sent.at(-1).command,'openLog');
});

function serial(id, overrides={}){
 return {id,session:'session-'+id,phase:'connected',config:{kind:'serial',name:'Board '+id,host:'nas',device:'/dev/'+id,baud:115200},currentBaud:460800,rxBytes:123,txBytes:14,...overrides};
}
function mappingSnapshot(p, mappings=[serial('a'),serial('b')], selectedId='a', addedId){
 p.receive({type:'snapshot',selectedId,mappings,addedId});
}
function frame(id,data,type='rx',session='session-'+id){
 return {id,session,type,data:Buffer.from(data).toString('base64')};
}
function dataBatch(p,frames,dropped=[]){p.receive({type:'dataBatch',frames,dropped});}
function change(p,id,value,event='change'){
 const element=p.nodes.get(id);element.value=value;element.fire(event);
}
function channelCommands(p){return p.sent.filter(m=>m.command!=='saveMonitor').map(m=>m.command);}

test('monitor shows two independent channel logs and keeps the selected mapping as the explicit send target',()=>{
 const p=panel();mappingSnapshot(p);
 dataBatch(p,[frame('b','b cached while hidden\n'),frame('a','a cached\n')]);
 p.nodes.get('toggleMonitor').fire('click');p.paint();
 assert.equal(p.nodes.get('configuration').hidden,true);
 assert.equal(p.nodes.get('pane0Channel').value,'a');assert.equal(p.nodes.get('pane1Channel').value,'b');
 assert.match(p.nodes.get('pane1Channel').children.find(option=>option.value==='b').textContent,/Board b · nas/);
 assert.match(p.nodes.get('pane1Rate').textContent,/460800/);
 assert.match(p.nodes.get('pane1Counts').textContent,/RX 123 B · TX 14 B/);
 assert.match(p.nodes.get('pane1Phase').textContent,/已连接/);
 const before=p.paintCount('pane0Log');
 for(let i=0;i<100;i++)dataBatch(p,[frame('a','a-live\n'),frame('b','<b-live>\n','tx')]);
 assert.equal(p.paintCount('pane0Log'),before);
 p.paint();assert.equal(p.paintCount('pane0Log'),before+1);
 assert.match(p.log('pane0Log'),/a cached[\s\S]*a-live/);assert.doesNotMatch(p.log('pane0Log'),/<b-live>/);
 assert.match(p.log('pane1Log'),/b cached while hidden[\s\S]*TX\] <b-live>/);
 change(p,'pane0Channel','b');p.paint();
 assert.match(p.log('pane0Log'),/<b-live>/);
 assert.match(p.nodes.get('sendTarget').textContent,/Board a · nas · \/dev\/a/);
 assert.deepEqual(channelCommands(p),['ready']);
 change(p,'sendText','deliberate send','input');p.nodes.get('send').fire('click');
 assert.equal(p.sent.at(-1).mappingId,'a');assert.equal(p.sent.at(-1).session,'session-a');
 assert.equal(p.sent.at(-1).text,'deliberate send');
});

test('panes sharing a channel have independent follow, literal search, and clear positions',()=>{
 const p=panel();mappingSnapshot(p);p.nodes.get('toggleMonitor').fire('click');
 change(p,'pane1Channel','a');p.paint();
 const paused=p.nodes.get('pane1Log');
 p.nodes.get('pane1Follow').checked=false;p.nodes.get('pane1Follow').fire('change');
 paused.scrollTop=27;paused.fire('scroll');
 dataBatch(p,[frame('a','first al'),frame('a','pha\nsecond beta\n')]);
 change(p,'pane0Search','ALPHA','input');p.paint();
 assert.match(p.log('pane0Log'),/first alpha/);assert.doesNotMatch(p.log('pane0Log'),/second beta/);
 assert.match(p.log('pane1Log'),/first alpha[\s\S]*second beta/);
 assert.equal(p.nodes.get('pane0Log').scrollTop,100);assert.equal(paused.scrollTop,27);
 p.nodes.get('pane0Clear').fire('click');p.paint();
 assert.equal(p.log('pane0Log'),'');assert.match(p.log('pane1Log'),/first alpha/);
 dataBatch(p,[frame('a','new alpha\n')]);p.paint();
 assert.match(p.log('pane0Log'),/new alpha/);assert.doesNotMatch(p.log('pane0Log'),/first alpha/);
 assert.match(p.log('pane1Log'),/first alpha[\s\S]*new alpha/);
 p.nodes.get('toggleMonitor').fire('click');
 assert.match(p.log(),/first alpha[\s\S]*new alpha/);
 assert.deepEqual(channelCommands(p),['ready']);
});

test('grid splitters work with drag and keyboard, and restore layout, order, ratios and channel bindings',()=>{
 const p=panel();const mappings=Array.from('abcdefgh',id=>serial(id));mappingSnapshot(p,mappings);
 p.nodes.get('toggleMonitor').fire('click');
 change(p,'monitorLayout','columns');
 assert.equal(p.nodes.get('splitX').hidden,false);assert.equal(p.nodes.get('splitY').hidden,true);
 p.nodes.get('splitX').fire('keydown',{key:'ArrowLeft',preventDefault(){}});
 assert.equal(p.state().monitor.ratios.columns.x,48);
 change(p,'monitorLayout','rows');
 assert.equal(p.nodes.get('splitX').hidden,true);assert.equal(p.nodes.get('splitY').hidden,false);
 p.nodes.get('splitY').fire('keydown',{key:'End',preventDefault(){}});
 assert.equal(p.state().monitor.ratios.rows.y,75);
 change(p,'monitorLayout','grid');
 const split=p.nodes.get('splitX');
 split.fire('pointerdown',{button:0,pointerId:42});
 split.fire('pointermove',{pointerId:42,clientX:275});split.fire('pointerup',{pointerId:42});
 assert.equal(split.capturedPointer,42);
 assert.equal(split.attributes['aria-valuenow'],'65');assert.equal(p.state().monitor.ratios.grid.x,65);
 p.nodes.get('splitY').fire('keydown',{key:'ArrowUp',shiftKey:true,preventDefault(){}});
 assert.equal(p.nodes.get('splitY').attributes['aria-valuenow'],'40');
 change(p,'pane3Channel','h');
 p.nodes.get('pane3Swap').fire('click');
 assert.equal(p.nodes.get('pane3').style.gridColumn,'1');assert.equal(p.nodes.get('pane3').style.gridRow,'1');
 p.nodes.get('pane3Max').fire('click');
 assert.equal(p.nodes.get('pane0').hidden,true);assert.equal(p.nodes.get('splitX').hidden,true);
 assert.equal(p.nodes.get('pane3Max').textContent,'还原');
 p.nodes.get('pane3Max').fire('click');
 assert.equal(p.nodes.get('pane0').hidden,false);assert.equal(p.nodes.get('splitX').hidden,false);
 const persisted=p.sent.filter(message=>message.command==='saveMonitor').at(-1).preferences;
 assert.deepEqual(Object.keys(persisted.panes[3]),['binding']);
 assert.deepEqual(p.state().monitor.order,persisted.order);
 const restored=panel({},persisted);mappingSnapshot(restored,mappings);restored.paint();
 assert.equal(restored.nodes.get('monitor').hidden,false);assert.equal(restored.nodes.get('monitorLayout').value,'grid');
 assert.equal(restored.nodes.get('pane3Channel').value,'h');assert.equal(restored.nodes.get('pane3').style.gridRow,'1');
 assert.equal(restored.nodes.get('splitX').attributes['aria-valuenow'],'65');assert.equal(restored.nodes.get('splitY').attributes['aria-valuenow'],'40');
 assert.equal(restored.nodes.get('monitorGrid').style.gridTemplateColumns,'minmax(0,65fr) 10px minmax(0,35fr)');
 assert.equal(restored.nodes.get('pane3Channel').children.length,9);
 change(restored,'monitorLayout','single');
 assert.equal(restored.nodes.get('pane3').hidden,false);assert.equal(restored.nodes.get('pane0').hidden,true);
 assert.deepEqual(channelCommands(p),['ready']);assert.deepEqual(channelCommands(restored),['ready']);
});

test('restored preference text stays inert and unavailable bindings remain explicit',()=>{
 const dangerous='</script><script>throw Error("unsafe")</script>';
 const p=panel({},{open:true,layout:'columns',panes:[{binding:dangerous},{binding:''}]});
 mappingSnapshot(p);p.paint();
 assert.equal(p.nodes.get('pane0Channel').value,dangerous);
 assert.equal(p.nodes.get('pane0Phase').textContent,'不可用');
 assert.equal(p.nodes.get('pane1Channel').value,'');
 assert.deepEqual(p.sent.map(m=>m.command),['ready']);
});

test('two live views do not replace each other’s selected sender or drafts',()=>{
 const saved={selectedId:'a',channels:{b:{send:{text:'B historical draft'}}}};
 const editor=panel(saved), sidebar=panel(saved);
 mappingSnapshot(editor);mappingSnapshot(sidebar);
 editor.nodes.get('toggleMonitor').fire('click');
 change(editor,'sendText','A current draft','input');
 change(sidebar,'mapping','b');
 assert.equal(sidebar.sent.at(-1).command,'select');assert.equal(sidebar.sent.at(-1).mappingId,'b');
 // The host remembers the last selected mapping for new views and broadcasts the snapshot.
 mappingSnapshot(editor,undefined,'b');mappingSnapshot(sidebar,undefined,'b');
 assert.match(editor.nodes.get('sendTarget').textContent,/Board a/);
 assert.equal(editor.nodes.get('sendText').value,'A current draft');
 assert.equal(sidebar.nodes.get('sendText').value,'B historical draft');
 assert.equal(editor.nodes.get('pane1Channel').value,'b');
 editor.nodes.get('sendText').fire('keydown',{ctrlKey:true,key:'Enter',preventDefault(){}});
 const send=editor.sent.at(-1);
 assert.deepEqual([send.command,send.mappingId,send.session,send.text],['send','a','session-a','A current draft']);

 mappingSnapshot(editor,[serial('b')],'b');
 assert.equal(editor.nodes.get('mapping').value,'');
 assert.equal(editor.nodes.get('sendText').value,'');
 assert.equal(editor.nodes.get('send').disabled,true);
 editor.nodes.get('sendText').fire('keydown',{ctrlKey:true,key:'Enter',preventDefault(){}});
 assert.equal(editor.sent.filter(message=>message.command==='send').length,1);
 change(editor,'mapping','b');
 assert.match(editor.nodes.get('sendTarget').textContent,/Board b/);
 assert.equal(editor.nodes.get('sendText').value,'B historical draft');
});

test('a newly added channel is selected only by the view that requested it',()=>{
 const editor=panel(),sidebar=panel();
 mappingSnapshot(editor);mappingSnapshot(sidebar);
 const all=[serial('a'),serial('b'),serial('new',{phase:'idle'})];
 mappingSnapshot(editor,all,'new','new');mappingSnapshot(sidebar,all,'new');
 assert.equal(editor.nodes.get('mapping').value,'new');
 assert.equal(sidebar.nodes.get('mapping').value,'a');
});

test('UTF-8 is streamed by channel and direction, and stale frames cannot cross a session boundary',()=>{
 const p=panel();mappingSnapshot(p);p.nodes.get('toggleMonitor').fire('click');
 const utf8=Buffer.from('你好');
 dataBatch(p,[frame('b',utf8.subarray(0,2)),frame('a','other\n'),frame('b','response\n','tx'),frame('b',utf8.subarray(2))]);p.paint();
 assert.match(p.log('pane1Log'),/TX\] response[\s\S]*RX\] 你好/);assert.doesNotMatch(p.log('pane0Log'),/你好/);
 mappingSnapshot(p,[serial('a'),serial('b',{phase:'idle'})]);
 dataBatch(p,[frame('b','AFTER-DISCONNECT')]);p.paint();
 assert.match(p.log('pane1Log'),/你好[\s\S]*串口会话结束/);
 mappingSnapshot(p,[serial('a'),serial('b',{session:'replacement',currentBaud:921600,baudChanging:true})]);
 dataBatch(p,[frame('b','STALE-SESSION'),frame('b','fresh\n','rx','replacement')],[{id:'b',session:'session-b'}]);p.paint();
 assert.match(p.log('pane1Log'),/你好[\s\S]*会话已连接[\s\S]*fresh/);
 assert.doesNotMatch(p.log('pane1Log'),/STALE-SESSION|AFTER-DISCONNECT|略过/);
 assert.match(p.nodes.get('pane1Rate').textContent,/921600.*切换中/);
 dataBatch(p,[frame('b',utf8.subarray(0,2),'rx','replacement')]);
 dataBatch(p,[frame('b','preview resumed','rx','replacement')],[{id:'b',session:'replacement'}]);p.paint();
 assert.match(p.log('pane1Log'),/略过部分显示[\s\S]*preview resumed/);
 assert.doesNotMatch(p.log('pane1Log'),/�preview resumed/);
});
