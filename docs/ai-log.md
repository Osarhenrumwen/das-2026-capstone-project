# AI log

Every time you give an AI tool a significant prompt, add an entry. Three lines each.
"Nothing was wrong" is allowed, but it is rarely true. Your instructor will read this.

## Build 1

### Prompt 1: Build 1 prompt (docs/build-1.md)

- **What I asked:** Create the terminal-only domain core for the Event Ticketing capstone: domain errors, cryptographically generated IDs and readable booking references, a linked-list FIFO waitlist, event and ticket-tier management, booking and cancellation rules, fast booking-reference lookup, a demo and a benchmark.
- **What came back:** The domain modules, validation helpers, in-memory inventory store, linked-list queue, terminal demo, and benchmark comparing Array.find with Map.get.
- **What was wrong (or "nothing"):** The implementation needed stronger input validation and safeguards around invalid user IDs and failed bookings. I added validation for blank user IDs, verified that failed bookings leave inventory and booking records unchanged, and added tests confirming that cancellation releases seats only once. I also verified whole-cent money calculations, FIFO behaviour and fast reference lookup. The final test suite passed all 196 tests.

## Build 2

### Prompt 1: Build 2 prompt (docs/build-2.md)

- **What I asked:** Implement the Build 2 search, filter, merge-sort, publishing, ticket-tier and booking rules, plus acceptance-criteria tests and an npm test script.
- **What came back:** Merge sort, pure event-search functions, in-memory publish/list logic, domain tests and the completed `npm test` script. The later repository/API work also exposed these rules through the real service and HTTP layers.
- **What was wrong (or "nothing"):** Added strict calendar-date validation, separate title/venue matching, an in-memory `unpublishEvent` helper, and explicit S04 acceptance criteria. No merge-sort stability or mutation issues were found.

### Prompt 2: Review Build 2 against the existing repo and add missing tests

- **What I asked:** I compared docs/build-2.md with the repo and asked the AI to find which Build 2 acceptance criteria had no test, then write the missing tests.
- **What came back:** A new file, `test/build2-gaps.test.js`, with 12 tests: empty lists, filter and search leaving the original list unchanged, events with no tiers left out of price filters and last in the price sort, searching "JAZZ" in capitals, a 5 PM event with `to` set to its date, every VALIDATION error for bad dates, prices and sort options, and `mergeSort` never calling `Array.prototype.sort` and always returning a new array.
- **What was wrong (or "nothing"):** The 12 new tests passed. But when I ran the full suite, 5 older tests failed. Earlier, Copilot in VS Code had edited `eventSearch.js` so that sorting by date compared only the calendar day. Events on the same day then sorted by title instead of time, which broke the date-sort tests in `api.test.js` and `eventSearch.test.js` (3 tests, each run on the memory and SQLite repositories). I found this with `git status` and `git diff`. When I checked the file again, date sorting compared full timestamps once more, and all 216 tests passed. I kept Copilot's good changes: strict calendar-date validation (it rejects dates like 2026-02-31) and matching title and venue separately.

## Build 3

### Prompt 1: Build 3 prompt (docs/build-3.md)

- **What I asked:** Add the architecture diagrams, booking state machine, Node HTTP router/server, configuration, startup script, and tests.
- **What came back:** A layered architecture document, explicit booking transitions, static-file HTTP server, `/health` route, startup configuration, and `node:test` coverage.
- **What was wrong (or "nothing"):** The first server draft relied on an implicit response/request property for HEAD handling and had redundant error-status logic; both were simplified. Added a regression test proving static requests cannot escape `public/`.

## Build 4

### Prompt 1: Build 4 prompt (docs/build-4.md)

- **What I asked:** The Build 4 prompt: an in-memory repository, event and booking services, a mock payment gateway, the API routes, `docs/api-examples.md` and API tests that start the real server.
- **What came back:** `src/repositories/memory.js`, `src/services/eventService.js`, `src/services/bookingService.js`, `src/lib/mockPaymentGateway.js`, `src/http/routes.js`, wiring in `src/server.js`, an error-code-to-status map in `src/http/app.js`, `docs/api-examples.md` and `test/api.test.js`.
- **What was wrong (or "nothing"):** In the Build 3 code, every DomainError came back as 400, so SOLD_OUT and NOT_FOUND would have had the wrong status; added one code-to-status map in app.js. The validation helpers lived privately inside inventory.js, so reusing them meant moving them to src/domain/validation.js rather than copying. Known gap left on purpose: two bookings at the same moment can both take the last seat (Build 5). The implementation review confirmed that the in-memory repository, event and booking services, mock payment gateway, API routes and Build 4 server are present. Manual API checks confirmed that protected requests work with a valid x-user-id header and that requests without the header are rejected with 401 UNAUTHENTICATED. The API examples matched the tested routes. The full automated test suite passed all 216 tests. However, the API tests start the server in the default bearer-token mode, so the Build 4 x-user-id identity mode still needs dedicated automated test coverage.
- **Rules I was unsure about:** whether `venue` is required (kept optional, as in Build 2); whether a stranger paying someone else's booking should get 403 or 404 (chose 403 `FORBIDDEN`); added `unpublish`, `GET /api/events/:id` and `GET /api/bookings/:reference`, which the prompt did not list but S04 and the curl examples need.

## Build 5

### Prompt 1: move to SQLite and reproduce the problem (docs/build-5.md)

