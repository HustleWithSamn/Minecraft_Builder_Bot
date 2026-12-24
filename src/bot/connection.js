'use strict';

const EventEmitter = require('events');
const mineflayer = require('mineflayer');
const { loadBotPlugins, configureBotMovements } = require('./plugins');
const { attachBotEvents } = require('./events');
const { bindConnection, scopeFor } = require('./runtime-context');
const { observeConnection } = require('./connection-diagnostics');

const STABLE_CONNECTION_MS = 120000;

/**
 * Manages the Mineflayer client lifecycle, offline Aternos authentication,
 * downtime detection, and exponential-backoff reconnection.
 */
class BotConnectionManager extends EventEmitter {
  constructor({ config, logger, memoryManager, createBotImpl } = {}) {
    super();
    this.config = config;
    this.logger = logger;
    this.memoryManager = memoryManager;
    this.createBotImpl = createBotImpl || mineflayer.createBot;

    this.bot = null;
    this.status = 'disconnected';
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;
    this.manualStop = false;
    this.lastError = null;
    this.lastDisconnectReason = null;
    this.connectedAt = null;
    this.nextReconnectAt = null;
    this.hasSpawnedOnce = false;
    this.lastConnectionDiagnostics = null;
  }

  getBot() {
    return this.bot;
  }

  isConnected() {
    return Boolean(this.bot && this.bot.entity && this.status === 'connected');
  }

  getStatus() {
    return {
      status: this.status,
      host: this.config.minecraft.host,
      port: this.config.minecraft.port,
      username: this.config.minecraft.username,
      version: this.bot?.version || this.config.minecraft.version || 'auto',
      auth: 'offline',
      reconnectAttempt: this.reconnectAttempt,
      maxReconnectAttempts: this.config.minecraft.reconnectMaxAttempts,
      nextReconnectAt: this.nextReconnectAt,
      connectedAt: this.connectedAt,
      lastError: this.lastError,
      lastDisconnectReason: this.lastDisconnectReason,
      lastConnectionDiagnostics: this.lastConnectionDiagnostics,
    };
  }

  _setStatus(newStatus) {
    if (this.status !== newStatus) {
      this.status = newStatus;
      this.emit('status_change', this.getStatus());
    }
  }

