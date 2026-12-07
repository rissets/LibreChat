const express = require('express');
const request = require('supertest');

const originalDomainClient = process.env.DOMAIN_CLIENT;
process.env.DOMAIN_CLIENT = 'http://client.test';

const mockLogger = {
  warn: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
};

const mockOAuthHandler = jest.fn((_req, res) => res.status(204).end());
const mockBuildOAuthFailureLog = jest.fn(({ provider, req, err, info, defaultMessage }) => ({
  provider,
  code: err?.code ?? info?.code ?? info?.error ?? req.query?.error,
  name: err?.name ?? info?.name,
  message:
    err?.message ??
    info?.message ??
    info?.error_description ??
    req.query?.error_description ??
    defaultMessage,
  cause_code: err?.cause?.code ?? info?.cause?.code,
  cause_name: err?.cause?.name ?? info?.cause?.name,
  has_code: req.query?.code != null,
  has_state: req.query?.state != null,
  query_error: req.query?.error,
  query_error_description: req.query?.error_description,
  path: req.path,
  forwarded_for: req.headers?.['x-forwarded-for'],
  user_agent: req.headers?.['user-agent'],
}));
const mockGetOAuthFailureMessage = jest.fn(
  (req) =>
    req.session?.messages?.pop() ??
    req.query?.error_description ??
    req.query?.error ??
    'OAuth authentication failed',
);
const mockRedirectToAuthFailure = jest.fn((res, { clientDomain, authFailedError }) =>
  res.redirect(`${clientDomain}/login?redirect=false&error=${authFailedError}`),
);
let nextOpenIDCallbackArgs = [null, { _id: 'user-1', provider: 'openid' }, {}];
const mockPassportAuthenticate = jest.fn((strategy, _options, callback) => (req, res, next) => {
  if (typeof callback === 'function') {
    return callback(...nextOpenIDCallbackArgs);
  }
  if (strategy === 'openid') {
    return res.status(204).end();
  }
  return next();
});

jest.mock('passport', () => ({
  authenticate: (...args) => mockPassportAuthenticate(...args),
}));

jest.mock('openid-client', () => ({
  randomState: jest.fn(() => 'random-state'),
}));

jest.mock('@librechat/data-schemas', () => ({
  logger: mockLogger,
}));

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  ErrorTypes: {
    AUTH_FAILED: 'auth_failed',
  },
}));

jest.mock('@librechat/api', () => ({
  buildOAuthFailureLog: (...args) => mockBuildOAuthFailureLog(...args),
  createSetBalanceConfig: jest.fn(() => (_req, _res, next) => next()),
  getOAuthFailureMessage: (...args) => mockGetOAuthFailureMessage(...args),
  redirectToAuthFailure: (...args) => mockRedirectToAuthFailure(...args),
}));

const mockMarkOAuthNavigation = jest.fn((req, _res, next) => {
  req.isOAuthNavigation = true;
  next();
});
const mockOAuthLimiter = jest.fn((_req, _res, next) => next());

jest.mock('~/server/middleware', () => ({
  checkDomainAllowed: jest.fn((_req, _res, next) => next()),
  loginLimiter: jest.fn((_req, _res, next) => next()),
  oauthLimiter: (...args) => mockOAuthLimiter(...args),
  logHeaders: jest.fn((_req, _res, next) => next()),
  markOAuthNavigation: (...args) => mockMarkOAuthNavigation(...args),
}));

jest.mock('~/server/controllers/auth/oauth', () => ({
  createOAuthHandler: jest.fn(() => mockOAuthHandler),
}));

jest.mock('~/models', () => ({
  findBalanceByUser: jest.fn(),
  upsertBalanceFields: jest.fn(),
}));

jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn(),
}));

afterAll(() => {
  if (originalDomainClient === undefined) {
    delete process.env.DOMAIN_CLIENT;
    return;
  }
  process.env.DOMAIN_CLIENT = originalDomainClient;
});

function getOAuthRouter() {
  jest.resetModules();
  return require('./oauth');
}

function createApp(sessionMessages) {
  const app = express();
  app.use((req, _res, next) => {
    if (sessionMessages) {
      req.session = { messages: [...sessionMessages] };
    }
    next();
  });
  app.use('/oauth', getOAuthRouter());
  app.use((err, _req, res, _next) => {
    res.status(500).json({ message: err.message });
  });
  return app;
}

