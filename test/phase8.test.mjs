// Khadimi 1.2.0 — direct entry: Google sign-in (mocked Google), careful
// account linking, app one-time code, welcome UI, built-in APK server URL.
// No real Google account, key, or network is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../server.mjs';
import { googleConfig, GOOGLE_CALLBACK_PATH } from '../lib/google-auth.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
const BASE_URL = 'https://khadimi.example.com';

// One RSA keypair standing in for Google's signing key.
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-kid-1', alg: 'RS256', use: 'sig' };

function signIdToken(claims) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-kid-1', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...claims,
  })).toString('base64url');
  const signature = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
  return `${header}.${payload}.${signature}`;
}

// Mutable mock profile; each test sets what "Google" returns.
let mockProfile = null;
let lastTokenRequest = null;
async function mockGoogleFetch(url, options = {}) {
  if (String(url).includes('/oauth2/v3/certs')) {
    return new Response(JSON.stringify({ keys: [jwk] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
    });
  }
  if (String(url).includes('oauth2.googleapis.com/token')) {
    lastTokenRequest = new URLSearchParams(String(options.body || ''));
    return new Response(JSON.stringify({
      access_token: 'mock-access-token-never-stored',
      id_token: signIdToken(mockProfile),
      token_type: 'Bearer',
      expires_in: 3600,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  throw new Error(`unexpected mock fetch: ${url}`);
}

const servers = [];
async function start(env = {}) {
  const server = createServer({
    dbPath: ':memory:',
    googleFetch: mockGoogleFetch,
    env: {
      RATE_LIMIT_PER_MINUTE: '10000',
      USER_RATE_LIMIT_PER_MINUTE: '10000',
      AUTH_RATE_LIMIT_PER_15_MINUTES: '1000',
      ...env,
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}
const googleEnv = {
  GOOGLE_CLIENT_ID: CLIENT_ID,
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  APP_BASE_URL: BASE_URL,
};

let configured;
let unconfigured;
test.before(async () => {
  configured = await start(googleEnv);
  unconfigured = await start({});
});
test.after(async () => {
  for (const server of servers) await new Promise((resolve) => server.close(resolve));
});

function cookieFrom(res, name) {
  const setCookie = res.headers.get('set-cookie') || '';
  const match = setCookie.match(new RegExp(`${name}=([^;,]*)`));
  return match && match[1] ? `${name}=${match[1]}` : '';
}

/** Run start -> capture state/nonce -> callback, like a browser would. */
async function googleFlow(base, { startPath = '/api/auth/google/start', cookie = '', tamperState = false } = {}) {
  const startRes = await fetch(`${base}${startPath}`, {
    redirect: 'manual',
    headers: cookie ? { Cookie: cookie } : {},
  });
  const location = startRes.headers.get('location') || '';
  const stateCookie = cookieFrom(startRes, 'khadimi_oauth_state');
  let state = '';
  let nonce = '';
  let authParams = null;
  try {
    authParams = new URL(location).searchParams;
    state = authParams.get('state') || '';
    nonce = authParams.get('nonce') || '';
  } catch { /* unconfigured redirect */ }
  mockProfile = { ...mockProfile, nonce };
  const callbackState = tamperState ? 'tampered-state-value' : state;
  const cookies = [stateCookie, cookie].filter(Boolean).join('; ');
  const callbackRes = await fetch(
    `${base}${GOOGLE_CALLBACK_PATH}?code=mock-code&state=${encodeURIComponent(callbackState)}`,
    { redirect: 'manual', headers: cookies ? { Cookie: cookies } : {} },
  );
  return { startRes, location, authParams, stateCookie, callbackRes };
}

test('google config: requires id, secret and https base url', () => {
  assert.equal(googleConfig({}).enabled, false);
  assert.equal(googleConfig({ GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y' }).enabled, false);
  assert.equal(googleConfig({ ...googleEnv, APP_BASE_URL: 'http://evil.example.com' }).enabled, false);
  const ok = googleConfig(googleEnv);
  assert.equal(ok.enabled, true);
  assert.equal(ok.redirectUri, `${BASE_URL}/api/auth/google/callback`);
  assert.equal(googleConfig({ ...googleEnv, APP_BASE_URL: 'http://127.0.0.1:4173' }).enabled, true);
});

test('unconfigured: explicit message, button state off, no fake login', async () => {
  const me = await (await fetch(`${unconfigured.base}/api/auth/me`)).json();
  assert.equal(me.googleEnabled, false);
  assert.equal(me.user, null);
  const health = await (await fetch(`${unconfigured.base}/api/health`)).json();
  assert.equal(health.version, '1.4.0');
  assert.equal(health.accounts.googleEnabled, false);
  assert.match(health.features.googleSignIn, /not-configured/);
  const startRes = await fetch(`${unconfigured.base}/api/auth/google/start`, { redirect: 'manual' });
  assert.equal(startRes.status, 302);
  assert.equal(startRes.headers.get('location'), '/?authError=google-not-configured');
});

test('start redirects to Google with PKCE, state, nonce and fixed redirect uri', async () => {
  mockProfile = { sub: 'google-sub-1', email: 'mostafa@example.com', email_verified: true, name: 'مصطفى' };
  const { startRes, location, authParams, stateCookie } = await googleFlow(configured.base);
  assert.equal(startRes.status, 302);
  assert.ok(location.startsWith('https://accounts.google.com/o/oauth2/v2/auth?'));
  assert.equal(authParams.get('client_id'), CLIENT_ID);
  assert.equal(authParams.get('redirect_uri'), `${BASE_URL}/api/auth/google/callback`);
  assert.equal(authParams.get('response_type'), 'code');
  assert.equal(authParams.get('scope'), 'openid email profile');
  assert.equal(authParams.get('code_challenge_method'), 'S256');
  assert.ok(authParams.get('code_challenge').length >= 43);
  assert.ok(authParams.get('state').length >= 32);
  assert.ok(authParams.get('nonce').length >= 32);
  assert.ok(stateCookie.startsWith('khadimi_oauth_state='));
  const setCookie = startRes.headers.get('set-cookie') || '';
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
});

test('successful Google sign-in creates isolated account and session', async () => {
  mockProfile = { sub: 'google-sub-2', email: 'new.user@example.com', email_verified: true, name: 'مستخدم جديد' };
  const { callbackRes } = await googleFlow(configured.base);
  assert.equal(callbackRes.status, 302);
  assert.equal(callbackRes.headers.get('location'), '/?googleLogin=1');
  const sessionCookie = cookieFrom(callbackRes, 'khadimi_session');
  assert.ok(sessionCookie);
  // PKCE verifier was sent to the token endpoint; secret stayed server-side.
  assert.ok(lastTokenRequest.get('code_verifier').length >= 43);
  assert.equal(lastTokenRequest.get('grant_type'), 'authorization_code');
  const me = await (await fetch(`${configured.base}/api/auth/me`, {
    headers: { Cookie: sessionCookie },
  })).json();
  assert.equal(me.googleEnabled, true);
  assert.equal(me.user.email, 'new.user@example.com');
  assert.equal(me.user.displayName, 'مستخدم جديد');
  assert.equal(me.user.googleLinked, true);
  assert.equal(me.user.hasPassword, false);
  // Signing in again with the same Google account returns the same user.
  const again = await googleFlow(configured.base);
  const me2 = await (await fetch(`${configured.base}/api/auth/me`, {
    headers: { Cookie: cookieFrom(again.callbackRes, 'khadimi_session') },
  })).json();
  assert.equal(me2.user.id, me.user.id);
});

test('wrong state is refused and creates no session', async () => {
  mockProfile = { sub: 'google-sub-3', email: 'attacker@example.com', email_verified: true };
  const { callbackRes } = await googleFlow(configured.base, { tamperState: true });
  assert.equal(callbackRes.headers.get('location'), '/?authError=google-failed');
  assert.equal(cookieFrom(callbackRes, 'khadimi_session'), '');
});

test('unverified Google email is refused explicitly', async () => {
  mockProfile = { sub: 'google-sub-4', email: 'unverified@example.com', email_verified: false };
  const { callbackRes } = await googleFlow(configured.base);
  assert.equal(callbackRes.headers.get('location'), '/?authError=google-email-unverified');
  assert.equal(cookieFrom(callbackRes, 'khadimi_session'), '');
});

async function register(base, email) {
  const res = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Khadimi-Request': '1' },
    body: JSON.stringify({ email, password: 'correct horse battery', displayName: 'صاحب الحساب' }),
  });
  const data = await res.json();
  return { status: res.status, data, cookie: cookieFrom(res, 'khadimi_session') };
}

test('existing password account is never auto-linked; owner links from inside', async () => {
  const reg = await register(configured.base, 'owner@example.com');
  assert.equal(reg.status, 201);
  // Google sign-in with the same email must NOT take over the account.
  mockProfile = { sub: 'google-sub-owner', email: 'owner@example.com', email_verified: true };
  const blocked = await googleFlow(configured.base);
  assert.equal(blocked.callbackRes.headers.get('location'), '/?authError=google-email-exists');
  assert.equal(cookieFrom(blocked.callbackRes, 'khadimi_session'), '');
  // The signed-in owner links Google explicitly, then Google sign-in works.
  const linked = await googleFlow(configured.base, {
    startPath: '/api/auth/google/start?link=1',
    cookie: reg.cookie,
  });
  assert.equal(linked.callbackRes.headers.get('location'), '/?googleLinked=1');
  const after = await googleFlow(configured.base);
  assert.equal(after.callbackRes.headers.get('location'), '/?googleLogin=1');
  const me = await (await fetch(`${configured.base}/api/auth/me`, {
    headers: { Cookie: cookieFrom(after.callbackRes, 'khadimi_session') },
  })).json();
  assert.equal(me.user.id, reg.data.user.id);
  assert.equal(me.user.googleLinked, true);
  assert.equal(me.user.hasPassword, true);
});

test('app flow: browser sign-in returns one-time code, exchange sets session once', async () => {
  mockProfile = { sub: 'google-sub-app', email: 'app.user@example.com', email_verified: true };
  const { callbackRes } = await googleFlow(configured.base, {
    startPath: '/api/auth/google/start?client=app',
  });
  const location = callbackRes.headers.get('location') || '';
  assert.ok(location.startsWith('khadimi://auth-complete?code='));
  assert.equal(cookieFrom(callbackRes, 'khadimi_session'), '');
  const code = new URL(location).searchParams.get('code');
  const exchange = await fetch(
    `${configured.base}/api/auth/app-exchange?code=${encodeURIComponent(code)}`,
    { redirect: 'manual' },
  );
  assert.equal(exchange.headers.get('location'), '/?googleLogin=1');
  const sessionCookie = cookieFrom(exchange, 'khadimi_session');
  assert.ok(sessionCookie);
  const me = await (await fetch(`${configured.base}/api/auth/me`, {
    headers: { Cookie: sessionCookie },
  })).json();
  assert.equal(me.user.email, 'app.user@example.com');
  // Code is single-use.
  const replay = await fetch(
    `${configured.base}/api/auth/app-exchange?code=${encodeURIComponent(code)}`,
    { redirect: 'manual' },
  );
  assert.equal(replay.headers.get('location'), '/?authError=google-failed');
  assert.equal(cookieFrom(replay, 'khadimi_session'), '');
});

test('google-only account deletes by typing email, not a fake password', async () => {
  mockProfile = { sub: 'google-sub-delete', email: 'delete.me@example.com', email_verified: true };
  const { callbackRes } = await googleFlow(configured.base);
  const cookie = cookieFrom(callbackRes, 'khadimi_session');
  const me = await (await fetch(`${configured.base}/api/auth/me`, { headers: { Cookie: cookie } })).json();
  const wrong = await fetch(`${configured.base}/api/account/delete`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', 'X-Khadimi-Request': '1',
      Cookie: cookie, 'X-CSRF-Token': me.csrfToken,
    },
    body: JSON.stringify({ confirm: true, emailConfirm: 'wrong@example.com' }),
  });
  assert.equal(wrong.status, 401);
  const right = await fetch(`${configured.base}/api/account/delete`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', 'X-Khadimi-Request': '1',
      Cookie: cookie, 'X-CSRF-Token': me.csrfToken,
    },
    body: JSON.stringify({ confirm: true, emailConfirm: 'delete.me@example.com' }),
  });
  assert.equal(right.status, 200);
});

test('welcome UI: Google or guest first, no server-link wording', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  assert.match(html, /id="welcome"/);
  assert.match(html, /الدخول بحساب جوجل/);
  assert.match(html, /ابدأ كزائر/);
  assert.match(html, /href="\/api\/auth\/google\/start"/);
  assert.match(html, /id="modelSwitch"/);
  const welcome = html.slice(html.indexOf('id="welcome"'), html.indexOf('id="wizard"'));
  assert.doesNotMatch(welcome, /سيرفر|لينك/);
  assert.match(appJs, /google-not-configured/);
  assert.match(appJs, /LS_GUEST_STARTED/);
});

test('APK: built-in server URL support, deep link, no visible link buttons', () => {
  const activity = fs.readFileSync(
    path.join(ROOT, 'android/app/src/main/java/app/khadimi/mobile/MainActivity.java'), 'utf8');
  const manifest = fs.readFileSync(
    path.join(ROOT, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
  const build = fs.readFileSync(path.join(ROOT, 'android/build-apk.sh'), 'utf8');
  assert.match(activity, /BuildConfig\.KHADIMI_SERVER_URL/);
  assert.match(activity, /hasBuiltInServer/);
  assert.match(activity, /auth-complete/);
  assert.match(activity, /client=app/);
  assert.match(manifest, /android:scheme="khadimi"/);
  assert.match(build, /KHADIMI_SERVER_URL/);
  assert.match(build, /--version-code 140/);
  assert.match(build, /--version-name 1\.4\.0/);
  assert.match(build, /khadimi-1\.4\.0\.apk/);
  // No secret-shaped values baked into the app or build script.
  assert.doesNotMatch(activity + build, /GOOGLE_CLIENT_SECRET|client_secret\s*=/);
});
