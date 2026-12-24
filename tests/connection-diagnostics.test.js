'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { observeConnection } = require('../src/bot/connection-diagnostics');

test('transport diagnostics retain timing and socket codes without packet payloads', () => {
  let time = 1000;
  const client = new EventEmitter(), socket = new EventEmitter();
  const observer = observeConnection(client, { now: () => time });
  client.socket = socket;
  socket.bytesRead = 300; socket.bytesWritten = 80;
  client.emit('connect');
  time = 1100; client.emit('packet', { secret: 'never-retain-this' }, { name: 'keep_alive' });
  time = 1400; client.emit('packet', { text: 'private-chat' }, { name: 'position' });
  socket.emit('error', Object.assign(new Error('private-message'), { code: 'ECONNRESET' }));
  socket.emit('end'); socket.emit('close', true);
  time = 1500;
  assert.deepEqual(observer.snapshot(), { observedForMs: 500, lastPacketName: 'position',
    lastPacketAgeMs: 100, lastKeepAliveAgeMs: 400, bytesRead: 300, bytesWritten: 80,
    socketErrorCode: 'ECONNRESET', remoteEnded: true, closeHadError: true });
  assert.equal(JSON.stringify(observer.snapshot()).includes('private'), false);
  observer.close(); observer.close();
  for (const emitter of [client, socket]) assert.equal(emitter.eventNames().length, 0);
});

test('unobserved transport values remain unknown rather than implying a healthy connection', () => {
  const observer = observeConnection(undefined, { now: () => 10 });
  assert.equal(observer.snapshot().lastKeepAliveAgeMs, null);
  assert.equal(observer.snapshot().bytesRead, null);
  assert.equal(observer.snapshot().closeHadError, null);
  observer.close();
});
