'use strict';
class UiBus {
 constructor({interval=75}={}){this.interval=interval;this.views=new Map();this.closed=false;}
 add(view){this.views.set(view,{messages:new Map(),acks:new Set(),resetAcks:false,events:[],bytes:0,dropped:0,busy:false,timer:null});}
 remove(view){const state=this.views.get(view);if(state)clearTimeout(state.timer);this.views.delete(view);}
 post(message){for(const view of this.views.keys())this.send(view,message);}
 send(view,message){
  const state=this.views.get(view);if(!state||this.closed)return;
  if(message.requestId!==undefined){state.acks.add(message.requestId);if(state.acks.size>256){state.acks.clear();state.resetAcks=true;}}
  if(message.type==='events'){
   for(const event of message.events||[]){const bytes=Buffer.byteLength(JSON.stringify(event));if(bytes>262144){state.dropped++;continue;}state.events.push({event,bytes});state.bytes+=bytes;}
   while(state.events.length>200||state.bytes>262144){const removed=state.events.shift();state.bytes-=removed.bytes;state.dropped++;}
  }else state.messages.set(message.type,message);
  this.schedule(view,state);
 }
 schedule(view,state){if(!state.timer&&!state.busy&&!this.closed){state.timer=setTimeout(()=>void this.flush(view,state),this.interval);state.timer.unref?.();}}
 async flush(view,state){
  clearTimeout(state.timer);state.timer=null;if(this.closed||!this.views.has(view)||state.busy)return;
  const messages=[...state.messages.values()];state.messages.clear();
  if(state.acks.size||state.resetAcks){messages.push({type:'ack',requestIds:[...state.acks],reset:state.resetAcks});state.acks.clear();state.resetAcks=false;}
  if(state.events.length||state.dropped){const events=state.events.map(x=>x.event);if(state.dropped)events.unshift({source:'system',time:Date.now(),message:'界面繁忙，已省略 '+state.dropped+' 条预览；可通过 NAS 日志读取完整数据'});messages.push({type:'events',events});state.events=[];state.bytes=0;state.dropped=0;}
  state.busy=true;
  try{for(const message of messages)await view.postMessage(message);}catch{this.remove(view);}
  finally{state.busy=false;if(this.views.has(view)&&(state.messages.size||state.acks.size||state.resetAcks||state.events.length||state.dropped))this.schedule(view,state);}
 }
 close(){this.closed=true;for(const view of [...this.views.keys()])this.remove(view);}
}
module.exports={UiBus};
