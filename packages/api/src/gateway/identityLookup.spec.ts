import type { Request, Response } from 'express';
import { createGatewayBridge } from './index';

jest.mock('./config', () => ({ gatewayConfig: () => ({ issuer: 'https://identity.test', audience: 'gateway' }) }));
jest.mock('~/auth/oidc', () => ({
  extractBearerToken: () => 'machine-token',
  verifyOidcAccessToken: async () => ({ sub: 'control-plane', realm_access: { roles: ['bp:lc-read'] } }),
}));

function setup() {
  const findUsers = jest.fn(async () => [{ id: '000000000000000000000006', openidId: 'sso-user', openidIssuer: 'https://identity.test' }]);
  const handler = createGatewayBridge({
    findUsers,
    getUserById: jest.fn(),
    grantCapability: jest.fn(),
    recordAuditEntry: jest.fn(),
  });
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  return { handler, findUsers, res };
}

it('finds an exact SSO identity without enumerating the first 200 accounts', async () => {
  const { handler, findUsers, res } = setup();
  await handler({ method: 'GET', path: '/users', headers: {}, query: { subject: 'sso-user', issuer: 'https://identity.test' } } as Request, res as unknown as Response);
  expect(findUsers).toHaveBeenCalledWith(
    { openidId: 'sso-user', openidIssuer: 'https://identity.test' },
    expect.any(String), { limit: 2 },
  );
  expect(res.json).toHaveBeenCalledWith({ users: [expect.objectContaining({ id: '000000000000000000000006', subject: 'sso-user', issuer: 'https://identity.test' })] });
});

it.each([
  { subject: 'sso-user' },
  { issuer: 'https://identity.test' },
  { subject: '', issuer: 'https://identity.test' },
  { subject: { $ne: '' }, issuer: 'https://identity.test' },
])('rejects incomplete or non-scalar identity lookup: %j', async (query) => {
  const { handler, findUsers, res } = setup();
  await handler({ method: 'GET', path: '/users', headers: {}, query } as unknown as Request, res as unknown as Response);
  expect(res.status).toHaveBeenCalledWith(422);
  expect(findUsers).not.toHaveBeenCalled();
});
