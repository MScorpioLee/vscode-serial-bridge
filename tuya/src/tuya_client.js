'use strict';

const { EventEmitter } = require('node:events');
const https = require('node:https');
const { Readable } = require('node:stream');

const REGIONS = Object.freeze({
  cn: 'https://miniapp-ark-ide.tuyacn.com',
  us: 'https://miniapp-ark-ide.tuyaus.com',
  eu: 'https://miniapp-ark-ide.tuyaeu.com',
  in: 'https://miniapp-ark-ide.tuyain.com',
});
const QR_WINDOW_MS = 5 * 60_000;
const REQUEST_MS = 12_000;
const MAX_RESPONSE = 4 * 1024 * 1024;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const copy = value => structuredClone(value);

class TuyaClientError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
function problem(code, message) {
  return new TuyaClientError(code, message);
}
function malformed(field) {
  return problem('INVALID_RESPONSE', '涂鸦服务返回了无法解析的' + field);
}
function identity(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  if (typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value)) return value;
  throw malformed('标识');
}
function array(value, field) {
  if (!Array.isArray(value)) throw malformed(field);
  return value;
}
function normalizeSchema(source) {
  let entries = source;
  if (typeof source === 'string') {
    try { entries = JSON.parse(source); } catch { throw malformed('DP 定义'); }
  }
  const ids = new Set();
  const codes = new Set();
  return array(entries, 'DP 定义').map(entry => {
    if (!isRecord(entry)) throw malformed('DP 定义');
    const id = identity(entry.id);
    const code = identity(entry.code);
    if (!/^[1-9]\d*$/.test(id) || ids.has(id) || codes.has(code) || Object.hasOwn(Object.prototype,code) || code === 'prototype') {
      throw malformed('DP 标识或编码');
    }
    ids.add(id);
    codes.add(code);
    const prop = entry.property ?? {};
    if (!isRecord(prop)) throw malformed('DP 属性');
    const typeName = String(prop.type || entry.type || '').toLowerCase();
    const aliases = { boolean: 'bool', integer: 'value', number: 'value', fault: 'bitmap' };
    const type = Object.hasOwn(aliases, typeName) ? aliases[typeName] : typeName;
    const values = {};
    for (const key of ['min','max','step','scale','maxlen']) {
      const value = prop[key] ?? (key === 'maxlen' ? prop.maxLen : undefined);
      if (value === undefined) continue;
      if (!Number.isSafeInteger(value) || (['scale','maxlen'].includes(key) && value < 0) || (key === 'step' && value <= 0)) throw malformed('DP 数值约束');
      values[key] = value;
    }
    if (values.min > values.max) throw malformed('DP 数值约束');
    if (typeof prop.unit === 'string') values.unit = prop.unit;
    if (prop.range !== undefined) {
      if (!Array.isArray(prop.range) || !prop.range.every(x => typeof x === 'string')) throw malformed('DP 枚举定义');
      values.range = [...prop.range];
    }
    const mode = String(entry.mode || '').toLowerCase();
    const modes = {ro:'r',wo:'w',r:'r',w:'w',rw:'rw',wr:'wr'};
    return { id, code, name: String(entry.name || code), type, mode: Object.hasOwn(modes,mode) ? modes[mode] : 'r', values };
  });
}
function wireValue(row, value) {
  const { type, mode, values: rules } = row;
  if (!['rw','wr','w'].includes(mode)) throw problem('READ_ONLY', '该 DP 只读');
  const withinLength = length => length <= (rules.maxlen ?? 65535);
  switch (type) {
    case 'bool':
      if (typeof value === 'boolean') return value;
      break;
    case 'value':
      if (Number.isSafeInteger(value) && (rules.min === undefined || value >= rules.min) &&
          (rules.max === undefined || value <= rules.max) && (value - (rules.min ?? 0)) % (rules.step ?? 1) === 0) return value;
      break;
    case 'bitmap':
      if (Number.isSafeInteger(value) && value >= 0 && (rules.maxlen === undefined || value < 2 ** rules.maxlen) &&
          (rules.min === undefined || value >= rules.min) && (rules.max === undefined || value <= rules.max)) return value;
      break;
    case 'enum':
      if (typeof value === 'string' && rules.range?.includes(value)) return value;
      break;
    case 'string':
      if (typeof value === 'string' && withinLength(Buffer.byteLength(value))) return value;
      break;
    case 'raw':
      if (typeof value === 'string' && value.length > 0 && value.length % 2 === 0 &&
          withinLength(value.length / 2) && /^[\da-f]+$/i.test(value)) return Buffer.from(value,'hex').toString('base64');
      break;
  }
  throw problem('INVALID_DP_VALUE', 'DP 值与设备定义不符');
}
function normalizedDps(schema, dps) {
  if (!isRecord(dps)) throw malformed('DP 状态');
  const pairs = [];
  for (const row of schema) {
    if (!Object.hasOwn(dps,row.id)) continue;
    let value = dps[row.id];
    if (row.type === 'raw') {
      if (typeof value !== 'string' || !/^(?:[\da-z+/]{4})*(?:[\da-z+/]{2}==|[\da-z+/]{3}=)?$/i.test(value)) throw malformed('RAW DP 数据');
      value = Buffer.from(value,'base64').toString('hex');
    }
    if (!['number','string','boolean'].includes(typeof value) && value !== null) throw malformed('DP 状态值');
    pairs.push([row.code,value]);
  }
  return Object.fromEntries(pairs);
}
const ONLINE_FIELDS = ['online', 'isOnline', 'cloudOnline', 'isCloudOnline', 'isLocalOnline'];

