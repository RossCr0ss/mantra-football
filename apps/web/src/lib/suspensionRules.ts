import { LEAGUES } from '@/lib/leagues';

/**
 * Client-safe suspension constants (suspensionCheck.ts pulls in server-only MongoDB code).
 *
 * Best-effort default: most European domestic leagues ban a player for one
 * match on their 5th accumulated yellow card of the season (Premier League,
 * Serie A, LaLiga all use 5 as the first threshold; exact reset behaviour
 * after that point differs by competition and isn't modelled here). A league
 * that differs sets `yellowCardBanThreshold` in `leagues.ts` (Ukraine: 4).
 * Deliberately NOT used to auto-set `lineupStatus` — surfaced as a warning
 * only, since getting an accumulation-based ban wrong would wrongly bench
 * an available player. A red card is the one case with no such ambiguity,
 * and so is the official list of a league that publishes one (`upl.ts`).
 */
export const YELLOW_CARD_BAN_THRESHOLD = 5;

/** Yellow cards that trigger a one-match ban in the league (default `YELLOW_CARD_BAN_THRESHOLD`). */
export function yellowCardBanThreshold(leagueId: number): number {
  return LEAGUES.find((l) => l.id === leagueId)?.yellowCardBanThreshold ?? YELLOW_CARD_BAN_THRESHOLD;
}

/** Show a "one yellow away from a ban" warning from this many yellows. */
export function yellowCardWarningThreshold(leagueId: number): number {
  return yellowCardBanThreshold(leagueId) - 1;
}
