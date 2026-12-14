// Khadimi 1.3.0 — simple mobile-first chat UI: clean first screen,
// quick-access bar, clear install path, typing state. Static UI checks
// plus health version; no network, keys, or accounts.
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

test('1.3.0 first screen: welcome, guest first, clear install button', () => {
  assert.match(html, /نسخة 1\.3\.0/);
  assert.match(html, /id="welcomeInstallBtn"[^>]*>📲 ثبّت خادمي على موبايلك</);
  assert.match(html, /id="guestStartBtn" class="btn primary full big-btn"[^>]*>ابدأ كزائر على طول</);
  assert.match(html, /id="googleLoginBtn"/);
  assert.match(html, /class="welcome-icon"/);
});

test('1.3.0 quick-access bar reaches chats, projects, search, tools, settings', () => {
  for (const id of ['quickNewChatBtn', 'quickChatsBtn', 'quickSearchBtn', 'quickToolsBtn', 'quickPromptsBtn', 'quickInstallBtn', 'quickSettingsBtn']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
    assert.match(app, new RegExp(`'${id}'`), `${id} wired`);
  }
  assert.match(html, /id="sidebarBackdrop"/);
  assert.match(html, /id="sidebarCloseBtn"/);
  assert.match(app, /function openSidebar\(focusSearch = false\)/);
  assert.match(app, /function closeSidebar\(\)/);
});

test('1.3.0 tools and prompt library start tucked away, one tap to open', () => {
  assert.match(html, /id="toolsSection" class="tools card hidden"/);
  assert.match(html, /id="promptLibrary" class="suggestions card hidden"/);
  assert.match(app, /function showTools\(\)/);
  // Starter chips that target a tool must reveal the tools section.
  assert.match(app, /chip\.dataset\.toolTarget\) \{\s+showTools\(\);/);
});

test('1.3.0 composer: big writing area, files/record/send, auto-grow', () => {
  assert.match(html, /id="fileInput"/);
  assert.match(html, /id="recordBtn"[^>]*aria-label="سجّل ريكورد بصوتك"/);
  assert.match(html, /id="sendBtn"[^>]*aria-label="إرسال الرسالة"/);
  assert.match(html, /placeholder="اكتب هنا… أو سجّل ريكورد 🎙"/);
  assert.match(app, /input\.style\.height = `\$\{Math\.min\(input\.scrollHeight, 160\)\}px`/);
  assert.match(css, /\.composer-bar textarea\{[^}]*border-radius:20px/);
});

test('1.3.0 loading and error states are simple Arabic', () => {
  assert.match(app, /function showTyping\(\)/);
  assert.match(app, /خادمي بيجهّز الرد…/);
  assert.match(app, /hideTyping\(\);/);
  assert.match(app, /معلش، الرد ما وصلش/);
  assert.match(css, /@keyframes khadimi-blink/);
  // Suggestions clear away once the conversation starts.
  assert.match(css, /body\.has-messages #suggestions\{display:none\}/);
  assert.match(app, /classList\.toggle\('has-messages'/);
});

test('1.3.0 install flow is shared and honest', () => {
  assert.match(app, /async function installApp\(\)/);
  assert.match(app, /\['installBtn', 'welcomeInstallBtn', 'quickInstallBtn'\]/);
  assert.match(app, /beforeinstallprompt/);
  assert.match(app, /إضافة إلى الشاشة الرئيسية/);
  assert.match(app, /display-mode: standalone/);
});

test('1.3.0 health reports version 1.3.0', async () => {
  const server = createServer({ dbPath: ':memory:' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.version, '1.3.0');
    assert.equal(data.accounts.guestMode, true);
  } finally {
    server.close();
  }
});
