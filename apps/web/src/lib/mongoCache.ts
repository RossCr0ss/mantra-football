import { getDb } from './mongodb';

// ─── TTL constants ────────────────────────────────────────────────────────────

export interface CacheTTL {
  /** Serve from cache with no background action. */
  freshMs: number;
  /**
   * Serve from cache immediately AND trigger a silent background refresh so the
   * next request gets fresher data.  Background refresh is deduplicated — only
   * one in-flight refresh per (collection, filter) key at a time.
   */
  staleMs: number;
}

/**
 * TTL pairs for each data category.
 *
 * freshMs / staleMs are tuned around typical FotMob update cadences:
 *   - Player stats / ratings refresh after each matchday (1-3×/week)
 *   - Fixture schedule + table positions refresh whenever a match finishes
 *   - Odds drift in the hours before kick-off, irrelevant afterwards
 *   - Team lists / season IDs barely change (transfers, once-per-season)
 */
export const CACHE_TTL = {
  /** League team lists — transfer windows only */
  TEAMS:    { freshMs: 24 * 3_600_000, staleMs:  7 * 86_400_000 },
  /** Team player stats (goals/assists/rating) — post-matchday cadence */
  PLAYERS:  { freshMs:  2 * 3_600_000, staleMs: 24 * 3_600_000  },
  /** League-wide rating/stat rankings — same post-matchday cadence */
  RATINGS:  { freshMs:  2 * 3_600_000, staleMs: 24 * 3_600_000  },
  /** Match odds — only meaningful ~24 h before kick-off */
  ODDS:     { freshMs: 15 *    60_000, staleMs:  2 * 3_600_000  },
  /** Primary season ID — once per season */
  SEASON:   { freshMs: 24 * 3_600_000, staleMs: 30 * 86_400_000 },
  /** Fixture schedule + league table positions */
  FIXTURES: { freshMs: 30 *    60_000, staleMs:  6 * 3_600_000  },
  /** Per-player injury data — changes after matches / press conferences */
  INJURIES: { freshMs:  2 * 3_600_000, staleMs: 12 * 3_600_000  },
  /** mantrafootball.org official position data — rarely changes mid-season */
  MANTRA_POSITIONS: { freshMs: 3_600_000, staleMs: 24 * 3_600_000 },
  /** A player's current club — only changes on a transfer, but must stay checkable on demand */
  PLAYER_TEAM: { freshMs: 6 * 3_600_000, staleMs: 24 * 3_600_000 },
  /** A finished match's card events never change — cache aggressively */
  MATCH_CARDS: { freshMs: 7 * 86_400_000, staleMs: 30 * 86_400_000 },
  /** upl.ua official suspension list — changes after matchdays and committee decisions */
  UPL_SUSPENSIONS: { freshMs: 3_600_000, staleMs: 12 * 3_600_000 },
} satisfies Record<string, CacheTTL>;

// ─── Core cache function ──────────────────────────────────────────────────────

interface CacheDoc<T> {
  data: T;
  cachedAt: Date;
  [key: string]: unknown;
}

/**
 * A forced refresh is ignored (cached data served) when the doc was refreshed less than this ago —
 * stops `?refresh=1` spam from hammering FotMob. Short enough that the UI Refresh button still feels live.
 */
export const MIN_FORCE_REFRESH_MS = 30_000;

/**
 * After a failed refresh (the fetcher threw, or answered with nothing while a good doc exists) the same key is not fetched
 * again for this long — unless the user forces a refresh. Without it every request past `freshMs` hits an upstream that is
 * known to be failing (FotMob's www API answers 403): extra latency and extra load, for nothing.
 */
export const RETRY_AFTER_FAILURE_MS = 5 * 60_000;

/** Deduplicates in-progress background refreshes so only one runs per key. */
const backgroundRefreshes = new Map<string, Promise<void>>();

type Failure = { at: number; outcome: { kind: 'error'; error: unknown } | { kind: 'nothing'; data: unknown } };
/** Per process (a serverless instance has its own): losing it only costs one extra attempt. */
const failures = new Map<string, Failure>();

function noteFailure(key: string, outcome: Failure['outcome']): void {
  const now = Date.now();
  if (failures.size > 1_000) {
    failures.forEach((f, k) => { if (now - f.at >= RETRY_AFTER_FAILURE_MS) failures.delete(k); });
  }
  failures.set(key, { at: now, outcome });
}

/** Tests only. */
export function resetFailureThrottle(): void {
  failures.clear();
  backgroundRefreshes.clear();
}

function docKey(collection: string, filter: Record<string, unknown>): string {
  return `${collection}:${JSON.stringify(filter, Object.keys(filter).sort())}`;
}

/**
 * SWR MongoDB cache.
 *
 * | Cached doc age            | Behaviour                               |
 * |---------------------------|-----------------------------------------|
 * | < freshMs                 | Serve immediately, no action            |
 * | freshMs → staleMs         | Serve immediately + background refresh  |
 * | > staleMs  or  no doc     | Synchronous fetch, then store & serve   |
 * | Fetch fails + stale exists| Return stale (graceful degradation)     |
 *
 * Pass `forceRefresh: true` to skip TTL checks and fetch fresh (used when the user explicitly hits
 * the Refresh button in the UI) — unless the doc is younger than MIN_FORCE_REFRESH_MS.
 */
