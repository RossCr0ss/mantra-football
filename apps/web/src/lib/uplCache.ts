/**
 * MongoDB SWR-cached wrapper for upl.ua calls. Use this in API routes / pages — never call `upl.ts` raw.
 *
 * Collection layout:
 *   upl_suspensions   { source: 'upl', data: { bans: UplSuspension[] }, cachedAt }
 *
 * The list is wrapped in an object on purpose: `withCache` treats an empty-array doc as a miss, and
 * "nobody is banned" is a legitimate answer that must not re-hit upl.ua on every request.
 */

import { fetchUplSuspensions, type UplSuspension } from './upl';
import { withCache, CACHE_TTL } from './mongoCache';

export async function getUplSuspensionsCached(opts?: { forceRefresh?: boolean }): Promise<UplSuspension[]> {
  const doc = await withCache(
    'upl_suspensions',
    { source: 'upl' },
    CACHE_TTL.UPL_SUSPENSIONS,
    async () => ({ bans: await fetchUplSuspensions() }),
    opts,
  );
  return doc.bans;
}
