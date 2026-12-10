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
  .addSubcommand((s) =>
    s
      .setName('record')
      .setDescription('Enregistrer le résultat d’un scrim ou d’un match amical (organisateurs)')
      .addStringOption((o) => o.setName('team1').setDescription('Équipe 1').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('team2').setDescription('Équipe 2').setRequired(true).setAutocomplete(true))
      .addIntegerOption((o) => o.setName('score1').setDescription('Score équipe 1').setRequired(true).setMinValue(0).setMaxValue(99))
      .addIntegerOption((o) => o.setName('score2').setDescription('Score équipe 2').setRequired(true).setMinValue(0).setMaxValue(99))
      .addStringOption((o) => o.setName('type').setDescription('Type').setRequired(true).addChoices({ name: 'Scrim', value: 'scrim' }, { name: 'Match amical', value: 'friendly' }))
      .addIntegerOption((o) => o.setName('best_of').setDescription('Format').addChoices(...[1, 3, 5, 7].map((n) => ({ name: `Bo${n}`, value: n })))),
  )
  .addSubcommand((s) =>
    s
      .setName('correct')
      .setDescription('Corriger un score validé (organisateurs)')
      .addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('match').setDescription('Match').setRequired(true).setAutocomplete(true))
      .addIntegerOption((o) => o.setName('score1').setDescription('Score équipe 1').setRequired(true).setMinValue(0).setMaxValue(99))
      .addIntegerOption((o) => o.setName('score2').setDescription('Score équipe 2').setRequired(true).setMinValue(0).setMaxValue(99)),
  )
  .addSubcommand((s) =>
    s
      .setName('mvp')
      .setDescription('Désigner le MVP d’un match joué (organisateurs)')
      .addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('match').setDescription('Match').setRequired(true).setAutocomplete(true))
      .addUserOption((o) => o.setName('user').setDescription('Joueur').setRequired(true)),
  )
  .addSubcommand((s) =>
    s
      .setName('schedule')
      .setDescription('Planifier un match (organisateurs)')
      .addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('match').setDescription('Match').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('date').setDescription('JJ/MM/AAAA HH:MM, ou « - » pour retirer').setRequired(true)),
  )
  .addSubcommand((s) =>
    s
      .setName('history')
      .setDescription('Derniers matchs validés')
      .addStringOption((o) => o.setName('team').setDescription('Équipe (sinon : tout le serveur)').setAutocomplete(true)),
  );

async function execute(ctx: AppContext, i: ChatInputCommandInteraction): Promise<void> {
  const { actor, guild } = await actorFrom(ctx, i);
  const sub = i.options.getSubcommand();
  const tournamentMatch = async () => {
    const t = await findTournament(ctx.db, actor.guildId, i.options.getString('tournament', true));
    const m = await getMatch(ctx.db, actor.guildId, i.options.getString('match', true));
    if (m.tournamentId !== t.id) throw new UserError('Ce match n’appartient pas à ce tournoi.');
    return { t, m };
  };
  switch (sub) {
    case 'record': {
      const a = await findTeam(ctx.db, actor.guildId, i.options.getString('team1', true));
      const b = await findTeam(ctx.db, actor.guildId, i.options.getString('team2', true));
      const progress = await recordStandaloneMatch(ctx.db, actor, {
        team1Id: a.id,
        team2Id: b.id,
        score1: i.options.getInteger('score1', true),
        score2: i.options.getInteger('score2', true),
        kind: i.options.getString('type', true) as 'scrim' | 'friendly',
        bestOf: i.options.getInteger('best_of') ?? 1,
      });
      const names = await teamNames(ctx.db, [a.id, b.id]);
      await reply(i, { embeds: [successEmbed('Résultat enregistré', matchLine(progress.match, names))] });
      await announceProgress(ctx, guild, null, progress);
      return;
    }
    case 'correct': {
      const { t, m } = await tournamentMatch();
      const progress = await correctResult(ctx.db, actor, m.id, i.options.getInteger('score1', true), i.options.getInteger('score2', true));
      const names = await teamNames(ctx.db, [m.team1Id, m.team2Id]);
      await reply(i, { embeds: [successEmbed('Score corrigé', matchLine(progress.match, names))] });
      await announceProgress(ctx, guild, await requireTournament(ctx.db, actor.guildId, t.id), progress);
      return;
    }
    case 'mvp': {
      const { m } = await tournamentMatch();
      const user = i.options.getUser('user', true);
      await setMatchMvp(ctx.db, actor, m.id, user.id);
      await reply(i, { embeds: [successEmbed('MVP désigné', `⭐ <@${user.id}> est le MVP du match #${m.number} !`)] });
      return;
    }
    case 'schedule': {
      const { m } = await tournamentMatch();
      const raw = i.options.getString('date', true).trim();
      const at = raw === '-' ? null : parseUserDate(raw, guild.timezone);
      await scheduleMatch(ctx.db, actor, m.id, at);
      await reply(i, { embeds: [successEmbed('Match planifié', at ? `Match #${m.number} : ${discordTime(at, 'F')}` : `Horaire du match #${m.number} retiré.`)] });
      return;
    }
    case 'history': {
      const tVal = i.options.getString('team');
      const team = tVal ? await findTeam(ctx.db, actor.guildId, tVal) : null;
      const list = team
        ? await recentTeamMatches(ctx.db, actor.guildId, team.id, 15)
        : await ctx.db
            .select()
            .from(matches)
            .where(and(eq(matches.guildId, actor.guildId), eq(matches.status, 'completed'), sql`${matches.team2Id} is not null`))
            .orderBy(desc(matches.completedAt))
            .limit(15);
      const names = await teamNames(ctx.db, list.flatMap((m) => [m.team1Id, m.team2Id]));
      const kind = { tournament: '🏆', scrim: '⚔️', friendly: '🤝' } as const;
      await reply(i, {
        embeds: [infoEmbed(`🕹️ Derniers matchs${team ? ` — ${team.name}` : ''}`, list.length ? list.map((m) => `${kind[m.kind]} ${matchLine(m, names)}${m.completedAt ? ` · ${discordTime(m.completedAt, 'd')}` : ''}`).join('\n') : '_Aucun match validé._')],
      });
      return;
    }
  }
}

export const matchCommand: SlashCommand = {
  data,
  defer: (i) => (['history', 'record', 'mvp'].includes(i.options.getSubcommand()) ? 'public' : 'ephemeral'),
  execute,
};
