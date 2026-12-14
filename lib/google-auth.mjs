// Khadimi 1.2.0 — "Sign in with Google" (official OAuth 2.0 / OpenID Connect).
//
// Authorization Code flow with PKCE (S256), state and nonce, done entirely on
// the server. The client secret lives only in hosting secrets
// (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / APP_BASE_URL) — never in the
// browser, the APK, or the repository. We request only openid/email/profile,
// verify the id_token signature against Google's official JWKS, require a
// verified email, and then throw Google's tokens away: Khadimi keeps only its
// own session. No Google access/refresh token is stored.
import crypto from 'node:crypto';
import { httpError } from './utils.mjs';

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
export const GOOGLE_CALLBACK_PATH = '/api/auth/google/callback';
const PENDING_MS = 10 * 60 * 1000;

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

function timingEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

export function googleConfig(env = process.env) {
  const clientId = String(env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = String(env.GOOGLE_CLIENT_SECRET || '').trim();
  const rawBase = String(env.APP_BASE_URL || '').trim().replace(/\/+$/, '');
  let base = null;
  try { base = new URL(rawBase); } catch { base = null; }
  const localHttp = base && base.protocol === 'http:'
    && ['localhost', '127.0.0.1', '::1'].includes(base.hostname);
  const baseOk = Boolean(base) && (base.protocol === 'https:' || localHttp)
    && !base.username && !base.password;
  const enabled = Boolean(clientId && clientSecret && baseOk);
  return {
    enabled,
    clientId: enabled ? clientId : '',
    clientSecret: enabled ? clientSecret : '',
    baseUrl: baseOk ? rawBase : '',
    redirectUri: baseOk ? `${rawBase}${GOOGLE_CALLBACK_PATH}` : '',
    // Why it is off, for explicit operator-facing messages (never shown raw
    // to end users beyond "not enabled yet").
    missing: [
      ...(clientId ? [] : ['GOOGLE_CLIENT_ID']),
      ...(clientSecret ? [] : ['GOOGLE_CLIENT_SECRET']),
      ...(baseOk ? [] : ['APP_BASE_URL (https)']),
    ],
  };
}

export class GoogleAuth {
  constructor({ env = process.env, fetchImpl = null } = {}) {
    this.env = env;
    this.fetchImpl = fetchImpl || ((...args) => fetch(...args));
    this.pending = new Map(); // sha256(state) -> {verifier, nonce, linkUserId, client, expiresAt}
    this.jwksCache = { keys: null, expiresAt: 0 };
  }

  get config() { return googleConfig(this.env); }
  get enabled() { return this.config.enabled; }

  prune() {
    const now = Date.now();
    for (const [key, value] of this.pending) {
      if (value.expiresAt <= now) this.pending.delete(key);
    }
  }

  /** Start a flow. Returns {url, state}; the caller sets the state cookie. */
  begin({ linkUserId = null, client = 'web' } = {}) {
    const cfg = this.config;
    if (!cfg.enabled) {
      throw httpError(503, 'الدخول بحساب جوجل مش مفعّل على الخادم ده لسه. صاحب النشر لازم يضبطه الأول من حسابه في جوجل.');
    }
    this.prune();
    const state = b64url(crypto.randomBytes(32));
    const nonce = b64url(crypto.randomBytes(32));
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    this.pending.set(sha256(state), {
      verifier,
      nonce,
      linkUserId: linkUserId || null,
      client: client === 'app' ? 'app' : 'web',
      expiresAt: Date.now() + PENDING_MS,
    });
    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: cfg.redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    return { url: `${GOOGLE_AUTH_URL}?${params.toString()}`, state };
  }

  async fetchJson(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await this.fetchImpl(url, { ...options, signal: controller.signal });
      const text = await res.text();
      let data = {};
      try { data = JSON.parse(text); } catch { data = {}; }
      return { ok: res.ok, status: res.status, data, headers: res.headers };
    } finally {
      clearTimeout(timer);
    }
  }

  async jwks() {
    if (this.jwksCache.keys && this.jwksCache.expiresAt > Date.now()) return this.jwksCache.keys;
    const { ok, data, headers } = await this.fetchJson(GOOGLE_JWKS_URL);
    if (!ok || !Array.isArray(data.keys) || !data.keys.length) {
      throw httpError(502, 'مش قادر أتحقق من دخول جوجل دلوقتي. جرّب تاني بعد شوية.');
    }
    let maxAge = 3600;
    const cacheControl = headers?.get ? headers.get('cache-control') || '' : '';
    const match = cacheControl.match(/max-age=(\d+)/);
    if (match) maxAge = Math.min(86400, Math.max(60, Number(match[1])));
    this.jwksCache = { keys: data.keys, expiresAt: Date.now() + maxAge * 1000 };
    return data.keys;
  }

  async verifyIdToken(idToken, expectedNonce) {
    const cfg = this.config;
    const parts = String(idToken || '').split('.');
    if (parts.length !== 3) throw httpError(401, 'دخول جوجل ما كملش. جرّب تاني.');
    let header; let payload;
    try {
      header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
      payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch {
      throw httpError(401, 'دخول جوجل ما كملش. جرّب تاني.');
    }
    if (header.alg !== 'RS256' || !header.kid) throw httpError(401, 'دخول جوجل ما كملش. جرّب تاني.');
    let keys = await this.jwks();
    let jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) { // key rotation: refresh once
      this.jwksCache = { keys: null, expiresAt: 0 };
      keys = await this.jwks();
      jwk = keys.find((k) => k.kid === header.kid);
    }
    if (!jwk) throw httpError(401, 'دخول جوجل ما كملش. جرّب تاني.');
    let signatureOk = false;
    try {
      const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
      signatureOk = crypto.verify(
        'RSA-SHA256',
        Buffer.from(`${parts[0]}.${parts[1]}`),
        publicKey,
        Buffer.from(parts[2], 'base64url'),
      );
    } catch { signatureOk = false; }
    const nowSec = Math.floor(Date.now() / 1000);
    const issuerOk = payload.iss === 'https://accounts.google.com' || payload.iss === 'accounts.google.com';
    if (!signatureOk || !issuerOk || payload.aud !== cfg.clientId
      || !payload.sub || typeof payload.exp !== 'number' || payload.exp <= nowSec
      || (typeof payload.iat === 'number' && payload.iat > nowSec + 300)
      || !timingEqual(payload.nonce || '', expectedNonce || '')) {
      throw httpError(401, 'دخول جوجل ما كملش. جرّب تاني.');
    }
    const email = String(payload.email || '').trim().toLowerCase();
    const emailVerified = payload.email_verified === true || payload.email_verified === 'true';
    if (!email || !emailVerified) {
      throw httpError(403, 'بريد حساب جوجل ده مش موثّق، فمش هنقدر ندخّلك بيه. وثّق بريدك عند جوجل الأول أو ادخل بالبريد وكلمة السر.');
    }
    return {
      sub: String(payload.sub),
      email,
      name: String(payload.name || '').trim().slice(0, 120),
    };
  }

  /**
   * Finish a flow. `cookieState` is the state cookie set by /start in the
   * same browser; it must match the state Google returned (login-CSRF guard).
   * Returns {profile, linkUserId, client}. Google tokens are discarded here.
   */
  async complete({ code, state, cookieState }) {
    const cfg = this.config;
    if (!cfg.enabled) {
      throw httpError(503, 'الدخول بحساب جوجل مش مفعّل على الخادم ده لسه.');
    }
    this.prune();
    if (!code || !state || !timingEqual(state, cookieState || '')) {
      throw httpError(400, 'دخول جوجل ما كملش. ارجع وجرّب تاني من زر «الدخول بحساب جوجل».');
    }
    const pending = this.pending.get(sha256(state));
    this.pending.delete(sha256(state)); // single use, whatever happens next
    if (!pending || pending.expiresAt <= Date.now()) {
      throw httpError(400, 'دخول جوجل خد وقت طويل وخلصت صلاحيته. جرّب تاني من زر «الدخول بحساب جوجل».');
    }
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: String(code),
      redirect_uri: cfg.redirectUri,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code_verifier: pending.verifier,
    });
    const { ok, data } = await this.fetchJson(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!ok || !data.id_token) {
      throw httpError(401, 'دخول جوجل ما كملش. جرّب تاني.');
    }
    const profile = await this.verifyIdToken(data.id_token, pending.nonce);
    // data.access_token / refresh_token intentionally dropped, never stored.
    return { profile, linkUserId: pending.linkUserId, client: pending.client };
  }
}
