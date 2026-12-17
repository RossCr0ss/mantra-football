import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  americanToDecimal, buildEspnLeagueData, buildTeamIdMap, clubNameScore, deriveRounds, fetchEspnLeagueData, fetchEspnOdds,
  isEspnEventId, parseEspnOdds,
  parseEspnEvents, parseEspnStandings, parseEspnTeams, type EspnMatch, type EspnTeam,
} from './espn';
import { buildTeamFixtures } from './fixturesCache';

// Shapes as ESPN answers them (trimmed from real responses, Dec 2026).
const event = (id: string, date: string, home: [string, unknown], away: [string, unknown], status: { name: string; completed: boolean }) => ({
  id, date,
  competitions: [{
    status: { type: status },
    competitors: [
      { homeAway: 'home', team: { id: home[0] }, score: home[1] },
      { homeAway: 'away', team: { id: away[0] }, score: away[1] },
    ],
  }],
});
const FULL = { name: 'STATUS_FULL_TIME', completed: true };
const SCHEDULED = { name: 'STATUS_SCHEDULED', completed: false };

describe('parseEspnEvents', () => {
  it('reads a played match with object scores and an upcoming one without scores', () => {
    const out = parseEspnEvents({ events: [
      event('1', '2026-12-02T19:30Z', ['363', { value: 2, displayValue: '2' }], ['384', { value: 1, displayValue: '1' }], FULL),
      event('2', '2026-12-05T12:30Z', ['363', '0'], ['364', '0'], SCHEDULED),
    ] });
    expect(out[0]).toEqual({ id: '1', date: '2026-12-02T19:30:00.000Z', homeId: '363', awayId: '384', homeScore: 2, awayScore: 1, finished: true });
    expect(out[1]).toMatchObject({ id: '2', homeScore: null, awayScore: null, finished: false });   // the "0" of a scheduled match is not a result
  });

  it('reads string scores of the scoreboard and skips postponed / cancelled matches and malformed events', () => {
    const out = parseEspnEvents({ events: [
      event('1', '2026-12-02T19:30Z', ['1', '3'], ['2', '0'], FULL),
      event('2', '2026-12-03T19:30Z', ['1', '0'], ['3', '0'], { name: 'STATUS_POSTPONED', completed: false }),
      event('3', '2026-12-04T19:30Z', ['1', '0'], ['4', '0'], { name: 'STATUS_CANCELED', completed: false }),
      { id: '4', date: 'not a date', competitions: [] },
    ] });
    expect(out.map((m) => [m.id, m.homeScore, m.awayScore])).toEqual([['1', 3, 0]]);
    expect(parseEspnEvents(null)).toEqual([]);
  });
});

describe('parseEspnTeams / parseEspnStandings', () => {
  it('lists the league teams with logos', () => {
    const data = { sports: [{ leagues: [{ teams: [{ team: { id: '359', displayName: 'Arsenal', logos: [{ href: 'https://x/359.png' }] } }, { team: { id: '382', displayName: 'Manchester City' } }] }] }] };
    expect(parseEspnTeams(data)).toEqual([
      { id: '359', name: 'Arsenal', logoUrl: 'https://x/359.png' },
      { id: '382', name: 'Manchester City', logoUrl: '' },
    ]);
    expect(parseEspnTeams({})).toEqual([]);
  });

  it('reads the rank of every team, falling back to the row order', () => {
    const data = { children: [{ standings: { entries: [
      { team: { id: '359' }, stats: [{ name: 'rank', value: 1 }] },
      { team: { id: '382' }, stats: [] },
    ] } }] };
    expect(Array.from(parseEspnStandings(data))).toEqual([['359', 1], ['382', 2]]);
  });
});

describe('deriveRounds', () => {
  const m = (id: string, date: string, homeId: string, awayId: string): EspnMatch =>
    ({ id, date, homeId, awayId, homeScore: null, awayScore: null, finished: false });

  it('numbers a match by how many matches its teams played before it, plus one', () => {
    const rounds = deriveRounds([
      m('b2', '2026-08-30T15:00:00Z', 'A', 'C'), m('a1', '2026-08-23T15:00:00Z', 'A', 'B'),
      m('c3', '2026-09-06T15:00:00Z', 'B', 'C'), m('d1', '2026-08-23T17:00:00Z', 'C', 'D'),
    ]);
    expect(rounds.get('a1')).toBe(1);
    expect(rounds.get('d1')).toBe(1);
    expect(rounds.get('b2')).toBe(2);
    expect(rounds.get('c3')).toBe(3);   // C has played twice by then (the larger count wins)
  });
});

