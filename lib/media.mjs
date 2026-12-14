/* Phase 4 media adapters (BYOK only, official provider routes).
 * Media bytes live only in memory for the single request: nothing is
 * written to disk or the database, and keys are never logged.
 * Official routes verified against provider docs on 2026-12-14:
 * - Gemini vision + image generation: generativelanguage.googleapis.com
 *   v1beta models/{model}:generateContent with inlineData parts.
 * - OpenAI-compatible vision (Groq/Mistral/OpenRouter/Together):
 *   chat/completions with image_url data URIs; depends on the model.
 * - Groq speech-to-text: api.groq.com/openai/v1/audio/transcriptions
 *   (whisper-large-v3-turbo / whisper-large-v3), multipart file upload.
 * - Together image generation: api.together.ai/v1/images/generations
 *   (e.g. black-forest-labs/FLUX.1-schnell-Free; availability/limits vary).
 * - MyMemory translation: api.mymemory.translated.net/get (anonymous,
 *   ~5,000 chars/day per IP, 500 bytes per request; quality varies).
 */
import { fetchWithTimeout, httpError, readBodyCapped, redactSecrets, truncate } from './utils.mjs';

export const MEDIA_LIMITS = {
  imageBytes: 4 * 1024 * 1024,
  imagesPerRequest: 6,
  imagesTotalBytes: 8 * 1024 * 1024,
  audioBytes: 10 * 1024 * 1024,
  audioSeconds: 600,
  generatedImageBytes: 8 * 1024 * 1024,
  translateChars: 4000,
  promptChars: 2000,
};

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const AUDIO_MIMES = new Map([
  ['audio/wav', 'wav'], ['audio/x-wav', 'wav'], ['audio/mpeg', 'mp3'],
  ['audio/mp3', 'mp3'], ['audio/ogg', 'ogg'], ['audio/webm', 'webm'],
  ['audio/mp4', 'm4a'], ['audio/x-m4a', 'm4a'], ['audio/flac', 'flac'],
  ['audio/x-flac', 'flac'],
]);

export function validateModelName(model, label = 'اسم الموديل') {
  const m = String(model || '').trim();
  if (!m) throw httpError(400, `${label} مطلوب. اختار موديل من الإعدادات الأول.`);
  if (m.length > 160 || !/^[A-Za-z0-9][A-Za-z0-9._\-/:]*$/.test(m) || m.includes('..') || m.includes('//')) {
    throw httpError(400, `${label} شكله مش صح. انسخ اسم الموديل زي ما هو من موقع الشركة.`);
  }
  return m;
}

export function requireApiKey(apiKey, what) {
  const key = String(apiKey || '').trim();
  if (!key) {
    throw httpError(400,
      `الحاجة دي محتاجة مفتاحك الشخصي الأول (${what}). ` +
      'افتح «معالج البداية» أو «الإعدادات»، الصق مفتاحك، وبعدين جرّب تاني. ' +
      'من غير مفتاح مش هخترع نتيجة.');
  }
  if (key.length > 512) throw httpError(400, 'المفتاح أطول من المتوقع. انسخه زي ما هو من موقع الشركة.');
  return key;
}

export function decodeBase64(data, maxBytes, label) {
  const b64 = typeof data === 'string' ? data.replace(/\s+/g, '') : '';
  if (!b64) throw httpError(400, `${label} مش موجود. اختار الملف الأول وبعدين دوس إرسال.`);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 === 1) {
    throw httpError(400, `${label} بياناته مش سليمة. جرّب تختار الملف من تاني.`);
  }
  if (b64.length > Math.ceil(maxBytes * 1.4) + 8) {
    throw httpError(413, `${label} أكبر من الحد المسموح (${Math.round(maxBytes / 1024 / 1024)}MB). اختار ملف أصغر.`);
  }
  const buffer = Buffer.from(b64, 'base64');
  if (!buffer.length) throw httpError(400, `${label} فارغ.`);
  if (buffer.length > maxBytes) {
    throw httpError(413, `${label} أكبر من الحد المسموح (${Math.round(maxBytes / 1024 / 1024)}MB). اختار ملف أصغر.`);
  }
  return buffer;
}

