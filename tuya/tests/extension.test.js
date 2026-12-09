'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { compileFunction } = require('node:vm');
const { Controller } = require('../src/controller');

const filename = require.resolve('../src/extension');
const source = readFileSync(filename, 'utf8');
const extensionRequire = createRequire(filename);
const disposable = { dispose() {} };

async function host(t, startBroker = async () => {}, activateOptions={}) {
  const calls = { starts: [], tails: [] };
  let provider, receive, sharedFrame, remote, controller;
  const commands = new Map();
  const mapping = {
    id: 'sensor', config: { name: 'Sensor', kind: 'serial', host: 'nas' },
    remote: { log: '/logs/sensor.log' }, phase: 'stopped', session: 'old',
  };
  const serialApi = {
    snapshot: () => ({ mappings: [mapping] }),
    subscribeData(fn) { sharedFrame = fn; return disposable; },
  };
  class FakeClient extends EventEmitter {
    setSession(value) { this.session = value; }
    getSession() { return this.session; }
    async homes() { return []; }
    close() {}
  }
  class FakeRemote extends EventEmitter {
    constructor() { super(); remote = this; this.state = { running: false }; }
    async start({ host }) {
      calls.starts.push(host);
      this.state = { running: true, host };
      this.emit('state', this.state);
    }
    async stop() { this.state = { running: false }; this.emit('state', this.state); }
    tail(path) { calls.tails.push(path); }
  }
  class HostController extends Controller {
    constructor(options) {
      super(options);
      controller = this;
      this.broker.start = startBroker;
    }
    restore() { this.restored = super.restore(); return this.restored; }
  }
  class DirectController extends HostController {
    constructor(options) {super({...options,client:new FakeClient(),store:{load:async()=>null,clear:async()=>{},save:async()=>{}}});this.state.remote={running:false,host:options.host,directLogin:true};}
    async restore(){calls.starts.push('direct');this.state.remote={...this.state.remote,running:true};this.publish();}
  }
  const vscode = {
    extensions: { getExtension: () => ({ isActive: true, exports: serialApi }) },
    commands: { registerCommand(id, handler) { commands.set(id, handler); return disposable; } },
    workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
    window: {
      createOutputChannel: () => ({ ...disposable, appendLine() {} }),
      registerWebviewViewProvider(_id, value) { provider = value; return disposable; },
    },
  };
  const mocks = {
    vscode,
    './controller': { Controller: HostController },
    './tuya_client': { TuyaClient: FakeClient },
    './remote': { RemoteBridge: FakeRemote },
    './remote_controller': {RemoteController:DirectController},
  };
  const entry = { exports: {} };
  const load = name => Object.hasOwn(mocks, name) ? mocks[name] : extensionRequire(name);
  compileFunction(source, ['require', 'module'], { filename })(load, entry);
  const emptyState = { get() {}, async update() {} };
  const context = {
    subscriptions: [], secrets: { get: async () => '{}', async delete() {} },
    globalState: emptyState, workspaceState: emptyState, extensionUri: {}, extensionPath: '/fixture',
  };
  const api=entry.exports.activate(context,activateOptions);
  t.after(() => entry.exports.deactivate());
  const view={
    webview: { onDidReceiveMessage(fn) { receive = fn; return disposable; }, async postMessage() {} },
    onDidDispose() {},
  };
  if(activateOptions.embedded)api.attachWebview(view.webview);else provider.resolveWebviewView(view);
  await controller.restored;
  await receive({ command: 'ready' });
  assert.equal(controller.state.phase, 'ready');
  return {
    api,calls, controller, mapping, remote, receive,
    logout: () => commands.get('tuyaDebug.logout')(),
    push: (session, text) => sharedFrame({
      type: 'rx', id: mapping.id, session, data: Buffer.from(text).toString('base64'),
    }),
  };
}

for (const action of ['logout', 'stopRemote']) {
  test(action + ' cancels host SSH startup while broker startup is pending', async t => {
    let signalStarted, release;
    const started = new Promise(resolve => { signalStarted = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const h = await host(t, () => { signalStarted(); return gate; });
    const opening = h.receive({ command: 'startRemote', host: 'nas' });
    await started;
    const oldToken = h.controller.broker.token;
    if (action === 'logout') await h.logout();
    else await h.receive({ command: 'stopRemote' });
    assert.ok(h.controller.broker.token !== oldToken, 'the previous capability must be revoked');
    release();
    await opening;
    assert.deepEqual(h.calls.starts, []);
  });
}

test('host delivers manual tail and switches exclusively to the bound live channel', async t => {
  const h = await host(t);
  const path = h.mapping.remote.log;
  const tail = text => h.remote.emit('message', { type: 'serial', path, text });
  await h.receive({ command: 'startRemote', host: 'nas' });
  await h.receive({ command: 'bindSerial', path, host: 'nas' });
  h.push('old', 'ignored-manual');
  tail('manual');
  await h.receive({ command: 'bindSerial', channelId: 'sensor' });
  assert.equal(h.calls.tails.at(-1), path);
  tail('offline');
  h.mapping.phase = 'connected';
  h.mapping.session = 'new';
  h.push('new', 'live');
  assert.equal(h.calls.tails.at(-1), '');
  tail('ignored-after-switch');
  h.push('old', 'ignored-stale-session');
  h.mapping.config.host = 'other';
  h.push('new', 'ignored-other-host');
  tail('ignored-other-binding');
  assert.deepEqual(h.controller.broker.events(0, 'serial').events.map(e => e.message),
    ['manual', 'offline', '[RX] live']);
});

test('embedded Tuya uses the supplied manager without activating another serial extension',async t=>{
 const api={snapshot:()=>({mappings:[]}),subscribeData:()=>disposable};
 const h=await host(t,async()=>{}, {embedded:true,serialApi:api});
 assert.deepEqual(h.api.snapshot().serialChannels,[]);
 assert.equal(typeof h.api.attachWebview,'function');
});

test('direct remote login switches backend and avoids the local reverse-forwarding broker',async t=>{
 const h=await host(t);
 const oldRevision=h.api.snapshot().revision;
 await h.receive({command:'setLoginLocation',location:'remote',host:'nas-dev'});
 assert.equal(h.api.snapshot().loginLocation,'remote');
 assert.equal(h.api.snapshot().remote.directLogin,true);
 assert.ok(h.api.snapshot().revision>oldRevision);
 assert.deepEqual(h.calls.starts,['direct']);
 await h.receive({command:'startRemote'});
 assert.ok(h.calls.starts.every(value=>value==='direct'));
 await h.receive({command:'setLoginLocation',location:'local',host:'nas-dev'});
 assert.equal(h.api.snapshot().loginLocation,'local');
});