function onlineSource(source, info) {
  const result = {source};
  for (const key of ONLINE_FIELDS) {
    if (typeof info?.[key] === 'boolean') result[key] = info[key];
  }
  return result;
}
function flags(source, fields) {
  return fields.map(key => source?.[key]).filter(value => typeof value === 'boolean');
}
function deviceOnline(list, detail, extended) {
  const aggregateFields = ['online', 'isOnline'];
  const cloudFields = ['cloudOnline', 'isCloudOnline'];
  const aggregate = [...flags(detail, aggregateFields), ...flags(extended, aggregateFields)];
  const currentCloud = flags(extended, cloudFields);
  const cloud = currentCloud.length ? currentCloud : flags(detail, cloudFields);
  const local = [...flags(detail, ['isLocalOnline']), ...flags(extended, ['isLocalOnline'])];
  const current = [...aggregate, ...cloud, ...local];

  // A fresh overall state replaces the older family-list state. If detail
  // only reports a cloud link, the list may still describe an online child.
  if (!current.length) current.push(...flags(list, ONLINE_FIELDS));
  else if (!aggregate.length) current.push(...flags(list, aggregateFields));
  return current.length ? current.includes(true) : null;
}
function presentDevice(info, homeId, fallback, extended) {
  if (!isRecord(info)) throw malformed('设备');
  const id = identity(info.devId ?? info.id ?? fallback?.id);
  const list = fallback?.onlineSources[0] ?? onlineSource('list', info);
  const detail = fallback ? onlineSource('detail1', info) : undefined;
  const newer = extended ? onlineSource('detail41', extended) : undefined;
  const onlineSources = [list, detail, newer].filter(Boolean);
  return {
    id, name: String(info.name || fallback?.name || id),
    online: deviceOnline(list, detail, newer), onlineSources,
    pid: String(info.productId || fallback?.pid || ''), homeId,
  };
}
function cleanSession(input, region) {
  if (input === null) return null;
  if (!isRecord(input) || input.region !== region || typeof input.cookie !== 'string' || !/^ark-sid=[\x21-\x2b\x2d-\x3a\x3c-\x7e]{1,4096}$/.test(String(input.cookie)) || !isRecord(input.userInfo)) {
    throw problem('INVALID_SESSION','扫码会话格式或区域无效');
  }
  const userInfo = {};
  for (const key of ['uid','username','nickname']) {
    const value = input.userInfo[key];
    if (typeof value === 'string' && value.length > 0 && value.length <= 256) userInfo[key] = value;
  }
  if (!userInfo.uid && !userInfo.username) throw malformed('扫码账号身份');
  const session = {region, cookie: input.cookie, userInfo};
  if (Number.isFinite(input.expiresAt)) session.expiresAt = input.expiresAt;
  return session;
}
function qrSession(response, data, region) {
  const cookies = response.headers.getSetCookie?.() ?? [response.headers.get('set-cookie') || ''];
  const cookie = cookies.find(line => /(?:^|,\s*)ark-sid=/.test(line));
  const match = cookie?.match(/(?:^|,\s*)(ark-sid=[^;,\s]+)/);
  if (!match || !isRecord(data.atop)) throw malformed('扫码会话');
  // Restrict expiry attributes to the matching cookie, even on hosts combining Set-Cookie.
  const attrs = cookie.slice(cookie.indexOf(match[1])).split(/,\s*[\w-]+=/,1)[0];
  const maxAge = attrs.match(/;\s*Max-Age=(-?\d+)/i);
  const expires = attrs.match(/;\s*Expires=([^;]+)/i);
  const expiresAt = maxAge ? Date.now()+Number(maxAge[1])*1000 : Date.parse(expires?.[1]);
  return cleanSession({region,cookie:match[1],userInfo:data.atop,expiresAt},region);
}
async function readResponse(response) {
  const reader = response.body?.getReader();
  if (!reader) throw malformed('响应体');
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE) {
        await reader.cancel();
        throw malformed('响应大小');
      }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw malformed('响应体'); }
  if (!isRecord(data)) throw malformed('响应体');
  return data;
}

