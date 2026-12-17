import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type express from 'express';
import { createCrossProcessLock } from './fileLock';

export const SESSION_COOKIE_NAME = 'apon_session';
export const CSRF_COOKIE_NAME = 'apon_csrf';
export const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours

export interface PersistedAuthSessionRecord {
  sessionId: string;
  userId: string;
  primaryRole: string;
  tokenVersion: number;
  csrfToken: string;
  issuedAt: string;
  expiresAt: string;
  lastAccessedAt: string;
  revokedAt?: string;
  revokedReason?: string;
  userAgent?: string;
  ipAddress?: string;
}

interface AuthSessionStorePayload {
  version: number;
  userTokenVersions: Record<string, number>;
  sessions: PersistedAuthSessionRecord[];
}

export interface VerifiedSessionContext {
  sessionId: string;
  userId: string;
  primaryRole: string;
  tokenVersion: number;
  csrfToken: string;
  issuedAt: string;
  expiresAt: string;
  authMethod: 'cookie' | 'bearer';
}

export interface SessionStoreOptions {
  storePath?: string;
  signingSecret?: string;
  defaultTtlSeconds?: number;
}

interface JwtPayload {
  sid: string;
  sub: string;
  tv: number;
  iat: number;
  exp: number;
}

// Ephemeral in-memory fallback signing key when SESSION_SECRET / AUTH_JWT_SECRET are unset.
// Never hardcoded as a literal string and never written to disk or .env.example.
let ephemeralRuntimeSecret: Buffer | null = null;

function isProductionEnv(): boolean {
  return String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production';
}

function resolveSigningSecret(explicitSecret?: string): Buffer {
  const fromArg = (explicitSecret || '').trim();
  if (fromArg) {
    if (isProductionEnv() && fromArg.length < 16) {
      throw new Error(
        '[Security Fatal] Production session signing secret must be at least 16 characters (32+ random characters recommended).'
      );
    }
    return crypto.createHash('sha256').update(fromArg, 'utf8').digest();
  }
  const fromEnv = (process.env.SESSION_SECRET || process.env.AUTH_JWT_SECRET || '').trim();
  if (fromEnv) {
    if (isProductionEnv() && fromEnv.length < 16) {
      throw new Error(
        '[Security Fatal] Production SESSION_SECRET / AUTH_JWT_SECRET is too short (minimum 16 characters; 32+ random characters recommended).'
      );
    }
    return crypto.createHash('sha256').update(fromEnv, 'utf8').digest();
  }
  if (isProductionEnv()) {
    throw new Error(
      '[Security Fatal] Missing SESSION_SECRET (or AUTH_JWT_SECRET) in production environment. Refusing to start with an ephemeral runtime signing secret.'
    );
  }
  if (!ephemeralRuntimeSecret) {
    ephemeralRuntimeSecret = crypto.randomBytes(32);
  }
  return ephemeralRuntimeSecret;
}

function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function parseCookies(cookieHeader?: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const rawVal = pair.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

export function extractSessionToken(
  req: express.Request
): { token: string; authMethod: 'cookie' | 'bearer' } | null {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) {
      return { token: bearer, authMethod: 'bearer' };
    }
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = (cookies[SESSION_COOKIE_NAME] || '').trim();
  if (cookieToken) {
    return { token: cookieToken, authMethod: 'cookie' };
  }
  return null;
}

function isRequestHttps(req: express.Request): boolean {
  if (req.secure) return true;
  const trustProxyEnabled = Boolean((req as any).app?.get?.('trust proxy'));
  if (!trustProxyEnabled) return false;
  const xfProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return xfProto === 'https';
}

