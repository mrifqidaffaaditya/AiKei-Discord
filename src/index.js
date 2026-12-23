import {
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  Partials,
  REST,
  Routes,
  ActivityType,
  AttachmentBuilder,
  PermissionFlagsBits,
  MessageFlags,
} from 'discord.js';
import fs from 'node:fs';
import { loadConfig, CONFIG } from './config.js';
import { KeyPoolManager } from './key-pool.js';
import { GuildVoiceSession } from './voice-session.js';
import { buildCommands, parsePrefixCommand } from './commands.js';
import { logError, logInfo, logWarn } from './logger.js';
import { HELP_CHUNKS } from './help.js';
import { getServerMemory, upsertMemory } from './memory.js';
import { addHistory, getHistory } from './history.js';
import { generateReply, extractMemory, shouldExtractMemory } from './ai.js';
import { handleInteraction, handleLegacyCommand } from './agent-commands.js';
import { initDb, isAllowedChannel, getPersonality, db } from './db.js';
import { initMcp } from './mcp/index.js';
import { startObserverCron } from './skills/observer.js';
import { createSkill } from './skills/index.js';
import { setupBrowser } from './browser-setup.js';

let config = loadConfig();
const keyPool = new KeyPoolManager(config.apiKeys, {
  cooldownSeconds: config.cooldownSeconds,
});

/** @type {Map<string, GuildVoiceSession>} guildId -> session */
const activeSessions = new Map();
/** @type {Map<string, { name: string, prompt: string }>} guildId -> persona override */
const guildPersonas = new Map();

// === State & helper untuk agent teks (discord-kei-bot-ai) ===
let debugMode = false;
const MAX_MSG_LENGTH = 2000;

function splitMessage(text, maxLength = MAX_MSG_LENGTH) {
  if (text.length <= maxLength) return [text];
  const chunks = [];
  let remaining = text;
  while (remaining.length > 0) {
    let splitAt = remaining.lastIndexOf('\n', maxLength);
    if (splitAt <= 0) splitAt = maxLength;
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt);
  }
  return chunks;
}

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
function startSpinner(label) {
  let i = 0;
  const id = setInterval(() => {
    process.stdout.write(`\r${SPINNER_FRAMES[i % SPINNER_FRAMES.length]} ${label}`);
    i++;
  }, 80);
  return {
    update(newLabel) { label = newLabel; },
    stop(finalMsg) {
      clearInterval(id);
      process.stdout.write(`\r✅ ${finalMsg}\n`);
    },
    fail(errMsg) {
      clearInterval(id);
      process.stdout.write(`\r❌ ${errMsg}\n`);
    },
  };
}

function startTypingLoop(channel) {
  channel.sendTyping().catch(() => {});
  const id = setInterval(() => {
    channel.sendTyping().catch(() => {});
  }, 8000);
  return () => clearInterval(id);
}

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
    GatewayIntentBits.DirectMessages,
  ],
  partials: [Partials.Channel, Partials.Message, Partials.User, Partials.GuildMember],
});

