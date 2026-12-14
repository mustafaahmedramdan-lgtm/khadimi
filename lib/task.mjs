import { httpError, truncate } from './utils.mjs';

/* Multi-step task runner: visible plan -> sequential tool steps ->
 * verification summary -> final result.
 * Without an LLM key it never invents a synthesis: the final result is
 * the explicit tool output with sources. With BYOK, the caller may pass
 * a synthesize() callback; its failure is recorded, not hidden. */

export const TASK_STEP_TYPES = ['academic', 'web', 'read', 'code', 'github'];
const STEP_TITLES = {
  academic: 'بحث أكاديمي موثق',
  web: 'بحث ويب محدود',
  read: 'قراءة رابط',
  code: 'تنفيذ كود',
  github: 'قراءة مستودع GitHub',
};

export function validateTaskSteps(steps) {
  if (!Array.isArray(steps) || !steps.length) {
    throw httpError(400, 'اختر خطوة أداة واحدة على الأقل للمهمة');
  }
  if (steps.length > 8) throw httpError(400, 'الحد الأقصى 8 خطوات في المهمة الواحدة');
  return steps.map((s, i) => {
    const type = String(s?.type || '');
    if (!TASK_STEP_TYPES.includes(type)) {
      throw httpError(400, `خطوة ${i + 1}: نوع غير مدعوم (${type || 'فارغ'}). المدعوم: ${TASK_STEP_TYPES.join(', ')}`);
    }
    const step = { type };
    if (type === 'academic' || type === 'web') step.query = String(s.query || '').trim().slice(0, 500);
    if (type === 'read') step.url = String(s.url || '').trim().slice(0, 2000);
    if (type === 'code') {
      step.language = String(s.language || 'python').toLowerCase();
      step.code = String(s.code || '').slice(0, 50000);
      step.stdin = String(s.stdin || '').slice(0, 5000);
    }
    if (type === 'github') step.repo = String(s.repo || '').trim().slice(0, 300);
    return step;
  });
}

function summarizeStep(type, data) {
  const sources = [];
  const warnings = [];
  let summary = '';
  if (type === 'academic') {
    summary = `${data.results.length} نتيجة أكاديمية بعد إزالة التكرار`;
    for (const r of data.results) if (r.url) sources.push({ title: r.title, url: r.url, source: r.source });
    for (const e of data.errors || []) warnings.push(`مصدر فشل: ${e.source}: ${e.error}`);
    if (!data.results.length) warnings.push('لا نتائج أكاديمية لهذه العبارة من المصادر المتاحة.');
  } else if (type === 'web') {
    summary = `${data.results.length} نتيجة ويب محدودة`;
    for (const r of data.results) if (r.url) sources.push({ title: r.title, url: r.url, source: r.source });
    for (const e of data.errors || []) warnings.push(`مصدر فشل: ${e.source}: ${e.error}`);
    for (const l of data.limitations || []) warnings.push(`حد البحث: ${l}`);
  } else if (type === 'read') {
    if (data.blocked) {
      summary = 'الرابط محجوب بـ Cloudflare ولم يُتجاوز';
      warnings.push(data.message || 'محجوب بـ Cloudflare');
    } else {
      summary = `استُخرج ${data.text?.length || 0} حرف من الصفحة`;
    }
    if (data.url) sources.push({ title: data.title || data.url, url: data.url, source: 'رابط مقروء' });
  } else if (type === 'code') {
    summary = `تنفيذ ${data.language} ${data.version || ''} — رمز الخروج ${data.code ?? 'غير معروف'}`;
    if (data.code !== 0 && data.code !== null) warnings.push(`الكود انتهى برمز خروج ${data.code}`);
    if (data.stderr) warnings.push(`stderr: ${truncate(data.stderr, 300)}`);
    if (data.note) warnings.push(data.note);
  } else if (type === 'github') {
    summary = `${data.repo.fullName}: ${data.tree.length} عنصر في الشجرة، ${data.issues.length} issue معروضة`;
    sources.push({ title: data.repo.fullName, url: data.repo.url, source: 'GitHub' });
    for (const e of data.errors || []) warnings.push(e);
  }
  return { summary, sources, warnings };
}

function stepDetailMarkdown(type, data) {
  const lines = [];
  if (type === 'academic') {
    data.results.forEach((r, i) => {
      lines.push(`${i + 1}. **${r.title}** (${r.source}${r.year ? `، ${r.year}` : ''})`);
      if (r.abstract) lines.push(`   - ${truncate(r.abstract, 400)}`);
      if (r.url) lines.push(`   - ${r.url}`);
    });
  } else if (type === 'web') {
    data.results.forEach((r, i) => {
      lines.push(`${i + 1}. **${r.title}** (${r.source})`);
      if (r.snippet) lines.push(`   - ${truncate(r.snippet, 400)}`);
      lines.push(`   - ${r.url}`);
    });
  } else if (type === 'read') {
    lines.push(data.blocked ? (data.message || 'محجوب') : truncate(data.text || 'لا نص مستخرج', 6000));
  } else if (type === 'code') {
    lines.push(`stdout:\n\`\`\`\n${data.stdout || '(فارغ)'}\n\`\`\``);
    lines.push(`stderr:\n\`\`\`\n${data.stderr || '(فارغ)'}\n\`\`\``);
  } else if (type === 'github') {
    lines.push(`- ${data.repo.description || 'لا وصف'} · ${data.repo.url}`);
    lines.push('```', ...data.tree.slice(0, 100).map((t) => t.path), '```');
    if (data.readme) lines.push('', truncate(data.readme, 4000));
  }
  return lines.join('\n');
}

