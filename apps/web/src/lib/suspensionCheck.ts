import { getLeagueFixturesCached } from '@/lib/fixturesCache';
import { getMatchCardEventsCached } from '@/lib/fotmobCache';
import { LEAGUES } from '@/lib/leagues';
import { getUplSuspensionsCached } from '@/lib/uplCache';
import { matchUplBans } from '@/lib/upl';
import { getSofascoreAvailability, getSofascoreMatches, usesSofascore } from '@/lib/sofascoreStore';
import { cardSummaryFromSofascore, linkSofascoreToSquad, matchAbsences } from '@/lib/sofascoreStats';
import { describeAbsence } from '@/lib/sofascore';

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
  /**
   * Sofascore lists the player as suspended for his team's next match (red card, yellow-card accumulation, disciplinary
   * charge). `until` = YYYY-MM-DD it expects him back, null when unknown. Absent = not listed.
   */
  nextMatchBan?: { reason: string; until: string | null };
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

/**
 * Overlays Sofascore on the card-based `info` for the given squad (leagues with a Sofascore source):
 *  - cards of the imported matches (the FotMob match events are unreachable while its www API is blocked): the larger yellow
 *    count wins, a sending-off in either source counts, the later card date wins — never less than FotMob alone said;
 *  - `nextMatchBan` for a squad player listed as suspended ahead of his team's next match.
 * Once the league has absence data every squad player gets an entry, so a ban that has since lapsed is visible as "no longer
 * suspended" and the auto-set Suspended status can be cleared. No Sofascore data (or a failure): `info` unchanged.
 */
export async function addSofascoreSuspensions(
  leagueId: number,
  info: Map<number, PlayerSuspensionInfo>,
  players: { id: number; name: string; teamName: string }[],
  now: number = Date.now(),
): Promise<Map<number, PlayerSuspensionInfo>> {
  if (!usesSofascore(leagueId) || players.length === 0) return info;
  let cards, absences, hasAbsenceData;
  try {
    const [matches, availability] = await Promise.all([getSofascoreMatches(leagueId), getSofascoreAvailability(leagueId)]);
    cards = matches.length ? cardSummaryFromSofascore(linkSofascoreToSquad(matches, players), now) : new Map();
    absences = availability ? matchAbsences(availability, players) : new Map();
    hasAbsenceData = !!availability?.teams.some((t) => t.missing.length > 0);
  } catch {
    return info;
  }

  const out = new Map(info);
  for (const p of players) {
    const entry = out.get(p.id);
    const card = cards.get(p.id);
    const absence = absences.get(p.id);
    const suspended = absence && absence.kind === 'suspension' && absence.status === 'missing' ? absence : null;
    if (!entry && !card && !suspended && !hasAbsenceData) continue;

    const merged: PlayerSuspensionInfo = entry
      ? { ...entry }
      : { redCardLastMatch: false, seasonYellowCards: 0, lastCardedMatchDate: null };
    if (card) {
      merged.seasonYellowCards = Math.max(merged.seasonYellowCards, card.seasonYellowCards);
      merged.redCardLastMatch = merged.redCardLastMatch || card.redCardLastMatch;
      if (card.lastCardedMatchDate && (!merged.lastCardedMatchDate || card.lastCardedMatchDate > merged.lastCardedMatchDate)) {
        merged.lastCardedMatchDate = card.lastCardedMatchDate;
      }
    }
    if (suspended) merged.nextMatchBan = { reason: describeAbsence(suspended), until: suspended.expectedEnd };
    out.set(p.id, merged);
  }
  return out;
}

/**
 * Everything that says a squad player cannot play next: FotMob cards (when reachable) → Sofascore cards and suspensions →
 * the league's official list. Each layer degrades to "unchanged" on its own failure. One place for the suspensions route and
 * the My Team page, so they agree.
 */
export async function getSquadSuspensionInfo(
  leagueId: number,
  players: { id: number; name: string; teamName: string }[],
  opts?: { forceRefresh?: boolean },
): Promise<Map<number, PlayerSuspensionInfo>> {
  let info = await getLeagueSuspensionInfo(leagueId).catch(() => new Map<number, PlayerSuspensionInfo>());
  info = await addSofascoreSuspensions(leagueId, info, players).catch(() => info);
  const withCards = info;
  return addOfficialBans(leagueId, info, players, opts).catch(() => withCards);
}
