import { Client, EmbedBuilder, Events, GatewayIntentBits, REST, Routes } from 'discord.js';
import { loadConfig } from './config.js';
import { KeyPoolManager } from './key-pool.js';
import { GuildVoiceSession } from './voice-session.js';
import { generateTextFallbackReply } from './gemini-text.js';
import { buildCommands, parsePrefixCommand } from './commands.js';
import { logError, logInfo, logWarn } from './logger.js';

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

async function registerSlashCommandsForGuild(rest, clientId, guildId, commands) {
  try {
    await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: commands });
    logInfo('Discord', `Registered ${commands.length} guild slash commands (${guildId}).`);
  } catch (err) {
    logWarn('Discord', `Failed to register slash commands for guild ${guildId}: ${err.message}`);
  }
}

async function registerSlashCommands(client) {
  const { token, clientId, guildId } = config.discord;
  const effectiveClientId = clientId || client.user?.id;
  if (!token || !effectiveClientId) return;

  const rest = new REST({ version: '10' }).setToken(token);
  const commands = buildCommands();

  if (guildId) {
    await registerSlashCommandsForGuild(rest, effectiveClientId, guildId, commands);
    return;
  }

  // Register per-guild so slash commands appear immediately in all joined servers
  for (const [id] of client.guilds.cache) {
    await registerSlashCommandsForGuild(rest, effectiveClientId, id, commands);
  }

  // Also register globally as fallback (may take up to 1 hour on Discord side)
  try {
    await rest.put(Routes.applicationCommands(effectiveClientId), { body: commands });
    console.log(`[Discord] Registered ${commands.length} global slash commands.`);
  } catch (err) {
    console.warn('[Discord] Failed to register global slash commands:', err.message);
  }
}

/**
 * Resolve persona preset name from slash command or prefix command argument.
 */
function resolvePersonaArgs(rawInput) {
  const input = (rawInput || '').trim();
  if (!input) return { error: 'Masukkan nama preset (`Asisten Santai`, `Penerjemah Inggris-Indo`, `Moderator Game`) atau `Custom <prompt>`.' };

  const presets = Object.keys(config.personas || {});
  const lower = input.toLowerCase();

  // Exact or partial preset match
  const matchedPreset = presets.find((p) => p.toLowerCase() === lower || p.toLowerCase().includes(lower));
  if (matchedPreset) {
    return { preset: matchedPreset, prompt: config.personas[matchedPreset] };
  }

  // Explicit "custom <prompt>"
  if (lower.startsWith('custom ')) {
    const customPrompt = input.slice(7).trim();
    if (!customPrompt) return { error: 'Masukkan prompt setelah `custom`.' };
    return { preset: 'Custom', prompt: customPrompt };
  }

  // Treat arbitrary text as a custom prompt
  return { preset: 'Custom', prompt: input };
}

/**
 * Unified command handler for both Slash Commands and Prefix Commands (`ak <cmd>`).
 */
