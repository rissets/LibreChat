import { initializeCustom } from './initialize';
import { loadEphemeralAgent } from '~/agents/load';
import type { BaseInitializeParams } from '~/types';
import type { LoadAgentParams, LoadAgentDeps } from '~/agents/load';

jest.mock('~/gateway', () => ({
  isAuthorizedAdminAgentModel: () => false,
  resolveManagedCredential: async () => ({
    key: 'subject-bound-key',
    baseURL: 'https://router.test/v1',
    models: ['batam-0.1-flash'],
  }),
}));
jest.mock('~/gateway/config', () => ({
  gatewayConfig: () => ({ endpoint: 'HelloDigi', bridgeURL: 'https://router.test/api/bpbatam' }),
  gatewayInferenceBaseURL: () => 'https://router.test/v1',
}));
jest.mock('~/app/config', () => ({
  getCustomEndpointConfig: () => ({
    apiKey: 'deployment-only',
    baseURL: 'https://router.test/v1',
    models: { default: ['batam-0.1-flash'], fetch: false },
    tokenConfig: { 'batam-0.1-flash': { prompt: 1, completion: 1 } },
  }),
}));
jest.mock('~/cache', () => ({ tokenConfigCache: () => ({ get: async () => undefined }) }));

const request = () => ({ user: { id: 'member' }, body: {}, config: {} });
const modelParameters = {
  model: 'batam-0.1-flash',
  useResponsesApi: true,
  web_search: true,
  modelLabel: 'lim',
};
const deps = { getAgent: jest.fn(), getMCPServerTools: jest.fn() } satisfies LoadAgentDeps;

it.each([true, undefined])(
  'uses managed Chat Completions with saved Responses flag %s and native search enabled',
  async (useResponsesApi) => {
    const saved = { ...modelParameters, useResponsesApi };
    const result = await initializeCustom({
      req: request(),
      endpoint: 'HelloDigi',
      model_parameters: saved,
      db: {},
    } as unknown as BaseInitializeParams);
    expect(result.llmConfig.useResponsesApi).not.toBe(true);
    expect(result.tools ?? []).not.toContainEqual(expect.objectContaining({ type: 'web_search' }));
    expect(result.configOptions).toEqual(
      expect.objectContaining({ baseURL: 'https://router.test/v1' }),
    );
    expect(saved).toEqual({ ...modelParameters, useResponsesApi });
  },
);
it('preserves preset web search as the normal permission-gated BPChat tool', async () => {
  const result = await loadEphemeralAgent(
    { req: request(), endpoint: 'HelloDigi', model_parameters: modelParameters } as unknown as Omit<
      LoadAgentParams,
      'agent_id'
    >,
    deps,
  );
  expect(result?.tools).toContain('web_search');
});
it('respects explicit tool opt-out and meeting restrictions', async () => {
  for (const req of [
    { ...request(), body: { ephemeralAgent: { web_search: false } } },
    { ...request(), nativeMeetingContext: { allowedTools: [] } },
  ]) {
    const result = await loadEphemeralAgent(
      { req, endpoint: 'HelloDigi', model_parameters: modelParameters } as unknown as Omit<
        LoadAgentParams,
        'agent_id'
      >,
      deps,
    );
    expect(result?.tools).not.toContain('web_search');
  }
});
