const express = require('express');
const request = require('supertest');

const mockShouldUseSecureCookie = jest.fn(() => false);

jest.mock('@librechat/api', () => ({
  shouldUseSecureCookie: (...args) => mockShouldUseSecureCookie(...args),
}));

const {
  isSecureCookieEnabled,
  hardenCookieOptions,
  hardenSessionCookiesMiddleware,
} = require('~/server/utils/cookies');

describe('cookie hardening (VA-24)', () => {
  const ORIGINAL_ENV = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...ORIGINAL_ENV };
    delete process.env.SESSION_COOKIE_SECURE;
    delete process.env.NODE_ENV;
    delete process.env.DOMAIN_SERVER;
    delete process.env.DOMAIN_CLIENT;
    mockShouldUseSecureCookie.mockReturnValue(false);
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  it('enables secure cookies when NODE_ENV=production', () => {
    process.env.NODE_ENV = 'production';
    expect(isSecureCookieEnabled()).toBe(true);
  });

  it('enables secure cookies when DOMAIN_SERVER starts with https://', () => {
    process.env.NODE_ENV = 'development';
    process.env.DOMAIN_SERVER = 'https://devai.bpbatam.go.id';
    expect(isSecureCookieEnabled()).toBe(true);
  });

  it('enables secure cookies when DOMAIN_CLIENT starts with https://', () => {
    process.env.NODE_ENV = 'development';
    process.env.DOMAIN_CLIENT = 'https://devai.bpbatam.go.id';
    expect(isSecureCookieEnabled()).toBe(true);
  });

  it('respects explicit SESSION_COOKIE_SECURE override', () => {
    process.env.NODE_ENV = 'production';
    process.env.DOMAIN_SERVER = 'https://ai.bpbatam.go.id';
    process.env.SESSION_COOKIE_SECURE = 'false';
    expect(isSecureCookieEnabled()).toBe(false);

    process.env.NODE_ENV = 'development';
    process.env.DOMAIN_SERVER = 'http://localhost:3080';
    process.env.SESSION_COOKIE_SECURE = 'true';
    expect(isSecureCookieEnabled()).toBe(true);
  });

  it('enforces httpOnly on session_hint, secure on HTTPS, and explicit sameSite on connect.sid', () => {
    process.env.DOMAIN_SERVER = 'https://devai.bpbatam.go.id';

    expect(hardenCookieOptions('session_hint', { sameSite: 'strict', secure: false })).toEqual({
      sameSite: 'strict',
      secure: true,
      httpOnly: true,
    });

    expect(hardenCookieOptions('connect.sid', { httpOnly: true })).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
    });

    expect(
      hardenCookieOptions('refreshToken', { httpOnly: true, secure: false, sameSite: 'strict' }),
    ).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
    });
  });

  it('hardens cookies emitted through res.cookie via middleware', async () => {
    process.env.DOMAIN_SERVER = 'https://devai.bpbatam.go.id';
    const app = express();
    app.use(hardenSessionCookiesMiddleware);
    app.get('/set', (_req, res) => {
      res.cookie('session_hint', 'owner', { sameSite: 'strict', secure: false });
      res.cookie('refreshToken', 'rt', { httpOnly: true, sameSite: 'strict', secure: false });
      res.cookie('token_provider', 'openid', { httpOnly: true, sameSite: 'strict', secure: false });
      res.status(200).json({ ok: true });
    });

    const response = await request(app).get('/set');
    const cookies = response.headers['set-cookie'];

    expect(cookies).toHaveLength(3);
    const hintCookie = cookies.find((c) => c.startsWith('session_hint='));
    const rtCookie = cookies.find((c) => c.startsWith('refreshToken='));
    const tpCookie = cookies.find((c) => c.startsWith('token_provider='));

    expect(hintCookie).toContain('HttpOnly');
    expect(hintCookie).toContain('Secure');
    expect(hintCookie).toContain('SameSite=Strict');
    expect(rtCookie).toContain('HttpOnly');
    expect(rtCookie).toContain('Secure');
    expect(tpCookie).toContain('HttpOnly');
    expect(tpCookie).toContain('Secure');
  });
});
