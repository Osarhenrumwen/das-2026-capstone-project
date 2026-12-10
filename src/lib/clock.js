// Build 8: shared clock utilities for time-sensitive booking operations.

export function createClock({ now = () => new Date() } = {}) {
  return {
    now() {
      const current = now();
      const date = current instanceof Date ? new Date(current.getTime()) : new Date(current);

      if (Number.isNaN(date.getTime())) {
        throw new TypeError('The clock must return a valid date');
      }

      return date;
    },

    addMilliseconds(date, milliseconds) {
      const start = date instanceof Date ? date.getTime() : new Date(date).getTime();

      if (!Number.isFinite(start)) {
        throw new TypeError('A valid date is required');
      }

      if (!Number.isFinite(milliseconds) || milliseconds < 0) {
        throw new TypeError('Milliseconds must be a non-negative number');
      }

      return new Date(start + milliseconds);
    },
  };
}

export const BOOKING_HOLD_MINUTES = 10;
export const BOOKING_HOLD_MILLISECONDS = BOOKING_HOLD_MINUTES * 60 * 1000;

export const WAITLIST_OFFER_MINUTES = 10;
export const WAITLIST_OFFER_MILLISECONDS = WAITLIST_OFFER_MINUTES * 60 * 1000;
