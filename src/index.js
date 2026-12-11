import { Client, EmbedBuilder, Events, GatewayIntentBits, REST, Routes } from 'discord.js';
import { loadConfig } from './config.js';
import { KeyPoolManager } from './key-pool.js';
import { GuildVoiceSession } from './voice-session.js';
import { generateTextFallbackReply } from './gemini-text.js';
import { buildCommands } from './commands.js';

let config = loadConfig();
const keyPool = new KeyPoolManager(config.apiKeys, {
  cooldownSeconds: config.cooldownSeconds,
});

/** @type {Map<string, GuildVoiceSession>} guildId -> session */
const activeSessions = new Map();
/** @type {Map<string, { name: string, prompt: string }>} guildId -> persona override */
const guildPersonas = new Map();

function formatDuration(totalSeconds) {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  if (hrs > 0) return `${hrs}j ${mins}m ${secs}d`;
  if (mins > 0) return `${mins}m ${secs}d`;
  return `${secs}d`;
}

async function registerSlashCommands(client) {
  const { token, clientId, guildId } = config.discord;
  const effectiveClientId = clientId || client.user?.id;
  if (!token || !effectiveClientId) return;

  try {
    const rest = new REST({ version: '10' }).setToken(token);
    const commands = buildCommands();
    if (guildId) {
      await rest.put(Routes.applicationGuildCommands(effectiveClientId, guildId), { body: commands });
      console.log(`[Discord] Registered ${commands.length} guild slash commands (${guildId}).`);
    } else {
      await rest.put(Routes.applicationCommands(effectiveClientId), { body: commands });
      console.log(`[Discord] Registered ${commands.length} global slash commands.`);
    }
  } catch (err) {
    console.warn('[Discord] Failed to auto-register slash commands:', err.message);
  }
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`[Discord] Logged in as ${readyClient.user.tag} | API Keys in pool: ${keyPool.size}`);
  await registerSlashCommands(readyClient);
});

