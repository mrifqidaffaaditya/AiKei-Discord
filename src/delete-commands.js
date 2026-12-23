import { REST, Routes } from 'discord.js';
import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Muat .env bila ada (override agar konsisten dengan src/config.js).
const envPath = path.join(process.cwd(), '.env');
if (fs.existsSync(envPath)) {
  dotenv.config({ path: envPath, override: true });
}

const token = process.env.DISCORD_TOKEN;
const guildIdArg = process.env.DISCORD_GUILD_ID || '';

/**
 * Hapus semua command yang terdaftar untuk sebuah aplikasi bot.
 *
 * @param {REST} rest - Klien Discord REST yang sudah berisi token.
 * @param {string} clientId - Application/client ID bot.
 * @param {object} [opts]
 * @param {string} [opts.guildId] - Jika diisi, hanya command guild tersebut yang dihapus.
 * @param {boolean} [opts.allGuilds=true] - Jika true dan tidak ada guildId, coba daftar & bersihkan semua guild.
 * @returns {Promise<{global: string, guilds: Array<{id:string,name?:string,status:string}>}>}
 */
export async function deleteAllCommands(rest, clientId, { guildId, allGuilds = true } = {}) {
  const results = { global: null, guilds: [] };

  // 1) Hapus semua command GLOBAL (bulk overwrite dengan array kosong).
  await rest.put(Routes.applicationCommands(clientId), { body: [] });
  results.global = 'cleared';

  // 2) Hapus command GUILD. Discord tidak menyediakan satu panggilan untuk semua guild:
  //    setiap guild harus dipanggil terpisah.
  if (guildId) {
    await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: [] });
    results.guilds.push({ id: guildId, status: 'cleared' });
    return results;
  }

  if (!allGuilds) return results;

  // Coba daftar guild milik bot via REST. Endpoint ini bersifat best-effort:
  // jika token bot tidak mengizinkan, pemanggil tetap bisa mengisi DISCORD_GUILD_ID.
  try {
    const guilds = await rest.get('/users/@me/guilds');
    for (const g of guilds) {
      try {
        await rest.put(Routes.applicationGuildCommands(clientId, g.id), { body: [] });
        results.guilds.push({ id: g.id, name: g.name, status: 'cleared' });
      } catch (err) {
        results.guilds.push({ id: g.id, name: g.name, status: `failed: ${err.message}` });
      }
    }
  } catch (err) {
    console.warn('[delete] Tidak dapat mendaftar guild via REST:', err.message);
    console.warn('[delete] Isi DISCORD_GUILD_ID di .env untuk membersihkan satu guild spesifik.');
  }

  return results;
}

async function main() {
  if (!token) {
    console.error('Error: DISCORD_TOKEN belum diatur di .env');
    process.exit(1);
  }

  const rest = new REST({ version: '10' }).setToken(token);

  let clientId = process.env.DISCORD_CLIENT_ID;
  if (!clientId) {
    // Ambil client ID dari token jika DISCORD_CLIENT_ID tidak diisi.
    const me = await rest.get(Routes.user('@me'));
    clientId = me.id;
  }

  console.log(`[delete] Menggunakan clientId: ${clientId}`);
  console.log('[delete] Menghapus semua command global...');

  const result = await deleteAllCommands(rest, clientId, {
    guildId: guildIdArg || undefined,
    allGuilds: !guildIdArg,
  });

  console.log('[delete] ✅ Command global dihapus.');
  if (guildIdArg) {
    console.log(`[delete] ✅ Command guild ${guildIdArg} dihapus.`);
  } else if (result.guilds.length > 0) {
    for (const g of result.guilds) {
      console.log(`[delete] Guild ${g.name || g.id}: ${g.status}`);
    }
  } else {
    console.log('[delete] Tidak ada guild yang dibersihkan (isi DISCORD_GUILD_ID untuk membersihkan guild tertentu).');
  }

  console.log('\nCatatan:');
  console.log('- Penghapusan command global bisa butuh hingga 1 jam untuk propagasi di klien Discord.');
  console.log('- PENTING: hentikan bot yang sedang berjalan sebelum menjalankan skrip ini,');
  console.log('  karena saat online index.js mendaftarkan ulang command saat ready/guild-create.');
}

const __isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (__isMain) {
  main().catch((err) => {
    console.error('Gagal menghapus command:', err);
    process.exit(1);
  });
}
