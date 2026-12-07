// file deepcode ignore NoRateLimitingForLogin: Rate limiting is handled by the `oauthLimiter` middleware
const { randomUUID } = require('node:crypto');
const express = require('express');
const passport = require('passport');
const { randomState } = require('openid-client');
const { logger } = require('@librechat/data-schemas');
const { ErrorTypes } = require('librechat-data-provider');
const {
  buildOAuthFailureLog,
  createSetBalanceConfig,
  getOAuthFailureMessage,
  redirectToAuthFailure,
} = require('@librechat/api');
const {
  checkDomainAllowed,
  oauthLimiter,
  logHeaders,
  markOAuthNavigation,
} = require('~/server/middleware');
const { createOAuthHandler } = require('~/server/controllers/auth/oauth');
const { findBalanceByUser, upsertBalanceFields } = require('~/models');
const { getAppConfig } = require('~/server/services/Config');
const { isSecureCookieEnabled } = require('~/server/utils/cookies');

const setBalanceConfig = createSetBalanceConfig({
  getAppConfig,
  findBalanceByUser,
  upsertBalanceFields,
});

const router = express.Router();

const domains = {
  client: process.env.DOMAIN_CLIENT,
  server: process.env.DOMAIN_SERVER,
};

const authFailureRedirectOptions = {
  clientDomain: domains.client,
  authFailedError: ErrorTypes.AUTH_FAILED,
};


const PENDING_PRINCIPAL_CODES = new Set([
  'PRINCIPAL_UNAVAILABLE',
  'PRINCIPAL_NOT_PROVISIONED',
  'USER_NOT_PROVISIONED',
  'ACCESS_PENDING',
  'PENDING_APPROVAL',
  'ONBOARDING_PENDING',
  'NON_ORG_USER',
  'PENDING_PRINCIPAL',
]);

const PENDING_PRINCIPAL_PATTERN =
  /principal_unavailable|not_provisioned|unprovisioned|access_pending|pending_approval|onboarding_pending|non_org|pending_principal|user does not exist/i;

const isPendingPrincipalError = (err, info) => {
  const candidates = [err, info].filter((item) => item && typeof item === 'object');
  for (const item of candidates) {
    if (item.status === 403 || item.statusCode === 403 || item.review_status === 'pending') {
      return true;
    }
    const code = typeof item.code === 'string' ? item.code.trim().toUpperCase() : '';
    if (code && PENDING_PRINCIPAL_CODES.has(code)) {
      return true;
    }
    const message = typeof item.message === 'string' ? item.message : '';
    if (message && PENDING_PRINCIPAL_PATTERN.test(message)) {
      return true;
    }
  }
  return false;
};

const wantsJsonResponse = (req) => {
  const accept = typeof req.headers?.accept === 'string' ? req.headers.accept : '';
  return accept.includes('application/json') && !accept.includes('text/html');
};

const handlePendingPrincipalRejection = (req, res, err, info) => {
  const requestId = req.id || req.headers?.['x-request-id'] || randomUUID();
  logger.warn('[OAuth] OpenID principal pending or unprovisioned', {
    ...buildOAuthFailureLog({
      provider: 'openid',
      req,
      err,
      info,
      defaultMessage: 'Principal pending approval or not provisioned',
    }),
    request_id: requestId,
  });

  if (wantsJsonResponse(req)) {
    return res.status(403).json({
      code: 'ACCESS_PENDING',
      message: 'Account access is pending approval or not provisioned for this organization.',
      request_id: requestId,
    });
  }

  const clientDomain = domains.client || process.env.DOMAIN_CLIENT || '';
  return res.redirect(
    `${clientDomain}/login?redirect=false&error=access_pending&ref=${encodeURIComponent(requestId)}`,
  );
};

router.use(logHeaders);
router.use(markOAuthNavigation);
const oauthHandler = createOAuthHandler();
const authenticateOpenIDCallback = (req, res, next) => {
  passport.authenticate('openid', { session: false, failureMessage: true }, (err, user, info) => {
    if (isPendingPrincipalError(err, info)) {
      return handlePendingPrincipalRejection(req, res, err, info);
    }
    if (err) {
      const requestId = req.id || req.headers?.['x-request-id'] || randomUUID();
      logger.error('[OAuth] OpenID callback authentication error', {
        ...buildOAuthFailureLog({
          provider: 'openid',
          req,
          err,
          info,
          defaultMessage: 'OpenID authentication failed',
        }),
        request_id: requestId,
      });
      return next(err);
    }
    if (info && info.message === 'ACCOUNT_EXISTS_LINK_REQUIRED' && info.linkToken) {
      const isSecure = isSecureCookieEnabled();
      res.cookie('link_challenge', info.linkToken, {
        httpOnly: true,
        sameSite: 'lax',
        secure: isSecure,
        maxAge: 10 * 60 * 1000,
        path: '/',
      });
      const clientDomain = process.env.DOMAIN_CLIENT || 'http://localhost:3080';
      return res.redirect(`${clientDomain}/login?link=required`);
    }
    if (!user) {
      return redirectToAuthFailure(res, {
        clientDomain: domains.client,
        authFailedError: ErrorTypes.AUTH_FAILED,
      });
    }
    if (typeof req.logIn !== 'function') {
      req.user = user;
      return next();
    }
    return req.logIn(user, { session: false }, (loginErr) => {
      if (loginErr) {
        if (isPendingPrincipalError(loginErr, info)) {
          return handlePendingPrincipalRejection(req, res, loginErr, info);
        }
        return next(loginErr);
      }
      return next();
    });
  })(req, res, next);
};

