import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { openDatabase } from '../src/db/connection.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { createBookingService } from '../src/services/bookingService.js';
import { createEventService } from '../src/services/eventService.js';

const START = '2026-12-01T10:00:00.000Z';
const DEADLINE = '2026-12-01T10:10:00.000Z';

async function setup(createRepository) {
  const repository = createRepository();
  const now = () => new Date(START);
  const events = createEventService({ repository });
  const bookings = createBookingService({
    repository,
    paymentGateway: createMockPaymentGateway(),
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
    capacity: 10,
  });

  await events.publishEvent('org-1', event.id);

  const publicBooking = await bookings.book('ada', {
    tierId: tier.id,
    quantity: 2,
  });

  const booking = await repository.findBookingByReference(publicBooking.reference);

  return { repository, bookings, booking, tier };
}

const repositories = [
  ['memory', createMemoryRepository],
  ['SQLite', createSqliteRepository],
];

for (const [name, createRepository] of repositories) {
  describe(`${name} repository booking expiry`, () => {
    it('lists only pending bookings whose hold deadline has been reached', async () => {
      const { repository, booking } = await setup(createRepository);

      try {
        assert.equal(booking.holdUntil, DEADLINE);

        assert.deepEqual(
          await repository.listExpiredPendingBookings('2026-12-01T10:09:59.999Z'),
          [],
        );

        const expired = await repository.listExpiredPendingBookings(DEADLINE);

        assert.equal(expired.length, 1);
        assert.equal(expired[0].id, booking.id);
      } finally {
        repository.close();
      }
    });

    it('expires an eligible pending booking and releases its seats once', async () => {
      const { repository, booking, tier } = await setup(createRepository);

      try {
        const result = await repository.expirePendingBookingAndReleaseSeats({
          bookingId: booking.id,
          expiredAt: DEADLINE,
        });

        assert.equal(result.status, 'cancelled');
        assert.equal(result.cancelledAt, DEADLINE);
        assert.equal((await repository.findTier(tier.id)).sold, 0);

        const repeated = await repository.expirePendingBookingAndReleaseSeats({
          bookingId: booking.id,
          expiredAt: '2026-12-01T10:20:00.000Z',
        });

        assert.equal(repeated, undefined);
        assert.equal((await repository.findTier(tier.id)).sold, 0);
      } finally {
        repository.close();
      }
    });

    it('does not expire a paid booking or release its seats', async () => {
      const { repository, bookings, booking, tier } = await setup(createRepository);

      try {
        await bookings.pay('ada', booking.reference, {
          paymentToken: 'tok_success',
        });

        assert.deepEqual(
          await repository.listExpiredPendingBookings('2026-12-01T10:20:00.000Z'),
          [],
        );

        const result = await repository.expirePendingBookingAndReleaseSeats({
          bookingId: booking.id,
          expiredAt: '2026-12-01T10:20:00.000Z',
        });

        assert.equal(result, undefined);
        assert.equal(
          (await repository.findBookingByReference(booking.reference)).status,
          'paid',
        );
        assert.equal((await repository.findTier(tier.id)).sold, 2);
      } finally {
        repository.close();
      }
    });

    it('does not expire a pending booking without a hold deadline', async () => {
      const { repository, booking, tier } = await setup(createRepository);

      try {
        await repository.updateBooking({
          ...booking,
          holdUntil: null,
        });

        assert.deepEqual(
          await repository.listExpiredPendingBookings('2026-12-01T10:20:00.000Z'),
          [],
        );

        const result = await repository.expirePendingBookingAndReleaseSeats({
          bookingId: booking.id,
          expiredAt: '2026-12-01T10:20:00.000Z',
        });

        assert.equal(result, undefined);
        assert.equal(
          (await repository.findBookingByReference(booking.reference)).status,
          'pending',
        );
        assert.equal((await repository.findTier(tier.id)).sold, 2);
      } finally {
        repository.close();
      }
    });
  });
}


describe('SQLite booking expiry transaction rollback', () => {
  it('restores released seats when booking cancellation fails', async () => {
    const db = openDatabase();
    const { repository, booking, tier } = await setup(
      () => createSqliteRepository({ db }),
    );

    try {
      db.exec(`
        CREATE TRIGGER fail_expired_booking_cancellation
        BEFORE UPDATE OF status ON bookings
        WHEN NEW.status = 'cancelled'
        BEGIN
          SELECT RAISE(ABORT, 'forced cancellation failure');
        END;
      `);

      await assert.rejects(
        repository.expirePendingBookingAndReleaseSeats({
          bookingId: booking.id,
          expiredAt: DEADLINE,
        }),
        /forced cancellation failure/,
      );

      const unchangedBooking = await repository.findBookingByReference(
        booking.reference,
      );
      const unchangedTier = await repository.findTier(tier.id);

      assert.equal(unchangedBooking.status, 'pending');
      assert.equal(unchangedTier.sold, 2);
    } finally {
      repository.close();
    }
  });
});
