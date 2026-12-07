import net from 'node:net';
import type { Request } from 'express';

function normalizeIp(ip: string): string {
  const trimmed = ip.trim();
  return trimmed.toLowerCase().startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
}

function ipv4ToInt(ip: string): number | null {
  if (net.isIPv4(ip) === false) {
    return null;
  }
  const parts = ip.split('.').map(Number);
  return (((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0);
}

function isIpAllowlisted(ip: string, rawList: string | undefined): boolean {
  if (!rawList) {
    return false;
  }
  const normalized = normalizeIp(ip);
  const ipInt = ipv4ToInt(normalized);
  for (const entry of rawList.split(',')) {
    const token = entry.trim();
    if (!token) {
      continue;
    }
    if (token.includes('/')) {
      const [network, prefixStr] = token.split('/');
      const prefix = Number(prefixStr);
      const netInt = ipv4ToInt(normalizeIp(network));
      if (ipInt !== null && netInt !== null && Number.isInteger(prefix) && prefix >= 0 && prefix <= 32) {
        const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
        if ((ipInt & mask) === (netInt & mask)) {
          return true;
        }
      }
      continue;
    }
    if (normalizeIp(token).toLowerCase() === normalized.toLowerCase()) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true when the request's resolved IP matches `BAN_IP_ALLOWLIST`
 * (comma-separated IPs or IPv4 CIDRs), exempting it from ban enforcement & recording.
 */
export function isBanAllowlisted(req: Pick<Request, 'ip'>): boolean {
  return Boolean(req?.ip && isIpAllowlisted(req.ip, process.env.BAN_IP_ALLOWLIST));
}

/**
 * Returns the IP key to scope a ban, or `undefined` when bans should be user-scoped only:
 * - router-verified agent trigger requests (shared loopback transport)
 * - `BAN_IP_ENABLED=false` (recommended behind corporate NAT/VPN/reverse proxies)
 * - source IP matches `BAN_IP_ALLOWLIST` (comma-separated IPs or IPv4 CIDRs)
 */
export function getBanIp(
  req: Pick<Request, 'ip'> & { _isAgentTrigger?: boolean },
): string | undefined {
  if (req._isAgentTrigger === true || !req.ip) {
    return undefined;
  }
  const ipBanEnabled = process.env.BAN_IP_ENABLED;
  if (ipBanEnabled !== undefined && ipBanEnabled.trim().toLowerCase() === 'false') {
    return undefined;
  }
  if (isIpAllowlisted(req.ip, process.env.BAN_IP_ALLOWLIST)) {
    return undefined;
  }
  return req.ip;
}
