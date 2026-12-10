'use strict';
const fs=require('node:fs');
const path=require('node:path');
const net=require('node:net');
const {Bridge}=require('./bridge');

const SSH_HOST=/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/;
function port(value,minimum,label){
 if(!['string','number'].includes(typeof value)||typeof value==='string'&&!/^[0-9]+$/.test(value))throw Error(label+'无效');
 const result=Number(value);if(!Number.isInteger(result)||result<minimum||result>65535)throw Error(label+'应为 '+minimum+'–65535');return result;
}
function targetHost(value){
 if(typeof value!=='string'||!value||value.length>253||/[\s\x00-\x1f\x7f/\\'"`$;|&<>(){}]/.test(value))throw Error('请输入有效的局域网 IP 或主机名，不含 URL 或路径');
 if(value.startsWith('[')&&value.endsWith(']'))value=value.slice(1,-1);
 if(net.isIP(value)){
  const zone=value.indexOf('%');if(zone>=0&&!/^[A-Za-z0-9_.-]+$/.test(value.slice(zone+1)))throw Error('IPv6 接口标识无效');
  return value;
 }
 const domain=value.endsWith('.')?value.slice(0,-1):value;
 if(/^[0-9.]+$/.test(domain)||!domain.split('.').every(label=>/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label)))throw Error('请输入有效的局域网 IP 或 DNS 主机名');
 return value;
}
function validateTcpConfig(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||input.kind&&input.kind!=='tcp'||input.target!==undefined&&input.target!=='ssh')throw Error('TCP 通道仅支持 SSH 映射');
 if(typeof input.host!=='string'||!SSH_HOST.test(input.host))throw Error('SSH 主机名称无效');
 const name=input.name??'tcpService';if(typeof name!=='string'||!/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(name))throw Error('TCP 通道名称只能使用字母、数字、下划线或短横线');
 return {...input,kind:'tcp',target:'ssh',name,targetHost:targetHost(input.targetHost),targetPort:port(input.targetPort,1,'目标 TCP 端口'),remotePort:port(input.remotePort,1024,'远端监听端口')};
}
function address(host,port){return (net.isIP(host)===6?'['+host+']':host)+':'+port;}
function forwardSpec(config){return '127.0.0.1:'+config.remotePort+':'+address(config.targetHost,config.targetPort);}
const quote=value=>"'"+String(value).replace(/'/g,"'\\''")+"'";
function command(source,config){
 const code=`import base64;exec(compile(base64.b64decode('${Buffer.from(source).toString('base64')}'),'tcp_remote.py','exec'))`;
 return ['python3','-u','-c',code,'--port',String(config.remotePort)].map(quote).join(' ');
}

// Forwarded payload bytes stay in OpenSSH. Bridge is reused only for its
// bounded control framing and verified process-exit/stop ownership lifecycle.
class TcpBridge extends Bridge{
 snapshot(){return {phase:this.phase,message:this.message,config:this.config,remote:this.remote,cleanupPending:Boolean(this.children.length)};}
 async start(input){
  if(['connected','starting'].includes(this.phase))throw Error('TCP 通道已启动');
  const config=validateTcpConfig(input),request=++this.request;
  this.phase='starting';this.message='正在建立局域网 TCP 隧道…';this.remote=undefined;this.update();
  await this.closeChildren();if(request!==this.request)throw Error('TCP 映射已停止');
  this.config=config;const generation=++this.generation;
  return new Promise((resolve,reject)=>{
   this.resolveStart=resolve;this.rejectStart=reject;
   this.startTimer=setTimeout(()=>this.fail('TCP 隧道连接超时，请检查 SSH 主机及远端端口',generation),20000);this.startTimer.unref?.();
   try{
    const source=this.remoteSource??fs.readFileSync(path.join(this.root,'helpers/tcp_remote.py'),'utf8');
    this.remoteChild=this.launch('/usr/bin/ssh',['-T','-S','none','-o','ControlMaster=no','-o','ControlPersist=no','-o','BatchMode=yes','-o','ConnectTimeout=8','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=2','-o','ExitOnForwardFailure=yes','-R',forwardSpec(config),config.host,command(source,config)],'TCP SSH 通道',frame=>this.onTcpRemote(frame,generation),generation);
    this.remoteWriter=this.remoteChild.writer;
   }catch(error){this.fail(error.message,generation);}
  });
 }
 onTcpRemote(frame,generation){
  if(frame?.type==='error'){this.fail(frame.message||'远端 TCP 监听核对失败',generation);return;}
  if(frame?.type!=='ready'||this.phase!=='starting')return;
  const addresses=frame.addresses;
  if(frame.port!==this.config.remotePort||!Array.isArray(addresses)||!addresses.includes('127.0.0.1')||addresses.length>2||!addresses.every(value=>value==='127.0.0.1'||value==='::1'))throw Error('远端 TCP 端口或监听地址核对失败');
  const endpoint='127.0.0.1:'+this.config.remotePort;
  this.remote={port:endpoint,endpoint,target:address(this.config.targetHost,this.config.targetPort)};
  this.phase='connected';this.message='隧道已建立；目标服务尚未验证';clearTimeout(this.startTimer);
  this.heartbeats=new Map();this.heartbeatSeq=0;this.sendHeartbeat();
  this.heartbeatTimer=setInterval(()=>{try{this.sendHeartbeat();}catch(error){this.fail(error.message,generation);}},1000);this.heartbeatTimer.unref?.();this.finishStart();
 }
 send(){throw Error('TCP 通道请通过远端端点访问，不支持串口发送');}
 fail(message,generation=this.generation){if(generation!==this.generation)return;this.remote=undefined;super.fail(message,generation);}
 stop(notify=true){this.remote=undefined;return super.stop(notify);}
}
module.exports={TcpBridge,validateTcpConfig,forwardSpec};
