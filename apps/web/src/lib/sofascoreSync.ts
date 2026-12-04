import { isFinishedEvent, parseSofascoreMatch, type SofascoreMatch } from '@/lib/sofascore';

/**
 * Client-side Sofascore sync (runs in the USER'S BROWSER, started by the "Sync Sofascore" button). Sofascore answers
 * server-side requests with 403 but sends `access-control-allow-origin: *`, so the browser reads it directly and posts
 * the parsed matches to our own API. Client-safe: no server imports. See docs/sofascore.md.
 */

export const SOFASCORE_API = 'https://www.sofascore.com/api/v1';

/** Upper bound for rounds to walk; the loop stops at the first round without events or a 404 (no such round). */
const MAX_ROUNDS = 40;
/** Pause between Sofascore requests — a polite pace, ~4 requests/second at most. */
const REQUEST_PAUSE_MS = 250;

export interface SyncResult {
  /** Finished matches found in the season. */
  finished: number;
  /** Matches that were already stored and skipped. */
  skipped: number;
  /** Newly stored matches. */
  saved: number;
  /** Matches whose lineups could not be read (retry later). */
  failed: number;
}

export interface SyncOptions {
  leagueId: number;
  tournamentId: number;
  /** Used when the `seasons` endpoint can't be read. */
  fallbackSeasonId?: number;
  onProgress?: (message: string) => void;
  /** Injection points for tests. */
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

class SofascoreBlockedError extends Error {}
class SofascoreNotFoundError extends Error {}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function syncSofascore(opts: SyncOptions): Promise<SyncResult> {
  const { leagueId, tournamentId, onProgress = () => {}, fetchImpl = fetch, sleep = defaultSleep } = opts;

  async function sofa(path: string): Promise<unknown> {
    const res = await fetchImpl(`${SOFASCORE_API}${path}`);
    if (res.status === 403 || res.status === 429) {
      throw new SofascoreBlockedError(
        `Sofascore refused the request (HTTP ${res.status}). It may only accept some origins (it worked from localhost): sync there and copy the data, or use the console script — see docs/sofascore.md.`,
      );
    }
    if (res.status === 404) throw new SofascoreNotFoundError(`Sofascore HTTP 404 for ${path}`);
    if (!res.ok) throw new Error(`Sofascore HTTP ${res.status} for ${path}`);
    return res.json();
  }

  const statusRes = await fetchImpl(`/api/leagues/${leagueId}/sofascore`);
  if (!statusRes.ok) throw new Error(`Import status failed (HTTP ${statusRes.status})`);
  const known = new Set<number>(((await statusRes.json()) as { eventIds: number[] }).eventIds);

  onProgress('Looking up the season…');
  let seasonId = opts.fallbackSeasonId ?? null;
  try {
    const seasons = (await sofa(`/unique-tournament/${tournamentId}/seasons`)) as { seasons?: { id?: unknown }[] };
    const id = seasons.seasons?.[0]?.id;
    if (typeof id === 'number') seasonId = id;
  } catch (err) {
    if (err instanceof SofascoreBlockedError) throw err;
  }
  if (seasonId === null) throw new Error('Could not determine the Sofascore season');

  // 1) every finished match of the season, round by round
  const pending: unknown[] = [];
  let finished = 0;
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    onProgress(`Round ${round}…`);
    let data: { events?: unknown[] };
    try {
      data = (await sofa(`/unique-tournament/${tournamentId}/season/${seasonId}/events/round/${round}`)) as { events?: unknown[] };
    } catch (err) {
      // Past the last round Sofascore answers 404 (not an empty list). Round 1 missing = wrong season/tournament.
      if (err instanceof SofascoreNotFoundError && round > 1) break;
      throw err;
    }
    const events = data.events ?? [];
    if (events.length === 0) break;
    for (const event of events) {
      if (!isFinishedEvent(event)) continue;
      finished += 1;
      const id = (event as { id?: unknown }).id;
      if (typeof id === 'number' && !known.has(id)) pending.push(event);
    }
    await sleep(REQUEST_PAUSE_MS);
  }

  // 2) lineups of the new ones, stored in small batches so progress survives an interruption
  const result: SyncResult = { finished, skipped: finished - pending.length, saved: 0, failed: 0 };
  let batch: SofascoreMatch[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    const res = await fetchImpl(`/api/leagues/${leagueId}/sofascore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ matches: batch }),
    });
    if (!res.ok) throw new Error(`Saving failed (HTTP ${res.status})`);
    result.saved += batch.length;
    batch = [];
  };

  for (let i = 0; i < pending.length; i++) {
    const event = pending[i] as { id: number };
    onProgress(`Lineups ${i + 1}/${pending.length}…`);
    try {
      const lineups = await sofa(`/event/${event.id}/lineups`);
      const match = parseSofascoreMatch(leagueId, event, lineups);
      if (match) batch.push(match);
      else result.failed += 1;
    } catch (err) {
      if (err instanceof SofascoreBlockedError) { await flush(); throw err; }
      result.failed += 1;
    }
    if (batch.length >= 8) await flush();
    await sleep(REQUEST_PAUSE_MS);
  }
  await flush();
  return result;
}
