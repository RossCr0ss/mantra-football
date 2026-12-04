export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { parseLeagueParam, apiError } from '@/lib/apiUtils';
import { getDb } from '@/lib/mongodb';
import { getSquadSeasonStats, getSquadPriorSeasonStats } from '@/lib/squadStats';
import { getCachedAt } from '@/lib/mongoCache';
import { getLeagueSeasonIdCached } from '@/lib/fotmobCache';
import type { PlayerSeasonStats } from '@/lib/fotmob';
import type { Squad, MantraPosition } from '@/types/squad';
import { MANTRA_POSITIONS } from '@/lib/mantraPositions';

export interface PlayerAnalytics extends PlayerSeasonStats {
  name: string;
  teamName: string;
  teamId: number;
  /** FotMob position label — use as fallback when mantraPositions is empty */
  position: string;
  /** Effective group: derived from mantraPositions[0] when set, else FotMob positionGroup */
  positionGroup: string;
  imageUrl: string;
  mantraPositions: MantraPosition[];
  /**
   * Previous completed season's stats — used only as an early-season scoring
   * fallback by the Tour Selector auto-select (see calcScore in tour/page.tsx),
   * never displayed as this season's numbers. Null once the current season has
   * enough of its own sample.
   */
  priorSeason: Partial<PlayerSeasonStats> | null;
}

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const league = parseLeagueParam(params.id);
  if (!league) return apiError('League not found', 404);
  const leagueId = league.id;

  const forceRefresh = req.nextUrl.searchParams.get('refresh') === '1';
  const opts = { forceRefresh };

  const db = await getDb();
  const saved = await db.collection<Squad>('squads').findOne({ leagueId });
  if (!saved?.players.length) return NextResponse.json({ players: [], dataUpdatedAt: null });

  const [allStats, priorStats] = await Promise.all([
    getSquadSeasonStats(leagueId, saved.players, opts),
    getSquadPriorSeasonStats(leagueId, saved.players, opts),
  ]);

  const players: PlayerAnalytics[] = saved.players.map((p) => {
    const s = allStats.get(p.id);
    const mantraPositions: MantraPosition[] = p.mantraPositions ?? [];
    const effectiveGroup = mantraPositions.length > 0
      ? (MANTRA_POSITIONS.find((d) => d.code === mantraPositions[0])?.group ?? p.positionGroup)
      : p.positionGroup;
    return {
      playerId:              p.id,
      name:                  p.name,
      teamName:              p.teamName,
      teamId:                p.teamId,
      position:              p.position,
      positionGroup:         effectiveGroup,
      imageUrl:              p.imageUrl,
      mantraPositions,
      rating:                s?.rating              ?? null,
      goals:                 s?.goals               ?? 0,
      assists:               s?.assists             ?? 0,
      yellowCards:           s?.yellowCards         ?? 0,
      redCards:              s?.redCards            ?? 0,
      leagueRank:            s?.leagueRank          ?? null,
      matchesPlayed:         s?.matchesPlayed       ?? 0,
      minutesPlayed:         s?.minutesPlayed       ?? 0,
      cleanSheets:           s?.cleanSheets         ?? 0,
      saves:                 s?.saves               ?? 0,
      goalsConceded:         s?.goalsConceded       ?? 0,
      savePercentage:        s?.savePercentage      ?? null,
      goalsPrevented:        s?.goalsPrevented      ?? null,
      penaltySaves:          s?.penaltySaves        ?? null,
      actedSweeper:          s?.actedSweeper        ?? null,
      highClaims:            s?.highClaims          ?? null,
      errorLeadToGoal:       s?.errorLeadToGoal     ?? null,
      tackles:               s?.tackles             ?? null,
      interceptions:         s?.interceptions       ?? null,
      clearances:            s?.clearances          ?? null,
      blockedShots:          s?.blockedShots        ?? null,
      aerialsWon:            s?.aerialsWon          ?? null,
      foulsCommitted:        s?.foulsCommitted      ?? null,
      possessionWonFinal3rd: s?.possessionWonFinal3rd ?? null,
      dribbledPast:          s?.dribbledPast        ?? null,
      expectedGoals:         s?.expectedGoals       ?? null,
      shots:                 s?.shots               ?? null,
      chancesCreated:        s?.chancesCreated      ?? null,
      successfulDribbles:    s?.successfulDribbles  ?? null,
      bigChancesCreated:     s?.bigChancesCreated   ?? null,
      bigChancesMissed:      s?.bigChancesMissed    ?? null,
      priorSeason:           priorStats.get(p.id)   ?? null,
    };
  });

  // "Updated … ago" = the newest of the team-stats doc and the league rating.json doc (the www team endpoint can be
  // blocked while the CDN keeps refreshing — the label must not freeze then).
  const firstTeamId = saved.players[0]?.teamId;
  const seasonId = await getLeagueSeasonIdCached(leagueId).catch(() => null);
  const stamps = await Promise.all([
    firstTeamId ? getCachedAt('fotmob_stats', { teamId: firstTeamId }) : null,
    seasonId ? getCachedAt('fotmob_ratings', { leagueId, seasonId }) : null,
  ]);
  const dataUpdatedAt = stamps.reduce<Date | null>((a, b) => (b && (!a || b > a) ? b : a), null);

  return NextResponse.json({ players, dataUpdatedAt: dataUpdatedAt?.toISOString() ?? null });
}
