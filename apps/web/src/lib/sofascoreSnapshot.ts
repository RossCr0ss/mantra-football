import type { SofascoreAvailability, SofascoreMatch } from '@/lib/sofascore';
import snapshot47 from '@/data/sofascore-47.json';
import snapshot55 from '@/data/sofascore-55.json';
import snapshot40 from '@/data/sofascore-40.json';
import snapshot441 from '@/data/sofascore-441.json';
import snapshot87 from '@/data/sofascore-87.json';

/**
 * Sofascore matches bundled with the app (`scripts/sofascore/export.ts` writes `src/data/sofascore-<leagueId>.json`).
 * Lets production serve ratings without any database writes — Sofascore's block makes the sync button unusable there.
 * Merged with the database copy in `sofascoreStore.ts` (the database wins). Every league with a `sofascoreTournamentId` needs a file
 * here (`scripts/sofascore/export.ts` writes an empty one when nothing is synced yet).
 */
type Snapshot = { matches: SofascoreMatch[]; availability?: SofascoreAvailability };
const SNAPSHOTS: Record<number, Snapshot> = {
  47: snapshot47 as unknown as Snapshot,
  55: snapshot55 as unknown as Snapshot,
  40: snapshot40 as unknown as Snapshot,
  441: snapshot441 as unknown as Snapshot,
  87: snapshot87 as unknown as Snapshot,
};

export function getBundledSofascoreMatches(leagueId: number): SofascoreMatch[] {
  return SNAPSHOTS[leagueId]?.matches ?? [];
}

/** The absences snapshot bundled with the app (what the last export took from the database); null when there is none. */
export function getBundledSofascoreAvailability(leagueId: number): SofascoreAvailability | null {
  return SNAPSHOTS[leagueId]?.availability ?? null;
}
