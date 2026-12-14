import { httpError, truncate } from './utils.mjs';

/* Khadimi 1.1.0 helpers: general agent templates, local TF-IDF project
 * knowledge search, and prompt/plan builders for deep research, reply
 * review, and the daily summary. No network, accounts, or secrets here. */

export const AGENT_TEMPLATES = {
  general: {
    label: 'مساعد عام',
    instruction: 'قالب الوكيل: مساعد عام في كل حاجة. ساعد في الدراسة والشغل والبيت والسفر والفلوس والكتابة والبرمجة والبحث وغيرها، ووضّح حدودك عند الحاجة.',
  },
  researcher: {
    label: 'باحث',
    instruction: 'قالب الوكيل: باحث. رتّب الإجابة: سؤال البحث، أهم النتائج، المصادر بروابطها إن توفرت، التعارض بين المصادر، والمعلومات الناقصة. لا تخترع مراجع أو نتائج.',
  },
  teacher: {
    label: 'مدرس',
    instruction: 'قالب الوكيل: مدرس. اشرح خطوة خطوة بلغة بسيطة، وادّي مثالًا قريبًا، وبعدين اسأل سؤالًا قصيرًا للتأكد من الفهم أو اعمل مراجعة سريعة.',
  },
  writer: {
    label: 'كاتب',
    instruction: 'قالب الوكيل: كاتب. اكتب نصًا واضحًا مناسبًا لهدف المستخدم ونبرته، واعرض بديلًا أقصر أو أبسط عند الحاجة، من غير ادعاء أن النص منشور أو معتمد من جهة ما.',
  },
  planner: {
    label: 'مخطط',
    instruction: 'قالب الوكيل: مخطط. حوّل الهدف لخطوات مرتبة بأولويات ووقت تقريبي ومخاطر وبدائل، واسأل عن أي معلومة ناقصة مهمة بدل افتراضها.',
  },
  programmer: {
    label: 'مبرمج',
    instruction: 'قالب الوكيل: مبرمج. اشرح المشكلة ببساطة، واعرض كودًا واضحًا وخطوات تجربة وإصلاح، ونبّه لمخاطر الأمان أو فقد البيانات قبل أي خطوة خطرة.',
  },
  decision: {
    label: 'مستشار قرارات',
    instruction: 'قالب الوكيل: مستشار قرارات. قارن الاختيارات بالمزايا والعيوب والتكلفة والمخاطر، واعرض ترشيحًا مشروطًا بما يناسب ظروف المستخدم، ووضّح أن القرار النهائي للمستخدم.',
  },
};
export const AGENT_TEMPLATE_IDS = new Set(Object.keys(AGENT_TEMPLATES));
export const AGENT_BOUNDARY = 'حدود مهمة: قالب الوكيل يضبط أسلوب الرد بس، ومش معناه تخصص مهني مرخص. في الطب والقانون والمال والدين والهندسة الخطرة: ادّي معلومة عامة ومصادر عند توفرها، وقول صراحة إمتى لازم متخصص مرخص أو مصدر رسمي.';

export function agentInstruction(templateId) {
  const id = AGENT_TEMPLATE_IDS.has(templateId) ? templateId : 'general';
  return `${AGENT_TEMPLATES[id].instruction}\n${AGENT_BOUNDARY}`;
}

const STOPWORDS = new Set([
  'في', 'من', 'إلى', 'الى', 'على', 'عن', 'ما', 'ماذا', 'كيف', 'هل', 'هو', 'هي',
  'أن', 'ان', 'إن', 'لا', 'لم', 'لن', 'مع', 'عند', 'لدى', 'بين', 'غير', 'كل',
  'أي', 'اي', 'هذا', 'هذه', 'ذلك', 'تلك', 'كان', 'يكون', 'بعد', 'قبل', 'عندما',
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'is',
  'are', 'was', 'were', 'be', 'by', 'at', 'as', 'it', 'this', 'that', 'from',
]);

