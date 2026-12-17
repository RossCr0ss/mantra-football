/**
 * Sofascore data model + parsers. PURE and import-free on purpose: `scripts/sofascore/import.ts` loads this file
 * directly with Node (type stripping, no bundler), so keep it free of `@/` imports and non-erasable TS syntax.
 *
 * Sofascore blocks server-side requests (HTTP 403), so the data is collected once from a browser
 * (`scripts/sofascore/collect.browser.js`) and imported into MongoDB (`scripts/sofascore/import.ts`).
 * Shapes below follow real responses (fixture: `__fixtures__/sofascore-event-16413008.json`).
 * Used only for leagues with `sofascoreTournamentId` in `leagues.ts` (Ukraine) — see docs/sofascore.md.
 */

export interface SofascorePlayerRow {
  /** Sofascore player id (unrelated to FotMob ids). */
  playerId: number;
  name: string;
  teamId: number;
  /** G / D / M / F */
  position: string | null;
  /** YYYY-MM-DD from `dateOfBirthTimestamp`. */
  birthDate: string | null;
  /** In the starting XI (`substitute: false`). */
  started: boolean;
  /** null = unused substitute. */
  minutes: number | null;
  /** null = Sofascore gives no rating (very short cameos, unused subs). */
  rating: number | null;
  goals: number;
  assists: number;
}

export interface SofascoreMatch {
  leagueId: number;
  eventId: number;
  seasonId: number;
  round: number | null;
  /** Unix seconds. */
  startTimestamp: number;
  home: { id: number; name: string };
  away: { id: number; name: string };
  homeScore: number | null;
  awayScore: number | null;
  players: SofascorePlayerRow[];
}

type Json = Record<string, unknown>;

const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Sofascore rating, or null when absent / not a positive number. */
function parseRating(v: unknown): number | null {
  const n = num(v);
  return n !== null && n > 0 ? n : null;
}

function parseBirthDate(ts: unknown): string | null {
  const n = num(ts);
  return n === null ? null : new Date(n * 1000).toISOString().slice(0, 10);
}

/** True for a finished match (`status.type === 'finished'`) — the round endpoint also lists future and live ones. */
export function isFinishedEvent(event: unknown): boolean {
  return obj(obj(event).status).type === 'finished';
}

/**
 * `teamId` is the team the player played for IN THIS MATCH — taken from the lineup side (home/away), not from the entry's
 * own `teamId`, which carries the parent club for loaned players (real data: 4 of 46 players in one match).
 */
function parseSide(players: unknown, teamId: number): SofascorePlayerRow[] {
  if (!Array.isArray(players)) return [];
  const rows: SofascorePlayerRow[] = [];
  for (const entry of players) {
    const e = obj(entry);
    const p = obj(e.player);
    const stats = obj(e.statistics);
    const playerId = num(p.id);
    if (playerId === null || typeof p.name !== 'string') continue;
    rows.push({
      playerId,
      name: p.name,
      teamId,
      position: typeof e.position === 'string' ? e.position : typeof p.position === 'string' ? p.position : null,
      birthDate: parseBirthDate(p.dateOfBirthTimestamp),
      started: e.substitute === false,
      minutes: num(stats.minutesPlayed),
      rating: parseRating(stats.rating),
      goals: num(stats.goals) ?? 0,
      assists: num(stats.goalAssist) ?? 0,
    });
  }
  return rows;
}

/**
 * One finished match from the `unique-tournament/{id}/season/{id}/events/round/{n}` event item
 * (or `event/{id}`'s `event`) and its `event/{id}/lineups` response. Returns null when the event is
 * not finished or lacks the fields needed to place it (so a malformed item never poisons the import).
 */