const handleOpenIDCallbackError = (err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }
  if (isPendingPrincipalError(err)) {
    return handlePendingPrincipalRejection(req, res, err);
  }
  return next(err);
};

router.get('/error', (req, res) => {
  /** A single error message is pushed by passport when authentication fails. */
  const errorMessage = getOAuthFailureMessage(req);
  logger.warn(
    '[OAuth] Authentication failed',
    buildOAuthFailureLog({
      provider: 'unknown',
      req,
      info: { message: errorMessage },
      defaultMessage: errorMessage,
    }),
  );

  redirectToAuthFailure(res, authFailureRedirectOptions);
});

/**
 * Google Routes
 */
router.get(
  '/google',
  passport.authenticate('google', {
    scope: ['openid', 'profile', 'email'],
    session: false,
  }),
);

router.get(
  '/google/callback',
  oauthLimiter,
  passport.authenticate('google', {
    failureRedirect: `${domains.client}/oauth/error`,
    session: false,
    scope: ['openid', 'profile', 'email'],
  }),
  setBalanceConfig,
  checkDomainAllowed,
  oauthHandler,
);

/**
 * Facebook Routes
 */
router.get(
  '/facebook',
  passport.authenticate('facebook', {
    scope: ['public_profile'],
    profileFields: ['id', 'email', 'name'],
    session: false,
  }),
);

router.get(
  '/facebook/callback',
  oauthLimiter,
  passport.authenticate('facebook', {
    failureRedirect: `${domains.client}/oauth/error`,
    session: false,
    scope: ['public_profile'],
    profileFields: ['id', 'email', 'name'],
  }),
  setBalanceConfig,
  checkDomainAllowed,
  oauthHandler,
);

/**
 * OpenID Routes
 */
router.get(['/openid', '/openid/b-pass'], (req, res, next) => {
  const provider = req.path === '/openid/b-pass' ? 'b-pass' : undefined;
  if (req.session) req.session.bpassLogin = provider === 'b-pass';

  const authOptions = {
    session: false,
    state: randomState(),
  };

  if (provider === 'b-pass') {
    authOptions.kc_idp_hint = 'b-pass';
    authOptions.extraQueryParams = { kc_idp_hint: 'b-pass' };
  }

  return passport.authenticate('openid', authOptions)(req, res, next);
});

router.get(
  ['/openid/callback', '/sso/callback'],
  oauthLimiter,
  authenticateOpenIDCallback,
  setBalanceConfig,
  checkDomainAllowed,
  oauthHandler,
  handleOpenIDCallbackError,
);

/**
 * GitHub Routes
 */
router.get(
  '/github',
  passport.authenticate('github', {
    scope: ['user:email', 'read:user'],
    session: false,
  }),
);

router.get(
  '/github/callback',
  oauthLimiter,
  passport.authenticate('github', {
    failureRedirect: `${domains.client}/oauth/error`,
    session: false,
    scope: ['user:email', 'read:user'],
  }),
  setBalanceConfig,
  checkDomainAllowed,
  oauthHandler,
);

/**
 * Discord Routes
 */
router.get(
  '/discord',
  passport.authenticate('discord', {
    scope: ['identify', 'email'],
    session: false,
  }),
);

router.get(
  '/discord/callback',
  oauthLimiter,
  passport.authenticate('discord', {
    failureRedirect: `${domains.client}/oauth/error`,
    session: false,
    scope: ['identify', 'email'],
  }),
  setBalanceConfig,
  checkDomainAllowed,
  oauthHandler,
);

/**
 * Apple Routes
 */
router.get(
  '/apple',
  passport.authenticate('apple', {
    session: false,
  }),
);

router.post(
  '/apple/callback',
  oauthLimiter,
  passport.authenticate('apple', {
    failureRedirect: `${domains.client}/oauth/error`,
    session: false,
  }),
  setBalanceConfig,
  checkDomainAllowed,
  oauthHandler,
);

/**
 * SAML Routes
 */
router.get(
  '/saml',
  passport.authenticate('saml', {
    session: false,
  }),
);

router.post(
  '/saml/callback',
  oauthLimiter,
  passport.authenticate('saml', {
    failureRedirect: `${domains.client}/oauth/error`,
    failureMessage: true,
    session: false,
  }),
  oauthHandler,
);

module.exports = router;
