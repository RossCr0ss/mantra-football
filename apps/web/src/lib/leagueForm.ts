import { getLeagueFixturesCached } from '@/lib/fixturesCache';
import { enrichLeagueFormWithSofascore, usesSofascore } from '@/lib/sofascoreStore';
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
 * Form of every squad player from the cached league fixtures (no per-player FotMob calls). For leagues that use
 * Sofascore (Ukraine) the entries are enriched with imported minutes / ratings / starts.
 */
export async function getLeagueForm(
  leagueId: number,
  players: Pick<SquadPlayer, 'id' | 'name' | 'teamId' | 'teamName'>[],
  opts: { forceRefresh?: boolean } = {},
): Promise<Record<string, PlayerRecentMatch[]>> {
  const { matches } = await getLeagueFixturesCached(leagueId, opts);
  const finishedDesc = matches
    .filter((m) => m.finished && m.date)
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  const byTeam = new Map<number, PlayerRecentMatch[]>();
  const form: Record<string, PlayerRecentMatch[]> = {};
  for (const p of players) {
    if (!byTeam.has(p.teamId)) byTeam.set(p.teamId, teamResultsWindow(finishedDesc, p.teamId, leagueId));
    form[String(p.id)] = byTeam.get(p.teamId)!;
  }
  return usesSofascore(leagueId) ? enrichLeagueFormWithSofascore(leagueId, players, form) : form;
}
