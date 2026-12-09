'use strict';

const { EventEmitter } = require('node:events');
const MAX_PACKET = 256 * 1024;

// Tuya Device Sharing's device report is protocol 4. A retained record is
// historical broker state. Keep its timestamp and retained flag for the UI.
function parseFrame(payload) {
  if (!Buffer.isBuffer(payload) || !payload.length || payload.length > MAX_PACKET) return null;
  try { return JSON.parse(payload.toString('utf8')); } catch { return null; }
}
function reportRows(frame, deviceId, schema, {retain = false} = {}) {
  if (frame?.protocol !== 4 || frame.data?.devId !== deviceId || !Array.isArray(frame.data.status)) return [];
  if (frame.data.status.length > 256) return [];
  const rows = [];
  const byCode = new Map(schema.map(row => [row.code, row]));
  const byId = new Map(schema.map(row => [String(row.id), row]));
  for (const item of frame.data.status) {
    if (!item || !Object.hasOwn(item, 'value')) continue;
    const dp = item.code === undefined ? byId.get(String(item.dpId)) : byCode.get(item.code);
    if (!dp || (item.dpId !== undefined && String(item.dpId) !== String(dp.id))) continue;
    const {value} = item;
    if (!['string','boolean','number'].includes(typeof value)) continue;
    if (typeof value === 'number' && !Number.isFinite(value)) continue;
    if (typeof value === 'string' && Buffer.byteLength(value) > 16 * 1024) continue;
    const report = {deviceId, code:dp.code, value, retained:retain === true};
    if (Number.isSafeInteger(item.t) && item.t > 0) report.reportedAt = item.t;
    rows.push(report);
  }
  return rows;
}

function decodeReport(payload, deviceId, schema, packet) {
  return reportRows(parseFrame(payload),deviceId,schema,packet);
}
function connectionConfig(config) {
  let url;
  try { url = new URL(config.url); } catch { throw Error('MQTT 服务地址无效'); }
  if (url.protocol !== 'mqtts:' || !url.hostname || url.username || url.password ||
      (url.pathname && url.pathname !== '/') || url.search || url.hash) throw Error('请输入不含凭据的 mqtts:// 服务地址');
  if (typeof config.topic !== 'string' || !config.topic || config.topic.length > 2048 ||
      /[+#\0]/.test(config.topic) || config.topic.startsWith('$share/')) throw Error('请选择已授权的具体设备报告主题');
  for (const key of ['clientId','username','password']) {
    if (config[key] !== undefined && (typeof config[key] !== 'string' || config[key].length > 8192)) throw Error('MQTT 凭据格式无效');
  }
  if (config.expiresAt !== undefined && (!Number.isSafeInteger(config.expiresAt) || config.expiresAt <= Date.now())) throw Error('MQTT 授权已过期');
  return url.toString();
}

class MqttReportStream extends EventEmitter {
  constructor({connect = (url, options) => require('mqtt').connect(url, options), timeoutMs = 12_000} = {}) {
    super();
    this.connect = connect;
    this.timeoutMs = timeoutMs;
    this.current = null;
  }
  start(config, {deviceId, schema}) {
    this.close();
    if (typeof deviceId !== 'string' || !deviceId || !Array.isArray(schema)) throw Error('请先选择设备并读取 DP 定义');
    const url = connectionConfig(config);
    const topic = config.topic;
    const schemaCopy = schema.map(({id,code}) => ({id,code}));
    const options = {
      clientId:config.clientId, username:config.username, password:config.password,
      clean:true, reconnectPeriod:0, resubscribe:false, connectTimeout:this.timeoutMs,
      protocolVersion:4, rejectUnauthorized:true,
    };
    if (config.ca) options.ca = config.ca;
    if (options.clientId === undefined) delete options.clientId;
    return new Promise((resolve, reject) => {
      const run = {client:null, reject, deadline:null, expiry:null, subscribed:false, pending:[], skipped:0};
      this.current = run;
      this.emit('state', {phase:'connecting'});
      if (this.current !== run) return;
      let client;
      try { client = this.connect(url, options); } catch {
        this.finish(run, 'error', 'MQTT 连接失败');
        return;
      }
      run.client = client;
      run.deadline = setTimeout(() => this.finish(run, 'error', 'MQTT 连接或订阅超时'), this.timeoutMs);
      run.deadline.unref?.();
      if (config.expiresAt !== undefined) {
        const checkExpiry = () => {
          if (this.current !== run) return;
          const left = config.expiresAt - Date.now();
          if (left <= 0) this.finish(run, 'expired', 'MQTT 授权已过期');
          else {
            run.expiry = setTimeout(checkExpiry, Math.min(left, 0x7fffffff));
            run.expiry.unref?.();
          }
        };
        checkExpiry();
      }
      client.on('error', () => this.finish(run, 'error', 'MQTT 连接失败'));
      client.once('close', () => this.finish(run, 'disconnected', 'MQTT 连接已断开'));
      client.once('connect', () => {
        if (this.current !== run) return;
        this.emit('state', {phase:'subscribing'});
        if (this.current !== run) return;
        client.subscribe(topic, {qos:0}, (err, granted) => {
          if (this.current !== run) return;
          if (err || !Array.isArray(granted) || !granted.some(g => g.topic === topic && g.qos === 0)) {
            this.finish(run, 'error', 'MQTT 未确认设备主题订阅');
            return;
          }
          run.subscribed = true;
          clearTimeout(run.deadline);
          this.emit('state', {phase:'subscribed'});
          if (run.skipped && this.current === run) this.emit('gap', {count:run.skipped});
          for (const publication of run.pending) this.deliver(run,publication);
          run.pending.length = 0;
          resolve();
        });
      });
      client.on('message', (incomingTopic, payload, packet) => {
        if (this.current !== run || incomingTopic !== topic) return;
        if (!Buffer.isBuffer(payload) || payload.length > MAX_PACKET) return;
        const frame = parseFrame(payload);
        if (frame?.data?.devId !== undefined && frame.data.devId !== deviceId) return;
        const publication = {
          packet: {direction:'rx',topic,deviceId,qos:packet?.qos ?? 0,
            retained:packet?.retain === true,bytes:payload.length,message:'收到 MQTT PUBLISH'},
          reports: reportRows(frame,deviceId,schemaCopy,packet),
        };
        // Keep a bounded window of pre-SUBACK publications. Only projected
        // per-device fields survive, never raw credentials or opaque envelopes.
        if (run.subscribed) this.deliver(run, publication);
        else if (run.pending.length < 64) run.pending.push(publication);
        else run.skipped++;

      });
    });
  }
  deliver(run, publication) {
    if (this.current !== run) return;
    this.emit('packet', publication.packet);
    for (const report of publication.reports) {
      if (this.current !== run) return;
      this.emit('report', report);
    }
  }
  finish(run, phase, message) {
    if (!run || this.current !== run) return;
    this.current = null;
    clearTimeout(run.deadline);
    clearTimeout(run.expiry);
    run.client?.end(true);
    if (!run.subscribed) run.reject(Error(message));
    this.emit('state', {phase});
  }
  close() { this.finish(this.current, 'idle', 'MQTT 订阅已停止'); }
}
module.exports = {MqttReportStream, decodeReport};