export function setSessionCookies(
  req: express.Request,
  res: express.Response,
  params: { token: string; csrfToken: string; ttlSeconds: number }
): void {
  const https = isRequestHttps(req);
  const maxAge = Math.max(1, Math.floor(params.ttlSeconds));
  const commonFlags = https
    ? `Path=/; Max-Age=${maxAge}; Secure; SameSite=None; Partitioned`
    : `Path=/; Max-Age=${maxAge}; SameSite=Lax`;

  const sessionCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(params.token)}; HttpOnly; ${commonFlags}`;
  const csrfCookie = `${CSRF_COOKIE_NAME}=${encodeURIComponent(params.csrfToken)}; ${commonFlags}`;
  res.setHeader('Set-Cookie', [sessionCookie, csrfCookie]);
}

export function clearSessionCookies(req: express.Request, res: express.Response): void {
  const https = isRequestHttps(req);
  const expiredFlags = https
    ? 'Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; SameSite=None; Partitioned'
    : 'Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax';

  const clearSession = `${SESSION_COOKIE_NAME}=; HttpOnly; ${expiredFlags}`;
  const clearCsrf = `${CSRF_COOKIE_NAME}=; ${expiredFlags}`;
  res.setHeader('Set-Cookie', [clearSession, clearCsrf]);
}

const STRICT_HOST_HEADER_RE = /^(?:\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/i;

function resolveExpectedRequestOrigin(
  req: express.Request
): { origin: string; scheme: 'http:' | 'https:'; host: string; invalidReason?: string } {
  const trustProxyEnabled = Boolean((req as any).app?.get?.('trust proxy'));

  let scheme: 'http:' | 'https:' = req.secure ? 'https:' : 'http:';
  if (trustProxyEnabled) {
    const rawForwardedProto = String(req.headers['x-forwarded-proto'] || '').trim();
    if (rawForwardedProto) {
      const protoCandidates = rawForwardedProto
        .split(',')
        .map((part) => part.trim().toLowerCase())
        .filter(Boolean);
      const uniqueProtos = Array.from(new Set(protoCandidates));
      if (uniqueProtos.length !== 1 || (uniqueProtos[0] !== 'http' && uniqueProtos[0] !== 'https')) {
        return {
          origin: '',
          scheme: 'https:',
          host: '',
          invalidReason: 'Invalid or ambiguous X-Forwarded-Proto header rejected.'
        };
      }
      scheme = uniqueProtos[0] === 'https' ? 'https:' : 'http:';
    }
  }

  let host = '';
  const rawForwardedHost = trustProxyEnabled ? String(req.headers['x-forwarded-host'] || '').trim() : '';
  if (rawForwardedHost) {
    const candidates = rawForwardedHost
      .split(',')
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean);
    if (candidates.length === 0) {
      return { origin: '', scheme, host: '', invalidReason: 'Empty X-Forwarded-Host header.' };
    }
    const uniqueCandidates = Array.from(new Set(candidates));
    if (uniqueCandidates.length > 1) {
      return { origin: '', scheme, host: '', invalidReason: 'Ambiguous multi-value X-Forwarded-Host header rejected.' };
    }
    const forwardedHost = uniqueCandidates[0];
    if (!STRICT_HOST_HEADER_RE.test(forwardedHost)) {
      return { origin: '', scheme, host: '', invalidReason: 'Malformed X-Forwarded-Host header rejected.' };
    }
    host = forwardedHost;
  } else {
    const rawHost = String(req.headers.host || '').trim().toLowerCase();
    if (!rawHost || !STRICT_HOST_HEADER_RE.test(rawHost)) {
      return { origin: '', scheme, host: '', invalidReason: 'Missing or malformed Host header.' };
    }
    host = rawHost;
  }

  try {
    const parsedExpected = new URL(`${scheme}//${host}`);
    return {
      origin: parsedExpected.origin.toLowerCase(),
      scheme,
      host: parsedExpected.host.toLowerCase()
    };
  } catch {
    return { origin: '', scheme, host: '', invalidReason: 'Unable to determine trusted application origin.' };
  }
}