export async function withCache<T>(
  collection: string,
  filter: Record<string, unknown>,
  ttl: CacheTTL,
  fetcher: () => Promise<T>,
  { forceRefresh = false, nullIsValid = false }: { forceRefresh?: boolean; nullIsValid?: boolean } = {},
): Promise<T> {
  const db = await getDb();
  const col = db.collection<CacheDoc<T>>(collection);
  const key = docKey(collection, filter);

  const isEmptyArr = (d: CacheDoc<T> | null) =>
    Array.isArray(d?.data) && (d!.data as unknown[]).length === 0;
  /** The recent failed attempt that currently blocks another one; a forced refresh is never blocked. */
  const blockedBy = (): Failure | null => {
    if (forceRefresh) return null;
    const f = failures.get(key);
    return f && Date.now() - f.at < RETRY_AFTER_FAILURE_MS ? f : null;
  };

  const cached = await col.findOne(filter as Parameters<typeof col.findOne>[0]);

  if (cached && !isEmptyArr(cached)) {
    const ageMs = Date.now() - cached.cachedAt.getTime();

    if (forceRefresh) {
      if (ageMs < MIN_FORCE_REFRESH_MS) return cached.data;
    } else if (ageMs < ttl.freshMs) {
      return cached.data;
    }

    if (!forceRefresh && ageMs < ttl.staleMs) {
      // Stale-while-revalidate: respond instantly, refresh silently in background
      if (!backgroundRefreshes.has(key) && !blockedBy()) {
        const p: Promise<void> = fetcher()
          .then((data) => {
            // An empty answer (FotMob failing softly, e.g. HTTP 401 → [] / null) must not replace good cached data.
            if (isNothing(data, nullIsValid)) { noteFailure(key, { kind: 'nothing', data }); return undefined; }
            failures.delete(key);
            return col.updateOne(
              filter as Parameters<typeof col.updateOne>[0],
              { $set: { ...filter, data, cachedAt: new Date() } },
              { upsert: true },
            ).then(() => undefined);
          })
          .catch((error) => { noteFailure(key, { kind: 'error', error }); })
          .finally(() => backgroundRefreshes.delete(key));
        backgroundRefreshes.set(key, p);
      }
      return cached.data;
    }
  }

  // Cache is too stale, missing, or force-refresh requested — fetch synchronously (unless it just failed).
  const blocked = blockedBy();
  if (blocked) {
    if (cached && !isEmptyArr(cached)) return cached.data;
    if (blocked.outcome.kind === 'error') throw blocked.outcome.error;
    return blocked.outcome.data as T;
  }

  let data: T;
  try {
    data = await fetcher();
  } catch (err) {
    noteFailure(key, { kind: 'error', error: err });
    // Graceful degradation: serve stale if FotMob is temporarily unreachable.
    const cached = await col.findOne(filter as Parameters<typeof col.findOne>[0]);
    if (cached && !isEmptyArr(cached)) return cached.data;
    throw err;
  }

  // Many fetchers swallow upstream failures and return [] / null instead of throwing. Never let that replace a good
  // cached doc (it would erase the only copy — e.g. the current season id — while the upstream is blocking us):
  // serve the old one. `nullIsValid` is for caches where null is a real answer (e.g. "no odds for this match").
  if (isNothing(data, nullIsValid)) {
    noteFailure(key, { kind: 'nothing', data });
    if (cached && cached.data != null && !isEmptyArr(cached)) return cached.data;
  } else {
    failures.delete(key);
  }

  await col.updateOne(
    filter as Parameters<typeof col.updateOne>[0],
    { $set: { ...filter, data, cachedAt: new Date() } },
    { upsert: true },
  );
  return data;
}

/** An empty array, or null/undefined unless null is a legitimate value for this cache. */
function isNothing(data: unknown, nullIsValid: boolean): boolean {
  return (Array.isArray(data) && data.length === 0) || (!nullIsValid && data == null);
}

/** Evicts a single cache document so the next call fetches fresh data. */
export async function deleteCache(
  collection: string,
  filter: Record<string, unknown>,
): Promise<void> {
  const db = await getDb();
  await db.collection(collection).deleteOne(filter as Parameters<ReturnType<typeof db.collection>['deleteOne']>[0]);
}

/**
 * Returns the `cachedAt` timestamp for a stored document, or `null` if not
 * cached yet.  Useful for surfacing "Last updated X ago" in the UI.
 */
export async function getCachedAt(
  collection: string,
  filter: Record<string, unknown>,
): Promise<Date | null> {
  const db = await getDb();
  const doc = await db
    .collection<{ cachedAt?: Date }>(collection)
    .findOne(filter as Parameters<ReturnType<typeof db.collection>['findOne']>[0], {
      projection: { cachedAt: 1 },
    });
  return doc?.cachedAt ?? null;
}
