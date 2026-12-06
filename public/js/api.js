// The API seam. Pages call only these functions and never call fetch.
// For now they read from mockData.js and return the same shapes as the real API
// (docs/api-examples.md). In Build 7 this ONE file switches to fetch('/api/...').

import { mockEvents } from './mockData.js';

const DELAY_MS = 300;
const HOLD_SECONDS = 10 * 60;
const SUCCESS_TOKEN = 'tok_success';

// A working copy, so bookings change what the pages see.
const events = structuredClone(mockEvents);
const bookings = new Map();
let bookingCounter = 0;

function wait() {
  return new Promise((resolve) => setTimeout(resolve, DELAY_MS));
}

// Same shape as the real error body: { code, message }, plus the HTTP status.
function apiError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function copy(value) {
  return structuredClone(value);
}

function lowestPrice(event) {
  return event.tiers.length
    ? Math.min(...event.tiers.map((tier) => tier.priceCents))
    : null;
}

function seatsLeft(event) {
  return event.tiers.reduce((sum, tier) => sum + tier.seatsLeft, 0);
}

function parseDate(value, field, { endOfDay = false } = {}) {
  if (typeof value !== 'string') {
    throw apiError(400, 'VALIDATION', `${field} must be a valid date`);
  }

  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);

  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

    if (month < 1 || month > 12 || day < 1 || day > daysInMonth) {
      throw apiError(400, 'VALIDATION', `${field} must be a valid date`);
    }
  } else if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    throw apiError(400, 'VALIDATION', `${field} must be a valid date`);
  }

  const timestamp = new Date(value).getTime();

  if (Number.isNaN(timestamp)) {
    throw apiError(400, 'VALIDATION', `${field} must be a valid date`);
  }

  return endOfDay && dateOnly
    ? timestamp + 24 * 60 * 60 * 1000 - 1
    : timestamp;
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareTitle(a, b) {
  return compareText(a.title.toLowerCase(), b.title.toLowerCase())
    || compareText(a.id, b.id);
}

// GET /api/events -> { events: [...] }
export async function listEvents({
  q = '',
  city = '',
  from,
  to,
  maxPriceCents,
  onlyAvailable = false,
  sort = 'date',
} = {}) {
  await wait();

  const fromTime = from ? parseDate(from, 'from') : undefined;
  const toTime = to ? parseDate(to, 'to', { endOfDay: true }) : undefined;

  if (
    maxPriceCents !== undefined
    && (!Number.isInteger(maxPriceCents) || maxPriceCents < 0)
  ) {
    throw apiError(
      400,
      'VALIDATION',
      'maxPriceCents must be a whole number of cents',
    );
  }

  const sorters = {
    date: (a, b) => {
      const dateA = a.startsAt.slice(0, 10);
      const dateB = b.startsAt.slice(0, 10);
      return compareText(dateA, dateB) || compareTitle(a, b);
    },
    price: (a, b) => {
      const priceA = lowestPrice(a) ?? Infinity;
      const priceB = lowestPrice(b) ?? Infinity;
      return (priceA - priceB) || compareTitle(a, b);
    },
    availability: (a, b) => seatsLeft(b) - seatsLeft(a) || compareTitle(a, b),
  };

  if (!Object.hasOwn(sorters, sort)) {
    throw apiError(400, 'VALIDATION', 'Unknown sort option');
  }

  const needle = q.trim().toLowerCase();
  let result = events.filter((event) => event.status === 'published');

  if (needle) {
    result = result.filter((event) =>
      `${event.title} ${event.venue}`.toLowerCase().includes(needle),
    );
  }

  if (city) {
    result = result.filter(
      (event) => event.city.toLowerCase() === city.toLowerCase(),
    );
  }

  if (fromTime !== undefined) {
    result = result.filter(
      (event) => new Date(event.startsAt).getTime() >= fromTime,
    );
  }

  if (toTime !== undefined) {
    result = result.filter(
      (event) => new Date(event.startsAt).getTime() <= toTime,
    );
  }

  if (maxPriceCents !== undefined) {
    result = result.filter((event) => {
      const price = lowestPrice(event);
      return price !== null && price <= maxPriceCents;
    });
  }

  if (onlyAvailable) {
    result = result.filter((event) => seatsLeft(event) > 0);
  }

  result = [...result].sort(sorters[sort]);

  return { events: copy(result) };
}

// GET /api/events/:id -> the event with its tiers
export async function getEvent(id) {
  await wait();
  const event = events.find((e) => e.id === id && e.status === 'published');
  if (!event) throw apiError(404, 'NOT_FOUND', 'No such event');
  return copy(event);
}

// POST /api/bookings -> a pending booking
export async function createBooking({ tierId, quantity }) {
  await wait();
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
    throw apiError(400, 'VALIDATION', 'Quantity must be a whole number from 1 to 10');
  }
  const event = events.find((e) => e.tiers.some((t) => t.id === tierId));
  const tier = event?.tiers.find((t) => t.id === tierId);
  if (!tier) throw apiError(404, 'NOT_FOUND', 'No such ticket tier');
  if (quantity > tier.seatsLeft) {
    throw apiError(409, 'SOLD_OUT', `Only ${tier.seatsLeft} ticket(s) left in ${tier.name}`);
  }
  tier.sold += quantity;
  tier.seatsLeft -= quantity;

  bookingCounter += 1;
  const booking = {
    reference: `BK-${String(bookingCounter).padStart(4, '0')}`,
    eventId: event.id,
    tierId,
    quantity,
    amountCents: tier.priceCents * quantity,
    status: 'pending',
    holdUntil: new Date(Date.now() + HOLD_SECONDS * 1000).toISOString(),
  };
  bookings.set(booking.reference, booking);
  return copy(booking);
}

// POST /api/bookings/:reference/pay. tok_success pays, anything else is declined.
export async function pay(reference, paymentToken) {
  await wait();
  const booking = bookings.get(reference);
  if (!booking) throw apiError(404, 'NOT_FOUND', 'No such booking');
  if (booking.status === 'paid') return copy(booking);
  if (paymentToken !== SUCCESS_TOKEN) {
    // The booking stays pending, so the user can try again.
    throw apiError(402, 'PAYMENT_DECLINED', 'Card declined');
  }
  booking.status = 'paid';
  return copy(booking);
}
