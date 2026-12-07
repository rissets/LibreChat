import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

export const AGENT_TRIGGER_SCOPE = 'agent_trigger';
export const EMBEDDING_DELEGATION_SCOPE = 'embedding_delegation';
export const EMBEDDING_DELEGATION_ISSUER = 'bpchat';
export const EMBEDDING_DELEGATION_AUDIENCE = 'bpbatam-rag-service';
export const EMBEDDING_DELEGATION_MAX_TTL_SECONDS = 60;

type AgentTriggerRequest = {
  headers?: Record<string, string | string[] | undefined>;
  _isAgentTrigger?: boolean;
};

export interface EmbeddingDelegationClaims {
  sub: string;
  jti: string;
  iat: number;
  exp: number;
}

export const resolveEmbeddingDelegationSecret = (override?: string): string | undefined => {
  const secret = override ?? process.env.BPBATAM_RAG_DELEGATION_SECRET ?? process.env.JWT_SECRET;
  return typeof secret === 'string' && secret.trim().length > 0 ? secret : undefined;
};

/**
 * Mint a short-lived signed delegation token binding RAG credential resolution
 * to one active request subject instead of allowing arbitrary subject lookup.
 */
export const createEmbeddingDelegationToken = (
  userId: string,
  options?: { ttlSeconds?: number; secret?: string },
): string => {
  const secret = resolveEmbeddingDelegationSecret(options?.secret);
  if (!secret) {
    throw new Error('EMBEDDING_DELEGATION_SECRET_REQUIRED');
  }
  const ttlSeconds = options?.ttlSeconds ?? EMBEDDING_DELEGATION_MAX_TTL_SECONDS;
  if (
    !Number.isInteger(ttlSeconds) ||
    ttlSeconds < 1 ||
    ttlSeconds > EMBEDDING_DELEGATION_MAX_TTL_SECONDS
  ) {
    throw new Error('INVALID_DELEGATION_TTL');
  }
  return jwt.sign(
    {
      sub: userId,
      scope: EMBEDDING_DELEGATION_SCOPE,
      jti: crypto.randomUUID(),
    },
    secret,
    {
      issuer: EMBEDDING_DELEGATION_ISSUER,
      audience: EMBEDDING_DELEGATION_AUDIENCE,
      expiresIn: ttlSeconds,
      algorithm: 'HS256',
    },
  );
};

export const verifyEmbeddingDelegationToken = (
  token: string,
  options?: { secret?: string },
): EmbeddingDelegationClaims | null => {
  if (typeof token !== 'string' || token.trim().length === 0) {
    return null;
  }
  const secret = resolveEmbeddingDelegationSecret(options?.secret);
  if (!secret) {
    return null;
  }
  try {
    const payload = jwt.verify(token, secret, {
      algorithms: ['HS256'],
      issuer: EMBEDDING_DELEGATION_ISSUER,
      audience: EMBEDDING_DELEGATION_AUDIENCE,
    });
    if (typeof payload !== 'object' || payload === null) {
      return null;
    }
    const { sub, scope, jti, iat, exp } = payload as Record<string, unknown>;
    if (
      scope !== EMBEDDING_DELEGATION_SCOPE ||
      typeof sub !== 'string' ||
      sub.length === 0 ||
      typeof jti !== 'string' ||
      jti.length === 0 ||
      typeof iat !== 'number' ||
      typeof exp !== 'number' ||
      exp <= iat ||
      exp - iat > EMBEDDING_DELEGATION_MAX_TTL_SECONDS
    ) {
      return null;
    }
    return { sub, jti, iat, exp };
  } catch {
    return null;
  }
};

/**
 * Generate a short-lived JWT token.
 * @param {String} userId - The ID of the user.
 * @param {String} [expireIn='5m'] - The expiration time for the token.
 * @returns {String} - The generated JWT token.
 */
export const generateShortLivedToken = (userId: string, expireIn: string = '5m'): string => {
  return jwt.sign({ id: userId }, process.env.JWT_SECRET!, {
    expiresIn: expireIn,
    algorithm: 'HS256',
  });
};

export const resolveRagSigningSecret = (override?: string): string | undefined => {
  const secret = override ?? process.env.RAG_JWT_SECRET ?? process.env.JWT_SECRET;
  return typeof secret === 'string' && secret.trim().length > 0 ? secret.trim() : undefined;
};

/** Server-to-RAG workload identity; browser tokens cannot act as embedding workloads. */
export const generateRagToken = (userId: string, entities?: string[]): string => {
  const signingSecret = resolveRagSigningSecret();
  if (!signingSecret) {
    throw new Error('RAG_JWT_SECRET_REQUIRED');
  }
  const payload: Record<string, unknown> = { id: userId, scope: 'rag_workload' };
  const delegationSecret = resolveEmbeddingDelegationSecret();
  if (delegationSecret) {
    payload.delegation = createEmbeddingDelegationToken(userId, { secret: delegationSecret });
  }
  if (Array.isArray(entities) && entities.length > 0) {
    payload.entities = entities.filter((entity): entity is string => typeof entity === 'string' && entity.length > 0);
  }
  return jwt.sign(payload, signingSecret, {
    audience: 'librechat-rag',
    expiresIn: '60s',
    algorithm: 'HS256',
  });
};

/** Mint the server-only identity used by durable agent trigger admission. */
export const generateAgentTriggerToken = (userId: string, expireIn: string = '60s'): string => {
  return jwt.sign({ id: userId, scope: AGENT_TRIGGER_SCOPE }, process.env.JWT_SECRET!, {
    expiresIn: expireIn,
    algorithm: 'HS256',
  });
};

/** Verify the signed trigger scope together with its explicit transport marker. */
export const isAgentTriggerRequest = (req?: AgentTriggerRequest): boolean => {
  if (req?.headers?.['x-lc-agent-trigger'] !== '1') {
    return false;
  }
  const auth = req.headers.authorization;
  const token = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : undefined;
  if (token == null) {
    return false;
  }
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET!, { algorithms: ['HS256'] });
    return typeof payload === 'object' && payload.scope === AGENT_TRIGGER_SCOPE;
  } catch {
    return false;
  }
};

/** Skip the shared loopback IP bucket while retaining per-user and concurrency limits. */
export const exemptAgentTriggerFromIpLimiter = (req?: AgentTriggerRequest): boolean =>
  typeof req?._isAgentTrigger === 'boolean' ? req._isAgentTrigger : isAgentTriggerRequest(req);
