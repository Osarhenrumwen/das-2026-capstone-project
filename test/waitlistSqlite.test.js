import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createEventService } from '../src/services/eventService.js';
import { createBookingService } from '../src/services/bookingService.js';
import { createWaitlistService } from '../src/services/waitlistService.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';

async function setup({ now } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'ticketing-waitlist-'));
  const repository = createSqliteRepository({
    path: join(directory, 'ticketing.db'),
  });

  try {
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
      capacity: 1,
    });

    await events.publishEvent('org-1', event.id);

    const soldBooking = await bookings.book('buyer-1', {
      tierId: tier.id,
      quantity: 1,
    });

    await bookings.pay('buyer-1', soldBooking.reference, {
      paymentToken: 'tok_success',
    });

    const waitlist = createWaitlistService({
      repository,
      ...(now ? { now } : {}),
    });

    return {
      directory,
      repository,
      tier,
      bookings,
      soldBooking,
      waitlist,
      cleanup() {
        repository.close();
        rmSync(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    repository.close();
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

describe('SQLite waitlist offer lifecycle', () => {
  it('creates and accepts an offer without reserving seats twice', async () => {
    const context = await setup({
      now: () => new Date('2026-12-09T12:00:00.000Z'),
    });

    try {
      const { repository, tier, bookings, soldBooking, waitlist } = context;

      await waitlist.join('ada', {
        tierId: tier.id,
        quantity: 1,
      });

      await bookings.cancel('buyer-1', soldBooking.reference);

      const [offer] = await waitlist.processOffers();

      assert.ok(offer);
      assert.equal(offer.status, 'active');
      assert.equal((await repository.findTier(tier.id)).sold, 1);

      const booking = await waitlist.acceptOffer('ada', offer.id);

      assert.equal(booking.status, 'pending');
      assert.equal(booking.quantity, 1);
      assert.equal(booking.createdAt, '2026-12-09T12:00:00.000Z');
      assert.equal(booking.holdUntil, '2026-12-09T12:10:00.000Z');
      assert.equal((await repository.findTier(tier.id)).sold, 1);
      assert.equal(
        (await repository.findWaitlistOfferById(offer.id)).status,
        'accepted',
      );
    } finally {
      context.cleanup();
    }
  });

  it('expires an offer, releases its seats and requeues the attendee at the end', async () => {
    let currentTime = '2026-12-09T12:00:00.000Z';
    const context = await setup({
      now: () => new Date(currentTime),
    });

    try {
      const { repository, tier, bookings, soldBooking, waitlist } = context;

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
      assert.equal((await repository.findTier(tier.id)).sold, 1);

      currentTime = '2026-12-09T12:10:00.000Z';

      assert.equal(await waitlist.expireOffers(), 1);
      assert.equal((await repository.findTier(tier.id)).sold, 0);
      assert.equal(
        (await repository.findWaitlistOfferById(offer.id)).status,
        'expired',
      );

      const waitingEntries = await repository.listWaitingWaitlistEntries(tier.id);

      assert.deepEqual(
        waitingEntries.map((entry) => entry.userId),
        ['ben', 'ada'],
      );
      assert.equal(waitingEntries[0].id, second.id);
      assert.notEqual(waitingEntries[1].id, first.id);
    } finally {
      context.cleanup();
    }
  });
});

