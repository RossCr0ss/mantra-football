import { clubSimilarity, normalizeName } from '@/lib/nameMatch';
import type { LeagueMatch, FixtureOdds } from '@/lib/fotmob';

/**
 * League schedule from ESPN's public site API (no key) — the fallback when FotMob's `www` API is blocked for the app
 * (401/403) and the fixtures cache would otherwise go stale. Server-only; the single place that talks to ESPN.
 *
 *   GET /apis/site/v2/sports/soccer/{slug}/teams                          → the league's teams
 *   GET /apis/site/v2/sports/soccer/{slug}/teams/{id}/schedule            → this season's PLAYED matches of one team
 *   GET /apis/site/v2/sports/soccer/{slug}/teams/{id}/schedule?fixture=true → this season's UPCOMING matches of one team
 *   GET /apis/v2/sports/soccer/{slug}/standings                           → table (rank per team)
 *   GET /apis/site/v2/sports/soccer/{slug}/summary?event={id}             → `pickcenter` = DraftKings 1X2 moneylines
 *
 * Quirks: team ids are ESPN's own (matched to FotMob's by name, see `buildTeamIdMap`); there is no round number (derived
 * in `deriveRounds`); date ranges on the scoreboard endpoint answer 400, hence the per-team schedules; leagues ESPN does
 * not cover (Ukraine) answer 404.
 */

const SITE_API = 'https://site.api.espn.com/apis/site/v2/sports/soccer';
const STANDINGS_API = 'https://site.api.espn.com/apis/v2/sports/soccer';
const TIMEOUT_MS = 15_000;
const SCHEDULE_CONCURRENCY = 5;
/** A name must be at least this similar to count as the same club. */
const TEAM_MATCH_THRESHOLD = 0.8;

export interface EspnTeam { id: string; name: string; logoUrl: string }
export interface EspnMatch {
  id: string;
  /** ISO UTC. */
  date: string;
  homeId: string;
  awayId: string;
  homeScore: number | null;
  awayScore: number | null;
  finished: boolean;
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

async function espnGet(url: string): Promise<unknown> {
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`ESPN ${res.status}: ${url}`);
  return res.json();
}

// ─── Parsers (pure) ───────────────────────────────────────────────────────────

export function parseEspnTeams(data: unknown): EspnTeam[] {
  const league = rec(arr(rec(arr(rec(data)?.sports)[0])?.leagues)[0]);
  return arr(league?.teams).flatMap((t): EspnTeam[] => {
    const team = rec(rec(t)?.team);
    if (!team?.id) return [];
    const logo = rec(arr(team.logos)[0])?.href;
    return [{ id: String(team.id), name: String(team.displayName ?? team.name ?? ''), logoUrl: typeof logo === 'string' ? logo : '' }];
  });
}

