'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { html } = require('../src/panel');

class Element {
  constructor(tagName = '') {
    this.tagName = tagName;
    this.children = [];
    this.attributes = new Map();
    this.handlers = new Map();
    this.dataset = {};
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.checked = false;
    this.scrollTop = 0;
    this.scrollHeight = 100;
    this.clientHeight = 100;
    this.content = '';
  }

  get textContent() {
    return this.content + this.children.map(child => child.textContent).join('');
  }

  set textContent(text) {
    this.content = String(text);
    this.children = [];
  }

  set innerHTML(value) {
    assert.fail('dynamic HTML insertion: ' + value);
  }

  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; this.content = ''; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); if (name === 'src') this.src = ''; }
  addEventListener(type, listener) { this.handlers.set(type, listener); }
  fire(type, extra) { this.handlers.get(type)?.({ target: this, preventDefault() {}, ...extra }); }
}

function mount(saved = {}, options = {}) {
  const markup = html({}, {}, options);
  const sent = [], states = [], frames = [], timers = [];
  const nodes = new Map();
  let receive;
  for (const match of markup.matchAll(/\bid="([^"]+)"/g)) nodes.set(match[1], new Element());
  const node = id => nodes.get(id);
  const script = markup.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
  vm.runInNewContext(script, {
    acquireVsCodeApi: () => ({
      getState: () => saved,
      setState: state => states.push(JSON.parse(JSON.stringify(state))),
      postMessage: message => sent.push(JSON.parse(JSON.stringify(message))),
    }),
    document: { getElementById: node, createElement: tag => new Element(tag) },
    window: { addEventListener: (type, listener) => { if (type === 'message') receive = listener; } },
    TextEncoder,
    requestAnimationFrame: callback => frames.push(callback),
    setTimeout: callback => { timers.push(callback); return callback; },
    clearTimeout: callback => { const index = timers.indexOf(callback); if (index >= 0) timers.splice(index, 1); },
  });
  return {
    node, sent, states, markup,
    receive: data => receive({ data }),
    snapshot: state => receive({ data: { type: 'snapshot', state } }),
    paint: () => { while (frames.length) frames.shift()(); },
    timers,
  };
}

const homes = [{ id: 'home-a', name: '家庭 <img src=x>' }, { id: 'home-b', name: '工作室' }];
const devices = [
  { id: 'device-a', name: '开发板 A', online: true, pid: 'pid-1', homeId: 'home-a' },
  { id: 'device-b', name: '开发板 B', online: false, pid: 'pid-2', homeId: 'home-a' },
];

const schemas = [
  { id: 1, code: 'switch', name: '开关', type: 'bool', mode: 'rw', values: {} },
  { id: 2, code: 'sensor', name: '温度', type: 'value', mode: 'ro', values: {} },
  { id: 3, code: 'mode', name: '模式', type: 'enum', mode: 'rw', values: { range: ['auto', 'custom'] } },
  { id: 4, code: 'timer', name: '倒计时', type: 'value', mode: 'rw', values: { min: 0, max: 60, step: 1, scale: 0, unit: 's' } },
  { id: 5, code: 'label', name: '设备标签', type: 'string', mode: 'rw', values: { maxlen: 14 } },
  { id: 6, code: 'recipe', name: '控制字', type: 'raw', mode: 'rw', values: {} },
];

const active = {
  phase: 'ready', accountLabel: 'test-account-only',
  homes, homeId: 'home-a', devices, deviceId: 'device-a',
  schema: schemas, dps: { '1': true, '2': 29 }, serialPath: '', remote: {},
};

test('embedded connection settings collapse after authorization and preserve a manual reopen',()=>{
  const p=mount({}, {embedded:true});
  p.snapshot({phase:'signedOut',loginLocation:'remote',loginHost:'fixture-nas',remote:{running:false}});
  assert.equal(p.node('connectionSettings').open,true);
  p.snapshot({...active,loginLocation:'remote',loginHost:'fixture-nas',remote:{running:true,host:'fixture-nas'}});
  assert.equal(p.node('connectionSettings').open,false);
  assert.match(p.node('connectionSummary').textContent,/fixture-nas/);
  assert.equal(p.node('remoteHostRow').hidden,true,'remote login already selected the NAS host');
  p.node('connectionSettings').open=true;
  p.snapshot({...active,loginLocation:'remote',loginHost:'fixture-nas',remote:{running:true,host:'fixture-nas'}});
  assert.equal(p.node('connectionSettings').open,true,'polling must not close manually expanded settings');
  p.snapshot({...active,loginLocation:'local',remote:{running:false}});
  assert.equal(p.node('remoteHostRow').hidden,false,'local login still needs its independent NAS host choice');
});

