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

const out = path.resolve('previews');
mkdirSync(out, { recursive: true });
const teamNames = ['Little Gigantes', 'Night Owls', 'Vortex', 'Crimson Five', 'Blue Comets', 'Iron Wolves', 'Neon Ronin', 'Zenith'];
const ids = teamNames.map((_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
const names = new Map(ids.map((id, i) => [id, teamNames[i]!]));

/** Builds Match rows from a plan and plays `played` matches (team1 always wins). */
function simulate(planned: PlannedMatch[], played: number): { matches: Match[]; champion: string | null } {
  const sorted = sortPlanned(planned);
  const idOf = new Map(sorted.map((p, i) => [p.key, `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`]));
  const ms = sorted.map((p, i) => ({
    id: idOf.get(p.key)!, number: i + 1, stage: p.stage, round: p.round, position: p.position, groupIndex: null, bestOf: 3,
    team1Id: p.team1, team2Id: p.team2, score1: null as number | null, score2: null as number | null, winnerId: null as string | null, forfeit: false,
    status: (p.team1 && p.team2 ? 'ready' : 'pending') as Match['status'],
    nextMatchId: p.next ? idOf.get(p.next.key)! : null, nextSlot: p.next?.slot ?? null,
    loserNextMatchId: p.loserNext ? idOf.get(p.loserNext.key)! : null, loserNextSlot: p.loserNext?.slot ?? null,
  }));
  const byId = new Map(ms.map((m) => [m.id, m]));
  let champion: string | null = null;
  for (let k = 0; k < played; k++) {
    const m = ms.find((x) => x.status === 'ready');
    if (!m) break;
    m.status = 'completed';
    m.winnerId = m.team1Id;
    m.score1 = 2;
    m.score2 = k % 2;
    const loser = m.team2Id;
    const fill = (nid: string | null, slot: number | null, team: string | null) => {
      const n = nid ? byId.get(nid) : undefined;
      if (!n) return;
      if (slot === 1) n.team1Id = team; else n.team2Id = team;
      if (n.team1Id && n.team2Id) n.status = 'ready';
    };
    fill(m.nextMatchId, m.nextSlot, m.winnerId);
    fill(m.loserNextMatchId, m.loserNextSlot, loser);
    if (!m.nextMatchId && m.stage !== 'lower') champion = m.winnerId;
  }
  for (const m of ms) if (m.stage === 'grand_final_reset' && m.status !== 'ready' && m.status !== 'completed') m.status = 'cancelled';
  return { matches: ms as unknown as Match[], champion };
}

const logo = await tryLoadImage(readFileSync('assets/logo.png'));
const banner = await tryLoadImage(readFileSync('assets/banner.png'));
const logos = new Map(ids.filter((_, i) => i % 2 === 0).map((id) => [id, logo!]));

const variants: [string, PlannedMatch[], number, Partial<BracketStyle>][] = [
  ['violet-neon-champion', planSingleElimination(ids), 99, { neon: true }],
  ['gold-flat-background', planSingleElimination(ids), 4, { ...pick('gold'), neon: false, background: banner }],
  ['cyan-neon-live', planSingleElimination(ids.slice(0, 6)), 2, { ...pick('cyan'), neon: true }],
  ['red-double-elim', planDoubleElimination(ids), 99, { ...pick('red'), neon: true }],
];
function pick(id: string) {
  const t = bracketTheme(id);
  return { accent: t.accent, bg: t.bg };
}
for (const [name, plan, played, style] of variants) {
  const { matches, champion } = simulate(plan, played);
  const png = renderBracketImage(`Clutch Cup · ${name}`, matches, names, { ...style, logos, championId: champion, tournamentLogo: logo });
  writeFileSync(path.join(out, `bracket-${name}.png`), png);
  console.log('✓', name);
}