export function normalizeArabic(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[إأآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي');
}

export function tokenize(value) {
  return normalizeArabic(value)
    .match(/[\p{L}\p{N}]{2,}/gu)?.filter((token) => !STOPWORDS.has(token)) || [];
}

function snippetFor(content, queryTerms) {
  const text = String(content || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const words = [...text.matchAll(/[\p{L}\p{N}]+/gu)];
  const hit = words.find((word) => queryTerms.has(normalizeArabic(word[0])));
  if (!hit) return truncate(text, 320);
  const start = Math.max(0, hit.index - 140);
  const end = Math.min(text.length, hit.index + hit[0].length + 180);
  return `${start ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
}

/**
 * Rank project files locally with a small TF-IDF score. File title terms
 * count extra because a matching title is a strong relevance signal.
 * Input files: {id, projectId, projectName, name, content, updatedAt}.
 */
export function rankProjectFiles(files, query, { limit = 20 } = {}) {
  const queryTerms = [...new Set(tokenize(query))];
  if (!queryTerms.length) throw httpError(400, 'اكتب كلمة أو كلمتين تدور عليهم في ملفات مشروعك.');
  const docs = (Array.isArray(files) ? files : []).map((file) => {
    const titleTokens = tokenize(file.name || '');
    const contentTokens = tokenize(file.content || '');
    const counts = new Map();
    for (const token of contentTokens) counts.set(token, (counts.get(token) || 0) + 1);
    for (const token of titleTokens) counts.set(token, (counts.get(token) || 0) + 3);
    return { file, counts, length: Math.max(1, contentTokens.length + titleTokens.length * 3) };
  });
  const df = new Map(queryTerms.map((term) => [
    term,
    docs.filter((doc) => doc.counts.has(term)).length,
  ]));
  const querySet = new Set(queryTerms);
  return docs
    .map(({ file, counts, length }) => {
      let score = 0;
      const matchedTerms = [];
      for (const term of queryTerms) {
        const count = counts.get(term) || 0;
        if (!count) continue;
        matchedTerms.push(term);
        const idf = Math.log((docs.length + 1) / ((df.get(term) || 0) + 1)) + 1;
        score += (count / Math.sqrt(length)) * idf;
      }
      // Reward covering more of the user's words, not just repeating one.
      score *= 0.6 + (0.4 * matchedTerms.length / queryTerms.length);
      return {
        id: file.id,
        projectId: file.projectId,
        projectName: file.projectName || '',
        name: file.name,
        chars: String(file.content || '').length,
        updatedAt: file.updatedAt || null,
        score: Number(score.toFixed(4)),
        matchedTerms,
        snippet: snippetFor(file.content, querySet),
      };
    })
    .filter((result) => result.score > 0)
    .sort((a, b) => b.score - a.score || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    .slice(0, Math.max(1, Math.min(50, Number(limit) || 20)));
}

export function buildDeepResearchSteps({ query, urls = [] } = {}) {
  const q = String(query || '').trim().slice(0, 500);
  if (!q) throw httpError(400, 'اكتب سؤال البحث العميق الأول.');
  const cleanUrls = (Array.isArray(urls) ? urls : [urls])
    .map((url) => String(url || '').trim())
    .filter(Boolean)
    .slice(0, 3);
  for (const url of cleanUrls) {
    if (url.length > 2000) throw httpError(400, 'رابط من روابط البحث طويل زيادة عن اللازم.');
  }
  return [
    { type: 'academic', query: q },
    { type: 'web', query: q },
    ...cleanUrls.map((url) => ({ type: 'read', url })),
  ];
}

export const DEEP_RESEARCH_RULES = [
  'ده بحث عميق موثق. نتائج الأدوات اللي تحت هي مصدرك الوحيد؛ لا تضف حقيقة من عندك.',
  'رتّب الرد: الخلاصة، أهم الأدلة، المصادر بروابطها، التعارض بين المصادر، والمعلومات الناقصة أو اللي لسه محتاجة تحقق.',
  'لو المصادر اتعارضت، اعرض التعارض صراحة وما تختارش طرف من غير دليل. لو خطوة فشلت أو رابط اتحجب، قول كده.',
  'ميّز بين الحقيقة المدعومة بمصدر وبين الاستنتاج، واكتب «مش معروف من المصادر المتاحة» لما المعلومة غايبة.',
].join('\n');

export function buildReviewPrompt({ question = '', reply = '' } = {}) {
  const cleanReply = String(reply || '').trim().slice(0, 12000);
  if (!cleanReply) throw httpError(400, 'مفيش رد سابق نراجعه. ابعت سؤال وخد رد الأول، وبعدين دوس «راجع الرد».');
  const cleanQuestion = String(question || '').trim().slice(0, 4000);
  return [
    'راجع الرد التالي مراجعة نقدية هادية، من غير ما تعيد كتابته كله ومن غير اختراع مصادر.',
    cleanQuestion ? `سؤال المستخدم كان:\n${cleanQuestion}` : '',
    `الرد المطلوب مراجعته:\n${cleanReply}`,
    '',
    'اعرض النتيجة في أقسام واضحة:',
    '1. أخطاء محتملة أو كلام غير دقيق.',
    '2. معلومات اتقالت بلا مصدر أو دليل كفاية.',
    '3. نقاط تحتاج تحقق من مصدر رسمي أو متخصص.',
    '4. اقتراح قصير لتصحيح الرد أو تحسينه.',
    'لو ما لقيتش مشكلة واضحة في قسم، قول كده صراحة. المراجعة نفسها ممكن تغلط، فوضّح درجة الثقة.',
  ].filter(Boolean).join('\n');
}

export function buildDailySummaryQueries({ topic = '', location = '', includeNews = true, includeWeather = true } = {}) {
  const cleanTopic = String(topic || '').trim().slice(0, 300);
  const cleanLocation = String(location || '').trim().slice(0, 120);
  const queries = [];
  if (includeNews) {
    queries.push({
      kind: 'news',
      label: cleanTopic ? `آخر أخبار: ${cleanTopic}` : 'أهم أخبار النهاردة',
      query: cleanTopic ? `آخر أخبار ${cleanTopic} اليوم` : 'أهم أخبار اليوم',
    });
  }
  if (includeWeather && cleanLocation) {
    queries.push({
      kind: 'weather',
      label: `طقس ${cleanLocation}`,
      query: `طقس ${cleanLocation} اليوم`,
    });
  }
  return queries;
}

export const DAILY_SUMMARY_RULES = [
  'ده ملخص يومي مبني بس على: كلام المستخدم، تذكيراته داخل خادمي لو اتعرضت تحت، ونتائج البحث والمصادر اللي تحت.',
  'ما تدّعيش إنك قريت بريده أو تقويمه أو مهامه الخارجية؛ الحاجات دي مش مربوطة هنا إلا لو المستخدم كتبها بنفسه.',
  'رتّب الملخص: أهم حاجة النهاردة، الأخبار بمصادرها، الطقس لو متاح، مهام المستخدم، وأي معلومة ناقصة أو مصدر فشل.',
  'لو نتيجة بحث قديمة أو مش واضحة التاريخ، قول إن تاريخها مش مؤكد بدل ما تقدّمها كخبر أكيد.',
].join('\n');

export const PROMPT_LIBRARY = [
  { id: 'cv', label: '📄 اعمل CV', prompt: 'ساعدني أعمل سيرة ذاتية (CV) بسيطة وقوية. اسألني الأول عن اسمي وشغلي وخبرتي ومهاراتي، وبعدين رتّبها بعناوين واضحة من غير ما تخترع خبرة ما قلتهاش.' },
  { id: 'email', label: '✉️ اكتب إيميل', prompt: 'اكتب لي إيميل مهذب وواضح. اسألني: لمين؟ وعايز أقول إيه؟ والنبرة رسمية ولا بسيطة؟ وبعدين ادّيني نسخة جاهزة ونسخة أقصر.' },
  { id: 'summarize', label: '🧾 لخّص', prompt: 'لخّص النص اللي هبعته في نقاط بسيطة: أهم فكرة، أهم 3 نقاط، وأي رقم أو تاريخ مهم. لو في معلومة ناقصة قول إنها ناقصة: ' },
  { id: 'explain', label: '💡 اشرح ببساطة', prompt: 'اشرح لي الموضوع ده بالمصري البسيط خطوة خطوة وبمثال من الحياة، وبعدين اسألني سؤال صغير عشان تتأكد إني فهمت: ' },
  { id: 'translate', label: '🌐 ترجم', prompt: 'ترجم النص ده ترجمة طبيعية سهلة، وحافظ على المعنى والأسماء والأرقام. لو في كلمة لها أكتر من معنى وضّحها: ' },
  { id: 'plan', label: '🗓️ اعمل خطة', prompt: 'اعمل لي خطة عملية خطوة خطوة للهدف ده، بالأولويات والوقت التقريبي والمخاطر وبديل لو حاجة وقفت: ' },
  { id: 'long-writing', label: '✍️ كتابة وتحليل طويل', prompt: 'اكتب تحليلًا طويلًا ومنظمًا عن الموضوع ده: مقدمة، عناوين فرعية، أدلة وأمثلة، وجهات نظر مختلفة، مخاطر أو حدود، وخلاصة عملية. ميّز بين الحقيقة والرأي وما تخترعش مصادر: ' },
  { id: 'code', label: '💻 ساعدني في كود', prompt: 'ساعدني في الكود أو الخطأ ده: اشرح السبب ببساطة، وادّيني الإصلاح خطوة خطوة ومثال تجربة صغير، ونبّهني لأي خطر على البيانات: ' },
  { id: 'data', label: '📊 حلّل بيانات', prompt: 'حلّل البيانات اللي هرفعها أو ألصقها: أهم الأرقام، الاتجاهات، القيم الشاذة، واقتراح رسم بسيط. ما تخترعش أرقام مش موجودة: ' },
  { id: 'decision', label: '⚖️ ساعدني أقرر', prompt: 'ساعدني أقرر بين الاختيارات دي: قارن المزايا والعيوب والتكلفة والمخاطر، واسألني عن ظروفي قبل الترشيح النهائي: ' },
];

export function followUpSuggestions({ question = '', reply = '' } = {}) {
  const text = `${question}\n${reply}`.toLowerCase();
  const out = [];
  const add = (label, prompt) => { if (!out.some((x) => x.prompt === prompt)) out.push({ label, prompt }); };
  if (/مصدر|بحث|دراسة|خبر|سعر|قانون|دين|حديث|قرآن/.test(text)) {
    add('هات المصادر', 'هات لي المصادر والروابط اللي اعتمدت عليها، وعلّم أي معلومة مش موثقة بمصدر.');
    add('راجع الرد', 'راجع ردك اللي فات: أخطاء محتملة، معلومات بلا مصدر، ونقاط محتاجة تحقق.');
  }
  if (/كود|برمج|خطأ|python|javascript|api/.test(text)) {
    add('مثال عملي', 'ادّيني مثال عملي صغير أجرّبه بنفسي خطوة خطوة.');
    add('اشرح الخطأ', 'اشرح سبب الخطأ ببساطة وازاي أتجنبه بعد كده.');
  }
  if (/خطة|مشروع|شغل|سفر|ميزانية|فلوس/.test(text)) {
    add('حوّلها لخطوات', 'حوّل الكلام ده لخطة خطوات بأولويات ووقت تقريبي.');
    add('إيه المخاطر؟', 'إيه أهم المخاطر أو الحاجات اللي ممكن توقف الخطة، وبديل كل واحدة؟');
  }
  if (/اشرح|درس|مذاكرة|فهم/.test(text)) {
    add('مثال تاني', 'ادّيني مثال تاني أبسط من الحياة اليومية.');
    add('اختبرني', 'اسألني 3 أسئلة قصيرة عشان تتأكد إني فهمت، واستنى إجابتي.');
  }
  add('لخّص في نقاط', 'لخّص ردك اللي فات في نقاط قصيرة وواضحة.');
  add('بسّط أكتر', 'اشرح نفس الكلام بالمصري البسيط قوي، كأني أول مرة أسمعه.');
  add('كمّل بتفاصيل', 'كمّل بتفاصيل أكتر وأمثلة، مع الحفاظ على التنظيم.');
  return out.slice(0, 4);
}

export function extractSourceLinks(text, limit = 12) {
  const urls = String(text || '').match(/https?:\/\/[^\s<>"')\]]+/gi) || [];
  const seen = new Set();
  const sources = [];
  for (const raw of urls) {
    const url = raw.replace(/[.,،؛:]+$/, '');
    if (seen.has(url)) continue;
    seen.add(url);
    let host = '';
    try { host = new URL(url).hostname; } catch { continue; }
    sources.push({ title: host, url, source: host });
    if (sources.length >= limit) break;
  }
  return sources;
}
