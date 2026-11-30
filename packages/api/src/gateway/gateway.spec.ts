import jwt from 'jsonwebtoken';
import {
  resolveManagedCredential,
  managedSessionOptions,
  managedModelCatalog,
  resolveAdminAgentModelAuthorization,
  isAuthorizedAdminAgentModel,
  validateManagedAgentModelSelection,
  gatewayConfig,
  validateManagedJwtUser,
  canonicalLocalSubject,
} from './index';

describe('managed gateway boundary', () => {
  beforeEach(() => {
    delete process.env.BPBATAM_GATEWAY_ENDPOINT;
  });
  afterEach(() => {
    delete process.env.BPBATAM_GATEWAY_ENDPOINT;
  });
  it('preserves disabled deployment behavior', () => {
    expect(gatewayConfig()).toBeNull();
    expect(managedSessionOptions(null, 123)).toEqual({ expiresIn: 123 });
  });
  it('uses a subject-bound server secret and rejects a forged model or subject', async () => {
    const user = {
      provider: 'openid',
      openidIssuer: 'https://idp.test/realms/test',
      openidId: '00000000-0000-4000-8000-000000000001',
    };
    let changed = false;
    let disabled = false;
    const config = {
      fetch: jest.fn(async (input: unknown) => {
        if (String(input).endsWith('/token'))
          return new Response(JSON.stringify({ access_token: 'server-only', expires_in: 60 }), {
            status: 200,
          });
        if (String(input).includes('/admin/realms/'))
          return new Response(JSON.stringify({ enabled: !disabled }), { status: 200 });
        return new Response(
          JSON.stringify({
            subject: changed
              ? '00000000-0000-4000-8000-000000000002'
              : '00000000-0000-4000-8000-000000000001',
            issuer: user.openidIssuer,
            key: 'inference-only',
            offers: [{ id: 'p0/allowed' }],
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
      issuer: user.openidIssuer,
      bridgeURL: 'https://gateway.test/api/bpbatam',
      clientId: 'lc-test',
      clientSecret: 'private-fixture',
      endpoint: 'P0Router',
      audience: 'gateway',
    };
    expect(await resolveManagedCredential(user, 'P0Router', 'p0/allowed', config)).toEqual({
      key: 'inference-only',
      models: ['p0/allowed'],
      baseURL: 'https://gateway.test/v1',
    });
    await expect(resolveManagedCredential(user, 'P0Router', 'p0/forged', config)).rejects.toThrow(
      'MODEL_NOT_ASSIGNED',
    );
    await expect(resolveManagedCredential(user, 'openAI', 'p0/allowed', config)).rejects.toThrow(
      'MANAGED_ENDPOINT_REQUIRED',
    );
    changed = true;
    await expect(resolveManagedCredential(user, 'P0Router', 'p0/allowed', config)).rejects.toThrow(
      'MANAGED_SUBJECT_MISMATCH',
    );
    changed = false;
    disabled = true;
    await expect(resolveManagedCredential(user, 'P0Router', 'p0/allowed', config)).rejects.toThrow(
      'PRINCIPAL_DISABLED',
    );
  });
  it('resolves RAG offers separately from global media offers', async () => {
    const user = {
      provider: 'openid',
      openidIssuer: 'https://idp.test/realms/test',
      openidId: '00000000-0000-4000-8000-000000000001',
    };
    const transport = jest.fn(async (input: unknown) => {
      const url = String(input);
      if (url.endsWith('/token')) return Response.json({ access_token: 'fixture', expires_in: 60 });
      if (url.includes('/admin/realms/')) return Response.json({ enabled: true });
      return Response.json({
        subject: user.openidId,
        issuer: user.openidIssuer,
        key: 'user-key',
        offers: url.includes('include_rag=1') && !url.includes('include_media=1')
          ? [
              { id: 'dgx/embed', capabilities: ['embedding'] },
              { id: 'dgx/rerank', capabilities: ['rerank'] },
            ]
          : url.includes('include_media=1')
            ? [
                { id: 'local-embed/media-embed', capabilities: ['embedding'] },
                { id: 'local-tts/media-tts', capabilities: ['tts'] },
              ]
            : [],
      });
    });
    const config = {
      fetch: transport as unknown as typeof fetch,
      issuer: user.openidIssuer,
      bridgeURL: 'https://gateway.test/api/bpbatam',
      clientId: 'media-fixture',
      clientSecret: 'fixture',
      endpoint: 'P0Router',
      audience: 'gateway',
    };
    expect(
      (await resolveManagedCredential(user, 'P0Router', undefined, config, 'embedding'))?.models,
    ).toEqual(['dgx/embed']);
    expect(
      (await resolveManagedCredential(user, 'P0Router', undefined, config, 'rerank'))?.models,
    ).toEqual(['dgx/rerank']);
    expect(
      (await resolveManagedCredential(user, 'P0Router', undefined, config, 'tts'))?.models,
    ).toEqual(['local-tts/media-tts']);
    expect(
      (await resolveManagedCredential(user, 'P0Router', undefined, config, 'chat'))?.models,
    ).toEqual([]);
  });
  it('persists the exact validated IdP session sid for native refresh sessions', () => {
    process.env.BPBATAM_GATEWAY_ENDPOINT = 'P0Router';
    process.env.BPBATAM_BRIDGE_URL = 'http://localhost';
    process.env.BPBATAM_LC_CLIENT_ID = 'lc';
    process.env.BPBATAM_LC_CLIENT_SECRET = 'private-fixture';
    process.env.OPENID_ISSUER = 'https://idp.test/realms/test';
    expect(
      managedSessionOptions(
        { user: { tokenset: { id_token: jwt.sign({ sid: 'identity-session-a' }, 'fixture') } } },
        100,
      ),
    ).toEqual({ expiresIn: 100, identitySessionId: 'identity-session-a' });
    expect(() => managedSessionOptions(null, 100)).toThrow('IDENTITY_SESSION_REQUIRED');
  });
  it('supports local users and linked local accounts in managed mode', async () => {
    process.env.BPBATAM_GATEWAY_ENDPOINT = 'P0Router';
    process.env.BPBATAM_BRIDGE_URL = 'http://localhost';
    process.env.BPBATAM_LC_CLIENT_ID = 'lc';
    process.env.BPBATAM_LC_CLIENT_SECRET = 'private-fixture';
    process.env.OPENID_ISSUER = 'https://idp.test/realms/test';

    // Local user session options (no tokenset, has password or local provider)
    expect(
      managedSessionOptions({ user: { provider: 'local', password: 'hashed-password' } }, 100),
    ).toEqual({ expiresIn: 100 });

    // Local user validation without identitySessionId
    const localUser = { provider: 'local', password: 'hashed-password' };
    expect(await validateManagedJwtUser(localUser, {})).toBe(localUser);

    // Linked local user logging in locally
    const linkedUser = {
      provider: 'local',
      password: 'hashed-password',
      openidId: 'sub-123',
      openidIssuer: 'https://idp.test/realms/test',
    };
    expect(await validateManagedJwtUser(linkedUser, {})).toBe(linkedUser);

    // Rejects forged identitySessionId for purely local user with no openidId
    expect(await validateManagedJwtUser(localUser, { identitySessionId: 'fake' })).toBeNull();

    // Resolves managed credential for local user via deterministic canonical UUIDv5 without Keycloak
    const localSub = canonicalLocalSubject('local-user-id');
    const localUserConfig = {
      fetch: jest.fn(async (input: unknown) => {
        if (String(input).endsWith('/token')) {
          return Response.json({ access_token: 'local-svc-token', expires_in: 60 });
        }
        if (String(input).includes('/resolve?subject=' + encodeURIComponent(localSub))) {
          return new Response(
            JSON.stringify({
              subject: localSub,
              issuer: 'https://bpchat.local',
              key: 'local-inference-key',
              offers: [{ id: 'local-model' }],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 404 });
      }) as unknown as typeof fetch,
      issuer: 'https://idp.test/realms/test',
      bridgeURL: 'https://gateway.test/api/bpbatam',
      clientId: 'lc',
      clientSecret: 'private-fixture',
      endpoint: 'P0Router',
      audience: 'gateway',
    };
    const localInferenceUser = {
      id: 'local-user-id',
      provider: 'local',
      password: 'hashed-password',
    };
    const resolved = await resolveManagedCredential(
      localInferenceUser,
      'P0Router',
      'local-model',
      localUserConfig,
    );
    expect(resolved).toEqual({
      key: 'local-inference-key',
      models: ['local-model'],
      baseURL: 'https://gateway.test/v1',
    });
  });
});

it('keeps the exact verified identity session request-local when the user document is reused', async () => {
  Object.assign(process.env, {
    BPBATAM_GATEWAY_ENDPOINT: 'Managed',
    BPBATAM_BRIDGE_URL: 'https://gateway.test/api/bpbatam',
    BPBATAM_LC_CLIENT_ID: 'meeting-session-test',
    BPBATAM_LC_CLIENT_SECRET: 'fixture',
    OPENID_ISSUER: 'https://idp.test/realms/meeting-session',
  });
  const user = {
    provider: 'openid',
    openidIssuer: process.env.OPENID_ISSUER,
    openidId: '00000000-0000-4000-8000-000000000001',
  };
  const transport = jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
    let value: object = { enabled: true };
    if (String(url).endsWith('/token')) value = { access_token: 'fixture', expires_in: 300 };
    else if (String(url).endsWith('/sessions')) value = [{ id: 'session-a' }, { id: 'session-b' }];
    return new Response(JSON.stringify(value), { status: 200 });
  });
  try {
    const [first, second] = await Promise.all([
      validateManagedJwtUser(user, { identitySessionId: 'session-a' }),
      validateManagedJwtUser(user, { identitySessionId: 'session-b' }),
    ]);
    expect(first).toMatchObject({ identitySessionId: 'session-a' });
    expect(second).toMatchObject({ identitySessionId: 'session-b' });
    expect(user).not.toHaveProperty('identitySessionId');
    expect(await validateManagedJwtUser(user, { identitySessionId: 'forged-session' })).toBeNull();
  } finally {
    transport.mockRestore();
    delete process.env.BPBATAM_GATEWAY_ENDPOINT;
  }
});

it('admits only a bounded signed trigger on the verified workload route and rechecks identity status', async () => {
  Object.assign(process.env, {
    BPBATAM_GATEWAY_ENDPOINT: 'Managed',
    BPBATAM_BRIDGE_URL: 'https://gateway.test/api/bpbatam',
    BPBATAM_LC_CLIENT_ID: 'workload-test',
    BPBATAM_LC_CLIENT_SECRET: 'fixture',
    OPENID_ISSUER: 'https://idp.test/realms/workload',
  });
  let enabled = true;
  const fetchSpy = jest
    .spyOn(global, 'fetch')
    .mockImplementation(
      async (url: unknown) =>
        new Response(
          JSON.stringify(
            String(url).endsWith('/token')
              ? { access_token: 'fixture', expires_in: 300 }
              : { enabled },
          ),
        ),
    );
  const user = {
    provider: 'openid',
    openidIssuer: process.env.OPENID_ISSUER,
    openidId: '00000000-0000-4000-8000-000000000003',
  };
  const iat = Math.floor(Date.now() / 1000);
  const payload = { scope: 'agent_trigger', iat, exp: iat + 60 };
  try {
    expect(await validateManagedJwtUser(user, payload, false)).toBeNull();
    expect(await validateManagedJwtUser(user, payload, true)).toBe(user);
    expect(await validateManagedJwtUser(user, { ...payload, exp: iat + 3600 }, true)).toBeNull();
    expect(
      await validateManagedJwtUser(user, { ...payload, scope: 'rag_workload' }, true),
    ).toBeNull();
    enabled = false;
    expect(await validateManagedJwtUser(user, payload, true)).toBeNull();
  } finally {
    fetchSpy.mockRestore();
    delete process.env.BPBATAM_GATEWAY_ENDPOINT;
  }
});

describe('dynamic LiteLLM providers and admin-created read-only agent authorization', () => {
  const before = { ...process.env };
  beforeEach(() => {
    delete process.env.BPBATAM_GATEWAY_ENDPOINT;
    Object.assign(process.env, {
      BPBATAM_GATEWAY_ENABLED: 'true',
      OPENID_ISSUER: 'https://idp.test/realms/dyn',
      BPBATAM_BRIDGE_URL: 'https://gateway.test/api/bpbatam',
      BPBATAM_LC_CLIENT_ID: 'dyn-client',
      BPBATAM_LC_CLIENT_SECRET: 'dyn-secret',
    });
  });
  afterEach(() => {
    process.env = { ...before };
    jest.restoreAllMocks();
  });

  it('enables managed mode via BPBATAM_GATEWAY_ENABLED without hardcoded endpoint name', () => {
    const cfg = gatewayConfig();
    expect(cfg).not.toBeNull();
    expect(cfg?.endpoint).toBe('LiteLLM');
  });

  it('groups assigned chat models by LiteLLM provider for members and exposes full catalog for admin agents', async () => {
    const member = {
      id: 'm1',
      role: 'USER',
      provider: 'openid',
      openidIssuer: 'https://idp.test/realms/dyn',
      openidId: '00000000-0000-4000-8000-000000000010',
    };
    const admin = {
      ...member,
      id: 'a1',
      role: 'ADMIN',
    };
    jest.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/token')) {
        return Response.json({ access_token: 'tok', expires_in: 300 });
      }
      if (url.includes('/admin/realms/')) {
        return Response.json({ enabled: true });
      }
      if (url.includes('/offers')) {
        return Response.json({
          offers: [
            { id: 'deepseek-v4.1-flash', provider: 'HelloDigi', capabilities: ['chat'] },
            { id: 'gpt-4o', provider: 'OpenAI', capabilities: ['chat'] },
            { id: 'batam-0.1', provider: 'LiteLLM', capabilities: ['chat'] },
          ],
        });
      }
      return Response.json({
        subject: member.openidId,
        issuer: member.openidIssuer,
        key: 'sk-bp-member',
        offers: [
          { id: 'deepseek-v4.1-flash', provider: 'HelloDigi', capabilities: ['chat'] },
          { id: 'batam-0.1', provider: 'LiteLLM', capabilities: ['chat'] },
        ],
      });
    });

    expect(await managedModelCatalog(member)).toEqual({
      HelloDigi: ['deepseek-v4.1-flash'],
      LiteLLM: ['batam-0.1'],
    });
    expect(await managedModelCatalog(member, { includeAllForAdmin: true })).toEqual({
      HelloDigi: ['deepseek-v4.1-flash'],
      LiteLLM: ['batam-0.1'],
    });
    expect(await managedModelCatalog(admin, { includeAllForAdmin: true })).toEqual({
      HelloDigi: ['deepseek-v4.1-flash'],
      OpenAI: ['gpt-4o'],
      LiteLLM: ['batam-0.1'],
    });
    expect(await validateManagedAgentModelSelection(member, 'OpenAI', 'gpt-4o')).toBe(false);
    expect(await validateManagedAgentModelSelection(member, 'HelloDigi', 'deepseek-v4.1-flash')).toBe(
      true,
    );
    expect(await validateManagedAgentModelSelection(admin, 'OpenAI', 'gpt-4o')).toBe(true);
  });

  it('authorizes unassigned published models ONLY for read-only admin-created agents, never member-owned or editable agents', async () => {
    const member = {
      id: 'member-oid',
      role: 'USER',
      provider: 'openid',
      openidIssuer: 'https://idp.test/realms/dyn',
      openidId: '00000000-0000-4000-8000-000000000011',
    };
    jest.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/token')) {
        return Response.json({ access_token: 'tok', expires_in: 300 });
      }
      if (url.includes('/offers')) {
        return Response.json({
          offers: [{ id: 'gpt-4o', provider: 'OpenAI', capabilities: ['chat'] }],
        });
      }
      return Response.json({});
    });

    // Member's own agent -> denied
    expect(
      await resolveAdminAgentModelAuthorization({
        user: member,
        agent: {
          _id: 'ag-1',
          id: 'agent_1',
          author: 'member-oid',
          provider: 'OpenAI',
          model: 'gpt-4o',
        },
        getUserById: async () => ({ role: 'ADMIN' }),
        checkPermission: async () => false,
      }),
    ).toBe(false);

    // Editable by member -> denied
    expect(
      await resolveAdminAgentModelAuthorization({
        user: member,
        agent: {
          _id: 'ag-2',
          id: 'agent_2',
          author: 'admin-oid',
          provider: 'OpenAI',
          model: 'gpt-4o',
        },
        getUserById: async () => ({ role: 'ADMIN' }),
        checkPermission: async () => true,
      }),
    ).toBe(false);

    // Created by ADMIN and read-only for member -> authorized
    expect(
      await resolveAdminAgentModelAuthorization({
        user: member,
        agent: {
          _id: 'ag-3',
          id: 'agent_3',
          author: 'admin-oid',
          provider: 'OpenAI',
          model: 'gpt-4o',
        },
        getUserById: async () => ({ role: 'ADMIN' }),
        checkPermission: async () => false,
      }),
    ).toBe(true);
    expect(isAuthorizedAdminAgentModel(member, 'OpenAI', 'gpt-4o')).toBe(true);
  });
});
