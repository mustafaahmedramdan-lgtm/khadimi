// Khadimi 1.3.0 behaviours kept in 1.4.0: tucked-away tools, typing
// state, honest install flow, sidebar drawer. Static UI checks only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');

test('tools and prompt library start tucked away, opened from المزيد', () => {
  assert.match(html, /id="toolsSection" class="tools card hidden"/);
  assert.match(html, /id="promptLibrary" class="suggestions card hidden"/);
  assert.match(app, /function showTools\(\)/);
  assert.match(app, /chip\.dataset\.toolTarget\) \{\s+showTools\(\);/);
  assert.match(app, /'moreToolsBtn'/);
  assert.match(app, /'morePromptsBtn'/);
});

test('chats drawer opens and closes cleanly', () => {
  assert.match(html, /id="sidebarBackdrop"/);
  assert.match(html, /id="sidebarCloseBtn"/);
  assert.match(app, /function openSidebar\(focusSearch = false\)/);
  assert.match(app, /function closeSidebar\(\)/);
});

test('loading and error states are simple Arabic', () => {
  assert.match(app, /function showTyping\(\)/);
  assert.match(app, /خادمي بيجهّز الرد…/);
  assert.match(app, /hideTyping\(\);/);
  assert.match(app, /معلش، الرد ما وصلش/);
  assert.match(css, /@keyframes khadimi-blink/);
  assert.match(css, /body\.has-messages #suggestions\{display:none\}/);
  assert.match(app, /classList\.toggle\('has-messages'/);
});

test('install flow is shared and honest', () => {
  assert.match(app, /async function installApp\(\)/);
  assert.match(app, /\['installBtn', 'welcomeInstallBtn'\]/);
  assert.match(app, /beforeinstallprompt/);
  assert.match(app, /إضافة إلى الشاشة الرئيسية/);
  assert.match(app, /display-mode: standalone/);
});
