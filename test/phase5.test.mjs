import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { createServer } from '../server.mjs';
import { KhadimiAccounts } from '../lib/accounts.mjs';
import { redactSecrets } from '../lib/utils.mjs';

const root = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'khadimi-phase5-'));
const servers = [];

async function start(env = {}) {
  const server = createServer({
    dbPath: path.join(tmp, `db-${servers.length}.sqlite`),
    env: {
      RATE_LIMIT_PER_MINUTE: '10000',
      AUTH_RATE_LIMIT_PER_15_MINUTES: '1000',
      ...env,
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}
test.after(async () => {
  for (const server of servers) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmp, { recursive: true, force: true });
});

function loadQuickTools() {
  const code = fs.readFileSync(path.join(root, 'public/quick-tools.js'), 'utf8');
  const context = { window: {}, module: { exports: {} }, console };
  context.window.crypto = globalThis.crypto;
  vm.runInNewContext(code, context);
  return context.module.exports;
}

test('quick tools: safe calculator without eval', () => {
  const tools = loadQuickTools();
  assert.equal(tools.calculate('(12 + 8) * 3'), 60);
  assert.equal(tools.calculate('10 / 4 + 2 % 3'), 4.5);
  assert.equal(tools.calculate('-5 + 2'), -3);
  assert.throws(() => tools.calculate('1/0'), /صفر/);
  assert.throws(() => tools.calculate('alert(1)'), /الحاسبة/);
  assert.throws(() => tools.calculate('(1+2'), /قوس/);
});

test('quick tools: units, word count, password', () => {
  const tools = loadQuickTools();
  assert.equal(tools.convertUnit('length', 1, 'km', 'm'), 1000);
  assert.equal(tools.convertUnit('temperature', 100, 'c', 'f'), 212);
  assert.equal(tools.convertUnit('data', 1, 'mb', 'kb'), 1024);
  const stats = tools.textStats('أهلا بالعالم. دي جملة تانية؟');
  assert.equal(stats.words, 5);
  assert.equal(stats.sentences, 2);
  let counter = 0;
  const password = tools.generatePassword(20, true, (array) => { array[0] = (counter += 37) % 251; });
  assert.equal(password.length, 20);
  assert.match(password, /[a-z]/);
  assert.match(password, /[A-Z]/);
  assert.match(password, /[0-9]/);
  assert.match(password, /[^A-Za-z0-9]/);
});

test('redactSecrets removes exact and credential-shaped secrets', () => {
  const secret = 'my-very-secret-key-value';
  const out = redactSecrets(
    `key=${secret} Authorization: Bearer abcdefghijklmnop api_key=xyz123456789 sk-1234567890abcdef`,
    secret,
  );
  assert.ok(!out.includes(secret));
  assert.ok(!out.includes('abcdefghijklmnop'));
  assert.ok(!out.includes('xyz123456789'));
  assert.ok(!out.includes('sk-1234567890abcdef'));
});

test('UI: install, appearance, quick tools, templates, drafts, shortcuts', () => {
  const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'public/manifest.webmanifest'), 'utf8'));
  for (const marker of [
    'id="installBtn"', 'ثبّت خادمي', 'id="themeSelect"', 'id="fontSizeSelect"',
    'data-tool="quick"', 'id="calcInput"', 'id="unitCategory"', 'id="wordCountInput"',
    'id="passwordBtn"', 'id="taskTemplate"', '/quick-tools.js',
  ]) assert.ok(html.includes(marker), marker);
  for (const marker of [
    'beforeinstallprompt', 'applyAppearance', 'togglePinChat', 'renameChat',
    'saveDraft', 'restoreDraft', 'navigator.share', 'copyText',
    "e.key.toLowerCase() === 'k'", 'initQuickTools', 'initTaskTemplates',
  ]) assert.ok(app.includes(marker), marker);
  assert.ok(manifest.icons.some((i) => i.src === '/icon.svg'));
  assert.ok(fs.existsSync(path.join(root, 'public/icon.svg')));
});

test('pinned and renamed conversations stay isolated', () => {
  const accounts = new KhadimiAccounts({ dbPath: path.join(tmp, 'pin.sqlite'), env: {} });
  try {
    const a = accounts.register({ email: 'a@example.com', password: 'long enough password' }).user;
    const b = accounts.register({ email: 'b@example.com', password: 'long enough password' }).user;
    const first = accounts.createConversation(a.id, { title: 'الأولى' }).conversation;
    const second = accounts.createConversation(a.id, { title: 'التانية' }).conversation;
    const updated = accounts.updateConversation(a.id, second.id, { pinned: true, title: 'المهمة' }).conversation;
    assert.equal(updated.pinned, true);
    assert.equal(updated.title, 'المهمة');
    assert.equal(accounts.listConversations(a.id)[0].id, second.id);
    assert.equal(accounts.listConversations(a.id)[1].id, first.id);
    assert.throws(() => accounts.updateConversation(b.id, second.id, { pinned: false }), /مش موجودة/);
    assert.throws(() => accounts.updateConversation(a.id, second.id, { pinned: 'yes' }), /صح أو غلط/);
  } finally {
    accounts.close();
  }
});