/* Sniff real bytes so a renamed file cannot pretend to be an image/audio. */
export function sniffImageMime(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buffer.length >= 6 && ['GIF87a', 'GIF89a'].includes(buffer.toString('ascii', 0, 6))) return 'image/gif';
  return '';
}

export function sniffAudioKind(buffer) {
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE') return 'wav';
  if (buffer.length >= 4 && buffer.toString('ascii', 0, 4) === 'OggS') return 'ogg';
  if (buffer.length >= 4 && buffer.toString('ascii', 0, 4) === 'fLaC') return 'flac';
  if (buffer.length >= 4 && buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) return 'webm';
  if (buffer.length >= 12 && buffer.toString('ascii', 4, 8) === 'ftyp') return 'm4a';
  if (buffer.length >= 3 && buffer.toString('ascii', 0, 3) === 'ID3') return 'mp3';
  if (buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0) return 'mp3';
  return '';
}

export function validateImages(images) {
  if (!Array.isArray(images) || !images.length) {
    throw httpError(400, 'اختار صورة الأول من زر المشبك، وبعدين اكتب سؤالك ودوس إرسال.');
  }
  if (images.length > MEDIA_LIMITS.imagesPerRequest) {
    throw httpError(400, `تقدر تبعت ${MEDIA_LIMITS.imagesPerRequest} صور أو لقطات في المرة الواحدة بس.`);
  }
  let total = 0;
  return images.map((img, i) => {
    const declared = String(img?.mimeType || '').toLowerCase().replace('image/jpg', 'image/jpeg');
    const buffer = decodeBase64(img?.dataBase64, MEDIA_LIMITS.imageBytes, `الصورة ${i + 1}`);
    const sniffed = sniffImageMime(buffer);
    if (!sniffed || !IMAGE_MIMES.has(sniffed)) {
      throw httpError(415, 'الصورة دي نوعها مش مدعوم هنا. المدعوم: PNG أو JPEG أو WebP. (GIF وHEIC للمعاينة بس دلوقتي.)');
    }
    if (declared && declared !== sniffed) {
      throw httpError(415, 'نوع الصورة المكتوب مش زي محتواها الحقيقي، فرفضناها للأمان. جرّب صورة تانية.');
    }
    total += buffer.length;
    if (total > MEDIA_LIMITS.imagesTotalBytes) {
      throw httpError(413, `مجموع الصور أكبر من ${MEDIA_LIMITS.imagesTotalBytes / 1024 / 1024}MB. قلّل العدد أو الحجم.`);
    }
    return { mimeType: sniffed, dataBase64: buffer.toString('base64'), bytes: buffer.length, name: String(img?.name || `صورة ${i + 1}`).slice(0, 120) };
  });
}

function redact(text, secret) {
  return truncate(redactSecrets(text, secret), 800);
}

async function providerError(res, secret, what) {
  let text = '';
  try { text = await readBodyCapped(res, 8192); } catch {}
  const hint = res.status === 429
    ? 'وصلت لحد الاستخدام المجاني عند الشركة دلوقتي. استنى شوية وحاول تاني، ومش هنلف حوالين الحد.'
    : res.status === 401 || res.status === 403
      ? 'الشركة رفضت المفتاح. اتأكد إنك ناسخه صح وإن حسابك مفعّل عندها.'
      : res.status === 400
        ? 'الشركة رفضت الطلب. يمكن الموديل المختار ما بيدعمش الحاجة دي؛ جرّب موديل تاني من الإعدادات.'
        : 'حاول تاني بعد شوية.';
  return httpError(502, `${what} ما كملش: الشركة ردت HTTP ${res.status}. ${hint} ${redact(text, secret)}`.trim());
}

