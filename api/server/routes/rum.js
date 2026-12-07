const express = require('express');
const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = rateLimit;
const {
  limiterCache,
  proxyRumRequest,
  requireRumProxyEnabled,
  requireRumLogsEnabled,
  handleJsonParseError,
  loadRumConfig,
} = require('@librechat/api');
const { requireJwtAuth } = require('~/server/middleware');
const { getAppConfig } = require('~/server/services/Config/app');

const RUM_BODY_LIMIT = '64kb';
const MAX_RUM_BODY_BYTES = 64 * 1024;
const RUM_RATE_WINDOW_MS = 60 * 1000;
const RUM_RATE_MAX_PER_MINUTE = 30;
const MAX_JSON_DEPTH = 32;
// Strips ASCII control characters including CR (\r), LF (\n), NUL-US (\x00-\x1f), and DEL (\x7f).
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_REGEX = /[\x00-\x1f\x7f]/g;

const ALLOWED_BINARY_CONTENT_TYPES = new Set([
  'application/x-protobuf',
  'application/octet-stream',
]);

function stripControlChars(value, depth = 0) {
  if (depth > MAX_JSON_DEPTH) {
    throw new RangeError('RUM payload exceeds maximum nesting depth');
  }
  if (typeof value === 'string') {
    return value.replace(CONTROL_CHARS_REGEX, '');
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripControlChars(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const sanitized = {};
    for (const [key, entry] of Object.entries(value)) {
      sanitized[key.replace(CONTROL_CHARS_REGEX, '')] = stripControlChars(entry, depth + 1);
    }
    return sanitized;
  }
  return value;
}

function getMediaType(req) {
  const raw = req.headers['content-type'];
  const header = Array.isArray(raw) ? raw[0] : raw;
  return typeof header === 'string' ? header.split(';', 1)[0].trim().toLowerCase() : '';
}

function handleRumBodyError(err, req, res, next) {
  if (err && (err.type === 'entity.too.large' || err.status === 413 || err.statusCode === 413)) {
    return res.status(413).json({ error: 'RUM payload exceeds 64kb limit' });
  }
  return handleJsonParseError(err, req, res, next);
}

function validateAndSanitizeRumPayload(expectedRootKey) {
  return (req, res, next) => {
    const mediaType = getMediaType(req);

    if (mediaType === 'application/json') {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return res.status(400).json({ error: 'Invalid RUM payload: JSON object required' });
      }
      const keys = Object.keys(body);
      if (
        !Array.isArray(body[expectedRootKey]) ||
        keys.some((key) => key !== expectedRootKey)
      ) {
        return res.status(400).json({
          error: `Invalid RUM payload: expected OTLP ${expectedRootKey} array`,
        });
      }
      try {
        req.body = stripControlChars(body);
      } catch {
        return res.status(400).json({ error: 'Invalid RUM payload structure' });
      }
      return next();
    }

    if (ALLOWED_BINARY_CONTENT_TYPES.has(mediaType)) {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res.status(400).json({ error: 'RUM payload is required' });
      }
      if (req.body.length > MAX_RUM_BODY_BYTES) {
        return res.status(413).json({ error: 'RUM payload exceeds 64kb limit' });
      }
      return next();
    }

    return res.status(415).json({ error: 'Unsupported RUM payload content type' });
  };
}

function createRumRateLimiter(overrides = {}) {
  const configuredMax = Number(process.env.RUM_PROXY_USER_MAX);
  const limit =
    Number.isFinite(configuredMax) && configuredMax > 0
      ? Math.min(Math.floor(configuredMax), RUM_RATE_MAX_PER_MINUTE)
      : RUM_RATE_MAX_PER_MINUTE;
  const candidateStore = limiterCache('rum_proxy_user_limiter');
  const store =
    candidateStore && typeof candidateStore === 'object' && typeof candidateStore.increment === 'function'
      ? candidateStore
      : undefined;

  return rateLimit({
    windowMs: RUM_RATE_WINDOW_MS,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    ...(store ? { store } : {}),
    keyGenerator: (req) => {
      const userId = req.user?.id ?? req.user?._id?.toString?.();
      if (userId) {
        return `${req.user?.tenantId || '~tenantless'}:${userId}`;
      }
      return req.ip ? ipKeyGenerator(req.ip) : 'anonymous';
    },
    handler: (_req, res) => {
      res.status(429).json({ message: 'Too many RUM telemetry requests' });
    },
    ...overrides,
  });
}

const router = express.Router();
const rawOtlpBody = express.raw({
  limit: RUM_BODY_LIMIT,
  type: ['application/x-protobuf', 'application/octet-stream'],
});

const rumProxyLimiter = createRumRateLimiter();
const proxyTelemetry = (req, res) => proxyRumRequest(req, res, process.env.RUM_PROXY_AUTHORIZATION);
const telemetryPipeline = [
  requireJwtAuth,
  rumProxyLimiter,
  loadRumConfig(getAppConfig),
  requireRumProxyEnabled,
];
const createProxyPipeline = (expectedRootKey) => [
  express.json({ limit: RUM_BODY_LIMIT }),
  rawOtlpBody,
  handleRumBodyError,
  validateAndSanitizeRumPayload(expectedRootKey),
  proxyTelemetry,
];

router.post('/v1/traces', ...telemetryPipeline, ...createProxyPipeline('resourceSpans'));
router.post(
  '/v1/logs',
  ...telemetryPipeline,
  requireRumLogsEnabled,
  ...createProxyPipeline('resourceLogs'),
);

module.exports = router;
module.exports.stripControlChars = stripControlChars;
module.exports.validateAndSanitizeRumPayload = validateAndSanitizeRumPayload;
module.exports.createRumRateLimiter = createRumRateLimiter;
module.exports.RUM_BODY_LIMIT = RUM_BODY_LIMIT;
module.exports.RUM_RATE_MAX_PER_MINUTE = RUM_RATE_MAX_PER_MINUTE;
