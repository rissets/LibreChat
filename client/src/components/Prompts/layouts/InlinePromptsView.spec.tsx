import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import InlinePromptsView from './InlinePromptsView';

const mockGetRole = jest.fn();
jest.mock('~/data-provider', () => ({ useGetRole: () => mockGetRole() }));
jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: { role: 'USER' }, isAuthenticated: true, isAuthReady: true }),
}));
jest.mock('../forms/PromptForm', () => ({
  __esModule: true,
  default: ({ promptId }: { promptId: string }) => <h1>Editing {promptId}</h1>,
}));

function renderPromptRoute() {
  return (
    <MemoryRouter initialEntries={['/prompts/fixture']}>
      <Routes>
        <Route path="/prompts/:promptId" element={<InlinePromptsView />} />
        <Route path="/c/new" element={<h1>New chat</h1>} />
      </Routes>
    </MemoryRouter>
  );
}

it('keeps the prompt route during the role fetch on a fresh navigation', () => {
  mockGetRole.mockReturnValue({ isLoading: true });
  const { rerender } = render(renderPromptRoute());
  expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  mockGetRole.mockReturnValue({
    isLoading: false,
    data: { permissions: { [PermissionTypes.PROMPTS]: { [Permissions.USE]: true } } },
  });
  rerender(renderPromptRoute());
  expect(screen.getByRole('heading', { name: 'Editing fixture' })).toBeInTheDocument();
});

it.each([
  { isLoading: false, data: { permissions: {} } },
  { isLoading: false, isError: true },
])('does not open the prompt when access is denied or cannot be resolved (%o)', (role) => {
  mockGetRole.mockReturnValue(role);
  render(renderPromptRoute());
  expect(screen.getByRole('heading', { name: 'New chat' })).toBeInTheDocument();
});
