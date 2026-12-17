import { NextRequest, NextResponse } from 'next/server';
import { parseIdParam, apiError } from '@/lib/apiUtils';
import { getTeamPlayersCached } from '@/lib/fotmobCache';
import { getTeamPlayersCurrent } from '@/lib/leagueSquads';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const teamId = parseIdParam(params.id);
  const teamName = req.nextUrl.searchParams.get('teamName') ?? '';
  if (teamId === null) return apiError('Invalid teamId');

  // With `leagueId` the squad is corrected for transfers using mantrafootball.org (FotMob's own squads can be months old).
  const leagueId = parseIdParam(req.nextUrl.searchParams.get('leagueId') ?? '');
  const players = leagueId !== null
    ? await getTeamPlayersCurrent(leagueId, teamId, teamName)
    : await getTeamPlayersCached(teamId, teamName);
  return NextResponse.json({ players });
}
