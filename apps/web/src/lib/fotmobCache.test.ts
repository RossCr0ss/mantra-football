import { beforeEach, describe, expect, it, vi } from 'vitest';

const withCache = vi.fn();
vi.mock('./mongoCache', () => ({
  withCache: (...a: unknown[]) => withCache(...a),
  CACHE_TTL: { TEAMS: {}, PLAYERS: {}, RATINGS: {}, ODDS: {}, SEASON: {}, FIXTURES: {}, INJURIES: {}, PLAYER_TEAM: {}, MATCH_CARDS: {} },
}));
vi.mock('./fotmob', () => ({
  fetchLeagueTeams: vi.fn(), fetchTeamPlayers: vi.fn(), fetchTeamPlayerStats: vi.fn(), fetchLeagueRatingStats: vi.fn(),
  fetchLeagueSeasonId: vi.fn(), fetchLeaguePreviousSeasonId: vi.fn(), fetchMatchOdds: vi.fn(), fetchLeagueAllPlayerStats: vi.fn(),
  fetchPlayerRecentMatches: vi.fn(), fetchPlayerRichStats: vi.fn(), fetchPlayerCurrentTeam: vi.fn(), fetchMatchCardEvents: vi.fn(),
  searchFotMobPlayer: vi.fn(), fetchPlayerPrimaryPosition: vi.fn(),
}));

import { getLeagueSeasonIdCached, getLeaguePreviousSeasonIdCached } from './fotmobCache';

beforeEach(() => withCache.mockReset());

describe('season id fallbacks (FotMob www blocked / cache overwritten with null)', () => {
  it('uses the live/cached id when there is one', async () => {
    withCache.mockResolvedValue('99999');
    expect(await getLeagueSeasonIdCached(47)).toBe('99999');
  });

  it('falls back to the id pinned in leagues.ts when the cache holds null or throws', async () => {
    withCache.mockResolvedValue(null);
    expect(await getLeagueSeasonIdCached(441)).toBe('43049');
    withCache.mockRejectedValue(new Error('mongo down'));
    expect(await getLeagueSeasonIdCached(47)).toBe('36781');
    withCache.mockResolvedValue(null);
    expect(await getLeaguePreviousSeasonIdCached(55)).toBe('27044');
  });

  it('stays null for a league with no pinned id', async () => {
    withCache.mockResolvedValue(null);
    expect(await getLeagueSeasonIdCached(87)).toBeNull();
  });
});
