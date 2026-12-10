import { describe, expect, it } from 'vitest';
import { renderBadgeGrid } from '../src/cards/badges.js';
import { renderBracketImage } from '../src/cards/bracketImage.js';
import { renderPlayerCard, renderTeamCard } from '../src/cards/cards.js';
import { CARD_TEMPLATE_IDS } from '../src/cards/templates.js';
import type { Match } from '../src/db/schema.js';
import { ACHIEVEMENTS } from '../src/services/achievementCatalog.js';
import { planDoubleElimination } from '../src/services/bracket.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

describe('card rendering', () => {
  it.each(CARD_TEMPLATE_IDS)('renders player and team cards with template %s', async (id) => {
    const player = await renderPlayerCard(
      { name: 'X', photo: null, teamName: null, teamTag: null, teamLogo: null, teamColor: null, game: null, position: null, nationality: null, number: null, rating: null, stats: { played: 0, wins: 0, winRate: null, titles: 0, mvps: 0, tournaments: 0 }, awards: [] },
      id,
    );
    expect(player.subarray(0, 4).equals(PNG)).toBe(true);
    const team = await renderTeamCard(
      { name: 'Y', tag: null, game: 'G', logo: null, banner: null, primaryColor: null, secondaryColor: null, captain: null, roster: [], rank: null, stats: { played: 0, wins: 0, losses: 0, winRate: null, titles: 0, tournaments: 0 }, awards: [], createdAt: new Date() },
      id,
    );
    expect(team.subarray(0, 4).equals(PNG)).toBe(true);
  });

  it('renders badges and brackets', async () => {
    expect((await renderBadgeGrid('t', ACHIEVEMENTS.map((definition) => ({ definition, count: 1 })))).subarray(0, 4).equals(PNG)).toBe(true);
    const plan = planDoubleElimination(['a', 'b', 'c', 'd', 'e']);
    const bracketMatches = plan.map((plannedMatch, index) => ({ id: plannedMatch.key, number: index + 1, stage: plannedMatch.stage, round: plannedMatch.round, position: plannedMatch.position, team1Id: plannedMatch.team1, team2Id: plannedMatch.team2, nextMatchId: plannedMatch.next?.key ?? null, nextSlot: plannedMatch.next?.slot ?? null, status: plannedMatch.team1 && plannedMatch.team2 ? 'ready' : 'pending', score1: null, score2: null, winnerId: null, forfeit: false })) as unknown as Match[];
    const png = renderBracketImage('Test', bracketMatches, new Map([['a', 'Alpha'], ['b', 'Bravo']]));
    expect(png.subarray(0, 4).equals(PNG)).toBe(true);
  });
});
