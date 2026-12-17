import { NextResponse } from 'next/server';
import { parseIdParam, apiError } from '@/lib/apiUtils';
import { getMatchOddsCached } from '@/lib/fotmobCache';
import { getEspnOddsCached } from '@/lib/fixturesCache';
import { isEspnEventId } from '@/lib/espn';
import { LEAGUES } from '@/lib/leagues';

export const dynamic = 'force-dynamic';

/**
 * 1X2 odds of a match. `?leagueId=` tells which league the match belongs to: a schedule that fell back to ESPN carries
 * ESPN event ids (9+ digits), whose odds come from ESPN; FotMob ids go to FotMob's matchOdds.
 */
export async function GET(req: Request, { params }: { params: { id: string } }) {
  if (parseIdParam(params.id) === null) return apiError('Invalid match id');
  const leagueId = Number(new URL(req.url).searchParams.get('leagueId'));
  const espnSlug = LEAGUES.find((l) => l.id === leagueId)?.espnSlug;
  const odds = espnSlug && isEspnEventId(params.id)
    ? await getEspnOddsCached(espnSlug, params.id)
    : await getMatchOddsCached(params.id);
  return NextResponse.json({ odds });
}
