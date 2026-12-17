import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatchCardEvent } from '@/lib/fotmob';

vi.mock('@/lib/fixturesCache', () => ({ getLeagueFixturesCached: vi.fn() }));
vi.mock('@/lib/fotmobCache', () => ({ getMatchCardEventsCached: vi.fn() }));
vi.mock('@/lib/uplCache', () => ({ getUplSuspensionsCached: vi.fn() }));
vi.mock('@/lib/sofascoreStore', () => ({ usesSofascore: vi.fn(), getSofascoreMatches: vi.fn(), getSofascoreAvailability: vi.fn() }));

import { getLeagueFixturesCached } from '@/lib/fixturesCache';
import { getMatchCardEventsCached } from '@/lib/fotmobCache';
import { getUplSuspensionsCached } from '@/lib/uplCache';
import { getSofascoreAvailability, getSofascoreMatches, usesSofascore } from '@/lib/sofascoreStore';
import type { SofascoreAvailability, SofascoreMatch } from '@/lib/sofascore';
import { getLeagueSuspensionInfo, addOfficialBans, addSofascoreSuspensions, getSquadSuspensionInfo, type PlayerSuspensionInfo } from './suspensionCheck';
import { makeMatch } from './testUtils';

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
const card = (playerId: number, c: MatchCardEvent['card']): MatchCardEvent => ({ playerId, playerName: `P${playerId}`, card: c, minute: 50 });

function setup(matches: ReturnType<typeof makeMatch>[], cards: Record<string, MatchCardEvent[]>) {
  vi.mocked(getLeagueFixturesCached).mockResolvedValue({ matches } as never);
  vi.mocked(getMatchCardEventsCached).mockImplementation(async (id: string) => cards[id] ?? []);
}

beforeEach(() => { vi.clearAllMocks(); vi.mocked(usesSofascore).mockReturnValue(false); });

describe('getLeagueSuspensionInfo', () => {
  it('flags a red card in a recent match and counts only finished matches', async () => {
    setup(
      [
        makeMatch({ matchId: 'a', homeId: 1, awayId: 2, finished: true, date: daysAgo(3) }),
        makeMatch({ matchId: 'future', homeId: 1, awayId: 2, finished: false, date: daysAgo(-3) }),
      ],
      { a: [card(10, 'Red')], future: [card(10, 'Yellow')] },
    );
    const info = await getLeagueSuspensionInfo(47);
    expect(info.get(10)).toMatchObject({ redCardLastMatch: true, seasonYellowCards: 0 });
    expect(getMatchCardEventsCached).toHaveBeenCalledTimes(1);
  });

  it('skips a match whose cards cannot be read instead of failing the whole league', async () => {
    setup(
      [
        makeMatch({ matchId: 'ok', homeId: 1, awayId: 2, finished: true, date: daysAgo(3) }),
        makeMatch({ matchId: 'blocked', homeId: 1, awayId: 2, finished: true, date: daysAgo(5) }),
      ],
      { ok: [card(10, 'Yellow')] },
    );
    vi.mocked(getMatchCardEventsCached).mockImplementation(async (id: string) => {
      if (id === 'blocked') throw new Error('FotMob matchDetails: HTTP 403');
      return id === 'ok' ? [card(10, 'Yellow')] : [];
    });
    const info = await getLeagueSuspensionInfo(47);
    expect(info.get(10)?.seasonYellowCards).toBe(1);
  });

  it('treats a second yellow as a sending-off, but not outside the ~12 day window', async () => {
    setup(
      [
        makeMatch({ matchId: 'a', homeId: 1, awayId: 2, finished: true, date: daysAgo(2) }),
        makeMatch({ matchId: 'old', homeId: 1, awayId: 2, finished: true, date: daysAgo(30) }),
      ],
      { a: [card(10, 'YellowRed')], old: [card(11, 'Red')] },
    );
    const info = await getLeagueSuspensionInfo(47);
    expect(info.get(10)?.redCardLastMatch).toBe(true);
    expect(info.get(11)?.redCardLastMatch).toBe(false);
  });

  it('accumulates season yellows across matches and tracks the last carded match date', async () => {
    const d1 = daysAgo(40), d2 = daysAgo(20), d3 = daysAgo(5);
    setup(
      [
        makeMatch({ matchId: 'm3', homeId: 1, awayId: 2, finished: true, date: d3 }),   // deliberately unsorted
        makeMatch({ matchId: 'm1', homeId: 1, awayId: 2, finished: true, date: d1 }),
        makeMatch({ matchId: 'm2', homeId: 1, awayId: 2, finished: true, date: d2 }),
      ],
      { m1: [card(10, 'Yellow')], m2: [card(10, 'Yellow')], m3: [card(10, 'Yellow')] },
    );
    const e = (await getLeagueSuspensionInfo(47)).get(10)!;
    expect(e.seasonYellowCards).toBe(3);
    expect(e.lastCardedMatchDate).toBe(d3);
  });

  it('a red followed by a later carded match no longer counts as "last match"', async () => {
    setup(
      [
        makeMatch({ matchId: 'r', homeId: 1, awayId: 2, finished: true, date: daysAgo(8) }),
        makeMatch({ matchId: 'y', homeId: 1, awayId: 2, finished: true, date: daysAgo(1) }),
      ],
      { r: [card(10, 'Red')], y: [card(10, 'Yellow')] },
    );
    expect((await getLeagueSuspensionInfo(47)).get(10)?.redCardLastMatch).toBe(false);
  });

  it('returns an empty map when nobody was carded', async () => {
    setup([makeMatch({ matchId: 'a', homeId: 1, awayId: 2, finished: true })], {});
    expect((await getLeagueSuspensionInfo(47)).size).toBe(0);
  });
});

