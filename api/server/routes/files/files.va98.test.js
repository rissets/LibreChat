const express = require('express');
const request = require('supertest');

jest.mock('~/server/services/Files/process', () => ({
  processDeleteRequest: jest.fn(),
  filterFile: jest.fn(),
  processFileUpload: jest.fn(),
  processAgentFileUpload: jest.fn(),
}));

jest.mock('~/server/services/Files/strategies', () => ({
  getStrategyFunctions: jest.fn(() => ({})),
}));

jest.mock('~/server/controllers/assistants/helpers', () => ({
  getOpenAIClient: jest.fn(),
}));

jest.mock('~/server/services/Tools/credentials', () => ({
  loadAuthValues: jest.fn(),
}));

jest.mock('fs', () => {
  const actualFs = jest.requireActual('fs');
  return {
    ...actualFs,
    promises: {
      ...actualFs.promises,
      unlink: jest.fn().mockResolvedValue(undefined),
      readFile: jest.fn().mockResolvedValue(Buffer.from('hello world')),
    },
  };
});

jest.mock('~/models', () => ({
  getAgent: jest.fn().mockResolvedValue(null),
  getRoleByName: jest.fn().mockResolvedValue({ permissions: {} }),
  getFiles: jest.fn(),
  deleteFiles: jest.fn(),
  getToolFilesByIds: jest.fn(),
  getCodeGeneratedFiles: jest.fn(),
  getUserCodeFiles: jest.fn(),
}));

jest.mock('~/server/middleware/roles', () => ({
  checkPermission: jest.fn().mockResolvedValue(true),
}));

jest.mock('@librechat/api', () => {
  const actual = jest.requireActual('@librechat/api');
  return {
    ...actual,
    verifyAgentUploadPermission: jest.fn().mockResolvedValue(false),
    checkToolResourceUploadPermission: jest.fn().mockResolvedValue(true),
    assertUploadContentAllowed: jest.fn().mockResolvedValue(undefined),
  };
});

const { processAgentFileUpload } = require('~/server/services/Files/process');
const { handleFileUpload } = require('~/server/routes/files/files');

describe('VA-98: /api/files error classification and correlationId', () => {
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    app = express();
    app.use(express.json());
    app.post('/api/files', (req, res, next) => {
      req.user = { id: '507f1f77bcf86cd799439011', role: 'USER' };
      req.file_id = 'test-file-id';
      req.file = {
        originalname: 'uji.txt',
        mimetype: 'text/plain',
        path: '/tmp/uji.txt',
        size: 11,
      };
      req.config = {};
      return handleFileUpload(req, res, next);
    });
  });

  it('returns 400 with error code and correlationId for missing agent_id/message_file', async () => {
    const err = new Error('No agent ID provided for agent file upload');
    err.userErrorStatusCode = 400;
    err.errorCode = 'AGENT_OR_MESSAGE_REQUIRED';
    processAgentFileUpload.mockRejectedValueOnce(err);

    const res = await request(app).post('/api/files').send({ file_id: 'f1' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('AGENT_OR_MESSAGE_REQUIRED');
    expect(typeof res.body.correlationId).toBe('string');
    expect(res.body.correlationId.length).toBeGreaterThan(10);
  });

  it('returns 503 FILE_PROCESSING_UNAVAILABLE with correlationId on RAG/embedding failure', async () => {
    processAgentFileUpload.mockRejectedValueOnce(new Error('EMBEDDING_ENTITLEMENT_DENIED'));

    const res = await request(app).post('/api/files').send({ file_id: 'f2', message_file: 'true' });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('FILE_PROCESSING_UNAVAILABLE');
    expect(typeof res.body.correlationId).toBe('string');
  });

  it('returns 422 FILE_PROCESSING_FAILED with correlationId on generic file processing failure', async () => {
    processAgentFileUpload.mockRejectedValueOnce(new Error('corrupt archive payload'));

    const res = await request(app).post('/api/files').send({ file_id: 'f3', message_file: 'true' });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('FILE_PROCESSING_FAILED');
    expect(typeof res.body.correlationId).toBe('string');
  });
});
