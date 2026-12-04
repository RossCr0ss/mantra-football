import { getLeagueFixturesCached } from '@/lib/fixturesCache';
import { getMatchPlayersCached } from '@/lib/fotmobCache';
import { getSofascoreLinks, usesSofascore, usesSofascoreRatings } from '@/lib/sofascoreStore';
import { formFromSofascore } from '@/lib/sofascoreStats';
import type { LeagueMatch, MatchPlayerLine, PlayerRecentMatch } from '@/lib/fotmob';
import type { SquadPlayer } from '@/types/squad';

/**
 * Team results (W/D/L + score + opponent) of a team's last 5 finished league matches, oldest first
 * (newest rightmost in the UI). Player-level fields (minutes, rating, started, goals…) are empty here —
 * FotMob's per-player endpoint is Turnstile-blocked, so they stay null here and are filled from match lineups
 * (`applyMatchPlayerLines`) or Sofascore.
 */
export function teamResultsWindow(finishedDesc: LeagueMatch[], teamId: number, leagueId: number): PlayerRecentMatch[] {
  return finishedDesc
    .filter((m) => m.homeTeam.id === teamId || m.awayTeam.id === teamId)
    .slice(0, 5)
    .reverse()
    .map((m): PlayerRecentMatch => {
      const isHome = m.homeTeam.id === teamId;
      const goalsFor     = isHome ? m.homeScore : m.awayScore;
      const goalsAgainst = isHome ? m.awayScore : m.homeScore;
      const opponent = isHome ? m.awayTeam : m.homeTeam;
      let result: 'W' | 'D' | 'L' | null = null;
      if (goalsFor != null && goalsAgainst != null) {
        result = goalsFor > goalsAgainst ? 'W' : goalsFor === goalsAgainst ? 'D' : 'L';
      }
      return {
        matchId: m.matchId,
        date: m.date,
        opponentName: opponent.name,
        opponentId: opponent.id,
        isHome,
        result,
        goalsFor,
        goalsAgainst,
        minutesPlayed: null,
        rating: null,
        goals: 0,
        assists: 0,
        yellowCard: false,
        redCard: false,
        leagueId,
        started: false,
      };
    });
}

/**
 * Fills the player fields (minutes, start, goals, assists) of a team-results window from the match lineups.
 * A match whose lineup is unknown stays without player data (`minutesPlayed: null` = no evidence); a match with a
 * lineup the player is not in counts as "did not play" (0 minutes, not started). Ratings stay null: the 40 % form-rating
 * blend of the tour score is not validated for FotMob data.
 */
export function applyMatchPlayerLines(
  window: PlayerRecentMatch[],
  playerId: number,
  linesByMatch: ReadonlyMap<string, MatchPlayerLine[]>,
): PlayerRecentMatch[] {
  return window.map((m) => {
    const lines = linesByMatch.get(m.matchId);
    if (!lines || lines.length === 0) return m;
    const line = lines.find((l) => l.playerId === playerId);
    return {
      ...m,
      minutesPlayed: line?.minutes ?? 0,
      started: line?.started ?? false,
      goals: line?.goals ?? 0,
      assists: line?.assists ?? 0,
    };
  });
}

const MATCH_LINES_CONCURRENCY = 6;

/** Lineups of the given matches from the MongoDB cache (finished matches never change); a failing match is simply missing. */
async function loadMatchLines(matchIds: string[]): Promise<Map<string, MatchPlayerLine[]>> {
  const out = new Map<string, MatchPlayerLine[]>();
  let next = 0;
  const worker = async () => {
    while (next < matchIds.length) {
      const id = matchIds[next++];
      try { out.set(id, await getMatchPlayersCached(id)); } catch { /* no evidence for this match */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(MATCH_LINES_CONCURRENCY, matchIds.length) }, worker));
  return out;
}

/**
 * Form of every squad player. Players Sofascore data exists for (leagues with `sofascoreTournamentId`) get it from the imported
 * Sofascore matches — minutes, starts, goals, assists, results, and ratings only where `sofascoreRatings` is set. Everyone else
 * gets the cached league fixtures (team results) plus the lineups of those matches from FotMob's match details (cached
 * per finished match): minutes, starts, goals, assists — the last-5-matches form that the blocked `playerData` endpoint
 * can no longer give. The first call for a league fetches ~50 matches, later calls only the new ones.
 */
export async function getLeagueForm(
  leagueId: number,
  players: Pick<SquadPlayer, 'id' | 'name' | 'teamId' | 'teamName'>[],
  opts: { forceRefresh?: boolean } = {},
): Promise<Record<string, PlayerRecentMatch[]>> {
  const links = usesSofascore(leagueId) ? await getSofascoreLinks(leagueId, players) : new Map();
  const form: Record<string, PlayerRecentMatch[]> = {};
  const rest = players.filter((p) => {
    const linked = links.get(p.id);
    if (linked) form[String(p.id)] = formFromSofascore(linked, leagueId, usesSofascoreRatings(leagueId));
    return !linked;
  });
  if (rest.length === 0) return form;

  const { matches } = await getLeagueFixturesCached(leagueId, opts);
  const finishedDesc = matches
    .filter((m) => m.finished && m.date)
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  const byTeam = new Map<number, PlayerRecentMatch[]>();
  for (const p of rest) {
    if (!byTeam.has(p.teamId)) byTeam.set(p.teamId, teamResultsWindow(finishedDesc, p.teamId, leagueId));
  }
  const matchIds = Array.from(new Set(Array.from(byTeam.values()).flatMap((w) => w.map((m) => m.matchId))));
  const linesByMatch = await loadMatchLines(matchIds);
  for (const p of rest) form[String(p.id)] = applyMatchPlayerLines(byTeam.get(p.teamId)!, p.id, linesByMatch);
  return form;
}
