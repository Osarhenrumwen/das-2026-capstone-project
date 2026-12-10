import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';

test('mock gateway: successfully refunds a charge', async () => {
  const gateway = createMockPaymentGateway();

  const result = await gateway.refund({
    chargeId: 'ch_test',
    amountCents: 5000,
    idempotencyKey: 'refund_test_1',
  });

  assert.equal(result.status, 'succeeded');
  assert.equal(result.chargeId, 'ch_test');
  assert.equal(result.amountCents, 5000);
  assert.equal(gateway.refundCount, 1);
  assert.equal(gateway.refundAttemptCount, 1);
});

test('mock gateway: does not refund twice with the same idempotency key', async () => {
  const gateway = createMockPaymentGateway();

  const input = {
    chargeId: 'ch_test',
    amountCents: 5000,
    idempotencyKey: 'refund_test_2',
  };

  const first = await gateway.refund(input);
  const second = await gateway.refund(input);

  assert.deepEqual(second, first);
  assert.equal(gateway.refundCount, 1);
  assert.equal(gateway.refundAttemptCount, 1);
});

test('mock gateway: allows retry after a simulated refund failure', async () => {
  const gateway = createMockPaymentGateway({ refundFailures: 1 });

  const input = {
    chargeId: 'ch_test',
    amountCents: 5000,
    idempotencyKey: 'refund_test_3',
  };

  const first = await gateway.refund(input);

  assert.equal(first.status, 'failed');
  assert.equal(gateway.refundCount, 0);
  assert.equal(gateway.refundAttemptCount, 1);

  const second = await gateway.refund(input);

  assert.equal(second.status, 'succeeded');
  assert.equal(gateway.refundCount, 1);
  assert.equal(gateway.refundAttemptCount, 2);

  const third = await gateway.refund(input);

  assert.deepEqual(third, second);
  assert.equal(gateway.refundCount, 1);
  assert.equal(gateway.refundAttemptCount, 2);
});

test('mock gateway: existing charge behaviour remains unchanged', async () => {
  const gateway = createMockPaymentGateway();

  const input = {
    amountCents: 5000,
    paymentToken: 'tok_success',
    idempotencyKey: 'charge_test_1',
  };

  const first = await gateway.charge(input);
  const second = await gateway.charge(input);

  assert.deepEqual(second, first);
  assert.equal(first.status, 'succeeded');
  assert.equal(gateway.chargeCount, 1);
  assert.equal(gateway.refundCount, 0);
});
