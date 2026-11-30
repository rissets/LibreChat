import {
  remainingPercentage,
  formatUsd,
  formatIdrFromUsd,
  formatWindowLabel,
  formatWindowReset,
} from './limits';

it('shows remaining capacity from 100 to zero and subtracts reservations through native available', () => {
  expect(remainingPercentage({ limit: '100', available: '100' })).toBe(100);
  expect(remainingPercentage({ limit: '100', available: '70' })).toBe(70);
  expect(remainingPercentage({ limit: '100', available: '0' })).toBe(0);
  expect(remainingPercentage({ limit: '100', available: '-1' })).toBe(0);
  expect(remainingPercentage({ limit: '0', available: '0' })).toBe(0);
});

it('prefers exact nano_usd fields when present for cost_based windows', () => {
  expect(
    remainingPercentage({
      limit: '2.000000',
      available: '1.500000',
      limit_nano_usd: 2_000_000_000,
      available_nano_usd: 1_967_772_464,
    }),
  ).toBeCloseTo(98.3886232, 4);
});

it('formats USD, IDR companion, window labels, and reset timestamps', () => {
  expect(formatUsd('24.803892')).toBe('$24.80');
  expect(formatUsd('0.0025')).toBe('$0.0025');
  expect(formatIdrFromUsd('2', 18255)).toBe('Rp 36.510');
  expect(formatWindowLabel({ window: '5h', duration_seconds: 18000 }, (k) => (k === 'com_gateway_5h' ? '5 jam' : k))).toBe('5 jam');
  expect(formatWindowLabel({ window: '2d', duration_seconds: 172800 }, (k) => k)).toBe('2d');
  expect(formatWindowReset('2026-11-27T14:16:31+07:00')).toBeTruthy();
  expect(formatWindowReset('invalid')).toBeNull();
});
