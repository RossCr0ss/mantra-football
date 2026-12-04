import { describe, expect, it } from 'vitest';
import fixture from './__fixtures__/sofascore-event-16413008.json';
import { syncSofascore, SOFASCORE_API } from './sofascoreSync';

const finished = (id: number) => ({ ...fixture.event, id });
const notStarted = { id: 999, status: { type: 'notstarted' }, season: { id: 1 } };
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

interface Setup { known?: number[]; rounds?: Record<number, unknown[]>; blockLineups?: boolean; blockAll?: boolean; lastRound?: number }

function setup({ known = [], rounds = {}, blockLineups = false, blockAll = false, lastRound = Infinity }: Setup) {
  const posted: { id: number }[][] = [];
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push(url);
    if (url === '/api/leagues/441/sofascore' && !init) return json({ eventIds: known });
    if (url === '/api/leagues/441/sofascore' && init?.method === 'POST') {
      posted.push((JSON.parse(init.body as string) as { matches: { eventId: number }[] }).matches.map((m) => ({ id: m.eventId })));
      return json({ saved: 1 });
    }
    if (blockAll) return json({}, 403);
    if (url === `${SOFASCORE_API}/unique-tournament/218/seasons`) return json({ seasons: [{ id: 97214 }, { id: 61000 }] });
    const round = /events\/round\/(\d+)$/.exec(url);
    if (round && Number(round[1]) > lastRound) return json({ error: { code: 404 } }, 404);
    if (round) return json({ events: rounds[Number(round[1])] ?? [] });
    if (/\/event\/\d+\/lineups$/.test(url)) return blockLineups ? json({}, 403) : json(fixture.lineups);
    return json({}, 404);
  }) as unknown as typeof fetch;
  return { fetchImpl, posted, calls };
}

const base = { leagueId: 441, tournamentId: 218, sleep: async () => {} };

describe('syncSofascore', () => {
  it('walks rounds until an empty one, fetches lineups only for new finished matches, posts parsed matches', async () => {
    const { fetchImpl, posted, calls } = setup({
      known: [2],
      rounds: { 1: [finished(1), finished(2)], 2: [finished(3), notStarted] },
    });
    const r = await syncSofascore({ ...base, fetchImpl });
    expect(r).toEqual({ finished: 3, skipped: 1, saved: 2, failed: 0 });
    expect(posted.flat().map((m) => m.id).sort()).toEqual([1, 3]);
    expect(calls.filter((c) => c.endsWith('/lineups')).map((c) => /event\/(\d+)/.exec(c)![1]).sort()).toEqual(['1', '3']);
    expect(calls).toContain(`${SOFASCORE_API}/unique-tournament/218/season/97214/events/round/3`); // the empty round that stops the walk
  });

  it('stops at the first round Sofascore answers 404 for (real season: round 31 does not exist)', async () => {
    const { fetchImpl, posted, calls } = setup({ lastRound: 2, rounds: { 1: [finished(1)], 2: [finished(2)] } });
    const r = await syncSofascore({ ...base, fetchImpl });
    expect(r).toEqual({ finished: 2, skipped: 0, saved: 2, failed: 0 });
    expect(posted.flat()).toHaveLength(2);
    expect(calls.filter((c) => c.includes('/events/round/'))).toHaveLength(3);
  });

  it('fails when round 1 is missing (wrong season or tournament)', async () => {
    const { fetchImpl } = setup({ lastRound: 0 });
    await expect(syncSofascore({ ...base, fetchImpl })).rejects.toThrow(/404/);
  });

  it('is a no-op when everything is already stored', async () => {
    const { fetchImpl, posted } = setup({ known: [1], rounds: { 1: [finished(1)] } });
    expect(await syncSofascore({ ...base, fetchImpl })).toEqual({ finished: 1, skipped: 1, saved: 0, failed: 0 });
    expect(posted).toEqual([]);
  });

  it('batches saves by 8', async () => {
    const events = Array.from({ length: 10 }, (_, i) => finished(100 + i));
    const { fetchImpl, posted } = setup({ rounds: { 1: events } });
    const r = await syncSofascore({ ...base, fetchImpl });
    expect(r.saved).toBe(10);
    expect(posted.map((b) => b.length)).toEqual([8, 2]);
  });

  it('explains a 403 from Sofascore', async () => {
    const { fetchImpl } = setup({ blockAll: true });
    await expect(syncSofascore({ ...base, fetchImpl })).rejects.toThrow(/refused the request \(HTTP 403\)/);
  });

  it('keeps what was saved when Sofascore starts refusing mid-way', async () => {
    const { fetchImpl, posted } = setup({ rounds: { 1: [finished(1), finished(2)] }, blockLineups: true });
    await expect(syncSofascore({ ...base, fetchImpl })).rejects.toThrow(/refused/);
    expect(posted).toEqual([]);
  });

  it('uses the fallback season when the seasons endpoint is unreadable', async () => {
    const { fetchImpl, calls } = setup({ rounds: {} });
    const wrapped = ((url: string, init?: RequestInit) =>
      url.endsWith('/seasons') ? json({}, 404) : (fetchImpl as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init)) as unknown as typeof fetch;
    await syncSofascore({ ...base, fetchImpl: wrapped, fallbackSeasonId: 55 });
    expect(calls.some((c) => c.includes('/season/55/events/round/1'))).toBe(true);
  });
});
