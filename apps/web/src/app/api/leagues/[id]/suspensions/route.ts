import { NextRequest, NextResponse } from 'next/server';
import { parseLeagueParam, apiError } from '@/lib/apiUtils';
import { getDb } from '@/lib/mongodb';
import { getLeagueSuspensionInfo, addOfficialBans } from '@/lib/suspensionCheck';
import { yellowCardBanThreshold } from '@/lib/suspensionRules';
import type { Squad } from '@/types/squad';

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const league = parseLeagueParam(params.id);
  if (!league) return apiError('League not found', 404);
  const leagueId = league.id;

  let infoMap = await getLeagueSuspensionInfo(leagueId);
  if (league.suspensionSource) {
    const saved = await (await getDb()).collection<Squad>('squads').findOne({ leagueId });
    infoMap = await addOfficialBans(leagueId, infoMap, saved?.players ?? []);
  }
  const players = Object.fromEntries(infoMap);
  return NextResponse.json({ players, yellowCardBanThreshold: yellowCardBanThreshold(leagueId) });
}
