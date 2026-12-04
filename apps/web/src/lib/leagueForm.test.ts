import { describe, expect, it } from 'vitest';
import { applyMatchPlayerLines, teamResultsWindow } from './leagueForm';
import { makeMatch } from './testUtils';
import type { MatchPlayerLine } from '@/lib/fotmob';

const window = teamResultsWindow(
  [
    makeMatch({ matchId: 'm3', homeId: 1, awayId: 2, finished: true, homeScore: 2, awayScore: 0, date: '2026-10-03T15:00:00Z' }),
    makeMatch({ matchId: 'm2', homeId: 3, awayId: 1, finished: true, homeScore: 1, awayScore: 1, date: '2026-09-26T15:00:00Z' }),
    makeMatch({ matchId: 'm1', homeId: 1, awayId: 4, finished: true, homeScore: 0, awayScore: 1, date: '2026-09-19T15:00:00Z' }),
  ],
  1, 47,
);

const line = (playerId: number, o: Partial<MatchPlayerLine> = {}): MatchPlayerLine =>
  ({ playerId, teamId: 1, started: true, minutes: 90, goals: 0, assists: 0, ...o });

describe('applyMatchPlayerLines', () => {
  it('fills minutes, start, goals and assists from the lineup; ratings stay null', () => {
    const lines = new Map([['m1', [line(7, { goals: 1 })]], ['m2', [line(7, { started: false, minutes: 20 })]], ['m3', [line(7, { assists: 2 })]]]);
    const form = applyMatchPlayerLines(window, 7, lines);
    expect(form.map((m) => m.matchId)).toEqual(['m1', 'm2', 'm3']);          // oldest first
    expect(form.map((m) => [m.started, m.minutesPlayed, m.goals, m.assists])).toEqual([[true, 90, 1, 0], [false, 20, 0, 0], [true, 90, 0, 2]]);
    expect(form.every((m) => m.rating === null)).toBe(true);
    expect(form[0].result).toBe('L');                                       // team result is kept
  });

  it('counts a match whose lineup does not contain the player as "did not play"', () => {
    const lines = new Map([['m1', [line(8)]], ['m2', [line(8)]], ['m3', [line(8)]]]);
    expect(applyMatchPlayerLines(window, 7, lines).map((m) => [m.started, m.minutesPlayed])).toEqual([[false, 0], [false, 0], [false, 0]]);
  });

  it('leaves a match without a known lineup as "no evidence" (minutes null), not as a missed match', () => {
    const lines = new Map([['m1', [line(7)]], ['m2', []]]);              // m2 empty lineup, m3 not fetched
    const form = applyMatchPlayerLines(window, 7, lines);
    expect(form.map((m) => m.minutesPlayed)).toEqual([90, null, null]);
  });
});
