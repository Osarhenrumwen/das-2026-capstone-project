import { DomainError } from './errors.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export function calculateRefund({ amountCents, eventStartsAt, now = new Date() }) {
  if (!Number.isSafeInteger(amountCents) || amountCents < 0) {
    throw new DomainError('VALIDATION', 'Refund amount must be a non-negative whole number of cents');
  }

  const eventTime = new Date(eventStartsAt).getTime();
  const currentTime = new Date(now).getTime();

  if (!Number.isFinite(eventTime) || !Number.isFinite(currentTime)) {
    throw new DomainError('VALIDATION', 'A valid event date and current date are required');
  }

  const timeUntilEvent = eventTime - currentTime;

  if (timeUntilEvent <= 0) {
    throw new DomainError('EVENT_STARTED', 'This event has already started');
  }

  if (timeUntilEvent >= 7 * DAY_MS) {
    return { amountCents, percentage: 100 };
  }

  if (timeUntilEvent >= 2 * DAY_MS) {
    return { amountCents: Math.floor(amountCents / 2), percentage: 50 };
  }

  return { amountCents: 0, percentage: 0 };
}
