import { SlashCommandBuilder } from 'discord.js';
import { commands as agentCommands } from './register-commands.js';

/**
 * Command slash khusus voice (Gemini Live).
 */
function buildVoiceCommands() {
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

/**
 * Gabungan semua slash command: voice (Gemini Live) + agent (tools/skills/mcp/admin).
 * Didaftarkan oleh index.js (ready & guild-create) dan deploy-commands.js.
 */
export function buildCommands() {
  return [...buildVoiceCommands(), ...agentCommands];
}

/**
 * Parse alternative prefix text commands like `ak join`, `ak status`, `ak persona Custom ...`, `ak mode open`.
 * @param {string} content
 * @param {string} [prefix='ak']
 * @returns {{ command: string, args: string[], rawArgs: string } | null}
 */
export function parsePrefixCommand(content, prefix = 'ak') {
  const trimmed = (content || '').trim();
  if (!trimmed) return null;

  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = trimmed.match(new RegExp(`^${escaped}(?:\\s+([a-zA-Z0-9_-]+)(?:\\s+([\\s\\S]+))?)?$`, 'i'));
  if (!match) return null;

  const command = (match[1] || 'help').toLowerCase();
  const rawArgs = (match[2] || '').trim();
  const args = rawArgs ? rawArgs.split(/\s+/) : [];
  return { command, args, rawArgs };
}