/**
 * deps: { academicSearch, webSearch, readUrl, runCode, githubRead, synthesize? }
 * synthesize(goal, contextMarkdown) -> {reply, demo} (BYOK chat), optional.
 */
export async function runTask(body, deps) {
  const goal = String(body?.goal || '').trim().slice(0, 2000);
  if (!goal) throw httpError(400, 'هدف المهمة مطلوب');
  const steps = validateTaskSteps(body.steps);
  const startedAt = new Date().toISOString();
  const plan = steps.map((s, i) => ({
    index: i + 1, type: s.type, title: STEP_TITLES[s.type],
    input: s.query || s.url || s.repo || (s.type === 'code' ? `${s.language}: ${truncate(s.code, 80)}` : ''),
  }));

  const log = [];
  for (const [i, step] of steps.entries()) {
    const t0 = Date.now();
    const entry = {
      index: i + 1, type: step.type, title: STEP_TITLES[step.type],
      status: 'running', startedAt: new Date().toISOString(),
    };
    try {
      let data;
      if (step.type === 'academic') {
        if (!step.query) throw httpError(400, 'عبارة البحث الأكاديمي مطلوبة');
        data = await deps.academicSearch(step.query);
      } else if (step.type === 'web') {
        if (!step.query) throw httpError(400, 'عبارة بحث الويب مطلوبة');
        data = await deps.webSearch(step.query);
      } else if (step.type === 'read') {
        if (!step.url) throw httpError(400, 'الرابط مطلوب');
        data = await deps.readUrl(step.url);
      } else if (step.type === 'code') {
        data = await deps.runCode(step);
      } else if (step.type === 'github') {
        if (!step.repo) throw httpError(400, 'المستودع مطلوب');
        data = await deps.githubRead(step.repo);
      }
      const { summary, sources, warnings } = summarizeStep(step.type, data);
      entry.status = step.type === 'read' && data.blocked ? 'blocked' : 'success';
      entry.summary = summary;
      entry.sources = sources;
      entry.warnings = warnings;
      entry.detail = stepDetailMarkdown(step.type, data);
    } catch (e) {
      entry.status = 'error';
      entry.summary = 'فشلت الخطوة';
      entry.sources = [];
      entry.warnings = [];
      entry.error = truncate(e.message || 'خطأ غير معروف', 500);
      entry.detail = '';
    }
    entry.durationMs = Date.now() - t0;
    entry.finishedAt = new Date().toISOString();
    log.push(entry);
  }

  const verification = {
    total: log.length,
    succeeded: log.filter((s) => s.status === 'success').length,
    blocked: log.filter((s) => s.status === 'blocked').length,
    failed: log.filter((s) => s.status === 'error').length,
    sourceCount: log.reduce((n, s) => n + (s.sources?.length || 0), 0),
    warnings: log.flatMap((s) => (s.warnings || []).map((w) => `خطوة ${s.index} (${s.title}): ${w}`)),
    errors: log.filter((s) => s.error).map((s) => `خطوة ${s.index} (${s.title}): ${s.error}`),
  };

  const toolContext = log.map((s) => [
    `### خطوة ${s.index}: ${s.title} — ${s.status}`,
    s.summary || '',
    s.error ? `خطأ: ${s.error}` : '',
    s.detail || '',
    ...(s.sources?.length ? ['المصادر:', ...s.sources.map((x) => `- ${x.title} — ${x.url}`)] : []),
  ].filter(Boolean).join('\n')).join('\n\n');

  let synthesis = null;
  let synthesisError = '';
  if (typeof deps.synthesize === 'function') {
    try {
      const out = await deps.synthesize(goal, toolContext, verification);
      if (out && !out.demo && out.reply) synthesis = out.reply;
      else if (out?.demo) synthesisError = 'لا يوجد مفتاح BYOK، فلم يتم توليف بالموديل.';
    } catch (e) {
      synthesisError = `فشل توليف الموديل: ${truncate(e.message, 300)}`;
    }
  } else {
    synthesisError = 'لا يوجد مفتاح BYOK، فلم يتم توليف بالموديل.';
  }

  const finalMarkdown = [
    `## مهمة: ${goal}`,
    '',
    '### الخطة',
    ...plan.map((p) => `${p.index}. ${p.title}${p.input ? ` — ${p.input}` : ''}`),
    '',
    '### سجل التنفيذ',
    ...log.map((s) => `- خطوة ${s.index} ${s.title}: **${s.status}** (${s.durationMs}ms) — ${s.summary || ''}${s.error ? ` — ${s.error}` : ''}`),
    '',
    '### التحقق',
    `- نجحت ${verification.succeeded}/${verification.total}، محجوبة ${verification.blocked}، فشلت ${verification.failed}، مصادر ${verification.sourceCount}.`,
    ...verification.warnings.map((w) => `- تحذير: ${w}`),
    ...verification.errors.map((e) => `- خطأ: ${e}`),
    '',
    '### النتيجة النهائية',
    synthesis
      ? synthesis
      : [
        `لم يتم توليف إجابة بموديل ذكاء اصطناعي (${synthesisError}) النتيجة التالية هي نتائج الأدوات نفسها بمصادرها، دون اختراع:`,
        '',
        toolContext || 'لا نتائج أدوات.',
      ].join('\n'),
  ].join('\n');

  return {
    goal, startedAt, finishedAt: new Date().toISOString(),
    plan, steps: log, verification,
    synthesized: Boolean(synthesis), synthesisError: synthesis ? '' : synthesisError,
    finalMarkdown,
  };
}
