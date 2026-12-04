import { describe, expect, it } from 'vitest';
import {
  MODULES, getSlotPenalty, assignModule, effectiveScore, defenceBonusPoints, defenderSlotIndexes,
  assignmentDefenceBonus, assignmentScore, improveAssignment, pickBestModule, pickTopModules, solveModule, SCORE_UNITS_PER_MANTRA_POINT, type EnrichedPlayer,
} from './tourModules';
import { makePlayer } from './testUtils';
import { effectivePositionGroup } from './positionGroups';
import type { MantraPosition } from '@/types/squad';
import type { ScoreBreakdown } from './tourScoring';

const bd = (total: number, startProb = 1): ScoreBreakdown => ({
  total, baseRating: 7, expectedPoints: 7.5, startProb, rating: 10, context: 0, attack: 0, availability: startProb * 100,
});

function enriched(id: number, pos: MantraPosition, group: 'GK' | 'DEF' | 'MID' | 'FWD', total: number): EnrichedPlayer {
  return { ...makePlayer({ id, mantraPositions: [pos], positionGroup: group }), scoreBreakdown: bd(total) } as unknown as EnrichedPlayer;
}

describe('MODULES', () => {
  it('every formation has exactly 10 outfield slots', () => {
    for (const m of MODULES) expect(m.slots, m.name).toHaveLength(10);
  });
});

describe('getSlotPenalty', () => {
  it('is 0 for a native player, negative when out of position, undefined when incompatible', () => {
    expect(getSlotPenalty(['CB'], ['CB'])).toBe(0);
    expect(getSlotPenalty(['CB'], ['LB'])).toBe(-1.5);
    expect(getSlotPenalty(['CB'], ['ST'])).toBeUndefined();
  });

  it('takes the best penalty across accepted slot positions and player positions', () => {
    expect(getSlotPenalty(['DM', 'CM'], ['CM'])).toBe(0);
    expect(getSlotPenalty(['FW', 'ST'], ['AM', 'ST'])).toBe(0);
  });
});

describe('assignModule', () => {
  // A full 4-4-2-compatible squad plus an extra GK.
  const squad: EnrichedPlayer[] = [
    enriched(1, 'GK', 'GK', 50), enriched(2, 'GK', 'GK', 40),
    enriched(3, 'RB', 'DEF', 30), enriched(4, 'CB', 'DEF', 30), enriched(5, 'CB', 'DEF', 29), enriched(6, 'LB', 'DEF', 28),
    enriched(7, 'WB', 'DEF', 20), enriched(8, 'CM', 'MID', 35), enriched(9, 'DM', 'MID', 25), enriched(10, 'WB', 'DEF', 19),
    enriched(11, 'ST', 'FWD', 45), enriched(12, 'FW', 'FWD', 44),
  ];
  const m442 = MODULES.find((m) => m.name === '4-4-2')!;

  it('fills GK + 10 slots with unique players and picks the best GK', () => {
    const r = assignModule(squad, m442.slots)!;
    expect(r).not.toBeNull();
    expect(r.ids).toHaveLength(11);
    expect(r.ids[0]).toBe(1);
    expect(new Set(r.ids).size).toBe(11);
    expect(r.penalty).toHaveLength(11);
  });

  it('returns null when there is no goalkeeper or a slot cannot be filled', () => {
    expect(assignModule(squad.filter((p) => p.positionGroup !== 'GK'), m442.slots)).toBeNull();
    expect(assignModule(squad.filter((p) => p.mantraPositions[0] !== 'ST' && p.mantraPositions[0] !== 'FW'), m442.slots)).toBeNull();
  });
});

describe('effectiveScore', () => {
  it('does not change the score for pen = 0', () => {
    expect(effectiveScore(bd(42), 0)).toBe(42);
  });
  it('subtracts the malus linearly: pen × SCORE_UNITS_PER_MANTRA_POINT', () => {
    expect(effectiveScore(bd(42), -1.5)).toBeCloseTo(42 - 1.5 * SCORE_UNITS_PER_MANTRA_POINT);
    expect(effectiveScore(bd(60), -3)).toBeCloseTo(60 - 3 * SCORE_UNITS_PER_MANTRA_POINT);
  });
  it('only costs points when the player actually starts (× start probability)', () => {
    expect(effectiveScore(bd(42, 0.5), -1.5)).toBeCloseTo(42 - 1.5 * SCORE_UNITS_PER_MANTRA_POINT * 0.5);
  });
  it('is floored at 0', () => {
    expect(effectiveScore(bd(10), -3)).toBe(0);
  });
});

