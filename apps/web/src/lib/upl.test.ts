import { describe, expect, it } from 'vitest';
import { matchUplBans, parseUplSuspensions, type UplSuspension } from './upl';
import { tokenCoverage } from './nameMatch';

const row = (name: string, dob: string, club: string, comp: string, period: string) =>
  `<tr data-key="1"><td><a href="/en/people/view/1"><div class="image"><img src="/x.jpg" alt=""></div> ${name}</a></td><td>${dob}</td><td>${club}</td><td>${comp}</td><td>${period}</td></tr>`;

const HEAD = '<thead><tr><th>Full Name</th><th>Date of Birth</th><th>Current Club</th><th>Competition</th><th>Period (matches)</th></tr></thead>';

// Mirrors the layout of https://www.upl.ua/en/people/suspensions: players table, staff table, two rankings.
const PAGE = `<html><body>
<table class="table">${HEAD}<tbody>
${row('Babohlo Vladyslav', '14.11.1998', 'Karpaty', 'UPL', '*')}
${row('Da Silva Cordeiro Anderson Jordan', '22.04.1999', 'Zorya', 'UPL', '1')}
${row('Maslov Fedir', '02.03.2002', 'Mariupol', 'UPL', '3')}
${row('Hubenko Kostiantyn', '21.10.2007', 'Dynamo', 'UPL-2', '1')}
${row('Some Cupman', '01.01.1990', 'Kolos', 'CUP', '2')}
</tbody></table>
<h3>Official representatives</h3>
<table class="table">${HEAD}<tbody>${row('Shukhovtsev Ihor', '13.07.1971', 'Zorya', 'UPL', '2')}</tbody></table>
<table class="rating-table"><thead><tr><th>#</th><th>Team</th><th>M</th><th>P</th></tr></thead><tbody><tr><td>1</td><td>Dynamo</td><td>14</td><td>33</td></tr></tbody></table>
</body></html>`;

describe('parseUplSuspensions', () => {
  it('reads the players table only (not staff or rankings) and maps the period column', () => {
    const bans = parseUplSuspensions(PAGE);
    expect(bans.map((b) => b.name)).toEqual([
      'Babohlo Vladyslav', 'Da Silva Cordeiro Anderson Jordan', 'Maslov Fedir', 'Hubenko Kostiantyn', 'Some Cupman',
    ]);
    expect(bans[0]).toEqual({ name: 'Babohlo Vladyslav', birthDate: '14.11.1998', club: 'Karpaty', competition: 'UPL', matches: null });
    expect(bans[1].matches).toBe(1);
    expect(bans[2]).toMatchObject({ club: 'Mariupol', matches: 3 });
  });

  it('returns [] when there is no players table (layout change / empty page)', () => {
    expect(parseUplSuspensions('<html><body><p>nothing</p></body></html>')).toEqual([]);
  });
});

describe('tokenCoverage', () => {
  it('ignores token order and extra middle names', () => {
    expect(tokenCoverage('Vladyslav Babohlo', 'Babohlo Vladyslav')).toBe(1);
    expect(tokenCoverage('Anderson Jordan', 'Da Silva Cordeiro Anderson Jordan')).toBe(1);
  });
  it('is low for different people', () => {
    expect(tokenCoverage('Ihor Perduta', 'Maksym Chekh')).toBeLessThan(0.5);
  });
});

describe('matchUplBans', () => {
  const squad = [
    { id: 1, name: 'Vladyslav Babohlo', teamName: 'Karpaty Lviv' },
    { id: 2, name: 'Anderson Jordan', teamName: 'Zorya Luhansk' },
    { id: 3, name: 'Fedir Maslov', teamName: 'Mariupol' },
    { id: 4, name: 'Kostiantyn Hubenko', teamName: 'Dynamo Kyiv' },
    { id: 5, name: 'Ihor Perduta', teamName: 'Zorya Luhansk' },
  ];
  const bans = parseUplSuspensions(PAGE);

  it('matches by name + club, tolerant of surname-first order and club suffixes', () => {
    const m = matchUplBans(bans, squad);
    expect(Array.from(m.keys()).sort()).toEqual([1, 2, 3]);
    expect(m.get(1)?.matches).toBeNull();
    expect(m.get(2)?.matches).toBe(1);
  });

  it('ignores UPL-2 / cup bans — they do not keep a player out of the league tour', () => {
    expect(matchUplBans(bans, squad).has(4)).toBe(false);
  });

  it('requires the same club', () => {
    const wrongClub = [{ id: 9, name: 'Vladyslav Babohlo', teamName: 'Shakhtar Donetsk' }];
    expect(matchUplBans(bans, wrongClub).size).toBe(0);
  });

  it('skips an ambiguous match instead of benching the wrong player', () => {
    const twins = [
      { id: 10, name: 'Maksym Chekh', teamName: 'Obolon Kyiv' },
      { id: 11, name: 'Maksym Chekh', teamName: 'Obolon Kyiv' },
    ];
    const ban: UplSuspension = { name: 'Chekh Maksym', birthDate: '03.01.1999', club: 'Obolon', competition: 'UPL', matches: 1 };
    expect(matchUplBans([ban], twins).size).toBe(0);
  });
});
