import { httpError, readBodyCapped, redactSecrets, truncate } from './utils.mjs';

/* Official BYOK streaming adapters.
 * Gemini: streamGenerateContent?alt=sse. OpenAI-compatible providers:
 * chat completions with stream:true. If an upstream unexpectedly returns a
 * complete JSON body instead of SSE, the caller receives one full chunk and
 * an explicit streamed:false flag rather than a fake stream. */

export function parseSseBuffer(buffer) {
  const events = [];
  let rest = String(buffer || '');
  for (;;) {
    const match = rest.match(/\r?\n\r?\n/);
    if (!match) break;
    const raw = rest.slice(0, match.index);
    rest = rest.slice(match.index + match[0].length);
    const data = raw.split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (data) events.push(data);
  }
  return { events, rest };
}

function geminiText(data) {
  return (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
}
function openAiText(data) {
  const choice = data?.choices?.[0] || {};
  return choice.delta?.content || choice.message?.content || choice.text || '';
}

export async function streamChatProvider({
  providerId, provider, model, apiKey, system, messages,
  onChunk, signal, fetchFn = fetch, timeoutMs = 120000,
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('انتهت مهلة البث من الشركة.')), timeoutMs);
  const abortFromCaller = () => controller.abort(signal?.reason || new Error('أوقف المستخدم الرد.'));
  if (signal?.aborted) abortFromCaller();
  else signal?.addEventListener?.('abort', abortFromCaller, { once: true });
  let url;
  let options;
  if (provider.kind === 'gemini') {
    url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    options = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey, Accept: 'text/event-stream' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: messages.map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content }],
        })),
      }),
    };
  } else {
    url = provider.url;
    options = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`, Accept: 'text/event-stream' },
      body: JSON.stringify({
        model,
        stream: true,
        messages: [{ role: 'system', content: system }, ...messages],
      }),
    };
  }
  try {
    const res = await fetchFn(url, { ...options, signal: controller.signal });
    if (!res.ok) {
      let text = '';
      try { text = await readBodyCapped(res, 8192); } catch {}
      const error = httpError(502,
        `رفض المزود/المصدر الطلب (HTTP ${res.status}). ${truncate(redactSecrets(text, apiKey), 800)}`.trim());
      error.upstreamStatus = res.status;
      throw error;
    }
    const contentType = String(res.headers?.get?.('content-type') || '').toLowerCase();
    if (!res.body || !contentType.includes('text/event-stream')) {
      const data = await res.json().catch(() => null);
      const reply = (provider.kind === 'gemini' ? geminiText(data) : openAiText(data)).trim();
      if (!reply) throw httpError(502, 'رد المزود فارغ أو محجوب');
      onChunk?.(reply);
      return { reply, streamed: false, chunks: 1 };
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let reply = '';
    let chunks = 0;
    const handleData = (dataText) => {
      if (dataText === '[DONE]') return;
      let data;
      try { data = JSON.parse(dataText); } catch { return; }
      const text = provider.kind === 'gemini' ? geminiText(data) : openAiText(data);
      if (!text) return;
      reply += text;
      chunks++;
      onChunk?.(text);
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseSseBuffer(buffer);
      buffer = parsed.rest;
      parsed.events.forEach(handleData);
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const parsed = parseSseBuffer(`${buffer}\n\n`);
      parsed.events.forEach(handleData);
    }
    reply = reply.trim();
    if (!reply) throw httpError(502, 'رد المزود فارغ أو محجوب');
    return { reply, streamed: chunks > 1, chunks };
  } catch (e) {
    if (signal?.aborted || controller.signal.aborted) {
      const error = httpError(499, 'أوقفنا الرد بناءً على طلبك. الجزء اللي ظهر محفوظ في المحادثة لو اخترت تحفظه.');
      error.aborted = true;
      throw error;
    }
    if (e.status) throw e;
    throw httpError(502, `تعذر الاتصال بالمزود: ${truncate(redactSecrets(e.message, apiKey), 800)}`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', abortFromCaller);
  }
}
