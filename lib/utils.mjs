import { lookup } from 'node:dns/promises';
import net from 'node:net';

export function isPrivateIp(ip) {
  if (!ip) return true;
  const clean = String(ip).toLowerCase().replace(/^\[|\]$/g, '');
  if (clean === '::1' || clean === '::') return true;
  if (clean.startsWith('::ffff:')) return isPrivateIp(clean.slice(7));
  if (net.isIPv6(clean)) {
    const first = clean.split(':')[0];
    const n = parseInt(first || '0', 16);
    // fc00::/7 unique-local, fe80::/10 link-local, ff00::/8 multicast
    if ((n & 0xfe00) === 0xfc00) return true;
    if ((n & 0xffc0) === 0xfe80) return true;
    if ((n & 0xff00) === 0xff00) return true;
    return false;
  }
  if (!net.isIPv4(clean)) return true;
  const [a, b] = clean.split('.').map(Number);
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast / reserved
  if (a === 192 && b === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  return false;
}

export async function validatePublicUrl(raw, lookupFn = lookup) {
  let url;
  try { url = new URL(String(raw)); } catch { throw httpError(400, 'رابط غير صالح'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw httpError(400, 'يُسمح فقط بروابط http وhttps');
  if (url.username || url.password) throw httpError(400, 'روابط تحتوي بيانات دخول غير مسموحة');
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan')) {
    throw httpError(400, 'العناوين المحلية والداخلية مرفوضة');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw httpError(400, 'العناوين الخاصة مرفوضة');
    return url;
  }
  let records;
  try { records = await lookupFn(host, { all: true, verbatim: true }); }
  catch { throw httpError(400, 'تعذر حل اسم النطاق'); }
  if (!records?.length) throw httpError(400, 'تعذر حل اسم النطاق');
  for (const r of records) {
    if (isPrivateIp(r.address)) throw httpError(400, 'النطاق يشير إلى عنوان خاص، وتم رفضه');
  }
  return url;
}

export function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

export function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => safeCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => safeCodePoint(parseInt(n, 16)));
}
function safeCodePoint(n) {
  try { return Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''; }
  catch { return ''; }
}

export function extractHtml(html) {
  const titleMatch = String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(stripTags(titleMatch[1])).trim() : '';
  let body = String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<\/(p|div|section|article|header|footer|li|tr|h[1-6]|blockquote|pre)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ');
  const text = decodeEntities(stripTags(body))
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
  return { title, text };
}
function stripTags(s) { return String(s).replace(/<[^>]*>/g, ' '); }

export function detectCloudflare({ status = 0, headers = {}, body = '' } = {}) {
  const get = (k) => {
    if (typeof headers.get === 'function') return headers.get(k) || '';
    return headers[k] || headers[k.toLowerCase()] || '';
  };
  const mitigated = String(get('cf-mitigated')).toLowerCase();
  const server = String(get('server')).toLowerCase();
  const sample = String(body).slice(0, 20000).toLowerCase();
  const markers = [
    'just a moment', 'attention required', 'cf-challenge', 'challenges.cloudflare.com',
    'checking your browser', 'verify you are human', 'cloudflare ray id',
  ];
  const markerHit = markers.some((m) => sample.includes(m));
  if (mitigated.includes('challenge')) return true;
  if (markerHit && (server.includes('cloudflare') || sample.includes('cloudflare'))) return true;
  if ([403, 429, 503].includes(status) && server.includes('cloudflare') && markerHit) return true;
  return false;
}

export function normalizeTitle(t) {
  return String(t || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function dedupeResults(results) {
  const seen = new Set();
  const out = [];
  for (const r of results || []) {
    if (!r || !r.title) continue;
    const doi = String(r.doi || '').toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, '');
    const key = doi ? `doi:${doi}` : `title:${normalizeTitle(r.title)}`;
    if (!key || key === 'title:' || seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

export function parseArxiv(xml) {
  const entries = String(xml).split(/<entry>/i).slice(1);
  return entries.map((entry) => {
    const pick = (tag) => {
      const m = entry.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
      return m ? decodeEntities(stripTags(m[1])).replace(/\s+/g, ' ').trim() : '';
    };
    const authors = [...entry.matchAll(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gi)]
      .map((m) => decodeEntities(stripTags(m[1])).trim()).filter(Boolean);
    const id = pick('id');
    const published = pick('published');
    return {
      title: pick('title'),
      authors,
      year: published ? Number(published.slice(0, 4)) || null : null,
      url: id,
      source: 'arXiv',
      abstract: pick('summary').slice(0, 600),
      doi: pick('arxiv:doi') || '',
    };
  }).filter((r) => r.title);
}

/* Remove credential-shaped text from upstream errors before they reach the
 * browser or logs. The exact secret is removed first, then common patterns. */
export function redactSecrets(text, secret = '') {
  let out = String(text ?? '');
  if (secret && String(secret).length >= 8) out = out.split(String(secret)).join('[محذوف]');
  return out
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [محذوف]')
    .replace(/\b(api[_-]?key|access[_-]?token|client[_-]?secret|password|authorization|x-api-key|x-auth-token)\b(\s*[:=]\s*|\s+)["']?[^\s"',}]+/gi, '$1=[محذوف]')
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|AIza[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g, '[محذوف]');
}

export function truncate(s, max) {
  const str = String(s ?? '');
  return str.length > max ? `${str.slice(0, max)}\n… [تم اقتطاع النص عند ${max} حرف]` : str;
}

export async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal, redirect: options.redirect || 'follow' });
  } finally {
    clearTimeout(timer);
  }
}

export async function readBodyCapped(response, maxBytes) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch {}
      throw httpError(413, 'محتوى الصفحة أكبر من الحد المسموح');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}