/** A score is `"2"` on the scoreboard and `{ value: 2, displayValue: "2" }` in a team schedule. */
function parseScore(v: unknown): number | null {
  const raw = rec(v) ? (rec(v)!.value ?? rec(v)!.displayValue) : v;
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** Matches of a team-schedule or scoreboard payload. Postponed / cancelled matches are left out (they come back with a new date). */
export function parseEspnEvents(data: unknown): EspnMatch[] {
  return arr(rec(data)?.events).flatMap((e): EspnMatch[] => {
    const ev = rec(e);
    const comp = rec(arr(ev?.competitions)[0]);
    if (!ev?.id || !comp) return [];
    const competitors = arr(comp.competitors).map(rec);
    const home = competitors.find((c) => c?.homeAway === 'home');
    const away = competitors.find((c) => c?.homeAway === 'away');
    const homeId = rec(home?.team)?.id ?? home?.id;
    const awayId = rec(away?.team)?.id ?? away?.id;
    const type = rec(rec(comp.status ?? ev.status)?.type);
    const name = String(type?.name ?? '');
    if (!homeId || !awayId || /POSTPONED|CANCELED|CANCELLED/.test(name)) return [];
    const date = new Date(String(ev.date ?? comp.date ?? ''));
    if (isNaN(date.getTime())) return [];
    const finished = type?.completed === true;
    return [{
      id: String(ev.id), date: date.toISOString(), homeId: String(homeId), awayId: String(awayId),
      homeScore: finished ? parseScore(home?.score) : null, awayScore: finished ? parseScore(away?.score) : null, finished,
    }];
  });
}

/** team id → rank (1 = top), from the first standings group. */
export function parseEspnStandings(data: unknown): Map<string, number> {
  const entries = arr(rec(rec(arr(rec(data)?.children)[0])?.standings)?.entries);
  const out = new Map<string, number>();
  entries.forEach((e, i) => {
    const entry = rec(e);
    const id = rec(entry?.team)?.id;
    if (!id) return;
    const rank = arr(entry?.stats).map(rec).find((s) => s?.name === 'rank')?.value;
    out.set(String(id), typeof rank === 'number' && rank > 0 ? rank : i + 1);
  });
  return out;
}

// ─── Rounds, team ids, league data (pure) ─────────────────────────────────────

/**
 * ESPN has no round number. A match gets (number of earlier matches of its team) + 1, the larger of the two teams' values
 * — exactly "matches the team has played so far + 1", which is what the start-probability model reads from `round`.
 * Needs the full season of every team to be accurate.
 */
export function deriveRounds(matches: EspnMatch[]): Map<string, number> {
  const ordered = [...matches].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const played = new Map<string, number>();
  const rounds = new Map<string, number>();
  for (const m of ordered) {
    rounds.set(m.id, Math.max(played.get(m.homeId) ?? 0, played.get(m.awayId) ?? 0) + 1);
    played.set(m.homeId, (played.get(m.homeId) ?? 0) + 1);
    played.set(m.awayId, (played.get(m.awayId) ?? 0) + 1);
  }
  return rounds;
}

/** Words that differ between sources without identifying the club (legal forms, "Royal", Belgian K… prefixes). */
const CLUB_STOPWORDS = new Set([
  'royal', 'koninklijke', 'fc', 'cf', 'ac', 'as', 'sc', 'sv', 'sk', 'vv', 'afc', 'kv', 'kvc', 'kaa', 'kfc', 'krc', 'ksv', 'kas', 'rsc', 'rc', 'sporting',
]);

function clubTokens(name: string): string[] {
  return normalizeName(name).split(' ').filter(Boolean)
    .map((t) => (t === 'st' || t === 'saint' ? 'sint' : t))
    .filter((t) => !CLUB_STOPWORDS.has(t));
}

/** Two name tokens are the same word: equal, one a prefix of the other (≥ 3 letters), or ≥ 5 shared leading letters (truiden / truidense). */
function sameToken(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 3 && long.startsWith(short)) return true;
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  return i >= 5;
}

/**
 * How well two club names agree, tolerant to the two sources' conventions: "Sporting Charleroi" = "Royal Charleroi SC",
 * "St.Truiden" = "Sint-Truidense", "Union St.Gilloise" = "Union St.-Gilloise", "Inter" = "Inter Milan".
 */
export function clubNameScore(a: string, b: string): number {
  const ta = clubTokens(a);
  const tb = clubTokens(b);
  let tokenScore = 0;
  if (ta.length > 0 && tb.length > 0) {
    const free = [...tb];
    let matched = 0;
    for (const t of ta) {
      const i = free.findIndex((u) => sameToken(t, u));
      if (i >= 0) { matched++; free.splice(i, 1); }
    }
    tokenScore = matched / Math.max(ta.length, tb.length);
  }
  return Math.max(clubSimilarity(a, b), tokenScore);
}

/**
 * ESPN team id → FotMob team id, by club name (`directory` = clubs we already know with their FotMob ids: squad teams and
 * the teams of the previously cached schedule). Best similarity first, every club used at most once; below the threshold a
 * team stays unmapped.
 */
export function buildTeamIdMap(espnTeams: EspnTeam[], directory: { id: number; name: string }[]): Map<string, number> {
  const pairs = espnTeams.flatMap((t) => directory.map((d) => ({ t, d, score: clubNameScore(t.name, d.name) })))
    .filter((p) => p.score >= TEAM_MATCH_THRESHOLD)
    .sort((a, b) => b.score - a.score);
  const map = new Map<string, number>();
  const taken = new Set<number>();
  for (const { t, d } of pairs) {
    if (map.has(t.id) || taken.has(d.id)) continue;
    map.set(t.id, d.id);
    taken.add(d.id);
  }
  return map;
}

/**
 * The same shape `fetchLeagueData` returns. A team without a FotMob match gets the negative of its ESPN id: the match
 * still shows up (squad teams always map because they come from the squad itself), it just has no FotMob logo / ratings.
 */
