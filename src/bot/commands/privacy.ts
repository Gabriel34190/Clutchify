import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, SlashCommandBuilder, type ChatInputCommandInteraction, InteractionContextType } from 'discord.js';
import { deleteUserData, exportUserData } from '../../services/privacy.js';
import { actorFrom } from '../actor.js';
import type { AppContext } from '../context.js';
import { syncMemberRoles } from '../discord.js';
import { reply } from '../respond.js';
import { customId, type ComponentHandler, type SlashCommand } from '../types.js';
import { infoEmbed, successEmbed, warningEmbed } from '../ui/embeds.js';

const scope = (option: import('discord.js').SlashCommandStringOption) =>
  option.setName('scope').setDescription('Portée').addChoices({ name: 'Ce serveur', value: 'guild' }, { name: 'Tous les serveurs Clutchify', value: 'all' });

const data = new SlashCommandBuilder()
  .setName('privacy')
  .setDescription('Tes données personnelles (RGPD)')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((subcommand) => subcommand.setName('info').setDescription('Quelles données Clutchify conserve et pourquoi'))
  .addSubcommand((subcommand) => subcommand.setName('export').setDescription('Télécharger toutes tes données (JSON)').addStringOption(scope))
  .addSubcommand((subcommand) => subcommand.setName('delete').setDescription('Effacer tes données personnelles').addStringOption(scope));

async function execute(context: AppContext, interaction: ChatInputCommandInteraction): Promise<void> {
  const { actor } = await actorFrom(context, interaction);
  const subcommandName = interaction.options.getSubcommand();
  const all = interaction.options.getString('scope') === 'all';
  if (subcommandName === 'info') {
    const links = [context.config.PRIVACY_URL && `[Politique de confidentialité](${context.config.PRIVACY_URL})`, context.config.TERMS_URL && `[Conditions d’utilisation](${context.config.TERMS_URL})`].filter(Boolean).join(' · ');
    await reply(interaction, {
      embeds: [
        infoEmbed('🔒 Tes données sur Clutchify').setDescription(
          [
            '**Ce que nous stockons** : ton identifiant Discord, les informations de profil que tu saisis (pseudo compétitif, jeu, poste, nationalité facultative, numéro, bio, photo facultative), tes équipes, les résultats validés des matchs auxquels tu as participé, tes récompenses et tes inscriptions aux événements, ainsi qu’un journal des actions d’administration.',
            '**Ce que nous ne stockons jamais** : ton mot de passe, tes messages, ton adresse e-mail.',
            '**Pourquoi** : faire fonctionner les équipes, tournois, statistiques et cartes du serveur.',
            '**Tes droits** : `/privacy export` pour obtenir une copie, `/privacy delete` pour effacer tes données.',
            links,
          ]
            .filter(Boolean)
            .join('\n\n'),
        ),
      ],
    });
    return;
  }
  if (subcommandName === 'export') {
    const data = await exportUserData(context.db, interaction.user.id, all ? undefined : actor.guildId);
    const file = new AttachmentBuilder(Buffer.from(JSON.stringify(data, null, 2), 'utf8'), { name: `clutchify-donnees-${interaction.user.id}.json` });
    await reply(interaction, { embeds: [successEmbed('Export prêt', `Voici une copie de tes données (${all ? 'tous les serveurs' : 'ce serveur'}).`)], files: [file] });
    return;
  }
  await reply(interaction, {
    embeds: [
      warningEmbed(
        'Effacer tes données ?',
        `Ton profil joueur, tes appartenances aux équipes, ton historique individuel, tes récompenses et tes inscriptions seront **définitivement supprimés** (${all ? 'sur tous les serveurs' : 'sur ce serveur'}). Les résultats collectifs des équipes restent inchangés ; ton identifiant est retiré des journaux d’administration.\n\nSi tu es capitaine d’une équipe, elle restera sans capitaine.`,
      ),
    ],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(customId('privacy', 'delete', all ? 'all' : 'guild')).setLabel('Tout effacer définitivement').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(customId('privacy', 'abort')).setLabel('Annuler').setStyle(ButtonStyle.Secondary),
      ),
    ],
  });
}

export const privacyCommand: SlashCommand = { data, defer: () => 'ephemeral', execute };

export const privacyComponents: ComponentHandler = {
  prefix: 'privacy',
  async handle(context, interaction, action, args) {
    if (!interaction.isButton()) return;
    if (action === 'abort') {
      await interaction.update({ embeds: [infoEmbed('Rien n’a été supprimé.')], components: [] });
      return;
    }
    if (action !== 'delete') return;
    const { guild } = await actorFrom(context, interaction);
    const deleted = await deleteUserData(context.db, interaction.user.id, args[0] === 'all' ? undefined : guild.id);
    context.logger.info({ scope: args[0] }, 'user data erased on request');
    await interaction.update({ embeds: [successEmbed('Données effacées', `${deleted.profiles} profil(s) et ${deleted.registrations} inscription(s) supprimés.`)], components: [] });
    await syncMemberRoles(context, guild, [interaction.user.id]);
  },
};
