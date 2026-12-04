import { describe, expect, it } from 'vitest';
import { YELLOW_CARD_BAN_THRESHOLD, yellowCardBanThreshold, yellowCardWarningThreshold } from './suspensionRules';

describe('yellow card thresholds', () => {
  it('uses 5 by default and the league override where one is set (Ukraine: 4)', () => {
    expect(yellowCardBanThreshold(47)).toBe(YELLOW_CARD_BAN_THRESHOLD);
    expect(yellowCardBanThreshold(441)).toBe(4);
    expect(yellowCardBanThreshold(99999)).toBe(YELLOW_CARD_BAN_THRESHOLD);
  });
  it('warns one yellow before the ban', () => {
    expect(yellowCardWarningThreshold(47)).toBe(4);
    expect(yellowCardWarningThreshold(441)).toBe(3);
  });
});
