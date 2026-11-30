const express = require('express');
const { createOnboardingGateway, gatewayConfig, OnboardingServiceError } = require('@librechat/api');
const { logger } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const { updateUser } = require('~/models');

const router = express.Router();
const gateway = createOnboardingGateway({ config: gatewayConfig });

router.use(requireJwtAuth);

/**
 * GET /api/onboarding/profile
 * Retrieves onboarding profile, available departments, and locking status.
 */
router.get('/profile', async (req, res) => {
  try {
    const profile = await gateway.getProfile(req);
    const userId = req.user?.id || req.user?._id?.toString?.();
    if (userId && profile) {
      const isCompleted = Boolean(profile.onboarding_completed);
      if (
        req.user.onboardingCompleted !== isCompleted ||
        req.user.departmentId !== (profile.department_id || null)
      ) {
        const updatePayload = {
          onboardingCompleted: isCompleted,
          departmentId: profile.department_id || null,
          departmentName: profile.department_name || null,
        };
        if (isCompleted && !req.user.onboardingCompletedAt) {
          updatePayload.onboardingCompletedAt = new Date();
        }
        await updateUser(userId, updatePayload);
        req.user.onboardingCompleted = isCompleted;
        req.user.departmentId = profile.department_id || null;
        req.user.departmentName = profile.department_name || null;
      }
    }
    res.status(200).json(profile);
  } catch (error) {
    if (error instanceof OnboardingServiceError) {
      // Avoid trapping already-onboarded users in a 401 -> /login -> /oauth/openid reload loop
      // when their short-lived OIDC cookie expires while their LibreChat session is still active.
      if (error.status === 401 && req.user?.onboardingCompleted === true) {
        return res.status(200).json({
          principal_id: req.user.id || req.user._id?.toString?.() || '',
          subject: req.user.openidId || req.user.id || req.user._id?.toString?.() || '',
          issuer: req.user.openidIssuer || 'local',
          username: req.user.username || null,
          email: req.user.email || null,
          email_verified: Boolean(req.user.emailVerified),
          name: req.user.name || '',
          onboarding_completed: true,
          department_locked: true,
          department_id: req.user.departmentId || null,
          department_name: req.user.departmentName || null,
          departments: [],
          review_status: 'reviewed',
        });
      }
      return res.status(error.status).json({ code: error.code, message: error.message });
    }
    logger.error('[onboarding] Failed to fetch onboarding profile:', error);
    res.status(503).json({ code: 'ONBOARDING_GATEWAY_ERROR', message: 'Unable to fetch onboarding profile' });
  }
});

/**
 * POST /api/onboarding/complete
 * Completes onboarding by selecting department. Atomically binds membership and activates grants.
 */
router.post('/complete', async (req, res) => {
  try {
    const result = await gateway.complete(req, req.body);
    const userId = req.user?.id || req.user?._id?.toString?.();
    if (userId) {
      const updatePayload = {
        onboardingCompleted: true,
        departmentId: result.department_id,
        departmentName: result.department_name,
        onboardingCompletedAt: new Date(),
      };
      if (typeof req.body?.name === 'string' && req.body.name.trim().length > 0) {
        updatePayload.name = req.body.name.trim();
      }
      await updateUser(userId, updatePayload);
      if (req.user) {
        req.user.onboardingCompleted = true;
        req.user.departmentId = result.department_id;
        req.user.departmentName = result.department_name;
        if (updatePayload.name) {
          req.user.name = updatePayload.name;
        }
      }
    }
    res.status(200).json(result);
  } catch (error) {
    if (error instanceof OnboardingServiceError) {
      return res.status(error.status).json({ code: error.code, message: error.message });
    }
    logger.error('[onboarding] Failed to complete onboarding:', error);
    res.status(503).json({ code: 'ONBOARDING_SUBMIT_FAILED', message: 'Unable to complete onboarding' });
  }
});

module.exports = router;
