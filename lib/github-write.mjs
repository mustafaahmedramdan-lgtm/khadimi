import { httpError, readBodyCapped, redactSecrets, truncate } from './utils.mjs';

/* Guarded GitHub write operations.
 * Rules (all mandatory):
 *  - GITHUB_TOKEN must be set in the server environment (never from client).
 *  - Target repo must be in the GITHUB_WRITE_REPOS allowlist (comma list).
 *  - dryRun defaults to true: returns a preview, performs no network write.
 *  - A real write additionally requires confirm === true for that operation.
 * fetchFn is injectable so tests use a local mock; no real write in tests. */

export const GITHUB_WRITE_ACTIONS = [
  'create-branch', 'upsert-file', 'create-pr', 'comment-issue', 'dispatch-workflow',
];

export function parseRepo(input) {
  const s = String(input || '').trim();
  const m = s.match(/^(?:https?:\/\/github\.com\/)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  if (!m) throw httpError(400, 'اكتب المستودع بصيغة owner/repo');
  return { owner: m[1], repo: m[2], full: `${m[1]}/${m[2]}` };
}

export function writeAllowlist(env = process.env) {
  return String(env.GITHUB_WRITE_REPOS || '')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

export function githubWriteConfigured(env = process.env) {
  return Boolean(env.GITHUB_TOKEN) && writeAllowlist(env).length > 0;
}

function requireText(v, name, max) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw httpError(400, `${name} مطلوب لعملية الكتابة`);
  if (s.length > max) throw httpError(400, `${name} أطول من الحد المسموح`);
  return s;
}
function validateBranch(v, name = 'اسم الفرع') {
  const s = requireText(v, name, 200);
  if (!/^[A-Za-z0-9][A-Za-z0-9._\-/]*$/.test(s) || s.includes('..') || s.includes('//')
      || s.endsWith('/') || s.endsWith('.lock')) {
    throw httpError(400, `${name} غير صالح`);
  }
  return s;
}
function validatePath(v) {
  const s = requireText(v, 'مسار الملف', 500);
  if (s.startsWith('/') || s.includes('\\') || s.split('/').includes('..')
      || /[\u0000-\u001F]/.test(s)) {
    throw httpError(400, 'مسار ملف غير آمن');
  }
  return s;
}

/** Validate + normalize an operation; throws httpError on any problem. */
export function validateWriteOp(body = {}) {
  const action = String(body.action || '');
  if (!GITHUB_WRITE_ACTIONS.includes(action)) {
    throw httpError(400, `عملية كتابة غير مدعومة. المدعوم: ${GITHUB_WRITE_ACTIONS.join(', ')}`);
  }
  const { owner, repo, full } = parseRepo(body.repo);
  const op = { action, owner, repo, full, dryRun: body.dryRun !== false, confirm: body.confirm === true };
  if (action === 'create-branch') {
    op.branch = validateBranch(body.branch, 'الفرع الجديد');
    op.base = validateBranch(body.base || 'main', 'الفرع الأساسي');
  } else if (action === 'upsert-file') {
    op.path = validatePath(body.path);
    op.branch = validateBranch(body.branch || 'main');
    op.message = requireText(body.message, 'رسالة الـ commit', 500);
    if (typeof body.content !== 'string') throw httpError(400, 'محتوى الملف مطلوب');
    if (body.content.length > 200000) throw httpError(413, 'محتوى الملف أكبر من 200 ألف حرف');
    op.content = body.content;
    if (body.sha) {
      if (!/^[0-9a-f]{40}$/i.test(String(body.sha))) throw httpError(400, 'sha غير صالح');
      op.sha = String(body.sha);
    }
  } else if (action === 'create-pr') {
    op.title = requireText(body.title, 'عنوان الـ pull request', 300);
    op.head = validateBranch(body.head, 'فرع الـ head');
    op.base = validateBranch(body.base || 'main', 'الفرع الأساسي');
    op.body = typeof body.body === 'string' ? body.body.slice(0, 10000) : '';
    if (op.head === op.base) throw httpError(400, 'فرع head والأساسي لا يمكن أن يكونا نفسهما');
  } else if (action === 'comment-issue') {
    const n = Number(body.issueNumber);
    if (!Number.isInteger(n) || n <= 0) throw httpError(400, 'رقم issue غير صالح');
    op.issueNumber = n;
    op.body = requireText(body.body, 'نص التعليق', 10000);
  } else if (action === 'dispatch-workflow') {
    const wf = requireText(body.workflow, 'معرّف/اسم ملف الـ workflow', 200);
    if (!/^[A-Za-z0-9._\-]+$/.test(wf) && !/^\d+$/.test(wf)) throw httpError(400, 'workflow غير صالح');
    op.workflow = wf;
    op.ref = validateBranch(body.ref || 'main', 'ref التشغيل');
    op.inputs = {};
    if (body.inputs && typeof body.inputs === 'object' && !Array.isArray(body.inputs)) {
      for (const [k, v] of Object.entries(body.inputs).slice(0, 10)) {
        if (!/^[A-Za-z0-9_-]+$/.test(k)) throw httpError(400, `اسم مدخل workflow غير صالح: ${k}`);
        op.inputs[k] = String(v).slice(0, 500);
      }
    }
  }
  return op;
}

export function guardWriteOp(op, env = process.env) {
  if (!env.GITHUB_TOKEN) {
    throw httpError(403, 'كتابة GitHub معطلة: لا يوجد GITHUB_TOKEN في بيئة الخادم. ضعه بنفسك في أسرار الخادم (توكن محدود الصلاحيات على مستودعات محددة).');
  }
  const allow = writeAllowlist(env);
  if (!allow.length) {
    throw httpError(403, 'كتابة GitHub معطلة: قائمة السماح GITHUB_WRITE_REPOS فارغة في بيئة الخادم.');
  }
  if (!allow.includes(op.full.toLowerCase())) {
    throw httpError(403, `المستودع ${op.full} ليس في قائمة سماح الكتابة GITHUB_WRITE_REPOS. رُفضت العملية.`);
  }
  if (!op.dryRun && !op.confirm) {
    throw httpError(400, 'كتابة حقيقية تتطلب تأكيدًا صريحًا لهذه العملية (confirm). الافتراضي dry-run للمعاينة فقط.');
  }
}

/** Request descriptors for preview (no token, no secret). */
export function previewWriteOp(op) {
  const base = `https://api.github.com/repos/${op.owner}/${op.repo}`;
  const requests = [];
  let summary = '';
  if (op.action === 'create-branch') {
    summary = `إنشاء فرع ${op.branch} من ${op.base} في ${op.full}`;
    requests.push({ method: 'GET', url: `${base}/git/ref/heads/${op.base}` });
    requests.push({ method: 'POST', url: `${base}/git/refs`, body: { ref: `refs/heads/${op.branch}`, sha: '<sha الفرع الأساسي>' } });
  } else if (op.action === 'upsert-file') {
    summary = `${op.sha ? 'تحديث' : 'إنشاء/تحديث'} ملف ${op.path} على فرع ${op.branch} في ${op.full} — commit: ${op.message}`;
    requests.push({ method: 'GET', url: `${base}/contents/${op.path}?ref=${op.branch}`, note: 'لجلب sha الحالي إن وُجد الملف' });
    requests.push({
      method: 'PUT', url: `${base}/contents/${op.path}`,
      body: {
        message: op.message, branch: op.branch,
        content: `<base64 لـ ${Buffer.byteLength(op.content, 'utf8')} بايت>`,
        ...(op.sha ? { sha: op.sha } : { sha: '<يُضاف تلقائيًا إن وُجد الملف>' }),
      },
    });
  } else if (op.action === 'create-pr') {
    summary = `فتح pull request «${op.title}» من ${op.head} إلى ${op.base} في ${op.full}`;
    requests.push({ method: 'POST', url: `${base}/pulls`, body: { title: op.title, head: op.head, base: op.base, body: truncate(op.body, 500) } });
  } else if (op.action === 'comment-issue') {
    summary = `تعليق على issue #${op.issueNumber} في ${op.full}`;
    requests.push({ method: 'POST', url: `${base}/issues/${op.issueNumber}/comments`, body: { body: truncate(op.body, 500) } });
  } else if (op.action === 'dispatch-workflow') {
    summary = `تشغيل workflow ${op.workflow} على ref ${op.ref} في ${op.full}`;
    requests.push({
      method: 'POST', url: `${base}/actions/workflows/${op.workflow}/dispatches`,
      body: { ref: op.ref, ...(Object.keys(op.inputs).length ? { inputs: op.inputs } : {}) },
    });
  }
  return { summary, requests };
}

async function gh(fetchFn, env, method, url, payload) {
  const res = await fetchFn(url, {
    method,
    headers: {
      'User-Agent': 'Khadimi/1.0',
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      ...(payload ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  });
  const text = res.body && typeof res.body.getReader === 'function'
    ? await readBodyCapped(res, 512 * 1024)
    : String(typeof res.text === 'function' ? await res.text() : '').slice(0, 512 * 1024);
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
  return { status: res.status, ok: res.status >= 200 && res.status < 300, data, text };
}
function ensureOk(r, what, env = {}) {
  if (!r.ok) {
    throw httpError(502, `GitHub رفض ${what} (HTTP ${r.status}). ${truncate(redactSecrets(r.data?.message || r.text || '', env.GITHUB_TOKEN || ''), 300)}`.trim());
  }
  return r.data;
}

/**
 * Execute (or preview) a guarded write op.
 * deps: {env, fetchFn} — fetchFn defaults to global fetch; tests inject a mock.
 */
export async function executeWriteOp(body, deps = {}) {
  const env = deps.env || process.env;
  const fetchFn = deps.fetchFn || ((...args) => fetch(...args));
  const op = validateWriteOp(body);
  guardWriteOp(op, env);
  const preview = previewWriteOp(op);
  if (op.dryRun) {
    return {
      dryRun: true, executed: false, action: op.action, repo: op.full,
      summary: preview.summary, requests: preview.requests,
      message: 'معاينة dry-run فقط: لم تُنفذ أي كتابة على GitHub. للتنفيذ الحقيقي ألغِ dry-run وأكّد العملية صراحة.',
    };
  }
  const base = `https://api.github.com/repos/${op.owner}/${op.repo}`;
  let result;
  if (op.action === 'create-branch') {
    const ref = ensureOk(await gh(fetchFn, env, 'GET', `${base}/git/ref/heads/${encodeURIComponent(op.base)}`), 'قراءة الفرع الأساسي', env);
    const sha = ref.object?.sha;
    if (!sha) throw httpError(502, 'لم يُرجع GitHub sha للفرع الأساسي');
    const created = ensureOk(await gh(fetchFn, env, 'POST', `${base}/git/refs`, {
      ref: `refs/heads/${op.branch}`, sha,
    }), 'إنشاء الفرع', env);
    result = { ref: created.ref, sha: created.object?.sha };
  } else if (op.action === 'upsert-file') {
    let sha = op.sha;
    if (!sha) {
      const existing = await gh(fetchFn, env, 'GET',
        `${base}/contents/${op.path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(op.branch)}`);
      if (existing.ok && existing.data.sha) sha = existing.data.sha;
      else if (existing.status !== 404) ensureOk(existing, 'فحص وجود الملف', env);
    }
    const payload = {
      message: op.message, branch: op.branch,
      content: Buffer.from(op.content, 'utf8').toString('base64'),
      ...(sha ? { sha } : {}),
    };
    const data = ensureOk(await gh(fetchFn, env, 'PUT',
      `${base}/contents/${op.path.split('/').map(encodeURIComponent).join('/')}`, payload),
    sha ? 'تحديث الملف' : 'إنشاء الملف', env);
    result = {
      path: data.content?.path || op.path,
      commitSha: data.commit?.sha || null,
      commitUrl: data.commit?.html_url || null,
      updatedExisting: Boolean(sha),
    };
  } else if (op.action === 'create-pr') {
    const data = ensureOk(await gh(fetchFn, env, 'POST', `${base}/pulls`, {
      title: op.title, head: op.head, base: op.base, body: op.body,
    }), 'فتح pull request', env);
    result = { number: data.number, url: data.html_url, state: data.state };
  } else if (op.action === 'comment-issue') {
    const data = ensureOk(await gh(fetchFn, env, 'POST', `${base}/issues/${op.issueNumber}/comments`, {
      body: op.body,
    }), 'التعليق على issue', env);
    result = { commentId: data.id, url: data.html_url };
  } else if (op.action === 'dispatch-workflow') {
    const payload = { ref: op.ref, ...(Object.keys(op.inputs).length ? { inputs: op.inputs } : {}) };
    ensureOk(await gh(fetchFn, env, 'POST',
      `${base}/actions/workflows/${encodeURIComponent(op.workflow)}/dispatches`, payload),
    'تشغيل workflow', env);
    result = { dispatched: true, workflow: op.workflow, ref: op.ref };
  }
  return {
    dryRun: false, executed: true, action: op.action, repo: op.full,
    summary: preview.summary, requests: preview.requests, result,
    message: 'نُفذت العملية على GitHub بعد التأكيد الصريح.',
  };
}
