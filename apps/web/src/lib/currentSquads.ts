import { clubNameScore } from './espn';
import { MANTRA_POSITIONS } from './mantraPositions';
import { nameSimilarity, normalizeName, tokenCoverage } from './nameMatch';
import type { FotMobPlayer, FotMobTeam } from './fotmob/types';
import type { MantraPlayer } from './mantraFootball';
import type { SquadPlayer } from '@/types/squad';

/** A FotMob player and a mantrafootball.org player count as the same person at this name similarity. */
const SAME_PLAYER = 0.9;
/** Looser bar, only for a player FotMob already has at the very club mantrafootball.org lists him at ("Gabriel" / "Gabriel Magalhaes"). */
const SAME_PLAYER_AT_CLUB = 0.8;
/** A mantrafootball.org club name can be one of the league's FotMob teams from this score ("Epicentr" / "Epitsentr Kamianets-Podilskyi" scores ~0.6); the one-to-one assignment does the rest. */
const SAME_CLUB = 0.6;

/** Neutral silhouette for players FotMob has no portrait for (an `<Image>` needs a src). */
export const PLACEHOLDER_PORTRAIT =
  'data:image/svg+xml;utf8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#1f2937"/>'
    + '<circle cx="50" cy="38" r="17" fill="#4b5563"/><path d="M16 100c0-24 15-38 34-38s34 14 34 38z" fill="#4b5563"/></svg>',
  );

export interface CurrentSquads {
  byTeam: Map<number, FotMobPlayer[]>;
  /** mantrafootball.org players found in FotMob's squads / players FotMob has never heard of / FotMob players that are not in the game. */
  stats: { matched: number; created: number; dropped: number };
}

/**
 * The league's squads as the game sees them. FotMob's squads (`fotmob_players`) are only as fresh as its last successful
 * read — its www API is blocked — so players who moved clubs are at the old one and new arrivals are missing.
 * mantrafootball.org (reachable) lists every player of the game with his CURRENT club, so it decides WHO is where:
 *  - a mantrafootball.org player FotMob knows (same name, any club) keeps his FotMob record (id, portrait, stats)
 *    and is placed at his mantrafootball.org club;
 *  - one FotMob does not know is created from the mantrafootball.org data with a NEGATIVE id (`-mantraId`), no stats,
 *    and a placeholder portrait — he has no FotMob id, so FotMob-keyed lookups (form, injuries) find nothing for him;
 *  - a FotMob player that is not in the game's pool is dropped (he cannot be picked in Mantra anyway).
 * Players whose mantrafootball.org club is none of the league's teams are skipped. Pure; the input is not modified.
 */
export function buildCurrentSquads(
  teams: FotMobTeam[],
  fotmobByTeam: Map<number, FotMobPlayer[]>,
  mantra: MantraPlayer[],
): CurrentSquads {
  const clubToTeam = assignClubs(Array.from(new Set(mantra.map((m) => m.clubName))), teams);
  const teamOfClub = (club: string): FotMobTeam | null => clubToTeam.get(club) ?? null;

  const all: FotMobPlayer[] = [];
  fotmobByTeam.forEach((list) => all.push(...list));
  const index = indexBySurnameInitial(all);
  const used = new Set<FotMobPlayer>();

  const byTeam = new Map<number, FotMobPlayer[]>(teams.map((t) => [t.id, []]));
  const stats = { matched: 0, created: 0, dropped: 0 };

  for (const m of mantra) {
    const team = teamOfClub(m.clubName);
    if (!team) continue;

    const found = findFotMobPlayer(m, team, index, fotmobByTeam.get(team.id) ?? [], used);
    let player: FotMobPlayer;
    if (found) {
      used.add(found);
      stats.matched++;
      player = { ...found, teamId: team.id, teamName: team.name };
    } else {
      const created = fromMantra(m, team);
      if (!created) continue;
      stats.created++;
      player = created;
    }
    byTeam.get(team.id)!.push(player);
  }
  stats.dropped = all.length - used.size;
  return { byTeam, stats };
}

/**
 * mantrafootball.org club name → league team, one-to-one, best scores first: "Brugge" and "Cercle Brugge" both fit
 * "Cercle Brugge", but the exact one claims it and "Brugge" is left with "Club Brugge".
 */
