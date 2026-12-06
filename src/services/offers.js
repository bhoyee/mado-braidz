import { DateTime } from 'luxon';
import { z } from 'zod';
export const OFFER_ZONE = 'America/New_York';
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (v) => DateTime.fromISO(v, { zone: OFFER_ZONE }).isValid,
    'Choose a valid date',
  );
export const offerInput = z
  .object({
    id: z.uuid(),
    name: z.string().trim().min(2).max(80),
    headline: z.string().trim().min(2).max(100),
    description: z.string().trim().max(240).default(''),
    enabled: z.boolean(),
    announcement: z.boolean(),
    hero: z.boolean(),
    type: z.enum(['fixed', 'percent']),
    amount: z.number().int().min(1).max(100000),
    minimumCents: z.number().int().min(0).max(10000000),
    mode: z.enum(['automatic', 'code']),
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9-]{0,30}$/)
      .default(''),
    startDate: day,
    endDate: day,
    styleIds: z.array(z.number().int().positive()).max(200).default([]),
    image: z
      .string()
      .regex(/^$|^\/media\/catalog\/[a-z0-9-]+\.webp$/)
      .default(''),
    artwork: z.boolean().default(false),
    imageVariants: z.unknown().optional(),
  })
  .superRefine((v, ctx) => {
    const lowestTotal =
      v.minimumCents -
      (v.type === 'fixed'
        ? v.amount
        : Math.floor((v.minimumCents * v.amount) / 100));
    if (lowestTotal < 50)
      ctx.addIssue({
        code: 'custom',
        message:
          'Set a minimum price that leaves at least $0.50 after the discount.',
        path: ['minimumCents'],
      });
    if (v.endDate < v.startDate)
      ctx.addIssue({
        code: 'custom',
        message: 'End date must follow the start date',
        path: ['endDate'],
      });
    if (v.type === 'percent' && v.amount > 100)
      ctx.addIssue({
        code: 'custom',
        message: 'Percentage cannot exceed 100',
        path: ['amount'],
      });
    if (v.mode === 'code' && !v.code)
      ctx.addIssue({
        code: 'custom',
        message: 'Enter a discount code',
        path: ['code'],
      });
    if (v.artwork && !v.image)
      ctx.addIssue({
        code: 'custom',
        message: 'Upload artwork first',
        path: ['image'],
      });
  });
export function offerDates(offer) {
  return {
    start: DateTime.fromISO(offer.startDate, { zone: OFFER_ZONE }).startOf(
      'day',
    ),
    end: DateTime.fromISO(offer.endDate, { zone: OFFER_ZONE })
      .plus({ days: 1 })
      .startOf('day'),
  };
}
export function activeOffers(settings, now = DateTime.utc()) {
  return (settings.offers?.items || []).flatMap((raw) => {
    const parsed = offerInput.safeParse(raw);
    if (!parsed.success || !parsed.data.enabled) return [];
    const offer = parsed.data;
    const { start, end } = offerDates(offer);
    return now >= start && now < end ? [offer] : [];
  });
}
export function offerDiscount(offer, styleId, stylePriceCents, startAt) {
  if (
    !Number.isSafeInteger(stylePriceCents) ||
    stylePriceCents < offer.minimumCents
  )
    return 0;
  if (offer.styleIds.length && !offer.styleIds.includes(styleId)) return 0;
  const visit = startAt ? DateTime.fromISO(startAt, { setZone: true }) : null;
  const { start, end } = offerDates(offer);
  if (!visit?.isValid || visit < start || visit >= end) return 0;
  return Math.min(
    stylePriceCents,
    offer.type === 'fixed'
      ? offer.amount
      : Math.floor((stylePriceCents * offer.amount) / 100),
  );
}
export function bestOffer(settings, selection, stylePriceCents, now) {
  return activeOffers(settings, now)
    .filter(
      (o) =>
        o.mode === 'automatic' ||
        o.code === (selection.promoCode || '').trim().toUpperCase(),
    )
    .map((offer) => ({
      offer,
      cents: offerDiscount(
        offer,
        selection.styleId,
        stylePriceCents,
        selection.startAt,
      ),
    }))
    .filter((o) => o.cents > 0)
    .sort((a, b) => b.cents - a.cents)[0];
}
export function publicOffer(settings, now) {
  const offer = activeOffers(settings, now).find(
    (o) => o.hero || o.announcement,
  );
  return offer
    ? {
        ...offer,
        saving:
          offer.type === 'fixed'
            ? `$${offer.amount / 100} OFF`
            : `${offer.amount}% OFF`,
        minimum: `$${offer.minimumCents / 100}`,
        until: DateTime.fromISO(offer.endDate).toFormat('MMMM d, yyyy'),
        expiresAt: offerDates(offer).end.toUTC().toISO(),
      }
    : null;
}
// A date change keeps the original campaign terms, but never its discount outside its visit window.
export function moveOfferPrice(snapshot, startAt) {
  if (!snapshot.promotion) return snapshot;
  const price = structuredClone(snapshot),
    old = price.discountCents || 0;
  price.discountCents = offerDiscount(
    price.promotion,
    price.styleId,
    price.stylePriceCents,
    startAt,
  );
  price.subtotalCents += old - price.discountCents;
  price.depositCents = Math.min(price.depositCents, price.subtotalCents);
  return price;
}