async function executeCommand(ctx, commandName, params = {}) {
  const { guild, member, channel, source = 'command' } = ctx;
  const guildId = guild.id;
  logInfo(
    'Command',
    `[${source}] user=${member.user?.tag || member.id} guild=${guild.name}(${guildId}) cmd="${commandName}"`
  );

  switch (commandName) {
    case 'help': {
      const p = config.discord.commandPrefix || 'ak';
      await ctx.reply({
        content: [
          `**Perintah AiKei Voice Assistant** (Slash \`/\` atau Prefix \`${p}\`):`,
          `• \`/${'join'}\` / \`${p} join\` — Gabung Voice Channel & mulai sesi Gemini Live`,
          `• \`/${'leave'}\` / \`${p} leave\` — Keluar dari Voice Channel`,
          `• \`/${'reset'}\` / \`${p} reset\` — Reset konteks percakapan`,
          `• \`/${'status'}\` / \`${p} status\` — Cek API key aktif, kuota pool, model & durasi`,
          `• \`/${'reload'}\` / \`${p} reload\` — Muat ulang \`.env\` & \`config.json\``,
          `• \`/${'persona'}\` / \`${p} persona <preset|custom prompt>\` — Ganti gaya bicara`,
          `• \`/${'mode'}\` / \`${p} mode <open|mention>\` — Ganti mode aktivasi suara`,
        ].join('\n'),
      });
      return;
    }

    case 'join': {
      if (keyPool.size === 0) {
        await ctx.reply({
          content: '❌ Belum ada Gemini API key yang dikonfigurasi di `.env` atau `config.json`.',
          ephemeral: true,
        });
        return;
      }

      const voiceChannel = member.voice?.channel;
      if (!voiceChannel) {
        await ctx.reply({
          content: '❌ Kamu harus berada di Voice Channel terlebih dahulu.',
          ephemeral: true,
        });
        return;
      }

      const existing = activeSessions.get(guildId);
      if (existing) {
        existing.destroy('Rejoining via join command');
      }

      await ctx.defer();

      const session = new GuildVoiceSession({
        guild,
        voiceChannel,
        textChannel: channel,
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
      await ctx.editReply(
        `🎙️ Bergabung ke **${voiceChannel.name}**!\n• Model: \`${session.gemini.activeModel || config.models.primaryLive}\`\n• API Key: \`${keyInfo}\`\n• Mode: \`${session.gemini.activationMode}\``
      );
      return;
    }

    case 'leave': {
      const session = activeSessions.get(guildId);
      if (!session) {
        await ctx.reply({ content: 'Bot sedang tidak berada di Voice Channel.', ephemeral: true });
        return;
      }
      session.destroy('leave command');
      await ctx.reply('👋 Sesi Gemini Live ditutup dan bot keluar dari Voice Channel.');
      return;
    }

    case 'reset': {
      const session = activeSessions.get(guildId);
      if (!session) {
        await ctx.reply({ content: 'Bot sedang tidak berada di Voice Channel.', ephemeral: true });
        return;
      }
      await ctx.defer();
      await session.gemini.resetContext();
      await ctx.editReply('🔄 Konteks percakapan di-reset. Sesi Gemini Live baru telah dimulai!');
      return;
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

      await ctx.reply({ embeds: [embed] });
      return;
    }

    case 'reload': {
      config = loadConfig();
      keyPool.reload(config.apiKeys, config.cooldownSeconds);
      for (const [, session] of activeSessions) {
        session.applyConfig(config);
      }
      await ctx.reply(
        `♻️ Konfigurasi dimuat ulang! Total API Key aktif di pool: **${keyPool.size}**.`
      );
      return;
    }

    case 'persona': {
      let preset = params.preset;
      let prompt = params.customPrompt;

      if (params.rawInput !== undefined) {
        const resolved = resolvePersonaArgs(params.rawInput);
        if (resolved.error) {
          await ctx.reply({ content: `❌ ${resolved.error}`, ephemeral: true });
          return;
        }
        preset = resolved.preset;
        prompt = resolved.prompt;
      } else if (preset === 'Custom') {
        if (!prompt?.trim()) {
          await ctx.reply({
            content: '❌ Masukkan `custom_prompt` jika memilih preset `Custom`.',
            ephemeral: true,
          });
          return;
        }
        prompt = prompt.trim();
      } else {
        prompt = config.personas?.[preset] || config.defaultPersona;
      }

      guildPersonas.set(guildId, { name: preset, prompt });
      const session = activeSessions.get(guildId);
      if (session) {
        await ctx.defer();
        await session.gemini.setPersona(preset, prompt);
        await ctx.editReply(`🎭 Persona diganti ke **${preset}** dan sesi diperbarui.`);
      } else {
        await ctx.reply(`🎭 Persona default server disetel ke **${preset}**.`);
      }
      return;
    }

    case 'mode': {
      const mode = (params.mode || '').toLowerCase();
      if (mode !== 'open' && mode !== 'mention') {
        await ctx.reply({
          content: '❌ Mode harus `open` atau `mention`. Contoh: `ak mode open` atau `ak mode mention`.',
          ephemeral: true,
        });
        return;
      }
      config.voiceSettings.activationMode = mode;
      const session = activeSessions.get(guildId);
      if (session) {
        await ctx.defer();
        await session.gemini.setActivationMode(mode);
        await ctx.editReply(
          `🎚️ Mode aktivasi diubah ke **${mode === 'open' ? 'Open VAD' : 'Wake-Word / Mention'}**.`
        );
      } else {
        await ctx.reply(
          `🎚️ Mode aktivasi disetel ke **${mode === 'open' ? 'Open VAD' : 'Wake-Word / Mention'}**.`
        );
      }
      return;
    }

    default:
      await ctx.reply({
        content: `Perintah tidak dikenali. Ketik \`${config.discord.commandPrefix || 'ak'} help\` untuk daftar perintah.`,
        ephemeral: true,
      });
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
  logInfo(
    'Discord',
    `Logged in as ${readyClient.user.tag} | Guilds: ${readyClient.guilds.cache.size} | API Keys: ${keyPool.size} | Prefix: "${config.discord.commandPrefix}"`
  );
  await registerSlashCommands(readyClient);
});

client.on(Events.GuildCreate, async (guild) => {
  const { token, clientId } = config.discord;
  const effectiveClientId = clientId || client.user?.id;
  if (!token || !effectiveClientId) return;
  const rest = new REST({ version: '10' }).setToken(token);
  await registerSlashCommandsForGuild(rest, effectiveClientId, guild.id, buildCommands());
});

client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  const guildId = oldState.guild?.id || newState.guild?.id;
  if (!guildId) return;
  const session = activeSessions.get(guildId);
  if (session) {
    const userTag = newState.member?.user?.tag || oldState.member?.user?.tag || newState.id;
    if (oldState.channelId !== newState.channelId) {
      logInfo(
        `VoiceState:${guildId}`,
        `${userTag}: ${oldState.channel?.name || 'none'} -> ${newState.channel?.name || 'none'}`
      );
    }
    session.checkEmptyChannel();
  }
});

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot || !message.guild) return;

  // 1. Check alternative prefix command (e.g., "ak join", "ak leave", "ak status")
  const prefix = config.discord.commandPrefix || 'ak';
  const parsed = parsePrefixCommand(message.content, prefix);
  if (parsed) {
    let statusMessage = null;
    const ctx = {
      source: `prefix:${prefix}`,
      guild: message.guild,
      member: message.member || (await message.guild.members.fetch(message.author.id)),
      channel: message.channel,
      reply: (payload) => {
        const opts = typeof payload === 'string' ? { content: payload } : { ...payload };
        delete opts.ephemeral;
        return message.reply(opts);
      },
      defer: async () => {
        await message.channel.sendTyping();
      },
      editReply: async (payload) => {
        const opts = typeof payload === 'string' ? { content: payload } : payload;
        if (statusMessage) {
          return statusMessage.edit(opts);
        }
        statusMessage = await message.reply(opts);
        return statusMessage;
      },
    };

    try {
      await executeCommand(ctx, parsed.command, {
        rawInput: parsed.rawArgs,
        mode: parsed.args[0],
      });
    } catch (err) {
      console.error(`[Discord] Error handling prefix "${prefix} ${parsed.command}":`, err);
      await message.reply(`⚠️ Terjadi kesalahan: ${err.message}`).catch(() => {});
    }
    return;
  }

  // 2. FR-6: Text Chat Fallback when bot is @mentioned while NOT in a voice channel
  if (!message.mentions.has(client.user)) return;
  if (activeSessions.has(message.guild.id)) return;

  const cleanPrompt = message.content
    .replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '')
    .trim();

  if (!cleanPrompt) {
    await message.reply(
      `Halo! Gunakan \`/join\` atau \`${prefix} join\` di Voice Channel untuk ngobrol suara, atau mention aku dengan pertanyaan teks.`
    );
    return;
  }

  try {
    logInfo('TextFallback', `Mention from ${message.author.tag} in #${message.channel.name}: "${cleanPrompt}"`);
    await message.channel.sendTyping();
    const persona = guildPersonas.get(message.guild.id)?.prompt || config.defaultPersona;
    const result = await generateTextFallbackReply(keyPool, config, cleanPrompt, persona);
    logInfo('TextFallback', `Reply sent via ${result.keyLabel}(${result.keyMasked}) model=${result.model}`);
    const replyText =
      result.text.length > 1950 ? `${result.text.slice(0, 1947)}...` : result.text;
    await message.reply(replyText);
  } catch (err) {
    logError('TextFallback', 'Failed to generate text reply:', err.message);
    await message.reply(`⚠️ Gagal memproses pesan: ${err.message}`);
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  if (!interaction.guild) {
    await interaction.reply({ content: 'Perintah ini hanya bisa digunakan di dalam server.', ephemeral: true });
    return;
  }

  const member =
    interaction.member && 'voice' in interaction.member
      ? interaction.member
      : await interaction.guild.members.fetch(interaction.user.id);

  const ctx = {
    source: 'slash',
    guild: interaction.guild,
    member,
    channel: interaction.channel,
    reply: (payload) => interaction.reply(payload),
    defer: () => interaction.deferReply(),
    editReply: (payload) => interaction.editReply(payload),
  };

  try {
    await executeCommand(ctx, interaction.commandName, {
      preset:
        interaction.commandName === 'persona'
          ? interaction.options.getString('preset', true)
          : undefined,
      customPrompt:
        interaction.commandName === 'persona'
          ? interaction.options.getString('custom_prompt')
          : undefined,
      mode:
        interaction.commandName === 'mode'
          ? interaction.options.getString('aktivasi', true)
          : undefined,
    });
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
