import { describe, expect, it } from 'vitest';
import type { SofascoreMatch, SofascorePlayerRow } from './sofascore';
import { enrichFormWithSofascore, linkSofascoreToSquad, mergeSofascoreMatches, sofascoreSeasonStats } from './sofascoreStats';
import { makeForm } from './testUtils';

const row = (over: Partial<SofascorePlayerRow> & { playerId: number; name: string; teamId: number }): SofascorePlayerRow => ({
  position: 'M', birthDate: null, started: true, minutes: 90, rating: 7, goals: 0, assists: 0, ...over,
});
const T0 = Date.UTC(2026, 10, 1, 15) / 1000;
const day = 86_400;
const match = (eventId: number, t: number, players: SofascorePlayerRow[]): SofascoreMatch => ({
  leagueId: 441, eventId, seasonId: 1, round: eventId, startTimestamp: t,
  home: { id: 10, name: 'Zoria Luhansk' }, away: { id: 20, name: 'FC Kryvbas Kryvyi Rih' }, homeScore: 1, awayScore: 0, players,
});

const MATCHES = [
  match(2, T0 + 7 * day, [row({ playerId: 1, name: 'Anderson Jordan', teamId: 10, rating: 8 }), row({ playerId: 2, name: 'Ihor Perduta', teamId: 10, minutes: null, rating: null, started: false })]),
  match(1, T0, [row({ playerId: 1, name: 'Anderson Jordan', teamId: 10, rating: 6 }), row({ playerId: 3, name: 'Volodymyr Vanat', teamId: 20, rating: 7.4 })]),
];
const SQUAD = [
  { id: 101, name: 'Anderson Jordan', teamName: 'Zorya Luhansk' },
  { id: 102, name: 'Ihor Perduta', teamName: 'Zorya Luhansk' },
  { id: 103, name: 'Vladimir Vanat', teamName: 'Kryvbas Kryvyi Rih' },
  { id: 104, name: 'Nobody Known', teamName: 'Zorya Luhansk' },
  { id: 105, name: 'Some Player', teamName: 'Unknown FC' },
];

describe('linkSofascoreToSquad', () => {
  const links = linkSofascoreToSquad(MATCHES, SQUAD);

  it('links by club + name despite spelling differences in club and given name', () => {
    expect(links.get(101)?.sofascorePlayerId).toBe(1);
    expect(links.get(102)?.sofascorePlayerId).toBe(2);
    expect(links.get(103)?.sofascorePlayerId).toBe(3); // Vladimir ~ Volodymyr
  });

  it('leaves unknown players and unknown clubs unlinked', () => {
    expect(links.has(104)).toBe(false);
    expect(links.has(105)).toBe(false);
  });

  it('orders appearances and team matches chronologically', () => {
    const l = links.get(101)!;
    expect(l.rows.map((r) => r.match.eventId)).toEqual([1, 2]);
    expect(l.teamMatches.map((m) => m.eventId)).toEqual([1, 2]);
  });

  it('does not use the surname fallback when a squad teammate shares the surname', () => {
    const squad = [{ id: 1, name: 'Vladimir Vanat', teamName: 'Kryvbas Kryvyi Rih' }, { id: 2, name: 'Ivan Vanat', teamName: 'Kryvbas Kryvyi Rih' }];
    expect(linkSofascoreToSquad(MATCHES, squad).size).toBe(0);
  });

  it('skips an ambiguous match', () => {
    const twins = [match(3, T0, [row({ playerId: 7, name: 'Max Smith', teamId: 10 }), row({ playerId: 8, name: 'Max Smith', teamId: 10 })])];
    expect(linkSofascoreToSquad(twins, [{ id: 1, name: 'Max Smith', teamName: 'Zorya Luhansk' }]).size).toBe(0);
  });
});

describe('sofascoreSeasonStats', () => {
  it('averages ratings and sums minutes; players without a rating are omitted', () => {
    const s = sofascoreSeasonStats(linkSofascoreToSquad(MATCHES, SQUAD));
    expect(s.get(101)).toEqual({ rating: 7, matchesPlayed: 2, minutesPlayed: 180 });
    expect(s.has(102)).toBe(false);
  });
});

describe('enrichFormWithSofascore', () => {
  const links = linkSofascoreToSquad(MATCHES, SQUAD);
  const iso = (t: number) => new Date(t * 1000).toISOString();

  it('fills minutes / rating / start from the matching Sofascore match (matched by date, not names)', () => {
    const form = [makeForm({ date: iso(T0 + 3600) }), makeForm({ date: iso(T0 + 7 * day) })];
    const out = enrichFormWithSofascore(form, links.get(101)!);
    expect(out.map((m) => m.rating)).toEqual([6, 8]);
    expect(out.every((m) => m.started && m.minutesPlayed === 90)).toBe(true);
  });

  it('marks an unused substitute as not played, and a player missing from the squad list too', () => {
    const [m] = enrichFormWithSofascore([makeForm({ date: iso(T0 + 7 * day) })], links.get(102)!);
    expect(m).toMatchObject({ minutesPlayed: 0, started: false, rating: null });
    const [m2] = enrichFormWithSofascore([makeForm({ date: iso(T0) })], links.get(102)!);
    expect(m2).toMatchObject({ minutesPlayed: 0, started: false, rating: null }); // not in match 1's list
  });

  it('leaves a match that was never imported untouched', () => {
    const f = makeForm({ date: iso(T0 + 30 * day), rating: null, minutesPlayed: null });
    expect(enrichFormWithSofascore([f], links.get(101)!)).toEqual([f]);
  });
});

describe('mergeSofascoreMatches', () => {
  const m = (eventId: number, seasonId: number, round: number): SofascoreMatch => ({ ...match(eventId, T0, []), seasonId, round });

  it('unions by eventId and lets the primary (database) copy win', () => {
    const out = mergeSofascoreMatches([m(2, 1, 99), m(3, 1, 3)], [m(1, 1, 1), m(2, 1, 2)]);
    expect(out.map((x) => [x.eventId, x.round]).sort()).toEqual([[1, 1], [2, 99], [3, 3]]);
  });

  it('keeps only the newest season, so an old snapshot never mixes into the current one', () => {
    const out = mergeSofascoreMatches([m(5, 2, 1)], [m(1, 1, 1), m(2, 1, 2)]);
    expect(out.map((x) => x.eventId)).toEqual([5]);
  });

  it('works with either side empty', () => {
    expect(mergeSofascoreMatches([], [m(1, 1, 1)])).toHaveLength(1);
    expect(mergeSofascoreMatches([m(1, 1, 1)], [])).toHaveLength(1);
    expect(mergeSofascoreMatches([], [])).toEqual([]);
  });
});
