import { DateTime } from 'luxon';

// A temporary campaign, independent of pricing; it does not repeat next year.
export function seasonalDecor(settings = {}, now = DateTime.utc()) {
  const day = now.setZone('America/New_York').toISODate();
  if (
    settings.seasonalDecor?.enabled === false ||
    day < '2026-12-01' ||
    day >= '2027-01-02'
  )
    return null;
  return {
    greeting:
      day < '2026-12-26'
        ? 'A little Christmas sparkle. A beautiful new look.'
        : 'A fresh year. A beautiful new look.',
  };
}