function visionPrompt(mode, question, count) {
  if (mode === 'ocr') {
    return [
      `استخرج كل النص المكتوب في ${count > 1 ? 'الصور دي' : 'الصورة دي'} زي ما هو بالضبط، سطر بسطر.`,
      'لو كلمة مش واضحة اكتب مكانها [مش واضح]، وما تخترعش أي كلمة.',
      question ? `طلب المستخدم كمان: ${question}` : '',
      'في الآخر قول باختصار لو في جزء ما عرفتش تقراه.',
    ].filter(Boolean).join('\n');
  }
  return [
    question || 'اشرح اللي في الصورة ببساطة.',
    'رد بعربي مصري بسيط وواضح، خطوة خطوة لو محتاج.',
    'لو حاجة مش واضحة في الصورة قول إنها مش واضحة، وما تخترعش تفاصيل مش باينة.',
    'لو في نص مكتوب في الصورة وله علاقة بالسؤال، انقله زي ما هو.',
  ].join('\n');
}

/* Image understanding / OCR via the user's own key. Gemini uses
 * inlineData parts; OpenAI-compatible providers use image_url data URIs.
 * Whether it works depends on the chosen model actually supporting vision. */
export async function analyzeImages({ providerId, provider, model, apiKey, mode, question, images }) {
  const key = requireApiKey(apiKey, 'تحليل صورة أو قراءة نص منها');
  const modelName = validateModelName(model);
  const cleanMode = mode === 'ocr' ? 'ocr' : 'describe';
  const cleanQuestion = String(question || '').trim().slice(0, MEDIA_LIMITS.promptChars);
  const cleanImages = validateImages(images);
  const prompt = visionPrompt(cleanMode, cleanQuestion, cleanImages.length);
  let res;
  try {
    if (provider?.kind === 'gemini') {
      res = await fetchWithTimeout(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({
            contents: [{
              role: 'user',
              parts: [
                { text: prompt },
                ...cleanImages.map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.dataBase64 } })),
              ],
            }],
          }),
        }, 90000);
      if (!res.ok) throw await providerError(res, key, 'تحليل الصورة');
      const data = await res.json();
      const reply = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
      if (!reply) throw httpError(502, 'الموديل رد من غير نص، أو الرد اتحجب. جرّب صورة أو سؤال تاني.');
      return visionResult(providerId, modelName, cleanMode, cleanImages, reply);
    }
    if (provider?.kind === 'openai' && provider.url) {
      res = await fetchWithTimeout(provider.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: modelName,
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              ...cleanImages.map((img) => ({
                type: 'image_url',
                image_url: { url: `data:${img.mimeType};base64,${img.dataBase64}` },
              })),
            ],
          }],
        }),
      }, 90000);
      if (!res.ok) throw await providerError(res, key, 'تحليل الصورة');
      const data = await res.json();
      const reply = String(data.choices?.[0]?.message?.content || '').trim();
      if (!reply) throw httpError(502, 'الموديل رد من غير نص. يمكن الموديل المختار ما بيشوفش صور؛ جرّب موديل رؤية أو Gemini.');
      return visionResult(providerId, modelName, cleanMode, cleanImages, reply);
    }
    throw httpError(400, 'الشركة المختارة مش مدعومة لتحليل الصور هنا. اختار Gemini من الإعدادات وحط مفتاحه، وبعدين جرّب تاني.');
  } catch (e) {
    if (e.status) throw e;
    throw httpError(502, `ما عرفناش نوصل للشركة: ${redact(e.message, key)}`);
  }
}
function visionResult(providerId, model, mode, images, reply) {
  return {
    provider: providerId, model, mode, reply,
    images: images.map((i) => ({ name: i.name, mimeType: i.mimeType, bytes: i.bytes })),
    note: mode === 'ocr'
      ? 'النص ده قراه موديل رؤية بمفتاحك، مش محرك OCR محلي. راجعه بنفسك لو مهم، خصوصًا الأرقام.'
      : 'التحليل ده من موديل رؤية بمفتاحك، وممكن يغلط في التفاصيل الصغيرة. راجع الصورة بنفسك لو القرار مهم.',
  };
}

