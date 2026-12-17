import { beforeEach, describe, expect, it, vi } from 'vitest';

const overrides: Record<string, unknown>[] = [];
let squadPlayer: Record<string, unknown> | null = null;

vi.mock('./mongodb', () => ({
  getDb: async () => ({
    collection: (name: string) => ({
      findOne: async (f: { playerId?: number }) =>
        name === 'player_injuries'
          ? overrides.find((o) => o.playerId === f.playerId) ?? null
          : squadPlayer ? { players: [squadPlayer] } : null,
      find: (f: { playerId: { $in: number[] } }) => ({
        toArray: async () => overrides.filter((o) => f.playerId.$in.includes(o.playerId as number)),
      }),
    }),
  }),
}));
vi.mock('./mongoCache', () => ({ deleteCache: vi.fn() }));
vi.mock('./fotmobCache', () => ({ getTeamPlayersCached: vi.fn() }));
vi.mock('./sofascoreStore', () => ({ usesSofascore: vi.fn(() => true), getSofascoreAvailability: vi.fn() }));

import { getTeamPlayersCached } from './fotmobCache';
import { getSofascoreAvailability } from './sofascoreStore';
import type { SofascoreAbsence, SofascoreAvailability } from './sofascore';
import { getPlayerInjury, getPlayerInjuriesBatch, fetchPlayerInjuryFresh } from './injuries';

const team = vi.mocked(getTeamPlayersCached);
const fm = (id: number, injured: boolean) => ({ id, injured }) as never;

beforeEach(() => {
  overrides.length = 0; squadPlayer = null; vi.clearAllMocks();
});

describe('getPlayerInjury', () => {
  it('prefers a manual override over live FotMob data', async () => {
    overrides.push({ playerId: 1, name: 'Hamstring', expectedReturnDate: '2026-11-01', lastUpdated: 'x' });
    squadPlayer = { teamId: 9, teamName: 'T' };
    team.mockResolvedValue([fm(1, false)]);
    expect(await getPlayerInjury(1)).toMatchObject({ name: 'Hamstring', expectedReturnDate: '2026-11-01', overridden: true });
    expect(team).not.toHaveBeenCalled();
  });

  it('a "cleared" override suppresses a live injury', async () => {
    overrides.push({ playerId: 1, cleared: true, lastUpdated: 'L' });
    squadPlayer = { teamId: 9, teamName: 'T' };
    team.mockResolvedValue([fm(1, true)]);
    expect(await getPlayerInjury(1)).toMatchObject({ name: 'Manually healed', cleared: true, overridden: true, lastUpdated: 'L' });
  });

  it('falls back to live team data (injured flag) and returns null when healthy or unknown', async () => {
    squadPlayer = { teamId: 9, teamName: 'T' };
    team.mockResolvedValue([fm(1, true), fm(2, false)]);
    expect(await getPlayerInjury(1)).toMatchObject({ name: 'Injured' });
    expect(await getPlayerInjury(2)).toBeNull();
    expect(await getPlayerInjury(3)).toBeNull();      // not in team list
    squadPlayer = null;
    expect(await getPlayerInjury(1)).toBeNull();      // not in any squad
  });

  it('treats a failing team fetch as "no injury"', async () => {
    squadPlayer = { teamId: 9, teamName: 'T' };
    team.mockRejectedValue(new Error('down'));
    expect(await getPlayerInjury(1)).toBeNull();
  });
});

describe('getPlayerInjuriesBatch', () => {
  it('returns {} for no players', async () => {
    expect(await getPlayerInjuriesBatch([])).toEqual({});
  });

  it('applies overrides, fetches each team once and skips teams whose players all have overrides', async () => {
    overrides.push({ playerId: 1, name: 'Knee' }, { playerId: 4, cleared: true });
    team.mockImplementation(async (teamId: number) => (teamId === 10 ? [fm(2, true), fm(3, false)] : []));

    const r = await getPlayerInjuriesBatch([
      { id: 1, teamId: 10, teamName: 'A' },
      { id: 2, teamId: 10, teamName: 'A' },
      { id: 3, teamId: 10, teamName: 'A' },
      { id: 4, teamId: 20, teamName: 'B' },
    ]);

    expect(r[1]).toMatchObject({ name: 'Knee', overridden: true });
    expect(r[2]).toMatchObject({ name: 'Injured' });
    expect(r[3]).toBeNull();
    expect(r[4]).toMatchObject({ cleared: true });
    expect(team).toHaveBeenCalledTimes(1);          // team 20 skipped: its only player has an override
    expect(team).toHaveBeenCalledWith(10, 'A');
  });

  it('a failing team fetch yields nulls instead of throwing', async () => {
    team.mockRejectedValue(new Error('down'));
    const r = await getPlayerInjuriesBatch([{ id: 1, teamId: 10, teamName: 'A' }]);
    expect(r[1]).toBeNull();
  });
});