// Fetch may replay a 421 response on a new connection. A control operation
// uses one fresh native request so a transport choice cannot duplicate a DP.
function postControlOnce(url, init) {
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      agent: false,
      method: 'POST',
      headers: init.headers,
      signal: init.signal,
    }, incoming => {
      const status = incoming.statusCode;
      if (!Number.isInteger(status) || status < 200 || status > 599) {
        incoming.destroy();
        reject(malformed('HTTP 状态'));
        return;
      }
      const empty = [204, 205, 304].includes(status);
      if (empty) incoming.resume();
      resolve(new Response(empty ? null : Readable.toWeb(incoming), {status}));
    });
    request.once('error', reject);
    request.end(init.body);
  });
}

class TuyaClient extends EventEmitter {
  constructor({region = 'cn', request = globalThis.fetch, baseUrl} = {}) {
    super();
    if (!Object.hasOwn(REGIONS,region)) throw problem('INVALID_REGION','不支持该涂鸦服务区域');
    this.region = region;
    this.origin = baseUrl ? new URL(baseUrl).origin : REGIONS[region];
    if (this.origin !== REGIONS[region] && request === globalThis.fetch) throw problem('INVALID_ORIGIN','账号服务地址与区域不匹配');
    this.request = request;
    this.controlRequest = request === globalThis.fetch ? postControlOnce : request;
    this.closed = false;
    this.controllers = new Set();
    this.revision = 0;
    this.qrRevision = 0;
    this.homeRevision = 0;
    this.devicesRevision = 0;
    this.detailRevision = 0;
    this.session = null;
    this.qr = null;
    this.homeIds = new Set();
    this.deviceMap = new Map();
    this.selected = null;
  }

  getSession() { return copy(this.session); }

