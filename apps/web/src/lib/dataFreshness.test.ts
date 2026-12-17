import { describe, expect, it } from 'vitest';
import { assessTourFreshness, formatAge } from './dataFreshness';

const NOW = Date.UTC(2026, 11, 4, 12);
const h = (n: number) => new Date(NOW + n * 3_600_000).toISOString();
const ago = (n: number) => h(-n);

describe('assessTourFreshness', () => {
  it('is silent for a fresh schedule with upcoming matches and odds', () => {
    expect(assessTourFreshness({ fixtures: { 1: [{ date: h(30) }], 2: [{ date: h(30) }] }, cachedAt: ago(1), odds: { total: 8, missing: 1 }, now: NOW })).toEqual([]);
  });

  it('flags a "next match" that already lies in the past (stale schedule) and names the age', () => {
    const i = assessTourFreshness({ fixtures: { 1: [{ date: ago(24 * 56) }], 2: [{ date: h(20) }] }, cachedAt: ago(24 * 56), now: NOW });
    expect(i).toHaveLength(1);
    expect(i[0].level).toBe('stale');
    expect(i[0].text).toMatch(/1 of 2 teams/);
    expect(i[0].text).toMatch(/56 days/);
  });

  it('does not flag a match that kicked off less than 3 h ago', () => {
    expect(assessTourFreshness({ fixtures: { 1: [{ date: ago(1) }] }, cachedAt: ago(0.5), now: NOW })).toEqual([]);
  });

  it('warns after a day and goes stale after three days when matches still look upcoming', () => {
    expect(assessTourFreshness({ fixtures: { 1: [{ date: h(5) }] }, cachedAt: ago(30), now: NOW })[0].level).toBe('warn');
    expect(assessTourFreshness({ fixtures: { 1: [{ date: h(5) }] }, cachedAt: ago(80), now: NOW })[0].level).toBe('stale');
  });

  it('says so when no team has an upcoming fixture', () => {
    const i = assessTourFreshness({ fixtures: { 1: [], 2: [] }, cachedAt: ago(2), now: NOW });
    expect(i[0]).toMatchObject({ level: 'stale' });
    expect(i[0].text).toMatch(/scores 0/);
  });

  it('mentions missing odds only when at least half are missing', () => {
    const base = { fixtures: { 1: [{ date: h(5) }] }, cachedAt: ago(1), now: NOW };
    expect(assessTourFreshness({ ...base, odds: { total: 10, missing: 4 } })).toEqual([]);
    expect(assessTourFreshness({ ...base, odds: { total: 10, missing: 5 } })[0].level).toBe('warn');
  });

  it('copes with no cachedAt and an empty league', () => {
    expect(assessTourFreshness({ fixtures: {}, cachedAt: null, now: NOW })).toEqual([]);
    expect(assessTourFreshness({ fixtures: { 1: [{ date: h(5) }] }, cachedAt: null, now: NOW })).toEqual([]);
  });
});

describe('assessTourFreshness — form and injury sources', () => {
  const base = { fixtures: { 1: [{ date: h(5) }] }, cachedAt: ago(1), now: NOW };

  it('stays silent for leagues without a Sofascore source and for fresh data', () => {
    expect(assessTourFreshness({ ...base, sofascore: null, injuriesUpdatedAt: ago(1) })).toEqual([]);
    expect(assessTourFreshness({ ...base, sofascore: { matches: 100, latestMatchAt: ago(24 * 3) }, injuriesUpdatedAt: ago(30) })).toEqual([]);
    expect(assessTourFreshness(base)).toEqual([]); // nothing loaded yet
  });

  it('warns when a Sofascore league has no imported matches', () => {
    const i = assessTourFreshness({ ...base, sofascore: { matches: 0, latestMatchAt: null } });
    expect(i).toHaveLength(1);
    expect(i[0]).toMatchObject({ level: 'warn' });
    expect(i[0].text).toMatch(/No Sofascore data/);
  });

  it('warns when the newest Sofascore match is more than 10 days old, naming the age', () => {
    const i = assessTourFreshness({ ...base, sofascore: { matches: 105, latestMatchAt: ago(24 * 13) } });
    expect(i[0].level).toBe('warn');
    expect(i[0].text).toMatch(/13 days/);
  });

  it('flags frozen injury flags: warn after 48 h, stale after 7 days', () => {
    expect(assessTourFreshness({ ...base, injuriesUpdatedAt: ago(60) })[0]).toMatchObject({ level: 'warn' });
    const stale = assessTourFreshness({ ...base, injuriesUpdatedAt: ago(24 * 9) })[0];
    expect(stale.level).toBe('stale');
    expect(stale.text).toMatch(/9 days/);
  });

  it('names ESPN as the schedule source in the age message', () => {
    const i = assessTourFreshness({ fixtures: { 1: [{ date: ago(24 * 5) }] }, cachedAt: ago(24 * 5), scheduleSource: 'espn', now: NOW });
    expect(i[0].text).toMatch(/ESPN schedule last updated 5 days ago/);
  });
});

describe('formatAge', () => {
  it('formats hours and days', () => {
    expect(formatAge(10 * 60_000)).toBe('less than an hour');
    expect(formatAge(5 * 3_600_000)).toBe('5 h');
    expect(formatAge(56 * 86_400_000)).toBe('56 days');
  });
});