  async connect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
      this.nextReconnectAt = null;
    }

    this.manualStop = false;
    this.lastError = null;
    this._cleanupCurrentBot();
    this._setStatus(this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting');

    const mc = this.config.minecraft;
    this.memoryManager?.setWorldScope?.(scopeFor(this.config));
    this.logger.info(
      `Connecting to Minecraft server ${mc.host}:${mc.port} as "${mc.username}" (auth=offline, version=${mc.version || 'auto'})...`
    );

    return new Promise((resolve, reject) => {
      let settled = false;
      const connectTimeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          const err = new Error(`Connection timed out after ${mc.connectTimeoutMs}ms`);
          this.lastError = err.message;
          this.logger.error(err.message);
          this._cleanupCurrentBot();
          this._scheduleReconnect('connect_timeout');
          reject(err);
        }
      }, mc.connectTimeoutMs);

      const botOptions = {
        host: mc.host,
        port: mc.port,
        username: mc.username,
        auth: 'offline', // Enforced offline/cracked mode for Aternos
        hideErrors: false,
        // Aternos can pause packet delivery while loading chunks or under load.
        checkTimeoutInterval: Math.max(90000, mc.connectTimeoutMs),
      };
      if (mc.version) {
        botOptions.version = mc.version;
      }

      let bot;
      try {
        bot = this.createBotImpl(botOptions);
        bindConnection(bot, this.config);
        this.bot = bot;
        bot._client?.on?.('registry_data', packet => {
          const registry = packet?.codec || packet;
          if (registry?.id !== 'minecraft:painting_variant' || !Array.isArray(registry.entries)) return;
          try {
            const nbt = require('prismarine-nbt');
            bot.paintingVariants = registry.entries.map((entry, id) => {
              let data = null;
              if (entry?.value) {
                try { data = nbt.simplify(entry.value); } catch (_err) { data = null; }
              }
              return { id, name: entry?.key || null, data };
            });
          } catch (err) {
            this.logger?.warn?.(`Failed to parse painting_variant registry data: ${err.message}`);
          }
        });
        // Capture spawn_entity objectData/yaw regardless of listener ordering:
        // cache by entityId and attach on Mineflayer's entitySpawn event as well.
        const pendingDecorationSpawns = new Map();
        bot._client?.on?.('spawn_entity', packet => {
          if (packet?.entityId == null) return;
          const info = { objectData: packet.objectData, yaw: packet.yaw };
          const entity = bot.entities?.[packet.entityId];
          if (entity) {
            if (['painting', 'item_frame', 'armor_stand'].includes(entity.name)) entity.decorationSpawn = info;
          } else {
            if (pendingDecorationSpawns.size > 2048) pendingDecorationSpawns.delete(pendingDecorationSpawns.keys().next().value);
            pendingDecorationSpawns.set(packet.entityId, info);
          }
        });
        bot.on?.('entitySpawn', entity => {
          const info = pendingDecorationSpawns.get(entity?.id);
          if (!info) return;
          pendingDecorationSpawns.delete(entity.id);
          if (['painting', 'item_frame', 'armor_stand'].includes(entity.name)) entity.decorationSpawn = info;
        });
        this.connectionDiagnostics = observeConnection(bot._client);
        loadBotPlugins(bot);
      } catch (err) {
        clearTimeout(connectTimeout);
        this.lastError = err.message;
        this.logger.error(`Failed to initialize Mineflayer bot: ${err.message}`);
        if (String(err.message || '').includes('unsupported protocol version')) {
          const latest = mineflayer.latestSupportedVersion || '26.1';
          this.logger.error(
            `Mineflayer (${mineflayer.testedVersions ? `supports ${mineflayer.oldestSupportedVersion} to ${latest}` : `latest supported: ${latest}`}) does not yet support MC_VERSION="${mc.version}". Set MC_VERSION to a supported version (e.g. 26.1, 1.21.11, 1.21.4, 1.20.4) or leave MC_VERSION blank to auto-detect.`
          );
        }
        this._setStatus('disconnected');
        if (!settled) {
          settled = true;
          reject(err);
        }
        return;
      }

      attachBotEvents(bot, {
        config: this.config,
        logger: this.logger,
        memoryManager: this.memoryManager,
        emitter: this,
      });

      bot.once('spawn', () => {
        clearTimeout(connectTimeout);
        this.nextReconnectAt = null;
        this.connectedAt = new Date().toISOString();
        this.lastDisconnectReason = null;

        try {
          configureBotMovements(bot, {
            config: this.config,
            memoryManager: this.memoryManager,
            logger: this.logger,
          });
        } catch (cfgErr) {
          this.logger.warn(`Movement configuration warning: ${cfgErr.message}`);
        }

        // Save initial spawn position as fallback base if none is recorded yet
        if (this.memoryManager && bot.entity?.position) {
          const existingBase = this.memoryManager.getBaseLocation();
          if (!existingBase) {
            this.memoryManager.saveLocation({
              name: 'base',
              category: 'base',
              dimension: bot.game?.dimension || 'overworld',
              x: bot.entity.position.x,
              y: bot.entity.position.y,
              z: bot.entity.position.z,
              notes: 'Initial spawn base location (auto-saved)',
            });
            this.logger.info(
              `Saved initial base location at (${Math.round(bot.entity.position.x)}, ${Math.round(
                bot.entity.position.y
              )}, ${Math.round(bot.entity.position.z)})`
            );
          }
        }

        const isReconnect = this.hasSpawnedOnce;
        this.hasSpawnedOnce = true;
        this._setStatus('connected');

        this.logger.info(
          `Bot spawned in "${bot.game?.dimension || 'overworld'}" (MC ${bot.version}) at (${Math.round(
            bot.entity.position.x
          )}, ${Math.round(bot.entity.position.y)}, ${Math.round(bot.entity.position.z)}).`
        );

        this.emit('bot_ready', { bot, isReconnect });

        if (!settled) {
          settled = true;
          resolve(bot);
        }
      });

      bot.on('kicked', (reason) => {
        const text = typeof reason === 'string' ? reason : JSON.stringify(reason);
        this.lastDisconnectReason = `Kicked: ${text}`;
        this.logger.warn(`Bot was kicked from server (${this.config.minecraft.username}): ${text}`);
        this.emit('kicked', text);
      });

      bot.on('error', (err) => {
        const msg = err?.message || String(err);
        this.lastError = msg;
        if (this._isConnectionInterruption(msg)) {
          this.logger.warn(`Minecraft connection was interrupted for ${this.config.minecraft.username} (${msg}). Check the server and network path.`);
        } else {
          this.logger.error(`Mineflayer connection error: ${msg}`);
        }

        if (!settled) {
          clearTimeout(connectTimeout);
          settled = true;
          this._cleanupCurrentBot();
          this._scheduleReconnect(msg);
          reject(err);
        }
      });

      bot.on('end', (reason) => {
        clearTimeout(connectTimeout);
        const connectedForMs = this.connectedAt ? Date.now() - Date.parse(this.connectedAt) : 0;
        if (connectedForMs >= STABLE_CONNECTION_MS) {
          this.reconnectAttempt = 0;
        }
        const endReason = this.lastDisconnectReason?.startsWith('Kicked:')
          ? this.lastDisconnectReason
          : reason || this.lastDisconnectReason || 'connection_closed';
        this.lastDisconnectReason = String(endReason);
        this.connectedAt = null;
        this.lastConnectionDiagnostics = this.connectionDiagnostics?.snapshot() || null;
        this.logger.warn(`Disconnected from server: ${endReason} (${this.config.minecraft.username})`);
        this.logger.warn(`Connection diagnostics (${this.config.minecraft.username}): ${JSON.stringify(this.lastConnectionDiagnostics)}`);
        this.emit('disconnected', { reason: endReason, username: this.config.minecraft.username, diagnostics: this.lastConnectionDiagnostics });

        if (!settled) {
          settled = true;
          this._cleanupCurrentBot();
          if (!this.manualStop) {
            this._scheduleReconnect(endReason);
          }
          reject(new Error(`Disconnected before spawn: ${endReason}`));
          return;
        }

        this._cleanupCurrentBot();
        if (!this.manualStop) {
          this._scheduleReconnect(endReason);
        } else {
          this._setStatus('stopped');
        }
      });
    });
  }

  _isConnectionInterruption(message) {
    const lower = String(message || '').toLowerCase();
    return (
      lower.includes('econnrefused') ||
      lower.includes('etimedout') ||
      lower.includes('enotfound') ||
      lower.includes('econnreset') ||
      lower.includes('server closed') ||
      lower.includes('restarting') ||
      lower.includes('offline')
    );
  }

  _scheduleReconnect(reason) {
    if (this.manualStop || this.reconnectTimer) return;

    const mc = this.config.minecraft;
    if (this.reconnectAttempt >= mc.reconnectMaxAttempts) {
      this._setStatus('disconnected');
      this.logger.error(
        `Reached max reconnect attempts (${mc.reconnectMaxAttempts}). Stopping automatic reconnection to avoid spamming Aternos.`
      );
      this.emit('reconnect_exhausted', { attempts: this.reconnectAttempt, reason });
      return;
    }

    const attemptIndex = this.reconnectAttempt;
    this.reconnectAttempt += 1;

    const exp = mc.reconnectInitialDelayMs * Math.pow(2, attemptIndex);
    const jitter = Math.floor(Math.random() * 1500);
    const throttled = /throttl|too many connections|wait before reconnecting/i.test(String(reason));
    const delayMs = throttled
      ? Math.max(60000, Math.min(mc.reconnectMaxDelayMs, exp + jitter))
      : Math.min(mc.reconnectMaxDelayMs, exp + jitter);

    this.nextReconnectAt = new Date(Date.now() + delayMs).toISOString();
    this._setStatus('reconnecting');

    this.logger.info(
      `Scheduling reconnect attempt ${this.reconnectAttempt}/${mc.reconnectMaxAttempts} in ${Math.round(
        delayMs / 1000
      )}s (reason: ${reason})`
    );
    this.emit('reconnecting', {
      attempt: this.reconnectAttempt,
      maxAttempts: mc.reconnectMaxAttempts,
      delayMs,
      nextReconnectAt: this.nextReconnectAt,
    });

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      this.nextReconnectAt = null;
      if (this.manualStop) return;
      try {
        await this.connect();
      } catch (_err) {
        // Reconnect loop handles scheduling inside connect() error/end paths
      }
    }, delayMs);
  }

  _cleanupCurrentBot() {
    this.connectionDiagnostics?.close();
    this.connectionDiagnostics = null;
    if (!this.bot) return;
    const current = this.bot;
    this.bot = null;
    try {
      current.removeAllListeners();
      // Keep a no-op error sink after removing listeners so late TCP errors
      // (e.g. ECONNRESET emitted on the next tick during disconnect) never crash Node.
      if (typeof current.on === 'function') current.on('error', () => {});
      if (current._client && typeof current._client.on === 'function') current._client.on('error', () => {});
      if (current.pathfinder && typeof current.pathfinder.stop === 'function') {
        current.pathfinder.stop();
      }
      if (current.pvp && typeof current.pvp.forceStop === 'function') {
        current.pvp.forceStop();
      }
      if (typeof current.end === 'function') {
        current.end('cleanup');
      }
    } catch (_err) {
      // Best-effort cleanup
    }
  }

  disconnect() {
    if (this.disconnecting || (this.manualStop && this.status === 'stopped' && !this.bot && !this.reconnectTimer)) return;
    this.disconnecting = true;
    try {
      this.manualStop = true;
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        this.nextReconnectAt = null;
      }
      if (this.bot) {
        try {
          this.bot.quit('Shutting down gracefully');
        } catch (_err) {
          // Ignore
        }
      }
      this._cleanupCurrentBot();
      this._setStatus('stopped');
      this.logger.info(`Bot disconnected cleanly (${this.config.minecraft.username}).`);
    } finally {
      this.disconnecting = false;
    }
  }
}

module.exports = {
  BotConnectionManager,
};
