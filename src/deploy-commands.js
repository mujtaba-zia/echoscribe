// Registers the slash commands with Discord. Run once (and again whenever commands change):
//   npm run deploy-commands
import { REST, Routes } from 'discord.js';
import { assertConfig, config } from './config.js';
import { commands } from './commands.js';

assertConfig({ needsApis: false });

const rest = new REST().setToken(config.discordToken);
const route = config.devGuildId
  ? Routes.applicationGuildCommands(config.clientId, config.devGuildId)
  : Routes.applicationCommands(config.clientId);

const data = await rest.put(route, { body: commands });
console.log(
  `Registered ${data.length} command(s) ${config.devGuildId ? `to guild ${config.devGuildId}` : 'globally'}.`,
);
