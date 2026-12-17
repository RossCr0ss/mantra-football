import { describe, expect, it } from 'vitest';
import fixture from './__fixtures__/sofascore-event-16413008.json';
import { syncSofascore, SOFASCORE_API } from './sofascoreSync';

const finished = (id: number) => ({ ...fixture.event, id });
const notStarted = { id: 999, status: { type: 'notstarted' }, season: { id: 1 } };
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

interface Setup {
  known?: number[]; rounds?: Record<number, unknown[]>; blockLineups?: boolean; blockAll?: boolean; lastRound?: number;
  /** incidents answer: undefined = a normal card list, 'fail' = HTTP 500, 'block' = HTTP 403 */
  incidents?: 'fail' | 'block'; upcomingLineups?: unknown;
}

function setup({ known = [], rounds = {}, blockLineups = false, blockAll = false, lastRound = Infinity, incidents, upcomingLineups }: Setup) {
  const posted: { id: number }[][] = [];
  const postedMatches: { eventId: number; cards?: unknown[] }[] = [];
  const postedAvailability: { teams: { teamId: number; eventId: number; missing: { name: string; kind: string }[] }[] }[] = [];
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push(url);
    if (url === '/api/leagues/441/sofascore' && !init) return json({ eventIds: known });
    if (url === '/api/leagues/441/sofascore' && init?.method === 'POST') {
      const body = JSON.parse(init.body as string) as { matches?: { eventId: number; cards?: unknown[] }[]; availability?: (typeof postedAvailability)[number] };
      if (body.availability) { postedAvailability.push(body.availability); return json({ availabilityTeams: body.availability.teams.length }); }
      posted.push(body.matches!.map((m) => ({ id: m.eventId })));
      postedMatches.push(...body.matches!);
      return json({ saved: 1 });
    }
    if (blockAll) return json({}, 403);
    if (url === `${SOFASCORE_API}/unique-tournament/218/seasons`) return json({ seasons: [{ id: 97214 }, { id: 61000 }] });
    const round = /events\/round\/(\d+)$/.exec(url);
    if (round && Number(round[1]) > lastRound) return json({ error: { code: 404 } }, 404);
    if (round) return json({ events: rounds[Number(round[1])] ?? [] });
    if (/\/event\/\d+\/lineups$/.test(url)) {
      if (blockLineups) return json({}, 403);
      return json(/\/event\/5\d\d\/lineups$/.test(url) && upcomingLineups ? upcomingLineups : fixture.lineups);
    }
    if (/\/event\/\d+\/incidents$/.test(url)) {
      if (incidents === 'block') return json({}, 403);
      if (incidents === 'fail') return json({}, 500);
      return json({ incidents: [{ incidentType: 'card', incidentClass: 'yellow', isHome: true, time: 33, player: { id: 77 } }] });
    }
    return json({}, 404);
  }) as unknown as typeof fetch;
  return { fetchImpl, posted, calls, postedMatches, postedAvailability };
}

const base = { leagueId: 441, tournamentId: 218, sleep: async () => {} };

