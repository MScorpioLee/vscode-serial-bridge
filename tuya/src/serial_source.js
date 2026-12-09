'use strict';
function sourceMode(binding,channels,sharedAvailable,remote){
 const item=channels.find(channel=>channel.id===binding.channelId);
 if(binding.channelId&&(!item||binding.host&&item.host!==binding.host))return 'none';
 if(binding.channelId&&sharedAvailable&&item?.connected)return 'shared';
 if(item?.target==='local'||binding.target==='local')return 'none';
 if(binding.path&&remote.running&&(!binding.host||binding.host===remote.host))return 'tail';
 return 'none';
}
module.exports={sourceMode};
