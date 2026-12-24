'use strict';

// Observe transport metadata only. Never retain packet bodies, chat or credentials.
function observeConnection(client, { now = Date.now } = {}) {
  const startedAt = now();
  let lastPacketAt = null, lastPacketName = null, lastKeepAliveAt = null;
  let socket = null, socketErrorCode = null, remoteEnded = false, closeHadError = null;
  const listeners = [];
  const on = (emitter, event, handler) => {
    if (!emitter?.on) return;
    emitter.on(event, handler);
    listeners.push(() => emitter.removeListener(event, handler));
  };
  const bindSocket = () => {
    if (!client?.socket || socket === client.socket) return;
    socket = client.socket;
    on(socket, 'error', error => { socketErrorCode = error?.code || null; });
    on(socket, 'end', () => { remoteEnded = true; });
    on(socket, 'close', hadError => { closeHadError = Boolean(hadError); });
  };
  bindSocket();
  on(client, 'connect', bindSocket);
  on(client, 'packet', (_data, meta) => {
    lastPacketAt = now();
    lastPacketName = typeof meta?.name === 'string' ? meta.name : null;
    if (lastPacketName === 'keep_alive') lastKeepAliveAt = lastPacketAt;
  });
  on(client, 'error', error => { socketErrorCode = error?.code || socketErrorCode; });
  return {
    snapshot() {
      const at = now();
      const age = value => value === null ? null : Math.max(0, at - value);
      return { observedForMs: Math.max(0, at - startedAt), lastPacketName,
        lastPacketAgeMs: age(lastPacketAt), lastKeepAliveAgeMs: age(lastKeepAliveAt),
        bytesRead: Number.isFinite(socket?.bytesRead) ? socket.bytesRead : null,
        bytesWritten: Number.isFinite(socket?.bytesWritten) ? socket.bytesWritten : null,
        socketErrorCode, remoteEnded, closeHadError };
    },
    close() { for (const remove of listeners.splice(0)) remove(); },
  };
}

module.exports = { observeConnection };
