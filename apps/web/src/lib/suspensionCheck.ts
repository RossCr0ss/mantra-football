import { getLeagueFixturesCached } from '@/lib/fixturesCache';
import { getMatchCardEventsCached } from '@/lib/fotmobCache';
import { LEAGUES } from '@/lib/leagues';
import { getUplSuspensionsCached } from '@/lib/uplCache';
import { matchUplBans } from '@/lib/upl';

/** How many days back a red/second-yellow still counts as "their last match" — roughly one round. */
const RED_CARD_RECENCY_DAYS = 12;

/** Scans a full season's worth of matches at most — caching makes repeat calls cheap. */
const MAX_MATCHES_SCANNED = 400;

export interface PlayerSuspensionInfo {
  /** Certain: red or 2nd-yellow in their most recent finished match (within ~12 days) */
  redCardLastMatch: boolean;
  /** Total yellow cards this season across all scanned finished matches */
  seasonYellowCards: number;
  lastCardedMatchDate: string | null;
  /**
   * On the league's official suspension list (`suspensionSource` in leagues.ts — upl.ua for Ukraine): cannot play.
   * `matches` = matches left to serve, null = open-ended (committee decision pending). Absent = not listed, or the
   * league has no official list.
   */
  officialBan?: { matches: number | null };
}

/**
 * Builds a per-player card history for a whole league in one pass over finished
 * matches (not per-player calls) — see docs/fotmob-api.md for why this beats
 * the per-player recentMatches endpoint for this purpose.
 */
export async function getLeagueSuspensionInfo(
  leagueId: number,
): Promise<Map<number, PlayerSuspensionInfo>> {
  const { matches } = await getLeagueFixturesCached(leagueId);

  const finished = matches
    .filter((m) => m.finished)
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
    .slice(-MAX_MATCHES_SCANNED);

  const perMatch = await Promise.all(
    // A match whose cards cannot be read right now (FotMob blocked, nothing cached) is skipped for this request only.
    finished.map((m) => getMatchCardEventsCached(m.matchId).then((cards) => ({ match: m, cards }), () => ({ match: m, cards: [] }))),
  );

  const now = Date.now();
  const info = new Map<number, PlayerSuspensionInfo>();

  for (const { match, cards } of perMatch) {
    const ageDays = (now - new Date(match.date).getTime()) / 86_400_000;
    for (const c of cards) {
      const entry = info.get(c.playerId) ?? {
        redCardLastMatch: false, seasonYellowCards: 0, lastCardedMatchDate: null,
      };
      if (c.card === 'Yellow') entry.seasonYellowCards += 1;

      const isSendingOff = c.card === 'Red' || c.card === 'YellowRed';
      entry.redCardLastMatch = isSendingOff && ageDays <= RED_CARD_RECENCY_DAYS;
      entry.lastCardedMatchDate = match.date;
      info.set(c.playerId, entry);
    }
  }

  return info;
}

/**
 * Overlays the league's official suspension list (if it has one) on the card-based `info`, for the given squad.
 * Leagues with an official source get an entry for **every** squad player, so a ban that has since lapsed
 * (player no longer listed) is visible to the caller as "no longer suspended" and can be cleared.
 * If the official list is unreachable and nothing is cached, `info` is returned unchanged (cards only).
 */
export async function addOfficialBans(
  leagueId: number,
  info: Map<number, PlayerSuspensionInfo>,
  players: { id: number; name: string; teamName: string }[],
  opts?: { forceRefresh?: boolean },
): Promise<Map<number, PlayerSuspensionInfo>> {
  if (LEAGUES.find((l) => l.id === leagueId)?.suspensionSource !== 'upl' || players.length === 0) return info;

  const bans = await getUplSuspensionsCached(opts).catch(() => null);
  if (!bans) return info;

  const matched = matchUplBans(bans, players);
  const out = new Map(info);
  for (const p of players) {
    const entry = out.get(p.id) ?? { redCardLastMatch: false, seasonYellowCards: 0, lastCardedMatchDate: null };
    const ban = matched.get(p.id);
    out.set(p.id, ban ? { ...entry, officialBan: { matches: ban.matches } } : entry);
  }
  return out;
}
