import { REST, Routes } from 'discord.js';
import { loadConfig } from './config.js';
import { buildCommands } from './commands.js';

async function main() {
  const config = loadConfig();
  const { token, clientId, guildId } = config.discord;

  if (!token || !clientId) {
    console.error('Error: DISCORD_TOKEN dan DISCORD_CLIENT_ID wajib diisi di .env');
    process.exit(1);
  }

  const rest = new REST({ version: '10' }).setToken(token);
  const commands = buildCommands();

  if (guildId) {
    await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: commands });
    console.log(`Berhasil mendaftarkan ${commands.length} slash commands ke guild ${guildId}.`);
  } else {
    await rest.put(Routes.applicationCommands(clientId), { body: commands });
    console.log(`Berhasil mendaftarkan ${commands.length} global slash commands.`);
  }
}

main().catch((err) => {
  console.error('Gagal mendaftarkan slash commands:', err);
  process.exit(1);
});
