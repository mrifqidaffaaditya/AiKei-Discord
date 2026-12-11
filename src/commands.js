import { SlashCommandBuilder } from 'discord.js';

export function buildCommands() {
  return [
    new SlashCommandBuilder()
      .setName('join')
      .setDescription('Bergabung ke Voice Channel kamu dan mulai sesi Gemini Live.'),

    new SlashCommandBuilder()
      .setName('leave')
      .setDescription('Memutus sesi Gemini Live dan keluar dari Voice Channel.'),

    new SlashCommandBuilder()
      .setName('reset')
      .setDescription('Menghapus konteks percakapan saat ini dan memulai sesi baru di Voice Channel.'),

    new SlashCommandBuilder()
      .setName('status')
      .setDescription('Menampilkan status API key aktif, kuota/cooldown pool, model, dan durasi sesi.'),

    new SlashCommandBuilder()
      .setName('reload')
      .setDescription('Memuat ulang konfigurasi (.env & config.json) tanpa mematikan bot.'),

    new SlashCommandBuilder()
      .setName('persona')
      .setDescription('Mengganti gaya bicara dan peran asisten secara dinamis.')
      .addStringOption((opt) =>
        opt
          .setName('preset')
          .setDescription('Pilih preset persona')
          .setRequired(true)
          .addChoices(
            { name: 'Asisten Santai', value: 'Asisten Santai' },
            { name: 'Penerjemah Inggris-Indo', value: 'Penerjemah Inggris-Indo' },
            { name: 'Moderator Game', value: 'Moderator Game' },
            { name: 'Custom', value: 'Custom' }
          )
      )
      .addStringOption((opt) =>
        opt
          .setName('custom_prompt')
          .setDescription('Instruksi persona kustom (wajib jika memilih Custom)')
          .setRequired(false)
      ),

    new SlashCommandBuilder()
      .setName('mode')
      .setDescription('Mengatur mode aktivasi suara asisten.')
      .addStringOption((opt) =>
        opt
          .setName('aktivasi')
          .setDescription('Pilih mode aktivasi')
          .setRequired(true)
          .addChoices(
            { name: 'Open VAD (Respons semua obrolan)', value: 'open' },
            { name: 'Wake-Word / Mention Mode', value: 'mention' }
          )
      ),
  ].map((cmd) => cmd.toJSON());
}