export function parseSofascoreMatch(leagueId: number, event: unknown, lineups: unknown): SofascoreMatch | null {
  const ev = obj(event);
  if (!isFinishedEvent(ev)) return null;
  const eventId = num(ev.id);
  const seasonId = num(obj(ev.season).id);
  const startTimestamp = num(ev.startTimestamp);
  const home = obj(ev.homeTeam);
  const away = obj(ev.awayTeam);
  if (eventId === null || seasonId === null || startTimestamp === null) return null;
  if (num(home.id) === null || num(away.id) === null || typeof home.name !== 'string' || typeof away.name !== 'string') return null;

  const l = obj(lineups);
  return {
    leagueId,
    eventId,
    seasonId,
    round: num(obj(ev.roundInfo).round),
    startTimestamp,
    home: { id: home.id as number, name: home.name },
    away: { id: away.id as number, name: away.name },
    homeScore: num(obj(ev.homeScore).current),
    awayScore: num(obj(ev.awayScore).current),
    players: [...parseSide(obj(l.home).players, home.id as number), ...parseSide(obj(l.away).players, away.id as number)],
  };
}

/** Season rating = plain mean of the rated appearances (like FotMob's season figure); null with none. */
export function seasonRating(rows: { rating: number | null; minutes: number | null }[]): {
  rating: number | null;
  appearances: number;
  ratedAppearances: number;
  minutes: number;
} {
  const rated = rows.filter((r) => r.rating !== null);
  const played = rows.filter((r) => (r.minutes ?? 0) > 0);
  return {
    rating: rated.length ? rated.reduce((s, r) => s + (r.rating as number), 0) / rated.length : null,
    appearances: played.length,
    ratedAppearances: rated.length,
    minutes: played.reduce((s, r) => s + (r.minutes ?? 0), 0),
  };
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : null);

/**
 * Re-validates an already-parsed match received over HTTP (`POST /api/leagues/[id]/sofascore`): rebuilds it field by
 * field so nothing but the expected, correctly-typed values reaches MongoDB. `leagueId` comes from the route, never from
 * the payload. Returns null for anything malformed.
 */
export function sanitizeSofascoreMatch(leagueId: number, input: unknown): SofascoreMatch | null {
  const m = obj(input);
  const eventId = num(m.eventId);
  const seasonId = num(m.seasonId);
  const startTimestamp = num(m.startTimestamp);
  const home = obj(m.home);
  const away = obj(m.away);
  if (eventId === null || seasonId === null || startTimestamp === null) return null;
  if (num(home.id) === null || num(away.id) === null || !str(home.name) || !str(away.name)) return null;
  if (!Array.isArray(m.players) || m.players.length > 80) return null;

  const players: SofascorePlayerRow[] = [];
  for (const raw of m.players) {
    const p = obj(raw);
    const playerId = num(p.playerId);
    const teamId = num(p.teamId);
    const name = str(p.name);
    if (playerId === null || teamId === null || !name) return null;
    players.push({
      playerId,
      name,
      teamId,
      position: str(p.position),
      birthDate: typeof p.birthDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.birthDate) ? p.birthDate : null,
      started: p.started === true,
      minutes: num(p.minutes),
      rating: parseRating(p.rating),
      goals: num(p.goals) ?? 0,
      assists: num(p.assists) ?? 0,
    });
  }
  return {
    leagueId,
    eventId,
    seasonId,
    round: num(m.round),
    startTimestamp,
    home: { id: home.id as number, name: home.name as string },
    away: { id: away.id as number, name: away.name as string },
    homeScore: num(m.homeScore),
    awayScore: num(m.awayScore),
    players,
  };
}

/**
 * Union of two match lists by `eventId` (`primary` wins on a clash), restricted to the newest season present —
 * the database copy beats the bundled snapshot, and an old season never mixes into the current one.
 * Also used by `scripts/sofascore/export.ts`, hence it lives in this import-free file.
 */
export function mergeSofascoreMatches(primary: SofascoreMatch[], fallback: SofascoreMatch[]): SofascoreMatch[] {
  const byId = new Map<number, SofascoreMatch>();
  for (const m of fallback) byId.set(m.eventId, m);
  for (const m of primary) byId.set(m.eventId, m);
  const all = Array.from(byId.values());
  const newest = all.reduce((max, m) => Math.max(max, m.seasonId), 0);
  return all.filter((m) => m.seasonId === newest);
}
