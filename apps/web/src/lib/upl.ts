import { load } from 'cheerio';
import { clubSimilarity, tokenCoverage } from '@/lib/nameMatch';

/**
 * upl.ua (Ukrainian Premier League official site) wrapper — the official list of currently suspended
 * players. FotMob's `playerData` is Turnstile-blocked and card events alone cannot see disciplinary-committee
 * bans, so for league 441 this list is the source of truth for "cannot play". See docs/player-availability.md.
 */

export const UPL_SUSPENSIONS_URL = 'https://www.upl.ua/en/people/suspensions';

/** Per-request timeout — a stalled upl.ua must not hang our API routes / pages. */
export const UPL_TIMEOUT_MS = 15_000;

/** The only place that performs upl.ua HTTP requests: no Next fetch cache (MongoDB is the cache) + a timeout. */
export function uplFetch(url: string): Promise<Response> {
  return fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml',
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(UPL_TIMEOUT_MS),
  });
}

export interface UplSuspension {
  /** "Surname Given [Middle]" in Latin script, as printed by upl.ua (e.g. "Babohlo Vladyslav"). */
  name: string;
  /** dd.mm.yyyy */
  birthDate: string;
  /** Short club name (e.g. "Zorya", "Dynamo"). */
  club: string;
  /** "UPL" | "UPL-2" | "U-19" | "CUP" */
  competition: string;
  /** Matches still to serve; null for open-ended entries (upl.ua prints `*`, pending a committee decision). */
  matches: number | null;
}

/**
 * Parses the **players** table of /en/people/suspensions. The page carries two tables with the same header —
 * players first, then "Official representatives" (coaches/staff) — followed by two team discipline rankings;
 * only the first one is a list of players. Returns [] when the layout changed (no matching table).
 */
export function parseUplSuspensions(html: string): UplSuspension[] {
  const $ = load(html);
  const table = $('table')
    .filter((_, el) => $(el).find('th').first().text().trim() === 'Full Name')
    .first();

  const out: UplSuspension[] = [];
  table.find('tbody tr').each((_, tr) => {
    const cells = $(tr).find('td').map((__, td) => $(td).text().replace(/\s+/g, ' ').trim()).get();
    if (cells.length < 5 || !cells[0]) return;
    const [name, birthDate, club, competition, period] = cells;
    const n = Number(period);
    out.push({ name, birthDate, club, competition, matches: /^\d+$/.test(period) && n > 0 ? n : null });
  });
  return out;
}

export async function fetchUplSuspensions(): Promise<UplSuspension[]> {
  const res = await uplFetch(UPL_SUSPENSIONS_URL);
  if (!res.ok) throw new Error(`upl.ua suspensions: HTTP ${res.status}`);
  const html = await res.text();
  // Zero rows is legitimate (nobody banned, summer break); a missing table header means the layout
  // changed — fail so the cache keeps serving the last good list instead of storing "no bans".
  if (!html.includes('Full Name')) throw new Error('upl.ua suspensions: table not found (layout changed?)');
  return parseUplSuspensions(html);
}

// ─── Matching to the squad ───────────────────────────────────────────────────

/** Competitions whose bans keep a player out of the league tour (a cup / youth ban does not). */
export const UPL_LEAGUE_COMPETITION = 'UPL';

const MIN_CLUB_SIMILARITY = 0.8;
const MIN_NAME_COVERAGE = 0.85;

/**
 * Squad players that are on the official UPL league-suspension list, keyed by player id.
 * Same club required (names alone collide), and an ambiguous best match (two squad players tying) is
 * skipped — a missed ban is visible on upl.ua, a wrongly benched player silently costs points.
 */
export function matchUplBans(
  bans: UplSuspension[],
  players: { id: number; name: string; teamName: string }[],
): Map<number, UplSuspension> {
  const out = new Map<number, UplSuspension>();
  for (const ban of bans) {
    if (ban.competition !== UPL_LEAGUE_COMPETITION) continue;
    const scored = players
      .filter((p) => clubSimilarity(p.teamName, ban.club) >= MIN_CLUB_SIMILARITY)
      .map((p) => ({ p, score: tokenCoverage(p.name, ban.name) }))
      .filter((c) => c.score >= MIN_NAME_COVERAGE)
      .sort((a, b) => b.score - a.score);
    if (scored.length === 0) continue;
    if (scored.length > 1 && scored[1].score === scored[0].score) continue;
    out.set(scored[0].p.id, ban);
  }
  return out;
}
