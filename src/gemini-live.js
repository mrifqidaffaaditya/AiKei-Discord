import { EventEmitter } from 'node:events';
import { GoogleGenAI, Modality } from '@google/genai';
import { logError, logInfo, logWarn } from './logger.js';

/**
 * Manages a resilient Gemini Live API WebSocket session with:
 * - Multi-Key Round-Robin & Instant Fallback (< 1s)
 * - Model Fallback Cascade (primaryLive -> fallbackLive)
 * - Context Window Compression & Seamless Session Resumption
 * - Exponential Backoff on network disconnects (1s, 2s, 4s, ..., max 15s)
 */
export class GeminiLiveManager extends EventEmitter {
  /**
   * @param {import('./key-pool.js').KeyPoolManager} keyPool
   * @param {object} config
   */
  constructor(keyPool, config) {
    super();
    this.keyPool = keyPool;
    this.config = config;

    this.session = null;
    this.activeKey = null;
    this.activeModel = null;
    this.isFallbackModel = false;
    this.resumptionHandle = null;

    this.personaPrompt = config.defaultPersona;
    this.personaName = 'Asisten Santai';
    this.activationMode = config.voiceSettings?.activationMode || 'open';

    this.active = false;
    this.connecting = false;
    this.ready = false;
    this.hasGreeted = false;
    this.reconnecting = false;
    this.startedAt = null;
    this.backoffAttempt = 0;
    this.reconnectTimer = null;

    this._inputTranscriptBuf = '';
    this._outputTranscriptBuf = '';
  }

  /**
   * Build effective system instruction based on persona & activation mode.
   */
  buildSystemInstruction() {
    let instruction = this.personaPrompt || this.config.defaultPersona;
    if (this.activationMode === 'mention') {
      const words = (this.config.voiceSettings?.wakeWords || ['aikei', 'gemini']).join(', ');
      instruction += `\n\n[ATURAN MODE WAKE-WORD]: Saat ini mode aktivasi adalah Wake-Word/Mention. Hanya jawab jika pembicara memanggil salah satu kata pemicu (${words}). Jika tidak dipanggil, jangan merespons dengan suara.`;
    }
    return instruction;
  }

