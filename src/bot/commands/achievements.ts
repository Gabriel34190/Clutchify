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

const giveChoices = [...MANUAL_ACHIEVEMENTS, achievement('TOURNAMENT_MVP')].map((definition) => ({ name: `${definition.emoji} ${definition.name}`, value: definition.code }));

const data = new SlashCommandBuilder()
  .setName('achievements')
  .setDescription('Badges et récompenses')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((subcommand) =>
    subcommand
      .setName('view')
      .setDescription('Voir les badges d’un joueur ou d’une équipe')
      .addUserOption((option) => option.setName('user').setDescription('Joueur (par défaut : toi)'))
      .addStringOption((option) => option.setName('team').setDescription('…ou une équipe').setAutocomplete(true)),
  )
  .addSubcommand((subcommand) => subcommand.setName('list').setDescription('Catalogue des badges'))
  .addSubcommand((subcommand) =>
    subcommand
      .setName('give')
      .setDescription('Décerner une récompense (organisateurs)')
      .addStringOption((option) => option.setName('award').setDescription('Récompense').setRequired(true).addChoices(...giveChoices))
      .addUserOption((option) => option.setName('user').setDescription('Joueur'))
      .addStringOption((option) => option.setName('team').setDescription('Équipe').setAutocomplete(true))
      .addStringOption((option) => option.setName('tournament').setDescription('Tournoi concerné').setAutocomplete(true))
      .addStringOption((option) => option.setName('note').setDescription('Motif (ex. « Ace décisif en finale »)').setMaxLength(200)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('revoke')
      .setDescription('Retirer une récompense (organisateurs)')
      .addUserOption((option) => option.setName('user').setDescription('Joueur'))
      .addStringOption((option) => option.setName('team').setDescription('Équipe').setAutocomplete(true))
      .addStringOption((option) => option.setName('award').setDescription('Récompense à retirer (choisis d’abord le joueur ou l’équipe)').setAutocomplete(true)),
  );

async function execute(context: AppContext, interaction: ChatInputCommandInteraction): Promise<void> {
  const { actor } = await actorFrom(context, interaction);
  const subcommandName = interaction.options.getSubcommand();
  switch (subcommandName) {
    case 'view': {
      const teamInput = interaction.options.getString('team');
      let title: string;
      let rows;
      if (teamInput) {
        const team = await findTeam(context.db, actor.guildId, teamInput);
        title = `Badges — ${team.name}`;
        rows = (await listAwards(context.db, actor.guildId, { teamId: team.id })).filter((award) => !award.playerId);
      } else {
        const user = interaction.options.getUser('user') ?? interaction.user;
        const player = await requirePlayerByUser(context.db, actor.guildId, user.id, user.id === interaction.user.id);
        title = `Badges — ${player.competitiveName}`;
        rows = await listAwards(context.db, actor.guildId, { playerId: player.id });
      }
      const counts = new Map<string, number>();
      for (const award of rows) counts.set(award.code, (counts.get(award.code) ?? 0) + 1);
      const earned = ACHIEVEMENTS.filter((definition) => counts.has(definition.code)).map((definition) => ({ definition, count: counts.get(definition.code)! }));
      const locked = teamInput ? [] : ACHIEVEMENTS.filter((definition) => !definition.manual && !counts.has(definition.code) && definition.target !== 'team');
      const png = await renderBadgeGrid(title, earned, locked);
      const recent = rows.slice(0, 10).map((award) => `${achievement(award.code).emoji} **${achievement(award.code).name}** · ${discordTime(award.createdAt, 'd')}${award.note ? ` — _${award.note}_` : ''}`);
      await reply(interaction, {
        embeds: [brandEmbed().setTitle(`🏅 ${title}`).setDescription(recent.length ? `**Dernières récompenses**\n${truncate(recent.join('\n'), 3500)}` : '_Aucune récompense pour le moment._').setImage('attachment://badges.png')],
        files: [pngAttachment(png, 'badges')],
      });
      return;
    }
    case 'list': {
      const auto = ACHIEVEMENTS.filter((definition) => !definition.manual).map((definition) => `${definition.emoji} **${definition.name}** — ${definition.description}`);
      const manual = MANUAL_ACHIEVEMENTS.map((definition) => `${definition.emoji} **${definition.name}** — ${definition.description}`);
      await reply(interaction, {
        embeds: [
          infoEmbed('🏅 Catalogue des badges')
            .addFields({ name: 'Automatiques (à partir des résultats validés)', value: auto.join('\n') }, { name: 'Décernés par les organisateurs', value: `${manual.join('\n')}\n🌟 **MVP du tournoi** — via \`/achievements give\`` }),
        ],
      });
      return;
    }
    case 'give': {
      const user = interaction.options.getUser('user');
      const teamInput = interaction.options.getString('team');
      if (!user && !teamInput) throw new UserError('Choisis un joueur ou une équipe.');
      if (user && teamInput) throw new UserError('Choisis soit un joueur, soit une équipe.');
      const team = teamInput ? await findTeam(context.db, actor.guildId, teamInput) : undefined;
      const tournamentInput = interaction.options.getString('tournament');
      const tournament = tournamentInput ? await findTournament(context.db, actor.guildId, tournamentInput) : undefined;
      const code = interaction.options.getString('award', true);
      if (code === 'TOURNAMENT_MVP' && !tournament) throw new UserError('Précise le tournoi pour un MVP de tournoi.');
      await giveManualAward(context.db, actor, { code, userId: user?.id, teamId: team?.id, note: interaction.options.getString('note'), tournamentId: tournament?.id ?? null });
      const definition = achievement(code);
      await reply(interaction, { embeds: [successEmbed('Récompense décernée', `${definition.emoji} **${definition.name}** → ${user ? `<@${user.id}>` : `**${team!.name}**`}${tournament ? ` (${tournament.name})` : ''}`)] });
      return;
    }
    case 'revoke': {
      const id = Number(interaction.options.getString('award') ?? NaN);
      if (!Number.isInteger(id)) throw new UserError('Choisis la récompense dans la liste proposée.');
      const revoked = await revokeAward(context.db, actor, id);
      await reply(interaction, { embeds: [successEmbed('Récompense retirée', `${achievement(revoked.code).emoji} ${achievement(revoked.code).name} retirée.`)] });
      return;
    }
  }
}

export const achievementsCommand: SlashCommand = {
  data,
  defer: (interaction) => (['view', 'list', 'give'].includes(interaction.options.getSubcommand()) ? 'public' : 'ephemeral'),
  heavy: (interaction) => interaction.options.getSubcommand() === 'view',
  execute,
};