describe('OAuth route failure logging', () => {
  beforeEach(() => {
    mockLogger.warn.mockClear();
    mockLogger.error.mockClear();
    mockLogger.info.mockClear();
    mockLogger.debug.mockClear();
    mockOAuthHandler.mockReset();
    mockOAuthHandler.mockImplementation((_req, res) => res.status(204).end());
    mockBuildOAuthFailureLog.mockClear();
    mockGetOAuthFailureMessage.mockClear();
    mockRedirectToAuthFailure.mockClear();
    mockPassportAuthenticate.mockClear();
    mockOAuthLimiter.mockClear();
    mockMarkOAuthNavigation.mockClear();
    nextOpenIDCallbackArgs = [null, { _id: 'user-1', provider: 'openid' }, {}];
  });

  it('marks OAuth requests as browser navigations so rejections can redirect', async () => {
    const app = createApp();

    await request(app).get('/oauth/openid/callback?code=secret-code').expect(204);

    expect(mockMarkOAuthNavigation).toHaveBeenCalled();
    expect(mockOAuthHandler.mock.calls[0][0].isOAuthNavigation).toBe(true);
  });

  it('authenticates openid callback via passport with session disabled and failureMessage enabled', async () => {
    const app = createApp();

    await request(app)
      .get('/oauth/openid/callback?code=secret-code&state=secret-state')
      .expect(204);

    expect(mockPassportAuthenticate).toHaveBeenCalledWith(
      'openid',
      { session: false, failureMessage: true },
      expect.any(Function),
    );
    expect(mockOAuthHandler).toHaveBeenCalled();
  });

  it.each(['/oauth/openid/callback', '/oauth/sso/callback'])(
    'redirects unprovisioned or pending B-Pass principal to access-pending route instead of 500 on %s',
    async (callbackPath) => {
      const pendingErr = Object.assign(new Error('PRINCIPAL_UNAVAILABLE'), {
        code: 'PRINCIPAL_UNAVAILABLE',
        status: 403,
      });
      nextOpenIDCallbackArgs = [pendingErr, false, undefined];

      const app = createApp();
      const response = await request(app)
        .get(`${callbackPath}?code=bpass-code&state=bpass-state`)
        .set('x-request-id', 'req-va38-1')
        .expect(302);

      expect(response.headers.location).toBe(
        'http://client.test/login?redirect=false&error=access_pending&ref=req-va38-1',
      );
      expect(mockOAuthHandler).not.toHaveBeenCalled();
      expect(mockLogger.warn).toHaveBeenCalledWith(
        '[OAuth] OpenID principal pending or unprovisioned',
        expect.objectContaining({
          provider: 'openid',
          code: 'PRINCIPAL_UNAVAILABLE',
          request_id: 'req-va38-1',
        }),
      );
    },
  );

  it('returns controlled 403 JSON for pending principal when JSON is explicitly requested', async () => {
    nextOpenIDCallbackArgs = [
      null,
      false,
      { code: 'ACCESS_PENDING', review_status: 'pending' },
    ];

    const app = createApp();
    const response = await request(app)
      .get('/oauth/sso/callback?code=bpass-code')
      .set('Accept', 'application/json')
      .set('x-request-id', 'req-va38-json')
      .expect(403);

    expect(response.body).toEqual({
      code: 'ACCESS_PENDING',
      message: 'Account access is pending approval or not provisioned for this organization.',
      request_id: 'req-va38-json',
    });
    expect(mockOAuthHandler).not.toHaveBeenCalled();
  });

  it('catches downstream unprovisioned principal errors on callback instead of returning 500', async () => {
    mockOAuthHandler.mockImplementationOnce((_req, _res, next) =>
      next(Object.assign(new Error('User is not provisioned'), { code: 'USER_NOT_PROVISIONED' })),
    );

    const app = createApp();
    const response = await request(app)
      .get('/oauth/openid/callback?code=bpass-code')
      .set('x-request-id', 'req-va38-downstream')
      .expect(302);

    expect(response.headers.location).toBe(
      'http://client.test/login?redirect=false&error=access_pending&ref=req-va38-downstream',
    );
  });

  it('logs structured fallback errors without using Unknown OAuth error', async () => {
    const app = createApp();

    const response = await request(app)
      .get('/oauth/error?error=access_denied&error_description=Denied%20by%20provider')
      .set('x-forwarded-for', '203.0.113.10')
      .expect(302);

    expect(response.headers.location).toBe(
      'http://client.test/login?redirect=false&error=auth_failed',
    );
    expect(mockLogger.warn).toHaveBeenCalledWith(
      '[OAuth] Authentication failed',
      expect.objectContaining({
        provider: 'unknown',
        code: 'access_denied',
        message: 'Denied by provider',
        query_error: 'access_denied',
        query_error_description: 'Denied by provider',
        has_code: false,
        has_state: false,
        forwarded_for: '203.0.113.10',
      }),
    );
    expect(JSON.stringify(mockLogger.warn.mock.calls[0])).not.toContain('Unknown OAuth error');
  });

  it('passes kc_idp_hint for b-pass provider on openid initiation', async () => {
    const app = createApp();

    await request(app).get('/oauth/openid/b-pass').expect(204);

    expect(mockPassportAuthenticate).toHaveBeenCalledWith(
      'openid',
      expect.objectContaining({
        session: false,
        kc_idp_hint: 'b-pass',
        extraQueryParams: { kc_idp_hint: 'b-pass' },
      }),
    );
  });


  it('does not pass kc_idp_hint when no provider is specified', async () => {
    const app = createApp();

    await request(app).get('/oauth/openid').expect(204);

    expect(mockPassportAuthenticate).toHaveBeenCalledWith(
      'openid',
      expect.not.objectContaining({
        kc_idp_hint: expect.anything(),
      }),
    );
  });

  it('applies oauthLimiter to openid callback and not to initiation or error route', async () => {
    const app = createApp();

    await request(app).get('/oauth/openid').expect(204);
    expect(mockOAuthLimiter).not.toHaveBeenCalled();

    await request(app).get('/oauth/openid/callback?code=secret-code').expect(204);
    expect(mockOAuthLimiter).toHaveBeenCalledTimes(1);

    mockOAuthLimiter.mockClear();
    await request(app).get('/oauth/error').expect(302);
    expect(mockOAuthLimiter).not.toHaveBeenCalled();
  });
});
