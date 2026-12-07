// Build 7: browser session storage.
// Only the signed token and public user details are stored here.

const TOKEN_KEY = 'ticketing_token';
const USER_KEY = 'ticketing_user';

export function getToken() {
  return sessionStorage.getItem(TOKEN_KEY);
}

export function getSessionUser() {
  const stored = sessionStorage.getItem(USER_KEY);

  if (!stored) return null;

  try {
    return JSON.parse(stored);
  } catch {
    clearSession();
    return null;
  }
}

export function saveSession({ token, user }) {
  if (typeof token !== 'string' || !token || !user) {
    throw new Error('A valid login response is required.');
  }

  sessionStorage.setItem(TOKEN_KEY, token);
  sessionStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearSession() {
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(USER_KEY);
}
