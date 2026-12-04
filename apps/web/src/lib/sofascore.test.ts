import { describe, expect, it } from 'vitest';
import fixture from './__fixtures__/sofascore-event-16413008.json';
import { isFinishedEvent, parseSofascoreMatch, sanitizeSofascoreMatch, seasonRating } from './sofascore';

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