/* Image generation: Gemini native image model or Together FLUX.
 * Availability and free limits are the provider's; never promised free. */
export async function generateImage({ providerId, model, apiKey, prompt }) {
  const key = requireApiKey(apiKey, 'رسم صورة');
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanPrompt) throw httpError(400, 'اكتب وصف الصورة اللي عايز ترسمها الأول.');
  if (cleanPrompt.length > MEDIA_LIMITS.promptChars) throw httpError(400, 'وصف الصورة طويل قوي. قصّره شوية.');
  const warning = 'رسم الصور بيستهلك من حد حسابك عند الشركة، وممكن يكون مدفوعًا عندها حسب حسابك. إحنا مش بنوعد إنه مجاني بلا حدود؛ لو الشركة طلبت دفع وقّف.';
  let res;
  try {
    if (providerId === 'gemini') {
      const modelName = validateModelName(model || 'gemini-2.5-flash-image', 'اسم موديل رسم الصور');
      res = await fetchWithTimeout(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: cleanPrompt }] }],
            generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
          }),
        }, 120000);
      if (!res.ok) throw await providerError(res, key, 'رسم الصورة');
      const data = await res.json();
      const parts = data.candidates?.[0]?.content?.parts || [];
      const imagePart = parts.find((p) => p.inlineData?.data);
      if (!imagePart) {
        const text = parts.map((p) => p.text || '').join(' ').trim();
        throw httpError(502, `الموديل ما رجّعش صورة${text ? `: ${truncate(text, 300)}` : ''}. جرّب وصف تاني أو موديل رسم صور.`);
      }
      return generatedResult(providerId, modelName, cleanPrompt,
        imagePart.inlineData.mimeType || 'image/png', imagePart.inlineData.data, warning);
    }
    if (providerId === 'together') {
      const modelName = validateModelName(model || 'black-forest-labs/FLUX.1-schnell-Free', 'اسم موديل رسم الصور');
      res = await fetchWithTimeout('https://api.together.ai/v1/images/generations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: modelName, prompt: cleanPrompt, n: 1,
          response_format: 'base64', output_format: 'png',
        }),
      }, 120000);
      if (!res.ok) throw await providerError(res, key, 'رسم الصورة');
      const data = await res.json();
      const item = data.data?.[0] || {};
      if (item.b64_json) return generatedResult(providerId, modelName, cleanPrompt, 'image/png', item.b64_json, warning);
      if (item.url) {
        return {
          provider: providerId, model: modelName, prompt: cleanPrompt,
          imageUrl: item.url, mimeType: '', dataBase64: '', warning,
          note: 'الصورة جاية برابط من الشركة، والرابط ممكن ينتهي. نزّلها لو عايز تحتفظ بيها.',
        };
      }
      throw httpError(502, 'الشركة ردت من غير صورة. جرّب وصف تاني.');
    }
    throw httpError(400, 'رسم الصور هنا شغال بـ Gemini أو Together بس. اختار واحدة منهم من الإعدادات وحط مفتاحها، وبعدين جرّب تاني.');
  } catch (e) {
    if (e.status) throw e;
    throw httpError(502, `ما عرفناش نوصل للشركة: ${redact(e.message, key)}`);
  }
}
function generatedResult(providerId, model, prompt, mimeType, dataBase64, warning) {
  const buffer = decodeBase64(dataBase64, MEDIA_LIMITS.generatedImageBytes, 'الصورة المرسومة');
  const sniffed = sniffImageMime(buffer);
  if (!sniffed) throw httpError(502, 'الشركة رجّعت بيانات مش صورة سليمة، فما عرضناهاش.');
  return {
    provider: providerId, model, prompt, warning,
    mimeType: sniffed, dataBase64: buffer.toString('base64'), bytes: buffer.length,
    note: 'دي صورة رسمها ذكاء اصطناعي بمفتاحك. راجعها بنفسك قبل ما تستخدمها في شغل مهم.',
  };
}

