import { NextRequest, NextResponse } from 'next/server';
import { parseLeagueParam, apiError } from '@/lib/apiUtils';
import { getDb } from '@/lib/mongodb';
import { getSquadSuspensionInfo } from '@/lib/suspensionCheck';
import { yellowCardBanThreshold } from '@/lib/suspensionRules';
import type { Squad } from '@/types/squad';

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const league = parseLeagueParam(params.id);
  if (!league) return apiError('League not found', 404);
  const leagueId = league.id;

  // Cards (FotMob + Sofascore) for the whole league, plus Sofascore absences and the official list for the saved squad.
  const saved = await (await getDb()).collection<Squad>('squads').findOne({ leagueId });
  const infoMap = await getSquadSuspensionInfo(leagueId, saved?.players ?? []);
  const players = Object.fromEntries(infoMap);
  return NextResponse.json({ players, yellowCardBanThreshold: yellowCardBanThreshold(leagueId) });
}
