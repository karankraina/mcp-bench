const crypto = require('crypto');

/** Short-lived CSP configs for sandbox.html?cspToken= (one-shot, session-minted). */
const store = new Map();
const TTL_MS = 10 * 60 * 1000;

function putCsp(csp, sessionId, hostOrigin) {
  if (!sessionId || typeof sessionId !== 'string') {
    throw new Error('sessionId is required to mint a CSP token');
  }
  if (!hostOrigin || typeof hostOrigin !== 'string') {
    throw new Error('hostOrigin is required to mint a CSP token');
  }
  const token = crypto.randomBytes(16).toString('hex');
  store.set(token, {
    csp: csp && typeof csp === 'object' ? csp : {},
    expires: Date.now() + TTL_MS,
    sessionId,
    hostOrigin
  });
  return token;
}

/**
 * One-shot consume. Returns CSP config or undefined.
 * @param {string} token
 * @param {string} sessionId Must match the session that minted the token.
 * @param {string} hostOrigin Must match the origin bound at mint time.
 */
function takeCsp(token, sessionId, hostOrigin) {
  if (!token || typeof token !== 'string') return undefined;
  const entry = store.get(token);
  if (!entry) return undefined;
  if (Date.now() > entry.expires) {
    store.delete(token);
    return undefined;
  }
  // Do not burn the token on mismatch — wrong/missing session or origin must not
  // invalidate a mint the correct browser session can still consume.
  if (!sessionId || typeof sessionId !== 'string' || entry.sessionId !== sessionId) {
    return undefined;
  }
  if (!hostOrigin || typeof hostOrigin !== 'string' || entry.hostOrigin !== hostOrigin) {
    return undefined;
  }
  store.delete(token);
  return entry.csp;
}

/** @deprecated use takeCsp — kept for tests that only check presence */
function getCsp(token, sessionId, hostOrigin) {
  return takeCsp(token, sessionId, hostOrigin);
}

function parseHostOrigin(value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

module.exports = { putCsp, takeCsp, getCsp, parseHostOrigin };
