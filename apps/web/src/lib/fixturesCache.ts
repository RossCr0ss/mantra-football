import { fetchLeagueData } from './fotmob';
import { fetchEspnLeagueData, fetchEspnOdds } from './espn';
import { LEAGUES } from './leagues';
import { getDb } from './mongodb';
import { CACHE_TTL, withCache, getCachedAt } from './mongoCache';
import type { FixtureOdds, LeagueMatch, TeamFixture } from './fotmob';

/** Collection for league schedule + table positions (shape differs from the old `fixtures_cache`). */
const FIXTURES_COLLECTION = 'fixtures_league';

/** What is stored (Mongo cannot store a Map, so table positions are a plain record). */
interface LeagueFixtureData {
  tablePositions: Record<string, number>;
  matches: LeagueMatch[];
  currentRound: string | null;
  /** Where the schedule came from; FotMob when the field is missing (older documents). */
  source?: 'fotmob' | 'espn';
}

/**
 * Clubs with their FotMob ids, from what we already hold: the squads and the previously cached schedule. ESPN teams are
 * matched to them by name. Synthetic (negative) ids of earlier ESPN-only teams are not FotMob ids and are skipped.
 */
async function knownClubs(leagueId: number): Promise<{ id: number; name: string }[]> {
  const db = await getDb();
  const [squad, cached] = await Promise.all([
    db.collection<{ players?: { teamId: number; teamName: string }[] }>('squads').findOne({ leagueId }),
    db.collection<{ data?: LeagueFixtureData }>(FIXTURES_COLLECTION).findOne({ leagueId }),
  ]);
  const clubs = new Map<number, string>();
  for (const p of squad?.players ?? []) clubs.set(p.teamId, p.teamName);
  for (const m of cached?.data?.matches ?? []) {
    for (const t of [m.homeTeam, m.awayTeam]) if (t.id > 0 && !clubs.has(t.id)) clubs.set(t.id, t.name);
  }
  return Array.from(clubs, ([id, name]) => ({ id, name }));
}

/** FotMob first; when it is blocked or empty, the league's ESPN schedule (if the league has one). */
async function fetchLeagueDataWithFallback(leagueId: number): Promise<LeagueFixtureData> {
  try {
    const { tablePositions, matches, currentRound } = await fetchLeagueData(leagueId);
    // fetchLeagueData returns empty data on HTTP errors — don't let that overwrite/seed the cache.
    if (matches.length === 0 && tablePositions.size === 0) throw new Error('FotMob returned no league data');
    return { tablePositions: positionsToRecord(tablePositions), matches, currentRound, source: 'fotmob' };
  } catch (fotmobError) {
    const slug = LEAGUES.find((l) => l.id === leagueId)?.espnSlug;
    if (!slug) throw fotmobError;
    const { tablePositions, matches, currentRound } = await fetchEspnLeagueData(slug, await knownClubs(leagueId));
    return { tablePositions: positionsToRecord(tablePositions), matches, currentRound, source: 'espn' };
  }
}

/**
 * Returns all league matches + table positions through the shared SWR cache (`withCache`,
 * `CACHE_TTL.FIXTURES`): fresh → served; stale → served + background refresh; too old → fetched.
 * `forceRefresh` is throttled by `withCache` (MIN_FORCE_REFRESH_MS). FotMob is tried first, then ESPN (`lib/espn.ts`) for
 * leagues that have an `espnSlug`. If both fail and nothing is cached, an empty result is returned instead of throwing;
 * an empty answer is never cached.
 */
export async function getLeagueFixturesCached(
  leagueId: number,
  { forceRefresh = false }: { forceRefresh?: boolean } = {},
): Promise<{
  matches: LeagueMatch[];
  tablePositions: Map<number, number>;
  currentRound: string | null;
  cachedAt: Date | null;
  /** Where the stored schedule came from (documents written before the field existed are FotMob); null when empty. */
  source: 'fotmob' | 'espn' | null;
}> {
  let data: LeagueFixtureData;
  try {
    data = await withCache<LeagueFixtureData>(
      FIXTURES_COLLECTION,
      { leagueId },
      CACHE_TTL.FIXTURES,
      () => fetchLeagueDataWithFallback(leagueId),
      { forceRefresh },
    );
  } catch {
    return { matches: [], tablePositions: new Map(), currentRound: null, cachedAt: null, source: null };
  }

  return {
    matches: data.matches,
    tablePositions: positionsFromRecord(data.tablePositions),
    currentRound: data.currentRound ?? null,
    cachedAt: await getCachedAt(FIXTURES_COLLECTION, { leagueId }),
    source: data.source ?? 'fotmob',
  };
}

/**
 * Pure function — builds the TeamFixture for the current active round.
 * Falls back to the next unfinished match when currentRound is unavailable.
 */
export function buildTeamFixtures(
  teamId: number,
  matches: LeagueMatch[],
  tablePositions: Map<number, number>,
  currentRound: string | null,
  count = 1,
): TeamFixture[] {
  const totalTeams = tablePositions.size || 20;

  const nextUnfinished = () =>
    matches
      .filter(
        (m) =>
          !m.finished &&
          m.date &&
          (m.homeTeam.id === teamId || m.awayTeam.id === teamId),
      )
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
      .slice(0, count);

  const roundMatches = currentRound
    ? matches.filter(
        (m) =>
          m.round === currentRound &&
          !m.finished &&
          (m.homeTeam.id === teamId || m.awayTeam.id === teamId),
      )
    : [];

  const teamMatches = roundMatches.length > 0 ? roundMatches : nextUnfinished();

  return teamMatches.slice(0, count).map((m): TeamFixture => {
    const isHome = m.homeTeam.id === teamId;
    const opponent = isHome ? m.awayTeam : m.homeTeam;
    const oppPos = tablePositions.get(opponent.id) ?? null;
    const difficulty =
      oppPos !== null
        ? Math.max(1, Math.min(5, Math.ceil((oppPos / totalTeams) * 5)))
        : null;

    return { ...m, isHome, opponent, difficulty, odds: null };
  });
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function positionsToRecord(map: Map<number, number>): Record<string, number> {
  const obj: Record<string, number> = {};
  map.forEach((v, k) => { obj[String(k)] = v; });
  return obj;
}

function positionsFromRecord(obj: Record<string, number> | null | undefined): Map<number, number> {
  if (!obj) return new Map();
  return new Map(Object.entries(obj).map(([k, v]) => [Number(k), v]));
}

/**
 * 1X2 odds of a match of an ESPN-sourced schedule (its ids are ESPN event ids, which FotMob's odds endpoint does not
 * know). Same contract as `getMatchOddsCached`: ESPN failing throws inside the fetcher, so nothing is stored and the
 * answer for this request is null; `null` from ESPN itself ("no odds yet") is a real answer and is cached for the TTL.
 */
export function getEspnOddsCached(slug: string, matchId: string): Promise<FixtureOdds | null> {
  return withCache(
    'espn_odds',
    { matchId },
    CACHE_TTL.ODDS,
    () => fetchEspnOdds(slug, matchId),
    { nullIsValid: true },
  ).catch(() => null);
}
