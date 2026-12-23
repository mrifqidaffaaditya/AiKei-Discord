import { PassThrough } from 'node:stream';
import {
  AudioPlayerStatus,
  EndBehaviorType,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
} from '@discordjs/voice';
import prism from 'prism-media';
import {
  SpeakerGate,
  downsample48kStereoTo16kMono,
  generateCooldownChime48kStereo,
  upsample24kMonoTo48kStereo,
} from './audio-pipeline.js';
import { GeminiLiveManager } from './gemini-live.js';
import { logError, logInfo, logWarn } from './logger.js';

/**
 * Coordinates one Discord Guild VoiceConnection + AudioPlayer + VoiceReceiver
 * with a GeminiLiveManager session.
 */
export class GuildVoiceSession {
  /**
   * @param {{
   *   guild: import('discord.js').Guild,
   *   voiceChannel: import('discord.js').VoiceBasedChannel,
   *   textChannel: import('discord.js').TextBasedChannel | null,
   *   keyPool: import('./key-pool.js').KeyPoolManager,
   *   config: object,
   *   onCleanup: (guildId: string) => void
   * }} params
   */
  constructor({ guild, voiceChannel, textChannel, keyPool, config, onCleanup }) {
    this.guild = guild;
    this.voiceChannel = voiceChannel;
    this.textChannel = textChannel;
    this.keyPool = keyPool;
    this.config = config;
    this.onCleanup = onCleanup;

    this.connection = null;
    this.player = createAudioPlayer({
      behaviors: {
        noSubscriber: NoSubscriberBehavior.Play,
      },
    });
    this.outputStream = null;
    this.destroyed = false;

    this.speakerGate = new SpeakerGate({
      thresholdDb: config.voiceSettings?.vadSilenceThresholdDb ?? -45,
      tailDurationMs: config.voiceSettings?.vadSilenceDurationMs ?? 500,
    });

    this.gemini = new GeminiLiveManager(keyPool, config);
    /** @type {Map<string, { opusStream: any, decoder: any }>} */
    this.subscriptions = new Map();
    this.emptyTimer = null;
    this.reconnectAttempts = 0;
    this.lastKeysExhaustedAlertAt = 0;

    this._bindGeminiEvents();
    this._bindPlayerEvents();
  }

  _bindPlayerEvents() {
    this.player.on('stateChange', (oldState, newState) => {
      if (oldState.status !== newState.status) {
        logInfo(`Voice:${this.guild.id}`, `AudioPlayer: ${oldState.status} -> ${newState.status}`);
      }
    });

    this.player.on('error', (err) => {
      logError(`Voice:${this.guild.id}`, 'AudioPlayer error:', err.message);
      this.interruptPlayback();
    });
  }