  setSession(input) {
    const next = cleanSession(input,this.region);
    this.revision++;
    this.qrRevision++;
    this.homeRevision++;
    for (const controller of this.controllers) controller.abort();
    this.qr = null;
    this.homeIds.clear();
    this.clearDevices();
    this.session = next;
  }
  clearDevices() {
    this.devicesRevision++;
    this.detailRevision++;
    this.deviceMap.clear();
    this.selected = null;
  }
  close() {
    this.closed = true;
    this.setSession(null);
    this.removeAllListeners();
  }
  checkCurrent(condition) {
    if (!condition || this.closed) throw problem('STALE_REQUEST','请求对应的会话或设备已更改');
  }
  expire() {
    this.setSession(null);
    this.emit('sessionExpired');
    throw problem('SESSION_EXPIRED','涂鸦扫码会话已失效，请重新扫码');
  }
  async call(path, {body, auth = false, control = false} = {}) {
    this.checkCurrent(true);
    if (auth && !this.session) throw problem('LOGIN_REQUIRED','请先扫码登录');
    if (auth && this.session.expiresAt <= Date.now()) this.expire();
    const revision = this.revision;
    const controller = new AbortController();
    this.controllers.add(controller);
    const timeout = setTimeout(() => controller.abort(),REQUEST_MS);
    const headers = {accept:'application/json'};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (auth) headers.cookie = this.session.cookie;
    try {
      const transport = control ? this.controlRequest : this.request;
      const response = await transport(this.origin + path, {
        method: body === undefined ? 'GET' : 'POST', headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal, redirect: 'error', cache: 'no-store',
      });
      this.checkCurrent(this.revision === revision);
      if (auth && response.status === 401) { await response.body?.cancel(); this.expire(); }
      let data;
      try { data = await readResponse(response); }
      catch (err) {
        if (!response.ok) throw problem('CLOUD_HTTP','涂鸦服务返回 HTTP ' + response.status);
        throw err;
      }
      this.checkCurrent(this.revision === revision);
      const code = typeof data.errorCode === 'string' && /^[A-Z\d._-]{1,80}$/.test(data.errorCode) ? data.errorCode : '';
      if (auth && ['USER_SESSION_LOSS','USER_SESSION_INVALID','SESSION_EXPIRED','SESSION_INVALID'].includes(code)) this.expire();
      if (!response.ok || data.success === false) throw problem(code || 'CLOUD_REJECTED','涂鸦服务返回 HTTP ' + response.status + (code ? ' (' + code + ')' : '，请求失败'));
      return {response,data};
    } catch (err) {
      if (this.revision !== revision && err?.code !== 'SESSION_EXPIRED') this.checkCurrent(false);
      if (controller.signal.aborted && err?.code !== 'SESSION_EXPIRED') throw problem('REQUEST_TIMEOUT','涂鸦请求已超时或取消');
      if (err instanceof TuyaClientError) throw err;
      throw problem('NETWORK_ERROR','涂鸦服务连接失败');
    } finally {
      clearTimeout(timeout);
      this.controllers.delete(controller);
    }
  }

