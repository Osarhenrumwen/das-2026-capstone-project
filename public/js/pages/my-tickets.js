import { listMyBookings } from '../api.js';
import { el, clear, formatMoney, formatDate } from '../ui.js';
import { renderNavigation } from '../nav.js';

const status = document.querySelector('#status');
const bookingsContainer = document.querySelector('#bookings');

renderNavigation();

function displayBooking(booking) {
  const event = booking.event || {};
  const details = [
    el('h2', { text: event.title || 'Event details unavailable' }),
  ];

  const location = [event.venue, event.city].filter(Boolean).join(', ');

  if (location) {
    details.push(el('p', { text: location }));
  }

  if (event.startsAt) {
    details.push(el('p', {
      text: `Event date: ${formatDate(event.startsAt)}`,
    }));
  }

  if (booking.tierName) {
    details.push(el('p', {
      text: `Ticket type: ${booking.tierName}`,
    }));
  }

  details.push(
    el('p', { text: `Quantity: ${booking.quantity}` }),
    el('p', { text: `Amount: ${formatMoney(booking.amountCents)}` }),
    el('p', { text: `Booking reference: ${booking.reference}` }),
  );

  const bookingStatus = booking.status || 'unknown';
  const statusLabels = {
    pending: 'Pending payment',
    paid: 'Paid',
    cancelled: 'Cancelled',
  };

  details.push(
    el('p', {
      class: `booking-status booking-status-${bookingStatus}`,
      text: `Payment status: ${statusLabels[bookingStatus] || bookingStatus}`,
    }),
  );

  return el('article', { class: 'booking-card' }, details);
}

async function loadBookings() {
  status.textContent = 'Loading your tickets...';
  clear(bookingsContainer);

  try {
    const result = await listMyBookings();
    const bookings = result.bookings || [];

    if (bookings.length === 0) {
      status.textContent = "You haven't booked any tickets yet.";
      bookingsContainer.append(
        el('p', {}, [
          'Ready to find an event? ',
          el('a', { href: '/', text: 'Browse events' }),
        ]),
      );
      return;
    }

    status.textContent = `You have ${bookings.length} booking(s).`;

    for (const booking of bookings) {
      bookingsContainer.append(displayBooking(booking));
    }
  } catch (error) {
    status.textContent =
      error.message || 'Unable to load your tickets. Please try again.';

    bookingsContainer.append(
      el('p', {}, [
        'You may need to ',
        el('a', { href: '/login', text: 'log in' }),
        ' before viewing your tickets.',
      ]),
    );
  }
}

loadBookings();
