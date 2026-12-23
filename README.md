# 🤖 AiKei Discord — Gemini Live Voice + Autonomous AI Agent

Bot Discord all-in-one berbasis **Node.js** yang menggabungkan dua mesin dalam satu proses:

1. **🎙️ Voice Assistant** — asisten suara real-time berbasis **Gemini Live API** (WebSocket Native Audio), dengan multi-key round-robin, fallback otomatis, VAD, barge-in, dan persona.
2. **🧠 Text Agent** — agen teks otonom berbasis **OpenAI-compatible API** dengan tool-calling multi-langkah, memory jangka panjang, riwayat obrolan, vision/gambar, sistem skill, klien MCP, dan penyimpanan MySQL.

Kedua modul hidup dalam satu `src/`, satu token Discord, dan satu perintah prefix terpadu. Bot tetap bisa berbicara di voice channel meskipun fitur agen teks / database sedang bermasalah.

---

## 📑 Daftar Isi

1. [Fitur Utama](#1-fitur-utama)
2. [Arsitektur dan Struktur Folder](#2-arsitektur-dan-struktur-folder)
3. [Prasyarat](#3-prasyarat)
4. [Instalasi dan Konfigurasi Awal](#4-instalasi-dan-konfigurasi-awal)
5. [Menjalankan Bot](#5-menjalankan-bot)
6. [Konfigurasi Environment Variables](#6-konfigurasi-environment-variables)
7. [Cara Berinteraksi dengan Bot](#7-cara-berinteraksi-dengan-bot)
8. [Daftar Perintah Lengkap](#8-daftar-perintah-lengkap)
9. [Sistem Skill](#9-sistem-skill)
10. [Model Context Protocol (MCP)](#10-model-context-protocol-mcp)
11. [Database MySQL](#11-database-mysql)
12. [Keamanan](#12-keamanan)
13. [Troubleshooting](#13-troubleshooting)
14. [Catatan Dependensi dan Merge](#14-catatan-dependensi-dan-merge)
15. [Pengujian](#15-pengujian)

---

## 1. Fitur Utama

### 🎙️ Voice Assistant (Gemini Live)

- **Real-time native audio full-duplex**: Opus 48 kHz → PCM 16 kHz mono untuk input, dan PCM 24 kHz mono → 48 kHz stereo untuk output, langsung via WebSocket Live API.
- **Instant barge-in (< 200 ms)**: suara bot berhenti dan buffer dikosongkan saat anggota menyela.
- **Client-side VAD + speaker lock**: audio hanya dikirim saat melewati ambang dBFS, dengan *tail buffer* 500 ms dan pengunci pembicara agar multi-user tidak bertabrakan.
- **Multi-key round-robin + fallback**: rotasi banyak API key, failover saat `429`/`503`/kuota habis dengan cooldown per-model, kaskade model fallback, dan deteksi key `INVALID` tanpa mematikan bot.
- **Session resumption & context compression**: menangani batas durasi sesi WebSocket di latar belakang.
- **Dua mode aktivasi**: `open` (VAD, merespons semua obrolan) atau `mention` (hanya wake-word / panggilan).
- **Persona dinamis**: preset atau prompt kustom, dapat diganti per server.
- **Transkrip & teks fallback**: logging transkrip opsional ke channel, serta balasan teks saat tidak berada di voice channel.

### 🧠 Text Agent (AiKei Agent)

- **Autonomous agent loop**: perencanaan & eksekusi tool-calling multi-langkah (maks. `AGENT_MAX_ITERATIONS`, timeout `AGENT_TIMEOUT_MS`).
- **8 built-in tools**: `web_search`, `fetch_url`, `navigate_web`, `download_file`, `run_code`, `file_operation`, `http_request`, `create_custom_tool`.
- **Memory cerdas**: ekstraksi fakta user otomatis ke MySQL, dikelompokkan per server dan per user.
- **Riwayat per server**: timeline obrolan bersama per guild (bukan per user), dengan batas jumlah pesan.
- **Vision**: analisis lampiran gambar (image attachments) dengan detail tinggi.
- **Reply-to**: memahami pesan yang dibalas (referenced message).
- **Sistem skill**: skill `prompt`, `workflow`, `code`, dan `persona`; deteksi trigger (substring/regex/fuzzy), saran otomatis dengan tombol **Accept/Reject**, dan instalasi dari URL JSON.
- **MCP client**: hubungkan server Model Context Protocol via `stdio` atau `sse`, dengan perintah owner untuk manajemen dan instalasi.
- **UI progres**: pesan "Memproses..." yang diperbarui dengan ikon tool, durasi, dan argumen saat agen bekerja.
- **Kontrol akses**: izin **Manage Server** untuk admin server, dan **Bot Owner** (`ADMIN_IDS`) untuk fitur MCP/debug.

---

## 2. Arsitektur dan Struktur Folder

Semua berkas runtime sudah berada di folder root `src/`. Folder `discord-kei-bot-ai/` adalah sumber agen teks asli yang disimpan hanya sebagai referensi.

```
AiKei-Discord/
├── src/
│   ├── index.js              # Entry bot: Discord client, event routing, voice + agent + interaksi
│   ├── config.js             # Dual export: loadConfig() (voice) & CONFIG (agent, dari process.env)
│   ├── commands.js           # Builder slash command voice + parser prefix `ak`
│   ├── register-commands.js  # Definisi slash command agen (25) + registrasi saat dijalankan langsung
│   ├── deploy-commands.js    # Skrip registrasi slash command manual (npm run deploy-commands)
│   ├── delete-commands.js    # Skrip hapus SEMUA slash command (npm run delete-commands)
│   ├── help.js               # Menu bantuan terpadu (HELP_CHUNKS) untuk /help, ak help, !ai help
│   │
│   │  ── Modul Voice ──────────────────────────────────────────────
│   ├── gemini-live.js        # Klien WebSocket Gemini Live (audio native, VAD, wake-word, persona)
│   ├── gemini-text.js        # Fallback teks Gemini
│   ├── voice-session.js      # Sesi voice per-guild: join/leave, koneksi @discordjs/voice
│   ├── audio-pipeline.js     # Resampling Opus/PCM, VAD, speaker gate, barge-in
│   ├── key-pool.js           # Pool API key: round-robin, cooldown, fallback model, masking
│   ├── logger.js             # Util log berwarna
│   │
│   │  ── Modul Agent Teks ──────────────────────────────────────────
│   ├── ai.js                 # Loop agen OpenAI-compatible, tool calling, vision, ekstraksi memory
│   ├── agent-commands.js     # Handler perintah agen (prefix !ai/ak dan slash)
│   ├── db.js                 # Pool MySQL + initDb() (9 tabel) + query konfigurasi per-guild
│   ├── memory.js             # CRUD memory user/server
│   ├── history.js            # Riwayat obrolan per server
│   ├── browser-setup.js      # Deteksi & instalasi Chromium/Playwright saat start
│   ├── tools/                # 8 tool built-in + rateLimit.js + ssrf.js
│   ├── skills/               # Mesin skill: detector, executor, installer, observer, suggester
│   └── mcp/                  # Klien MCP: client, registry, installer, index
│
├── test/                     # 3 berkas uji node:test (14 tes)
├── discord-kei-bot-ai/       # ⚠️ Referensi sumber asli (git repo terpisah), tidak dipakai runtime
├── .env.example              # Template konfigurasi (salin ke .env)
├── config.json               # Konfigurasi voice: model, suara, VAD, persona
├── mcp_servers.json          # Daftar server MCP (stdio/sse)
├── start.sh                  # Launcher Pterodactyl: sinkron env panel → .env, cek Chromium, node .
├── package.json
└── PRD.md                    # Dokumen produk/risiko pengembangan
```

### Alur pesan singkat

1. `index.js` menerima `MessageCreate` / `InteractionCreate`.
2. Router prefix terpadu mengenali `ak ...` (prefix utama) atau `!ai ...` (alias lama); slash command masuk lewat `InteractionCreate`.
3. Perintah voice (`join`, `leave`, `reset`, `status`, `reload`, `persona`, `mode`) ditangani `executeCommand` di `index.js` dan `voice-session.js` / `gemini-live.js`.
4. Perintah agen dan chat bebas diteruskan ke `agent-commands.js` atau `ai.js`, yang memakai `tools/`, `skills/`, `mcp/`, `memory.js`, `history.js`, dan `db.js`.
5. Inisialisasi `browser-setup`, `initDb`, `initMcp`, dan observer skill masing-masing dibungkus `try/catch` — kegagalan salah satu (mis. MySQL tidak ada) **tidak mematikan bot voice**.

---

## 3. Prasyarat

- **Node.js >= 20** (disarankan LTS; dikembangkan/diuji pada Node 24).
- **Aplikasi & bot Discord** dari [Discord Developer Portal](https://discord.com/developers/applications):
  - **Bot Token** (`DISCORD_TOKEN`).
  - **Application/Client ID** (`DISCORD_CLIENT_ID`) — wajib untuk skrip deploy/delete command.
  - **Privileged Gateway Intents** yang aktif: **Server Members? tidak wajib**, tetapi bot membutuhkan intent gateway berikut di kode:
    - `Guilds`
    - `GuildVoiceStates`
    - `GuildMessages`
    - `MessageContent` ⚠️ *(wajib dinyalakan di portal agar prefix/mention terbaca)*
    - `DirectMessages`
  - **Partials**: `Channel`, `Message`, `User`, `GuildMember`.
- **Gemini API key** (satu atau lebih) untuk fitur voice.
- **API key OpenAI-compatible** + **base URL** untuk agen teks (bisa OpenAI, MiniMax, atau penyedia lain yang kompatibel dengan `/v1/chat/completions`).
- **MySQL** *(opsional untuk voice, wajib untuk agen)*: dipakai oleh memory, history, skill, konfigurasi channel, dan konfigurasi MCP. Jika tidak tersedia, fitur agen nonaktif tetapi voice tetap berjalan.
- **(Opsional) Playwright/Chromium** untuk tool `navigate_web`. Bisa diinstal otomatis oleh `start.sh` atau manual via `npx playwright install chromium`.
- **(Opsional) Server MCP** tambahan yang dikonfigurasi di `mcp_servers.json` (mis. `npx`, `python3`, atau endpoint SSE).

---

## 4. Instalasi dan Konfigurasi Awal

### 4.1 Pasang dependensi

```bash
npm install
```

> **Catatan native module voice:** `@discordjs/opus` adalah modul native. Jika skrip instalasinya diblokir oleh kebijakan *allow scripts* (mis. npm 11 dengan persetujuan skrip), setujui atau rebuild di host:
>
> ```bash
> npm install-scripts approve @discordjs/opus
> # atau
> npm rebuild @discordjs/opus
> ```
>
> Pastikan binary Opus benar-benar ada sebelum menjalankan bot, jika tidak fitur voice akan error saat join.

### 4.2 Buat berkas environment

```bash
cp .env.example .env
```

Lalu isi `.env`. Variabel lengkap dijelaskan di [Bagian 6](#6-konfigurasi-environment-variables). Minimal:

```env
DISCORD_TOKEN=...
DISCORD_CLIENT_ID=...
GEMINI_API_KEYS=Label-1:AIza...,Label-2:AIza...
OPENAI_API_KEY=...
OPENAI_BASE_URL=https://api.openai.com/v1
DB_HOST=localhost
DB_USER=root
DB_PASSWORD=...
DB_NAME=discord_bot_ai
ADMIN_IDS=123456789012345678
```

### 4.3 Sesuaikan `config.json` (voice)

Berkas root `config.json` dibaca oleh `src/config.js` dan mengatur model Gemini, suara, VAD, persona, dan mode aktivasi. Nilai default sudah bisa dipakai tanpa perubahan. Rincian setiap field dijelaskan pada [tabel konfigurasi voice `config.json`](#6-konfigurasi-environment-variables) (Bagian 6.10).

### 4.4 Konfigurasi MCP (`mcp_servers.json`)

Berkas `mcp_servers.json` mengatur server MCP yang terhubung saat start. Contoh bawaan: `filesystem` (stdio, `enabled: true`) dan `openbrowser` (stdio via Python, `enabled: false`). Format lengkap di [Bagian 10](#10-model-context-protocol-mcp).

### 4.5 (Opsional) Chromium untuk `navigate_web`

Tool browser membutuhkan Chromium/Chrome. Opsi:

- Biarkan `start.sh` mendeteksi & menginstal otomatis, atau
- Manual:

  ```bash
  npx playwright install chromium
  ```

- Atau set path binary sistem via `CHROME_EXECUTABLE_PATH` (mis. `/usr/bin/chromium`), atau gunakan browser remote via `PLAYWRIGHT_REMOTE_URL` (CDP).
- Set `PLAYWRIGHT_ENABLED=true` agar fitur ini aktif.

### 4.6 Menjalankan via `start.sh` (Pterodactyl / panel)

`start.sh` dirancang untuk hosting Pterodactyl:

1. Memuat `.env` lokal.
2. Set `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` saat `npm install` untuk hemat kuota, lalu memeriksa/menginstal Chromium jika perlu.
3. Menyalin `.env.example` ke `.env` jika belum ada.
4. **Sinkronisasi variabel environment dari panel ke `.env`** (mis. `DISCORD_TOKEN`, `DB_*`, `OPENAI_*`, `SEARCH_PROVIDER`, `PLAYWRIGHT_*`, `MCP_ENABLED`, `CHROME_EXECUTABLE_PATH`, dll).
5. Memvalidasi `DISCORD_TOKEN` tidak kosong/belum diubah dari template.
6. Menjalankan bot dengan `node .` (yaitu `src/index.js` sesuai `main` di `package.json`).

```bash
chmod +x start.sh
./start.sh
```

---

## 5. Menjalankan Bot

Semua skrip didefinisikan di `package.json`:

| Perintah | Menjalankan | Keterangan |
|---|---|---|
| `npm start` | `node src/index.js` | Menjalankan bot (voice + agent). |
| `npm run dev` | `node --watch src/index.js` | Mode pengembangan dengan auto-restart saat berkas berubah. |
| `npm test` | `node --test test/*.test.js` | Menjalankan 14 uji unit (audio pipeline, config, key pool). |
| `npm run deploy-commands` | `node src/deploy-commands.js` | Mendaftarkan slash command secara manual. Wajib `DISCORD_TOKEN` + `DISCORD_CLIENT_ID`. Jika `DISCORD_GUILD_ID` diisi → guild (instan); kosong → global. |
| `npm run delete-commands` | `node src/delete-commands.js` | **Menghapus SEMUA command global + guild.** Lihat peringatan di bawah. |

> ⚠️ **PERINGATAN `delete-commands`:**
>
> - **Hentikan bot yang sedang berjalan terlebih dahulu.** Saat bot online, `index.js` mendaftarkan ulang slash command pada event `ready` dan saat bot masuk guild baru (`guildCreate`), sehingga command yang dihapus bisa muncul lagi.
> - Penghapusan **global** bisa memakan waktu **sampai ~1 jam** untuk propagasi di klien Discord. Penghapusan **guild** bersifat instan.
> - Skrip memakai `DISCORD_GUILD_ID` jika diisi; jika kosong, ia mencoba mendaftar dan membersihkan **semua guild** via REST (`GET /users/@me/guilds`). Jika REST tidak mengizinkan daftar guild, isi `DISCORD_GUILD_ID` untuk membersihkan satu guild tertentu.
> - `DISCORD_CLIENT_ID` opsional untuk skrip ini: jika kosong, ID diambil dari token via `GET /users/@me`.

> ℹ️ Saat berjalan normal, bot juga **otomatis mendaftarkan** slash command saat `ready` (per-guild agar langsung muncul, plus global sebagai fallback) dan pada `guildCreate`. `npm run deploy-commands` ada untuk registrasi manual/global di luar proses runtime.

### 🐳 Deployment dengan Docker (Disarankan untuk Produksi)

Tersedia image yang diperketat (`Dockerfile` multi-stage, non-root, `tini`) dan `docker-compose.yml`. Penjelasan lengkap, perintah `docker run` hardened, dan setiap flag keamanan ada di **[`DOCKER.md`](DOCKER.md)**.

**Env tetap diambil dari berkas `.env` di host — tidak ada rahasia yang di-bake ke image.** `.env` ada di `.dockerignore` dan tidak pernah di-`COPY`; saat run ia disuntikkan lewat `env_file` / `--env-file` dan juga di-mount **read-only** ke `/home/container/.env` (path yang dibaca loader dotenv; selaras dengan `TMP_DIR`/`WORKSPACE_DIR`/`SANDBOX_DIR` di `.env.example`).

Jalankan cepat dengan Compose:

```bash
cp .env.example .env   # isi DISCORD_TOKEN, GEMINI_API_KEYS, OPENAI_*, DB_*, ADMIN_IDS, ...
chmod 600 .env
docker compose up -d --build
docker compose logs -f
```

Build manual (opsional `WITH_PYTHON=true` untuk tool `run_code` Python; default tanpa interpreter Python):

```bash
docker build -t aikei-discord:hardened .
docker build --build-arg WITH_PYTHON=true -t aikei-discord:hardened .
```

**Rekomendasi keamanan yang sudah diterapkan image/Compose:**

- User non-root (`node`, uid 1000), init `tini`, tanpa port inbound (koneksi keluar saja ke Discord/gateway suara, API, MySQL, MCP).
- Root filesystem `read-only`; direktori tulis (`tmp`, `workspace`, `sandbox`, `.cache`) memakai tmpfs `noexec,nosuid`.
- `cap_drop: ALL`, `no-new-privileges`, batas `pids_limit` / `mem_limit` / `cpus`, rotasi log `json-file`, `stop_grace_period`.
- Tool berbahaya (`run_code`, `create_custom_tool`, `file_operation`, `download_file`, `http_request`, `navigate_web`, `mcp__*`, skill `code/workflow/mcp_wrapper`) dibatasi ke **Bot Owner / Admin Server** — lihat bagian "Kebijakan Izin & Hardening Produksi" dan `DOCKER.md`.
- Server MCP `filesystem` nonaktif default; env subprocess MCP di-allowlist sehingga rahasia inti tidak diwariskan ke proses pihak ketiga.

**Rekomendasi lanjutan untuk deploy publik:** batasi egress jaringan (firewall/egress proxy), jalankan eksekusi kode dan browser di sandbox/VM terpisah (gVisor/Firecracker/microVM) jika user tidak tepercaya, aktifkan TLS DB untuk host remote (`DB_SSL=true`), batasi channel setup/DM, serta pantau log dan backup DB. Flag `docker run`/Compose membatasi hak istimewa, sistem berkas, proses, dan resource — tetapi **bukan** allowlist domain/egress maupun sandbox multi-tenant yang sempurna.

> Catatan: image belum di-build/dijalankan di lingkungan pembuat berkas (tanpa daemon Docker). Verifikasi runtime native sekali di host dengan perintah smoke di `DOCKER.md`. Chromium/Playwright tidak disertakan (`PLAYWRIGHT_ENABLED=false`); tool `navigate_web` tersedia hanya jika browser dipasang/diaktifkan.

---

## 6. Konfigurasi Environment Variables

Semua variabel dibaca dari berkas `.env` di root (dimuat oleh `dotenv` melalui `src/config.js`). Nilai di bawah ini sesuai dengan `.env.example` dan pembacaan `process.env` di `src/`.

### 6.1 Discord

| Variabel | Default | Keterangan |
|---|---|---|
| `DISCORD_TOKEN` | — | **Wajib.** Token bot dari Developer Portal. Bot keluar jika kosong. |
| `DISCORD_CLIENT_ID` | — | Application/Client ID. Wajib untuk `deploy-commands`; saat runtime bisa diambil dari `client.user.id`. |
| `DISCORD_GUILD_ID` | _(kosong)_ | Jika diisi, registrasi/penghapusan command hanya ke guild ini (instan). Kosong = global + semua guild. |
| `COMMAND_PREFIX` | `ak` | Prefix perintah teks utama untuk voice **dan** agent. Alias lama `!ai` tetap aktif dan tidak dapat diubah. |
| `TRANSCRIPT_CHANNEL_ID` | _(kosong)_ | Channel ID untuk log transkrip percakapan voice (opsional). |
| `WAKE_WORDS` | `aikei,gemini` | Daftar kata pemicu untuk mode `mention`, dipisah koma. Menimpa `voiceSettings.wakeWords` di `config.json`. |

### 6.2 Gemini (Voice)

| Variabel | Default | Keterangan |
|---|---|---|
| `GEMINI_API_KEYS` | — | Daftar key dipisah koma. Format `Label:KEY` atau langsung `KEY` (boleh campur). Label dipakai untuk identitas di `/status`. |
| `GEMINI_API_KEY_1` … `GEMINI_API_KEY_N` | — | Key bernomor sebagai fallback jika `GEMINI_API_KEYS` kosong (diurutkan berdasarkan angka). |
| `GEMINI_PRIMARY_LIVE_MODEL` | `gemini-3.1-flash-live-preview` | Override model Live utama. |
| `GEMINI_FALLBACK_LIVE_MODEL` | `gemini-2.5-flash-native-audio-latest` | Override model fallback saat semua key cooldown. |
| `GEMINI_TEXT_FALLBACK_MODEL` | `gemini-flash-lite-latest` | Override model teks fallback. |

> Model default juga dapat diatur di `config.json`; variabel environment `GEMINI_*` menimpa nilai berkas tersebut.

### 6.3 Agent / OpenAI-compatible

| Variabel | Default | Keterangan |
|---|---|---|
| `OPENAI_API_KEY` | — | **Wajib untuk agen teks.** API key penyedia OpenAI-compatible. |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | Base URL endpoint (bisa penyedia lain yang kompatibel). |
| `OPENAI_MODEL` | `MiniMax-M2.7-highspeed` | Nama model untuk chat/tool-calling. |
| `OPENAI_TEMPERATURE` | `0.7` | Suhu sampling (`parseFloat`). |
| `OPENAI_MAX_TOKENS` | `8000` | Batas token keluaran (`parseInt`). |
| `OPENAI_HISTORY_LIMIT` | `30` | Jumlah maksimum pesan history per server yang dimuat & disimpan di DB. |

### 6.4 Akses & Admin

| Variabel | Default | Keterangan |
|---|---|---|
| `ALLOWED_CHANNELS` | _(kosong)_ | Daftar channel ID diizinkan, dipisah koma, sebagai **fallback** di luar database. Pengelolaan utama via `/setup` di DB. |
| `ADMIN_IDS` | _(kosong)_ | Daftar user ID **Bot Owner**, dipisah koma. Untuk perintah MCP dan `/debug`. Berbeda dari Admin Server (izin Manage Server). |

### 6.5 Database MySQL

| Variabel | Default | Keterangan |
|---|---|---|
| `DB_HOST` | `localhost` | Host MySQL. |
| `DB_USER` | `root` | User database. |
| `DB_PASSWORD` | _(kosong)_ | Password database. |
| `DB_NAME` | `discord_bot_ai` | Nama database. |

> Kegagalan inisialisasi DB ditangkap (`try/catch`) dan hanya melumpuhkan fitur agen; bot voice tetap jalan.

### 6.6 Tools & Pencarian

| Variabel | Default | Keterangan |
|---|---|---|
| `SEARCH_PROVIDER` | `duckduckgo` | Penyedia pencarian: `duckduckgo`, `brave`, `serpapi`, atau `aikei`. |
| `BRAVE_SEARCH_API_KEY` | _(kosong)_ | API key untuk Brave Search. |
| `SERPAPI_KEY` | _(kosong)_ | API key untuk SerpAPI. |
| `AIKEI_SEARCH_API_KEY` | _(kosong)_ | API key untuk penyedia pencarian AiKei. |
| `PLAYWRIGHT_ENABLED` | `false` | Set `true` untuk mengaktifkan tool browser `navigate_web`. |
| `PLAYWRIGHT_BROWSERS_PATH` | `/home/container/.cache/ms-playwright` | Folder cache browser Playwright. |
| `CHROME_EXECUTABLE_PATH` | _(kosong)_ | Path binary Chromium/Chrome sistem. |
| `PLAYWRIGHT_REMOTE_URL` | _(kosong)_ | URL browser remote (CDP). Jika diisi, pemeriksaan/instalasi Chromium lokal dilewati. |
| `PLAYWRIGHT_EXECUTABLE_PATH` | _(tidak ada di `.env.example`)_ | Alternatif selain `CHROME_EXECUTABLE_PATH` yang juga dibaca oleh `navigate_web.js`. |
| `RATE_LIMIT_WEB_SEARCH` | `10` | Batas `web_search` per menit. |
| `RATE_LIMIT_FETCH_URL` | `20` | Batas `fetch_url` per menit. |
| `RATE_LIMIT_NAVIGATE_WEB` | `5` | Batas `navigate_web` per menit. |
| `RATE_LIMIT_DOWNLOAD_FILE` | `5` | Batas `download_file` per menit. |
| `RATE_LIMIT_RUN_CODE` | `10` | Batas `run_code` per menit. |
| `RATE_LIMIT_HTTP_REQUEST` | `15` | Batas `http_request` per menit. |
| `DISABLED_TOOLS_GLOBAL` | _(kosong)_ | Daftar nama tool dipisah koma yang dinonaktifkan secara global. |

### 6.7 Loop Agen & Direktori Kerja

| Variabel | Default | Keterangan |
|---|---|---|
| `AGENT_MAX_ITERATIONS` | `10` | Maksimum iterasi tool-calling dalam satu balasan sebelum loop dihentikan. |
| `AGENT_TIMEOUT_MS` | `180000` | Timeout pemrosesan agen (ms) = 3 menit. Melebihi ini, user mendapat pesan timeout. |
| `TMP_DIR` | `/home/container/tmp` | Direktori file sementara. |
| `WORKSPACE_DIR` | `/home/container/workspace` | Direktori kerja (juga dipakai server MCP filesystem). |
| `SANDBOX_DIR` | `/home/container/sandbox` | Direktori sandbox eksekusi kode. |

### 6.8 Sistem Skill

| Variabel | Default | Keterangan |
|---|---|---|
| `SKILL_AUTO_SUGGEST` | `true` | Set `false` untuk mematikan saran skill otomatis (observer). |
| `SKILL_SUGGEST_MIN_OCCURRENCES` | `5` | Jumlah kemunculan pola minimum sebelum disarankan. |
| `SKILL_SUGGEST_WINDOW_DAYS` | `7` | Jendela hari pengamatan pola. |
| `SKILL_SUGGEST_MIN_USERS` | `2` | Jumlah user berbeda minimum yang memicu saran. |
| `SKILL_DETECT_THRESHOLD` | `0.75` | Ambang kemiripan fuzzy match skill (Fuse.js; makin tinggi makin ketat). |
| `SKILL_DETECT_MODE` | `auto` | Mode deteksi: `auto`, `suggest`, atau `manual`. Nilai dibaca ke `CONFIG.skills.detectMode`; pengendalian utama saran otomatis saat ini lewat `SKILL_AUTO_SUGGEST`. |

### 6.9 Model Context Protocol (MCP)

| Variabel | Default | Keterangan |
|---|---|---|
| `MCP_ENABLED` | `true` | Set `false` untuk mematikan mesin MCP. |
| `MCP_RECONNECT_INTERVAL_MS` | `60000` | Interval percobaan koneksi ulang server MCP (dipakai `mcp/index.js`). |
| `MCP_TOOL_TIMEOUT_MS` | `30000` | Timeout eksekusi tool MCP. |
| `GITHUB_TOKEN` | _(kosong)_ | Token opsional. Tidak dibaca langsung oleh logika inti bot, tetapi **diwariskan ke environment subprocess server MCP** (`process.env` diteruskan) dan dapat direferensikan sebagai `${GITHUB_TOKEN}` di `mcp_servers.json` (mis. untuk server MCP GitHub). |

### 6.10 Konfigurasi voice (`config.json`)

Berkas `config.json` mendukung field berikut (seluruhnya punya default di `src/config.js`):

| Field | Default | Keterangan |
|---|---|---|
| `rotationStrategy` | `round-robin` | Strategi rotasi key. |
| `cooldownSeconds` | `60` | Lama cooldown key saat error kuota/rate limit. |
| `models.primaryLive` | `gemini-3.1-flash-live-preview` | Model Live utama. |
| `models.fallbackLive` | `gemini-2.5-flash-native-audio-latest` | Model fallback. |
| `models.textFallback` | `gemini-flash-lite-latest` | Model teks fallback. |
| `voiceSettings.voiceName` | `Aoede` | Nama suara (mis. `Aoede`, `Puck`, `Charon`, `Kore`, `Fenrir`). |
| `voiceSettings.vadSilenceThresholdDb` | `-45` | Ambang VAD dalam dBFS. |
| `voiceSettings.vadSilenceDurationMs` | `500` | Durasi diam sebelum ucapan dianggap selesai. |
| `voiceSettings.enableTranscriptChannel` | `true` | Aktifkan pengiriman transkrip ke channel. |
| `voiceSettings.autoDisconnectEmptySeconds` | `60` | Detik sebelum bot keluar jika channel voice kosong. |
| `voiceSettings.activationMode` | `open` | Mode aktivasi: `open` atau `mention`. |
| `voiceSettings.wakeWords` | `["aikei","gemini"]` | Kata pemicu untuk mode mention (ditimpa env `WAKE_WORDS`). |
| `defaultPersona` | _(prompt Indonesia santai)_ | Persona default. |
| `personas` | `Asisten Santai`, `Penerjemah Inggris-Indo`, `Moderator Game` | Peta nama preset → prompt persona. |
| `apiKeys` | `[]` | Array key opsional di berkas; **disarankan tetap memakai `.env`**. |
| `commandPrefix` | `ak` | Fallback prefix jika `COMMAND_PREFIX` env kosong. |

### 6.11 Konfigurasi per-guild di database

Selain environment global, konfigurasi per server Discord disimpan di MySQL dan dikelola lewat perintah:

- **Channel yang diizinkan** — tabel `server_channels`; diatur via `/setup` dan `/remove-channel` (atau `ak setup`).
- **Personality khusus server** — tabel `server_configs.personality`; diatur via `/set-personality`. Jika kosong, memakai persona default `CONFIG.personality` di `src/config.js`.
- **Izinkan user hapus data** — tabel `server_configs.allow_clear` (default `TRUE`); diatur via `/toggle-clear`.

Environment `ALLOWED_CHANNELS` berfungsi sebagai fallback jika database tidak tersedia.

---

## 7. Cara Berinteraksi dengan Bot

### 🎙️ Alur voice

1. Masuk ke sebuah **voice channel**.
2. Ketik `/join` atau `ak join`. Bot bergabung dan membuka sesi Gemini Live.
3. Bicara. Dalam mode `open`, bot mendengar dan merespons semua ucapan yang melewati VAD. Dalam mode `mention`, bot hanya merespons saat dipanggil wake-word (`aikei`, `gemini`, dapat diubah via `WAKE_WORDS`) atau saat di-mention.
4. Ganti gaya bicara kapan saja: `/persona` atau `ak persona <nama preset|prompt kustom>`.
5. Ganti mode: `/mode` atau `ak mode <open|mention>`.
6. `/status` atau `ak status` untuk melihat key aktif (4 karakter terakhir), pool/cooldown, model, dan durasi sesi.
7. `/reset` untuk mengulang konteks percakapan, `/reload` untuk memuat ulang `.env` + `config.json`, dan `/leave` untuk keluar.

> Perintah voice hanya berfungsi di dalam server (bukan DM) dan membutuhkan anggota berada di voice channel untuk `join`.

### 💬 Alur agen teks

Bot merespons pesan teks secara otomatis (tanpa prefix perintah) jika salah satu kondisi berikut terpenuhi:

1. **Channel sudah di-setup** — Admin Server menjalankan `/setup` atau `ak setup` di channel tersebut. Cabut dengan `/remove-channel`.
2. **Bot di-mention** (`@AiKei`).
3. **Pesan langsung (DM)** ke bot.

Fitur interaksi teks:

- **Reply-to**: balas pesan siapa pun; bot menyertakan konteks pesan yang dibalas.
- **Gambar**: lampirkan gambar; bot menganalisisnya sebagai input vision. Jika hanya gambar tanpa teks, bot memakai instruksi default untuk menganalisis gambar.
- **Progres tool**: pesan "Memproses..." diperbarui langsung dengan ikon tool (`🔍 web_search`, `🌐 fetch_url`, `🖥️ navigate_web`, `💻 run_code`, `📁 file_operation`, `📥 download_file`, `📡 http_request`, `🛠️ create_custom_tool`, `🔌 tool MCP`), argumen ringkas, status, dan durasi.
- **Memory**: fakta penting tentang user diekstrak otomatis dan disimpan; dipakai sebagai konteks di pesan berikutnya.
- **History**: riwayat obrolan bersama per server (guild). DM memakai ruang terpisah `dm_<userId>`.
- Pesan panjang dipecah otomatis (< 2000 karakter) dan lampiran file hasil tool dikirim lalu dihapus dari disk sementara.

> **Catatan prefix di DM:** parser prefix `ak` saat ini hanya aktif di dalam server (`msg.guild` ada). Di DM, gunakan slash command `/...` atau alias lama `!ai ...`. Obrolan bebas di DM tetap langsung diproses agen tanpa prefix.

> **Saat sesi suara Gemini Live aktif:** selama bot berada di voice channel, mention biasa di channel teks yang belum di-`/setup` tidak dibalas lewat teks agar tidak bersaing dengan percakapan suara. Channel hasil `/setup` dan DM tetap dilayani agen seperti biasa. Gunakan `/leave` atau `ak leave` untuk mengakhiri sesi suara jika ingin bot kembali sepenuhnya ke mode teks di channel umum.

### Contoh cepat

```text
ak join
ak status
ak setup
ak skill-list
ak mcp-list
!ai setup
/setup
/join
```

---

## 8. Daftar Perintah Lengkap

Keterangan kolom:

- **Slash** = perintah `/`.
- **Prefix `ak`** = bentuk teks `ak <perintah>`; alias lama `!ai <perintah>` juga berfungsi untuk semua perintah yang sama (voice maupun agen).
- **Izin** = siapa yang dapat menjalankan.

> **Admin Server** = izin **Manage Server** (`PermissionFlagsBits.ManageGuild`).
> **Bot Owner** = user ID terdaftar di `ADMIN_IDS`.

### 8.1 🎙️ Voice

| Slash | Prefix `ak` (alias `!ai`) | Deskripsi | Izin |
|---|---|---|---|
| `/join` | `ak join` | Gabung ke voice channel user dan mulai sesi Gemini Live. | Semua anggota (harus di voice channel) |
| `/leave` | `ak leave` | Tutup sesi, bersihkan buffer, dan keluar dari voice channel. | Semua anggota |
| `/reset` | `ak reset` | Reset konteks percakapan dan mulai sesi Live baru tanpa keluar. | Semua anggota |
| `/status` | `ak status` | Tampilkan key aktif, status pool/cooldown, model, persona, mode, durasi. | Semua anggota |
| `/reload` | `ak reload` | Muat ulang `.env` dan `config.json` tanpa mematikan bot. | Semua anggota * |
| `/persona` | `ak persona <preset\|prompt kustom>` | Ganti persona. Opsi slash: `preset` (pilihan) + `custom_prompt`. | Semua anggota |
| `/mode` | `ak mode <open\|mention>` | Ganti mode aktivasi suara. Opsi slash: `aktivasi`. | Semua anggota |
| `/help` | `ak help` / `!ai help` | Tampilkan menu bantuan terpadu. | Semua anggota |

> *Pada versi ini, perintah voice (termasuk `reload`) belum dibatasi ke Admin Server/Owner di dalam kode. Batasi akses channel teks/voice jika diperlukan.

### 8.2 💬 Chat & Channel

| Slash | Prefix `ak` (alias `!ai`) | Deskripsi | Izin |
|---|---|---|---|
| `/setup` | `ak setup` | Izinkan bot AI merespons di channel ini (simpan ke DB). | Admin Server |
| `/remove-channel` | `ak remove-channel` | Hapus izin bot AI di channel ini. | Admin Server |

Perilaku chat tanpa perintah: bot merespons di channel hasil setup, saat di-mention, atau di DM (lihat [Bagian 7](#7-cara-berinteraksi-dengan-bot)).

### 8.3 🛡️ Admin Server

| Slash | Prefix `ak` (alias `!ai`) | Deskripsi | Izin |
|---|---|---|---|
| `/set-personality <personality>` | `ak set-personality <teks>` | Ubah instruksi/sifat bot khusus server ini. | Admin Server |
| `/toggle-clear` | `ak toggle-clear` | Izinkan/larang user biasa menghapus memory mereka. | Admin Server |
| `/purge-server` | `ak purge-server` | Hapus SEMUA memory & history server ini. | Admin Server |
| `/clear-history` | `ak clear-history` | Hapus riwayat obrolan server. | Admin Server |

### 8.4 ⚙️ Manajemen Tools

| Slash | Prefix `ak` (alias `!ai`) | Deskripsi | Izin |
|---|---|---|---|
| `/tool-list` | `ak tool-list` | Lihat daftar 8 tool built-in dan status aktif/nonaktif. | Semua anggota |
| `/tool-enable <tool>` | `ak tool-enable <nama>` | Aktifkan tool untuk server ini. | Admin Server |
| `/tool-disable <tool>` | `ak tool-disable <nama>` | Nonaktifkan tool untuk server ini. | Admin Server |

Nama tool valid: `web_search`, `fetch_url`, `navigate_web`, `download_file`, `run_code`, `file_operation`, `http_request`, `create_custom_tool`.

### 8.5 📦 Manajemen Skill

| Slash | Prefix `ak` (alias `!ai`) | Deskripsi | Izin |
|---|---|---|---|
| `/skill-list` | `ak skill-list` | Daftar skill aktif di server ini. | Semua anggota |
| `/skill-info <name>` | `ak skill-info <nama>` | Detail skill: tipe, scope, pembuat, usage, trigger. | Semua anggota |
| `/skill-run <name> [input]` | `ak skill-run <nama> [input]` | Jalankan skill secara eksplisit. | Semua anggota |
| `/skill-create` | _(hanya slash)_ | Buat skill manual. Opsi: `name`, `description`, `type` (`prompt`/`workflow`/`code`/`persona`), `content`. | Admin Server |
| `/skill-enable <name>` | `ak skill-enable <nama>` | Aktifkan skill yang dinonaktifkan. | Admin Server |
| `/skill-disable <name>` | `ak skill-disable <nama>` | Nonaktifkan skill sementara. | Admin Server |
| `/skill-delete <name>` | `ak skill-delete <nama>` | Hapus skill dari server. | Admin Server |
| `/skill-install <url>` | `ak skill-install <url>` | Instal skill dari URL raw JSON (GitHub/Gist/dll). | Admin Server |

> `/skill-create` **hanya tersedia sebagai slash command** (tidak ada handler teks `ak skill-create`). Pembuatan via teks dapat menggunakan `ak skill-install` dari URL JSON.

### 8.6 🔌 MCP — Bot Owner

| Slash | Prefix `ak` (alias `!ai`) | Deskripsi | Izin |
|---|---|---|---|
| `/mcp-list` | `ak mcp-list` | Daftar server MCP terdaftar + status enabled/koneksi. | Bot Owner |
| `/mcp-tools <server>` | `ak mcp-tools <nama>` | Daftar tool yang disediakan server MCP (`mcp__<server>__<tool>`). | Bot Owner |
| `/mcp-enable <server>` | `ak mcp-enable <nama>` | Aktifkan server MCP (tulis `enabled: true` + hubungkan). | Bot Owner |
| `/mcp-disable <server>` | `ak mcp-disable <nama>` | Nonaktifkan server MCP (tulis `enabled: false` + putus koneksi). | Bot Owner |
| `/mcp-reconnect <server>` | `ak mcp-reconnect <nama>` | Sambungkan ulang server MCP. | Bot Owner |
| — _(hanya teks)_ | `ak mcp-install <url-atau-perintah>` / `!ai mcp-install ...` | Instal server MCP baru dari URL repo GitHub atau perintah `npx`; konfigurasi dibuatkan via AI dan ditulis ke `mcp_servers.json`. | Bot Owner |

> `mcp-install` **hanya tersedia sebagai perintah teks** (`ak mcp-install` / `!ai mcp-install`); tidak ada slash command-nya.

### 8.7 👤 User & Bantuan

| Slash | Prefix `ak` (alias `!ai`) | Deskripsi | Izin |
|---|---|---|---|
| `/clear-memory` | `ak clear-memory` | Hapus memory bot tentang user ini. Dapat diblokir Admin via `/toggle-clear`; di DM selalu diizinkan. | Semua user |
| `/help` | `ak help` / `!ai help` | Tampilkan menu bantuan terpadu (terbagi beberapa pesan). | Semua anggota |

### 8.8 🛠️ Owner

| Slash | Prefix `ak` (alias `!ai`) | Deskripsi | Izin |
|---|---|---|---|
| `/debug` | `ak debug` / `!ai debug` | Toggle mode debug: token usage, latency, iterasi, memory. | Bot Owner |

---

## 9. Sistem Skill

Skill adalah kemampuan kustom yang dapat dipicu otomatis atau dijalankan manual. Definisi disimpan di tabel `skills`.

### Tipe skill

- **`prompt`** — instruksi tambahan yang disisipkan ke system prompt saat skill cocok.
- **`persona`** — override persona yang menggantikan system prompt utama.
- **`workflow`** — rangkaian langkah/tool multi-step dalam bentuk array JSON.
- **`code`** — kode JavaScript yang dijalankan di sandbox `vm2`.
- _(Internal: enum database juga mengenal `mcp_wrapper` untuk skill yang membungkus tool MCP.)_

### Pemicu (trigger)

Setiap skill punya `trigger_patterns` yang dapat berupa:

- Substring biasa (case-insensitive), atau
- Pola regex jika diawali dan diakhiri `/`, mis. `/cek (harga|stok)/i`, atau
- Pencocokan fuzzy via Fuse.js terhadap nama/deskripsi/pola (ambang `SKILL_DETECT_THRESHOLD`).

Skill yang cocok akan memengaruhi system prompt (`prompt`/`persona`) atau tersedia sebagai tool yang dapat dipanggil agen.

### Saran otomatis (auto-suggest)

1. `skills/observer.js` merekam urutan tool yang sering dipakai ke `skill_observations`.
2. `skills/suggester.js` menganalisis pola yang memenuhi ambang (`SKILL_SUGGEST_MIN_OCCURRENCES`, `SKILL_SUGGEST_WINDOW_DAYS`, `SKILL_SUGGEST_MIN_USERS`) dan membuat entri `skill_suggestions` berstatus `pending`.
3. Bot mengirim embed saran dengan tombol **Accept** / **Reject**. Hanya **Admin Server** (Manage Server) yang dapat menekan tombol.
4. Accept membuat skill baru via `createSkill`; Reject menandai saran `rejected`.

Matikan dengan `SKILL_AUTO_SUGGEST=false`.

### Instalasi & pembuatan

- **Dari URL**: `/skill-install <url>` atau `ak skill-install <url>` (Admin). Mengambil JSON skill mentah (bisa berisi satu atau banyak skill), memvalidasi, dan menyimpan.
- **Manual (slash saja)**: `/skill-create` dengan opsi `name`, `description`, `type`, dan `content`. Untuk `workflow`, `content` adalah array JSON langkah, contoh:

  ```json
  [{"tool": "web_search", "params": {"query": "{{input}}"}}]
  ```

- **Jalankan**: `/skill-run <name> [input]` atau `ak skill-run <nama> [input]`.

---

## 10. Model Context Protocol (MCP)

MCP memungkinkan bot memakai tool dari server eksternal. Konfigurasi ada di `mcp_servers.json` (root). Klien mendukung transport `stdio` dan `sse`.

### Format `mcp_servers.json`

```json
{
  "servers": [
    {
      "name": "filesystem",
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "./workspace"],
      "enabled": true,
      "description": "Akses filesystem workspace"
    },
    {
      "name": "openbrowser",
      "type": "stdio",
      "command": "python3",
      "args": ["-c", "from openbrowser.cli import main; main()", "--mcp"],
      "enabled": false,
      "description": "Server browser automation (dinonaktifkan)"
    }
  ]
}
```

Field umum:

- `name` — nama unik pendek.
- `type` — `stdio` atau `sse`.
- `enabled` — `true`/`false`.
- `description` — deskripsi bebas.
- Untuk `stdio`: `command`, `args` (array), dan opsional `env`.
- Untuk `sse`: `url` dan opsional `headers`.
- Placeholder `${NAMA_VAR}` pada `args`, `env`, atau `headers` akan diganti dari `process.env` (mis. `${GITHUB_TOKEN}`). Path relatif `./...` pada argumen `stdio` di-resolve ke path absolut.

### Perilaku klien

- Server yang `enabled: true` dihubungkan saat start (`initMcp`).
- Tool MCP muncul dengan nama `mcp__<server>__<tool>` dan dapat dipanggil agen; ikon 🔌 pada UI progres.
- Perintah owner (`mcp-list`, `mcp-tools`, `mcp-enable`, `mcp-disable`, `mcp-reconnect`) membaca/menulis `mcp_servers.json` dan mengelola koneksi secara langsung.
- **Instalasi via teks**: `ak mcp-install <url repo GitHub | perintah npx ...>` atau `!ai mcp-install ...`. Bot memakai AI untuk menyusun konfigurasi JSON, menulisnya ke `mcp_servers.json`, lalu menghubungkannya jika enabled.
- Timeout eksekusi tool dan interval reconnect diatur via `MCP_TOOL_TIMEOUT_MS` dan `MCP_RECONNECT_INTERVAL_MS`.
- `MCP_ENABLED=false` mematikan seluruh mesin MCP.

---

## 11. Database MySQL

`initDb()` di `src/db.js` membuat sembilan tabel berikut secara otomatis (`CREATE TABLE IF NOT EXISTS`), termasuk migrasi ringan (penambahan kolom/index) untuk database lama:

| Tabel | Fungsi |
|---|---|
| `histories` | Riwayat obrolan per server (`guild_id`, `user_tag`, `role`, `content`, `created_at`). |
| `memories` | Memory jangka panjang per user per server (`guild_id`, `user_id`, `key`, `value`). |
| `server_channels` | Channel yang diizinkan per guild (`guild_id`, `channel_id`). |
| `server_configs` | Konfigurasi per guild: `personality` dan `allow_clear`. |
| `tool_usage` | Catatan pemakaian tool untuk rate limiting (`user_id`, `guild_id`, `tool_name`, `used_at`). |
| `tool_permissions` | Aktif/nonaktif tool per server (`guild_id`, `tool_name`, `enabled`). |
| `skills` | Definisi skill (tipe, scope, trigger, definition JSON, sumber, usage, dll). |
| `skill_observations` | Pengamatan urutan tool untuk auto-skill (`tool_sequence`, `pattern_hash`). |
| `skill_suggestions` | Saran skill yang menunggu review (`suggested_skill`, `status`, `notified`). |

Koneksi memakai `mysql2/promise` connection pool. Semua query memakai **parameterized statements** (`?`) untuk mencegah SQL injection.

> Jika MySQL tidak tersedia, `initDb` gagal dan ditangkap di `index.js`; fitur agen (memory, history, skill, MCP berbasis DB, setup channel) tidak berfungsi, tetapi bot voice tetap online.

---

## 12. Keamanan

- **SSRF protection**: `src/tools/ssrf.js` (`isSafeUrl`/`isSafeIp`) memblokir target `localhost`, loopback (`127.x`, `::1`), domain `.local`/`.internal`, IP privat (`10.x`, `172.16-31.x`, `192.168.x`), link-local `169.254.x` (termasuk metadata cloud), serta rentang IPv6 lokal/unik. Dipakai oleh tool yang mengambil URL eksternal.
- **Sandbox kode (`vm2`)**: tool `run_code` menjalankan JavaScript di `NodeVM` dengan `require` builtin/external dimatikan dan timeout 10 detik; Python dijalankan via subprocess. ⚠️ **`vm2` sudah tidak dipelihara/deprecated dan memiliki riwayat celah escape.** Jangan mengizinkan eksekusi kode dari user yang tidak dipercaya; untuk produksi yang terbuka, gunakan isolasi yang lebih kuat (kontainer/VM terisolasi, seccomp, batasan resource, jaringan terpisah).
- **Rahasia hanya di `.env`**: berkas `.env` dan `.env.local` ada di `.gitignore`; jangan pernah commit token, API key, atau password.
- **Dua tingkat izin**:
  - **Admin Server** = izin Discord **Manage Server** (setup channel, personality, purge, toggle, tool/skill admin).
  - **Bot Owner** = user ID di `ADMIN_IDS` (perintah MCP dan `/debug`). Ini bukan izin server, melainkan pemilik bot.
- **SQL injection**: seluruh query database memakai parameterisasi `mysql2`.
- **Rate limiting**: tool dibatasi per menit (`RATE_LIMIT_*`) dan pemakaiannya dicatat di `tool_usage`; tool juga dapat dimatikan per server atau global (`DISABLED_TOOLS_GLOBAL`).
- **Token/key**: API key Gemini disamarkan di log dan `/status` (hanya 4 karakter terakhir).

---

## 13. Troubleshooting

### Bot tidak merespons teks

- Pastikan **Message Content Intent** (dan `GuildMessages`, `DirectMessages`, partials `Channel/Message/User/GuildMember`) aktif di Developer Portal.
- Di server, bot hanya merespons di channel hasil `/setup`, saat di-mention, atau via prefix. Jalankan `/setup` atau `ak setup` di channel tersebut (butuh Manage Server).
- Cek `ALLOWED_CHANNELS` (fallback) dan apakah channel terhapus via `/remove-channel`.
- Di DM, gunakan slash `/...` atau `!ai ...`; prefix `ak` saat ini hanya diparse di dalam server. Obrolan bebas DM tetap diproses tanpa prefix.
- Lihat log konsol untuk error `[MessageCreate]` atau penolakan izin.

### Voice tidak keluar suara / error Opus

- Pastikan user berada di voice channel sebelum `/join`.
- Jika ada error native `@discordjs/opus`, setujui/rebuild modul:
  ```bash
  npm install-scripts approve @discordjs/opus
  npm rebuild @discordjs/opus
  ```
- Pastikan dependensi voice (`@discordjs/voice`, `prism-media`, `libsodium-wrappers`, `@snazzah/davey`) terpasang. Cek log `[Discord]`/voice untuk kegagalan koneksi.
- Bot keluar otomatis jika channel kosong selama `autoDisconnectEmptySeconds` (default 60 detik).

### Slash command tidak muncul

- Bot mendaftarkan command otomatis saat `ready` (per-guild + global). Tunggu propagasi global (sampai ~1 jam) atau isi `DISCORD_GUILD_ID` untuk registrasi guild yang instan.
- Jalankan `npm run deploy-commands` untuk registrasi manual (butuh `DISCORD_TOKEN` + `DISCORD_CLIENT_ID`).
- Jika baru saja `npm run delete-commands`, **hentikan bot dulu** sebelum menghapus; bot yang online mendaftarkan ulang command saat ready. Penghapusan global butuh ~1 jam, guild instan.

### Error database / fitur agen mati

- Cek `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` dan pastikan MySQL berjalan.
- Lihat log `[DB] init failed: ...`. Kegagalan DB **tidak** mematikan voice; fitur memory/history/skill/setup/MCP-channel tidak tersedia sampai DB beres.
- Tabel dibuat otomatis oleh `initDb()`; tidak perlu migrasi manual untuk instalasi baru.

### MCP gagal connect

- Pastikan `MCP_ENABLED=true` dan `mcp_servers.json` valid (JSON benar, `command`/`args`/`type` sesuai).
- Untuk server `stdio`, pastikan `npx`/`python3`/runtime yang dibutuhkan tersedia di host; cek log `[MCP][nama] Spawning: ...`.
- Coba `/mcp-reconnect <server>` atau `/mcp-disable` lalu `/mcp-enable`.
- Untuk server SSE, pastikan `url` dan `headers` benar; placeholder `${VAR}` terisi dari environment.

### Playwright / Chromium / `navigate_web` tidak jalan

- Set `PLAYWRIGHT_ENABLED=true`.
- Pasang browser: `npx playwright install chromium`, atau set `CHROME_EXECUTABLE_PATH` / `PLAYWRIGHT_EXECUTABLE_PATH` ke binary yang ada, atau gunakan `PLAYWRIGHT_REMOTE_URL` (CDP).
- Di Pterodactyl, `start.sh` mencoba instalasi otomatis jika disk cukup (±350 MB); jika gagal, set path Chrome dari panel.

### Gemini: key cooldown / kuota

- `/status` atau `ak status` menampilkan ikon 🟢 READY / 🟡 COOLDOWN / 🔴 INVALID, sisa cooldown, dan jumlah penggunaan.
- Tambahkan lebih banyak key ke `GEMINI_API_KEYS` (idealnya dari project/AI Studio berbeda). Key `429`/`503` di-cooldown dan model fallback dipakai otomatis; key `401/403` ditandai `INVALID` secara permanen tanpa menghentikan bot.
- Cek `GEMINI_PRIMARY_LIVE_MODEL` / `GEMINI_FALLBACK_LIVE_MODEL` jika model tidak tersedia di region/key Anda.

### Agen timeout / iterasi berhenti

- Pemrosesan dihentikan setelah `AGENT_TIMEOUT_MS` (default 180.000 ms) atau `AGENT_MAX_ITERATIONS` (default 10). Pesan timeout dikirim ke channel. Naikkan nilainya jika tugas memang panjang, atau sederhanakan permintaan.

---

## 14. Catatan Dependensi dan Merge

Versi utama di `package.json`:

| Paket | Versi | Catatan |
|---|---|---|
| `discord.js` | `^14.28.1` | Library Discord utama. |
| `@discordjs/voice` | `^0.19.2` | Koneksi voice. |
| `@google/genai` | `^1.0.0` | **Ditahan di 1.x.** Live API berubah signifikan pada v3; upgrade membutuhkan migrasi kode dan pengujian voice/Live nyata. |
| `@discordjs/opus` | `^0.10.0` | **Ditahan di 0.10** untuk stabilitas native voice. |
| `libsodium-wrappers` | `^0.7.15` | **Ditahan di 0.7** untuk enkripsi voice. |
| `openai` | `^7.82.1` | Klien OpenAI-compatible untuk agen teks. |
| `dotenv` | `^18.0.10` | Pemuatan `.env`. |
| `mysql2` | `^3.27.0` | Driver MySQL. |
| `@modelcontextprotocol/sdk` | `^1.32.3` | Klien/server MCP. |
| `playwright-chromium` | `^1.66.1` | Browser otomasi untuk `navigate_web`. |
| `nanoid` | `^6.0.2` | ID skill/entitas. |
| `p-queue` | `^10.0.0` | Antrean/konkurensi. |
| `cron` | `^5.0.1` | Penjadwal observer skill. |
| `vm2` | `^3.12.2` | Sandbox kode (deprecated — lihat [Keamanan](#12-keamanan)). |

Dependensi pendukung lain: `prism-media`, `@snazzah/davey`, `axios`, `cheerio`, `fuse.js`, `is-ip`, `mime-types`, `ajv`.

### Folder referensi `discord-kei-bot-ai/`

- `discord-kei-bot-ai/` adalah **sumber asli agen teks** sebelum penggabungan. Folder ini memiliki git repository sendiri (remote `git@github.com:mrifqidaffaaditya/discord-kei-bot-ai.git`) dan **tidak dipakai oleh runtime root**.
- Seluruh berkas runtime yang relevan sudah disalin ke `src/` root (dengan penyesuaian prefix `ak`, penggabungan voice, dan penyatuan konfigurasi).
- Setelah validasi menyeluruh pada bot gabungan, folder `discord-kei-bot-ai/` dapat dihapus tanpa memengaruhi bot root. Karena ia punya `.git`/remote sendiri, menghapusnya tidak menghapus riwayat di remote tersebut.

---

## 15. Pengujian

```bash
npm test
```

Menjalankan `node --test test/*.test.js`. Saat ini terdapat **14 tes** yang semuanya lulus, mencakup:

- `audio-pipeline.test.js` — resampling 48k stereo ↔ 16k mono, RMS/VAD, speaker gate, chime cooldown.
- `config.test.js` — masking key, parsing `GEMINI_API_KEYS` (berlabel/tanpa label/bernomor), parser prefix `ak`.
- `key-pool.test.js` — round-robin, cooldown & recovery, kaskade model fallback, penandaan key `INVALID`, klasifikasi error API.

---

## 🔐 Kebijakan Izin & Hardening Produksi

Bagian ini merangkum model keamanan yang diterapkan setelah audit menyeluruh. Bot menggabungkan asisten suara (Gemini Live) dan agen teks yang dapat menjalankan tool; batasi siapa yang dapat memicunya, terutama di server publik.

### Tingkat kepercayaan (trust)
- **Bot Owner**: user ID pada `ADMIN_IDS`. **Admin Server**: izin Discord **Manage Server** (`ManageGuild`). `isTrusted = Bot Owner ATAU Admin Server`.
- Di **DM**, status Admin Server tidak ada, sehingga hanya **Bot Owner** yang dianggap trusted. Anggota DM acak tetap dapat mengobrol dan memakai tool baca-ringan, tetapi tidak tool berbahaya.

### Tool yang dibatasi ke Admin/Owner
Tool berikut **ditolak** untuk pemanggil non-trusted (digerbang di dispatcher dan berlapis di tiap modul):
`run_code`, `create_custom_tool`, `file_operation`, `download_file`, `http_request`, `navigate_web`, semua tool `mcp__*`, serta eksekusi skill bertipe `code` / `workflow` / `mcp_wrapper`.

Tool baca-ringan `web_search` dan `fetch_url` tetap tersedia untuk semua di channel yang diizinkan / DM. Rate-limit bersifat per-user/per-tool dengan kuota **per jam** (default 120/jam untuk tool tanpa konfigurasi; owner `ADMIN_IDS` bypass; error DB bersifat fail-closed — tool tidak dijalankan saat pemeriksaan gagal).

### Skill kustom
- Skill `code`/`workflow`/`mcp_wrapper` hanya dapat dijalankan Admin Server/Owner (gerbang di slash, prefix `ak`/`!ai`, jalur otomatis AI, dan fail-closed di eksekutor).
- Skill `code` yang dibuat dari URL atau AI default **nonaktif** sampai admin menjalankan `/skill-enable`; saran skill dari observasi tetap menunggu tombol persetujuan admin (tanpa auto-accept). Skill `prompt`/`persona` tetap dapat dipakai user.

### MCP (Model Context Protocol)
- Proses server MCP stdio **tidak lagi mewarisi seluruh environment** bot; hanya variabel dasar non-rahasia plus `env`/`forwardEnv` yang dideklarasikan pemilik. Rahasia inti (`DISCORD_TOKEN`, `DB_PASSWORD`, `OPENAI_API_KEY`, `ADMIN_IDS`) tidak dapat diteruskan lewat `forwardEnv` umum.
- Server MCP `filesystem` pada `mcp_servers.json` **nonaktif default**; aktifkan hanya jika diperlukan. Konfigurasi MCP divalidasi sebelum disimpan, dan tiap server terisolasi (satu gagal tidak menjatuhkan yang lain).

### Jaringan, file, dan host
- SSRF: IP privat/loopback/metadata (termasuk IPv4-mapped/compatible IPv6, CGNAT `100.64.0.0/10`, multicast) diblokir; tool HTTP memakai `safeLookup` (validasi IP saat koneksi dibuka — menutup DNS rebinding/TOCTOU) dan `validateRedirect` (redirect ke host internal atau skema non-http dibatalkan).
- `download_file`: nama file dari header/URL di-sanitasi dan jalur akhir dikurung di direktori unduhan (cegah path traversal / tulis file sembarang). `file_operation` dikurung di direktori workspace.
- `start.sh`: pemuat `.env` memakai parser literal (tanpa `eval`) dan sinkronisasi env panel menulis via file sementara + `printf` (tanpa ekspansi `$()`/backtick atau injeksi `sed`).
- Memori/riwayat: query ter-parameterisasi; memori & history per-server (guild) bersifat **bersama** antar-anggota — DM (`dm_<userId>`) adalah ruang terisolasi per user. Jangan perlakukan memori guild sebagai privat antar-anggota.

### Keandalan suara
- Kegagalan API beruntun (429/503/overloaded/invalid key) tidak lagi membuat state reconnect macet permanen; perhitungan cooldown key diperbaiki; notifikasi "semua key habis" di-throttle agar tidak spam chime/transkrip.

### ⚠️ Sisa risiko & rekomendasi deploy publik
Kontrol di atas menutup jalur eksploitasi jarak jauh yang paling berbahaya, namun eksekusi kode (`run_code`: Python proses OS + vm2 JS) dan otomasi browser (`navigate_web`/Playwright) tetap **bukan batas isolasi keras**. Untuk deploy ke komunitas publik:
1. Jalankan bot di kontainer/VM terisolasi, user non-root, filesystem read-only jika memungkinkan, tanpa secret yang tidak perlu, dan **batasi egress jaringan** (firewall/egress proxy) — terutama untuk eksekusi kode & browser.
2. Batasi channel setup/agent dan jangan buka DM untuk user tak dikenal jika tidak diperlukan.
3. Rate-limit bersifat kuota per jam non-atomik (overshoot kecil pada burst paralel); gerbang trust adalah kontrol utama.
4. MySQL remote: aktifkan TLS dengan `DB_SSL=true` (`DB_SSL_REJECT_UNAUTHORIZED=false` hanya untuk sertifikat self-signed tepercaya).
5. Item lanjutan yang belum dikerjakan (risiko UX/efisiensi, bukan keamanan): barge-in audio/stream-resurrection, serialisasi epoch koneksi voice, atomisitas counter rate-limit, dan interception navigasi browser Playwright.

---

<div align="center">

**AiKei Discord** — Voice Gemini Live + Agen Teks Otonom dalam satu bot.

Dibuat oleh komunitas **AiKei Group**. Gunakan dengan bijak, jaga rahasia token, dan batasi eksekusi kode dari sumber tidak terpercaya.

</div>
