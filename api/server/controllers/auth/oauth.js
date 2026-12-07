const { CacheKeys, ErrorTypes } = require('librechat-data-provider');
const { logger, DEFAULT_SESSION_EXPIRY } = require('@librechat/data-schemas');
const {
  isEnabled,
  getAdminPanelUrl,
  isAdminPanelRedirect,
  generateAdminExchangeCode,
  gatewayConfig,
  createOnboardingGateway,
  redirectToAuthFailure,
} = require('@librechat/api');
const { syncUserEntraGroupMemberships } = require('~/server/services/PermissionService');
const { setAuthTokens } = require('~/server/services/AuthService');
const { sendOpenIDAuthResponse } = require('~/server/services/OpenIDRefreshRecovery');
const getLogStores = require('~/cache/getLogStores');
const { checkBan } = require('~/server/middleware');
const { generateToken, updateUser } = require('~/models');
const { isSecureCookieEnabled } = require('~/server/utils/cookies');
const domains = {
  client: process.env.DOMAIN_CLIENT,
  server: process.env.DOMAIN_SERVER,
};

function createOAuthHandler(redirectUri = domains.client) {
  /**
   * A handler to process OAuth authentication results.
   * @type {Function}
   * @param {ServerRequest} req - Express request object.
   * @param {ServerResponse} res - Express response object.
   * @param {NextFunction} next - Express next middleware function.
   */
  return async (req, res, next) => {
    try {
      if (res.headersSent) {
        return;
      }

      await checkBan(req, res);
      if (req.banned) {
        return;
      }

      /** Check if this is an admin panel redirect (cross-origin or same-origin subpath) */
      if (isAdminPanelRedirect(redirectUri, getAdminPanelUrl(), domains.client)) {
        /** For admin panel, generate exchange code instead of setting cookies */
        const cache = getLogStores(CacheKeys.ADMIN_OAUTH_EXCHANGE);
        const sessionExpiry = Number(process.env.SESSION_EXPIRY) || DEFAULT_SESSION_EXPIRY;
        const token = await generateToken(req.user, sessionExpiry);

        let refreshToken;
        if (req.user.provider === 'openid') {
          if (isEnabled(process.env.OPENID_REUSE_TOKENS) === true) {
            refreshToken =
              req.user.tokenset?.refresh_token || req.user.federatedTokens?.refresh_token;
          }
        } else if (req.user.provider === 'google') {
          refreshToken = req.authInfo?.refreshToken;
        }
        const expiresAt = Date.now() + sessionExpiry;

        const callbackUrl = new URL(redirectUri);
        const exchangeCode = await generateAdminExchangeCode(
          cache,
          req.user,
          token,
          refreshToken,
          callbackUrl.origin,
          req.pkceChallenge,
          expiresAt,
        );
        callbackUrl.searchParams.set('code', exchangeCode);
        logger.info(`[OAuth] Admin panel redirect with exchange code for user: ${req.user._id}`);
        return res.redirect(callbackUrl.toString());
      }

      /** Pre-provision and synchronize Control Panel user in managed gateway mode */
      const c = gatewayConfig();
      if (c && req.user && req.user.provider === 'openid') {
        try {
          const onboardingGateway = createOnboardingGateway({ config: () => c });
          const profile = await onboardingGateway.getProfile(req);
          if (profile) {
            const isCompleted = Boolean(profile.onboarding_completed);
            const updatePayload = {
              onboardingCompleted: isCompleted,
              departmentId: profile.department_id || null,
              departmentName: profile.department_name || null,
            };
            if (isCompleted) {
              updatePayload.onboardingCompletedAt = new Date();
            }
            await updateUser(req.user._id, updatePayload);
            req.user.onboardingCompleted = isCompleted;
            req.user.departmentId = profile.department_id || null;
            req.user.departmentName = profile.department_name || null;
          }
        } catch (provErr) {
          logger.error('[OAuth] Failed to provision or sync Control Panel user during login:', provErr);
          return redirectToAuthFailure(res, {
            clientDomain: domains.client,
            authFailedError: ErrorTypes?.AUTH_FAILED ?? 'auth_failed',
          });
        }
      }

      /** Standard OAuth flow - set cookies and redirect */
      if (
        req.user &&
        req.user.provider == 'openid' &&
        isEnabled(process.env.OPENID_REUSE_TOKENS) === true
      ) {
        await syncUserEntraGroupMemberships(req.user, req.user.tokenset.access_token);
        await sendOpenIDAuthResponse({
          tokenset: req.user.tokenset,
          user: req.user,
          existingRefreshToken: req.user.tokenset.refresh_token,
          openidSubject: req.user.openidId,
          openidIssuer: req.user.openidIssuer,
          discardSessionTokens: false,
          req,
          res,
        });
        if (req.user.tokenset?.id_token) {
          const isSecure = isSecureCookieEnabled();
          res.cookie('openid_id_token', req.user.tokenset.id_token, {
            httpOnly: true,
            sameSite: 'lax',
            secure: isSecure,
            path: '/',
          });
        }
      } else {
        await setAuthTokens(req.user._id, res, null, req);
        if (
          req.user.provider === 'openid' &&
          isEnabled(process.env.OPENID_USE_END_SESSION_ENDPOINT)
        ) {
          req.session.openidLogoutIdToken = req.user.tokenset?.id_token;
        }
        if (req.user.provider === 'openid' && req.user.tokenset?.id_token) {
          const isSecure = isSecureCookieEnabled();
          res.cookie('openid_id_token', req.user.tokenset.id_token, {
            httpOnly: true,
            sameSite: 'lax',
            secure: isSecure,
            path: '/',
          });
        }
      }
      res.redirect(redirectUri);
    } catch (err) {
      logger.error('Error in setting authentication tokens:', err);
      next(err);
    }
  };
}

module.exports = {
  createOAuthHandler,
};
