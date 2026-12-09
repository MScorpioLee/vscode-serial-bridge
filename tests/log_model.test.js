'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {createLogBuffer} = require('../src/log_model');

test('reader cursors isolate clearing when a partial line continues', () => {
  const log = createLogBuffer();
  log.append('rx', 'old-');
  const cursor = log.position();
  log.append('rx', 'next\r');
  log.append('rx', '\n');
  log.append('tx', 'response');

  assert.equal(log.read(), '[RX] old-next\r\n[TX] response\n');
  assert.equal(log.read(cursor), '[RX] next\r\n[TX] response\n');
  assert.equal(log.read(0, 'OLD-NEXT'), '[RX] old-next\r\n');
});

test('the record and character limits bound old history and retain a truncation marker', () => {
  const log = createLogBuffer(200, 5);
  for (let i = 0; i < 10; i++) log.append('rx', 'line' + i + '\n');
  assert.doesNotMatch(log.read(), /line0|line4/);
  assert.match(log.read(), /仅保留[\s\S]*line5[\s\S]*line9/);
  const cursor = log.position();
  log.append('rx', 'x'.repeat(200) + '😀'.repeat(200) + 'final', '11:08:59');
  const rendered = log.read(cursor);
  assert.match(rendered, /仅保留[\s\S]*final/);
  assert.ok(rendered.length <= 200);
  assert.equal(rendered, Buffer.from(rendered).toString('utf8'));
});

test('loss and session markers stay visible when payload text is filtered', () => {
  const log = createLogBuffer();
  log.append('session', 'connected');
  log.append('rx', 'ignore me\nfind this');
  log.append('dropped', 'preview data lost');
  log.append('rx', 'also ignore');
  assert.equal(log.read(0, 'FIND'), '[会话] connected\n[RX] find this\n[提示] preview data lost\n');
});
