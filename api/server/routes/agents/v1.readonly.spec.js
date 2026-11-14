const express = require('express');
const request = require('supertest');
const {
  PermissionBits,
  PermissionTypes,
  Permissions,
  ResourceType,
} = require('librechat-data-provider');
const { ResourceCapabilityMap } = require('@librechat/data-schemas');

jest.mock('~/models', () => ({
  getAgent: jest.fn(),
  getAgentWithVersionCount: jest.fn(),
  getRoleByName: jest.fn(),
  getPrompt: jest.fn(),
  getPromptGroup: jest.fn(),
  getPromptGroupById: jest.fn(),
  getFiles: jest.fn(),
}));
jest.mock('~/server/services/PermissionService', () => ({
  checkPermission: jest.fn(),
  hasPublicPermission: jest.fn().mockResolvedValue(false),
  getResourcePermissionsMap: jest.fn().mockResolvedValue(new Map()),
}));
jest.mock('~/server/middleware/roles/capabilities', () => ({
  hasCapability: jest.fn(),
}));
jest.mock('~/server/services/Agents/ownerContact', () => ({
  attachOwnerContacts: jest.fn(),
}));
jest.mock('~/server/services/Files/strategies', () => ({ getStrategyFunctions: jest.fn() }));
jest.mock('~/server/services/Files/images/avatar', () => ({ resizeAvatar: jest.fn() }));
jest.mock('~/server/services/Files/process', () => ({ filterFile: jest.fn() }));
jest.mock('~/server/services/Config', () => ({ getCachedTools: jest.fn() }));
jest.mock('~/server/services/MCP', () => ({}));
jest.mock('~/cache', () => ({ getLogStores: jest.fn() }));
jest.mock('~/server/middleware', () => {
  const next = (_req, _res, next) => next();
  return {
    ...jest.requireActual('~/server/middleware/accessResources/canAccessAgentResource'),
    ...jest.requireActual('~/server/middleware/accessResources/canAccessResource'),
    configMiddleware: next,
    requireJwtAuth: next,
    checkBan: next,
    uaParser: next,
  };
});
jest.mock('./actions', () => require('express').Router());
jest.mock('./tools', () => require('express').Router());
jest.mock('~/server/controllers/PermissionsController', () => ({
  getUserEffectivePermissions: jest.fn(),
  getAllEffectivePermissions: jest.fn(),
  updateResourcePermissions: jest.fn(),
  getResourcePermissions: jest.fn(),
  getResourceRoles: jest.fn(),
  searchPrincipals: jest.fn(),
}));
jest.mock('~/server/middleware/checkSharePublicAccess', () => ({
  checkShareAccess: (_req, _res, next) => next(),
  checkSharePublicAccess: (_req, _res, next) => next(),
}));
jest.mock('~/server/middleware/checkPeoplePickerAccess', () => ({
  checkPeoplePickerAccess: (_req, _res, next) => next(),
}));

const db = require('~/models');
const { hasCapability } = require('~/server/middleware/roles/capabilities');
const {
  checkPermission,
  getResourcePermissionsMap,
} = require('~/server/services/PermissionService');
const { updateResourcePermissions } = require('~/server/controllers/PermissionsController');
const { v1: agentRouter, avatar } = require('./v1');
const permissionsRouter = require('../accessPermissions');

const resourceId = '507f1f77bcf86cd799439011';
const groupId = '507f1f77bcf86cd799439012';
const link = { source: 'native', groupId, selection: { type: 'production' } };

