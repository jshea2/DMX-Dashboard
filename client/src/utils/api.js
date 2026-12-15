import { getClientId } from './clientIdentity';

// All requests to the server's REST API go through here so the server can
// tell which device is asking and apply that device's role.
export function apiFetch(input, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set('X-Client-Id', getClientId());
  return fetch(input, { ...init, headers });
}
