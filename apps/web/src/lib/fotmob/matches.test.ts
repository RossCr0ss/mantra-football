import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchMatchOdds, fetchMatchCardEvents } from './matches';

const fetchMock = vi.fn();
beforeEach(() => vi.stubGlobal('fetch', fetchMock));
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); fetchMock.mockReset(); });
// A fresh Response per call: a body can be read once, and errors are no longer swallowed by the fetchers.
const respond = (body: unknown, status = 200) => fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status }));

const market = (selections: { name: string; oddsDecimal: string }[]) => ({ odds: { matchfactMarkets: [{ selections }] } });

describe('fetchMatchOdds', () => {
  it('parses 1/X/2 decimal odds from the first market', async () => {
    respond(market([{ name: '1', oddsDecimal: '1.85' }, { name: 'X', oddsDecimal: '3.4' }, { name: '2', oddsDecimal: '4.2' }]));
    expect(await fetchMatchOdds('123')).toEqual({ home: 1.85, draw: 3.4, away: 4.2 });
  });

  it('parses the current shape, odds.resolvedOddsMarket.selections (real response, Dec 2026)', async () => {
    respond({
      persistentKey: 'Bet365_default',
      odds: { resolvedOddsMarket: { selections: [
        { oddsDecimal: '2.70', name: '1', team: 'H' }, { oddsDecimal: '3.50', name: 'X', team: 'D' }, { oddsDecimal: '2.55', name: '2', team: 'A' },
      ], resolvedWinnerIndex: 2 } },
    });
    expect(await fetchMatchOdds('4506500')).toEqual({ home: 2.7, draw: 3.5, away: 2.55 });
  });

  it('throws on an odds object in a format it does not know, instead of answering "no odds"', async () => {
    respond({ odds: { somethingNew: { selections: [] } } });
    await expect(fetchMatchOdds('1')).rejects.toThrow(/unrecognised odds format/);
    respond({ odds: {} });
    expect(await fetchMatchOdds('1')).toBeNull();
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

  it('returns null when FotMob answered and has no odds: no markets, empty id, 404, 204', async () => {
    respond({ odds: null });
    expect(await fetchMatchOdds('1')).toBeNull();
    expect(await fetchMatchOdds('')).toBeNull();
    respond({}, 404);
    expect(await fetchMatchOdds('1')).toBeNull();
    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
    expect(await fetchMatchOdds('1')).toBeNull();
  });

  it('throws when FotMob cannot be read, so a block never looks like "no odds" to the cache', async () => {
    respond({}, 403);
    await expect(fetchMatchOdds('1')).rejects.toThrow('403');
    respond({}, 500);
    await expect(fetchMatchOdds('1')).rejects.toThrow('500');
    fetchMock.mockRejectedValue(new Error('down'));
    await expect(fetchMatchOdds('1')).rejects.toThrow('down');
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

  it('returns [] when the match has no card events (a real answer)', async () => {
    respond({ content: {} });
    expect(await fetchMatchCardEvents('m')).toEqual([]);
    respond({ content: { matchFacts: { events: { events: [{ type: 'Goal', playerId: 1 }] } } } });
    expect(await fetchMatchCardEvents('m')).toEqual([]);
  });

  it('throws when FotMob cannot be read, so a block is never cached as "no cards" for a week', async () => {
    respond({}, 401);
    await expect(fetchMatchCardEvents('m')).rejects.toThrow('401');
    respond({}, 403);
    await expect(fetchMatchCardEvents('m')).rejects.toThrow('403');
    respond({ somethingElse: true });
    await expect(fetchMatchCardEvents('m')).rejects.toThrow('no content');
    fetchMock.mockRejectedValue(new Error('x'));
    await expect(fetchMatchCardEvents('m')).rejects.toThrow('x');
  });
});