- **What I asked:** `src/db/schema.sql` and `src/db/connection.js` on `node:sqlite`, a SQLite repository with the same methods as `memory.js`, `scripts/seed.js`, and `scripts/oversell-demo.js` firing 50 bookings at the last seat with `Promise.all`.
- **What came back:** The schema (users, events, ticket_tiers, bookings with PRIMARY KEY, FOREIGN KEY, UNIQUE and CHECK, including `CHECK (sold >= 0 AND sold <= capacity)`), `src/repositories/sqlite.js` with prepared `?` statements, the seed and oversell scripts, and `seed`/`oversell` in `package.json`.
- **What was wrong (or "nothing"):** The CHECK on `sold` did **not** catch the bug: every racing request saved `sold = 9 + 1 = 10`, so the column looked right while 50 bookings existed for 1 seat (a lost update). The demo had to count rows in `bookings`, not just read `sold`. SQLite also ignores FOREIGN KEY unless `PRAGMA foreign_keys = ON` is set on every connection. There is no signup yet, so bookings would fail their FOREIGN KEY on `users`; the repository inserts a bare user row the first time an id is seen (`INSERT OR IGNORE`).
- **Rules I was unsure about:** whether `users` should exist before Build 7 (kept it, with name, email and role empty for now).

### Prompt 2: fix it

- **What I asked:** Reserve seats with one atomic UPDATE and use the changed-row count; add `test/oversell.test.js`; show the demo before and after.
- **What came back:** `reserveSeats` and `releaseSeats` in both repositories, `bookingService.book` using `reserveSeats` instead of read-check-write, `cancel` using `releaseSeats`, and the oversell test. Demo before: 50 succeeded, 59 bookings for 10 seats. After: 1 succeeded, 49 `SOLD_OUT`, 10 bookings for 10 seats.
- **Why a lock variable or a second check does not work:** A second check reads the same stale number, because every request can read before any of them writes; checking twice only makes the gap smaller, not gone. A lock variable lives in one Node process, so a second server process (or a script writing to the same database) never sees it, and a forgotten unlock after an error blocks every later booking.
- **What was wrong (or "nothing"):** If saving the booking failed after the seat was taken, the seat stayed taken forever; added a `releaseSeats` in a `catch`. I checked that the test fails without the fix by putting the Build 4 lines back: all 4 oversell tests failed, then passed again with the fix. Known gap for Build 8: two cancel requests at the same moment could both pass the status check (refunds must release seats exactly once).

### Prompt 3: fix SQLite server repository import

- **What I asked:** Investigate and fix the SQLite server startup issue caused by the missing repository import in `src/server.js`.
- **What came back:** Identified the missing `createSqliteRepository` import and added it to `src/server.js`, allowing the server to initialise the SQLite repository correctly.
- **What was wrong (or "nothing"):** The server referenced `createSqliteRepository` without importing it. After the correction, the full suite passed all 216 tests, SQLite-backed server startup and persistence after restart were verified, and PR #6 was merged into `main`.

## Build 6

### Prompt 1: Build 6 frontend on mock data (`docs/build-6.md`)

- **What I asked:** Build the browser frontend in plain HTML, CSS and JavaScript ES modules, using mock data through `public/js/api.js`. The work covered event browsing, search, city, price and date filters, sorting, event details, ticket quantities, booking, checkout countdown and mock payment, including sold-out and declined-payment handling.
- **What came back:** The frontend pages, shared DOM helper, mock data and API modules, responsive styles, and frontend mock API tests. The pages use the mock API rather than calling `fetch` directly.
- **What was wrong (or "nothing"):** Review identified missing date-filter coverage and edge cases in the mock API tests. Added date validation and inclusive end-date handling, maximum-price and sort-option validation, no-tier price handling, and tests for same-day title ordering and declined-payment retry. Browser testing also showed that the quantity input needed an explicit `step: 1`; this was added alongside the existing `min: 1` and available-seat maximum. I then verified that zero could no longer be entered, checked the booking and payment flows, and reviewed the changed frontend files. The final full test suite passed all 227 tests with 0 failures. Build 2's same-day date-sorting criterion was checked and confirmed.


## Build 7

### Prompt 1: Build 7 implementation and review (docs/build-7.md)

- **What I asked:** Implement signup and login, password hashing, signed tokens, attendee/organizer/staff roles, server-side authorization, booking privacy, and the real frontend API. Add the login, signup, My Tickets and Organizer Dashboard pages, and satisfy the Build 7 acceptance criteria.
- **What came back:** The authentication and authorization implementation, frontend session and API modules, new pages, organizer event-management actions, and automated tests.
- **What was wrong (or "nothing"):** Browser testing found that the homepage expected ticket-tier data that the public events endpoint did not return; corrected it to use the endpoint's summary fields. The checkout page also expected a `holdUntil` value that the backend did not provide, so I removed the unsupported countdown and kept the pending-payment message. I added startup validation requiring `AUTH_SECRET` to contain at least 16 characters before the server opens the database, and documented how to configure it. The final full test suite passed all 224 tests with 0 failures. Browser checks verified signup, login, event browsing, booking, payment, My Tickets, and organizer event creation, ticket tiers, publishing and unpublishing.
## Build 8

### Prompt 1: Build 8 implementation and review (docs/build-8.md)

- **What I asked:** Implement the time-based refund policy, paid booking cancellation and refunds, unpaid booking expiry, FIFO waitlist joining and timed offers, plus the required tests and attendee-facing website changes.
- **What came back:** A controllable clock, refund policy, booking expiry and refund handling, waitlist and timed-offer services, API routes, SQLite and memory repository support, maintenance processing, frontend refund previews and waitlist controls, and attendee-facing timed-offer listing, countdown and acceptance.
- **What was wrong (or "nothing"):** I reviewed the implementation and added tests for active-offer ownership, authentication and expired-offer filtering. The attendee-facing offer page needed API functions to list and accept offers, a dedicated offers section, a live countdown and refresh handling after acceptance or booking cancellation. The final full test run passed all 321 tests across 66 suites with 0 failures. Frontend syntax checks passed, but browser-level verification of the timed-offer flow is still outstanding.
