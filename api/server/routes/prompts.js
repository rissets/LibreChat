const { randomUUID } = require('node:crypto');
const express = require('express');
const { logger, tenantStorage } = require('@librechat/data-schemas');
const {
  generateCheckAccess,
  createPromptService,
  createPromptHandlers,
  invalidateLinkedPrompt,
} = require('@librechat/api');
const {
  CacheKeys,
  Permissions,
  PermissionBits,
  PermissionTypes,
} = require('librechat-data-provider');
const {
  canAccessPromptGroupResource,
  canAccessPromptViaGroup,
  promptUsageLimiter,
  requireJwtAuth,
  configMiddleware,
} = require('~/server/middleware');
const { getEffectivePermissions, grantPermission } = require('~/server/services/PermissionService');
const { getLogStores } = require('~/cache');
const db = require('~/models');

const { getRoleByName } = db;
const router = express.Router();

const linkedInstructionsCache = getLogStores(CacheKeys.AGENT_LINKED_INSTRUCTIONS);

const handlers = createPromptHandlers({
  service: createPromptService({ db, grantPermission }),
  getPromptGroupAccessContext: db.getPromptGroupAccessContext,
  getEffectivePermissions,
  invalidateLinkedPrompt: (groupId, promptIds) =>
    invalidateLinkedPrompt(linkedInstructionsCache, groupId, promptIds),
});

const checkPromptAccess = generateCheckAccess({
  permissionType: PermissionTypes.PROMPTS,
  permissions: [Permissions.USE],
  getRoleByName,
});
const checkPromptCreate = generateCheckAccess({
  permissionType: PermissionTypes.PROMPTS,
  permissions: [Permissions.USE, Permissions.CREATE],
  getRoleByName,
});

router.use(requireJwtAuth);
router.use(checkPromptAccess);

router.get(
  '/groups/:groupId',
  canAccessPromptGroupResource({ requiredPermission: PermissionBits.VIEW }),
  configMiddleware,
  handlers.getPromptGroup,
);
router.get('/all', configMiddleware, handlers.listAllPromptGroups);
const DEFAULT_PROMPT_GROUPS_PAGE_SIZE = 10;
const MAX_PROMPT_GROUPS_PAGE_SIZE = 100;

function getCorrelationRequestId(req) {
  return (
    req.requestId ||
    tenantStorage?.getStore?.()?.requestId ||
    req.id ||
    randomUUID()
  );
}

function parsePositivePageSize(raw) {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) {
    return null;
  }
  const parsed = Number(value.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_PROMPT_GROUPS_PAGE_SIZE) {
    return null;
  }
  return parsed;
}

const listPromptGroupsSafe = async (req, res) => {
  const requestId = getCorrelationRequestId(req);
  const normalizedQuery = { ...(req.query ?? {}) };
  const hasLimit = normalizedQuery.limit != null && normalizedQuery.limit !== '';
  const hasPageSize = normalizedQuery.pageSize != null && normalizedQuery.pageSize !== '';

  if (hasLimit) {
    const parsedLimit = parsePositivePageSize(normalizedQuery.limit);
    if (parsedLimit == null) {
      return res.status(400).json({
        error: 'Invalid pagination parameter: limit must be an integer between 1 and 100',
        code: 'INVALID_PAGINATION',
        request_id: requestId,
      });
    }
    normalizedQuery.limit = String(parsedLimit);
  }

  if (hasPageSize) {
    const parsedPageSize = parsePositivePageSize(normalizedQuery.pageSize);
    if (parsedPageSize == null) {
      return res.status(400).json({
        error: 'Invalid pagination parameter: pageSize must be an integer between 1 and 100',
        code: 'INVALID_PAGINATION',
        request_id: requestId,
      });
    }
    normalizedQuery.pageSize = String(parsedPageSize);
  }

  if (!hasLimit && !hasPageSize) {
    normalizedQuery.pageSize = String(DEFAULT_PROMPT_GROUPS_PAGE_SIZE);
  }

  const reqWithNormalizedQuery = Object.create(req, {
    query: {
      value: normalizedQuery,
      writable: true,
      enumerable: true,
      configurable: true,
    },
  });

  const originalStatus = res.status.bind(res);
  const originalSend = res.send.bind(res);
  let capturedStatus = 200;
  res.status = (code) => {
    capturedStatus = code;
    return originalStatus(code);
  };
  res.send = (body) => {
    res.status = originalStatus;
    res.send = originalSend;
    if (capturedStatus >= 500) {
      res.set('Cache-Control', 'no-store');
      return res.json({
        error: 'Error getting prompt groups',
        code: 'PROMPT_GROUPS_UNAVAILABLE',
        request_id: requestId,
      });
    }
    return originalSend(body);
  };

  try {
    return await handlers.listPromptGroups(reqWithNormalizedQuery, res);
  } catch (error) {
    res.status = originalStatus;
    res.send = originalSend;
    logger.error('[prompts] listPromptGroups failed', { requestId, err: error });
    res.set('Cache-Control', 'no-store');
    return originalStatus(500).json({
      error: 'Error getting prompt groups',
      code: 'PROMPT_GROUPS_UNAVAILABLE',
      request_id: requestId,
    });
  } finally {
    res.status = originalStatus;
    res.send = originalSend;
  }
};

router.get('/groups', configMiddleware, listPromptGroupsSafe);

router.post('/', checkPromptCreate, configMiddleware, handlers.createPromptGroup);
router.post(
  '/groups/:groupId/prompts',
  checkPromptAccess,
  canAccessPromptGroupResource({ requiredPermission: PermissionBits.EDIT }),
  configMiddleware,
  handlers.savePrompt,
);
router.post(
  '/groups/:groupId/use',
  promptUsageLimiter,
  canAccessPromptGroupResource({ requiredPermission: PermissionBits.VIEW }),
  handlers.recordPromptUsage,
);

router.patch(
  '/groups/:groupId',
  checkPromptCreate,
  canAccessPromptGroupResource({ requiredPermission: PermissionBits.EDIT }),
  configMiddleware,
  handlers.updatePromptGroup,
);
router.patch(
  '/:promptId/tags/production',
  checkPromptCreate,
  canAccessPromptViaGroup({ requiredPermission: PermissionBits.EDIT, resourceIdParam: 'promptId' }),
  configMiddleware,
  handlers.makePromptProduction,
);

router.get(
  '/:promptId',
  canAccessPromptViaGroup({ requiredPermission: PermissionBits.VIEW, resourceIdParam: 'promptId' }),
  configMiddleware,
  handlers.getPrompt,
);
router.get('/', configMiddleware, handlers.getPrompts);

router.delete(
  '/:promptId',
  checkPromptCreate,
  canAccessPromptViaGroup({
    requiredPermission: PermissionBits.DELETE,
    resourceIdParam: 'promptId',
  }),
  configMiddleware,
  handlers.deletePrompt,
);
router.delete(
  '/groups/:groupId',
  checkPromptCreate,
  canAccessPromptGroupResource({ requiredPermission: PermissionBits.DELETE }),
  configMiddleware,
  handlers.deletePromptGroup,
);

module.exports = router;
