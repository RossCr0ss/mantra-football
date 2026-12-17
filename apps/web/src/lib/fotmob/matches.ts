import { fotmobFetch } from './http';
import type { FixtureOdds, MatchCardEvent } from './types';

/**
 * Card events for a single finished match, from the match-detail endpoint's
 * event timeline — the only place FotMob exposes per-match disciplinary data.
 * Used to reconstruct season-long card accumulation (see suspensionCheck.ts),
 * since neither the team-squad endpoint nor the season CDN stat lists carry
 * this reliably yet this early in a season.
 *
 * THROWS when FotMob cannot be read (HTTP error such as the www 401/403 block, network error, a body without `content`).
 * `[]` means "this match really had no cards": the result is cached for a week, so a failure must never look like it.
 */
export async function fetchMatchCardEvents(matchId: string): Promise<MatchCardEvent[]> {
  const res = await fotmobFetch(`https://www.fotmob.com/api/data/matchDetails?matchId=${matchId}`);
  if (!res.ok) throw new Error(`FotMob matchDetails ${matchId}: HTTP ${res.status}`);
  const data = await res.json();
  if (!data?.content) throw new Error(`FotMob matchDetails ${matchId}: no content`);
  const events = data.content.matchFacts?.events?.events ?? [];
  if (!Array.isArray(events)) return [];

  const cards: MatchCardEvent[] = [];
  for (const e of events) {
    if (e?.type !== 'Card') continue;
    if (e.card !== 'Yellow' && e.card !== 'Red' && e.card !== 'YellowRed') continue;
    const playerId = e.playerId ?? e.player?.id;
    if (!playerId) continue;
    cards.push({
      playerId: Number(playerId),
      playerName: e.fullName ?? e.player?.name ?? e.nameStr ?? '',
      card: e.card,
      minute: Number(e.time ?? 0),
    });
  }
  return cards;
}

/**
 * Fetch 1×2 betting odds for a specific match from FotMob.
 * Requires FOTMOB_CCODE3 and FOTMOB_BETTING_PROVIDER env vars (defaults: UKR / 22Bet_Ukraine).
 * Called server-side from the /api/matches/[id]/odds route.
 *
 * `null` = FotMob answered and has no odds for the match (204 / 404 / no market). THROWS when FotMob cannot be read
 * (HTTP 401/403/5xx, network error): the cache treats `null` as a real answer, so a failure must not look like one —
 * it would overwrite good cached odds.
 */
export async function fetchMatchOdds(matchId: string): Promise<FixtureOdds | null> {
  if (!matchId) return null;
  const ccode3 = process.env.FOTMOB_CCODE3 ?? 'UKR';
  const provider = process.env.FOTMOB_BETTING_PROVIDER ?? '22Bet_Ukraine';
  const res = await fotmobFetch(`https://www.fotmob.com/api/data/matchOdds?matchId=${matchId}&ccode3=${ccode3}&bettingProvider=${provider}`);
  if (res.status === 204 || res.status === 404) return null;
  if (!res.ok) throw new Error(`FotMob matchOdds ${matchId}: HTTP ${res.status}`);
  return parseMatchOdds(await res.json() as Record<string, unknown>);
}

/**
 * Client-side version of fetchMatchOdds — same endpoint, uses NEXT_PUBLIC_ env vars.
 * Falls back to the same defaults as the server-side version.
 */
export async function fetchMatchOddsClient(matchId: string, leagueId?: number): Promise<FixtureOdds | null> {
  if (!matchId) return null;
  const ccode3 = (typeof process !== 'undefined' && process.env.NEXT_PUBLIC_FOTMOB_CCODE3) ?? 'UKR';
  const provider = (typeof process !== 'undefined' && process.env.NEXT_PUBLIC_FOTMOB_BETTING_PROVIDER) ?? '22Bet_Ukraine';
  try {
    const res = await fetch(
      `/api/matches/${matchId}/odds?ccode3=${ccode3}&bettingProvider=${provider}${leagueId ? `&leagueId=${leagueId}` : ''}`,
    );
    if (!res.ok) return null;
    const data = await res.json() as { odds: FixtureOdds | null };
    return data.odds ?? null;
  } catch {
    return null;
  }
}

type OddsSelection = { name?: string; oddsDecimal?: string };

/**
 * FotMob has served 1X2 odds in two shapes; both are read:
 *   - `odds.matchfactMarkets[0].selections`  (the original, until ~Dec 2026)
 *   - `odds.resolvedOddsMarket.selections`    (current; names "1" / "X" / "2")
 * A body that carries an `odds` object in neither shape throws instead of answering "no odds": the cache stores `null` as
 * a real answer, so an unrecognised (changed) format must not be mistaken for "the match has no odds".
 */
function parseMatchOdds(data: Record<string, unknown>): FixtureOdds | null {
  const odds = data?.odds as Record<string, unknown> | null | undefined;
  if (!odds || typeof odds !== 'object' || Object.keys(odds).length === 0) return null;

  const legacy = odds.matchfactMarkets as { selections?: OddsSelection[] }[] | null | undefined;
  const resolved = odds.resolvedOddsMarket as { selections?: OddsSelection[] } | null | undefined;
  const selections: OddsSelection[] | undefined = Array.isArray(legacy) ? legacy[0]?.selections : resolved?.selections;
  if (!Array.isArray(legacy) && !Array.isArray(resolved?.selections)) {
    throw new Error(`FotMob matchOdds: unrecognised odds format (keys: ${Object.keys(odds).join(', ')})`);
  }

  let home: number | null = null;
  let draw: number | null = null;
  let away: number | null = null;

  for (const s of selections ?? []) {
    const n = s.name?.toLowerCase() ?? '';
    const v = s.oddsDecimal ? parseFloat(s.oddsDecimal) : NaN;
    if (isNaN(v)) continue;
    if (n === '1') home = v;
    else if (n === 'x') draw = v;
    else if (n === '2') away = v;
  }

  if (home === null && draw === null && away === null) return null;
  return { home, draw, away };
}

// ============ Squad ============

/**
 * Team xG of a finished match (home, away) from the match-detail stats; null for a side without the figure
 * (leagues without xG data, or a match that has not been played).
 */
export async function fetchMatchXg(matchId: string): Promise<{ home: number | null; away: number | null }> {
  try {
    const res = await fotmobFetch(`https://www.fotmob.com/api/data/matchDetails?matchId=${matchId}`);
    if (!res.ok) return { home: null, away: null };
    const data = await res.json() as Record<string, unknown>;
    const groups = ((data?.content as Record<string, unknown> | null)?.stats as Record<string, unknown> | null)?.Periods as
      { All?: { stats?: { stats?: { key?: string; stats?: (string | number | null)[] }[] }[] } } | undefined;
    for (const g of groups?.All?.stats ?? []) {
      for (const st of g.stats ?? []) {
        if (st.key !== 'expected_goals' || !Array.isArray(st.stats)) continue;
        const [h, a] = st.stats.map((v) => (v == null ? NaN : Number(v)));
        if (Number.isFinite(h) && Number.isFinite(a)) return { home: h, away: a };
      }
    }
    return { home: null, away: null };
  } catch {
    return { home: null, away: null };
  }
}
