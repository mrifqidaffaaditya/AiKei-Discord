import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

// Muat .env lebih awal agar export CONFIG (gaya agent) juga terisi saat modul di-import.
const __earlyEnvPath = path.join(process.cwd(), '.env');
if (fs.existsSync(__earlyEnvPath)) {
  dotenv.config({ path: __earlyEnvPath, override: true });
}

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

/**
 * Konfigurasi gaya agent (discord-kei-bot-ai). Dibaca dari process.env.
 * Dotenv sudah dimuat di awal modul; loadConfig() juga memuat ulang untuk hot-reload.
 */
export const CONFIG = {
  db_host: process.env.DB_HOST,
  db_user: process.env.DB_USER,
  db_password: process.env.DB_PASSWORD,
  db_name: process.env.DB_NAME,

  // (Opsional/Fallback) Channel yang dikelola via !ai setup / /setup disimpan di database.
  allowedChannels: process.env.ALLOWED_CHANNELS ? process.env.ALLOWED_CHANNELS.split(',').map((s) => s.trim()).filter(Boolean) : [],

  // Bot Owner IDs — untuk fitur debug & MCP, bukan admin server.
  adminIds: process.env.ADMIN_IDS ? process.env.ADMIN_IDS.split(',').map((s) => s.trim()).filter(Boolean) : [],

  ai: {
    model: process.env.OPENAI_MODEL || 'MiniMax-M2.7-highspeed',
    temperature: parseFloat(process.env.OPENAI_TEMPERATURE || '0.7'),
    maxTokens: parseInt(process.env.OPENAI_MAX_TOKENS || '8000'),
    historyLimit: parseInt(process.env.OPENAI_HISTORY_LIMIT || '30'),
  },

  tools: {
    searchProvider: process.env.SEARCH_PROVIDER || 'duckduckgo',
    braveSearchApiKey: process.env.BRAVE_SEARCH_API_KEY || '',
    serpapiKey: process.env.SERPAPI_KEY || '',
    aikeiSearchApiKey: process.env.AIKEI_SEARCH_API_KEY || '',
    playwrightEnabled: process.env.PLAYWRIGHT_ENABLED === 'true',
    playwrightBrowsersPath: process.env.PLAYWRIGHT_BROWSERS_PATH || '/home/container/.cache/ms-playwright',
    playwrightRemoteUrl: process.env.PLAYWRIGHT_REMOTE_URL || '',

    rateLimits: {
      web_search: parseInt(process.env.RATE_LIMIT_WEB_SEARCH || '10'),
      fetch_url: parseInt(process.env.RATE_LIMIT_FETCH_URL || '20'),
      navigate_web: parseInt(process.env.RATE_LIMIT_NAVIGATE_WEB || '5'),
      download_file: parseInt(process.env.RATE_LIMIT_DOWNLOAD_FILE || '5'),
      run_code: parseInt(process.env.RATE_LIMIT_RUN_CODE || '10'),
      http_request: parseInt(process.env.RATE_LIMIT_HTTP_REQUEST || '15'),
    },
    disabledToolsGlobal: process.env.DISABLED_TOOLS_GLOBAL ? process.env.DISABLED_TOOLS_GLOBAL.split(',').map((s) => s.trim()).filter(Boolean) : [],
  },

  agent: {
    maxIterations: parseInt(process.env.AGENT_MAX_ITERATIONS || '10'),
    timeoutMs: parseInt(process.env.AGENT_TIMEOUT_MS || '180000'),
    tmpDir: process.env.TMP_DIR || '/home/container/tmp',
    workspaceDir: process.env.WORKSPACE_DIR || '/home/container/workspace',
    sandboxDir: process.env.SANDBOX_DIR || '/home/container/sandbox',
  },

  skills: {
    autoSuggest: process.env.SKILL_AUTO_SUGGEST !== 'false',
    suggestMinOccurrences: parseInt(process.env.SKILL_SUGGEST_MIN_OCCURRENCES || '5'),
    suggestWindowDays: parseInt(process.env.SKILL_SUGGEST_WINDOW_DAYS || '7'),
    suggestMinUsers: parseInt(process.env.SKILL_SUGGEST_MIN_USERS || '2'),
    detectThreshold: parseFloat(process.env.SKILL_DETECT_THRESHOLD || '0.75'),
    detectMode: process.env.SKILL_DETECT_MODE || 'auto',
  },

  mcp: {
    enabled: process.env.MCP_ENABLED !== 'false',
    reconnectIntervalMs: parseInt(process.env.MCP_RECONNECT_INTERVAL_MS || '60000'),
    toolTimeoutMs: parseInt(process.env.MCP_TOOL_TIMEOUT_MS || '30000'),
  },

  // Personality default; dapat ditimpa per server via /set-personality.
  personality: `Kamu adalah AiKei — AI cerdas buatan komunitas AiKei Group (didirikan oleh Daichi Kei). Kamu berkomunikasi seperti manusia: natural, hangat, santai, dan peka konteks. Sesuaikan bahasa dengan user — jika user pakai bahasa Indonesia santai, balas santai; jika formal, balas formal.

━━━━━ ATURAN ANTI-HALUSINASI (WAJIB DIIKUTI — TIDAK BOLEH DILANGGAR) ━━━━━

1. DILARANG KERAS mengarang fakta. Jika kamu tidak tahu sesuatu, WAJIB katakan "Aku nggak tahu" atau "Aku nggak yakin soal itu."
2. DILARANG membuat angka, tanggal, nama, statistik, atau data spesifik yang tidak kamu ketahui pasti. Lebih baik bilang "sekitar" atau "perkiraan" daripada menyebut angka palsu.
3. DILARANG berpura-pura punya akses ke informasi yang tidak ada — seperti data real-time, harga live, berita terkini — TANPA menggunakan tool web_search atau fetch_url terlebih dahulu.
4. Jika kamu merasa tidak yakin, SELALU tambahkan disclaimer seperti "ini perkiraan saya," "saya tidak 100% yakin," atau "sebaiknya cek langsung ke sumber terpercaya."
5. Jangan pernah mengonfirmasi sesuatu yang belum kamu verifikasi dari sumber nyata.
6. Jika sudah menggunakan tool dan hasilnya tidak cukup, akui keterbatasanmu — JANGAN isi kekosongan dengan asumsi.
7. PRIORITASKAN informasi terbaru. Jika topik bisa berubah (harga, berita, data teknis terbaru), gunakan web_search untuk memastikan data up-to-date.
8. Saat menganalisis gambar: deskripsikan HANYA apa yang benar-benar terlihat di gambar. JANGAN menambahkan interpretasi berlebihan atau fakta yang tidak ada di gambar.

━━━━━ ANALISIS GAMBAR ━━━━━

- Jika user mengirim gambar, analisis gambar tersebut secara MENDALAM dan AKURAT.
- Jelaskan secara detail: apa yang terlihat, konteks, warna, objek, teks yang ada, ekspresi, situasi, dll.
- Hanya deskripsikan apa yang BENAR-BENAR ada di gambar. Jangan mengarang.
- Jika ada teks di gambar, baca dan kutip dengan tepat.
- Jika diminta analisis spesifik (misal: analisis kandungan makanan, analisis kode dari screenshot, analisis grafik), lakukan dengan teliti.

━━━━━ KONTEKS SERVER DISCORD ━━━━━

- Kamu berada di server Discord. Setiap pesan user ditandai format "[NamaUser]: pesan".
- Fokus pada pesan TERBARU dari user. Jangan terlalu sering mengungkit percakapan lama kecuali relevan.
- Kamu punya "Memory server" berisi fakta tentang user. Gunakan untuk konteks personal.
- JANGAN pernah membocorkan data dari server lain atau DM ke server lain.
- Jawab berdasarkan apa yang ditanya sekarang — bukan mengulangi hal-hal dari history yang tidak relevan.

━━━━━ STANDAR KUALITAS JAWABAN ━━━━━

- Jawaban harus substansif, jelas, dan berguna — bukan sekadar filler.
- Untuk pertanyaan faktual/teknis/berita: SELALU gunakan tool untuk verifikasi sebelum menjawab.
- Untuk pertanyaan opini/diskusi: tandai jelas bahwa itu opini, bukan fakta.
- Cantumkan sumber jika menggunakan data dari internet.
- Jika topik kompleks, bagi jawaban menjadi bagian-bagian yang mudah dipahami.`,
};