const createAgent = () => ({
  _id: resourceId,
  id: 'agent_department',
  author: 'owner',
  name: 'Department assistant',
  description: 'Shared with this member',
  provider: 'openai',
  model: 'gpt-4',
  instructions: 'Inline instructions',
  additional_instructions: 'Additional instructions',
  instructionsPrompt: link,
  category: 'general',
  tools: ['web_search', { name: 'unsafe', auth: 'SECRET' }],
  skills: ['skill_1'],
  skills_enabled: true,
  skills_scope: 'selected',
  skill_authoring_enabled: false,
  conversation_starters: ['Hello', { secret: 'SECRET' }],
  end_after_tools: true,
  hide_sequential_outputs: false,
  recursion_limit: 25,
  stateful_code_sessions: true,
  memory_scope: 'agent',
  model_parameters: {
    temperature: 0.7,
    max_tokens: 1000,
    useResponsesApi: true,
    reasoning_effort: 'medium',
    top_p: { secret: 'SECRET' },
    apiKey: 'SECRET',
    baseURL: 'SECRET',
    headers: { authorization: 'SECRET' },
    modelKwargs: { secret: 'SECRET' },
    custom: 'SECRET',
  },
  support_contact: { name: 'Help', email: 'help@example.com', private: 'SECRET' },
  owner_contact: { name: 'Owner', email: 'SECRET' },
  avatar: { filepath: '/avatar.png', source: 'local', private: 'SECRET' },
  metadata: { apiKey: 'SECRET' },
  tool_kwargs: { auth: 'SECRET' },
  tool_options: { auth: 'SECRET' },
  actions: [{ auth: 'SECRET', schema: 'SECRET' }],
  tool_resources: { context: { files: [{ text: 'SECRET' }] } },
  versions: [{ instructions: 'SECRET' }],
  edges: [{ prompt: 'SECRET' }],
  subagents: { instructions: 'SECRET' },
  code_environment_id: 'SECRET',
  code_workspace_id: 'SECRET',
  git_identity: { token: 'SECRET' },
  version: 2,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-02',
});