test('saved remote login can reconnect without generating a new QR or discarding the NAS account',()=>{
  const p=mount({}, {embedded:true});
  p.snapshot({phase:'signedOut',loginLocation:'remote',loginHost:'fixture-nas',remote:{running:false}});
  assert.equal(p.node('applyLoginLocation').disabled,false);
  assert.equal(p.node('applyLoginLocation').textContent,'连接');
  p.node('applyLoginLocation').fire('click');
  const request=p.sent.at(-1);
  assert.equal(request.command,'setLoginLocation');assert.equal(request.location,'remote');assert.equal(request.host,'fixture-nas');
  assert.equal(commands(p,'startLogin').length,0);
  p.receive({type:'error',requestId:request.requestId,message:'连接失败'});
  assert.equal(p.node('applyLoginLocation').disabled,false,'a failed unchanged remote connection can be retried');
  p.node('applyLoginLocation').fire('click');const retry=p.sent.at(-1);
  p.receive({type:'ack',requestIds:[retry.requestId]});
  p.snapshot({...active,loginLocation:'remote',loginHost:'fixture-nas',remote:{running:true,host:'fixture-nas'}});
  assert.equal(p.node('applyLoginLocation').disabled,true,'an already connected unchanged origin has no duplicate connect action');
});

test('embedded direct login has one connection entry while local login retains NAS forwarding controls',()=>{
  const p=mount({}, {embedded:true});
  p.snapshot({...active,loginLocation:'remote',loginHost:'fixture-nas',remote:{running:false,directLogin:true}});
  assert.equal(p.node('applyLoginLocation').disabled,false);
  assert.equal(p.node('startRemote').hidden,true);
  p.snapshot({...active,loginLocation:'remote',loginHost:'fixture-nas',remote:{running:true,directLogin:true,command:'python3 fixture-cli.py'}});
  assert.equal(p.node('stopRemote').hidden,false);assert.equal(p.node('remoteCommand').hidden,false);
  p.snapshot({...active,loginLocation:'local',remote:{running:false}});
  assert.equal(p.node('startRemote').hidden,false);
});

test('embedded bound UART association hides redundant apply but shows it for a changed path',()=>{
  const p=mount({}, {embedded:true});
  p.snapshot({...active,serialPath:'/logs/bound.log',serialChannelId:'',serialHost:''});
  assert.equal(p.node('bindSerial').hidden,true);
  assert.equal(p.node('unbindSerial').hidden,false);
  p.node('serialPath').value='/logs/new.log';p.node('serialPath').fire('input');
  assert.equal(p.node('bindSerial').hidden,false);
  p.node('serialForm').fire('submit');
  assert.equal(commands(p,'bindSerial').at(-1).path,'/logs/new.log');
});

test('embedded selected UART uses its catalog path and reserves manual path entry for manual binding',()=>{
  const p=mount({}, {embedded:true});
  p.snapshot({...active,serialChannels:[{id:'uart-a',name:'UART A',path:'/logs/a.log',host:'fixture-nas',connected:true}],serialChannelId:'uart-a',serialPath:'/logs/a.log',serialHost:'fixture-nas'});
  assert.equal(p.node('serialPathRow').hidden,true);
  p.node('serialChannel').value='';p.node('serialChannel').fire('change');
  assert.equal(p.node('serialPathRow').hidden,false);
});

test('an offline bound UART with no log path still offers explicit unbind',()=>{
  const p=mount({}, {embedded:true});
  p.snapshot({...active,serialChannels:[{id:'offline-uart',name:'Offline UART',path:'',host:'fixture-nas',connected:false}],serialChannelId:'offline-uart',serialPath:'',serialHost:'fixture-nas'});
  assert.equal(p.node('bindSerial').hidden,true);
  assert.equal(p.node('unbindSerial').hidden,false);
  p.node('unbindSerial').fire('click');
  const command=commands(p,'bindSerial').at(-1);
  assert.equal(command.path,'');assert.equal(command.channelId,'');assert.equal(command.host,'');
});

