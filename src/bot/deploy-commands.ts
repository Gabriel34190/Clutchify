import { REST, Routes } from 'discord.js';
import { config, requireConfig } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { COMMANDS } from './registry.js';

/**
 * Registers slash commands with Discord. With DISCORD_DEV_GUILD_ID set, commands are
 * registered on that server only (instant update); otherwise globally.
 */
requireConfig('DISCORD_TOKEN', 'DISCORD_CLIENT_ID');
const body = COMMANDS.map((command) => command.data.toJSON());
const rest = new REST({ version: '10' }).setToken(config.DISCORD_TOKEN);
const route = config.DISCORD_DEV_GUILD_ID
  ? Routes.applicationGuildCommands(config.DISCORD_CLIENT_ID, config.DISCORD_DEV_GUILD_ID)
  : Routes.applicationCommands(config.DISCORD_CLIENT_ID);
await rest.put(route, { body });
logger.info({ count: body.length, scope: config.DISCORD_DEV_GUILD_ID ? `guild ${config.DISCORD_DEV_GUILD_ID}` : 'global' }, 'commandes enregistrées');
