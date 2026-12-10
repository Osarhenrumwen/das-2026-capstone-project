import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateRefund } from '../src/domain/refundPolicy.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const now = new Date('2026-12-01T12:00:00.000Z');

function eventAfter(milliseconds) {
  return new Date(now.getTime() + milliseconds).toISOString();
}

test('refund policy: returns 100% at exactly seven days', () => {
  assert.deepEqual(
    calculateRefund({
      amountCents: 10001,
      eventStartsAt: eventAfter(7 * DAY_MS),
      now,
    }),
    { amountCents: 10001, percentage: 100 },
  );
});

test('refund policy: returns 50% just under seven days', () => {
  assert.deepEqual(
    calculateRefund({
      amountCents: 10001,
      eventStartsAt: eventAfter(7 * DAY_MS - 1),
      now,
    }),
    { amountCents: 5000, percentage: 50 },
  );
});

test('refund policy: returns 50% at exactly two days', () => {
  assert.deepEqual(
    calculateRefund({
      amountCents: 10001,
      eventStartsAt: eventAfter(2 * DAY_MS),
      now,
    }),
    { amountCents: 5000, percentage: 50 },
  );
});

test('refund policy: returns zero just under two days', () => {
  assert.deepEqual(
    calculateRefund({
      amountCents: 10001,
      eventStartsAt: eventAfter(2 * DAY_MS - 1),
      now,
    }),
    { amountCents: 0, percentage: 0 },
  );
});

test('refund policy: returns zero for an event starting in one hour', () => {
  assert.deepEqual(
    calculateRefund({
      amountCents: 5000,
      eventStartsAt: eventAfter(60 * 60 * 1000),
      now,
    }),
    { amountCents: 0, percentage: 0 },
  );
});

test('refund policy: rejects an event starting exactly now', () => {
  assert.throws(
    () => calculateRefund({ amountCents: 5000, eventStartsAt: now, now }),
    (error) => error.code === 'EVENT_STARTED',
  );
});

test('refund policy: rejects an event that has already started', () => {
  assert.throws(
    () => calculateRefund({
      amountCents: 5000,
      eventStartsAt: eventAfter(-1),
      now,
    }),
    (error) => error.code === 'EVENT_STARTED',
  );
});

test('refund policy: rejects negative refund amounts', () => {
  assert.throws(
    () => calculateRefund({
      amountCents: -1,
      eventStartsAt: eventAfter(7 * DAY_MS),
      now,
    }),
    (error) => error.code === 'VALIDATION',
  );
});

test('refund policy: rejects fractional-cent amounts', () => {
  assert.throws(
    () => calculateRefund({
      amountCents: 100.5,
      eventStartsAt: eventAfter(7 * DAY_MS),
      now,
    }),
    (error) => error.code === 'VALIDATION',
  );
});

test('refund policy: rejects invalid event dates', () => {
  assert.throws(
    () => calculateRefund({
      amountCents: 5000,
      eventStartsAt: 'not-a-date',
      now,
    }),
    (error) => error.code === 'VALIDATION',
  );
});

test('refund policy: rejects invalid current dates', () => {
  assert.throws(
    () => calculateRefund({
      amountCents: 5000,
      eventStartsAt: eventAfter(7 * DAY_MS),
      now: 'not-a-date',
    }),
    (error) => error.code === 'VALIDATION',
  );
});
