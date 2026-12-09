'use strict';
const fs=require('node:fs'),path=require('node:path');
const {ProbeBridge}=require('./probe');
class JLinkBridge extends ProbeBridge{
 constructor(options={}){
  super({...options,probeDriver:'jlink',probeRemoteSource:options.probeRemoteSource??fs.readFileSync(path.join(options.root,'helpers/jlink_remote.py'),'utf8')});
 }
 async start(input){
  if(!input||input.kind!=='jlink'||typeof input.probeUID!=='string'||!/^[1-9][0-9]{0,19}$/.test(input.probeUID))throw Error('请选择有效的 J-Link 序列号');
  return super.start(input);
 }
 onProbeRemote(msg,gen){
  if(msg.type==='ready'&&msg.uid!==this.config.probeUID)throw Error('远端 J-Link 身份与所选序列号不符');
  return super.onProbeRemote(msg,gen);
 }
}
module.exports={JLinkBridge};
