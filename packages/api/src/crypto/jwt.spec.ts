import jwt from 'jsonwebtoken';
import {
  AGENT_TRIGGER_SCOPE,
  createEmbeddingDelegationToken,
  generateAgentTriggerToken,
  generateRagToken,
  generateShortLivedToken,
  isAgentTriggerRequest,
  verifyEmbeddingDelegationToken,
} from './jwt';

function request(token: string, marker = true) {
  return {
    headers: {
      ...(marker && { 'x-lc-agent-trigger': '1' }),
      authorization: `Bearer ${token}`,
    },
  };
}

describe('agent trigger identity', () => {
  const original = process.env.JWT_SECRET;

  beforeAll(() => {
    process.env.JWT_SECRET = 'test-secret';
  });

  afterAll(() => {
    if (original == null) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = original;
    }
  });

  it('recognizes only a signed trigger scope with its transport marker', () => {
    const trigger = generateAgentTriggerToken('user-1');
    const ordinary = generateShortLivedToken('user-1');

    expect(isAgentTriggerRequest(request(trigger))).toBe(true);
    expect(isAgentTriggerRequest(request(trigger, false))).toBe(false);
    expect(isAgentTriggerRequest(request(ordinary))).toBe(false);
    expect(isAgentTriggerRequest(request('invalid'))).toBe(false);
  });

  it('uses the dedicated trigger scope without changing ordinary tokens', () => {
    const trigger = generateAgentTriggerToken('user-1');
    const payload = JSON.parse(Buffer.from(trigger.split('.')[1], 'base64url').toString()) as {
      id: string;
      scope: string;
    };

    expect(payload).toMatchObject({ id: 'user-1', scope: AGENT_TRIGGER_SCOPE });
    expect(generateShortLivedToken('user-1')).not.toBe(trigger);
  });
});

it('separates RAG workload tokens from browser and trigger tokens with a sixty second lifetime', () => {
  const old = process.env.JWT_SECRET;
  const oldDelegation = process.env.BPBATAM_RAG_DELEGATION_SECRET;
  process.env.JWT_SECRET = 'fixture';
  process.env.BPBATAM_RAG_DELEGATION_SECRET = 'delegation-only-secret';
  try {
    const payload = JSON.parse(
      Buffer.from(generateRagToken('user-1', ['agent-1']).split('.')[1], 'base64url').toString(),
    );
    expect(payload).toMatchObject({
      id: 'user-1',
      scope: 'rag_workload',
      aud: 'librechat-rag',
      entities: ['agent-1'],
    });
    expect(payload.exp - payload.iat).toBe(60);
    const delegationClaims = verifyEmbeddingDelegationToken(payload.delegation);
    expect(delegationClaims).toMatchObject({ sub: 'user-1' });
    expect(verifyEmbeddingDelegationToken(payload.delegation, { secret: 'fixture' })).toBeNull();
    expect(
      createEmbeddingDelegationToken('user-1', { secret: 'delegation-only-secret', ttlSeconds: 30 }),
    ).toBeTruthy();
  } finally {
    if (old) process.env.JWT_SECRET = old;
    else delete process.env.JWT_SECRET;
    if (oldDelegation) process.env.BPBATAM_RAG_DELEGATION_SECRET = oldDelegation;
    else delete process.env.BPBATAM_RAG_DELEGATION_SECRET;
  }
});

it('signs RAG workload tokens with dedicated RAG_JWT_SECRET distinct from JWT_SECRET (VA-06)', () => {
  const oldJwt = process.env.JWT_SECRET;
  const oldRag = process.env.RAG_JWT_SECRET;
  process.env.JWT_SECRET = 'bpchat-session-secret';
  process.env.RAG_JWT_SECRET = 'dedicated-rag-workload-secret';
  try {
    const ragToken = generateRagToken('user-va06');
    const verified = jwt.verify(ragToken, 'dedicated-rag-workload-secret', {
      algorithms: ['HS256'],
      audience: 'librechat-rag',
    }) as Record<string, unknown>;
    expect(verified).toMatchObject({ id: 'user-va06', scope: 'rag_workload' });
    expect(() => jwt.verify(ragToken, 'bpchat-session-secret', { algorithms: ['HS256'] })).toThrow();

    const sessionToken = generateShortLivedToken('user-va06');
    expect(() =>
      jwt.verify(sessionToken, 'dedicated-rag-workload-secret', { algorithms: ['HS256'] }),
    ).toThrow();
  } finally {
    if (oldJwt) process.env.JWT_SECRET = oldJwt;
    else delete process.env.JWT_SECRET;
    if (oldRag) process.env.RAG_JWT_SECRET = oldRag;
    else delete process.env.RAG_JWT_SECRET;
  }
});