export function verifyCsrfForCookieMutation(
  req: express.Request,
  session: VerifiedSessionContext
): { valid: boolean; message?: string } {
  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return { valid: true };
  }

  if (session.authMethod === 'bearer') {
    return { valid: true };
  }

  const originHeader = String(req.headers.origin || '').trim();
  if (!originHeader) {
    return {
      valid: false,
      message: '403 Forbidden: Missing Origin header for cookie-authenticated state-changing request.'
    };
  }

  if (originHeader.toLowerCase() === 'null') {
    return {
      valid: false,
      message: '403 Forbidden: Null Origin header rejected.'
    };
  }

  let originUrl: URL;
  try {
    originUrl = new URL(originHeader);
  } catch {
    return {
      valid: false,
      message: '403 Forbidden: Invalid request Origin header.'
    };
  }

  if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') {
    return {
      valid: false,
      message: '403 Forbidden: Unsupported request Origin protocol.'
    };
  }

  const expectedOriginInfo = resolveExpectedRequestOrigin(req);
  if (!expectedOriginInfo.origin) {
    return {
      valid: false,
      message: `403 Forbidden: ${expectedOriginInfo.invalidReason || 'Unable to determine trusted application origin.'}`
    };
  }

  if (originUrl.protocol !== expectedOriginInfo.scheme) {
    return {
      valid: false,
      message: '403 Forbidden: Request Origin scheme does not match trusted application scheme.'
    };
  }

  if (originUrl.origin.toLowerCase() !== expectedOriginInfo.origin) {
    return {
      valid: false,
      message: '403 Forbidden: Cross-origin state-changing request rejected.'
    };
  }

  const cookies = parseCookies(req.headers.cookie);
  const sessionCookie = (cookies[SESSION_COOKIE_NAME] || '').trim();
  const cookieCsrf = (cookies[CSRF_COOKIE_NAME] || '').trim();
  const headerCsrf = String(req.headers['x-csrf-token'] || '').trim();
  const sessionCsrf = String(session.csrfToken || '').trim();

  if (!sessionCookie) {
    return {
      valid: false,
      message: '403 Forbidden: Missing authenticated session cookie.'
    };
  }

  if (!cookieCsrf) {
    return {
      valid: false,
      message: '403 Forbidden: Missing CSRF cookie.'
    };
  }

  if (!headerCsrf) {
    return {
      valid: false,
      message: '403 Forbidden: Missing X-CSRF-Token header.'
    };
  }

  if (!sessionCsrf) {
    return {
      valid: false,
      message: '403 Forbidden: Session CSRF state unavailable.'
    };
  }

  if (
    !timingSafeEqualString(cookieCsrf, headerCsrf) ||
    !timingSafeEqualString(headerCsrf, sessionCsrf)
  ) {
    return {
      valid: false,
      message: '403 Forbidden: CSRF token mismatch.'
    };
  }

  return { valid: true };
}