describe('defenceBonusPoints (tiers from the official rules)', () => {
  it.each([
    [6.0, 0], [6.99, 0], [7.0, 1], [7.24, 1], [7.25, 2], [7.49, 2], [7.5, 3], [7.74, 3], [7.75, 4], [7.99, 4], [8.0, 5], [9.5, 5],
  ])('average %f → %i', (avg, pts) => {
    expect(defenceBonusPoints(avg)).toBe(pts);
  });

  it("matches the rules page example: (6.4 + 8.1 + 7.8 + 7.2) / 4 = 7.375 → 2", () => {
    expect(defenceBonusPoints((6.4 + 8.1 + 7.8 + 7.2) / 4)).toBe(2);
  });
});

describe('defenderSlotIndexes', () => {
  const slotsOf = (name: string) => MODULES.find((m) => m.name === name)!.slots;

  it('counts the back line only: 4 in 4-x-x, 3 in 3-x-x (wing-backs excluded)', () => {
    expect(defenderSlotIndexes(slotsOf('4-3-3'))).toEqual([0, 1, 2, 3]);
    expect(defenderSlotIndexes(slotsOf('4-4-2'))).toEqual([0, 1, 2, 3]);
    expect(defenderSlotIndexes(slotsOf('3-4-3'))).toEqual([0, 1, 2]);
    expect(defenderSlotIndexes(slotsOf('3-5-2'))).toEqual([0, 1, 2]);
  });

  it('a slot that also accepts a non-defender is not a defender slot', () => {
    expect(defenderSlotIndexes([['CB'], ['CB', 'DM'], ['WB', 'W'], ['RB', 'CB']])).toEqual([0, 3]);
  });

  it('every formation has a 3- or 4-man back line', () => {
    for (const m of MODULES) expect([3, 4], m.name).toContain(defenderSlotIndexes(m.slots).length);
  });
});

describe('assignment defence bonus and score', () => {
  const m433 = MODULES.find((m) => m.name === '4-3-3')!;
  const withRating = (id: number, pos: MantraPosition, group: 'GK' | 'DEF' | 'MID' | 'FWD', total: number, baseRating: number): EnrichedPlayer => {
    const p = enriched(id, pos, group, total);
    return { ...p, scoreBreakdown: { ...p.scoreBreakdown, baseRating } } as EnrichedPlayer;
  };

  // ids: GK, then slots RB CB CB LB | DM/CM CM DM | W/FW FW/ST W/FW
  const roster = (defRating: number) => [
    withRating(1, 'GK', 'GK', 50, 6.5),
    withRating(2, 'RB', 'DEF', 30, defRating), withRating(3, 'CB', 'DEF', 30, defRating),
    withRating(4, 'CB', 'DEF', 30, defRating), withRating(5, 'LB', 'DEF', 30, defRating),
    withRating(6, 'DM', 'MID', 30, 6.0), withRating(7, 'CM', 'MID', 30, 6.0), withRating(8, 'DM', 'MID', 30, 6.0),
    withRating(9, 'W', 'FWD', 30, 6.0), withRating(10, 'ST', 'FWD', 30, 6.0), withRating(11, 'FW', 'FWD', 30, 6.0),
  ];
  const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const assignment = { ids, penalty: new Array(11).fill(0) };

  it('uses the average base rating of the defenders (not the goalkeeper or other lines)', () => {
    const byId = new Map(roster(7.6).map((p) => [p.id, p]));
    expect(assignmentDefenceBonus(assignment, byId, m433.slots)).toBe(3);   // 7.6 → 7.50–7.74
    expect(assignmentDefenceBonus(assignment, new Map(roster(6.5).map((p) => [p.id, p])), m433.slots)).toBe(0);
  });

  it('ignores the out-of-position malus (only the base score counts)', () => {
    const byId = new Map(roster(7.6).map((p) => [p.id, p]));
    const penalised = { ids, penalty: [0, -3, -3, -3, -3, 0, 0, 0, 0, 0, 0] };
    expect(assignmentDefenceBonus(penalised, byId, m433.slots)).toBe(3);
  });

  it('adds the bonus to the total at SCORE_UNITS_PER_MANTRA_POINT per point', () => {
    const lo = new Map(roster(6.5).map((p) => [p.id, p]));
    const hi = new Map(roster(8.0).map((p) => [p.id, p]));
    expect(assignmentScore(assignment, hi, m433.slots) - assignmentScore(assignment, lo, m433.slots))
      .toBeCloseTo(5 * SCORE_UNITS_PER_MANTRA_POINT);
  });
});

