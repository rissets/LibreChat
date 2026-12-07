import type { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import {
  createEmbeddingDelegationToken,
  createGatewayBridge,
  gatewayConfig,
} from './index';

jest.mock('./config', () => ({
  ...jest.requireActual('./config'),
  gatewayConfig: jest.fn(),
}));
jest.mock('~/auth/oidc', () => ({
  extractBearerToken: () => 'rag-token',
  verifyOidcAccessToken: async () => ({
    sub: 'rag-service-sub',
    azp: 'bpbatam-rag-service',
    realm_access: { roles: ['bp:resolve'] },
  }),
}));

const DELEGATION_SECRET = 'rag-delegation-test-secret-0123456789';
const SUBJECT_ID = '0'.repeat(24);
const OTHER_SUBJECT_ID = '1'.repeat(24);

function setupBridge(options?: {
  offers?: Array<{ id: string; capabilities: string[]; source: string }>;
  mintScopedEmbeddingToken?: jest.Mock;
}) {
  const user = {
    provider: 'openid',
    openidId: '00000000-0000-4000-8000-000000000001',
    openidIssuer: 'https://oidc.rag.test/realms/test',
  };
  let offers = options?.offers ?? [
    { id: 'local-embed/media-embed', capabilities: ['embedding'], source: 'media-executor' },
    { id: 'local-rerank/media-rerank', capabilities: ['rerank'], source: 'media-executor' },
    { id: 'upstream/embedding', capabilities: ['embeddings'], source: 'litellm' },
    { id: 'upstream/rerank', capabilities: ['rerank'], source: 'litellm' },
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
  const recordAuditEntry = jest.fn().mockResolvedValue(undefined);
  const handler = createGatewayBridge({
    getUserById: async () => user,
    findUsers: jest.fn(),
    grantCapability: jest.fn(),
    recordAuditEntry,
    delegationSecret: DELEGATION_SECRET,
    mintScopedEmbeddingToken: options?.mintScopedEmbeddingToken,
  });

  async function request(
    query: Record<string, string>,
    headers: Record<string, string> = {
      'x-embedding-delegation': createEmbeddingDelegationToken(SUBJECT_ID, {
        secret: DELEGATION_SECRET,
      }),
    },
  ) {
    const response = { status: jest.fn(), json: jest.fn(), setHeader: jest.fn() };
    response.status.mockReturnValue(response);
    await handler(
      {
        method: 'GET',
        path: '/embedding-credential',
        headers,
        query: { user_id: SUBJECT_ID, ...query },
      } as unknown as Request,
      response as unknown as Response,
    );
    return response;
  }

  return {
    request,
    recordAuditEntry,
    setOffers: (nextOffers: typeof offers) => {
      offers = nextOffers;
    },
  };
}

it('prefers assigned CP RAG slots and honors only a valid upstream rerank fallback', async () => {
  const upstream = [
    { id: 'upstream/embedding', capabilities: ['embeddings'], source: 'litellm' },
    { id: 'upstream/rerank', capabilities: ['rerank'], source: 'litellm' },
  ];
  const initialOffers = [
    { id: 'local-embed/media-embed', capabilities: ['embedding'], source: 'media-executor' },
    { id: 'local-rerank/media-rerank', capabilities: ['rerank'], source: 'media-executor' },
    ...upstream,
  ];
  const { request, setOffers, recordAuditEntry } = setupBridge({ offers: initialOffers });

  const embedResp = await request({});
  expect(embedResp.json).toHaveBeenCalledWith(
    expect.objectContaining({ model: initialOffers[0].id }),
  );
  expect(embedResp.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  expect(recordAuditEntry).toHaveBeenCalledWith(
    expect.objectContaining({
      target: { type: 'user', id: SUBJECT_ID },
      metadata: expect.objectContaining({ operation: 'embedding-credential', capability: 'embedding' }),
    }),
  );

  expect(
    (await request({ capability: 'rerank', model: 'stale/rerank' })).json,
  ).toHaveBeenCalledWith(expect.objectContaining({ model: initialOffers[1].id }));

  setOffers(upstream);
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

it('rejects arbitrary subject lookup without a valid short-lived delegation token', async () => {
  const { request } = setupBridge();

  const missing = await request({}, {});
  expect(missing.status).toHaveBeenCalledWith(403);
  expect(missing.json).toHaveBeenCalledWith({ code: 'SUBJECT_NOT_DELEGATED' });

  const forged = await request({}, { 'x-embedding-delegation': 'not-a-valid-jwt' });
  expect(forged.status).toHaveBeenCalledWith(403);
  expect(forged.json).toHaveBeenCalledWith({ code: 'DELEGATION_INVALID' });

  const tooLongLived = jwt.sign(
    { sub: SUBJECT_ID, scope: 'embedding_delegation', jti: 'long-ttl-jti' },
    DELEGATION_SECRET,
    { issuer: 'bpchat', audience: 'bpbatam-rag-service', expiresIn: 300, algorithm: 'HS256' },
  );
  const rejectedLongTtl = await request({}, { 'x-embedding-delegation': tooLongLived });
  expect(rejectedLongTtl.status).toHaveBeenCalledWith(403);
  expect(rejectedLongTtl.json).toHaveBeenCalledWith({ code: 'DELEGATION_INVALID' });

  const mismatched = await request(
    { user_id: OTHER_SUBJECT_ID },
    {
      'x-embedding-delegation': createEmbeddingDelegationToken(SUBJECT_ID, {
        secret: DELEGATION_SECRET,
      }),
    },
  );
  expect(mismatched.status).toHaveBeenCalledWith(403);
  expect(mismatched.json).toHaveBeenCalledWith({ code: 'DELEGATION_SUBJECT_MISMATCH' });
});

it('prevents replaying the same delegation token for the same capability while allowing scoped minting', async () => {
  const mintScopedEmbeddingToken = jest.fn(() => 'scoped-ephemeral-token');
  const { request } = setupBridge({ mintScopedEmbeddingToken });
  const delegation = createEmbeddingDelegationToken(SUBJECT_ID, { secret: DELEGATION_SECRET });

  const first = await request({}, { 'x-embedding-delegation': delegation });
  expect(first.json).toHaveBeenCalledWith(
    expect.objectContaining({
      token: 'scoped-ephemeral-token',
      key: 'scoped-ephemeral-token',
    }),
  );
  expect(mintScopedEmbeddingToken).toHaveBeenCalledWith(
    expect.objectContaining({ userId: SUBJECT_ID, capability: 'embedding' }),
  );

  // Same request delegation token may resolve rerank once, but replaying embedding is rejected.
  const rerank = await request({ capability: 'rerank' }, { 'x-embedding-delegation': delegation });
  expect(rerank.status).not.toHaveBeenCalledWith(403);

  const replayed = await request({}, { 'x-embedding-delegation': delegation });
  expect(replayed.status).toHaveBeenCalledWith(403);
  expect(replayed.json).toHaveBeenCalledWith({ code: 'DELEGATION_REPLAYED' });
});
