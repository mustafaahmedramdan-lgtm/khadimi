import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { createServer } from '../server.mjs';
import { createZip, parseZip } from '../lib/zip.mjs';
import {
  createDocx, extractDocx, createXlsx, extractXlsx,
  createPptx, extractPptx, createCsv,
} from '../lib/office.mjs';
import { extractPdfText } from '../lib/pdf.mjs';
import { executeWriteOp, validateWriteOp } from '../lib/github-write.mjs';
import { runTask, validateTaskSteps } from '../lib/task.mjs';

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
  return { status: res.status, headers: res.headers, body: await res.json().catch(() => ({})) };
}

function makePdf(content, { compress = true, extra = '' } = {}) {
  const raw = Buffer.from(content, 'latin1');
  const data = compress ? zlib.deflateSync(raw) : raw;
  return Buffer.concat([
    Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Page>>endobj\n2 0 obj<</Length ${data.length}${compress ? '/Filter/FlateDecode' : ''}>>stream\n`, 'latin1'),
    data,
    Buffer.from(`\nendstream endobj\n${extra}\n%%EOF`, 'latin1'),
  ]);
}

/* ---------------- Files: import/export units ---------------- */

test('docx export -> import roundtrip keeps Arabic text', () => {
  const buf = createDocx('عنوان عربي', '## قسم\n- نقطة أولى\nنص عربي للاختبار');
  const files = parseZip(buf);
  assert.ok(files.has('word/document.xml'));
  assert.match(files.get('word/document.xml').toString(), /w:bidi/);
  const out = extractDocx(buf);
  assert.match(out.text, /عنوان عربي/);
  assert.match(out.text, /نص عربي للاختبار/);
});

test('xlsx export -> import roundtrip keeps cells, numbers, Arabic sheet', () => {
  const buf = createXlsx('بيانات', [['الاسم', 'القيمة'], ['مصطفى', 42], ['أ,ب', 'x"y']]);
  const out = extractXlsx(buf);
  assert.match(out.text, /ورقة: بيانات/);
  assert.match(out.text, /مصطفى\t42/);
  assert.match(out.text, /أ,ب\tx"y/);
  assert.match(parseZip(buf).get('xl/worksheets/sheet1.xml').toString(), /rightToLeft="1"/);
});

test('xlsx import reads shared strings', () => {
  const buf = createZip([
    { name: 'xl/workbook.xml', data: '<workbook><sheets><sheet name="S1" sheetId="1"/></sheets></workbook>' },
    { name: 'xl/sharedStrings.xml', data: '<sst><si><t>مرحبًا</t></si><si><t>عالم</t></si></sst>' },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c><c r="D1"><v>7</v></c></row></sheetData></worksheet>',
    },
  ]);
  assert.match(extractXlsx(buf).text, /مرحبًا\t\tعالم\t7/);
});

test('pptx export -> import roundtrip with chunked slides', () => {
  const content = Array.from({ length: 10 }, (_, i) => `بند ${i + 1}`).join('\n');
  const buf = createPptx('عرض عربي', content);
  const files = parseZip(buf);
  assert.ok(files.has('ppt/presentation.xml'));
  assert.ok(files.has('ppt/slides/slide3.xml')); // title + 8 + 2
  const out = extractPptx(buf);
  assert.equal(out.meta.slides, 3);
  assert.match(out.text, /عرض عربي/);
  assert.match(out.text, /بند 10/);
});

test('csv export has BOM and quoting', () => {
  const csv = createCsv([['أ', 'ب,ج'], ['x"y', 'سطر\nجديد']]).toString('utf8');
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(csv, /"ب,ج"/);
  assert.match(csv, /"x""y"/);
});

test('zip guards: traversal, entry count, bomb ratio, bad CRC', () => {
  assert.throws(() => parseZip(createZip([{ name: '../evil.txt', data: 'x' }])), /غير آمن/);
  const many = createZip(Array.from({ length: 301 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' })));
  assert.throws(() => parseZip(many), /كثيرة جدًا/);
  const bomb = createZip([{ name: 'big.txt', data: Buffer.alloc(2 * 1024 * 1024, 0) }]);
  assert.throws(() => parseZip(bomb), /zip bomb/);
  const good = createZip([{ name: 'a.txt', data: 'hello' }]);
  const corrupted = Buffer.from(good);
  corrupted[corrupted.length - 30] ^= 0xff; // flip a central-directory CRC byte area
  assert.throws(() => parseZip(corrupted));
  assert.throws(() => parseZip(Buffer.from('not a zip')), /ZIP/);
});

test('pdf: FlateDecode Tj/TJ text, uncompressed, line breaks', () => {
  const pdf = makePdf('BT /F1 24 Tf 100 700 Td (Hello PDF) Tj T* [(Second) -200 (line)] TJ ET');
  const out = extractPdfText(pdf);
  assert.equal(out.meta.pages, 1);
  assert.match(out.text, /Hello PDF\nSecond line/);
  const plain = extractPdfText(makePdf('BT (Plain text) Tj ET', { compress: false }));
  assert.match(plain.text, /Plain text/);
});

test('pdf: ToUnicode CMap maps CID codes (Arabic-style fonts)', () => {
  const cmap = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap ' +
    '1 begincodespacerange <0000> <FFFF> endcodespacerange ' +
    '2 beginbfchar <0001> <0645> <0002> <0631> endbfchar endcmap end end';
  const content = 'BT <00010002> Tj ET';
  const streams = [cmap, content].map((s) => {
    const data = zlib.deflateSync(Buffer.from(s, 'latin1'));
    return Buffer.concat([
      Buffer.from(`<</Length ${data.length}/Filter/FlateDecode>>stream\n`, 'latin1'),
      data, Buffer.from('\nendstream\n', 'latin1'),
    ]);
  });
  const pdf = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj<</Type/Page>>endobj\n', 'latin1'),
    ...streams, Buffer.from('%%EOF', 'latin1'),
  ]);
  assert.equal(extractPdfText(pdf).text, 'مر');
});

test('pdf: encrypted refused, scanned (no text) warns OCR, non-pdf refused', () => {
  assert.throws(() => extractPdfText(makePdf('BT (x) Tj ET', { extra: 'trailer<</Encrypt 5 0 R>>' })), /مشفّر/);
  const scanned = extractPdfText(makePdf('q 612 0 0 792 0 0 cm /Im1 Do Q'));
  assert.equal(scanned.text, '');
  assert.ok(scanned.warnings.some((w) => /OCR/.test(w)));
  assert.throws(() => extractPdfText(Buffer.from('hello')), /PDF/);
});

/* ---------------- Files: HTTP ---------------- */

test('HTTP file extract: docx and pdf, rejects bad type and empty', async () => {
  const docx = createDocx('عنوان', 'محتوى عربي');
  const a = await post('/api/files/extract', { name: 'a.docx', dataBase64: docx.toString('base64') });
  assert.equal(a.status, 200);
  assert.equal(a.body.kind, 'docx');
  assert.match(a.body.text, /محتوى عربي/);
  const pdf = makePdf('BT (HTTP PDF) Tj ET');
  const b = await post('/api/files/extract', { name: 'a.pdf', dataBase64: pdf.toString('base64') });
  assert.equal(b.status, 200);
  assert.match(b.body.text, /HTTP PDF/);
  const c = await post('/api/files/extract', { name: 'a.exe', dataBase64: Buffer.from('x').toString('base64') });
  assert.equal(c.status, 415);
  const d = await post('/api/files/extract', { name: 'a.docx', dataBase64: '' });
  assert.equal(d.status, 400);
});

test('HTTP file export: docx/xlsx/pptx/csv are valid structures', async () => {
  for (const format of ['docx', 'xlsx', 'pptx', 'csv']) {
    const res = await fetch(`${base}/api/files/export`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        format, title: 'محادثة عربية',
        content: '## رد\nنص عربي',
        rows: [['الدور', 'المحتوى'], ['أنت', 'مرحبًا']],
      }),
    });
    assert.equal(res.status, 200, format);
    assert.match(res.headers.get('content-disposition') || '', /attachment/);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.ok(buf.length > 20, format);
    if (format === 'csv') assert.match(buf.toString('utf8'), /مرحبًا/);
    else {
      const files = parseZip(buf); // structure opens programmatically
      assert.ok(files.has('[Content_Types].xml'), format);
    }
  }
  const bad = await post('/api/files/export', { format: 'pdf', title: 'x', content: 'y' });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /طباعة المتصفح/);
});

/* ---------------- GitHub write guard ---------------- */

const GH_ENV = { GITHUB_TOKEN: 'test-token-not-real', GITHUB_WRITE_REPOS: 'owner/repo, Other/Thing' };
const mockFetch = (handler) => {
  const calls = [];
  const fn = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null, headers: options.headers });
    const { status = 200, data = {} } = handler(url, options) || {};
    return { status, text: async () => JSON.stringify(data) };
  };
  fn.calls = calls;
  return fn;
};

test('github write: dry-run is default, previews, never fetches', async () => {
  const fetchFn = mockFetch(() => { throw new Error('must not fetch in dry-run'); });
  const out = await executeWriteOp(
    { action: 'create-pr', repo: 'owner/repo', title: 'T', head: 'feat', base: 'main' },
    { env: GH_ENV, fetchFn },
  );
  assert.equal(out.dryRun, true);
  assert.equal(out.executed, false);
  assert.equal(fetchFn.calls.length, 0);
  assert.match(out.message, /dry-run/);
  assert.equal(out.requests[0].method, 'POST');
});

test('github write: refuses without token, without allowlist, off-allowlist repo', async () => {
  const op = { action: 'comment-issue', repo: 'owner/repo', issueNumber: 3, body: 'hi' };
  await assert.rejects(() => executeWriteOp(op, { env: {}, fetchFn: mockFetch(() => ({})) }), /GITHUB_TOKEN/);
  await assert.rejects(
    () => executeWriteOp(op, { env: { GITHUB_TOKEN: 'x' }, fetchFn: mockFetch(() => ({})) }),
    /GITHUB_WRITE_REPOS/,
  );
  await assert.rejects(
    () => executeWriteOp({ ...op, repo: 'evil/repo' }, { env: GH_ENV, fetchFn: mockFetch(() => ({})) }),
    /قائمة سماح/,
  );
});

test('github write: real write requires explicit confirm', async () => {
  await assert.rejects(
    () => executeWriteOp(
      { action: 'comment-issue', repo: 'owner/repo', issueNumber: 3, body: 'hi', dryRun: false },
      { env: GH_ENV, fetchFn: mockFetch(() => ({})) },
    ),
    /تأكيدًا صريحًا/,
  );
});

test('github write: validation rejects bad branch/path/action/pr same-branch', () => {
  assert.throws(() => validateWriteOp({ action: 'nope', repo: 'o/r' }), /غير مدعومة/);
  assert.throws(() => validateWriteOp({ action: 'create-branch', repo: 'o/r', branch: '../x' }), /غير صالح/);
  assert.throws(() => validateWriteOp({ action: 'upsert-file', repo: 'o/r', path: '../secret', message: 'm', content: 'x' }), /غير آمن/);
  assert.throws(() => validateWriteOp({ action: 'create-pr', repo: 'o/r', title: 't', head: 'main', base: 'main' }), /نفسهما/);
});

test('github write: mocked execution builds correct requests (no real write)', async () => {
  // create-branch: GET base ref then POST refs
  let fetchFn = mockFetch((url, o) => {
    if (o.method === 'GET') return { data: { object: { sha: 'a'.repeat(40) } } };
    return { status: 201, data: { ref: 'refs/heads/feat', object: { sha: 'a'.repeat(40) } } };
  });
  let out = await executeWriteOp(
    { action: 'create-branch', repo: 'owner/repo', branch: 'feat', base: 'main', dryRun: false, confirm: true },
    { env: GH_ENV, fetchFn },
  );
  assert.equal(out.executed, true);
  assert.equal(fetchFn.calls[1].body.ref, 'refs/heads/feat');
  assert.equal(fetchFn.calls[1].headers.Authorization, 'Bearer test-token-not-real');

  // upsert-file: existing file -> sha fetched and sent; content base64
  fetchFn = mockFetch((url, o) => {
    if (o.method === 'GET') return { data: { sha: 'b'.repeat(40) } };
    return { data: { content: { path: 'docs/a.md' }, commit: { sha: 'c'.repeat(40), html_url: 'https://github.com/o/r/commit/c' } } };
  });
  out = await executeWriteOp(
    { action: 'upsert-file', repo: 'owner/repo', path: 'docs/a.md', branch: 'feat', message: 'docs', content: 'مرحبًا', dryRun: false, confirm: true },
    { env: GH_ENV, fetchFn },
  );
  assert.equal(out.result.updatedExisting, true);
  assert.equal(fetchFn.calls[1].body.sha, 'b'.repeat(40));
  assert.equal(Buffer.from(fetchFn.calls[1].body.content, 'base64').toString(), 'مرحبًا');

  // upsert new file: 404 on GET -> PUT without sha
  fetchFn = mockFetch((url, o) => (o.method === 'GET'
    ? { status: 404, data: { message: 'Not Found' } }
    : { status: 201, data: { content: { path: 'new.md' }, commit: { sha: 'd'.repeat(40) } } }));
  out = await executeWriteOp(
    { action: 'upsert-file', repo: 'owner/repo', path: 'new.md', branch: 'main', message: 'add', content: 'x', dryRun: false, confirm: true },
    { env: GH_ENV, fetchFn },
  );
  assert.equal(out.result.updatedExisting, false);
  assert.equal(fetchFn.calls[1].body.sha, undefined);

  // comment + dispatch + PR shapes
  fetchFn = mockFetch(() => ({ status: 201, data: { id: 9, html_url: 'https://github.com/o/r/issues/3#issuecomment-9', number: 5, state: 'open' } }));
  out = await executeWriteOp(
    { action: 'comment-issue', repo: 'owner/repo', issueNumber: 3, body: 'تعليق', dryRun: false, confirm: true },
    { env: GH_ENV, fetchFn },
  );
  assert.match(fetchFn.calls[0].url, /\/issues\/3\/comments$/);
  out = await executeWriteOp(
    { action: 'dispatch-workflow', repo: 'owner/repo', workflow: 'ci.yml', ref: 'main', inputs: { mode: 'fast' }, dryRun: false, confirm: true },
    { env: GH_ENV, fetchFn: mockFetch(() => ({ status: 204, data: {} })) },
  );
  assert.equal(out.result.dispatched, true);
});

test('HTTP github write refuses clearly when not configured on server', async () => {
  const savedToken = process.env.GITHUB_TOKEN;
  const savedRepos = process.env.GITHUB_WRITE_REPOS;
  delete process.env.GITHUB_TOKEN;
  delete process.env.GITHUB_WRITE_REPOS;
  try {
    const { status, body } = await post('/api/github/write', {
      action: 'create-branch', repo: 'owner/repo', branch: 'feat',
    });
    assert.equal(status, 403);
    assert.match(body.error, /GITHUB_TOKEN|GITHUB_WRITE_REPOS/);
  } finally {
    if (savedToken !== undefined) process.env.GITHUB_TOKEN = savedToken;
    if (savedRepos !== undefined) process.env.GITHUB_WRITE_REPOS = savedRepos;
  }
});

/* ---------------- Multi-step task ---------------- */

const TASK_DEPS = {
  academicSearch: async () => ({
    results: [{ title: 'Paper A', url: 'https://doi.org/10.1/x', source: 'Crossref', year: 2024, abstract: 'ملخص' }],
    errors: [{ source: 'OpenAlex', error: 'HTTP 429' }],
  }),
  webSearch: async () => ({
    results: [{ title: 'Page', url: 'https://example.org', source: 'Wikipedia (عربي)', snippet: 'نبذة' }],
    errors: [], limitations: ['بحث محدود'],
  }),
  readUrl: async () => ({ blocked: true, url: 'https://example.com', message: 'محمي بـ Cloudflare' }),
  runCode: async () => ({ language: 'python', version: '3.x', stdout: 'hi\n', stderr: '', code: 0, note: 'Wandbox' }),
  githubRead: async () => { throw new Error('المستودع غير موجود أو ليس عامًا'); },
};

test('task: plan, sequential log, verification, no invented synthesis without key', async () => {
  const out = await runTask({
    goal: 'ابحث واقرأ وشغّل',
    steps: [
      { type: 'academic', query: 'arabic dialect' },
      { type: 'read', url: 'https://example.com' },
      { type: 'code', language: 'python', code: 'print(1)' },
      { type: 'github', repo: 'nope/nope' },
    ],
  }, TASK_DEPS);
  assert.equal(out.plan.length, 4);
  assert.deepEqual(out.steps.map((s) => s.status), ['success', 'blocked', 'success', 'error']);
  assert.equal(out.verification.succeeded, 2);
  assert.equal(out.verification.blocked, 1);
  assert.equal(out.verification.failed, 1);
  assert.ok(out.verification.sourceCount >= 2);
  assert.equal(out.synthesized, false);
  assert.match(out.finalMarkdown, /لم يتم توليف/);
  assert.match(out.finalMarkdown, /https:\/\/doi\.org\/10\.1\/x/);
  assert.match(out.finalMarkdown, /Cloudflare/);
  assert.ok(out.steps.every((s) => typeof s.durationMs === 'number'));
});

test('task: BYOK synthesis used when provided; failure recorded explicitly', async () => {
  const ok = await runTask(
    { goal: 'لخّص', steps: [{ type: 'web', query: 'x' }] },
    { ...TASK_DEPS, synthesize: async () => ({ demo: false, reply: 'توليف بالمصادر: https://example.org' }) },
  );
  assert.equal(ok.synthesized, true);
  assert.match(ok.finalMarkdown, /توليف بالمصادر/);
  const bad = await runTask(
    { goal: 'لخّص', steps: [{ type: 'web', query: 'x' }] },
    { ...TASK_DEPS, synthesize: async () => { throw new Error('provider down'); } },
  );
  assert.equal(bad.synthesized, false);
  assert.match(bad.synthesisError, /provider down/);
  assert.match(bad.finalMarkdown, /نتائج الأدوات نفسها/);
});

test('task: validation (goal, step types, max steps)', async () => {
  await assert.rejects(() => runTask({ goal: '', steps: [{ type: 'web', query: 'x' }] }, TASK_DEPS), /هدف المهمة/);
  assert.throws(() => validateTaskSteps([]), /خطوة/);
  assert.throws(() => validateTaskSteps([{ type: 'shell' }]), /غير مدعوم/);
  assert.throws(() => validateTaskSteps(Array.from({ length: 9 }, () => ({ type: 'web', query: 'x' }))), /8 خطوات/);
});

test('HTTP task: validation error and explicit step failure without network', async () => {
  const a = await post('/api/task', { goal: 'هدف', steps: [] });
  assert.equal(a.status, 400);
  const b = await post('/api/task', {
    goal: 'اقرأ مستودعًا غير صالح',
    steps: [{ type: 'github', repo: 'not a repo!!' }],
  });
  assert.equal(b.status, 200);
  assert.equal(b.body.steps[0].status, 'error');
  assert.equal(b.body.synthesized, false);
  assert.match(b.body.finalMarkdown, /سجل التنفيذ/);
});

test('health reports phase 6 capabilities', async () => {
  const res = await fetch(`${base}/api/health`);
  const data = await res.json();
  assert.equal(data.phase, 6);
  assert.equal(data.version, '1.5.0');
  assert.deepEqual(data.fileImport, ['pdf', 'docx', 'xlsx', 'pptx']);
  assert.ok(data.fileExport.includes('docx'));
  assert.equal(typeof data.githubWriteConfigured, 'boolean');
});

test('index exposes task and github-write tabs and office export', async () => {
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /مهمة متعددة الخطوات/);
  assert.match(html, /GitHub كتابة مضبوطة/);
  assert.match(html, /تصدير Word/);
  assert.match(html, /id="modelSwitch"/);
});

test('beginner wizard: 3 simple steps, official key links, strongest-free presets', async () => {
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /ابدأ من هنا — 3 خطوات بس/);
  assert.match(html, /اختار شركة مجانية/);
  assert.match(html, /الصق مفتاحك هنا/);
  assert.match(html, /جرّب رسالة/);
  assert.match(html, /التوفر ممكن يتغير/);
  assert.match(html, /الطرق المجانية الرسمية بس/);
  const js = await (await fetch(`${base}/app.js`)).text();
  assert.match(js, /gemini: \['gemini-2\.5-pro'/);
  assert.match(js, /aistudio\.google\.com\/apikey/);
  assert.match(js, /console\.groq\.com\/keys/);
});
