// Client identity management
// Generates and stores a unique, secret id for this device. The server only
// ever shares a one-way public id derived from it, so keep this value private.

const CLIENT_ID_KEY = 'dmx_client_id';

// Generate a random UUID v4. crypto.randomUUID is unavailable on plain-http
// LAN pages, but crypto.getRandomValues works everywhere.
function generateUUID() {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

let memoryClientId = null;

// Get or create clientId
export function getClientId() {
  if (memoryClientId) return memoryClientId;
  try {
    let clientId = localStorage.getItem(CLIENT_ID_KEY);
    if (!clientId) {
      clientId = generateUUID();
      localStorage.setItem(CLIENT_ID_KEY, clientId);
    }
    memoryClientId = clientId;
  } catch (error) {
    // Storage can be blocked (private browsing); fall back to an id for this page load.
    memoryClientId = generateUUID();
  }
  return memoryClientId;
}
