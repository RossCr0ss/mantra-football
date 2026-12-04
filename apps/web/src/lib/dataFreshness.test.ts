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

describe('formatAge', () => {
  it('formats hours and days', () => {
    expect(formatAge(10 * 60_000)).toBe('less than an hour');
    expect(formatAge(5 * 3_600_000)).toBe('5 h');
    expect(formatAge(56 * 86_400_000)).toBe('56 days');
  });
});
