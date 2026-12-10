import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createEventService } from '../src/services/eventService.js';
import { createBookingService } from '../src/services/bookingService.js';
import { createWaitlistService } from '../src/services/waitlistService.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';

async function setup({ capacity = 1, sold = 1, now = () => new Date('2026-12-09T12:00:00.000Z') } = {}) {
  const repository = createMemoryRepository();
  const events = createEventService({ repository });
  const bookings = createBookingService({
    repository,
    paymentGateway: createMockPaymentGateway(),
  });

  const event = await events.createEvent('org-1', {
    title: 'Lagos Tech Meetup',
    city: 'Lagos',
    startsAt: '2027-01-15T17:00:00Z',
  });

  const tier = await events.addTier('org-1', event.id, {
    name: 'General',
    priceCents: 500000,
    capacity,
  });

  await events.publishEvent('org-1', event.id);

  let soldBooking;
  if (sold > 0) {
    soldBooking = await bookings.book('buyer-1', {
      tierId: tier.id,
      quantity: sold,
    });

    await bookings.pay('buyer-1', soldBooking.reference, {
      paymentToken: 'tok_success',
    });
  }

  const waitlist = createWaitlistService({
    repository,
    now,
  });

  return { repository, tier, waitlist, bookings, soldBooking };
}

describe('waitlist service', () => {
  it('allows an attendee to join a sold-out tier', async () => {
    const { repository, tier, waitlist } = await setup();

    const entry = await waitlist.join('ada', {
      tierId: tier.id,
      quantity: 2,
    });

    assert.equal(entry.userId, 'ada');
    assert.equal(entry.eventId, tier.eventId);
    assert.equal(entry.tierId, tier.id);
    assert.equal(entry.quantity, 2);
    assert.equal(entry.status, 'waiting');
    assert.equal(entry.createdAt, '2026-12-09T12:00:00.000Z');

    assert.deepEqual(
      await repository.findActiveWaitlistEntry('ada', tier.id),
      entry,
    );
  });

  it('rejects joining when the tier is not sold out', async () => {
    const { tier, waitlist } = await setup({ capacity: 2, sold: 1 });

    await assert.rejects(
      waitlist.join('ada', { tierId: tier.id, quantity: 1 }),
      { code: 'NOT_SOLD_OUT' },
    );
  });

  it('rejects an attendee who is already on the waitlist', async () => {
    const { tier, waitlist } = await setup();

    await waitlist.join('ada', { tierId: tier.id, quantity: 1 });

    await assert.rejects(
      waitlist.join('ada', { tierId: tier.id, quantity: 1 }),
      { code: 'ALREADY_ON_WAITLIST' },
    );
  });

  it('prevents simultaneous duplicate waitlist entries', async () => {
    const { tier, waitlist } = await setup();

    const results = await Promise.allSettled([
      waitlist.join('ada', { tierId: tier.id, quantity: 1 }),
      waitlist.join('ada', { tierId: tier.id, quantity: 1 }),
    ]);

    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter(
      (result) => result.status === 'rejected'
        && result.reason.code === 'ALREADY_ON_WAITLIST',
    ).length, 1);
  });
});




it('creates offers in FIFO order and reserves seats immediately', async () => {
  const { repository, tier, waitlist, bookings, soldBooking } = await setup({
    capacity: 3,
    sold: 3,
  });

  const first = await waitlist.join('ada', {
    tierId: tier.id,
    quantity: 2,
  });

  const second = await waitlist.join('ben', {
    tierId: tier.id,
    quantity: 1,
  });

  await bookings.cancel('buyer-1', soldBooking.reference);

  const offers = await waitlist.processOffers();

  assert.equal(offers.length, 2);
  assert.equal(offers[0].waitlistId, first.id);
  assert.equal(offers[1].waitlistId, second.id);

  const updatedTier = await repository.findTier(tier.id);
  assert.equal(updatedTier.sold, 3);
});

