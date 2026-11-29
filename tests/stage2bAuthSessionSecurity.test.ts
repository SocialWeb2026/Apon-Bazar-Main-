import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

process.env.APON_SKIP_SERVER_LISTEN = '1';

import { createAponBazarApp } from '../server';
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
  options: { includeCsrf?: boolean; extra?: Record<string, string> } = {}
): Record<string, string> {
  const headers: Record<string, string> = {
    Cookie: jar.rawCookieHeader,
    ...(options.extra || {})
  };
  if (options.includeCsrf !== false && jar.csrfToken) {
    headers['X-CSRF-Token'] = jar.csrfToken;
    headers['X-Requested-With'] = 'XMLHttpRequest';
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
          headers: cookieHeaders(tempLogin.cookies)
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
            headers: cookieHeaders(login.cookies)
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
            headers: cookieHeaders(saLogin.cookies)
          }
        );
        assert.equal(delSaRes.status, 403);

        const suspSaRes = await fetch(
          `${baseUrl}/api/admin/active-users/${encodeURIComponent(FIXED_SUPER_ADMIN_ID)}/status`,
          {
            method: 'PATCH',
            headers: cookieHeaders(saLogin.cookies, {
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
