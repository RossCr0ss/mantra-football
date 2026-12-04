import type { PositionGroup, SquadPlayer } from '@/types/squad';
import type { PlayerRecentMatch } from '@/lib/fotmob';

/**
 * Start % suggestion from recent league form: half weight on how often the
 * player started, half on how many minutes they actually got when they played.
 * Returns null when there's no per-player data to have an opinion on (matches with `minutesPlayed: null` are ignored).
 */
export function suggestAvailabilityPct(allMatches: PlayerRecentMatch[]): number | null {
  // `minutesPlayed === null` = only the TEAM's result is known (no per-player data): no evidence either way. Counting it as
  // "did not play" would suggest 0% for every player of a league without synced minutes.
  const matches = allMatches.filter((m) => m.minutesPlayed !== null);
  if (matches.length === 0) return null;

  const startRate = matches.filter((m) => m.started).length / matches.length;
  const minutesRate =
    matches.reduce((sum, m) => sum + (m.minutesPlayed ?? 0), 0) / (matches.length * 90);

  const pct = (startRate * 0.5 + minutesRate * 0.5) * 100;
  return Math.round(pct / 5) * 5;
}

/**
 * Start % for the tour straight from the current league form: every player without a hand-set value gets the fresh
 * suggestion (source `suggested`, so the score blends it 60/40 with the minutes model). Without form data the stored
 * value (or none) stays. The tour page uses this so it never depends on a stored suggestion from an earlier Team-page visit.
 */
export function withFormSuggestions<T extends SquadPlayer>(
  players: T[],
  formByPlayer: ReadonlyMap<number, PlayerRecentMatch[]>,
): T[] {
  return players.map((p) => {
    // A stored value without the 'suggested' source is a hand-set one (older data has no source at all): keep it.
    if (p.availabilityPct != null && p.availabilityPctSource !== 'suggested') return p;
    const pct = suggestAvailabilityPct(formByPlayer.get(p.id) ?? []);
    return pct == null ? p : { ...p, availabilityPct: pct, availabilityPctSource: 'suggested' as const };
  });
}

export interface RecentFormSummary {
  goalsRecent: number;
  assistsRecent: number;
  cleanSheetsRecent: number;
}

/** Clean sheets only count matches the player actually started. */
export function summarizeRecentForm(
  matches: PlayerRecentMatch[],
  positionGroup: PositionGroup,
): RecentFormSummary {
  const goalsRecent = matches.reduce((sum, m) => sum + m.goals, 0);
  const assistsRecent = matches.reduce((sum, m) => sum + m.assists, 0);

  const cleanSheetsRecent =
    positionGroup === 'GK'
      ? matches.filter((m) => m.started && m.goalsAgainst === 0).length
      : 0;

  return { goalsRecent, assistsRecent, cleanSheetsRecent };
}

/** What to do with one hand-set Start % when resetting it: take the suggestion, or drop it (minutes model). */
export type AvailabilityReset =
  | { playerId: number; action: 'suggest'; pct: number }
  | { playerId: number; action: 'clear' };

/**
 * Plan for "reset all custom Start %": every `manual` player gets the suggested value from recent form;
 * with no suggestion the value is cleared altogether so the tour falls back to the minutes-based estimate
 * instead of keeping the hand-set number.
 */
export function planAvailabilityReset(
  players: Pick<SquadPlayer, 'id' | 'availabilityPctSource'>[],
  suggestedById: Record<number, number | null | undefined>,
): AvailabilityReset[] {
  return players
    .filter((p) => p.availabilityPctSource === 'manual')
    .map((p): AvailabilityReset => {
      const pct = suggestedById[p.id];
      return pct != null ? { playerId: p.id, action: 'suggest', pct } : { playerId: p.id, action: 'clear' };
    });
}
