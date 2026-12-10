 // A pretend payment provider. No real money moves.
//
// It never sees a card number. In a real shop the browser sends the card to the
// provider and gets back a token; we only ever pass that token along.
// For the mock, the token decides the charge outcome:
//   'tok_success'  -> the charge succeeds
//   'tok_declined' -> the charge is declined
// Any other token is treated as declined.
//
// Successful charges and refunds are idempotent. Repeating an operation with
// the same key returns its original successful result instead of moving money
// twice. Failed attempts are not cached, so they can be retried.

import { newId } from '../domain/ids.js';

export const SUCCESS_TOKEN = 'tok_success';
export const DECLINED_TOKEN = 'tok_declined';

export function createMockPaymentGateway({ delayMs = 0, refundFailures = 0 } = {}) {
  const chargesByKey = new Map();
  const refundsByKey = new Map();

  let chargeCount = 0;
  let refundCount = 0;
  let refundAttemptCount = 0;
  let remainingRefundFailures = refundFailures;

  return {
    async charge({ amountCents, paymentToken, idempotencyKey }) {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));

      const previous = chargesByKey.get(idempotencyKey);
      if (previous) return previous;

      if (paymentToken !== SUCCESS_TOKEN) {
        return { status: 'declined', reason: 'Card declined' };
      }

      chargeCount += 1;
      const result = { status: 'succeeded', chargeId: `ch_${newId()}`, amountCents };
      chargesByKey.set(idempotencyKey, result);
      return result;
    },

    async refund({ chargeId, amountCents, idempotencyKey }) {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));

      const previous = refundsByKey.get(idempotencyKey);
      if (previous) return previous;

      refundAttemptCount += 1;

      if (remainingRefundFailures > 0) {
        remainingRefundFailures -= 1;
        return { status: 'failed', reason: 'Refund provider unavailable' };
      }

      refundCount += 1;
      const result = {
        status: 'succeeded',
        refundId: `re_${newId()}`,
        chargeId,
        amountCents,
      };

      refundsByKey.set(idempotencyKey, result);
      return result;
    },

    // For tests: how many times money was actually taken.
    get chargeCount() {
      return chargeCount;
    },

    // For tests: how many successful refunds actually occurred.
    get refundCount() {
      return refundCount;
    },

    // For tests: includes failed and successful refund attempts.
    get refundAttemptCount() {
      return refundAttemptCount;
    },
  };
}
