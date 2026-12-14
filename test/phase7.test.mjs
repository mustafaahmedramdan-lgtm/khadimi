import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';
import { KhadimiAccounts } from '../lib/accounts.mjs';
import {
  PROMPT_LIBRARY, extractSourceLinks, followUpSuggestions,
} from '../lib/features11.mjs';
import { parseSseBuffer, streamChatProvider } from '../lib/streaming.mjs';
import { analyzeDataFile, analyzeRows, parseCsv } from '../lib/data-analysis.mjs';
import { createXlsx } from '../lib/office.mjs';

const root = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'khadimi-phase7-'));
const servers = [];
const originalFetch = globalThis.fetch;
const providerPrompts = [];
let base;
let jobBase;

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status, headers: { 'Content-Type': 'application/json' },
  });
}
async function start(options = {}) {
  const server = createServer({
    dbPath: path.join(tmp, `db-${servers.length}.sqlite`),
    env: {
      RATE_LIMIT_PER_MINUTE: '10000',
      USER_RATE_LIMIT_PER_MINUTE: '10000',
      AUTH_RATE_LIMIT_PER_15_MINUTES: '1000',
    },
    ...options,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}
async function post(baseUrl, pathName, body, headers = {}) {
  const res = await originalFetch(`${baseUrl}${pathName}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Khadimi-Request': '1', ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
async function register(baseUrl, email) {
  const res = await originalFetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Khadimi-Request': '1' },
    body: JSON.stringify({ email, password: 'long enough password' }),
  });
  const data = await res.json();
  return {
    data,
    headers: {
      Cookie: res.headers.get('set-cookie').split(';')[0],
      'X-CSRF-Token': data.csrfToken,
    },
  };
}
async function waitForJob(baseUrl, headers, jobId, statuses) {
  for (let i = 0; i < 100; i++) {
    const res = await originalFetch(`${baseUrl}/api/jobs/${jobId}`, { headers });
    const data = await res.json();
    if (statuses.includes(data.job.status)) return data.job;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('job did not reach expected status');
}

test.before(async () => {
  base = await start();
  jobBase = await start({
    jobRunner: async ({ body, signal }) => {
      if (body.query === 'fail') throw new Error('فشل تجريبي مقصود');
      if (body.query === 'slow') {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 5000);
          signal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new Error('aborted'));
          }, { once: true });
        });
      }
      return { finalMarkdown: `نتيجة خلفية: ${body.query}`, sources: [] };
    },
  });
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.startsWith('http://127.0.0.1:')) return originalFetch(url, options);
    if (href.includes('generativelanguage.googleapis.com')) {
      const body = JSON.parse(options.body);
      const prompt = body.contents?.map((c) => c.parts?.map((p) => p.text).join('')).join('\n') || '';
      providerPrompts.push({ provider: 'gemini', system: body.systemInstruction?.parts?.[0]?.text || '', prompt, href });
      if (href.includes(':streamGenerateContent')) {
        if (prompt.includes('full-json')) {
          return jsonResponse({ candidates: [{ content: { parts: [{ text: 'رد كامل مرة واحدة' }] } }] });
        }
        const sse = [
          'data: {"candidates":[{"content":{"parts":[{"text":"أهلًا "}]}}]}',
          '',
          'data: {"candidates":[{"content":{"parts":[{"text":"يا مصطفى"}]}}]}',
          '',
          '',
        ].join('\n');
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      }
      return jsonResponse({ candidates: [{ content: { parts: [{ text: 'رد عادي مع رابط https://example.org/claim' }] } }] });
    }
    if (href.includes('api.groq.com/openai/v1/chat/completions')) {
      const body = JSON.parse(options.body);
      providerPrompts.push({ provider: 'groq', system: body.messages?.[0]?.content || '', prompt: body.messages?.[1]?.content || '', href, stream: body.stream });
      const sse = [
        'data: {"choices":[{"delta":{"content":"جزء "}}]}',
        '',
        'data: {"choices":[{"delta":{"content":"تاني"}}]}',
        '',
        'data: [DONE]',
        '',
        '',
      ].join('\n');
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
    throw new Error(`unexpected upstream in phase7 test: ${href}`);
  };
});
test.after(async () => {
  globalThis.fetch = originalFetch;
  for (const server of servers) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('prompt library, follow-ups, and source extraction are local and explicit', () => {
  assert.deepEqual(PROMPT_LIBRARY.map((p) => p.id), [
    'cv', 'email', 'summarize', 'explain', 'translate', 'plan',
    'long-writing', 'code', 'data', 'decision',
  ]);
  assert.match(PROMPT_LIBRARY.find((p) => p.id === 'cv').prompt, /ما تخترع خبرة/);
  const followUps = followUpSuggestions({ question: 'ابحث عن سعر', reply: 'النتيجة' });
  assert.ok(followUps.some((f) => f.label === 'هات المصادر'));
  assert.ok(followUps.length <= 4);
  assert.deepEqual(extractSourceLinks('شوف https://example.org/a، و https://example.org/a و https://doi.org/10.1/x.'),
    [
      { title: 'example.org', url: 'https://example.org/a', source: 'example.org' },
      { title: 'doi.org', url: 'https://doi.org/10.1/x', source: 'doi.org' },
    ]);
  assert.deepEqual(parseSseBuffer('data: one\n\ndata: two\n'), { events: ['one'], rest: 'data: two\n' });
});

test('streaming adapter: SSE chunks, full JSON fallback, abort', async () => {
  const chunks = [];
  const out = await streamChatProvider({
    providerId: 'groq',
    provider: { kind: 'openai', url: 'https://api.groq.com/openai/v1/chat/completions' },
    model: 'test', apiKey: 'test-key', system: 'sys',
    messages: [{ role: 'user', content: 'hi' }],
    onChunk: (text) => chunks.push(text),
  });
  assert.equal(out.reply, 'جزء تاني');
  assert.equal(out.streamed, true);
  assert.deepEqual(chunks, ['جزء ', 'تاني']);

  const controller = new AbortController();
  const slowFetch = async (url, options) => new Response(new ReadableStream({
    start(streamController) {
      options.signal.addEventListener('abort', () => streamController.error(new Error('aborted')), { once: true });
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  const pending = streamChatProvider({
    providerId: 'groq',
    provider: { kind: 'openai', url: 'https://example.invalid/chat' },
    model: 'test', apiKey: 'test-key', system: 'sys',
    messages: [{ role: 'user', content: 'hi' }],
    signal: controller.signal, fetchFn: slowFetch,
  });
  controller.abort();
  await assert.rejects(pending, /أوقفنا الرد/);
});

test('chat stream endpoint emits meta/chunks/done and marks model-only reply unverified', async () => {
  const res = await originalFetch(`${base}/api/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Khadimi-Request': '1' },
    body: JSON.stringify({
      provider: 'gemini', model: 'gemini-2.5-pro', apiKey: 'test-key',
      messages: [{ role: 'user', content: 'قول أهلًا' }],
    }),
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const text = await res.text();
  assert.match(text, /event: meta/);
  assert.match(text, /event: chunk/);
  assert.match(text, /أهلًا /);
  assert.match(text, /event: done/);
  assert.match(text, /unverified-no-search/);
  assert.match(text, /followUps/);

  const full = await originalFetch(`${base}/api/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Khadimi-Request': '1' },
    body: JSON.stringify({
      provider: 'gemini', model: 'gemini-2.5-pro', apiKey: 'test-key',
      messages: [{ role: 'user', content: 'full-json' }],
    }),
  });
  const fullText = await full.text();
  assert.match(fullText, /رد كامل مرة واحدة/);
  assert.match(fullText, /رجّعت الرد كاملًا مرة واحدة بدل البث/);
});

test('long writing mode and unverified source metadata reach chat response', async () => {
  providerPrompts.length = 0;
  const { status, data } = await post(base, '/api/chat', {
    provider: 'gemini', model: 'gemini-2.5-pro', apiKey: 'test-key',
    responseMode: 'long', agentTemplate: 'writer',
    messages: [{ role: 'user', content: 'اكتب تحليلًا عن التعليم' }],
  });
  assert.equal(status, 200);
  assert.equal(data.responseMode, 'long');
  assert.equal(data.sourceStatus, 'unverified-no-search');
  assert.deepEqual(data.sources, []);
  assert.equal(data.mentionedLinks[0].url, 'https://example.org/claim');
  assert.ok(data.followUps.length >= 3);
  assert.match(providerPrompts[0].system, /كتابة وتحليل طويل/);
  assert.match(providerPrompts[0].system, /لا تخترع مصادر/);
});

test('conversation search and cross-conversation recall stay isolated and can be disabled', async () => {
  const accounts = new KhadimiAccounts({ dbPath: path.join(tmp, 'recall.sqlite'), env: {} });
  try {
    const a = accounts.register({ email: 'recall-a@example.com', password: 'long enough password' }).user;
    const b = accounts.register({ email: 'recall-b@example.com', password: 'long enough password' }).user;
    const project = accounts.createProject(a.id, { name: 'المحل' }).project;
    const old = accounts.createConversation(a.id, {
      title: 'ميزانية المحل', projectId: project.id,
      messages: [
        { role: 'user', content: 'ميزانية المحل والإيجار والمرتبات' },
        { role: 'assistant', content: 'اتفقنا نراجع ميزانية المحل كل أسبوع ونثبت الإيجار.' },
      ],
    }).conversation;
    accounts.createConversation(b.id, {
      title: 'ميزانية سرية',
      messages: [{ role: 'user', content: 'ميزانية المحل عند مستخدم تاني' }],
    });
    const found = accounts.searchConversations(a.id, { query: 'ميزانيه المحل', projectId: project.id });
    assert.equal(found.results.length, 1);
    assert.equal(found.results[0].conversationId, old.id);
    assert.equal(found.results[0].projectName, 'المحل');
    assert.match(found.results[0].snippet, /ميزانية المحل/);

    const refs = accounts.recallConversations(a.id, { query: 'أراجع ميزانية المحل والإيجار' });
    assert.equal(refs[0].conversationId, old.id);
    assert.equal(refs[0].source, 'محادثة سابقة في حسابك');
    accounts.updateProfile(a.id, { crossMemoryEnabled: false });
    assert.deepEqual(accounts.recallConversations(a.id, { query: 'ميزانية المحل' }), []);
    accounts.createMemory(a.id, { text: 'أفضل الرد القصير' });
    assert.equal(accounts.deleteAllMemories(a.id).deleted, 1);
    assert.equal(accounts.listMemories(a.id).length, 0);
  } finally {
    accounts.close();
  }
});

test('cross-conversation memory is injected with visible refs in chat', async () => {
  const alice = await register(base, 'cross-memory@example.com');
  const old = await post(base, '/api/conversations', {
    title: 'خطة المحل',
    messages: [{ role: 'user', content: 'خطة المحل تعتمد على متابعة المصاريف كل أسبوع' }],
  }, alice.headers);
  assert.equal(old.status, 201);
  providerPrompts.length = 0;
  const { status, data } = await post(base, '/api/chat', {
    provider: 'gemini', model: 'gemini-2.5-pro', apiKey: 'test-key',
    messages: [{ role: 'user', content: 'فكرني بخطة المحل والمصاريف' }],
  }, alice.headers);
  assert.equal(status, 200);
  assert.equal(data.memoryRefs[0].title, 'خطة المحل');
  assert.match(providerPrompts[0].system, /من محادثة سابقة «خطة المحل»/);
});

test('background jobs: queue success, failure, cancel, limit, isolation', async () => {
  const alice = await register(jobBase, 'jobs-a@example.com');
  const bob = await register(jobBase, 'jobs-b@example.com');
  const created = await post(jobBase, '/api/jobs', {
    kind: 'deep-research', title: 'بحث خلفي', query: 'موضوع', provider: 'gemini', model: 'test',
  }, alice.headers);
  assert.equal(created.status, 202);
  assert.match(created.data.note, /مفيش Push بعد قفل التطبيق/);
  const done = await waitForJob(jobBase, alice.headers, created.data.job.id, ['done']);
  assert.match(done.result.finalMarkdown, /نتيجة خلفية: موضوع/);

  const failedCreated = await post(jobBase, '/api/jobs', {
    kind: 'deep-research', title: 'بحث فاشل', query: 'fail', provider: 'gemini', model: 'test',
  }, alice.headers);
  const failed = await waitForJob(jobBase, alice.headers, failedCreated.data.job.id, ['failed']);
  assert.match(failed.error, /فشل تجريبي/);

  const slow = await post(jobBase, '/api/jobs', {
    kind: 'deep-research', title: 'بحث بطيء', query: 'slow', provider: 'gemini', model: 'test',
  }, alice.headers);
  await waitForJob(jobBase, alice.headers, slow.data.job.id, ['running']);
  const bobGet = await originalFetch(`${jobBase}/api/jobs/${slow.data.job.id}`, { headers: bob.headers });
  assert.equal(bobGet.status, 404);
  const cancelled = await post(jobBase, `/api/jobs/${slow.data.job.id}/cancel`, {}, alice.headers);
  assert.equal(cancelled.data.job.status, 'cancelled');

  const guest = await post(jobBase, '/api/jobs', { kind: 'task', goal: 'x', steps: [] });
  assert.equal(guest.status, 401);
});

test('data analysis: CSV stats, XLSX rows, safe SVG, correlation', () => {
  assert.deepEqual(parseCsv('name,value\n"أ, ب",10\nج,20\n'), [
    ['name', 'value'], ['أ, ب', '10'], ['ج', '20'],
  ]);
  const csv = analyzeDataFile({
    name: 'sales.csv', format: 'csv', chartType: 'bar',
    text: 'الشهر,المبيعات,المصاريف\nيناير,100,40\nفبراير,150,50\nمارس,200,60\n',
  });
  assert.equal(csv.rows, 3);
  const sales = csv.columns.find((c) => c.name === 'المبيعات');
  assert.equal(sales.mean, 150);
  assert.equal(sales.median, 150);
  assert.equal(csv.correlation.value, 1);
  assert.match(csv.chart.svg, /<svg/);
  assert.match(csv.chart.svg, /<rect/);

  const xlsx = createXlsx('بيانات', [
    ['الاسم', 'القيمة'],
    ['<script>alert(1)</script>', 5],
    ['ب', 15],
  ]);
  const analyzed = analyzeDataFile({
    name: 'data.xlsx', format: 'xlsx', chartType: 'line',
    dataBase64: xlsx.toString('base64'),
  });
  assert.equal(analyzed.rows, 2);
  assert.match(analyzed.chart.svg, /<polyline/);
  assert.ok(!analyzed.chart.svg.includes('<script>'));
  assert.match(analyzed.chart.svg, /&lt;script&gt;/);
  assert.match(analyzed.note, /مش بنحسب الصيغ/);

  const direct = analyzeRows([['x'], ['1'], [''], ['3']]);
  assert.equal(direct.columns[0].missing, 1);
});

test('data analysis endpoint and health/UI expose additions', async () => {
  const { status, data } = await post(base, '/api/data/analyze', {
    name: 'a.csv', format: 'csv', text: 'x,y\n1,2\n2,4\n3,6\n', chartType: 'line',
  });
  assert.equal(status, 200);
  assert.equal(data.correlation.value, 1);
  assert.match(data.chart.svg, /<svg/);

  const health = await (await originalFetch(`${base}/api/health`)).json();
  assert.equal(health.version, '1.3.0');
  assert.ok(health.features.responseModes.includes('long'));
  assert.match(health.features.streaming, /sse/);
  assert.match(health.features.backgroundJobs, /no-push-after-close/);
  assert.match(health.features.dataAnalysis, /svg/);

  const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
  for (const marker of [
    'id="promptLibrary"', 'مكتبة أوامر جاهزة', 'id="stopStreamBtn"', 'إيقاف الرد',
    'id="streamingToggle"', 'id="crossMemoryToggle"', 'id="chatSearchResults"',
    'id="sidebarCreateProjectBtn"', 'id="backgroundTaskBtn"', 'id="backgroundJobsList"',
    'data-tool="data"', 'id="analyzeDataBtn"', 'value="long"', 'كتابة وتحليل طويل',
    'id="deleteAllMemoriesBtn"',
  ]) assert.ok(html.includes(marker), marker);
  for (const marker of [
    'streamChat', '/api/chat/stream', 'messageFooter', 'افتح المصدر', 'غير موثق بمصدر بحثي',
    'localFollowUps', 'localMemoryRefs', '/api/conversations/search',
    'loadBackgroundJobs', 'startBackgroundJob', 'analyzeDataFromUi', '/api/data/analyze',
  ]) assert.ok(app.includes(marker), marker);
});
