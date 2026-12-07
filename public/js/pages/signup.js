import { signup } from '../api.js';

const form = document.querySelector('#signup-form');
const status = document.querySelector('#status');
const submitButton = form.querySelector('button[type="submit"]');

form.addEventListener('submit', async (event) => {
  event.preventDefault();

  if (submitButton.disabled) return;

  const formData = new FormData(form);
  const name = formData.get('name').trim();
  const email = formData.get('email').trim();
  const password = formData.get('password');
  const role = formData.get('role');

  submitButton.disabled = true;
  submitButton.textContent = 'Creating account...';
  status.textContent = 'Registering your account...';

  try {
    const result = await signup({ name, email, password, role });

    status.textContent = 'Account created successfully. Redirecting...';

    const destinations = {
      attendee: '/my-tickets',
      organizer: '/organizer',
      staff: '/',
    };

    window.location.assign(destinations[result.user.role] || '/');
  } catch (error) {
    status.textContent =
      error.message || 'Unable to create your account. Please try again.';

    submitButton.disabled = false;
    submitButton.textContent = 'Create account';
  }
});
