import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { httpError } from './utils.mjs';
import { AGENT_TEMPLATE_IDS, rankProjectFiles, tokenize } from './features11.mjs';

const PROVIDERS = new Set(['gemini', 'groq', 'mistral', 'openrouter', 'together']);
const LANGUAGES = new Set(['ar-EG', 'ar', 'en']);
export const RESPONSE_MODES = new Set(['concise', 'detailed', 'study', 'long']);
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const RESET_MS = 60 * 60 * 1000;

const nowIso = () => new Date().toISOString();
const id = (prefix) => `${prefix}_${crypto.randomUUID()}`;
const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url');

function timingEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

export function hashSecret(secret) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(secret), salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return ['scrypt', 16384, 8, 1, salt.toString('base64url'), hash.toString('base64url')].join('$');
}

export function verifySecret(secret, stored) {
  try {
    const [kind, n, r, p, saltB64, hashB64] = String(stored || '').split('$');
    if (kind !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64url');
    const actual = crypto.scryptSync(String(secret), Buffer.from(saltB64, 'base64url'), expected.length, {
      N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024,
    });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// A real scrypt hash of a random throwaway value, used so login attempts for
// unknown emails cost about the same as attempts for known emails.
const DUMMY_HASH = hashSecret(crypto.randomBytes(24).toString('base64url'));

export function normalizeEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw httpError(400, 'اكتب بريدًا إلكترونيًا صحيحًا، مثال: name@example.com');
  }
  return email;
}

export function validatePassword(value) {
  const password = String(value || '');
  if (password.length < 10) throw httpError(400, 'كلمة السر لازم تكون 10 حروف أو أكتر. اختار كلمة طويلة سهلة عليك وصعبة على غيرك.');
  if (password.length > 200) throw httpError(400, 'كلمة السر طويلة زيادة عن اللازم.');
  return password;
}

function cleanText(value, name, max, { required = false } = {}) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (required && !text) throw httpError(400, `${name} مطلوب`);
  if (text.length > max) throw httpError(400, `${name} أطول من الحد المسموح (${max} حرف)`);
  return text;
}

function validateProviderModel(provider, model) {
  const p = String(provider || 'gemini').toLowerCase();
  if (!PROVIDERS.has(p)) throw httpError(400, 'اختر شركة من القائمة: Gemini أو Groq أو Mistral أو OpenRouter أو Together');
  const m = cleanText(model || '', 'اسم الموديل', 160, { required: true });
  if (!/^[A-Za-z0-9][A-Za-z0-9._\-/:]*$/.test(m) || m.includes('..') || m.includes('//')) {
    throw httpError(400, 'اسم الموديل غير صحيح. انسخه زي ما هو من موقع الشركة.');
  }
  return { provider: p, model: m };
}