function assignClubs(clubs: string[], teams: FotMobTeam[]): Map<string, FotMobTeam> {
  const pairs = clubs.flatMap((club) => teams.map((team) => ({
    club, team, score: Math.max(clubNameScore(club, team.name), clubNameScore(club, team.shortName)),
  }))).filter((p) => p.score >= SAME_CLUB).sort((a, b) => b.score - a.score);
  const result = new Map<string, FotMobTeam>();
  const taken = new Set<number>();
  for (const { club, team } of pairs) {
    if (result.has(club) || taken.has(team.id)) continue;
    result.set(club, team);
    taken.add(team.id);
  }
  // Abbreviations score too low for any threshold ("Union SG" / "Union Saint-Gilloise", "Epicentr" / "Epitsentr
  // Kamianets-Podilskyi"). When as many clubs as teams are left over they can only belong together: pair them by best score.
  const clubsLeft = clubs.filter((c) => !result.has(c));
  const teamsLeft = teams.filter((t) => !taken.has(t.id));
  if (clubsLeft.length > 0 && clubsLeft.length === teamsLeft.length) {
    const rest = clubsLeft.flatMap((club) => teamsLeft.map((team) => ({
      club, team, score: Math.max(clubNameScore(club, team.name), clubNameScore(club, team.shortName)),
    }))).sort((a, b) => b.score - a.score);
    for (const { club, team } of rest) {
      if (result.has(club) || taken.has(team.id)) continue;
      result.set(club, team);
      taken.add(team.id);
    }
  }
  return result;
}

/** Best unused FotMob player for a mantrafootball.org one: strict name match anywhere (homonym → the one at his club), else a looser one at that club. */
function findFotMobPlayer(
  m: MantraPlayer,
  team: FotMobTeam,
  index: Map<string, FotMobPlayer[]>,
  atClub: FotMobPlayer[],
  used: Set<FotMobPlayer>,
): FotMobPlayer | null {
  let best: FotMobPlayer | null = null;
  let bestScore = 0;
  for (const p of index.get(initialOf(m.fullName)) ?? []) {
    if (used.has(p)) continue;
    const score = nameSimilarity(p.name, m.fullName);
    if (score < SAME_PLAYER) continue;
    const ranked = score + (p.teamId === team.id ? 0.05 : 0);
    if (ranked > bestScore) { best = p; bestScore = ranked; }
  }
  if (best) return best;

  for (const p of atClub) {
    if (used.has(p)) continue;
    const score = Math.max(tokenCoverage(p.name, m.fullName), nameSimilarity(p.name, m.fullName));
    if (score >= SAME_PLAYER_AT_CLUB && score > bestScore) { best = p; bestScore = score; }
  }
  return best;
}

function fromMantra(m: MantraPlayer, team: FotMobTeam): FotMobPlayer | null {
  const first = MANTRA_POSITIONS.find((d) => d.code === m.positions[0]);
  if (!first) return null; // no position = cannot be placed in a squad
  return {
    id: -m.id,
    name: m.fullName,
    shirtNumber: null,
    position: first.group,
    positionLabel: first.code,
    nationality: '',
    age: null,
    injured: false,
    imageUrl: PLACEHOLDER_PORTRAIT,
    teamName: team.name,
    teamId: team.id,
    seasonRating: null,
    goals: 0,
    assists: 0,
    yellowCards: 0,
    redCards: 0,
  };
}

/** First letter of the last name word. A name pairing only reaches `SAME_PLAYER` when the surname words line up, so this skips almost the whole pool. */
function initialOf(name: string): string {
  const words = normalizeName(name).split(' ').filter(Boolean);
  return words[words.length - 1]?.[0] ?? '';
}

/**
 * The index keys a FotMob player under his last AND first word's initial, because the two sites sometimes swap
 * given name and surname ("Alisson Santana" / "Santana Alisson").
 */
function indexBySurnameInitial(players: FotMobPlayer[]): Map<string, FotMobPlayer[]> {
  const index = new Map<string, FotMobPlayer[]>();
  for (const p of players) {
    const words = normalizeName(p.name).split(' ').filter(Boolean);
    new Set([words[0]?.[0], words[words.length - 1]?.[0]]).forEach((c) => {
      if (!c) return;
      const list = index.get(c);
      if (list) list.push(p); else index.set(c, [p]);
    });
  }
  return index;
}

export interface ClubMove {
  playerId: number;
  name: string;
  fromTeamName: string;
  teamId: number;
  teamName: string;
}

/**
 * Saved squad players whose club differs from the current one. A player is found by id (FotMob id, or the negative id of
 * one created from mantrafootball.org); failing that by an unambiguous name match, since a player FotMob later got a
 * record for changes id. Players not found anywhere (not in the game's pool any more) are left alone.
 */
export function findClubMoves(saved: SquadPlayer[], current: Map<number, FotMobPlayer[]>): ClubMove[] {
  const all: FotMobPlayer[] = [];
  current.forEach((list) => all.push(...list));
  const byId = new Map(all.map((p) => [p.id, p]));
  const index = indexBySurnameInitial(all);

  const moves: ClubMove[] = [];
  for (const sp of saved) {
    let now = byId.get(sp.id);
    if (!now) {
      const hits = (index.get(initialOf(sp.name)) ?? []).filter((p) => nameSimilarity(p.name, sp.name) >= SAME_PLAYER);
      if (hits.length === 1) now = hits[0];
    }
    if (now && now.teamId !== sp.teamId) {
      moves.push({ playerId: sp.id, name: sp.name, fromTeamName: sp.teamName, teamId: now.teamId, teamName: now.teamName });
    }
  }
  return moves;
}
