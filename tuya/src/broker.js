'use strict';
const http=require('node:http');
const {randomBytes,timingSafeEqual}=require('node:crypto');
const OPS=new Set(['status','homes','devices','schema','get','set','events','serial']);
const MAX_BODY=65536;
class Broker {
 constructor(dispatch,{timeout=15000}={}){this.dispatch=dispatch;this.timeout=timeout;this.token=randomBytes(32).toString('hex');this.history=[];this.seq=0;this.closed=false;this.controllers=new Set();}
 append(input){
  const event={seq:++this.seq,time:Date.now(),source:String(input.source||'system').slice(0,40),message:String(input.message||'').slice(0,12000)};
  for(const key of ['deviceId','code','channelId','serialPath','kind'])if(typeof input[key]==='string')event[key]=input[key].slice(0,4096);
  if(input.value!==undefined){try{const encoded=JSON.stringify(input.value);if(encoded.length<8192)event.value=JSON.parse(encoded);}catch{}}
  this.history.push(event);if(this.history.length>2000)this.history.splice(0,this.history.length-2000);return event;
 }
 events(after=0,source){
  if(!Number.isSafeInteger(after)||after<0)throw Error('日志游标无效');
  const events=[];
  // Reserve space for the RPC envelope, pagination fields and delimiters.
  let bytes=256;
  for(const event of this.history){
   if(event.seq<=after||(source&&event.source!==source))continue;
   const size=Buffer.byteLength(JSON.stringify(event))+1;
   if(events.length===200||bytes+size>512*1024)break;
   events.push(event);bytes+=size;
  }
  const next=events.at(-1)?.seq??after;
  const gap=this.history.length>0&&after<this.history[0].seq-1;
  return {events,next,gap};
 }
 async start(){
  if(this.server)return this;
  this.server=http.createServer((req,res)=>void this.handle(req,res));this.server.requestTimeout=20000;this.server.headersTimeout=10000;this.server.maxHeadersCount=32;
  await new Promise((resolve,reject)=>{this.server.once('error',reject);this.server.listen(0,'127.0.0.1',resolve);});
  this.port=this.server.address().port;this.url=`http://127.0.0.1:${this.port}/rpc`;return this;
 }
 authorized(req){const value=Buffer.from(req.headers.authorization||''),expected=Buffer.from('Bearer '+this.token);return value.length===expected.length&&timingSafeEqual(value,expected);}
 respond(res,status,value){if(!res.destroyed&&!res.writableEnded){res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(value));}}
 async handle(req,res){
  if(this.closed)return this.respond(res,503,{ok:false,error:'服务已停止'});
  if(!this.authorized(req))return this.respond(res,401,{ok:false,error:'调用凭据无效'});
  if(req.method!=='POST'||req.url!=='/rpc')return this.respond(res,404,{ok:false,error:'接口不存在'});
  let timer,abort,disconnect;
  try{
   const chunks=[];let size=0;
   for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY){this.respond(res,413,{ok:false,error:'请求过大'});req.destroy();return;}chunks.push(chunk);}
   if(res.destroyed)return;
   if(!this.authorized(req))return this.respond(res,401,{ok:false,error:'调用凭据已失效'});
   const input=JSON.parse(Buffer.concat(chunks).toString('utf8'));
   if(!input||Array.isArray(input)||!OPS.has(input.op)||input.args!==undefined&&(!input.args||typeof input.args!=='object'||Array.isArray(input.args)))throw Error('不支持的操作或参数');
   abort=new AbortController();this.controllers.add(abort);
   disconnect=()=>{if(!res.writableEnded)abort.abort(Error('远程连接已断开'));};
   res.once('close',disconnect);
   const result=await Promise.race([
    Promise.resolve().then(()=>input.op==='events'?this.events(input.args?.after??0):input.op==='serial'?this.events(input.args?.after??0,'serial'):this.dispatch(input.op,input.args||{},abort.signal)),
    new Promise((_,reject)=>{
     abort.signal.addEventListener('abort',()=>reject(abort.signal.reason),{once:true});
     timer=setTimeout(()=>{
      const e=Error('请求超时；控制指令未自动重发，请检查设备反馈');e.timeout=true;
      abort.abort(e);
     },this.timeout);
    })
   ]);
   this.respond(res,200,{ok:true,result});
  }catch(e){this.respond(res,e.timeout?504:400,{ok:false,error:String(e.message||'请求失败').slice(0,2000)});}
  finally{clearTimeout(timer);if(disconnect)res.off('close',disconnect);if(abort)this.controllers.delete(abort);}
 }
 revoke(){
  this.token=randomBytes(32).toString('hex');
  for(const controller of this.controllers)controller.abort(Error('远程授权已撤销，已提交的指令请检查设备反馈'));
  this.controllers.clear();
 }
 async close(){this.closed=true;this.revoke();if(this.server){const server=this.server;this.server=undefined;server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}}
}
module.exports={Broker};
