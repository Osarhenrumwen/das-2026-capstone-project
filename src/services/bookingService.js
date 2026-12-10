// Booking rules for the API: book, pay (mock), cancel.
//
// Overselling (Build 5): in Build 4 we read the tier, checked for room, and then
// saved `sold + quantity`. With an `await` between the read and the save, fifty
// requests could all read "1 seat left" and all succeed. Now the repository
// checks and takes the seats in one atomic step (`reserveSeats`), and the
// number of rows it changed tells us whether we won the seat.

import { assertTransition } from '../domain/bookingStateMachine.js';
import { calculateRefund } from '../domain/refundPolicy.js';
import { DomainError } from '../domain/errors.js';
import { newId, referenceCode } from '../domain/ids.js';
import { requireQuantity, requireText, soldOutError } from '../domain/validation.js';
import { requireActor } from './eventService.js';
import { createClock, BOOKING_HOLD_MILLISECONDS } from '../lib/clock.js';

function createBookingLock() {
  const locks = new Map();

  return async function withBookingLock(bookingId, operation) {
    const previous = locks.get(bookingId) ?? Promise.resolve();

    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });

    locks.set(bookingId, current);

    await previous;

    try {
      return await operation();
    } finally {
      release();

      if (locks.get(bookingId) === current) {
        locks.delete(bookingId);
      }
    }
  };
}
function toPublicBooking(booking) {
  const { id, userId, chargeId, ...visible } = booking;
  return visible;
}

