export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { parseLeagueParam, apiError } from '@/lib/apiUtils';
import { sanitizeSofascoreAvailability, sanitizeSofascoreMatch } from '@/lib/sofascore';
import { getSofascoreImportStatus, saveSofascoreAvailability, saveSofascoreMatches } from '@/lib/sofascoreStore';

/** Most matches one POST may carry (the sync button sends one round at a time: ≤ 8). */
const MAX_BATCH = 40;

/** Import status — what is already stored, so the sync button only fetches new matches. */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const league = parseLeagueParam(params.id);
  if (!league?.sofascoreTournamentId) return apiError('League has no Sofascore source', 404);
  return NextResponse.json(await getSofascoreImportStatus(league.id));
}

/**
 * Stores what the browser collected (`lib/sofascoreSync.ts`): parsed matches `{ matches: SofascoreMatch[] }` and/or the
 * absences ahead of each team's next match `{ availability: { teams } }` (replaces the stored snapshot of the league).
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const league = parseLeagueParam(params.id);
  if (!league?.sofascoreTournamentId) return apiError('League has no Sofascore source', 404);

  const body = (await req.json().catch(() => null)) as { matches?: unknown; availability?: unknown } | null;
  if (body && body.availability !== undefined) {
    const availability = sanitizeSofascoreAvailability(league.id, body.availability);
    if (!availability) return apiError('Malformed availability in payload', 400);
    return NextResponse.json({ availabilityTeams: await saveSofascoreAvailability(availability) });
  }
  if (!body || !Array.isArray(body.matches) || body.matches.length === 0 || body.matches.length > MAX_BATCH) {
    return apiError(`Expected { matches: [1..${MAX_BATCH}] } or { availability: { teams } }`, 400);
  }
  const matches = body.matches.map((m) => sanitizeSofascoreMatch(league.id, m));
  if (matches.some((m) => m === null)) return apiError('Malformed match in payload', 400);

  const saved = await saveSofascoreMatches(matches as NonNullable<(typeof matches)[number]>[]);
  return NextResponse.json({ saved });
}
