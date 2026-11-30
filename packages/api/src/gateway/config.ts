export interface GatewayDeps {
  fetch: typeof fetch;
  issuer: string;
  bridgeURL: string;
  clientId: string;
  clientSecret: string;
  endpoint: string;
  audience: string;
  publicAPIURL?: string;
  meetingURL?: string;
  tenantId?: string;
}
export const DEFAULT_MANAGED_GATEWAY_ENDPOINT = 'LiteLLM';

/** Deployment trust/credential configuration cannot be overridden by a user's config profile. */
export function gatewayConfig(): GatewayDeps | null {
  const configuredEndpoint = process.env.BPBATAM_GATEWAY_ENDPOINT?.trim();
  const enabled = process.env.BPBATAM_GATEWAY_ENABLED?.trim().toLowerCase() === 'true';
  if (!configuredEndpoint && !enabled) return null;
  const endpoint = configuredEndpoint || DEFAULT_MANAGED_GATEWAY_ENDPOINT;
  const {
    OPENID_ISSUER: issuer,
    BPBATAM_BRIDGE_URL: bridgeURL,
    BPBATAM_LC_CLIENT_ID: clientId,
    BPBATAM_LC_CLIENT_SECRET: clientSecret,
  } = process.env;
  if (!issuer || !bridgeURL || !clientId || !clientSecret)
    throw new Error('GATEWAY_CONFIGURATION_REQUIRED');
  return {
    fetch,
    issuer,
    bridgeURL,
    clientId,
    clientSecret,
    endpoint,
    audience: process.env.BPBATAM_SERVICE_AUDIENCE ?? 'bpbatam-gateway',
    publicAPIURL: process.env.BPBATAM_PUBLIC_API_URL,
    meetingURL: process.env.BPBATAM_MEETING_URL,
    tenantId: process.env.BPBATAM_TENANT_ID ?? 'bp-batam',
  };
}

export function gatewayInferenceBaseURL(c: Pick<GatewayDeps, 'bridgeURL'>): string {
  const destination = new URL(c.bridgeURL);
  const prefix = destination.pathname.replace(/\/api\/bpbatam\/?$/, '');
  destination.pathname = prefix ? `${prefix}/api/v1` : '/v1';
  destination.search = '';
  destination.hash = '';
  return destination.toString().replace(/\/$/, '');
}
