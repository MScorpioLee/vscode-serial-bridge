'use strict';

// This factory also runs inside the webview. A cursor belongs to the reader,
// so clearing one view does not remove records from any other view.
function createLogBuffer(limit = 200000, recordLimit = 2048) {
  const records = [];
  const names = {status:'状态', notice:'提示', session:'会话', dropped:'提示'};
  let size = 0;
  let sequence = 0;
  let trimmedThrough = 0;

  function tail(text, length) {
    const start = Math.max(0, text.length - length);
    const first = text.charCodeAt(start);
    return text.slice(start > 0 && first >= 0xdc00 && first <= 0xdfff ? start + 1 : start);
  }

  function append(type, text, time = '') {
    if (!text) return;
    const clipped = tail(text, limit);
    sequence += 1;
    if (clipped.length < text.length) trimmedThrough = sequence;
    records.push({sequence, type, text:clipped, time});
    size += clipped.length;
    while (size > limit || records.length > recordLimit) {
      const oldest = records.shift();
      size -= oldest.text.length;
      trimmedThrough = Math.max(trimmedThrough, oldest.sequence);
    }
  }

  function read(after = 0, search = '') {
    const needle = search.toLowerCase();
    const output = [];
    let run;

    function flush() {
      if (!run) return;
      let text = run.parts.join('');
      if (needle && !run.marker) {
        text = text.split('\n').filter(line => line.toLowerCase().includes(needle)).join('\n');
      }
      if (text) output.push(run.label + ' ' + text + (text.endsWith('\n') ? '' : '\n'));
      run = undefined;
    }

    for (const record of records) {
      if (record.sequence <= after) continue;
      const data = record.type === 'rx' || record.type === 'tx';
      if (!data || !run || record.type !== run.type || run.complete) {
        flush();
        const label = data ? record.time + ' ' + record.type.toUpperCase() : names[record.type];
        run = {type:record.type, label:'[' + label.trim() + ']', parts:[], marker:record.type === 'session' || record.type === 'dropped'};
      }
      run.parts.push(record.text);
      run.complete = !data || record.text.endsWith('\n');
    }
    flush();

    const text = output.join('');
    if (trimmedThrough <= after && text.length <= limit) return text;
    const prefix = '[提示] 仅保留最近的日志预览。\n';
    return limit <= prefix.length ? tail(text,limit) : prefix + tail(text,limit - prefix.length);
  }

  return {append, read, position:() => sequence};
}

module.exports = {createLogBuffer};
