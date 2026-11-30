import React from 'react';
import { render, screen } from '@testing-library/react';
import { RecoilRoot } from 'recoil';
import AccountSettings from '../AccountSettings';

jest.mock('@ariakit/react/menu', () => {
  const react = require('react');
  return {
    MenuProvider: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    MenuButton: react.forwardRef(function MockMenuButton(
      { children, ...props }: React.ComponentProps<'button'>,
      ref: React.Ref<HTMLButtonElement>,
    ) {
      return (
        <button ref={ref} {...props}>
          {children}
        </button>
      );
    }),
    Menu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    MenuItem: ({
      children,
      hideOnClick: _hideOnClick,
      render: _render,
      ...props
    }: React.ComponentProps<'div'> & { hideOnClick?: boolean; render?: React.ReactNode }) => (
      <div {...props}>{children}</div>
    ),
  };
});

jest.mock('@librechat/client', () => ({
  GearIcon: () => <span />,
  DropdownMenuSeparator: () => <hr />,
  Avatar: () => <span />,
}));

jest.mock('~/components/Nav/SettingsTabs/General/ArchivedChatsModal', () => ({
  ArchivedChatsModal: () => null,
}));

jest.mock('~/hooks/Nav/useDirection', () => ({
  __esModule: true,
  default: () => 'ltr',
  inlineSide: () => 'right',
}));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: {} }),
}));

jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({
    user: { email: 'bpbatam.admin@bpbatam.local', name: 'Admin', provider: 'openid' },
    logout: jest.fn(),
  }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock('~/data-provider/Gateway', () => ({
  ...jest.requireActual('~/data-provider/Gateway/limits'),
  useGatewayAccount: () => ({
    data: {
      endpoint: 'HelloDigi',
      api_base_url: null,
      billing_mode: 'cost_based',
      wallet: { balance: '24.803892', reserved: '0.032228', available: '24.771664' },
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
            available_nano_usd: 1_967_772_000,
            reset_at: '2026-11-27T14:16:31+07:00',
          },
        ],
      },
      totals: { requests: 1, tokens: 100, settled: 1, uncertain: 0, pending: 0 },
      models: [],
      offers: [],
    },
  }),
}));

it('shows the 5h window reset time in the profile menu', () => {
  render(
    <RecoilRoot>
      <AccountSettings />
    </RecoilRoot>,
  );
  expect(screen.getByTestId('profile-five-hour-limit')).toBeInTheDocument();
  expect(screen.getByText('com_gateway_reset')).toBeInTheDocument();
  expect(screen.getByTestId('profile-five-hour-reset').textContent).toBeTruthy();
});
