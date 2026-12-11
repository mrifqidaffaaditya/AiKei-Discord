import { GoogleGenAI } from '@google/genai';

/**
 * Generate a text reply when the bot is @mentioned in a text channel
 * while not in a voice channel (FR-6: Text Chat Fallback).
 * Uses the same KeyPoolManager with automatic round-robin & failover.
 *
 * @param {import('./key-pool.js').KeyPoolManager} keyPool
 * @param {object} config
 * @param {string} userMessage
 * @param {string} personaPrompt
 * @returns {Promise<{ text: string, keyLabel: string, keyMasked: string, model: string }>}
 */
export async function generateTextFallbackReply(keyPool, config, userMessage, personaPrompt) {
  const model = config.models.textFallback || 'gemini-flash-lite-latest';
  const maxAttempts = Math.max(1, keyPool.size);
  let lastError = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const keyEntry = keyPool.acquireKey(model);
    if (!keyEntry) {
      break;
    }

    try {
      const ai = new GoogleGenAI({ apiKey: keyEntry.key });
      const response = await ai.models.generateContent({
        model,
        contents: userMessage,
        config: {
          systemInstruction: personaPrompt || config.defaultPersona,
        },
      });

      const text = response?.text?.trim() || 'Maaf, aku tidak bisa menghasilkan respons saat ini.';
      return {
        text,
        keyLabel: keyEntry.label,
        keyMasked: keyEntry.masked,
        model,
      };
    } catch (err) {
      lastError = err;
      keyPool.reportError(keyEntry.index, model, err);
    }
  }

  const remainingMs = keyPool.getEarliestCooldownRemainingMs(model);
  if (remainingMs !== null && remainingMs > 0) {
    const sec = Math.ceil(remainingMs / 1000);
    throw new Error(`Semua API key sedang dalam cooldown untuk model teks. Coba lagi dalam ~${sec} detik.`);
  }
  throw lastError || new Error('Tidak ada API key Gemini yang valid.');
}
