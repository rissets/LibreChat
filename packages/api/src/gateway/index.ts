import type { GatewayDeps } from './config';
import {
  DEFAULT_MANAGED_GATEWAY_ENDPOINT,
  gatewayConfig,
  gatewayInferenceBaseURL,
} from './config';
export { gatewayConfig, gatewayInferenceBaseURL } from './config';
import type {
  GovernanceFeed,
  AppConfig,
  RecordAuditEntryInput,
  RecordAuditEntryOptions,
} from '@librechat/data-schemas';
import { ManagedUserError } from './users';
import { managedRoleProjection, nativeFeatureContract } from './permissions';
export { createManagedUserManager } from './users';
export {
  createOnboardingGateway,
  createLocalAssertionToken,
  resolveUserIdentityToken,
  resolveControlPanelBaseUrl,
  OnboardingServiceError,
} from './onboarding';
export type {
  OnboardingUser,
  OnboardingDepartment,
  OnboardingProfileResponse,
  CompleteOnboardingResponse,
} from './onboarding';
import jwt from 'jsonwebtoken';
import type { Request, Response } from 'express';
import {
  normalizeEndpointName,
  isEphemeralAgentId,
  PermissionBits,
  ResourceType,
  SystemRoles,
} from 'librechat-data-provider';
import { verifyOidcAccessToken, extractBearerToken } from '~/auth/oidc';
import {
  createEmbeddingDelegationToken,
  verifyEmbeddingDelegationToken,
} from '~/crypto/jwt';
export { createEmbeddingDelegationToken, verifyEmbeddingDelegationToken } from '~/crypto/jwt';
import { tokenConfigCache } from '~/cache';
import { getScopedTokenConfigKey } from '~/endpoints/keys';
import type { EndpointTokenConfig } from '~/types';
import crypto from 'node:crypto';

