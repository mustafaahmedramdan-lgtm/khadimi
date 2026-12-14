// Khadimi 1.4.0 — radical simplification: one clean chat screen,
// easy BYOK model switching, everything else in one المزيد menu.
// Static UI checks plus health version; no network, keys, or accounts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../server.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');

test('1.4.0 topbar is only chats, brand, model switch, المزيد', () => {
  const topbar = html.slice(html.indexOf('<header class="topbar">'), html.indexOf('</header>'));
  for (const id of ['menuBtn', 'modelSwitch', 'moreBtn']) {
    assert.match(topbar, new RegExp(`id="${id}"`), id);
  }
  assert.match(topbar, /<strong>خادمي<\/strong>/);
  assert.doesNotMatch(topbar, /settingsBtn|accountBtn|installBtn|easyModeBtn|wizardShowBtn|modeBadge/);
  assert.doesNotMatch(html, /quickbar|quickNewChatBtn|quickToolsBtn|composer-extra-actions/);
});

test('1.4.0 model switching is clear, saved, and honest about missing keys', () => {
  assert.match(html, /id="modelSwitch" aria-label="بدّل النموذج"/);
  assert.match(html, /id="modelKeyHint"/);
  assert.match(app, /function renderModelSwitch\(\)/);
  assert.match(app, /جاهز بمفتاحك/);
  assert.match(app, /محتاج مفتاحك الشخصي/);
  assert.match(app, /مفيش نماذج مدمجة مجانية هنا/);
  assert.match(app, /async function switchModel\(provider, model\)/);
  assert.match(app, /localStorage\.setItem\(LS_SETTINGS, JSON\.stringify\(\{\s+\.\.\.savedUiSettings\(\), provider, model, fallbackProvider, fallbackModel,/);
  // Account users get the choice saved on their account too.
  assert.match(app, /api\('\/api\/account\/profile', \{\s+provider, model,/);
  // Switching to the fallback provider swaps instead of losing it.
  assert.match(app, /if \(fallbackProvider === provider\) \{\s+fallbackProvider = cfg\.provider;/);
});

test('1.4.0 session keys are per provider, never sent to another provider', () => {
  assert.match(app, /const SS_KEYS = 'khadimi\.apiKeys\.session\.v1'/);
  assert.match(app, /function getSessionKey\(provider\)/);
  assert.match(app, /function setSessionKey\(provider, key\)/);
  assert.match(app, /function hasProviderKey\(provider\)/);
  assert.match(app, /return getSessionKey\(providerId\);/);
  assert.match(app, /apiKey: getSessionKey\(cfg\.fallbackProvider\)/);
  // No remaining direct reads of the legacy single-key slots outside migration.
  const legacyReads = app.match(/sessionStorage\.getItem\(SS_(FALLBACK_)?KEY\)/g) || [];
  assert.equal(legacyReads.length, 2, 'only the migration reads legacy slots');
});

test('1.4.0 everything advanced lives in one المزيد menu', () => {
  const more = html.slice(html.indexOf('id="moreDialog"'), html.indexOf('id="settingsDialog"'));
  for (const id of [
    'moreNewChatBtn', 'moreToolsBtn', 'morePromptsBtn', 'compareBtn',
    'reviewBtn', 'wizardShowBtn', 'settingsBtn', 'accountBtn',
    'easyModeBtn', 'installBtn',
  ]) assert.match(more, new RegExp(`id="${id}"`), id);
  assert.match(app, /function closeMore\(\)/);
  // Wizard never clutters the main screen on load.
  assert.match(html, /id="wizard" class="card wizard hidden"/);
  assert.match(app, /\$\('wizard'\)\.classList\.add\('hidden'\);/);
});

test('1.4.0 welcome is guest/google only and hides chat clutter', () => {
  const welcome = html.slice(html.indexOf('id="welcome"'), html.indexOf('id="wizard"'));
  assert.match(welcome, /id="guestStartBtn"[^>]*>ابدأ كزائر على طول</);
  assert.match(welcome, /id="googleLoginBtn"/);
  assert.match(welcome, /id="welcomeInstallBtn" class="text-btn"/);
  assert.doesNotMatch(welcome, /big-btn" type="button">📲/);
  assert.match(app, /document\.body\.classList\.toggle\('welcome-open', showWelcome\)/);
  assert.match(css, /body\.welcome-open #composer/);
});

test('1.4.0 at most four starter suggestions, gone once chatting', () => {
  const section = html.slice(html.indexOf('id="suggestions"'), html.indexOf('id="promptLibrary"'));
  const chips = section.match(/class="chip"/g) || [];
  assert.ok(chips.length <= 4, `expected <=4 chips, got ${chips.length}`);
  assert.match(css, /body\.has-messages #suggestions\{display:none\}/);
});

test('1.4.0 composer is one bar: attach, write, mic becomes send', () => {
  const composer = html.slice(html.indexOf('id="composer"'), html.indexOf('</main>'));
  for (const id of ['fileInput', 'messageInput', 'recordBtn', 'sendBtn']) {
    assert.match(composer, new RegExp(`id="${id}"`), id);
  }
  assert.match(composer, /placeholder="اكتب رسالة…"/);
  assert.doesNotMatch(composer, /compareBtn|reviewBtn|composer-hint/);
  assert.match(app, /\$\('sendBtn'\)\.classList\.toggle\('hidden', !ready \|\| recording\)/);
  assert.match(app, /\$\('recordBtn'\)\.classList\.toggle\('hidden', ready && !recording\)/);
  assert.match(css, /\.composer-round-btn\{[^}]*border-radius:50%/);
});

test('1.4.0 health reports version 1.4.0', async () => {
  const server = createServer({ dbPath: ':memory:' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.version, '1.4.0');
    assert.equal(data.accounts.guestMode, true);
  } finally {
    server.close();
  }
});
