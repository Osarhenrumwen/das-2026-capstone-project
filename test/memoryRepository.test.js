import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createEventService } from '../src/services/eventService.js';
import { createBookingService } from '../src/services/bookingService.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';

async function setup() {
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
    capacity: 5,
  });

  await events.publishEvent('org-1', event.id);

  const booking = await bookings.book('ada', {
    tierId: tier.id,
    quantity: 2,
  });

  await bookings.pay('ada', booking.reference, {
    paymentToken: 'tok_success',
  });

  const storedBooking = await repository.findBookingByReference(booking.reference);
  return { repository, booking: storedBooking, tier };
}

function pendingRefund(booking) {
  return {
    id: 'refund-1',
    bookingId: booking.id,
    amountCents: 1000000,
    idempotencyKey: `refund-${booking.id}`,
    status: 'pending',
    createdAt: '2026-12-08T12:00:00.000Z',
  };
}

describe('memory repository waitlist operations', () => {
  it('creates and retrieves a waitlist entry using the expected object shape', async () => {
    const { repository, tier } = await setup();

    assert.equal(await repository.findActiveWaitlistEntry('ada', tier.id), undefined);

    const entry = {
      id: 'waitlist-1',
      userId: 'ada',
      eventId: tier.eventId,
      tierId: tier.id,
      quantity: 2,
      status: 'waiting',
      createdAt: '2026-12-09T10:00:00.000Z',
    };

    assert.deepEqual(await repository.insertWaitlistEntry(entry), entry);
    assert.deepEqual(await repository.findActiveWaitlistEntry('ada', tier.id), entry);
  });
});
describe('memory repository refund operations', () => {
  it('creates and retrieves a pending refund', async () => {
    const { repository, booking } = await setup();
    const refund = pendingRefund(booking);

    const created = await repository.createRefund(refund);
    const found = await repository.findRefundByBookingId(booking.id);

    assert.deepEqual(created, refund);
    assert.deepEqual(found, refund);
  });

  it('returns the existing refund instead of creating a duplicate for the same booking', async () => {
    const { repository, booking } = await setup();
    const refund = pendingRefund(booking);

    const first = await repository.createRefund(refund);
    const second = await repository.createRefund(refund);

    assert.deepEqual(second, first);
    assert.deepEqual(await repository.findRefundByBookingId(booking.id), first);
  });

  it('rejects a different idempotency key for an existing booking refund', async () => {
    const { repository, booking } = await setup();
    const refund = pendingRefund(booking);

    await repository.createRefund(refund);

    await assert.rejects(
      repository.createRefund({
        ...refund,
        id: 'refund-2',
        idempotencyKey: 'different-key',
      }),
    );
  });

  it('finalizes a refund, updates the booking and releases its seats', async () => {
    const { repository, booking, tier } = await setup();
    await repository.createRefund(pendingRefund(booking));

    const result = await repository.finalizeRefund({
      bookingId: booking.id,
      gatewayRef: 'gateway-ref-1',
      completedAt: '2026-12-08T12:05:00.000Z',
    });

    assert.equal(result.booking.status, 'refunded');
    assert.equal(result.refund.status, 'succeeded');
    assert.equal(result.refund.gatewayRef, 'gateway-ref-1');
    assert.equal((await repository.findTier(tier.id)).sold, 0);
  });

  it('does not release seats again when the same refund is finalized twice', async () => {
    const { repository, booking, tier } = await setup();
    await repository.createRefund(pendingRefund(booking));

    const input = {
      bookingId: booking.id,
      gatewayRef: 'gateway-ref-1',
      completedAt: '2026-12-08T12:05:00.000Z',
    };

    await repository.finalizeRefund(input);
    const second = await repository.finalizeRefund(input);

    assert.equal(second.booking.status, 'refunded');
    assert.equal(second.refund.status, 'succeeded');
    assert.equal((await repository.findTier(tier.id)).sold, 0);
  });

  it('cancels a paid booking and releases its seats', async () => {
    const { repository, booking, tier } = await setup();

    const result = await repository.cancelBookingAndReleaseSeats({
      bookingId: booking.id,
      expectedStatus: 'paid',
      cancelledAt: '2026-12-08T12:10:00.000Z',
    });

    assert.equal(result.status, 'cancelled');
    assert.equal((await repository.findTier(tier.id)).sold, 0);
  });

  it('does not cancel a booking when its status does not match the expected status', async () => {
    const { repository, booking, tier } = await setup();

    const result = await repository.cancelBookingAndReleaseSeats({
      bookingId: booking.id,
      expectedStatus: 'pending',
      cancelledAt: '2026-12-08T12:10:00.000Z',
    });

    assert.equal(result, undefined);
    assert.equal((await repository.findBookingByReference(booking.reference)).status, 'paid');
    assert.equal((await repository.findTier(tier.id)).sold, 2);
  });
});

