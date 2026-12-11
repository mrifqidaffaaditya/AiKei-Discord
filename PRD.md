Product Requirements Document (PRD): Gemini Live Discord Voice Assistant
 * Nama Produk: Gemini Live Voice Companion (Community Edition)
 * Versi Dokumen: 1.0
 * Target Platform: Discord (Voice & Text Channel)
 * Arsitektur Utama: Node.js (Lightweight Runtime) + Gemini Live API (WebSocket Native Audio)
 * Status: Siap Pengembangan (Ready for Development)
1. Ringkasan Eksekutif & Tujuan Produk
Membangun bot asisten suara (voice assistant) Discord yang ringan, fleksibel, dan mampu berinteraksi secara real-time di dalam Voice Channel untuk komunitas pribadi. Dengan memanfaatkan arsitektur Native Audio pada Gemini Live API, bot ini menggabungkan fungsi pendengaran (STT), pemrosesan kecerdasan buatan (LLM), dan sintesis suara (TTS) dalam satu jalur koneksi streaming dua arah tanpa jeda pemrosesan berlapis.
Untuk memaksimalkan penggunaan Gemini API Free Tier agar tetap aktif tanpa biaya langganan, sistem dilengkapi dengan mesin Multi-Key Round-Robin & Automatic Fallback yang mampu merotasi penggunaan serta mengalihkan koneksi secara otomatis ke kunci API cadangan saat terjadi pembatasan kuota (rate limit).
Sasaran Utama
 * Latensi Rendah: Respons suara alami di bawah 800 ms dengan dukungan interupsi langsung (barge-in).
 * Ketahanan Kuota (High Availability): Zero-downtime akibat error 429 (Rate Limit) melalui rotasi dan cadangan multi-API key.
 * Arsitektur Ringan: Konsumsi RAM rendah (< 150 MB) agar dapat berjalan lancar di PC pribadi maupun VPS berspesifikasi minimal (1 vCPU / 1 GB RAM).
 * Fleksibilitas Tinggi: Perubahan model, karakter suara, instruksi persona, dan daftar API key dilakukan melalui file konfigurasi atau perintah Discord tanpa mengubah kode inti.
2. Arsitektur Teknis & Alur Data
Pemilihan Stack (Ringan & Stabil)
 * Runtime: Node.js v20+ (LTS) — dipilih karena pengelolaan event-loop non-blocking dan pustaka suara Discord yang jauh lebih hemat memori dibandingkan Python.
 * Discord Framework: discord.js v14 + @discordjs/voice
 * AI SDK: @google/genai (mendukung protokol WebSocket Live API)
 * Audio Pipeline: prism-media & @discordjs/opus (transcoding audio ringan tanpa beban proses eksternal berlebih)
Alur Pemrosesan Audio (Audio Pipeline)
 * Input (Discord \rightarrow Gemini): Discord mengirimkan paket audio Opus 48kHz Stereo \rightarrow didekode menjadi PCM \rightarrow di-downsample menjadi PCM 16kHz Mono (16-bit Little-Endian) \rightarrow dikirim via WebSocket ke Gemini Live API.
 * Output (Gemini \rightarrow Discord): Gemini mengirimkan aliran audio PCM 24kHz Mono \rightarrow di-upsample menjadi 48kHz Stereo \rightarrow dienkode ke Opus \rightarrow diputar langsung ke Voice Channel Discord.
3. Kebutuhan Fungsional (Functional Requirements)
FR-1: Manajemen Koneksi & Perintah Dasar Discord
Bot harus merespons Slash Commands berikut secara instan:
 * /join: Bot bergabung ke Voice Channel tempat pengguna berada dan membuka sesi WebSocket Live API.
 * /leave: Bot memutus sesi WebSocket dengan bersih, membersihkan buffer audio, dan keluar dari Voice Channel.
 * /reset: Menghapus riwayat konteks percakapan saat ini dan memulai sesi segar tanpa perlu keluar dari Voice Channel.
 * /status: Menampilkan informasi API key keberapa yang sedang aktif, model yang digunakan, status kuota/cooldown setiap key, dan durasi sesi aktif.
 * Auto-Disconnect: Jika semua anggota keluar dari Voice Channel dan bot sendirian selama > 60 detik, bot otomatis memutus sesi WebSocket dan keluar untuk menghemat kuota token.
