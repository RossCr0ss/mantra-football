import { getLeagueTeamsCached, getTeamPlayersCached } from './fotmobCache';
import { getMantraTournamentPlayersCached } from './mantraFootballCache';
import { MANTRA_TOURNAMENT_ID } from './mantraFootball';
import { buildCurrentSquads } from './currentSquads';
import type { FotMobPlayer } from './fotmob/types';

const MEMO_MS = 2 * 60_000;
const memo = new Map<number, { at: number; byTeam: Promise<Map<number, FotMobPlayer[]> | null> }>();

/** Every team of the league with transfers applied (null when it cannot be built). Memoised: the editor asks once per team click. */
export function leagueSquadsCurrent(leagueId: number): Promise<Map<number, FotMobPlayer[]> | null> {
  const hit = memo.get(leagueId);
  if (hit && Date.now() - hit.at < MEMO_MS) return hit.byTeam;
  const byTeam = build(leagueId).catch(() => null);
  memo.set(leagueId, { at: Date.now(), byTeam });
  return byTeam;
}

async function build(leagueId: number): Promise<Map<number, FotMobPlayer[]> | null> {
  const tournamentId = MANTRA_TOURNAMENT_ID[leagueId];
  if (tournamentId == null) return null;
  const [teams, mantra] = await Promise.all([
    getLeagueTeamsCached(leagueId),
    getMantraTournamentPlayersCached(tournamentId),
  ]);
  if (teams.length === 0 || mantra.length === 0) return null;
  const lists = await Promise.all(
    teams.map(async (t) => [t.id, await getTeamPlayersCached(t.id, t.name).catch(() => [] as FotMobPlayer[])] as const),
  );
  return buildCurrentSquads(teams, new Map(lists), mantra).byTeam;
}

/**
 * One team's players with transfers applied: FotMob's squads can be months old while its www API is blocked, so each
 * player is placed at the club mantrafootball.org lists (`buildCurrentSquads`). Reads only caches/stale docs; any failure
 * (no league teams, mantrafootball.org down) degrades to the plain FotMob squad of that team.
 */
export async function getTeamPlayersCurrent(
  leagueId: number,
  teamId: number,
  teamName: string,
): Promise<FotMobPlayer[]> {
  const byTeam = await leagueSquadsCurrent(leagueId);
  const list = byTeam?.get(teamId);
  return list ?? getTeamPlayersCached(teamId, teamName);
}
