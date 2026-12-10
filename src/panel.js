'use strict';

const { randomBytes } = require('node:crypto');
const { createLogBuffer } = require('./log_model');

function monitorPane(index) {
  const name = '窗格 ' + (index + 1);
  const id = 'pane' + index;
  return `<section class="panel monitor-pane" id="${id}" aria-label="${name}" hidden>
    <div class="pane-header">
      <div class="pane-tools">
        <select id="${id}Channel" aria-label="${name}的通道"><option value="">选择串口通道</option></select>
        <button type="button" id="${id}Swap" title="与下一个窗格换位">换位</button>
        <button type="button" id="${id}Max" aria-pressed="false">放大</button>
      </div>
      <div class="pane-details"><span class="badge" id="${id}Badge" data-phase="idle"><span class="dot" aria-hidden="true"></span><span id="${id}Phase">未选择</span></span><span id="${id}Rate">— 波特</span><span id="${id}Counts">RX 0 B · TX 0 B</span></div>
      <div class="pane-tools">
        <input type="search" id="${id}Search" placeholder="筛选日志" aria-label="筛选${name}的日志" maxlength="200" spellcheck="false">
        <label class="check"><input type="checkbox" id="${id}Follow" checked>跟随</label>
        <button type="button" id="${id}Clear">清空</button>
      </div>
    </div>
    <div class="pane-body"><pre id="${id}Log" tabindex="0" aria-label="${name}的日志"></pre><p class="empty" id="${id}Empty">选择串口通道</p></div>
  </section>`;
}