describe('fetchPlayerInjuryFresh', () => {
  it('ignores overrides and reads live data', async () => {
    overrides.push({ playerId: 1, cleared: true });
    squadPlayer = { teamId: 9, teamName: 'T' };
    team.mockResolvedValue([fm(1, true)]);
    expect(await fetchPlayerInjuryFresh(1)).toMatchObject({ name: 'Injured' });
  });
});

describe('getPlayerInjuriesBatch — Sofascore absences', () => {
  const absence = (over: Partial<SofascoreAbsence> & { playerId: number; name: string }): SofascoreAbsence => ({
    position: 'D', status: 'missing', reason: 1, kind: 'injury', description: 'Hamstring Injury', expectedEnd: '2026-12-20', ...over,
  });
  const snapshot = (missing: SofascoreAbsence[]): SofascoreAvailability => ({
    leagueId: 47, fetchedAt: '2026-12-16T10:00:00.000Z', teams: [{ teamId: 1, teamName: 'Hull City', eventId: 1, startTimestamp: 1, missing }],
  });
  const squad = [
    { id: 1, name: 'Matt Targett', teamId: 9, teamName: 'Hull City' },
    { id: 2, name: 'Tim Iroegbunam', teamId: 9, teamName: 'Hull City' },
    { id: 3, name: 'Healthy Guy', teamId: 9, teamName: 'Hull City' },
  ];
  beforeEach(() => { team.mockResolvedValue([fm(1, false), fm(2, false), fm(3, true)]); });

  it('turns a listed injury into injury info with its name and expected return, ahead of the FotMob flag', async () => {
    vi.mocked(getSofascoreAvailability).mockResolvedValue(snapshot([
      absence({ playerId: 11, name: 'Matt Targett' }),
      absence({ playerId: 13, name: 'Healthy Guy', description: 'Illness', expectedEnd: null }),
    ]));
    const r = await getPlayerInjuriesBatch(squad, { leagueId: 47 });
    expect(r[1]).toEqual({ name: 'Hamstring Injury', expectedReturn: '20 Dec 2026', expectedReturnDate: '2026-12-20', lastUpdated: '2026-12-16T10:00:00.000Z' });
    expect(r[3]).toMatchObject({ name: 'Illness', expectedReturn: null, expectedReturnDate: null }); // richer than FotMob's bare "Injured"
    expect(r[2]).toBeNull();
  });

  it('keeps national-team duty as unavailable, but leaves suspensions and doubtful players out of the injury list', async () => {
    vi.mocked(getSofascoreAvailability).mockResolvedValue(snapshot([
      absence({ playerId: 11, name: 'Matt Targett', reason: 4, kind: 'other', description: 'national_team' }),
      absence({ playerId: 12, name: 'Tim Iroegbunam', reason: 13, kind: 'suspension', description: 'red_card_suspension' }),
      absence({ playerId: 13, name: 'Healthy Guy', status: 'doubtful' }),
    ]));
    const r = await getPlayerInjuriesBatch(squad, { leagueId: 47 });
    expect(r[1]?.name).toBe('National team');
    expect(r[2]).toBeNull();
    expect(r[3]).toMatchObject({ name: 'Injured' }); // FotMob's flag still applies — doubtful does not clear it
  });

  it('a manual override still wins over Sofascore', async () => {
    overrides.push({ playerId: 1, cleared: true, lastUpdated: 'L' });
    vi.mocked(getSofascoreAvailability).mockResolvedValue(snapshot([absence({ playerId: 11, name: 'Matt Targett' })]));
    expect((await getPlayerInjuriesBatch(squad, { leagueId: 47 }))[1]).toMatchObject({ cleared: true });
  });

  it('ignores Sofascore without a leagueId, without a snapshot, or when reading it fails', async () => {
    vi.mocked(getSofascoreAvailability).mockResolvedValue(snapshot([absence({ playerId: 11, name: 'Matt Targett' })]));
    expect((await getPlayerInjuriesBatch(squad))[1]).toBeNull();
    vi.mocked(getSofascoreAvailability).mockResolvedValue(null);
    expect((await getPlayerInjuriesBatch(squad, { leagueId: 47 }))[1]).toBeNull();
    vi.mocked(getSofascoreAvailability).mockRejectedValue(new Error('db'));
    expect((await getPlayerInjuriesBatch(squad, { leagueId: 47 }))[3]).toMatchObject({ name: 'Injured' });
  });
});
