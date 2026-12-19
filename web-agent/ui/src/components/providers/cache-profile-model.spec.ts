import { describe, expect, it } from 'vitest';
import { draftFromProfile, draftToProfile } from './cache-profile-model';

describe('cache-profile-model', () => {
  it('round-trips all override fields through draft', () => {
    const profile = {
      cacheMechanism: 'breakpoint' as const,
      cacheMinPrefixTokens: 2048,
      cacheReadMultiplier: 0.25,
      cacheWriteMultipliers: { '5m': 1.25, '1h': 2 },
      cacheDefaultTtl: '1h' as const,
      cacheUsageDialect: 'gateway',
      cacheUsagePaths: ['/usage/x', 'usage.y'],
      cacheHintsDisabled: ['retention'],
    };
    const draft = draftFromProfile(profile);
    expect(draft.mechanism).toBe('breakpoint');
    expect(draft.writes['5m']).toBe('1.25');
    expect(draftToProfile(draft)).toEqual({ ok: true, value: profile });
  });

  it('treats blank draft as empty override and validates numeric ranges', () => {
    const empty = draftFromProfile(null);
    expect(draftToProfile(empty)).toEqual({ ok: true, value: null });

    const badInteger = { ...empty, minPrefixTokens: '1.5' };
    const badIntegerResult = draftToProfile(badInteger);
    expect(badIntegerResult.ok).toBe(false);
    if (!badIntegerResult.ok) expect(badIntegerResult.error).toContain('整数');

    const badRange = draftToProfile({ ...empty, readMultiplier: '99' });
    expect(badRange.ok).toBe(false);
    if (!badRange.ok) expect(badRange.error).toContain('1');
  });

  it('splits usagePaths lines, trims blanks and deduplicates', () => {
    const draft = draftFromProfile(null);
    const result = draftToProfile({ ...draft, usagePaths: ' /usage/a \n\n /usage/a\nusage.b ' });
    expect(result).toEqual({ ok: true, value: { cacheUsagePaths: ['/usage/a', 'usage.b'] } });
  });
});