function html(webview, extensionUri, monitorPrefs = {}, options = {}) {
  const nonce = randomBytes(18).toString('base64');
  const embedded = options.embedded === true;
  const preferences = JSON.stringify(monitorPrefs || {}).replace(/</g,'\\u003c');
  return String.raw`<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<title>串口映射</title>
<style nonce="${nonce}">
:root { color-scheme: light; }
body.vscode-dark,body.vscode-high-contrast { color-scheme:dark; }
body.vscode-light,body.vscode-high-contrast-light { color-scheme:light; }
* { box-sizing: border-box; }
body { margin:0; padding:24px; color:var(--vscode-foreground); background:var(--vscode-editor-background); font:13px/1.5 var(--vscode-font-family, system-ui, sans-serif); }
button,input,select,textarea { font:inherit; }
button { display:inline-flex; align-items:center; justify-content:center; gap:6px; min-height:30px; padding:5px 12px; border:1px solid var(--vscode-button-border, transparent); border-radius:5px; color:var(--vscode-button-secondaryForeground); background:var(--vscode-button-secondaryBackground); cursor:pointer; white-space:nowrap; }
button:hover:not(:disabled) { background:var(--vscode-button-secondaryHoverBackground); }
button.primary { color:var(--vscode-button-foreground); background:var(--vscode-button-background); }
button.primary:hover:not(:disabled) { background:var(--vscode-button-hoverBackground); }
button:disabled { opacity:.5; cursor:default; }
:focus-visible { outline:2px solid var(--vscode-focusBorder); outline-offset:2px; }
input,select,textarea { width:100%; min-width:0; padding:7px 9px; border:1px solid var(--vscode-input-border, var(--vscode-widget-border, transparent)); border-radius:5px; background:var(--vscode-input-background); color:var(--vscode-input-foreground); }
input::placeholder,textarea::placeholder { color:var(--vscode-input-placeholderForeground); }
input:disabled,select:disabled { opacity:.6; }
textarea { min-height:74px; resize:vertical; font-family:var(--vscode-editor-font-family, monospace); font-size:12px; line-height:1.6; }
fieldset { border:0; margin:0; padding:0; min-width:0; }
label { display:block; font-size:12px; color:var(--vscode-descriptionForeground); }
label input,label select { margin-top:5px; }
svg { width:16px; height:16px; flex-shrink:0; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
main { max-width:1100px; margin:0 auto; }
body[data-embedded=true] { padding:14px; }
body[data-embedded=true] .top { margin-bottom:12px; }
body[data-embedded=true] h1 { font-size:14px; letter-spacing:0; }
body[data-embedded=true] .channel-bar { padding:10px 12px; gap:7px; margin-bottom:12px; }
body[data-embedded=true] .card { padding:13px; }
.top { display:flex; align-items:center; justify-content:space-between; gap:16px; margin-bottom:22px; }
.brand { display:flex; align-items:center; gap:12px; }
.brand-icon { width:38px; height:38px; display:grid; place-items:center; border-radius:10px; color:var(--vscode-textLink-foreground); background:var(--vscode-textBlockQuote-background, var(--vscode-editorWidget-background)); border:1px solid var(--vscode-widget-border, transparent); }
.brand-icon svg { width:23px; height:23px; }
h1 { margin:0; font-size:21px; font-weight:600; letter-spacing:-.3px; }
.sub { margin:3px 0 0; color:var(--vscode-descriptionForeground); font-size:12px; }
.badge { display:inline-flex; align-items:center; gap:7px; border:1px solid var(--vscode-widget-border, var(--vscode-panel-border)); border-radius:99px; padding:5px 11px; background:var(--vscode-editorWidget-background); font-size:12px; white-space:nowrap; }
.dot { width:7px; height:7px; border-radius:50%; background:var(--vscode-descriptionForeground); }
.badge[data-phase="connected"] .dot { background:var(--vscode-testing-iconPassed, #388a34); }
.badge[data-phase="starting"] .dot { background:var(--vscode-editorWarning-foreground, #9d7200); }
.badge[data-phase="error"] .dot { background:var(--vscode-errorForeground); }
.route { display:grid; grid-template-columns:minmax(0,1fr) 30px minmax(0,1fr); align-items:stretch; gap:10px; }
.panel { border:1px solid var(--vscode-panel-border); border-radius:9px; background:var(--vscode-editor-background); overflow:hidden; }
.card { padding:17px; }
.card-head { display:flex; align-items:center; gap:8px; margin-bottom:16px; }
.card-head h2,.section-title { font-size:13px; font-weight:600; margin:0; }
.kicker { font:10px var(--vscode-editor-font-family, monospace); color:var(--vscode-descriptionForeground); margin-left:auto; letter-spacing:.7px; }
.pair { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:12px; margin-top:12px; }
.route-arrow { display:flex; align-items:center; justify-content:center; color:var(--vscode-textLink-foreground); }
.route-arrow svg { width:25px; height:25px; }
.device-line { display:flex; gap:7px; align-items:end; }
.device-line label { flex:1; min-width:0; }
.icon-button { width:32px; min-width:32px; height:34px; padding:5px; }
.hint { margin:9px 0 0; color:var(--vscode-descriptionForeground); font-size:11px; }
.advanced { margin-top:14px; padding:0 16px; }
summary { cursor:pointer; color:var(--vscode-descriptionForeground); font-size:12px; padding:12px 0; user-select:none; }
.advanced-grid { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:12px; margin-bottom:14px; }
.raw { display:grid; grid-template-columns:90px minmax(0,1fr); gap:7px 12px; padding:12px 0 15px; margin:0; border-top:1px solid var(--vscode-panel-border); font-size:11px; }
.raw dt { color:var(--vscode-descriptionForeground); }
.raw dd { margin:0; overflow-wrap:anywhere; font-family:var(--vscode-editor-font-family,monospace); user-select:text; }
.connect-row { display:flex; align-items:center; justify-content:space-between; gap:14px; margin:16px 0 20px; }
.message { margin:0; font-size:12px; color:var(--vscode-descriptionForeground); overflow-wrap:anywhere; }
.message.error { color:var(--vscode-errorForeground); }
.actions { display:flex; gap:8px; flex-shrink:0; }
.log-header { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px; padding:12px 15px; border-bottom:1px solid var(--vscode-panel-border); background:var(--vscode-editorWidget-background); }
.log-heading { display:flex; align-items:center; gap:8px; }
.counters { display:flex; gap:16px; font:11px var(--vscode-editor-font-family,monospace); font-variant-numeric:tabular-nums; }
.counters span { color:var(--vscode-descriptionForeground); margin-right:4px; }
.log-body { position:relative; }
pre { margin:0; padding:14px 15px; min-height:220px; height:clamp(220px,33vh,430px); overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere; font:12px/1.65 var(--vscode-editor-font-family,monospace); tab-size:4; user-select:text; }
.empty { position:absolute; inset:0; display:flex; align-items:center; justify-content:center; flex-direction:column; pointer-events:none; gap:7px; color:var(--vscode-descriptionForeground); font-size:12px; padding:24px; text-align:center; }
.empty svg { width:30px; height:30px; margin-bottom:5px; }
.empty strong { font-weight:500; }
.empty small { font-size:11px; }
.log-footer { display:flex; gap:12px; justify-content:space-between; align-items:center; flex-wrap:wrap; border-top:1px solid var(--vscode-panel-border); padding:9px 14px; }
.log-footer .actions button { min-height:26px; padding:3px 8px; font-size:11px; }
.check { display:inline-flex; align-items:center; gap:6px; cursor:pointer; color:var(--vscode-descriptionForeground); font-size:11px; }
.check input { width:auto; margin:0; accent-color:var(--vscode-focusBorder); }
.send { margin-top:15px; padding:15px; }
.send-head { display:flex; gap:12px; align-items:center; justify-content:space-between; margin-bottom:10px; }
.send-options { display:flex; align-items:center; gap:10px; }
.send-options label { display:flex; align-items:center; gap:6px; font-size:11px; }
.send-options select { width:82px; margin:0; padding:4px 7px; font-size:11px; }
.send-bottom { display:flex; gap:12px; align-items:center; justify-content:space-between; margin-top:10px; }
.send-bottom .hint { margin:0; }
kbd { font:10px var(--vscode-font-family,system-ui); border:1px solid var(--vscode-widget-border,var(--vscode-panel-border)); border-radius:3px; padding:1px 4px; }
.footnote { margin:13px 0 0; font-size:10px; color:var(--vscode-descriptionForeground); }
.channel-bar { display:flex; align-items:end; gap:8px; padding:13px 15px; margin-bottom:16px; background:var(--vscode-editorWidget-background); }
.channel-bar label { flex:1; min-width:140px; }
.channel-count { white-space:nowrap; font-size:11px; color:var(--vscode-descriptionForeground); padding-bottom:8px; }
.mode-row { display:flex; align-items:center; justify-content:flex-start; flex-wrap:wrap; gap:12px; margin-bottom:14px; }
.mode-row label { display:flex; align-items:center; gap:10px; }
.mode-row select { margin:0; width:150px; }
.mode-row button { margin-left:auto; }
#probeRemote label { margin-top:12px; }
.probe-note { margin:12px 0 0; color:var(--vscode-textLink-foreground); font-size:12px; }
.top-actions { display:flex; align-items:center; justify-content:flex-end; gap:8px; flex-wrap:wrap; }
.send-target { margin:2px 0 0; color:var(--vscode-descriptionForeground); font-size:12px; overflow-wrap:anywhere; }
.monitor-bar { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:10px; }
.monitor-bar label { display:flex; gap:8px; align-items:center; }
.monitor-bar select { width:auto; margin:0; }
.monitor-scroll { overflow-x:auto; padding:2px; margin:-2px; }
.monitor-grid { display:grid; height:clamp(19rem,60vh,57rem); }
.monitor-grid[data-layout="columns"],.monitor-grid[data-layout="grid"] { min-width:37rem; }
.monitor-grid[data-layout="rows"],.monitor-grid[data-layout="grid"] { height:clamp(32rem,69vh,64rem); }
.monitor-pane { display:flex; flex-direction:column; min-width:0; min-height:0; }
.pane-header { flex:0 0 auto; display:grid; gap:7px; padding:8px; border-bottom:1px solid var(--vscode-panel-border); background:var(--vscode-editorWidget-background); }
.pane-tools,.pane-details { display:flex; align-items:center; gap:7px; min-width:0; }
.pane-tools input[type="search"],.pane-tools select { flex:1; width:0; padding:4px 7px; }
.pane-tools button { min-height:27px; padding:3px 7px; font-size:11px; }
.pane-details { flex-wrap:wrap; color:var(--vscode-descriptionForeground); font:11px var(--vscode-editor-font-family,monospace); }
.pane-details .badge { padding:2px 6px; font:inherit; }
.pane-body { flex:1; position:relative; min-height:0; }
.pane-body pre { height:100%; min-height:0; padding:8px 10px; overflow-anchor:none; }
.pane-body .empty { justify-content:center; margin:0; padding:8px; }
.monitor-divider { position:relative; display:grid; place-items:center; min-width:0; min-height:0; z-index:1; touch-action:none; }
.monitor-divider::before { content:""; border-radius:4px; background:var(--vscode-panel-border); }
.monitor-divider:hover::before,.monitor-divider:focus-visible::before { background:var(--vscode-focusBorder); }
.monitor-divider[aria-orientation="vertical"] { cursor:col-resize; }
.monitor-divider[aria-orientation="vertical"]::before { width:2px; height:100%; }
.monitor-divider[aria-orientation="horizontal"] { cursor:row-resize; }
.monitor-divider[aria-orientation="horizontal"]::before { height:2px; width:100%; }
@media(max-width:560px) { .channel-bar { flex-wrap:wrap; } .channel-bar label { flex-basis:100%; } .channel-count { margin-right:auto; } .mode-row { align-items:start; } }
[hidden] { display:none!important; }
@media(max-width:700px) { body { padding:17px; } .card { padding:14px; } .route { gap:5px; grid-template-columns:minmax(0,1fr) 22px minmax(0,1fr); } .pair { grid-template-columns:1fr; gap:10px; } .kicker { display:none; } }
@media(max-width:560px) { body { padding:14px; } .top { align-items:flex-start; margin-bottom:16px; } h1 { font-size:18px; } .sub { font-size:11px; } .brand-icon { display:none; } .badge { font-size:11px; padding:4px 8px; } .route { grid-template-columns:1fr; gap:10px; } .route-arrow { display:none; } .pair { grid-template-columns:1fr 1fr; } .advanced-grid { grid-template-columns:1fr 1fr; } .connect-row { flex-wrap:wrap; } .connect-row .actions { width:100%; } .connect-row button { flex:1; } .send-head { align-items:flex-start; flex-wrap:wrap; } .send-options { margin-left:auto; } .send-bottom .hint { font-size:10px; } .log-footer .actions { flex-wrap:wrap; } .raw { grid-template-columns:70px minmax(0,1fr); } pre { min-height:200px; } }
</style>
</head>
<body data-embedded="${embedded}">
<main>
  <header class="top">
    <div class="brand">${embedded ? '' : '<div class="brand-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 3v5m8-5v5M6 8h12v3a6 6 0 0 1-12 0V8Zm6 9v4"/><path d="m9 11 2 2 4-3"/></svg></div>'}<div><h1>设备通道</h1>${embedded ? '' : '<p class="sub">本机直连 · SSH 映射</p>'}</div></div>
    <div class="top-actions"><button type="button" id="toggleMonitor" aria-expanded="false" aria-controls="monitor">多通道监视器</button><div class="badge" id="badge" data-phase="idle"${embedded ? ' hidden' : ''}><span class="dot" aria-hidden="true"></span><span id="phase">未连接</span></div></div>
  </header>

  <nav class="panel channel-bar" aria-label="映射通道管理"><label><span id="mappingLabel">当前通道</span><select id="mapping" aria-label="选择映射通道"><option value="">正在读取通道…</option></select></label><span class="channel-count" id="activeCount">0 个通道运行中</span>${embedded ? '<button type="button" id="refreshAll">扫描设备</button>' : ''}<button type="button" id="add">新增通道</button><button type="button" id="remove" disabled>删除</button></nav>

  <form id="configuration">
    <fieldset id="configFields">
      <div class="mode-row"><label>通道类型<select id="kind"><option value="serial">串口</option><option value="probe">CMSIS-DAP 探针</option><option value="jlink">J-Link 探针</option><option value="flash">本机通用 Cortex-M</option><option value="tcp">局域网 TCP</option></select></label><label id="targetRow">连接方式<select id="target"><option value="local">本机直连</option><option value="ssh" selected>SSH 映射</option></select></label>${embedded ? '' : '<button type="button" id="refreshAll">刷新设备</button>'}</div>
      <div class="route">
        <section class="panel card" aria-labelledby="localTitle">
          <div class="card-head"><svg aria-hidden="true" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8m-4-4v4"/></svg><h2 id="localTitle">本机串口</h2><span class="kicker" id="localKicker">LOCAL</span></div>
          <fieldset id="serialLocal"><div class="device-line"><label>USB 串口设备<select id="device" required aria-label="本机 USB 串口设备"><option value="">正在查找设备…</option></select></label>${embedded ? '' : '<button type="button" id="refresh" class="icon-button" title="刷新串口设备" aria-label="刷新串口设备"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 7a7 7 0 0 1 11.6-1L20 9M4 15l2.3 3A7 7 0 0 0 17.9 17"/></svg></button>'}</div>
          <div class="pair"><label>默认波特率<input id="baud" type="number" min="50" max="4000000" step="1" value="115200" list="baudRates" required inputmode="numeric"></label><label>当前参数<input id="serialSummary" value="8N1 · 无流控" readonly tabindex="-1" aria-label="当前串口参数摘要"></label></div>
          <div class="pair"><label>当前波特率<input id="currentBaud" value="未连接" readonly tabindex="-1" aria-label="当前已确认的波特率"></label><label class="check" id="allowRemoteBaudRow"><input id="allowRemoteBaud" type="checkbox">允许远端临时切换</label></div><p id="baudControlNote" class="hint">默认速率在重新连接时恢复；远端临时切速仅支持无流控。</p>
          <datalist id="baudRates"><option value="9600"><option value="19200"><option value="38400"><option value="57600"><option value="115200"><option value="230400"><option value="460800"><option value="921600"></datalist>
          <p class="hint">每个串口设备分别绑定；DAPLink 的 CDC 接口仅用于串口。</p></fieldset>
          <fieldset id="probeLocal" hidden disabled><label id="flashDriverRow" hidden>烧录与调试探针类型<select id="flashDriver"><option value="cmsisdap">CMSIS-DAP</option><option value="jlink">J-Link</option></select></label><label><span id="probeLabel">CMSIS-DAP 探针</span><select id="probeUID" required aria-label="探针唯一标识"><option value="">正在查找探针…</option></select></label><p id="probeModeNote" class="probe-note">仅建立远程探针通道，烧录/调试由远端工具操作</p><p id="jlinkProtocol" class="hint" hidden>pyOCD 探针通道，远端使用 pyOCD 客户端对接。</p><p id="probeBoundaryNote" class="hint">此处不连接目标 MCU，不执行复位、暂停或烧录。</p></fieldset>
          <fieldset id="tcpLocal" hidden disabled><label>目标地址<input id="targetHost" type="text" required maxlength="253" placeholder="192.168.1.20 或设备主机名" spellcheck="false" autocomplete="off"></label><label>目标 TCP 端口<input id="targetPort" type="number" min="1" max="65535" step="1" value="80" required inputmode="numeric"></label><p class="hint">使用这台 Mac 能访问的局域网地址；支持 DNS、IPv4 和 IPv6。不会自动探测或发送应用数据。</p></fieldset>
        </section>
        <div class="route-arrow" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 8h17m-4-4 4 4-4 4M21 16H4m4-4-4 4 4 4"/></svg></div>
        <section class="panel card" aria-labelledby="remoteTitle">
          <div class="card-head"><svg aria-hidden="true" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.01M7 17.5h.01M12 6.5h5m-5 11h5"/></svg><h2 id="remoteTitle">远端虚拟串口</h2><span class="kicker" id="routeKicker">SSH</span></div>
          <label id="hostRow">SSH 主机<select id="host" required><option value="">选择 SSH 主机</option></select></label>
          <fieldset id="serialRemote"><label><span id="portNameLabel">虚拟端口名称</span><input id="name" value="ttyBoard" required pattern="[A-Za-z][A-Za-z0-9_\-]{0,39}" maxlength="40" spellcheck="false" title="以字母开头，使用字母、数字、下划线或短横线，最多 40 个字符"></label></fieldset>
          <fieldset id="probeRemote" hidden disabled><label><span id="remotePortLabel">远端回环端口</span><input id="probePort" type="number" min="1024" max="65535" step="1" value="5555" required inputmode="numeric"></label><p class="hint">SSH 反向通道 · 仅监听远端 127.0.0.1</p></fieldset>
          <label id="directEndpointRow" hidden><span id="directEndpointLabel">本机端点</span><input id="directEndpoint" value="启动后显示" readonly tabindex="-1"></label>
          <p class="hint" id="routeNote">连接后，远端程序可通过虚拟端口双向收发。</p>
        </section>
      </div>
      <details class="panel advanced"><summary id="advancedSummary">高级串口参数与路径详情</summary>
        <fieldset id="serialAdvanced"><div class="advanced-grid">
          <label>数据位<select id="dataBits"><option value="8">8</option><option value="7">7</option><option value="6">6</option><option value="5">5</option></select></label>
          <label>停止位<select id="stopBits"><option value="1">1</option><option value="2">2</option></select></label>
          <label>校验位<select id="parity"><option value="none">无校验</option><option value="even">偶校验</option><option value="odd">奇校验</option></select></label>
          <label>流控制<select id="flowControl"><option value="none">无流控</option><option value="hardware">硬件流控</option><option value="software">软件流控</option></select></label>
        </div></fieldset>
        <dl class="raw"><dt id="localPathLabel">本机路径</dt><dd id="localPath">尚未选择设备</dd><dt id="endpointLabel">远端端点</dt><dd id="remotePort">连接后生成</dd><dt id="logPathLabel">NAS 日志</dt><dd id="remoteLog">连接后生成</dd><dt>状态文件</dt><dd id="remoteStatus">连接后生成</dd></dl>
      </details>
    </fieldset>
    <div class="connect-row"><p class="message" id="message" role="status" aria-live="polite">选择本机设备，启动到 NAS 的串口映射。</p><div class="actions"><button type="button" id="stop" disabled>停止映射</button><button type="submit" class="primary" id="start" disabled>绑定并启动</button></div></div>
  </form>

  <section class="panel" id="mappingLog" aria-labelledby="logTitle">
    <div class="log-header"><div class="log-heading"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m5 7 5 5-5 5m8 0h6"/></svg><h2 class="section-title" id="logTitle">实时收发日志</h2></div><div class="counters" id="counters"><div><span>RX ↓</span><strong id="rx">0 B</strong></div><div><span>TX ↑</span><strong id="tx">0 B</strong></div></div></div>
    <div class="log-body"><pre id="log" tabindex="0" aria-label="当前通道日志"></pre><div class="empty" id="empty"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M2 12h4l3-7 5 14 3-7h5"/></svg><strong id="emptyTitle">等待串口数据</strong><small id="emptyHint">启动映射后，接收数据与发送记录会显示在这里</small></div></div>
    <div class="log-footer"><label class="check"><input type="checkbox" id="autoScroll" checked>自动滚动</label><div class="actions"><button type="button" id="clear">清空显示</button><button type="button" id="copyPort" disabled>复制远端端口</button><button type="button" id="openLog" disabled>打开 NAS 日志</button></div></div>
  </section>

  <section id="monitor" aria-labelledby="monitorTitle" hidden>
    <div class="monitor-bar"><h2 class="section-title" id="monitorTitle">多通道监视器</h2><label>布局<select id="monitorLayout"><option value="single">单窗</option><option value="columns">左右双窗</option><option value="rows">上下双窗</option><option value="grid">四宫格</option></select></label></div>
    <div class="monitor-scroll"><div class="monitor-grid" id="monitorGrid" data-layout="columns">
      ${[0, 1, 2, 3].map(monitorPane).join('\n')}
      <div class="monitor-divider" id="splitX" role="separator" tabindex="0" aria-label="左右窗格比例" title="拖动或用方向键调整宽度" aria-orientation="vertical" aria-valuemin="25" aria-valuemax="75" aria-valuenow="50" hidden></div>
      <div class="monitor-divider" id="splitY" role="separator" tabindex="0" aria-label="上下窗格比例" title="拖动或用方向键调整高度" aria-orientation="horizontal" aria-valuemin="25" aria-valuemax="75" aria-valuenow="50" hidden></div>
    </div></div>
  </section>

  <section class="panel send" id="sender" aria-labelledby="sendTitle">
    <div class="send-head"><div><h2 class="section-title" id="sendTitle">发送到设备</h2><p class="send-target" id="sendTarget">尚未选择发送通道</p></div><div class="send-options"><label>格式<select id="sendMode"><option value="text">文本</option><option value="hex">HEX</option></select></label><label>换行<select id="newline"><option value="none">不追加</option><option value="lf">LF</option><option value="cr">CR</option><option value="crlf">CRLF</option></select></label></div></div>
    <textarea id="sendText" aria-label="发送内容" placeholder="输入要发送的内容…" spellcheck="false"></textarea>
    <div class="send-bottom"><p class="hint" id="sendHint">UTF-8 文本 · <kbd>⌘ / Ctrl</kbd> + <kbd>Enter</kbd> 发送</p><button type="button" class="primary" id="send" disabled>发送数据</button></div>
  </section>
  <p class="footnote">各通道独立运行，需要手动启动；停止后不会自动重连。RX 为设备返回，TX 为写入设备。</p>
</main>
<script nonce="${nonce}">
${createLogBuffer.toString()}
(() => {
  'use strict';
  const vscode = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  const defaults = {kind:'serial',target:'ssh',device:'',host:'',name:'ttyBoard',baud:115200,allowRemoteBaud:false,dataBits:8,stopBits:1,parity:'none',flowControl:'none',probeUID:'',remotePort:5555,probeDriver:'cmsisdap',targetHost:'',targetPort:80};
  const keys = Object.keys(defaults);
  const elementID = key => key === 'remotePort' ? 'probePort' : key === 'probeDriver' ? 'flashDriver' : key;
  const saved = vscode.getState() || {};
  const channels = new Map();
  let mappings = [], devices = [], hosts = [], probes = [], jlinks = [];
  const isProbe = kind => ['probe','jlink','flash'].includes(kind);
  const isUart = kind => !kind || kind === 'serial';
  const tcpAddress = (host,port) => (String(host).includes(':') && !String(host).startsWith('[') ? '[' + host + ']' : host) + ':' + port;
  const validTcpForm = form => typeof form.targetHost === 'string' && /^[A-Za-z0-9_.:\[\]%-]{1,253}$/.test(form.targetHost) && Number.isInteger(form.targetPort) && form.targetPort >= 1 && form.targetPort <= 65535 && Number.isInteger(form.remotePort) && form.remotePort >= 1024 && form.remotePort <= 65535;
  const probeName = kind => kind === 'flash' ? '本机通用 Cortex-M' : kind === 'jlink' ? 'J-Link' : 'CMSIS-DAP';
  const physicalName = c => c.kind === 'jlink' || (c.kind === 'flash' && c.probeDriver === 'jlink') ? 'J-Link' : 'CMSIS-DAP';
  const probeDevices = (kind,driver) => kind === 'jlink' || (kind === 'flash' && driver === 'jlink') ? jlinks : probes;
  const defaultProbePort = kind => kind === 'flash' ? 5566 : kind === 'jlink' ? 19020 : 5555;
  let selectedId = null;
  let hasSnapshot = false;
  let logPaintPending = false;
  let mappingPaint = {};
  const logNode = document.createTextNode('');
  $('log').appendChild(logNode);
  const phases = {idle:'未连接',starting:'正在连接',connected:'已连接',stopping:'正在停止',error:'连接异常'};
  const clockFormat = new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const layouts = {single:1,columns:2,rows:2,grid:4};
  const paneIds = [0,1,2,3];
  const monitorState = saved.monitor || ${preferences};
  let monitorOpen = monitorState.open === true;
  let layout = Object.hasOwn(layouts,monitorState.layout) ? monitorState.layout : 'columns';
  const paneOrder = Array.isArray(monitorState.order) && monitorState.order.length === paneIds.length && paneIds.every(id => monitorState.order.includes(id)) ? [...monitorState.order] : [...paneIds];
  const ratios = Object.fromEntries(['columns','rows','grid'].map(name => [name,{
    x:clampRatio(monitorState.ratios?.[name]?.x),
    y:clampRatio(monitorState.ratios?.[name]?.y),
  }]));
  let maximized = null;
  const panes = paneIds.map(index => {
    const id = 'pane' + index;
    const state = monitorState.panes?.[index] || {};
    const node = document.createTextNode('');
    $(id + 'Log').appendChild(node);
    return {id,index,node,binding:typeof state.binding === 'string' ? state.binding : undefined,
      follow:state.follow !== false,search:typeof state.search === 'string' ? state.search.slice(0,200) : '',
      after:0,scroll:0,paint:{}};
  });
  let preferenceSignature = JSON.stringify(monitorPreferences());

  function active(item) { return item && (item.cleanupPending || ['starting','connected','stopping'].includes(item.phase)); }
  function current() { return selectedId ? channels.get(selectedId) : null; }
  function decoders() { return {rx:new TextDecoder('utf-8'),tx:new TextDecoder('utf-8')}; }
  function createChannel(item) {
    const previous = saved.channels && saved.channels[item.id];
    return { id:item.id, form:Object.assign({},defaults,item.config || {},previous && previous.form || {}), edited:Boolean(previous && previous.edited), send:Object.assign({text:'',hex:false,newline:'none'},previous && previous.send || {}), autoScroll:!previous || previous.autoScroll !== false, log:createLogBuffer(), clearAfter:0, scroll:0, decoder:decoders(), pending:false, stopRequested:false, snapshot:item };
  }
  function post(command, extra) {
    const outgoing = Object.assign({command:command,mappingId:selectedId},extra || {});
    const target = channels.get(outgoing.mappingId);
    outgoing.session = target && target.snapshot.session;
    vscode.postMessage(outgoing);
  }
  function captureSender() {
    const c = current();
    if (!c) return;
    c.send = {text:$('sendText').value,hex:$('sendMode').value === 'hex',newline:$('newline').value};
    if (!monitorOpen) {
      c.autoScroll = $('autoScroll').checked;
      c.scroll = $('log').scrollTop;
    }
  }
  function monitorPreferences() {
    return {open:monitorOpen,layout,order:paneOrder,ratios,panes:panes.map(({binding}) => ({binding}))};
  }
  function save(persistMonitor = false) {
    const stored = Object.create(null);
    channels.forEach((c,id) => { stored[id] = {form:c.form,edited:c.edited,send:c.send,autoScroll:c.autoScroll}; });
    const preferences = monitorPreferences();
    vscode.setState({selectedId:selectedId,channels:stored,monitor:{...preferences,
      panes:panes.map(({binding,follow,search}) => ({binding,follow,search}))}});
    if (!persistMonitor) return;
    const signature = JSON.stringify(preferences);
    if (signature === preferenceSignature) return;
    preferenceSignature = signature;
    vscode.postMessage({command:'saveMonitor',preferences});
  }
  function addOption(select,value,label) {
    const option = document.createElement('option'); option.value = value; option.textContent = label; select.appendChild(option);
  }
  function options(id,values,value,empty,missing) {
    const select = $(id); select.replaceChildren();
    addOption(select,'',empty);
    values.forEach(item => addOption(select,item.value,item.label));
    if (value && !values.some(item => item.value === value)) addOption(select,value,missing);
    select.value = value || '';
  }
  function mappingOptions() {
    $('mapping').replaceChildren();
    if (!selectedId) addOption($('mapping'),'','选择通道');
    mappings.forEach((item,index) => {
      const c = item.config || {};
      const direct = c.target === 'local';
      const label = c.kind === 'tcp' ? 'TCP · ' + tcpAddress(c.targetHost || '未设置目标',c.targetPort || 80) + ' → ' + (c.remotePort || 19080) : isProbe(c.kind) ? probeName(c.kind) + (direct ? '' : ' · ' + (c.remotePort || defaultProbePort(c.kind))) : (c.name || '通道 ' + (index + 1));
      addOption($('mapping'),item.id,label + ' · ' + (direct ? '本机' : c.host || '未选择 SSH 主机') + ' · ' + (phases[item.phase] || '未连接'));
    });
    $('mapping').value = selectedId || '';
    $('activeCount').textContent = mappings.filter(active).length + ' / ' + mappings.length + ' 个通道运行中';
    $('add').disabled = mappings.length >= 8;
  }
  function serialLabel(item,index) {
    const c = item.config || {};
    return (c.name || '通道 ' + (index + 1)) + (c.target === 'local' ? ' · 本机' : c.host ? ' · ' + c.host : '');
  }
  function updateSummary(c) {
    const f = c.form;
    const parity = {none:'N',even:'E',odd:'O'}[f.parity] || 'N';
    const flow = {none:'无流控',hardware:'硬件流控',software:'软件流控'}[f.flowControl] || '无流控';
    $('serialSummary').value = String(f.dataBits) + parity + f.stopBits + ' · ' + flow;
    $('localPathLabel').textContent = f.kind === 'tcp' ? '局域网目标' : isProbe(f.kind) ? (physicalName(f) === 'J-Link' ? '序列号' : '探针 UID') : '本机路径';
    $('localPath').textContent = f.kind === 'tcp' ? tcpAddress(f.targetHost || '未设置目标',f.targetPort) : (isProbe(f.kind) ? f.probeUID : f.device) || '尚未选择设备';
  }
  function paintForm(c,force) {
    keys.filter(key => !['device','host','probeUID'].includes(key)).forEach(key => {
      const field = $(elementID(key));
      if (force || !document.activeElement || document.activeElement.id !== field.id) { if(key === 'allowRemoteBaud') field.checked = c.form[key] === true; else field.value = String(c.form[key]); }
    });
    options('device',devices.map((item,index) => ({value:item.device,label:item.label || ('USB 串口 ' + (index + 1))})),c.form.device,devices.length ? '选择 USB 串口设备' : '未发现 USB 串口设备','原设备未连接，请重新选择');
    const list = probeDevices(c.form.kind,c.form.probeDriver), name = physicalName(c.form);
    options('probeUID',list.map(item => ({value:item.uid,label:(item.label || name) + ' · ' + item.uid})),c.form.probeUID,list.length ? '选择 ' + name + ' 探针' : '未发现 ' + name + ' 探针','原探针未连接，请重新选择');
    $('host').replaceChildren();
    addOption($('host'),'','选择 SSH 主机');
    Array.from(new Set([c.form.host].concat(hosts))).filter(Boolean).forEach(host => addOption($('host'),host,host));
    $('host').value = c.form.host;
    updateSummary(c);
  }
  function payload() {
    return $('sendMode').value === 'hex' ? Boolean($('sendText').value.trim()) : Boolean($('sendText').value.length || $('newline').value !== 'none');
  }
  function controls() {
    const c = current();
    const tcp = c?.form.kind === 'tcp';
    if (tcp) c.form.target = 'ssh';
    if (tcp && monitorOpen) { monitorOpen = false; showMonitor(); }
    const probe = Boolean(c && isProbe(c.form.kind));
    const flash = Boolean(c && c.form.kind === 'flash');
    const direct = c?.form.target === 'local';
    const locked = !c || active(c.snapshot) || c.pending;
    $('configFields').disabled = locked;
    ['serialLocal','serialAdvanced'].forEach(id => { $(id).hidden = probe || tcp; $(id).disabled = locked || probe || tcp; });
    $('serialRemote').hidden = probe;
    $('serialRemote').disabled = locked || probe;
    $('name').required = !tcp;
    $('tcpLocal').hidden = !tcp;
    $('tcpLocal').disabled = locked || !tcp;
    $('targetRow').hidden = tcp;
    $('target').disabled = locked || tcp;
    if (tcp) $('target').value = 'ssh';
    $('probeLocal').hidden = !probe;
    $('probeLocal').disabled = locked || !probe;
    $('probeRemote').hidden = (!probe && !tcp) || direct;
    $('probeRemote').disabled = locked || (!probe && !tcp) || direct;
    $('hostRow').hidden = direct;
    $('host').disabled = locked || direct;
    $('directEndpointRow').hidden = !direct && !tcp;
    $('directEndpointLabel').textContent = tcp ? '远端回环地址' : '本机端点';
    $('remotePortLabel').textContent = tcp ? '远端访问端口' : '远端回环端口';
    $('sender').hidden = probe || tcp;
    $('toggleMonitor').hidden = tcp;
    $('refreshAll').hidden = tcp;
    $('allowRemoteBaudRow').hidden = direct;
    $('allowRemoteBaud').disabled = locked || probe || direct || c.form.flowControl !== 'none';
    $('baudControlNote').textContent = direct ? '本机直连使用默认波特率。停止后可修改速率。' : c && c.form.flowControl !== 'none' ? '远端临时切速仅支持无流控；普通流控映射仍可使用。' : '远端切速需要显式授权；重新连接使用默认速率。';
    const rate = c && c.snapshot.currentBaud;
    $('currentBaud').value = c && c.snapshot.phase === 'connected' && Number.isInteger(rate) ? String(rate) + (c.snapshot.baudChanging ? '（切换中）' : '') : '未连接';
    $('counters').hidden = probe || tcp;
    $('localTitle').textContent = tcp ? '局域网服务' : flash ? '本机通用 Cortex-M' : probe ? '本机 ' + probeName(c.form.kind) : '本机串口';
    $('localKicker').textContent = tcp ? 'LAN' : 'LOCAL';
    $('advancedSummary').textContent = tcp ? 'TCP 隧道详情' : '高级串口参数与路径详情';
    $('probeLabel').textContent = c ? physicalName(c.form) + ' 探针' : '探针';
    $('flashDriverRow').hidden = !flash;
    $('flashDriver').disabled = locked || !flash;
    $('probeModeNote').textContent = flash ? (direct ? '从本机终端提交固件/ELF 和批量调试命令，使用 --chip-config 选择芯片及设备包。' : 'NAS 项目用 --chip-config 选择芯片型号与设备包；上传固件/ELF 与批量调试命令，在 Mac 烧录与调试') : direct ? '本机 pyOCD 可通过回环端点访问探针。' : '仅建立远程探针通道，烧录/调试由远端工具操作';
    $('probeBoundaryNote').textContent = flash ? '备份全部配置 Flash，保留完整回读和受保护区域校验。HC32F002 预设继续可用。启动服务不会自动烧录或调试。' : '此处不连接目标 MCU，不执行复位、暂停或烧录。';
    $('jlinkProtocol').hidden = !c || c.form.kind !== 'jlink' || direct;
    $('remoteTitle').textContent = tcp ? '远端访问入口' : direct ? (flash ? '本机烧录与调试调用入口' : probe ? '本机探针回环端点' : '本机直连') : flash ? 'NAS 烧录与调试调用入口' : probe ? '远端探针通道' : '远端虚拟串口';
    $('routeKicker').textContent = direct ? 'LOCAL' : 'SSH';
    $('portNameLabel').textContent = direct || tcp ? '通道名称' : '虚拟端口名称';
    $('routeNote').textContent = tcp ? '远端通过 127.0.0.1 访问，再由 Mac 连接局域网目标；隧道建立不代表目标服务已验证。' : direct ? (flash ? '启动后复制调用命令，在这台 Mac 的终端运行。' : probe ? '回环端点只在这台 Mac 上可用。' : '在当前面板收发 UART，接收日志保存在 Mac。') : probe ? '' : '连接后，远端程序可通过虚拟端口双向收发。';
    $('routeNote').hidden = !direct && probe;
    $('logTitle').textContent = tcp ? 'TCP 隧道状态' : flash ? '本机通用 Cortex-M服务状态' : probe ? '探针通道状态' : '实时收发日志';
    $('emptyTitle').textContent = tcp ? '等待建立 TCP 隧道' : flash ? (direct ? '等待本机提交烧录或调试任务' : '等待 NAS 提交烧录或调试任务') : probe ? '等待建立探针通道' : '等待串口数据';
    $('emptyHint').textContent = tcp ? '数据由 SSH 原生转发；这里只显示连接状态，不记录 TCP 载荷。' : flash ? '复制调用命令后追加 --chip-config <路径>；GDB 与 GDB Server 在 Mac 本机运行' : probe ? (direct ? '启动后用本机 pyOCD 客户端连接端点' : '这里只建立传输通道；芯片烧录和调试由远端工具操作') : '启动通道后，接收数据与发送记录会显示在这里';
    const available = c && (tcp ? validTcpForm(c.form) : probe ? probeDevices(c.form.kind,c.form.probeDriver).some(p => p.uid === c.form.probeUID) : devices.some(d => d.device === c.form.device));
    $('start').disabled = locked || !available || (!direct && !c.form.host);
    $('start').hidden = ${embedded} && Boolean(c && locked);
    $('start').textContent = c && (c.snapshot.phase === 'starting' || c.pending) ? '正在连接…' : (tcp ? '建立 TCP 映射' : flash ? '启动本机通用 Cortex-M服务' : probe ? '建立探针通道' : direct ? '打开本机串口' : '绑定并启动');
    $('stop').disabled = !c || !locked || c.stopRequested;
    $('stop').hidden = ${embedded} && (!c || !locked);
    $('stop').textContent = c && (c.stopRequested || c.snapshot.phase === 'stopping') ? '正在停止…' : tcp ? '停止 TCP 映射' : direct ? '停止通道' : '停止映射';
    $('remove').disabled = !c || locked || mappings.length <= 1;
    $('sendTarget').textContent = c ? serialLabel({config:c.form},mappings.findIndex(item => item.id === c.id)) + (c.form.device ? ' · ' + c.form.device : '') : '尚未选择发送通道';
    $('send').disabled = !c || probe || tcp || c.stopRequested || c.snapshot.phase !== 'connected' || c.snapshot.baudChanging || !payload();
    $('sendText').disabled = !c || probe || tcp;
    $('sendMode').disabled = !c || probe || tcp;
    $('newline').disabled = !c || probe || tcp || $('sendMode').value === 'hex';
    const endpoint = direct ? c?.snapshot.local : c?.snapshot.remote;
    const address = endpoint?.endpoint || endpoint?.port;
    const live = c?.snapshot.phase === 'connected' && !c.stopRequested && Boolean(c.snapshot.session);
    const displayAddress = address && (live ? address : '已失效');
    $('directEndpoint').value = displayAddress || (tcp ? '127.0.0.1:' + c.form.remotePort : direct && !probe ? c.form.device : '') || '启动后显示';
    $('endpointLabel').textContent = direct ? '本机端点' : '远端端点';
    $('remotePort').textContent = displayAddress || '连接后生成';
    $('logPathLabel').textContent = tcp ? '数据日志' : direct ? '本机日志' : 'NAS 日志';
    $('remoteLog').textContent = tcp ? '不记录 TCP 载荷' : endpoint?.log || (probe ? (flash ? '按任务保留' : '探针通道无 UART 日志') : '连接后生成');
    $('remoteStatus').textContent = endpoint?.status ? (live ? endpoint.status : '已失效') : '未提供';
    $('openLog').hidden = tcp;
    $('openLog').disabled = tcp || !endpoint?.log;
    $('openLog').textContent = direct ? '打开本机日志' : '打开 NAS 日志';
    $('copyPort').disabled = !live || !address;
    $('copyPort').textContent = tcp ? '复制远端地址' : flash ? '复制调用命令' : probe ? '复制探针端点' : direct ? '复制本机串口路径' : '复制远端端口';
    $('copyPort').title = flash ? '追加 --chip-config <路径> 选择芯片；F002 预设也可继续使用原有参数' : '';
  }
  function message(text,error) {
    $('message').textContent = text || '';
    $('message').classList.toggle('error',Boolean(error));
  }
  function paintLog(c,force = false) {
    const log = c?.log, position = log?.position(), after = c?.clearAfter;
    if (!force && mappingPaint.log === log && mappingPaint.position === position && mappingPaint.after === after) return;
    mappingPaint = {log,position,after};
    logNode.data = log?.read(after) || '';
    $('empty').hidden = logNode.length !== 0;
    $('log').scrollTop = c?.autoScroll ? $('log').scrollHeight : c?.scroll || 0;
  }
  function queueLogPaint() {
    if (logPaintPending) return;
    logPaintPending = true;
    requestAnimationFrame(() => {
      logPaintPending = false;
      if (monitorOpen) visiblePanes().forEach(paintPane);
      else paintLog(current());
    });
  }
  function appendLog(c,type,text,time) {
    if (!text) return;
    c.log.append(type,text,time);
    const visible = monitorOpen ? visiblePanes().some(pane => pane.binding === c.id) : selectedId === c.id;
    if (visible) queueLogPaint();
  }
  function frameChannel(incoming) {
    const c = channels.get(incoming?.id);
    if (!c || !isUart(c.form.kind) || c.stopRequested || c.snapshot.phase !== 'connected' || typeof incoming.session !== 'string' || incoming.session !== c.snapshot.session) return null;
    return c;
  }
  function appendFrame(incoming,time) {
    const c = frameChannel(incoming);
    if (!c || !['rx','tx'].includes(incoming.type) || typeof incoming.data !== 'string') return;
    try {
      const bytes = Uint8Array.from(atob(incoming.data),char => char.charCodeAt(0));
      const text = c.decoder[incoming.type].decode(bytes,{stream:true}).replace(/\u0000/g,'␀');
      appendLog(c,incoming.type,text,time);
    } catch(_) {
      c.decoder[incoming.type] = new TextDecoder('utf-8');
      appendLog(c,'notice','收到无法解码的数据帧');
    }
  }
  function visiblePanes() {
    const shown = maximized === null ? paneOrder.slice(0,layouts[layout]) : [maximized];
    return shown.map(index => panes[index]);
  }
  function paintPane(pane) {
    const c = paneChannel(pane);
    const log = c?.log, position = log?.position();
    const {after,search} = pane;
    if (pane.paint.log === log && pane.paint.position === position && pane.paint.after === after && pane.paint.search === search && pane.paint.binding === pane.binding) return;
    pane.paint = {log,position,after,search,binding:pane.binding};
    pane.node.data = log?.read(after,search) || '';
    const empty = $(pane.id + 'Empty');
    empty.hidden = pane.node.length !== 0;
    empty.textContent = !c ? (pane.binding ? '原通道不可用，请重新选择' : '选择串口通道') : search ? '没有匹配的日志' : '等待串口数据';
    const area = $(pane.id + 'Log');
    area.scrollTop = pane.follow ? area.scrollHeight : pane.scroll;
  }
  function paneChannel(pane) {
    const c = channels.get(pane.binding);
    return c && isUart(c.snapshot.config?.kind) ? c : null;
  }
  function updateMonitor() {
    if (!monitorOpen) return;
    const available = mappings.flatMap((item,index) => isUart(item.config?.kind) ? [{value:item.id,label:serialLabel(item,index)}] : []);
    const preferred = [selectedId,...available.map(item => item.value)];
    const occupied = new Set(panes.map(pane => pane.binding));
    const signature = JSON.stringify(available);
    visiblePanes().forEach(pane => {
      if (pane.binding === undefined) {
        pane.binding = preferred.find(id => !occupied.has(id) && available.some(item => item.value === id));
        occupied.add(pane.binding);
      }
      const c = paneChannel(pane);
      if (pane.log !== c?.log) {
        pane.log = c?.log;
        pane.after = 0;
        pane.scroll = 0;
      }
      const missing = Boolean(pane.binding && !c);
      const optionKey = signature + (missing ? pane.binding : '');
      const select = $(pane.id + 'Channel');
      if (pane.optionKey !== optionKey) {
        pane.optionKey = optionKey;
        options(pane.id + 'Channel',available,pane.binding,'选择串口通道','原通道不可用');
      }
      if (select.value !== (pane.binding || '')) select.value = pane.binding || '';
      const state = c?.snapshot;
      $(pane.id + 'Phase').textContent = state ? phases[state.phase] || phases.idle : missing ? '不可用' : '未选择';
      $(pane.id + 'Badge').dataset.phase = state?.phase || 'idle';
      $(pane.id + 'Badge').title = state?.message || '';
      const rate = state?.phase === 'connected' && Number.isInteger(state.currentBaud) ? state.currentBaud + ' 波特' + (state.baudChanging ? '（切换中）' : '') : '— 波特';
      $(pane.id + 'Rate').textContent = rate;
      $(pane.id + 'Counts').textContent = 'RX ' + (Number(state?.rxBytes) || 0).toLocaleString() + ' B · TX ' + (Number(state?.txBytes) || 0).toLocaleString() + ' B';
    });
    queueLogPaint();
  }
  const dividerSize = 10;
  function clampRatio(value) {
    return Number.isFinite(value) ? Math.min(75,Math.max(25,Math.round(value))) : 50;
  }
  function setTracks() {
    const grid = $('monitorGrid');
    const track = axis => {
      const divider = $(axis === 'x' ? 'splitX' : 'splitY');
      if (divider.hidden) return 'minmax(0,1fr)';
      const rate = ratios[layout][axis];
      divider.setAttribute('aria-valuenow',String(rate));
      return 'minmax(0,' + rate + 'fr) ' + dividerSize + 'px minmax(0,' + (100 - rate) + 'fr)';
    };
    grid.style.gridTemplateColumns = track('x');
    grid.style.gridTemplateRows = track('y');
  }
  function monitorLayout() {
    const displayed = maximized === null ? layout : 'single';
    const grid = $('monitorGrid');
    grid.dataset.layout = displayed;
    const columns = displayed === 'columns' || displayed === 'grid';
    const rows = displayed === 'rows' || displayed === 'grid';
    const visible = visiblePanes();
    panes.forEach(pane => {
      const position = visible.indexOf(pane);
      const card = $(pane.id);
      card.hidden = position < 0;
      if (card.hidden) return;
      card.style.gridColumn = columns && position % 2 === 1 ? '3' : '1';
      card.style.gridRow = rows && position >= (columns ? 2 : 1) ? '3' : '1';
      $(pane.id + 'Swap').hidden = visible.length === 1;
      const maximize = $(pane.id + 'Max');
      maximize.hidden = layout === 'single';
      maximize.textContent = maximized === null ? '放大' : '还原';
      maximize.setAttribute('aria-pressed',String(maximized === pane.index));
    });
    const x = $('splitX'), y = $('splitY');
    x.hidden = !columns;
    y.hidden = !rows;
    x.style.gridColumn = '2';
    x.style.gridRow = rows ? '1 / -1' : '1';
    y.style.gridColumn = columns ? '1 / -1' : '1';
    y.style.gridRow = '2';
    x.setAttribute('aria-controls',visible.filter((_,index) => index % 2 === 0).map(pane => pane.id).join(' '));
    y.setAttribute('aria-controls',visible.slice(0,columns ? 2 : 1).map(pane => pane.id).join(' '));
    setTracks();
    updateMonitor();
  }
  function movePanes() {
    const grid = $('monitorGrid');
    paneOrder.forEach(index => grid.appendChild($(panes[index].id)));
    grid.appendChild($('splitX'));
    grid.appendChild($('splitY'));
  }
  function showMonitor() {
    $('monitor').hidden = !monitorOpen;
    $('configuration').hidden = monitorOpen;
    $('mappingLog').hidden = monitorOpen;
    $('add').hidden = monitorOpen;
    $('remove').hidden = monitorOpen;
    $('mappingLabel').textContent = monitorOpen ? '发送通道' : '当前通道';
    $('mapping').setAttribute('aria-label',monitorOpen ? '选择发送通道' : '选择映射通道');
    $('toggleMonitor').textContent = monitorOpen ? '返回通道配置' : '多通道监视器';
    $('toggleMonitor').setAttribute('aria-expanded',String(monitorOpen));
    if (monitorOpen) monitorLayout();
    else paintLog(current(),true);
  }
  function scrollToEnd(pane) {
    const area = $(pane.id + 'Log');
    if (pane.follow) area.scrollTop = area.scrollHeight;
  }
  function enableSplitter(id,axis) {
    const element = $(id);
    const horizontal = axis === 'x';
    let drag;
    element.addEventListener('keydown',event => {
      if (element.hidden) return;
      const keys = horizontal ? ['ArrowLeft','ArrowRight'] : ['ArrowUp','ArrowDown'];
      const rate = ratios[layout][axis];
      const step = event.shiftKey ? 10 : 2;
      let next;
      if (event.key === keys[0]) next = rate - step;
      else if (event.key === keys[1]) next = rate + step;
      else if (event.key === 'Home') next = 25;
      else if (event.key === 'End') next = 75;
      else return;
      event.preventDefault();
      ratios[layout][axis] = clampRatio(next);
      setTracks();
      visiblePanes().forEach(scrollToEnd);
      save(true);
    });
    element.addEventListener('pointerdown',event => {
      if (element.hidden || event.button !== 0 || drag) return;
      drag = {id:event.pointerId,layout};
      element.setPointerCapture(event.pointerId);
    });
    element.addEventListener('pointermove',event => {
      if (!drag || event.pointerId !== drag.id || drag.layout !== layout || element.hidden) return;
      const rect = $('monitorGrid').getBoundingClientRect();
      const offset = horizontal ? event.clientX - rect.left : event.clientY - rect.top;
      const length = horizontal ? rect.width : rect.height;
      if (length <= dividerSize) return;
      ratios[layout][axis] = clampRatio((offset - dividerSize / 2) * 100 / (length - dividerSize));
      setTracks();
    });
    const finish = event => {
      if (!drag || event.pointerId !== drag.id) return;
      drag = undefined;
      visiblePanes().forEach(scrollToEnd);
      save(true);
    };
    ['pointerup','pointercancel','lostpointercapture'].forEach(name => element.addEventListener(name,finish));
  }
  function sendOptions() {
    const hex = $('sendMode').value === 'hex';
    $('sendText').placeholder = hex ? '输入十六进制字节，例如：01 03 00 00 00 02' : '输入要发送的内容…';
    $('sendHint').textContent = hex ? 'HEX 原始字节 · 不追加换行符' : 'UTF-8 文本 · ⌘ / Ctrl + Enter 发送';
    controls();
  }
  function render(force) {
    const c = current(); mappingOptions();
    if (!c) {
      $('phase').textContent = '未选择';
      $('badge').dataset.phase = 'idle';
      $('sendText').value = '';
      $('sendMode').value = 'text';
      $('newline').value = 'none';
      if (!monitorOpen) paintLog(null);
      sendOptions();
      message('请选择要操作的通道。',false);
      return;
    }
    paintForm(c,force);
    const state = c.snapshot;
    $('phase').textContent = phases[state.phase] || '未连接';
    $('badge').dataset.phase = state.phase || 'idle';
    $('rx').textContent = (Number(state.rxBytes) || 0).toLocaleString() + ' B';
    $('tx').textContent = (Number(state.txBytes) || 0).toLocaleString() + ' B';
    if (force) {
      $('sendText').value = c.send.text;
      $('sendMode').value = c.send.hex ? 'hex' : 'text';
      $('newline').value = c.send.newline;
      $('autoScroll').checked = c.autoScroll;
      if (!monitorOpen) paintLog(c,true);
    }
    sendOptions();
    message(state.message || '选择设备并手动启动当前通道。',state.phase === 'error');
  }
  function select(id,notify) {
    if (!channels.has(id)) return;
    captureSender();
    selectedId = id;
    const c = current();
    if (active(c.snapshot)) c.form = Object.assign({},defaults,c.snapshot.config || {});
    render(true); save();
    if (notify) post('select');
  }
  function send() {
    const c = current();
    if (!c || !isUart(c.form.kind) || c.stopRequested || c.snapshot.phase !== 'connected' || c.snapshot.baudChanging || !payload()) return;
    const hex = $('sendMode').value === 'hex';
    if (hex) {
      const compact = $('sendText').value.replace(/\s/g,'');
      if (!compact || compact.length % 2 || !/^[0-9a-fA-F]+$/.test(compact)) { message('HEX 需使用完整的十六进制字节，例如 01 03 FF。',true); $('sendText').focus(); return; }
    }
    post('send',{text:$('sendText').value,hex:hex,newline:hex ? 'none' : $('newline').value});
    captureSender(); save();
  }
  keys.forEach(key => $(elementID(key)).addEventListener('input',() => {
    const c = current(); if (!c || active(c.snapshot) || c.pending) return;
    c.edited = true;
    const previousKind = c.form.kind;
    c.form[key] = key === 'allowRemoteBaud' ? $(elementID(key)).checked : ['baud','dataBits','stopBits','remotePort','targetPort'].includes(key) ? Number($(elementID(key)).value) : $(elementID(key)).value;
    if ((key === 'flowControl' && c.form.flowControl !== 'none') || (key === 'target' && c.form.target === 'local')) {
      c.form.allowRemoteBaud = false;
      $('allowRemoteBaud').checked = false;
    }
    if (key === 'kind' && c.form.kind !== previousKind) {
      if (c.form.kind === 'tcp') {
        c.form.target = 'ssh';
        c.form.allowRemoteBaud = false;
        if ([5555,19020,5566].includes(c.form.remotePort)) c.form.remotePort = 19080;
      } else if (isProbe(c.form.kind)) {
        if (c.form.kind === 'flash' && previousKind !== 'flash') c.form.probeDriver = previousKind === 'jlink' ? 'jlink' : 'cmsisdap';
        c.form.probeUID = probeDevices(c.form.kind,c.form.probeDriver)[0]?.uid || '';
        if ([5555,19020,5566,19080].includes(c.form.remotePort)) c.form.remotePort = defaultProbePort(c.form.kind);
      } else c.form.probeUID = '';
      paintForm(c,true);
    }
    if (key === 'probeDriver' && c.form.kind === 'flash') { c.form.probeUID = probeDevices('flash',c.form.probeDriver)[0]?.uid || ''; paintForm(c,true); }
    updateSummary(c); controls(); save();
  }));
  $('mapping').addEventListener('change',() => select($('mapping').value,true));
  $('add').addEventListener('click',() => { captureSender(); save(); post('add'); });
  $('remove').addEventListener('click',() => { const c = current(); if(c && !active(c.snapshot) && !c.pending && mappings.length > 1) post('remove'); });
  $('configuration').addEventListener('submit',event => {
    event.preventDefault(); const c = current();
    if (!c || active(c.snapshot) || c.pending || !$('configuration').reportValidity()) return;
    const available = c.form.kind === 'tcp' ? validTcpForm(c.form) : isProbe(c.form.kind) ? probeDevices(c.form.kind,c.form.probeDriver).some(p => p.uid === c.form.probeUID) : devices.some(d => d.device === c.form.device);
    if (!available || (c.form.target !== 'local' && !c.form.host)) return;
    c.edited = true; c.pending = true; captureSender(); save(); controls();
    message(c.form.kind === 'tcp' ? '正在建立 TCP 隧道…' : isProbe(c.form.kind) ? '正在建立探针通道…' : c.form.target === 'local' ? '正在打开本机串口…' : '正在建立当前串口映射…',false);
    post('start',{config:Object.assign({},c.form)});
  });
  ['refresh','refreshAll'].forEach(id => $(id)?.addEventListener('click',() => { message('正在刷新串口设备、CMSIS-DAP 与 J-Link 探针…',false); post('refresh'); }));
  $('stop').addEventListener('click',() => { const c = current(); if(!c || c.stopRequested) return; c.stopRequested = true; controls(); post('stop'); message('正在停止当前通道…',false); });
  $('openLog').addEventListener('click',() => { if (!$('openLog').disabled) post('openLog'); });
  $('copyPort').addEventListener('click',() => { if (!$('copyPort').disabled) post('copyPort'); });
  $('clear').addEventListener('click',() => {
    const c = current();
    if (!c) return;
    c.clearAfter = c.log.position();
    c.scroll = 0;
    paintLog(c,true);
  });
  $('autoScroll').addEventListener('change',() => { captureSender(); if($('autoScroll').checked) $('log').scrollTop = $('log').scrollHeight; save(); });
  $('log').addEventListener('scroll',() => { const c = current(); if(c) c.scroll = $('log').scrollTop; });
  $('send').addEventListener('click',send);
  $('sendText').addEventListener('keydown',event => { if((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); send(); } });
  ['sendText','sendMode','newline'].forEach(id => $(id).addEventListener('input',() => { captureSender(); sendOptions(); save(); }));
  $('toggleMonitor').addEventListener('click',() => {
    if (current()?.form.kind === 'tcp') return;
    captureSender();
    monitorOpen = !monitorOpen;
    showMonitor();
    save(true);
  });
  $('monitorLayout').value = layout;
  $('monitorLayout').addEventListener('change',() => {
    const chosen = $('monitorLayout').value;
    if (!Object.hasOwn(layouts,chosen)) return;
    layout = chosen;
    maximized = null;
    monitorLayout();
    visiblePanes().forEach(scrollToEnd);
    save(true);
  });
  panes.forEach(pane => {
    const select = $(pane.id + 'Channel'), area = $(pane.id + 'Log');
    const search = $(pane.id + 'Search'), follow = $(pane.id + 'Follow');
    search.value = pane.search;
    follow.checked = pane.follow;
    select.addEventListener('change',() => {
      pane.binding = select.value;
      pane.after = 0;
      pane.scroll = 0;
      updateMonitor();
      save(true);
    });
    follow.addEventListener('change',() => {
      pane.follow = follow.checked;
      pane.scroll = area.scrollTop;
      scrollToEnd(pane);
      save();
    });
    search.addEventListener('input',() => {
      pane.search = search.value.slice(0,200);
      pane.scroll = 0;
      queueLogPaint();
      save();
    });
    $(pane.id + 'Clear').addEventListener('click',() => {
      pane.after = paneChannel(pane)?.log.position() || 0;
      pane.scroll = 0;
      queueLogPaint();
    });
    area.addEventListener('scroll',() => { pane.scroll = area.scrollTop; });
    $(pane.id + 'Max').addEventListener('click',() => {
      maximized = maximized === pane.index ? null : pane.index;
      monitorLayout();
      visiblePanes().forEach(scrollToEnd);
    });
    const swap = $(pane.id + 'Swap');
    swap.addEventListener('click',() => {
      const index = paneOrder.indexOf(pane.index);
      const next = (index + 1) % layouts[layout];
      [paneOrder[index],paneOrder[next]] = [paneOrder[next],paneOrder[index]];
      movePanes();
      monitorLayout();
      swap.focus({preventScroll:true});
      visiblePanes().forEach(scrollToEnd);
      save(true);
    });
  });
  enableSplitter('splitX','x');
  enableSplitter('splitY','y');
  movePanes();
  showMonitor();
  window.addEventListener('resize',() => { if (monitorOpen) visiblePanes().forEach(scrollToEnd); });
  window.addEventListener('message',event => {
    const incoming = event.data; if(!incoming || typeof incoming !== 'object') return;
    if(incoming.type === 'snapshot') {
      captureSender();
      if(Array.isArray(incoming.devices)) devices = incoming.devices.filter(d => d && typeof d.device === 'string');
      if(Array.isArray(incoming.hosts)) hosts = incoming.hosts.filter(h => typeof h === 'string');
      if(Array.isArray(incoming.probes)) probes = incoming.probes.filter(p => p && typeof p.uid === 'string');
      if(Array.isArray(incoming.jlinks)) jlinks = incoming.jlinks.filter(p => p && typeof p.uid === 'string');
      mappings = Array.isArray(incoming.mappings) ? incoming.mappings.filter(m => m && typeof m.id === 'string') : [];
      const ids = new Set(mappings.map(m => m.id));
      channels.forEach((_,id) => { if(!ids.has(id)) channels.delete(id); });
      mappings.forEach(item => {
        const isNew = !channels.has(item.id);
        if(isNew) channels.set(item.id,createChannel(item));
        const c = channels.get(item.id), old = c.snapshot;
        if(active(item) || !c.edited) c.form = Object.assign({},defaults,item.config || {});
        const replaced = item.session !== old.session;
        const connected = item.phase === 'connected', wasConnected = old.phase === 'connected';
        if (replaced || connected !== wasConnected) c.decoder = decoders();
        if (!active(item) || (replaced && connected)) c.stopRequested = false;
        c.pending = false;
        c.snapshot = item;
        if (!isUart(c.form.kind)) {
          if (isNew || old.phase !== item.phase || old.message !== item.message) appendLog(c,'status',item.message || phases[item.phase]);
        } else {
          if (wasConnected && !isNew && (replaced || !connected)) appendLog(c,'session',connected ? '上一个串口会话已结束' : '串口会话结束 · ' + (phases[item.phase] || phases.idle));
          if (connected && (isNew || replaced || !wasConnected)) appendLog(c,'session','串口会话已连接' + (Number.isInteger(item.currentBaud) ? ' · ' + item.currentBaud + ' 波特' : ''));
        }
      });
      let wanted = selectedId;
      if (!hasSnapshot) wanted = Object.hasOwn(saved,'selectedId') ? saved.selectedId : incoming.selectedId || mappings[0]?.id;
      if (ids.has(incoming.addedId)) wanted = incoming.addedId;
      if (!ids.has(wanted)) wanted = null;
      const changed = wanted !== selectedId;
      selectedId = wanted;
      hasSnapshot = true;
      render(changed); updateMonitor(); save(monitorOpen);
    } else if(incoming.type === 'dataBatch' && Array.isArray(incoming.frames)) {
      if(Array.isArray(incoming.dropped)) incoming.dropped.forEach(item => {
        const c = frameChannel(item);
        if (!c) return;
        c.decoder = decoders();
        appendLog(c,'dropped','日志预览繁忙，已略过部分显示；完整接收数据请查看' + (c.snapshot.config?.target === 'local' ? '本机日志。' : '远端日志。'));
      });
      const time = clockFormat.format(new Date());
      incoming.frames.forEach(frame => appendFrame(frame,time));
    } else if(incoming.type === 'notice' && typeof incoming.message === 'string') {
      const c = channels.get(incoming.mappingId || incoming.id || selectedId);
      if(c) { c.pending = false; c.stopRequested = false; appendLog(c,'notice',incoming.message); }
      if(!c || c.id === selectedId) { controls(); message(incoming.message,true); }
    }
  });
  controls();
  post('ready');
})();
</script>
</body>
</html>`;
}

module.exports = { html };