test('login location is an explicit applied choice and drafts survive status snapshots',()=>{
  const p=mount();
  p.snapshot({phase:'signedOut',loginLocation:'local',loginHost:'nas-dev'});
  assert.equal(p.node('loginLocation').value,'local');
  p.node('loginLocation').value='remote';p.node('loginLocation').fire('change');
  p.node('loginSshHost').value='dev-nas';p.node('loginSshHost').fire('input');
  p.snapshot({phase:'signedOut',loginLocation:'local',loginHost:'nas-dev'});
  assert.equal(p.node('loginLocation').value,'remote');
  assert.equal(p.node('loginSshHost').value,'dev-nas');
  assert.equal(p.node('startLogin').disabled,true,'pending source draft must be applied before QR');
  p.node('applyLoginLocation').fire('click');
  assert.deepEqual(p.sent.at(-1),{command:'setLoginLocation',requestId:p.sent.at(-1).requestId,location:'remote',host:'dev-nas'});
  assert.equal(p.node('loginLocation').disabled,true);
  p.receive({type:'ack',requestIds:[p.sent.at(-1).requestId]});
  p.snapshot({phase:'signedOut',loginLocation:'remote',loginHost:'dev-nas',loginConnecting:false});
  assert.equal(p.node('startLogin').disabled,false);
  assert.match(p.node('loginLocationStatus').textContent,/dev-nas/);
});

test('QR generation and invalid SSH aliases cannot silently switch authentication origin',()=>{
  const p=mount();p.snapshot({phase:'qrPending',loginLocation:'remote',loginHost:'nas-dev'});
  assert.equal(p.node('loginLocation').disabled,true);
  p.snapshot({phase:'signedOut',loginLocation:'local',loginHost:'nas-dev'});
  p.node('loginLocation').value='remote';p.node('loginLocation').fire('change');
  p.node('loginSshHost').value='bad host;command';p.node('loginSshHost').fire('input');
  p.node('applyLoginLocation').fire('click');
  assert.equal(p.sent.filter(message=>message.command==='setLoginLocation').length,0);
  assert.match(p.node('problem').textContent,/SSH/);
});

test('remote login connection failure releases controls and retains the requested destination',()=>{
  const p=mount();p.snapshot({phase:'signedOut',loginLocation:'local'});
  p.node('loginLocation').value='remote';p.node('loginLocation').fire('change');
  p.node('applyLoginLocation').fire('click');
  const request=p.sent.at(-1);
  p.receive({type:'error',requestId:request.requestId,message:'SSH 连接失败'});
  assert.equal(p.node('loginLocation').disabled,false);
  assert.equal(p.node('applyLoginLocation').disabled,false);
  assert.equal(p.node('loginLocation').value,'remote');
  assert.match(p.node('problem').textContent,/SSH 连接失败/);
});

function descendants(part, predicate) {
  return part.children.flatMap(child => (predicate(child) ? [child] : []).concat(descendants(child, predicate)));
}

function dpControl(p, code) {
  const row = p.node('dpRows').children.find(item => item.dataset.code === code);
  assert.ok(row, 'expected DP row for ' + code);
  return {
    editor: descendants(row, item => ['select', 'input', 'textarea'].includes(item.tagName))[0],
    send: descendants(row, item => item.tagName === 'button')[0],
    current: descendants(row, item => item.className === 'current-value')[0],
  };
}

function commands(p, command) {
  return p.sent.filter(item => item.command === command);
}

