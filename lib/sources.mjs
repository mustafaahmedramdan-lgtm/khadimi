/* Phase 4 religious sources — official routes only, no scraping.
 * Verified against provider docs on 2026-12-14:
 * - Quran Foundation Content API: backend OAuth2 client-credentials
 *   (QF_CLIENT_ID / QF_CLIENT_SECRET on the server only), token from
 *   {oauth}/oauth2/token, content from {apis}/content/api/v4/... with
 *   x-auth-token + x-client-id headers. The old unauthenticated
 *   api.quran.com endpoints are deprecated, so they are NOT used.
 *   Full-text Search needs extra Quran Foundation permission; without a
 *   verified raw endpoint we link to quran.com search instead of inventing.
 * - Sunnah.com API: https://api.sunnah.com/v1/... with X-API-Key header
 *   (SUNNAH_API_KEY on the server only; key is requested from Sunnah.com).
 * - IslamWeb: search links only. No API is claimed and nothing is scraped.
 * Every result carries its source name and a link. Absence/conflict is
 * stated explicitly; nothing is invented.
 */
import { fetchWithTimeout, httpError, readBodyCapped, redactSecrets, truncate } from './utils.mjs';

const TAFSIR_WANTED = [
  { key: 'ibn-kathir', label: 'تفسير ابن كثير', match: /ibn\s*kathir|ابن كثير/i },
  { key: 'tabari', label: 'تفسير الطبري', match: /tabari|الطبري/i },
  { key: 'qurtubi', label: 'تفسير القرطبي', match: /qurtubi|القرطبي/i },
  { key: 'saadi', label: 'تفسير السعدي', match: /saadi|sa'di|السعدي/i },
  { key: 'muyassar', label: 'التفسير الميسر', match: /muyassar|الميسر/i },
];

export function islamWebSearchLink(query) {
  const q = String(query || '').trim();
  return {
    source: 'إسلام ويب',
    title: q ? `ابحث في إسلام ويب عن: ${q}` : 'إسلام ويب — مركز الفتوى',
    url: q
      ? `https://www.islamweb.net/ar/fatwa/?page=websearch&stxt=${encodeURIComponent(q)}`
      : 'https://www.islamweb.net/ar/fatwa/',
    note: 'رابط بحث بس: إسلام ويب ما عندوش API رسمي بنستخدمه هنا، ومش بنكشط موقعه. افتح الرابط واقرأ من المصدر نفسه.',
  };
}

export function quranSearchLink(query) {
  const q = String(query || '').trim();
  return {
    source: 'Quran.com',
    title: q ? `ابحث في القرآن على Quran.com عن: ${q}` : 'Quran.com',
    url: q ? `https://quran.com/search?q=${encodeURIComponent(q)}` : 'https://quran.com/',
    note: 'رابط بحث من المصدر نفسه.',
  };
}

export function sunnahSearchLink(query) {
  const q = String(query || '').trim();
  return {
    source: 'Sunnah.com',
    title: q ? `ابحث في Sunnah.com عن: ${q}` : 'Sunnah.com',
    url: q ? `https://sunnah.com/search?q=${encodeURIComponent(q)}` : 'https://sunnah.com/',
    note: 'رابط بحث من المصدر نفسه.',
  };
}

function stripHtml(s) {
  return String(s || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ').trim();
}

const qfTokenCache = new Map();
async function quranFoundationToken(env) {
  const clientId = String(env.QF_CLIENT_ID || '').trim();
  const clientSecret = String(env.QF_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) return null;
  const prelive = String(env.QF_ENV || '').toLowerCase() === 'prelive';
  const oauthBase = prelive ? 'https://prelive-oauth2.quran.foundation' : 'https://oauth2.quran.foundation';
  const apiBase = prelive ? 'https://apis-prelive.quran.foundation' : 'https://apis.quran.foundation';
  const scope = String(env.QF_SCOPE || 'content.quran.read content.tafsirs.read').trim();
  const cacheKey = `${oauthBase}|${clientId}|${scope}`;
  const cached = qfTokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 30000) return { ...cached, apiBase, clientId, prelive };
  const basic = Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64');
  const res = await fetchWithTimeout(`${oauthBase}/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope }).toString(),
  }, 20000);
  if (!res.ok) {
    let text = '';
    try { text = await readBodyCapped(res, 4096); } catch {}
    throw httpError(502,
      `Quran Foundation رفضت بيانات الاعتماد (HTTP ${res.status}). ` +
      'اتأكد من QF_CLIENT_ID وQF_CLIENT_SECRET وصلاحيات التطبيق (scopes) في أسرار الخادم. ' +
      truncate(redactSecrets(text, clientSecret), 300));
  }
  const data = await res.json();
  if (!data.access_token) throw httpError(502, 'Quran Foundation ما رجّعتش توكن دخول.');
  const entry = {
    token: data.access_token,
    expiresAt: Date.now() + Math.max(60, Number(data.expires_in) || 3600) * 1000,
  };
  qfTokenCache.set(cacheKey, entry);
  return { ...entry, apiBase, clientId, prelive };
}

async function qfGet(auth, pathName) {
  const res = await fetchWithTimeout(`${auth.apiBase}/content/api/v4${pathName}`, {
    headers: {
      Accept: 'application/json',
      'x-auth-token': auth.token,
      'x-client-id': auth.clientId,
    },
  }, 20000);
  if (!res.ok) {
    let text = '';
    try { text = await readBodyCapped(res, 4096); } catch {}
    throw httpError(502, `Quran Foundation ردت HTTP ${res.status} على ${pathName.split('?')[0]}. ${truncate(redactSecrets(text, auth.token), 300)}`);
  }
  return res.json();
}

const tafsirCache = new Map();
async function wantedTafsirs(auth) {
  const cacheKey = auth.apiBase;
  if (tafsirCache.has(cacheKey)) return tafsirCache.get(cacheKey);
  const data = await qfGet(auth, '/resources/tafsirs?language=ar');
  const list = data.tafsirs || data.resources || [];
  const found = [];
  const missing = [];
  for (const wanted of TAFSIR_WANTED) {
    const hit = list.find((t) => wanted.match.test(
      `${t.name || ''} ${t.author_name || ''} ${t.slug || ''} ${t.translated_name?.name || ''}`));
    if (hit) found.push({ ...wanted, id: hit.id, apiName: hit.name || wanted.label });
    else missing.push(wanted.label);
  }
  const result = { found, missing };
  tafsirCache.set(cacheKey, result);
  return result;
}

function parseVerseKey(query) {
  const m = String(query || '').trim().match(/^(\d{1,3})\s*[:：]\s*(\d{1,3})$/);
  if (!m) return null;
  const chapter = Number(m[1]);
  const verse = Number(m[2]);
  if (chapter < 1 || chapter > 114 || verse < 1 || verse > 286) return null;
  return { chapter, verse, key: `${chapter}:${verse}` };
}

/* Quran lookup: verse key (2:255) or chapter number via the official
 * Content API when server credentials exist; otherwise explicit links. */
export async function quranLookup({ query, tafsirKey, env = process.env }) {
  const q = String(query || '').trim();
  if (!q) throw httpError(400, 'اكتب رقم الآية زي 2:255، أو رقم السورة، أو كلمة للبحث.');
  if (q.length > 300) throw httpError(400, 'عبارة البحث طويلة قوي. قصّرها شوية.');
  const links = [quranSearchLink(q), islamWebSearchLink(q)];
  const verseKey = parseVerseKey(q);
  const chapterOnly = /^\d{1,3}$/.test(q) && Number(q) >= 1 && Number(q) <= 114
    ? Number(q) : null;

  const auth = await quranFoundationToken(env).catch((e) => { throw e; });
  if (!auth) {
    return {
      configured: false,
      query: q,
      results: [],
      links,
      message:
        'بحث القرآن من جوه خادمي محتاج بيانات اعتماد Quran Foundation على الخادم ' +
        '(QF_CLIENT_ID وQF_CLIENT_SECRET في أسرار الاستضافة، صاحب النشر بيجيبهم بنفسه من Developer Console). ' +
        'الطريق القديم من غير اعتماد بقى مُهمَل رسميًا فمش بنستخدمه. لحد ما يتظبط، دي روابط بحث من المصادر نفسها.',
    };
  }
  if (!verseKey && !chapterOnly) {
    return {
      configured: true,
      query: q,
      results: [],
      links,
      message:
        'البحث بنص حر جوه القرآن محتاج تصريح Search إضافي من Quran Foundation، ومش هنخترع مسار API. ' +
        'اكتب رقم آية زي 2:255 أو رقم سورة وهجيبها لك من API الرسمي، أو افتح رابط البحث من المصدر.',
    };
  }

  const results = [];
  const errors = [];
  let tafsirs = { found: [], missing: TAFSIR_WANTED.map((t) => t.label) };
  try { tafsirs = await wantedTafsirs(auth); }
  catch (e) { errors.push(`قائمة التفاسير: ${e.message}`); }
  const chosen = tafsirKey
    ? tafsirs.found.filter((t) => t.key === tafsirKey)
    : tafsirs.found.slice(0, 2);

  if (verseKey) {
    const data = await qfGet(auth,
      `/verses/by_key/${verseKey.key}?language=ar&words=false&fields=text_uthmani`);
    const verse = data.verse || {};
    const text = verse.text_uthmani || verse.text_imlaei || verse.text || '';
    if (!text) {
      return {
        configured: true, query: q, results: [], links, errors,
        message: `ما لقيناش نص الآية ${verseKey.key} في رد Quran Foundation. اتأكد من رقم السورة والآية، أو افتح رابط المصدر.`,
      };
    }
    const item = {
      source: 'Quran.com (Quran Foundation API)',
      verseKey: verse.verse_key || verseKey.key,
      chapter: verseKey.chapter,
      text,
      url: `https://quran.com/${verseKey.chapter}/${verseKey.verse}`,
      tafsirs: [],
    };
    for (const tafsir of chosen) {
      try {
        const tData = await qfGet(auth,
          `/tafsirs/${encodeURIComponent(tafsir.id)}/by_ayah/${verseKey.key}?language=ar`);
        const tText = stripHtml(tData.tafsir?.text || tData.text || '');
        if (tText) {
          item.tafsirs.push({
            label: tafsir.label,
            apiName: tafsir.apiName,
            text: truncate(tText, 6000),
            url: item.url,
          });
        } else {
          errors.push(`${tafsir.label}: ما رجعش نص تفسير للآية دي.`);
        }
      } catch (e) {
        errors.push(`${tafsir.label}: ${e.message}`);
      }
    }
    results.push(item);
  } else {
    const [chapterData, versesData] = await Promise.all([
      qfGet(auth, `/chapters/${chapterOnly}?language=ar`),
      qfGet(auth, `/verses/by_chapter/${chapterOnly}?language=ar&words=false&fields=text_uthmani&per_page=10&page=1`),
    ]);
    const chapter = chapterData.chapter || {};
    const verses = versesData.verses || [];
    results.push({
      source: 'Quran.com (Quran Foundation API)',
      verseKey: '',
      chapter: chapterOnly,
      chapterName: chapter.name_arabic || chapter.name_simple || `سورة ${chapterOnly}`,
      text: verses.map((v) => `${v.verse_key} ${v.text_uthmani || v.text || ''}`).join('\n'),
      url: `https://quran.com/${chapterOnly}`,
      tafsirs: [],
      note: 'دي أول 10 آيات بس من السورة. افتح رابط المصدر للسورة كاملة وتفاسيرها.',
    });
  }

  return {
    configured: true,
    query: q,
    results,
    links,
    errors,
    availableTafsirs: tafsirs.found.map((t) => ({ key: t.key, label: t.label })),
    missingTafsirs: tafsirs.missing,
    message: tafsirs.missing.length
      ? `تفاسير طلبتها ومش ظاهرة في قائمة Quran Foundation الحالية: ${tafsirs.missing.join('، ')}. ما اخترعناش بديل.`
      : '',
  };
}

