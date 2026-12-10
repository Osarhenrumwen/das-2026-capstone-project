// Build 5: the SQLite repository and the constraints in src/db/schema.sql.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db/connection.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createBookingService } from '../src/services/bookingService.js';
import { createEventService } from '../src/services/eventService.js';

function services(repository) {
  return {
    events: createEventService({ repository }),
    bookings: createBookingService({ repository, paymentGateway: createMockPaymentGateway() }),
  };
}

async function publishedTier(events, tier = {}) {
  const event = await events.createEvent('org-1', { title: 'Lagos Tech Meetup', city: 'Lagos', startsAt: '2026-12-05T17:00:00Z' });
  const added = await events.addTier('org-1', event.id, { name: 'General', priceCents: 500000, capacity: 5, ...tier });
  await events.publishEvent('org-1', event.id);
  return { event, tier: added };
}

describe('SQLite repository', () => {
  it('keeps its data after the database is closed and opened again (a server restart)', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ticketing-'));
    const path = join(directory, 'ticketing.db');
    try {
      const first = createSqliteRepository({ path });
      const { events, bookings } = services(first);
      const { event, tier } = await publishedTier(events);
      const booking = await bookings.book('ada', { tierId: tier.id, quantity: 2 });
      await bookings.pay('ada', booking.reference, { paymentToken: 'tok_success' });
      first.close();

      const second = createSqliteRepository({ path });
      const again = services(second);
      const view = await again.events.getEvent('someone', event.id);
      assert.equal(view.title, 'Lagos Tech Meetup');
      assert.equal(view.tiers[0].seatsLeft, 3);
      const saved = await again.bookings.getBooking('ada', booking.reference);
      assert.equal(saved.status, 'paid');
      assert.equal(saved.quantity, 2);
      assert.equal(saved.holdUntil, booking.holdUntil);
      second.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('returns records shaped like the in-memory repository, without empty fields', async () => {
    const repository = createSqliteRepository();
    const { events, bookings } = services(repository);
    const { tier } = await publishedTier(events);
    const booking = await bookings.book('ada', { tierId: tier.id, quantity: 1 });
    const stored = await repository.findBookingByReference(booking.reference);
    assert.deepEqual(Object.keys(stored).sort(), [
      'amountCents', 'createdAt', 'eventId', 'holdUntil', 'id', 'quantity', 'reference', 'status', 'tierId', 'userId',
    ]);
    assert.equal(await repository.findTier('missing'), undefined);
    repository.close();
  });

  it('treats a value that looks like SQL as plain text (placeholders, not string joining)', async () => {
    const repository = createSqliteRepository();
    const { events } = services(repository);
    const title = "Robert'); DROP TABLE events; --";
    const created = await events.createEvent('org-1', { title, city: 'Lagos', startsAt: '2026-12-05T17:00:00Z' });
    assert.equal((await repository.findEvent(created.id)).title, title);
    assert.equal(await repository.findEvent("' OR '1'='1"), undefined);
    assert.equal((await repository.listEvents()).length, 1);
    repository.close();
  });

  it('reserveSeats takes seats only while there is room, and releaseSeats gives them back', async () => {
    const repository = createSqliteRepository();
    const { events } = services(repository);
    const { tier } = await publishedTier(events, { capacity: 3 });
    assert.equal(await repository.reserveSeats(tier.id, 2), true);
    assert.equal(await repository.reserveSeats(tier.id, 2), false);
    assert.equal(await repository.reserveSeats(tier.id, 1), true);
    assert.equal((await repository.findTier(tier.id)).sold, 3);
    assert.equal(await repository.releaseSeats(tier.id, 3), true);
    assert.equal(await repository.releaseSeats(tier.id, 1), false); // never below 0
    assert.equal((await repository.findTier(tier.id)).sold, 0);
    repository.close();
  });
});

it('creates and retrieves waitlist entries using the expected object shape', async () => {
  const repository = createSqliteRepository();
  try {
    const { events, bookings } = services(repository);
    const { event, tier } = await publishedTier(events);

    // Create the attendee first because user_id is a foreign key.
    await bookings.book('ada', { tierId: tier.id, quantity: 1 });

    assert.equal(await repository.findActiveWaitlistEntry('ada', tier.id), undefined);

    const entry = {
      id: 'waitlist-1',
      userId: 'ada',
      eventId: event.id,
      tierId: tier.id,
      quantity: 2,
      status: 'waiting',
      createdAt: '2026-12-09T10:00:00.000Z',
    };

    assert.deepEqual(await repository.insertWaitlistEntry(entry), entry);
    assert.deepEqual(await repository.findActiveWaitlistEntry('ada', tier.id), entry);
  } finally {
    repository.close();
  }
});
describe('SQLite refund repository', () => {
  async function bookingScenario({ paid = false, quantity = 1, db } = {}) {
    const repository = createSqliteRepository(db ? { db } : {});
    const { events, bookings } = services(repository);
    const { tier } = await publishedTier(events);
    const publicBooking = await bookings.book('ada', { tierId: tier.id, quantity });

    if (paid) {
      await bookings.pay('ada', publicBooking.reference, { paymentToken: 'tok_success' });
    }

    const booking = await repository.findBookingByReference(publicBooking.reference);
    return { repository, tier, booking };
  }

  function pendingRefund(booking, overrides = {}) {
    return {
      id: 'refund-1',
      bookingId: booking.id,
      amountCents: booking.amountCents,
      idempotencyKey: 'refund-key-1',
      status: 'pending',
      createdAt: '2026-12-01T10:00:00.000Z',
      ...overrides,
    };
  }

  it('creates and retrieves refunds, and enforces idempotency', async () => {
    const { repository, tier, booking } = await bookingScenario();

    try {
      const refund = pendingRefund(booking);
      const created = await repository.createRefund(refund);

      assert.deepEqual(created, refund);
      assert.deepEqual(await repository.findRefundByBookingId(booking.id), refund);

      // Repeating the same request returns the existing refund.
      assert.deepEqual(await repository.createRefund(refund), refund);

      // A different key cannot create another refund for the same booking.
      await assert.rejects(
        repository.createRefund(pendingRefund(booking, {
          id: 'refund-2',
          idempotencyKey: 'different-key',
        })),
        /A refund already exists for this booking/,
      );

      // An idempotency key cannot be reused for another booking.
      const secondPublicBooking = await services(repository).bookings.book(
        'ada',
        { tierId: tier.id, quantity: 1 },
      );
      const secondBooking = await repository.findBookingByReference(secondPublicBooking.reference);

      await assert.rejects(
        repository.createRefund(pendingRefund(secondBooking, {
          id: 'refund-3',
        })),
        /UNIQUE constraint failed: refunds.idempotency_key/,
      );
    } finally {
      repository.close();
    }
  });

  it('finalizes a refund, releases seats once, and is idempotent', async () => {
    const { repository, tier, booking } = await bookingScenario({ paid: true, quantity: 2 });

    try {
      await repository.createRefund(pendingRefund(booking));

      const result = await repository.finalizeRefund({
        bookingId: booking.id,
        gatewayRef: 'gateway-ref-1',
        completedAt: '2026-12-01T11:00:00.000Z',
      });

      assert.equal(result.booking.status, 'refunded');
      assert.equal(result.refund.status, 'succeeded');
      assert.equal(result.refund.gatewayRef, 'gateway-ref-1');
      assert.equal(result.refund.completedAt, '2026-12-01T11:00:00.000Z');
      assert.equal((await repository.findTier(tier.id)).sold, 0);

      // A repeated finalization returns the completed result without releasing seats again.
      const repeated = await repository.finalizeRefund({
        bookingId: booking.id,
        gatewayRef: 'different-gateway-ref',
        completedAt: '2026-12-01T12:00:00.000Z',
      });

      assert.deepEqual(repeated, result);
      assert.equal((await repository.findTier(tier.id)).sold, 0);
    } finally {
      repository.close();
    }
  });

  it('does not finalize a refund when the booking has not been paid', async () => {
    const { repository, tier, booking } = await bookingScenario();

    try {
      await repository.createRefund(pendingRefund(booking));

      const result = await repository.finalizeRefund({
        bookingId: booking.id,
        gatewayRef: 'gateway-ref-1',
        completedAt: '2026-12-01T11:00:00.000Z',
      });

      assert.equal(result, undefined);
      assert.equal((await repository.findBookingByReference(booking.reference)).status, 'pending');
      assert.equal((await repository.findRefundByBookingId(booking.id)).status, 'pending');
      assert.equal((await repository.findTier(tier.id)).sold, 1);
    } finally {
      repository.close();
    }
  });

  it('cancels paid and pending bookings and releases each booking seat only once', async () => {
    const { repository, tier, booking: paidBooking } = await bookingScenario({ paid: true });
    const { bookings } = services(repository);

    try {
      const publicPendingBooking = await bookings.book('ada', {
        tierId: tier.id,
        quantity: 1,
      });
      const pendingBooking = await repository.findBookingByReference(publicPendingBooking.reference);

      const cancelledPaid = await repository.cancelBookingAndReleaseSeats({
        bookingId: paidBooking.id,
        expectedStatus: 'paid',
        cancelledAt: '2026-12-01T12:00:00.000Z',
      });

      assert.equal(cancelledPaid.status, 'cancelled');
      assert.equal(cancelledPaid.cancelledAt, '2026-12-01T12:00:00.000Z');
      assert.equal((await repository.findTier(tier.id)).sold, 1);

      assert.equal(
        await repository.cancelBookingAndReleaseSeats({
          bookingId: paidBooking.id,
          expectedStatus: 'paid',
          cancelledAt: '2026-12-01T12:30:00.000Z',
        }),
        undefined,
      );
      assert.equal((await repository.findTier(tier.id)).sold, 1);

      const cancelledPending = await repository.cancelBookingAndReleaseSeats({
        bookingId: pendingBooking.id,
        expectedStatus: 'pending',
        cancelledAt: '2026-12-01T13:00:00.000Z',
      });

      assert.equal(cancelledPending.status, 'cancelled');
      assert.equal((await repository.findTier(tier.id)).sold, 0);
    } finally {
      repository.close();
    }
  });

  it('rolls back seat release and booking update if refund finalization fails', async () => {
    const db = openDatabase();
    const { repository, tier, booking } = await bookingScenario({ paid: true, db });

    try {
      await repository.createRefund(pendingRefund(booking));

      // Force the final refund update to fail after the seat and booking updates.
      db.exec(`
        CREATE TRIGGER fail_refund_finalization
        BEFORE UPDATE ON refunds
        WHEN NEW.status = 'succeeded'
        BEGIN
          SELECT RAISE(ABORT, 'forced refund update failure');
        END;
      `);

      await assert.rejects(
        repository.finalizeRefund({
          bookingId: booking.id,
          gatewayRef: 'gateway-ref-1',
          completedAt: '2026-12-01T11:00:00.000Z',
        }),
        /forced refund update failure/,
      );

      // The transaction must restore the original booking, refund and seat count.
      assert.equal((await repository.findBookingByReference(booking.reference)).status, 'paid');
      assert.equal((await repository.findRefundByBookingId(booking.id)).status, 'pending');
      assert.equal((await repository.findTier(tier.id)).sold, 1);
    } finally {
      repository.close();
    }
  });
});
describe('database constraints', () => {
  function seededDatabase() {
    const db = openDatabase();
    db.prepare('INSERT INTO users (id) VALUES (?)').run('org-1');
    db.prepare(
      "INSERT INTO events (id, organizer_id, title, city, starts_at) VALUES ('e1', 'org-1', 'T', 'Lagos', '2026-12-05')",
    ).run();
    db.prepare(
      "INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity) VALUES ('t1', 'e1', 'General', 100, 2)",
    ).run();
    return db;
  }

  it('CHECK refuses to store more seats sold than the capacity, or fewer than 0', () => {
    const db = seededDatabase();
    assert.throws(() => db.prepare("UPDATE ticket_tiers SET sold = 3 WHERE id = 't1'").run(), /CHECK constraint failed/);
    assert.throws(() => db.prepare("UPDATE ticket_tiers SET sold = -1 WHERE id = 't1'").run(), /CHECK constraint failed/);
    db.close();
  });

  it('CHECK refuses money that is not whole cents, and unknown statuses', () => {
    const db = seededDatabase();
    assert.throws(
      () => db.prepare("INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity) VALUES ('t2', 'e1', 'X', 9.99, 1)").run(),
      /CHECK constraint failed/,
    );
    assert.throws(() => db.prepare("UPDATE events SET status = 'archived' WHERE id = 'e1'").run(), /CHECK constraint failed/);
    db.close();
  });

  it('FOREIGN KEY refuses a booking for a tier that does not exist', () => {
    const db = seededDatabase();
    db.prepare('INSERT INTO users (id) VALUES (?)').run('ada');
    assert.throws(
      () =>
        db
          .prepare(
            `INSERT INTO bookings (id, reference, user_id, event_id, tier_id, quantity, amount_cents, status, created_at)
             VALUES ('b1', 'ABCDEFGH', 'ada', 'e1', 'no-such-tier', 1, 100, 'pending', '2026-01-01')`,
          )
          .run(),
      /FOREIGN KEY constraint failed/,
    );
    db.close();
  });

  it('UNIQUE refuses two bookings with the same reference', () => {
    const db = seededDatabase();
    db.prepare('INSERT INTO users (id) VALUES (?)').run('ada');
    const insert = db.prepare(
      `INSERT INTO bookings (id, reference, user_id, event_id, tier_id, quantity, amount_cents, status, created_at)
       VALUES (?, 'ABCDEFGH', 'ada', 'e1', 't1', 1, 100, 'pending', '2026-01-01')`,
    );
    insert.run('b1');
    assert.throws(() => insert.run('b2'), /UNIQUE constraint failed/);
    db.close();
  });
});