describe('addOfficialBans', () => {
  const squad = [
    { id: 1, name: 'Vladyslav Babohlo', teamName: 'Karpaty Lviv' },
    { id: 2, name: 'Ihor Perduta', teamName: 'Zorya Luhansk' },
  ];
  const ban = { name: 'Babohlo Vladyslav', birthDate: '14.11.1998', club: 'Karpaty', competition: 'UPL', matches: 2 };

  it('flags listed players and gives every squad player an entry (so a lapsed ban can be cleared)', async () => {
    vi.mocked(getUplSuspensionsCached).mockResolvedValue([ban]);
    const out = await addOfficialBans(441, new Map(), squad);
    expect(out.get(1)?.officialBan).toEqual({ matches: 2 });
    expect(out.get(2)).toEqual({ redCardLastMatch: false, seasonYellowCards: 0, lastCardedMatchDate: null });
  });

  it('keeps the card-based data of a listed player', async () => {
    vi.mocked(getUplSuspensionsCached).mockResolvedValue([ban]);
    const cards = new Map([[1, { redCardLastMatch: false, seasonYellowCards: 3, lastCardedMatchDate: 'd' }]]);
    expect((await addOfficialBans(441, cards, squad)).get(1)).toMatchObject({ seasonYellowCards: 3, officialBan: { matches: 2 } });
  });

  it('does nothing for leagues without an official source', async () => {
    const info = new Map();
    expect(await addOfficialBans(47, info, squad)).toBe(info);
    expect(getUplSuspensionsCached).not.toHaveBeenCalled();
  });

  it('falls back to card data when upl.ua is unreachable and nothing is cached', async () => {
    vi.mocked(getUplSuspensionsCached).mockRejectedValue(new Error('down'));
    const info = new Map();
    expect(await addOfficialBans(441, info, squad)).toBe(info);
  });
});