client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  const guildId = oldState.guild?.id || newState.guild?.id;
  if (!guildId) return;
  const session = activeSessions.get(guildId);
  if (session) {
    session.checkEmptyChannel();
  }
});

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot || !message.guild) return;
  if (!message.mentions.has(client.user)) return;

  // FR-6: Text Chat Fallback only when bot is NOT in a voice channel in this guild
  if (activeSessions.has(message.guild.id)) return;

  const cleanPrompt = message.content
    .replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '')
    .trim();

  if (!cleanPrompt) {
    await message.reply('Halo! Gunakan `/join` di Voice Channel untuk ngobrol suara, atau mention aku dengan pertanyaan teks.');
    return;
  }

  try {
    await message.channel.sendTyping();
    const persona = guildPersonas.get(message.guild.id)?.prompt || config.defaultPersona;
    const result = await generateTextFallbackReply(keyPool, config, cleanPrompt, persona);
    const replyText =
      result.text.length > 1950 ? `${result.text.slice(0, 1947)}...` : result.text;
    await message.reply(replyText);
  } catch (err) {
    await message.reply(`⚠️ Gagal memproses pesan: ${err.message}`);
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  const guildId = interaction.guildId;
  if (!guildId) {
    await interaction.reply({ content: 'Perintah ini hanya bisa digunakan di dalam server.', ephemeral: true });
    return;
  }

  try {
    switch (interaction.commandName) {
      case 'join': {
        if (keyPool.size === 0) {
          await interaction.reply({
            content: '❌ Belum ada Gemini API key yang dikonfigurasi di `.env` atau `config.json`.',
            ephemeral: true,
          });
          return;
        }

        const member = await interaction.guild.members.fetch(interaction.user.id);
        const voiceChannel = member.voice?.channel;
        if (!voiceChannel) {
          await interaction.reply({
            content: '❌ Kamu harus berada di Voice Channel terlebih dahulu.',
            ephemeral: true,
          });
          return;
        }

        const existing = activeSessions.get(guildId);
        if (existing) {
          existing.destroy('Rejoining via /join');
        }

        await interaction.deferReply();

        const session = new GuildVoiceSession({
          guild: interaction.guild,
          voiceChannel,
          textChannel: interaction.channel,
          keyPool,
          config,
          onCleanup: (id) => activeSessions.delete(id),
        });

        const savedPersona = guildPersonas.get(guildId);
        if (savedPersona) {
          session.gemini.personaName = savedPersona.name;
          session.gemini.personaPrompt = savedPersona.prompt;
        }

        activeSessions.set(guildId, session);
        await session.start();

        const activeKey = session.gemini.activeKey;
        const keyInfo = activeKey ? `${activeKey.label} (${activeKey.masked})` : 'Menunggu pool...';
        await interaction.editReply(
          `🎙️ Bergabung ke **${voiceChannel.name}**!\n• Model: \`${session.gemini.activeModel || config.models.primaryLive}\`\n• API Key: \`${keyInfo}\`\n• Mode: \`${session.gemini.activationMode}\``
        );
        break;
      }

      case 'leave': {
        const session = activeSessions.get(guildId);
        if (!session) {
          await interaction.reply({ content: 'Bot sedang tidak berada di Voice Channel.', ephemeral: true });
          return;
        }
        session.destroy('/leave command');
        await interaction.reply('👋 Sesi Gemini Live ditutup dan bot keluar dari Voice Channel.');
        break;
      }

      case 'reset': {
        const session = activeSessions.get(guildId);
        if (!session) {
          await interaction.reply({ content: 'Bot sedang tidak berada di Voice Channel.', ephemeral: true });
          return;
        }
        await interaction.deferReply();
        await session.gemini.resetContext();
        await interaction.editReply('🔄 Konteks percakapan di-reset. Sesi Gemini Live baru telah dimulai!');
        break;
      }

      case 'status': {
        const session = activeSessions.get(guildId);
        const statusInfo = session?.getStatus();
        const activeModel = statusInfo?.activeModel || config.models.primaryLive;
        const poolSnapshot = keyPool.getStatusSnapshot(activeModel);

        const embed = new EmbedBuilder()
          .setTitle('📊 Status Gemini Live Voice Assistant')
          .setColor(session ? 0x2ecc71 : 0x95a5a6)
          .addFields(
            {
              name: 'Sesi Voice',
              value: session
                ? `🟢 Aktif di **${statusInfo.channelName}** (${formatDuration(statusInfo.durationSec)})`
                : '⚪ Tidak aktif',
              inline: false,
            },
            {
              name: 'Model & Key Aktif',
              value: session
                ? `• Model: \`${activeModel}\`${statusInfo.isFallbackModel ? ' (Fallback)' : ''}\n• Key: #${(statusInfo.activeKey?.index ?? 0) + 1} **${statusInfo.activeKey?.label || '-'}** (\`${statusInfo.activeKey?.masked || '****'}\`)`
                : `• Primary: \`${config.models.primaryLive}\`\n• Fallback: \`${config.models.fallbackLive}\``,
              inline: true,
            },
            {
              name: 'Persona & Mode',
              value: `• Persona: \`${statusInfo?.personaName || guildPersonas.get(guildId)?.name || 'Asisten Santai'}\`\n• Mode: \`${statusInfo?.activationMode || config.voiceSettings.activationMode}\``,
              inline: true,
            }
          );

        const keyLines =
          poolSnapshot.length > 0
            ? poolSnapshot.map((k) => {
                const icon = k.status === 'READY' ? '🟢' : k.status === 'COOLDOWN' ? '🟡' : '🔴';
                const extra = k.status === 'COOLDOWN' ? ` (${k.cooldownRemainingSec}s)` : '';
                return `${icon} **#${k.number} ${k.label}** (\`${k.masked}\`) — \`${k.status}${extra}\` | Uses: ${k.totalUses}`;
              })
            : ['Tidak ada API key di pool.'];

        embed.addFields({
          name: `API Key Pool (${poolSnapshot.length})`,
          value: keyLines.join('\n'),
          inline: false,
        });

        await interaction.reply({ embeds: [embed] });
        break;
      }

      case 'reload': {
        config = loadConfig();
        keyPool.reload(config.apiKeys, config.cooldownSeconds);
        for (const [, session] of activeSessions) {
          session.applyConfig(config);
        }
        await interaction.reply(
          `♻️ Konfigurasi dimuat ulang! Total API Key aktif di pool: **${keyPool.size}**.`
        );
        break;
      }

      case 'persona': {
        const preset = interaction.options.getString('preset', true);
        const customPrompt = interaction.options.getString('custom_prompt');

        let prompt;
        if (preset === 'Custom') {
          if (!customPrompt?.trim()) {
            await interaction.reply({
              content: '❌ Masukkan `custom_prompt` jika memilih preset `Custom`.',
              ephemeral: true,
            });
            return;
          }
          prompt = customPrompt.trim();
        } else {
          prompt = config.personas?.[preset] || config.defaultPersona;
        }

        guildPersonas.set(guildId, { name: preset, prompt });
        const session = activeSessions.get(guildId);
        if (session) {
          await interaction.deferReply();
          await session.gemini.setPersona(preset, prompt);
          await interaction.editReply(`🎭 Persona diganti ke **${preset}** dan sesi diperbarui.`);
        } else {
          await interaction.reply(`🎭 Persona default server disetel ke **${preset}**.`);
        }
        break;
      }

      case 'mode': {
        const mode = interaction.options.getString('aktivasi', true);
        config.voiceSettings.activationMode = mode;
        const session = activeSessions.get(guildId);
        if (session) {
          await interaction.deferReply();
          await session.gemini.setActivationMode(mode);
          await interaction.editReply(
            `🎚️ Mode aktivasi diubah ke **${mode === 'open' ? 'Open VAD' : 'Wake-Word / Mention'}**.`
          );
        } else {
          await interaction.reply(
            `🎚️ Mode aktivasi disetel ke **${mode === 'open' ? 'Open VAD' : 'Wake-Word / Mention'}**.`
          );
        }
        break;
      }

      default:
        await interaction.reply({ content: 'Perintah tidak dikenali.', ephemeral: true });
    }
  } catch (err) {
    console.error(`[Discord] Error handling /${interaction.commandName}:`, err);
    const msg = `⚠️ Terjadi kesalahan: ${err.message}`;
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(msg).catch(() => {});
    } else {
      await interaction.reply({ content: msg, ephemeral: true }).catch(() => {});
    }
  }
});

// Anti-crash global handlers (NFR: Stabilitas & Recovery)
process.on('unhandledRejection', (reason) => {
  console.error('[Process] Unhandled Rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[Process] Uncaught Exception:', err);
});

if (!config.discord.token) {
  console.error('Error: DISCORD_TOKEN belum diatur. Salin .env.example menjadi .env dan isi kredensialnya.');
  process.exit(1);
}

client.login(config.discord.token);