export function createSessionStore(options: SessionStoreOptions = {}) {
  const storePath =
    options.storePath || path.join(process.cwd(), '.data', 'auth-sessions.json');
  const runLocked = createCrossProcessLock(storePath);
  const signingKey = resolveSigningSecret(options.signingSecret);
  const configuredEnvTtl = Number(process.env.SESSION_TTL_SECONDS || 0);
  const defaultTtlSeconds =
    options.defaultTtlSeconds && options.defaultTtlSeconds > 0
      ? options.defaultTtlSeconds
      : configuredEnvTtl > 0
      ? configuredEnvTtl
      : DEFAULT_SESSION_TTL_SECONDS;

  function signJwt(payload: JwtPayload): string {
    const headerB64 = Buffer.from(
      JSON.stringify({ alg: 'HS256', typ: 'APON_SESSION_V1' }),
      'utf8'
    ).toString('base64url');
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const unsigned = `${headerB64}.${payloadB64}`;
    const sigB64 = crypto.createHmac('sha256', signingKey).update(unsigned).digest('base64url');
    return `${unsigned}.${sigB64}`;
  }

  function decodeAndVerifyJwt(token: string, nowMs = Date.now()): JwtPayload | null {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    if (!headerB64 || !payloadB64 || !sigB64) return null;

    const unsigned = `${headerB64}.${payloadB64}`;
    const expectedSig = crypto
      .createHmac('sha256', signingKey)
      .update(unsigned)
      .digest('base64url');
    if (!timingSafeEqualString(sigB64, expectedSig)) {
      return null;
    }

    try {
      const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
      if (header?.alg !== 'HS256' || header?.typ !== 'APON_SESSION_V1') {
        return null;
      }
      const payload = JSON.parse(
        Buffer.from(payloadB64, 'base64url').toString('utf8')
      ) as Partial<JwtPayload>;
      if (
        !payload ||
        typeof payload.sid !== 'string' ||
        typeof payload.sub !== 'string' ||
        typeof payload.tv !== 'number' ||
        typeof payload.iat !== 'number' ||
        typeof payload.exp !== 'number'
      ) {
        return null;
      }
      const nowSec = Math.floor(nowMs / 1000);
      if (payload.exp <= nowSec) {
        return null;
      }
      return payload as JwtPayload;
    } catch {
      return null;
    }
  }

  function readPayloadUnsafe(): AuthSessionStorePayload {
    try {
      if (!fs.existsSync(storePath)) {
        return { version: 1, userTokenVersions: {}, sessions: [] };
      }
      const raw = fs.readFileSync(storePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<AuthSessionStorePayload>;
      return {
        version: 1,
        userTokenVersions:
          parsed?.userTokenVersions && typeof parsed.userTokenVersions === 'object'
            ? { ...parsed.userTokenVersions }
            : {},
        sessions: Array.isArray(parsed?.sessions) ? parsed.sessions : []
      };
    } catch {
      return { version: 1, userTokenVersions: {}, sessions: [] };
    }
  }

  function writePayloadUnsafe(payload: AuthSessionStorePayload): void {
    const dir = path.dirname(storePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const cutoffMs = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const pruned: AuthSessionStorePayload = {
      version: 1,
      userTokenVersions: payload.userTokenVersions || {},
      sessions: (payload.sessions || []).filter((s) => {
        const expMs = Date.parse(s.expiresAt || '');
        if (!Number.isFinite(expMs)) return false;
        return expMs > cutoffMs;
      })
    };
    const tmpPath = `${storePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(pruned, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, storePath);
  }

  async function createSession(params: {
    userId: string;
    primaryRole: string;
    ttlSeconds?: number;
    userAgent?: string;
    ipAddress?: string;
    nowMs?: number;
  }): Promise<{
    token: string;
    csrfToken: string;
    ttlSeconds: number;
    session: PersistedAuthSessionRecord;
  }> {
    const cleanUserId = String(params.userId || '').trim();
    if (!cleanUserId) {
      throw new Error('Cannot create session without userId');
    }
    const nowMs = params.nowMs ?? Date.now();
    const ttlSeconds = Math.max(1, Math.floor(params.ttlSeconds ?? defaultTtlSeconds));
    const iatSec = Math.floor(nowMs / 1000);
    const expSec = iatSec + ttlSeconds;
    const sessionId = `ses_${crypto.randomBytes(18).toString('base64url')}`;
    const csrfToken = crypto.randomBytes(24).toString('base64url');
    const nowIso = new Date(nowMs).toISOString();
    const expiresIso = new Date(expSec * 1000).toISOString();

    return runLocked(() => {
      const payload = readPayloadUnsafe();
      const userKey = cleanUserId.toLowerCase();
      const tokenVersion = payload.userTokenVersions[userKey] ?? 1;
      payload.userTokenVersions[userKey] = tokenVersion;

      const session: PersistedAuthSessionRecord = {
        sessionId,
        userId: cleanUserId,
        primaryRole: String(params.primaryRole || 'customer'),
        tokenVersion,
        csrfToken,
        issuedAt: nowIso,
        expiresAt: expiresIso,
        lastAccessedAt: nowIso,
        userAgent: params.userAgent ? String(params.userAgent).slice(0, 200) : undefined,
        ipAddress: params.ipAddress ? String(params.ipAddress).slice(0, 64) : undefined
      };
      payload.sessions.push(session);
      writePayloadUnsafe(payload);

      const token = signJwt({
        sid: sessionId,
        sub: cleanUserId,
        tv: tokenVersion,
        iat: iatSec,
        exp: expSec
      });

      return { token, csrfToken, ttlSeconds, session };
    });
  }

  async function verifyToken(
    token: string,
    opts?: { authMethod?: 'cookie' | 'bearer'; nowMs?: number }
  ): Promise<
    | { valid: true; context: VerifiedSessionContext }
    | { valid: false; reason: 'missing' | 'invalid' | 'expired' | 'revoked' }
  > {
    if (!token || !token.trim()) {
      return { valid: false, reason: 'missing' };
    }
    const nowMs = opts?.nowMs ?? Date.now();
    const parts = token.split('.');
    if (parts.length !== 3) {
      return { valid: false, reason: 'invalid' };
    }
    // Distinguish expired vs invalid signature cleanly
    const [headerB64, payloadB64, sigB64] = parts;
    const unsigned = `${headerB64}.${payloadB64}`;
    const expectedSig = crypto
      .createHmac('sha256', signingKey)
      .update(unsigned)
      .digest('base64url');
    if (!timingSafeEqualString(sigB64, expectedSig)) {
      return { valid: false, reason: 'invalid' };
    }

    const jwtPayload = decodeAndVerifyJwt(token, nowMs);
    if (!jwtPayload) {
      // Check if structurally valid but expired
      try {
        const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
        if (typeof parsed?.exp === 'number' && parsed.exp <= Math.floor(nowMs / 1000)) {
          return { valid: false, reason: 'expired' };
        }
      } catch {}
      return { valid: false, reason: 'invalid' };
    }

    return runLocked(() => {
      const store = readPayloadUnsafe();
      const rec = store.sessions.find((s) => s.sessionId === jwtPayload.sid);
      if (!rec) {
        return { valid: false as const, reason: 'revoked' as const };
      }
      if (rec.revokedAt) {
        return { valid: false as const, reason: 'revoked' as const };
      }
      const userKey = rec.userId.toLowerCase();
      const activeVersion = store.userTokenVersions[userKey] ?? 1;
      if (
        rec.userId.toLowerCase() !== jwtPayload.sub.toLowerCase() ||
        rec.tokenVersion !== jwtPayload.tv ||
        activeVersion !== jwtPayload.tv
      ) {
        return { valid: false as const, reason: 'revoked' as const };
      }
      const expMs = Date.parse(rec.expiresAt);
      if (!Number.isFinite(expMs) || expMs <= nowMs) {
        return { valid: false as const, reason: 'expired' as const };
      }

      return {
        valid: true as const,
        context: {
          sessionId: rec.sessionId,
          userId: rec.userId,
          primaryRole: rec.primaryRole,
          tokenVersion: rec.tokenVersion,
          csrfToken: rec.csrfToken,
          issuedAt: rec.issuedAt,
          expiresAt: rec.expiresAt,
          authMethod: opts?.authMethod || 'cookie'
        }
      };
    });
  }

  async function revokeSession(sessionId: string, reason = 'logout'): Promise<boolean> {
    if (!sessionId) return false;
    return runLocked(() => {
      const store = readPayloadUnsafe();
      let changed = false;
      const nowIso = new Date().toISOString();
      store.sessions = store.sessions.map((s) => {
        if (s.sessionId === sessionId && !s.revokedAt) {
          changed = true;
          return { ...s, revokedAt: nowIso, revokedReason: reason };
        }
        return s;
      });
      if (changed) {
        writePayloadUnsafe(store);
      }
      return changed;
    });
  }

  async function revokeUserSessions(
    userId: string,
    reason = 'security_invalidation',
    exceptSessionId?: string
  ): Promise<number> {
    const cleanId = String(userId || '').trim().toLowerCase();
    if (!cleanId) return 0;
    return runLocked(() => {
      const store = readPayloadUnsafe();
      const nowIso = new Date().toISOString();
      if (!exceptSessionId) {
        store.userTokenVersions[cleanId] = (store.userTokenVersions[cleanId] ?? 1) + 1;
      }
      let revokedCount = 0;
      store.sessions = store.sessions.map((s) => {
        if (
          s.userId.toLowerCase() === cleanId &&
          !s.revokedAt &&
          (!exceptSessionId || s.sessionId !== exceptSessionId)
        ) {
          revokedCount += 1;
          return { ...s, revokedAt: nowIso, revokedReason: reason };
        }
        return s;
      });
      writePayloadUnsafe(store);
      return revokedCount;
    });
  }

  return {
    createSession,
    verifyToken,
    revokeSession,
    revokeUserSessions,
    defaultTtlSeconds
  };
}

export type SessionStore = ReturnType<typeof createSessionStore>;
