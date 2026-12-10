import { SlashCommandBuilder, type ChatInputCommandInteraction, InteractionContextType } from 'discord.js';
import { renderBadgeGrid } from '../../cards/badges.js';
import { UserError } from '../../lib/errors.js';
import { achievement, ACHIEVEMENTS, MANUAL_ACHIEVEMENTS } from '../../services/achievementCatalog.js';
import { giveManualAward, listAwards, revokeAward } from '../../services/awards.js';
import { requirePlayerByUser } from '../../services/players.js';
import { findTeam } from '../../services/teams.js';
import { findTournament } from '../../services/tournaments.js';
import { discordTime } from '../../lib/time.js';
import { actorFrom } from '../actor.js';
import type { AppContext } from '../context.js';
import { reply } from '../respond.js';
import type { SlashCommand } from '../types.js';
import { brandEmbed, infoEmbed, pngAttachment, successEmbed, truncate } from '../ui/embeds.js';

const giveChoices = [...MANUAL_ACHIEVEMENTS, achievement('TOURNAMENT_MVP')].map((a) => ({ name: `${a.emoji} ${a.name}`, value: a.code }));

const data = new SlashCommandBuilder()
  .setName('achievements')
  .setDescription('Badges et récompenses')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) =>
    s
      .setName('view')
      .setDescription('Voir les badges d’un joueur ou d’une équipe')
      .addUserOption((o) => o.setName('user').setDescription('Joueur (par défaut : toi)'))
      .addStringOption((o) => o.setName('team').setDescription('…ou une équipe').setAutocomplete(true)),
  )
  .addSubcommand((s) => s.setName('list').setDescription('Catalogue des badges'))
  .addSubcommand((s) =>
    s
      .setName('give')
      .setDescription('Décerner une récompense (organisateurs)')
      .addStringOption((o) => o.setName('award').setDescription('Récompense').setRequired(true).addChoices(...giveChoices))
      .addUserOption((o) => o.setName('user').setDescription('Joueur'))
      .addStringOption((o) => o.setName('team').setDescription('Équipe').setAutocomplete(true))
      .addStringOption((o) => o.setName('tournament').setDescription('Tournoi concerné').setAutocomplete(true))
      .addStringOption((o) => o.setName('note').setDescription('Motif (ex. « Ace décisif en finale »)').setMaxLength(200)),
  )
  .addSubcommand((s) =>
    s
      .setName('revoke')
      .setDescription('Retirer une récompense (organisateurs)')
      .addUserOption((o) => o.setName('user').setDescription('Joueur'))
      .addStringOption((o) => o.setName('team').setDescription('Équipe').setAutocomplete(true))
      .addStringOption((o) => o.setName('award').setDescription('Récompense à retirer (choisis d’abord le joueur ou l’équipe)').setAutocomplete(true)),
  );

async function execute(ctx: AppContext, i: ChatInputCommandInteraction): Promise<void> {
  const { actor } = await actorFrom(ctx, i);
  const sub = i.options.getSubcommand();
  switch (sub) {
    case 'view': {
      const teamVal = i.options.getString('team');
      let title: string;
      let rows;
      if (teamVal) {
        const team = await findTeam(ctx.db, actor.guildId, teamVal);
        title = `Badges — ${team.name}`;
        rows = (await listAwards(ctx.db, actor.guildId, { teamId: team.id })).filter((a) => !a.playerId);
      } else {
        const user = i.options.getUser('user') ?? i.user;
        const p = await requirePlayerByUser(ctx.db, actor.guildId, user.id, user.id === i.user.id);
        title = `Badges — ${p.competitiveName}`;
        rows = await listAwards(ctx.db, actor.guildId, { playerId: p.id });
      }
      const counts = new Map<string, number>();
      for (const a of rows) counts.set(a.code, (counts.get(a.code) ?? 0) + 1);
      const earned = ACHIEVEMENTS.filter((a) => counts.has(a.code)).map((def) => ({ def, count: counts.get(def.code)! }));
      const locked = teamVal ? [] : ACHIEVEMENTS.filter((a) => !a.manual && !counts.has(a.code) && a.target !== 'team');
      const png = await renderBadgeGrid(title, earned, locked);
      const recent = rows.slice(0, 10).map((a) => `${achievement(a.code).emoji} **${achievement(a.code).name}** · ${discordTime(a.createdAt, 'd')}${a.note ? ` — _${a.note}_` : ''}`);
      await reply(i, {
        embeds: [brandEmbed().setTitle(`🏅 ${title}`).setDescription(recent.length ? `**Dernières récompenses**\n${truncate(recent.join('\n'), 3500)}` : '_Aucune récompense pour le moment._').setImage('attachment://badges.png')],
        files: [pngAttachment(png, 'badges')],
      });
      return;
    }
    case 'list': {
      const auto = ACHIEVEMENTS.filter((a) => !a.manual).map((a) => `${a.emoji} **${a.name}** — ${a.description}`);
      const manual = MANUAL_ACHIEVEMENTS.map((a) => `${a.emoji} **${a.name}** — ${a.description}`);
      await reply(i, {
        embeds: [
          infoEmbed('🏅 Catalogue des badges')
            .addFields({ name: 'Automatiques (à partir des résultats validés)', value: auto.join('\n') }, { name: 'Décernés par les organisateurs', value: `${manual.join('\n')}\n🌟 **MVP du tournoi** — via \`/achievements give\`` }),
        ],
      });
      return;
    }
    case 'give': {
      const user = i.options.getUser('user');
      const teamVal = i.options.getString('team');
      if (!user && !teamVal) throw new UserError('Choisis un joueur ou une équipe.');
      if (user && teamVal) throw new UserError('Choisis soit un joueur, soit une équipe.');
      const team = teamVal ? await findTeam(ctx.db, actor.guildId, teamVal) : undefined;
      const tVal = i.options.getString('tournament');
      const tournament = tVal ? await findTournament(ctx.db, actor.guildId, tVal) : undefined;
      const code = i.options.getString('award', true);
      if (code === 'TOURNAMENT_MVP' && !tournament) throw new UserError('Précise le tournoi pour un MVP de tournoi.');
      await giveManualAward(ctx.db, actor, { code, userId: user?.id, teamId: team?.id, note: i.options.getString('note'), tournamentId: tournament?.id ?? null });
      const def = achievement(code);
      await reply(i, { embeds: [successEmbed('Récompense décernée', `${def.emoji} **${def.name}** → ${user ? `<@${user.id}>` : `**${team!.name}**`}${tournament ? ` (${tournament.name})` : ''}`)] });
      return;
    }
    case 'revoke': {
      const id = Number(i.options.getString('award') ?? NaN);
      if (!Number.isInteger(id)) throw new UserError('Choisis la récompense dans la liste proposée.');
      const a = await revokeAward(ctx.db, actor, id);
      await reply(i, { embeds: [successEmbed('Récompense retirée', `${achievement(a.code).emoji} ${achievement(a.code).name} retirée.`)] });
      return;
    }
  }
}

export const achievementsCommand: SlashCommand = {
  data,
  defer: (i) => (['view', 'list', 'give'].includes(i.options.getSubcommand()) ? 'public' : 'ephemeral'),
  heavy: (i) => i.options.getSubcommand() === 'view',
  execute,
};
