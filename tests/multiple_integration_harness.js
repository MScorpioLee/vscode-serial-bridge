'use strict';
// Opt-in companion: only simulated local PTYs and a private remote test directory.
const cp = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline');
const {Bridge} = require('../src/bridge');
const {MappingManager} = require('../src/mappings');
const root = path.resolve(__dirname, '..');
const runtime = process.env.BRIDGE_RUNTIME;
const ports = JSON.parse(process.env.BRIDGE_PORTS || '[]');
const host = process.env.BRIDGE_HOST || 'nas-dev';
if (!/^\/tmp\/serialbridge-multi-[0-9a-f]{32}$/.test(runtime || '') || ports.length !== 2 || !ports.every(p => /^\/dev\/tty[s0-9]/.test(p))) {
 throw Error('This harness requires two simulated PTYs and its own unique /tmp runtime');
}
const out = value => process.stdout.write(JSON.stringify(value) + '\n');
const manager = new MappingManager({createBridge:() => new Bridge({
 root, python:process.env.BRIDGE_PYTHON,
 spawn:(exe,args,options) => exe === '/usr/bin/ssh'
  ? cp.spawn(exe, args.map((arg,index) => index === args.length - 1
    ? arg.replace(" '--dev-alias'", '') : arg), options)
  : cp.spawn(exe,args,options),
})});
// macOS simulated PTYs support the standard 115200 setting, not IOSSIOSPEED 460800.
const ids = ports.map((device,index) => manager.add({kind:'serial',device,host,remoteDirectory:runtime,name:index ? 'ttyMultiB' : 'ttyMultiA',baud:115200,dataBits:8,stopBits:1,parity:'none',flowControl:'none'}));
manager.on('data', value => out({type:'mapping-data',id:value.id,direction:value.type,data:value.data}));
let shuttingDown = false;
async function shutdown(code=0) {
 if (shuttingDown) return;
 shuttingDown = true;
 try {await manager.stopAll();} catch (error) {out({type:'error',message:error.message});code=1;}
 process.stdout.write(JSON.stringify({type:'closed',mappings:manager.list()})+'\n', () => process.exit(code));
}
const input = readline.createInterface({input:process.stdin});
input.on('line', line => {
 void (async () => {
  const request = JSON.parse(line);
  if (request.type === 'stop') await manager.stop(request.id);
  else if (request.type === 'stopAll') {await shutdown();return;}
  else if (request.type !== 'snapshot') throw Error('Unknown harness command');
  out({type:'response',requestId:request.requestId,mappings:manager.list()});
 })().catch(error => {out({type:'error',message:error.message});void shutdown(1);});
});
input.on('close', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
Promise.all(ids.map(id => manager.start(id))).then(() => out({type:'ready',mappings:manager.list()}),error => {out({type:'error',message:error.message});void shutdown(1);});
