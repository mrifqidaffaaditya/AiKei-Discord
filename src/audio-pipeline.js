/**
 * Lightweight PCM Audio Pipeline for Discord <-> Gemini Live API
 * - Input:  Discord 48kHz Stereo 16-bit LE -> 16kHz Mono 16-bit LE
 * - Output: Gemini 24kHz Mono 16-bit LE  -> 48kHz Stereo 16-bit LE
 * - Client-side VAD (dBFS threshold + tail buffer) & Speaker Lock
 */

/**
 * Calculate RMS level in dBFS for 16-bit signed LE PCM buffer.
 * @param {Buffer} pcmBuffer
 * @returns {number} dBFS value in [-100, 0]
 */
export function calculateRmsDb(pcmBuffer) {
  const sampleCount = Math.floor(pcmBuffer.length / 2);
  if (sampleCount === 0) return -100;

  let sumSquares = 0;
  for (let i = 0; i < sampleCount * 2; i += 2) {
    const sample = pcmBuffer.readInt16LE(i);
    sumSquares += sample * sample;
  }

  const rms = Math.sqrt(sumSquares / sampleCount) / 32768;
  if (rms <= 1e-5) return -100;
  return 20 * Math.log10(rms);
}

/**
 * Downsample 48kHz Stereo 16-bit LE PCM to 16kHz Mono 16-bit LE PCM.
 * Uses a 3-sample box filter (exact 3:1 ratio) to avoid aliasing with minimal CPU.
 * @param {Buffer} pcm48kStereo
 * @returns {Buffer}
 */
export function downsample48kStereoTo16kMono(pcm48kStereo) {
  // Each 48kHz stereo frame is 4 bytes (L16 + R16). 3 frames = 12 bytes -> 1 mono sample (2 bytes).
  const outSamples = Math.floor(pcm48kStereo.length / 12);
  if (outSamples <= 0) return Buffer.alloc(0);

  const out = Buffer.allocUnsafe(outSamples * 2);
  for (let i = 0; i < outSamples; i++) {
    const base = i * 12;
    const s0 = (pcm48kStereo.readInt16LE(base) + pcm48kStereo.readInt16LE(base + 2)) * 0.5;
    const s1 = (pcm48kStereo.readInt16LE(base + 4) + pcm48kStereo.readInt16LE(base + 6)) * 0.5;
    const s2 = (pcm48kStereo.readInt16LE(base + 8) + pcm48kStereo.readInt16LE(base + 10)) * 0.5;
    const avg = Math.max(-32768, Math.min(32767, Math.round((s0 + s1 + s2) / 3)));
    out.writeInt16LE(avg, i * 2);
  }
  return out;
}

/**
 * Upsample 24kHz Mono 16-bit LE PCM to 48kHz Stereo 16-bit LE PCM.
 * Uses linear interpolation (exact 1:2 ratio) and duplicates mono to L+R channels.
 * @param {Buffer} pcm24kMono
 * @returns {Buffer}
 */
export function upsample24kMonoTo48kStereo(pcm24kMono) {
  const inSamples = Math.floor(pcm24kMono.length / 2);
  if (inSamples <= 0) return Buffer.alloc(0);

  // Each input sample produces 2 stereo frames = 8 bytes
  const out = Buffer.allocUnsafe(inSamples * 8);
  for (let i = 0; i < inSamples; i++) {
    const curr = pcm24kMono.readInt16LE(i * 2);
    const next = i + 1 < inSamples ? pcm24kMono.readInt16LE((i + 1) * 2) : curr;
    const mid = Math.round((curr + next) * 0.5);

    const outOffset = i * 8;
    // Frame 0: L = curr, R = curr
    out.writeInt16LE(curr, outOffset);
    out.writeInt16LE(curr, outOffset + 2);
    // Frame 1: L = mid, R = mid
    out.writeInt16LE(mid, outOffset + 4);
    out.writeInt16LE(mid, outOffset + 6);
  }
  return out;
}

/**
 * Generate a short 2-tone chime in 48kHz Stereo 16-bit LE PCM for local audio alerts
 * (e.g., when all API keys are temporarily in cooldown).
 * @returns {Buffer}
 */
export function generateCooldownChime48kStereo() {
  const sampleRate = 48000;
  const durationSec = 0.45;
  const totalSamples = Math.floor(sampleRate * durationSec);
  const out = Buffer.allocUnsafe(totalSamples * 4);

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const freq = t < 0.2 ? 523.25 : 392.0; // C5 -> G4 gentle descending notice
    const env = Math.sin(Math.PI * ((t < 0.2 ? t / 0.2 : (t - 0.2) / 0.25)));
    const val = Math.round(Math.sin(2 * Math.PI * freq * t) * env * 6000);
    out.writeInt16LE(val, i * 4);
    out.writeInt16LE(val, i * 4 + 2);
  }
  return out;
}

/**
 * Client-side VAD + Speaker Lock Gate.
 * Prevents dead-air token waste and multi-speaker audio collision.
 */
export class SpeakerGate {
  /**
   * @param {{ thresholdDb?: number, tailDurationMs?: number, nowFn?: () => number }} [options]
   */
  constructor(options = {}) {
    this.thresholdDb = options.thresholdDb ?? -45;
    this.tailDurationMs = options.tailDurationMs ?? 500;
    this.nowFn = options.nowFn || (() => Date.now());
    this.activeSpeakerId = null;
    this.lastVoiceAt = 0;
  }

  /**
   * Update VAD configuration on hot-reload.
   * @param {{ thresholdDb?: number, tailDurationMs?: number }} options
   */
  configure(options = {}) {
    if (typeof options.thresholdDb === 'number') {
      this.thresholdDb = options.thresholdDb;
    }
    if (typeof options.tailDurationMs === 'number') {
      this.tailDurationMs = options.tailDurationMs;
    }
  }

  reset() {
    this.activeSpeakerId = null;
    this.lastVoiceAt = 0;
  }

  /**
   * Evaluate whether an incoming 16kHz mono PCM chunk from `userId` should be forwarded.
   * @param {string} userId
   * @param {Buffer} pcm16kMono
   * @returns {{ accept: boolean, isSpeech: boolean, db: number, speakerChanged: boolean }}
   */
  evaluate(userId, pcm16kMono) {
    const now = this.nowFn();
    const db = calculateRmsDb(pcm16kMono);
    const isSpeech = db >= this.thresholdDb;
    const lockExpired = this.activeSpeakerId !== null && now - this.lastVoiceAt > this.tailDurationMs;
    let streamEnded = false;

    if (lockExpired) {
      this.activeSpeakerId = null;
      streamEnded = true;
    }

    if (isSpeech) {
      if (this.activeSpeakerId === null || this.activeSpeakerId === userId) {
        const speakerChanged = this.activeSpeakerId !== userId;
        this.activeSpeakerId = userId;
        this.lastVoiceAt = now;
        return { accept: true, isSpeech: true, db, speakerChanged, streamEnded: false };
      }
      // Another user is actively speaking within their lock window
      return { accept: false, isSpeech: true, db, speakerChanged: false, streamEnded };
    }

    // Silence / below threshold: allow tail buffer only for the active speaker
    if (this.activeSpeakerId === userId && now - this.lastVoiceAt <= this.tailDurationMs) {
      return { accept: true, isSpeech: false, db, speakerChanged: false, streamEnded: false };
    }

    return { accept: false, isSpeech: false, db, speakerChanged: false, streamEnded };
  }
}
