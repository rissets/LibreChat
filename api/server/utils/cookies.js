const { SESSION_HINT_COOKIE } = require('librechat-data-provider');
const { shouldUseSecureCookie } = require('@librechat/api');

const SESSION_COOKIE_NAMES = new Set([
  'connect.sid',
  'refreshToken',
  'token_provider',
  'openid_user_id',
  'openid_access_token',
  'openid_id_token',
  'link_challenge',
  'oauth_csrf',
  'oauth_session',
  SESSION_HINT_COOKIE,
]);

/**
 * Determines whether cookies must carry the `Secure` attribute.
 * Explicit `SESSION_COOKIE_SECURE` (`true` / `false`) always wins.
 * Otherwise `Secure` is enabled whenever running in production or behind an HTTPS domain.
 */
function isSecureCookieEnabled() {
  const override = process.env.SESSION_COOKIE_SECURE?.trim().toLowerCase();
  if (override === 'true') {
    return true;
  }
  if (override === 'false') {
    return false;
  }

  if (
    process.env.NODE_ENV === 'production' ||
    (process.env.DOMAIN_SERVER || '').trim().toLowerCase().startsWith('https://') ||
    (process.env.DOMAIN_CLIENT || '').trim().toLowerCase().startsWith('https://')
  ) {
    return true;
  }

  return shouldUseSecureCookie();
}

/**
 * Hardens cookie attributes for session and authentication cookies without mutating caller input.
 * - Enforces `secure: true` when HTTPS/production is active.
 * - Enforces `httpOnly: true` on `session_hint`.
 * - Ensures an explicit `sameSite` attribute on session cookies (`connect.sid` defaults to `'lax'`).
 */
function hardenCookieOptions(name, options = {}) {
  const hardened = { ...options };
  const isSessionCookie = SESSION_COOKIE_NAMES.has(name);

  if (isSecureCookieEnabled()) {
    hardened.secure = true;
  }

  if (name === SESSION_HINT_COOKIE) {
    hardened.httpOnly = true;
  }

  if (isSessionCookie && hardened.sameSite == null) {
    hardened.sameSite = 'lax';
  }

  return hardened;
}

/**
 * Wraps `res.cookie` so cookies emitted by shared `@librechat/api` helpers
 * (refreshToken, token_provider, openid_user_id, session_hint, oauth_*) also receive
 * hardened `Secure`, `HttpOnly`, and `SameSite` flags.
 */
function hardenSessionCookiesMiddleware(_req, res, next) {
  if (typeof res.cookie === 'function') {
    const originalCookie = res.cookie.bind(res);
    res.cookie = (name, value, options) => originalCookie(name, value, hardenCookieOptions(name, options));
  }
  next();
}

module.exports = {
  isSecureCookieEnabled,
  hardenCookieOptions,
  hardenSessionCookiesMiddleware,
};
