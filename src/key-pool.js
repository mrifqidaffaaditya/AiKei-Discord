import { maskKey } from './config.js';

export const KeyStatus = {
  READY: 'READY',
  COOLDOWN: 'COOLDOWN',
  INVALID: 'INVALID',
};

/**
 * Classifies an error from Gemini API into rate-limit/transient vs invalid-key vs other.
 * @param {unknown} err
 * @returns {'RATE_LIMIT' | 'TRANSIENT' | 'INVALID_KEY' | 'OTHER'}
 */
export function classifyApiError(err) {
  const status = err?.status ?? err?.code ?? err?.error?.code;
  const msg = String(err?.message || err?.reason || err || '').toLowerCase();

  if (
    status === 429 ||
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('resource exhausted') ||
    msg.includes('quota') ||
    msg.includes('rate limit')
  ) {
    return 'RATE_LIMIT';
  }

  if (
    status === 401 ||
    status === 403 ||
    msg.includes('api key not valid') ||
    msg.includes('api_key_invalid') ||
    msg.includes('invalid api key') ||
    msg.includes('permission_denied') ||
    msg.includes('unauthenticated')
  ) {
    return 'INVALID_KEY';
  }

  if (
    status === 503 ||
    status === 500 ||
    status === 502 ||
    status === 504 ||
    msg.includes('503') ||
    msg.includes('unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('deadline_exceeded')
  ) {
    return 'TRANSIENT';
  }

  return 'OTHER';
}

/**
 * Multi-Key Round-Robin & Automatic Fallback Pool Manager.
 * Tracks per-model cooldowns so Model Fallback Cascade works seamlessly when
 * all keys hit rate limits on the primary model.
 */
export class KeyPoolManager {
  /**
   * @param {Array<{label: string, key: string, enabled?: boolean}>} apiKeys
   * @param {{ cooldownSeconds?: number, nowFn?: () => number }} [options]
   */
  constructor(apiKeys = [], options = {}) {
    this.cooldownMs = (options.cooldownSeconds ?? 60) * 1000;
    this.nowFn = options.nowFn || (() => Date.now());
    this.cursor = 0;
    this.entries = [];
    this.reload(apiKeys, options.cooldownSeconds);
  }

  /**
   * Reload keys while preserving round-robin fairness.
   * @param {Array<{label: string, key: string, enabled?: boolean}>} apiKeys
   * @param {number} [cooldownSeconds]
   */
  reload(apiKeys = [], cooldownSeconds) {
    if (typeof cooldownSeconds === 'number' && cooldownSeconds > 0) {
      this.cooldownMs = cooldownSeconds * 1000;
    }

    const enabled = apiKeys.filter((k) => k?.key && k.enabled !== false);
    this.entries = enabled.map((item, idx) => ({
      index: idx,
      label: item.label || `Project-${idx + 1}`,
      key: item.key,
      masked: maskKey(item.key),
      invalid: false,
      invalidReason: null,
      /** @type {Map<string, number>} model -> cooldownUntil timestamp */
      cooldowns: new Map(),
      lastError: null,
      totalUses: 0,
      totalFailures: 0,
    }));

    if (this.entries.length === 0) {
      this.cursor = 0;
    } else {
      this.cursor = this.cursor % this.entries.length;
    }
  }

  get size() {
    return this.entries.length;
  }

  /**
   * Get effective status of an entry for a given model.
   * @param {number} index
   * @param {string} model
   * @returns {'READY' | 'COOLDOWN' | 'INVALID'}
   */
  getKeyStatus(index, model = 'default') {
    const entry = this.entries[index];
    if (!entry) return KeyStatus.INVALID;
    if (entry.invalid) return KeyStatus.INVALID;

    const until = entry.cooldowns.get(model) || 0;
    if (until > this.nowFn()) {
      return KeyStatus.COOLDOWN;
    }
    if (until > 0) {
      entry.cooldowns.delete(model);
    }
    return KeyStatus.READY;
  }

  /**
   * Acquire the next healthy key in round-robin order for the specified model.
   * @param {string} [model='default']
   * @param {Set<number>} [excludeIndices]
   * @returns {{ index: number, label: string, key: string, masked: string } | null}
   */
  acquireKey(model = 'default', excludeIndices = new Set()) {
    const n = this.entries.length;
    if (n === 0) return null;

    for (let offset = 0; offset < n; offset++) {
      const idx = (this.cursor + offset) % n;
      if (excludeIndices.has(idx)) continue;
      if (this.getKeyStatus(idx, model) === KeyStatus.READY) {
        this.cursor = (idx + 1) % n;
        const entry = this.entries[idx];
        entry.totalUses += 1;
        return {
          index: entry.index,
          label: entry.label,
          key: entry.key,
          masked: entry.masked,
        };
      }
    }

    return null;
  }

  /**
   * Acquire a key + model, cascading to `fallbackModel` if all keys are in cooldown on `primaryModel`.
   * @param {string} primaryModel
   * @param {string} [fallbackModel]
   * @returns {{ keyEntry: { index: number, label: string, key: string, masked: string }, model: string, isFallbackModel: boolean } | null}
   */
  acquireWithCascade(primaryModel, fallbackModel) {
    const primaryKey = this.acquireKey(primaryModel);
    if (primaryKey) {
      return { keyEntry: primaryKey, model: primaryModel, isFallbackModel: false };
    }

    if (fallbackModel && fallbackModel !== primaryModel) {
      const fallbackKey = this.acquireKey(fallbackModel);
      if (fallbackKey) {
        return { keyEntry: fallbackKey, model: fallbackModel, isFallbackModel: true };
      }
    }

    return null;
  }

  /**
   * Put a key into cooldown for a specific model (e.g., on 429 / 503).
   * @param {number} index
   * @param {string} model
   * @param {string} [reason]
   */
  markCooldown(index, model = 'default', reason = 'Rate limit / transient error') {
    const entry = this.entries[index];
    if (!entry || entry.invalid) return;

    entry.cooldowns.set(model, this.nowFn() + this.cooldownMs);
    entry.lastError = reason;
    entry.totalFailures += 1;
  }

  /**
   * Permanently mark a key invalid until next reload.
   * @param {number} index
   * @param {string} [reason]
   */
  markInvalid(index, reason = 'Invalid API key') {
    const entry = this.entries[index];
    if (!entry) return;

    entry.invalid = true;
    entry.invalidReason = reason;
    entry.lastError = reason;
    entry.totalFailures += 1;
    console.warn(`[KeyPool] Key #${index + 1} (${entry.label} ${entry.masked}) marked INVALID: ${reason}`);
  }

  /**
   * Report an error for a key+model and update its state accordingly.
   * @param {number} index
   * @param {string} model
   * @param {unknown} err
   * @returns {'RATE_LIMIT' | 'TRANSIENT' | 'INVALID_KEY' | 'OTHER'}
   */
  reportError(index, model, err) {
    const kind = classifyApiError(err);
    const reason = err?.message || String(err);

    if (kind === 'INVALID_KEY') {
      this.markInvalid(index, reason);
    } else if (kind === 'RATE_LIMIT' || kind === 'TRANSIENT') {
      this.markCooldown(index, model, reason);
    } else {
      // Unknown error: apply short cooldown or record failure
      this.markCooldown(index, model, reason);
    }

    return kind;
  }

  /**
   * Earliest remaining positive cooldown in ms across all non-invalid keys for a model.
   * Returns null when no non-invalid key has an active positive cooldown.
   * @param {string} [model='default']
   * @returns {number | null}
   */
  getEarliestCooldownRemainingMs(model = 'default') {
    const now = this.nowFn();
    let minRemaining = null;

    for (const entry of this.entries) {
      if (entry.invalid) continue;
      const until = entry.cooldowns.get(model) || 0;
      const rem = until - now;
      // Ready / expired / no-cooldown keys carry no positive wait; skip them instead
      // of returning 0, which would mask the smallest active cooldown from another key.
      if (rem <= 0) continue;
      if (minRemaining === null || rem < minRemaining) {
        minRemaining = rem;
      }
    }

    return minRemaining;
  }

  /**
   * Snapshot of all keys for `/status` (never exposes full key).
   * @param {string} [model='default']
   */
  getStatusSnapshot(model = 'default') {
    const now = this.nowFn();
    return this.entries.map((entry) => {
      const status = this.getKeyStatus(entry.index, model);
      const until = entry.cooldowns.get(model) || 0;
      const cooldownRemainingSec =
        status === KeyStatus.COOLDOWN ? Math.max(1, Math.ceil((until - now) / 1000)) : 0;

      return {
        index: entry.index,
        number: entry.index + 1,
        label: entry.label,
        masked: entry.masked,
        status,
        cooldownRemainingSec,
        totalUses: entry.totalUses,
        totalFailures: entry.totalFailures,
        lastError: entry.lastError,
      };
    });
  }
}
