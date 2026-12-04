import { getLeagueFixturesCached } from '@/lib/fixturesCache';
import { getSofascoreLinks, usesSofascore, usesSofascoreRatings } from '@/lib/sofascoreStore';
import { formFromSofascore } from '@/lib/sofascoreStats';
import type { LeagueMatch, PlayerRecentMatch } from '@/lib/fotmob';
import type { SquadPlayer } from '@/types/squad';

/**
 * Team results (W/D/L + score + opponent) of a team's last 5 finished league matches, oldest first
 * (newest rightmost in the UI). Player-level fields (minutes, rating, started, goals…) are empty here —
 * FotMob's per-player endpoint is Turnstile-blocked, so they stay null unless enriched from Sofascore.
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
 * Form of every squad player. Players Sofascore data exists for (leagues with `sofascoreTournamentId`) get it from the imported
 * Sofascore matches — minutes, starts, goals, assists, results, and ratings only where `sofascoreRatings` is set. Everyone else
 * gets the cached league fixtures (team results; player fields stay empty — no per-player FotMob calls here).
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
    form[String(p.id)] = byTeam.get(p.teamId)!;
  }
  return form;
}
