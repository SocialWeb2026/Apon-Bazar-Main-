import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

process.env.APON_SKIP_SERVER_LISTEN = '1';

import { createAponBazarApp } from '../server';
import { createSessionStore, verifyCsrfForCookieMutation } from '../src/server/sessionStore';
import { FIXED_SUPER_ADMIN_ID } from '../src/types';

interface CookieJar {
  sessionToken: string;
  csrfToken: string;
  rawCookieHeader: string;
}

function extractCookiesFromResponse(res: Response): CookieJar {
  const getSetCookieFn = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const rawList: string[] =
    typeof getSetCookieFn === 'function'
      ? getSetCookieFn.call(res.headers)
      : res.headers.get('set-cookie')
      ? [res.headers.get('set-cookie') as string]
      : [];

  let sessionToken = '';
  let csrfToken = '';

  for (const headerLine of rawList) {
    const firstPart = headerLine.split(';')[0] || '';
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = firstPart.slice(0, eqIdx).trim();
    const value = decodeURIComponent(firstPart.slice(eqIdx + 1).trim());
    if (name === 'apon_session') sessionToken = value;
    if (name === 'apon_csrf') csrfToken = value;
  }

  const parts: string[] = [];
  if (sessionToken) parts.push(`apon_session=${encodeURIComponent(sessionToken)}`);
  if (csrfToken) parts.push(`apon_csrf=${encodeURIComponent(csrfToken)}`);

  return {
    sessionToken,
    csrfToken,
    rawCookieHeader: parts.join('; ')
  };
}

async function startEphemeralServer(options: {
  dataDir: string;
  sessionTtlSeconds?: number;
  sessionSecret?: string;
}) {
  const { app, sessionStore, stores } = await createAponBazarApp({
    dataDir: options.dataDir,
    sessionTtlSeconds: options.sessionTtlSeconds ?? 3600,
    sessionSecret: options.sessionSecret ?? 'stage2b-test-signing-secret-ephemeral',
    skipViteMiddleware: true,
    disableStaticDist: true
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    server,
    sessionStore,
    stores,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      )
  };
}

async function loginViaApi(baseUrl: string, identifier: string, password: string) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password })
  });
  const body = await res.json().catch(() => null);
  const cookies = extractCookiesFromResponse(res);
  return { res, body, cookies };
}

function cookieHeaders(
  jar: CookieJar,
  options: { includeCsrf?: boolean; origin?: string | null; extra?: Record<string, string> } = {}
): Record<string, string> {
  const headers: Record<string, string> = {
    Cookie: jar.rawCookieHeader,
    ...(options.extra || {})
  };
  if (options.includeCsrf !== false && jar.csrfToken) {
    headers['X-CSRF-Token'] = jar.csrfToken;
    headers['X-Requested-With'] = 'XMLHttpRequest';
  }
  if (options.origin) {
    headers['Origin'] = options.origin;
  }
  return headers;
}

