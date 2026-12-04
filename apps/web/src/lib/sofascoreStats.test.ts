import { describe, expect, it } from 'vitest';
import type { SofascoreMatch, SofascorePlayerRow } from './sofascore';
import { formFromSofascore, linkSofascoreToSquad, mergeSofascoreMatches, sofascoreSeasonStats } from './sofascoreStats';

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

describe('formFromSofascore', () => {
  const links = linkSofascoreToSquad(MATCHES, SQUAD);

  it("builds the player's recent matches from Sofascore alone, oldest first, from the player's side", () => {
    const f = formFromSofascore(links.get(101)!, 441);
    expect(f.map((m) => m.matchId)).toEqual(['1', '2']);
    expect(f[0]).toMatchObject({
      opponentName: 'FC Kryvbas Kryvyi Rih', isHome: true, result: 'W', goalsFor: 1, goalsAgainst: 0,
      minutesPlayed: 90, rating: 6, started: true, leagueId: 441,
    });
    expect(f.map((m) => m.rating)).toEqual([6, 8]);
  });

  it('keeps only the last 5, and flips score/opponent for an away player', () => {
    const f = formFromSofascore(links.get(103)!, 441);
    expect(f).toHaveLength(2); // the team played both matches; he is only in the first squad list
    expect(f[0]).toMatchObject({ isHome: false, result: 'L', goalsFor: 0, goalsAgainst: 1, opponentName: 'Zoria Luhansk', rating: 7.4 });
    expect(f[1]).toMatchObject({ minutesPlayed: 0, started: false, rating: null });
    const many = Array.from({ length: 8 }, (_, i) => match(10 + i, T0 + i * day, [row({ playerId: 1, name: 'Anderson Jordan', teamId: 10 })]));
    const l = linkSofascoreToSquad(many, [SQUAD[0]]).get(101)!;
    expect(formFromSofascore(l, 441).map((m) => m.matchId)).toEqual(['13', '14', '15', '16', '17']);
  });

  it('leaves ratings out for leagues whose ratings come from FotMob (withRatings = false), keeping minutes and starts', () => {
    const f = formFromSofascore(links.get(101)!, 47, false);
    expect(f.map((m) => m.rating)).toEqual([null, null]);
    expect(f.map((m) => [m.minutesPlayed, m.started])).toEqual([[90, true], [90, true]]);
  });

  it('counts a match where the player is not in the squad list (or an unused sub) as not played', () => {
    const f = formFromSofascore(links.get(102)!, 441);
    expect(f).toHaveLength(2);
    expect(f.every((m) => m.minutesPlayed === 0 && !m.started && m.rating === null)).toBe(true);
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