describe('Expanded agent configuration authorization', () => {
  let app;
  let agent;
  let user;
  let grantedBits;

  beforeEach(() => {
    jest.clearAllMocks();
    user = { id: 'member', role: 'USER' };
    grantedBits = PermissionBits.VIEW;
    agent = createAgent();
    db.getAgent.mockImplementation(async () => structuredClone(agent));
    db.getAgentWithVersionCount.mockImplementation(async () => structuredClone(agent));
    db.getRoleByName.mockResolvedValue({
      permissions: {
        [PermissionTypes.AGENTS]: { [Permissions.USE]: true, [Permissions.CREATE]: true },
        [PermissionTypes.PROMPTS]: { [Permissions.USE]: true },
      },
    });
    hasCapability.mockResolvedValue(false);
    checkPermission.mockImplementation(async ({ resourceId: id, requiredPermission }) =>
      String(id) === resourceId && (grantedBits & requiredPermission) === requiredPermission,
    );
    getResourcePermissionsMap.mockResolvedValue(new Map());
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = user;
      next();
    });
    app.use('/api/agents', agentRouter);
    app.use('/api/agents', avatar);
    app.use('/api/permissions', permissionsRouter);
  });

  test('assigned viewer sees allowlisted configuration without secrets or private resources', async () => {
    const { status, body } = await request(app).get('/api/agents/agent_department/expanded');
    expect(status).toBe(200);
    expect(body).toMatchObject({
      id: agent.id,
      name: agent.name,
      instructions: agent.instructions,
      additional_instructions: agent.additional_instructions,
      tools: ['web_search'],
      skills: ['skill_1'],
      skills_enabled: true,
      skills_scope: 'selected',
      conversation_starters: ['Hello'],
      recursion_limit: 25,
      support_contact: { name: 'Help', email: 'help@example.com' },
      owner_contact: { name: 'Owner' },
      isEditable: false,
      instructionsPrompt: { source: 'native', restricted: true },
    });
    expect(body.model_parameters).toEqual({
      temperature: 0.7,
      max_tokens: 1000,
      useResponsesApi: true,
      reasoning_effort: 'medium',
    });
    expect(JSON.stringify(body)).not.toContain('SECRET');
    for (const key of ['author', 'metadata', 'tool_kwargs', 'tool_options', 'actions',
      'tool_resources', 'versions', 'edges', 'subagents', 'code_environment_id',
      'code_workspace_id', 'git_identity']) {
      expect(body).not.toHaveProperty(key);
    }
    expect(db.getFiles).not.toHaveBeenCalled();
    expect(db.getPrompt).not.toHaveBeenCalled();
    expect(db.getPromptGroup).not.toHaveBeenCalled();
    expect(db.getPromptGroupById).not.toHaveBeenCalled();
  });

  test('preserves visible linked prompt references without resolving their content', async () => {
    getResourcePermissionsMap.mockResolvedValue(new Map([[groupId, PermissionBits.VIEW]]));
    const { body, status } = await request(app).get('/api/agents/agent_department/expanded');
    expect(status).toBe(200);
    expect(body.instructionsPrompt).toEqual(link);
    expect(db.getPrompt).not.toHaveBeenCalled();
  });

  test('rejects an inaccessible resource', async () => {
    grantedBits = 0;
    const response = await request(app).get('/api/agents/agent_department/expanded');
    expect(response.status).toBe(403);
    expect(db.getAgentWithVersionCount).not.toHaveBeenCalled();
  });

  test('still requires role-level AGENTS USE', async () => {
    db.getRoleByName.mockResolvedValue({
      permissions: { [PermissionTypes.AGENTS]: { [Permissions.USE]: false } },
    });
    const response = await request(app).get('/api/agents/agent_department/expanded');
    expect(response.status).toBe(403);
    expect(db.getAgentWithVersionCount).not.toHaveBeenCalled();
  });

  test.each([
    ['patch', '/api/agents/agent_department'],
    ['delete', '/api/agents/agent_department'],
    ['post', '/api/agents/agent_department/duplicate'],
    ['post', '/api/agents/agent_department/revert'],
    ['post', '/api/agents/agent_department/avatar/'],
    ['get', '/api/agents/agent_department/versions'],
    ['put', `/api/permissions/${ResourceType.AGENT}/${resourceId}`],
  ])('keeps viewer %s %s forbidden', async (method, path) => {
    const response = await request(app)[method](path).send({ name: 'Changed' });
    expect(response.status).toBe(403);
    expect(updateResourcePermissions).not.toHaveBeenCalled();
  });

  test.each(['editor', 'capability holder', 'admin'])('%s retains the full editor payload and prompt redaction', async (kind) => {
    if (kind === 'editor') {
      grantedBits |= PermissionBits.EDIT;
    } else {
      if (kind === 'admin') {
        user.role = 'ADMIN';
      }
      hasCapability.mockImplementation(async (_user, capability) =>
        capability === ResourceCapabilityMap[ResourceType.AGENT],
      );
    }
    const { status, body } = await request(app).get('/api/agents/agent_department/expanded');
    expect(status).toBe(200);
    expect(body.model_parameters).toEqual(agent.model_parameters);
    expect(body.metadata).toEqual(agent.metadata);
    expect(body.tool_kwargs).toEqual(agent.tool_kwargs);
    expect(body.tool_resources).toEqual(agent.tool_resources);
    expect(body).not.toHaveProperty('isEditable');
    expect(body.instructionsPrompt).toEqual({ source: 'native', restricted: true });
  });

  test('does not trust an ADMIN role string without actual edit authority', async () => {
    user.role = 'ADMIN';
    const { status, body } = await request(app).get('/api/agents/agent_department/expanded');
    expect(status).toBe(200);
    expect(body.isEditable).toBe(false);
    expect(body).not.toHaveProperty('metadata');
  });

  test('fails closed when the edit ACL lookup fails after VIEW succeeds', async () => {
    checkPermission.mockImplementation(async ({ requiredPermission }) => {
      if (requiredPermission === PermissionBits.EDIT) {
        throw new Error('ACL unavailable');
      }
      return true;
    });
    const { status, body } = await request(app).get('/api/agents/agent_department/expanded');
    expect(status).toBe(200);
    expect(body.isEditable).toBe(false);
    expect(JSON.stringify(body)).not.toContain('SECRET');
  });

  test('fails closed on capability lookup failure', async () => {
    hasCapability.mockRejectedValue(new Error('Capability unavailable'));
    const { status, body } = await request(app).get('/api/agents/agent_department/expanded');
    expect(status).toBe(200);
    expect(body.isEditable).toBe(false);
    expect(body).not.toHaveProperty('metadata');
  });

  test('keeps the existing basic GET model-parameter projection unchanged', async () => {
    const { status, body } = await request(app).get('/api/agents/agent_department');
    expect(status).toBe(200);
    expect(body.model_parameters).toEqual({ useResponsesApi: true });
    expect(body).not.toHaveProperty('instructions');
    expect(body).not.toHaveProperty('instructionsPrompt');
    expect(body).not.toHaveProperty('isEditable');
  });
});