  _bindGeminiEvents() {
    this.gemini.on('audio', (pcm24kMono) => {
      if (this.destroyed) return;
      const pcm48kStereo = upsample24kMonoTo48kStereo(pcm24kMono);
      if (pcm48kStereo.length > 0) {
        this._writeOutputAudio(pcm48kStereo);
      }
    });

    this.gemini.on('interrupted', () => {
      logInfo(`Voice:${this.guild.id}`, 'Barge-In (Gemini server interrupted): stopping playback.');
      this.interruptPlayback();
    });

    this.gemini.on('connected', ({ key, model, isFallbackModel, resumed }) => {
      const modeTag = isFallbackModel ? ' [Fallback Model]' : '';
      const resumeTag = resumed ? ' (resumed)' : '';
      logInfo(
        `Voice:${this.guild.id}`,
        `Gemini Live connected${resumeTag}: ${key.label} (${key.masked}) | ${model}${modeTag}`
      );
    });

    this.gemini.on('failover', ({ fromKey, fromModel, reason }) => {
      logWarn(
        `Voice:${this.guild.id}`,
        `Failover from ${fromKey?.label} (${fromKey?.masked}) on ${fromModel}: ${reason}`
      );
    });

    this.gemini.on('allKeysExhausted', async ({ retryMs }) => {
      const sec = Math.max(1, Math.ceil(retryMs / 1000));
      logWarn(`Voice:${this.guild.id}`, `All API keys exhausted/cooldown. Auto-retry in ~${sec}s.`);

      // The retry loop emits this every few seconds indefinitely (notably for
      // revoked/invalid or empty pools). Throttle only the user-facing chime and
      // transcript notice to at most once per 5 minutes; the reconnect logic in
      // GeminiLiveManager keeps running and self-heals on key recovery / reload.
      const now = Date.now();
      if (now - this.lastKeysExhaustedAlertAt < 5 * 60 * 1000) {
        return;
      }
      this.lastKeysExhaustedAlertAt = now;

      this._playLocalBuffer(generateCooldownChime48kStereo());
      await this._sendTranscriptNotice(
        `⚠️ Semua API key Gemini sedang dalam cooldown. Asisten akan aktif kembali otomatis dalam ~${sec} detik.`
      );
    });

    this.gemini.on('inputTranscript', async (text) => {
      logInfo(`Voice:${this.guild.id}`, `[User Speech] ${text}`);
      if (!this.config.voiceSettings?.enableTranscriptChannel) return;
      await this._sendTranscriptNotice(`🎙️ **User:** ${text}`);
    });

    this.gemini.on('outputTranscript', async (text) => {
      logInfo(`Voice:${this.guild.id}`, `[AiKei Speech] ${text}`);
      if (!this.config.voiceSettings?.enableTranscriptChannel) return;
      await this._sendTranscriptNotice(`🤖 **AiKei:** ${text}`);
    });
  }

  async _sendTranscriptNotice(content) {
    try {
      const targetId = this.config.discord?.transcriptChannelId;
      let channel = this.textChannel;
      if (targetId && (!channel || channel.id !== targetId)) {
        channel = await this.guild.channels.fetch(targetId).catch(() => this.textChannel);
      }
      if (channel && typeof channel.send === 'function') {
        const trimmed = content.length > 1900 ? `${content.slice(0, 1897)}...` : content;
        await channel.send({ content: trimmed });
      }
    } catch (err) {
      console.warn(`[VoiceSession:${this.guild.id}] Failed to send transcript:`, err.message);
    }
  }

  _ensureOutputStream() {
    if (!this.outputStream || this.outputStream.destroyed) {
      this.outputStream = new PassThrough({ highWaterMark: 4096 });
      const resource = createAudioResource(this.outputStream, {
        inputType: StreamType.Raw,
        silencePaddingFrames: 2,
      });
      this.player.play(resource);
    }
    return this.outputStream;
  }

  _writeOutputAudio(pcm48kStereo) {
    const stream = this._ensureOutputStream();
    if (!stream.destroyed) {
      stream.write(pcm48kStereo);
    }
  }

  _playLocalBuffer(pcm48kStereo) {
    this.interruptPlayback();
    const stream = new PassThrough();
    stream.end(pcm48kStereo);
    const resource = createAudioResource(stream, {
      inputType: StreamType.Raw,
      silencePaddingFrames: 5,
    });
    this.player.play(resource);
  }

  /**
   * Immediately halt bot audio playback and discard buffered audio (< 200ms).
   */
  interruptPlayback() {
    if (this.outputStream) {
      try {
        this.outputStream.destroy();
      } catch {
        // ignore
      }
      this.outputStream = null;
    }
    if (this.player.state.status !== AudioPlayerStatus.Idle) {
      this.player.stop(true);
    }
  }

