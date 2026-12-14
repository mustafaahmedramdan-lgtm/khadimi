import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';
import {
  sniffImageMime, sniffAudioKind, splitUtf8Chunks, validateImages,
} from '../lib/media.mjs';
import { islamWebSearchLink, quranSearchLink } from '../lib/sources.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'khadimi-phase4-'));
const servers = [];
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const WAV_B64 = Buffer.concat([
  Buffer.from('RIFF'), Buffer.from([36, 0, 0, 0]), Buffer.from('WAVEfmt '),
  Buffer.alloc(24),
]).toString('base64');

async function start(env = {}) {
  const server = createServer({
    dbPath: path.join(tmp, `db-${servers.length}.sqlite`),
    mailer: null,
    env: {
      RATE_LIMIT_PER_MINUTE: '10000',
      USER_RATE_LIMIT_PER_MINUTE: '10000',
      AUTH_RATE_LIMIT_PER_15_MINUTES: '1000',
      MEDIA_RATE_LIMIT_PER_MINUTE: '10000',
      ...env,
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}

let base;
let configuredBase;
const upstreamCalls = [];
const originalFetch = globalThis.fetch;

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status, headers: { 'Content-Type': 'application/json' },
  });
}

test.before(async () => {
  base = await start();
  configuredBase = await start({
    QF_CLIENT_ID: 'test-client-id',
    QF_CLIENT_SECRET: 'test-client-secret-value',
    SUNNAH_API_KEY: 'test-sunnah-key-value',
  });
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.startsWith('http://127.0.0.1:')) return originalFetch(url, options);
    upstreamCalls.push({ href, options });
    if (href.includes('generativelanguage.googleapis.com')) {
      const body = JSON.parse(options.body);
      const isImageGen = JSON.stringify(body).includes('responseModalities');
      if (isImageGen) {
        return jsonResponse({
          candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG_B64 } }] } }],
        });
      }
      const hasImage = JSON.stringify(body).includes('inlineData');
      return jsonResponse({
        candidates: [{
          content: {
            parts: [{ text: hasImage ? 'النص اللي في الصورة: مرحبًا' : 'الشرح بالمصري: المعنى ببساطة كذا.' }],
          },
        }],
      });
    }
    if (href.includes('api.groq.com/openai/v1/audio/transcriptions')) {
      return jsonResponse({ text: 'أهلا يا مصطفى ده ريكورد تجربة', language: 'ar' });
    }
    if (href.includes('api.groq.com/openai/v1/chat/completions')) {
      return jsonResponse({ choices: [{ message: { content: 'صورة فيها كلمة مرحبًا' } }] });
    }
    if (href.includes('api.together.ai/v1/images/generations')) {
      return jsonResponse({ data: [{ b64_json: PNG_B64 }] });
    }
    if (href.includes('api.mymemory.translated.net')) {
      const q = new URL(href).searchParams.get('q') || '';
      if (q.includes('quota')) {
        return jsonResponse({
          responseStatus: 403,
          responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY' },
        });
      }
      return jsonResponse({ responseStatus: 200, responseData: { translatedText: 'Hello Mostafa' } });
    }
    if (href.includes('oauth2.quran.foundation/oauth2/token')) {
      return jsonResponse({ access_token: 'test-token', expires_in: 3600 });
    }
    if (href.includes('apis.quran.foundation/content/api/v4/resources/tafsirs')) {
      return jsonResponse({
        tafsirs: [
          { id: 169, name: 'Tafsir Ibn Kathir', author_name: 'Ibn Kathir' },
          { id: 90, name: 'Tafsir al-Tabari', author_name: 'al-Tabari' },
          { id: 91, name: 'Tafsir al-Saadi', author_name: 'al-Saadi' },
        ],
      });
    }
    if (href.includes('apis.quran.foundation/content/api/v4/verses/by_key/2:255')) {
      return jsonResponse({
        verse: { verse_key: '2:255', text_uthmani: 'اللَّهُ لَا إِلَٰهَ إِلَّا هُوَ الْحَيُّ الْقَيُّومُ' },
      });
    }
    if (href.includes('apis.quran.foundation/content/api/v4/tafsirs/169/by_ayah/2:255')) {
      return jsonResponse({ tafsir: { text: '<p>تفسير آية الكرسي عند ابن كثير.</p>' } });
    }
    if (href.includes('api.sunnah.com/v1/collections/bukhari/hadiths/1')) {
      return jsonResponse({
        collection: 'bukhari', hadithNumber: '1', bookNumber: '1',
        hadith: [
          { lang: 'ar', chapterTitle: 'باب بدء الوحي', body: '<p>إنما الأعمال بالنيات</p>', grade: 'صحيح' },
          { lang: 'en', body: 'Actions are but by intentions' },
        ],
      });
    }
    if (href.includes('api.sunnah.com')) return jsonResponse({ error: 'not found' }, 404);
    throw new Error(`unexpected upstream in test: ${href}`);
  };
});
test.after(async () => {
  globalThis.fetch = originalFetch;
  for (const server of servers) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function post(baseUrl, pathName, body) {
  const res = await originalFetch(`${baseUrl}${pathName}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Khadimi-Request': '1' },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, headers: res.headers };
}

test('unit: sniffing, image validation, utf8 chunking, source links', () => {
  assert.equal(sniffImageMime(Buffer.from(PNG_B64, 'base64')), 'image/png');
  assert.equal(sniffAudioKind(Buffer.from(WAV_B64, 'base64')), 'wav');
  assert.throws(
    () => validateImages([{ mimeType: 'image/jpeg', dataBase64: PNG_B64 }]),
    /مش زي محتواها/);
  assert.throws(() => validateImages([]), /اختار صورة/);
  const chunks = splitUtf8Chunks('كلمة '.repeat(300), 450);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((c) => Buffer.byteLength(c, 'utf8') <= 450));
  assert.match(islamWebSearchLink('الزكاة').url, /islamweb\.net\/ar\/fatwa\/\?page=websearch/);
  assert.match(quranSearchLink('الرحمة').url, /quran\.com\/search/);
});

test('health reports phase 6 media and source configuration without secrets', async () => {
  const res = await originalFetch(`${base}/api/health`);
  const data = await res.json();
  assert.equal(data.phase, 6);
  assert.equal(data.version, '1.5.0');
  assert.deepEqual(data.media.imageGeneration, ['gemini', 'together']);
  assert.equal(data.religiousSources.quranFoundationConfigured, false);
  assert.equal(data.religiousSources.sunnahConfigured, false);
  assert.equal(data.religiousSources.islamWeb, 'search-links-only');
  const res2 = await originalFetch(`${configuredBase}/api/health`);
  const data2 = await res2.json();
  assert.equal(data2.religiousSources.quranFoundationConfigured, true);
  assert.equal(data2.religiousSources.sunnahConfigured, true);
  assert.doesNotMatch(JSON.stringify(data2), /test-client-secret|test-sunnah-key/);
  assert.match(res.headers.get('permissions-policy') || '', /microphone=\(self\)/);
  assert.match(res.headers.get('content-security-policy') || '', /media-src/);
});

test('UI: bottom composer bar, big record/file/send buttons, media tabs', async () => {
  const html = await (await originalFetch(`${base}/`)).text();
  for (const needle of [
    'id="composer"', 'composer-bar', 'id="fileInput"', '📎', 'ملفات',
    'id="recordBtn"', '🎙', 'ريكورد', 'id="recordPanel"',
    'id="recordStopBtn"', '⏹ إيقاف', 'id="recordSendBtn"', 'إرسال الريكورد',
    'id="recordCancelBtn"', 'إلغاء', 'id="recordPreview"',
    'id="messageInput"', 'id="sendBtn"', '➤', 'اكتب رسالة…',
    'data-tool="media"', 'صور وصوت وفيديو', 'data-tool="translate"',
    'data-tool="sources"', 'قرآن وحديث وشرح',
    'id="mediaImageInput"', 'id="analyzeImageBtn"', 'id="generateImageBtn"',
    'id="mediaAudioInput"', 'id="transcribeAudioBtn"',
    'id="mediaVideoInput"', 'id="analyzeVideoBtn"', 'لقطات ثابتة',
    'id="translateText"', 'id="quranQuery"', 'id="sunnahCollection"',
    'id="explainText"', 'id="voiceSelect"', 'id="voiceRate"',
  ]) {
    assert.ok(html.includes(needle), `missing in UI: ${needle}`);
  }
  const js = await (await originalFetch(`${base}/app.js`)).text();
  for (const needle of [
    'MediaRecorder', 'getUserMedia', 'SpeechRecognition',
    'recordState.blob', 'الريكورد لسه موجود هنا',
    'extractVideoFrames', 'updateComposerReady', 'populateVoices',
    'إذن الميكروفون', 'دوس «سماح»', 'اسمعه من مشغّل الصوت',
  ]) {
    assert.ok(js.includes(needle), `missing in app.js: ${needle}`);
  }
  const css = await (await originalFetch(`${base}/styles.css`)).text();
  assert.match(css, /\.composer\{position:sticky;bottom:/);
  assert.match(css, /\.composer-round-btn\{[^}]*width:48px/);
  assert.match(css, /\.composer-send-btn\.ready/);
  for (const text of ['id="suggestions"', 'اشرح لي', 'اكتب لي', 'خطّط لي', 'ابحث بمصادر']) {
    assert.ok(html.includes(text), `missing simple suggestion: ${text}`);
  }
  // Capabilities moved behind المزيد, not deleted.
  for (const text of ['id="moreDialog"', 'id="toolsSection"', 'صور وصوت وفيديو', 'قرآن وحديث وشرح']) {
    assert.ok(html.includes(text), `missing capability behind المزيد: ${text}`);
  }
  assert.doesNotMatch(html, /أذكى من/);
  assert.match(js, /#suggestions \.chip/);
});

test('vision: no key and bad image refuse explicitly; Gemini OCR works via mock', async () => {
  const noKey = await post(base, '/api/media/image', {
    provider: 'gemini', model: 'gemini-2.5-flash', mode: 'ocr', question: 'اقرأ النص',
    images: [{ name: 'a.png', mimeType: 'image/png', dataBase64: PNG_B64 }],
  });
  assert.equal(noKey.status, 400);
  assert.match(noKey.data.error, /مفتاحك الشخصي/);

  const badType = await post(base, '/api/media/image', {
    provider: 'gemini', model: 'gemini-2.5-flash', apiKey: 'test-key-value',
    images: [{ name: 'a.jpg', mimeType: 'image/jpeg', dataBase64: PNG_B64 }],
  });
  assert.equal(badType.status, 415);

  const ok = await post(base, '/api/media/image', {
    provider: 'gemini', model: 'gemini-2.5-flash', apiKey: 'test-key-value',
    mode: 'ocr', question: 'اقرأ النص',
    images: [{ name: 'a.png', mimeType: 'image/png', dataBase64: PNG_B64 }],
  });
  assert.equal(ok.status, 200);
  assert.match(ok.data.reply, /مرحبًا/);
  assert.match(ok.data.note, /مش محرك OCR محلي/);
  const call = upstreamCalls.find((c) => c.href.includes('generativelanguage'));
  assert.match(call.options.body, /inlineData/);
  assert.equal(call.options.headers['x-goog-api-key'], 'test-key-value');
});

test('vision: OpenAI-compatible provider uses image_url data URI', async () => {
  const ok = await post(base, '/api/media/image', {
    provider: 'groq', model: 'some-vision-model', apiKey: 'test-key-value',
    mode: 'describe', question: 'إيه اللي في الصورة؟',
    images: [{ name: 'a.png', mimeType: 'image/png', dataBase64: PNG_B64 }],
  });
  assert.equal(ok.status, 200);
  assert.match(ok.data.reply, /مرحبًا/);
  const call = upstreamCalls.filter((c) => c.href.includes('api.groq.com')).at(-1);
  assert.match(call.options.body, /image_url/);
  assert.match(call.options.body, /data:image\/png;base64,/);
});

test('image generation: Gemini and Together via mock; unsupported refuses', async () => {
  const noKey = await post(base, '/api/media/generate-image', { provider: 'gemini', prompt: 'قطة' });
  assert.equal(noKey.status, 400);
  assert.match(noKey.data.error, /مفتاحك الشخصي/);

  const gemini = await post(base, '/api/media/generate-image', {
    provider: 'gemini', apiKey: 'test-key-value', prompt: 'قطة جنب شباك',
  });
  assert.equal(gemini.status, 200);
  assert.equal(gemini.data.mimeType, 'image/png');
  assert.ok(gemini.data.dataBase64.length > 20);
  assert.match(gemini.data.warning, /مش بنوعد إنه مجاني/);

  const together = await post(base, '/api/media/generate-image', {
    provider: 'together', apiKey: 'test-key-value', prompt: 'a cat by a window',
  });
  assert.equal(together.status, 200);
  assert.equal(together.data.model, 'black-forest-labs/FLUX.1-schnell-Free');
  const call = upstreamCalls.find((c) => c.href.includes('api.together.ai'));
  assert.match(call.options.body, /FLUX\.1-schnell-Free/);

  const unsupported = await post(base, '/api/media/generate-image', {
    provider: 'groq', apiKey: 'test-key-value', prompt: 'قطة',
  });
  assert.equal(unsupported.status, 400);
  assert.match(unsupported.data.error, /Gemini أو Together/);
});

test('transcription: no key/bad audio refuse; Groq Whisper multipart via mock', async () => {
  const noKey = await post(base, '/api/media/transcribe', {
    audio: { name: 'r.wav', mimeType: 'audio/wav', dataBase64: WAV_B64 },
  });
  assert.equal(noKey.status, 400);
  assert.match(noKey.data.error, /Groq/);

  const bad = await post(base, '/api/media/transcribe', {
    apiKey: 'test-key-value',
    audio: { name: 'r.wav', mimeType: 'audio/wav', dataBase64: Buffer.from('not audio at all').toString('base64') },
  });
  assert.equal(bad.status, 415);

  const tooLong = await post(base, '/api/media/transcribe', {
    apiKey: 'test-key-value',
    audio: { name: 'r.wav', mimeType: 'audio/wav', durationSeconds: 9999, dataBase64: WAV_B64 },
  });
  assert.equal(tooLong.status, 413);

  const ok = await post(base, '/api/media/transcribe', {
    apiKey: 'test-key-value', language: 'ar',
    audio: { name: 'r.wav', mimeType: 'audio/wav', durationSeconds: 3, dataBase64: WAV_B64 },
  });
  assert.equal(ok.status, 200);
  assert.match(ok.data.text, /ريكورد تجربة/);
  const call = upstreamCalls.find((c) => c.href.includes('audio/transcriptions'));
  assert.equal(call.options.headers.Authorization, 'Bearer test-key-value');
  assert.ok(call.options.body instanceof FormData);
  assert.equal(call.options.body.get('model'), 'whisper-large-v3-turbo');
  assert.equal(call.options.body.get('language'), 'ar');
  assert.ok(call.options.body.get('file'));
});

test('translation: MyMemory limited, quota error explicit, BYOK via mock', async () => {
  const free = await post(base, '/api/media/translate', {
    text: 'أهلا يا مصطفى', from: 'ar', to: 'en', mode: 'free',
  });
  assert.equal(free.status, 200);
  assert.equal(free.data.translation, 'Hello Mostafa');
  assert.match(free.data.note, /5000 حرف/);

  const quota = await post(base, '/api/media/translate', {
    text: 'quota please', from: 'en', to: 'ar', mode: 'free',
  });
  assert.equal(quota.status, 502);
  assert.match(quota.data.error, /حدها اليومي/);

  const sameLang = await post(base, '/api/media/translate', {
    text: 'نص', from: 'ar', to: 'ar', mode: 'free',
  });
  assert.equal(sameLang.status, 400);

  const byokNoKey = await post(base, '/api/media/translate', {
    text: 'نص', from: 'ar', to: 'en', mode: 'byok', provider: 'gemini', model: 'gemini-2.5-flash',
  });
  assert.equal(byokNoKey.status, 400);
  assert.match(byokNoKey.data.error, /مش جاهزة دلوقتي/);

  const byok = await post(base, '/api/media/translate', {
    text: 'نص عربي', from: 'ar', to: 'en', mode: 'byok',
    provider: 'gemini', model: 'gemini-2.5-flash', apiKey: 'test-key-value',
  });
  assert.equal(byok.status, 200);
  assert.ok(byok.data.translation.length > 0);
});

test('quran: unconfigured gives explicit links; configured verse+tafsir via mock', async () => {
  const unconfigured = await post(base, '/api/sources/quran', { query: '2:255' });
  assert.equal(unconfigured.status, 200);
  assert.equal(unconfigured.data.configured, false);
  assert.match(unconfigured.data.message, /QF_CLIENT_ID/);
  assert.match(unconfigured.data.message, /مُهمَل/);
  assert.ok(unconfigured.data.links.some((l) => l.url.includes('quran.com/search')));
  assert.ok(unconfigured.data.links.some((l) => l.url.includes('islamweb.net')));

  const ok = await post(configuredBase, '/api/sources/quran', {
    query: '2:255', tafsirKey: 'ibn-kathir',
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.configured, true);
  assert.equal(ok.data.results[0].verseKey, '2:255');
  assert.match(ok.data.results[0].text, /اللَّهُ/);
  assert.equal(ok.data.results[0].url, 'https://quran.com/2/255');
  assert.equal(ok.data.results[0].tafsirs[0].label, 'تفسير ابن كثير');
  assert.match(ok.data.results[0].tafsirs[0].text, /آية الكرسي/);
  assert.deepEqual(ok.data.missingTafsirs, ['تفسير القرطبي', 'التفسير الميسر']);
  assert.match(ok.data.message, /مش ظاهرة/);
  const tokenCall = upstreamCalls.find((c) => c.href.includes('oauth2.quran.foundation'));
  assert.match(tokenCall.options.headers.Authorization, /^Basic /);
  assert.doesNotMatch(JSON.stringify(ok.data), /test-client-secret|test-token/);

  const freeText = await post(configuredBase, '/api/sources/quran', { query: 'الرحمة' });
  assert.equal(freeText.status, 200);
  assert.match(freeText.data.message, /تصريح Search/);
  assert.ok(freeText.data.links.length >= 2);
});

test('sunnah: unconfigured links; configured hadith via mock; 404 explicit', async () => {
  const unconfigured = await post(base, '/api/sources/sunnah', {
    collection: 'bukhari', hadithNumber: '1',
  });
  assert.equal(unconfigured.status, 200);
  assert.equal(unconfigured.data.configured, false);
  assert.match(unconfigured.data.message, /SUNNAH_API_KEY/);
  assert.ok(unconfigured.data.links.some((l) => l.url.includes('sunnah.com/search')));

  const ok = await post(configuredBase, '/api/sources/sunnah', {
    collection: 'bukhari', hadithNumber: '1',
  });
  assert.equal(ok.status, 200);
  assert.match(ok.data.results[0].text, /إنما الأعمال بالنيات/);
  assert.equal(ok.data.results[0].url, 'https://sunnah.com/bukhari:1');
  assert.equal(ok.data.results[0].grade, 'صحيح');
  const call = upstreamCalls.find((c) => c.href.includes('api.sunnah.com'));
  assert.equal(call.options.headers['X-API-Key'], 'test-sunnah-key-value');
  assert.doesNotMatch(JSON.stringify(ok.data), /test-sunnah-key/);

  const missing = await post(configuredBase, '/api/sources/sunnah', {
    collection: 'muslim', hadithNumber: '999999',
  });
  assert.equal(missing.status, 200);
  assert.match(missing.data.message, /ما لقيناش/);

  const badCollection = await post(configuredBase, '/api/sources/sunnah', {
    collection: 'nope', hadithNumber: '1',
  });
  assert.equal(badCollection.status, 400);
});

test('explain classical: no key returns text+source only; BYOK explains via mock', async () => {
  const noKey = await post(base, '/api/sources/explain', {
    text: 'إنما الأعمال بالنيات',
    sourceLabel: 'صحيح البخاري',
    sourceUrl: 'https://sunnah.com/bukhari:1',
    provider: 'gemini', model: 'gemini-2.5-flash',
  });
  assert.equal(noKey.status, 200);
  assert.equal(noKey.data.explained, false);
  assert.match(noKey.data.message, /مش هشرح من عندي/);
  assert.equal(noKey.data.sourceUrl, 'https://sunnah.com/bukhari:1');

  const ok = await post(base, '/api/sources/explain', {
    text: 'إنما الأعمال بالنيات',
    sourceLabel: 'صحيح البخاري',
    provider: 'gemini', model: 'gemini-2.5-flash', apiKey: 'test-key-value',
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.explained, true);
  assert.match(ok.data.explanation, /بالمصري/);
  assert.match(ok.data.message, /ارجع للمصدر/);
});
