// Khadimi 1.5.0 personal mode: optional server provider keys (env only,
// values never exposed), automatic switching, no key talk in the UI,
// direct-to-chat entry, and parallel independent task steps.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../server.mjs';
import {
  configuredServerProviders, serverSelections, SERVER_DEFAULT_MODELS,
} from '../lib/server-keys.mjs';
import { runTask, TASK_MAX_CONCURRENT } from '../lib/task.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const NO_KEYS = {
  GEMINI_API_KEY: '', GROQ_API_KEY: '', MISTRAL_API_KEY: '',
  OPENROUTER_API_KEY: '', TOGETHER_API_KEY: '',
};

async function start(env = {}) {
  const server = createServer({
    dbPath: ':memory:',
    env: { RATE_LIMIT_PER_MINUTE: '10000', ...NO_KEYS, ...env },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test('1.5.0 server keys: ids only, fixed order, default models', () => {
  const env = { GROQ_API_KEY: 'g-secret', GEMINI_API_KEY: 'gem-secret', TOGETHER_API_KEY: '  ' };
  assert.deepEqual(configuredServerProviders(env), ['gemini', 'groq']);
  const sels = serverSelections(env, new Set(['gemini']));
  assert.equal(sels.length, 1);
  assert.equal(sels[0].providerId, 'groq');
  assert.equal(sels[0].model, SERVER_DEFAULT_MODELS.groq);
  assert.equal(sels[0].keySource, 'server');
});

test('1.5.0 health lists configured server providers without values', async () => {
  const { server, base } = await start({ GEMINI_API_KEY: 'gem-secret-value', GROQ_API_KEY: 'groq-secret-value' });
  try {
    const res = await fetch(`${base}/api/health`);
    const text = await res.text();
    const data = JSON.parse(text);
    assert.equal(data.version, '1.5.0');
    assert.deepEqual(data.serverProviders, ['gemini', 'groq']);
    assert.ok(!text.includes('gem-secret-value') && !text.includes('groq-secret-value'));
    const me = await (await fetch(`${base}/api/auth/me`)).json();
    assert.deepEqual(me.serverProviders, ['gemini', 'groq']);
  } finally { server.close(); }
});

test('1.5.0 chat uses server key and auto-switches once per provider on 429', async () => {
  const { server, base } = await start({ GEMINI_API_KEY: 'gem-secret', GROQ_API_KEY: 'groq-secret' });
  const originalFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.includes('generativelanguage.googleapis.com')) {
      seen.push({ provider: 'gemini', key: options.headers['x-goog-api-key'] });
      return new Response('rate limited', { status: 429 });
    }
    if (href.includes('api.groq.com')) {
      seen.push({ provider: 'groq', auth: options.headers.Authorization, body: JSON.parse(options.body) });
      return Response.json({ choices: [{ message: { content: 'رد جروق' } }] });
    }
    return originalFetch(url, options);
  };
  try {
    const res = await originalFetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'gemini', model: 'gemini-2.5-pro', apiKey: '',
        messages: [{ role: 'user', content: 'أهلا' }],
      }),
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.reply, 'رد جروق');
    assert.equal(data.provider, 'groq');
    assert.equal(data.model, SERVER_DEFAULT_MODELS.groq);
    assert.equal(data.fallbackUsed, true);
    assert.match(data.fallbackNote, /اتبدّل النموذج تلقائيًا/);
    assert.deepEqual(seen.map((x) => x.provider), ['gemini', 'groq']);
    assert.equal(seen[0].key, 'gem-secret');
    assert.equal(seen[1].auth, 'Bearer groq-secret');
    assert.ok(!JSON.stringify(data).includes('secret'));
  } finally {
    globalThis.fetch = originalFetch;
    server.close();
  }
});

test('1.5.0 missing chosen key switches to first configured server provider', async () => {
  const { server, base } = await start({ MISTRAL_API_KEY: 'mistral-secret' });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes('api.mistral.ai')) {
      return Response.json({ choices: [{ message: { content: 'رد ميسترال' } }] });
    }
    return originalFetch(url, options);
  };
  try {
    const res = await originalFetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'gemini', model: 'gemini-2.5-pro', apiKey: '',
        messages: [{ role: 'user', content: 'أهلا' }],
      }),
    });
    const data = await res.json();
    assert.equal(data.reply, 'رد ميسترال');
    assert.equal(data.provider, 'mistral');
  } finally {
    globalThis.fetch = originalFetch;
    server.close();
  }
});

test('1.5.0 no keys at all: one simple demo message, no key talk', async () => {
  const { server, base } = await start();
  try {
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'gemini', model: 'gemini-2.5-pro', apiKey: '',
        messages: [{ role: 'user', content: 'أهلا' }],
      }),
    });
    const data = await res.json();
    assert.equal(data.demo, true);
    assert.doesNotMatch(data.reply, /API|مفتاح|BYOK|الإعدادات/);
  } finally { server.close(); }
});

test('1.5.0 UI: direct to chat, personal mode hides key talk', () => {
  assert.match(html, /id="welcome" class="welcome hidden"/);
  assert.match(app, /const showWelcome = false;/);
  assert.match(app, /function personalMode\(\)/);
  assert.match(app, /function applyPersonalMode\(\)/);
  assert.match(app, /\$\('wizardShowBtn'\)\?\.classList\.toggle\('hidden', personal\)/);
  assert.match(app, /addGroup\('النموذج', all\)/);
  assert.match(app, /const missing = !personalMode\(\) && !hasProviderKey\(cfg\.provider\)/);
  const css = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
  assert.match(css, /body\.personal-mode \.key-only\{display:none !important\}/);
  assert.ok((html.match(/key-only/g) || []).length >= 6);
  const envExample = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  for (const name of ['GEMINI_API_KEY', 'GROQ_API_KEY', 'MISTRAL_API_KEY', 'OPENROUTER_API_KEY', 'TOGETHER_API_KEY']) {
    assert.match(envExample, new RegExp(`# ${name}=\\n`), name);
  }
  const build = fs.readFileSync(path.join(ROOT, 'android/build-apk.sh'), 'utf8');
  assert.match(build, /--version-code 150/);
  assert.match(build, /--version-name 1\.5\.0/);
});

test('1.5.0 independent task steps run in parallel, order preserved', async () => {
  let active = 0;
  let maxActive = 0;
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const deps = {
    academicSearch: async () => { throw new Error('unused'); },
    webSearch: async (query) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(query === 'بطيء' ? 60 : 10);
      active -= 1;
      return { results: [{ title: query, url: `https://example.org/${query}`, source: 'web', snippet: '' }], errors: [], limitations: [] };
    },
    readUrl: async () => { throw new Error('unused'); },
    runCode: async () => { throw new Error('unused'); },
    githubRead: async () => { throw new Error('unused'); },
  };
  const out = await runTask({
    goal: 'قارن',
    steps: [
      { type: 'web', query: 'بطيء' },
      { type: 'web', query: 'سريع١' },
      { type: 'web', query: 'سريع٢' },
      { type: 'web', query: 'سريع٣' },
    ],
  }, deps);
  assert.ok(maxActive > 1, `expected overlap, maxActive=${maxActive}`);
  assert.ok(maxActive <= TASK_MAX_CONCURRENT);
  assert.deepEqual(out.steps.map((s) => s.index), [1, 2, 3, 4]);
  assert.ok(out.steps.every((s) => s.status === 'success' && s.parallel));
  assert.equal(out.execution.parallel, true);
  assert.match(out.finalMarkdown, /اشتغلت بالتوازي/);
});
