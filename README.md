# Gemini Live Voice Companion (AiKei-Discord)

Bot asisten suara Discord ringan berbasis **Node.js** dan **Gemini Live API (WebSocket Native Audio)** dengan mesin **Multi-Key Round-Robin & Automatic Fallback** untuk memaksimalkan kuota Free Tier tanpa downtime.

## Fitur Utama

- **Real-Time Native Audio (Full-Duplex)**: Mendengar (Opus 48kHz -> PCM 16kHz Mono) dan berbicara (PCM 24kHz Mono -> 48kHz Stereo) langsung via WebSocket Live API.
- **Instant Barge-In (< 200 ms)**: Suara bot langsung berhenti dan buffer audio dikosongkan saat anggota menyela pembicaraan.
- **Client-Side VAD & Speaker Lock**: Hanya mengirim audio saat melewati ambang batas dBFS (ditambah *tail buffer* 500 ms) dan mengunci pembicara aktif agar suara multi-user tidak bertabrakan.
- **Multi-Key Round-Robin & Automatic Fallback**:
  - Rotasi key antar proyek Google Cloud / AI Studio secara otomatis.
  - Failover instan (< 1 detik) saat error `429` / `503` / kuota habis dengan cooldown per-model.
  - *Model Fallback Cascade* otomatis ke `gemini-2.5-flash-native-audio-dialog` jika seluruh key terkena cooldown pada model utama.
  - Deteksi key tidak valid (`INVALID`) tanpa menghentikan bot.
- **Session Resumption & Context Compression**: Menangani batas durasi sesi WebSocket Gemini secara otomatis di latar belakang.
- **Hybrid Text Fallback & Transcripts**: Membalas `@mention` di text channel saat tidak di Voice Channel, serta logging transkrip percakapan opsional.

## Persiapan & Instalasi

1. **Prasyarat**: Node.js v20+ (LTS)
2. **Instalasi dependensi**:
   ```bash
   npm install
   ```
3. **Konfigurasi Environment**:
   Salin `.env.example` menjadi `.env` dan isi token Discord serta daftar Gemini API key:
   ```bash
   cp .env.example .env
   ```
4. **Sesuaikan `config.json`** (opsional) untuk model, suara (`Aoede`, `Puck`, `Charon`, `Kore`, `Fenrir`), ambang VAD, dan preset persona.
5. **Jalankan Bot**:
   ```bash
   npm start
   ```

## Daftar Perintah (Slash & Prefix `ak`)

Bot mendukung **Slash Commands** (`/`) dan **Prefix Commands** (`ak <perintah>`, dapat diubah via `COMMAND_PREFIX` di `.env`):

| Slash Command | Alternatif Prefix | Deskripsi |
|---|---|---|
| `/join` | `ak join` | Bergabung ke Voice Channel dan membuka sesi Gemini Live |
| `/leave` | `ak leave` | Menutup sesi WebSocket, membersihkan buffer, dan keluar dari Voice Channel |
| `/reset` | `ak reset` | Mereset konteks percakapan saat ini tanpa keluar dari Voice Channel |
| `/status` | `ak status` | Menampilkan API key aktif (4 karakter terakhir), status pool, model, dan durasi sesi |
| `/reload` | `ak reload` | Hot-reload `.env` dan `config.json` tanpa mematikan bot |
| `/persona` | `ak persona <preset\|prompt>` | Mengganti persona asisten (`Asisten Santai`, `Penerjemah Inggris-Indo`, `Moderator Game`, `Custom`) |
| `/mode` | `ak mode <open\|mention>` | Mengatur mode aktivasi (`open` atau `mention` / wake-word) |
| — | `ak help` | Menampilkan daftar perintah |

## Pengujian

```bash
npm test
```
