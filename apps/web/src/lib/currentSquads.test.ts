import { describe, expect, it } from 'vitest';
import { buildCurrentSquads, findClubMoves, PLACEHOLDER_PORTRAIT } from './currentSquads';
import type { FotMobPlayer, FotMobTeam } from './fotmob/types';
import type { MantraPlayer } from './mantraFootball';

const team = (id: number, name: string): FotMobTeam => ({ id, name, shortName: name, logoUrl: '' });
const player = (id: number, name: string, teamId: number, teamName: string): FotMobPlayer => ({
  id, name, shirtNumber: null, position: 'MID', positionLabel: 'CM', nationality: '', age: 25, injured: false, imageUrl: `img${id}`,
  teamName, teamId, seasonRating: 7, goals: 3, assists: 1, yellowCards: 0, redCards: 0,
});
const mantra = (id: number, fullName: string, clubName: string, positions: MantraPlayer['positions'] = ['CM']): MantraPlayer =>
  ({ id, fullName, clubName, positions });

const teams = [team(1, 'Arsenal'), team(2, 'Chelsea'), team(3, 'Polissya Zhytomyr')];
const squads = (lists: Record<number, FotMobPlayer[]>) => new Map(Object.entries(lists).map(([k, v]) => [Number(k), v]));

describe('buildCurrentSquads', () => {
  it('places a player at his mantrafootball.org club and keeps his FotMob record', () => {
    const { byTeam, stats } = buildCurrentSquads(teams, squads({ 1: [player(10, 'Declan Smith', 1, 'Arsenal')], 2: [] }), [mantra(500, 'Declan Smith', 'Chelsea')]);
    expect(byTeam.get(1)).toEqual([]);
    expect(byTeam.get(2)).toMatchObject([{ id: 10, teamId: 2, teamName: 'Chelsea', goals: 3, imageUrl: 'img10' }]);
    expect(stats).toEqual({ matched: 1, created: 0, dropped: 0 });
  });

  it('creates a player FotMob does not know, with a negative id and a placeholder portrait', () => {
    const { byTeam, stats } = buildCurrentSquads(teams, squads({ 1: [] }), [mantra(77, 'New Arrival', 'Arsenal', ['ST', 'FW'])]);
    expect(byTeam.get(1)).toMatchObject([{ id: -77, name: 'New Arrival', position: 'FWD', positionLabel: 'ST', teamId: 1, imageUrl: PLACEHOLDER_PORTRAIT, goals: 0 }]);
    expect(stats.created).toBe(1);
  });

  it('drops FotMob players that are not in the game, and mantrafootball.org players with no position or an outside club', () => {
    const { byTeam, stats } = buildCurrentSquads(
      teams,
      squads({ 1: [player(10, 'Left Long Ago', 1, 'Arsenal')] }),
      [mantra(1, 'No Position', 'Arsenal', []), mantra(2, 'Abroad Guy', 'Real Madrid')],
    );
    expect(byTeam.get(1)).toEqual([]);
    expect(stats).toEqual({ matched: 0, created: 0, dropped: 1 });
  });

  it('matches a shorter FotMob name only at the same club, and tolerates club name differences', () => {
    const { byTeam } = buildCurrentSquads(
      teams,
      squads({ 3: [player(11, 'Gabriel', 3, 'Polissya Zhytomyr')] }),
      [mantra(9, 'Gabriel Magalhaes', 'Polissya')],
    );
    expect(byTeam.get(3)).toMatchObject([{ id: 11, name: 'Gabriel' }]);
    const elsewhere = buildCurrentSquads(teams, squads({ 1: [player(12, 'Gabriel', 1, 'Arsenal')] }), [mantra(9, 'Gabriel Magalhaes', 'Chelsea')]);
    expect(elsewhere.byTeam.get(2)).toMatchObject([{ id: -9 }]); // not the Arsenal Gabriel
  });

  it('gives each homonym his own club and uses every FotMob record once', () => {
    const { byTeam } = buildCurrentSquads(
      teams,
      squads({ 1: [player(20, 'Alex Same', 1, 'Arsenal')], 2: [player(21, 'Alex Same', 2, 'Chelsea')] }),
      [mantra(1, 'Alex Same', 'Chelsea'), mantra(2, 'Alex Same', 'Arsenal')],
    );
    expect(byTeam.get(2)).toMatchObject([{ id: 21 }]);
    expect(byTeam.get(1)).toMatchObject([{ id: 20 }]);
  });

  it('assigns clubs one-to-one, so "Brugge" does not pile into "Cercle Brugge"', () => {
    const bel = [team(1, 'Cercle Brugge'), team(2, 'Club Brugge')];
    const { byTeam } = buildCurrentSquads(bel, squads({ 1: [], 2: [] }), [mantra(1, 'A One', 'Cercle Brugge'), mantra(2, 'B Two', 'Brugge')]);
    expect(byTeam.get(1)?.map((p) => p.name)).toEqual(['A One']);
    expect(byTeam.get(2)?.map((p) => p.name)).toEqual(['B Two']);
  });

  it('pairs leftover clubs and teams whose names are too different to score (abbreviations)', () => {
    const bel = [team(1, 'Union Saint-Gilloise'), team(2, 'Genk')];
    const { byTeam } = buildCurrentSquads(bel, squads({ 1: [], 2: [] }), [mantra(1, 'A One', 'Union SG'), mantra(2, 'B Two', 'Genk')]);
    expect(byTeam.get(1)?.map((p) => p.name)).toEqual(['A One']);
  });

  it('does not modify its input', () => {
    const p = player(10, 'Declan Smith', 1, 'Arsenal');
    buildCurrentSquads(teams, squads({ 1: [p] }), [mantra(1, 'Declan Smith', 'Chelsea')]);
    expect(p.teamId).toBe(1);
  });
});

describe('findClubMoves', () => {
  const saved = (id: number, name: string, teamId: number, teamName: string) =>
    ({ id, name, teamId, teamName, position: 'CM', positionGroup: 'MID', imageUrl: '', mantraPositions: ['CM'] }) as never;
  const current = squads({ 1: [], 2: [player(10, 'Declan Smith', 2, 'Chelsea'), player(11, 'Same Place', 1, 'Arsenal')] });

  it('reports players whose current club differs, found by id', () => {
    expect(findClubMoves([saved(10, 'Declan Smith', 1, 'Arsenal'), saved(11, 'Same Place', 1, 'Arsenal')], current))
      .toEqual([{ playerId: 10, name: 'Declan Smith', fromTeamName: 'Arsenal', teamId: 2, teamName: 'Chelsea' }]);
  });

  it('falls back to a unique name match when the id is gone, and ignores players found nowhere', () => {
    const moves = findClubMoves([saved(-5, 'Declan Smith', 1, 'Arsenal'), saved(99, 'Vanished Player', 1, 'Arsenal')], current);
    expect(moves.map((m) => [m.playerId, m.teamId])).toEqual([[-5, 2]]);
  });
});
