import { clubSimilarity, sharedSurnameSimilarity, tokenCoverage } from '@/lib/nameMatch';
import { seasonRating, type SofascoreMatch, type SofascorePlayerRow } from '@/lib/sofascore';
import type { PlayerRecentMatch } from '@/lib/fotmob';

/**
 * Pure glue between the imported Sofascore matches and the FotMob-keyed squad: which Sofascore player is which
 * squad player, season rating, and per-match form. No I/O — `sofascoreStore.ts` loads the matches.
 */

export interface SquadRef {
  id: number;
  name: string;
  teamName: string;
}

export interface LinkedPlayer {
  sofascorePlayerId: number;
  sofascoreTeamId: number;
  /** Appearances in chronological order (only matches where the player is in the match squad). */
  rows: { match: SofascoreMatch; row: SofascorePlayerRow }[];
  /** All imported matches of the player's team, chronological — to tell "did not play" from "not imported". */
  teamMatches: SofascoreMatch[];
}

const MIN_TEAM_SIMILARITY = 0.8;
const MIN_NAME_COVERAGE = 0.85;
const MIN_SURNAME_SIMILARITY = 0.9;

/**
 * Links squad players (FotMob ids) to Sofascore players: club by name similarity, then the player by name token
 * coverage within that club. An ambiguous best match is skipped — no data beats another player's ratings.
 */
export function linkSofascoreToSquad(matches: SofascoreMatch[], players: SquadRef[]): Map<number, LinkedPlayer> {
  const teams = new Map<number, string>();
  for (const m of matches) {
    teams.set(m.home.id, m.home.name);
    teams.set(m.away.id, m.away.name);
  }
  const sorted = [...matches].sort((a, b) => a.startTimestamp - b.startTimestamp);

  const teamIdByName = new Map<string, number>();
  const sofaTeamFor = (teamName: string): number | null => {
    if (teamIdByName.has(teamName)) return teamIdByName.get(teamName) ?? null;
    let best: { id: number; score: number } | null = null;
    teams.forEach((name, id) => {
      const score = clubSimilarity(teamName, name);
      if (score >= MIN_TEAM_SIMILARITY && (!best || score > best.score)) best = { id, score };
    });
    const id = (best as { id: number } | null)?.id ?? null;
    if (id !== null) teamIdByName.set(teamName, id);
    return id;
  };

  const out = new Map<number, LinkedPlayer>();
  for (const p of players) {
    const teamId = sofaTeamFor(p.teamName);
    if (teamId === null) continue;

    const candidates = new Map<number, string>();
    for (const m of sorted) for (const r of m.players) if (r.teamId === teamId) candidates.set(r.playerId, r.name);
    const scored = Array.from(candidates.entries())
      .map(([id, name]) => ({ id, score: tokenCoverage(p.name, name) }))
      .filter((c) => c.score >= MIN_NAME_COVERAGE)
      .sort((a, b) => b.score - a.score);
    if (scored.length > 1 && scored[1].score === scored[0].score) continue;

    let sofaId: number | null = scored[0]?.id ?? null;
    if (sofaId === null) {
      // Fallback: same club and a unique shared surname (given names are often transliterated differently).
      // Skipped when a teammate in the squad shares that surname, so two brothers never swap ratings.
      const bySurname = Array.from(candidates.entries()).filter(([, name]) => sharedSurnameSimilarity(p.name, name) >= MIN_SURNAME_SIMILARITY);
      const teammates = players.filter((q) => q !== p && teamId === sofaTeamFor(q.teamName) && sharedSurnameSimilarity(p.name, q.name) >= MIN_SURNAME_SIMILARITY);
      if (bySurname.length !== 1 || teammates.length > 0) continue;
      sofaId = bySurname[0][0];
    }

    const teamMatches = sorted.filter((m) => m.home.id === teamId || m.away.id === teamId);
    const rows: LinkedPlayer['rows'] = [];
    for (const m of teamMatches) {
      const row = m.players.find((r) => r.playerId === sofaId);
      if (row) rows.push({ match: m, row });
    }
    out.set(p.id, { sofascorePlayerId: sofaId, sofascoreTeamId: teamId, rows, teamMatches });
  }
  return out;
}

export interface SofascoreSeasonStats {
  rating: number | null;
  matchesPlayed: number;
  minutesPlayed: number;
}

/** Season rating / appearances / minutes per squad player; players without a rated appearance are omitted. */
export function sofascoreSeasonStats(linked: Map<number, LinkedPlayer>): Map<number, SofascoreSeasonStats> {
  const out = new Map<number, SofascoreSeasonStats>();
  linked.forEach((l, id) => {
    const s = seasonRating(l.rows.map((r) => r.row));
    if (s.rating !== null) out.set(id, { rating: s.rating, matchesPlayed: s.appearances, minutesPlayed: s.minutes });
  });
  return out;
}

/** A Sofascore match is "the same match" as a FotMob one when the same team plays within this window. */
const SAME_MATCH_WINDOW_MS = 36 * 3_600_000;

/**
 * Fills minutes / rating / started / goals / assists of a player's FotMob form entries from Sofascore. A match found
 * in the import where the player is not in the squad list counts as "did not play" (0 min); a match that was never
 * imported (the import is a snapshot) is left untouched. Entries are matched by team + date, so FotMob/Sofascore
 * team naming never matters here.
 */
export function enrichFormWithSofascore(form: PlayerRecentMatch[], linked: LinkedPlayer): PlayerRecentMatch[] {
  return form.map((m) => {
    const t = new Date(m.date).getTime();
    const sm = linked.teamMatches.find((x) => Math.abs(x.startTimestamp * 1000 - t) <= SAME_MATCH_WINDOW_MS);
    if (!sm) return m;
    const row = sm.players.find((r) => r.playerId === linked.sofascorePlayerId);
    if (!row) return { ...m, minutesPlayed: 0, rating: null, started: false, goals: 0, assists: 0 };
    return {
      ...m,
      minutesPlayed: row.minutes ?? 0,
      rating: row.rating,
      started: row.started && (row.minutes ?? 0) > 0,
      goals: row.goals,
      assists: row.assists,
    };
  });
}

/**
 * Union of two match lists by `eventId` (`primary` wins on a clash), restricted to the newest season present —
 * the database copy beats the bundled snapshot, and an old season never mixes into the current one.
 */
export function mergeSofascoreMatches(primary: SofascoreMatch[], fallback: SofascoreMatch[]): SofascoreMatch[] {
  const byId = new Map<number, SofascoreMatch>();
  for (const m of fallback) byId.set(m.eventId, m);
  for (const m of primary) byId.set(m.eventId, m);
  const all = Array.from(byId.values());
  const newest = all.reduce((max, m) => Math.max(max, m.seasonId), 0);
  return all.filter((m) => m.seasonId === newest);
}
