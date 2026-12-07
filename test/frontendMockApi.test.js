import {
  afterEach,
  beforeEach,
  describe,
  it,
} from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../public/js/api.js';

const originalFetch = globalThis.fetch;
const originalStorage = Object.getOwnPropertyDescriptor(
  globalThis,
  'sessionStorage',
);

let storage;
let requests;
let respond;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  storage = new Map();
  requests = [];
  respond = () => jsonResponse({});

  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem(key) {
        return storage.get(key) ?? null;
      },
      setItem(key, value) {
        storage.set(key, String(value));
      },
      removeItem(key) {
        storage.delete(key);
      },
    },
  });

  globalThis.fetch = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    return respond(String(url), options);
  };
});

afterEach(() => {
  if (originalFetch) {
    globalThis.fetch = originalFetch;
  } else {
    delete globalThis.fetch;
  }

  if (originalStorage) {
    Object.defineProperty(
      globalThis,
      'sessionStorage',
      originalStorage,
    );
  } else {
    delete globalThis.sessionStorage;
  }
});

describe('frontend API adapter', () => {
  it('sends event search filters to the real API', async () => {
    respond = () => jsonResponse({ events: [{ id: 'event-1' }] });

    const result = await api.listEvents({
      q: 'technology',
      city: 'Lagos',
      from: '2027-02-01',
      to: '2027-02-28',
      maxPriceCents: 500000,
      onlyAvailable: true,
      sort: 'price',
    });

    assert.equal(result.events.length, 1);

    const url = new URL(requests[0].url, 'http://localhost');

    assert.equal(url.pathname, '/api/events');
    assert.equal(url.searchParams.get('q'), 'technology');
    assert.equal(url.searchParams.get('city'), 'Lagos');
    assert.equal(url.searchParams.get('from'), '2027-02-01');
    assert.equal(url.searchParams.get('to'), '2027-02-28');
    assert.equal(url.searchParams.get('maxPriceCents'), '500000');
    assert.equal(url.searchParams.get('onlyAvailable'), 'true');
    assert.equal(url.searchParams.get('sort'), 'price');
    assert.equal(requests[0].options.headers.Authorization, undefined);
  });

  it('stores the token and public user after login', async () => {
    const loginResult = {
      token: 'signed-test-token',
      user: {
        id: 'user-1',
        name: 'Ada',
        email: 'ada@example.com',
        role: 'attendee',
      },
    };

    respond = () => jsonResponse(loginResult);

    const result = await api.login({
      email: 'ada@example.com',
      password: 'password-123',
    });

    assert.deepEqual(result, loginResult);
    assert.equal(storage.get('ticketing_token'), 'signed-test-token');
    assert.deepEqual(
      JSON.parse(storage.get('ticketing_user')),
      loginResult.user,
    );

    assert.equal(requests[0].url, '/api/auth/login');
    assert.equal(requests[0].options.method, 'POST');
    assert.deepEqual(
      JSON.parse(requests[0].options.body),
      { email: 'ada@example.com', password: 'password-123' },
    );
  });

  it('attaches the saved bearer token to protected requests', async () => {
    storage.set('ticketing_token', 'signed-test-token');
    respond = () => jsonResponse({
      id: 'user-1',
      email: 'ada@example.com',
      role: 'attendee',
    });

    const result = await api.getCurrentUser();

    assert.equal(result.id, 'user-1');
    assert.equal(
      requests[0].options.headers.Authorization,
      'Bearer signed-test-token',
    );
    assert.equal(requests[0].url, '/api/auth/me');
  });

  it('clears the session on logout', async () => {
    storage.set('ticketing_token', 'signed-test-token');
    storage.set('ticketing_user', JSON.stringify({ id: 'user-1' }));

    api.logout();

    assert.equal(storage.has('ticketing_token'), false);
    assert.equal(storage.has('ticketing_user'), false);

    respond = () => jsonResponse({ events: [] });
    await api.listEvents();

    assert.equal(requests[0].options.headers.Authorization, undefined);
  });

  it('preserves backend error status, code and message', async () => {
    respond = () => jsonResponse({
      error: {
        code: 'FORBIDDEN',
        message: 'You cannot access this resource.',
      },
    }, 403);

    await assert.rejects(
      api.createEvent({ title: 'Test event' }),
      (error) => {
        assert.equal(error.status, 403);
        assert.equal(error.code, 'FORBIDDEN');
        assert.equal(error.message, 'You cannot access this resource.');
        return true;
      },
    );
  });

  it('sends the correct booking and payment requests', async () => {
    respond = (url) => {
      if (url === '/api/bookings') {
        return jsonResponse({ reference: 'BK-0001', status: 'pending' }, 201);
      }

      return jsonResponse({ reference: 'BK-0001', status: 'paid' });
    };

    const booking = await api.createBooking({
      tierId: 'tier-1',
      quantity: 2,
    });

    assert.equal(booking.reference, 'BK-0001');
    assert.equal(requests[0].url, '/api/bookings');
    assert.equal(requests[0].options.method, 'POST');
    assert.deepEqual(
      JSON.parse(requests[0].options.body),
      { tierId: 'tier-1', quantity: 2 },
    );

    const paid = await api.pay('BK-0001', 'tok_success');

    assert.equal(paid.status, 'paid');
    assert.equal(requests[1].url, '/api/bookings/BK-0001/pay');
    assert.deepEqual(
      JSON.parse(requests[1].options.body),
      { paymentToken: 'tok_success' },
    );
  });

  it('uses the correct organizer endpoints and request bodies', async () => {
    respond = () => jsonResponse({});

    await api.listMyEvents();
    await api.createEvent({ title: 'Test event' });
    await api.addTicketTier('event-1', {
      name: 'General',
      priceCents: 5000,
      capacity: 20,
    });
    await api.publishEvent('event-1');
    await api.unpublishEvent('event-1');

    assert.deepEqual(
      requests.map((request) => request.url),
      [
        '/api/my/events',
        '/api/events',
        '/api/events/event-1/tiers',
        '/api/events/event-1/publish',
        '/api/events/event-1/unpublish',
      ],
    );

    assert.deepEqual(
      JSON.parse(requests[1].options.body),
      { title: 'Test event' },
    );

    assert.deepEqual(
      JSON.parse(requests[2].options.body),
      {
        name: 'General',
        priceCents: 5000,
        capacity: 20,
      },
    );

    assert.equal(requests[3].options.method, 'POST');
    assert.equal(requests[4].options.method, 'POST');
  });

  it('sends signup details to the authentication endpoint', async () => {
    respond = () => jsonResponse({
      token: 'new-token',
      user: { id: 'user-2', role: 'organizer' },
    }, 201);

    const result = await api.signup({
      name: 'Bayo',
      email: 'bayo@example.com',
      password: 'password-123',
      role: 'organizer',
    });

    assert.equal(result.token, 'new-token');
    assert.equal(storage.get('ticketing_token'), 'new-token');
    assert.deepEqual(
      JSON.parse(storage.get('ticketing_user')),
      { id: 'user-2', role: 'organizer' },
    );

    assert.equal(requests[0].url, '/api/auth/signup');
    assert.equal(requests[0].options.method, 'POST');
    assert.deepEqual(
      JSON.parse(requests[0].options.body),
      {
        name: 'Bayo',
        email: 'bayo@example.com',
        password: 'password-123',
        role: 'organizer',
      },
    );
  });
});