export function canonicalLocalSubject(userId: string): string {
  const nsBytes = Buffer.from('6ba7b8109dad11d180b400c04fd430c8', 'hex');
  const nameBytes = Buffer.from(`bpchat-local:${userId}`, 'utf8');
  const hash = crypto.createHash('sha1').update(Buffer.concat([nsBytes, nameBytes])).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50; // RFC 4122 v5
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

interface ManagedUser {
  governanceDisabled?: boolean;
  id?: string;
  _id?: { toString(): string };
  role?: string;
  openidId?: string;
  openidIssuer?: string;
  provider?: string;
  password?: string;
  tenantId?: string;
  identitySessionId?: string;
}

export interface ManagedOffer {
  id: string;
  source?: string;
  capabilities?: string[];
  provider?: string;
  context_length?: number;
  max_output_tokens?: number;
}

const authorizedAdminAgentModels = new WeakMap<object, Set<string>>();

/** Marks a specific `(endpoint, model)` as server-authorized for an admin-owned read-only agent run on this user object. */
export function authorizeAdminAgentModel(
  user: object | undefined | null,
  endpoint: string,
  model: string,
): void {
  if (!user || !endpoint || !model) return;
  let set = authorizedAdminAgentModels.get(user);
  if (!set) {
    set = new Set<string>();
    authorizedAdminAgentModels.set(user, set);
  }
  set.add(`${endpoint}\0${model}`);
}

export function isAuthorizedAdminAgentModel(
  user: object | undefined | null,
  endpoint: string,
  model: unknown,
): boolean {
  if (!user || !endpoint || typeof model !== 'string' || !model) return false;
  return authorizedAdminAgentModels.get(user)?.has(`${endpoint}\0${model}`) ?? false;
}

export async function resolveAdminAgentModelAuthorization(params: {
  user?: ManagedUser;
  agent?: {
    _id?: unknown;
    id?: string;
    author?: unknown;
    provider?: string | null;
    model?: string | null;
  } | null;
  getUserById?: (id: string) => Promise<{ role?: string } | null>;
  checkPermission?: (params: {
    userId: string;
    role?: string;
    resourceType: ResourceType;
    resourceId: unknown;
    requiredPermission: number;
  }) => Promise<boolean>;
}): Promise<boolean> {
  const c = gatewayConfig();
  const { user, agent, getUserById, checkPermission } = params;
  if (!c || !user || !agent?.id || isEphemeralAgentId(agent.id)) return false;
  const provider = typeof agent.provider === 'string' ? agent.provider.trim() : '';
  const model = typeof agent.model === 'string' ? agent.model.trim() : '';
  if (!provider || !model) return false;

  if (isAuthorizedAdminAgentModel(user, provider, model)) return true;

  let eligible = false;
  if (user.role === SystemRoles.ADMIN) {
    eligible = true;
  } else if (agent._id && agent.author && String(agent.author) !== String(user.id ?? user._id ?? '')) {
    const canEdit = checkPermission
      ? await checkPermission({
          userId: String(user.id ?? user._id ?? ''),
          role: user.role,
          resourceType: ResourceType.AGENT,
          resourceId: agent._id,
          requiredPermission: PermissionBits.EDIT,
        })
      : false;
    if (!canEdit && getUserById) {
      const authorUser = await getUserById(String(agent.author));
      if (authorUser?.role === SystemRoles.ADMIN) {
        eligible = true;
      }
    }
  }
  if (!eligible) return false;

  const offers = await managedCatalogOffers(c).catch(() => null);
  if (!offers) return false;
  const catalog = groupChatOffersByProvider(offers, c.endpoint);
  if (!catalog[provider]?.includes(model)) return false;
  authorizeAdminAgentModel(user, provider, model);
  return true;
}
let cachedToken: { value: string; expires: number; client: string } | undefined;
export async function machineToken(c: GatewayDeps): Promise<string> {
  if (cachedToken && cachedToken.client === c.clientId && cachedToken.expires > Date.now() + 10000)
    return cachedToken.value;
  const r = await c.fetch(c.issuer + '/protocol/openid-connect/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: c.clientId,
      client_secret: c.clientSecret,
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error('GATEWAY_SERVICE_AUTH_UNAVAILABLE');
  const token = (await r.json()) as { access_token: string; expires_in: number };
  cachedToken = {
    value: token.access_token,
    expires: Date.now() + token.expires_in * 1000,
    client: c.clientId,
  };
  return token.access_token;
}
export async function identitySessions(
  c: GatewayDeps,
  subject: string,
): Promise<Array<{ id: string }>> {
  if (!/^[a-f0-9-]{36}$/i.test(subject)) throw new Error('SUBJECT_INVALID');
  const admin = c.issuer.replace('/realms/', '/admin/realms/');
  const headers = { Authorization: 'Bearer ' + (await machineToken(c)) };
  const [response, user] = await Promise.all([
    c.fetch(admin + '/users/' + encodeURIComponent(subject) + '/sessions', {
      headers,
      signal: AbortSignal.timeout(10000),
    }),
    c.fetch(admin + '/users/' + encodeURIComponent(subject), {
      headers,
      signal: AbortSignal.timeout(10000),
    }),
  ]);
  if (!response.ok || !user.ok) throw new Error('IDENTITY_SESSION_UNAVAILABLE');
  if (((await user.json()) as { enabled?: boolean }).enabled !== true) return [];
  return (await response.json()) as Array<{ id: string }>;
}
export async function validateManagedJwtUser<T extends ManagedUser>(
  user: T | null,
  payload: Record<string, unknown>,
  workload = false,
): Promise<T | null> {
  if (user?.governanceDisabled || payload.scope === 'rag_workload') return null;
  const c: GatewayDeps | null = gatewayConfig();
  if (!c) return user;
  if (!user) return null;
  // Local authentication session: signed token has no identitySessionId and was generated for a user with local provider/credentials
  const isWorkloadTrigger = workload && payload.scope === 'agent_trigger';
  if (!payload.identitySessionId && !isWorkloadTrigger) {
    if (user.provider === 'local' || Boolean(user.password)) {
      return user;
    }
    return null;
  }

  // OpenID authentication session:
  if (user.openidIssuer !== c.issuer || !user.openidId) {
    return null;
  }
  try {
    if (
      workload &&
      payload.scope === 'agent_trigger' &&
      typeof payload.iat === 'number' &&
      typeof payload.exp === 'number' &&
      payload.iat <= Date.now() / 1000 + 5 &&
      payload.exp > payload.iat &&
      payload.exp > Date.now() / 1000 &&
      payload.exp - payload.iat <= 60
    ) {
      const adminBase = c.issuer.replace(/^https?:\/\//, '').includes('/realms/')
        ? c.issuer.replace('/realms/', '/admin/realms/')
        : c.issuer + '/admin';
      const response = await c.fetch(
        adminBase +
          '/users/' +
          encodeURIComponent(user.openidId),
        {
          headers: { Authorization: 'Bearer ' + (await machineToken(c)) },
          signal: AbortSignal.timeout(10000),
        },
      );
      return response.ok && ((await response.json()) as { enabled?: boolean }).enabled === true
        ? user
        : null;
    }
    if (typeof payload.identitySessionId !== 'string') return null;
    const sessions = await identitySessions(c, user.openidId);
    if (!sessions.some((s) => s.id === payload.identitySessionId)) return null;
    // Request-only context, taken from the verified JWT, never from a caller header/body.
    return { ...user, identitySessionId: payload.identitySessionId };
  } catch {
    return null;
  }
}
export function managedSessionOptions(
  req: { user?: { provider?: string; tokenset?: { id_token?: string } } } | null,
  expiresIn: number,
): { expiresIn: number; identitySessionId?: string } {
  if (!gatewayConfig()) return { expiresIn };
  const token = req?.user?.tokenset?.id_token;
  const decoded = token ? jwt.decode(token) : null;
  const sid =
    decoded && typeof decoded === 'object' && typeof decoded.sid === 'string'
      ? decoded.sid
      : undefined;
  if (sid) {
    return { expiresIn, identitySessionId: sid };
  }
  if (req?.user?.provider === 'local' || Boolean(req?.user?.password)) {
    return { expiresIn };
  }
  throw new Error('IDENTITY_SESSION_REQUIRED');
}
async function fetchResolvedPrincipal(
  user: ManagedUser | undefined,
  c: GatewayDeps,
  options: { capability?: string; agentModel?: string } = {},
): Promise<{
  key: string;
  offers: ManagedOffer[];
  agent_grant?: string;
  agent_offer?: ManagedOffer;
}> {
  if (!user) throw new Error('MANAGED_ENDPOINT_REQUIRED');
  if (user.governanceDisabled) throw new Error('PRINCIPAL_DISABLED');

  let subject: string;
  let expectedIssuer: string;
  const isLocalUser = user.provider === 'local' || (!user.openidId && Boolean(user.password));

  if (isLocalUser) {
    const rawId = user.id ?? user._id?.toString?.();
    if (!rawId) throw new Error('MANAGED_ENDPOINT_REQUIRED');
    subject = canonicalLocalSubject(rawId);
    expectedIssuer = process.env.BPBATAM_LOCAL_ISSUER ?? 'https://bpchat.local';
  } else {
    if (!user.openidId || user.openidIssuer !== c.issuer) {
      throw new Error('MANAGED_ENDPOINT_REQUIRED');
    }
    subject = user.openidId;
    expectedIssuer = c.issuer;
    const account = await c.fetch(
      c.issuer.replace('/realms/', '/admin/realms/') + '/users/' + encodeURIComponent(subject),
      {
        headers: { Authorization: 'Bearer ' + (await machineToken(c)) },
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!account.ok || ((await account.json()) as { enabled?: boolean }).enabled !== true) {
      throw new Error('PRINCIPAL_DISABLED');
    }
  }
  const capability = options.capability ?? 'chat';
  const offerScope =
    capability === 'embedding' || capability === 'rerank'
      ? '&include_rag=1'
      : capability === 'chat'
        ? ''
        : '&include_media=1';
  const query =
    '/resolve?subject=' +
    encodeURIComponent(subject) +
    offerScope +
    (options.agentModel ? '&agent_model=' + encodeURIComponent(options.agentModel) : '');
  const r = await c.fetch(c.bridgeURL + query, {
    headers: { Authorization: 'Bearer ' + (await machineToken(c)) },
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) {
    if (options.agentModel && r.status === 403) throw new Error('MODEL_NOT_ASSIGNED');
    throw new Error('MANAGED_ENTITLEMENT_UNAVAILABLE');
  }
  const result = (await r.json()) as {
    subject: string;
    issuer: string;
    key: string;
    offers: ManagedOffer[];
    agent_grant?: string;
    agent_offer?: ManagedOffer;
  };
  if (result.subject !== subject || result.issuer !== expectedIssuer || !result.key) {
    throw new Error('MANAGED_SUBJECT_MISMATCH');
  }
  return result;
}

async function backfillDynamicTokenConfig(
  user: ManagedUser,
  endpoint: string,
  offers: ManagedOffer[],
): Promise<void> {
  const dynamicTokenConfig: EndpointTokenConfig = {};
  for (const offer of offers) {
    const ctx = Number(offer.context_length);
    if (Number.isFinite(ctx) && ctx >= 4096) {
      dynamicTokenConfig[offer.id] = {
        prompt: 0,
        completion: 0,
        context: Math.floor(ctx),
      };
    }
  }
  if (Object.keys(dynamicTokenConfig).length === 0) return;
  try {
    const normalized = normalizeEndpointName(endpoint) || endpoint;
    const tenantScope = typeof user.tenantId === 'string' ? user.tenantId.trim() : '';
    const cache = tokenConfigCache();
    const keys = new Set<string>([normalized, endpoint]);
    if (tenantScope) {
      keys.add(getScopedTokenConfigKey('tenant', [tenantScope, normalized]));
      keys.add(getScopedTokenConfigKey('tenant', [tenantScope, endpoint]));
    }
    await Promise.all(
      [...keys].map(async (k) => {
        const existing = ((await cache.get(k)) as EndpointTokenConfig | undefined) ?? {};
        await cache.set(k, { ...existing, ...dynamicTokenConfig });
      }),
    );
  } catch {
    // Cache backfill is best-effort; initializeCustom still applies a safe fallback.
  }
}

export async function resolveManagedCredential(
  user: ManagedUser | undefined,
  endpoint: string,
  model?: unknown,
  c: GatewayDeps | null = gatewayConfig(),
  capability = 'chat',
  options: { agentModel?: string; matchProvider?: boolean; rerankFallbackModel?: string } = {},
): Promise<{ key: string; models: string[]; baseURL: string; agentGrant?: string } | null> {
  if (!c) return null;
  if (!endpoint || endpoint === 'agents' || endpoint === 'assistants' || endpoint === 'azureAssistants' || !user) {
    throw new Error('MANAGED_ENDPOINT_REQUIRED');
  }
  const result = await fetchResolvedPrincipal(user, c, {
    capability,
    agentModel: options.agentModel,
  });
  const baseURL = gatewayInferenceBaseURL(c);

  if (options.agentModel) {
    const offer = result.agent_offer;
    if (!result.agent_grant || !offer) {
      throw new Error('MODEL_NOT_ASSIGNED');
    }
    const offerProvider = offer.provider?.trim() || c.endpoint || DEFAULT_MANAGED_GATEWAY_ENDPOINT;
    if (options.matchProvider !== false && offerProvider !== endpoint) {
      throw new Error('MANAGED_ENDPOINT_REQUIRED');
    }
    await backfillDynamicTokenConfig(user, endpoint, [offer]);
    return {
      key: result.key,
      models: [offer.id],
      baseURL,
      agentGrant: result.agent_grant,
    };
  }

  const capOffers = result.offers.filter(
    (x) =>
      (capability === 'chat' && !x.capabilities) ||
      x.capabilities?.includes(capability) ||
      (capability === 'embedding' && x.capabilities?.includes('embeddings')),
  );
  const matchProvider = options.matchProvider !== false && capability === 'chat';
  const relevantOffers = matchProvider
    ? capOffers.filter(
        (x) => (x.provider?.trim() || c.endpoint || DEFAULT_MANAGED_GATEWAY_ENDPOINT) === endpoint,
      )
    : capOffers;
  if (matchProvider && relevantOffers.length === 0 && endpoint !== c.endpoint) {
    throw new Error('MANAGED_ENDPOINT_REQUIRED');
  }
  const models = relevantOffers.map((x) => x.id);
  if (model != null && (typeof model !== 'string' || !models.includes(model))) {
    throw new Error('MODEL_NOT_ASSIGNED');
  }

  await backfillDynamicTokenConfig(user, endpoint, relevantOffers);
  if (
    capability === 'rerank' &&
    options.rerankFallbackModel &&
    relevantOffers[0]?.source !== 'media-executor'
  ) {
    return {
      key: result.key,
      models: models.filter((id) => id === options.rerankFallbackModel),
      baseURL,
    };
  }
  return { key: result.key, models, baseURL };
}

export async function managedCatalogOffers(c: GatewayDeps): Promise<ManagedOffer[]> {
  const r = await c.fetch(c.bridgeURL + '/offers', {
    headers: { Authorization: 'Bearer ' + (await machineToken(c)) },
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error('MANAGED_CATALOG_UNAVAILABLE');
  const payload = (await r.json()) as { offers?: ManagedOffer[] };
  return Array.isArray(payload.offers) ? payload.offers : [];
}

function groupChatOffersByProvider(
  offers: ManagedOffer[],
  fallbackProvider: string,
): Record<string, string[]> {
  const grouped: Record<string, string[]> = {};
  for (const offer of offers) {
    const isChat = !offer.capabilities || offer.capabilities.includes('chat');
    if (!isChat || !offer.id) continue;
    const provider = offer.provider?.trim() || fallbackProvider || DEFAULT_MANAGED_GATEWAY_ENDPOINT;
    if (!grouped[provider]) grouped[provider] = [];
    if (!grouped[provider].includes(offer.id)) {
      grouped[provider].push(offer.id);
    }
  }
  return grouped;
}

export async function managedModelCatalog(
  user: ManagedUser | undefined,
  options: { includeAllForAdmin?: boolean; config?: GatewayDeps | null } = {},
): Promise<Record<string, string[]> | null> {
  const c: GatewayDeps | null = options.config !== undefined ? options.config : gatewayConfig();
  if (!c) return null;
  if (!user) return {};
  if (options.includeAllForAdmin && user.role === 'ADMIN') {
    const offers = await managedCatalogOffers(c);
    return groupChatOffersByProvider(offers, c.endpoint);
  }
  const resolved = await fetchResolvedPrincipal(user, c, { capability: 'chat' });
  return groupChatOffersByProvider(resolved.offers, c.endpoint);
}

export async function validateManagedAgentModelSelection(
  user: ManagedUser | undefined,
  provider: unknown,
  model: unknown,
): Promise<boolean> {
  const c = gatewayConfig();
  if (!c) return true;
  if (typeof provider !== 'string' || !provider.trim() || typeof model !== 'string' || !model.trim()) {
    return false;
  }
  const catalog = await managedModelCatalog(user, {
    includeAllForAdmin: user?.role === 'ADMIN',
  });
  return Boolean(catalog?.[provider.trim()]?.includes(model.trim()));
}

export async function requireManagedEndpoint(
  user: ManagedUser | undefined,
  endpoint: string,
): Promise<void> {
  const c: GatewayDeps | null = gatewayConfig();
  if (c && (!endpoint || endpoint === 'agents' || endpoint === 'assistants' || endpoint === 'azureAssistants'))
    throw new Error('MANAGED_ENDPOINT_REQUIRED');
  void user;
}
interface BridgeUser {
  _id?: { toString(): string };
  id?: string;
  name?: string;
  email?: string;
  role?: string;
  provider?: string;
  openidId?: string;
  openidIssuer?: string;
  tenantId?: string;
}
interface BridgeDependencies {
  getRole?: (
    name: string,
  ) => Promise<{ permissions?: Record<string, Record<string, boolean>> } | null>;
  operationalEvents?: (after: number, limit: number) => Promise<GovernanceFeed>;
  manageUser?: (body: unknown) => Promise<{ id: string; subject?: string; active: boolean }>;
  findUsers: (
    filter: object,
    projection: string,
    options: { limit: number },
  ) => Promise<BridgeUser[]>;
  getUserById: (id: string) => Promise<BridgeUser | null>;
  grantCapability: (input: {
    principalType: 'user';
    principalId: string;
    capability: string;
    tenantId?: string;
  }) => Promise<unknown>;
  recordAuditEntry: (
    input: RecordAuditEntryInput,
    options?: RecordAuditEntryOptions,
  ) => Promise<unknown>;
  delegationSecret?: string;
  consumeDelegationJti?: (jtiKey: string, ttlSeconds: number) => Promise<boolean> | boolean;
  mintScopedEmbeddingToken?: (input: {
    userId: string;
    model: string;
    capability: 'embedding' | 'rerank';
    key: string;
    ttlSeconds: number;
  }) => Promise<string> | string;
}
export function createGatewayBridge(
  deps: BridgeDependencies,
): (req: Request, res: Response) => Promise<void> {
  const consumedDelegationJtis = new Map<string, number>();

  const consumeDelegationJti = async (jtiKey: string, ttlSeconds: number): Promise<boolean> => {
    if (deps.consumeDelegationJti) {
      return Boolean(await deps.consumeDelegationJti(jtiKey, ttlSeconds));
    }
    const nowMs = Date.now();
    for (const [key, expiresAtMs] of consumedDelegationJtis.entries()) {
      if (expiresAtMs <= nowMs) {
        consumedDelegationJtis.delete(key);
      }
    }
    if (consumedDelegationJtis.has(jtiKey)) {
      return false;
    }
    consumedDelegationJtis.set(jtiKey, nowMs + ttlSeconds * 1000);
    return true;
  };

  return async (req: Request, res: Response) => {
    const c: GatewayDeps | null = gatewayConfig();
    if (!c) {
      res.status(404).json({ code: 'GATEWAY_DISABLED' });
      return;
    }
    try {
      const token = extractBearerToken(req.headers.authorization);
      if (!token) {
        res.status(401).json({ code: 'BRIDGE_AUTH_REQUIRED' });
        return;
      }
      const identity = await verifyOidcAccessToken(token, {
        issuer: c.issuer,
        audience: c.audience,
      }).catch(() => null);
      if (!identity) {
        res.status(401).json({ code: 'BRIDGE_AUTH_REQUIRED' });
        return;
      }
      const roles = (identity.realm_access as { roles?: string[] } | undefined)?.roles ?? [];
      if (req.method === 'GET' && req.path === '/feature-schema' && roles.includes('bp:lc-read')) {
        res.json({ version: 1, families: nativeFeatureContract() });
        return;
      }
      if (
        req.method === 'GET' &&
        req.path === '/features' &&
        roles.includes('bp:lc-read') &&
        deps.getRole
      ) {
        const id = String(req.query.user_id ?? '');
        if (!/^[a-f0-9]{24}$/i.test(id)) {
          res.status(422).json({ code: 'USER_ID_REQUIRED' });
          return;
        }
        const user = await deps.getUserById(id);
        if (!user) {
          res.status(404).json({ code: 'USER_NOT_FOUND' });
          return;
        }
        const role = await deps.getRole(user.role ?? 'USER');
        const permissions = managedRoleProjection(
          role ?? { permissions: {} },
          user as BridgeUser & { governancePermissions?: Record<string, Record<string, boolean>> },
          true,
        ).permissions;
        res.json({ version: 1, role: user.role, permissions });
        return;
      }
      if (req.method === 'GET' && req.path === '/capabilities' && roles.includes('bp:lc-read')) {
        res.json({
          version: 1,
          managed_users: true,
          native_admin: true,
          resources: true,
          operational_events: !!deps.operationalEvents,
        });
        return;
      }
      if (
        req.method === 'GET' &&
        req.path === '/events' &&
        roles.includes('bp:lc-read') &&
        deps.operationalEvents
      ) {
        const after = Number(req.query.after ?? 0),
          limit = Number(req.query.limit ?? 200);
        if (
          !Number.isSafeInteger(after) ||
          after < 0 ||
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > 500
        ) {
          res.status(422).json({ code: 'INVALID_EVENT_CURSOR' });
          return;
        }
        res.json(await deps.operationalEvents(after, limit));
        return;
      }

      if (
        req.method === 'GET' &&
        req.path === '/embedding-credential' &&
        roles.includes('bp:resolve') &&
        identity.azp === 'bpbatam-rag-service'
      ) {
        const rawDelegation = req.headers['x-embedding-delegation'];
        if (typeof rawDelegation !== 'string' || !rawDelegation.trim()) {
          res.status(403).json({ code: 'SUBJECT_NOT_DELEGATED' });
          return;
        }
        const claims = verifyEmbeddingDelegationToken(rawDelegation.trim(), {
          secret: deps.delegationSecret,
        });
        if (!claims) {
          res.status(403).json({ code: 'DELEGATION_INVALID' });
          return;
        }
        const id = claims.sub;
        if (!/^[a-f0-9]{24}$/i.test(id)) {
          res.status(422).json({ code: 'USER_ID_REQUIRED' });
          return;
        }
        const requestedUserId = req.query.user_id !== undefined ? String(req.query.user_id) : '';
        if (requestedUserId && requestedUserId !== id) {
          res.status(403).json({ code: 'DELEGATION_SUBJECT_MISMATCH' });
          return;
        }
        const capability = req.query.capability ?? 'embedding';
        const requestedModel = capability === 'rerank' ? req.query.model : undefined;
        if (
          (capability !== 'embedding' && capability !== 'rerank') ||
          (requestedModel !== undefined && (typeof requestedModel !== 'string' || !requestedModel))
        ) {
          res.status(422).json({ code: 'INVALID_RAG_MODEL_REQUEST' });
          return;
        }
        const remainingTtl = Math.max(1, claims.exp - Math.floor(Date.now() / 1000));
        if (!(await consumeDelegationJti(`${claims.jti}:${capability}`, remainingTtl))) {
          res.status(403).json({ code: 'DELEGATION_REPLAYED' });
          return;
        }
        const person = await deps.getUserById(id);
        if (!person || (person as ManagedUser).governanceDisabled) {
          res.status(403).json({ code: 'PRINCIPAL_UNAVAILABLE' });
          return;
        }
        const credential = await resolveManagedCredential(person, c.endpoint, undefined, c, capability, {
          rerankFallbackModel: requestedModel,
        });
        const model = credential?.models[0];
        if (!credential || !model) {
          res.status(403).json({
            code: capability === 'embedding' ? 'EMBEDDING_NOT_ASSIGNED' : 'RERANK_NOT_ASSIGNED',
          });
          return;
        }
        await deps.recordAuditEntry({
          action: 'user.updated',
          outcome: 'success',
          severity: 'info',
          actor: {
            type: 'service',
            id: String(identity.sub ?? ''),
            name: String(identity.azp ?? 'bpbatam-rag-service'),
          },
          target: { type: 'user', id },
          metadata: {
            operation: 'embedding-credential',
            capability,
            jti: claims.jti,
          },
        });
        res.setHeader?.('Cache-Control', 'no-store');
        if (deps.mintScopedEmbeddingToken) {
          const scopedToken = await deps.mintScopedEmbeddingToken({
            userId: id,
            model,
            capability,
            key: credential.key,
            ttlSeconds: remainingTtl,
          });
          res.json({
            baseURL: credential.baseURL,
            token: scopedToken,
            key: scopedToken,
            model,
            expiresAt: claims.exp,
          });
          return;
        }
        res.json({ baseURL: credential.baseURL, key: credential.key, model, expiresAt: claims.exp });
        return;
      }

      if (
        req.method === 'POST' &&
        req.path === '/users' &&
        roles.includes('bp:lc-users') &&
        deps.manageUser
      ) {
        const pending = {
          action: 'user.updated' as const,
          outcome: 'pending' as const,
          severity: 'warning' as const,
          actor: {
            type: 'service' as const,
            id: identity.sub,
            name: String(identity.azp ?? 'control-plane-service'),
          },
          target: {
            type: 'user',
            id: typeof req.body?.userId === 'string' ? req.body.userId : undefined,
          },
          metadata: {
            operation: 'managed-identity-lifecycle',
            phase: 'authorized-command',
            commandId: String(req.headers['x-command-id'] ?? ''),
          },
        };
        await deps.recordAuditEntry(pending, { failClosed: true });
        const result = await deps.manageUser(req.body);
        await deps.recordAuditEntry(
          {
            ...pending,
            outcome: 'success',
            target: { type: 'user', id: result.id },
            metadata: {
              operation: 'managed-identity-lifecycle',
              phase: 'completed',
              commandId: String(req.headers['x-command-id'] ?? ''),
            },
          },
          { failClosed: true },
        );
        res.json(result);
        return;
      }
      if (req.method === 'GET' && req.path === '/users' && roles.includes('bp:lc-read')) {
        const { subject, issuer } = req.query;
        const identityLookup = subject !== undefined || issuer !== undefined;
        if (
          identityLookup &&
          (typeof subject !== 'string' || !subject.trim() || subject.length > 255 ||
            typeof issuer !== 'string' || !issuer.trim() || issuer.length > 2048)
        ) {
          res.status(422).json({ code: 'INVALID_IDENTITY_LOOKUP' });
          return;
        }
        const users = await deps.findUsers(
          identityLookup ? { openidId: subject, openidIssuer: issuer } : {},
          '_id name email role provider openidId openidIssuer',
          { limit: identityLookup ? 2 : 200 },
        );
        res.json({
          users: users.map((u) => ({
            id: u.id ?? u._id?.toString(),
            name: u.name,
            email: u.email,
            role: u.role,
            provider: u.provider,
            subject: u.openidId,
            issuer: u.openidIssuer,
          })),
        });
        return;
      }
      if (req.method === 'POST' && req.path === '/grants' && roles.includes('bp:lc-write')) {
        const body = req.body as { userId?: unknown; capability?: unknown };
        const cap = body.capability;
        const allowed = ['read:users', 'read:groups', 'read:roles', 'read:configs:interface'];
        if (
          typeof body.userId !== 'string' ||
          !/^[a-f0-9]{24}$/i.test(body.userId) ||
          typeof cap !== 'string' ||
          !allowed.includes(cap)
        ) {
          res.status(400).json({ code: 'INVALID_DELEGATED_GRANT' });
          return;
        }
        const user = await deps.getUserById(body.userId);
        if (!user) {
          res.status(404).json({ code: 'USER_NOT_FOUND' });
          return;
        }
        // Audit precedes grant; failure must not produce an unaudited elevation.
        await deps.recordAuditEntry(
          {
            action: 'grant.assigned',
            outcome: 'success',
            severity: 'warning',
            actor: { type: 'service', id: identity.sub, name: identity.azp ?? 'gateway-service' },
            target: { type: 'user', id: body.userId },
            metadata: { capability: cap, phase: 'authorized-command' },
            tenantId: user.tenantId,
          },
          { failClosed: true },
        );
        await deps.grantCapability({
          principalType: 'user',
          principalId: body.userId,
          capability: cap,
          tenantId: user.tenantId,
        });
        res.status(201).json({ granted: true });
        return;
      }
      res.status(403).json({ code: 'BRIDGE_SCOPE_DENIED' });
    } catch (error) {
      if (error instanceof ManagedUserError) {
        res.status(error.status).json({ code: error.code });
        return;
      }
      res.status(503).json({ code: 'BRIDGE_DEPENDENCY_UNAVAILABLE' });
    }
  };
}

export async function combineManagedModels(
  user: ManagedUser | undefined,
  defaults: Record<string, string[]>,
  custom: Record<string, string[]>,
  options: { includeAllForAdmin?: boolean } = {},
): Promise<Record<string, string[]>> {
  return (await managedModelCatalog(user, options)) ?? { ...defaults, ...custom };
}

export async function isManagedRefreshSessionValid(
  user: ManagedUser,
  session: { identitySessionId?: string },
): Promise<boolean> {
  return !!(await validateManagedJwtUser(user, { identitySessionId: session.identitySessionId }));
}

export {
  createGovernanceDelegation,
  managedAdminGate,
  governanceBanGate,
  managedRoleMutationGate,
  isVerifiedGovernanceRequest,
  withGovernanceAuthentication,
  governanceIdentity,
  runGovernanceOwner,
} from './delegation';

export interface ManagedMediaConfiguration {
  apiKey: string;
  baseURL: string;
  model: string;
  url: string;
  voices: string[];
  allowedAddresses: string[];
}
export async function managedMediaConfig(
  user: ManagedUser | undefined,
  capability: 'tts' | 'transcribe' | 'image',
): Promise<ManagedMediaConfiguration | null> {
  const c = gatewayConfig();
  if (!c) return null;
  const credential = await resolveManagedCredential(user, c.endpoint, undefined, c, capability);
  if (!credential || !credential.models.length) throw new Error('MEDIA_MODEL_NOT_ASSIGNED');
  return {
    apiKey: credential.key,
    baseURL: credential.baseURL,
    model: credential.models[0],
    url:
      credential.baseURL +
      { tts: '/audio/speech', transcribe: '/audio/transcriptions', image: '/images/generations' }[
        capability
      ],
    voices: ['default', 'F1'],
    allowedAddresses: [new URL(credential.baseURL).host],
  };
}

export { createGovernanceResources } from './resources';

export { createGovernanceErasure, requiresSelfServiceErasure } from './erasure';

export { managedRoleProjection } from './permissions';

export { createGovernanceMutationJournal, createGovernanceJournalHandler } from './journal';

export {
  createGovernanceDispatcher,
  createGovernanceResourceInvalidator,
  explicitExpansionHandler,
  localIdentityDiscoveryOptions,
} from './wiring';

export async function managedSpeechSchema<T>(
  legacy: T,
  user: ManagedUser | undefined,
  capability: 'tts' | 'transcribe',
): Promise<T | { openai: ManagedMediaConfiguration; allowedAddresses: string[] }> {
  const governed = await managedMediaConfig(user, capability);
  return governed ? { openai: governed, allowedAddresses: governed.allowedAddresses } : legacy;
}

export async function managedSpeechConfiguration(
  legacy: AppConfig,
  user: ManagedUser | undefined,
): Promise<AppConfig> {
  const tts = await managedSpeechSchema(legacy?.speech?.tts, user, 'tts');
  return {
    ...legacy,
    speech: { ...legacy?.speech, tts },
  } as AppConfig;
}

export async function managedImageConfiguration<T extends { apiKey?: string; baseURL?: string }>(
  user: ManagedUser | undefined,
  imageModel: string,
  baseURL: string | undefined,
  closureConfig: T,
): Promise<{
  selectedModel: string;
  destination: string | undefined;
  apiKey: string | undefined;
  clientConfig: T;
}> {
  const governed = await managedMediaConfig(user, 'image');
  return {
    selectedModel: governed?.model ?? imageModel,
    destination: governed?.baseURL ?? baseURL,
    apiKey: governed?.apiKey ?? closureConfig.apiKey,
    clientConfig: governed
      ? { ...closureConfig, apiKey: governed.apiKey, baseURL: governed.baseURL }
      : closureConfig,
  };
}

export { createGovernanceGrantAuthority } from './delegation';