test('QR auth stays pending, can be cancelled, rejects unsafe images and does not persist identity', () => {
  const p = mount();
  assert.equal(p.sent[0].command, 'ready');
  assert.match(p.markup, /default-src 'none'; img-src data:/);
  p.snapshot({ phase: 'signedOut' });
  assert.equal(p.node('login').hidden, false);
  assert.equal(p.node('workspace').hidden, true);
  p.node('startLogin').fire('click');
  assert.equal(commands(p, 'startLogin').length, 1);
  p.snapshot({ phase: 'qrPending' });
  p.receive({ type: 'qr', imageDataUrl: 'https://example.invalid/secret', expiresAt: Date.now() + 60_000 });
  assert.equal(p.node('qrImage').hidden, true);
  p.receive({ type: 'qr', imageDataUrl: 'data:image/png;base64,dGVzdA==', expiresAt: Date.now() + 60_000 });
  assert.equal(p.node('qrImage').hidden, false);
  assert.equal(p.node('workspace').hidden, true);
  p.node('cancelLogin').fire('click');
  p.receive({ type: 'qr', imageDataUrl: 'data:image/png;base64,dGVzdA==', expiresAt: Date.now() + 60_000 });
  assert.equal(commands(p, 'cancelLogin').length, 1);
  assert.equal(p.node('qrImage').hidden, true);
  p.snapshot({ phase: 'signedOut' });
  p.snapshot(active);
  assert.equal(p.node('workspace').hidden, false);
  p.node('eventView').value = 'merged';
  p.node('eventView').fire('change');
  assert.doesNotMatch(JSON.stringify(p.states), /test-account-only|device-a|home-a|dGVzdA/);
  p.node('logout').fire('click');
  assert.equal(commands(p, 'logout').length, 1);
  assert.equal(p.node('workspace').hidden, true);
});

test('expired QR shows a retry without showing a signed-in workspace', () => {
  const p = mount();
  p.snapshot({ phase: 'qrPending' });
  p.receive({ type: 'qr', imageDataUrl: 'data:image/png;base64,dGVzdA==', expiresAt: Date.now() - 1 });
  assert.equal(p.node('qrImage').hidden, true);
  assert.match(p.node('qrStatus').textContent, /已过期/);
  assert.equal(p.node('startLogin').disabled, false);
  assert.equal(p.node('workspace').hidden, true);
});

test('explicit home and device selection blocks stale controls and shows offline devices', () => {
  const p = mount();
  p.snapshot({ ...active, homeId: '', deviceId: '', devices: [], schema: [], dps: {} });
  assert.match(p.node('home').textContent, /家庭 <img src=x>/);
  assert.equal(commands(p, 'selectHome').length, 0);
  p.node('home').value = 'home-a';
  p.node('home').fire('change');
  assert.equal(commands(p, 'selectHome')[0].homeId, 'home-a');
  p.snapshot({ ...active, deviceId: '', schema: [], dps: {} });
  const [deviceA, deviceB] = p.node('deviceList').children;
  assert.match(deviceB.textContent, /离线/);
  deviceA.fire('click');
  assert.equal(commands(p, 'selectDevice')[0].deviceId, 'device-a');
  p.snapshot(active);
  const send = dpControl(p, 'switch').send;
  p.node('home').value = 'home-b';
  p.node('home').fire('change');
  send.fire('click');
  assert.equal(commands(p, 'sendDp').length, 0);
  p.snapshot({ ...active, homeId: 'home-b', devices: [], deviceId: '', schema: [], dps: {} });
  assert.equal(p.node('dpRows').children.length, 0);
});

test('typed editor sends explicit current scope, retains draft on reports, and has no read-only send', () => {
  const p = mount();
  p.snapshot(active);
  assert.equal(dpControl(p, 'sensor').send, undefined);
  assert.equal(dpControl(p, 'sensor').current.textContent, '29');
  const sw = dpControl(p, 'switch');
  sw.editor.value = 'false';
  sw.editor.fire('change');
  p.snapshot({ ...active, dps: { '1': true, '2': 30 } });
  assert.equal(dpControl(p, 'switch').editor, sw.editor);
  assert.equal(sw.editor.value, 'false');
  assert.equal(commands(p, 'sendDp').length, 0);
  sw.send.fire('click');
  assert.deepEqual(
    Object.fromEntries(Object.entries(commands(p, 'sendDp')[0]).filter(([key]) => key !== 'requestId')),
    { command: 'sendDp', code: 'switch', value: false, homeId: 'home-a', deviceId: 'device-a' },
  );
  p.snapshot({ ...active, deviceId: 'device-b' });
  assert.equal(dpControl(p, 'switch').send.disabled, true);
});