/* Speech-to-text via Groq Whisper (user's own Groq key, multipart). */
export async function transcribeAudio({ providerId, model, apiKey, language, audio }) {
  if (providerId && providerId !== 'groq') {
    throw httpError(400, 'تفريغ الصوت هنا شغال بمفتاح Groq بس. اختار Groq من الإعدادات وحط مفتاحه، أو استخدم تسجيل المتصفح لو متاح عندك.');
  }
  const key = requireApiKey(apiKey, 'تفريغ الصوت بمفتاح Groq');
  const modelName = validateModelName(model || 'whisper-large-v3-turbo', 'اسم موديل تفريغ الصوت');
  if (!/^whisper/i.test(modelName)) {
    throw httpError(400, 'موديل تفريغ الصوت لازم يكون Whisper من Groq، زي whisper-large-v3-turbo.');
  }
  const declared = String(audio?.mimeType || '').toLowerCase().split(';')[0].trim();
  const buffer = decodeBase64(audio?.dataBase64, MEDIA_LIMITS.audioBytes, 'الريكورد');
  const kind = sniffAudioKind(buffer);
  if (!kind) {
    throw httpError(415, 'الصوت ده نوعه مش مدعوم هنا. المدعوم: WAV أو MP3 أو OGG أو WebM أو M4A أو FLAC.');
  }
  if (declared && AUDIO_MIMES.has(declared) && AUDIO_MIMES.get(declared) !== kind
    && !(kind === 'webm' && declared === 'audio/webm')) {
    throw httpError(415, 'نوع الصوت المكتوب مش زي محتواه الحقيقي، فرفضناه للأمان. سجّل من تاني.');
  }
  const duration = Number(audio?.durationSeconds);
  if (Number.isFinite(duration) && duration > MEDIA_LIMITS.audioSeconds) {
    throw httpError(413, `الريكورد أطول من ${MEDIA_LIMITS.audioSeconds / 60} دقايق. قسّمه أو سجّل جزء أقصر.`);
  }
  const lang = ['ar', 'en'].includes(String(language || '').toLowerCase())
    ? String(language).toLowerCase() : '';
  const form = new FormData();
  const mime = { wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', webm: 'audio/webm', m4a: 'audio/mp4', flac: 'audio/flac' }[kind];
  form.append('file', new Blob([buffer], { type: mime }), `record.${kind}`);
  form.append('model', modelName);
  form.append('response_format', 'json');
  if (lang) form.append('language', lang);
  let res;
  try {
    res = await fetchWithTimeout('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
    }, 120000);
    if (!res.ok) throw await providerError(res, key, 'تفريغ الصوت');
    const data = await res.json();
    const text = String(data.text || '').trim();
    if (!text) throw httpError(502, 'التفريغ رجع فاضي. يمكن الصوت واطي أو مفيهوش كلام واضح؛ سجّل أقرب للمايك وحاول تاني.');
    return {
      provider: 'groq', model: modelName, text,
      language: data.language || lang || '',
      durationSeconds: Number.isFinite(duration) ? duration : null,
      bytes: buffer.length,
      note: 'النص ده تفريغ آلي بمفتاح Groq بتاعك، وممكن يغلط في كلمات. راجعه قبل ما تعتمد عليه.',
    };
  } catch (e) {
    if (e.status) throw e;
    throw httpError(502, `ما عرفناش نوصل لـ Groq: ${redact(e.message, key)}`);
  }
}

