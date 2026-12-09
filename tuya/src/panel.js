'use strict';

const { randomBytes } = require('node:crypto');

function html(webview, extensionUri, options = {}) {
  const nonce = randomBytes(18).toString('base64');
  const embedded = options.embedded === true;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<title>涂鸦设备调试</title>
<style nonce="${nonce}">
:root {
  --surface: var(--vscode-editor-background);
  --raised: var(--vscode-sideBar-background, var(--vscode-editorWidget-background));
  --line: var(--vscode-panel-border, var(--vscode-widget-border, currentColor));
  --muted: var(--vscode-descriptionForeground);
  --accent: var(--vscode-textLink-foreground);
  --success: var(--vscode-testing-iconPassed, var(--accent));
  --warning: var(--vscode-editorWarning-foreground, var(--accent));
  --error: var(--vscode-errorForeground);
  --mono: var(--vscode-editor-font-family, ui-monospace, monospace);
  color-scheme: light;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body {
  margin: 0; padding: 0; color: var(--vscode-foreground); background: var(--surface);
  font: 13px/1.5 var(--vscode-font-family, system-ui, sans-serif);
}
body.vscode-dark, body.vscode-high-contrast { color-scheme: dark; }
button, input, select, textarea { font: inherit; }
button, input, select, textarea {
  border: 1px solid var(--vscode-input-border, var(--line)); border-radius: 4px; color: inherit;
  min-width: 0; min-height: 32px; padding: 5px 9px;
}
input, select, textarea { color: var(--vscode-input-foreground); background: var(--vscode-input-background); }
input::placeholder, textarea::placeholder { color: var(--vscode-input-placeholderForeground); }
button {
  background: var(--vscode-button-secondaryBackground);
  color: var(--vscode-button-secondaryForeground); white-space: nowrap; cursor: pointer;
}
button:not(:disabled):hover { background: var(--vscode-button-secondaryHoverBackground); }
button.primary {
  color: var(--vscode-button-foreground); background: var(--vscode-button-background);
  border-color: var(--vscode-button-border, transparent);
}
button.primary:not(:disabled):hover { background: var(--vscode-button-hoverBackground); }
button:disabled, select:disabled, input:disabled, textarea:disabled { opacity: .55; cursor: default; }
:focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: 2px; }
input[type=checkbox] { accent-color: var(--vscode-focusBorder); min-height: 0; margin: 0; }
h1, h2, h3, p { margin: 0; }
h1 { font-size: 19px; font-weight: 620; line-height: 1.15; }
h2 { font-size: 13px; font-weight: 620; }
h3 { font-size: 12px; font-weight: 620; }
label { display: block; color: var(--muted); font-size: 12px; }
label > select, label > input:not([type=checkbox]) { display: block; width: 100%; margin-top: 5px; }
code, output, .mono { font: 12px/1.5 var(--mono); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
small, .muted { color: var(--muted); }
small { display: block; font-size: 11px; }
main { max-width: 1500px; margin-inline: auto; padding: 20px clamp(12px, 2.25vw, 32px) 24px; }
body[data-embedded=true] main { padding:14px; }
body[data-embedded=true] h1 { font-size:14px; line-height:1.4; }
body[data-embedded=true] .topbar { margin-bottom:12px; }
body[data-embedded=true] .login-origin { margin-bottom:12px; }
.login-origin > summary { display:flex; align-items:center; justify-content:space-between; gap:12px; cursor:pointer; font-size:12px; font-weight:600; }
.login-origin > summary::before { content:'›'; display:inline-block; transform:rotate(0); }
.login-origin[open] > summary::before { transform:rotate(90deg); }
.login-origin > summary > span:first-child { margin-right:auto; }
.login-origin > summary > small { margin:0; font-weight:400; }
.login-origin[open] > summary { margin-bottom:12px; padding-bottom:10px; border-bottom:1px solid var(--line); }
.topbar, .brand, .top-actions, .section-head, .pane-head, .event-actions, .field-line {
  display: flex; align-items: center; gap: 9px;
}
.topbar { justify-content: space-between; gap: 16px; margin-bottom: 15px; }
.brand { gap: 11px; min-width: 0; }
.brand small { margin-top: 3px; }
.mark {
  width: 34px; height: 34px; flex: none; display: grid; place-items: center;
  color: var(--accent); background: var(--raised); border: 1px solid var(--line); border-radius: 6px;
}
.mark::before {
  content: ""; width: 15px; height: 12px; border-inline: 1px solid;
  background: linear-gradient(currentColor,currentColor) center top / 8px 1px no-repeat,
              linear-gradient(currentColor,currentColor) center center / 15px 1px no-repeat,
              linear-gradient(currentColor,currentColor) center bottom / 8px 1px no-repeat;
}
.top-actions, .event-actions { flex-wrap: wrap; justify-content: end; }
.pill {
  display: inline-flex; align-items: center; gap: 6px; padding: 3px 8px; min-height: 24px;
  border: 1px solid var(--line); border-radius: 4px; font-size: 11px; white-space: nowrap;
}
.pill::before, .source-name::before {
  content: ""; flex: none; width: 6px; height: 6px; border-radius: 50%; background: currentColor;
}
.pill[data-tone=good] { color: var(--success); }
.pill[data-tone=busy] { color: var(--warning); }
.pill[data-tone=bad], .problem { color: var(--error); }
.pill[data-tone=muted] { color: var(--muted); }
.notice {
  margin-bottom: 12px; border: 1px solid var(--line); border-left: 2px solid currentColor;
  border-radius: 4px; padding: 8px 11px; overflow-wrap: anywhere;
}
.card { min-width: 0; border: 1px solid var(--line); border-radius: 6px; overflow: hidden; }
.section-head {
  justify-content: space-between; padding: 11px 13px; background: var(--raised);
  border-bottom: 1px solid var(--line); min-height: 50px; flex-wrap: wrap;
}
.section-head h2, .pane-head h3 { color: var(--vscode-foreground); }
.login {
  display: grid; grid-template-columns: minmax(0, 1fr) minmax(202px, 250px); align-items: center;
  gap: clamp(14px, 4vw, 54px); padding: clamp(18px, 4vw, 42px);
  background: var(--raised); margin-bottom: 14px;
}
.login-copy { max-width: 52ch; }
.login-copy h2 { font-size: clamp(19px, 3vw, 27px); line-height: 1.2; }
.login-copy > p, .login-copy ol { margin-top: 11px; color: var(--muted); }
.login-copy ol { padding-left: 21px; margin-bottom: 17px; }
.login-copy li + li { margin-top: 3px; }
.login-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.qr-block {
  min-height: 208px; display: grid; gap: 8px; justify-items: center; align-content: center;
  border: 1px solid var(--line); border-radius: 5px; background: var(--surface); padding: 10px;
}
.qr-block img { width: 160px; height: 160px; object-fit: contain; image-rendering: pixelated; background: white; }
.qr-placeholder {
  width: 160px; min-height: 160px; display: grid; place-content: center; text-align: center;
  border: 1px dashed var(--line); color: var(--muted); padding: 12px; border-radius: 4px;
}
.qr-block p { color: var(--muted); text-align: center; font-size: 11px; min-height: 17px; }
.workspace { display: grid; grid-template-columns: minmax(205px, 24%) minmax(0, 1fr); gap: 13px; margin-bottom: 13px; }
.sidebar { background: var(--raised); }
.sidebar-body { padding: 13px; }
.devices-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin: 16px 0 8px; }
.device-list { display: grid; gap: 5px; max-height: 335px; overflow: auto; padding: 3px; margin: -3px; }
.device-list button {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  width: 100%; min-height: 37px; padding: 7px 8px; text-align: start; white-space: normal;
  border-color: transparent; color: var(--vscode-foreground); background: var(--surface);
}
.device-list button:not(:disabled):hover { background: var(--vscode-list-hoverBackground); }
.device-list button[aria-pressed=true] {
  color: var(--vscode-list-activeSelectionForeground); background: var(--vscode-list-activeSelectionBackground);
  border-color: var(--vscode-focusBorder); opacity: 1;
}
.device-name { overflow-wrap: anywhere; }
.device-state { white-space: nowrap; font-size: 11px; }
.device-state[data-online=true]::before { color: var(--success); content: "● "; }
.device-state:not([data-online=true])::before { content: "◌ "; }
.account { margin-top: 12px; overflow-wrap: anywhere; }
.inspector { display: flex; flex-direction: column; }
.device-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; min-width: 0; }
.device-meta small { overflow-wrap: anywhere; }
.inspector h2 { overflow-wrap: anywhere; }
.table-scroll { overflow: auto; max-height: 405px; }
table { border-collapse: separate; border-spacing: 0; width: 100%; table-layout: fixed; }
col.dp { width: 25%; } col.type { width: 16%; } col.current { width: 25%; } col.editor { width: 34%; }
th, td { text-align: start; vertical-align: top; padding: 10px 11px; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; }
th { position: sticky; top: 0; z-index: 1; background: var(--raised); color: var(--muted); font-size: 11px; font-weight: 600; }
tbody tr:last-child td { border-bottom: 0; }
.dp-code, .current-value, .dp-mode { display: block; margin-top: 3px; }
.dp-code { color: var(--accent); }
.current-value { white-space: pre-wrap; word-break: break-word; margin-top: 0; }
.current-value + small, .edit-error { margin-top: 4px; }
.control { display: flex; align-items: flex-start; gap: 6px; }
.control input, .control select, .control textarea { width: 100%; flex: 1; }
.control textarea { min-height: 48px; resize: vertical; }
.control button { flex: none; }
.empty { padding: 15px 13px; color: var(--muted); }
.inspector > .empty { flex: 1; display: grid; place-items: center; min-height: 158px; text-align: center; }
.toolbar-status { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.activity > .section-head { align-items: center; }
.event-actions label { display: flex; gap: 6px; align-items: center; white-space: nowrap; }
.event-actions #eventView { width: auto; margin: 0; }
.event-actions #eventFilter { width: min(144px, 35vw); margin: 0; }
.login-origin { margin-bottom: 14px; padding: 12px 14px; }
.login-origin .field-line { display: flex; align-items: end; flex-wrap: wrap; gap: 10px; }
.login-origin label { flex: 1; min-width: 130px; }
.login-origin small { display: block; margin-top: 7px; color: var(--muted); }
.bindings { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr); border-bottom: 1px solid var(--line); }
.bindings[data-mqtt=true] { grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, .8fr); }
.binding { min-width: 0; padding: 11px 13px; }
.binding + .binding { border-left: 1px solid var(--line); }
.bind-top { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 4px 8px; margin-bottom: 8px; }
.field-line { align-items: end; flex-wrap: wrap; }
.field-line label { min-width: 95px; flex: 1; }
.serial-form .field-line > label:first-child { flex: .65; }
.remote-command { display: block; overflow-wrap: anywhere; margin-top: 6px; color: var(--accent); user-select: text; white-space: pre-wrap; }
.mqtt-controls { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.mqtt-status { margin-top: 6px; overflow-wrap: anywhere; }
.streams { display: grid; grid-template-columns: minmax(0, 1fr); --split-columns: 2; }
.streams[data-mqtt=true] { --split-columns: 3; }
.streams[data-view=split] { grid-template-columns: repeat(var(--split-columns), minmax(0, 1fr)); }
.stream { min-width: 0; }
.streams[data-view=split] .stream + .stream:not([hidden]) { border-left: 1px solid var(--line); }
.pane-head { justify-content: space-between; min-height: 33px; padding: 6px 12px; background: var(--raised); border-bottom: 1px solid var(--line); }
.source-name { display: inline-flex; align-items: center; gap: 6px; }
.source-name::before { background: var(--accent); }
#serialHeading::before { background: var(--success); }
#mqttHeading::before { background: var(--warning); }
.event-list { height: clamp(162px, 25vh, 300px); overflow: auto; padding: 4px 0; }
.event-row {
  display: grid; grid-template-columns: minmax(86px, max-content) minmax(0, 1fr); gap: 8px;
  padding: 4px 12px; border-bottom: 1px solid var(--line);
}
.event-row:last-child { border-bottom: 0; }
.event-row time { align-self: start; color: var(--muted); white-space: nowrap; }
.event-row .event-text { display: block; white-space: pre-wrap; overflow-wrap: anywhere; }
.event-source { display: inline-block; margin-right: 6px; color: var(--accent); font-size: 11px; }
.event-source[data-serial=true] { color: var(--success); }
.event-source[data-mqtt=true], .packet-meta { color: var(--warning); }
.packet-meta { display: block; font-size: 11px; font-weight: 620; }
.packet-topic, .packet-hex { display: block; }
.packet-hex { color: var(--muted); }
@media (max-width: 960px) {
  .field-line { gap: 6px; }
  .serial-form .field-line > label:first-child { flex: 1 0 100%; }
  .streams[data-view=split] .event-row { grid-template-columns: 1fr; gap: 1px; }
}
@media (max-width: 740px) {
  .workspace { grid-template-columns: 1fr; }
  .sidebar-body { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px 13px; }
  .devices-head { align-self: end; margin: 0; }
  .device-list { grid-column: 2; max-height: 170px; }
  .sidebar-body > .muted { grid-column: 2; }
  .account { grid-column: 1; margin: 0; grid-row: 2; }
  .binding .field-line { align-items: end; }
  .bindings, .bindings[data-mqtt=true], .streams[data-view=split] { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .binding.mqtt-binding, .streams[data-view=split] #mqttPane { grid-column: 1/-1; border-left: 0; border-top: 1px solid var(--line); }
  .event-row { grid-template-columns: 1fr; gap: 1px; }
}
@media (max-width: 540px) {
  .topbar { align-items: start; }
  .top-actions { gap: 5px; }
  .brand { gap: 7px; }
  .brand .mark { display: none; }
  .login, .bindings, .bindings[data-mqtt=true], .streams[data-view=split] { grid-template-columns: 1fr; }
  .binding + .binding, .streams[data-view=split] .stream + .stream:not([hidden]) { border-left: 0; border-top: 1px solid var(--line); }
  .qr-block { min-height: 190px; }
  .serial-form .field-line > label:first-child { flex: 1 0 100%; }
  .event-actions { justify-content: start; }
  .event-row, .streams[data-view=split] .event-row { grid-template-columns: minmax(86px, max-content) minmax(0, 1fr); gap: 8px; }
  .table-scroll { max-height: none; }
  table, tbody { display: block; }
  colgroup { display: none; }
  thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  tbody tr { display: grid; grid-template-columns: 1fr 1fr; border-bottom: 1px solid var(--line); }
  tbody tr:last-child { border-bottom: 0; }
  td { display: block; padding: 7px 9px; border: 0; }
  td:last-child::before, td:nth-child(3)::before {
    display: block; content: attr(data-label); color: var(--muted); font-size: 11px; margin-bottom: 4px;
  }
  td:last-child { grid-column: 1/-1; }
}
</style>
</head>
<body data-embedded="${embedded}">
<main>
  <header class="topbar">
    <div class="brand">
      ${embedded ? '' : '<span class="mark" aria-hidden="true"></span>'}
      <div><h1>${embedded ? '云端设备' : '涂鸦设备调试'}</h1>${embedded ? '' : '<small>Smart Life · DP 与串口联调</small>'}</div>
    </div>
    <div class="top-actions">
      <span id="authState" class="pill" data-tone="muted" role="status">正在初始化</span>
      <button type="button" id="refresh" hidden>刷新</button>
      <button type="button" id="logout" hidden>退出账号</button>
    </div>
  </header>
  <p id="problem" class="notice problem" role="alert" hidden></p>
  <p id="notice" class="notice toolbar-status" role="status" hidden></p>

  ${embedded ? '<details id="connectionSettings" class="card login-origin" open><summary><span>连接设置</span><small id="connectionSummary">Mac 本机</small></summary>' : '<section class="card login-origin" aria-label="登录位置">'}
    <div class="field-line">
      <label>登录位置<select id="loginLocation"><option value="local">Mac 本机</option><option value="remote">远端 SSH 主机</option></select></label>
      <label id="loginHostLabel">SSH 主机<input id="loginSshHost" type="text" value="nas-dev" maxlength="100" spellcheck="false" autocomplete="off"></label>
      <button type="button" id="applyLoginLocation" disabled>应用</button>
    </div>
    <small id="loginLocationStatus" role="status">选择登录与运行涂鸦接口的位置。</small>
  ${embedded ? '</details>' : '</section>'}

  <section id="login" class="card login" aria-labelledby="loginTitle">
    <div class="login-copy">
      <h2 id="loginTitle">扫码连接 Smart Life</h2>
      <ol>
        <li>打开 Smart Life App，在右上角打开扫一扫。</li>
        <li>扫描右侧二维码，并在手机上确认授权。</li>
        <li>选择对应家庭和设备，查看其数据点。</li>
      </ol>
      <div class="login-actions">
        <button class="primary" type="button" id="startLogin" disabled>生成登录二维码</button>
        <button type="button" id="cancelLogin" hidden>取消扫码</button>
      </div>
    </div>
    <div class="qr-block">
      <div id="qrPlaceholder" class="qr-placeholder">等待生成二维码</div>
      <img id="qrImage" width="160" height="160" alt="Smart Life 登录二维码" hidden>
      <p id="qrStatus" role="status"></p>
    </div>
  </section>

  <div id="workspace" class="workspace" hidden>
    <section class="card sidebar" aria-labelledby="browserTitle">
      <div class="section-head"><h2 id="browserTitle">家庭与设备</h2></div>
      <div class="sidebar-body">
        <label>家庭<select id="home" disabled></select></label>
        <div class="devices-head"><h3>设备</h3><small id="deviceCount"></small></div>
        <div id="deviceList" class="device-list" aria-label="家庭设备列表"></div>
        <p id="deviceListStatus" class="muted" role="status"></p>
        <small id="account" class="account"></small>
      </div>
    </section>

    <section class="card inspector" id="dpPanel" aria-labelledby="dpHeading">
      <div class="section-head">
        <div><h2 id="dpHeading">数据点</h2><small id="deviceInfo" class="mono" hidden></small></div>
        <div class="device-meta">
          <small id="dpCount"></small>
          <span id="deviceOnline" class="pill" hidden></span>
        </div>
      </div>
      <p id="dpEmpty" class="empty" role="status">选择设备查看数据点。</p>
      <div id="dpTable" class="table-scroll" hidden>
        <table aria-labelledby="dpHeading">
          <colgroup><col class="dp"><col class="type"><col class="current"><col class="editor"></colgroup>
          <thead><tr><th scope="col">数据点</th><th scope="col">类型 / 权限</th><th scope="col">当前值</th><th scope="col">待下发值</th></tr></thead>
          <tbody id="dpRows"></tbody>
        </table>
      </div>
    </section>
  </div>

  <section class="card activity" aria-labelledby="activityTitle">
    <div class="section-head">
      <div><h2 id="activityTitle">联调事件</h2><small id="transportMode" hidden></small></div>
      <div class="event-actions">
        <label>显示<select id="eventView"><option value="split">分栏</option><option value="tuya">涂鸦事件</option><option value="serial">串口日志</option><option value="merged">合并时间线</option></select></label>
        <label>筛选<input id="eventFilter" type="search" placeholder="主题 / 关键词" spellcheck="false" autocomplete="off" maxlength="120"></label>
        <label><input type="checkbox" id="follow">跟随最新</label>
        <button type="button" id="clearEvents">清空事件</button>
      </div>
    </div>
    <div id="bindings" class="bindings">
      <form id="serialForm" class="binding serial-form" aria-labelledby="serialTitle">
        <div class="bind-top"><h3 id="serialTitle">串口日志绑定</h3><small id="serialStatus" role="status">未绑定</small></div>
        <div class="field-line">
          <label>串口通道<select id="serialChannel"><option value="">手动输入路径</option></select></label>
          <label id="serialPathRow">日志路径<input id="serialPath" type="text" placeholder="/路径/serial.log" spellcheck="false" autocomplete="off" maxlength="2048"></label>
          <button type="submit" id="bindSerial">绑定</button>
          <button type="button" id="unbindSerial" hidden>解绑</button>
        </div>
      </form>
      <section class="binding" aria-labelledby="remoteTitle">
        <div class="bind-top"><h3 id="remoteTitle">NAS 调试接口</h3><small id="remoteStatus" role="status">未启动</small></div>
        <div class="field-line">
          <label id="remoteHostRow">SSH 主机<select id="remoteHost"><option value="nas-dev">nas-dev</option></select></label>
          <button type="button" id="startRemote" disabled>启动接口</button>
          <button type="button" id="stopRemote" hidden>停止接口</button>
        </div>
        <code id="remoteCommand" class="remote-command" hidden></code>
      </section>
      <section class="binding mqtt-binding" id="mqttControls" aria-labelledby="mqttTitle" hidden>
        <div class="bind-top"><h3 id="mqttTitle">MQTT 监听</h3><span id="mqttPhase" class="pill" data-tone="muted" role="status">未订阅</span></div>
        <div class="mqtt-controls">
          <button type="button" id="startMqtt" disabled>开启监听</button>
          <button type="button" id="stopMqtt" hidden disabled>停止监听</button>
          <small id="mqttTraffic" class="mono" hidden></small>
        </div>
        <small id="mqttStatus" class="mqtt-status" role="status" hidden></small>
      </section>
    </div>
    <div id="streams" class="streams" data-view="split">
      <section class="stream" id="tuyaPane" aria-labelledby="tuyaHeading">
        <div class="pane-head"><h3 id="tuyaHeading" class="source-name">涂鸦事件</h3><small id="tuyaCount"></small></div>
        <div id="tuyaEvents" class="event-list" role="log" aria-label="涂鸦事件" aria-live="off" tabindex="0"></div>
      </section>
      <section class="stream" id="serialPane" aria-labelledby="serialHeading">
        <div class="pane-head"><h3 id="serialHeading" class="source-name">串口日志</h3><small id="serialCount"></small></div>
        <div id="serialEvents" class="event-list" role="log" aria-label="串口日志" aria-live="off" tabindex="0"></div>
      </section>
      <section class="stream" id="mqttPane" aria-labelledby="mqttHeading" hidden>
        <div class="pane-head"><h3 id="mqttHeading" class="source-name">MQTT 日志</h3><small id="mqttCount"></small></div>
        <div id="mqttEvents" class="event-list" role="log" aria-label="MQTT 日志" aria-live="off" tabindex="0"></div>
      </section>
      <section class="stream" id="mergedPane" aria-labelledby="mergedHeading" hidden>
        <div class="pane-head"><h3 id="mergedHeading">合并时间线</h3><small id="mergedCount"></small></div>
        <div id="mergedEvents" class="event-list" role="log" aria-label="涂鸦与串口事件" aria-live="off" tabindex="0"></div>
      </section>
    </div>
  </section>
</main>
<script nonce="${nonce}">(${runPanel.toString()})(${JSON.stringify(nonce)},${JSON.stringify(embedded)});</script>
</body>
</html>`;
}

function runPanel(viewId, embedded) {
  'use strict';

  const vscode = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  const saved = vscode.getState() || {};
  const editorRows = new Map();
  const sessionPhases = new Set(['ready', 'loadingHomes', 'loadingDevices', 'loadingDevice']);
  const typeLabels = { bool: '布尔', value: '数值', enum: '枚举', string: '字符串', raw: 'RAW / HEX', bitmap: '位图' };
  const modeLabels = { r: '只读', ro: '只读', rw: '读写', wr: '读写', w: '只写' };
  const eventLimit = 300;
  const eventLanes = ['tuya', 'serial', 'mqtt', 'merged'];
  const eventViewOptions = [['split', '分栏'], ['tuya', '涂鸦事件'], ['serial', '串口日志'], ['merged', '合并时间线']];
  const mqttPhases = {
    idle: ['未订阅', 'muted'], connecting: ['正在订阅', 'busy'],
    connected: ['已订阅', 'good'], error: ['订阅失败', 'bad'],
  };
  const mqttPrivateKey = /(?:密码|签名|password|passwd|credential|secret|token|(?:local|session|access|private|api)[ _-]*key|^(?:sid|cookie|set-cookie|authorization|signature|sign)$)/i;

  let state = { phase: 'initial' };
  let lastRevision = -1;
  let requestNumber = 0;
  let navigation;
  let authAction;
  let loginLocationRequest;
  let loginDraftDirty = false;
  let serialRequest;
  let settingsSession;
  let remoteRequest;
  let mqttRequest;
  let renderedMqttPhase;
  let renderedMqttEnabled;
  let qr;
  let qrTimer;
  let qrExpired = false;
  let qrProblem = '';
  let message = '';
  let dpSignature;
  let homeSignature;
  let devicesSignature;
  let channelSignature;
  let writeRequests = new Map();
  let serialDraftDirty = typeof saved.serialDraft === 'string';
  let events = [];
  let eventPaintPending = false;

  $('eventView').value = eventViewOptions.some(([value]) => value === saved.eventView) ? saved.eventView : 'split';
  $('follow').checked = saved.follow !== false;
  $('serialPath').value = serialDraftDirty ? saved.serialDraft.slice(0, 2048) : '';
  $('remoteHost').value = 'nas-dev';
  $('loginLocation').value = 'local';
  $('loginSshHost').value = 'nas-dev';

  function storeOptions() {
    const options = { eventView: $('eventView').value, follow: $('follow').checked };
    if (serialDraftDirty) options.serialDraft = $('serialPath').value;
    vscode.setState(options);
  }

  function post(command, payload = {}) {
    const requestId = viewId + ':' + (++requestNumber);
    vscode.postMessage({ command, requestId, ...payload });
    return requestId;
  }

  function element(tag, content, className) {
    const node = document.createElement(tag);
    if (content !== undefined) node.textContent = content;
    if (className) node.className = className;
    return node;
  }

  function option(value, label = value) {
    const node = element('option', label);
    node.value = value;
    return node;
  }

  function subset(list) {
    return Array.isArray(list) ? list : [];
  }

  function id(value) {
    return value === undefined || value === null ? '' : String(value);
  }

  function selectedDevice() {
    return subset(state.devices).find(device => id(device.id) === id(state.deviceId));
  }

  function signedIn() {
    return authAction !== 'logout' && (sessionPhases.has(state.phase) ||
      (state.phase === 'error' && Boolean(state.accountLabel)));
  }

  function busy() {
    return Boolean(navigation || (state.busy ?? state.phase.startsWith('loading')));
  }

  function loading(phase) {
    return state.phase === phase && state.busy !== false;
  }

  function onlineLabel(device) {
    if (device.online === true) return '在线';
    if (device.online === false) return '离线';
    return '在线状态未知';
  }

  function setBadge(node, text, tone) {
    node.textContent = text;
    node.dataset.tone = tone;
  }

  function resetQr() {
    if (qrTimer !== undefined) clearTimeout(qrTimer);
    qrTimer = undefined;
    qr = undefined;
    qrExpired = false;
    qrProblem = '';
    $('qrImage').removeAttribute('src');
  }

  function timeNumber(value) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value > 0 && value < 100_000_000_000 ? value * 1000 : value;
    }
    return typeof value === 'string' ? Date.parse(value) : NaN;
  }

  function loginChoiceChanged() {
    const location = state.loginLocation === 'remote' ? 'remote' : 'local';
    return $('loginLocation').value !== location ||
      (location === 'remote' && $('loginSshHost').value.trim() !== (state.loginHost || 'nas-dev'));
  }

  function renderLoginLocation() {
    if (!loginDraftDirty && !loginLocationRequest) {
      $('loginLocation').value = state.loginLocation === 'remote' ? 'remote' : 'local';
      $('loginSshHost').value = state.loginHost || 'nas-dev';
    }
    const remote = $('loginLocation').value === 'remote';
    const blocked = Boolean(loginLocationRequest || state.loginConnecting || authAction ||
      state.phase === 'qrPending' || busy() || writeRequests.size);
    $('loginLocation').disabled = blocked;
    $('loginSshHost').disabled = blocked;
    $('loginHostLabel').hidden = !remote;
    const changed = loginChoiceChanged();
    const reconnect = remote && state.loginLocation === 'remote' && !state.remote?.running && !state.remote?.connecting;
    $('applyLoginLocation').disabled = blocked || (!changed && !reconnect);
    $('applyLoginLocation').textContent = loginLocationRequest || state.loginConnecting ? '正在连接…' :
      remote ? (changed ? '应用并连接' : '连接') : '应用';
    $('loginLocationStatus').textContent = state.loginConnecting ? '正在连接远端登录服务…' :
      state.loginLocation === 'remote' ? '账号登录与涂鸦接口运行在 ' + (state.loginHost || 'nas-dev') + '，Mac 仅显示二维码和操作界面。' :
      '账号登录与涂鸦接口运行在 Mac 本机。';
    if (embedded) {
      const inSession = signedIn();
      if (settingsSession !== inSession) $('connectionSettings').open = !inSession || loginDraftDirty || Boolean(loginLocationRequest);
      settingsSession = inSession;
      $('connectionSummary').textContent = state.loginConnecting ? '正在连接…' :
        state.loginLocation === 'remote' ? '远端 · ' + (state.loginHost || 'nas-dev') : 'Mac 本机';
    }
  }

  function renderAuth() {
    const inSession = signedIn();
    const starting = authAction === 'startLogin';
    const ending = authAction === 'cancelLogin' || authAction === 'logout';
    const waiting = !ending && !qrExpired && (starting || state.phase === 'qrPending');
    const remaining = qr ? Math.ceil((qr.expiresAt - Date.now()) / 1000) : 0;
    const expired = qrExpired || state.phase === 'expired' || Boolean(qr && remaining <= 0);
    const showQr = !inSession && waiting && !expired && Boolean(qr);

    $('workspace').hidden = !inSession;
    $('login').hidden = inSession;
    $('refresh').hidden = !inSession;
    $('refresh').disabled = busy();
    $('logout').hidden = !inSession;
    $('startLogin').disabled = (waiting && !expired && !qrProblem) || state.phase === 'initial' || ending || Boolean(loginLocationRequest || state.loginConnecting) || loginChoiceChanged();
    $('startLogin').textContent = expired || qrProblem ? '重新生成二维码' : starting ? '正在生成…' : '生成登录二维码';
    $('cancelLogin').hidden = !waiting || expired;
    $('qrImage').hidden = !showQr;
    $('qrPlaceholder').hidden = showQr;

    if (showQr) {
      if ($('qrImage').src !== qr.image) $('qrImage').src = qr.image;
      $('qrStatus').textContent = '等待手机确认 · ' + remaining + ' 秒后过期';
    } else {
      $('qrImage').removeAttribute('src');
      $('qrPlaceholder').textContent = expired ? '二维码已过期' : waiting ? '正在生成二维码…' : '等待生成二维码';
      $('qrStatus').textContent = qrProblem || (expired ? '二维码已过期，请重新生成。' :
        state.phase === 'signedOut' && state.message?.includes('已过期') ? state.message : '');
    }

    if (ending) setBadge($('authState'), authAction === 'logout' ? '正在退出' : '正在取消', 'busy');
    else if (inSession) setBadge($('authState'), '已授权', 'good');
    else if (expired) setBadge($('authState'), '二维码已过期', 'bad');
    else if (waiting) setBadge($('authState'), '等待扫码', 'busy');
    else if (state.phase === 'error') setBadge($('authState'), '授权失败', 'bad');
    else setBadge($('authState'), state.phase === 'initial' ? '正在初始化' : '未授权', 'muted');
  }

  function tickQr() {
    if (!qr) return;
    if (qr.expiresAt <= Date.now()) {
      resetQr();
      qrExpired = true;
      authAction = undefined;
      renderAuth();
      return;
    }
    renderAuth();
    qrTimer = setTimeout(tickQr, Math.min(1000, qr.expiresAt - Date.now()));
  }

  function receiveQr(data) {
    if (authAction !== 'startLogin' && (state.phase !== 'qrPending' || authAction || qrExpired)) return;
    const image = data.imageDataUrl;
    const expiresAt = timeNumber(data.expiresAt);
    resetQr();
    if (image === '' && expiresAt === 0) {
      renderAuth();
      return;
    }
    if (typeof image !== 'string' || image.length > 500_000 ||
        !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(image) || !Number.isFinite(expiresAt)) {
      qrProblem = '二维码无法显示，请重新生成。';
      renderAuth();
      return;
    }
    qr = { image, expiresAt };
    tickQr();
  }

  function renderMessages() {
    const problem = message || (state.phase === 'error' ? state.message : '');
    $('problem').hidden = !problem;
    $('problem').textContent = problem || '';

    const notice = !problem && state.message && state.phase !== 'signedOut' && state.phase !== 'qrPending' &&
      state.phase !== 'expired' && state.message !== '已授权' ? state.message : '';
    $('notice').hidden = !notice;
    $('notice').textContent = notice || '';
  }

  function renderBrowser() {
    const homeId = navigation?.command === 'selectHome' ? navigation.value : id(state.homeId);
    const deviceId = navigation?.command === 'selectDevice' ? navigation.value : id(state.deviceId);
    const inSession = signedIn();
    const homes = inSession ? subset(state.homes) : [];
    const devices = inSession && (!navigation || navigation.command !== 'selectHome') ?
      subset(state.devices).filter(device => !device.homeId || id(device.homeId) === homeId) : [];
    const loadingHomes = loading('loadingHomes');
    const loadingDevices = navigation?.command === 'selectHome' || loading('loadingDevices');
    const loadingDevice = navigation?.command === 'selectDevice' || loading('loadingDevice');
    const nextHomes = JSON.stringify([loadingHomes, homes]);
    if (nextHomes !== homeSignature) {
      homeSignature = nextHomes;
      const caption = loadingHomes ? '正在读取家庭…' : homes.length ? '请选择家庭' : '暂无家庭';
      $('home').replaceChildren(option('', caption), ...homes.map(home => option(id(home.id), home.name || '未命名家庭')));
    }
    $('home').value = homeId;
    $('home').disabled = !inSession || busy() || !homes.length;

    const lock = !inSession || busy();
    const nextDevices = JSON.stringify([devices, deviceId, lock]);
    if (nextDevices !== devicesSignature) {
      devicesSignature = nextDevices;
      $('deviceList').replaceChildren(...devices.map(device => {
        const button = element('button');
        const label = element('span', device.name || '未命名设备', 'device-name');
        const indicator = element('span', onlineLabel(device), 'device-state');
        indicator.dataset.online = String(device.online);
        button.append(label, indicator);
        button.type = 'button';
        button.disabled = lock || id(device.id) === deviceId;
        button.setAttribute('aria-pressed', String(id(device.id) === deviceId));
        button.addEventListener('click', () => pick('selectDevice', 'deviceId', id(device.id)));
        return button;
      }));
    }
    $('deviceCount').textContent = homeId && !loadingDevices ? devices.length + ' 台' : '';
    $('deviceListStatus').textContent = loadingDevices ? '正在读取设备…' : loadingDevice ? '正在读取数据点…' :
      !homeId ? '请选择家庭。' : !devices.length ? '该家庭暂无设备。' : '';
    $('account').textContent = inSession ? state.accountLabel || '' : '';
  }

  function rowType(row) {
    const type = String(row.type || '').toLowerCase();
    return type === 'boolean' ? 'bool' : type;
  }

  function dpEditor(row) {
    const type = rowType(row);
    if (type === 'bool' || type === 'enum') {
      const choices = type === 'bool' ? [['true', 'true · 开'], ['false', 'false · 关']] :
        subset(row.values?.range).map((value, index) => [String(index), value || '（空字符串）']);
      const editor = element('select');
      const placeholder = option('', '选择值');
      placeholder.disabled = true;
      editor.append(placeholder, ...choices.map(([value, label]) => option(value, label)));
      editor.value = '';
      return editor;
    }
    if (type === 'raw') {
      const editor = element('textarea');
      editor.rows = 2;
      editor.placeholder = '"0A01"';
      editor.spellcheck = false;
      return editor;
    }
    if (type === 'value' || type === 'bitmap' || type === 'string') {
      const editor = element('input');
      editor.type = type === 'string' ? 'text' : 'number';
      editor.placeholder = type === 'string' ? '输入字符串' : '输入整数';
      editor.autocomplete = 'off';
      editor.spellcheck = false;
      if (editor.type === 'number') {
        const { min, max, step } = row.values || {};
        if (Number.isSafeInteger(min)) editor.min = String(min);
        if (Number.isSafeInteger(max)) editor.max = String(max);
        editor.step = Number.isSafeInteger(step) && step > 0 ? String(step) : '1';
      }
      return editor;
    }
    return undefined;
  }

  function rowHint(row) {
    const type = rowType(row);
    const { min, max, step, scale, unit, maxlen } = row.values || {};
    if (type === 'value') {
      const bounds = Number.isFinite(min) && Number.isFinite(max) ? min + '…' + max : '';
      return [
        bounds, step > 1 ? '步长 ' + step : '', scale > 0 ? '编码值 · 小数位 ' + scale : '', unit,
      ].filter(Boolean).join(' · ');
    }
    if (type === 'string' && Number.isFinite(maxlen)) return '最长 ' + maxlen + ' 字节（UTF-8）';
    if (type === 'raw') return '输入带双引号的十六进制，例如上方格式。';
    if (type === 'bitmap' && Number.isFinite(maxlen)) return '位宽 ' + maxlen;
    return '';
  }

  function rowValue(view) {
    const type = rowType(view.row);
    const raw = view.editor.value;
    const values = view.row.values || {};
    if (type === 'bool') {
      if (raw === 'true' || raw === 'false') return { value: raw === 'true' };
      return { error: '请选择 true 或 false。' };
    }
    if (type === 'enum') {
      const match = /^\d+$/.test(raw) ? subset(values.range)[Number(raw)] : undefined;
      return match === undefined ? { error: '请选择设备支持的值。' } : { value: match };
    }
    if (type === 'string') {
      if (new TextEncoder().encode(raw).length > (values.maxlen ?? 65535)) return { error: '字符串超过最大字节数。' };
      return { value: raw };
    }
    if (type === 'raw') {
      let value;
      try { value = JSON.parse(raw); } catch {
        return { error: '请输入有效的 JSON。' };
      }
      if (typeof value !== 'string' || value.length / 2 > (values.maxlen ?? 65535) ||
        !/^(?:[0-9a-f]{2})+$/i.test(value)) return { error: '请输入带双引号的十六进制字节串，并检查长度。' };
      return { value };
    }

    const value = Number(raw);
    if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(value)) return { error: '请输入整数。' };
    const { min, max, step } = values;
    if ((Number.isFinite(min) && value < min) || (Number.isFinite(max) && value > max) ||
      (type === 'bitmap' && (value < 0 || value >= 2 ** (values.maxlen ?? 53)))) return { error: '数值超出设备范围。' };
    if (type === 'value' && Number.isSafeInteger(step) && step > 0 && (value - (Number.isSafeInteger(min) ? min : 0)) % step !== 0) {
      return { error: '数值不符合设备步长。' };
    }
    return { value };
  }

  function newRow(row, deviceId, homeId) {
    const type = rowType(row);
    const mode = String(row.mode || '').toLowerCase();
    const tr = element('tr');
    tr.dataset.code = row.code;
    const title = element('td', row.name || '未命名数据点');
    title.append(element('code', row.code + (id(row.id) ? ' · #' + id(row.id) : ''), 'dp-code'));
    const permissions = element('td', typeLabels[type] || type || '未知类型');
    permissions.append(element('small', modeLabels[mode] || '权限未知', 'dp-mode'));
    const currentCell = element('td');
    currentCell.dataset.label = '当前值';
    const current = element('code', '—', 'current-value');
    currentCell.append(current);
    const controlCell = element('td');
    controlCell.dataset.label = '待下发值';
    const writable = mode === 'w' || mode === 'rw' || mode === 'wr';
    const editor = writable ? dpEditor(row) : undefined;
    const hint = rowHint(row);
    const view = { tr, row, current, editor, homeId, deviceId, dirty: false };
    if (editor) {
      const line = element('div', undefined, 'control');
      const send = element('button', '下发', 'primary');
      const error = element('small', '', 'edit-error problem');
      error.setAttribute('role', 'status');
      editor.setAttribute('aria-label', (row.name || row.code) + '待下发值');
      send.type = 'button';
      send.setAttribute('aria-label', '下发 ' + (row.name || row.code));
      line.append(editor, send);
      controlCell.append(line);
      if (hint) controlCell.append(element('small', hint));
      controlCell.append(error);
      Object.assign(view, { send, error });
      const update = () => {
        view.dirty = true;
        error.textContent = '';
        editor.removeAttribute('aria-invalid');
        updateRow(view);
      };
      editor.addEventListener('input', update);
      editor.addEventListener('change', update);
      send.addEventListener('click', () => sendValue(view));
    } else {
      controlCell.append(element('small', writable ? '当前类型没有编辑器' : mode === 'r' || mode === 'ro' ? '只读' : '—'));
      if (hint) currentCell.append(element('small', hint));
    }
    tr.append(title, permissions, currentCell, controlCell);
    return view;
  }

  function displayValue(value, limit = 2048, replacer) {
    if (value === undefined) return '—';
    const text = JSON.stringify(value, replacer);
    if (typeof text !== 'string') return '—';
    return text.length > limit ? text.slice(0, limit) + '…' : text;
  }

  function canWrite(view) {
    const device = selectedDevice();
    return signedIn() && !busy() && device?.online === true && view.homeId === id(state.homeId) &&
      view.deviceId === id(state.deviceId) && editorRows.get(view.row.code) === view;
  }

  function updateRow(view) {
    const { row, current, editor, send } = view;
    const dps = state.dps || {};
    const value = Object.hasOwn(dps, row.code) ? dps[row.code] : dps[row.id];
    const isWriteOnly = String(row.mode || '').toLowerCase() === 'w';
    const currentText = isWriteOnly ? '—' : displayValue(value);
    if (current.textContent !== currentText) current.textContent = currentText;
    if (!editor) return;
    const pending = writeRequests.has(row.code);
    editor.disabled = !canWrite(view) || pending;
    send.disabled = editor.disabled || !view.dirty;
    send.textContent = pending ? '下发中…' : '下发';
  }

  function sendValue(view) {
    if (!canWrite(view) || !view.dirty || writeRequests.has(view.row.code)) return;
    const parsed = rowValue(view);
    view.error.textContent = parsed.error || '';
    if (parsed.error) {
      view.editor.setAttribute('aria-invalid', 'true');
      return;
    }
    message = '';
    renderMessages();
    const { homeId, deviceId, row } = view;
    const requestId = post('sendDp', { code: row.code, value: parsed.value, homeId, deviceId });
    writeRequests.set(row.code, requestId);
    updateRow(view);
  }

  function renderRows() {
    const inSession = signedIn();
    const device = inSession && !navigation ? selectedDevice() : undefined;
    const reading = navigation?.command === 'selectDevice' || loading('loadingDevice');
    const usable = device && !reading;
    const rows = usable ? subset(state.schema).filter(row => row && typeof row.code === 'string' && row.code) : [];
    const nextSignature = JSON.stringify([usable ? id(state.homeId) : '', usable ? id(device.id) : '', rows]);
    if (nextSignature !== dpSignature) {
      dpSignature = nextSignature;
      editorRows.clear();
      for (const row of rows) {
        if (!editorRows.has(row.code)) editorRows.set(row.code, newRow(row, id(device.id), id(state.homeId)));
      }
      $('dpRows').replaceChildren(...[...editorRows.values()].map(view => view.tr));
    }
    for (const view of editorRows.values()) updateRow(view);
    $('dpHeading').textContent = usable ? device.name || '数据点' : '数据点';
    $('deviceInfo').hidden = !usable;
    $('deviceInfo').textContent = usable ? 'ID ' + id(device.id) + (device.pid ? ' · PID ' + device.pid : '') : '';
    $('dpCount').textContent = usable ? 'DP ' + editorRows.size : '';
    $('deviceOnline').hidden = !usable;
    if (usable) setBadge($('deviceOnline'), onlineLabel(device), device.online ? 'good' : 'muted');
    $('dpTable').hidden = editorRows.size === 0;
    $('dpEmpty').hidden = editorRows.size > 0;
    $('dpEmpty').textContent = reading ? '正在读取设备数据点…' : usable ? '该设备未返回数据点模型。' : '选择设备查看数据点。';
  }

  function pick(command, key, value) {
    if (!signedIn() || busy() || !value || id(state[key]) === value) return;
    const choices = command === 'selectHome' ? subset(state.homes) : subset(state.devices)
      .filter(device => !device.homeId || id(device.homeId) === id(state.homeId));
    if (!choices.some(item => id(item.id) === value)) return;
    message = '';
    writeRequests.clear();
    clearCloud();
    const requestId = post(command, { [key]: value });
    navigation = { command, key, value, requestId };
    render();
  }

  let channelDraft;

  function selectedChannel() {
    return subset(state.serialChannels).find(channel => id(channel.id) === id($('serialChannel').value));
  }

  function renderBindings() {
    const channels = subset(state.serialChannels);
    const nextChannels = JSON.stringify(channels);
    if (nextChannels !== channelSignature) {
      channelSignature = nextChannels;
      $('serialChannel').replaceChildren(option('', '手动输入路径'), ...channels.map(channel => {
        const status = channel.connected === true ? ' · 已连接' : ' · 未连接';
        const host = channel.host ? ' · ' + channel.host : '';
        return option(id(channel.id), (channel.name || '串口通道') + host + status);
      }));
    }
    const chosen = channelDraft ?? (serialDraftDirty ? '' : id(state.serialChannelId));
    $('serialChannel').value = channels.some(channel => id(channel.id) === chosen) ? chosen : '';
    if (!serialDraftDirty && channelDraft === undefined) $('serialPath').value = state.serialPath || '';
    $('serialPath').disabled = Boolean(serialRequest);
    $('serialChannel').disabled = Boolean(serialRequest);
    $('serialPathRow').hidden = embedded && Boolean(selectedChannel());
    $('bindSerial').disabled = Boolean(serialRequest || (!$('serialPath').value.trim() && !selectedChannel()));
    const selectedId = id(selectedChannel()?.id);
    const unchangedBinding = Boolean(state.serialPath || state.serialChannelId) &&
      selectedId === id(state.serialChannelId) && $('serialPath').value.trim() === (state.serialPath || '');
    $('bindSerial').hidden = embedded && unchangedBinding && !serialRequest;
    $('unbindSerial').hidden = !(state.serialPath || state.serialChannelId);
    $('unbindSerial').disabled = Boolean(serialRequest);
    $('serialStatus').textContent = serialRequest ? (serialRequest.path ? '正在绑定…' : '正在更新绑定…') :
      state.serialStatus || (state.serialPath ? '已绑定' + (state.serialHost ? ' · ' + state.serialHost : '') : '未绑定');

    const remote = state.remote || {};
    const running = remote.running === true;
    $('remoteHostRow').hidden = embedded && (state.loginLocation === 'remote' || remote.directLogin === true);
    $('remoteHost').disabled = running || Boolean(remoteRequest);
    $('startRemote').hidden = running || embedded && (state.loginLocation === 'remote' || remote.directLogin === true);
    $('startRemote').disabled = !signedIn() || busy() || Boolean(remoteRequest);
    $('stopRemote').hidden = !running;
    $('stopRemote').disabled = Boolean(remoteRequest);
    $('remoteStatus').textContent = remoteRequest ? (remoteRequest.command === 'startRemote' ? '正在启动…' : '正在停止…') :
      running ? '运行中 · ' + (remote.host || 'nas-dev') : '未启动';
    $('remoteCommand').hidden = !running || !remote.command;
    $('remoteCommand').textContent = running && typeof remote.command === 'string' ? remote.command : '';
  }

  function bindSerial(detach) {
    if (serialRequest) return;
    const channel = detach ? undefined : selectedChannel();
    const path = detach ? '' : $('serialPath').value.trim();
    if (!detach && !path && !channel) return;
    message = '';
    const channelId = detach ? '' : id(channel?.id);
    const host = channel?.host || '';
    serialRequest = { requestId: post('bindSerial', { path, channelId, host }), path, channelId };
    render();
  }

  function toggleRemote(command) {
    if (remoteRequest) return;
    const start = command === 'startRemote';
    if (start && (!signedIn() || busy() || state.remote?.running)) return;
    if (!start && !state.remote?.running) return;
    message = '';
    remoteRequest = { command, requestId: post(command, start ? { host: $('remoteHost').value } : {}) };
    render();
  }

  function mqttText(text, limit) {
    if (typeof text !== 'string') return '';
    return text.slice(0, limit)
      .replace(/(\b(?:authorization|cookie|set-cookie)\s*:\s*)[^\r\n]*/gi, '$1[已隐藏]')
      .replace(/((?:\b(?:sid|password|passwd|cookie|(?:(?:access|refresh|mqtt|auth|session)[ _-]*)?token|signature|sign|authorization|(?:local|session|access|private|api)[ _-]*key)|密码|签名)["']?\s*[:=]\s*)(?:bearer\s+)?(?:"[^"]*"|'[^']*'|[^&\s,;]+)/gi, '$1[已隐藏]');
  }

  function mqttState() {
    const mqtt = state.mqtt;
    return mqttEnabled() && signedIn() && !navigation && state.deviceId && Object.hasOwn(mqttPhases, mqtt?.phase) ? mqtt : { phase: 'idle' };
  }

  function mqttEnabled() {
    return state.mqtt?.enabled === true;
  }

  function eventView() {
    const view = $('eventView').value;
    return view === 'split' || (eventLanes.includes(view) && (view !== 'mqtt' || mqttEnabled())) ? view : 'split';
  }

  function canStartMqtt() {
    return mqttEnabled() && signedIn() && !busy() && selectedDevice() && subset(state.schema).length &&
      (mqttState().phase === 'idle' || mqttState().phase === 'error');
  }

  function mqttIsActive(phase) {
    return phase === 'connecting' || phase === 'connected';
  }

  function renderMqtt() {
    const enabled = mqttEnabled();
    if (renderedMqttEnabled !== enabled) {
      renderedMqttEnabled = enabled;
      const view = eventView();
      const choices = enabled ? [...eventViewOptions, ['mqtt', 'MQTT 日志']] : eventViewOptions;
      $('eventView').replaceChildren(...choices.map(([value, label]) => option(value, label)));
      $('eventView').value = view;
      $('mqttControls').hidden = !enabled;
      $('bindings').dataset.mqtt = String(enabled);
      $('streams').dataset.mqtt = String(enabled);
      if (!enabled) {
        mqttRequest = undefined;
        events = events.filter(event => event.source !== 'mqtt');
      }
      scheduleEvents();
    }
    const mqtt = mqttState();
    if (renderedMqttPhase !== mqtt.phase) {
      renderedMqttPhase = mqtt.phase;
      scheduleEvents();
    }
    const active = mqttIsActive(mqtt.phase);
    const phase = mqttRequest?.command === 'stopMqtt' ? ['正在停止', 'busy'] :
      mqttRequest?.command === 'startMqtt' ? mqttPhases.connecting : mqttPhases[mqtt.phase];
    setBadge($('mqttPhase'), ...phase);
    $('startMqtt').hidden = active;
    $('startMqtt').disabled = Boolean(mqttRequest || !canStartMqtt());
    $('stopMqtt').hidden = !active;
    $('stopMqtt').disabled = Boolean(mqttRequest || navigation);
    const status = mqttText(mqtt.message, 320);
    $('mqttStatus').hidden = !status;
    $('mqttStatus').textContent = status;
    const rx = Number.isSafeInteger(mqtt.rx) && mqtt.rx >= 0 ? mqtt.rx : 0;
    const tx = Number.isSafeInteger(mqtt.tx) && mqtt.tx >= 0 ? mqtt.tx : 0;
    $('mqttTraffic').hidden = !active && !rx && !tx;
    $('mqttTraffic').textContent = 'RX ' + rx + ' · TX ' + tx;
  }

  function toggleMqtt(command) {
    if (mqttRequest || navigation) return;
    const phase = mqttState().phase;
    if (command === 'startMqtt' ? !canStartMqtt() : !mqttIsActive(phase)) return;
    message = '';
    const requestId = post(command, { homeId: id(state.homeId), deviceId: id(state.deviceId) });
    mqttRequest = { command, requestId, phase };
    render();
  }

  function render() {
    renderLoginLocation();
    renderAuth();
    renderMessages();
    renderBrowser();
    renderRows();
    renderBindings();
    renderMqtt();
    const polling = signedIn() && state.transport === 'cloud_snapshot';
    $('transportMode').hidden = !polling;
    $('transportMode').textContent = polling ? '云端轮询 · 每 3 秒刷新' : '';
  }

  function settleSnapshot(next, reply) {
    if (!next || typeof next.phase !== 'string') return;
    if (Number.isSafeInteger(next.revision)) {
      if (next.revision <= lastRevision) return;
      lastRevision = next.revision;
    }

    const transientAuth = sessionPhases.has(next.phase) || next.phase === 'qrPending' ||
      (next.phase === 'error' && next.accountLabel);
    if (authAction === 'logout' || authAction === 'cancelLogin') {
      if (transientAuth) return;
      authAction = undefined;
    } else if (authAction === 'startLogin' && next.phase !== 'signedOut') {
      authAction = undefined;
    }

    if (next.phase !== 'qrPending' && authAction !== 'startLogin') resetQr();
    if (navigation) {
      const finished = !(next.busy ?? next.phase.startsWith('loading'));
      if (reply === navigation.requestId || (finished && id(next[navigation.key]) === navigation.value) ||
          next.phase === 'error' || !transientAuth) navigation = undefined;
    }
    if (serialRequest) {
      const bound = id(next.serialChannelId) === serialRequest.channelId &&
        (serialRequest.channelId || id(next.serialPath) === serialRequest.path);
      if (reply === serialRequest.requestId || (bound && !next.busy)) {
        serialRequest = undefined;
        if (bound) {
          serialDraftDirty = false;
          channelDraft = undefined;
          storeOptions();
        }
      }
    }
    if (remoteRequest && (reply === remoteRequest.requestId ||
      (remoteRequest.command === 'startRemote') === Boolean(next.remote?.running))) remoteRequest = undefined;
    if (mqttRequest && (reply === mqttRequest.requestId || (next.mqtt?.phase !== undefined &&
      next.mqtt.phase !== mqttRequest.phase &&
      (mqttRequest.command === 'startMqtt' || !mqttIsActive(next.mqtt.phase))))) mqttRequest = undefined;
    for (const [code, requestId] of writeRequests) {
      if (reply === requestId) writeRequests.delete(code);
    }
    if (state.homeId !== next.homeId || state.deviceId !== next.deviceId ||
        (signedIn() && !transientAuth)) {
      writeRequests.clear();
      mqttRequest = undefined;
      clearCloud();
    }
    if (state.serialPath !== next.serialPath || state.serialChannelId !== next.serialChannelId) {
      events = events.filter(event => event.source !== 'serial');
      scheduleEvents();
    }
    if (loginDraftDirty && !next.loginConnecting &&
      $('loginLocation').value === (next.loginLocation === 'remote' ? 'remote' : 'local') &&
      ($('loginLocation').value !== 'remote' || $('loginSshHost').value.trim() === (next.loginHost || 'nas-dev'))) {
      loginLocationRequest = undefined;
      loginDraftDirty = false;
    }
    state = next;
    render();
  }

  function showError(data) {
    const { requestId } = data;
    const generic = requestId === undefined;
    message = typeof data.message === 'string' && data.message ? data.message : '操作失败，请重试。';
    if (generic || authAction) {
      authAction = undefined;
      if (state.phase === 'qrPending' && !qr) qrProblem = '无法完成扫码，请重新生成。';
    }
    if (generic || requestId === navigation?.requestId) navigation = undefined;
    if (generic || requestId === serialRequest?.requestId) serialRequest = undefined;
    if (generic || requestId === remoteRequest?.requestId) remoteRequest = undefined;
    if (generic || requestId === mqttRequest?.requestId) mqttRequest = undefined;
    if (generic || requestId === loginLocationRequest?.requestId) loginLocationRequest = undefined;
    for (const [code, activeRequest] of writeRequests) {
      if (generic || requestId === activeRequest) writeRequests.delete(code);
    }
    render();
  }

  function eventLabel(source) {
    if (source === 'serial') return '串口';
    if (source === 'mqtt') return 'MQTT';
    if (source === 'cloud_snapshot') return '云端状态';
    if (source === 'dp-write') return '下发';
    return '涂鸦';
  }

  function timestamp(value) {
    const date = new Date(value);
    const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(part => String(part).padStart(2, '0')).join(':');
    return time + '.' + String(date.getMilliseconds()).padStart(3, '0');
  }

  function eventRow(event, merged) {
    const serial = event.source === 'serial';
    const mqtt = event.source === 'mqtt';
    const row = element('div', undefined, 'event-row');
    const time = element('time', timestamp(event.time), 'mono');
    time.dateTime = new Date(event.time).toISOString();
    time.title = time.dateTime;

    const body = element('div');
    if (merged || (!serial && !mqtt)) {
      const source = element('span', eventLabel(event.source), 'event-source');
      source.dataset.serial = String(serial);
      source.dataset.mqtt = String(mqtt);
      body.append(source);
    }
    if (mqtt) {
      const meta = event.direction.toUpperCase() + (event.qos === undefined ? '' : ' · QoS ' + event.qos);
      body.append(element('span', meta, 'mono packet-meta'));
      if (event.topic) body.append(element('code', event.topic, 'packet-topic'));
    }
    if (event.code) body.append(element('code', event.code + (event.valueText === undefined ? '' : ' = ' + event.valueText)));
    if (event.rawHex) body.append(element('code', 'HEX ' + event.rawHex, 'packet-hex'));
    if (event.message) body.append(element('span', event.message, 'mono event-text'));
    row.append(time, body);
    return row;
  }

  function paintLane(name, rows, empty) {
    const lane = $(name + 'Events');
    const oldTop = lane.scrollTop;
    const merged = name === 'merged';
    lane.replaceChildren(...(rows.length ? rows.map(event => eventRow(event, merged)) : [element('p', empty, 'empty')]));
    $(name + 'Count').textContent = rows.length + ' 条';
    lane.scrollTop = $('follow').checked ? lane.scrollHeight : oldTop;
  }

  function scheduleEvents() {
    if (eventPaintPending) return;
    eventPaintPending = true;
    requestAnimationFrame(() => {
      eventPaintPending = false;
      const view = eventView();
      const keyword = $('eventFilter').value.trim().toLowerCase();
      const matching = keyword ? events.filter(event => [
        eventLabel(event.source), event.direction, event.topic, event.code,
        event.valueText, event.message, event.rawHex,
      ].some(field => field?.toLowerCase().includes(keyword))) : events;
      const emptyText = {
        merged: '尚无联调事件。', tuya: '选择设备后查看云端状态与下发记录。',
        serial: '绑定串口日志后查看输出。', mqtt: '选择设备并开启 MQTT 监听。',
      };
      if (mqttState().phase === 'connected') emptyText.mqtt = '等待 MQTT 报文。';
      else if (mqttState().phase === 'connecting') emptyText.mqtt = '正在建立 MQTT 订阅。';
      $('streams').dataset.view = view;
      for (const lane of eventLanes) {
        const visible = (lane !== 'mqtt' || mqttEnabled()) &&
          (lane === view || (view === 'split' && lane !== 'merged'));
        $(lane + 'Pane').hidden = !visible;
        if (visible) {
          paintLane(lane, matching.filter(event => lane === 'merged' ||
            (lane === 'tuya' ? event.source !== 'serial' && event.source !== 'mqtt' : event.source === lane)),
          keyword ? '没有匹配的事件。' : emptyText[lane]);
        }
      }
    });
  }

  function clearCloud() {
    events = events.filter(event => event.source === 'serial');
    scheduleEvents();
  }

  function mqttPacket(event, code) {
    let redacted = mqttPrivateKey.test(code);
    const clean = (text, limit) => {
      const display = mqttText(text, limit);
      if (typeof text === 'string' && display !== text.slice(0, limit)) redacted = true;
      return display;
    };
    const topic = clean(event.topic, 512);
    const message = clean(event.message, 1024);
    let valueText;
    if (event.value !== undefined) {
      valueText = mqttPrivateKey.test(code) ? '[已隐藏]' : displayValue(event.value, 1024, (key, value) => {
        if (mqttPrivateKey.test(key)) {
          redacted = true;
          return '[已隐藏]';
        }
        return typeof value === 'string' ? clean(value, 1024) : value;
      });
    }
    const hex = !redacted && typeof event.rawHex === 'string' ? event.rawHex.slice(0, 512) : '';
    return {
      direction: event.direction,
      qos: [0, 1, 2].includes(event.qos) ? event.qos : undefined,
      topic, message, valueText,
      rawHex: /^(?:[a-f0-9]{2})+$/i.test(hex) ? hex + (event.rawHex.length > 512 ? '…' : '') : '',
    };
  }

  function receiveEvents(batch) {
    const incoming = [];
    for (const event of subset(batch).slice(-eventLimit)) {
      if (!event || typeof event.source !== 'string') continue;
      const serial = event.source === 'serial';
      if (!serial && (!signedIn() || navigation || (event.deviceId && id(event.deviceId) !== id(state.deviceId)))) continue;
      if (serial && (serialRequest ||
          (event.serialPath && id(event.serialPath) !== id(state.serialPath)) ||
          (event.channelId && id(event.channelId) !== id(state.serialChannelId)))) continue;
      const mqtt = event.source === 'mqtt';
      if (mqtt && (!mqttEnabled() || !event.deviceId || !['rx', 'tx'].includes(event.direction))) continue;
      const time = timeNumber(event.time);
      const code = id(event.code).slice(0, 120);
      const details = mqtt ? mqttPacket(event, code) : {
        message: typeof event.message === 'string' ? event.message.slice(0, 4096) : '',
        valueText: event.value === undefined ? undefined : displayValue(event.value, 1024),
      };
      incoming.push({
        time: Number.isFinite(time) && Math.abs(time) <= 8.64e15 ? time : Date.now(),
        source: event.source,
        code, ...details,
      });
    }
    if (!incoming.length) return;
    events = events.concat(incoming).sort((a, b) => a.time - b.time).slice(-eventLimit);
    scheduleEvents();
  }

  window.addEventListener('message', event => {
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'snapshot') settleSnapshot(data.state, data.requestId);
    else if (data.type === 'qr') receiveQr(data);
    else if (data.type === 'events') receiveEvents(data.events);
    else if (data.type === 'error') showError(data);
    else if (data.type === 'ack') {
      const ids = new Set(data.requestIds || []);
      for (const [code, requestId] of writeRequests) if (data.reset || ids.has(requestId)) writeRequests.delete(code);
      if (data.reset || ids.has(navigation?.requestId)) navigation = undefined;
      if (data.reset || ids.has(serialRequest?.requestId)) serialRequest = undefined;
      if (data.reset || ids.has(remoteRequest?.requestId)) remoteRequest = undefined;
      if (data.reset || ids.has(mqttRequest?.requestId)) mqttRequest = undefined;
      if (data.reset || ids.has(loginLocationRequest?.requestId)) loginLocationRequest = undefined;
      render();
    }
  });

  $('loginLocation').addEventListener('change', () => { loginDraftDirty = true; render(); });
  $('loginSshHost').addEventListener('input', () => { loginDraftDirty = true; render(); });
  $('applyLoginLocation').addEventListener('click', () => {
    if ($('applyLoginLocation').disabled) return;
    const location = $('loginLocation').value, host = $('loginSshHost').value.trim();
    if (location === 'remote' && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(host)) {
      message = '请输入有效的 SSH 配置主机别名。'; render(); return;
    }
    message = '';
    const requestId = post('setLoginLocation', { location, host });
    loginLocationRequest = { requestId, location, host };
    render();
  });
  $('startLogin').addEventListener('click', () => {
    if ($('startLogin').disabled || signedIn()) return;
    resetQr();
    message = '';
    authAction = 'startLogin';
    post('startLogin');
    render();
  });
  $('cancelLogin').addEventListener('click', () => {
    if ($('cancelLogin').hidden) return;
    resetQr();
    message = '';
    authAction = 'cancelLogin';
    post('cancelLogin');
    render();
  });
  $('logout').addEventListener('click', () => {
    if (!signedIn()) return;
    resetQr();
    clearCloud();
    writeRequests.clear();
    mqttRequest = undefined;
    navigation = undefined;
    message = '';
    authAction = 'logout';
    post('logout');
    render();
  });
  $('refresh').addEventListener('click', () => {
    if (!signedIn() || busy()) return;
    message = '';
    renderMessages();
    post('refresh');
  });
  $('home').addEventListener('change', () => pick('selectHome', 'homeId', $('home').value));
  $('serialChannel').addEventListener('change', () => {
    channelDraft = id($('serialChannel').value);
    $('serialPath').value = selectedChannel()?.path || '';
    serialDraftDirty = false;
    storeOptions();
    renderBindings();
  });
  $('serialPath').addEventListener('input', () => {
    channelDraft = '';
    serialDraftDirty = true;
    storeOptions();
    renderBindings();
  });
  $('serialForm').addEventListener('submit', event => {
    event.preventDefault();
    bindSerial(false);
  });
  $('unbindSerial').addEventListener('click', () => bindSerial(true));
  $('startRemote').addEventListener('click', () => toggleRemote('startRemote'));
  $('stopRemote').addEventListener('click', () => toggleRemote('stopRemote'));
  $('startMqtt').addEventListener('click', () => toggleMqtt('startMqtt'));
  $('stopMqtt').addEventListener('click', () => toggleMqtt('stopMqtt'));
  $('eventFilter').addEventListener('input', scheduleEvents);
  $('eventView').addEventListener('change', () => {
    $('eventView').value = eventView();
    storeOptions();
    scheduleEvents();
  });
  $('follow').addEventListener('change', () => {
    storeOptions();
    if ($('follow').checked) scheduleEvents();
  });
  $('clearEvents').addEventListener('click', () => {
    events = [];
    scheduleEvents();
  });

  render();
  scheduleEvents();
  post('ready');
}

module.exports = { html };