describe('syncSofascore', () => {
  it('walks rounds until an empty one, fetches lineups only for new finished matches, posts parsed matches', async () => {
    const { fetchImpl, posted, calls } = setup({
      known: [2],
      rounds: { 1: [finished(1), finished(2)], 2: [finished(3), notStarted] },
    });
    const r = await syncSofascore({ ...base, fetchImpl });
    expect(r).toEqual({ finished: 3, skipped: 1, saved: 2, failed: 0, availabilityTeams: 0 });
    expect(posted.flat().map((m) => m.id).sort()).toEqual([1, 3]);
    expect(calls.filter((c) => c.endsWith('/lineups')).map((c) => /event\/(\d+)/.exec(c)![1]).sort()).toEqual(['1', '3']);
    expect(calls).toContain(`${SOFASCORE_API}/unique-tournament/218/season/97214/events/round/3`); // the empty round that stops the walk
  });

  it('stops at the first round Sofascore answers 404 for (real season: round 31 does not exist)', async () => {
    const { fetchImpl, posted, calls } = setup({ lastRound: 2, rounds: { 1: [finished(1)], 2: [finished(2)] } });
    const r = await syncSofascore({ ...base, fetchImpl });
    expect(r).toEqual({ finished: 2, skipped: 0, saved: 2, failed: 0, availabilityTeams: 0 });
    expect(posted.flat()).toHaveLength(2);
    expect(calls.filter((c) => c.includes('/events/round/'))).toHaveLength(3);
  });

  it('fails when round 1 is missing (wrong season or tournament)', async () => {
    const { fetchImpl } = setup({ lastRound: 0 });
    await expect(syncSofascore({ ...base, fetchImpl })).rejects.toThrow(/404/);
  });

  it('is a no-op when everything is already stored', async () => {
    const { fetchImpl, posted } = setup({ known: [1], rounds: { 1: [finished(1)] } });
    expect(await syncSofascore({ ...base, fetchImpl })).toEqual({ finished: 1, skipped: 1, saved: 0, failed: 0, availabilityTeams: 0 });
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

  it('reads the incidents of every new match and posts its cards with it', async () => {
    const { fetchImpl, postedMatches, calls } = setup({ rounds: { 1: [finished(1)] } });
    await syncSofascore({ ...base, fetchImpl });
    expect(calls.filter((c) => c.endsWith('/incidents'))).toHaveLength(1);
    expect(postedMatches[0].cards).toEqual([{ playerId: 77, teamId: fixture.event.homeTeam.id, card: 'yellow', minute: 33 }]);
  });

  it('still saves a match whose incidents cannot be read — without the cards field, so the next sync retries it', async () => {
    const { fetchImpl, postedMatches } = setup({ rounds: { 1: [finished(1)] }, incidents: 'fail' });
    const r = await syncSofascore({ ...base, fetchImpl });
    expect(r.saved).toBe(1);
    expect('cards' in postedMatches[0]).toBe(false);
  });

  it('stops with the reason when Sofascore blocks the incidents request', async () => {
    const { fetchImpl } = setup({ rounds: { 1: [finished(1)] }, incidents: 'block' });
    await expect(syncSofascore({ ...base, fetchImpl })).rejects.toThrow(/refused/);
  });

  describe('absences ahead of each team\'s next match', () => {
    const team = (id: number, name: string) => ({ id, name });
    const upcoming = (id: number, ts: number, home: number, away: number) => ({
      id, startTimestamp: ts, status: { type: 'notstarted' }, season: { id: 1 }, homeTeam: team(home, `T${home}`), awayTeam: team(away, `T${away}`),
    });
    const lineupsWithMissing = {
      home: { missingPlayers: [{ player: { id: 5, name: 'Hurt Man', position: 'D' }, type: 'missing', reason: 1, description: 'Knee Injury', expectedEndDate: '2026-12-31T00:00:00+00:00' }] },
      away: { missingPlayers: [{ player: { id: 6, name: 'Banned Man', position: 'M' }, type: 'missing', reason: 13, description: 'red_card_suspension' }] },
    };

    it('reads only each team\'s NEXT match and posts the absences as one snapshot', async () => {
      const { fetchImpl, postedAvailability, calls } = setup({
        rounds: { 1: [upcoming(501, 2_000, 1, 2), upcoming(502, 3_000, 3, 4)], 2: [upcoming(503, 9_000, 1, 3)] },
        upcomingLineups: lineupsWithMissing,
      });
      const r = await syncSofascore({ ...base, fetchImpl });
      expect(calls.filter((c) => c.endsWith('/lineups')).map((c) => /event\/(\d+)/.exec(c)![1]).sort()).toEqual(['501', '502']); // 503 is nobody's next match
      expect(postedAvailability).toHaveLength(1);
      expect(postedAvailability[0].teams.map((t) => t.teamId).sort()).toEqual([1, 2, 3, 4]);
      expect(postedAvailability[0].teams.find((t) => t.teamId === 1)!.missing[0]).toMatchObject({ name: 'Hurt Man', kind: 'injury' });
      expect(postedAvailability[0].teams.find((t) => t.teamId === 2)!.missing[0]).toMatchObject({ name: 'Banned Man', kind: 'suspension' });
      expect(r.availabilityTeams).toBe(4);
    });

    it('posts nothing when no upcoming match has a missingPlayers list (e.g. the Ukrainian league)', async () => {
      const { fetchImpl, postedAvailability } = setup({ rounds: { 1: [upcoming(501, 2_000, 1, 2)] }, upcomingLineups: { home: {}, away: {} } });
      const r = await syncSofascore({ ...base, fetchImpl });
      expect(postedAvailability).toEqual([]);
      expect(r.availabilityTeams).toBe(0);
    });
  });
});
