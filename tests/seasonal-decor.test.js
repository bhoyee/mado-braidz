import { it, expect } from 'vitest';
import { DateTime } from 'luxon';
import { seasonalDecor } from '../src/services/seasonalDecor.js';

it('changes the greeting after Christmas and ends at the start of January 2 in salon time', () => {
  const at = (value) => DateTime.fromISO(value);
  expect(seasonalDecor({}, at('2026-12-25T18:00:00Z')).greeting).toContain(
    'Christmas',
  );
  expect(seasonalDecor({}, at('2026-12-26T05:00:00Z')).greeting).toContain(
    'fresh year',
  );
  expect(seasonalDecor({}, at('2027-01-02T04:59:59Z'))).not.toBeNull();
  expect(seasonalDecor({}, at('2027-01-02T05:00:00Z'))).toBeNull();
  expect(seasonalDecor({}, at('2027-12-06T18:00:00Z'))).toBeNull();
  expect(
    seasonalDecor(
      { seasonalDecor: { enabled: false } },
      at('2026-12-06T18:00:00Z'),
    ),
  ).toBeNull();
});
