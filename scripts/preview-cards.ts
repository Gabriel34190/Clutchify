/**
 * Renders every card template with sample data into ./previews (or the folder given as
 * first argument). Sample values are clearly fictitious and only used for design review.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { renderBadgeGrid } from '../src/cards/badges.js';
import { renderPlayerCard, renderTeamCard } from '../src/cards/cards.js';
import { CARD_TEMPLATE_IDS } from '../src/cards/templates.js';
import { ACHIEVEMENTS } from '../src/services/achievementCatalog.js';

const outputDirectory = process.argv[2] ?? 'previews';
mkdirSync(outputDirectory, { recursive: true });

for (const id of CARD_TEMPLATE_IDS) {
  const png = await renderPlayerCard(
    {
      name: 'Sample Player',
      photo: null,
      teamName: 'Demo Team',
      teamTag: 'DEMO',
      teamLogo: null,
      teamColor: '#7c3aed',
      game: 'Valorant',
      position: 'Duelist',
      nationality: 'FR',
      number: 7,
      rating: 88,
      stats: { played: 42, wins: 30, winRate: 71.4, titles: 2, mvps: 5, tournaments: 6 },
      awards: [
        { code: 'CHAMPION', count: 2 },
        { code: 'MVP', count: 5 },
        { code: 'WIN_STREAK_5', count: 1 },
        { code: 'FINALIST', count: 1 },
      ],
    },
    id,
  );
  writeFileSync(path.join(outputDirectory, `player-${id}.png`), png);
  const team = await renderTeamCard(
    {
      name: 'Demo Team',
      tag: 'DEMO',
      game: 'Valorant',
      logo: null,
      banner: null,
      primaryColor: '#7c3aed',
      secondaryColor: '#22d3ee',
      captain: 'Sample Player',
      roster: ['Sample Player', 'Player Two', 'Player Three', 'Player Four', 'Player Five', 'Sub One', 'Coach'].map((name, index) => ({ name, role: index === 0 ? 'Capitaine' : index < 5 ? 'Titulaire' : index === 5 ? 'Remplaçant' : 'Coach' })),
      rank: { rank: 1, of: 12 },
      stats: { played: 40, wins: 29, losses: 11, winRate: 72.5, titles: 3, tournaments: 7 },
      awards: [{ code: 'CHAMPION', count: 3 }, { code: 'UNDEFEATED', count: 1 }],
      titles: ['Clutch Cup S2', 'Winter Major', 'Night League'],
      createdAt: new Date('2025-03-01'),
    },
    id,
  );
  writeFileSync(path.join(outputDirectory, `team-${id}.png`), team);
}
writeFileSync(
  path.join(outputDirectory, 'badges.png'),
  await renderBadgeGrid('Badges — Sample Player', ACHIEVEMENTS.slice(0, 6).map((definition, index) => ({ definition, count: index + 1 })), ACHIEVEMENTS.slice(6)),
);
console.log(`Previews written to ${outputDirectory}`);
