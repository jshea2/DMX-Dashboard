const crypto = require('crypto');

// A device proves who it is with a secret it keeps in its own browser storage.
// The server never stores or broadcasts that secret: it stores and shares only
// this one-way public id, so seeing another user's id does not let you become them.
function publicClientId(secret) {
  return crypto.createHash('sha256').update(String(secret)).digest('hex').slice(0, 32);
}

function shortIdFromSecret(secret) {
  return String(secret).substring(0, 6).toUpperCase();
}

function isLoopbackAddress(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

module.exports = { publicClientId, shortIdFromSecret, isLoopbackAddress };