export class KhadimiAccounts {
  constructor({ dbPath, env = process.env, mailer = null } = {}) {
    this.env = env;
    this.mailer = mailer;
    this.dbPath = dbPath || env.KHADIMI_DB_PATH || path.join(process.cwd(), 'data', 'khadimi.sqlite');
    if (this.dbPath !== ':memory:') {
      const dir = path.dirname(path.resolve(this.dbPath));
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try { fs.chmodSync(dir, 0o700); } catch {}
    }
    this.db = new DatabaseSync(this.dbPath);
    if (this.dbPath !== ':memory:') {
      for (const suffix of ['', '-wal', '-shm']) {
        try { fs.chmodSync(path.resolve(this.dbPath) + suffix, 0o600); } catch {}
      }
    }
    this.db.exec('PRAGMA busy_timeout = 10000; PRAGMA synchronous = FULL; PRAGMA secure_delete = ON;');
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        profile TEXT NOT NULL DEFAULT '',
        language TEXT NOT NULL DEFAULT 'ar-EG',
        provider TEXT NOT NULL DEFAULT 'gemini',
        model TEXT NOT NULL DEFAULT 'gemini-2.5-pro',
        encrypted_api_key TEXT,
        api_key_provider TEXT,
        personal_code_hash TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        csrf_token TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      CREATE TABLE IF NOT EXISTS password_resets (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT
      );
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id, updated_at DESC);
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memories_user ON memories(user_id, updated_at DESC);
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        title TEXT NOT NULL DEFAULT 'محادثة جديدة',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, updated_at DESC);
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user','assistant')),
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at);
      CREATE TABLE IF NOT EXISTS reminders (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        due_at TEXT NOT NULL,
        repeat_rule TEXT NOT NULL DEFAULT 'none' CHECK (repeat_rule IN ('none','daily','weekly')),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_reminders_user_due ON reminders(user_id, status, due_at);
      CREATE TABLE IF NOT EXISTS project_files (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        mime_type TEXT NOT NULL DEFAULT 'text/plain',
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_project_files_user ON project_files(user_id, project_id, updated_at DESC);
      CREATE TABLE IF NOT EXISTS background_jobs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed','cancelled')),
        progress TEXT NOT NULL DEFAULT '',
        result_json TEXT,
        error TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_background_jobs_user ON background_jobs(user_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS app_login_codes (
        code_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT
      );
    `);
    // Phase 5 migration: pinned conversations (safe on existing databases).
    const conversationColumns = this.db.prepare('PRAGMA table_info(conversations)').all();
    if (!conversationColumns.some((c) => c.name === 'pinned')) {
      this.db.exec('ALTER TABLE conversations ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
    }
    const userColumns = this.db.prepare('PRAGMA table_info(users)').all();
    const addUserColumn = (name, ddl) => {
      if (!userColumns.some((c) => c.name === name)) this.db.exec(`ALTER TABLE users ADD COLUMN ${ddl}`);
    };
    addUserColumn('response_mode', "response_mode TEXT NOT NULL DEFAULT 'detailed'");
    addUserColumn('fallback_provider', 'fallback_provider TEXT');
    addUserColumn('fallback_model', 'fallback_model TEXT');
    addUserColumn('encrypted_fallback_key', 'encrypted_fallback_key TEXT');
    addUserColumn('agent_template', "agent_template TEXT NOT NULL DEFAULT 'general'");
    addUserColumn('easy_mode', 'easy_mode INTEGER NOT NULL DEFAULT 0');
    addUserColumn('cross_memory_enabled', 'cross_memory_enabled INTEGER NOT NULL DEFAULT 1');
    // 1.2.0 Google sign-in: stable Google subject id (unique when present)
    // and whether the account also has a usable Khadimi password.
    addUserColumn('google_sub', 'google_sub TEXT');
    addUserColumn('has_password', 'has_password INTEGER NOT NULL DEFAULT 1');
    this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL');
    const reminderColumns = this.db.prepare('PRAGMA table_info(reminders)').all();
    if (!reminderColumns.some((c) => c.name === 'kind')) {
      this.db.exec("ALTER TABLE reminders ADD COLUMN kind TEXT NOT NULL DEFAULT 'reminder'");
    }
    if (!reminderColumns.some((c) => c.name === 'topic')) {
      this.db.exec("ALTER TABLE reminders ADD COLUMN topic TEXT NOT NULL DEFAULT ''");
    }
    if (!reminderColumns.some((c) => c.name === 'location')) {
      this.db.exec("ALTER TABLE reminders ADD COLUMN location TEXT NOT NULL DEFAULT ''");
    }
  }

  close() {
    try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch {}
    try { this.db.close(); } catch {}
  }

  get resetEnabled() {
    return Boolean(this.mailer || (this.env.RESEND_API_KEY && this.env.EMAIL_FROM && this.env.APP_BASE_URL));
  }

  get encryptedKeyStorageEnabled() {
    return typeof this.env.KHADIMI_SECRET === 'string' && this.env.KHADIMI_SECRET.length >= 32;
  }

  publicUser(row) {
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      displayName: row.display_name || '',
      profile: row.profile || '',
      language: row.language || 'ar-EG',
      provider: row.provider || 'gemini',
      model: row.model || 'gemini-2.5-pro',
      responseMode: RESPONSE_MODES.has(row.response_mode) ? row.response_mode : 'detailed',
      fallbackProvider: row.fallback_provider || null,
      fallbackModel: row.fallback_model || null,
      hasSavedFallbackKey: Boolean(row.encrypted_fallback_key),
      agentTemplate: AGENT_TEMPLATE_IDS.has(row.agent_template) ? row.agent_template : 'general',
      easyMode: Boolean(row.easy_mode),
      crossMemoryEnabled: row.cross_memory_enabled === undefined ? true : Boolean(row.cross_memory_enabled),
      hasSavedKey: Boolean(row.encrypted_api_key),
      savedKeyProvider: row.api_key_provider || null,
      hasPersonalCode: Boolean(row.personal_code_hash),
      googleLinked: Boolean(row.google_sub),
      hasPassword: row.has_password === undefined ? true : Boolean(row.has_password),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  userById(userId) {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) || null;
  }

  createSession(userId) {
    const token = randomToken();
    const csrfToken = randomToken();
    const expiresAt = new Date(Date.now() + SESSION_MS).toISOString();
    this.db.prepare(
      'INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    ).run(sha256(token), userId, csrfToken, nowIso(), expiresAt);
    return { token, csrfToken, expiresAt };
  }

  sessionFromToken(token) {
    if (!token || typeof token !== 'string' || token.length > 200) return null;
    const row = this.db.prepare(`
      SELECT s.token_hash, s.csrf_token, s.expires_at, u.*
      FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
    `).get(sha256(token));
    if (!row) return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(row.token_hash);
      return null;
    }
    return {
      tokenHash: row.token_hash,
      csrfToken: row.csrf_token,
      expiresAt: row.expires_at,
      userRow: row,
      user: this.publicUser(row),
    };
  }

  requireSession(token) {
    const session = this.sessionFromToken(token);
    if (!session) throw httpError(401, 'سجّل دخولك الأول، وبعدين كمّل.');
    return session;
  }

  requireCsrf(session, supplied) {
    if (!timingEqual(session.csrfToken, supplied || '')) {
      throw httpError(403, 'طلبك اترفض للحماية. حدّث الصفحة وحاول تاني.');
    }
  }

  register({ email, password, displayName }) {
    const cleanEmail = normalizeEmail(email);
    const cleanPassword = validatePassword(password);
    const name = cleanText(displayName || '', 'الاسم', 120);
    const existing = this.db.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE').get(cleanEmail);
    if (existing) throw httpError(409, 'الحساب ده موجود. جرّب تسجّل دخولك، أو استعيد كلمة السر لو نسيتها.');
    const userId = id('usr');
    const at = nowIso();
    try {
      this.db.prepare(`
        INSERT INTO users (id, email, password_hash, display_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(userId, cleanEmail, hashSecret(cleanPassword), name, at, at);
    } catch (e) {
      if (/UNIQUE/i.test(e.message)) throw httpError(409, 'الحساب ده موجود. جرّب تسجّل دخولك، أو استعيد كلمة السر لو نسيتها.');
      throw e;
    }
    const session = this.createSession(userId);
    return { user: this.publicUser(this.userById(userId)), session };
  }

  login({ email, password }) {
    let cleanEmail;
    try { cleanEmail = normalizeEmail(email); } catch {
      throw httpError(401, 'البريد أو كلمة السر مش صح. راجعهم وحاول تاني.');
    }
    const row = this.db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(cleanEmail);
    const ok = verifySecret(String(password || ''), row?.password_hash || DUMMY_HASH);
    if (!row || !ok) throw httpError(401, 'البريد أو كلمة السر مش صح. راجعهم وحاول تاني.');
    const session = this.createSession(row.id);
    return { user: this.publicUser(row), session };
  }

  logout(token) {
    if (token) this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
    return { ok: true };
  }

  /**
   * Sign in with a verified Google profile (see lib/google-auth.mjs).
   * Careful linking rule: an existing password account with the same email is
   * NEVER auto-linked from a Google sign-in alone — registration here does not
   * verify email ownership, so auto-linking could hand the account to whoever
   * registered the address first. The owner links Google from inside their
   * signed-in account instead (linkGoogleAccount).
   */
  loginWithGoogle({ sub, email, name }) {
    const cleanEmail = normalizeEmail(email);
    const cleanSub = String(sub || '').trim();
    if (!cleanSub || cleanSub.length > 255) throw httpError(401, 'دخول جوجل ما كملش. جرّب تاني.');
    let row = this.db.prepare('SELECT * FROM users WHERE google_sub = ?').get(cleanSub);
    if (!row) {
      const byEmail = this.db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(cleanEmail);
      if (byEmail && byEmail.has_password !== 0) {
        throw httpError(409, 'في حساب خادمي بنفس البريد ده وله كلمة سر. ادخل بكلمة السر الأول، وبعدين اربط حساب جوجل من «حسابي» عشان بعد كده تدخل بجوجل على طول.');
      }
      if (byEmail) {
        // Google-only account without a subject yet: safe to attach.
        this.db.prepare('UPDATE users SET google_sub = ?, updated_at = ? WHERE id = ?')
          .run(cleanSub, nowIso(), byEmail.id);
        row = this.userById(byEmail.id);
      } else {
        const userId = id('usr');
        const at = nowIso();
        try {
          this.db.prepare(`
            INSERT INTO users (id, email, password_hash, display_name, google_sub, has_password, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 0, ?, ?)
          `).run(userId, cleanEmail, hashSecret(randomToken()), cleanText(name || '', 'الاسم', 120), cleanSub, at, at);
        } catch (e) {
          if (/UNIQUE/i.test(e.message)) throw httpError(409, 'الحساب ده موجود. جرّب تسجّل دخولك تاني.');
          throw e;
        }
        row = this.userById(userId);
      }
    } else if (name && !row.display_name) {
      this.db.prepare('UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?')
        .run(cleanText(name, 'الاسم', 120), nowIso(), row.id);
      row = this.userById(row.id);
    }
    const session = this.createSession(row.id);
    return { user: this.publicUser(row), session };
  }

  /** Link Google to the currently signed-in account (proves both sides). */
  linkGoogleAccount(userId, { sub, email }) {
    const cleanSub = String(sub || '').trim();
    if (!cleanSub || cleanSub.length > 255) throw httpError(401, 'ربط جوجل ما كملش. جرّب تاني.');
    const row = this.userById(userId);
    if (!row) throw httpError(401, 'سجّل دخولك الأول، وبعدين كمّل.');
    const other = this.db.prepare('SELECT id FROM users WHERE google_sub = ? AND id != ?').get(cleanSub, userId);
    if (other) throw httpError(409, 'حساب جوجل ده مربوط بحساب خادمي تاني. اخرج وادخل بحساب جوجل نفسه، أو استخدم حساب جوجل مختلف للربط.');
    this.db.prepare('UPDATE users SET google_sub = ?, updated_at = ? WHERE id = ?')
      .run(cleanSub, nowIso(), userId);
    return { user: this.publicUser(this.userById(userId)), googleEmail: normalizeEmail(email) };
  }

  // One-time code that hands a browser Google sign-in back to the Android
  // app (Google blocks sign-in inside WebViews). Hashed, 2 minutes, one use.
  createAppLoginCode(userId) {
    const code = randomToken();
    const at = nowIso();
    this.db.prepare('DELETE FROM app_login_codes WHERE expires_at <= ?').run(at);
    this.db.prepare(
      'INSERT INTO app_login_codes (code_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    ).run(sha256(code), userId, at, new Date(Date.now() + 2 * 60 * 1000).toISOString());
    return code;
  }

  redeemAppLoginCode(code) {
    if (!code || typeof code !== 'string' || code.length > 200) {
      throw httpError(401, 'دخول جوجل ما كملش. جرّب تاني من التطبيق.');
    }
    const row = this.db.prepare('SELECT * FROM app_login_codes WHERE code_hash = ?').get(sha256(code));
    if (!row || row.used_at || new Date(row.expires_at).getTime() <= Date.now()) {
      throw httpError(401, 'دخول جوجل ما كملش أو خلص وقته. جرّب تاني من التطبيق.');
    }
    const used = this.db.prepare(
      'UPDATE app_login_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL',
    ).run(nowIso(), row.code_hash);
    if (!used.changes) throw httpError(401, 'دخول جوجل ما كملش. جرّب تاني من التطبيق.');
    const user = this.userById(row.user_id);
    if (!user) throw httpError(401, 'دخول جوجل ما كملش. جرّب تاني من التطبيق.');
    const session = this.createSession(user.id);
    return { user: this.publicUser(user), session };
  }

  async requestPasswordReset({ email }) {
    // Always the same shape, whether the account exists or not.
    const base = {
      ok: true,
      resetEnabled: this.resetEnabled,
      message: this.resetEnabled
        ? 'لو البريد ده مسجل عندنا، هيوصلك رابط تغيير كلمة السر. الرابط صالح لمدة ساعة واحدة.'
        : 'استعادة كلمة السر بالبريد مش مفعلة على الخادم ده. صاحب النشر لازم يضبط خدمة بريد الأول (RESEND_API_KEY وEMAIL_FROM وAPP_BASE_URL).',
    };
    let cleanEmail;
    try { cleanEmail = normalizeEmail(email); } catch { return base; }
    const row = this.db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(cleanEmail);
    if (!row) return base;
    const token = randomToken();
    this.db.prepare('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL')
      .run(nowIso(), row.id);
    this.db.prepare(
      'INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    ).run(sha256(token), row.id, nowIso(), new Date(Date.now() + RESET_MS).toISOString());

    if (this.resetEnabled) {
      const baseUrl = String(this.env.APP_BASE_URL || 'http://127.0.0.1:4173').replace(/\/$/, '');
      const link = `${baseUrl}/?resetToken=${encodeURIComponent(token)}`;
      try {
        if (this.mailer) {
          await this.mailer({ to: row.email, subject: 'تغيير كلمة سر خادمي', link, token });
        } else {
          const res = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${this.env.RESEND_API_KEY}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              from: this.env.EMAIL_FROM,
              to: [row.email],
              subject: 'تغيير كلمة سر خادمي',
              text: `أهلًا،\n\nدوس الرابط ده عشان تعمل كلمة سر جديدة. الرابط صالح لمدة ساعة واحدة:\n${link}\n\nلو ما طلبتش تغيير كلمة السر، تجاهل الرسالة دي.`,
            }),
          });
          if (!res.ok) throw new Error(`Resend HTTP ${res.status}`);
        }
      } catch {
        // Do not reveal account existence through mail failures either.
        base.message = 'لو البريد ده مسجل عندنا، حاولنا نبعت رابط تغيير كلمة السر. لو ما وصلكش، جرّب تاني بعد شوية.';
      }
    }
    if (this.env.KHADIMI_DEV_RESET_TOKENS === '1') {
      // Explicit local-development escape hatch, off by default. Never enable
      // on a public server: anyone who knows an email could reset it.
      base.devToken = token;
      base.message += ' (وضع تطوير محلي: التوكن ظاهر هنا لأن KHADIMI_DEV_RESET_TOKENS=1.)';
    }
    return base;
  }

  confirmPasswordReset({ token, password }) {
    const cleanPassword = validatePassword(password);
    if (!token || typeof token !== 'string' || token.length > 200) {
      throw httpError(400, 'رابط تغيير كلمة السر مش صحيح أو خلص وقته. اطلب رابط جديد.');
    }
    const row = this.db.prepare('SELECT * FROM password_resets WHERE token_hash = ?').get(sha256(token));
    if (!row || row.used_at || new Date(row.expires_at).getTime() <= Date.now()) {
      throw httpError(400, 'رابط تغيير كلمة السر مش صحيح أو خلص وقته. اطلب رابط جديد.');
    }
    const at = nowIso();
    this.db.exec('BEGIN');
    try {
      this.db.prepare('UPDATE users SET password_hash = ?, has_password = 1, updated_at = ? WHERE id = ?')
        .run(hashSecret(cleanPassword), at, row.user_id);
      this.db.prepare('UPDATE password_resets SET used_at = ? WHERE token_hash = ?').run(at, row.token_hash);
      this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.user_id);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return { ok: true, message: 'كلمة السر اتغيرت. سجّل دخولك بالجديدة.' };
  }

  updateProfile(userId, body) {
    const row = this.userById(userId);
    if (!row) throw httpError(401, 'سجّل دخولك الأول، وبعدين كمّل.');
    const displayName = body.displayName === undefined ? row.display_name : cleanText(body.displayName, 'الاسم', 120);
    const profile = body.profile === undefined ? row.profile : cleanText(body.profile, 'معلوماتك', 4000);
    const language = body.language === undefined ? row.language : String(body.language);
    if (!LANGUAGES.has(language)) throw httpError(400, 'اختار لغة من القائمة: مصري أو عربي أو إنجليزي.');
    const { provider, model } = validateProviderModel(
      body.provider === undefined ? row.provider : body.provider,
      body.model === undefined ? row.model : body.model,
    );
    const responseMode = body.responseMode === undefined ? (row.response_mode || 'detailed') : String(body.responseMode);
    if (!RESPONSE_MODES.has(responseMode)) throw httpError(400, 'اختار وضع رد: مختصر أو مفصل أو دراسة أو كتابة وتحليل طويل.');
    const agentTemplate = body.agentTemplate === undefined ? (row.agent_template || 'general') : String(body.agentTemplate);
    if (!AGENT_TEMPLATE_IDS.has(agentTemplate)) throw httpError(400, 'اختار قالب وكيل من القائمة: عام أو باحث أو مدرس أو كاتب أو مخطط أو مبرمج أو مستشار قرارات.');
    if (body.easyMode !== undefined && typeof body.easyMode !== 'boolean') throw httpError(400, 'الوضع السهل لازم يكون صح أو غلط.');
    const easyMode = body.easyMode === undefined ? Boolean(row.easy_mode) : body.easyMode;
    if (body.crossMemoryEnabled !== undefined && typeof body.crossMemoryEnabled !== 'boolean') {
      throw httpError(400, 'التذكر عبر المحادثات لازم يكون صح أو غلط.');
    }
    const crossMemoryEnabled = body.crossMemoryEnabled === undefined
      ? (row.cross_memory_enabled === undefined ? true : Boolean(row.cross_memory_enabled))
      : body.crossMemoryEnabled;
    let fallbackProvider = body.fallbackProvider === undefined ? (row.fallback_provider || null) : (body.fallbackProvider || null);
    let fallbackModel = body.fallbackModel === undefined ? (row.fallback_model || null) : (body.fallbackModel || null);
    if (fallbackProvider || fallbackModel) {
      const fb = validateProviderModel(fallbackProvider, fallbackModel);
      if (fb.provider === provider) throw httpError(400, 'الشركة البديلة لازم تكون مختلفة عن الأساسية.');
      fallbackProvider = fb.provider; fallbackModel = fb.model;
    } else { fallbackProvider = null; fallbackModel = null; }
    this.db.prepare(`
      UPDATE users SET display_name = ?, profile = ?, language = ?, provider = ?, model = ?,
        response_mode = ?, fallback_provider = ?, fallback_model = ?,
        agent_template = ?, easy_mode = ?, cross_memory_enabled = ?, updated_at = ?
      WHERE id = ?
    `).run(displayName, profile, language, provider, model, responseMode, fallbackProvider, fallbackModel, agentTemplate, easyMode ? 1 : 0, crossMemoryEnabled ? 1 : 0, nowIso(), userId);
    return { user: this.publicUser(this.userById(userId)) };
  }

  encryptionKey() {
    if (!this.encryptedKeyStorageEnabled) return null;
    return crypto.createHash('sha256').update(this.env.KHADIMI_SECRET).digest();
  }

  encryptApiKey(apiKey) {
    const key = this.encryptionKey();
    if (!key) {
      throw httpError(403, 'حفظ المفتاح على الخادم مش مفعّل. صاحب النشر لازم يضبط KHADIMI_SECRET قوي (32 حرف أو أكتر) في أسرار الخادم. لحد ما ده يحصل، مفتاحك يقعد في جلسة متصفحك بس.');
    }
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(String(apiKey), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return ['v1', iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join('.');
  }

  decryptApiKey(stored) {
    const key = this.encryptionKey();
    if (!key || !stored) return '';
    try {
      const [version, ivB64, tagB64, dataB64] = String(stored).split('.');
      if (version !== 'v1') return '';
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
      decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
      return Buffer.concat([
        decipher.update(Buffer.from(dataB64, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      return '';
    }
  }

  saveApiKey(userId, { provider, apiKey, slot = 'primary' }) {
    const p = String(provider || '').toLowerCase();
    if (!PROVIDERS.has(p)) throw httpError(400, 'اختار شركة من القائمة الأول.');
    if (!['primary', 'fallback'].includes(slot)) throw httpError(400, 'مكان المفتاح غير صحيح.');
    const key = cleanText(apiKey || '', 'المفتاح', 512, { required: true });
    const encrypted = this.encryptApiKey(key);
    if (slot === 'fallback') {
      this.db.prepare('UPDATE users SET encrypted_fallback_key = ?, fallback_provider = ?, updated_at = ? WHERE id = ?')
        .run(encrypted, p, nowIso(), userId);
    } else {
      this.db.prepare('UPDATE users SET encrypted_api_key = ?, api_key_provider = ?, updated_at = ? WHERE id = ?')
        .run(encrypted, p, nowIso(), userId);
    }
    return {
      ok: true, slot,
      hasSavedKey: slot === 'primary', savedKeyProvider: slot === 'primary' ? p : undefined,
      hasSavedFallbackKey: slot === 'fallback', fallbackProvider: slot === 'fallback' ? p : undefined,
      message: 'المفتاح اتحفظ مشفر على الخادم. مش هيظهر تاني في الواجهة.',
    };
  }

  deleteApiKey(userId, slot = 'primary') {
    if (slot === 'fallback') {
      this.db.prepare('UPDATE users SET encrypted_fallback_key = NULL, updated_at = ? WHERE id = ?').run(nowIso(), userId);
      return { ok: true, slot, hasSavedFallbackKey: false, message: 'المفتاح البديل المحفوظ اتمسح من الخادم.' };
    }
    this.db.prepare('UPDATE users SET encrypted_api_key = NULL, api_key_provider = NULL, updated_at = ? WHERE id = ?').run(nowIso(), userId);
    return { ok: true, slot: 'primary', hasSavedKey: false, message: 'المفتاح المحفوظ اتمسح من الخادم.' };
  }

  savedApiKeyFor(userId, provider) {
    const row = this.userById(userId);
    if (!row?.encrypted_api_key || row.api_key_provider !== provider) return '';
    return this.decryptApiKey(row.encrypted_api_key);
  }

  savedFallbackKeyFor(userId, provider) {
    const row = this.userById(userId);
    if (!row?.encrypted_fallback_key || row.fallback_provider !== provider) return '';
    return this.decryptApiKey(row.encrypted_fallback_key);
  }

  setPersonalCode(userId, { code, password }) {
    const row = this.userById(userId);
    if (row.has_password === 0) {
      throw httpError(400, 'حسابك داخل بجوجل ومالوش كلمة سر خادمي، فالكود الشخصي مش متاح له دلوقتي.');
    }
    if (!verifySecret(String(password || ''), row.password_hash)) {
      throw httpError(401, 'كلمة السر مش صح. راجعها وحاول تاني.');
    }
    const clean = String(code || '');
    if (!clean) {
      this.db.prepare('UPDATE users SET personal_code_hash = NULL, updated_at = ? WHERE id = ?').run(nowIso(), userId);
      return { ok: true, hasPersonalCode: false, message: 'الكود الشخصي اتمسح.' };
    }
    if (clean.length < 4 || clean.length > 64) throw httpError(400, 'الكود الشخصي لازم يكون من 4 لـ64 حرف.');
    this.db.prepare('UPDATE users SET personal_code_hash = ?, updated_at = ? WHERE id = ?')
      .run(hashSecret(clean), nowIso(), userId);
    return { ok: true, hasPersonalCode: true, message: 'الكود الشخصي اتحفظ مجزأ (مش كنص صريح).' };
  }

  verifyPersonalCode(userId, { code }) {
    const row = this.userById(userId);
    if (!row.personal_code_hash) return { ok: false, hasPersonalCode: false, message: 'لسه ما عملتش كود شخصي.' };
    const ok = verifySecret(String(code || ''), row.personal_code_hash);
    return { ok, hasPersonalCode: true, message: ok ? 'الكود صح.' : 'الكود مش صح.' };
  }

  /* ---------------- Projects ---------------- */
  listProjects(userId) {
    return this.db.prepare(`
      SELECT p.*, COUNT(c.id) AS conversation_count
      FROM projects p LEFT JOIN conversations c ON c.project_id = p.id AND c.user_id = p.user_id
      WHERE p.user_id = ? GROUP BY p.id ORDER BY p.updated_at DESC
    `).all(userId).map((r) => ({
      id: r.id, name: r.name, description: r.description,
      conversationCount: Number(r.conversation_count || 0),
      createdAt: r.created_at, updatedAt: r.updated_at,
    }));
  }

  createProject(userId, body) {
    const name = cleanText(body.name || '', 'اسم المشروع', 120, { required: true });
    const description = cleanText(body.description || '', 'وصف المشروع', 1000);
    const projectId = id('prj');
    const at = nowIso();
    this.db.prepare(
      'INSERT INTO projects (id, user_id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(projectId, userId, name, description, at, at);
    return { project: this.listProjects(userId).find((p) => p.id === projectId) };
  }

  ownProject(userId, projectId) {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(projectId, userId);
    if (!row) throw httpError(404, 'المشروع ده مش موجود في حسابك.');
    return row;
  }

  updateProject(userId, projectId, body) {
    const row = this.ownProject(userId, projectId);
    const name = body.name === undefined ? row.name : cleanText(body.name, 'اسم المشروع', 120, { required: true });
    const description = body.description === undefined ? row.description : cleanText(body.description, 'وصف المشروع', 1000);
    this.db.prepare('UPDATE projects SET name = ?, description = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(name, description, nowIso(), projectId, userId);
    return { project: this.listProjects(userId).find((p) => p.id === projectId) };
  }

  deleteProject(userId, projectId) {
    this.ownProject(userId, projectId);
    this.db.prepare('DELETE FROM projects WHERE id = ? AND user_id = ?').run(projectId, userId);
    return { ok: true, message: 'المشروع اتمسح. محادثاته لسه موجودة من غير مشروع.' };
  }

  /* ---------------- Memories ---------------- */
  listMemories(userId, query = '') {
    const q = String(query || '').trim().slice(0, 200);
    const rows = q
      ? this.db.prepare('SELECT * FROM memories WHERE user_id = ? AND text LIKE ? ESCAPE \'\\\' ORDER BY updated_at DESC LIMIT 200')
        .all(userId, `%${q.replace(/[%_\\]/g, '\\$&')}%`)
      : this.db.prepare('SELECT * FROM memories WHERE user_id = ? ORDER BY updated_at DESC LIMIT 200').all(userId);
    return rows.map((r) => ({ id: r.id, text: r.text, createdAt: r.created_at, updatedAt: r.updated_at }));
  }

  createMemory(userId, body) {
    const text = cleanText(body.text || '', 'المعلومة اللي عايز خادمي يفتكرها', 1000, { required: true });
    const memoryId = id('mem');
    const at = nowIso();
    this.db.prepare(
      'INSERT INTO memories (id, user_id, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    ).run(memoryId, userId, text, at, at);
    return { memory: { id: memoryId, text, createdAt: at, updatedAt: at } };
  }

  deleteMemory(userId, memoryId) {
    const result = this.db.prepare('DELETE FROM memories WHERE id = ? AND user_id = ?').run(memoryId, userId);
    if (!result.changes) throw httpError(404, 'المعلومة دي مش موجودة في حسابك.');
    return { ok: true };
  }

  deleteAllMemories(userId) {
    const result = this.db.prepare('DELETE FROM memories WHERE user_id = ?').run(userId);
    return { ok: true, deleted: Number(result.changes || 0) };
  }

  searchConversations(userId, { query = '', projectId = '', limit = 30 } = {}) {
    if (projectId) this.ownProject(userId, projectId);
    const q = String(query || '').trim().slice(0, 200);
    if (!q) throw httpError(400, 'اكتب كلمة تدور عليها في محادثاتك القديمة.');
    const rows = this.db.prepare(`SELECT c.*, p.name AS project_name
      FROM conversations c LEFT JOIN projects p ON p.id = c.project_id AND p.user_id = c.user_id
      WHERE c.user_id = ? AND (? = '' OR c.project_id = ?)
      ORDER BY c.updated_at DESC LIMIT 200`).all(userId, projectId, projectId);
    const docs = rows.map((row) => {
      const messages = this.messagesFor(row.id);
      return {
        id: row.id, projectId: row.project_id || null, projectName: row.project_name || '',
        name: row.title, updatedAt: row.updated_at,
        content: messages.map((m) => m.content).join('\n'),
        messages,
      };
    });
    let ranked;
    try {
      ranked = rankProjectFiles(docs, q, { limit });
    } catch {
      const needle = q.toLowerCase();
      ranked = docs.filter((d) => d.name.toLowerCase().includes(needle) || d.content.toLowerCase().includes(needle))
        .slice(0, limit).map((d) => ({
          id: d.id, projectId: d.projectId, projectName: d.projectName, name: d.name,
          chars: d.content.length, updatedAt: d.updatedAt, score: 0, matchedTerms: [q],
          snippet: d.content.replace(/\s+/g, ' ').slice(0, 320),
        }));
    }
    const byId = new Map(docs.map((d) => [d.id, d]));
    return {
      query: q,
      method: 'local-tfidf',
      results: ranked.map((r) => ({
        conversationId: r.id, title: r.name, projectId: r.projectId,
        projectName: r.projectName, score: r.score, matchedTerms: r.matchedTerms,
        snippet: r.snippet, updatedAt: r.updatedAt,
        messageCount: byId.get(r.id)?.messages.length || 0,
      })),
      note: 'البحث محلي بترتيب صلة بسيط فوق محادثات حسابك بس، ومش بيشوف محادثات أي مستخدم تاني.',
    };
  }

  recallConversations(userId, { query = '', excludeConversationId = '', limit = 3 } = {}) {
    const user = this.userById(userId);
    if (!user || user.cross_memory_enabled === 0) return [];
    const terms = [...new Set(tokenize(query))];
    if (!terms.length) return [];
    const rows = this.db.prepare(`SELECT c.id AS conversation_id, c.title, c.project_id,
        p.name AS project_name, m.id AS message_id, m.role, m.content, m.created_at
      FROM conversations c
      JOIN messages m ON m.conversation_id = c.id
      LEFT JOIN projects p ON p.id = c.project_id AND p.user_id = c.user_id
      WHERE c.user_id = ? AND c.id != ?
      ORDER BY m.created_at DESC LIMIT 1000`).all(userId, excludeConversationId || '');
    const docs = rows.map((row) => ({
      id: row.message_id, projectId: row.project_id || null,
      projectName: row.project_name || '', name: row.title,
      content: row.content, updatedAt: row.created_at, row,
    }));
    let ranked = [];
    try { ranked = rankProjectFiles(docs, query, { limit: 20 }); } catch { return []; }
    const byMessage = new Map(docs.map((d) => [d.id, d.row]));
    const perConversation = new Map();
    const out = [];
    for (const result of ranked) {
      const row = byMessage.get(result.id);
      if (!row) continue;
      const seen = perConversation.get(row.conversation_id) || 0;
      if (seen >= 2) continue;
      perConversation.set(row.conversation_id, seen + 1);
      out.push({
        conversationId: row.conversation_id,
        title: row.title,
        projectName: row.project_name || '',
        role: row.role,
        snippet: result.snippet,
        score: result.score,
        at: row.created_at,
        source: 'محادثة سابقة في حسابك',
      });
      if (out.length >= Math.max(1, Math.min(5, Number(limit) || 3))) break;
    }
    return out;
  }

  memoryContext(userId, maxChars = 4000) {
    const items = this.listMemories(userId).slice(0, 50);
    let out = '';
    for (const item of items) {
      const line = `- ${item.text}\n`;
      if (out.length + line.length > maxChars) break;
      out += line;
    }
    return out.trim();
  }

  /* ---------------- Conversations ---------------- */
  conversationRow(row, messages) {
    return {
      id: row.id,
      projectId: row.project_id || null,
      title: row.title,
      pinned: Boolean(row.pinned),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messages: messages || [],
    };
  }

  messagesFor(conversationId) {
    return this.db.prepare(
      'SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at, rowid LIMIT 1000',
    ).all(conversationId).map((m) => ({ id: m.id, role: m.role, content: m.content, at: m.created_at }));
  }

  listConversations(userId, { query = '', projectId = '' } = {}) {
    const q = String(query || '').trim().slice(0, 200);
    let rows;
    if (projectId) this.ownProject(userId, projectId);
    if (q) {
      const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
      rows = this.db.prepare(`
        SELECT DISTINCT c.* FROM conversations c
        LEFT JOIN messages m ON m.conversation_id = c.id
        WHERE c.user_id = ? AND (? = '' OR c.project_id = ?)
          AND (c.title LIKE ? ESCAPE '\\' OR m.content LIKE ? ESCAPE '\\')
        ORDER BY c.pinned DESC, c.updated_at DESC LIMIT 200
      `).all(userId, projectId, projectId, like, like);
    } else if (projectId) {
      this.ownProject(userId, projectId);
      rows = this.db.prepare(
        'SELECT * FROM conversations WHERE user_id = ? AND project_id = ? ORDER BY pinned DESC, updated_at DESC LIMIT 200',
      ).all(userId, projectId);
    } else {
      rows = this.db.prepare(
        'SELECT * FROM conversations WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC LIMIT 200',
      ).all(userId);
    }
    return rows.map((r) => this.conversationRow(r, this.messagesFor(r.id)));
  }

  ownConversation(userId, conversationId) {
    const row = this.db.prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?')
      .get(conversationId, userId);
    if (!row) throw httpError(404, 'المحادثة دي مش موجودة في حسابك.');
    return row;
  }

  createConversation(userId, body = {}) {
    const title = cleanText(body.title || 'محادثة جديدة', 'عنوان المحادثة', 200) || 'محادثة جديدة';
    let projectId = body.projectId || null;
    if (projectId) this.ownProject(userId, projectId);
    const conversationId = id('cnv');
    const at = nowIso();
    this.db.prepare(
      'INSERT INTO conversations (id, user_id, project_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(conversationId, userId, projectId, title, at, at);
    const messages = Array.isArray(body.messages) ? body.messages.slice(0, 200) : [];
    for (const message of messages) this.addMessage(userId, conversationId, message, { touch: false });
    return { conversation: this.conversationRow(this.ownConversation(userId, conversationId), this.messagesFor(conversationId)) };
  }

  getConversation(userId, conversationId) {
    const row = this.ownConversation(userId, conversationId);
    return { conversation: this.conversationRow(row, this.messagesFor(conversationId)) };
  }

  updateConversation(userId, conversationId, body) {
    const row = this.ownConversation(userId, conversationId);
    const title = body.title === undefined ? row.title
      : cleanText(body.title, 'عنوان المحادثة', 200, { required: true });
    let projectId = row.project_id;
    if (body.projectId !== undefined) {
      projectId = body.projectId || null;
      if (projectId) this.ownProject(userId, projectId);
    }
    let pinned = row.pinned ? 1 : 0;
    if (body.pinned !== undefined) {
      if (typeof body.pinned !== 'boolean') throw httpError(400, 'التثبيت لازم يكون صح أو غلط.');
      pinned = body.pinned ? 1 : 0;
    }
    this.db.prepare('UPDATE conversations SET title = ?, project_id = ?, pinned = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(title, projectId, pinned, nowIso(), conversationId, userId);
    return this.getConversation(userId, conversationId);
  }

  deleteConversation(userId, conversationId) {
    this.ownConversation(userId, conversationId);
    this.db.prepare('DELETE FROM conversations WHERE id = ? AND user_id = ?').run(conversationId, userId);
    return { ok: true };
  }

  addMessage(userId, conversationId, body, { touch = true } = {}) {
    const conversation = this.ownConversation(userId, conversationId);
    const role = String(body.role || '');
    if (!['user', 'assistant'].includes(role)) throw httpError(400, 'نوع الرسالة مش صحيح.');
    const content = cleanText(body.content || '', 'نص الرسالة', 60000, { required: true });
    const messageId = id('msg');
    const at = nowIso();
    this.db.prepare(
      'INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(messageId, conversationId, role, content, at);
    if (touch) {
      const title = conversation.title === 'محادثة جديدة' && role === 'user'
        ? content.replace(/\s+/g, ' ').slice(0, 60)
        : conversation.title;
      this.db.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ? AND user_id = ?')
        .run(title, at, conversationId, userId);
    }
    return { message: { id: messageId, role, content, at } };
  }


  /* ---------------- Reminders ---------------- */
  publicReminder(row) {
    return {
      id: row.id, title: row.title, note: row.note || '', dueAt: row.due_at,
      repeat: row.repeat_rule, status: row.status,
      kind: row.kind === 'daily-summary' ? 'daily-summary' : 'reminder',
      topic: row.topic || '', location: row.location || '',
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  listReminders(userId) {
    return this.db.prepare(
      "SELECT * FROM reminders WHERE user_id = ? ORDER BY status = 'done', due_at ASC LIMIT 200",
    ).all(userId).map((r) => this.publicReminder(r));
  }
  createReminder(userId, body = {}) {
    const kind = String(body.kind || 'reminder');
    if (!['reminder', 'daily-summary'].includes(kind)) throw httpError(400, 'نوع التذكير: تذكير عادي أو ملخص يومي.');
    const topic = cleanText(body.topic || '', 'موضوع الملخص اليومي', 500);
    const location = cleanText(body.location || '', 'مكان الطقس', 120);
    const title = cleanText(body.title || (kind === 'daily-summary' ? 'ملخصي اليومي' : ''), 'عنوان التذكير', 200, { required: true });
    const note = cleanText(body.note || '', 'ملاحظة التذكير', 1000);
    const due = new Date(String(body.dueAt || ''));
    if (Number.isNaN(due.getTime())) throw httpError(400, 'اختار تاريخ ووقت صحيحين للتذكير.');
    const repeat = String(body.repeat || 'none');
    if (!['none', 'daily', 'weekly'].includes(repeat)) throw httpError(400, 'التكرار: مرة واحدة أو كل يوم أو كل أسبوع.');
    const count = this.db.prepare("SELECT COUNT(*) AS n FROM reminders WHERE user_id = ? AND status = 'pending'").get(userId).n;
    if (count >= 200) throw httpError(400, 'وصلت لحد التذكيرات المعلقة (200). خلّص أو امسح تذكير الأول.');
    const reminderId = id('rem'); const at = nowIso();
    this.db.prepare(`INSERT INTO reminders
      (id, user_id, title, note, due_at, repeat_rule, status, kind, topic, location, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`)
      .run(reminderId, userId, title, note, due.toISOString(), repeat, kind, topic, location, at, at);
    return { reminder: this.listReminders(userId).find((r) => r.id === reminderId) };
  }
  ownReminder(userId, reminderId) {
    const row = this.db.prepare('SELECT * FROM reminders WHERE id = ? AND user_id = ?').get(reminderId, userId);
    if (!row) throw httpError(404, 'التذكير ده مش موجود في حسابك.');
    return row;
  }
  completeReminder(userId, reminderId) {
    const row = this.ownReminder(userId, reminderId);
    if (row.repeat_rule === 'none') {
      this.db.prepare("UPDATE reminders SET status = 'done', updated_at = ? WHERE id = ? AND user_id = ?")
        .run(nowIso(), reminderId, userId);
    } else {
      const step = row.repeat_rule === 'daily' ? 24 * 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000;
      let due = new Date(row.due_at).getTime();
      const now = Date.now();
      if (due <= now) due += Math.ceil((now - due + 1) / step) * step;
      this.db.prepare("UPDATE reminders SET due_at = ?, status = 'pending', updated_at = ? WHERE id = ? AND user_id = ?")
        .run(new Date(due).toISOString(), nowIso(), reminderId, userId);
    }
    return { reminder: this.publicReminder(this.ownReminder(userId, reminderId)) };
  }
  deleteReminder(userId, reminderId) {
    this.ownReminder(userId, reminderId);
    this.db.prepare('DELETE FROM reminders WHERE id = ? AND user_id = ?').run(reminderId, userId);
    return { ok: true };
  }

  /* ---------------- Project files (extracted text) ---------------- */
  publicProjectFile(row, { content = false } = {}) {
    const out = {
      id: row.id, projectId: row.project_id, name: row.name, mimeType: row.mime_type,
      chars: row.content.length, createdAt: row.created_at, updatedAt: row.updated_at,
    };
    if (content) out.content = row.content;
    return out;
  }
  listProjectFiles(userId, { projectId = '', query = '' } = {}) {
    if (projectId) this.ownProject(userId, projectId);
    const q = cleanText(query || '', 'كلمة البحث', 200);
    let rows;
    if (q) {
      const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
      rows = this.db.prepare(`SELECT * FROM project_files WHERE user_id = ?
        AND (? = '' OR project_id = ?) AND (name LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')
        ORDER BY updated_at DESC LIMIT 100`).all(userId, projectId, projectId, like, like);
    } else if (projectId) {
      rows = this.db.prepare('SELECT * FROM project_files WHERE user_id = ? AND project_id = ? ORDER BY updated_at DESC LIMIT 100').all(userId, projectId);
    } else {
      rows = this.db.prepare('SELECT * FROM project_files WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100').all(userId);
    }
    return rows.map((r) => this.publicProjectFile(r));
  }
  searchProjectKnowledge(userId, { query = '', projectId = '', limit = 20 } = {}) {
    if (projectId) this.ownProject(userId, projectId);
    const rows = this.db.prepare(`SELECT pf.*, p.name AS project_name
      FROM project_files pf JOIN projects p ON p.id = pf.project_id AND p.user_id = pf.user_id
      WHERE pf.user_id = ? AND (? = '' OR pf.project_id = ?)
      ORDER BY pf.updated_at DESC LIMIT 100`).all(userId, projectId, projectId);
    const files = rows.map((row) => ({
      id: row.id, projectId: row.project_id, projectName: row.project_name,
      name: row.name, content: row.content, updatedAt: row.updated_at,
    }));
    return {
      query: String(query || '').trim().slice(0, 200),
      method: 'local-tfidf',
      results: rankProjectFiles(files, query, { limit }),
      note: 'الترتيب محلي بسيط (TF-IDF) فوق نصوص ملفات مشروعك المحفوظة بس، ومش بحث ويب ولا فهم كامل للمعنى.',
    };
  }
  createProjectFile(userId, body = {}) {
    const projectId = String(body.projectId || '');
    if (!projectId) throw httpError(400, 'اختار مشروعًا للملف الأول.');
    this.ownProject(userId, projectId);
    const name = cleanText(body.name || '', 'اسم الملف', 200, { required: true });
    const mimeType = cleanText(body.mimeType || 'text/plain', 'نوع الملف', 100) || 'text/plain';
    const content = cleanText(body.content || '', 'نص الملف المستخرج', 100000, { required: true });
    const totals = this.db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(content)),0) AS chars FROM project_files WHERE user_id = ?').get(userId);
    if (totals.n >= 100) throw httpError(400, 'وصلت لحد ملفات المشاريع (100 ملف). امسح ملف الأول.');
    if (totals.chars + content.length > 2000000) throw httpError(400, 'وصلت لحد نصوص ملفات المشاريع (مليونين حرف). امسح ملف الأول.');
    const fileId = id('pfile'); const at = nowIso();
    this.db.prepare(`INSERT INTO project_files
      (id, user_id, project_id, name, mime_type, content, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(fileId, userId, projectId, name, mimeType, content, at, at);
    return { file: this.publicProjectFile(this.ownProjectFile(userId, fileId)) };
  }
  ownProjectFile(userId, fileId) {
    const row = this.db.prepare('SELECT * FROM project_files WHERE id = ? AND user_id = ?').get(fileId, userId);
    if (!row) throw httpError(404, 'الملف ده مش موجود في حسابك.');
    return row;
  }
  getProjectFile(userId, fileId) {
    return { file: this.publicProjectFile(this.ownProjectFile(userId, fileId), { content: true }) };
  }
  deleteProjectFile(userId, fileId) {
    this.ownProjectFile(userId, fileId);
    this.db.prepare('DELETE FROM project_files WHERE id = ? AND user_id = ?').run(fileId, userId);
    return { ok: true };
  }
  projectFileContext(userId, fileIds) {
    if (!Array.isArray(fileIds)) return '';
    const parts = [];
    let total = 0;
    for (const fileId of fileIds.slice(0, 3)) {
      const row = this.ownProjectFile(userId, String(fileId));
      const text = row.content.slice(0, 12000);
      if (total + text.length > 24000) break;
      total += text.length;
      parts.push(`ملف مشروع: ${row.name}\n${text}`);
    }
    return parts.join('\n\n---\n\n');
  }

  /* ---------------- Background jobs ---------------- */
  publicJob(row, { result = false } = {}) {
    const out = {
      id: row.id, kind: row.kind, title: row.title, status: row.status,
      progress: row.progress || '', error: row.error || '',
      createdAt: row.created_at, updatedAt: row.updated_at, finishedAt: row.finished_at || null,
    };
    if (result && row.result_json) {
      try { out.result = JSON.parse(row.result_json); } catch { out.result = null; }
    }
    return out;
  }
  createJob(userId, { kind, title }) {
    const active = this.db.prepare(
      "SELECT COUNT(*) AS n FROM background_jobs WHERE user_id = ? AND status IN ('queued','running')",
    ).get(userId).n;
    if (active >= 3) throw httpError(400, 'عندك 3 مهام شغالة أو مستنية في الخلفية. استنى واحدة تخلص أو ألغي واحدة الأول.');
    const jobId = id('job'); const at = nowIso();
    this.db.prepare(`INSERT INTO background_jobs
      (id, user_id, kind, title, status, progress, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'queued', 'مستنية في الطابور', ?, ?)`)
      .run(jobId, userId, kind, String(title || 'مهمة في الخلفية').slice(0, 200), at, at);
    // Keep only the latest 20 finished jobs per user.
    this.db.prepare(`DELETE FROM background_jobs WHERE user_id = ? AND status IN ('done','failed','cancelled')
      AND id NOT IN (SELECT id FROM background_jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT 20)`)
      .run(userId, userId);
    return { job: this.publicJob(this.ownJob(userId, jobId)) };
  }
  ownJob(userId, jobId) {
    const row = this.db.prepare('SELECT * FROM background_jobs WHERE id = ? AND user_id = ?').get(jobId, userId);
    if (!row) throw httpError(404, 'المهمة دي مش موجودة في حسابك.');
    return row;
  }
  listJobs(userId) {
    return this.db.prepare(
      'SELECT * FROM background_jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT 30',
    ).all(userId).map((r) => this.publicJob(r));
  }
  getJob(userId, jobId) {
    return { job: this.publicJob(this.ownJob(userId, jobId), { result: true }) };
  }
  updateJob(jobId, { status, progress = '', result = null, error = '' }) {
    const at = nowIso();
    const finished = ['done', 'failed', 'cancelled'].includes(status) ? at : null;
    this.db.prepare(`UPDATE background_jobs SET status = ?, progress = ?,
      result_json = ?, error = ?, updated_at = ?, finished_at = ? WHERE id = ?`)
      .run(status, String(progress || '').slice(0, 300),
        result === null ? null : JSON.stringify(result).slice(0, 500000),
        String(error || '').slice(0, 1000), at, finished, jobId);
  }
  cancelJob(userId, jobId) {
    const row = this.ownJob(userId, jobId);
    if (['done', 'failed', 'cancelled'].includes(row.status)) {
      return { job: this.publicJob(row), message: 'المهمة دي خلصت أو وقفت قبل كده.' };
    }
    this.updateJob(jobId, { status: 'cancelled', progress: 'اتلغت بطلبك' });
    return { job: this.publicJob(this.ownJob(userId, jobId)), message: 'المهمة اتلغت.' };
  }
  failInterruptedJobs() {
    this.db.prepare(`UPDATE background_jobs SET status = 'failed',
      progress = 'وقفت بسبب إعادة تشغيل الخادم',
      error = 'الخادم اتعاد تشغيله قبل ما المهمة تخلص، ومش بنحفظ مفاتيحك عشان نكملها لوحدنا. شغّلها تاني لو محتاجها.',
      updated_at = ?, finished_at = ? WHERE status IN ('queued','running')`)
      .run(nowIso(), nowIso());
  }

  /* ---------------- Export / delete ---------------- */
  exportUser(userId) {
    const row = this.userById(userId);
    return {
      exportedAt: nowIso(),
      service: 'khadimi',
      user: this.publicUser(row),
      projects: this.listProjects(userId),
      memories: this.listMemories(userId),
      conversations: this.listConversations(userId),
      reminders: this.listReminders(userId),
      projectFiles: this.listProjectFiles(userId).map((f) => this.getProjectFile(userId, f.id).file),
      note: 'المفتاح المحفوظ وكلمات السر والكود الشخصي لا تُصدَّر أبدًا، حتى مشفرة.',
    };
  }

  deleteAccount(userId, { password, confirm, emailConfirm }) {
    const row = this.userById(userId);
    if (confirm !== true) throw httpError(400, 'علّم على تأكيد الحذف الأول. الحذف نهائي ومفيش رجوع.');
    if (row.has_password === 0) {
      // Google-only account: no Khadimi password exists, so the owner types
      // their own email to confirm (session + CSRF already required).
      if (String(emailConfirm || '').trim().toLowerCase() !== row.email.toLowerCase()) {
        throw httpError(401, 'اكتب بريد حسابك صح عشان تأكد المسح. الحساب ما اتمسحش.');
      }
    } else if (!verifySecret(String(password || ''), row.password_hash)) {
      throw httpError(401, 'كلمة السر مش صح. الحساب ما اتمسحش.');
    }
    this.db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    return { ok: true, message: 'حسابك وبياناته اتمسحوا نهائيًا من الخادم ده.' };
  }
}