describe('pickBestModule', () => {
  // Squad that can only fill 3-back formations: no full-back (RB/LB) at all.
  const threeBackSquad: EnrichedPlayer[] = [
    enriched(1, 'GK', 'GK', 50),
    enriched(2, 'CB', 'DEF', 30), enriched(3, 'CB', 'DEF', 30), enriched(4, 'CB', 'DEF', 30),
    enriched(5, 'WB', 'DEF', 25), enriched(6, 'WB', 'DEF', 25),
    enriched(7, 'DM', 'MID', 30), enriched(8, 'CM', 'MID', 30), enriched(9, 'CM', 'MID', 30),
    enriched(10, 'W', 'FWD', 30), enriched(11, 'ST', 'FWD', 40), enriched(12, 'FW', 'FWD', 35), enriched(13, 'AM', 'MID', 30),
  ];

  it('chooses among feasible formations only and fills GK + 10 unique slots', () => {
    const r = pickBestModule(threeBackSquad)!;
    expect(r.moduleName.startsWith('3-')).toBe(true);
    expect(new Set(r.assignment.ids).size).toBe(11);
    expect(r.defenceBonus).toBeGreaterThanOrEqual(0);
    expect(r.defenceBonus).toBeLessThanOrEqual(5);
  });

  it('honours a pinned formation, and returns null when it is infeasible', () => {
    expect(pickBestModule(threeBackSquad, '3-5-2')?.moduleName).toBe('3-5-2');
    expect(pickBestModule(threeBackSquad, 'no-such-module')).toBeNull();
    // no goalkeeper → nothing is feasible
    expect(pickBestModule(threeBackSquad.filter((p) => p.positionGroup !== 'GK'))).toBeNull();
  });

  it('includes the defence bonus of the chosen back line', () => {
    const withBackLineRating = (rating: number) => threeBackSquad.map((p) =>
      p.mantraPositions[0] === 'CB'
        ? ({ ...p, scoreBreakdown: { ...p.scoreBreakdown, baseRating: rating } } as EnrichedPlayer)
        : p);
    expect(pickBestModule(withBackLineRating(6.5))!.defenceBonus).toBe(0);
    expect(pickBestModule(withBackLineRating(7.3))!.defenceBonus).toBe(2);
    expect(pickBestModule(withBackLineRating(8.2))!.defenceBonus).toBe(5);
  });
});

