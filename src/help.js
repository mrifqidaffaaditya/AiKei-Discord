// Menu bantuan terpadu untuk AiKei Bot: asisten suara (Gemini Live) + agent teks.
// Dibagi menjadi beberapa chunk agar setiap pesan di bawah batas 2000 karakter Discord.
// Prefix teks utama diseragamkan ke `ak`; `!ai` tetap diterima sebagai alias lama.
// Sumber tunggal untuk: /help, ak help, !ai help.

const CHUNK_1 = `**🤖 AiKei Bot — Menu & Perintah**
Prefix teks utama: \`ak\` (bisa diubah via COMMAND_PREFIX). Prefix lama \`!ai\` tetap berfungsi sebagai alias. Semua perintah juga tersedia sebagai slash \`/\`.

━━━━━━━━━━━━━━━━━━
🎙️ **VOICE ASSISTANT** — \`ak <perintah>\` atau \`/<perintah>\`
> \`ak join\` · \`/join\` — Gabung voice & mulai Gemini Live
> \`ak leave\` · \`/leave\` — Keluar dari voice channel
> \`ak reset\` · \`/reset\` — Reset konteks percakapan suara
> \`ak status\` · \`/status\` — Status API key, kuota, model, durasi
> \`ak reload\` · \`/reload\` — Muat ulang konfigurasi
> \`ak persona <preset>\` · \`/persona\` — Ganti gaya bicara
> \`ak mode <open|mention>\` · \`/mode\` — Mode aktivasi suara
> \`ak help\` — Tampilkan menu ini

💬 **CHAT AGENT**
> Mention bot, kirim DM, atau chat di channel hasil \`/setup\`. Agent memakai tools, memory, vision, skills, dan MCP.

🛡️ **ADMIN SERVER** *(izin Manage Server)*
> \`/setup\` · \`ak setup\` — Izinkan bot merespons di channel ini
> \`/remove-channel\` · \`ak remove-channel\` — Hapus izin channel
> \`/set-personality <teks>\` · \`ak set-personality <teks>\` — Ubah sifat bot
> \`/toggle-clear\` · \`ak toggle-clear\` — Izinkan/larang user hapus data
> \`/purge-server\` · \`ak purge-server\` — Hapus SEMUA data server
> \`/clear-history\` · \`ak clear-history\` — Hapus riwayat obrolan server`;

const CHUNK_2 = `⚙️ **MANAJEMEN TOOLS** *(Admin)*
> \`/tool-list\` · \`ak tool-list\` — Lihat daftar tool built-in
> \`/tool-enable <nama>\` · \`ak tool-enable <nama>\` — Aktifkan tool
> \`/tool-disable <nama>\` · \`ak tool-disable <nama>\` — Nonaktifkan tool

📦 **MANAJEMEN SKILL** *(Admin / User)*
> \`/skill-list\` · \`ak skill-list\` — Daftar skill aktif
> \`/skill-info <nama>\` · \`ak skill-info <nama>\` — Detail skill
> \`/skill-run <nama> [input]\` · \`ak skill-run <nama> [input]\` — Jalankan skill manual
> \`/skill-create\` *(slash saja)* — Buat skill baru (Admin)
> \`/skill-delete <nama>\` · \`ak skill-delete <nama>\` — Hapus skill (Admin)
> \`/skill-enable <nama>\` · \`ak skill-enable <nama>\` — Aktifkan skill (Admin)
> \`/skill-disable <nama>\` · \`ak skill-disable <nama>\` — Nonaktifkan skill (Admin)
> \`/skill-install <url>\` · \`ak skill-install <url>\` — Pasang skill dari link JSON (Admin)

🔌 **MCP — BOT OWNER**
> \`/mcp-list\` · \`ak mcp-list\` — Daftar server MCP
> \`/mcp-tools <server>\` · \`ak mcp-tools <server>\` — Tools milik server MCP
> \`/mcp-enable <server>\` · \`ak mcp-enable <server>\` — Aktifkan server
> \`/mcp-disable <server>\` · \`ak mcp-disable <server>\` — Nonaktifkan server
> \`/mcp-reconnect <server>\` · \`ak mcp-reconnect <server>\` — Sambungkan ulang
> \`ak mcp-install <url|npx>\` *(teks saja; juga via \`!ai\`)* — Pasang server MCP baru
> \`/debug\` · \`ak debug\` — Toggle mode debug (Owner)

👤 **PERINTAH USER**
> \`/clear-memory\` · \`ak clear-memory\` — Hapus memory bot tentang kamu
> \`/help\` · \`ak help\` · \`!ai help\` — Tampilkan menu ini`;

export const HELP_CHUNKS = [CHUNK_1, CHUNK_2];