  /**
   * Connect to Discord Voice Channel and start Gemini Live session.
   */
  async start() {
    logInfo(
      `Voice:${this.guild.id}`,
      `Joining voice channel "${this.voiceChannel.name}" (${this.voiceChannel.id})...`
    );

    this.connection = joinVoiceChannel({
      channelId: this.voiceChannel.id,
      guildId: this.guild.id,
      adapterCreator: this.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
      debug: true,
    });

    this.connection.subscribe(this.player);
    this._bindConnectionEvents();

    try {
      await entersState(this.connection, VoiceConnectionStatus.Ready, 15_000);
      logInfo(`Voice:${this.guild.id}`, 'VoiceConnection is Ready!');
      this._setupReceiver();
      await this.gemini.connect();
      this.checkEmptyChannel();
    } catch (err) {
      logError(`Voice:${this.guild.id}`, `Failed to start voice session: ${err.message}`);
      this.destroy('Start failed');
      throw err;
    }
  }

  _bindConnectionEvents() {
    this.connection.on('stateChange', (oldState, newState) => {
      logInfo(`Voice:${this.guild.id}`, `Connection: ${oldState.status} -> ${newState.status}`);
    });

    this.connection.on('debug', (message) => {
      logInfo(`VoiceDebug:${this.guild.id}`, message);
    });

    this.connection.on(VoiceConnectionStatus.Disconnected, async () => {
      if (this.destroyed) return;
      logWarn(`Voice:${this.guild.id}`, 'VoiceConnection disconnected, attempting recovery...');
      try {
        await Promise.race([
          entersState(this.connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(this.connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
        this.reconnectAttempts = 0;
        logInfo(`Voice:${this.guild.id}`, 'VoiceConnection recovered.');
      } catch {
        // Exponential backoff rejoin (1s, 2s, 4s, ..., max 15s)
        const delay = Math.min(15_000, 1000 * Math.pow(2, this.reconnectAttempts));
        this.reconnectAttempts += 1;
        logWarn(`Voice:${this.guild.id}`, `Rejoining voice channel in ${delay}ms (attempt #${this.reconnectAttempts})...`);
        setTimeout(() => {
          if (this.destroyed || !this.connection) return;
          try {
            this.connection.rejoin();
          } catch {
            this.destroy('Discord voice connection lost');
          }
        }, delay);
      }
    });

    this.connection.on('error', (err) => {
      logError(`Voice:${this.guild.id}`, 'VoiceConnection error:', err.message);
    });
  }

  _setupReceiver() {
    const receiver = this.connection.receiver;
    receiver.speaking.on('start', (userId) => {
      if (this.destroyed) return;
      if (this.subscriptions.has(userId)) return;

      logInfo(`Voice:${this.guild.id}`, `User ${userId} started speaking (subscribing Opus stream).`);

      const opusStream = receiver.subscribe(userId, {
        end: {
          behavior: EndBehaviorType.AfterSilence,
          duration: 500,
        },
      });

      const decoder = new prism.opus.Decoder({
        rate: 48000,
        channels: 2,
        frameSize: 960,
      });

      const cleanupSub = () => {
        if (this.subscriptions.has(userId)) {
          logInfo(`Voice:${this.guild.id}`, `User ${userId} stopped speaking (stream closed).`);
          this.subscriptions.delete(userId);
          if (this.speakerGate.activeSpeakerId === userId) {
            this.speakerGate.reset();
            this.gemini.sendAudioStreamEnd();
          }
        }
        try {
          opusStream.destroy();
        } catch {
          // ignore
        }
        try {
          decoder.destroy();
        } catch {
          // ignore
        }
      };

      this.subscriptions.set(userId, { opusStream, decoder });

      opusStream.pipe(decoder);

      decoder.on('data', (pcm48kStereo) => {
        if (this.destroyed) return;
        const pcm16kMono = downsample48kStereoTo16kMono(pcm48kStereo);
        if (pcm16kMono.length === 0) return;

        const { accept, isSpeech, db, speakerChanged, streamEnded } = this.speakerGate.evaluate(userId, pcm16kMono);
        if (streamEnded) {
          this.gemini.sendAudioStreamEnd();
        }
        if (!accept) return;

        if (speakerChanged) {
          logInfo(`Voice:${this.guild.id}`, `Speaker lock acquired by ${userId} (${db.toFixed(1)} dBFS).`);
        }

        // Instant client-side barge-in when user interrupts bot speech
        if (isSpeech && this.player.state.status === AudioPlayerStatus.Playing) {
          logInfo(`Voice:${this.guild.id}`, `Barge-In (client VAD): user ${userId} interrupted bot playback.`);
          this.interruptPlayback();
        }

        this.gemini.sendAudio(pcm16kMono);
      });

      opusStream.on('end', cleanupSub);
      opusStream.on('close', cleanupSub);
      opusStream.on('error', (err) => {
        logWarn(`Voice:${this.guild.id}`, `Opus stream error (${userId}): ${err.message}`);
        cleanupSub();
      });
      decoder.on('error', (err) => {
        logWarn(`Voice:${this.guild.id}`, `Opus decoder error (${userId}): ${err.message}`);
        cleanupSub();
      });
    });
  }

  /**
   * Check if voice channel has any non-bot human members; schedule auto-disconnect if empty.
   */
  checkEmptyChannel() {
    if (this.destroyed || !this.voiceChannel) return;

    const humanCount = this.voiceChannel.members.filter((m) => !m.user.bot).size;
    const timeoutSec = this.config.voiceSettings?.autoDisconnectEmptySeconds ?? 60;

    if (humanCount === 0) {
      if (!this.emptyTimer && timeoutSec > 0) {
        this.emptyTimer = setTimeout(async () => {
          if (this.destroyed) return;
          await this._sendTranscriptNotice(
            `👋 Voice channel kosong selama ${timeoutSec} detik. Bot otomatis keluar untuk menghemat kuota.`
          );
          this.destroy('Auto-disconnect: channel empty');
        }, timeoutSec * 1000);
      }
    } else if (this.emptyTimer) {
      clearTimeout(this.emptyTimer);
      this.emptyTimer = null;
    }
  }

  /**
   * Apply hot-reloaded configuration to this active session.
   * @param {object} newConfig
   */
  applyConfig(newConfig) {
    this.config = newConfig;
    this.gemini.config = newConfig;
    this.speakerGate.configure({
      thresholdDb: newConfig.voiceSettings?.vadSilenceThresholdDb ?? -45,
      tailDurationMs: newConfig.voiceSettings?.vadSilenceDurationMs ?? 500,
    });
  }

  /**
   * Get status metrics for `/status`.
   */
  getStatus() {
    const durationSec = this.gemini.startedAt
      ? Math.floor((Date.now() - this.gemini.startedAt) / 1000)
      : 0;

    return {
      channelName: this.voiceChannel.name,
      activeKey: this.gemini.activeKey,
      activeModel: this.gemini.activeModel,
      isFallbackModel: this.gemini.isFallbackModel,
      personaName: this.gemini.personaName,
      activationMode: this.gemini.activationMode,
      durationSec,
    };
  }

  /**
   * Cleanly tear down VoiceConnection, audio streams, and Gemini Live session.
   * @param {string} [reason]
   */
  destroy(reason = 'Leave requested') {
    if (this.destroyed) return;
    this.destroyed = true;
    logInfo(`Voice:${this.guild.id}`, `Destroying session (${reason})`);

    if (this.emptyTimer) {
      clearTimeout(this.emptyTimer);
      this.emptyTimer = null;
    }

    for (const [, sub] of this.subscriptions) {
      try {
        sub.opusStream.destroy();
      } catch {
        // ignore
      }
      try {
        sub.decoder.destroy();
      } catch {
        // ignore
      }
    }
    this.subscriptions.clear();

    this.interruptPlayback();
    this.gemini.disconnect();

    if (this.connection) {
      try {
        this.connection.destroy();
      } catch {
        // ignore
      }
      this.connection = null;
    }

    this.onCleanup?.(this.guild.id);
  }
}
