import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/fotmobCache', () => ({ getMatchOddsCached: vi.fn() }));
vi.mock('@/lib/fixturesCache', () => ({ getEspnOddsCached: vi.fn() }));

import { getMatchOddsCached } from '@/lib/fotmobCache';
import { getEspnOddsCached } from '@/lib/fixturesCache';
import { GET } from './route';
import { NextRequest } from 'next/server';

const call = (id: string, query = '') => GET(new NextRequest(`http://x/api/matches/${id}/odds${query}`), { params: { id } });
const ODDS = { home: 1.95, draw: 3.85, away: 3.6 };

beforeEach(() => vi.clearAllMocks());

describe('GET /api/matches/[id]/odds', () => {
  it('rejects a bad id', async () => {
    expect((await call('abc')).status).toBe(400);
  });

  it('asks FotMob for a FotMob match id', async () => {
    vi.mocked(getMatchOddsCached).mockResolvedValue(ODDS);
    expect(await (await call('5795363', '?leagueId=47')).json()).toEqual({ odds: ODDS });
    expect(getMatchOddsCached).toHaveBeenCalledWith('5795363');
    expect(getEspnOddsCached).not.toHaveBeenCalled();
  });

  it('asks ESPN, with the league slug, for an ESPN event id', async () => {
    vi.mocked(getEspnOddsCached).mockResolvedValue(ODDS);
    expect(await (await call('401879203', '?leagueId=47')).json()).toEqual({ odds: ODDS });
    expect(getEspnOddsCached).toHaveBeenCalledWith('eng.1', '401879203');
    expect(getMatchOddsCached).not.toHaveBeenCalled();
  });

  it('falls back to FotMob when the league is unknown or has no ESPN slug (Ukraine)', async () => {
    vi.mocked(getMatchOddsCached).mockResolvedValue(null);
    await call('401879203');
    await call('401879203', '?leagueId=441');
    expect(getMatchOddsCached).toHaveBeenCalledTimes(2);
    expect(getEspnOddsCached).not.toHaveBeenCalled();
  });
});