const SUNNAH_COLLECTIONS = new Set([
  'bukhari', 'muslim', 'nasai', 'abudawud', 'tirmidhi', 'ibnmajah',
  'malik', 'ahmad', 'darimi', 'riyadussalihin', 'adab', 'bulugh',
  'hisn', 'shamail', 'mishkat', 'forty', 'qudsi',
]);

/* Hadith lookup by collection + number via Sunnah.com API (server key).
 * Free-text search stays a link: the documented API filters by
 * collection/book/number, and we do not scrape the website. */
export async function sunnahLookup({ query, collection, hadithNumber, env = process.env }) {
  const q = String(query || '').trim();
  let coll = String(collection || '').trim().toLowerCase();
  let number = String(hadithNumber || '').trim();
  if ((!coll || !number) && q) {
    const m = q.match(/^([a-z]+)\s*[:# ]\s*(\d+)$/i);
    if (m) { coll = m[1].toLowerCase(); number = m[2]; }
  }
  const links = [sunnahSearchLink(q || `${coll} ${number}`.trim()), islamWebSearchLink(q)];
  const apiKey = String(env.SUNNAH_API_KEY || '').trim();
  if (!apiKey) {
    return {
      configured: false,
      query: q,
      results: [],
      links,
      message:
        'بحث الحديث من جوه خادمي محتاج مفتاح Sunnah.com API على الخادم (SUNNAH_API_KEY في أسرار الاستضافة؛ ' +
        'صاحب النشر بيطلبه بنفسه من فريق Sunnah.com). لحد ما يتظبط، دي روابط بحث من المصادر نفسها، ومش بنكشط المواقع.',
    };
  }
  if (!coll || !number) {
    return {
      configured: true,
      query: q,
      results: [],
      links,
      message:
        'اكتب اسم الكتاب ورقم الحديث، زي bukhari 1، وهجيبه من API الرسمي. ' +
        'البحث بنص حر خليه من رابط Sunnah.com، لأن API الموثق بيصفي بالكتاب والرقم.',
    };
  }
  if (!SUNNAH_COLLECTIONS.has(coll)) {
    throw httpError(400, `اسم الكتاب «${coll}» مش معروف هنا. جرّب bukhari أو muslim أو nasai أو abudawud أو tirmidhi أو ibnmajah.`);
  }
  if (!/^\d{1,6}$/.test(number)) throw httpError(400, 'رقم الحديث لازم يكون أرقام بس.');
  const res = await fetchWithTimeout(
    `https://api.sunnah.com/v1/collections/${encodeURIComponent(coll)}/hadiths/${encodeURIComponent(number)}`,
    { headers: { Accept: 'application/json', 'X-API-Key': apiKey } }, 20000);
  if (res.status === 404) {
    return {
      configured: true, query: q, results: [], links,
      message: `ما لقيناش حديث رقم ${number} في ${coll} عند Sunnah.com. اتأكد من الكتاب والرقم، أو ابحث من رابط المصدر.`,
    };
  }
  if (!res.ok) {
    let text = '';
    try { text = await readBodyCapped(res, 4096); } catch {}
    throw httpError(502, `Sunnah.com ردت HTTP ${res.status}. اتأكد من SUNNAH_API_KEY على الخادم. ${truncate(redactSecrets(text, apiKey), 300)}`);
  }
  const data = await res.json();
  const entries = Array.isArray(data.hadith) ? data.hadith : [];
  const arabic = entries.find((h) => String(h.lang || '').toLowerCase().startsWith('ar'));
  const english = entries.find((h) => String(h.lang || '').toLowerCase().startsWith('en'));
  const pick = arabic || english || entries[0] || {};
  const text = stripHtml(pick.body || data.body || '');
  if (!text) {
    return {
      configured: true, query: q, results: [], links,
      message: 'Sunnah.com ردت من غير نص حديث واضح. افتح رابط المصدر واتأكد بنفسك؛ ما اخترعناش نص.',
    };
  }
  return {
    configured: true,
    query: q,
    results: [{
      source: 'Sunnah.com API',
      collection: data.collection || coll,
      hadithNumber: data.hadithNumber || number,
      bookNumber: data.bookNumber || '',
      chapter: stripHtml(pick.chapterTitle || ''),
      text: truncate(text, 8000),
      englishText: english && english !== pick ? truncate(stripHtml(english.body || ''), 4000) : '',
      grade: stripHtml(pick.grade || ''),
      url: `https://sunnah.com/${coll}:${number}`,
    }],
    links,
    message: '',
  };
}

/* Explain a classical Arabic text in Egyptian dialect: BYOK model if a
 * key exists, otherwise return the text + source link with no synthesis. */
export async function explainClassical({ text, sourceLabel, sourceUrl, chatFn }) {
  const clean = String(text || '').trim();
  if (!clean) throw httpError(400, 'الصق النص الفصيح اللي عايز شرحه الأول.');
  if (clean.length > 8000) throw httpError(413, 'النص طويل قوي (أكتر من 8000 حرف). قسّمه أجزاء.');
  const label = String(sourceLabel || '').trim().slice(0, 200);
  const url = String(sourceUrl || '').trim().slice(0, 500);
  if (url && !/^https?:\/\//i.test(url)) throw httpError(400, 'رابط المصدر لازم يبدأ بـ http أو https.');
  if (typeof chatFn !== 'function') {
    return {
      explained: false,
      text: clean,
      sourceLabel: label,
      sourceUrl: url,
      message:
        'من غير مفتاحك الشخصي مش هشرح من عندي ولا هخترع معنى. ده النص زي ما لصقته' +
        (label ? ` من ${label}` : '') +
        (url ? `، ومصدره: ${url}` : '') +
        '. حط مفتاحك من الإعدادات وجرّب تاني، أو اقرأ الشرح من المصدر نفسه.',
    };
  }
  const reply = await chatFn([
    'اشرح النص الفصيح القديم التالي بعربي مصري بسيط جدًا، كأن اللي بيقرأ بيستخدم موبايل لأول مرة.',
    'اعمل كده بالترتيب:',
    '١) المعنى العام في سطرين.',
    '٢) شرح الكلمات الصعبة واحدة واحدة.',
    '٣) الشرح جملة جملة ببساطة.',
    '٤) لو في كلمة أو جملة محتملة أكتر من معنى، قول إنها محتملة وما تجزمش.',
    'ما تزودش معلومة مش موجودة في النص، وما تنسبش الكلام لمصدر غير اللي المستخدم كتبه.',
    label ? `المصدر اللي المستخدم كتبه: ${label}` : '',
    url ? `رابط المصدر: ${url}` : '',
    '',
    'النص:',
    clean,
  ].filter(Boolean).join('\n'));
  return {
    explained: true,
    text: clean,
    explanation: String(reply || '').trim(),
    sourceLabel: label,
    sourceUrl: url,
    message: 'الشرح ده تبسيط من موديل الذكاء بمفتاحك، وممكن يغلط. لو الموضوع ديني أو مهم، ارجع للمصدر الأصلي أو اسأل أهل العلم.',
  };
}