FR-2: Percakapan Suara Real-Time & Barge-In
 * Full-Duplex Streaming: Bot mendengarkan dan berbicara secara simultan tanpa sistem giliran kaku.
 * Interupsi Otomatis (Barge-In): Ketika bot sedang berbicara dan terdeteksi suara anggota komunitas yang mulai menyela, bot wajib menghentikan pemutaran audio (audio player stop) dan mengosongkan antrean buffer dalam waktu < 200 ms untuk mendengarkan input baru.
 * Kustomisasi Suara: Mendukung pemilihan profil suara bawaan Gemini Live API (seperti Puck, Charon, Kore, Fenrir, Aoede) melalui konfigurasi.
FR-3: Efisiensi Token & Manajemen Sesi Panjang
 * Client-Side Voice Activity Detection (VAD): Bot hanya mengalirkan paket audio ke Gemini ketika level desibel suara pengguna melewati ambang batas (threshold) tertentu, ditambah tail buffer 500 ms setelah pengguna berhenti bicara. Suara hening (dead air) tidak dikirim agar tidak memboroskan kuota TPM (Tokens Per Minute).
 * Context Window Compression: Mengaktifkan kompresi jendela konteks bawaan Live API agar akumulasi token riwayat obrolan lama dipangkas otomatis selama sesi berlangsung.
 * Seamless Session Resumption: Menangani batas durasi sesi WebSocket bawaan Gemini (10–15 menit) dengan melakukan penyambungan ulang (reconnect) secara otomatis di latar belakang tanpa memutus kehadiran bot di Discord.
FR-4: Mesin Multi-Key Round-Robin & Automatic Fallback
Sistem manajemen API key wajib mendukung jumlah key dinamis (N \ge 2) dengan aturan berikut:
 * Isolasi Proyek: Setiap API key dalam pool didesain untuk berasal dari Proyek Google Cloud/AI Studio yang berbeda (karena kuota Free Tier dihitung per proyek, bukan per key).
 * Mode Round-Robin: Setiap kali sesi /join baru dimulai atau sesi mengalami session resumption, sistem memilih key aktif berikutnya secara berurutan (Key 1 \rightarrow Key 2 \rightarrow Key 3 \rightarrow kembali ke Key 1) untuk meratakan beban TPM.
 * Instant Fallback saat Error: Jika koneksi aktif mengalami error 429 (Resource Exhausted / TPM Limit), 503 (Service Unavailable), atau kuota habis di tengah obrolan:
   * Key bermasalah ditandai status COOLDOWN selama durasi yang dapat dikonfigurasi (default: 60 detik).
   * Sistem langsung mengambil key sehat berikutnya dari pool dan menyambung ulang sesi WebSocket secara otomatis (< 1 detik) tanpa mengeluarkan bot dari Voice Channel.
 * Model Fallback Cascade (Opsional): Jika seluruh API key sedang dalam status COOLDOWN pada model utama (misal gemini-4-live atau gemini-3-flash-live berbatas 65K TPM), sistem dapat otomatis menurunkan sementara ke model cadangan berkapasitas TPM lebih besar (misal gemini-2.5-flash-native-audio-dialog berbatas 1M TPM).
FR-5: Fleksibilitas Konfigurasi & Persona
 * Hot-Reload Configuration: Perubahan daftar API key, model, maupun parameter VAD dapat dimuat ulang menggunakan perintah /reload tanpa mematikan proses bot.
 * Dynamic Persona Switcher: Anggota dapat mengganti gaya bicara dan peran asisten secara langsung melalui /persona [nama_preset] (misal: Asisten Santai, Penerjemah Inggris-Indo, Moderator Game, atau Custom Prompt).
 * Mode Aktivasi Ganda: Mendukung pemilihan mode Open VAD (merespons semua obrolan yang masuk) atau Wake-Word / Mention Mode (hanya merespons jika dipanggil namanya atau di-trigger melalui perintah).
FR-6: Dukungan Transkrip & Mode Teks Hibrida
 * Live Transcript Logging (Opsional): Dapat mengaktifkan pengiriman transkrip teks dari ucapan pengguna dan balasan suara bot ke text channel khusus agar obrolan terdokumentasi.
 * Text Chat Fallback: Jika bot di-mention di text channel saat tidak berada di voice channel, bot tetap dapat membalas menggunakan model teks ringan (misal gemini-3.5-flash-lite dengan kuota 500 RPD) menggunakan pool API key yang sama.