  async createQr(deviceId) {
    if (typeof deviceId !== 'string' || !/^[\w-]{1,48}$/.test(deviceId)) throw problem('INVALID_INSTANCE','扫码客户端标识无效');
    const revision = ++this.qrRevision;
    this.qr = null;
    const {data} = await this.call('/get-qr-code-with-deviceId?deviceId=' + encodeURIComponent(deviceId));
    this.checkCurrent(this.qrRevision === revision);
    const info = data.result;
    const token = typeof info === 'string' ? info : info?.token ?? info?.qrToken ?? info?.qrcodeToken;
    if (data.success !== true || typeof token !== 'string' || token.length > 2048 || !/^[^\s&?#]+$/.test(token)) throw malformed('登录二维码');
    const qrText = 'tuyaSmart--qrLogin?token=' + encodeURIComponent(token);
    this.qr = {token, expiresAt:Date.now()+QR_WINDOW_MS};
    return {...this.qr, qrText};
  }
  async pollQr(token) {
    const qr = this.qr;
    if (!qr || qr.token !== token || qr.expiresAt <= Date.now()) return {status:'expired'};
    let result;
    try { result = await this.call('/check-qr-token',{body:{token}}); }
    catch (err) {
      if (['QR_EXPIRED','QRCODE_EXPIRED','TOKEN_EXPIRED','QR_TOKEN_EXPIRED'].includes(err.code)) {
        if (this.qr === qr) this.qr = null;
        return {status:'expired'};
      }
      throw err;
    }
    if (qr !== this.qr || qr.expiresAt <= Date.now()) return {status:'expired'};
    const {data,response} = result;
    if (!Object.hasOwn(data,'result')) throw malformed('扫码确认状态');
    if (data.result === false || data.result === null) return {status:'pending'};
    if (!data.result) throw malformed('扫码确认状态');
    const session = qrSession(response,data,this.region);
    this.qr = null;
    return {status:'success',session};
  }
  async atop(api, version, params, meta = {}) {
    const {data} = await this.call('/proxycatop', {
      auth: true,
      control: api === 'tuya.m.device.dp.publish',
      body: {api,version,params,meta},
    });
    if (data.success !== true || !Object.hasOwn(data,'result')) throw malformed('云接口结果');
    return data.result;
  }

  async homes() {
    const version = ++this.homeRevision;
    const data = await this.atop('tuya.m.location.list','5.0',{});
    const homes = array(data,'家庭列表').map(home => {
      if (!isRecord(home)) throw malformed('家庭');
      const id = identity(home.groupId);
      return {id,name:String(home.name || id)};
    });
    this.checkCurrent(version === this.homeRevision);
    this.homeIds = new Set(homes.map(x => x.id));
    if ([...this.deviceMap.values()].some(dev => !this.homeIds.has(dev.homeId))) this.clearDevices();
    return homes;
  }
  async devices(homeId) {
    if (!this.homeIds.has(homeId)) throw problem('UNKNOWN_HOME','请先从当前账号选择家庭');
    this.clearDevices();
    const version = this.devicesRevision;
    const data = await this.atop('m.life.my.group.device.list','2.2',{gid:homeId},{gid:homeId});
    const devices = array(data,'设备列表').map(item => {
      if (item?.homeId != null && String(item.homeId) !== homeId) throw malformed('家庭设备归属');
      return presentDevice(item,homeId);
    });
    this.checkCurrent(version === this.devicesRevision && this.homeIds.has(homeId));
    this.deviceMap = new Map(devices.map(x => [x.id,copy(x)]));
    return devices;
  }
  onlineDiagnostics() {
    return copy(this.selected?.onlineSources ?? []);
  }
  async detail(deviceId) {
    const listed = this.deviceMap.get(deviceId);
    if (!listed) throw problem('UNKNOWN_DEVICE','请从当前家庭选择设备');
    const version = ++this.detailRevision;
    this.selected = null;
    const read = version => this.atop('tuya.m.device.get', version, {devId:deviceId}, {gid:listed.homeId});
    const [info, extended] = await Promise.all([
      read('1.0'),
      read('4.1').catch(error => {
        if (['SESSION_EXPIRED','LOGIN_REQUIRED','STALE_REQUEST'].includes(error.code)) throw error;
        return null;
      }),
    ]);
    this.checkCurrent(version === this.detailRevision);
    if (extended?.devId !== undefined && identity(extended.devId) !== deviceId) throw malformed('设备详情标识');
    const device = presentDevice(info, listed.homeId, listed, isRecord(extended) ? extended : null);
    if (device.id !== deviceId) throw malformed('设备详情标识');
    let source = info.schema ?? info.schemaInfo?.schema;
    if (source == null) {
      if (!device.pid) throw malformed('设备产品标识');
      const products = await this.atop('tuya.m.device.ref.info.list','3.0',{productIds:[device.pid]},{gid:listed.homeId});
      const matches = array(products,'设备产品').filter(product => (product?.productId ?? product?.id) === device.pid);
      const single = products.length === 1 && isRecord(products[0]) && !products[0].id && !products[0].productId;
      const product = matches.length === 1 ? matches[0] : single ? products[0] : undefined;
      source = product?.schemaInfo?.schema;
    }
    const schema = normalizeSchema(source);
    const dps = normalizedDps(schema,info.dps ?? {});
    this.checkCurrent(version === this.detailRevision && this.deviceMap.has(deviceId));
    this.selected = {deviceId,schema:copy(schema),onlineSources:copy(device.onlineSources)};
    return {device,schema,dps,observedAt:Date.now()};
  }
  async sendDps(deviceId, valuesByCode) {
    if (!this.selected || this.selected.deviceId !== deviceId || !this.deviceMap.has(deviceId)) throw problem('SCHEMA_REQUIRED','请先读取目标设备的 DP 定义');
    if (!isRecord(valuesByCode) || !Object.keys(valuesByCode).length) throw problem('EMPTY_DP','请选择需要下发的 DP');
    const dps = {};
    for (const [code,value] of Object.entries(valuesByCode)) {
      const row = this.selected.schema.find(item => item.code === code);
      if (!row) throw problem('UNKNOWN_DP','当前设备未定义该 DP');
      dps[row.id] = wireValue(row,value);
    }
    let result;
    try {
      result = await this.atop('tuya.m.device.dp.publish', '2.0',
        {gwId:deviceId, devId:deviceId, dps, reason:'ide'}, {bizType:'ide'});
    } catch (err) {
      if (['REQUEST_TIMEOUT', 'NETWORK_ERROR', 'INVALID_RESPONSE', 'STALE_REQUEST'].includes(err.code)) {
        throw problem('WRITE_UNCONFIRMED', '未收到有效的云端确认，设备执行结果未知。请刷新状态再决定是否重新下发');
      }
      throw err;
    }
    if (result !== true) throw problem('WRITE_UNCONFIRMED','云端未确认下发，执行结果未知');
    return {accepted:true};
  }
}
module.exports = {TuyaClient, REGIONS, normalizeSchema};
