import { getBanIp, isBanAllowlisted } from './ban';

describe('getBanIp', () => {
  const originalBanIpEnabled = process.env.BAN_IP_ENABLED;
  const originalBanIpAllowlist = process.env.BAN_IP_ALLOWLIST;

  afterEach(() => {
    if (originalBanIpEnabled === undefined) {
      delete process.env.BAN_IP_ENABLED;
    } else {
      process.env.BAN_IP_ENABLED = originalBanIpEnabled;
    }
    if (originalBanIpAllowlist === undefined) {
      delete process.env.BAN_IP_ALLOWLIST;
    } else {
      process.env.BAN_IP_ALLOWLIST = originalBanIpAllowlist;
    }
  });

  it.each(['127.0.0.1', '::1', '::ffff:127.0.0.1'])(
    'excludes the shared address %s only for verified trigger requests',
    (ip) => {
      const req = { ip, _isAgentTrigger: true };

      expect(getBanIp(req)).toBeUndefined();
      expect(req.ip).toBe(ip);
      expect(getBanIp({ ip, _isAgentTrigger: false })).toBe(ip);
      expect(getBanIp({ ip })).toBe(ip);
    },
  );

  it('does not trust a trigger transport header without a verified identity', () => {
    const req = { ip: '127.0.0.1', headers: { 'x-lc-agent-trigger': '1' } };

    expect(getBanIp(req)).toBe(req.ip);
  });

  it('preserves a missing IP address', () => {
    expect(getBanIp({ ip: undefined })).toBeUndefined();
  });

  it('disables IP-scoped bans when BAN_IP_ENABLED=false', () => {
    process.env.BAN_IP_ENABLED = 'false';

    expect(getBanIp({ ip: '192.168.1.50' })).toBeUndefined();
    expect(getBanIp({ ip: '::1' })).toBeUndefined();
  });

  it('exempts exact IPs, IPv4-mapped IPv6, and IPv4 CIDRs in BAN_IP_ALLOWLIST', () => {
    process.env.BAN_IP_ALLOWLIST = '172.16.7.2, 192.168.201.0/24, ::1';

    expect(getBanIp({ ip: '172.16.7.2' })).toBeUndefined();
    expect(getBanIp({ ip: '::ffff:172.16.7.2' })).toBeUndefined();
    expect(getBanIp({ ip: '192.168.201.24' })).toBeUndefined();
    expect(getBanIp({ ip: '::ffff:192.168.201.99' })).toBeUndefined();
    expect(getBanIp({ ip: '::1' })).toBeUndefined();
    expect(getBanIp({ ip: '10.20.30.40' })).toBe('10.20.30.40');
    expect(isBanAllowlisted({ ip: '172.16.7.2' })).toBe(true);
    expect(isBanAllowlisted({ ip: '::ffff:172.16.7.2' })).toBe(true);
    expect(isBanAllowlisted({ ip: '10.20.30.40' })).toBe(false);
  });
});