client.once(Events.ClientReady, async (readyClient) => {
  logInfo(
    'Discord',
    `Logged in as ${readyClient.user.tag} | Guilds: ${readyClient.guilds.cache.size} | API Keys: ${keyPool.size} | Prefix: "${config.discord.commandPrefix}"`
  );

  // Inisialisasi fitur agent (discord-kei-bot-ai). Masing-masing dipisah try/catch
  // agar kegagalan satu komponen (mis. MySQL tidak tersedia) tidak mematikan bot voice.
  try { await setupBrowser(); } catch (e) { console.error('[Browser] setup failed:', e?.message || e); }
  try { await initDb(); console.log('[DB] Database tables initialized.'); } catch (e) { console.error('[DB] init failed:', e?.message || e); }
  try { await initMcp(); console.log('[MCP] Client engine initialized.'); } catch (e) { console.error('[MCP] init failed:', e?.message || e); }
  try { startObserverCron(readyClient); console.log('[Observer] Skill observation cron started.'); } catch (e) { console.error('[Observer] failed:', e?.message || e); }

  try { readyClient.user.setActivity('/help untuk menu', { type: ActivityType.Watching }); } catch { /* abaikan */ }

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

client.on(Events.MessageCreate, async (msg) => {
  if (msg.author.bot) return;

  const isDM = !msg.guild;
  const voicePrefix = config.discord.commandPrefix || 'ak';
  const VOICE_COMMANDS = new Set(['join', 'leave', 'reset', 'status', 'reload', 'persona', 'mode']);

  // ── Router prefix terpadu: `ak` (utama, bisa diubah) dan `!ai` (alias lama) ──
  let unified = null;

  const akParsed = msg.guild ? parsePrefixCommand(msg.content, voicePrefix) : null;
  if (akParsed) {
    unified = {
      command: akParsed.command,
      restArgs: akParsed.args,
      fullArgs: [akParsed.command, ...akParsed.args],
      rawArgs: akParsed.rawArgs,
      via: voicePrefix,
    };
  } else {
    const tm = (msg.content || '').trim().match(/^!ai(?:\s+([\s\S]*))?$/i);
    if (tm) {
      const body = (tm[1] || '').trim();
      const sp = body.search(/\s/);
      const cmd = (sp === -1 ? body : body.slice(0, sp)).toLowerCase();
      const raw = sp === -1 ? '' : body.slice(sp + 1).trim();
      const rest = raw ? raw.split(/\s+/) : [];
      const command = cmd || 'help';
      unified = { command, restArgs: rest, fullArgs: [command, ...rest], rawArgs: raw, via: '!ai' };
    }
  }

  if (unified) {
    const { command, fullArgs, restArgs, rawArgs, via } = unified;
    logInfo('Command', `[${via}] user=${msg.author.tag} guild=${msg.guild?.name || 'DM'} cmd="${command}"`);

    // Help terpadu (guild & DM).
    if (command === 'help') {
      try {
        await msg.reply(HELP_CHUNKS[0]);
        for (let i = 1; i < HELP_CHUNKS.length; i++) {
          await msg.channel.send(HELP_CHUNKS[i]).catch(() => {});
        }
      } catch (e) {
        console.error('[help]', e?.message || e);
      }
      return;
    }

    // Perintah suara (Gemini Live) — hanya di dalam guild.
    if (VOICE_COMMANDS.has(command)) {
      if (!msg.guild || !msg.member) {
        await msg.reply('❌ Perintah suara hanya bisa digunakan di dalam server.').catch(() => {});
        return;
      }

      let statusMessage = null;
      const ctx = {
        source: `prefix:${via}`,
        guild: msg.guild,
        member: msg.member,
        channel: msg.channel,
        reply: (payload) => {
          const opts = typeof payload === 'string' ? { content: payload } : { ...payload };
          delete opts.ephemeral;
          return msg.reply(opts);
        },
        defer: async () => { await msg.channel.sendTyping(); },
        editReply: async (payload) => {
          const opts = typeof payload === 'string' ? { content: payload } : payload;
          if (statusMessage) return statusMessage.edit(opts);
          statusMessage = await msg.reply(opts);
          return statusMessage;
        },
      };

      try {
        await executeCommand(ctx, command, { rawInput: rawArgs, mode: restArgs[0] });
      } catch (err) {
        console.error(`[Discord] Error handling prefix "${via} ${command}":`, err);
        await msg.reply(`⚠️ Terjadi kesalahan pada perintah. Detail telah dicatat di log.`).catch(() => {});
      }
      return;
    }

    // Perintah agent (!ai ... atau ak <perintah-agent>).
    const guildId = isDM ? `dm_${msg.author.id}` : msg.guild.id;
    const userId = msg.author.id;
    const isBotAdmin = CONFIG.adminIds.includes(userId);
    const isServerAdmin = !isDM && !!msg.member?.permissions.has(PermissionFlagsBits.ManageGuild);
    const isTrusted = isBotAdmin || isServerAdmin;
    try {
      const newDebugMode = await handleLegacyCommand(msg, fullArgs, { guildId, userId, isDM, isBotAdmin, isServerAdmin, isTrusted, debug: debugMode });
      if (typeof newDebugMode === 'boolean') debugMode = newDebugMode;
    } catch (err) {
      console.error('[MessageCreate] agent command error:', err);
      await msg.reply('❌ Terjadi kesalahan saat menjalankan perintah.').catch(() => {});
    }
    return;
  }

  // ── Chat bebas agent: DM, channel yang di-setup, atau saat bot di-mention ──
  const guildId = isDM ? `dm_${msg.author.id}` : msg.guild.id;
  const userId = msg.author.id;
  const userTag = isDM ? msg.author.username : (msg.member?.displayName || msg.author.displayName || msg.author.username);
  const isBotAdmin = CONFIG.adminIds.includes(userId);
  const isServerAdmin = !isDM && !!msg.member?.permissions.has(PermissionFlagsBits.ManageGuild);
  const isTrusted = isBotAdmin || isServerAdmin;
  const trust = { userId, guildId, isDM, isBotAdmin, isServerAdmin, isTrusted };
  const isMentioned = msg.mentions.users.has(client.user.id);

  let isSetupChannel = false;
  if (!isDM && msg.guild) {
    try {
      isSetupChannel = await isAllowedChannel(guildId, msg.channel.id);
    } catch {
      isSetupChannel = false;
    }
    if (!isSetupChannel && CONFIG.allowedChannels.includes(msg.channel.id)) isSetupChannel = true;
  }

  if (!isDM && !isSetupChannel && !isMentioned) return;

  // FR-6: saat sesi suara Gemini Live aktif, mention biasa di channel umum
  // (di luar channel setup agent) tidak dibalas via teks agar tidak bersaing dengan voice.
  if (!isDM && isMentioned && !isSetupChannel && activeSessions.has(guildId)) return;

  try {
    let cleanInput = msg.content.replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '').trim();

    const imageAttachments = msg.attachments
      ? [...msg.attachments.values()].filter((att) => att.contentType?.startsWith('image/'))
      : [];

    if (msg.reference) {
      try {
        const referencedMsg = await msg.channel.messages.fetch(msg.reference.messageId);
        if (referencedMsg) {
          const refAuthor = referencedMsg.author.bot ? 'Bot' : (referencedMsg.member?.displayName || referencedMsg.author.username);
          cleanInput = `[Membalas pesan dari ${refAuthor}: "${referencedMsg.content}"]\n\n${cleanInput}`;
        }
      } catch { /* abaikan pesan referensi yang tidak ada */ }
    }

    if (!cleanInput && imageAttachments.length === 0) return;
    if (!cleanInput && imageAttachments.length > 0) cleanInput = 'Tolong analisis gambar ini.';

    console.log(`[Message] Processing from ${msg.author.tag} (${userTag}) in ${guildId} | images: ${imageAttachments.length}`);
    const stopTyping = startTypingLoop(msg.channel);
    const spinner = startSpinner(`[${userTag}] Mengambil data...`);

    try {
      const serverMemory = await getServerMemory(guildId);
      const history = await getHistory(guildId);
      const taggedInput = `[${userTag}]: ${cleanInput}`;

      await addHistory(guildId, 'user', taggedInput, userTag);

      const start = Date.now();

      let serverPersonality = CONFIG.personality;
      if (!isDM) {
        const customPersonality = await getPersonality(guildId);
        if (customPersonality) serverPersonality = customPersonality;
      }

      const userTagMap = { [userId]: userTag };
      const uniqueUserIds = [...new Set(serverMemory.map((m) => m.user_id))];
      if (!isDM && msg.guild) {
        for (const uid of uniqueUserIds) {
          if (!userTagMap[uid]) {
            try {
              const member = await msg.guild.members.fetch(uid).catch(() => null);
              if (member) userTagMap[uid] = member.displayName || member.user.username;
            } catch { /* skip user tidak ditemukan */ }
          }
        }
      }

      spinner.update(`[${userTag}] Generating AI reply...`);

      let visionUserInput = taggedInput;
      if (imageAttachments.length > 0) {
        visionUserInput = [
          { type: 'text', text: taggedInput },
          ...imageAttachments.map((att) => ({ type: 'image_url', image_url: { url: att.url, detail: 'high' } })),
        ];
        console.log(`[Vision] Mengirim ${imageAttachments.length} gambar ke API untuk analisis`);
      }

      const TOOL_ICONS = {
        web_search: '🔍', fetch_url: '🌐', navigate_web: '🖥️', run_code: '💻',
        file_operation: '📁', download_file: '📥', http_request: '📡', create_custom_tool: '🛠️',
      };
      const getToolIcon = (name) => (name.startsWith('mcp__') ? '🔌' : (TOOL_ICONS[name] || '⚙️'));

      function previewArgs(toolName, args) {
        if (!args || Object.keys(args).length === 0) return '';
        if (toolName === 'web_search') return `**"${String(args.query || '').slice(0, 60)}"**`;
        if (toolName === 'fetch_url') { try { return `\`${new URL(args.url).hostname}\``; } catch { return `\`${String(args.url).slice(0, 40)}\``; } }
        if (toolName === 'navigate_web') {
          const steps = args.steps || [];
          if (steps.length === 0) return '';
          const firstAction = steps[0].action || '';
          const hasScreenshot = steps.some((s) => s.action === 'screenshot');
          const firstUrl = steps.find((s) => s.url)?.url || '';
          let preview = `\`${firstAction}\``;
          if (firstUrl) { try { preview += ` \`${new URL(firstUrl).hostname}\``; } catch { /* abaikan */ } }
          if (hasScreenshot) preview += ' 📷';
          preview += steps.length > 1 ? ` +${steps.length - 1} aksi` : '';
          return preview;
        }
        if (toolName === 'run_code') return `lang: \`${args.language || 'js'}\``;
        if (toolName === 'file_operation') return `\`${args.operation || ''}\` → \`${String(args.path || '').slice(0, 30)}\``;
        if (toolName === 'http_request') return `\`${args.method || 'GET'}\` ${String(args.url || '').slice(0, 40)}`;
        if (toolName === 'download_file') { try { return `\`${new URL(args.url).hostname}\``; } catch { return ''; } }
        if (toolName.startsWith('mcp__')) { const parts = toolName.split('__'); return `\`${parts[2] || ''}\``; }
        const first = Object.entries(args)[0];
        return first ? `\`${String(first[1]).slice(0, 40)}\`` : '';
      }

      const progressLog = [];
      let lastProgressEdit = 0;
      const EDIT_THROTTLE_MS = 1500;
      let progressMsg = null;

      function buildProgressText() {
        const elapsed = Math.round((Date.now() - start) / 1000);
        const lines = [`⏳ **Memproses...** *(${elapsed}s)*\n`];
        for (const entry of progressLog) {
          const { icon, label, argsPreview, status, duration } = entry;
          const argStr = argsPreview ? ` — ${argsPreview}` : '';
          if (status === 'running') {
            lines.push(`${icon} \`${label}\`${argStr}`);
          } else if (status === 'done') {
            const durStr = duration ? ` *(${(duration / 1000).toFixed(1)}s)*` : '';
            lines.push(`✅ ~~\`${label}\`~~${argStr}${durStr}`);
          } else if (status === 'error') {
            lines.push(`❌ \`${label}\`${argStr}`);
          }
        }
        return lines.join('\n').slice(0, 1900);
      }

      async function flushProgress(force = false) {
        if (!progressMsg) return;
        const now = Date.now();
        if (!force && now - lastProgressEdit < EDIT_THROTTLE_MS) return;
        lastProgressEdit = now;
        await progressMsg.edit(buildProgressText()).catch(() => {});
      }

      progressMsg = await msg.reply('⏳ **Memproses...**').catch(() => null);

      const onIteration = async () => { await flushProgress(); };
      const onToolStart = async (toolName, args) => {
        const icon = getToolIcon(toolName);
        const argsPreview = previewArgs(toolName, args);
        progressLog.push({ icon, label: toolName, argsPreview, status: 'running', duration: null });
        spinner.update(`[${userTag}] Tool: ${toolName}`);
        await flushProgress(true);
      };
      const onToolEnd = async (toolName, result) => {
        for (let i = progressLog.length - 1; i >= 0; i--) {
          if (progressLog[i].label === toolName && progressLog[i].status === 'running') {
            progressLog[i].status = result.success ? 'done' : 'error';
            progressLog[i].duration = result.duration;
            break;
          }
        }
        await flushProgress(true);
      };

      const progressInterval = setInterval(() => flushProgress(), 10000);

      const timeoutPromise = new Promise((_, reject) => {
        setTimeout(() => reject(new Error('TIMEOUT_EXCEEDED')), CONFIG.agent.timeoutMs);
      });

      const agentPromise = generateReply({
        system: serverPersonality,
        history,
        memory: serverMemory,
        userInput: visionUserInput,
        userTagMap,
        debug: debugMode,
        userId,
        guildId,
        trust,
        onIteration,
        onToolStart,
        onToolEnd,
      });

      let ai;
      try {
        ai = await Promise.race([agentPromise, timeoutPromise]);
      } finally {
        clearInterval(progressInterval);
      }

      let newMem = [];
      if (shouldExtractMemory(cleanInput)) {
        spinner.update(`[${userTag}] Extracting memory...`);
        const userMemoryOnly = serverMemory.filter((m) => m.user_id === userId);
        newMem = await extractMemory(cleanInput, ai.text, userMemoryOnly, userTag);
        if (newMem.length) {
          console.log(`\n[Memory] Extracted ${newMem.length} for ${userTag}:`, newMem.map((m) => `${m.key}=${m.value}`).join(', '));
          await upsertMemory(guildId, userId, newMem);
        }
      }

      await addHistory(guildId, 'assistant', ai.text, 'Bot');

      let replyText = ai.text;
      if (!replyText || !replyText.trim()) {
        replyText = '🤔 Hmm, aku nggak bisa merespon itu. Coba lagi ya!';
      }
      if (ai.toolSequence && ai.toolSequence.length > 0) {
        replyText += `\n\n⚙️ **Tools Used:** ${ai.toolSequence.map((t) => `\`${t}\``).join(' ➔ ')}`;
      }
      if (debugMode) {
        replyText += `\n\n\`\`\`\nDEBUG\ntokens: ${JSON.stringify(ai.usage)}\nlatency: ${Date.now() - start}ms\niterations: ${ai.iterations}\nmemory_count: ${serverMemory.length}\nmemory_added: ${JSON.stringify(newMem)}\n\`\`\``;
      }

      stopTyping();
      spinner.stop(`[${userTag}] Replied (${Date.now() - start}ms)`);

      const files = [];
      if (ai.attachments && ai.attachments.length > 0) {
        for (const att of ai.attachments) {
          if (fs.existsSync(att.filepath)) files.push(new AttachmentBuilder(att.filepath, { name: att.filename }));
        }
      }

      const chunks = splitMessage(replyText);
      if (progressMsg) {
        try {
          await progressMsg.edit({ content: chunks[0], files });
        } catch (editErr) {
          console.warn(`[Reply] Failed to edit progress message: ${editErr.message}`);
          await msg.reply({ content: chunks[0], files }).catch(() => {});
        }
      } else {
        await msg.reply({ content: chunks[0], files }).catch(() => {});
      }

      for (let i = 1; i < chunks.length; i++) {
        await msg.channel.send(chunks[i]);
      }

      if (ai.attachments && ai.attachments.length > 0) {
        for (const att of ai.attachments) {
          fs.unlink(att.filepath, (err) => {
            if (err) console.error(`[Cleanup] Gagal menghapus file temp ${att.filepath}:`, err.message);
          });
        }
      }
    } catch (innerErr) {
      stopTyping();
      spinner.fail(`[${userTag}] Error: ${innerErr.message}`);

      if (innerErr.message === 'TIMEOUT_EXCEEDED') {
        const timeoutText = `❌ Pemrosesan dihentikan karena melebihi batas waktu ${CONFIG.agent.timeoutMs / 1000} detik.`;
        try {
          if (progressMsg) await progressMsg.edit(timeoutText);
          else await msg.reply(timeoutText);
        } catch {
          await msg.channel.send(timeoutText).catch(() => {});
        }
      } else {
        throw innerErr;
      }
    }
  } catch (error) {
    console.error('[messageCreate] Error:', error);
    try {
      await msg.reply('❌ Terjadi kesalahan saat memproses pesan.');
    } catch {
      await msg.channel.send('❌ Terjadi kesalahan saat memproses pesan.').catch(console.error);
    }
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  // 1) Tombol Accept/Reject untuk saran skill otomatis (dari sistem auto-skill agent).
  if (interaction.isButton()) {
    const customId = interaction.customId;
    if (customId.startsWith('skill_suggest_accept_') || customId.startsWith('skill_suggest_reject_')) {
      const isAccept = customId.startsWith('skill_suggest_accept_');
      const suggestionId = parseInt(customId.split('_').pop(), 10);

      const isUserAdmin = interaction.member?.permissions.has(PermissionFlagsBits.ManageGuild);
      if (!isUserAdmin) {
        return interaction.reply({ content: '⛔ Hanya Admin Server yang dapat menerima atau menolak saran skill.', flags: MessageFlags.Ephemeral });
      }

      await interaction.deferUpdate();

      try {
        // Scope SELECT by guild_id: saran dari server lain tidak boleh terbaca.
        const [rows] = await db.query(
          'SELECT * FROM skill_suggestions WHERE id = ? AND guild_id = ?',
          [suggestionId, interaction.guildId]
        );
        if (rows.length === 0) {
          return interaction.followUp({ content: '❌ Rekomendasi skill tidak ditemukan.', flags: MessageFlags.Ephemeral });
        }

        const suggestion = rows[0];

        // Defense-in-depth: pastikan saran benar-benar milik server ini.
        if (String(suggestion.guild_id) !== String(interaction.guildId)) {
          return interaction.followUp({ content: '⛔ Rekomendasi ini tidak valid untuk server ini.', flags: MessageFlags.Ephemeral });
        }

        if (suggestion.status !== 'pending') {
          return interaction.followUp({ content: `⚠️ Rekomendasi ini sudah diproses (${suggestion.status}).`, flags: MessageFlags.Ephemeral });
        }

        let skillData = suggestion.suggested_skill;
        if (typeof skillData === 'string') {
          skillData = JSON.parse(skillData);
        }

        if (isAccept) {
          await createSkill(suggestion.guild_id, interaction.user.id, skillData);
          await db.query(
            "UPDATE skill_suggestions SET status = 'accepted' WHERE id = ? AND guild_id = ?",
            [suggestionId, interaction.guildId]
          );
          await interaction.editReply({
            content: `✅ Skill \`${skillData.name}\` telah berhasil dibuat secara otomatis!`,
            embeds: [],
            components: [],
          });
        } else {
          await db.query(
            "UPDATE skill_suggestions SET status = 'rejected' WHERE id = ? AND guild_id = ?",
            [suggestionId, interaction.guildId]
          );
          await interaction.editReply({
            content: '❌ Rekomendasi skill diabaikan.',
            embeds: [],
            components: [],
          });
        }
      } catch (err) {
        console.error('Error handling suggestion button:', err);
        await interaction.followUp({ content: '❌ Gagal memproses rekomendasi skill ini.', flags: MessageFlags.Ephemeral });
      }
      return;
    }
  }

  // 2) Slash command.
  if (!interaction.isChatInputCommand()) return;

  const commandName = interaction.commandName;
  const VOICE_SLASH = new Set(['join', 'leave', 'reset', 'status', 'reload', 'persona', 'mode']);

  // ── Routing perintah voice (Gemini Live) ──
  if (VOICE_SLASH.has(commandName)) {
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
      await executeCommand(ctx, commandName, {
        preset: commandName === 'persona' ? interaction.options.getString('preset', true) : undefined,
        customPrompt: commandName === 'persona' ? interaction.options.getString('custom_prompt') : undefined,
        mode: commandName === 'mode' ? interaction.options.getString('aktivasi', true) : undefined,
      });
    } catch (err) {
      console.error(`[Discord] Error handling /${commandName}:`, err);
      const emsg = `⚠️ Terjadi kesalahan pada perintah. Detail telah dicatat di log.`;
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply(emsg).catch(() => {});
      } else {
        await interaction.reply({ content: emsg, ephemeral: true }).catch(() => {});
      }
    }
    return;
  }

  // ── Routing perintah agent (tools/skills/mcp/admin/help), mendukung DM ──
  const isDM = !interaction.guildId;
  const guildId = isDM ? `dm_${interaction.user.id}` : interaction.guildId;
  const userId = interaction.user.id;
  const isBotAdmin = CONFIG.adminIds.includes(userId);
  const isServerAdmin = !isDM && !!interaction.member?.permissions.has(PermissionFlagsBits.ManageGuild);
  const isTrusted = isBotAdmin || isServerAdmin;

  console.log(`[Interaction] /${commandName} by ${interaction.user.tag}`);
  try {
    const newDebugMode = await handleInteraction(interaction, { guildId, userId, isDM, isBotAdmin, isServerAdmin, isTrusted, debug: debugMode });
    if (typeof newDebugMode === 'boolean') debugMode = newDebugMode;
  } catch (err) {
    console.error(`[Interaction] Error /${commandName}:`, err);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: '❌ Terjadi kesalahan saat memproses perintah.', ephemeral: true }).catch(() => {});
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

client.on(Events.Error, (error) => console.error('[Discord] Error:', error));

client.login(config.discord.token).catch((err) => {
  console.error('[Login] Failed:', err);
  process.exit(1);
});
