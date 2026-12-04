import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchMatchOdds, fetchMatchCardEvents, parseMatchPlayers, fetchMatchPlayers } from './matches';

const fetchMock = vi.fn();
beforeEach(() => vi.stubGlobal('fetch', fetchMock));
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); fetchMock.mockReset(); });
const respond = (body: unknown, status = 200) => fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status }));

const market = (selections: { name: string; oddsDecimal: string }[]) => ({ odds: { matchfactMarkets: [{ selections }] } });

describe('fetchMatchOdds', () => {
  it('parses 1/X/2 decimal odds from the first market', async () => {
    respond(market([{ name: '1', oddsDecimal: '1.85' }, { name: 'X', oddsDecimal: '3.4' }, { name: '2', oddsDecimal: '4.2' }]));
    expect(await fetchMatchOdds('123')).toEqual({ home: 1.85, draw: 3.4, away: 4.2 });
  });

  it('uses the geo params from env (defaults to Ukraine)', async () => {
    respond(market([{ name: '1', oddsDecimal: '2' }]));
    await fetchMatchOdds('1');
    expect(String(fetchMock.mock.calls[0][0])).toContain('ccode3=UKR&bettingProvider=22Bet_Ukraine');

    vi.stubEnv('FOTMOB_CCODE3', 'GBR'); vi.stubEnv('FOTMOB_BETTING_PROVIDER', 'Bet365');
    await fetchMatchOdds('1');
    expect(String(fetchMock.mock.calls[1][0])).toContain('ccode3=GBR&bettingProvider=Bet365');
  });

  it('keeps partial odds and ignores unparsable values', async () => {
    respond(market([{ name: '1', oddsDecimal: 'n/a' }, { name: 'x', oddsDecimal: '3.1' }]));
    expect(await fetchMatchOdds('1')).toEqual({ home: null, draw: 3.1, away: null });
  });

  it('returns null for no markets, empty id, HTTP errors, 204 and network errors', async () => {
    respond({ odds: null });
    expect(await fetchMatchOdds('1')).toBeNull();
    expect(await fetchMatchOdds('')).toBeNull();
    respond({}, 404);
    expect(await fetchMatchOdds('1')).toBeNull();
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    expect(await fetchMatchOdds('1')).toBeNull();
    fetchMock.mockRejectedValue(new Error('down'));
    expect(await fetchMatchOdds('1')).toBeNull();
  });
});

describe('fetchMatchCardEvents', () => {
  it('keeps only valid card events and tolerates alternative player fields', async () => {
    respond({
      content: { matchFacts: { events: { events: [
        { type: 'Goal', playerId: 1 },
        { type: 'Card', card: 'Yellow', playerId: 10, fullName: 'A B', time: 33 },
        { type: 'Card', card: 'YellowRed', player: { id: 11, name: 'C D' }, time: 80 },
        { type: 'Card', card: 'Green', playerId: 12 },
        { type: 'Card', card: 'Red' },
      ] } } },
    });
    expect(await fetchMatchCardEvents('m')).toEqual([
      { playerId: 10, playerName: 'A B', card: 'Yellow', minute: 33 },
      { playerId: 11, playerName: 'C D', card: 'YellowRed', minute: 80 },
    ]);
  });

  it('returns [] when events are missing, HTTP fails, or the request throws', async () => {
    respond({ content: {} });
    expect(await fetchMatchCardEvents('m')).toEqual([]);
    respond({}, 500);
    expect(await fetchMatchCardEvents('m')).toEqual([]);
    fetchMock.mockRejectedValue(new Error('x'));
    expect(await fetchMatchCardEvents('m')).toEqual([]);
  });
});

// Shape of the real matchDetails payload as read by scripts/weights-research/fetch_data.py.
const stat = (key: string, value: number) => ({ key, stat: { value } });
const statsEntry = (o: Record<string, number>) => ({ stats: [{ stats: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, stat(k, v)])) }] });
const details = {
  content: {
    lineup: {
      homeTeam: {
        id: 10,
        starters: [
          { id: 1, performance: { rating: 6.9 } },
          { id: 2, performance: { substitutionEvents: [{ type: 'subOut', time: 79 }] } },   // no stats entry: leaves at 79'
        ],
        subs: [
          { id: 3 },   // came on, has stats
          { id: 4 },   // unused substitute: no stats entry
        ],
      },
      awayTeam: { id: 20, starters: [{ id: 5 }], subs: [] },
    },
    playerStats: {
      '1': statsEntry({ minutes_played: 90, goals: 1, assists: 0 }),
      '3': statsEntry({ minutes_played: 23, assists: 1 }),
      '5': statsEntry({ minutes_played: 90 }),
    },
  },
};

describe('parseMatchPlayers', () => {
  it('reads starters, subs, minutes, goals and assists of both teams', () => {
    const lines = parseMatchPlayers(details);
    const by = (id: number) => lines.find((l) => l.playerId === id)!;
    expect(lines).toHaveLength(5);
    expect(by(1)).toEqual({ playerId: 1, teamId: 10, started: true, minutes: 90, goals: 1, assists: 0 });
    expect(by(3)).toMatchObject({ teamId: 10, started: false, minutes: 23, assists: 1 });
    expect(by(5)).toMatchObject({ teamId: 20, started: true, minutes: 90 });
  });

  it('credits a starter without a stats entry with his substitution time, an unused sub with 0 minutes', () => {
    const lines = parseMatchPlayers(details);
    expect(lines.find((l) => l.playerId === 2)!.minutes).toBe(79);
    expect(lines.find((l) => l.playerId === 4)).toMatchObject({ started: false, minutes: 0 });
  });

  it('returns [] when the payload has no lineup or is malformed', () => {
    expect(parseMatchPlayers({ content: {} })).toEqual([]);
    expect(parseMatchPlayers(null)).toEqual([]);
    expect(parseMatchPlayers({ content: { lineup: { homeTeam: { id: 1, starters: 'x' } } } })).toEqual([]);
  });
});

describe('fetchMatchPlayers', () => {
  it('parses a successful response', async () => {
    respond(details);
    expect(await fetchMatchPlayers('1')).toHaveLength(5);
  });

  it('throws on an HTTP error so the failure is never cached as an empty match', async () => {
    respond({}, 401);
    await expect(fetchMatchPlayers('1')).rejects.toThrow(/401/);
  });
});
