import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';
import { KhadimiAccounts } from '../lib/accounts.mjs';
import {
  AGENT_TEMPLATES, agentInstruction, buildDailySummaryQueries,
  buildDeepResearchSteps, buildReviewPrompt, normalizeArabic,
  rankProjectFiles, tokenize,
} from '../lib/features11.mjs';

const root = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'khadimi-phase6-'));
const servers = [];
const originalFetch = globalThis.fetch;
const providerPrompts = [];
let failGroq = false;
let base;

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status, headers: { 'Content-Type': 'application/json' },
  });
}
async function start(env = {}) {
  const server = createServer({
    dbPath: path.join(tmp, `db-${servers.length}.sqlite`),
    env: {
      RATE_LIMIT_PER_MINUTE: '10000',
      USER_RATE_LIMIT_PER_MINUTE: '10000',
      AUTH_RATE_LIMIT_PER_15_MINUTES: '1000',
      ...env,
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}
async function post(pathName, body, headers = {}) {
  const res = await originalFetch(`${base}${pathName}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Khadimi-Request': '1', ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
async function register(email) {
  const res = await originalFetch(`${base}/api/auth/register`, {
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

test.before(async () => {
  base = await start();
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.startsWith('http://127.0.0.1:')) return originalFetch(url, options);
    if (href.includes('generativelanguage.googleapis.com')) {
      const body = JSON.parse(options.body);
      const prompt = body.contents?.map((c) => c.parts?.map((p) => p.text).join('')).join('\n') || '';
      providerPrompts.push({ provider: 'gemini', system: body.systemInstruction?.parts?.[0]?.text || '', prompt });
      let reply = 'رد الأساسية التجريبي';
      if (prompt.includes('راجع الرد التالي')) reply = 'أخطاء محتملة: رقم بلا مصدر.\nمعلومات بلا مصدر: التاريخ.\nنقاط تحتاج تحقق: السعر.';
      else if (prompt.includes('ملخص يومي')) reply = 'ملخص اليوم من المصادر والمهام المكتوبة بس.';
      else if (prompt.includes('بحث عميق موثق')) reply = 'الخلاصة بالمصادر. التعارض: مصدر يقول نعم وآخر يقول لا. المعلومات الناقصة: التاريخ الدقيق.';
      return jsonResponse({ candidates: [{ content: { parts: [{ text: reply }] } }] });
    }
    if (href.includes('api.groq.com/openai/v1/chat/completions')) {
      const body = JSON.parse(options.body);
      providerPrompts.push({ provider: 'groq', system: body.messages?.[0]?.content || '', prompt: body.messages?.[1]?.content || '' });
      if (failGroq) return jsonResponse({ error: { message: 'temporary failure' } }, 503);
      return jsonResponse({ choices: [{ message: { content: 'رد البديلة التجريبي' } }] });
    }
    if (href.includes('api.openalex.org')) {
      return jsonResponse({ results: [{
        display_name: 'دراسة أولى', authorships: [{ author: { display_name: 'باحث' } }],
        publication_year: 2024, doi: 'https://doi.org/10.1000/one', id: 'https://openalex.org/W1',
        abstract_inverted_index: { النتيجة: [0], إيجابية: [1] },
      }] });
    }
    if (href.includes('api.crossref.org')) {
      return jsonResponse({ message: { items: [{
        title: ['دراسة ثانية متعارضة'], author: [{ given: 'سارة', family: 'علي' }],
        issued: { 'date-parts': [[2023]] }, URL: 'https://doi.org/10.1000/two', DOI: '10.1000/two',
        abstract: 'النتيجة سلبية في هذه الدراسة',
      }] } });
    }
    if (href.includes('export.arxiv.org')) {
      return new Response('<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>', { status: 200 });
    }
    if (href.includes('eutils.ncbi.nlm.nih.gov')) {
      return jsonResponse({ esearchresult: { idlist: [] } });
    }
    if (href.includes('api.semanticscholar.org')) return jsonResponse({ data: [] });
    if (href.includes('api.duckduckgo.com')) {
      const q = new URL(href).searchParams.get('q') || '';
      return jsonResponse({
        Heading: q,
        AbstractText: q.includes('طقس') ? 'طقس القاهرة مشمس بحسب المصدر التجريبي' : 'خبر تجريبي من مصدر محدود',
        AbstractURL: 'https://example.org/news',
        RelatedTopics: [],
      });
    }
    if (href.includes('wikipedia.org')) {
      return jsonResponse(['بحث', ['صفحة موسوعية'], ['نبذة'], ['https://ar.wikipedia.org/wiki/Test']]);
    }
    throw new Error(`unexpected upstream in phase6 test: ${href}`);
  };
});
test.after(async () => {
  globalThis.fetch = originalFetch;
  for (const server of servers) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('agent templates: general roles with explicit professional boundary', () => {
  assert.deepEqual(Object.keys(AGENT_TEMPLATES), [
    'general', 'researcher', 'teacher', 'writer', 'planner', 'programmer', 'decision',
  ]);
  for (const id of Object.keys(AGENT_TEMPLATES)) {
    assert.match(agentInstruction(id), /مش معناه تخصص مهني مرخص/);
  }
  assert.match(agentInstruction('researcher'), /التعارض بين المصادر/);
  assert.match(agentInstruction('teacher'), /مثالًا/);
  assert.match(agentInstruction('decision'), /القرار النهائي للمستخدم/);
});

test('project knowledge TF-IDF: Arabic normalization, ranking, snippets', () => {
  assert.equal(normalizeArabic('الإدارةُ في المدرسة'), 'الاداره في المدرسه');
  assert.deepEqual(tokenize('ميزانيةُ المحلّ والأسعار'), ['ميزانيه', 'المحل', 'والاسعار']);
  const results = rankProjectFiles([
    {
      id: 'weak', projectId: 'p1', projectName: 'شغل', name: 'ملاحظات عامة',
      content: 'كلام عام عن السوق والزبائن والمنتجات من غير تفاصيل مالية كثيرة.',
      updatedAt: '2026-01-02',
    },
    {
      id: 'strong', projectId: 'p1', projectName: 'شغل', name: 'ميزانية المحل',
      content: 'ميزانية المحل هذا الشهر: الإيجار والمرتبات والمصاريف. ميزانية المحل تحتاج متابعة أسبوعية.',
      updatedAt: '2026-01-01',
    },
  ], 'ميزانيه المحل');
  assert.equal(results[0].id, 'strong');
  assert.equal(results[0].projectName, 'شغل');
  assert.match(results[0].snippet, /ميزانية المحل/);
  assert.ok(results[0].score > (results[1]?.score || 0));
  assert.throws(() => rankProjectFiles([], 'في من'), /كلمة/);
});

test('deep research, review, and daily summary builders stay explicit', () => {
  assert.deepEqual(buildDeepResearchSteps({
    query: 'موضوع', urls: ['https://a.example', 'https://b.example', 'https://c.example', 'https://d.example'],
  }), [
    { type: 'academic', query: 'موضوع' },
    { type: 'web', query: 'موضوع' },
    { type: 'read', url: 'https://a.example' },
    { type: 'read', url: 'https://b.example' },
    { type: 'read', url: 'https://c.example' },
  ]);
  const review = buildReviewPrompt({ question: 'سؤال', reply: 'رد' });
  assert.match(review, /أخطاء محتملة/);
  assert.match(review, /بلا مصدر/);
  assert.match(review, /تحتاج تحقق/);
  assert.deepEqual(buildDailySummaryQueries({ topic: 'التعليم', location: 'القاهرة' }).map((q) => q.kind), ['news', 'weather']);
  assert.deepEqual(buildDailySummaryQueries({ includeNews: false, location: '' }), []);
});

test('UI exposes 1.1.0 actions, easy mode, agent templates, daily summary, project search', () => {
  const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'public/styles.css'), 'utf8');
  for (const marker of [
    'id="modelSwitch"', 'id="moreBtn"', 'id="easyModeBtn"', 'id="compareBtn"', 'قارن بين موديلين',
    'id="reviewBtn"', 'راجع آخر رد', 'id="agentTemplateSelect"', 'id="easyModeToggle"',
    'value="deep"', 'بحث عميق موثق', 'id="deepUrls"', 'id="reminderKind"',
    'ملخص يومي', 'id="dailySummaryNowBtn"', 'id="projectKnowledgeSearchBtn"',
    'ابحث في معرفة مشاريعك', 'مش تخصص مهني مرخص',
  ]) assert.ok(html.includes(marker), marker);
  for (const marker of [
    'compareModels', 'reviewLatestReply', 'runDailySummary', 'searchProjectKnowledge',
    'setEasyMode', '/api/deep-research', '/api/compare-models', '/api/review-reply',
    '/api/daily-summary', '/api/project-files/search', 'agentTemplate',
  ]) assert.ok(app.includes(marker), marker);
  assert.match(css, /body\.easy-mode \.btn/);
  assert.match(css, /\.compare-grid\{display:grid;grid-template-columns:1fr 1fr/);
});

test('health reports 1.1.0 features without secrets', async () => {
  const res = await originalFetch(`${base}/api/health`);
  const data = await res.json();
  assert.equal(data.phase, 6);
  assert.equal(data.version, '1.5.0');
  assert.match(data.features.deepResearch, /source-constrained/);
  assert.match(data.features.compareModels, /parallel/);
  assert.deepEqual(data.features.agentTemplates, Object.keys(AGENT_TEMPLATES));
  assert.match(data.features.projectKnowledgeSearch, /tfidf/);
});

test('accounts: agent template, easy mode, daily reminder, project knowledge isolation', () => {
  const accounts = new KhadimiAccounts({ dbPath: path.join(tmp, 'accounts11.sqlite'), env: {} });
  try {
    const a = accounts.register({ email: 'a11@example.com', password: 'long enough password' }).user;
    const b = accounts.register({ email: 'b11@example.com', password: 'long enough password' }).user;
    const updated = accounts.updateProfile(a.id, { agentTemplate: 'teacher', easyMode: true }).user;
    assert.equal(updated.agentTemplate, 'teacher');
    assert.equal(updated.easyMode, true);
    assert.throws(() => accounts.updateProfile(a.id, { agentTemplate: 'doctor' }), /قالب وكيل/);
    assert.throws(() => accounts.updateProfile(a.id, { easyMode: 'yes' }), /صح أو غلط/);

    const reminder = accounts.createReminder(a.id, {
      kind: 'daily-summary', title: 'ملخصي اليومي', topic: 'التعليم', location: 'القاهرة',
      note: 'أراجع الدرس', dueAt: new Date(Date.now() + 86400000).toISOString(), repeat: 'daily',
    }).reminder;
    assert.equal(reminder.kind, 'daily-summary');
    assert.equal(reminder.topic, 'التعليم');
    assert.equal(reminder.location, 'القاهرة');
    assert.equal(accounts.listReminders(b.id).length, 0);
    assert.equal(accounts.exportUser(a.id).reminders[0].kind, 'daily-summary');

    const projectA = accounts.createProject(a.id, { name: 'مشروع أ' }).project;
    const projectB = accounts.createProject(b.id, { name: 'مشروع ب' }).project;
    accounts.createProjectFile(a.id, {
      projectId: projectA.id, name: 'ميزانية المحل',
      content: 'ميزانية المحل تشمل الإيجار والمرتبات ومتابعة المصاريف.',
    });
    accounts.createProjectFile(b.id, {
      projectId: projectB.id, name: 'ميزانية سرية',
      content: 'ميزانية المحل عند المستخدم الثاني لا يجب أن تظهر للأول.',
    });
    const found = accounts.searchProjectKnowledge(a.id, { query: 'ميزانيه المحل' });
    assert.equal(found.results.length, 1);
    assert.equal(found.results[0].projectName, 'مشروع أ');
    assert.match(found.results[0].snippet, /الإيجار/);
    assert.throws(() => accounts.searchProjectKnowledge(a.id, { query: 'ميزانية', projectId: projectB.id }), /مش موجود/);
  } finally {
    accounts.close();
  }
});

test('deep research without key: sources and explicit no-synthesis conflict note', async () => {
  const { status, data } = await post('/api/deep-research', {
    query: 'أثر النوم على التعلم', provider: 'gemini', model: 'gemini-2.5-pro', apiKey: '',
  });
  assert.equal(status, 200);
  assert.equal(data.mode, 'deep-research');
  assert.equal(data.synthesized, false);
  assert.deepEqual(data.steps.map((s) => s.type), ['academic', 'web']);
  assert.ok(data.sources.some((s) => s.url.includes('doi.org/10.1000/one')));
  assert.match(data.finalMarkdown, /مصادر البحث العميق/);
  assert.match(data.finalMarkdown, /ما عملناش توليف ولا تحليل تعارض/);
  assert.match(data.finalMarkdown, /دراسة ثانية متعارضة/);
});

test('deep research with key: source-constrained synthesis prompt asks conflicts and gaps', async () => {
  providerPrompts.length = 0;
  const { status, data } = await post('/api/deep-research', {
    query: 'أثر النوم على التعلم', provider: 'gemini', model: 'gemini-2.5-pro',
    apiKey: 'test-primary-key', urls: ['http://127.0.0.1/private'],
  });
  assert.equal(status, 200);
  assert.equal(data.synthesized, true);
  assert.equal(data.steps.length, 3);
  assert.equal(data.steps[2].status, 'error');
  assert.match(data.finalMarkdown, /التعارض:/);
  assert.match(data.finalMarkdown, /المعلومات الناقصة:/);
  const captured = providerPrompts.find((p) => p.provider === 'gemini');
  assert.match(captured.prompt, /مصدرك الوحيد/);
  assert.match(captured.prompt, /التعارض بين المصادر/);
  assert.match(captured.prompt, /المعلومات الناقصة/);
  assert.match(captured.system, /قالب الوكيل: باحث/);
});

test('compare models: missing fallback refuses; configured pair answers in parallel with warning', async () => {
  const missing = await post('/api/compare-models', {
    question: 'اشرح الجاذبية', provider: 'gemini', model: 'gemini-2.5-pro', apiKey: 'test-primary-key',
  });
  assert.equal(missing.status, 400);
  assert.match(missing.data.error, /المقارنة مش جاهزة دلوقتي/);

  providerPrompts.length = 0;
  const ok = await post('/api/compare-models', {
    question: 'اشرح الجاذبية', provider: 'gemini', model: 'gemini-2.5-pro', apiKey: 'test-primary-key',
    fallback: { provider: 'groq', model: 'llama-test', apiKey: 'test-fallback-key' },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.primary.reply, 'رد الأساسية التجريبي');
  assert.equal(ok.data.fallback.reply, 'رد البديلة التجريبي');
  assert.match(ok.data.warning, /استهلكت من حد الشركتين/);
  assert.deepEqual(providerPrompts.map((p) => p.provider).sort(), ['gemini', 'groq']);

  failGroq = true;
  try {
    const partial = await post('/api/compare-models', {
      question: 'اشرح الجاذبية', provider: 'gemini', model: 'gemini-2.5-pro', apiKey: 'test-primary-key',
      fallback: { provider: 'groq', model: 'llama-test', apiKey: 'test-fallback-key' },
    });
    assert.equal(partial.status, 200);
    assert.equal(partial.data.primary.ok, true);
    assert.equal(partial.data.fallback.ok, false);
    assert.match(partial.data.fallback.error, /503|temporary/);
  } finally {
    failGroq = false;
  }
});

test('review reply: no key refuses explicitly; BYOK review uses required sections', async () => {
  const noKey = await post('/api/review-reply', {
    question: 'كم السعر؟', reply: 'السعر 100 جنيه أكيد.',
    provider: 'gemini', model: 'gemini-2.5-pro', apiKey: '',
  });
  assert.equal(noKey.status, 400);
  assert.match(noKey.data.error, /مش جاهزة دلوقتي/);

  providerPrompts.length = 0;
  const ok = await post('/api/review-reply', {
    question: 'كم السعر؟', reply: 'السعر 100 جنيه أكيد.',
    provider: 'gemini', model: 'gemini-2.5-pro', apiKey: 'test-primary-key',
  });
  assert.equal(ok.status, 200);
  assert.match(ok.data.review, /أخطاء محتملة/);
  assert.match(ok.data.note, /ممكن تغلط/);
  assert.match(providerPrompts[0].prompt, /معلومات اتقالت بلا مصدر/);
  assert.match(providerPrompts[0].prompt, /نقاط تحتاج تحقق/);
});

test('daily summary: no key gives sources/tasks only and no unconnected personal-data claim', async () => {
  const { status, data } = await post('/api/daily-summary', {
    topic: 'التعليم', location: 'القاهرة', tasks: 'أراجع الدرس وأكلم المحاسب',
    provider: 'gemini', model: 'gemini-2.5-pro', apiKey: '',
  });
  assert.equal(status, 200);
  assert.equal(data.synthesized, false);
  assert.deepEqual(data.queries.map((q) => q.kind), ['news', 'weather']);
  assert.match(data.markdown, /أراجع الدرس/);
  assert.match(data.markdown, /طقس القاهرة/);
  assert.match(data.markdown, /ما قراش بريدك ولا تقويمك/);
  assert.ok(data.sources.length >= 1);
});

test('daily summary with key and saved reminder: synthesis stays within supplied context', async () => {
  const alice = await register('daily11@example.com');
  const created = await post('/api/reminders', {
    kind: 'daily-summary', title: 'ملخصي اليومي', topic: 'التعليم', location: 'القاهرة',
    note: 'أراجع الدرس', dueAt: new Date(Date.now() + 86400000).toISOString(), repeat: 'daily',
  }, alice.headers);
  assert.equal(created.status, 201);
  providerPrompts.length = 0;
  const { status, data } = await post('/api/daily-summary', {
    reminderId: created.data.reminder.id,
    provider: 'gemini', model: 'gemini-2.5-pro', apiKey: 'test-primary-key',
  }, alice.headers);
  assert.equal(status, 200);
  assert.equal(data.synthesized, true);
  assert.match(data.markdown, /ملخص اليوم من المصادر/);
  assert.match(data.personalDataNote, /مش مربوطين/);
  const captured = providerPrompts.find((p) => p.provider === 'gemini');
  assert.match(captured.prompt, /ما تدّعيش إنك قريت بريده أو تقويمه/);
  assert.match(captured.prompt, /أراجع الدرس/);
  assert.match(captured.system, /قالب الوكيل: مخطط/);
});

test('chat agent template reaches system prompt; invalid template refuses', async () => {
  providerPrompts.length = 0;
  const ok = await post('/api/chat', {
    provider: 'gemini', model: 'gemini-2.5-pro', apiKey: 'test-primary-key',
    agentTemplate: 'teacher', messages: [{ role: 'user', content: 'اشرح الكسور' }],
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.agentTemplate, 'teacher');
  assert.match(providerPrompts[0].system, /قالب الوكيل: مدرس/);
  assert.match(providerPrompts[0].system, /تخصص مهني مرخص/);

  const bad = await post('/api/chat', {
    provider: 'gemini', model: 'gemini-2.5-pro', apiKey: 'test-primary-key',
    agentTemplate: 'licensed-doctor', messages: [{ role: 'user', content: 'شخصني' }],
  });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /قالب وكيل/);
});

test('project knowledge HTTP search is authenticated and ranked', async () => {
  const guest = await originalFetch(`${base}/api/project-files/search?q=${encodeURIComponent('ميزانية')}`);
  assert.equal(guest.status, 401);
  const alice = await register('knowledge11@example.com');
  const project = await post('/api/projects', { name: 'محلي' }, alice.headers);
  await post('/api/project-files', {
    projectId: project.data.project.id, name: 'ميزانية المحل',
    content: 'ميزانية المحل تشمل الإيجار والمرتبات.',
  }, alice.headers);
  const res = await originalFetch(
    `${base}/api/project-files/search?q=${encodeURIComponent('ميزانيه المحل')}`,
    { headers: alice.headers },
  );
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.method, 'local-tfidf');
  assert.equal(data.results[0].projectName, 'محلي');
  assert.match(data.results[0].snippet, /الإيجار/);
});