export function createBookingService({ repository, paymentGateway, waitlistService, now = () => new Date() }) {
  const clock = createClock({ now });
  const withBookingLock = createBookingLock();
  async function getOwnBooking(actorId, reference) {
    const booking = await repository.findBookingByReference(String(reference).toUpperCase());
    if (!booking) throw new DomainError('NOT_FOUND', 'Booking not found');
    if (booking.userId !== actorId) {
      throw new DomainError('FORBIDDEN', 'Only the person who made this booking can do that');
    }
    return booking;
  }

  async function uniqueReference() {
    let reference;
    do {
      reference = referenceCode();
    } while (await repository.findBookingByReference(reference));
    return reference;
  }

  async function processReleasedSeats() {
    if (!waitlistService) return;
    try {
      await waitlistService.processOffers();
    } catch (error) {
      console.error('Waitlist offer processing after seat release failed:', error);
    }
  }

  return {
    async expirePendingBookings() {
      const asOf = clock.now().toISOString();
      const asOfTime = new Date(asOf).getTime();
      const candidates = await repository.listExpiredPendingBookings(asOf);
      let expiredCount = 0;

      for (const candidate of candidates) {
        const expired = await withBookingLock(candidate.id, async () => {
          const booking = await repository.findBookingByReference(candidate.reference);

          if (
            !booking ||
            booking.status !== 'pending' ||
            !booking.holdUntil ||
            new Date(booking.holdUntil).getTime() > asOfTime
          ) {
            return undefined;
          }

          return repository.expirePendingBookingAndReleaseSeats({
            bookingId: booking.id,
            expiredAt: asOf,
          });
        });

        if (expired) {
          expiredCount += 1;
        }
      }

      if (expiredCount > 0) await processReleasedSeats();

      return expiredCount;
    },
    async book(actorId, input) {
      const userId = requireActor(actorId);
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new DomainError('VALIDATION', 'Request body must be a JSON object');
      }
      const { tierId, quantity } = input;
      requireText(tierId, 'tierId');
      requireQuantity(quantity);

      const tier = await repository.findTier(tierId);
      if (!tier) throw new DomainError('NOT_FOUND', 'Ticket tier not found');
      const event = await repository.findEvent(tier.eventId);
      if (!event || event.status !== 'published') {
        throw new DomainError('INVALID_STATE', 'This event is not open for booking');
      }

      // One atomic step decides who gets the seats. No check before it: a check
      // here would read a number that may already be out of date.
      if (!(await repository.reserveSeats(tierId, quantity))) {
        // Read again only to say how many seats are left in the message.
        throw soldOutError((await repository.findTier(tierId)) ?? tier);
      }

      const createdAt = clock.now();
      const holdUntil = clock.addMilliseconds(createdAt, BOOKING_HOLD_MILLISECONDS);

      const booking = {
        id: newId(),
        reference: await uniqueReference(),
        userId,
        eventId: event.id,
        tierId,
        quantity,
        amountCents: tier.priceCents * quantity,
        status: 'pending',
        createdAt: createdAt.toISOString(),
        holdUntil: holdUntil.toISOString(),
      };
      try {
        return toPublicBooking(await repository.insertBooking(booking));
      } catch (error) {
        // The seats are ours but the booking was not saved: give them back.
        await repository.releaseSeats(tierId, quantity);
        throw error;
      }
    },

    // The caller's own bookings, newest first, each with enough about the event
    // and tier to show a ticket without another request.
    async listMine(actorId) {
      const bookings = await repository.listBookingsForUser(requireActor(actorId));
      return Promise.all(
        bookings.map(async (booking) => {
          const [event, tier] = await Promise.all([
            repository.findEvent(booking.eventId),
            repository.findTier(booking.tierId),
          ]);
          return {
            ...toPublicBooking(booking),
            event: event && { title: event.title, city: event.city, venue: event.venue, startsAt: event.startsAt },
            tierName: tier?.name,
          };
        }),
      );
    },

    async getBooking(actorId, reference) {
      return toPublicBooking(await getOwnBooking(requireActor(actorId), reference));
    },

    async pay(actorId, reference, input) {
      const initialBooking = await getOwnBooking(requireActor(actorId), reference);

      return withBookingLock(initialBooking.id, async () => {
        const booking = await getOwnBooking(requireActor(actorId), reference);

        // A pending booking cannot be paid after its hold deadline.
        const currentTime = clock.now();

        if (
          booking.status === 'pending' &&
          booking.holdUntil &&
          new Date(booking.holdUntil).getTime() <= currentTime.getTime()
        ) {
          const expiredAt = currentTime.toISOString();

          await repository.expirePendingBookingAndReleaseSeats({
            bookingId: booking.id,
            expiredAt,
          });
          await processReleasedSeats();

          throw new DomainError('BOOKING_EXPIRED', 'This booking has expired. Please make a new booking.');
        }

        // Paying a paid or cancelled booking is refused before any money moves.
        assertTransition(booking.status, 'paid');
        const paymentToken = requireText(input?.paymentToken, 'paymentToken');

        // The lock prevents concurrent payment and expiry operations on this booking.
        const charge = await paymentGateway.charge({
          amountCents: booking.amountCents,
          paymentToken,
          idempotencyKey: booking.reference,
        });

        if (charge.status !== 'succeeded') {
          throw new DomainError('PAYMENT_DECLINED', 'The card was declined. Try another card.');
        }

        const paid = {
          ...booking,
          status: 'paid',
          chargeId: charge.chargeId,
          paidAt: clock.now().toISOString(),
        };

        return toPublicBooking(await repository.updateBooking(paid));
      });
    },

    async cancel(actorId, reference) {
      const userId = requireActor(actorId);
      const initialBooking = await getOwnBooking(userId, reference);

      return withBookingLock(initialBooking.id, async () => {
        const booking = await getOwnBooking(userId, reference);
        const currentTime = clock.now();
      const timestamp = currentTime.toISOString();

      // Pending bookings can be cancelled without a payment refund.
      // The repository releases seats and changes status atomically.
      if (booking.status === 'pending') {
        assertTransition(booking.status, 'cancelled');

        const cancelled = await repository.cancelBookingAndReleaseSeats({
          bookingId: booking.id,
          expectedStatus: 'pending',
          cancelledAt: timestamp,
        });

        if (!cancelled) {
          throw new DomainError('INVALID_TRANSITION', 'This booking can no longer be cancelled');
        }

        await processReleasedSeats();
        return toPublicBooking(cancelled);
      }

      // A paid booking must complete its refund before seats are released.
      assertTransition(booking.status, 'refunded');

      if (!booking.chargeId) {
        throw new DomainError('INVALID_STATE', 'This paid booking has no recorded payment charge');
      }

      const event = await repository.findEvent(booking.eventId);
      if (!event) {
        throw new DomainError('NOT_FOUND', 'Event not found');
      }

      // Reuse an earlier pending refund on retry. Its amount and idempotency
      // key must remain stable even if the refund-policy window changes.
      let refund = await repository.findRefundByBookingId(booking.id);

      if (refund && refund.status !== 'pending') {
        throw new DomainError('INVALID_STATE', 'A refund already exists for this booking');
      }

      if (!refund) {
        const { amountCents } = calculateRefund({
          amountCents: booking.amountCents,
          eventStartsAt: event.startsAt,
          now: currentTime,
        });

        refund = await repository.createRefund({
          id: newId(),
          bookingId: booking.id,
          amountCents,
          idempotencyKey: `refund:${booking.reference}`,
          status: 'pending',
          createdAt: timestamp,
        });
      }

      let gatewayRef = refund.gatewayRef ?? null;

      // A zero-value refund requires no gateway request.
      if (refund.amountCents > 0) {
        const gatewayRefund = await paymentGateway.refund({
          chargeId: booking.chargeId,
          amountCents: refund.amountCents,
          idempotencyKey: refund.idempotencyKey,
        });

        if (gatewayRefund.status !== 'succeeded') {
          throw new DomainError('REFUND_FAILED', 'The refund could not be processed. Please try again.');
        }

        gatewayRef = gatewayRefund.refundId;
      }

      // This final transaction marks the refund successful, changes the
      // booking to refunded, and releases its seats exactly once.
      const finalized = await repository.finalizeRefund({
        bookingId: booking.id,
        gatewayRef,
        completedAt: timestamp,
      });

      if (!finalized) {
        throw new DomainError('INVALID_TRANSITION', 'The booking could not be finalized as refunded');
      }

      await processReleasedSeats();
      return toPublicBooking(finalized.booking);
      });
    },
  };
}

