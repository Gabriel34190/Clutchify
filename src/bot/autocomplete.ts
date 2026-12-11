import type { AutocompleteInteraction } from 'discord.js';
import { and, eq } from 'drizzle-orm';
import { awards, guilds } from '../db/schema.js';
import { achievement } from '../services/achievementCatalog.js';
import { searchEvents } from '../services/events.js';
import { getPlayerByUser } from '../services/players.js';
import { listTeams, searchTeams } from '../services/teams.js';
import { POPULAR_GAMES } from './commands/setup.js';
import { listMatches, openMatchesFor, searchTournaments, teamNames } from '../services/tournaments.js';
import { actorFrom } from './actor.js';
import type { AppContext } from './context.js';
import { truncate } from './ui/embeds.js';
import { FORMAT_LABELS } from '../services/tournaments.js';

type Choice = { name: string; value: string };

let log: AppContext['logger'] | undefined;

const respond = (interaction: AutocompleteInteraction, choices: Choice[]) =>
  interaction
    .respond(choices.slice(0, 25).map((choice) => ({ name: truncate(choice.name, 100), value: choice.value.slice(0, 100) })))
    .catch((error: unknown) => log?.warn({ err: error, option: interaction.options.getFocused(true).name, ageMs: Date.now() - interaction.createdTimestamp }, 'autocomplete response failed'));

/** Shared autocomplete for options named team / tournament / match / event / game / award. */
export async function handleAutocomplete(context: AppContext, interaction: AutocompleteInteraction): Promise<void> {
  log = context.logger;
  context.logger.debug({ cmd: interaction.commandName, option: interaction.options.getFocused(true).name, ageMs: Date.now() - interaction.createdTimestamp }, 'autocomplete');
  if (!interaction.guildId) return respond(interaction, []);
  const focused = interaction.options.getFocused(true);
  const query = String(focused.value ?? '');
  switch (focused.name) {
    case 'team':
    case 'team1':
    case 'team2':
    case 'to': {
      const list = await searchTeams(context.db, interaction.guildId, query);
      return respond(interaction, list.map((team) => ({ name: `${team.name}${team.tag ? ` [${team.tag}]` : ''} · ${team.game}`, value: team.id })));
    }
    case 'tournament': {
      const activeOnly = ['register', 'withdraw', 'start', 'live', 'result', 'forfeit', 'disqualify', 'cancel', 'entries', 'schedule'].includes(interaction.options.getSubcommand(false) ?? '');
      const list = await searchTournaments(context.db, interaction.guildId, query, { activeOnly });
      const status = { registration: 'inscriptions', ongoing: 'en cours', completed: 'terminé', cancelled: 'annulé' } as const;
      return respond(interaction, list.map((tournament) => ({ name: `${tournament.name} · ${FORMAT_LABELS[tournament.format]} · ${status[tournament.status]}`, value: tournament.id })));
    }
    case 'match': {
      const tournamentId = interaction.options.getString('tournament');
      if (!tournamentId || !/^[0-9a-f-]{36}$/i.test(tournamentId)) return respond(interaction, [{ name: 'Choisis d’abord le tournoi', value: 'none' }]);
      const subcommand = interaction.options.getSubcommand(false);
      const wanted = subcommand === 'correct' || subcommand === 'mvp' || subcommand === 'mvp-vote' ? ['completed'] : ['ready', 'reported'];
      const matches = (
        subcommand === 'result' || subcommand === 'forfeit'
          ? await openMatchesFor(context.db, (await actorFrom(context, interaction)).actor, tournamentId)
          : await listMatches(context.db, tournamentId)
      ).filter((match) => match.guildId === interaction.guildId && wanted.includes(match.status) && match.team2Id);
      const names = await teamNames(context.db, matches.flatMap((match) => [match.team1Id, match.team2Id]));
      const label = (id: string | null) => (id ? (names.get(id)?.name ?? '?') : '?');
      return respond(
        interaction,
        matches
          .map((match) => ({ name: `#${match.number} · ${label(match.team1Id)} vs ${label(match.team2Id)}${match.status === 'reported' ? ' (score à confirmer)' : ''}`, value: match.id }))
          .filter((choice) => choice.name.toLowerCase().includes(query.toLowerCase())),
      );
    }
    case 'event': {
      const list = await searchEvents(context.db, interaction.guildId, query);
      return respond(interaction, list.map((event) => ({ name: `${event.name} · ${event.startsAt.toLocaleDateString('fr-FR')}${event.status !== 'scheduled' ? ` (${event.status === 'cancelled' ? 'annulé' : 'terminé'})` : ''}`, value: event.id })));
    }
    case 'game': {
      const [guildRow] = await context.db.select({ games: guilds.games }).from(guilds).where(eq(guilds.id, interaction.guildId));
      const configured = guildRow?.games ?? [];
      const matchingGames = (games: string[]) => games.filter((game) => game.toLowerCase().includes(query.trim().toLowerCase()));
      let list: string[];
      if (configured.length) {
        // Only configured games are accepted: never return an empty list (Discord shows "Loading options failed").
        list = matchingGames(configured);
        if (list.length === 0) list = configured;
      } else {
        // No game list configured: any name is accepted. Suggest the server's team games, then popular ones.
        const teamGames = (await listTeams(context.db, interaction.guildId)).map((team) => team.game);
        list = matchingGames([...new Set([...teamGames, ...POPULAR_GAMES])]);
        const typed = query.trim().slice(0, 40);
        if (typed && !list.some((game) => game.toLowerCase() === typed.toLowerCase())) list.unshift(typed);
        if (list.length === 0) list = POPULAR_GAMES;
      }
      return respond(interaction, list.map((game) => ({ name: game, value: game })));
    }
    case 'award': {
      const userId = interaction.options.get('user')?.value as string | undefined;
      const teamId = interaction.options.getString('team');
      let rows: (typeof awards.$inferSelect)[] = [];
      if (userId) {
        const player = await getPlayerByUser(context.db, interaction.guildId, userId);
        if (player) rows = await context.db.select().from(awards).where(and(eq(awards.guildId, interaction.guildId), eq(awards.playerId, player.id))).limit(25);
      } else if (teamId && /^[0-9a-f-]{36}$/i.test(teamId)) {
        rows = await context.db.select().from(awards).where(and(eq(awards.guildId, interaction.guildId), eq(awards.teamId, teamId))).limit(25);
      }
      return respond(interaction, rows.map((award) => ({ name: `${achievement(award.code).emoji} ${achievement(award.code).name} · ${award.createdAt.toLocaleDateString('fr-FR')}${award.note ? ` · ${award.note}` : ''}`, value: String(award.id) })));
    }
    default:
      return respond(interaction, []);
  }
}

