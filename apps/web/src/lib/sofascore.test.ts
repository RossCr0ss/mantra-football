import { describe, expect, it } from 'vitest';
import fixture from './__fixtures__/sofascore-event-16413008.json';
import {
  absenceKind, describeAbsence, isFinishedEvent, newerAvailability, parseIncidentCards, parseSofascoreMatch, parseTeamAvailability,
  sanitizeSofascoreAvailability, sanitizeSofascoreMatch, seasonRating, type SofascoreAvailability,
} from './sofascore';

// Real response of Livyi Bereh 1–0 Kolos (UPL 26/27, round 14), trimmed to the fields we read.
const { event, lineups } = fixture;

describe('parseSofascoreMatch', () => {
  const m = parseSofascoreMatch(441, event, lineups)!;

  it('reads the match header', () => {
    expect(m).toMatchObject({
      leagueId: 441, eventId: 16413008, seasonId: 97214, round: 14, startTimestamp: 1795777200,
      home: { id: 388209, name: 'FC Livyi Bereh Kyiv' }, away: { id: 200776, name: 'Kolos Kovalivka' },
      homeScore: 1, awayScore: 0,
    });
  });

  it('reads both squads with rating, minutes, start, goals and birth date', () => {
    expect(m.players).toHaveLength(46);
    const gk = m.players.find((p) => p.name === 'Denys Ihnatenko')!;
    expect(gk).toMatchObject({ playerId: 1006083, teamId: 388209, position: 'G', started: true, minutes: 90, rating: 8.2, birthDate: '2003-01-11' });
    const scorer = m.players.find((p) => p.name === 'Dmytro Shastal')!;
    expect(scorer).toMatchObject({ started: false, minutes: 48, rating: 7.4, goals: 1, assists: 0 });
  });

  it('leaves the rating null for cameos and unused substitutes', () => {
    const cameo = m.players.find((p) => p.name === 'Valerii Samar')!;
    expect(cameo).toMatchObject({ minutes: 6, rating: null });
    const unused = m.players.find((p) => p.name === 'Oleksandr Domoleha')!;
    expect(unused).toMatchObject({ started: false, minutes: null, rating: null });
  });

  it('takes the team from the lineup side, not the player entry (loaned players carry their parent club)', () => {
    // In the real response 1 home and 3 away entries have another club's teamId.
    expect(m.players.filter((p) => p.teamId === 388209)).toHaveLength(23);
    expect(m.players.filter((p) => p.teamId === 200776)).toHaveLength(23);
  });

  it('skips events that are not finished or are malformed', () => {
    expect(isFinishedEvent(event)).toBe(true);
    expect(parseSofascoreMatch(441, { ...event, status: { type: 'notstarted' } }, lineups)).toBeNull();
    expect(parseSofascoreMatch(441, { id: 1, status: { type: 'finished' } }, lineups)).toBeNull();
    expect(parseSofascoreMatch(441, null, null)).toBeNull();
  });

  it('survives an empty lineups response', () => {
    expect(parseSofascoreMatch(441, event, {})!.players).toEqual([]);
  });
});

describe('seasonRating', () => {
  it('averages rated appearances only and counts minutes of everyone who played', () => {
    const s = seasonRating([
      { rating: 7, minutes: 90 }, { rating: 6, minutes: 60 }, { rating: null, minutes: 5 }, { rating: null, minutes: null },
    ]);
    expect(s).toEqual({ rating: 6.5, appearances: 3, ratedAppearances: 2, minutes: 155 });
  });
  it('is null without a rated appearance', () => {
    expect(seasonRating([{ rating: null, minutes: 3 }]).rating).toBeNull();
    expect(seasonRating([]).rating).toBeNull();
  });
});

