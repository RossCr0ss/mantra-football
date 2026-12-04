/**
 * Pure checks that tell the Tour page when the inputs of the score are too old to trust (client-safe).
 * The score model is only as good as its inputs: if FotMob's schedule cannot be refreshed (it answers 401/403), the "next
 * fixture" of a team is a match that was already played and the odds belong to it — the page must say so.
 */

export interface FreshnessIssue {
  level: 'warn' | 'stale';
  text: string;
}

/** Kick-off + a match's length: after this a fixture that is still "upcoming" in our data is certainly out of date. */
const MATCH_OVER_MS = 3 * 3_600_000;
const WARN_AGE_MS = 24 * 3_600_000;
const STALE_AGE_MS = 72 * 3_600_000;

export function formatAge(ms: number): string {
  const h = ms / 3_600_000;
  if (h < 1) return 'less than an hour';
  if (h < 48) return `${Math.round(h)} h`;
  return `${Math.round(h / 24)} days`;
}

export function assessTourFreshness(input: {
  /** team id → upcoming fixtures, soonest first (`/api/leagues/[id]/fixtures`). */
  fixtures: Record<number, { date: string }[]>;
  /** When the schedule was last refreshed from FotMob (`cachedAt` of the fixtures response). */
  cachedAt: string | null;
  /** Matches with / without bookmaker odds, once loaded. */
  odds?: { total: number; missing: number } | null;
  now?: number;
}): FreshnessIssue[] {
  const now = input.now ?? Date.now();
  const issues: FreshnessIssue[] = [];

  const next = Object.values(input.fixtures).map((f) => f[0]).filter((f): f is { date: string } => !!f?.date);
  const teams = Object.keys(input.fixtures).length;
  const age = input.cachedAt ? now - new Date(input.cachedAt).getTime() : null;
  const ageText = age !== null ? ` (schedule last updated ${formatAge(age)} ago)` : '';

  if (teams > 0 && next.length === 0) {
    issues.push({ level: 'stale', text: `No upcoming fixtures in the schedule — every player scores 0${ageText}.` });
  } else {
    const overdue = next.filter((f) => new Date(f.date).getTime() < now - MATCH_OVER_MS).length;
    if (overdue > 0) {
      issues.push({
        level: 'stale',
        text: `${overdue} of ${next.length} teams' "next match" is already in the past in our schedule${ageText}. Opponents, odds and the lineup below are for the wrong round — the schedule source (FotMob) could not be refreshed.`,
      });
    } else if (age !== null && age > STALE_AGE_MS) {
      issues.push({ level: 'stale', text: `The schedule was last updated ${formatAge(age)} ago.` });
    } else if (age !== null && age > WARN_AGE_MS) {
      issues.push({ level: 'warn', text: `The schedule was last updated ${formatAge(age)} ago.` });
    }
  }

  const odds = input.odds;
  if (odds && odds.total > 0 && odds.missing / odds.total >= 0.5) {
    issues.push({
      level: 'warn',
      text: `${odds.missing} of ${odds.total} matches have no bookmaker odds — the own match model / table difficulty is used instead.`,
    });
  }
  return issues;
}