it('accepts an offer without reserving seats twice and starts a separate payment hold', async () => {
  const { repository, tier, waitlist, bookings, soldBooking } = await setup();

  await waitlist.join('ada', {
    tierId: tier.id,
    quantity: 1,
  });

  await bookings.cancel('buyer-1', soldBooking.reference);

  const [offer] = await waitlist.processOffers();
  const booking = await waitlist.acceptOffer('ada', offer.id);

  assert.equal(booking.status, 'pending');
  assert.equal(booking.quantity, 1);
  assert.equal(booking.createdAt, '2026-12-09T12:00:00.000Z');
  assert.equal(booking.holdUntil, '2026-12-09T12:10:00.000Z');

  const updatedTier = await repository.findTier(tier.id);
  assert.equal(updatedTier.sold, 1);

  const updatedOffer = await repository.findWaitlistOfferById(offer.id);
  assert.equal(updatedOffer.status, 'accepted');
});

it('prevents another attendee from accepting an offer', async () => {
  const { repository, tier, waitlist, bookings, soldBooking } = await setup();

  await waitlist.join('ada', {
    tierId: tier.id,
    quantity: 1,
  });

  await bookings.cancel('buyer-1', soldBooking.reference);

  const [offer] = await waitlist.processOffers();

  await assert.rejects(
    waitlist.acceptOffer('ben', offer.id),
    { code: 'FORBIDDEN' },
  );

  const updatedTier = await repository.findTier(tier.id);
  assert.equal(updatedTier.sold, 1);

  const updatedOffer = await repository.findWaitlistOfferById(offer.id);
  assert.equal(updatedOffer.status, 'active');
});


it('expires an offer, releases its seat and requeues the attendee at the end', async () => {
  let currentTime = '2026-12-09T12:00:00.000Z';

  const { repository, tier, waitlist, bookings, soldBooking } = await setup({
    now: () => new Date(currentTime),
  });

  const first = await waitlist.join('ada', {
    tierId: tier.id,
    quantity: 1,
  });

  const second = await waitlist.join('ben', {
    tierId: tier.id,
    quantity: 1,
  });

  await bookings.cancel('buyer-1', soldBooking.reference);

  const [offer] = await waitlist.processOffers();

  assert.equal(offer.waitlistId, first.id);

  currentTime = '2026-12-09T12:10:00.000Z';

  const expiredCount = await waitlist.expireOffers();

  assert.equal(expiredCount, 1);

  const updatedTier = await repository.findTier(tier.id);
  assert.equal(updatedTier.sold, 0);

  const updatedOffer = await repository.findWaitlistOfferById(offer.id);
  assert.equal(updatedOffer.status, 'expired');

  const waitingEntries = await repository.listWaitingWaitlistEntries(tier.id);

  assert.deepEqual(
    waitingEntries.map((entry) => entry.userId),
    ['ben', 'ada'],
  );

  assert.equal(waitingEntries[0].id, second.id);
  assert.notEqual(waitingEntries[1].id, first.id);
});

it('returns OFFER_EXPIRED when an attendee accepts after the deadline', async () => {
  let currentTime = '2026-12-09T12:00:00.000Z';

  const { repository, tier, waitlist, bookings, soldBooking } = await setup({
    now: () => new Date(currentTime),
  });

  await waitlist.join('ada', {
    tierId: tier.id,
    quantity: 1,
  });

  await bookings.cancel('buyer-1', soldBooking.reference);

  const [offer] = await waitlist.processOffers();

  currentTime = '2026-12-09T12:10:00.000Z';

  await assert.rejects(
    waitlist.acceptOffer('ada', offer.id),
    { code: 'OFFER_EXPIRED' },
  );

  const updatedOffer = await repository.findWaitlistOfferById(offer.id);
  assert.equal(updatedOffer.status, 'expired');

  const updatedTier = await repository.findTier(tier.id);
  assert.equal(updatedTier.sold, 0);
});

it('does not skip the oldest waitlist request when it cannot fit', async () => {
  const { repository, tier, waitlist, bookings, soldBooking } = await setup({
    capacity: 2,
    sold: 2,
  });

  const first = await waitlist.join('ada', {
    tierId: tier.id,
    quantity: 3,
  });

  const second = await waitlist.join('ben', {
    tierId: tier.id,
    quantity: 1,
  });

  await bookings.cancel('buyer-1', soldBooking.reference);

  const offers = await waitlist.processOffers();

  assert.equal(offers.length, 0);

  const updatedTier = await repository.findTier(tier.id);
  assert.equal(updatedTier.sold, 0);

  const waitingEntries = await repository.listWaitingWaitlistEntries(tier.id);

  assert.deepEqual(
    waitingEntries.map((entry) => entry.id),
    [first.id, second.id],
  );
});