test('typed enum, value, string, and raw editors validate without automatic writes', () => {
  for (const [code, input, expected] of [
    ['mode', '0', 'auto'],
    ['timer', '30', 30],
    ['label', '<b>文本</b>', '<b>文本</b>'],
    ['recipe', '"0A01"', '0A01'],
  ]) {
    const p = mount();
    p.snapshot(active);
    const { editor, send } = dpControl(p, code);
    editor.value = input;
    editor.fire('input');
    assert.equal(commands(p, 'sendDp').length, 0);
    send.fire('click');
    assert.deepEqual(commands(p, 'sendDp')[0].value, expected);
  }
  const p = mount();
  p.snapshot(active);
  const raw = dpControl(p, 'recipe');
  raw.editor.value = '{';
  raw.editor.fire('input');
  raw.send.fire('click');
  assert.equal(commands(p, 'sendDp').length, 0);
  assert.match(p.node('dpRows').textContent, /有效的 JSON/);
  raw.editor.value = '{"target":[1,2]}';
  raw.editor.fire('input');
  raw.send.fire('click');
  assert.equal(commands(p, 'sendDp').length, 0);
  assert.match(p.node('dpRows').textContent, /十六进制字节串/);
  const label = dpControl(p, 'label');
  label.editor.value = '灌溉调试台';
  label.editor.fire('input');
  label.send.fire('click');
  assert.equal(commands(p, 'sendDp').length, 0);
  assert.match(p.node('dpRows').textContent, /最大字节数/);
});

test('events batch, render literal text, enforce bounds and filter stale device messages', () => {
  const p = mount();
  p.snapshot(active);
  const make = index => ({
    time: 1_760_000_000_000 + index, source: 'tuya', deviceId: 'device-a',
    message: 'CLOUD_MSG_' + index + '_END',
  });
  p.receive({ type: 'events', events: Array.from({ length: 280 }, (_, index) => make(index)) });
  p.receive({ type: 'events', events: Array.from({ length: 50 }, (_, index) => make(index + 280)) });
  p.receive({ type: 'events', events: [
    { ...make(330), deviceId: 'device-b', message: 'STALE_BOARD' },
    { ...make(331), source: 'serial', message: '<img onerror=alert(1)>' },
  ] });
  p.paint();
  assert.equal(p.node('tuyaEvents').children.length + p.node('serialEvents').children.length, 300);
  assert.doesNotMatch(p.node('tuyaEvents').textContent, /CLOUD_MSG_0_END|STALE_BOARD/);
  assert.match(p.node('tuyaEvents').textContent, /CLOUD_MSG_329_END/);
  assert.match(p.node('serialEvents').textContent, /<img onerror=alert\(1\)>/);

  p.node('eventView').value = 'merged';
  p.node('eventView').fire('change');
  p.paint();
  assert.equal(p.node('mergedEvents').children.length, 300);
  p.snapshot({ ...active, deviceId: 'device-b' });
  p.receive({ type: 'events', events: [make(333)] });
  p.paint();
  assert.doesNotMatch(p.node('mergedEvents').textContent, /CLOUD_MSG_/);
  assert.match(p.node('mergedEvents').textContent, /<img onerror=alert\(1\)>/);
});

test('serial binding, scoped remote startup, remote status, and stop use contracted commands', () => {
  const p = mount();
  p.snapshot(active);
  p.node('serialPath').value = '/tmp/serial.log';
  p.node('serialPath').fire('input');
  p.node('serialForm').fire('submit');
  assert.equal(commands(p, 'bindSerial')[0].path, '/tmp/serial.log');
  p.snapshot({ ...active, serialPath: '/tmp/serial.log' });
  p.node('startRemote').fire('click');
  assert.equal(commands(p, 'startRemote')[0].host, 'nas-dev');
  p.snapshot({ ...active, remote: { running: true, host: 'nas-dev', command: 'python3 tuya.py status' } });
  assert.match(p.node('remoteCommand').textContent, /python3 tuya.py status/);
  p.node('stopRemote').fire('click');
  assert.equal(commands(p, 'stopRemote').length, 1);
});