describe('club names', () => {
  it.each([
    ['Sporting Charleroi', 'Royal Charleroi SC'],
    ['St.Truiden', 'Sint-Truidense'],
    ['Union St.Gilloise', 'Union St.-Gilloise'],
    ['Inter', 'Inter Milan'],
    ['Zulte Waregem', 'Zulte-Waregem'],
    ['Royal Antwerp', 'Antwerp'],
    ['Cercle Brugge', 'Cercle Brugge KSV'],
  ])('%s = %s', (a, b) => expect(clubNameScore(a, b)).toBeGreaterThanOrEqual(0.8));

  it.each([
    ['Manchester City', 'Manchester United'],
    ['Club Brugge', 'Cercle Brugge KSV'],
    ['AC Milan', 'Inter Milan'],
    ['Real Madrid', 'Atletico Madrid'],
    ['Real Sociedad', 'Real Betis'],
  ])('%s ≠ %s', (a, b) => expect(clubNameScore(a, b)).toBeLessThan(0.8));

  it('maps every club at most once, best name first', () => {
    const espn: EspnTeam[] = [
      { id: '1', name: 'Manchester City', logoUrl: '' }, { id: '2', name: 'Manchester United', logoUrl: '' }, { id: '3', name: 'Sint-Truidense', logoUrl: '' },
    ];
    const known = [{ id: 8456, name: 'Manchester City' }, { id: 10260, name: 'Manchester United' }, { id: 9997, name: 'St.Truiden' }];
    expect(Array.from(buildTeamIdMap(espn, known)).sort()).toEqual([['1', 8456], ['2', 10260], ['3', 9997]]);
    expect(buildTeamIdMap(espn, [{ id: 1, name: 'Arsenal' }]).size).toBe(0);   // nothing close enough
  });
});

describe('buildEspnLeagueData', () => {
  const teams: EspnTeam[] = [
    { id: '10', name: 'Chelsea', logoUrl: 'https://x/10.png' }, { id: '20', name: 'Liverpool', logoUrl: '' }, { id: '30', name: 'Leeds United', logoUrl: '' },
  ];
  const matches: EspnMatch[] = [
    { id: 'p1', date: '2026-12-01T19:00:00.000Z', homeId: '10', awayId: '30', homeScore: 2, awayScore: 0, finished: true },
    { id: 'f1', date: '2026-12-05T12:30:00.000Z', homeId: '10', awayId: '20', homeScore: null, awayScore: null, finished: false },
    { id: 'f1', date: '2026-12-05T12:30:00.000Z', homeId: '10', awayId: '20', homeScore: null, awayScore: null, finished: false },   // seen in both teams' schedules
  ];
  const idMap = new Map([['10', 8455], ['20', 8650]]);   // Leeds is not known → synthetic id

  it('builds FotMob-shaped data with mapped ids, deduplicated matches, the current round and the table', () => {
    const data = buildEspnLeagueData(teams, matches, new Map([['10', 3], ['20', 1], ['30', 9]]), idMap);
    expect(data.matches.map((m) => m.matchId)).toEqual(['p1', 'f1']);
    expect(data.matches[1]).toMatchObject({ round: '2', homeTeam: { id: 8455, name: 'Chelsea', logoUrl: 'https://x/10.png' }, awayTeam: { id: 8650 }, finished: false });
    expect(data.matches[0].awayTeam.id).toBe(-30);                    // unmapped team keeps a synthetic id
    expect(data.currentRound).toBe('2');
    expect(data.tablePositions.get(8650)).toBe(1);
    expect(data.tablePositions.get(-30)).toBe(9);
  });

  it('feeds buildTeamFixtures: the next match, home/away, opponent and difficulty from the table', () => {
    const data = buildEspnLeagueData(teams, matches, new Map([['10', 3], ['20', 1], ['30', 3]]), idMap);
    const [fx] = buildTeamFixtures(8455, data.matches, data.tablePositions, data.currentRound);
    expect(fx).toMatchObject({ matchId: 'f1', isHome: true, opponent: { id: 8650 }, difficulty: 2 });   // opponent is 1st of 3 teams → ceil(1/3·5)
    expect(buildTeamFixtures(8650, data.matches, data.tablePositions, data.currentRound)[0].isHome).toBe(false);
  });

  it('has no current round when every match is played', () => {
    expect(buildEspnLeagueData(teams, [matches[0]], new Map(), idMap).currentRound).toBeNull();
  });
});

