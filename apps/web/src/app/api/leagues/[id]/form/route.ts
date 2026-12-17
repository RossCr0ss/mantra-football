export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { parseLeagueParam, apiError } from '@/lib/apiUtils';
import { getDb } from '@/lib/mongodb';
import { getLeagueForm } from '@/lib/leagueForm';
import { getSofascoreFreshness } from '@/lib/sofascoreStore';
import type { Squad } from '@/types/squad';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const league = parseLeagueParam(params.id);
  if (!league) return apiError('League not found', 404);
  const leagueId = league.id;

  const forceRefresh = req.nextUrl.searchParams.get('refresh') === '1';

  const db = await getDb();
  const saved = await db.collection<Squad>('squads').findOne({ leagueId });
  if (!saved?.players.length) return NextResponse.json({ form: {}, sofascore: null });

  // Cached league fixtures instead of per-player playerData calls: team results (W/D/L + score + opponent) of the
  // last 5 matches; Sofascore leagues also get minutes / ratings / starts (lib/leagueForm.ts).
  const [form, sofascore] = await Promise.all([
    getLeagueForm(leagueId, saved.players, { forceRefresh }),
    getSofascoreFreshness(leagueId), // how far the Sofascore data reaches (null: league has no Sofascore source)
  ]);
  return NextResponse.json({ form, sofascore });
}
