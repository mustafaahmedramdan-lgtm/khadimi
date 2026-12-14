import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';
import { hashSecret, verifySecret } from '../lib/accounts.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'khadimi-phase3-'));
const dbPath = path.join(tmp, 'test.sqlite');
const mail = [];
const servers = [];

async function start(options = {}) {
  const server = createServer({
    dbPath: options.dbPath || dbPath,
    mailer: options.mailer === undefined
      ? async (message) => { mail.push(message); }
      : options.mailer,
    env: {
      KHADIMI_SECRET: 'test-secret-that-is-at-least-32-characters-long',
      RATE_LIMIT_PER_MINUTE: '10000',
      USER_RATE_LIMIT_PER_MINUTE: '10000',
      AUTH_RATE_LIMIT_PER_15_MINUTES: '1000',
      APP_BASE_URL: 'http://127.0.0.1:4173',
      ...(options.env || {}),
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

let main;
test.before(async () => { main = await start(); });
test.after(async () => {
  for (const server of servers) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmp, { recursive: true, force: true });
});

function client(base) {
  const state = { cookie: '', csrf: '' };
  async function req(method, pathName, body, extraHeaders = {}) {
    const headers = { 'Content-Type': 'application/json', 'X-Khadimi-Request': '1', ...extraHeaders };
    if (state.cookie) headers.Cookie = state.cookie;
    if (state.csrf && extraHeaders['X-CSRF-Token'] === undefined) headers['X-CSRF-Token'] = state.csrf;
    const res = await fetch(`${base}${pathName}`, {
      method,
      headers,
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
    const setCookie = res.headers.get('set-cookie') || '';
    const match = setCookie.match(/khadimi_session=([^;]*)/);
    if (match) state.cookie = match[1] ? `khadimi_session=${match[1]}` : '';
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { data = { text }; }
    if (data.csrfToken) state.csrf = data.csrfToken;
    return { status: res.status, data, headers: res.headers, text };
  }
  return { state, req };
}

const PASSWORD = 'correct horse battery';
let alice;
let bob;
let aliceProject;
let aliceMemory;
let aliceConversation;

test('unit: scrypt hash verifies and rejects', () => {
  const stored = hashSecret('a long enough secret');
  assert.match(stored, /^scrypt\$/);
  assert.equal(verifySecret('a long enough secret', stored), true);
  assert.equal(verifySecret('wrong secret value', stored), false);
});

test('health reports phase 6 with accounts', async () => {
  const res = await fetch(`${main.base}/api/health`);
  const data = await res.json();
  assert.equal(data.phase, 6);
  assert.equal(data.version, '1.5.0');
  assert.equal(data.accounts.enabled, true);
  assert.equal(data.accounts.resetEnabled, true);
  assert.equal(data.accounts.encryptedKeyStorageEnabled, true);
  assert.equal(data.accounts.guestMode, true);
});

test('register validation, cookie flags, duplicate, me', async () => {
  alice = client(main.base);
  const badEmail = await alice.req('POST', '/api/auth/register', { email: 'nope', password: PASSWORD });
  assert.equal(badEmail.status, 400);
  const short = await alice.req('POST', '/api/auth/register', { email: 'alice@example.com', password: 'short' });
  assert.equal(short.status, 400);

  const noHeader = await fetch(`${main.base}/api/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'x@example.com', password: PASSWORD }),
  });
  assert.equal(noHeader.status, 403);

  const created = await alice.req('POST', '/api/auth/register', {
    email: 'Alice@Example.com', password: PASSWORD, displayName: 'أليس',
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.user.email, 'alice@example.com');
  assert.ok(created.data.csrfToken);
  const cookie = created.headers.get('set-cookie') || '';
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);

  const duplicate = await client(main.base).req('POST', '/api/auth/register', {
    email: 'alice@example.com', password: PASSWORD,
  });
  assert.equal(duplicate.status, 409);

  const me = await alice.req('GET', '/api/auth/me');
  assert.equal(me.data.user.email, 'alice@example.com');
  assert.equal(me.data.user.hasSavedKey, false);
});

test('CSRF and origin guards on mutating account requests', async () => {
  const noCsrf = await alice.req('POST', '/api/projects', { name: 'بدون حماية' }, { 'X-CSRF-Token': '' });
  assert.equal(noCsrf.status, 403);
  const badOrigin = await alice.req('POST', '/api/projects', { name: 'أصل غريب' }, { Origin: 'https://evil.example' });
  assert.equal(badOrigin.status, 403);
  const guest = await client(main.base).req('GET', '/api/projects');
  assert.equal(guest.status, 401);
});

test('profile and settings update with validation', async () => {
  const updated = await alice.req('PATCH', '/api/account/profile', {
    displayName: 'أليس أحمد',
    profile: 'أشتغل محاسبة وأفضل الرد القصير بالمصري.',
    language: 'ar-EG',
    provider: 'groq',
    model: 'llama-3.3-70b-versatile',
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.user.provider, 'groq');
  const bad = await alice.req('PATCH', '/api/account/profile', { provider: 'evil', model: 'x' });
  assert.equal(bad.status, 400);
  const badLang = await alice.req('PATCH', '/api/account/profile', { language: 'fr' });
  assert.equal(badLang.status, 400);
});

test('projects, memories, conversations CRUD and search', async () => {
  const project = await alice.req('POST', '/api/projects', { name: 'شغل المحل', description: 'حسابات' });
  assert.equal(project.status, 201);
  aliceProject = project.data.project;

  const memory = await alice.req('POST', '/api/memories', { text: 'أفضل الرد القصير بالمصري مع مصادر.' });
  assert.equal(memory.status, 201);
  aliceMemory = memory.data.memory;
  const foundMemory = await alice.req('GET', `/api/memories?q=${encodeURIComponent('مصادر')}`);
  assert.equal(foundMemory.data.memories.length, 1);

  const conv = await alice.req('POST', '/api/conversations', {
    title: 'محادثة الحسابات', projectId: aliceProject.id,
    messages: [{ role: 'user', content: 'احسب لي مصروفات المحل' }],
  });
  assert.equal(conv.status, 201);
  aliceConversation = conv.data.conversation;
  assert.equal(aliceConversation.messages.length, 1);

  const added = await alice.req('POST', `/api/conversations/${aliceConversation.id}/messages`, {
    role: 'assistant', content: 'تمام، ابعت الأرقام.',
  });
  assert.equal(added.status, 201);

  const search = await alice.req('GET', `/api/conversations?q=${encodeURIComponent('مصروفات')}`);
  assert.equal(search.data.conversations.length, 1);
  const byProject = await alice.req('GET', `/api/conversations?projectId=${aliceProject.id}`);
  assert.equal(byProject.data.conversations.length, 1);

  const renamed = await alice.req('PATCH', `/api/conversations/${aliceConversation.id}`, { title: 'حسابات المحل' });
  assert.equal(renamed.data.conversation.title, 'حسابات المحل');
});

test('total isolation: second user sees and changes nothing of the first', async () => {
  bob = client(main.base);
  const created = await bob.req('POST', '/api/auth/register', { email: 'bob@example.com', password: PASSWORD });
  assert.equal(created.status, 201);

  assert.equal((await bob.req('GET', '/api/projects')).data.projects.length, 0);
  assert.equal((await bob.req('GET', '/api/memories')).data.memories.length, 0);
  assert.equal((await bob.req('GET', '/api/conversations')).data.conversations.length, 0);

  assert.equal((await bob.req('GET', `/api/conversations/${aliceConversation.id}`)).status, 404);
  assert.equal((await bob.req('PATCH', `/api/conversations/${aliceConversation.id}`, { title: 'سرقة' })).status, 404);
  assert.equal((await bob.req('DELETE', `/api/conversations/${aliceConversation.id}`)).status, 404);
  assert.equal((await bob.req('POST', `/api/conversations/${aliceConversation.id}/messages`, {
    role: 'user', content: 'تدخل',
  })).status, 404);
  assert.equal((await bob.req('PATCH', `/api/projects/${aliceProject.id}`, { name: 'سرقة' })).status, 404);
  assert.equal((await bob.req('DELETE', `/api/projects/${aliceProject.id}`)).status, 404);
  assert.equal((await bob.req('DELETE', `/api/memories/${aliceMemory.id}`)).status, 404);
  assert.equal((await bob.req('POST', '/api/conversations', { projectId: aliceProject.id })).status, 404);

  // Alice's data is untouched.
  const still = await alice.req('GET', `/api/conversations/${aliceConversation.id}`);
  assert.equal(still.status, 200);
  assert.equal(still.data.conversation.title, 'حسابات المحل');
  assert.equal(still.data.conversation.messages.length, 2);
});

test('encrypted BYOK key: stored encrypted, never returned, used server-side with memory', async () => {
  const secretKey = 'gsk_test_secret_key_1234567890';
  const saved = await alice.req('POST', '/api/account/api-key', { provider: 'groq', apiKey: secretKey });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.hasSavedKey, true);
  assert.ok(!saved.text.includes(secretKey));

  const row = main.server.khadimiAccounts.db
    .prepare('SELECT encrypted_api_key FROM users WHERE email = ?').get('alice@example.com');
  assert.ok(row.encrypted_api_key.startsWith('v1.'));
  assert.ok(!row.encrypted_api_key.includes(secretKey));

  const me = await alice.req('GET', '/api/auth/me');
  assert.equal(me.data.user.hasSavedKey, true);
  assert.ok(!me.text.includes(secretKey));

  const originalFetch = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('api.groq.com')) {
      captured = { url: String(url), headers: options.headers, body: JSON.parse(options.body) };
      return new Response(JSON.stringify({
        choices: [{ message: { content: 'رد تجريبي من المزود' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return originalFetch(url, options);
  };
  try {
    const chat = await alice.req('POST', '/api/chat', {
      provider: 'groq', model: 'llama-3.3-70b-versatile', apiKey: '',
      messages: [{ role: 'user', content: 'أهلًا' }],
    });
    assert.equal(chat.status, 200);
    assert.equal(chat.data.reply, 'رد تجريبي من المزود');
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(captured.headers.Authorization, `Bearer ${secretKey}`);
  const system = captured.body.messages[0].content;
  assert.match(system, /محاسبة/);
  assert.match(system, /أفضل الرد القصير/);
});

test('personal code set, verify, remove', async () => {
  const wrongPassword = await alice.req('POST', '/api/account/personal-code', { code: '1234', password: 'wrong password' });
  assert.equal(wrongPassword.status, 401);
  const set = await alice.req('POST', '/api/account/personal-code', { code: 'سر-1234', password: PASSWORD });
  assert.equal(set.data.hasPersonalCode, true);
  assert.equal((await alice.req('POST', '/api/account/personal-code/verify', { code: 'سر-1234' })).data.ok, true);
  assert.equal((await alice.req('POST', '/api/account/personal-code/verify', { code: 'غلط' })).data.ok, false);
  const removed = await alice.req('POST', '/api/account/personal-code', { code: '', password: PASSWORD });
  assert.equal(removed.data.hasPersonalCode, false);
});

test('export contains user data but no secrets', async () => {
  const exported = await alice.req('GET', '/api/account/export');
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-disposition') || '', /khadimi-data\.json/);
  assert.equal(exported.data.user.email, 'alice@example.com');
  assert.equal(exported.data.projects.length, 1);
  assert.equal(exported.data.memories.length, 1);
  assert.equal(exported.data.conversations.length, 1);
  assert.ok(!exported.text.includes('password_hash'));
  assert.ok(!exported.text.includes('encrypted_api_key'));
  assert.ok(!exported.text.includes('gsk_test_secret_key'));
  assert.ok(!exported.text.includes('bob@example.com'));
});

test('login generic errors and logout invalidates session', async () => {
  const unknown = await client(main.base).req('POST', '/api/auth/login', {
    email: 'nobody@example.com', password: PASSWORD,
  });
  const wrong = await client(main.base).req('POST', '/api/auth/login', {
    email: 'alice@example.com', password: 'wrong password value',
  });
  assert.equal(unknown.status, 401);
  assert.equal(wrong.status, 401);
  assert.equal(unknown.data.error, wrong.data.error);

  const temp = client(main.base);
  await temp.req('POST', '/api/auth/login', { email: 'bob@example.com', password: PASSWORD });
  assert.equal((await temp.req('GET', '/api/auth/me')).data.user.email, 'bob@example.com');
  await temp.req('POST', '/api/auth/logout', {});
  assert.equal((await temp.req('GET', '/api/auth/me')).data.user, null);
});

test('password reset via mailer: generic, single-use, sessions revoked', async () => {
  const before = mail.length;
  const unknown = await client(main.base).req('POST', '/api/auth/forgot', { email: 'nobody@example.com' });
  assert.equal(unknown.status, 200);
  assert.equal(mail.length, before);

  const known = await client(main.base).req('POST', '/api/auth/forgot', { email: 'bob@example.com' });
  assert.equal(known.status, 200);
  assert.equal(known.data.message, unknown.data.message);
  assert.equal(mail.length, before + 1);
  const token = mail[mail.length - 1].token;
  assert.ok(token);
  assert.ok(!known.text.includes(token));

  const bad = await client(main.base).req('POST', '/api/auth/reset', { token: 'bad-token', password: 'new long password' });
  assert.equal(bad.status, 400);
  const done = await client(main.base).req('POST', '/api/auth/reset', { token, password: 'new long password' });
  assert.equal(done.status, 200);
  const reuse = await client(main.base).req('POST', '/api/auth/reset', { token, password: 'another long password' });
  assert.equal(reuse.status, 400);

  // Bob's old session was revoked by the reset.
  assert.equal((await bob.req('GET', '/api/auth/me')).data.user, null);
  const relogin = await bob.req('POST', '/api/auth/login', { email: 'bob@example.com', password: 'new long password' });
  assert.equal(relogin.status, 200);
});

test('expired reset token is refused', async () => {
  await client(main.base).req('POST', '/api/auth/forgot', { email: 'bob@example.com' });
  const token = mail[mail.length - 1].token;
  main.server.khadimiAccounts.db.prepare(
    "UPDATE password_resets SET expires_at = '2000-01-01T00:00:00.000Z' WHERE used_at IS NULL",
  ).run();
  const expired = await client(main.base).req('POST', '/api/auth/reset', { token, password: 'yet another password' });
  assert.equal(expired.status, 400);
});

test('delete account requires password and confirmation, then data is gone', async () => {
  const noConfirm = await bob.req('POST', '/api/account/delete', { password: 'new long password', confirm: false });
  assert.equal(noConfirm.status, 400);
  const wrongPassword = await bob.req('POST', '/api/account/delete', { password: 'wrong password', confirm: true });
  assert.equal(wrongPassword.status, 401);
  const deleted = await bob.req('POST', '/api/account/delete', { password: 'new long password', confirm: true });
  assert.equal(deleted.status, 200);
  assert.equal((await bob.req('GET', '/api/auth/me')).data.user, null);
  const login = await client(main.base).req('POST', '/api/auth/login', {
    email: 'bob@example.com', password: 'new long password',
  });
  assert.equal(login.status, 401);
  // Alice unaffected.
  assert.equal((await alice.req('GET', '/api/auth/me')).data.user.email, 'alice@example.com');
});

test('reset disabled and key storage disabled are explicit', async () => {
  const other = await start({
    dbPath: path.join(tmp, 'disabled.sqlite'),
    mailer: null,
    env: { KHADIMI_SECRET: '', RESEND_API_KEY: '', EMAIL_FROM: '', APP_BASE_URL: '' },
  });
  const c = client(other.base);
  const forgot = await c.req('POST', '/api/auth/forgot', { email: 'someone@example.com' });
  assert.equal(forgot.data.resetEnabled, false);
  assert.match(forgot.data.message, /مش مفعلة/);
  assert.equal(forgot.data.devToken, undefined);

  await c.req('POST', '/api/auth/register', { email: 'carol@example.com', password: PASSWORD });
  const save = await c.req('POST', '/api/account/api-key', { provider: 'gemini', apiKey: 'some-key-value' });
  assert.equal(save.status, 403);
  assert.match(save.data.error, /KHADIMI_SECRET/);
});

test('dev reset token only with explicit env flag', async () => {
  const dev = await start({
    dbPath: path.join(tmp, 'dev.sqlite'),
    mailer: null,
    env: { KHADIMI_DEV_RESET_TOKENS: '1', RESEND_API_KEY: '', EMAIL_FROM: '', APP_BASE_URL: '' },
  });
  const c = client(dev.base);
  await c.req('POST', '/api/auth/register', { email: 'dev@example.com', password: PASSWORD });
  const forgot = await client(dev.base).req('POST', '/api/auth/forgot', { email: 'dev@example.com' });
  assert.ok(forgot.data.devToken);
});

test('auth rate limit and per-user rate limit', async () => {
  const limitedAuth = await start({
    dbPath: path.join(tmp, 'auth-limit.sqlite'),
    env: { AUTH_RATE_LIMIT_PER_15_MINUTES: '3' },
  });
  const c = client(limitedAuth.base);
  for (let i = 0; i < 3; i++) {
    const attempt = await c.req('POST', '/api/auth/login', { email: 'x@example.com', password: PASSWORD });
    assert.equal(attempt.status, 401);
  }
  const fourth = await c.req('POST', '/api/auth/login', { email: 'x@example.com', password: PASSWORD });
  assert.equal(fourth.status, 429);

  const limitedUser = await start({
    dbPath: path.join(tmp, 'user-limit.sqlite'),
    env: { USER_RATE_LIMIT_PER_MINUTE: '3' },
  });
  const u = client(limitedUser.base);
  await u.req('POST', '/api/auth/register', { email: 'limited@example.com', password: PASSWORD });
  for (let i = 0; i < 3; i++) {
    assert.equal((await u.req('GET', '/api/projects')).status, 200);
  }
  assert.equal((await u.req('GET', '/api/projects')).status, 429);
});

test('data persists across server restart on same database file', async () => {
  const reopened = await start();
  const c = client(reopened.base);
  const login = await c.req('POST', '/api/auth/login', { email: 'alice@example.com', password: PASSWORD });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.hasSavedKey, true);
  const conversations = await c.req('GET', '/api/conversations');
  assert.equal(conversations.data.conversations.length, 1);
});