export function buildEspnLeagueData(
  teams: EspnTeam[],
  matches: EspnMatch[],
  standings: Map<string, number>,
  idMap: Map<string, number>,
): { tablePositions: Map<number, number>; matches: LeagueMatch[]; currentRound: string | null } {
  const byId = new Map(teams.map((t) => [t.id, t]));
  const toId = (espnId: string) => idMap.get(espnId) ?? -Number(espnId);
  const team = (espnId: string) => ({ id: toId(espnId), name: byId.get(espnId)?.name ?? espnId, logoUrl: byId.get(espnId)?.logoUrl ?? '' });

  const unique = Array.from(new Map(matches.map((m) => [m.id, m])).values());
  const rounds = deriveRounds(unique);
  const leagueMatches = unique
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((m): LeagueMatch => ({
      matchId: m.id, date: m.date, round: String(rounds.get(m.id) ?? ''),
      homeTeam: team(m.homeId), awayTeam: team(m.awayId),
      finished: m.finished, homeScore: m.homeScore, awayScore: m.awayScore,
    }));

  const tablePositions = new Map<number, number>();
  standings.forEach((rank, espnId) => tablePositions.set(toId(espnId), rank));
  const firstUnplayed = leagueMatches.find((m) => !m.finished);
  return { tablePositions, matches: leagueMatches, currentRound: firstUnplayed?.round ?? null };
}

// ─── Fetching ─────────────────────────────────────────────────────────────────

/** Runs `fn` over `items` with a fixed number of requests in flight. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

/**
 * The whole season of a league from ESPN (played + upcoming matches of every team, table). `directory` maps ESPN clubs to
 * FotMob ids (see `buildTeamIdMap`). Throws when ESPN returns no teams or no matches. ~2 requests per team + 2.
 */
export async function fetchEspnLeagueData(slug: string, directory: { id: number; name: string }[]) {
  const teams = parseEspnTeams(await espnGet(`${SITE_API}/${slug}/teams`));
  if (teams.length === 0) throw new Error(`ESPN: no teams for ${slug}`);

  const [standingsRaw, schedules] = await Promise.all([
    espnGet(`${STANDINGS_API}/${slug}/standings`).catch(() => null),
    mapLimit(teams, SCHEDULE_CONCURRENCY, async (t) => {
      const [played, upcoming] = await Promise.all([
        espnGet(`${SITE_API}/${slug}/teams/${t.id}/schedule`),
        espnGet(`${SITE_API}/${slug}/teams/${t.id}/schedule?fixture=true`),
      ]);
      return [...parseEspnEvents(played), ...parseEspnEvents(upcoming)];
    }),
  ]);
  const matches = schedules.flat();
  if (matches.length === 0) throw new Error(`ESPN: no matches for ${slug}`);

  const standings = standingsRaw ? parseEspnStandings(standingsRaw) : new Map<string, number>();
  return buildEspnLeagueData(teams, matches, standings, buildTeamIdMap(teams, directory));
}


// ─── Match odds ───────────────────────────────────────────────────────────────

/**
 * Whether a match id is an ESPN event id (9+ digits, e.g. 401879203) rather than a FotMob one (7 digits so far, e.g.
 * 5795363). A schedule that came from ESPN carries ESPN ids, which FotMob's odds endpoint answers with HTTP 500.
 */
export function isEspnEventId(matchId: string): boolean {
  return /^\d{9,}$/.test(matchId);
}

/** American moneyline (+260 / -105) → decimal odds (3.6 / 1.95), 2 decimals; null for a missing / zero / non-numeric line. */
export function americanToDecimal(line: unknown): number | null {
  const n = typeof line === 'string' ? parseFloat(line) : typeof line === 'number' ? line : NaN;
  if (!Number.isFinite(n) || n === 0) return null;
  const decimal = n > 0 ? 1 + n / 100 : 1 + 100 / -n;
  return Math.round(decimal * 100) / 100;
}

/**
 * 1X2 odds from an ESPN event summary: the first `pickcenter` provider (DraftKings) with at least one moneyline.
 * Null when ESPN has no odds for the match yet (they open about a week before the kick-off) — a real "nothing".
 */
export function parseEspnOdds(summary: unknown): FixtureOdds | null {
  for (const entry of arr(rec(summary)?.pickcenter)) {
    const e = rec(entry);
    const home = americanToDecimal(rec(e?.homeTeamOdds)?.moneyLine);
    const draw = americanToDecimal(rec(e?.drawOdds)?.moneyLine);
    const away = americanToDecimal(rec(e?.awayTeamOdds)?.moneyLine);
    if (home !== null || draw !== null || away !== null) return { home, draw, away };
  }
  return null;
}

/** Odds of one ESPN event. Throws when ESPN cannot be read (the cache must not store a failure as "no odds"). */
export async function fetchEspnOdds(slug: string, eventId: string): Promise<FixtureOdds | null> {
  return parseEspnOdds(await espnGet(`${SITE_API}/${slug}/summary?event=${encodeURIComponent(eventId)}`));
}
