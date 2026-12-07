const express = require('express');
const request = require('supertest');

const mockRequireJwtAuth = jest.fn((req, _res, next) => {
  req.user = { id: 'user-1', tenantId: 'tenant-1' };
  next();
});
const mockIsRumProxyEnabled = jest.fn();
const mockIsRumLogsEndpointEnabled = jest.fn(() => true);
const mockProxyRumRequest = jest.fn((_req, res) => res.status(202).send());
const mockGetAppConfig = jest.fn(async () => ({ config: {} }));
const mockLimiterCache = jest.fn(() => undefined);

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (...args) => mockRequireJwtAuth(...args),
}));

jest.mock('~/server/services/Config/app', () => ({
  getAppConfig: (...args) => mockGetAppConfig(...args),
}));

jest.mock('@librechat/api', () => ({
  loadRumConfig: (getAppConfig) => async (req, _res, next) => {
    try {
      req.config = await getAppConfig({ baseOnly: true });
      next();
    } catch (error) {
      next(error);
    }
  },
  limiterCache: (...args) => mockLimiterCache(...args),
  requireRumProxyEnabled: (_req, res, next) =>
    mockIsRumProxyEnabled()
      ? next()
      : res.status(404).json({ message: 'RUM proxy is not configured' }),
  requireRumLogsEnabled: (_req, res, next) =>
    mockIsRumLogsEndpointEnabled()
      ? next()
      : res.status(404).json({ message: 'RUM logs are not enabled' }),
  handleJsonParseError: (err, _req, res, next) =>
    err.type === 'entity.parse.failed' ? res.status(400).end() : next(err),
  proxyRumRequest: (...args) => mockProxyRumRequest(...args),
}));

