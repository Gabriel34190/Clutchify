/**
 * Renders sample bracket images for every visual option (dev tool).
 * Usage: npm run brackets:preview  →  previews/bracket-*.png
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { renderBracketImage, type BracketStyle } from '../src/cards/bracketImage.js';
import { bracketTheme } from '../src/cards/bracketThemes.js';
import { tryLoadImage } from '../src/cards/draw.js';
import type { Match } from '../src/db/schema.js';
import { planDoubleElimination, planSingleElimination, sortPlanned, type PlannedMatch } from '../src/services/bracket.js';

const outputDirectory = path.resolve('previews');
mkdirSync(outputDirectory, { recursive: true });
const teamNames = ['Little Gigantes', 'Night Owls', 'Vortex', 'Crimson Five', 'Blue Comets', 'Iron Wolves', 'Neon Ronin', 'Zenith'];
const ids = teamNames.map((_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`);
const names = new Map(ids.map((id, index) => [id, teamNames[index]!]));

/** Builds Match rows from a plan and plays `played` matches (team1 always wins). */
function simulate(planned: PlannedMatch[], played: number): { matches: Match[]; champion: string | null } {
  const sorted = sortPlanned(planned);
  const idOf = new Map(sorted.map((plannedMatch, index) => [plannedMatch.key, `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`]));
  const simulated = sorted.map((plannedMatch, index) => ({
    id: idOf.get(plannedMatch.key)!, number: index + 1, stage: plannedMatch.stage, round: plannedMatch.round, position: plannedMatch.position, groupIndex: null, bestOf: 3,
    team1Id: plannedMatch.team1, team2Id: plannedMatch.team2, score1: null as number | null, score2: null as number | null, winnerId: null as string | null, forfeit: false,
    status: (plannedMatch.team1 && plannedMatch.team2 ? 'ready' : 'pending') as Match['status'],
    nextMatchId: plannedMatch.next ? idOf.get(plannedMatch.next.key)! : null, nextSlot: plannedMatch.next?.slot ?? null,
    loserNextMatchId: plannedMatch.loserNext ? idOf.get(plannedMatch.loserNext.key)! : null, loserNextSlot: plannedMatch.loserNext?.slot ?? null,
  }));
  const byId = new Map(simulated.map((match) => [match.id, match]));
  let champion: string | null = null;
  for (let step = 0; step < played; step++) {
    const match = simulated.find((candidate) => candidate.status === 'ready');
    if (!match) break;
    match.status = 'completed';
    match.winnerId = match.team1Id;
    match.score1 = 2;
    match.score2 = step % 2;
    const loser = match.team2Id;
    const fill = (nextId: string | null, slot: number | null, team: string | null) => {
      const next = nextId ? byId.get(nextId) : undefined;
      if (!next) return;
      if (slot === 1) next.team1Id = team; else next.team2Id = team;
      if (next.team1Id && next.team2Id) next.status = 'ready';
    };
    fill(match.nextMatchId, match.nextSlot, match.winnerId);
    fill(match.loserNextMatchId, match.loserNextSlot, loser);
    if (!match.nextMatchId && match.stage !== 'lower') champion = match.winnerId;
  }
  for (const match of simulated) if (match.stage === 'grand_final_reset' && match.status !== 'ready' && match.status !== 'completed') match.status = 'cancelled';
  return { matches: simulated as unknown as Match[], champion };
}

const logo = await tryLoadImage(readFileSync('assets/logo.png'));
const banner = await tryLoadImage(readFileSync('assets/banner.png'));
const logos = new Map(ids.filter((_, index) => index % 2 === 0).map((id) => [id, logo!]));

const variants: [string, PlannedMatch[], number, Partial<BracketStyle>][] = [
  ['violet-neon-champion', planSingleElimination(ids), 99, { neon: true }],
  ['gold-flat-background', planSingleElimination(ids), 4, { ...pick('gold'), neon: false, background: banner }],
  ['cyan-neon-live', planSingleElimination(ids.slice(0, 6)), 2, { ...pick('cyan'), neon: true }],
  ['red-double-elim', planDoubleElimination(ids), 99, { ...pick('red'), neon: true }],
];
function pick(id: string) {
  const theme = bracketTheme(id);
  return { accent: theme.accent, backdropGradient: theme.backdropGradient };
}
for (const [name, plan, played, style] of variants) {
  const { matches, champion } = simulate(plan, played);
  const png = renderBracketImage(`Clutch Cup · ${name}`, matches, names, { ...style, logos, championId: champion, tournamentLogo: logo });
  writeFileSync(path.join(outputDirectory, `bracket-${name}.png`), png);
  console.log('✓', name);
}