test('failed list loading recovers controls and decreasing revisions cannot re-open a previous device', () => {
  const p = mount();
  p.snapshot({ ...active, revision: 10, transport: 'cloud_snapshot' });
  assert.match(p.node('transportMode').textContent, /云端轮询.*3 秒/);
  p.node('home').value = 'home-b';
  p.node('home').fire('change');
  const requestId = commands(p, 'selectHome')[0].requestId;
  p.snapshot({
    ...active, revision: 11, phase: 'loadingDevices', busy: true,
    homeId: 'home-b', devices: [], deviceId: '', schema: [],
  });
  assert.equal(p.node('home').disabled, true);
  p.receive({ type: 'error', requestId, message: '设备列表请求失败' });
  p.snapshot({
    ...active, revision: 12, phase: 'loadingDevices', busy: false,
    homeId: 'home-b', devices: [], deviceId: '', schema: [],
  });
  assert.equal(p.node('home').disabled, false);
  assert.match(p.node('problem').textContent, /设备列表请求失败/);
  p.snapshot({ ...active, revision: 10 });
  assert.equal(p.node('home').value, 'home-b');
  assert.equal(p.node('dpRows').children.length, 0);
});

test('serial catalog identity scopes log events and is cleared on unbind', () => {
  const p = mount();
  const serialChannels = [
    { id: 'uart-a', name: '设备 A', path: '/remote/a.log', host: 'nas-dev', connected: true },
    { id: 'uart-b', name: '设备 B', path: '/remote/b.log', host: 'nas-dev', connected: false },
  ];
  p.snapshot({ ...active, serialChannels });
  assert.match(p.node('serialChannel').textContent, /设备 A.*已连接/);
  p.node('serialChannel').value = 'uart-a';
  p.node('serialChannel').fire('change');
  p.node('serialForm').fire('submit');
  const request = commands(p, 'bindSerial')[0];
  assert.equal(request.channelId, 'uart-a');
  assert.equal(request.host, 'nas-dev');
  assert.equal(request.path, '/remote/a.log');
  assert.doesNotMatch(JSON.stringify(p.states), /uart-a|\/remote\/a.log/);
  p.snapshot({ ...active, serialChannels, serialChannelId: 'uart-a', serialPath: '/remote/a.log', serialHost: 'nas-dev' });
  p.receive({ type: 'events', events: [
    { source: 'serial', channelId: 'uart-b', serialPath: '/remote/b.log', message: 'WRONG_CHANNEL' },
    { source: 'serial', channelId: 'uart-a', serialPath: '/remote/a.log', message: 'RIGHT_CHANNEL' },
  ] });
  p.paint();
  assert.match(p.node('serialEvents').textContent, /RIGHT_CHANNEL/);
  assert.doesNotMatch(p.node('serialEvents').textContent, /WRONG_CHANNEL/);
  p.node('unbindSerial').fire('click');
  assert.equal(commands(p, 'bindSerial')[1].path, '');
  p.snapshot({ ...active, serialChannels });
  p.paint();
  assert.equal(p.node('unbindSerial').hidden, true);
  assert.doesNotMatch(p.node('serialEvents').textContent, /RIGHT_CHANNEL/);
});

test('independent views never reuse request IDs and ACK releases pending write after a newer snapshot',()=>{
 const first=mount(),second=mount();assert.notEqual(first.sent[0].requestId,second.sent[0].requestId);
 first.snapshot({...active,revision:1});const sw=dpControl(first,'switch');sw.editor.value='false';sw.editor.fire('change');sw.send.fire('click');const requestId=commands(first,'sendDp')[0].requestId;
 first.snapshot({...active,revision:3});assert.equal(sw.send.disabled,true);
 first.receive({type:'ack',requestIds:[requestId]});assert.equal(sw.send.disabled,false);
});

