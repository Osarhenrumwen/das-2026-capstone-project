import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mockEvents } from '../public/js/mockData.js';

// Add isolated edge-case fixtures before api.js creates its working copy.
mockEvents.push(
  {
    id: 'test-same-day-zulu',
    title: 'Zulu Test Event',
    city: 'Test City',
    venue: 'Test Hall',
    startsAt: '2026-12-05T09:00:00Z',
    status: 'published',
    tiers: [{ id: 'test-tier-zulu', name: 'General', priceCents: 2000, capacity: 5, sold: 0, seatsLeft: 5 }],
  },
  {
    id: 'test-same-day-alpha',
    title: 'Alpha Test Event',
    city: 'Test City',
    venue: 'Test Hall',
    startsAt: '2026-12-05T17:00:00Z',
    status: 'published',
    tiers: [{ id: 'test-tier-alpha', name: 'General', priceCents: 1000, capacity: 5, sold: 0, seatsLeft: 5 }],
  },
  {
    id: 'test-no-price',
    title: 'No Price Test Event',
    city: 'Test City',
    venue: 'Test Hall',
    startsAt: '2026-12-06T10:00:00Z',
    status: 'published',
    tiers: [],
  },
);

const { listEvents, createBooking, pay } = await import('../public/js/api.js');

const titles = (events) => events.map((event) => event.title);

describe('frontend mock API', () => {
  describe('listEvents date filtering', () => {
    it('filters events from a date', async () => {
      const { events } = await listEvents({ from: '2026-12-19' });
      assert.ok(events.every((event) => event.startsAt >= '2026-12-19'));
    });

    it('includes the whole day when the to filter is date-only', async () => {
      const { events } = await listEvents({ to: '2026-12-05' });
      assert.ok(events.some((event) => event.id === 'evt-lagos-tech'));
      assert.ok(events.every((event) => event.startsAt.slice(0, 10) <= '2026-12-05'));
    });

    it('rejects impossible dates and invalid date strings', async () => {
      await assert.rejects(listEvents({ from: '2026-02-30' }), { code: 'VALIDATION' });
      await assert.rejects(listEvents({ to: 'yesterday-ish' }), { code: 'VALIDATION' });
    });
  });

  describe('listEvents validation', () => {
    it('rejects negative and fractional maximum prices', async () => {
      await assert.rejects(listEvents({ maxPriceCents: -1 }), { code: 'VALIDATION' });
      await assert.rejects(listEvents({ maxPriceCents: 1000.5 }), { code: 'VALIDATION' });
    });

    it('rejects unknown sort options', async () => {
      await assert.rejects(listEvents({ sort: 'unknown' }), { code: 'VALIDATION' });
    });
  });

  describe('listEvents sorting and filtering', () => {
    it('keeps same-day events in title order even when their times differ', async () => {
      const { events } = await listEvents({ from: '2026-12-05', to: '2026-12-05', sort: 'date' });
      const sameDay = events.filter((event) => event.id.startsWith('test-same-day'));
      assert.deepEqual(titles(sameDay), ['Alpha Test Event', 'Zulu Test Event']);
    });

    it('puts events without ticket tiers last when sorting by price', async () => {
      const { events } = await listEvents({ sort: 'price' });
      assert.equal(events.at(-1).id, 'test-no-price');
    });

    it('excludes events without ticket tiers when a maximum price is applied', async () => {
      const { events } = await listEvents({ maxPriceCents: 500000 });
      assert.ok(!events.some((event) => event.id === 'test-no-price'));
    });

    it('does not mutate the mock data when filtering or sorting', async () => {
      const before = mockEvents.map((event) => event.id);
      await listEvents({ city: 'lagos', sort: 'price' });
      assert.deepEqual(mockEvents.map((event) => event.id), before);
    });
  });

  describe('booking and payment', () => {
    it('keeps a declined booking pending and allows a successful retry', async () => {
      const booking = await createBooking({ tierId: 'test-tier-alpha', quantity: 2 });

      await assert.rejects(pay(booking.reference, 'tok_declined'), {
        code: 'PAYMENT_DECLINED',
      });

      const paid = await pay(booking.reference, 'tok_success');
      assert.equal(paid.status, 'paid');
      assert.equal(paid.reference, booking.reference);
    });

    it('rejects a booking quantity greater than the available seats', async () => {
      await assert.rejects(
        createBooking({ tierId: 'test-tier-alpha', quantity: 4 }),
        { code: 'SOLD_OUT' },
      );
    });
  });
});