describe('sanitizeSofascoreMatch', () => {
  const parsed = parseSofascoreMatch(441, event, lineups)!;

  it('round-trips a parsed match and forces the leagueId from the caller', () => {
    const round = sanitizeSofascoreMatch(441, JSON.parse(JSON.stringify({ ...parsed, leagueId: 47 })));
    expect(round).toEqual(parsed);
  });

  it('drops unexpected fields and rejects malformed input', () => {
    const dirty = { ...parsed, evil: { $where: 'x' }, players: parsed.players.map((p) => ({ ...p, $set: 1 })) };
    const clean = sanitizeSofascoreMatch(441, dirty)!;
    expect('evil' in clean).toBe(false);
    expect('$set' in clean.players[0]).toBe(false);
    expect(sanitizeSofascoreMatch(441, { ...parsed, eventId: 'x' })).toBeNull();
    expect(sanitizeSofascoreMatch(441, { ...parsed, players: [{ playerId: 1 }] })).toBeNull();
    expect(sanitizeSofascoreMatch(441, { ...parsed, players: new Array(81).fill(parsed.players[0]) })).toBeNull();
    expect(sanitizeSofascoreMatch(441, null)).toBeNull();
  });

  it('treats a rating of 0 or a non-number as no rating', () => {
    const m = sanitizeSofascoreMatch(441, { ...parsed, players: [{ ...parsed.players[0], rating: 0 }, { ...parsed.players[1], rating: '8' }] })!;
    expect(m.players.map((p) => p.rating)).toEqual([null, null]);
  });
});

// Shapes follow a real response (Hull City – Tottenham, 17 Dec 2026): card incidents beside periods, goals, substitutions.
const incident = (over: Record<string, unknown>) => ({ incidentType: 'card', incidentClass: 'yellow', isHome: false, time: 90, player: { id: 913654, name: 'Pedro Porro' }, rescinded: false, ...over });

describe('parseIncidentCards', () => {
  it('keeps card incidents only, with the team taken from isHome', () => {
    const cards = parseIncidentCards({ incidents: [
      { incidentType: 'period', text: 'FT' },
      { incidentType: 'substitution', incidentClass: 'regular', player: { id: 1 } },
      incident({}),
      incident({ incidentClass: 'yellowRed', isHome: true, time: 80, player: { id: 5 } }),
      incident({ incidentClass: 'red', isHome: true, time: 12, player: { id: 6 } }),
    ] }, 100, 200);
    expect(cards).toEqual([
      { playerId: 913654, teamId: 200, card: 'yellow', minute: 90 },
      { playerId: 5, teamId: 100, card: 'yellowRed', minute: 80 },
      { playerId: 6, teamId: 100, card: 'red', minute: 12 },
    ]);
  });

  it('leaves out rescinded cards and malformed ones', () => {
    expect(parseIncidentCards({ incidents: [incident({ rescinded: true }), incident({ player: {} }), incident({ isHome: undefined }), incident({ incidentClass: 'green' })] }, 1, 2)).toEqual([]);
  });

  it('is undefined (not "no cards") when the response is not an incident list', () => {
    expect(parseIncidentCards({}, 1, 2)).toBeUndefined();
    expect(parseIncidentCards(null, 1, 2)).toBeUndefined();
    expect(parseIncidentCards({ __status: 404 }, 1, 2)).toBeUndefined();
  });
});

describe('parseSofascoreMatch — cards', () => {
  it('has no cards field unless incidents were read; [] when they were and nobody was carded', () => {
    expect('cards' in parseSofascoreMatch(441, event, lineups)!).toBe(false);
    expect(parseSofascoreMatch(441, event, lineups, { incidents: [] })!.cards).toEqual([]);
    expect('cards' in parseSofascoreMatch(441, event, lineups, { nope: 1 })!).toBe(false);
  });

  it('survives sanitizing (round trip) and rejects malformed cards', () => {
    const m = parseSofascoreMatch(441, event, lineups, { incidents: [incident({ isHome: true })] })!;
    expect(sanitizeSofascoreMatch(441, JSON.parse(JSON.stringify(m)))).toEqual(m);
    expect(sanitizeSofascoreMatch(441, { ...m, cards: [{ playerId: 1, teamId: 2, card: 'purple', minute: 1 }] })).toBeNull();
    expect(sanitizeSofascoreMatch(441, { ...m, cards: new Array(61).fill(m.cards![0]) })).toBeNull();
  });
});

