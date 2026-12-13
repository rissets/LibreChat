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
const OIDC_GRACE_WINDOW_MS = 5 * 60 * 1000;

router.get('/profile', async (req, res) => {
  try {
    const profile = await gateway.getProfile(req);
    const userId = req.user?.id || req.user?._id?.toString?.();
    if (userId && profile) {
      const isCompleted = Boolean(profile.onboarding_completed);
      const reviewStatus = profile.review_status || null;
      const now = new Date();
      if (
        req.user.onboardingCompleted !== isCompleted ||
        req.user.departmentId !== (profile.department_id || null) ||
        req.user.onboardingReviewStatus !== reviewStatus
      ) {
        const updatePayload = {
          onboardingCompleted: isCompleted,
          departmentId: profile.department_id || null,
          departmentName: profile.department_name || null,
          onboardingReviewStatus: reviewStatus,
          onboardingReviewCheckedAt: now,
        };
        if (isCompleted && !req.user.onboardingCompletedAt) {
          updatePayload.onboardingCompletedAt = now;
        }
        await updateUser(userId, updatePayload);
        req.user.onboardingCompleted = isCompleted;
        req.user.departmentId = profile.department_id || null;
        req.user.departmentName = profile.department_name || null;
        req.user.onboardingReviewStatus = reviewStatus;
        req.user.onboardingReviewCheckedAt = now;
      }
    }
    res.status(200).json(profile);
  } catch (error) {
    if (error instanceof OnboardingServiceError) {
      // VA-46: Never fabricate review_status='reviewed' on 401. Allow only a bounded 5-minute
      // grace window on transient OIDC_TOKEN_EXPIRED preserving last verified review_status.
      const checkedAtMs = req.user?.onboardingReviewCheckedAt
        ? new Date(req.user.onboardingReviewCheckedAt).getTime()
        : 0;
      const withinGrace =
        Number.isFinite(checkedAtMs) &&
        checkedAtMs > 0 &&
        Date.now() - checkedAtMs <= OIDC_GRACE_WINDOW_MS;
      if (
        error.status === 401 &&
        error.code === 'OIDC_TOKEN_EXPIRED' &&
        req.user?.onboardingCompleted === true &&
        withinGrace
      ) {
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
          review_status: req.user.onboardingReviewStatus || 'pending',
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
    // VA-57: Align mandatory name contract on both BPChat and Control Panel.
    const cleanName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!cleanName || cleanName.length > 200) {
      return res.status(400).json({
        code: 'NAME_REQUIRED',
        message: 'Name is required and must be between 1 and 200 characters',
      });
    }
    const result = await gateway.complete(req, { ...req.body, name: cleanName });
    const userId = req.user?.id || req.user?._id?.toString?.();
    if (userId) {
      const now = new Date();
      const reviewStatus = result.review_status || 'pending';
      const updatePayload = {
        onboardingCompleted: true,
        departmentId: result.department_id,
        departmentName: result.department_name,
        onboardingCompletedAt: now,
        onboardingReviewStatus: reviewStatus,
        onboardingReviewCheckedAt: now,
        name: cleanName,
      };
      await updateUser(userId, updatePayload);
      if (req.user) {
        req.user.onboardingCompleted = true;
        req.user.departmentId = result.department_id;
        req.user.departmentName = result.department_name;
        req.user.onboardingReviewStatus = reviewStatus;
        req.user.onboardingReviewCheckedAt = now;
        req.user.name = cleanName;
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