describe('addSofascoreSuspensions', () => {
  const NOW = Date.UTC(2026, 11, 17, 12);
  const squad = [
    { id: 1, name: 'Anderson Jordan', teamName: 'Zorya Luhansk' },
    { id: 2, name: 'Ihor Perduta', teamName: 'Zorya Luhansk' },
    { id: 3, name: 'Healthy Guy', teamName: 'Zorya Luhansk' },
  ];
  const row = (playerId: number, name: string) => ({ playerId, name, teamId: 10, position: 'M', birthDate: null, started: true, minutes: 90, rating: 7, goals: 0, assists: 0 });
  const match = (eventId: number, daysAgoN: number, cards: SofascoreMatch['cards']): SofascoreMatch => ({
    leagueId: 441, eventId, seasonId: 1, round: eventId, startTimestamp: (NOW - daysAgoN * 86_400_000) / 1000,
    home: { id: 10, name: 'Zoria Luhansk' }, away: { id: 20, name: 'Other FC' }, homeScore: 1, awayScore: 0,
    players: [row(11, 'Anderson Jordan'), row(12, 'Ihor Perduta'), row(13, 'Healthy Guy')], cards,
  });
  const availability = (missing: SofascoreAvailability['teams'][number]['missing']): SofascoreAvailability => ({
    leagueId: 441, fetchedAt: '2026-12-16T10:00:00.000Z', teams: [{ teamId: 10, teamName: 'Zoria Luhansk', eventId: 5, startTimestamp: 1, missing }],
  });
  const absence = (playerId: number, name: string, over: object = {}) => ({ playerId, name, position: 'M', status: 'missing' as const, reason: 13, kind: 'suspension' as const, description: 'red_card_suspension', expectedEnd: '2026-12-21', ...over });

  beforeEach(() => vi.mocked(usesSofascore).mockReturnValue(true));

  it('returns the info untouched for leagues without Sofascore or an empty squad', async () => {
    vi.mocked(usesSofascore).mockReturnValue(false);
    const info = new Map<number, PlayerSuspensionInfo>();
    expect(await addSofascoreSuspensions(47, info, squad, NOW)).toBe(info);
    vi.mocked(usesSofascore).mockReturnValue(true);
    expect(await addSofascoreSuspensions(441, info, [], NOW)).toBe(info);
  });

  it('adds the cards of imported matches when FotMob knows nothing (its match events are unreachable)', async () => {
    vi.mocked(getSofascoreMatches).mockResolvedValue([match(1, 20, [{ playerId: 11, teamId: 10, card: 'yellow', minute: 9 }]), match(2, 3, [{ playerId: 11, teamId: 10, card: 'yellow', minute: 40 }, { playerId: 12, teamId: 10, card: 'red', minute: 88 }])]);
    vi.mocked(getSofascoreAvailability).mockResolvedValue(null);
    const out = await addSofascoreSuspensions(441, new Map(), squad, NOW);
    expect(out.get(1)).toMatchObject({ seasonYellowCards: 2, redCardLastMatch: false });
    expect(out.get(2)).toMatchObject({ redCardLastMatch: true });
    expect(out.has(3)).toBe(false); // nothing known, no absence data → no entry
  });

  it('never lowers what FotMob already counted (larger yellow count, red in either source)', async () => {
    vi.mocked(getSofascoreMatches).mockResolvedValue([match(1, 3, [{ playerId: 11, teamId: 10, card: 'yellow', minute: 9 }])]);
    vi.mocked(getSofascoreAvailability).mockResolvedValue(null);
    const fotmob = new Map([[1, { redCardLastMatch: true, seasonYellowCards: 4, lastCardedMatchDate: '2026-12-10T00:00:00.000Z' }]]);
    expect((await addSofascoreSuspensions(441, fotmob, squad, NOW)).get(1)).toMatchObject({ seasonYellowCards: 4, redCardLastMatch: true });
  });

  it('flags a player Sofascore lists as suspended for the next match, and gives every squad player an entry once absence data exists', async () => {
    vi.mocked(getSofascoreMatches).mockResolvedValue([]);
    vi.mocked(getSofascoreAvailability).mockResolvedValue(availability([absence(12, 'Ihor Perduta')]));
    const out = await addSofascoreSuspensions(441, new Map(), squad, NOW);
    expect(out.get(2)?.nextMatchBan).toEqual({ reason: 'Red card suspension', until: '2026-12-21' });
    expect(out.get(1)).toEqual({ redCardLastMatch: false, seasonYellowCards: 0, lastCardedMatchDate: null }); // so a lapsed ban can be cleared
    expect(out.get(3)?.nextMatchBan).toBeUndefined();
  });

  it('does not treat injuries, doubtful players or national-team duty as suspensions', async () => {
    vi.mocked(getSofascoreMatches).mockResolvedValue([]);
    vi.mocked(getSofascoreAvailability).mockResolvedValue(availability([
      absence(11, 'Anderson Jordan', { reason: 1, kind: 'injury', description: 'Knee Injury' }),
      absence(12, 'Ihor Perduta', { status: 'doubtful' }),
      absence(13, 'Healthy Guy', { reason: 4, kind: 'other', description: 'national_team' }),
    ]));
    const out = await addSofascoreSuspensions(441, new Map(), squad, NOW);
    expect([1, 2, 3].map((id) => out.get(id)?.nextMatchBan)).toEqual([undefined, undefined, undefined]);
  });

  it('gives no entries when the league has no absence data at all (Ukraine) — nobody is "cleared" by silence', async () => {
    vi.mocked(getSofascoreMatches).mockResolvedValue([]);
    vi.mocked(getSofascoreAvailability).mockResolvedValue(availability([]));
    expect((await addSofascoreSuspensions(441, new Map(), squad, NOW)).size).toBe(0);
  });

  it('falls back to the unchanged info when Sofascore data cannot be read', async () => {
    vi.mocked(getSofascoreMatches).mockRejectedValue(new Error('db down'));
    vi.mocked(getSofascoreAvailability).mockResolvedValue(null);
    const info = new Map<number, PlayerSuspensionInfo>();
    expect(await addSofascoreSuspensions(441, info, squad, NOW)).toBe(info);
  });
});

describe('getSquadSuspensionInfo', () => {
  it('survives every layer failing and still answers', async () => {
    vi.mocked(getLeagueFixturesCached).mockRejectedValue(new Error('no fixtures'));
    vi.mocked(usesSofascore).mockReturnValue(true);
    vi.mocked(getSofascoreMatches).mockRejectedValue(new Error('x'));
    vi.mocked(getSofascoreAvailability).mockRejectedValue(new Error('x'));
    vi.mocked(getUplSuspensionsCached).mockRejectedValue(new Error('x'));
    expect((await getSquadSuspensionInfo(441, [{ id: 1, name: 'A B', teamName: 'T' }])).size).toBe(0);
  });
});
