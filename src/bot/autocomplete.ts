import type { AutocompleteInteraction } from 'discord.js';
import { and, eq } from 'drizzle-orm';
import { awards, guilds } from '../db/schema.js';
import { achievement } from '../services/achievementCatalog.js';
import { searchEvents } from '../services/events.js';
import { getPlayerByUser } from '../services/players.js';
import { searchTeams } from '../services/teams.js';
import { listMatches, openMatchesFor, searchTournaments, teamNames } from '../services/tournaments.js';
import { actorFrom } from './actor.js';
import type { AppContext } from './context.js';
import { truncate } from './ui/embeds.js';
import { FORMAT_LABELS } from '../services/tournaments.js';

type Choice = { name: string; value: string };

const respond = (i: AutocompleteInteraction, choices: Choice[]) =>
  i.respond(choices.slice(0, 25).map((c) => ({ name: truncate(c.name, 100), value: c.value.slice(0, 100) }))).catch(() => undefined);

/** Shared autocomplete for options named team / tournament / match / event / game / award. */
export async function handleAutocomplete(ctx: AppContext, i: AutocompleteInteraction): Promise<void> {
  if (!i.guildId) return respond(i, []);
  const focused = i.options.getFocused(true);
  const q = String(focused.value ?? '');
  switch (focused.name) {
    case 'team':
    case 'team1':
    case 'team2':
    case 'to': {
      const list = await searchTeams(ctx.db, i.guildId, q);
      return respond(i, list.map((t) => ({ name: `${t.name}${t.tag ? ` [${t.tag}]` : ''} · ${t.game}`, value: t.id })));
    }
    case 'tournament': {
      const activeOnly = ['register', 'withdraw', 'start', 'live', 'result', 'forfeit', 'disqualify', 'cancel', 'entries', 'schedule'].includes(i.options.getSubcommand(false) ?? '');
      const list = await searchTournaments(ctx.db, i.guildId, q, { activeOnly });
      const status = { registration: 'inscriptions', ongoing: 'en cours', completed: 'terminé', cancelled: 'annulé' } as const;
      return respond(i, list.map((t) => ({ name: `${t.name} · ${FORMAT_LABELS[t.format]} · ${status[t.status]}`, value: t.id })));
    }
    case 'match': {
      const tId = i.options.getString('tournament');
      if (!tId || !/^[0-9a-f-]{36}$/i.test(tId)) return respond(i, [{ name: 'Choisis d’abord le tournoi', value: 'none' }]);
      const sub = i.options.getSubcommand(false);
      const wanted = sub === 'correct' || sub === 'mvp' ? ['completed'] : ['ready', 'reported'];
      const ms = (
        sub === 'result' || sub === 'forfeit'
          ? await openMatchesFor(ctx.db, (await actorFrom(ctx, i)).actor, tId)
          : await listMatches(ctx.db, tId)
      ).filter((m) => m.guildId === i.guildId && wanted.includes(m.status) && m.team2Id);
      const names = await teamNames(ctx.db, ms.flatMap((m) => [m.team1Id, m.team2Id]));
      const label = (id: string | null) => (id ? (names.get(id)?.name ?? '?') : '?');
      return respond(
        i,
        ms
          .map((m) => ({ name: `#${m.number} · ${label(m.team1Id)} vs ${label(m.team2Id)}${m.status === 'reported' ? ' (score à confirmer)' : ''}`, value: m.id }))
          .filter((c) => c.name.toLowerCase().includes(q.toLowerCase())),
      );
    }
    case 'event': {
      const list = await searchEvents(ctx.db, i.guildId, q);
      return respond(i, list.map((e) => ({ name: `${e.name} · ${e.startsAt.toLocaleDateString('fr-FR')}${e.status !== 'scheduled' ? ` (${e.status === 'cancelled' ? 'annulé' : 'terminé'})` : ''}`, value: e.id })));
    }
    case 'game': {
      const [g] = await ctx.db.select({ games: guilds.games }).from(guilds).where(eq(guilds.id, i.guildId));
      const games = g?.games ?? [];
      const list = games.filter((x) => x.toLowerCase().includes(q.toLowerCase()));
      if (games.length === 0 && q) list.push(q);
      return respond(i, list.map((x) => ({ name: x, value: x })));
    }
    case 'award': {
      const userId = i.options.get('user')?.value as string | undefined;
      const teamId = i.options.getString('team');
      let rows: (typeof awards.$inferSelect)[] = [];
      if (userId) {
        const p = await getPlayerByUser(ctx.db, i.guildId, userId);
        if (p) rows = await ctx.db.select().from(awards).where(and(eq(awards.guildId, i.guildId), eq(awards.playerId, p.id))).limit(25);
      } else if (teamId && /^[0-9a-f-]{36}$/i.test(teamId)) {
        rows = await ctx.db.select().from(awards).where(and(eq(awards.guildId, i.guildId), eq(awards.teamId, teamId))).limit(25);
      }
      return respond(i, rows.map((a) => ({ name: `${achievement(a.code).emoji} ${achievement(a.code).name} · ${a.createdAt.toLocaleDateString('fr-FR')}${a.note ? ` · ${a.note}` : ''}`, value: String(a.id) })));
    }
    default:
      return respond(i, []);
  }
}

