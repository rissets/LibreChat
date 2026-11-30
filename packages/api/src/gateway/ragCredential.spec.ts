import type { Request, Response } from 'express';
import { createGatewayBridge, gatewayConfig } from './index';

jest.mock('./config', () => ({
  ...jest.requireActual('./config'),
  gatewayConfig: jest.fn(),
}));
jest.mock('~/auth/oidc', () => ({
  extractBearerToken: () => 'rag-token',
  verifyOidcAccessToken: async () => ({
    azp: 'bpbatam-rag-service',
    realm_access: { roles: ['bp:resolve'] },
  }),
}));

it('prefers assigned CP RAG slots and honors only a valid upstream rerank fallback', async () => {
  const user = {
    provider: 'openid',
    openidId: '00000000-0000-4000-8000-000000000001',
    openidIssuer: 'https://oidc.rag.test/realms/test',
  };
  const upstream = [
    { id: 'upstream/embedding', capabilities: ['embeddings'], source: 'litellm' },
    { id: 'upstream/rerank', capabilities: ['rerank'], source: 'litellm' },
  ];
  let offers = [
    { id: 'local-embed/media-embed', capabilities: ['embedding'], source: 'media-executor' },
    { id: 'local-rerank/media-rerank', capabilities: ['rerank'], source: 'media-executor' },
    ...upstream,
  ];
  const transport = jest.fn(async (input: unknown) => {
    const url = String(input);
    if (url.endsWith('/token'))
      return globalThis.Response.json({ access_token: 'fixture', expires_in: 60 });
    if (url.includes('/admin/realms/')) return globalThis.Response.json({ enabled: true });
    expect(url).toContain('include_rag=1');
    expect(url).not.toContain('include_media=1');
    return globalThis.Response.json({
      subject: user.openidId,
      issuer: user.openidIssuer,
      key: 'user-key',
      offers,
    });
  });
  jest.mocked(gatewayConfig).mockReturnValue({
    fetch: transport as unknown as typeof fetch,
    issuer: user.openidIssuer,
    audience: 'gateway',
    bridgeURL: 'https://gateway.test/api/bpbatam',
    endpoint: 'gateway',
    clientId: 'test-rag-resolver',
    clientSecret: 'fixture',
  });
  const handler = createGatewayBridge({
    getUserById: async () => user,
    findUsers: jest.fn(),
    grantCapability: jest.fn(),
    recordAuditEntry: jest.fn(),
  });
  async function request(query: Record<string, string>) {
    const response = { status: jest.fn(), json: jest.fn() };
    response.status.mockReturnValue(response);
    await handler(
      {
        method: 'GET',
        path: '/embedding-credential',
        headers: {},
        query: { user_id: '0'.repeat(24), ...query },
      } as unknown as Request,
      response as unknown as Response,
    );
    return response;
  }
  expect((await request({})).json).toHaveBeenCalledWith(
    expect.objectContaining({ model: offers[0].id }),
  );
  expect(
    (await request({ capability: 'rerank', model: 'stale/rerank' })).json,
  ).toHaveBeenCalledWith(expect.objectContaining({ model: offers[1].id }));

  offers = upstream;
  expect((await request({})).json).toHaveBeenCalledWith(
    expect.objectContaining({ model: upstream[0].id }),
  );
  expect(
    (await request({ capability: 'rerank', model: upstream[1].id })).json,
  ).toHaveBeenCalledWith(expect.objectContaining({ model: upstream[1].id }));
  const denied = await request({ capability: 'rerank', model: 'stale/rerank' });
  expect(denied.status).toHaveBeenCalledWith(403);
  expect(denied.json).toHaveBeenCalledWith({ code: 'RERANK_NOT_ASSIGNED' });
});
