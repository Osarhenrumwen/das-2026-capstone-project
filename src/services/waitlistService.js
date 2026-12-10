import { DomainError } from '../domain/errors.js';
import { newId, referenceCode } from '../domain/ids.js';
import { requireQuantity, requireText } from '../domain/validation.js';
import {
  createClock,
  BOOKING_HOLD_MILLISECONDS,
  WAITLIST_OFFER_MILLISECONDS,
} from '../lib/clock.js';
import { requireActor } from './eventService.js';

function createWaitlistLock() {
  const locks = new Map();

  return async (key, operation) => {
    const previous = locks.get(key) ?? Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });

    locks.set(key, current);
    await previous;

    try {
      return await operation();
    } finally {
      release();
      if (locks.get(key) === current) locks.delete(key);
    }
  };
}

function toPublicBooking(booking) {
  const { id, userId, chargeId, ...visible } = booking;
  return visible;
}

export function createWaitlistService({ repository, now = () => new Date() }) {
  const clock = createClock({ now });
  const withWaitlistLock = createWaitlistLock();

  async function uniqueReference() {
    let reference;
    do {
      reference = referenceCode();
    } while (await repository.findBookingByReference(reference));
    return reference;
  }

  async function expireOffer(offer, expiredAt) {
    const currentOffer = await repository.findWaitlistOfferById(offer.id);

    if (
      !currentOffer ||
      currentOffer.status !== 'active' ||
      new Date(currentOffer.expiresAt).getTime() > new Date(expiredAt).getTime()
    ) {
      return undefined;
    }

    const entry = await repository.findWaitlistEntryById(currentOffer.waitlistId);
    if (!entry || entry.status !== 'offered') return undefined;

    const replacementEntry = {
      id: newId(),
      userId: entry.userId,
      eventId: entry.eventId,
      tierId: entry.tierId,
      quantity: entry.quantity,
      status: 'waiting',
      createdAt: expiredAt,
    };

    return repository.expireWaitlistOffer({
      offerId: currentOffer.id,
      expiredAt,
      replacementEntry,
    });
  }

  return {
    async join(actorId, input) {
      const userId = requireActor(actorId);

      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new DomainError('VALIDATION', 'Request body must be a JSON object');
      }

      const tierId = requireText(input.tierId, 'tierId');
      const quantity = requireQuantity(input.quantity);

      return withWaitlistLock(`tier:${tierId}`, async () => {
        const tier = await repository.findTier(tierId);
        if (!tier) throw new DomainError('NOT_FOUND', 'Ticket tier not found');

        const event = await repository.findEvent(tier.eventId);
        if (!event || event.status !== 'published') {
          throw new DomainError('INVALID_STATE', 'This event is not open for the waitlist');
        }

        if (tier.sold < tier.capacity) {
          throw new DomainError('NOT_SOLD_OUT', 'This ticket tier still has available seats');
        }

        const existing = await repository.findActiveWaitlistEntry(userId, tierId);
        if (existing) {
          throw new DomainError('ALREADY_ON_WAITLIST', 'You are already on this waitlist');
        }

        return repository.insertWaitlistEntry({
          id: newId(),
          userId,
          eventId: event.id,
          tierId,
          quantity,
          status: 'waiting',
          createdAt: clock.now().toISOString(),
        });
      });
    },

    async processOffers() {
      const events = await repository.listEvents();
      const createdOffers = [];

      for (const event of events) {
        if (event.status !== 'published') continue;

        const tiers = await repository.listTiersForEvent(event.id);

        for (const tier of tiers) {
          await withWaitlistLock(`tier:${tier.id}`, async () => {
            const waitingEntries = await repository.listWaitingWaitlistEntries(tier.id);

            for (const entry of waitingEntries) {
              const currentTier = await repository.findTier(tier.id);
              if (!currentTier || currentTier.sold + entry.quantity > currentTier.capacity) {
                break;
              }

              const createdAt = clock.now();
              const offer = {
                id: newId(),
                waitlistId: entry.id,
                tierId: tier.id,
                quantity: entry.quantity,
                status: 'active',
                createdAt: createdAt.toISOString(),
                expiresAt: clock.addMilliseconds(
                  createdAt,
                  WAITLIST_OFFER_MILLISECONDS,
                ).toISOString(),
              };

              const created = await repository.createWaitlistOffer({
                offer,
                waitlistEntryId: entry.id,
              });

              if (!created) break;
              createdOffers.push(created);
            }
          });
        }
      }

      return createdOffers;
    },

        async listMyOffers(actorId) {
      const userId = requireActor(actorId);
      const now = clock.now();

      const events = await repository.listEvents();
      const offers = [];

      for (const event of events) {
        const tiers = await repository.listTiersForEvent(event.id);

        for (const tier of tiers) {
          const activeOffers = await repository.listActiveWaitlistOffers(tier.id);

          for (const offer of activeOffers) {
            if (new Date(offer.expiresAt).getTime() <= now.getTime()) {
              continue;
            }

            const entry = await repository.findWaitlistEntryById(
              offer.waitlistId,
            );

            if (!entry || entry.userId !== userId || entry.status !== 'offered') {
              continue;
            }

            offers.push({
              id: offer.id,
              quantity: offer.quantity,
              expiresAt: offer.expiresAt,
              eventTitle: event.title,
              eventStartsAt: event.startsAt,
              tierName: tier.name,
            });
          }
        }
      }

      return offers.sort(
        (a, b) => new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime(),
      );
    },
    async acceptOffer(actorId, offerId) {
      const userId = requireActor(actorId);
      const id = requireText(offerId, 'offerId');
      const initialOffer = await repository.findWaitlistOfferById(id);

      if (!initialOffer) {
        throw new DomainError('NOT_FOUND', 'Waitlist offer not found');
      }

      return withWaitlistLock(`tier:${initialOffer.tierId}`, async () => {
        const offer = await repository.findWaitlistOfferById(id);
        if (!offer) throw new DomainError('NOT_FOUND', 'Waitlist offer not found');

        const entry = await repository.findWaitlistEntryById(offer.waitlistId);
        if (!entry) throw new DomainError('INVALID_STATE', 'Waitlist entry not found');

        if (entry.userId !== userId) {
          throw new DomainError('FORBIDDEN', 'This waitlist offer belongs to another attendee');
        }

        if (offer.status === 'expired') {
          throw new DomainError('OFFER_EXPIRED', 'This waitlist offer has expired');
        }

        if (offer.status !== 'active') {
          throw new DomainError('INVALID_STATE', 'This waitlist offer is no longer active');
        }

        const acceptedAt = clock.now();
        if (new Date(offer.expiresAt).getTime() <= acceptedAt.getTime()) {
          await expireOffer(offer, acceptedAt.toISOString());
          throw new DomainError('OFFER_EXPIRED', 'This waitlist offer has expired');
        }

        const tier = await repository.findTier(offer.tierId);
        const event = await repository.findEvent(entry.eventId);

        if (!tier || !event || event.status !== 'published') {
          throw new DomainError('INVALID_STATE', 'This event is no longer open for booking');
        }

        const holdUntil = clock.addMilliseconds(
          acceptedAt,
          BOOKING_HOLD_MILLISECONDS,
        );

        const booking = {
          id: newId(),
          reference: await uniqueReference(),
          userId,
          eventId: entry.eventId,
          tierId: offer.tierId,
          quantity: offer.quantity,
          amountCents: tier.priceCents * offer.quantity,
          status: 'pending',
          createdAt: acceptedAt.toISOString(),
          holdUntil: holdUntil.toISOString(),
        };

        const result = await repository.acceptWaitlistOfferAndCreateBooking({
          offerId: offer.id,
          acceptedAt: acceptedAt.toISOString(),
          booking,
        });

        if (result?.expired) {
          await expireOffer(offer, acceptedAt.toISOString());
          throw new DomainError('OFFER_EXPIRED', 'This waitlist offer has expired');
        }

        if (!result) {
          throw new DomainError('INVALID_STATE', 'This waitlist offer could not be accepted');
        }

        return toPublicBooking(result);
      });
    },

    async expireOffers() {
      const events = await repository.listEvents();
      let expiredCount = 0;

      for (const event of events) {
        const tiers = await repository.listTiersForEvent(event.id);

        for (const tier of tiers) {
          await withWaitlistLock(`tier:${tier.id}`, async () => {
            const offers = await repository.listActiveWaitlistOffers(tier.id);

            for (const offer of offers) {
              const expiredAt = clock.now().toISOString();

              if (new Date(offer.expiresAt).getTime() > new Date(expiredAt).getTime()) {
                continue;
              }

              const expired = await expireOffer(offer, expiredAt);
              if (expired) expiredCount += 1;
            }
          });
        }
      }

      return expiredCount;
    },
  };
}

