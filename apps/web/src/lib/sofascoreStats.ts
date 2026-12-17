import { clubSimilarity, sharedSurnameSimilarity, tokenCoverage } from '@/lib/nameMatch';
import {
  seasonRating,
  type SofascoreAbsence, type SofascoreAvailability, type SofascoreMatch, type SofascorePlayerRow,
} from '@/lib/sofascore';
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

/**
 * The player's last `limit` league matches (oldest first, newest rightmost in the UI) built entirely from the imported
 * Sofascore matches: score, opponent, minutes, rating, started, goals, assists. FotMob's fixtures and per-player endpoints
 * are blocked for this league, so Sofascore is the only complete source. A match whose squad list lacks the player
 * counts as "did not play" (0 min). Card flags are not imported (false). `withRatings: false` leaves ratings out (leagues whose
 * ratings come from FotMob — Sofascore's scale differs from the one the scoring weights were fitted to).
 */
export function formFromSofascore(linked: LinkedPlayer, leagueId: number, withRatings = true, limit = 5): PlayerRecentMatch[] {
  return linked.teamMatches.slice(-limit).map((m): PlayerRecentMatch => {
    const isHome = m.home.id === linked.sofascoreTeamId;
    const goalsFor = isHome ? m.homeScore : m.awayScore;
    const goalsAgainst = isHome ? m.awayScore : m.homeScore;
    const opponent = isHome ? m.away : m.home;
    const row = m.players.find((r) => r.playerId === linked.sofascorePlayerId);
    const minutes = row?.minutes ?? 0;
    return {
      matchId: String(m.eventId),
      date: new Date(m.startTimestamp * 1000).toISOString(),
      opponentName: opponent.name,
      opponentId: opponent.id,
      isHome,
      result: goalsFor == null || goalsAgainst == null ? null : goalsFor > goalsAgainst ? 'W' : goalsFor < goalsAgainst ? 'L' : 'D',
      goalsFor,
      goalsAgainst,
      minutesPlayed: minutes,
      rating: withRatings ? row?.rating ?? null : null,
      goals: row?.goals ?? 0,
      assists: row?.assists ?? 0,
      yellowCard: false,
      redCard: false,
      leagueId,
      started: !!row && row.started && minutes > 0,
    };
  });
}


// ─── Cards → suspension info ──────────────────────────────────────────────────────────────────────────────────

export interface SofascoreCardSummary {
  /** Yellow cards of the season (a second yellow is a sending-off, not counted here — like the FotMob-based count). */
  seasonYellowCards: number;
  /** A sending-off (red / second yellow) in the player's latest carded match, within `recencyDays` of `now`. */
  redCardLastMatch: boolean;
  lastCardedMatchDate: string | null;
}

/**
 * Card summary per linked squad player from the imported matches' `cards`. Same rules as the FotMob-based
 * `getLeagueSuspensionInfo` (a later card overrides "red in the last match"), so the two can be combined. Only players with
 * at least one card are returned. Matches without a `cards` field (imported before cards were read) contribute nothing.
 */
export function cardSummaryFromSofascore(
  linked: Map<number, LinkedPlayer>,
  now: number = Date.now(),
  recencyDays = 12,
): Map<number, SofascoreCardSummary> {
  const out = new Map<number, SofascoreCardSummary>();
  linked.forEach((l, squadId) => {
    let summary: SofascoreCardSummary | null = null;
    for (const m of l.teamMatches) {
      for (const c of [...(m.cards ?? [])].sort((a, b) => a.minute - b.minute)) {
        if (c.playerId !== l.sofascorePlayerId) continue;
        summary ??= { seasonYellowCards: 0, redCardLastMatch: false, lastCardedMatchDate: null };
        if (c.card === 'yellow') summary.seasonYellowCards += 1;
        const ageDays = (now - m.startTimestamp * 1000) / 86_400_000;
        summary.redCardLastMatch = c.card !== 'yellow' && ageDays <= recencyDays;
        summary.lastCardedMatchDate = new Date(m.startTimestamp * 1000).toISOString();
      }
    }
    if (summary) out.set(squadId, summary);
  });
  return out;
}

// ─── Absences → squad players ─────────────────────────────────────────────────────────────────────────────────

export interface MatchedAbsence extends SofascoreAbsence {
  /** When the snapshot was taken. */
  fetchedAt: string;
}

/**
 * Squad players that are on the absences list ahead of their team's next match: club by name similarity, then the player by
 * name token coverage within that club's list, else a unique shared surname (not when a squad teammate shares it). An
 * ambiguous best match is skipped — no data beats another player's injury.
 */
export function matchAbsences(availability: SofascoreAvailability, players: SquadRef[]): Map<number, MatchedAbsence> {
  const teamFor = (teamName: string) => {
    let best: { team: SofascoreAvailability['teams'][number]; score: number } | null = null;
    for (const team of availability.teams) {
      const score = clubSimilarity(teamName, team.teamName);
      if (score >= MIN_TEAM_SIMILARITY && (!best || score > best.score)) best = { team, score };
    }
    return best?.team ?? null;
  };

  const out = new Map<number, MatchedAbsence>();
  for (const p of players) {
    const team = teamFor(p.teamName);
    if (!team || team.missing.length === 0) continue;

    const scored = team.missing
      .map((a) => ({ a, score: tokenCoverage(p.name, a.name) }))
      .filter((c) => c.score >= MIN_NAME_COVERAGE)
      .sort((x, y) => y.score - x.score);
    if (scored.length > 1 && scored[1].score === scored[0].score) continue;

    let found: SofascoreAbsence | null = scored[0]?.a ?? null;
    if (!found) {
      const bySurname = team.missing.filter((a) => sharedSurnameSimilarity(p.name, a.name) >= MIN_SURNAME_SIMILARITY);
      const teammates = players.filter((q) => q !== p && teamFor(q.teamName) === team && sharedSurnameSimilarity(p.name, q.name) >= MIN_SURNAME_SIMILARITY);
      if (bySurname.length !== 1 || teammates.length > 0) continue;
      found = bySurname[0];
    }
    out.set(p.id, { ...found, fetchedAt: availability.fetchedAt });
  }
  return out;
}

export { mergeSofascoreMatches } from '@/lib/sofascore';
