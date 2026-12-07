import {
  listMyEvents,
  createEvent,
  addTicketTier,
  publishEvent,
  unpublishEvent,
} from '../api.js';

import {
  el,
  clear,
  formatMoney,
  formatDate,
} from '../ui.js';

import { renderNavigation } from '../nav.js';

const createForm = document.querySelector('#create-event-form');
const createStatus = document.querySelector('#create-status');
const eventsStatus = document.querySelector('#events-status');
const eventsList = document.querySelector('#events-list');
const createButton = createForm.querySelector('button[type="submit"]');

renderNavigation();

function displayEvent(event) {
  const card = el('article', { class: 'organizer-event-card' });

  const location = [event.venue, event.city].filter(Boolean).join(', ');

  card.append(
    el('h3', { text: event.title }),
    el('p', { text: `Status: ${event.status}` }),
  );

  if (location) {
    card.append(el('p', { text: location }));
  }

  if (event.startsAt) {
    card.append(
      el('p', { text: `Event date: ${formatDate(event.startsAt)}` }),
    );
  }

  const tiers = event.tiers || [];

  card.append(el('h4', { text: 'Ticket tiers' }));

  if (tiers.length === 0) {
    card.append(el('p', { text: 'No ticket tiers have been added yet.' }));
  } else {
    const tierList = el('ul');

    for (const tier of tiers) {
      tierList.append(
        el('li', {
          text: `${tier.name} — ${formatMoney(tier.priceCents)} — ${tier.seatsLeft} seats left`,
        }),
      );
    }

    card.append(tierList);
  }

  const tierForm = el('form', { class: 'tier-form' });

  tierForm.append(
    el('h4', { text: 'Add a ticket tier' }),
  );

  const nameLabel = el('label', { text: 'Tier name' });
  const nameInput = el('input', {
    name: 'name',
    type: 'text',
    required: true,
  });
  nameLabel.append(nameInput);

  const priceLabel = el('label', { text: 'Price (in kobo)' });
  const priceInput = el('input', {
    name: 'priceCents',
    type: 'number',
    min: '0',
    step: '1',
    required: true,
  });
  priceLabel.append(priceInput);

  const capacityLabel = el('label', { text: 'Ticket capacity' });
  const capacityInput = el('input', {
    name: 'capacity',
    type: 'number',
    min: '1',
    step: '1',
    required: true,
  });
  capacityLabel.append(capacityInput);

  const tierButton = el('button', {
    type: 'submit',
    text: 'Add ticket tier',
  });

  tierForm.append(
    nameLabel,
    priceLabel,
    capacityLabel,
    tierButton,
  );

  const tierStatus = el('p', {
    class: 'status',
    role: 'status',
    'aria-live': 'polite',
  });

  tierForm.addEventListener('submit', async (submitEvent) => {
    submitEvent.preventDefault();

    if (tierButton.disabled) return;

    const formData = new FormData(tierForm);
    const name = formData.get('name').trim();
    const priceCents = Number(formData.get('priceCents'));
    const capacity = Number(formData.get('capacity'));

    if (
      !name ||
      !Number.isInteger(priceCents) ||
      priceCents < 0 ||
      !Number.isInteger(capacity) ||
      capacity < 1
    ) {
      tierStatus.textContent =
        'Enter a tier name, a whole-number price and a capacity of at least 1.';
      return;
    }

    tierButton.disabled = true;
    tierButton.textContent = 'Adding tier...';
    tierStatus.textContent = 'Saving ticket tier...';

    try {
      await addTicketTier(event.id, {
        name,
        priceCents,
        capacity,
      });

      await loadEvents();
    } catch (error) {
      tierStatus.textContent =
        error.message || 'Unable to add this ticket tier.';
      tierButton.disabled = false;
      tierButton.textContent = 'Add ticket tier';
    }
  });

  card.append(tierForm, tierStatus);

  const actionButton = el('button', {
    type: 'button',
    class: 'primary',
    text: event.status === 'published' ? 'Unpublish event' : 'Publish event',
  });

  actionButton.addEventListener('click', async () => {
    if (actionButton.disabled) return;

    actionButton.disabled = true;
    actionButton.textContent = 'Updating event...';

    try {
      if (event.status === 'published') {
        await unpublishEvent(event.id);
      } else {
        await publishEvent(event.id);
      }

      await loadEvents();
    } catch (error) {
      eventsStatus.textContent =
        error.message || 'Unable to update this event.';
      actionButton.disabled = false;
      actionButton.textContent =
        event.status === 'published' ? 'Unpublish event' : 'Publish event';
    }
  });

  card.append(actionButton);

  return card;
}

async function loadEvents() {
  eventsStatus.textContent = 'Loading your events...';
  clear(eventsList);

  try {
    const result = await listMyEvents();
    const events = result.events || [];

    if (events.length === 0) {
      eventsStatus.textContent =
        'You have not created any events yet.';
      return;
    }

    eventsStatus.textContent = `You have ${events.length} event(s).`;

    for (const event of events) {
      eventsList.append(displayEvent(event));
    }
  } catch (error) {
    eventsStatus.textContent =
      error.message || 'Unable to load your events. Please try again.';
  }
}

createForm.addEventListener('submit', async (event) => {
  event.preventDefault();

  if (createButton.disabled) return;

  const formData = new FormData(createForm);

  const eventDetails = {
    title: formData.get('title').trim(),
    city: formData.get('city').trim(),
    venue: formData.get('venue').trim(),
    startsAt: formData.get('startsAt'),
  };

  if (
    !eventDetails.title ||
    !eventDetails.city ||
    !eventDetails.startsAt
  ) {
    createStatus.textContent =
      'Please provide an event title, city and date.';
    return;
  }

  createButton.disabled = true;
  createButton.textContent = 'Creating event...';
  createStatus.textContent = 'Creating your draft event...';

  try {
    await createEvent(eventDetails);

    createForm.reset();
    createStatus.textContent =
      'Your draft event was created successfully. Add a ticket tier before publishing.';

    await loadEvents();
  } catch (error) {
    createStatus.textContent =
      error.message || 'Unable to create your event. Please try again.';
  } finally {
    createButton.disabled = false;
    createButton.textContent = 'Create draft event';
  }
});

loadEvents();
