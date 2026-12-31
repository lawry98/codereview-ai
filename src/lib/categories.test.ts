import { describe, expect, it } from 'vitest';

import { FINDING_CATEGORIES, LANGUAGE_IDS, SEVERITIES as CORE_SEVERITIES } from '@/core/review/schema';
import { CATEGORIES, SEVERITIES } from '@/lib/categories';
import { SUPPORTED_LANGUAGES } from '@/types';

describe('the lists the browser has of its own', () => {
  it("are core's, in the same order", () => {
    expect(SEVERITIES).toEqual(CORE_SEVERITIES);
    expect(CATEGORIES).toEqual(FINDING_CATEGORIES);
    expect(SUPPORTED_LANGUAGES.map(({ value }) => value)).toEqual(LANGUAGE_IDS);
  });
});
