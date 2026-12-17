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

export type SofascoreCardClass = 'yellow' | 'red' | 'yellowRed';

export interface SofascoreCard {
  /** Sofascore player id. */
  playerId: number;
  /** The team the player played for in this match. */
  teamId: number;
  /** `yellowRed` = a second yellow (a sending-off). */
  card: SofascoreCardClass;
  minute: number;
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
  /**
   * Cards of the match (`event/{id}/incidents`). ABSENT = not imported yet (matches synced before cards were read),
   * `[]` = imported, nobody was carded — the sync re-reads every match without the field.
   */
  cards?: SofascoreCard[];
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
export function parseSofascoreMatch(leagueId: number, event: unknown, lineups: unknown, incidents?: unknown): SofascoreMatch | null {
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
  const match: SofascoreMatch = {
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
  // Only set when the incidents were read — an absent key means "not imported", which the sync retries (never store undefined).
  const cards = incidents === undefined ? undefined : parseIncidentCards(incidents, home.id as number, away.id as number);
  if (cards) match.cards = cards;
  return match;
}

const CARD_CLASSES = new Set<string>(['yellow', 'red', 'yellowRed']);

/**
 * Cards of `event/{id}/incidents`: `incidentType: "card"`, `incidentClass` yellow / red / yellowRed, `isHome`, `time`,
 * `player.id`. Rescinded cards are left out. Returns undefined when the response is not an incident list (so the match is
 * not marked as "cards imported").
 */
export function parseIncidentCards(incidents: unknown, homeId: number, awayId: number): SofascoreCard[] | undefined {
  const list = obj(incidents).incidents;
  if (!Array.isArray(list)) return undefined;
  const cards: SofascoreCard[] = [];
  for (const raw of list) {
    const i = obj(raw);
    const playerId = num(obj(i.player).id);
    if (i.incidentType !== 'card' || typeof i.incidentClass !== 'string' || !CARD_CLASSES.has(i.incidentClass)) continue;
    if (i.rescinded === true || playerId === null || typeof i.isHome !== 'boolean') continue;
    cards.push({ playerId, teamId: i.isHome ? homeId : awayId, card: i.incidentClass as SofascoreCardClass, minute: num(i.time) ?? 0 });
  }
  return cards;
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
  const out: SofascoreMatch = {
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
  if (Array.isArray(m.cards)) {
    if (m.cards.length > 60) return null;
    const cards: SofascoreCard[] = [];
    for (const raw of m.cards) {
      const c = obj(raw);
      const playerId = num(c.playerId);
      const teamId = num(c.teamId);
      if (playerId === null || teamId === null || typeof c.card !== 'string' || !CARD_CLASSES.has(c.card)) return null;
      cards.push({ playerId, teamId, card: c.card as SofascoreCardClass, minute: num(c.minute) ?? 0 });
    }
    out.cards = cards;
  }
  return out;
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

// ─── Absences (injuries, suspensions) from a lineup's `missingPlayers` ────────────────────────────────────────

export type AbsenceKind = 'injury' | 'suspension' | 'other';

/**
 * Sofascore's `reason` codes, as seen in real lineups of five leagues: 1 = injury / illness (the description names it),
 * 11 = yellow-card accumulation, 12 = yellow-or-red-card suspension, 13 = red-card suspension, 3 = disciplinary charge,
 * 4 = national team / club decision. Anything unknown is "other" — unavailable, but claimed to be neither.
 */
export function absenceKind(reason: number): AbsenceKind {
  if (reason === 1) return 'injury';
  if (reason === 3 || reason === 11 || reason === 12 || reason === 13) return 'suspension';
  return 'other';
}

export interface SofascoreAbsence {
  /** Sofascore player id. */
  playerId: number;
  name: string;
  position: string | null;
  /** `missing` = will not play, `doubtful` = may not. */
  status: 'missing' | 'doubtful';
  reason: number;
  kind: AbsenceKind;
  /** As Sofascore words it: "Hamstring Injury", "red_card_suspension", "national_team". */
  description: string;
  /** YYYY-MM-DD of `expectedEndDate`; null when Sofascore gives none. */
  expectedEnd: string | null;
}

/** Absences ahead of ONE team's next match. */
export interface SofascoreTeamAvailability {
  teamId: number;
  teamName: string;
  eventId: number;
  startTimestamp: number;
  missing: SofascoreAbsence[];
}

/** The latest read of a league (one document per league; each sync replaces it). */
export interface SofascoreAvailability {
  leagueId: number;
  /** ISO time the snapshot was taken — set by OUR server on save, never taken from the client. */
  fetchedAt: string;
  teams: SofascoreTeamAvailability[];
}

const DATE_RE = /^(\d{4}-\d{2}-\d{2})/;

function parseAbsences(list: unknown): SofascoreAbsence[] {
  if (!Array.isArray(list)) return [];
  const out: SofascoreAbsence[] = [];
  for (const raw of list) {
    const e = obj(raw);
    const p = obj(e.player);
    const playerId = num(p.id);
    const reason = num(e.reason);
    if (playerId === null || typeof p.name !== 'string' || reason === null) continue;
    const end = typeof e.expectedEndDate === 'string' ? DATE_RE.exec(e.expectedEndDate)?.[1] ?? null : null;
    out.push({
      playerId,
      name: p.name,
      position: typeof p.position === 'string' ? p.position : null,
      status: e.type === 'doubtful' ? 'doubtful' : 'missing',
      reason,
      kind: absenceKind(reason),
      description: typeof e.description === 'string' ? e.description : '',
      expectedEnd: end,
    });
  }
  return out;
}

/**
 * The two teams' absences from the lineups of an UPCOMING match (`event/{id}/lineups`; present even before the lineups are
 * confirmed). A side whose `missingPlayers` is not a list yields no entry: "unknown" must not read as "nobody is missing"
 * (Sofascore sends none for the Ukrainian league).
 */
export function parseTeamAvailability(event: unknown, lineups: unknown): SofascoreTeamAvailability[] {
  const ev = obj(event);
  const eventId = num(ev.id);
  const startTimestamp = num(ev.startTimestamp);
  if (eventId === null || startTimestamp === null) return [];
  const l = obj(lineups);
  const out: SofascoreTeamAvailability[] = [];
  for (const [team, side] of [[obj(ev.homeTeam), obj(l.home)], [obj(ev.awayTeam), obj(l.away)]] as const) {
    const teamId = num(team.id);
    if (teamId === null || typeof team.name !== 'string' || !Array.isArray(side.missingPlayers)) continue;
    out.push({ teamId, teamName: team.name, eventId, startTimestamp, missing: parseAbsences(side.missingPlayers) });
  }
  return out;
}

/** Re-validates an availability posted by the browser. `leagueId` comes from the route; `fetchedAt` is stamped here. Null when malformed. */
export function sanitizeSofascoreAvailability(leagueId: number, input: unknown, now: Date = new Date()): SofascoreAvailability | null {
  const raw = obj(input).teams;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 40) return null;
  const teams: SofascoreTeamAvailability[] = [];
  for (const t of raw) {
    const o = obj(t);
    const teamId = num(o.teamId);
    const eventId = num(o.eventId);
    const startTimestamp = num(o.startTimestamp);
    const teamName = str(o.teamName);
    if (teamId === null || eventId === null || startTimestamp === null || !teamName) return null;
    if (!Array.isArray(o.missing) || o.missing.length > 80) return null;
    const missing: SofascoreAbsence[] = [];
    for (const a of o.missing) {
      const x = obj(a);
      const playerId = num(x.playerId);
      const reason = num(x.reason);
      const name = str(x.name);
      if (playerId === null || reason === null || !name) return null;
      missing.push({
        playerId,
        name,
        position: str(x.position),
        status: x.status === 'doubtful' ? 'doubtful' : 'missing',
        reason,
        kind: absenceKind(reason), // never trusted from the client
        description: typeof x.description === 'string' ? x.description.slice(0, 120) : '',
        expectedEnd: typeof x.expectedEnd === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.expectedEnd) ? x.expectedEnd : null,
      });
    }
    teams.push({ teamId, teamName, eventId, startTimestamp, missing });
  }
  return { leagueId, fetchedAt: now.toISOString(), teams };
}

/** The more recently taken of two availability snapshots (either may be missing). */
export function newerAvailability(a: SofascoreAvailability | null | undefined, b: SofascoreAvailability | null | undefined): SofascoreAvailability | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a.fetchedAt >= b.fetchedAt ? a : b;
}

const ABSENCE_LABELS: Record<number, string> = {
  3: 'Disciplinary charge',
  11: 'Yellow card accumulation',
  12: 'Yellow/red card suspension',
  13: 'Red card suspension',
};

/** Human wording of an absence: the injury as Sofascore names it, or a readable form of the snake_case codes. */
export function describeAbsence(a: Pick<SofascoreAbsence, 'reason' | 'description' | 'kind'>): string {
  if (a.kind === 'suspension' && ABSENCE_LABELS[a.reason]) return ABSENCE_LABELS[a.reason];
  const d = a.description.trim();
  if (!d) return a.kind === 'injury' ? 'Injured' : a.kind === 'suspension' ? 'Suspended' : 'Unavailable';
  const words = d.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
