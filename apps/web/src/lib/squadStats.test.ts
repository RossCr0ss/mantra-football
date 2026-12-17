import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlayerSeasonStats } from '@/lib/fotmob';

vi.mock('@/lib/fotmobCache', () => ({
  getLeagueTeamsCached: vi.fn(),
  getTeamPlayerStatsCached: vi.fn(),
  getLeagueRatingStatsCached: vi.fn(),
  getLeagueSeasonIdCached: vi.fn(),
  getLeaguePreviousSeasonIdCached: vi.fn(),
  getLeagueAllPlayerStatsCached: vi.fn(),
}));

vi.mock('@/lib/sofascoreStore', () => ({
  usesSofascoreRatings: vi.fn(),
  getSofascoreSeasonStats: vi.fn(),
}));

import * as cache from '@/lib/fotmobCache';
import { getSofascoreSeasonStats, usesSofascoreRatings } from '@/lib/sofascoreStore';
import { getSquadSeasonStats, getSquadPriorSeasonStats } from './squadStats';
import { makePlayer } from './testUtils';

const m = vi.mocked(cache);
const stats = (o: Partial<PlayerSeasonStats>) => ({ playerId: 1, rating: 6.5, goals: 1, ...o }) as PlayerSeasonStats;

beforeEach(() => vi.resetAllMocks());

describe('getSquadSeasonStats', () => {
  it('returns an empty map for an empty squad without hitting the cache', async () => {
    expect((await getSquadSeasonStats(47, [])).size).toBe(0);
    expect(m.getLeagueTeamsCached).not.toHaveBeenCalled();
  });

  it('merges team stats ← rating.json ← CDN stats, ignoring null CDN values', async () => {
    m.getLeagueTeamsCached.mockResolvedValue([]);
    m.getTeamPlayerStatsCached.mockResolvedValue(new Map([[1, stats({ goals: 1 })]]));
    m.getLeagueSeasonIdCached.mockResolvedValue('22889');
    m.getLeagueRatingStatsCached.mockResolvedValue(new Map([[1, { leagueRank: 3, matchesPlayed: 10, minutesPlayed: 800, rating: 7 }]]));
    m.getLeagueAllPlayerStatsCached.mockResolvedValue(new Map([[1, { goals: 5, assists: null as unknown as number, tackles: 12 }]]));

    const res = await getSquadSeasonStats(47, [makePlayer({ id: 1, teamId: 9 })]);
    expect(res.get(1)).toMatchObject({ leagueRank: 3, matchesPlayed: 10, minutesPlayed: 800, goals: 5, tackles: 12, rating: 7 });
    expect(res.get(1)?.assists).toBeUndefined();
  });

  it('still builds entries from the CDN when the team endpoint gives nothing (FotMob www answering 401)', async () => {
    m.getLeagueTeamsCached.mockResolvedValue([]);
    m.getTeamPlayerStatsCached.mockResolvedValue(new Map());
    m.getLeagueSeasonIdCached.mockResolvedValue('22889');
    m.getLeagueRatingStatsCached.mockResolvedValue(new Map([
      [1, { leagueRank: 2, matchesPlayed: 12, minutesPlayed: 1000, rating: 7.4 }],
      [99, { leagueRank: 9, matchesPlayed: 5, minutesPlayed: 400, rating: 6.1 }], // not in the squad
    ]));
    m.getLeagueAllPlayerStatsCached.mockResolvedValue(new Map([[1, { goals: 4 }]]));

    const res = await getSquadSeasonStats(47, [makePlayer({ id: 1, teamId: 9 })]);
    expect(res.get(1)).toMatchObject({ rating: 7.4, matchesPlayed: 12, minutesPlayed: 1000, goals: 4 });
    expect(res.has(99)).toBe(false);
  });

  it('keeps the team-endpoint rating when rating.json has none for the player', async () => {
    m.getLeagueTeamsCached.mockResolvedValue([]);
    m.getTeamPlayerStatsCached.mockResolvedValue(new Map([[1, stats({ rating: 6.5 })]]));
    m.getLeagueSeasonIdCached.mockResolvedValue('22889');
    m.getLeagueRatingStatsCached.mockResolvedValue(new Map([[1, { leagueRank: 3, matchesPlayed: 10, minutesPlayed: 800, rating: null }]]));
    m.getLeagueAllPlayerStatsCached.mockResolvedValue(new Map());
    expect((await getSquadSeasonStats(47, [makePlayer({ id: 1, teamId: 9 })])).get(1)?.rating).toBe(6.5);
  });

  it('survives a failing teams lookup', async () => {
    m.getLeagueTeamsCached.mockRejectedValue(new Error('boom'));
    m.getTeamPlayerStatsCached.mockResolvedValue(new Map());
    m.getLeagueSeasonIdCached.mockResolvedValue(null);
    await expect(getSquadSeasonStats(47, [makePlayer({ id: 1, teamId: 9 })])).resolves.toBeInstanceOf(Map);
  });
});