test('MQTT controls wait for a selected device and use scoped nonce requests', () => {
  const p = mount();
  p.snapshot({ ...active, deviceId: '', schema: [], mqtt: { enabled: true, phase: 'idle' } });
  assert.match(p.node('mqttPhase').textContent, /未订阅/);
  assert.equal(p.node('startMqtt').disabled, true);
  p.node('startMqtt').fire('click');
  assert.equal(commands(p, 'startMqtt').length, 0);

  p.snapshot({ ...active, mqtt: { enabled: true, phase: 'idle' } });
  assert.equal(p.node('startMqtt').disabled, false);
  p.node('startMqtt').fire('click');
  p.node('startMqtt').fire('click');
  const [start] = commands(p, 'startMqtt');
  assert.equal(commands(p, 'startMqtt').length, 1);
  assert.ok(start.requestId.endsWith(':2'));
  assert.equal(start.homeId, 'home-a');
  assert.equal(start.deviceId, 'device-a');
  assert.equal(start.topic, undefined);

  p.snapshot({ ...active, mqtt: { enabled: true, phase: 'connecting' } });
  assert.match(p.node('mqttPhase').textContent, /正在订阅/);
  assert.equal(p.node('stopMqtt').disabled, false);
  p.snapshot({ ...active, mqtt: { enabled: true, phase: 'connected', rx: 4, tx: 2 } });
  assert.equal(p.node('mqttPhase').textContent, '已订阅');
  assert.match(p.node('mqttTraffic').textContent, /RX 4 · TX 2/);
  p.node('stopMqtt').fire('click');
  assert.equal(commands(p, 'stopMqtt')[0].deviceId, 'device-a');
  p.receive({ type: 'ack', requestIds: [commands(p, 'stopMqtt')[0].requestId] });
  assert.equal(p.node('stopMqtt').disabled, false);
  p.snapshot({ ...active, mqtt: { enabled: true, phase: 'error', message: '授权失败' } });
  assert.match(p.node('mqttPhase').textContent, /订阅失败/);
  assert.match(p.node('mqttStatus').textContent, /授权失败/);
});

test('MQTT retains metadata and scope across filters and distinguishes cloud and serial sources', () => {
  const p = mount();
  p.snapshot({ ...active, mqtt: { enabled: true, phase: 'connected' } });
  p.receive({ type: 'events', events: [
    { time: 1_760_000_000_000, source: 'mqtt', direction: 'rx', qos: 1, topic: 'device-a/status/<script>', deviceId: 'device-a', code: 'moisture', value: 21, rawHex: '0a15' },
    { time: 1_760_000_000_001, source: 'mqtt', direction: 'tx', qos: 0, topic: 'device-a/control', deviceId: 'device-a', code: 'switch', value: true },
    { time: 1_760_000_000_002, source: 'mqtt', direction: 'rx', qos: 0, topic: 'OTHER_DEVICE', deviceId: 'device-b' },
    { time: 1_760_000_000_003, source: 'mqtt', direction: 'rx', qos: 0, topic: 'UNSCOPED' },
    { time: 1_760_000_000_004, source: 'cloud_snapshot', topic: 'NOT_AN_MQTT_TOPIC', code: 'moisture', value: 20 },
    { time: 1_760_000_000_005, source: 'serial', message: 'Sample moisture' },
  ] });
  p.paint();
  assert.match(p.node('mqttEvents').textContent, /RX.*QoS 1.*device-a\/status\/<script>.*moisture = 21.*HEX.*0a15/);
  assert.match(p.node('mqttEvents').textContent, /TX.*QoS 0.*device-a\/control/);
  assert.doesNotMatch(p.node('mqttEvents').textContent, /OTHER_DEVICE|UNSCOPED|云端状态|Sample/);
  assert.match(p.node('tuyaEvents').textContent, /云端状态.*moisture = 20/);
  assert.doesNotMatch(p.node('tuyaEvents').textContent, /MQTT|NOT_AN_MQTT_TOPIC/);

  p.node('eventView').value = 'mqtt';
  p.node('eventView').fire('change');
  p.node('eventFilter').value = 'CONTROL';
  p.node('eventFilter').fire('input');
  p.paint();
  assert.equal(p.node('mqttPane').hidden, false);
  assert.equal(p.node('serialPane').hidden, true);
  assert.match(p.node('mqttEvents').textContent, /device-a\/control/);
  assert.doesNotMatch(p.node('mqttEvents').textContent, /device-a\/status/);
  assert.doesNotMatch(JSON.stringify(p.states), /CONTROL|device-a/);

  p.node('eventFilter').value = '';
  p.node('eventFilter').fire('input');
  p.node('eventView').value = 'merged';
  p.node('eventView').fire('change');
  p.paint();
  assert.match(p.node('mergedEvents').textContent, /MQTT.*RX.*MQTT.*TX.*云端状态.*串口/);
  p.snapshot({ ...active, deviceId: 'device-b' });
  p.paint();
  assert.doesNotMatch(p.node('mergedEvents').textContent, /device-a\/status|device-a\/control/);
  assert.match(p.node('mergedEvents').textContent, /Sample moisture/);
});

