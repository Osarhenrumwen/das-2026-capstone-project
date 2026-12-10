import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { createBookingService } from '../src/services/bookingService.js';
import { createEventService } from '../src/services/eventService.js';

const START = '2026-12-01T10:00:00.000Z';
const DEADLINE = '2026-12-01T10:10:00.000Z';

async function setup(createRepository) {
  let currentTime = new Date(START);
  const now = () => new Date(currentTime);
  const repository = createRepository();
  const events = createEventService({ repository });
  const gateway = createMockPaymentGateway();
  const bookings = createBookingService({ repository, paymentGateway: gateway, now });

  const event = await events.createEvent('org-1', {
    title: 'Lagos Tech Meetup',
    city: 'Lagos',
    startsAt: '2027-01-15T17:00:00Z',
  });

  const tier = await events.addTier('org-1', event.id, {
    name: 'General',
    priceCents: 500000,
    capacity: 10,
  });

  await events.publishEvent('org-1', event.id);

  const publicBooking = await bookings.book('ada', {
    tierId: tier.id,
    quantity: 2,
  });

  const booking = await repository.findBookingByReference(publicBooking.reference);

  return {
    repository,
    bookings,
    gateway,
    booking,
    tier,
    setNow(value) {
      currentTime = new Date(value);
    },
  };
}

const repositories = [
  ['memory', createMemoryRepository],
  ['SQLite', createSqliteRepository],
];

for (const [name, createRepository] of repositories) {
  describe(`${name} booking service expiry`, () => {
    it('expires an overdue pending booking and releases its seats exactly once', async () => {
      const { repository, bookings, booking, tier, setNow } = await setup(createRepository);

      try {
        setNow(DEADLINE);

        assert.equal(await bookings.expirePendingBookings(), 1);

        const expired = await repository.findBookingByReference(booking.reference);
        assert.equal(expired.status, 'cancelled');
        assert.equal(expired.cancelledAt, DEADLINE);
        assert.equal((await repository.findTier(tier.id)).sold, 0);

        assert.equal(await bookings.expirePendingBookings(), 0);
        assert.equal((await repository.findTier(tier.id)).sold, 0);
      } finally {
        repository.close();
      }
    });

    it('leaves a booking pending until its hold deadline is reached', async () => {
      const { repository, bookings, booking, tier, setNow } = await setup(createRepository);

      try {
        setNow('2026-12-01T10:09:59.999Z');

        assert.equal(await bookings.expirePendingBookings(), 0);
        assert.equal(
          (await repository.findBookingByReference(booking.reference)).status,
          'pending',
        );
        assert.equal((await repository.findTier(tier.id)).sold, 2);

        setNow(DEADLINE);

        assert.equal(await bookings.expirePendingBookings(), 1);
        assert.equal((await repository.findTier(tier.id)).sold, 0);
      } finally {
        repository.close();
      }
    });

    it('does not expire a paid booking or release its seats', async () => {
      const { repository, bookings, booking, tier, setNow } = await setup(createRepository);

      try {
        await bookings.pay('ada', booking.reference, {
          paymentToken: 'tok_success',
        });

        setNow(DEADLINE);

        assert.equal(await bookings.expirePendingBookings(), 0);
        assert.equal(
          (await repository.findBookingByReference(booking.reference)).status,
          'paid',
        );
        assert.equal((await repository.findTier(tier.id)).sold, 2);
      } finally {
        repository.close();
      }
    });
  });
}