describe('fetchEspnLeagueData', () => {
  afterEach(() => vi.unstubAllGlobals());

  const respond = (routes: Record<string, unknown>) => vi.fn(async (url: string) => {
    const hit = Object.entries(routes).find(([k]) => url.includes(k) && (k.includes('?') || !url.includes('?')));
    return hit ? new Response(JSON.stringify(hit[1]), { status: 200 }) : new Response('{}', { status: 404 });
  });

  it('collects played + upcoming matches of every team and maps the clubs to known FotMob ids', async () => {
    const fetchMock = respond({
      '/teams/10/schedule?fixture=true': { events: [event('f1', '2026-12-05T12:30Z', ['10', '0'], ['20', '0'], SCHEDULED)] },
      '/teams/20/schedule?fixture=true': { events: [event('f1', '2026-12-05T12:30Z', ['10', '0'], ['20', '0'], SCHEDULED)] },
      '/teams/10/schedule': { events: [event('p1', '2026-12-01T19:00Z', ['20', { value: 1 }], ['10', { value: 1 }], FULL)] },
      '/teams/20/schedule': { events: [event('p1', '2026-12-01T19:00Z', ['20', { value: 1 }], ['10', { value: 1 }], FULL)] },
      '/teams': { sports: [{ leagues: [{ teams: [{ team: { id: '10', displayName: 'Chelsea' } }, { team: { id: '20', displayName: 'Liverpool' } }] }] }] },
      '/standings': { children: [{ standings: { entries: [{ team: { id: '20' }, stats: [{ name: 'rank', value: 1 }] }, { team: { id: '10' }, stats: [{ name: 'rank', value: 2 }] }] } }] },
    });
    vi.stubGlobal('fetch', fetchMock);
    const data = await fetchEspnLeagueData('eng.1', [{ id: 8455, name: 'Chelsea' }, { id: 8650, name: 'Liverpool' }]);
    expect(data.matches.map((m) => m.matchId)).toEqual(['p1', 'f1']);
    expect(data.matches[1].homeTeam.id).toBe(8455);
    expect(data.currentRound).toBe('2');
    expect(data.tablePositions.get(8650)).toBe(1);
  });

  it('throws when ESPN has no teams (a league it does not cover)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
    await expect(fetchEspnLeagueData('ukr.1', [])).rejects.toThrow(/ESPN/);
  });
});

describe('ESPN odds', () => {
  afterEach(() => vi.unstubAllGlobals());

  // trimmed from summary?event=401879203 (Newcastle at Brentford), Dec 2026
  const summary = { pickcenter: [{
    provider: { name: 'DraftKings' },
    homeTeamOdds: { moneyLine: -105 }, awayTeamOdds: { moneyLine: 260 }, drawOdds: { moneyLine: 285.0 },
  }] };

  it('tells ESPN event ids from FotMob match ids', () => {
    expect(isEspnEventId('401879203')).toBe(true);
    expect(isEspnEventId('5795363')).toBe(false);
    expect(isEspnEventId('')).toBe(false);
    expect(isEspnEventId('abc')).toBe(false);
  });

  it('converts American moneylines to decimal odds', () => {
    expect(americanToDecimal(260)).toBe(3.6);
    expect(americanToDecimal(-105)).toBe(1.95);
    expect(americanToDecimal(285.0)).toBe(3.85);
    expect(americanToDecimal('+150')).toBe(2.5);
    expect(americanToDecimal(-500)).toBe(1.2);
    expect(americanToDecimal(0)).toBeNull();
    expect(americanToDecimal(undefined)).toBeNull();
    expect(americanToDecimal('EVEN')).toBeNull();
  });

  it('reads 1X2 from pickcenter', () => {
    expect(parseEspnOdds(summary)).toEqual({ home: 1.95, draw: 3.85, away: 3.6 });
  });

  it('skips a provider with no moneylines, keeps partial odds, and is null without any', () => {
    expect(parseEspnOdds({ pickcenter: [{ overUnder: 2.5 }, { homeTeamOdds: { moneyLine: 120 } }] })).toEqual({ home: 2.2, draw: null, away: null });
    expect(parseEspnOdds({ pickcenter: [{ overUnder: 2.5 }] })).toBeNull();
    expect(parseEspnOdds({})).toBeNull();
    expect(parseEspnOdds(null)).toBeNull();
  });

  it('fetches the event summary of the league, and throws when ESPN cannot be read', async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify(summary), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await fetchEspnOdds('eng.1', '401879203')).toEqual({ home: 1.95, draw: 3.85, away: 3.6 });
    expect(String(fetchMock.mock.calls[0][0])).toContain('/soccer/eng.1/summary?event=401879203');

    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    await expect(fetchEspnOdds('eng.1', '1')).rejects.toThrow(/ESPN 500/);
  });
});