  /**
   * Connect (or reconnect) to Gemini Live API using the next available key in the pool.
   * @param {{ resetContext?: boolean }} [options]
   */
  async connect(options = {}) {
    if (options.resetContext) {
      this.resumptionHandle = null;
    }

    this.clearReconnectTimer();
    this.active = true;
    this.connecting = true;

    const selection = this.keyPool.acquireWithCascade(
      this.config.models.primaryLive,
      this.config.models.fallbackLive
    );

    if (!selection) {
      this.connecting = false;
      const primaryWait = this.keyPool.getEarliestCooldownRemainingMs(this.config.models.primaryLive);
      const fallbackWait = this.keyPool.getEarliestCooldownRemainingMs(this.config.models.fallbackLive);
      const waitMs = Math.min(
        primaryWait ?? Infinity,
        fallbackWait ?? Infinity
      );
      const retryMs = Number.isFinite(waitMs) && waitMs > 0 ? waitMs : 5000;

      this.emit('allKeysExhausted', { retryMs });
      this.scheduleReconnect(retryMs);
      return false;
    }

    const { keyEntry, model, isFallbackModel } = selection;
    this.activeKey = keyEntry;
    this.activeModel = model;
    this.isFallbackModel = isFallbackModel;

    logInfo(
      'GeminiLive',
      `Connecting: key=${keyEntry.label}(${keyEntry.masked}) model=${model} fallback=${isFallbackModel} resumed=${Boolean(this.resumptionHandle)}`
    );

    // Close previous session if still open
    this.closeUnderlyingSession();

    const ai = new GoogleGenAI({ apiKey: keyEntry.key });
    const voiceName = this.config.voiceSettings?.voiceName || 'Aoede';

    const liveConfig = {
      responseModalities: [Modality.AUDIO],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName,
          },
        },
      },
      systemInstruction: this.buildSystemInstruction(),
      contextWindowCompression: {
        slidingWindow: {},
      },
      sessionResumption: this.resumptionHandle ? { handle: this.resumptionHandle } : {},
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    };

    try {
      const session = await ai.live.connect({
        model,
        config: liveConfig,
        callbacks: {
          onopen: () => {
            this.connecting = false;
            this.reconnecting = false;
            this.backoffAttempt = 0;
            if (!this.startedAt) {
              this.startedAt = Date.now();
            }
            this.emit('connected', {
              key: keyEntry,
              model,
              isFallbackModel,
              resumed: Boolean(this.resumptionHandle),
            });
          },
          onmessage: (msg) => this.handleServerMessage(msg),
          onerror: (err) => this.handleConnectionFailure(err, 'onerror'),
          onclose: (ev) => this.handleConnectionClose(ev),
        },
      });

      // If stopped while awaiting connect
      if (!this.active) {
        try {
          session.close();
        } catch {
          // ignore
        }
        return false;
      }

      this.session = session;
      return true;
    } catch (err) {
      this.connecting = false;
      // Clear stale failover flag: onopen resets it on success, but a rejected
      // connect never reaches onopen, so it would stay true and block re-failover.
      this.reconnecting = false;
      this.handleConnectionFailure(err, 'connect');
      // Safety net: ensure an active session is never left without a reconnect timer.
      if (this.active && !this.reconnectTimer) {
        const d = Math.min(15000, 1000 * 2 * (this.backoffAttempt || 1));
        this.scheduleReconnect(d);
      }
      return false;
    }
  }

  /**
   * Handle incoming Gemini Live server messages.
   * @param {any} msg
   */
  handleServerMessage(msg) {
    if (!msg) return;

    if (msg.setupComplete) {
      this.ready = true;
      logInfo('GeminiLive', 'Session setupComplete received (ready for audio).');
      if (!this.hasGreeted && !this.resumptionHandle) {
        this.hasGreeted = true;
        this.sendGreeting();
      }
    }

    if (msg.sessionResumptionUpdate?.newHandle) {
      this.resumptionHandle = msg.sessionResumptionUpdate.newHandle;
      logInfo('GeminiLive', 'Session resumption handle updated.');
    }

    if (msg.goAway) {
      // Server notified imminent session limit; seamlessly reconnect with resumption handle
      logWarn('GeminiLive', `Received goAway (${JSON.stringify(msg.goAway)}), initiating seamless resumption...`);
      this.triggerImmediateFailover('goAway');
      return;
    }

    const sc = msg.serverContent;
    if (!sc) return;

    if (sc.interrupted) {
      logInfo('GeminiLive', 'Server signaled interrupted (barge-in).');
      this._outputTranscriptBuf = '';
      this.emit('interrupted');
    }

    if (sc.inputTranscription?.text) {
      this._inputTranscriptBuf += sc.inputTranscription.text;
    }

    if (sc.outputTranscription?.text) {
      this._outputTranscriptBuf += sc.outputTranscription.text;
    }

    if (sc.modelTurn?.parts) {
      for (const part of sc.modelTurn.parts) {
        if (part.inlineData?.data) {
          const pcm24k = Buffer.from(part.inlineData.data, 'base64');
          this.emit('audio', pcm24k);
        }
      }
    }

    if (sc.turnComplete) {
      if (this._inputTranscriptBuf.trim()) {
        this.emit('inputTranscript', this._inputTranscriptBuf.trim());
        this._inputTranscriptBuf = '';
      }
      if (this._outputTranscriptBuf.trim()) {
        this.emit('outputTranscript', this._outputTranscriptBuf.trim());
        this._outputTranscriptBuf = '';
      }
      this.emit('turnComplete');
    }
  }

  /**
   * Handle WebSocket errors or rate limits with < 1s failover.
   * @param {any} err
   * @param {string} source
   */
  handleConnectionFailure(err, source) {
    if (!this.active) return;

    const reason = err?.message || err?.reason || String(err || 'Unknown Live error');
    logWarn('GeminiLive', `Failure (${source}) on ${this.activeKey?.label} (${this.activeKey?.masked}) model=${this.activeModel}: ${reason}`);

    if (this.activeKey && this.activeModel) {
      const kind = this.keyPool.reportError(this.activeKey.index, this.activeModel, err);
      if (kind === 'RATE_LIMIT' || kind === 'TRANSIENT' || kind === 'INVALID_KEY') {
        this.triggerImmediateFailover(reason);
        return;
      }
    }

    // Network / unknown error: exponential backoff (1s, 2s, 4s, ..., max 15s)
    const delayMs = Math.min(15000, 1000 * Math.pow(2, this.backoffAttempt));
    this.backoffAttempt += 1;
    this.scheduleReconnect(delayMs);
  }

  /**
   * Handle WebSocket close events.
   * @param {any} ev
   */
  handleConnectionClose(ev) {
    if (!this.active || this.reconnecting) return;

    const code = ev?.code;
    const reason = ev?.reason || '';
    // Normal closure initiated by us won't reach here because this.active = false
    logWarn('GeminiLive', `WebSocket closed (code=${code}, reason=${reason || '-'})`);

    const lower = String(reason).toLowerCase();
    if (
      code === 1008 ||
      code === 1011 ||
      lower.includes('429') ||
      lower.includes('quota') ||
      lower.includes('resource_exhausted') ||
      lower.includes('rate')
    ) {
      if (this.activeKey && this.activeModel) {
        this.keyPool.reportError(this.activeKey.index, this.activeModel, { message: reason || `WS ${code}` });
      }
      this.triggerImmediateFailover(reason || `WS ${code}`);
      return;
    }

    // Unexpected close: quick reconnect with backoff
    const delayMs = this.backoffAttempt === 0 ? 500 : Math.min(15000, 1000 * Math.pow(2, this.backoffAttempt));
    this.backoffAttempt += 1;
    this.scheduleReconnect(delayMs);
  }

  /**
   * Immediately switch to next healthy key / fallback model (< 1s).
   * @param {string} reason
   */
  triggerImmediateFailover(reason) {
    if (!this.active || this.reconnecting) return;
    this.reconnecting = true;
    this.emit('failover', {
      fromKey: this.activeKey,
      fromModel: this.activeModel,
      reason,
    });
    // Immediate reconnect on next tick (<< 1000ms)
    this.scheduleReconnect(50);
  }

  scheduleReconnect(delayMs) {
    this.clearReconnectTimer();
    logInfo('GeminiLive', `Scheduling reconnect in ${delayMs}ms...`);
    this.reconnectTimer = setTimeout(() => {
      if (!this.active) return;
      this.connect().catch((err) => {
        logError('GeminiLive', 'Reconnect error:', err);
      });
    }, delayMs);
  }

  clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  /**
   * Send an initial greeting prompt when the bot first joins a Voice Channel.
   */
  sendGreeting() {
    if (!this.active || !this.session || !this.ready) return;
    try {
      this.session.sendClientContent({
        turns: [
          {
            role: 'user',
            parts: [
              {
                text: 'Kamu baru saja bergabung ke voice channel Discord. Sapa anggota yang ada dengan ramah, santai, dan singkat sesuai personamu.',
              },
            ],
          },
        ],
        turnComplete: true,
      });
      logInfo('GeminiLive', 'Sent initial join greeting prompt.');
    } catch (err) {
      logWarn('GeminiLive', `Failed to send greeting prompt: ${err.message}`);
    }
  }

  /**
   * Notify Gemini Live API that the user's current audio utterance ended (flushes server VAD).
   */
  sendAudioStreamEnd() {
    if (!this.active || !this.session || this.connecting || !this.ready) return;
    try {
      this.session.sendRealtimeInput({ audioStreamEnd: true });
      logInfo('GeminiLive', 'Sent audioStreamEnd signal to flush response.');
    } catch (err) {
      logWarn('GeminiLive', `Failed to send audioStreamEnd: ${err.message}`);
    }
  }

  /**
   * Send 16kHz Mono PCM audio chunk to Gemini Live API.
   * @param {Buffer} pcm16kMono
   */
  sendAudio(pcm16kMono) {
    if (!this.active || !this.session || this.connecting || !this.ready) return;
    try {
      this.session.sendRealtimeInput({
        audio: {
          data: pcm16kMono.toString('base64'),
          mimeType: 'audio/pcm;rate=16000',
        },
      });
    } catch (err) {
      this.handleConnectionFailure(err, 'sendRealtimeInput');
    }
  }

  /**
   * Reset conversation context without leaving the Discord Voice Channel.
   */
  async resetContext() {
    this._inputTranscriptBuf = '';
    this._outputTranscriptBuf = '';
    return this.connect({ resetContext: true });
  }

  /**
   * Switch persona and reconnect session cleanly.
   * @param {string} name
   * @param {string} prompt
   */
  async setPersona(name, prompt) {
    this.personaName = name;
    this.personaPrompt = prompt;
    if (this.active) {
      return this.connect({ resetContext: true });
    }
    return true;
  }

  /**
   * Switch activation mode ('open' | 'mention') and apply to active session.
   * @param {'open' | 'mention'} mode
   */
  async setActivationMode(mode) {
    this.activationMode = mode;
    if (this.active) {
      return this.connect({ resetContext: false });
    }
    return true;
  }

  closeUnderlyingSession() {
    this.ready = false;
    if (this.session) {
      const s = this.session;
      this.session = null;
      try {
        s.close();
      } catch {
        // ignore
      }
    }
  }

  /**
   * Cleanly terminate the Gemini Live session.
   */
  disconnect() {
    this.active = false;
    this.connecting = false;
    this.ready = false;
    this.hasGreeted = false;
    this.reconnecting = false;
    this.clearReconnectTimer();
    this.closeUnderlyingSession();
    this.resumptionHandle = null;
    this.startedAt = null;
    this._inputTranscriptBuf = '';
    this._outputTranscriptBuf = '';
  }
}
