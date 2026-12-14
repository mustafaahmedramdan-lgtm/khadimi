import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../server.mjs';
import {
  isPrivateIp, validatePublicUrl, extractHtml, detectCloudflare,
  dedupeResults, parseArxiv,
} from '../lib/utils.mjs';

let server;
let base;

test.before(async () => {
  server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

async function post(pathName, payload) {
  const res = await fetch(`${base}${pathName}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test('health endpoint', async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.phase, 6);
  assert.equal(data.version, '1.5.0');
  assert.ok(data.providers.includes('gemini'));
});

test('index is Arabic RTL with PWA links and security headers', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /lang="ar" dir="rtl"/);
  assert.match(html, /manifest\.webmanifest/);
  assert.match(html, /خادمي/);
  assert.match(res.headers.get('content-security-policy') || '', /default-src 'self'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('manifest and service worker served; SW never caches /api/', async () => {
  const manifest = await (await fetch(`${base}/manifest.webmanifest`)).json();
  assert.equal(manifest.dir, 'rtl');
  assert.equal(manifest.display, 'standalone');
  const sw = await (await fetch(`${base}/sw.js`)).text();
  assert.match(sw, /\/api\//);
});

test('static path traversal is refused', async () => {
  const res = await fetch(`${base}/../server.mjs`);
  assert.ok([404, 400].includes(res.status));
  const res2 = await fetch(`${base}/%2e%2e%2fserver.mjs`);
  assert.ok([404, 400].includes(res2.status));
});

test('chat without key is an explicit demo, not an invented answer', async () => {
  const { status, body } = await post('/api/chat', {
    provider: 'gemini', model: 'gemini-2.5-flash', apiKey: '',
    messages: [{ role: 'user', content: 'ما عاصمة مصر؟' }],
  });
  assert.equal(status, 200);
  assert.equal(body.demo, true);
  assert.match(body.reply, /وضع توضيحي/);
  assert.doesNotMatch(body.reply, /BYOK|API|مفتاح/);
});

test('chat rejects unknown provider and bad model', async () => {
  const a = await post('/api/chat', { provider: 'evil', model: 'x', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(a.status, 400);
  const b = await post('/api/chat', {
    provider: 'groq', model: '../../etc', apiKey: 'k',
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(b.status, 400);
});

test('read-url rejects localhost and private IPs (SSRF guard)', async () => {
  for (const url of ['http://localhost:4173/', 'http://127.0.0.1/', 'http://192.168.1.1/admin', 'http://[::1]/', 'file:///etc/passwd']) {
    const { status } = await post('/api/read-url', { url });
    assert.equal(status, 400, url);
  }
});

test('code rejects unsupported language; github rejects bad repo', async () => {
  const a = await post('/api/code', { language: 'brainfuck', code: '+++' });
  assert.equal(a.status, 400);
  const b = await post('/api/github', { repo: 'not a repo!!' });
  assert.equal(b.status, 400);
});

test('search requires a query', async () => {
  const a = await post('/api/search/academic', { query: '  ' });
  assert.equal(a.status, 400);
  const b = await post('/api/search/web', {});
  assert.equal(b.status, 400);
});

test('oversized body is refused', async () => {
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'gemini', model: 'm', messages: [{ role: 'user', content: 'x'.repeat(300000) }] }),
  });
  assert.equal(res.status, 413);
});

test('unit: isPrivateIp', () => {
  for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.0.1', '192.168.0.1', '169.254.1.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) {
    assert.equal(isPrivateIp(ip), false, ip);
  }
});

test('unit: validatePublicUrl rejects DNS pointing to private address', async () => {
  await assert.rejects(
    () => validatePublicUrl('https://example.com/', async () => [{ address: '10.1.2.3', family: 4 }]),
    /خاص/,
  );
  const ok = await validatePublicUrl('https://example.com/a', async () => [{ address: '93.184.216.34', family: 4 }]);
  assert.equal(ok.hostname, 'example.com');
});

test('unit: extractHtml strips scripts and decodes entities', () => {
  const { title, text } = extractHtml(
    '<html><head><title>عنوان &amp; اختبار</title><script>alert(1)</script></head>' +
    '<body><h1>مرحبًا</h1><p>فقرة أولى</p><ul><li>عنصر</li></ul></body></html>');
  assert.equal(title, 'عنوان & اختبار');
  assert.match(text, /مرحبًا/);
  assert.match(text, /- عنصر/);
  assert.doesNotMatch(text, /alert/);
});

test('unit: detectCloudflare', () => {
  assert.equal(detectCloudflare({
    status: 403, headers: { server: 'cloudflare', 'cf-mitigated': 'challenge' },
    body: '<title>Just a moment...</title>',
  }), true);
  assert.equal(detectCloudflare({ status: 200, headers: { server: 'nginx' }, body: '<p>hello</p>' }), false);
  assert.equal(detectCloudflare({ status: 200, headers: { server: 'cloudflare' }, body: '<p>normal page</p>' }), false);
});

test('unit: dedupeResults by DOI then title', () => {
  const out = dedupeResults([
    { title: 'Paper A', doi: '10.1/x' },
    { title: 'Paper A (duplicate)', doi: 'https://doi.org/10.1/X' },
    { title: 'Paper B' },
    { title: 'paper b!' },
    { title: '' },
  ]);
  assert.equal(out.length, 2);
});

test('unit: parseArxiv', () => {
  const xml = `<feed><entry><id>http://arxiv.org/abs/2401.00001v1</id>
    <title>Test   Paper</title><summary>An abstract.</summary>
    <published>2024-01-02T00:00:00Z</published>
    <author><name>Alice</name></author><author><name>Bob</name></author></entry></feed>`;
  const [paper] = parseArxiv(xml);
  assert.equal(paper.title, 'Test Paper');
  assert.deepEqual(paper.authors, ['Alice', 'Bob']);
  assert.equal(paper.year, 2024);
  assert.equal(paper.source, 'arXiv');
});
