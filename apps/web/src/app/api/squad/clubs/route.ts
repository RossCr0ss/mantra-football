import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { findLeague, apiError } from '@/lib/apiUtils';
import { findClubMoves } from '@/lib/currentSquads';
import { leagueSquadsCurrent } from '@/lib/leagueSquads';
import type { Squad } from '@/types/squad';

/**
 * Re-syncs the saved squad's clubs with the current ones (mantrafootball.org decides who plays where, see
 * `lib/currentSquads.ts`). Body: `{ leagueId, dryRun? }`. Answers `{ moved: ClubMove[] }`; with `dryRun` nothing is written.
 */
export async function POST(req: NextRequest) {
  let body: { leagueId?: number; dryRun?: boolean } | null = null;
  try { body = await req.json(); } catch { /* handled below */ }
  const league = findLeague(body?.leagueId);
  if (!body || !league) return apiError('Valid leagueId required');

  const db = await getDb();
  const squad = await db.collection<Squad>('squads').findOne({ leagueId: league.id });
  if (!squad?.players?.length) return NextResponse.json({ moved: [] });

  const current = await leagueSquadsCurrent(league.id);
  if (!current) return apiError('Current squads are not available right now', 503);

  const moved = findClubMoves(squad.players, current);
  if (!body.dryRun && moved.length > 0) {
    const players = squad.players.map((p) => {
      const m = moved.find((x) => x.playerId === p.id);
      return m ? { ...p, teamId: m.teamId, teamName: m.teamName } : p;
    });
    await db.collection<Squad>('squads').updateOne(
      { leagueId: league.id },
      { $set: { players, updatedAt: new Date().toISOString() } },
    );
  }
  return NextResponse.json({ moved });
}
