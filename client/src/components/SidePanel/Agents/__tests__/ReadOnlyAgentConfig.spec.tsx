import React from 'react';
import { render, screen } from '@testing-library/react';
import type { Agent } from 'librechat-data-provider';
import { SkillsScope } from 'librechat-data-provider';
import ReadOnlyAgentConfig from '../ReadOnlyAgentConfig';

const mockFetchNextPage = jest.fn();
const mockRefetch = jest.fn();
let mockSkills = {};
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('~/Providers/AgentPanelContext', () => ({
  useAgentPanelContext: () => ({
    regularTools: [{ pluginKey: 'custom_tool', name: 'Document lookup' }],
    mcpServersMap: new Map([['fetch', { metadata: { name: 'Fetch documents' }, tools: [] }]]),
  }),
}));
jest.mock('~/data-provider', () => ({ useSkillsInfiniteQuery: () => mockSkills }));
const agent: Agent = {
  id: 'assigned-agent',
  name: 'Legal assistant',
  description: 'Department help',
  provider: 'HelloDigi',
  model: 'batam-0.1',
  avatar: null,
  created_at: 0,
  model_parameters: {} as Agent['model_parameters'],
  instructions: 'A long instruction with important guidance.',
  tools: ['web_search', 'custom_tool', 'sys__all__sys_mcp_fetch'],
  skills_enabled: true,
  skills_scope: SkillsScope.selected,
  skills: ['507f1f77bcf86cd799439011'],
  memory_scope: 'agent' as Agent['memory_scope'],
};
beforeEach(() => {
  jest.clearAllMocks();
  mockSkills = {
    data: { pages: [{ skills: [{ _id: agent.skills![0], name: 'contract-drafting' }] }] },
    hasNextPage: false,
    isLoading: false,
    isError: false,
    fetchNextPage: mockFetchNextPage,
    refetch: mockRefetch,
  };
});
it('renders readable skill and tool names without raw identifiers or empty sections', () => {
  const { container } = render(<ReadOnlyAgentConfig agent={agent} />);
  expect(screen.getByText('contract-drafting')).toBeTruthy();
  expect(screen.getByText('com_ui_web_search')).toBeTruthy();
  expect(screen.getByText('Document lookup')).toBeTruthy();
  expect(screen.getByText('Fetch documents')).toBeTruthy();
  expect(container.textContent).not.toContain('sys__all__sys');
  expect(container.textContent).not.toContain(agent.skills![0]);
  expect(container.textContent).not.toContain('custom_tool');
  expect(container.textContent).not.toContain('memory_scope');
  expect(screen.queryByText('com_agents_readonly_additional_instructions')).toBeNull();
  expect(screen.queryByText('com_ui_support_contact')).toBeNull();
  expect(screen.queryByText('com_ui_model_parameters')).toBeNull();
  expect(container.querySelector('input,textarea,select,[contenteditable="true"]')).toBeNull();
});
it('keeps long instructions and advanced settings collapsed on initial display', () => {
  render(<ReadOnlyAgentConfig agent={agent} />);
  for (const label of ['com_ui_instructions', 'com_ui_advanced_settings']) {
    const summary = screen.getByText(label).closest('summary')!;
    expect(summary.parentElement).not.toHaveAttribute('open');
  }
  expect(screen.getByText('contract-drafting').closest('details')).toHaveAttribute('open');
});
it('continues summary pagination to resolve skills beyond the first page', () => {
  mockSkills = {
    ...mockSkills,
    data: { pages: [{ skills: [] }] },
    hasNextPage: true,
    isFetchingNextPage: false,
  };
  render(<ReadOnlyAgentConfig agent={agent} />);
  expect(mockFetchNextPage).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(agent.skills![0])).toBeNull();
});
it('withholds missing skill IDs and reports unavailable names on lookup failure', () => {
  mockSkills = { ...mockSkills, data: undefined, isError: true };
  render(<ReadOnlyAgentConfig agent={agent} />);
  expect(screen.getByRole('status')).toHaveTextContent('com_agents_readonly_skills_unavailable');
  expect(screen.queryByText(agent.skills![0])).toBeNull();
  expect(mockFetchNextPage).not.toHaveBeenCalled();
});