describe('improveAssignment', () => {
  const rated = (id: number, pos: MantraPosition, group: 'GK' | 'DEF' | 'MID' | 'FWD', total: number, baseRating: number): EnrichedPlayer => {
    const p = enriched(id, pos, group, total);
    return { ...p, scoreBreakdown: { ...p.scoreBreakdown, baseRating } } as EnrichedPlayer;
  };
  const m352 = MODULES.find((m) => m.name === '3-5-2')!;
  const byIdOf = (ps: EnrichedPlayer[]) => new Map(ps.map((p) => [p.id, p]));

  // Three CBs score 30 each at rating 7.0 (avg 7.0 → bonus 1). A 4th CB scores 28 but is rated 8.4:
  // swapping him in costs 2 score units and lifts the average to 7.47 (bonus 2 → +15 units).
  const squad: EnrichedPlayer[] = [
    rated(1, 'GK', 'GK', 50, 6.5),
    rated(2, 'CB', 'DEF', 30, 7.0), rated(3, 'CB', 'DEF', 30, 7.0), rated(4, 'CB', 'DEF', 30, 7.0), rated(5, 'CB', 'DEF', 28, 8.4),
    rated(6, 'WB', 'DEF', 25, 6.5), rated(7, 'WB', 'DEF', 25, 6.5),
    rated(8, 'DM', 'MID', 30, 6.5), rated(9, 'DM', 'MID', 30, 6.5), rated(10, 'CM', 'MID', 30, 6.5),
    rated(11, 'ST', 'FWD', 40, 6.5), rated(12, 'FW', 'FWD', 38, 6.5),
  ];

  it('swaps in a lower-scored defender when that lifts the back line to the next bonus tier', () => {
    const greedy = assignModule(squad, m352.slots)!;
    expect(greedy.ids.slice(1, 4).sort()).toEqual([2, 3, 4]);                 // greedy keeps the three 30-score CBs
    const improved = improveAssignment(greedy, squad, m352.slots);
    expect(improved.ids.slice(1, 4)).toContain(5);
    const byId = byIdOf(squad);
    expect(assignmentDefenceBonus(improved, byId, m352.slots)).toBe(2);
    expect(assignmentScore(improved, byId, m352.slots)).toBeGreaterThan(assignmentScore(greedy, byId, m352.slots));
    expect(pickBestModule(squad, '3-5-2')!.defenceBonus).toBe(2);
  });

  it('never makes an assignment worse, keeps players unique, the GK fixed and every slot eligible', () => {
    const byId = byIdOf(squad);
    for (const mod of MODULES) {
      const greedy = assignModule(squad, mod.slots);
      if (!greedy) continue;
      const improved = improveAssignment(greedy, squad, mod.slots);
      expect(assignmentScore(improved, byId, mod.slots), mod.name).toBeGreaterThanOrEqual(assignmentScore(greedy, byId, mod.slots) - 1e-9);
      expect(new Set(improved.ids).size, mod.name).toBe(11);
      expect(improved.ids[0], mod.name).toBe(greedy.ids[0]);
      improved.ids.slice(1).forEach((id, i) => {
        const pen = getSlotPenalty(mod.slots[i], byId.get(id)!.mantraPositions);
        expect(pen, `${mod.name} slot ${i}`).toBeDefined();
        expect(improved.penalty[i + 1], `${mod.name} slot ${i} penalty`).toBe(pen);
      });
    }
  });

  it('is idempotent and leaves an already-optimal assignment untouched', () => {
    const once = improveAssignment(assignModule(squad, m352.slots)!, squad, m352.slots);
    expect(improveAssignment(once, squad, m352.slots)).toEqual(once);
  });

  describe('synthetic slots', () => {
    // 10 outfield slots: W and FW are deliberately mis-filled (FW-native at W, AM-native at FW).
    const slots: MantraPosition[][] = [['W'], ['FW'], ['CB'], ['CB'], ['CB'], ['RB'], ['LB'], ['DM'], ['CM'], ['ST']];
    const roster: EnrichedPlayer[] = [
      rated(1, 'GK', 'GK', 50, 6.5),
      rated(2, 'FW', 'FWD', 30, 6.5), rated(3, 'AM', 'MID', 30, 6.5),
      rated(4, 'CB', 'DEF', 30, 6.5), rated(5, 'CB', 'DEF', 30, 6.5), rated(6, 'CB', 'DEF', 30, 6.5),
      rated(7, 'RB', 'DEF', 30, 6.5), rated(8, 'LB', 'DEF', 30, 6.5),
      rated(9, 'DM', 'MID', 30, 6.5), rated(10, 'CM', 'MID', 30, 6.5), rated(11, 'ST', 'FWD', 30, 6.5),
    ];

    it('swaps two slots and records each player\'s own new penalty', () => {
      // FW at W: -3, AM at FW: -3. After the swap: AM at W = -1.5, FW at FW = 0.
      const start = { ids: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], penalty: [0, -3, -3, 0, 0, 0, 0, 0, 0, 0, 0] };
      const improved = improveAssignment(start, roster, slots);
      expect(improved.ids.slice(1, 3)).toEqual([3, 2]);
      expect(improved.penalty.slice(0, 3)).toEqual([0, -1.5, 0]);
    });

    it('only takes strictly better moves (an equal spare player does not replace the incumbent)', () => {
      const clone = rated(99, 'CB', 'DEF', 30, 6.5);
      const start = { ids: [1, 3, 2, 4, 5, 6, 7, 8, 9, 10, 11], penalty: [0, -1.5, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      const better = improveAssignment(start, roster, slots);        // reach a local optimum first
      expect(improveAssignment(better, [...roster, clone], slots, 1)).toEqual(better);  // one step: a zero-gain move must not be taken
    });
  });

  it('respects the iteration cap', () => {
    const greedy = assignModule(squad, m352.slots)!;
    expect(improveAssignment(greedy, squad, m352.slots, 0)).toEqual(greedy);
  });
});

// ─── Exact solver / top formations ───────────────────────────────────────────

/** Deterministic pseudo-random numbers so the "random squads" are the same on every run. */
function seeded(seed: number) {
  let s = seed;
  return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
}

function randomSquad(rnd: () => number): EnrichedPlayer[] {
  const spec: [MantraPosition[], 'GK' | 'DEF' | 'MID' | 'FWD', number][] = [
    [['GK'], 'GK', 3], [['CB'], 'DEF', 5], [['RB'], 'DEF', 2], [['LB'], 'DEF', 2], [['WB'], 'DEF', 2],
    [['DM'], 'MID', 2], [['CM'], 'MID', 3], [['AM'], 'MID', 2], [['W'], 'FWD', 2], [['FW'], 'FWD', 1], [['ST'], 'FWD', 2],
    [['CM', 'DM'], 'MID', 1], [['AM', 'W'], 'MID', 1],
  ];
  const out: EnrichedPlayer[] = [];
  let id = 1;
  for (const [pos, group, n] of spec) {
    for (let i = 0; i < n; i++) {
      const startProb = 0.5 + rnd() * 0.5;
      const total = rnd() < 0.2 ? 0 : rnd() * 55;
      const p = enriched(id++, pos[0], group, total);
      out.push({
        ...p, mantraPositions: pos,
        scoreBreakdown: { ...p.scoreBreakdown, startProb, baseRating: 6.2 + rnd() * 1.2, expectedPoints: 5 + total / 15 / startProb },
      } as EnrichedPlayer);
    }
  }
  return out;
}

describe('solveModule (exact)', () => {
  it('is never worse than the greedy + hill-climb fill, and strictly better on some random squads', () => {
    const rnd = seeded(2024);
    let strictlyBetter = 0;
    for (let t = 0; t < 12; t++) {
      const squad = randomSquad(rnd);
      const byId = new Map(squad.map((p) => [p.id, p]));
      for (const mod of MODULES) {
        const heur = improveAssignment(assignModule(squad, mod.slots)!, squad, mod.slots);
        const exact = solveModule(squad, mod.slots)!;
        const gap = assignmentScore(exact, byId, mod.slots) - assignmentScore(heur, byId, mod.slots);
        expect(gap, `${mod.name} #${t}`).toBeGreaterThanOrEqual(-1e-6);
        if (gap > 1e-6) strictlyBetter++;
        expect(new Set(exact.ids).size).toBe(11);
        exact.ids.slice(1).forEach((id, i) => {
          expect(exact.penalty[i + 1]).toBe(getSlotPenalty(mod.slots[i], byId.get(id)!.mantraPositions));
        });
      }
    }
    expect(strictlyBetter).toBeGreaterThan(0);
  });

  it('matches a brute-force search over every assignment (incl. the defence-bonus tiers)', () => {
    const slots: MantraPosition[][] = [['CB'], ['CB'], ['WB', 'CB'], ['DM', 'CM'], ['AM', 'FW']];
    const rnd = seeded(7);
    for (let t = 0; t < 30; t++) {
      const pool: [MantraPosition, 'DEF' | 'MID' | 'FWD'][] = [['CB', 'DEF'], ['CB', 'DEF'], ['CB', 'DEF'], ['WB', 'DEF'], ['DM', 'MID'], ['CM', 'MID'], ['AM', 'MID'], ['FW', 'FWD'], ['W', 'FWD']];
      const squad: EnrichedPlayer[] = [enriched(100, 'GK', 'GK', 40)];
      pool.forEach(([pos, g], i) => {
        const p = enriched(i + 1, pos, g, rnd() < 0.2 ? 0 : rnd() * 50);
        squad.push({ ...p, scoreBreakdown: { ...p.scoreBreakdown, baseRating: 6.4 + rnd() * 1.4, startProb: 0.6 + rnd() * 0.4 } } as EnrichedPlayer);
      });
      const byId = new Map(squad.map((p) => [p.id, p]));
      const outfield = squad.filter((p) => p.id !== 100);

      let best = -Infinity;
      const place = (k: number, used: number[], ids: number[], pens: number[]) => {
        if (k === slots.length) { best = Math.max(best, assignmentScore({ ids: [100, ...ids], penalty: [0, ...pens] }, byId, slots)); return; }
        for (const p of outfield) {
          if (used.includes(p.id)) continue;
          const pen = getSlotPenalty(slots[k], p.mantraPositions);
          if (pen !== undefined) place(k + 1, [...used, p.id], [...ids, p.id], [...pens, pen]);
        }
      };
      place(0, [], [], []);

      const got = solveModule(squad, slots);
      if (best === -Infinity) { expect(got).toBeNull(); continue; }
      expect(assignmentScore(got!, byId, slots)).toBeCloseTo(best, 6);
    }
  });

  it('returns null without a goalkeeper or when a slot has no eligible player', () => {
    const m433 = MODULES.find((m) => m.name === '4-3-3')!;
    expect(solveModule([enriched(2, 'CB', 'DEF', 30)], m433.slots)).toBeNull();
    expect(solveModule([enriched(1, 'GK', 'GK', 50)], m433.slots)).toBeNull();
  });

  it('prefers the player with higher expected points among players floored to a score of 0', () => {
    const slots: MantraPosition[][] = [['CB']];
    const weak = (id: number, expectedPoints: number): EnrichedPlayer => {
      const p = enriched(id, 'CB', 'DEF', 0);
      return { ...p, scoreBreakdown: { ...p.scoreBreakdown, expectedPoints, startProb: 0.8, baseRating: 6.5 } } as EnrichedPlayer;
    };
    // all three are below the replacement level (5.0) → total 0; the least bad one must still start.
    const squad = [enriched(1, 'GK', 'GK', 40), weak(2, 4.2), weak(3, 4.9), weak(4, 4.5)];
    expect(solveModule(squad, slots)!.ids[1]).toBe(3);
  });
});

describe('pickTopModules', () => {
  const squad = randomSquad(seeded(99));

  it('returns the three best distinct formations, best first, each with a full XI', () => {
    const top = pickTopModules(squad);
    expect(top).toHaveLength(3);
    expect(new Set(top.map((t) => t.moduleName)).size).toBe(3);
    expect(top[0].score).toBeGreaterThanOrEqual(top[1].score);
    expect(top[1].score).toBeGreaterThanOrEqual(top[2].score);
    for (const t of top) {
      expect(new Set(t.assignment.ids).size).toBe(11);
      expect(t.score).toBeCloseTo(t.playersScore + t.defenceBonus * SCORE_UNITS_PER_MANTRA_POINT, 9);
    }
    // the top-1 is exactly what pickBestModule returns, and no formation beats it
    expect(pickBestModule(squad)!.moduleName).toBe(top[0].moduleName);
    const all = pickTopModules(squad, null, MODULES.length);
    expect(all[0].moduleName).toBe(top[0].moduleName);
  });

  it('a pinned formation yields just that formation; infeasible formations are skipped', () => {
    expect(pickTopModules(squad, '4-3-3').map((t) => t.moduleName)).toEqual(['4-3-3']);
    expect(pickTopModules(squad, 'nope')).toEqual([]);
    expect(pickTopModules(squad.filter((p) => effectivePositionGroup(p) !== 'GK'))).toEqual([]);  // no goalkeeper → nothing feasible
  });
});
