'use strict';
function token(instance,entry){return `${instance}:${entry.id}:${entry.version}`;}
function channelFor(message,manager,instance,requireSession=true){
 if(typeof message?.mappingId!=='string'||!message.mappingId)throw Error('请选择明确的通道，旧面板请重新打开');
 const entry=manager.get(message.mappingId);
 if(requireSession&&message.session!==token(instance,entry))throw Error('通道连接已改变，请刷新面板后重试');
 return entry;
}
function driverFor(config){return config.kind==='flash'?(config.probeDriver??'cmsisdap'):config.kind==='jlink'?'jlink':config.kind==='probe'?'cmsisdap':undefined;}
function captureProbeDevices(manager,driver){
 return capture(manager,item=>driverFor(item.config)===driver);
}
function capture(manager,predicate){
 return manager.list().filter(item=>predicate(item)&&item.phase==='connected').map(item=>{const entry=manager.get(item.id);return {id:item.id,version:entry.version,bridge:entry.bridge,uid:entry.config.probeUID,kind:entry.config.kind,driver:driverFor(entry.config)};});
}
function captureProbes(manager,kind='probe'){
 return capture(manager,item=>item.config.kind===kind);
}
function applyProbePresence(manager,captured,present){
 for(const old of captured){
  let entry;try{entry=manager.get(old.id);}catch{continue;}
  if(entry.bridge!==old.bridge||entry.version!==old.version||entry.config.kind!==old.kind||driverFor(entry.config)!==old.driver||entry.config.probeUID!==old.uid)continue;
  if(entry.bridge.snapshot().phase==='connected'&&!present.has(old.uid))entry.bridge.fail('探针已拔出，已关闭此通道');
 }
}
module.exports={token,channelFor,captureProbes,captureProbeDevices,driverFor,applyProbePresence};