test('MQTT rows redact identifiable credentials and discard unapproved raw fields', () => {
  const p = mount();
  p.snapshot({ ...active, mqtt: { enabled: true, phase: 'connected' } });
  p.receive({ type: 'events', events: [
    { source: 'mqtt', deviceId: 'device-a', direction: 'rx', topic: 'device-a/status?sid=SID_VALUE', code: 'wifi_password', value: 'WIFI_VALUE', rawPayload: 'IGNORE_PAYLOAD', localKey: 'IGNORE_LOCAL_KEY' },
    { source: 'mqtt', deviceId: 'device-a', direction: 'rx', topic: 'device-a/status?mqttToken=TOKEN_VALUE', code: 'status', value: { ok: true, accessKey: 'ACCESS_VALUE' }, message: 'cookie=COOKIE_VALUE', rawHex: 'aaffffee' },
  ] });
  p.paint();
  assert.match(p.node('mqttEvents').textContent, /device-a\/status.*已隐藏.*status = .*"ok":true/);
  assert.doesNotMatch(p.node('mqttEvents').textContent, /SID_VALUE|WIFI_VALUE|IGNORE_PAYLOAD|IGNORE_LOCAL_KEY|ACCESS_VALUE|COOKIE_VALUE|TOKEN_VALUE|aaffffee/);
});

test('the default release hides MQTT and falls back from a saved MQTT view', () => {
  const p = mount({ eventView: 'mqtt' });
  p.snapshot({ ...active, mqtt: { enabled: false, phase: 'idle' } });
  p.paint();
  assert.equal(p.node('eventView').value, 'split');
  assert.doesNotMatch(p.node('eventView').textContent, /MQTT/);
  assert.equal(p.node('mqttControls').hidden, true);
  assert.equal(p.node('mqttPane').hidden, true);
  p.node('startMqtt').fire('click');
  assert.equal(commands(p, 'startMqtt').length, 0);

  p.receive({ type: 'events', events: [
    { source: 'mqtt', deviceId: 'device-a', direction: 'rx', topic: 'HIDDEN_MQTT' },
    { source: 'cloud_snapshot', deviceId: 'device-a', message: 'Visible snapshot' },
    { source: 'serial', message: 'Visible serial' },
  ] });
  p.paint();
  assert.match(p.node('tuyaEvents').textContent, /Visible snapshot/);
  assert.match(p.node('serialEvents').textContent, /Visible serial/);
  p.node('eventView').value = 'merged';
  p.node('eventView').fire('change');
  p.paint();
  assert.match(p.node('mergedEvents').textContent, /Visible snapshot.*Visible serial/);
  assert.doesNotMatch(p.node('mergedEvents').textContent, /HIDDEN_MQTT/);

  p.snapshot({ ...active, mqtt: { enabled: true, phase: 'connected' } });
  p.node('eventView').value = 'mqtt';
  p.node('eventView').fire('change');
  p.receive({ type: 'events', events: [
    { source: 'mqtt', deviceId: 'device-a', direction: 'rx', topic: 'OPTIONAL_MQTT' },
  ] });
  p.paint();
  assert.match(p.node('mqttEvents').textContent, /OPTIONAL_MQTT/);
  p.snapshot({ ...active, mqtt: { enabled: false, phase: 'idle' } });
  p.paint();
  assert.equal(p.node('eventView').value, 'split');
  assert.equal(p.node('mqttPane').hidden, true);
  p.node('eventView').value = 'merged';
  p.node('eventView').fire('change');
  p.paint();
  assert.doesNotMatch(p.node('mergedEvents').textContent, /OPTIONAL_MQTT/);
});
