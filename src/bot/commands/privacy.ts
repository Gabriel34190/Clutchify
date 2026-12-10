import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, SlashCommandBuilder, type ChatInputCommandInteraction, InteractionContextType } from 'discord.js';
import { deleteUserData, exportUserData } from '../../services/privacy.js';
import { actorFrom } from '../actor.js';
import type { AppContext } from '../context.js';
import { syncMemberRoles } from '../discord.js';
import { reply } from '../respond.js';
import { cid, type ComponentHandler, type SlashCommand } from '../types.js';
import { infoEmbed, successEmbed, warningEmbed } from '../ui/embeds.js';

const scope = (o: import('discord.js').SlashCommandStringOption) =>
  o.setName('scope').setDescription('Portée').addChoices({ name: 'Ce serveur', value: 'guild' }, { name: 'Tous les serveurs Clutchify', value: 'all' });

const data = new SlashCommandBuilder()
  .setName('privacy')
  .setDescription('Tes données personnelles (RGPD)')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('info').setDescription('Quelles données Clutchify conserve et pourquoi'))
  .addSubcommand((s) => s.setName('export').setDescription('Télécharger toutes tes données (JSON)').addStringOption(scope))
  .addSubcommand((s) => s.setName('delete').setDescription('Effacer tes données personnelles').addStringOption(scope));

async function execute(ctx: AppContext, i: ChatInputCommandInteraction): Promise<void> {
  const { actor } = await actorFrom(ctx, i);
  const sub = i.options.getSubcommand();
  const all = i.options.getString('scope') === 'all';
  if (sub === 'info') {
    const links = [ctx.config.PRIVACY_URL && `[Politique de confidentialité](${ctx.config.PRIVACY_URL})`, ctx.config.TERMS_URL && `[Conditions d’utilisation](${ctx.config.TERMS_URL})`].filter(Boolean).join(' · ');
    await reply(i, {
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
  if (sub === 'export') {
    const data = await exportUserData(ctx.db, i.user.id, all ? undefined : actor.guildId);
    const file = new AttachmentBuilder(Buffer.from(JSON.stringify(data, null, 2), 'utf8'), { name: `clutchify-donnees-${i.user.id}.json` });
    await reply(i, { embeds: [successEmbed('Export prêt', `Voici une copie de tes données (${all ? 'tous les serveurs' : 'ce serveur'}).`)], files: [file] });
    return;
  }
  await reply(i, {
    embeds: [
      warningEmbed(
        'Effacer tes données ?',
        `Ton profil joueur, tes appartenances aux équipes, ton historique individuel, tes récompenses et tes inscriptions seront **définitivement supprimés** (${all ? 'sur tous les serveurs' : 'sur ce serveur'}). Les résultats collectifs des équipes restent inchangés ; ton identifiant est retiré des journaux d’administration.\n\nSi tu es capitaine d’une équipe, elle restera sans capitaine.`,
      ),
    ],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(cid('privacy', 'delete', all ? 'all' : 'guild')).setLabel('Tout effacer définitivement').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(cid('privacy', 'abort')).setLabel('Annuler').setStyle(ButtonStyle.Secondary),
      ),
    ],
  });
}

export const privacyCommand: SlashCommand = { data, defer: () => 'ephemeral', execute };

export const privacyComponents: ComponentHandler = {
  prefix: 'privacy',
  async handle(ctx, i, action, args) {
    if (!i.isButton()) return;
    if (action === 'abort') {
      await i.update({ embeds: [infoEmbed('Rien n’a été supprimé.')], components: [] });
      return;
    }
    if (action !== 'delete') return;
    const { guild } = await actorFrom(ctx, i);
    const res = await deleteUserData(ctx.db, i.user.id, args[0] === 'all' ? undefined : guild.id);
    ctx.logger.info({ scope: args[0] }, 'user data erased on request');
    await i.update({ embeds: [successEmbed('Données effacées', `${res.profiles} profil(s) et ${res.registrations} inscription(s) supprimés.`)], components: [] });
    await syncMemberRoles(ctx, guild, [i.user.id]);
  },
};
