import { render, screen } from '@testing-library/react';
import type { GatewayAccount } from 'librechat-data-provider';
import GatewayUsage from '../GatewayUsage';

let mockAccount: GatewayAccount | undefined;

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('~/components/Gateway/TokenRequest', () => ({
  TokenRequestHistory: () => <div data-testid="token-request-history" />,
}));
jest.mock('~/data-provider/Gateway', () => ({
  ...jest.requireActual('~/data-provider/Gateway/limits'),
  useGatewayAccount: () => ({
    data: mockAccount,
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: jest.fn(),
  }),
}));

const baseAccount: GatewayAccount = {
  endpoint: 'HelloDigi',
  api_base_url: 'https://api.test/v1',
  billing_mode: 'cost_based',
  usd_idr_rate: 18255,
  wallet: {
    balance: '24.803892',
    reserved: '0.032228',
    available: '24.771664',
    balance_nano_usd: 24_803_892_000,
    reserved_nano_usd: 32_228_000,
    available_nano_usd: 24_771_664_000,
  },
  limits: {
    revision: 1,
    windows: [
      {
        window: '5h',
        duration_seconds: 18000,
        limit: '2.000000',
        used: '0.000000',
        reserved: '0.032228',
        available: '1.967772',
        limit_nano_usd: 2_000_000_000,
        used_nano_usd: 0,
        reserved_nano_usd: 32_228_000,
        available_nano_usd: 1_967_772_000,
        reset_at: '2026-11-27T14:16:31+07:00',
      },
    ],
  },
  totals: {
    requests: 10,
    tokens: 50000,
    settled: 9,
    uncertain: 0,
    pending: 1,
    cost_nano_usd: 207_857_152,
    cost_usd: '0.207857',
  },
  models: [
    {
      model: 'deepseek-v4.1-flash',
      requests: 9,
      tokens: 50000,
      cost_nano_usd: 207_857_152,
      cost_usd: '0.207857',
    },
  ],
  offers: [{ id: 'deepseek-v4.1-flash', capabilities: ['chat'] }],
};

afterEach(() => {
  mockAccount = undefined;
});

it('renders USD wallet, cost limits, and hides token request history in cost_based mode', () => {
  mockAccount = baseAccount;
  render(<GatewayUsage />);
  expect(screen.getByText('$24.80')).toBeInTheDocument();
  expect(screen.getByText('$24.77')).toBeInTheDocument();
  expect(screen.getByText('$0.00 / $2.00')).toBeInTheDocument();
  expect(screen.getByText(/com_gateway_cost_used/)).toBeInTheDocument();
  expect(screen.getAllByText('$0.21')).toHaveLength(2);
  expect(screen.queryByTestId('token-request-history')).not.toBeInTheDocument();
});

it('renders token wallet, token limits, and token request history in token_based mode', () => {
  mockAccount = {
    ...baseAccount,
    billing_mode: 'token_based',
    wallet: { balance: '9000000', reserved: '1000', available: '8999000' },
    limits: {
      revision: 1,
      windows: [
        {
          window: '5h',
          limit: '9000000',
          used: '0',
          reserved: '1000',
          available: '8999000',
          reset_at: '2026-11-27T14:16:31+07:00',
        },
      ],
    },
  };
  render(<GatewayUsage />);
  expect(screen.getByText('9,000,000')).toBeInTheDocument();
  expect(screen.getByText('0 / 9,000,000')).toBeInTheDocument();
  expect(screen.getByTestId('token-request-history')).toBeInTheDocument();
});
