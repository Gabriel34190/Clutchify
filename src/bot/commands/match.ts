import { SlashCommandBuilder, type ChatInputCommandInteraction, InteractionContextType } from 'discord.js';
import { and, desc, eq, sql } from 'drizzle-orm';
import { matches } from '../../db/schema.js';
import { UserError } from '../../lib/errors.js';
import { discordTime, parseUserDate } from '../../lib/time.js';
import { findTeam, recentTeamMatches } from '../../services/teams.js';
import {
  correctResult,
  findTournament,
  getMatch,
  recordStandaloneMatch,
  requireTournament,
  scheduleMatch,
  setMatchMvp,
  teamNames,
} from '../../services/tournaments.js';
import { actorFrom } from '../actor.js';
import type { AppContext } from '../context.js';
import { reply } from '../respond.js';
import type { SlashCommand } from '../types.js';
import { infoEmbed, matchLine, successEmbed } from '../ui/embeds.js';
import { announceProgress } from '../views/tournamentView.js';

const data = new SlashCommandBuilder()
  .setName('match')
  .setDescription('Matchs : scrims, amicaux, corrections, MVP')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((subcommand) =>
    subcommand
      .setName('record')
      .setDescription('Enregistrer le résultat d’un scrim ou d’un match amical (organisateurs)')
      .addStringOption((option) => option.setName('team1').setDescription('Équipe 1').setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName('team2').setDescription('Équipe 2').setRequired(true).setAutocomplete(true))
      .addIntegerOption((option) => option.setName('score1').setDescription('Score équipe 1').setRequired(true).setMinValue(0).setMaxValue(99))
      .addIntegerOption((option) => option.setName('score2').setDescription('Score équipe 2').setRequired(true).setMinValue(0).setMaxValue(99))
      .addStringOption((option) => option.setName('type').setDescription('Type').setRequired(true).addChoices({ name: 'Scrim', value: 'scrim' }, { name: 'Match amical', value: 'friendly' }))
      .addIntegerOption((option) => option.setName('best_of').setDescription('Format').addChoices(...[1, 3, 5, 7].map((bestOf) => ({ name: `Bo${bestOf}`, value: bestOf })))),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('correct')
      .setDescription('Corriger un score validé (organisateurs)')
      .addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName('match').setDescription('Match').setRequired(true).setAutocomplete(true))
      .addIntegerOption((option) => option.setName('score1').setDescription('Score équipe 1').setRequired(true).setMinValue(0).setMaxValue(99))
      .addIntegerOption((option) => option.setName('score2').setDescription('Score équipe 2').setRequired(true).setMinValue(0).setMaxValue(99)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('mvp')
      .setDescription('Désigner le MVP d’un match joué (organisateurs)')
      .addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName('match').setDescription('Match').setRequired(true).setAutocomplete(true))
      .addUserOption((option) => option.setName('user').setDescription('Joueur').setRequired(true)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('schedule')
      .setDescription('Planifier un match (organisateurs)')
      .addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName('match').setDescription('Match').setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName('date').setDescription('JJ/MM/AAAA HH:MM, ou « - » pour retirer').setRequired(true)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('history')
      .setDescription('Derniers matchs validés')
      .addStringOption((option) => option.setName('team').setDescription('Équipe (sinon : tout le serveur)').setAutocomplete(true)),
  );

async function execute(context: AppContext, interaction: ChatInputCommandInteraction): Promise<void> {
  const { actor, guild } = await actorFrom(context, interaction);
  const subcommandName = interaction.options.getSubcommand();
  const tournamentMatch = async () => {
    const tournament = await findTournament(context.db, actor.guildId, interaction.options.getString('tournament', true));
    const match = await getMatch(context.db, actor.guildId, interaction.options.getString('match', true));
    if (match.tournamentId !== tournament.id) throw new UserError('Ce match n’appartient pas à ce tournoi.');
    return { tournament, match };
  };
  switch (subcommandName) {
    case 'record': {
      const team1 = await findTeam(context.db, actor.guildId, interaction.options.getString('team1', true));
      const team2 = await findTeam(context.db, actor.guildId, interaction.options.getString('team2', true));
      const progress = await recordStandaloneMatch(context.db, actor, {
        team1Id: team1.id,
        team2Id: team2.id,
        score1: interaction.options.getInteger('score1', true),
        score2: interaction.options.getInteger('score2', true),
        kind: interaction.options.getString('type', true) as 'scrim' | 'friendly',
        bestOf: interaction.options.getInteger('best_of') ?? 1,
      });
      const names = await teamNames(context.db, [team1.id, team2.id]);
      await reply(interaction, { embeds: [successEmbed('Résultat enregistré', matchLine(progress.match, names))] });
      await announceProgress(context, guild, null, progress);
      return;
    }
    case 'correct': {
      const { tournament, match } = await tournamentMatch();
      const progress = await correctResult(context.db, actor, match.id, interaction.options.getInteger('score1', true), interaction.options.getInteger('score2', true));
      const names = await teamNames(context.db, [match.team1Id, match.team2Id]);
      await reply(interaction, { embeds: [successEmbed('Score corrigé', matchLine(progress.match, names))] });
      await announceProgress(context, guild, await requireTournament(context.db, actor.guildId, tournament.id), progress);
      return;
    }
    case 'mvp': {
      const { match } = await tournamentMatch();
      const user = interaction.options.getUser('user', true);
      await setMatchMvp(context.db, actor, match.id, user.id);
      await reply(interaction, { embeds: [successEmbed('MVP désigné', `⭐ <@${user.id}> est le MVP du match #${match.number} !`)] });
      return;
    }
    case 'schedule': {
      const { match } = await tournamentMatch();
      const raw = interaction.options.getString('date', true).trim();
      const scheduledAt = raw === '-' ? null : parseUserDate(raw, guild.timezone);
      await scheduleMatch(context.db, actor, match.id, scheduledAt);
      await reply(interaction, { embeds: [successEmbed('Match planifié', scheduledAt ? `Match #${match.number} : ${discordTime(scheduledAt, 'F')}` : `Horaire du match #${match.number} retiré.`)] });
      return;
    }
    case 'history': {
      const teamInput = interaction.options.getString('team');
      const team = teamInput ? await findTeam(context.db, actor.guildId, teamInput) : null;
      const list = team
        ? await recentTeamMatches(context.db, actor.guildId, team.id, 15)
        : await context.db
            .select()
            .from(matches)
            .where(and(eq(matches.guildId, actor.guildId), eq(matches.status, 'completed'), sql`${matches.team2Id} is not null`))
            .orderBy(desc(matches.completedAt))
            .limit(15);
      const names = await teamNames(context.db, list.flatMap((match) => [match.team1Id, match.team2Id]));
      const kind = { tournament: '🏆', scrim: '⚔️', friendly: '🤝' } as const;
      await reply(interaction, {
        embeds: [infoEmbed(`🕹️ Derniers matchs${team ? ` — ${team.name}` : ''}`, list.length ? list.map((match) => `${kind[match.kind]} ${matchLine(match, names)}${match.completedAt ? ` · ${discordTime(match.completedAt, 'd')}` : ''}`).join('\n') : '_Aucun match validé._')],
      });
      return;
    }
  }
}

export const matchCommand: SlashCommand = {
  data,
  defer: (interaction) => (['history', 'record', 'mvp'].includes(interaction.options.getSubcommand()) ? 'public' : 'ephemeral'),
  execute,
};