describe('absences', () => {
  it('classifies Sofascore reason codes: 1 injury; 3/11/12/13 suspension; anything else just "other"', () => {
    expect([1, 3, 11, 12, 13, 4, 99].map(absenceKind)).toEqual(['injury', 'suspension', 'suspension', 'suspension', 'suspension', 'other', 'other']);
  });

  const missing = (over: Record<string, unknown>) => ({ player: { id: 1, name: 'A B', position: 'D' }, type: 'missing', reason: 1, description: 'Hamstring Injury', expectedEndDate: '2026-12-31T00:00:00+00:00', ...over });
  const ev = { id: 7, startTimestamp: 1_800_000_000, homeTeam: { id: 10, name: 'Home FC' }, awayTeam: { id: 20, name: 'Away FC' } };

  it('reads both teams of an upcoming match, with the end date cut to a day', () => {
    const t = parseTeamAvailability(ev, { home: { missingPlayers: [missing({}), missing({ type: 'doubtful', player: { id: 2, name: 'C D' }, reason: 13, description: 'red_card_suspension', expectedEndDate: undefined })] }, away: { missingPlayers: [] } });
    expect(t.map((x) => [x.teamId, x.eventId, x.missing.length])).toEqual([[10, 7, 2], [20, 7, 0]]);
    expect(t[0].missing[0]).toMatchObject({ playerId: 1, status: 'missing', kind: 'injury', expectedEnd: '2026-12-31', position: 'D' });
    expect(t[0].missing[1]).toMatchObject({ status: 'doubtful', kind: 'suspension', expectedEnd: null });
  });

  it('makes no entry for a side without a missingPlayers list ("unknown" must not read as "nobody is missing")', () => {
    expect(parseTeamAvailability(ev, { home: {}, away: { missingPlayers: [] } }).map((x) => x.teamId)).toEqual([20]);
    expect(parseTeamAvailability(ev, {})).toEqual([]);
    expect(parseTeamAvailability({ id: 7 }, { home: { missingPlayers: [] } })).toEqual([]);
  });

  it('describes absences readably', () => {
    expect(describeAbsence({ reason: 1, description: 'Hamstring Injury', kind: 'injury' })).toBe('Hamstring Injury');
    expect(describeAbsence({ reason: 11, description: 'yellow_card_accumulation_suspension', kind: 'suspension' })).toBe('Yellow card accumulation');
    expect(describeAbsence({ reason: 13, description: 'red_card_suspension', kind: 'suspension' })).toBe('Red card suspension');
    expect(describeAbsence({ reason: 4, description: 'national_team', kind: 'other' })).toBe('National team');
    expect(describeAbsence({ reason: 1, description: '', kind: 'injury' })).toBe('Injured');
  });

  const NOW = new Date('2026-12-17T12:00:00Z');
  const valid = { teams: [{ teamId: 10, teamName: 'Home FC', eventId: 7, startTimestamp: 1, missing: [{ playerId: 1, name: 'A B', position: 'D', status: 'missing', reason: 13, kind: 'injury', description: 'x', expectedEnd: '2026-12-31' }] }] };

  it('sanitizing stamps the time itself, recomputes the kind and drops unknown fields', () => {
    const a = sanitizeSofascoreAvailability(441, { ...valid, fetchedAt: '1999-01-01', evil: { $where: 1 } }, NOW)!;
    expect(a.fetchedAt).toBe('2026-12-17T12:00:00.000Z');
    expect(a.leagueId).toBe(441);
    expect(a.teams[0].missing[0].kind).toBe('suspension'); // reason 13, whatever the client claimed
    expect('evil' in a).toBe(false);
  });

  it('rejects malformed or oversized availability', () => {
    expect(sanitizeSofascoreAvailability(441, null)).toBeNull();
    expect(sanitizeSofascoreAvailability(441, { teams: [] })).toBeNull();
    expect(sanitizeSofascoreAvailability(441, { teams: [{ ...valid.teams[0], teamId: 'x' }] })).toBeNull();
    expect(sanitizeSofascoreAvailability(441, { teams: [{ ...valid.teams[0], missing: [{ playerId: 1 }] }] })).toBeNull();
    expect(sanitizeSofascoreAvailability(441, { teams: new Array(41).fill(valid.teams[0]) })).toBeNull();
  });

  it('picks the more recently taken snapshot', () => {
    const at = (fetchedAt: string): SofascoreAvailability => ({ leagueId: 1, fetchedAt, teams: [] });
    expect(newerAvailability(at('2026-12-01'), at('2026-12-10'))!.fetchedAt).toBe('2026-12-10');
    expect(newerAvailability(null, at('2026-12-10'))!.fetchedAt).toBe('2026-12-10');
    expect(newerAvailability(at('2026-12-01'), undefined)!.fetchedAt).toBe('2026-12-01');
    expect(newerAvailability(null, null)).toBeNull();
  });
});
