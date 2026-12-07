const mockLogViolation = jest.fn();
const mockHandleError = jest.fn((res, payload) => res.status(400).json(payload));

jest.mock('@librechat/api', () => ({
  handleError: (...args) => mockHandleError(...args),
  governanceBanGate: (fn) => fn,
}));

jest.mock('../../cache', () => ({
  logViolation: (...args) => mockLogViolation(...args),
}));

const uaParser = require('./uaParser');

describe('uaParser middleware (VA-16)', () => {
  const ORIGINAL_ENV = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...ORIGINAL_ENV };
    delete process.env.NON_BROWSER_VIOLATION_SCORE;
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  function buildRes() {
    const res = {};
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    return res;
  }

  it('does not record a ban-triggering violation by default (NON_BROWSER_VIOLATION_SCORE defaults to 0)', async () => {
    const req = { headers: { 'user-agent': 'curl/8.4.0' }, user: { id: 'u1' } };
    const res = buildRes();
    const next = jest.fn();

    await uaParser(req, res, next);

    expect(mockLogViolation).not.toHaveBeenCalled();
    expect(mockHandleError).toHaveBeenCalledWith(res, { message: 'Illegal request' });
    expect(next).not.toHaveBeenCalled();
  });

  it('logs a violation when NON_BROWSER_VIOLATION_SCORE is explicitly configured above 0', async () => {
    process.env.NON_BROWSER_VIOLATION_SCORE = '5';
    const req = { headers: { 'user-agent': 'python-requests/2.31.0' }, user: { id: 'u1' } };
    const res = buildRes();
    const next = jest.fn();

    await uaParser(req, res, next);

    expect(mockLogViolation).toHaveBeenCalledWith(
      req,
      res,
      'non_browser',
      { type: 'non_browser' },
      5,
    );
    expect(mockHandleError).toHaveBeenCalledWith(res, { message: 'Illegal request' });
    expect(next).not.toHaveBeenCalled();
  });

  it('allows recognized browser User-Agents through', async () => {
    const req = {
      headers: {
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
    };
    const res = buildRes();
    const next = jest.fn();

    await uaParser(req, res, next);

    expect(mockLogViolation).not.toHaveBeenCalled();
    expect(mockHandleError).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
  });
});