/* Translation: MyMemory anonymous (limited) or BYOK chat model. */
export async function translateText({ text, from, to, mode, chatFn }) {
  const clean = String(text || '').trim();
  if (!clean) throw httpError(400, 'اكتب النص اللي عايز تترجمه الأول.');
  if (clean.length > MEDIA_LIMITS.translateChars) {
    throw httpError(413, `النص أطول من ${MEDIA_LIMITS.translateChars} حرف. قسّمه أجزاء أصغر.`);
  }
  const source = from === 'en' ? 'en' : 'ar';
  const target = to === 'ar' ? 'ar' : 'en';
  if (source === target) throw httpError(400, 'اختار لغة تانية غير لغة النص الأصلي.');
  if (mode === 'byok') {
    if (typeof chatFn !== 'function') throw httpError(400, 'ترجمة بمفتاحك محتاجة مفتاح شركة الأول من الإعدادات.');
    const reply = await chatFn([
      source === 'ar'
        ? 'ترجم النص العربي التالي إلى إنجليزية طبيعية واضحة. اكتب الترجمة بس، من غير شرح.'
        : 'ترجم النص الإنجليزي التالي إلى عربي مصري بسيط وواضح. اكتب الترجمة بس، من غير شرح.',
      'لو كلمة أو جملة غامضة، اختار أقرب معنى وحط ملحوظة قصيرة بين قوسين في الآخر.',
      '',
      clean,
    ].join('\n'));
    return {
      source, target, text: clean, translation: String(reply || '').trim(),
      provider: 'byok',
      note: 'الترجمة دي من موديل الذكاء بمفتاحك، وممكن تغلط في المعاني الدقيقة. راجعها لو مهمة.',
    };
  }
  // MyMemory caps each request at 500 UTF-8 bytes; split on sentences/words.
  const chunks = splitUtf8Chunks(clean, 450);
  const translated = [];
  for (const chunk of chunks) {
    const url = 'https://api.mymemory.translated.net/get?q='
      + encodeURIComponent(chunk)
      + `&langpair=${source}|${target}`;
    let res;
    try {
      res = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, 20000);
    } catch (e) {
      throw httpError(502, `ما عرفناش نوصل لخدمة الترجمة المجانية: ${truncate(e.message, 160)}`);
    }
    if (!res.ok) {
      throw httpError(502, `خدمة الترجمة المجانية ردت HTTP ${res.status}. يمكن وصلت لحدها اليومي؛ جرّب بعدين أو ترجم بمفتاحك.`);
    }
    const data = await res.json().catch(() => ({}));
    const out = String(data.responseData?.translatedText || '').trim();
    const status = Number(data.responseStatus);
    if (!out || (status && status !== 200) || /MYMEMORY WARNING|QUERY LENGTH LIMIT|INVALID/i.test(out)) {
      throw httpError(502, 'خدمة الترجمة المجانية ما رجّعتش ترجمة سليمة، يمكن وصلت لحدها اليومي (حوالي 5000 حرف في اليوم من غير حساب). جرّب بعدين أو ترجم بمفتاحك.');
    }
    translated.push(out);
  }
  return {
    source, target, text: clean, translation: translated.join(' '),
    provider: 'mymemory',
    note: 'دي ترجمة مجانية محدودة من MyMemory (حوالي 5000 حرف في اليوم من غير حساب، و500 بايت في الطلب الواحد)، وجودتها بتختلف. راجعها لو مهمة، أو ترجم بمفتاحك لجودة أحسن.',
  };
}

export function splitUtf8Chunks(text, maxBytes) {
  const chunks = [];
  let current = '';
  const push = () => { if (current.trim()) chunks.push(current.trim()); current = ''; };
  for (const word of String(text).split(/(\s+)/)) {
    if (!word) continue;
    if (Buffer.byteLength(current + word, 'utf8') > maxBytes && current.trim()) push();
    if (Buffer.byteLength(word, 'utf8') > maxBytes) {
      // Very long single token: hard-split by characters.
      for (const ch of word) {
        if (Buffer.byteLength(current + ch, 'utf8') > maxBytes) push();
        current += ch;
      }
    } else {
      current += word;
    }
  }
  push();
  return chunks.length ? chunks : [String(text)];
}
