import { EModelEndpoint } from 'librechat-data-provider';
import type { TEndpointsConfig } from 'librechat-data-provider';
import getDefaultEndpoint from '../getDefaultEndpoint';
import buildDefaultConvo from '../buildDefaultConvo';
import { getLocalStorageItems } from '../localStorage';

jest.mock('../localStorage', () => ({
  getLocalStorageItems: jest.fn(() => ({ lastSelectedModel: {}, lastSelectedTools: [] })),
}));

describe('first conversation endpoint', () => {
  it('selects an available model instead of an empty agents endpoint', () => {
    const endpointsConfig: TEndpointsConfig = {
      [EModelEndpoint.agents]: { order: 0 },
      HelloDigi: { order: 1, type: EModelEndpoint.custom },
    };
    const models = { agents: [], HelloDigi: ['batam-0.1'] };
    const endpoint = getDefaultEndpoint({ convoSetup: {}, endpointsConfig, models });
    const conversation = buildDefaultConvo({
      endpoint,
      models: models.HelloDigi,
      conversation: { conversationId: 'new', title: 'New Chat', endpoint: null, endpointType: EModelEndpoint.custom, createdAt: '', updatedAt: '' },
      lastConversationSetup: null,
    });
    expect(endpoint).toBe('HelloDigi');
    expect(conversation.model).toBe('batam-0.1');
  });

  it('replaces an empty saved endpoint but preserves a selected agent', () => {
    const endpointsConfig: TEndpointsConfig = {
      [EModelEndpoint.agents]: { order: 0 },
      HelloDigi: { order: 1, type: EModelEndpoint.custom },
    };
    const models = { agents: [], HelloDigi: ['batam-0.1'] };
    const stored = { lastSelectedModel: {}, lastSelectedTools: [] };
    jest.mocked(getLocalStorageItems).mockReturnValueOnce({
      ...stored,
      lastConversationSetup: { endpoint: EModelEndpoint.agents },
    });
    expect(getDefaultEndpoint({ convoSetup: {}, endpointsConfig, models })).toBe('HelloDigi');
    jest.mocked(getLocalStorageItems).mockReturnValueOnce({
      ...stored,
      lastConversationSetup: { endpoint: EModelEndpoint.agents, agent_id: 'agent-1' },
    });
    expect(getDefaultEndpoint({ convoSetup: {}, endpointsConfig, models })).toBe(EModelEndpoint.agents);
  });
});
