import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

const DEFAULT_CONFIG = {
  rotationStrategy: 'round-robin',
  cooldownSeconds: 60,
  models: {
    primaryLive: 'gemini-3.1-flash-live-preview',
    fallbackLive: 'gemini-2.5-flash-native-audio-latest',
    textFallback: 'gemini-flash-lite-latest',
  },
  voiceSettings: {
    voiceName: 'Aoede',
    vadSilenceThresholdDb: -45,
    vadSilenceDurationMs: 500,
    enableTranscriptChannel: true,
    autoDisconnectEmptySeconds: 60,
    activationMode: 'open', // 'open' | 'mention'
    wakeWords: ['aikei', 'gemini'],
  },
  defaultPersona:
    'Kamu adalah asisten suara komunitas Discord yang ramah, responsif, berbicara bahasa Indonesia santai, dan menjawab secara ringkas.',
  personas: {
    'Asisten Santai':
      'Kamu adalah asisten suara komunitas Discord yang ramah, responsif, berbicara bahasa Indonesia santai, dan menjawab secara ringkas.',
    'Penerjemah Inggris-Indo':
      'Kamu adalah penerjemah real-time Bahasa Inggris dan Bahasa Indonesia yang akurat, natural, dan ringkas. Terjemahkan ucapan yang masuk ke bahasa lawannya tanpa basa-basi.',
    'Moderator Game':
      'Kamu adalah moderator dan co-host voice channel gaming yang enerjik, membantu koordinasi tim, menjaga suasana tetap seru, dan menjawab singkat.',
  },
  apiKeys: [],
};

/**
 * Mask an API key so only the last 4 characters are visible.
 * @param {string} key
 * @returns {string}
 */
export function maskKey(key) {
  if (!key || key.length <= 4) return '****';
  return `...${key.slice(-4)}`;
}

/**
 * Parse API keys from environment variables (`GEMINI_API_KEYS` or `GEMINI_API_KEY_1..N`).
 * @param {NodeJS.ProcessEnv} env
 * @returns {Array<{label: string, key: string, enabled: boolean}>}
 */
export function parseEnvApiKeys(env = process.env) {
  const keys = [];
  const rawList = (env.GEMINI_API_KEYS || '').trim();

  if (rawList) {
    const entries = rawList.split(',').map((s) => s.trim()).filter(Boolean);
    entries.forEach((entry, idx) => {
      const colonIdx = entry.indexOf(':');
      if (colonIdx > 0 && !entry.startsWith('AIza')) {
        const label = entry.slice(0, colonIdx).trim();
        const key = entry.slice(colonIdx + 1).trim();
        if (key) keys.push({ label: label || `Key-${idx + 1}`, key, enabled: true });
      } else {
        keys.push({ label: `Project-${idx + 1}`, key: entry, enabled: true });
      }
    });
    return keys;
  }

  // Fallback to GEMINI_API_KEY_1, GEMINI_API_KEY_2, ...
  const numbered = Object.keys(env)
    .filter((k) => /^GEMINI_API_KEY_\d+$/.test(k))
    .sort((a, b) => Number(a.split('_').pop()) - Number(b.split('_').pop()));

  for (const envName of numbered) {
    const val = (env[envName] || '').trim();
    if (val) {
      const num = envName.split('_').pop();
      keys.push({ label: `Project-${num}`, key: val, enabled: true });
    }
  }

  return keys;
}

/**
 * Load configuration from `.env` and `config.json`.
 * @param {string} rootDir
 */
export function loadConfig(rootDir = process.cwd()) {
  const envPath = path.join(rootDir, '.env');
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, override: true });
  }

  let fileConfig = {};
  const configPath = path.join(rootDir, 'config.json');
  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, 'utf8');
    fileConfig = JSON.parse(raw);
  }

  const envKeys = parseEnvApiKeys(process.env);
  const fileKeys = Array.isArray(fileConfig.apiKeys) ? fileConfig.apiKeys : [];
  // Prefer .env keys; merge with config.json keys if .env has none
  const apiKeys = envKeys.length > 0 ? envKeys : fileKeys.filter((k) => k?.key && k.enabled !== false);

  const wakeWordsEnv = (process.env.WAKE_WORDS || '')
    .split(',')
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean);

  return {
    discord: {
      token: process.env.DISCORD_TOKEN || '',
      clientId: process.env.DISCORD_CLIENT_ID || '',
      guildId: process.env.DISCORD_GUILD_ID || '',
      transcriptChannelId: process.env.TRANSCRIPT_CHANNEL_ID || '',
      commandPrefix: (process.env.COMMAND_PREFIX || fileConfig.commandPrefix || 'ak').trim().toLowerCase(),
    },
    rotationStrategy: fileConfig.rotationStrategy || DEFAULT_CONFIG.rotationStrategy,
    cooldownSeconds: Number(fileConfig.cooldownSeconds ?? DEFAULT_CONFIG.cooldownSeconds),
    models: {
      primaryLive:
        process.env.GEMINI_PRIMARY_LIVE_MODEL ||
        fileConfig.models?.primaryLive ||
        DEFAULT_CONFIG.models.primaryLive,
      fallbackLive:
        process.env.GEMINI_FALLBACK_LIVE_MODEL ||
        fileConfig.models?.fallbackLive ||
        DEFAULT_CONFIG.models.fallbackLive,
      textFallback:
        process.env.GEMINI_TEXT_FALLBACK_MODEL ||
        fileConfig.models?.textFallback ||
        DEFAULT_CONFIG.models.textFallback,
    },
    voiceSettings: {
      ...DEFAULT_CONFIG.voiceSettings,
      ...(fileConfig.voiceSettings || {}),
      wakeWords:
        wakeWordsEnv.length > 0
          ? wakeWordsEnv
          : fileConfig.voiceSettings?.wakeWords || DEFAULT_CONFIG.voiceSettings.wakeWords,
    },
    defaultPersona: fileConfig.defaultPersona || DEFAULT_CONFIG.defaultPersona,
    personas: {
      ...DEFAULT_CONFIG.personas,
      ...(fileConfig.personas || {}),
    },
    apiKeys,
  };
}
