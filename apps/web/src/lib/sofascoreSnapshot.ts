import type { SofascoreMatch } from '@/lib/sofascore';
import snapshot441 from '@/data/sofascore-441.json';

/**
 * Sofascore matches bundled with the app (`scripts/sofascore/export.ts` writes `src/data/sofascore-<leagueId>.json`).
 * Lets production serve ratings without any database writes — Sofascore's block makes the sync button unusable there.
 * Merged with the database copy in `sofascoreStore.ts` (the database wins). Add a line per league that has a snapshot.
 */
const SNAPSHOTS: Record<number, { matches: SofascoreMatch[] }> = {
  441: snapshot441 as unknown as { matches: SofascoreMatch[] },
};

export function getBundledSofascoreMatches(leagueId: number): SofascoreMatch[] {
  return SNAPSHOTS[leagueId]?.matches ?? [];
}
