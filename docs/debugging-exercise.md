# Build 8 Debugging Exercise: Timed Waitlist Offers

## Problem observed

Build 8 could create timed waitlist offers when seats became available, but the attendee-facing My Tickets page did not yet provide the complete experience for viewing and accepting those offers.

An attendee needed to be able to see their active offers, understand how long each offer remained available, and accept an offer before it expired.

## Investigation

I traced the feature through the backend and frontend rather than assuming that successful offer creation meant the user-facing feature was complete.

The investigation identified the missing attendee-facing pieces:

- An authenticated API endpoint to list the current attendee's active offers.
- A frontend API function to retrieve those offers.
- A frontend API function to accept an offer.
- A dedicated section on the My Tickets page to display offers.
- A countdown that updates while an offer remains active.
- Refresh handling after acceptance, expiry, or a booking cancellation that could create a new offer.

The offer listing also needed to return only the signed-in attendee's active offers. Expired offers should not be presented as available offers.

## Fix implemented

I added the authenticated `GET /api/waitlist/offers` endpoint and documented it in the OpenAPI specification.

The waitlist service lists active offers belonging to the requesting attendee and excludes expired offers.

On the frontend, I added API functions to list and accept offers. The My Tickets page now has a dedicated timed-offers section. Each displayed offer includes its event, ticket type, quantity, expiry information, a live countdown, and an Accept offer button.

After an offer is accepted, the page refreshes the offers and bookings. The page also refreshes offers after booking cancellation because that operation can make seats available to the waitlist.

## Verification

- Added automated tests for active-offer ownership, authentication, and expired-offer filtering.
- The full automated test suite passed: 321 tests across 66 suites, with 0 failures.
- Frontend JavaScript syntax checks passed.
- Browser-level verification of the timed-offer countdown and acceptance flow is still outstanding.

## What I learned

A backend feature is not complete from an attendee's perspective simply because the server can create an offer. The attendee must also be able to retrieve and understand the offer, act on it, and receive an accurate updated view afterwards.

I also learned to check ownership and expiry on the server rather than relying only on what the browser displays. A countdown is useful feedback, but the server must remain responsible for deciding whether an offer can still be accepted.