4. Kebutuhan Non-Fungsional (Non-Functional Requirements)
| Kategori | Spesifikasi Target |
|---|---|
| Performa & Memori | Penggunaan RAM saat idle < 80 MB; saat aktif di 1 voice channel < 150 MB. Beban CPU rata-rata < 10% pada 1 vCPU. |
| Kecepatan Failover | Perpindahan dari API key yang terkena limit ke API key cadangan selesai dalam waktu \le 1.000 ms. |
| Stabilitas & Recovery | Dilengkapi mekanisme auto-reconnect terhadap pemutusan jaringan Discord Voice Gateway maupun WebSocket API tanpa unhandled promise rejection (anti-crash). |
| Keamanan Kredensial | Seluruh token Discord dan daftar API key disimpan di file .env yang terisolasi dari kode sumber dan tidak pernah dicetak secara utuh ke log publik (hanya menampilkan 4 karakter terakhir saat /status). |
5. Penanganan Kasus Khusus (Edge Cases)
| Skenario / Edge Case | Perilaku Sistem yang Diharapkan |
|---|---|
| Banyak user bicara bersamaan di Voice Channel | Menggunakan mekanisme Speaker Lock atau pencampuran aliran audio (audio mixer) sederhana dengan prioritas pada pembicara pertama hingga jeda 500 ms, sehingga audio tidak bertabrakan menjadi derau yang merusak transkripsi AI. |
| Semua API key dalam pool terkena limit bersamaan | Bot tidak crash; bot memutar pesan suara lokal singkat (atau mengirim pesan teks) bahwa kapasitas sedang penuh dan akan otomatis aktif kembali setelah timer cooldown tercepat selesai. |
| API key tidak valid / terhapus | Key otomatis ditandai INVALID (dikeluarkan dari rotasi aktif) dan sistem mencatat peringatan di konsol admin sambil tetap berjalan menggunakan sisa key yang valid. |
| Koneksi internet host tidak stabil | Menjalankan exponential backoff (jeda 1s, 2s, 4s, maksimal 15s) untuk menyambungkan kembali WebSocket dan koneksi suara Discord. |
6. Struktur Konfigurasi & Kriteria Keberhasilan
Contoh Struktur Konfigurasi (config.json / .env)
Untuk menjamin fleksibilitas, seluruh parameter inti diatur melalui struktur berikut:
{
  "rotationStrategy": "round-robin",
  "cooldownSeconds": 60,
  "apiKeys": [
    { "label": "Project-Utama", "key": "AIzaSy...", "enabled": true },
    { "label": "Project-Backup-1", "key": "AIzaSy...", "enabled": true },
    { "label": "Project-Backup-2", "key": "AIzaSy...", "enabled": true }
  ],
  "models": {
    "primaryLive": "gemini-3-flash-live",
    "fallbackLive": "gemini-2.5-flash-native-audio-dialog",
    "textFallback": "gemini-3.5-flash-lite"
  },
  "voiceSettings": {
    "voiceName": "Aoede",
    "vadSilenceThresholdDb": -45,
    "vadSilenceDurationMs": 500,
    "enableTranscriptChannel": true,
    "autoDisconnectEmptySeconds": 60
  },
  "defaultPersona": "Kamu adalah asisten suara komunitas Discord yang ramah, responsif, berbicara bahasa Indonesia santai, dan menjawab secara ringkas."
}

Kriteria Penerimaan (Acceptance Criteria)
 * Bot berhasil bergabung ke Voice Channel, mendengar suara manusia, dan membalas dengan suara dalam waktu < 1 detik.
 * Fitur barge-in berfungsi: suara bot langsung berhenti saat pengguna menyela pembicaraan.
 * Simulasi error 429 pada Project-Utama secara otomatis mengalihkan sesi ke Project-Backup-1 tanpa memutus bot dari Voice Channel.
 * Bot tetap berjalan stabil selama minimal 2 jam sesi obrolan berkelanjutan tanpa kebocoran memori (memory leak) atau crash.