async function runTests() {
  let passed = 0;
  const tempDirs: string[] = [];

  const test = async (name: string, fn: () => Promise<void> | void) => {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  const makeTempDir = (prefix: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  try {
    // Primary server instance for security & regression tests
    const primaryDir = makeTempDir('apon-stage2b-main-');
    const srv = await startEphemeralServer({ dataDir: primaryDir });
    const baseUrl = srv.baseUrl;

    try {
      const saDefaultCredential = ['Admin', '@', '2026'].join('');
      const companyDefaultCredential = ['12', '34', '56', '78'].join('');
      const custCredential = 'CustPass@2026';
      const mdCredential = 'MdExec@2026';

      // Create Customer & Managing Director accounts for multi-role tests
      const saLogin = await loginViaApi(baseUrl, FIXED_SUPER_ADMIN_ID, saDefaultCredential);
      assert.equal(saLogin.res.status, 200);
      assert.equal(saLogin.body?.authenticated, true);
      assert.ok(saLogin.cookies.sessionToken, 'Super Admin login must issue apon_session cookie');
      assert.ok(saLogin.cookies.csrfToken, 'Super Admin login must issue apon_csrf cookie');

      // Register a customer via /api/auth/register
      const custRegRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Stage 2B Customer',
          mobileNumber: '01755001122',
          email: 'stage2b.customer@aponbazar.test',
          password: custCredential,
          primaryRole: 'customer'
        })
      });
      assert.equal(custRegRes.status, 201);
      const custRegJson = await custRegRes.json();
      const customerId = custRegJson?.user?.id as string;
      assert.ok(customerId, 'Customer registration should return created user id');
      const custCookiesFromReg = extractCookiesFromResponse(custRegRes);
      assert.ok(custCookiesFromReg.sessionToken, 'Customer registration should issue session cookie');

      // Register a second customer to test cross-customer isolation
      const cust2RegRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Stage 2B Other Customer',
          mobileNumber: '01755009988',
          email: 'stage2b.other@aponbazar.test',
          password: custCredential,
          primaryRole: 'customer'
        })
      });
      assert.equal(cust2RegRes.status, 201);
      const cust2RegJson = await cust2RegRes.json();
      const otherCustomerId = cust2RegJson?.user?.id as string;
      assert.ok(otherCustomerId);

      // Create a Managing Director account via Super Admin
      const mdCreateRes = await fetch(`${baseUrl}/api/admin/active-users`, {
        method: 'POST',
        headers: cookieHeaders(saLogin.cookies, {
          origin: baseUrl,
          extra: { 'Content-Type': 'application/json' }
        }),
        body: JSON.stringify({
          fullName: 'Stage 2B Managing Director',
          mobileNumber: '01766001122',
          email: 'stage2b.md@aponbazar.test',
          password: mdCredential,
          primaryRole: 'managing_director',
          roles: ['managing_director']
        })
      });
      assert.equal(mdCreateRes.status, 201);

      const custLogin = await loginViaApi(baseUrl, 'stage2b.customer@aponbazar.test', custCredential);
      assert.equal(custLogin.res.status, 200);
      assert.equal(custLogin.body?.authenticated, true);

      const mdLogin = await loginViaApi(baseUrl, 'stage2b.md@aponbazar.test', mdCredential);
      assert.equal(mdLogin.res.status, 200);
      assert.equal(mdLogin.body?.authenticated, true);

      // 1. Valid authenticated session succeeds on protected endpoints (cookie AND Bearer)
      await test('1. Valid authenticated session (cookie & Bearer) succeeds on protected endpoints', async () => {
        const cookieProfile = await fetch(`${baseUrl}/api/profile/${encodeURIComponent(customerId)}`, {
          headers: cookieHeaders(custLogin.cookies, { includeCsrf: false })
        });
        assert.equal(cookieProfile.status, 200);
        const cookieProfileJson = await cookieProfile.json();
        assert.equal(cookieProfileJson?.user?.id, customerId);

        const bearerAdmin = await fetch(`${baseUrl}/api/admin/active-users`, {
          headers: { Authorization: `Bearer ${saLogin.cookies.sessionToken}` }
        });
        assert.equal(bearerAdmin.status, 200);
        const bearerAdminJson = await bearerAdmin.json();
        assert.equal(bearerAdminJson?.success, true);
        assert.ok(Array.isArray(bearerAdminJson?.data));
      });

      // 2. Unauthenticated requests to all protected endpoints return 401
      await test('2. Unauthenticated requests to protected endpoints return 401', async () => {
        const protectedGets = [
          '/api/auth/session',
          '/api/auth/me',
          '/api/admin/active-users',
          `/api/profile/${encodeURIComponent(FIXED_SUPER_ADMIN_ID)}`,
          '/api/finance/overview',
          '/api/applications',
          '/api/md/executive-overview',
          '/api/network/tree',
          '/api/super-admin/riders',
          '/api/super-admin/dealers'
        ];
        for (const ep of protectedGets) {
          const res = await fetch(`${baseUrl}${ep}`);
          assert.equal(res.status, 401, `Expected 401 for unauthenticated GET ${ep}, got ${res.status}`);
        }
      });

      // 3. Invalid / forged / tampered session cookie or Bearer token returns 401
      await test('3. Invalid or tampered cookie / Bearer token returns 401', async () => {
        const tamperedBearer = `${saLogin.cookies.sessionToken.slice(0, -4)}XXXX`;
        const resBearer = await fetch(`${baseUrl}/api/admin/active-users`, {
          headers: { Authorization: `Bearer ${tamperedBearer}` }
        });
        assert.equal(resBearer.status, 401);

        const resFakeCookie = await fetch(`${baseUrl}/api/auth/session`, {
          headers: { Cookie: 'apon_session=forged.jwt.token' }
        });
        assert.equal(resFakeCookie.status, 401);
      });

      // 4. Expired session returns 401
      await test('4. Expired session returns 401', async () => {
        const shortDir = makeTempDir('apon-stage2b-ttl-');
        const shortSrv = await startEphemeralServer({
          dataDir: shortDir,
          sessionTtlSeconds: 1
        });
        try {
          const shortLogin = await loginViaApi(
            shortSrv.baseUrl,
            FIXED_SUPER_ADMIN_ID,
            saDefaultCredential
          );
          assert.equal(shortLogin.res.status, 200);

          const beforeExpiry = await fetch(`${shortSrv.baseUrl}/api/auth/session`, {
            headers: cookieHeaders(shortLogin.cookies, { includeCsrf: false })
          });
          assert.equal(beforeExpiry.status, 200);

          // Wait > 1.5s for 1s JWT/session TTL to expire
          await new Promise((r) => setTimeout(r, 1500));

          const afterExpirySession = await fetch(`${shortSrv.baseUrl}/api/auth/session`, {
            headers: cookieHeaders(shortLogin.cookies, { includeCsrf: false })
          });
          assert.equal(afterExpirySession.status, 401);

          const afterExpiryAdmin = await fetch(`${shortSrv.baseUrl}/api/admin/active-users`, {
            headers: { Authorization: `Bearer ${shortLogin.cookies.sessionToken}` }
          });
          assert.equal(afterExpiryAdmin.status, 401);
        } finally {
          await shortSrv.close();
        }
      });

      // 5. Logout revokes session server-side; old cookie/Bearer token returns 401
      await test('5. Logout revokes session and old token reuse returns 401', async () => {
        const tempLogin = await loginViaApi(
          baseUrl,
          'stage2b.customer@aponbazar.test',
          custCredential
        );
        assert.equal(tempLogin.res.status, 200);

        const activeCheck = await fetch(`${baseUrl}/api/auth/session`, {
          headers: cookieHeaders(tempLogin.cookies, { includeCsrf: false })
        });
        assert.equal(activeCheck.status, 200);

        const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: cookieHeaders(tempLogin.cookies, { origin: baseUrl })
        });
        assert.equal(logoutRes.status, 200);
        const setCookieJoined = (
          logoutRes.headers.getSetCookie?.() || [logoutRes.headers.get('set-cookie') || '']
        ).join(';');
        assert.ok(setCookieJoined.includes('Max-Age=0'), 'Logout must clear session cookies');

        const reuseCookie = await fetch(`${baseUrl}/api/auth/session`, {
          headers: cookieHeaders(tempLogin.cookies, { includeCsrf: false })
        });
        assert.equal(reuseCookie.status, 401);

        const reuseBearer = await fetch(`${baseUrl}/api/profile/${encodeURIComponent(customerId)}`, {
          headers: { Authorization: `Bearer ${tempLogin.cookies.sessionToken}` }
        });
        assert.equal(reuseBearer.status, 401);
      });

      // 6. Forged x-user-id header is ignored (unauth -> 401; Customer spoofing SA -> 403)
      await test('6. Forged x-user-id header cannot authenticate or escalate privileges', async () => {
        const unauthSpoof = await fetch(`${baseUrl}/api/admin/active-users`, {
          headers: {
            'x-user-id': FIXED_SUPER_ADMIN_ID,
            'x-user-role': 'super_admin'
          }
        });
        assert.equal(unauthSpoof.status, 401);

        const custSpoofAdmin = await fetch(`${baseUrl}/api/admin/active-users`, {
          headers: cookieHeaders(custLogin.cookies, {
            includeCsrf: false,
            extra: {
              'x-user-id': FIXED_SUPER_ADMIN_ID,
              'x-user-role': 'super_admin'
            }
          })
        });
        assert.equal(custSpoofAdmin.status, 403);
      });

      // 7. Forged x-user-role / requestorId / requestorRole cannot escalate privileges
      await test('7. Forged x-user-role / requestorId / requestorRole params are ignored', async () => {
        const unauthQuerySpoof = await fetch(
          `${baseUrl}/api/applications?requestorId=${FIXED_SUPER_ADMIN_ID}&requestorRole=super_admin`
        );
        assert.equal(unauthQuerySpoof.status, 401);

        const custQuerySpoof = await fetch(
          `${baseUrl}/api/applications?requestorId=${FIXED_SUPER_ADMIN_ID}&requestorRole=super_admin`,
          {
            headers: cookieHeaders(custLogin.cookies, {
              includeCsrf: false,
              extra: {
                'x-user-role': 'super_admin',
                'x-user-id': FIXED_SUPER_ADMIN_ID
              }
            })
          }
        );
        assert.equal(custQuerySpoof.status, 403);

        const custBodySpoof = await fetch(`${baseUrl}/api/super-admin/company-settings`, {
          method: 'PUT',
          headers: cookieHeaders(custLogin.cookies, {
            origin: baseUrl,
            extra: {
              'Content-Type': 'application/json',
              'x-user-role': 'super_admin',
              'x-user-id': FIXED_SUPER_ADMIN_ID
            }
          }),
          body: JSON.stringify({
            requestorId: FIXED_SUPER_ADMIN_ID,
            requestorRole: 'super_admin',
            companyName: 'HACKED'
          })
        });
        assert.equal(custBodySpoof.status, 403);
      });

      // 8. Attempted AANO-SADMIN-001 impersonation in headers/query/body returns 403
      await test('8. Attempted AANO-SADMIN-001 impersonation by Customer or MD returns 403', async () => {
        // Customer tries updating Super Admin profile via targetUserId in body
        const custPatchSa = await fetch(`${baseUrl}/api/profile`, {
          method: 'PATCH',
          headers: cookieHeaders(custLogin.cookies, {
            origin: baseUrl,
            extra: {
              'Content-Type': 'application/json',
              'x-user-id': FIXED_SUPER_ADMIN_ID,
              'x-user-role': 'super_admin'
            }
          }),
          body: JSON.stringify({
            targetUserId: FIXED_SUPER_ADMIN_ID,
            fullName: 'Impersonated'
          })
        });
        assert.equal(custPatchSa.status, 403);

        // MD tries changing Super Admin password
        const mdPwSa = await fetch(`${baseUrl}/api/admin/change-password`, {
          method: 'POST',
          headers: cookieHeaders(mdLogin.cookies, {
            origin: baseUrl,
            extra: {
              'Content-Type': 'application/json',
              'x-user-id': FIXED_SUPER_ADMIN_ID,
              'x-user-role': 'super_admin'
            }
          }),
          body: JSON.stringify({
            targetUserId: FIXED_SUPER_ADMIN_ID,
            newPassword: 'HijackedPassword@1'
          })
        });
        assert.equal(mdPwSa.status, 403);
      });

      // 9. Customer attempting Admin, Finance, MD, Applications, full Tree, or another user's profile -> 403
      await test('9. Customer denied Admin, Finance, MD, Applications, full Tree, and other user profiles (403)', async () => {
        const forbiddenEndpoints = [
          '/api/admin/active-users',
          '/api/finance/overview',
          '/api/md/executive-overview',
          '/api/applications',
          '/api/network/tree',
          `/api/profile/${encodeURIComponent(FIXED_SUPER_ADMIN_ID)}`,
          `/api/profile/${encodeURIComponent(otherCustomerId)}`
        ];
        for (const ep of forbiddenEndpoints) {
          const res = await fetch(`${baseUrl}${ep}`, {
            headers: cookieHeaders(custLogin.cookies, { includeCsrf: false })
          });
          assert.equal(res.status, 403, `Expected 403 for Customer GET ${ep}, got ${res.status}`);
        }
      });

      // 10. Page-refresh persistence via /api/auth/session
      await test('10. Page-refresh persistence restores active session and rejects revoked session', async () => {
        const refreshRes = await fetch(`${baseUrl}/api/auth/session`, {
          headers: cookieHeaders(mdLogin.cookies, { includeCsrf: false })
        });
        assert.equal(refreshRes.status, 200);
        const refreshJson = await refreshRes.json();
        assert.equal(refreshJson?.authenticated, true);
        assert.equal(refreshJson?.user?.primaryRole, 'managing_director');
        assert.equal(refreshJson?.user?.email, 'stage2b.md@aponbazar.test');
      });

      // 11. Legitimate login regression (AANO-SADMIN-001 & AB-1000000001..007) + password change session revocation
      await test('11. Legitimate Super Admin & AB-1000000001..007 login + password change revokes old sessions', async () => {
        for (let seq = 1; seq <= 7; seq += 1) {
          const cid = `AB-100000000${seq}`;
          const login = await loginViaApi(baseUrl, cid, companyDefaultCredential);
          assert.equal(login.res.status, 200, `Login should succeed for ${cid}`);
          assert.equal(login.body?.authenticated, true);
          assert.ok(login.cookies.sessionToken, `Session cookie should be issued for ${cid}`);

          const sessRes = await fetch(`${baseUrl}/api/auth/session`, {
            headers: cookieHeaders(login.cookies, { includeCsrf: false })
          });
          assert.equal(sessRes.status, 200);

          const outRes = await fetch(`${baseUrl}/api/auth/logout`, {
            method: 'POST',
            headers: cookieHeaders(login.cookies, { origin: baseUrl })
          });
          assert.equal(outRes.status, 200);
        }

        // Password change revokes prior active session for the same user
        const custSessionA = await loginViaApi(
          baseUrl,
          'stage2b.customer@aponbazar.test',
          custCredential
        );
        const custSessionB = await loginViaApi(
          baseUrl,
          'stage2b.customer@aponbazar.test',
          custCredential
        );
        assert.equal(custSessionA.res.status, 200);
        assert.equal(custSessionB.res.status, 200);

        const newCustCredential = 'CustPassNew@2026';
        const pwChangeRes = await fetch(`${baseUrl}/api/auth/change-password`, {
          method: 'POST',
          headers: cookieHeaders(custSessionA.cookies, {
            origin: baseUrl,
            extra: { 'Content-Type': 'application/json' }
          }),
          body: JSON.stringify({
            identifierOrUserId: customerId,
            currentPassword: custCredential,
            newPassword: newCustCredential
          })
        });
        assert.equal(pwChangeRes.status, 200);
        const rotatedCookies = extractCookiesFromResponse(pwChangeRes);
        assert.ok(rotatedCookies.sessionToken, 'Self password change should issue a fresh session');

        // Old Session B MUST be rejected with 401
        const oldBCheck = await fetch(`${baseUrl}/api/auth/session`, {
          headers: cookieHeaders(custSessionB.cookies, { includeCsrf: false })
        });
        assert.equal(oldBCheck.status, 401);

        // Fresh rotated session MUST still work
        const freshCheck = await fetch(`${baseUrl}/api/auth/session`, {
          headers: cookieHeaders(rotatedCookies, { includeCsrf: false })
        });
        assert.equal(freshCheck.status, 200);
      });

      // 12. Super Admin AANO-SADMIN-001 immutability + MD vs Super Admin separation + CSRF check
      await test('12. Super Admin immutability, MD vs Super Admin separation, and CSRF enforcement', async () => {
        // MD can access /api/md/executive-overview
        const mdOk = await fetch(`${baseUrl}/api/md/executive-overview`, {
          headers: cookieHeaders(mdLogin.cookies, { includeCsrf: false })
        });
        assert.equal(mdOk.status, 200);

        // MD gets 403 on Super Admin endpoints
        const mdBlockedAdmin = await fetch(`${baseUrl}/api/admin/active-users`, {
          headers: cookieHeaders(mdLogin.cookies, { includeCsrf: false })
        });
        assert.equal(mdBlockedAdmin.status, 403);

        const mdBlockedApps = await fetch(`${baseUrl}/api/applications`, {
          headers: cookieHeaders(mdLogin.cookies, { includeCsrf: false })
        });
        assert.equal(mdBlockedApps.status, 403);

        // Immutable AANO-SADMIN-001 cannot be deleted or suspended even by Super Admin
        const delSaRes = await fetch(
          `${baseUrl}/api/admin/active-users/${encodeURIComponent(FIXED_SUPER_ADMIN_ID)}`,
          {
            method: 'DELETE',
            headers: cookieHeaders(saLogin.cookies, { origin: baseUrl })
          }
        );
        assert.equal(delSaRes.status, 403);

        const suspSaRes = await fetch(
          `${baseUrl}/api/admin/active-users/${encodeURIComponent(FIXED_SUPER_ADMIN_ID)}/status`,
          {
            method: 'PATCH',
            headers: cookieHeaders(saLogin.cookies, {
              origin: baseUrl,
              extra: { 'Content-Type': 'application/json' }
            }),
            body: JSON.stringify({ accountStatus: 'suspended', reason: 'test' })
          }
        );
        assert.equal(suspSaRes.status, 403);

        // Cookie-authenticated mutation without CSRF token & X-Requested-With -> 403
        const missingCsrfRes = await fetch(`${baseUrl}/api/profile`, {
          method: 'PATCH',
          headers: {
            Cookie: saLogin.cookies.rawCookieHeader,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'CSRF Test' })
        });
        assert.equal(missingCsrfRes.status, 403);
      });

      // 13. Strict CSRF Security Matrix (all 8 required scenarios + safe methods + POST/PUT/PATCH/DELETE)
      await test('13. Strict CSRF validation enforces cookie + header + Origin and rejects X-Requested-With bypass', async () => {
        const csrfUserLogin = await loginViaApi(
          baseUrl,
          'stage2b.other@aponbazar.test',
          custCredential
        );
        assert.equal(csrfUserLogin.res.status, 200);
        const jar = csrfUserLogin.cookies;
        const parsedHost = new URL(baseUrl).host;

        // Safe methods (GET, HEAD, OPTIONS) remain unaffected without CSRF header
        for (const safeMethod of ['GET', 'HEAD', 'OPTIONS'] as const) {
          const safeRes = await fetch(`${baseUrl}/api/auth/session`, {
            method: safeMethod,
            headers: { Cookie: jar.rawCookieHeader }
          });
          assert.notEqual(safeRes.status, 403, `Safe method ${safeMethod} must not fail CSRF`);
        }

        // Scenario 1 & 8: Valid session + Valid CSRF cookie + matching X-CSRF-Token header = Pass
        const validPatch = await fetch(`${baseUrl}/api/profile`, {
          method: 'PATCH',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-CSRF-Token': jar.csrfToken,
            Origin: baseUrl,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'Stage 2B Other Customer' })
        });
        assert.equal(validPatch.status, 200);

        const validPut = await fetch(`${baseUrl}/api/profile`, {
          method: 'PUT',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-CSRF-Token': jar.csrfToken,
            Origin: baseUrl,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'Stage 2B Other Customer' })
        });
        assert.equal(validPut.status, 200);

        // Scenario 2: CSRF cookie missing (even with valid Origin + X-CSRF-Token header) = Reject (403)
        const missingCookieRes = await fetch(`${baseUrl}/api/profile`, {
          method: 'PATCH',
          headers: {
            Cookie: `apon_session=${encodeURIComponent(jar.sessionToken)}`,
            'X-CSRF-Token': jar.csrfToken,
            Origin: baseUrl,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'No CSRF Cookie' })
        });
        assert.equal(missingCookieRes.status, 403);

        // Scenario 3: CSRF header missing (both cookies + valid Origin present, no X-CSRF-Token) = Reject (403)
        const missingHeaderRes = await fetch(`${baseUrl}/api/profile`, {
          method: 'PUT',
          headers: {
            Cookie: jar.rawCookieHeader,
            Origin: baseUrl,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'No CSRF Header' })
        });
        assert.equal(missingHeaderRes.status, 403);

        // Scenario 4: Mismatched CSRF token (header != cookie, valid Origin present) = Reject (403)
        const mismatchHeaderRes = await fetch(`${baseUrl}/api/profile`, {
          method: 'PATCH',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-CSRF-Token': 'wrong-csrf-token-value',
            Origin: baseUrl,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'Mismatch CSRF Header' })
        });
        assert.equal(mismatchHeaderRes.status, 403);

        // Scenario 4b: Forged matching cookie & header that do not match server session csrfToken (valid Origin present) = Reject (403)
        const forgedPair = 'attacker-forged-csrf-token-1234';
        const forgedMatchRes = await fetch(`${baseUrl}/api/profile`, {
          method: 'PATCH',
          headers: {
            Cookie: `apon_session=${encodeURIComponent(jar.sessionToken)}; apon_csrf=${encodeURIComponent(forgedPair)}`,
            'X-CSRF-Token': forgedPair,
            Origin: baseUrl,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'Forged Matching Pair' })
        });
        assert.equal(forgedMatchRes.status, 403);

        // Scenario 5: X-Requested-With only (without X-CSRF-Token, even with valid Origin) = Reject (403)
        const xrwWithBothCookies = await fetch(`${baseUrl}/api/profile`, {
          method: 'PATCH',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-Requested-With': 'XMLHttpRequest',
            Origin: baseUrl,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'XRW Bypass Attempt 1' })
        });
        assert.equal(xrwWithBothCookies.status, 403);

        const xrwSessionOnly = await fetch(`${baseUrl}/api/auth/change-password`, {
          method: 'POST',
          headers: {
            Cookie: `apon_session=${encodeURIComponent(jar.sessionToken)}`,
            'X-Requested-With': 'XMLHttpRequest',
            Origin: baseUrl,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            identifierOrUserId: otherCustomerId,
            currentPassword: custCredential,
            newPassword: 'AnotherPass@2026'
          })
        });
        assert.equal(xrwSessionOnly.status, 403);

        // Scenario 6: Invalid Origin (cross-origin, malformed, null, scheme mismatch, unsupported protocol) = Reject (403)
        const crossOriginRes = await fetch(`${baseUrl}/api/profile`, {
          method: 'PATCH',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-CSRF-Token': jar.csrfToken,
            Origin: `https://evil.${parsedHost}.attacker.example`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'Cross Origin Attempt' })
        });
        assert.equal(crossOriginRes.status, 403);

        const malformedOriginRes = await fetch(`${baseUrl}/api/profile`, {
          method: 'PATCH',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-CSRF-Token': jar.csrfToken,
            Origin: 'not-a-valid-origin',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'Malformed Origin Attempt' })
        });
        assert.equal(malformedOriginRes.status, 403);

        const nullOriginRes = await fetch(`${baseUrl}/api/profile`, {
          method: 'PATCH',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-CSRF-Token': jar.csrfToken,
            Origin: 'null',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'Null Origin Attempt' })
        });
        assert.equal(nullOriginRes.status, 403);

        const unsupportedProtoOriginRes = await fetch(`${baseUrl}/api/profile`, {
          method: 'PATCH',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-CSRF-Token': jar.csrfToken,
            Origin: `ftp://${parsedHost}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'Unsupported Protocol Origin' })
        });
        assert.equal(unsupportedProtoOriginRes.status, 403);

        const schemeMismatchRes = await fetch(`${baseUrl}/api/profile`, {
          method: 'PATCH',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-CSRF-Token': jar.csrfToken,
            Origin: `https://${parsedHost}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'HTTPS Origin on HTTP Server' })
        });
        assert.equal(schemeMismatchRes.status, 403);

        // Scenario 7: Valid session + valid CSRF but MISSING Origin across PATCH/PUT/POST/DELETE/logout = Reject (403)
        const missingOriginPatch = await fetch(`${baseUrl}/api/profile`, {
          method: 'PATCH',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-CSRF-Token': jar.csrfToken,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'Missing Origin Patch' })
        });
        assert.equal(missingOriginPatch.status, 403);

        const missingOriginPut = await fetch(`${baseUrl}/api/profile`, {
          method: 'PUT',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-CSRF-Token': jar.csrfToken,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'Missing Origin Put' })
        });
        assert.equal(missingOriginPut.status, 403);

        const missingOriginPost = await fetch(`${baseUrl}/api/auth/change-password`, {
          method: 'POST',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-CSRF-Token': jar.csrfToken,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            identifierOrUserId: otherCustomerId,
            currentPassword: custCredential,
            newPassword: 'AnotherPass@2026'
          })
        });
        assert.equal(missingOriginPost.status, 403);

        const missingOriginDelete = await fetch(
          `${baseUrl}/api/admin/active-users/${encodeURIComponent(otherCustomerId)}`,
          {
            method: 'DELETE',
            headers: {
              Cookie: saLogin.cookies.rawCookieHeader,
              'X-CSRF-Token': saLogin.cookies.csrfToken
            }
          }
        );
        assert.equal(missingOriginDelete.status, 403);

        const missingOriginLogout = await fetch(`${baseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-CSRF-Token': jar.csrfToken
          }
        });
        assert.equal(missingOriginLogout.status, 403);

        // Scenario 7b: Invalid CSRF with valid Origin across POST, DELETE, and active cookie logout = Reject (403)
        const invalidCsrfPost = await fetch(`${baseUrl}/api/auth/change-password`, {
          method: 'POST',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-CSRF-Token': 'invalid-csrf-token',
            Origin: baseUrl,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            identifierOrUserId: otherCustomerId,
            currentPassword: custCredential,
            newPassword: 'AnotherPass@2026'
          })
        });
        assert.equal(invalidCsrfPost.status, 403);

        const invalidCsrfDelete = await fetch(
          `${baseUrl}/api/admin/active-users/${encodeURIComponent(otherCustomerId)}`,
          {
            method: 'DELETE',
            headers: {
              Cookie: saLogin.cookies.rawCookieHeader,
              'X-CSRF-Token': 'invalid-csrf-token',
              Origin: baseUrl
            }
          }
        );
        assert.equal(invalidCsrfDelete.status, 403);

        const invalidCsrfLogout = await fetch(`${baseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-Requested-With': 'XMLHttpRequest',
            Origin: baseUrl
          }
        });
        assert.equal(invalidCsrfLogout.status, 403);

        // Scenario 8: Reverse Proxy (X-Forwarded-Host + X-Forwarded-Proto) validation & Bearer mutation compatibility
        const trustedProxyPatch = await fetch(`${baseUrl}/api/profile`, {
          method: 'PATCH',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-CSRF-Token': jar.csrfToken,
            'X-Forwarded-Host': 'proxy.aponbazar.test',
            'X-Forwarded-Proto': 'https',
            Origin: 'https://proxy.aponbazar.test',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'Stage 2B Other Customer' })
        });
        assert.equal(trustedProxyPatch.status, 200);

        const multiHostProxyAttack = await fetch(`${baseUrl}/api/profile`, {
          method: 'PATCH',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-CSRF-Token': jar.csrfToken,
            'X-Forwarded-Host': 'evil.attacker.test, proxy.aponbazar.test',
            'X-Forwarded-Proto': 'https',
            Origin: 'https://evil.attacker.test',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'Multi Host Smuggle Attempt' })
        });
        assert.equal(multiHostProxyAttack.status, 403);

        const multiProtoProxyAttack = await fetch(`${baseUrl}/api/profile`, {
          method: 'PATCH',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-CSRF-Token': jar.csrfToken,
            'X-Forwarded-Host': 'proxy.aponbazar.test',
            'X-Forwarded-Proto': 'http, https',
            Origin: 'https://proxy.aponbazar.test',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'Multi Proto Smuggle Attempt' })
        });
        assert.equal(multiProtoProxyAttack.status, 403);

        const insecureOriginOverHttpsProxy = await fetch(`${baseUrl}/api/profile`, {
          method: 'PATCH',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-CSRF-Token': jar.csrfToken,
            'X-Forwarded-Host': 'proxy.aponbazar.test',
            'X-Forwarded-Proto': 'https',
            Origin: 'http://proxy.aponbazar.test',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'HTTP Downgrade Origin' })
        });
        assert.equal(insecureOriginOverHttpsProxy.status, 403);

        const untrustedProxyHostCheck = verifyCsrfForCookieMutation(
          {
            method: 'PATCH',
            secure: false,
            headers: {
              host: '127.0.0.1:3000',
              'x-forwarded-host': 'spoofed.proxy.test',
              origin: 'https://spoofed.proxy.test',
              cookie: jar.rawCookieHeader,
              'x-csrf-token': jar.csrfToken
            },
            app: { get: () => false }
          } as any,
          {
            sessionId: 'ses_unit',
            userId: otherCustomerId,
            primaryRole: 'customer',
            tokenVersion: 1,
            csrfToken: jar.csrfToken,
            issuedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            authMethod: 'cookie'
          }
        );
        assert.equal(untrustedProxyHostCheck.valid, false);

        const untrustedProxyProtoCheck = verifyCsrfForCookieMutation(
          {
            method: 'PATCH',
            secure: false,
            headers: {
              host: '127.0.0.1:3000',
              'x-forwarded-proto': 'https',
              origin: 'https://127.0.0.1:3000',
              cookie: jar.rawCookieHeader,
              'x-csrf-token': jar.csrfToken
            },
            app: { get: () => false }
          } as any,
          {
            sessionId: 'ses_unit',
            userId: otherCustomerId,
            primaryRole: 'customer',
            tokenVersion: 1,
            csrfToken: jar.csrfToken,
            issuedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            authMethod: 'cookie'
          }
        );
        assert.equal(untrustedProxyProtoCheck.valid, false);

        // Bearer authentication remains unaffected on state-changing requests even without Origin/CSRF
        const bearerPatch = await fetch(`${baseUrl}/api/profile`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${jar.sessionToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fullName: 'Stage 2B Other Customer' })
        });
        assert.equal(bearerPatch.status, 200);

        // Verify session remained active after rejected logouts, then succeeds with valid Origin + CSRF
        const stillActive = await fetch(`${baseUrl}/api/auth/session`, {
          headers: { Cookie: jar.rawCookieHeader }
        });
        assert.equal(stillActive.status, 200);

        const validLogout = await fetch(`${baseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: {
            Cookie: jar.rawCookieHeader,
            'X-CSRF-Token': jar.csrfToken,
            Origin: baseUrl
          }
        });
        assert.equal(validLogout.status, 200);
      });

      // 14. Production session signing secret safety (fail-fast without silent ephemeral fallback)
      await test('14. Production environment fails fast when SESSION_SECRET / AUTH_JWT_SECRET is missing or weak', async () => {
        const prevNodeEnv = process.env.NODE_ENV;
        const prevSessionSecret = process.env.SESSION_SECRET;
        const prevAuthJwtSecret = process.env.AUTH_JWT_SECRET;
        const secretTestDir = makeTempDir('apon-stage2b-secret-');
        const secretStorePath = path.join(secretTestDir, 'auth-sessions.json');

        try {
          process.env.NODE_ENV = 'production';
          delete process.env.SESSION_SECRET;
          delete process.env.AUTH_JWT_SECRET;

          assert.throws(
            () => createSessionStore({ storePath: secretStorePath }),
            /Missing SESSION_SECRET/i
          );

          process.env.SESSION_SECRET = 'short-secret';
          assert.throws(
            () => createSessionStore({ storePath: secretStorePath }),
            /too short/i
          );

          process.env.SESSION_SECRET = 'apon-bazar-production-test-signing-secret-32chars-ok';
          const prodStore = createSessionStore({ storePath: secretStorePath });
          const issued = await prodStore.createSession({
            userId: FIXED_SUPER_ADMIN_ID,
            primaryRole: 'super_admin'
          });
          const verified = await prodStore.verifyToken(issued.token, { authMethod: 'cookie' });
          assert.equal(verified.valid, true);

          process.env.NODE_ENV = 'development';
          delete process.env.SESSION_SECRET;
          delete process.env.AUTH_JWT_SECRET;
          const devStore = createSessionStore({ storePath: secretStorePath });
          assert.ok(devStore, 'Development environment retains ephemeral fallback signing secret');
        } finally {
          if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
          else process.env.NODE_ENV = prevNodeEnv;
          if (prevSessionSecret === undefined) delete process.env.SESSION_SECRET;
          else process.env.SESSION_SECRET = prevSessionSecret;
          if (prevAuthJwtSecret === undefined) delete process.env.AUTH_JWT_SECRET;
          else process.env.AUTH_JWT_SECRET = prevAuthJwtSecret;
        }
      });

      console.log(`\nALL STAGE 2B AUTH & SESSION SECURITY TESTS PASSED (${passed} passed).`);
    } finally {
      await srv.close();
    }
  } finally {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

runTests().catch((err) => {
  console.error('STAGE 2B TEST FAILED:', err);
  process.exit(1);
});
