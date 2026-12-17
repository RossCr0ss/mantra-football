import {
  isFinishedEvent, parseSofascoreMatch, parseTeamAvailability,
  type SofascoreMatch, type SofascoreTeamAvailability,
} from '@/lib/sofascore';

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
/** At most this many upcoming matches are read for absences (one round of a 20-team league is 10). */
const MAX_AVAILABILITY_EVENTS = 24;

export interface SyncResult {
  /** Finished matches found in the season. */
  finished: number;
  /** Matches that were already stored and skipped. */
  skipped: number;
  /** Newly stored matches. */
  saved: number;
  /** Matches whose lineups could not be read (retry later). */
  failed: number;
  /** Teams whose absences (injuries, suspensions) ahead of their next match were stored. */
  availabilityTeams: number;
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
  const upcoming: unknown[] = [];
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
      if ((event as { status?: { type?: unknown } }).status?.type === 'notstarted') upcoming.push(event);
      if (!isFinishedEvent(event)) continue;
      finished += 1;
      const id = (event as { id?: unknown }).id;
      if (typeof id === 'number' && !known.has(id)) pending.push(event);
    }
    await sleep(REQUEST_PAUSE_MS);
  }

  // 2) lineups of the new ones, stored in small batches so progress survives an interruption
  const result: SyncResult = { finished, skipped: finished - pending.length, saved: 0, failed: 0, availabilityTeams: 0 };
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
      await sleep(REQUEST_PAUSE_MS);
      // Cards. A failure here (not a block) stores the match without the field, so the next sync reads it again.
      let incidents: unknown;
      try {
        incidents = await sofa(`/event/${event.id}/incidents`);
      } catch (err) {
        if (err instanceof SofascoreBlockedError) throw err;
      }
      const match = parseSofascoreMatch(leagueId, event, lineups, incidents);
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

  // 3) absences (injuries, suspensions) ahead of each team's NEXT match — always re-read, they change every few days
  onProgress('Injuries and suspensions…');
  const teams = await readAvailability(upcoming, sofa, sleep);
  if (teams.length > 0) {
    const res = await fetchImpl(`/api/leagues/${leagueId}/sofascore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ availability: { teams } }),
    });
    if (!res.ok) throw new Error(`Saving failed (HTTP ${res.status})`);
    result.availabilityTeams = teams.length;
  }
  return result;
}

/**
 * Reads the lineups of every team's next match and keeps, per team, only what belongs to ITS next match. A failed read
 * skips that match (the stored snapshot of the other teams is still replaced as a whole only when something was read);
 * a block is raised so the user sees the reason.
 */
async function readAvailability(
  upcoming: unknown[],
  sofa: (path: string) => Promise<unknown>,
  sleep: (ms: number) => Promise<void>,
): Promise<SofascoreTeamAvailability[]> {
  type Ev = { id?: number; startTimestamp?: number; homeTeam?: { id?: number }; awayTeam?: { id?: number } };
  const events = (upcoming as Ev[])
    .filter((e) => typeof e.id === 'number' && typeof e.startTimestamp === 'number')
    .sort((a, b) => (a.startTimestamp as number) - (b.startTimestamp as number));
  const nextOf = new Map<number, number>(); // team id → its next event id
  for (const e of events) {
    for (const t of [e.homeTeam?.id, e.awayTeam?.id]) if (typeof t === 'number' && !nextOf.has(t)) nextOf.set(t, e.id as number);
  }
  const wanted = events.filter((e) => nextOf.get(e.homeTeam?.id as number) === e.id || nextOf.get(e.awayTeam?.id as number) === e.id)
    .slice(0, MAX_AVAILABILITY_EVENTS);

  const teams: SofascoreTeamAvailability[] = [];
  for (const e of wanted) {
    try {
      const lineups = await sofa(`/event/${e.id}/lineups`);
      for (const t of parseTeamAvailability(e, lineups)) if (nextOf.get(t.teamId) === e.id) teams.push(t);
    } catch (err) {
      if (err instanceof SofascoreBlockedError) throw err;
    }
    await sleep(REQUEST_PAUSE_MS);
  }
  return teams;
}
