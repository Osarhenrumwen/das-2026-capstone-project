import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createEventService } from '../src/services/eventService.js';
import { createBookingService } from '../src/services/bookingService.js';
import { createWaitlistService } from '../src/services/waitlistService.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';

const START = new Date('2026-12-01T10:00:00.000Z');
const DEADLINE = new Date('2026-12-01T10:10:00.000Z');

async function setup({ paid = false, refundFailures = 0 } = {}) {
  let currentTime = new Date(START);
  const now = () => new Date(currentTime);

  const repository = createMemoryRepository();
  const events = createEventService({ repository });
  const paymentGateway = createMockPaymentGateway({ refundFailures });
  const waitlistService = createWaitlistService({ repository, now });
  const bookingService = createBookingService({
    repository,
    paymentGateway,
    waitlistService,
    now,
  });

  const event = await events.createEvent('org-1', {
    title: 'Lagos Tech Meetup',
    city: 'Lagos',
    startsAt: '2027-01-15T17:00:00Z',
  });

  const tier = await events.addTier('org-1', event.id, {
    name: 'General',
    priceCents: 500000,
    capacity: 1,
  });

  await events.publishEvent('org-1', event.id);

  const soldBooking = await bookingService.book('buyer-1', {
    tierId: tier.id,
    quantity: 1,
  });

  if (paid) {
    await bookingService.pay('buyer-1', soldBooking.reference, {
      paymentToken: 'tok_success',
    });
  }

  const entry = await waitlistService.join('ada', {
    tierId: tier.id,
    quantity: 1,
  });

  return {
    repository,
    tier,
    bookingService,
    waitlistService,
    paymentGateway,
    soldBooking,
    entry,
    setNow(value) {
      currentTime = new Date(value);
    },
  };
}

async function assertOfferCreated(repository, tier) {
  const offers = await repository.listActiveWaitlistOffers(tier.id);
  const updatedTier = await repository.findTier(tier.id);

  assert.equal(offers.length, 1, 'one active waitlist offer should be created');
  assert.equal(updatedTier.sold, 1, 'the offered seat should be reserved');
}

describe('booking and waitlist integration', () => {
  it('processes waitlist offers after successful pending booking cancellation', async () => {
    const { repository, tier, bookingService, soldBooking } = await setup();

    await bookingService.cancel('buyer-1', soldBooking.reference);

    await assertOfferCreated(repository, tier);
  });

  it('processes waitlist offers after scheduled pending booking expiry', async () => {
    const { repository, tier, bookingService, soldBooking, setNow } = await setup();

    setNow(DEADLINE);
    const expiredCount = await bookingService.expirePendingBookings();

    assert.equal(expiredCount, 1);
    await assertOfferCreated(repository, tier);
  });

  it('processes waitlist offers after pending booking expiry detected during late payment', async () => {
    const { repository, tier, bookingService, soldBooking, setNow } = await setup();

    setNow(DEADLINE);

    await assert.rejects(
      bookingService.pay('buyer-1', soldBooking.reference, {
        paymentToken: 'tok_success',
      }),
      { code: 'BOOKING_EXPIRED' },
    );

    await assertOfferCreated(repository, tier);
  });

  it('processes waitlist offers after successful refund finalisation', async () => {
    const { repository, tier, bookingService, soldBooking } = await setup({
      paid: true,
    });

    await bookingService.cancel('buyer-1', soldBooking.reference);

    await assertOfferCreated(repository, tier);
  });

  it('does not process waitlist offers after failed booking creation rollback', async () => {
    const { repository, tier, bookingService } = await setup();

    await repository.releaseSeats(tier.id, 1);

    repository.insertBooking = async () => {
      throw new Error('Simulated booking insertion failure');
    };

    await assert.rejects(
      bookingService.book('buyer-2', {
        tierId: tier.id,
        quantity: 1,
      }),
      /Simulated booking insertion failure/,
    );

    const offers = await repository.listActiveWaitlistOffers(tier.id);
    const updatedTier = await repository.findTier(tier.id);

    assert.equal(offers.length, 0, 'failed booking creation must not trigger an offer');
    assert.equal(updatedTier.sold, 0, 'the failed booking reservation should be rolled back');
  });

  it('does not process waitlist offers after failed refund processing', async () => {
    const { repository, tier, bookingService, soldBooking } = await setup({
      paid: true,
      refundFailures: 1,
    });

    await assert.rejects(
      bookingService.cancel('buyer-1', soldBooking.reference),
      { code: 'REFUND_FAILED' },
    );

    const offers = await repository.listActiveWaitlistOffers(tier.id);
    const updatedTier = await repository.findTier(tier.id);

    assert.equal(offers.length, 0, 'failed refund must not trigger an offer');
    assert.equal(updatedTier.sold, 1, 'the seat must remain reserved after failed refund');
  });
});