describe('getSquadSeasonStats — Sofascore ratings (Ukraine)', () => {
  const sofa = (rating: number) => ({ rating, matchesPlayed: 10, minutesPlayed: 800 });

  it('gives a rating to squad players FotMob has no entry for (only goals.json is reachable there)', async () => {
    m.getLeagueTeamsCached.mockResolvedValue([]);
    m.getTeamPlayerStatsCached.mockResolvedValue(new Map());
    m.getLeagueSeasonIdCached.mockResolvedValue('43049');
    m.getLeagueRatingStatsCached.mockResolvedValue(new Map());
    m.getLeagueAllPlayerStatsCached.mockResolvedValue(new Map([[1, { goals: 3 }]])); // the scorer only
    vi.mocked(usesSofascoreRatings).mockReturnValue(true);
    vi.mocked(getSofascoreSeasonStats).mockResolvedValue(new Map([[1, sofa(7.2)], [2, sofa(6.8)], [99, sofa(9)]]));

    const res = await getSquadSeasonStats(441, [makePlayer({ id: 1, teamId: 9 }), makePlayer({ id: 2, teamId: 9 })]);
    expect(res.get(1)).toMatchObject({ rating: 7.2, goals: 3, matchesPlayed: 10, minutesPlayed: 800 });
    expect(res.get(2)).toMatchObject({ rating: 6.8, goals: 0, matchesPlayed: 10, minutesPlayed: 800 }); // defender, no goals
    expect(res.has(99)).toBe(false);                                                                     // not in the squad
  });

  it('does not touch ratings of leagues that keep FotMob ratings', async () => {
    m.getLeagueTeamsCached.mockResolvedValue([]);
    m.getTeamPlayerStatsCached.mockResolvedValue(new Map([[1, stats({ rating: 6.5 })]]));
    m.getLeagueSeasonIdCached.mockResolvedValue(null);
    vi.mocked(usesSofascoreRatings).mockReturnValue(false);
    expect((await getSquadSeasonStats(47, [makePlayer({ id: 1, teamId: 9 })])).get(1)?.rating).toBe(6.5);
    expect(getSofascoreSeasonStats).not.toHaveBeenCalled();
  });
});

describe('getSquadSeasonStats — failing team stats', () => {
  it('still answers from the other sources when a team\'s stats cannot be read', async () => {
    m.getLeagueTeamsCached.mockResolvedValue([]);
    m.getTeamPlayerStatsCached.mockRejectedValue(new Error('FotMob teams error: 403'));
    m.getLeagueSeasonIdCached.mockResolvedValue('22889');
    m.getLeagueRatingStatsCached.mockResolvedValue(new Map([[1, { leagueRank: 2, matchesPlayed: 12, minutesPlayed: 1000, rating: 7.4 }]]));
    m.getLeagueAllPlayerStatsCached.mockResolvedValue(new Map());
    const res = await getSquadSeasonStats(47, [makePlayer({ id: 1, teamId: 9 })]);
    expect(res.get(1)?.rating).toBe(7.4);
  });
});

describe('getSquadPriorSeasonStats', () => {
  it('returns empty when no previous season exists', async () => {
    m.getLeaguePreviousSeasonIdCached.mockResolvedValue(null);
    expect((await getSquadPriorSeasonStats(47, [makePlayer({ id: 1 })])).size).toBe(0);
  });

  it('keeps only squad players and estimates matchesPlayed from minutes when rating.json lacks the player', async () => {
    m.getLeaguePreviousSeasonIdCached.mockResolvedValue('21000');
    m.getLeagueRatingStatsCached.mockResolvedValue(new Map([[2, { leagueRank: 1, matchesPlayed: 30, minutesPlayed: 2700, rating: 7.1 }]]));
    m.getLeagueAllPlayerStatsCached.mockResolvedValue(new Map<number, Partial<PlayerSeasonStats>>([
      [1, { minutesPlayed: 990, tackles: 20 }],
      [2, { goals: 4 }],
      [99, { goals: 9 }],
    ]));
    const res = await getSquadPriorSeasonStats(47, [makePlayer({ id: 1 }), makePlayer({ id: 2 })]);
    expect(res.has(99)).toBe(false);
    expect(res.get(1)?.matchesPlayed).toBe(11);      // round(990/90)
    expect(res.get(2)).toMatchObject({ matchesPlayed: 30, rating: 7.1, goals: 4 });
  });
});