test('backup script writes a verified private copy', () => {
  const dbPath = path.join(tmp, 'backup-source.sqlite');
  const accounts = new KhadimiAccounts({ dbPath, env: {} });
  accounts.register({ email: 'backup@example.com', password: 'long enough password' });
  accounts.close();
  const destination = path.join(tmp, 'backups', 'copy.sqlite');
  const out = execFileSync(process.execPath, [path.join(root, 'scripts/backup.mjs'), destination], {
    env: { ...process.env, KHADIMI_DB_PATH: dbPath },
    encoding: 'utf8',
  });
  assert.match(out, /verified/);
  assert.ok(fs.existsSync(destination));
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(destination).mode & 0o777, 0o600);
  }
});

test('server: phase 6 health, JSON guards, secure cookie behind trusted proxy', async () => {
  const base = await start({ TRUST_PROXY: '1', APP_BASE_URL: 'https://khadimi.example.com' });
  const health = await fetch(`${base}/api/health`);
  const data = await health.json();
  assert.equal(data.phase, 6);
  assert.equal(data.version, '1.2.0');
  assert.match(health.headers.get('strict-transport-security') || '', /max-age=/);
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');

  const wrongType = await fetch(`${base}/api/chat`, {
    method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}',
  });
  assert.equal(wrongType.status, 415);

  const arrayBody = await fetch(`${base}/api/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[]',
  });
  assert.equal(arrayBody.status, 400);

  const registered = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Khadimi-Request': '1',
      Origin: 'https://khadimi.example.com',
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'khadimi.example.com',
      'X-Forwarded-For': '203.0.113.10',
    },
    body: JSON.stringify({ email: 'proxy@example.com', password: 'long enough password' }),
  });
  assert.equal(registered.status, 201);
  assert.match(registered.headers.get('set-cookie') || '', /Secure/);
  assert.match(registered.headers.get('set-cookie') || '', /HttpOnly/);
});

test('server: forwarded headers are ignored without TRUST_PROXY', async () => {
  const base = await start();
  const registered = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Khadimi-Request': '1',
      'X-Forwarded-Proto': 'https',
    },
    body: JSON.stringify({ email: 'direct@example.com', password: 'long enough password' }),
  });
  assert.equal(registered.status, 201);
  assert.doesNotMatch(registered.headers.get('set-cookie') || '', /; Secure/);
  assert.equal(registered.headers.get('strict-transport-security'), null);
});

test('reminders: create, repeat completion, isolation, delete', () => {
  const accounts = new KhadimiAccounts({ dbPath: path.join(tmp, 'reminders.sqlite'), env: {} });
  try {
    const a = accounts.register({ email: 'rem-a@example.com', password: 'long enough password' }).user;
    const b = accounts.register({ email: 'rem-b@example.com', password: 'long enough password' }).user;
    const once = accounts.createReminder(a.id, {
      title: 'أكلم المحاسب', dueAt: new Date(Date.now() - 1000).toISOString(), repeat: 'none',
    }).reminder;
    const daily = accounts.createReminder(a.id, {
      title: 'أراجع الدرس', dueAt: new Date(Date.now() - 1000).toISOString(), repeat: 'daily',
    }).reminder;
    assert.equal(accounts.listReminders(a.id).length, 2);
    assert.equal(accounts.completeReminder(a.id, once.id).reminder.status, 'done');
    const advanced = accounts.completeReminder(a.id, daily.id).reminder;
    assert.equal(advanced.status, 'pending');
    assert.ok(new Date(advanced.dueAt).getTime() > Date.now());
    assert.throws(() => accounts.deleteReminder(b.id, daily.id), /مش موجود/);
    assert.throws(() => accounts.createReminder(a.id, { title: 'x', dueAt: 'nope' }), /تاريخ ووقت/);
    accounts.deleteReminder(a.id, daily.id);
    assert.equal(accounts.listReminders(a.id).length, 1);
  } finally { accounts.close(); }
});

test('project files: extracted text search, context, isolation, limits', () => {
  const accounts = new KhadimiAccounts({ dbPath: path.join(tmp, 'project-files.sqlite'), env: {} });
  try {
    const a = accounts.register({ email: 'pf-a@example.com', password: 'long enough password' }).user;
    const b = accounts.register({ email: 'pf-b@example.com', password: 'long enough password' }).user;
    const project = accounts.createProject(a.id, { name: 'دراسة' }).project;
    const file = accounts.createProjectFile(a.id, {
      projectId: project.id, name: 'ملخص.txt', content: 'التمثيل الضوئي بيحوّل نور الشمس لطاقة.',
    }).file;
    assert.equal(file.chars > 10, true);
    assert.equal(accounts.listProjectFiles(a.id, { query: 'التمثيل' }).length, 1);
    assert.match(accounts.projectFileContext(a.id, [file.id]), /ملخص\.txt/);
    assert.throws(() => accounts.getProjectFile(b.id, file.id), /مش موجود/);
    assert.throws(() => accounts.createProjectFile(b.id, {
      projectId: project.id, name: 'x', content: 'y',
    }), /مش موجود/);
    assert.throws(() => accounts.createProjectFile(a.id, {
      projectId: project.id, name: 'كبير', content: 'x'.repeat(100001),
    }), /أطول من الحد/);
    accounts.deleteProjectFile(a.id, file.id);
    assert.equal(accounts.listProjectFiles(a.id).length, 0);
  } finally { accounts.close(); }
});

test('profile: response mode and encrypted fallback key', () => {
  const env = { KHADIMI_SECRET: 'test-secret-that-is-long-enough-123456' };
  const accounts = new KhadimiAccounts({ dbPath: path.join(tmp, 'fallback.sqlite'), env });
  try {
    const user = accounts.register({ email: 'fb@example.com', password: 'long enough password' }).user;
    const updated = accounts.updateProfile(user.id, {
      provider: 'groq', model: 'llama-3.3-70b-versatile', responseMode: 'study',
      fallbackProvider: 'mistral', fallbackModel: 'mistral-large-latest',
    }).user;
    assert.equal(updated.responseMode, 'study');
    assert.equal(updated.fallbackProvider, 'mistral');
    assert.throws(() => accounts.updateProfile(user.id, { responseMode: 'loud' }), /وضع رد/);
    assert.throws(() => accounts.updateProfile(user.id, {
      provider: 'groq', model: 'llama-3.3-70b-versatile',
      fallbackProvider: 'groq', fallbackModel: 'llama-3.1-8b-instant',
    }), /مختلفة/);
    accounts.saveApiKey(user.id, { provider: 'mistral', apiKey: 'fallback-secret-key', slot: 'fallback' });
    assert.equal(accounts.savedFallbackKeyFor(user.id, 'mistral'), 'fallback-secret-key');
    assert.equal(accounts.savedFallbackKeyFor(user.id, 'groq'), '');
    const exported = JSON.stringify(accounts.exportUser(user.id));
    assert.ok(!exported.includes('fallback-secret-key'));
  } finally { accounts.close(); }
});

test('chat: one transparent BYOK fallback on 429 with study mode', async () => {
  const base = await start();
  const originalFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.includes('api.groq.com')) {
      seen.push({ provider: 'groq', body: JSON.parse(options.body) });
      return new Response('rate limited', { status: 429 });
    }
    if (href.includes('api.mistral.ai')) {
      seen.push({ provider: 'mistral', body: JSON.parse(options.body) });
      return Response.json({ choices: [{ message: { content: 'رد البديلة' } }] });
    }
    return originalFetch(url, options);
  };
  try {
    const res = await originalFetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'groq', model: 'llama-3.3-70b-versatile', apiKey: 'primary-key',
        responseMode: 'study',
        fallback: { provider: 'mistral', model: 'mistral-large-latest', apiKey: 'fallback-key' },
        messages: [{ role: 'user', content: 'اشرح الكسور' }],
      }),
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.reply, 'رد البديلة');
    assert.equal(data.fallbackUsed, true);
    assert.match(data.fallbackNote, /مرة واحدة/);
    assert.deepEqual(seen.map((s) => s.provider), ['groq', 'mistral']);
    assert.match(seen[0].body.messages[0].content, /وضع الرد: دراسة/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('UI: response modes, reminders, project files, voice mode, fallback', () => {
  const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
  for (const marker of [
    'id="responseModeSelect"', 'id="voiceModeToggle"', 'id="stopSpeechBtn"',
    'id="fallbackProviderSelect"', 'id="reminderTitle"', 'id="reminderList"',
    'id="projectFileContent"', 'id="projectFileList"', 'مش مكالمة حية',
  ]) assert.ok(html.includes(marker), marker);
  for (const marker of [
    'chatPayload', 'showFallbackNote', 'checkDueReminders', 'renderProjectFiles',
    'selectedProjectFileIds', 'settings().voiceMode', 'SS_FALLBACK_KEY',
  ]) assert.ok(app.includes(marker), marker);
});