describe('RUM proxy routes (VA-36)', () => {
  let app;
  let rumRouter;
  let userCounter = 0;

  beforeAll(() => {
    rumRouter = require('../rum');

    app = express();
    app.use('/api/rum', rumRouter);
  });

  beforeEach(() => {
    userCounter += 1;
    const currentUser = `user-${userCounter}`;
    mockRequireJwtAuth.mockReset();
    mockRequireJwtAuth.mockImplementation((req, _res, next) => {
      req.user = { id: currentUser, tenantId: 'tenant-1' };
      next();
    });
    mockIsRumProxyEnabled.mockReset();
    mockProxyRumRequest.mockClear();
    mockGetAppConfig.mockClear();
    mockIsRumLogsEndpointEnabled.mockReset();
    mockIsRumLogsEndpointEnabled.mockReturnValue(true);
  });

  afterEach(() => {
    delete process.env.RUM_PROXY_AUTHORIZATION;
  });

  it('refuses logs, but not traces, when no browser log source is enabled', async () => {
    mockIsRumProxyEnabled.mockReturnValue(true);
    mockIsRumLogsEndpointEnabled.mockReturnValue(false);

    const logs = await request(app)
      .post('/api/rum/v1/logs')
      .set('Content-Type', 'application/json')
      .send({ resourceLogs: [] });
    const traces = await request(app)
      .post('/api/rum/v1/traces')
      .set('Content-Type', 'application/json')
      .send({ resourceSpans: [] });

    expect(logs.status).toBe(404);
    expect(traces.status).toBe(202);
    expect(mockProxyRumRequest).toHaveBeenCalledTimes(1);
  });

  it('returns 404 after auth when RUM proxy mode is disabled', async () => {
    mockIsRumProxyEnabled.mockReturnValue(false);

    const response = await request(app)
      .post('/api/rum/v1/traces')
      .set('Content-Type', 'application/x-protobuf')
      .send(Buffer.from('payload'));

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ message: 'RUM proxy is not configured' });
    expect(mockRequireJwtAuth).toHaveBeenCalledTimes(1);
    expect(mockGetAppConfig).toHaveBeenCalledWith({ baseOnly: true });
    expect(mockProxyRumRequest).not.toHaveBeenCalled();
  });

  it.each(['traces', 'logs'])(
    'passes server authorization to the %s proxy after JWT auth',
    async (signal) => {
      process.env.RUM_PROXY_AUTHORIZATION = 'server-only-ingestion-key';
      mockIsRumProxyEnabled.mockReturnValue(true);

      const response = await request(app)
        .post(`/api/rum/v1/${signal}`)
        .set('Content-Type', 'application/x-protobuf')
        .send(Buffer.from('payload'));

      expect(response.status).toBe(202);
      expect(mockRequireJwtAuth).toHaveBeenCalledTimes(1);
      expect(mockGetAppConfig).toHaveBeenCalledTimes(1);
      expect(mockGetAppConfig).toHaveBeenCalledWith({ baseOnly: true });
      expect(mockRequireJwtAuth.mock.invocationCallOrder[0]).toBeLessThan(
        mockGetAppConfig.mock.invocationCallOrder[0],
      );
      expect(mockGetAppConfig.mock.invocationCallOrder[0]).toBeLessThan(
        mockProxyRumRequest.mock.invocationCallOrder[0],
      );
      expect(mockProxyRumRequest).toHaveBeenCalledWith(
        expect.any(Object),
        expect.any(Object),
        'server-only-ingestion-key',
      );
    },
  );

  it.each(['traces', 'logs'])(
    'rejects unauthenticated %s requests with 401 via requireJwtAuth',
    async (signal) => {
      mockIsRumProxyEnabled.mockReturnValue(true);
      mockRequireJwtAuth.mockImplementationOnce((_req, res) =>
        res.status(401).json({ message: 'Unauthorized' }),
      );

      const response = await request(app)
        .post(`/api/rum/v1/${signal}`)
        .set('Content-Type', 'application/json')
        .send({ resourceLogs: [], resourceSpans: [] });

      expect(response.status).toBe(401);
      expect(mockGetAppConfig).not.toHaveBeenCalled();
      expect(mockProxyRumRequest).not.toHaveBeenCalled();
    },
  );

  it('caps payload size at 64kb and rejects oversized JSON bodies with 413', async () => {
    mockIsRumProxyEnabled.mockReturnValue(true);
    const oversized = { resourceLogs: [{ message: 'A'.repeat(70 * 1024) }] };

    const response = await request(app)
      .post('/api/rum/v1/logs')
      .set('Content-Type', 'application/json')
      .send(oversized);

    expect(response.status).toBe(413);
    expect(mockProxyRumRequest).not.toHaveBeenCalled();
  });

  it('rejects invalid JSON payload schemas with 400', async () => {
    mockIsRumProxyEnabled.mockReturnValue(true);

    const arbitraryObj = await request(app)
      .post('/api/rum/v1/logs')
      .set('Content-Type', 'application/json')
      .send({ probe: 'va' });
    expect(arbitraryObj.status).toBe(400);

    const rootArray = await request(app)
      .post('/api/rum/v1/traces')
      .set('Content-Type', 'application/json')
      .send([{ resourceSpans: [] }]);
    expect(rootArray.status).toBe(400);

    const wrongKey = await request(app)
      .post('/api/rum/v1/traces')
      .set('Content-Type', 'application/json')
      .send({ resourceLogs: [] });
    expect(wrongKey.status).toBe(400);

    expect(mockProxyRumRequest).not.toHaveBeenCalled();
  });

  it('strips control characters (CR, LF, 0x00-0x1f) from JSON telemetry before forwarding', async () => {
    mockIsRumProxyEnabled.mockReturnValue(true);
    let forwardedBody;
    mockProxyRumRequest.mockImplementationOnce((req, res) => {
      forwardedBody = req.body;
      res.status(202).send();
    });

    const response = await request(app)
      .post('/api/rum/v1/logs')
      .set('Content-Type', 'application/json')
      .send({
        resourceLogs: [
          {
            message: 'va\r\nFAKE-ENTRY\x00\x1f level=critical',
            nested: { 'bad\nkey': 'line1\tline2\r\n' },
          },
        ],
      });

    expect(response.status).toBe(202);
    expect(forwardedBody).toEqual({
      resourceLogs: [
        {
          message: 'vaFAKE-ENTRY level=critical',
          nested: { badkey: 'line1line2' },
        },
      ],
    });
  });

  it('enforces a 30 requests/minute rate limit per user', async () => {
    mockIsRumProxyEnabled.mockReturnValue(true);
    mockRequireJwtAuth.mockImplementation((req, _res, next) => {
      req.user = { id: 'rate-limit-user', tenantId: 'tenant-1' };
      next();
    });

    for (let i = 0; i < 30; i += 1) {
      const okRes = await request(app)
        .post('/api/rum/v1/logs')
        .set('Content-Type', 'application/json')
        .send({ resourceLogs: [] });
      expect(okRes.status).toBe(202);
    }

    const limitedRes = await request(app)
      .post('/api/rum/v1/logs')
      .set('Content-Type', 'application/json')
      .send({ resourceLogs: [] });

    expect(limitedRes.status).toBe(429);
    expect(mockProxyRumRequest).toHaveBeenCalledTimes(30);
  });

  it.each([
    ['get', '/api/rum/v1/traces'],
    ['put', '/api/rum/v1/logs'],
    ['post', '/api/rum/v1/unknown'],
  ])('does not load config for unmatched %s %s requests', async (method, path) => {
    const response = await request(app)[method](path);

    expect(response.status).toBe(404);
    expect(mockGetAppConfig).not.toHaveBeenCalled();
    expect(mockRequireJwtAuth).not.toHaveBeenCalled();
    expect(mockProxyRumRequest).not.toHaveBeenCalled();
  });
});
