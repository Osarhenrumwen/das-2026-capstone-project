import { login } from '../api.js';

const form = document.querySelector('#login-form');
const status = document.querySelector('#status');
const submitButton = form.querySelector('button[type="submit"]');

form.addEventListener('submit', async (event) => {
  event.preventDefault();

  if (submitButton.disabled) return;

  const formData = new FormData(form);
  const email = formData.get('email').trim();
  const password = formData.get('password');

  submitButton.disabled = true;
  submitButton.textContent = 'Logging in...';
  status.textContent = 'Signing you in...';

  try {
    const result = await login({ email, password });

    status.textContent = 'Login successful. Redirecting...';

    const destinations = {
      attendee: '/my-tickets',
      organizer: '/organizer',
      staff: '/',
    };

    window.location.assign(destinations[result.user.role] || '/');
  } catch (error) {
    status.textContent =
      error.message || 'Unable to log in. Please try again.';

    submitButton.disabled = false;
    submitButton.textContent = 'Log in';
  }
});
