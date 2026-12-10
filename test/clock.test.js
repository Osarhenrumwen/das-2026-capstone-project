import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createClock,
  BOOKING_HOLD_MINUTES,
  BOOKING_HOLD_MILLISECONDS,
} from '../src/lib/clock.js';

test('createClock returns a valid current date by default', () => {
  const clock = createClock();
  const before = Date.now();
  const current = clock.now();
  const after = Date.now();

  assert.ok(current instanceof Date);
  assert.ok(current.getTime() >= before);
  assert.ok(current.getTime() <= after);
});

test('createClock supports an injected clock', () => {
  const fixedDate = new Date('2026-12-09T06:00:00.000Z');
  const clock = createClock({ now: () => fixedDate });

  assert.equal(clock.now().toISOString(), '2026-12-09T06:00:00.000Z');
});

test('createClock returns a copy rather than the original date', () => {
  const fixedDate = new Date('2026-12-09T06:00:00.000Z');
  const clock = createClock({ now: () => fixedDate });
  const returnedDate = clock.now();

  returnedDate.setUTCFullYear(2030);

  assert.equal(fixedDate.toISOString(), '2026-12-09T06:00:00.000Z');
});

test('createClock rejects an invalid date from the injected clock', () => {
  const clock = createClock({ now: () => 'not-a-date' });

  assert.throws(() => clock.now(), {
    name: 'TypeError',
    message: 'The clock must return a valid date',
  });
});

test('addMilliseconds calculates a future date without changing the original', () => {
  const clock = createClock();
  const start = new Date('2026-12-09T06:00:00.000Z');
  const future = clock.addMilliseconds(start, 30_000);

  assert.equal(future.toISOString(), '2026-12-09T06:00:30.000Z');
  assert.equal(start.toISOString(), '2026-12-09T06:00:00.000Z');
});

test('addMilliseconds accepts a date string', () => {
  const clock = createClock();
  const future = clock.addMilliseconds('2026-12-09T06:00:00.000Z', 60_000);

  assert.equal(future.toISOString(), '2026-12-09T06:01:00.000Z');
});

test('addMilliseconds rejects invalid dates', () => {
  const clock = createClock();

  assert.throws(() => clock.addMilliseconds('not-a-date', 1000), {
    name: 'TypeError',
    message: 'A valid date is required',
  });
});

test('addMilliseconds rejects negative or invalid durations', () => {
  const clock = createClock();
  const start = new Date('2026-12-09T06:00:00.000Z');

  assert.throws(() => clock.addMilliseconds(start, -1), {
    name: 'TypeError',
    message: 'Milliseconds must be a non-negative number',
  });

  assert.throws(() => clock.addMilliseconds(start, Number.NaN), {
    name: 'TypeError',
    message: 'Milliseconds must be a non-negative number',
  });
});

test('booking hold duration is exactly ten minutes', () => {
  assert.equal(BOOKING_HOLD_MINUTES, 10);
  assert.equal(BOOKING_HOLD_MILLISECONDS, 600_000);
});
