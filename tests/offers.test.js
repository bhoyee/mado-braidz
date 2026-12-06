import { it, expect } from 'vitest';
import { DateTime } from 'luxon';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  offerInput,
  publicOffer,
  moveOfferPrice,
} from '../src/services/offers.js';
import { priceBooking } from '../src/services/pricingService.js';
import { createBookingService } from '../src/services/bookingService.js';
import { memoryBookingRepository, validHold, now } from './fixtures/booking.js';
import { fixtureCatalog } from './fixtures/catalog.js';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createPaymentService } from '../src/services/paymentService.js';
import { fakeStripe, paymentConfig, paidEvent } from './fixtures/stripe.js';
export const offer = offerInput.parse({
  id: randomUUID(),
  name: 'Promo Offer',
  headline: 'Your next look. $30 less.',
  enabled: true,
  hero: true,
  announcement: true,
  type: 'fixed',
  amount: 3000,
  minimumCents: 16000,
  mode: 'automatic',
  startDate: '2026-12-01',
  endDate: '2027-03-15',
});
const at = DateTime.fromISO('2026-12-06T12:00:00Z');
async function catalog(price = 16000) {
  const data = await fixtureCatalog().load();
  data.styles[0].variants[0].priceCents = price;
  data.settings.offers = { items: [structuredClone(offer)] };
  return data;
}
const selection = { ...validHold, startAt: '2026-12-08T14:00:00Z' };
it('includes exactly $160, keeps the deposit and ignores submitted prices', async () => {
  const p = priceBooking(
    await catalog(),
    { ...selection, discountCents: 999999, subtotalCents: 1 },
    at,
  );
  expect(p).toMatchObject({
    stylePriceCents: 16000,
    originalSubtotalCents: 16000,
    discountCents: 3000,
    subtotalCents: 13000,
    depositCents: 3000,
    dueTodayCents: 3000,
    balanceAfterPaymentCents: 10000,
  });
  expect(
    priceBooking(await catalog(), { ...selection, paymentChoice: 'full' }, at)
      .dueTodayCents,
  ).toBe(13000);
});
it('does not count extras or unknown consultation prices toward eligibility', async () => {
  const data = await catalog(15000);
  expect(
    priceBooking(data, { ...selection, addonIds: [data.addons[0].id] }, at)
      .discountCents,
  ).toBe(0);
  data.styles[0].priceOnConsultation = true;
  expect(
    priceBooking(data, { ...selection, styleVariantId: undefined }, at)
      .discountCents,
  ).toBe(0);
});
it('uses Eastern midnight after March 15, including daylight-saving time', async () => {
  const data = await catalog();
  expect(
    priceBooking(data, selection, DateTime.fromISO('2026-12-01T04:59:59Z'))
      .discountCents,
  ).toBe(0);
  expect(
    priceBooking(data, { ...selection, startAt: '2027-03-16T03:59:59Z' }, at)
      .discountCents,
  ).toBe(3000);
  expect(
    priceBooking(data, { ...selection, startAt: '2027-03-16T04:00:00Z' }, at)
      .discountCents,
  ).toBe(0);
  expect(
    priceBooking(data, selection, DateTime.fromISO('2027-03-16T04:00:00Z'))
      .discountCents,
  ).toBe(0);
  expect(
    priceBooking(data, { ...selection, startAt: undefined }, at).discountCents,
  ).toBe(0);
});
it('handles codes, selected styles, percentages and no stacking', async () => {
  const data = await catalog();
  data.settings.offers.items[0] = {
    ...offer,
    mode: 'code',
    code: 'MADO30',
    styleIds: [1],
  };
  expect(priceBooking(data, selection, at).discountCents).toBe(0);
  expect(
    priceBooking(data, { ...selection, promoCode: 'mado30' }, at).discountCents,
  ).toBe(3000);
  data.settings.offers.items[0] = { ...offer, styleIds: [999] };
  expect(priceBooking(data, selection, at).discountCents).toBe(0);
  data.settings.offers.items = [
    offer,
    { ...offer, id: randomUUID(), type: 'percent', amount: 25 },
  ];
  expect(priceBooking(data, selection, at).discountCents).toBe(4000);
});
it('keeps original campaign terms but removes discounts for visits moved outside its dates', async () => {
  const price = priceBooking(await catalog(), selection, at),
    moved = moveOfferPrice(price, '2027-03-16T14:00:00Z');
  expect(moved.subtotalCents).toBe(16000);
  expect(moved.discountCents).toBe(0);
  expect(price.discountCents).toBe(3000);
  expect(moveOfferPrice(moved, selection.startAt).subtotalCents).toBe(13000);
});
it('saves the discounted hold snapshot independently of later campaign edits', async () => {
  const repo = await memoryBookingRepository();
  repo.data.styles[0].variants[0].priceCents = 16000;
  repo.data.settings.offers = { items: [structuredClone(offer)] };
  const held = await createBookingService(
    repo,
    () => now,
    'x'.repeat(32),
  ).createHold(validHold);
  expect(held.price.subtotalCents).toBe(13000);
  repo.data.settings.offers.items[0].amount = 5000;
  expect(repo.rows[0].priceSnapshot.discountCents).toBe(3000);
});
it('restores the normal hero when paused or expired', async () => {
  const data = await catalog();
  expect(publicOffer(data.settings, at).saving).toBe('$30 OFF');
  expect(
    publicOffer(data.settings, DateTime.fromISO('2027-03-16T04:00:00Z')),
  ).toBeNull();
  const config = parseEnv({
      NODE_ENV: 'test',
      SESSION_SECRET: 'x'.repeat(40),
      DATABASE_URL: 'mysql://test:test@localhost/mado',
      UPLOAD_DIR: 'tmp/offer-test-uploads',
    }),
    app = createApp({ config, catalog: { load: async () => data } });
  data.settings.offers.items[0].startDate = DateTime.now()
    .minus({ days: 1 })
    .toISODate();
  data.settings.offers.items[0].endDate = DateTime.now()
    .plus({ days: 1 })
    .toISODate();
  let page = await request(app).get('/').expect(200);
  expect(page.text).toContain('class="promo-saving"');
  data.settings.offers.items[0].image = '/media/catalog/test-offer.webp';
  data.settings.offers.items[0].artwork = true;
  page = await request(app).get('/').expect(200);
  expect(page.text).toContain('class="promo-art promo-art-full"');
  expect(page.text).toContain('class="promo-art-link" href="/book"');
  const live = await request(app).get('/site/offer-fragment').expect(200);
  expect(live.headers['cache-control']).toBe('no-store');
  expect(live.text).toContain('data-artwork="true"');
  expect(live.text).toContain('class="promo-art-link" href="/book"');
  data.settings.offers.items[0].artwork = false;
  const textOffer = await request(app).get('/site/offer-fragment').expect(200);
  expect(textOffer.text).toContain('class="promo-saving"');
  expect(textOffer.text).not.toContain('class="promo-art-link"');
  data.settings.offers.items[0].artwork = true;
  for (const cls of [
    'promo-saving',
    'promo-eyebrow',
    'promo-terms',
    'promo-intro',
    'promo-applied',
  ])
    expect(page.text).not.toContain(`class="${cls}"`);
  data.settings.offers.items[0].artwork = false;
  page = await request(app).get('/').expect(200);
  expect(page.text).not.toContain('class="promo-art promo-art-full"');
  expect(page.text).toContain('class="promo-saving"');
  data.settings.offers.items[0].enabled = false;
  page = await request(app).get('/').expect(200);
  expect(page.text).not.toContain('class="promo-saving"');
  expect(page.text).toContain('id="hero-heading"');
});
it('charges Stripe the discounted total and confirms a duplicate webhook only once', async () => {
  const repo = await memoryBookingRepository();
  repo.data.styles[0].variants[0].priceCents = 16000;
  repo.data.settings.offers = { items: [structuredClone(offer)] };
  const hold = await createBookingService(
    repo,
    () => now,
    paymentConfig.SESSION_SECRET,
  ).createHold({ ...validHold, paymentChoice: 'full' });
  const provider = fakeStripe(),
    payments = createPaymentService(repo, provider, paymentConfig, () => now);
  const checkout = await payments.checkout(hold.ref, hold.manageToken);
  expect(
    provider.calls.create[0].params.line_items[0].price_data.unit_amount,
  ).toBe(13000);
  const event = paidEvent(provider.sessions.get(checkout.sessionId));
  await payments.handleEvent(event);
  await payments.handleEvent(event);
  expect(repo.rows[0]).toMatchObject({
    status: 'confirmed',
    paidCents: 13000,
    balanceCents: 0,
  });
  expect(repo.paymentRows).toHaveLength(1);
  await createBookingService(
    repo,
    () => now,
    paymentConfig.SESSION_SECRET,
  ).adminEdit(
    repo.rows[0].id,
    { ...validHold, startAt: '2027-04-12T14:00:00Z', notifyClient: false },
    { id: 1, role: 'owner' },
  );
  expect(repo.rows[0]).toMatchObject({
    subtotalCents: 16000,
    paidCents: 13000,
    balanceCents: 3000,
  });
  expect(repo.rows[0].priceSnapshot.discountCents).toBe(0);
});
