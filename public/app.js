'use strict';

const $ = (id) => document.getElementById(id);
const LS_CHATS = 'arabic-agent.chats.v1';
const LS_PROFILE = 'arabic-agent.profile.v1';
const LS_SETTINGS = 'arabic-agent.settings.v1'; // provider+model only, never key
const SS_KEY = 'arabic-agent.apiKey.session'; // legacy single key, migrated below
const SS_FALLBACK_KEY = 'arabic-agent.fallbackApiKey.session'; // legacy
const SS_KEYS = 'khadimi.apiKeys.session.v1'; // {provider: key} in this browser session only
const LS_DRAFTS = 'khadimi.drafts.v1';
const LS_GUEST_STARTED = 'khadimi.guestStarted.v1';

/* Strongest model known to be on each provider's official free route at
 * setup time; availability changes, and the user can edit the model. */
const MODEL_DEFAULTS = {
  gemini: ['gemini-2.5-pro', 'gemini-2.5-flash'],
  groq: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
  mistral: ['mistral-large-latest', 'mistral-small-latest'],
  openrouter: ['meta-llama/llama-3.3-70b-instruct:free', 'openrouter/free'],
  together: ['meta-llama/Llama-3.3-70B-Instruct-Turbo'],
};
const PROVIDER_LABELS = {
  gemini: 'Gemini', groq: 'Groq', mistral: 'Mistral',
  openrouter: 'OpenRouter', together: 'Together',
};
function sessionKeys() {
  let map = {};
  try { map = JSON.parse(sessionStorage.getItem(SS_KEYS) || '{}') || {}; } catch { map = {}; }
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}'); } catch {}
  const legacy = sessionStorage.getItem(SS_KEY);
  if (legacy && !map[saved.provider || 'gemini']) map[saved.provider || 'gemini'] = legacy;
  const legacyFallback = sessionStorage.getItem(SS_FALLBACK_KEY);
  if (legacyFallback && saved.fallbackProvider && !map[saved.fallbackProvider]) {
    map[saved.fallbackProvider] = legacyFallback;
  }
  if (legacy || legacyFallback) {
    sessionStorage.setItem(SS_KEYS, JSON.stringify(map));
    sessionStorage.removeItem(SS_KEY);
    sessionStorage.removeItem(SS_FALLBACK_KEY);
  }
  return map;
}
function getSessionKey(provider) {
  return sessionKeys()[provider || settings().provider] || '';
}
function setSessionKey(provider, key) {
  if (!provider) return;
  const map = sessionKeys();
  if (key) map[provider] = key; else delete map[provider];
  sessionStorage.setItem(SS_KEYS, JSON.stringify(map));
}
function hasProviderKey(provider) {
  if (hasServerProvider(provider)) return true;
  if (getSessionKey(provider)) return true;
  const u = account.user;
  if (!u) return false;
  return Boolean(
    (u.hasSavedKey && u.savedKeyProvider === provider)
    || (u.hasSavedFallbackKey && u.fallbackProvider === provider),
  );
}
/* 1.5.0 personal mode: provider keys live on the server (ids only here,
 * never values), so the chat shows no key/API talk at all. */
function personalMode() { return Boolean(account.serverProviders?.length); }
function hasServerProvider(provider) { return Boolean(account.serverProviders?.includes(provider)); }
function applyPersonalMode() {
  const personal = personalMode();
  document.body.classList.toggle('personal-mode', personal);
  $('wizardShowBtn')?.classList.toggle('hidden', personal);
  const settingsBtn = $('settingsBtn');
  if (settingsBtn) settingsBtn.textContent = personal ? '⚙️ الإعدادات' : '⚙️ الإعدادات والموديل والمفتاح';
  const title = $('settingsTitle');
  if (title) title.textContent = personal ? 'الإعدادات' : 'الإعدادات ومفتاحك الشخصي (BYOK)';
  renderModelSwitch();
}
const TOOL_HINTS = {
  academic: 'بحث متوازٍ من OpenAlex وCrossref وarXiv وPubMed وSemantic Scholar، مع روابط وإزالة تكرار. قد تفشل بعض المصادر فتظهر كخطأ صريح.',
  web: 'بحث ويب محدود وصريح الحدود: DuckDuckGo Instant Answer وWikipedia، وBrave/Google فقط إن وُجدت مفاتيحهما في بيئة الخادم.',
  read: 'استخراج نص من رابط عام. الروابط المحلية والخاصة مرفوضة، وحماية Cloudflare تُعلن ولا تُتجاوز.',
  code: 'تنفيذ عبر Wandbox العام ضمن حدوده (Piston العام أصبح whitelist فقط). النتيجة تعرض اللغة والمترجم وstdout وstderr ورمز الخروج.',
  github: 'قراءة مستودع GitHub عام: بيانات وشجرة ملفات وREADME وissues.',
  task: 'مهمة متعددة الخطوات: خطة ظاهرة، تنفيذ متسلسل، سجل وحالة كل خطوة، تحقق، ونتيجة نهائية بمصادرها. بلا مفتاح لا توليف مخترع.',
  ghwrite: 'كتابة GitHub مضبوطة: dry-run افتراضي للمعاينة، وكتابة حقيقية فقط بتوكن خادم وقائمة سماح وتأكيد صريح لكل عملية.',
  media: 'صور وصوت وفيديو بمفتاحك الشخصي: تحليل صورة وقراءة نصها، رسم صورة، تفريغ صوت، ولقطات فيديو. الوسائط مش بتتحفظ على خادم خادمي.',
  translate: 'ترجمة عربي وإنجليزي: مجانية محدودة من MyMemory أو بمفتاحك الشخصي لجودة أحسن غالبًا.',
  sources: 'قرآن وتفسير وحديث من مصادر رسمية بروابطها، وشرح نص فصيح قديم بالمصري البسيط. اللي مش متاح هنقوله صراحة.',
  quick: 'حاسبة وتحويل وحدات وعدّ كلمات وعمل كلمة سر قوية، كلها على جهازك بس ومن غير مفتاح.',
  data: 'تحليل CSV/XLSX محليًا بإحصاءات ورسم SVG آمن، من غير موديل ومن غير حساب صيغ XLSX.',
};

let chats = loadChats();
let activeId = chats[0]?.id || null;
let activeTool = 'academic';
let pendingAttachment = null; // {name, text} | {name, image:true}
let lastTask = null;
let account = { user: null, csrfToken: null, resetEnabled: false, encryptedKeyStorageEnabled: false, googleEnabled: false, serverProviders: [] };
let projects = [];
let memories = [];
let reminders = [];
let projectFiles = [];
let selectedProjectFileIds = [];
const notifiedReminders = new Set();
let backgroundJobs = [];
const notifiedJobs = new Set();
let streamController = null;
let lastChartSvg = '';
let syncQueue = Promise.resolve();

function loadChats() {
  try {
    const parsed = JSON.parse(localStorage.getItem(LS_CHATS) || '[]');
    return Array.isArray(parsed) ? parsed.filter((c) => c && c.id && Array.isArray(c.messages)) : [];
  } catch { return []; }
}
function saveChats() {
  if (account.user) return; // server chats live in the account, not localStorage
  try { localStorage.setItem(LS_CHATS, JSON.stringify(chats)); }
  catch { alert('تعذر الحفظ في متصفحك (ربما امتلأت المساحة). صدّر المحادثة ثم احذف القديم.'); }
}
function sortChats() {
  chats.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))
    || String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
}
function activeChat() { return chats.find((c) => c.id === activeId) || null; }
async function newChat() {
  if (account.user) {
    try {
      const projectId = $('projectFilter').value || null;
      const data = await api('/api/conversations', { title: 'محادثة جديدة', projectId });
      const chat = { ...data.conversation, serverId: data.conversation.id };
      chats.unshift(chat);
      activeId = chat.id;
      render();
    } catch (e) { alert(e.message); }
  } else {
    const chat = { id: `c-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`, title: 'محادثة جديدة', createdAt: new Date().toISOString(), messages: [] };
    chats.unshift(chat);
    activeId = chat.id;
    saveChats(); render();
  }
  closeSidebar();
  $('messageInput').focus();
}
function ensureChat() { if (!activeChat()) newChat(); return activeChat(); }

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* Safe markdown-lite: escape first, then a small set of transforms. */
function renderMarkdown(text) {
  const blocks = String(text ?? '').split(/```/);
  return blocks.map((block, i) => {
    if (i % 2 === 1) {
      const nl = block.indexOf('\n');
      const code = nl >= 0 ? block.slice(nl + 1) : block;
      return `<pre><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`;
    }
    return block.split(/\n{2,}/).map((para) => {
      const lines = para.split('\n').filter((l) => l.trim() !== '');
      if (!lines.length) return '';
      if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
        return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-*]\s+/, ''))}</li>`).join('')}</ul>`;
      }
      return lines.map((l) => {
        if (/^###\s+/.test(l)) return `<h3>${inline(l.replace(/^###\s+/, ''))}</h3>`;
        if (/^##\s+/.test(l)) return `<h2>${inline(l.replace(/^##\s+/, ''))}</h2>`;
        if (/^\s*[-*]\s+/.test(l)) return `<ul><li>${inline(l.replace(/^\s*[-*]\s+/, ''))}</li></ul>`;
        return `<p>${inline(l)}</p>`;
      }).join('');
    }).join('');
  }).join('');
}
function inline(s) {
  let out = escapeHtml(s);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(https?:\/\/[^\s<]+)/g, (m) => {
    const clean = m.replace(/[).,،؛]+$/, '');
    const suffix = m.slice(clean.length);
    return `<a href="${clean}" target="_blank" rel="noopener noreferrer">${clean}</a>${suffix}`;
  });
  return out;
}

function render() {
  renderChatList();
  renderMessages();
  updateModeBadge();
  if (document.getElementById('projectFilter')) renderProjectOptions();
}
function renderChatList() {
  const q = $('searchChats').value.trim().toLowerCase();
  const list = $('chatList');
  list.innerHTML = '';
  const visible = chats.filter((c) => !q
    || c.title.toLowerCase().includes(q)
    || c.messages.some((m) => m.content.toLowerCase().includes(q)));
  if (!visible.length) {
    const li = document.createElement('li');
    li.className = 'hint';
    li.textContent = chats.length ? 'لا نتائج مطابقة.' : 'لا محادثات بعد.';
    list.appendChild(li);
    return;
  }
  sortChats();
  for (const chat of visible) {
    const li = document.createElement('li');
    li.className = 'chat-item';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `chat-open ${chat.id === activeId ? 'active' : ''}`;
    btn.textContent = `${chat.pinned ? '📌 ' : ''}${chat.title}`;
    const small = document.createElement('small');
    small.textContent = `${chat.messages.length} رسالة · ${new Date(chat.createdAt).toLocaleString('ar-EG')}`;
    btn.appendChild(small);
    btn.addEventListener('click', () => {
      saveDraft();
      activeId = chat.id;
      $('sidebar').classList.remove('open');
      render();
      restoreDraft();
    });
    const pinBtn = document.createElement('button');
    pinBtn.type = 'button';
    pinBtn.className = 'chat-mini-btn';
    pinBtn.textContent = chat.pinned ? '📍' : '📌';
    pinBtn.title = chat.pinned ? 'شيل التثبيت' : 'ثبّت المحادثة فوق';
    pinBtn.setAttribute('aria-label', pinBtn.title);
    pinBtn.addEventListener('click', () => togglePinChat(chat));
    const renameBtn = document.createElement('button');
    renameBtn.type = 'button';
    renameBtn.className = 'chat-mini-btn';
    renameBtn.textContent = '✏️';
    renameBtn.title = 'غيّر اسم المحادثة';
    renameBtn.setAttribute('aria-label', renameBtn.title);
    renameBtn.addEventListener('click', () => renameChat(chat));
    li.append(btn, pinBtn, renameBtn);
    list.appendChild(li);
  }
}
async function togglePinChat(chat) {
  const pinned = !chat.pinned;
  try {
    if (account.user && chat.serverId) {
      const data = await api(`/api/conversations/${encodeURIComponent(chat.serverId)}`, { pinned }, 'PATCH');
      Object.assign(chat, data.conversation, { serverId: chat.serverId });
    } else {
      chat.pinned = pinned;
      saveChats();
    }
    sortChats(); render();
  } catch (e) { alert(e.message); }
}
async function renameChat(chat) {
  const title = prompt('اكتب اسم جديد للمحادثة:', chat.title);
  if (title === null) return;
  const clean = title.trim().slice(0, 200);
  if (!clean) { alert('الاسم فاضي. اكتب اسم وبعدين دوس موافق.'); return; }
  try {
    if (account.user && chat.serverId) {
      const data = await api(`/api/conversations/${encodeURIComponent(chat.serverId)}`, { title: clean }, 'PATCH');
      Object.assign(chat, data.conversation, { serverId: chat.serverId });
    } else {
      chat.title = clean;
      saveChats();
    }
    render();
  } catch (e) { alert(e.message); }
}
function loadDrafts() {
  try {
    const parsed = JSON.parse(localStorage.getItem(LS_DRAFTS) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}
function saveDraft() {
  const chat = activeChat();
  const input = $('messageInput');
  if (!chat || !input) return;
  const drafts = loadDrafts();
  if (input.value) drafts[chat.id] = input.value.slice(0, 12000);
  else delete drafts[chat.id];
  try { localStorage.setItem(LS_DRAFTS, JSON.stringify(drafts)); } catch {}
}
function restoreDraft() {
  const chat = activeChat();
  const input = $('messageInput');
  if (!input) return;
  input.value = chat ? (loadDrafts()[chat.id] || '') : '';
  updateComposerReady();
}
function clearDraft(chatId) {
  const drafts = loadDrafts();
  delete drafts[chatId];
  try { localStorage.setItem(LS_DRAFTS, JSON.stringify(drafts)); } catch {}
}
async function copyText(text, button) {
  try {
    await navigator.clipboard.writeText(text);
    if (button) {
      const old = button.textContent;
      button.textContent = 'اتنسخ ✓';
      setTimeout(() => { button.textContent = old; }, 1500);
    }
  } catch { alert('المتصفح ما عرفش ينسخ. حدّد النص بنفسك وانسخه.'); }
}
function renderMessages() {
  const box = $('messages');
  document.body.classList.toggle('has-messages', Boolean(activeChat()?.messages?.length));
  box.innerHTML = '';
  const chat = activeChat();
  if (!chat || !chat.messages.length) {
    const div = document.createElement('div');
    div.className = 'empty';
    div.innerHTML = '<strong>أهلًا بيك، أنا خادمي.</strong><p>اكتب أو سجّل ريكورد تحت على طول.</p>';
    box.appendChild(div);
    return;
  }
  chat.messages.forEach((m, idx) => {
    const article = document.createElement('article');
    article.className = `msg ${m.role}`;
    const meta = document.createElement('div');
    meta.className = 'meta';
    const who = document.createElement('span');
    who.textContent = m.role === 'user' ? 'أنت' : 'خادمي';
    meta.appendChild(who);
    const actions = document.createElement('span');
    actions.className = 'msg-actions';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn secondary';
    copyBtn.textContent = 'نسخ';
    copyBtn.addEventListener('click', () => copyText(m.content, copyBtn));
    actions.appendChild(copyBtn);
    if (navigator.share) {
      const shareBtn = document.createElement('button');
      shareBtn.type = 'button';
      shareBtn.className = 'btn secondary';
      shareBtn.textContent = 'مشاركة';
      shareBtn.addEventListener('click', () => {
        navigator.share({ title: 'خادمي', text: m.content }).catch(() => {});
      });
      actions.appendChild(shareBtn);
    }
    if (m.role === 'assistant') {
      const isLastAssistant = idx === chat.messages.map((x) => x.role).lastIndexOf('assistant');
      if (isLastAssistant) {
        const review = document.createElement('button');
        review.type = 'button';
        review.className = 'btn secondary';
        review.textContent = 'راجع الرد';
        review.addEventListener('click', () => reviewLatestReply());
        actions.appendChild(review);
      }
      const speak = document.createElement('button');
      speak.type = 'button';
      speak.className = 'btn secondary';
      speak.textContent = '🔊 نطق';
      speak.addEventListener('click', () => speakText(m.content));
      actions.appendChild(speak);
    }
    meta.appendChild(actions);
    const body = document.createElement('div');
    body.innerHTML = renderMarkdown(m.content);
    article.append(meta, body);
    if (m.role === 'assistant') article.appendChild(messageFooter(m, chat, idx));
    box.appendChild(article);
    void idx;
  });
  box.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'end' });
}
function speakText(text) {
  if (!('speechSynthesis' in window)) { alert('المتصفح ده مش بيدعم قراءة النص بصوت. جرّب متصفح تاني.'); return; }
  speechSynthesis.cancel();
  const clean = String(text).replace(/[#*`>]/g, '').replace(/https?:\/\/\S+/g, 'رابط').slice(0, 4000);
  const utter = new SpeechSynthesisUtterance(clean);
  utter.lang = /[\u0600-\u06FF]/.test(clean) ? 'ar-EG' : 'en-US';
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}'); } catch {}
  const voices = speechSynthesis.getVoices();
  const chosen = voices.find((v) => v.voiceURI === saved.voiceURI)
    || voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(utter.lang.slice(0, 2)));
  if (chosen) utter.voice = chosen;
  utter.rate = Math.min(1.6, Math.max(0.6, Number(saved.voiceRate) || 1));
  speechSynthesis.speak(utter);
}

function extractLinks(text) {
  const urls = String(text || '').match(/https?:\/\/[^\s<>"')\]]+/gi) || [];
  return [...new Set(urls.map((u) => u.replace(/[.,،؛:]+$/, '')))].slice(0, 12)
    .map((url) => { try { return { title: new URL(url).hostname, url, source: new URL(url).hostname }; } catch { return null; } })
    .filter(Boolean);
}
function localFollowUps(question, reply) {
  const text = `${question || ''}\n${reply || ''}`.toLowerCase();
  const out = [];
  if (/مصدر|بحث|دراسة|خبر|سعر/.test(text)) out.push({ label: 'هات المصادر', prompt: 'هات لي المصادر والروابط اللي اعتمدت عليها، وعلّم أي معلومة مش موثقة بمصدر.' });
  if (/كود|برمج|خطأ/.test(text)) out.push({ label: 'مثال عملي', prompt: 'ادّيني مثال عملي صغير أجرّبه بنفسي خطوة خطوة.' });
  if (/خطة|مشروع|شغل|سفر|ميزانية/.test(text)) out.push({ label: 'حوّلها لخطوات', prompt: 'حوّل الكلام ده لخطة خطوات بأولويات ووقت تقريبي.' });
  out.push(
    { label: 'لخّص في نقاط', prompt: 'لخّص ردك اللي فات في نقاط قصيرة وواضحة.' },
    { label: 'بسّط أكتر', prompt: 'اشرح نفس الكلام بالمصري البسيط قوي، كأني أول مرة أسمعه.' },
    { label: 'كمّل بتفاصيل', prompt: 'كمّل بتفاصيل أكتر وأمثلة، مع الحفاظ على التنظيم.' },
  );
  return out.slice(0, 4);
}
function messageFooter(message, chat, idx) {
  const footer = document.createElement('div');
  footer.className = 'msg-footer';
  const sources = Array.isArray(message.sources) && message.sources.length
    ? message.sources : extractLinks(message.content);
  const verified = Boolean(message.verified || message.sourceStatus === 'verified');
  const sourceRow = document.createElement('div');
  sourceRow.className = 'source-actions';
  if (!verified) {
    const badge = document.createElement('span');
    badge.className = 'unverified-badge';
    badge.textContent = 'غير موثق بمصدر بحثي';
    badge.title = message.sourceNote || 'رد موديل من غير بحث في الخطوة دي؛ اتحقق من أي معلومة مهمة.';
    sourceRow.appendChild(badge);
  }
  for (const source of sources.slice(0, 12)) {
    const link = document.createElement('a');
    link.className = 'btn secondary source-btn';
    link.href = source.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = verified ? `افتح المصدر: ${source.title || source.source || 'رابط'}` : `افتح الرابط المذكور: ${source.title || source.source || 'رابط'}`;
    sourceRow.appendChild(link);
  }
  if (sourceRow.childNodes.length) footer.appendChild(sourceRow);
  for (const ref of message.memoryRefs || []) {
    const div = document.createElement('div');
    div.className = 'memory-ref';
    div.textContent = `من محادثة سابقة «${ref.title}»${ref.projectName ? ` في مشروع «${ref.projectName}»` : ''}: ${ref.snippet}`;
    footer.appendChild(div);
  }
  const isLastAssistant = idx === chat.messages.map((x) => x.role).lastIndexOf('assistant');
  if (isLastAssistant) {
    const question = [...chat.messages.slice(0, idx)].reverse().find((m) => m.role === 'user')?.content || '';
    const followUps = Array.isArray(message.followUps) && message.followUps.length
      ? message.followUps : localFollowUps(question, message.content);
    const row = document.createElement('div');
    row.className = 'followup-actions';
    const label = document.createElement('span');
    label.className = 'hint';
    label.textContent = 'تكمل بإيه؟';
    row.appendChild(label);
    for (const item of followUps.slice(0, 4)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip';
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        $('messageInput').value = item.prompt;
        $('messageInput').focus();
        updateComposerReady();
      });
      row.appendChild(btn);
    }
    footer.appendChild(row);
  }
  return footer;
}
function syncMessage(chat, role, content) {
  if (account.user && chat?.serverId) {
    const serverId = chat.serverId;
    syncQueue = syncQueue
      .then(() => api(`/api/conversations/${encodeURIComponent(serverId)}/messages`, { role, content }))
      .catch((e) => { $('storageHint').textContent = `تنبيه: رسالة ما اتحفظتش في حسابك (${e.message}).`; });
  }
}
function addMessage(role, content, meta = {}) {
  const chat = ensureChat();
  chat.messages.push({ role, content, at: new Date().toISOString(), ...meta });
  if (chat.title === 'محادثة جديدة' && role === 'user') {
    chat.title = content.replace(/\s+/g, ' ').slice(0, 60) || chat.title;
  }
  saveChats(); render();
  syncMessage(chat, role, content);
}

async function api(pathName, payload, method = 'POST') {
  const headers = { 'Content-Type': 'application/json', 'X-Khadimi-Request': '1' };
  if (account.csrfToken) headers['X-CSRF-Token'] = account.csrfToken;
  const res = await fetch(pathName, {
    method,
    headers,
    credentials: 'same-origin',
    body: method === 'GET' ? undefined : JSON.stringify(payload || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `خطأ HTTP ${res.status}`);
  return data;
}
const apiGet = (pathName) => api(pathName, null, 'GET');

function settings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}'); } catch {}
  return {
    provider: saved.provider || account.user?.provider || 'gemini',
    model: saved.model || account.user?.model || MODEL_DEFAULTS[saved.provider || account.user?.provider || 'gemini'][0],
    responseMode: saved.responseMode || account.user?.responseMode || 'detailed',
    fallbackProvider: saved.fallbackProvider ?? account.user?.fallbackProvider ?? '',
    fallbackModel: saved.fallbackModel ?? account.user?.fallbackModel ?? '',
    agentTemplate: saved.agentTemplate || account.user?.agentTemplate || 'general',
    easyMode: saved.easyMode ?? account.user?.easyMode ?? false,
    streaming: saved.streaming ?? true,
    crossMemory: saved.crossMemory ?? account.user?.crossMemoryEnabled ?? true,
    voiceMode: Boolean(saved.voiceMode),
  };
}
function localMemoryRefs(query) {
  if (account.user || !settings().crossMemory) return [];
  const terms = [...new Set(String(query || '').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [])];
  if (!terms.length) return [];
  const refs = [];
  for (const chat of chats) {
    if (chat.id === activeId) continue;
    for (const message of [...chat.messages].reverse()) {
      const lower = message.content.toLowerCase();
      const hits = terms.filter((term) => lower.includes(term)).length;
      if (!hits) continue;
      refs.push({
        conversationId: chat.id, title: chat.title, role: message.role,
        snippet: message.content.replace(/\s+/g, ' ').slice(0, 600), hits,
      });
      break;
    }
  }
  return refs.sort((a, b) => b.hits - a.hits).slice(0, 3)
    .map(({ hits, ...ref }) => ref);
}
function chatPayload(messages) {
  const cfg = settings();
  const payload = {
    provider: cfg.provider, model: cfg.model, responseMode: cfg.responseMode, agentTemplate: cfg.agentTemplate,
    apiKey: getSessionKey(),
    profile: localStorage.getItem(LS_PROFILE) || '',
    messages,
    crossMemory: cfg.crossMemory,
    conversationId: account.user ? (activeChat()?.serverId || '') : '',
    localMemoryRefs: localMemoryRefs(messages[messages.length - 1]?.content || ''),
  };
  if (cfg.fallbackProvider && cfg.fallbackModel) {
    payload.fallback = {
      provider: cfg.fallbackProvider, model: cfg.fallbackModel,
      apiKey: getSessionKey(cfg.fallbackProvider),
    };
  }
  if (account.user && selectedProjectFileIds.length) payload.projectFileIds = selectedProjectFileIds.slice(0, 3);
  return payload;
}
function byokPayload(extra = {}) {
  const cfg = settings();
  const payload = {
    provider: cfg.provider, model: cfg.model, responseMode: cfg.responseMode,
    agentTemplate: cfg.agentTemplate,
    apiKey: getSessionKey(),
    profile: localStorage.getItem(LS_PROFILE) || '',
    ...extra,
  };
  if (cfg.fallbackProvider && cfg.fallbackModel) {
    payload.fallback = {
      provider: cfg.fallbackProvider, model: cfg.fallbackModel,
      apiKey: getSessionKey(cfg.fallbackProvider),
    };
  }
  return payload;
}
function showFallbackNote(data) {
  if (data?.fallbackUsed && data.fallbackNote) addMessage('assistant', `- ملحوظة: ${data.fallbackNote}`);
}
function updateModeBadge() {
  renderModelSwitch();
  const accountBtn = $('accountBtn');
  if (accountBtn) {
    accountBtn.textContent = account.user
      ? `حسابي: ${account.user.displayName || account.user.email}` : 'حسابي';
  }
}
function modelSwitchOptions() {
  const cfg = settings();
  const ready = [];
  const needsKey = [];
  for (const provider of Object.keys(MODEL_DEFAULTS)) {
    const models = [...MODEL_DEFAULTS[provider]];
    if (provider === cfg.provider && cfg.model && !models.includes(cfg.model)) models.unshift(cfg.model);
    if (provider === cfg.fallbackProvider && cfg.fallbackModel && !models.includes(cfg.fallbackModel)) {
      models.unshift(cfg.fallbackModel);
    }
    for (const model of models) {
      const item = { provider, model, ready: hasProviderKey(provider) };
      (item.ready ? ready : needsKey).push(item);
    }
  }
  return { ready, needsKey };
}
function renderModelSwitch() {
  const select = $('modelSwitch');
  if (!select) return;
  const cfg = settings();
  const { ready, needsKey } = modelSwitchOptions();
  select.innerHTML = '';
  const addGroup = (label, items) => {
    if (!items.length) return;
    const group = document.createElement('optgroup');
    group.label = label;
    for (const item of items) {
      const opt = document.createElement('option');
      opt.value = `${item.provider}|${item.model}`;
      opt.textContent = item.ready
        ? `${PROVIDER_LABELS[item.provider]} · ${item.model}`
        : `${PROVIDER_LABELS[item.provider]} · ${item.model} (محتاج مفتاحك)`;
      group.appendChild(opt);
    }
    select.appendChild(group);
  };
  if (personalMode()) {
    // One plain list, no key talk: the server switches automatically.
    const all = [...ready, ...needsKey].map((item) => ({ ...item, ready: true }));
    addGroup('النموذج', all);
  } else {
    addGroup('جاهز بمفتاحك', ready);
    addGroup('محتاج مفتاحك الشخصي', needsKey);
  }
  select.value = `${cfg.provider}|${cfg.model}`;
  const hint = $('modelKeyHint');
  if (hint) {
    const missing = !personalMode() && !hasProviderKey(cfg.provider);
    hint.classList.toggle('hidden', !missing);
    hint.textContent = missing
      ? `الموديل ده محتاج مفتاحك الشخصي عند ${PROVIDER_LABELS[cfg.provider]}. دوس «المزيد» ثم «ضبط مفتاحي». مفيش نماذج مدمجة مجانية هنا.`
      : '';
  }
}
async function switchModel(provider, model) {
  const cfg = settings();
  if (!MODEL_DEFAULTS[provider] || !model) return;
  let { fallbackProvider, fallbackModel } = cfg;
  if (fallbackProvider === provider) {
    fallbackProvider = cfg.provider;
    fallbackModel = cfg.model;
  }
  localStorage.setItem(LS_SETTINGS, JSON.stringify({
    ...savedUiSettings(), provider, model, fallbackProvider, fallbackModel,
  }));
  renderModelSwitch();
  if (account.user) {
    try {
      const data = await api('/api/account/profile', {
        provider, model,
        fallbackProvider: fallbackProvider || null,
        fallbackModel: fallbackModel || null,
      }, 'PATCH');
      account.user = data.user;
      renderModelSwitch();
    } catch (e) { alert(e.message); }
  }
}

async function streamChat(payload, chat) {
  const placeholder = {
    role: 'assistant', content: 'جارٍ كتابة الرد…', at: new Date().toISOString(),
    sources: [], sourceStatus: 'unverified-no-search',
  };
  chat.messages.push(placeholder);
  render();
  streamController = new AbortController();
  $('stopStreamBtn').classList.remove('hidden');
  let finalData = null;
  let streamedText = '';
  try {
    const headers = { 'Content-Type': 'application/json', 'X-Khadimi-Request': '1' };
    if (account.csrfToken) headers['X-CSRF-Token'] = account.csrfToken;
    const res = await fetch('/api/chat/stream', {
      method: 'POST', headers, credentials: 'same-origin',
      body: JSON.stringify(payload), signal: streamController.signal,
    });
    if (!res.ok || !res.body) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `خطأ HTTP ${res.status}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const handleEvent = (raw) => {
      const event = raw.match(/^event:\s*(.+)$/m)?.[1]?.trim() || 'message';
      const dataText = raw.split(/\r?\n/).filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart()).join('\n');
      if (!dataText) return;
      const data = JSON.parse(dataText);
      if (event === 'chunk') {
        if (!streamedText) placeholder.content = '';
        streamedText += data.text || '';
        placeholder.content = streamedText;
        renderMessages();
      } else if (event === 'notice') {
        placeholder.content = `${streamedText}\n\n- ${data.message}`.trim();
        renderMessages();
      } else if (event === 'done') {
        finalData = data;
      } else if (event === 'error') {
        const error = new Error(data.error || 'وقف البث بخطأ.');
        error.aborted = Boolean(data.aborted);
        throw error;
      }
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let match;
      while ((match = buffer.match(/\r?\n\r?\n/))) {
        const raw = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        if (raw.trim()) handleEvent(raw);
      }
    }
    if (buffer.trim()) handleEvent(buffer);
    if (!finalData) throw new Error('البث وقف قبل ما الرد يكمل.');
    Object.assign(placeholder, {
      content: finalData.reply,
      sources: finalData.sources || [],
      mentionedLinks: finalData.mentionedLinks || [],
      sourceStatus: finalData.sourceStatus,
      sourceNote: finalData.sourceNote,
      followUps: finalData.followUps || [],
      memoryRefs: finalData.memoryRefs || [],
    });
    if (finalData.streamNote) placeholder.content += `\n\n- ${finalData.streamNote}`;
    if (finalData.fallbackNote) placeholder.content += `\n- ${finalData.fallbackNote}`;
    saveChats(); render();
    syncMessage(chat, 'assistant', placeholder.content);
    return finalData;
  } catch (e) {
    if (e.name === 'AbortError' || e.aborted) {
      placeholder.content = `${streamedText || ''}\n\n- أوقفت الرد بنفسك. الجزء اللي ظهر فوق محفوظ في المحادثة.`.trim();
      saveChats(); render();
      syncMessage(chat, 'assistant', placeholder.content);
      return { aborted: true, reply: placeholder.content };
    }
    chat.messages = chat.messages.filter((m) => m !== placeholder);
    saveChats(); render();
    throw e;
  } finally {
    streamController = null;
    $('stopStreamBtn').classList.add('hidden');
  }
}
function showTyping() {
  hideTyping();
  const div = document.createElement('div');
  div.id = 'typingIndicator';
  div.className = 'msg assistant typing';
  div.setAttribute('role', 'status');
  div.innerHTML = '<span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span> خادمي بيجهّز الرد…';
  $('messages').appendChild(div);
  div.scrollIntoView({ behavior: 'smooth', block: 'end' });
}
function hideTyping() { $('typingIndicator')?.remove(); }
async function sendMessage(event) {
  event.preventDefault();
  const input = $('messageInput');
  let text = input.value.trim();
  if (!text && !pendingAttachment) return;
  if (activeChat()) clearDraft(activeChat().id);
  if (pendingAttachment?.text) {
    text = `${text || 'حلّل الملف المرفق.'}\n\n--- ملف مرفق: ${pendingAttachment.name} ---\n${pendingAttachment.text}`;
  } else if (pendingAttachment?.image) {
    const attachment = pendingAttachment;
    const question = text || 'اشرح الصورة ببساطة.';
    const mode = /اقرأ النص|استخرج النص|ocr/i.test(question) ? 'ocr' : 'describe';
    addMessage('user', `🖼 ${attachment.name}\n${question}`);
    const btn = $('sendBtn');
    btn.disabled = true; btn.textContent = '…';
    showTyping();
    try {
      const { provider, model } = settings();
      const d = await api('/api/media/image', {
        provider, model, mode, question,
        apiKey: getSessionKey(),
        images: [{ name: attachment.name, mimeType: attachment.mimeType, dataBase64: attachment.dataBase64 }],
      });
      input.value = '';
      clearAttachment();
      addMessage('assistant', `## ${mode === 'ocr' ? 'النص اللي في الصورة' : 'تحليل الصورة'}\n\n${d.reply}\n\n- ${d.note}`);
    } catch (e) {
      addMessage('assistant', `## ما عرفناش نحلّل الصورة\n\n${e.message}\n\nالصورة لسه مرفقة تحت، ما ضاعتش. صلّح السبب ودوس إرسال تاني، أو شيلها وكمّل كتابة.`);
    } finally {
      hideTyping();
      btn.disabled = false; btn.textContent = '➤'; updateComposerReady();
    }
    return;
  }
  input.value = '';
  clearAttachment();
  addMessage('user', text);
  const chat = activeChat();
  const btn = $('sendBtn');
  btn.disabled = true; btn.textContent = '…';
  showTyping();
  try {
    const payload = chatPayload(chat.messages.slice(-30).map((m) => ({ role: m.role, content: m.content })));
    if (settings().streaming) {
      await streamChat(payload, chat);
    } else {
      const data = await api('/api/chat', payload);
      addMessage('assistant', data.reply, {
        sources: data.sources || [], sourceStatus: data.sourceStatus,
        sourceNote: data.sourceNote, followUps: data.followUps || [],
        memoryRefs: data.memoryRefs || [],
      });
      showFallbackNote(data);
    }
  } catch (e) {
    addMessage('assistant', `## معلش، الرد ما وصلش\n\n${e.message}\n\nما اخترعناش إجابة بديلة. جرّب تاني، ولو المشكلة فضلت راجع مفتاحك والموديل من «المزيد».`);
  } finally {
    hideTyping();
    btn.disabled = false; btn.textContent = '➤'; updateComposerReady();
  }
}

/* ---------------- Tools ---------------- */
function showTools() { $('toolsSection')?.classList.remove('hidden'); }
function setTool(tool) {
  activeTool = tool;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tool === tool));
  document.querySelectorAll('[data-pane]').forEach((pane) => {
    pane.classList.toggle('hidden', !pane.dataset.pane.split(' ').includes(tool));
  });
  $('searchLabel').textContent = tool === 'web' ? 'عبارة بحث الويب المحدود' : 'عبارة البحث الأكاديمي';
  $('toolHint').textContent = TOOL_HINTS[tool];
  $('runToolBtn').classList.toggle('hidden', tool === 'media' || tool === 'sources' || tool === 'quick' || tool === 'data');
  $('runToolBtn').textContent = tool === 'translate' ? 'ترجم دلوقتي' : 'تنفيذ الأداة';
}
function formatAcademic(data) {
  const lines = [`## بحث أكاديمي: ${data.query}`, ''];
  if (!data.results.length) lines.push('لا نتائج من المصادر المتاحة لهذه العبارة. لم أخترع مراجع.');
  data.results.forEach((r, i) => {
    lines.push(`${i + 1}. **${r.title}** (${r.source}${r.year ? `، ${r.year}` : ''})`);
    if (r.authors?.length) lines.push(`   - المؤلفون: ${r.authors.join('، ')}`);
    if (r.abstract) lines.push(`   - ملخص: ${r.abstract}`);
    if (r.url) lines.push(`   - الرابط: ${r.url}`);
  });
  if (data.errors?.length) {
    lines.push('', '**مصادر فشلت صراحة:**');
    data.errors.forEach((e) => lines.push(`- ${e.source}: ${e.error}`));
  }
  return lines.join('\n');
}
function formatWeb(data) {
  const lines = [`## بحث ويب محدود: ${data.query}`, ''];
  if (!data.results.length) lines.push('لا نتائج من المصادر المحدودة المتاحة. هذا لا يعني أن المعلومة غير موجودة على الويب.');
  data.results.forEach((r, i) => {
    lines.push(`${i + 1}. **${r.title}** (${r.source})`);
    if (r.snippet) lines.push(`   - ${r.snippet}`);
    lines.push(`   - الرابط: ${r.url}`);
  });
  lines.push('', '**حدود هذا البحث:**');
  (data.limitations || []).forEach((l) => lines.push(`- ${l}`));
  if (data.errors?.length) {
    lines.push('', '**مصادر فشلت صراحة:**');
    data.errors.forEach((e) => lines.push(`- ${e.source}: ${e.error}`));
  }
  return lines.join('\n');
}
async function runTool(event) {
  event.preventDefault();
  const btn = $('runToolBtn');
  btn.disabled = true; btn.textContent = 'جارٍ التنفيذ…';
  try {
    let userLabel = ''; let reply = '';
    if (activeTool === 'academic' || activeTool === 'web') {
      const query = $('toolQuery').value.trim();
      if (!query) throw new Error('اكتب عبارة البحث أولًا');
      userLabel = `${activeTool === 'academic' ? 'بحث أكاديمي' : 'بحث ويب محدود'}: ${query}`;
      const data = await api(`/api/search/${activeTool}`, { query });
      reply = activeTool === 'academic' ? formatAcademic(data) : formatWeb(data);
    } else if (activeTool === 'read') {
      const url = $('toolUrl').value.trim();
      if (!url) throw new Error('اكتب الرابط أولًا');
      userLabel = `قراءة رابط: ${url}`;
      const d = await api('/api/read-url', { url });
      reply = d.blocked
        ? `## الرابط محجوب\n\n${d.message}\n\n- الرابط: ${d.url}`
        : `## ${d.title || 'نص الصفحة'}\n\n- المصدر: ${d.url}\n\n${d.text || 'لا نص مستخرج من الصفحة.'}`;
    } else if (activeTool === 'code') {
      const language = $('codeLang').value;
      const code = $('codeText').value;
      userLabel = `تنفيذ كود ${language}:\n\`\`\`\n${code}\n\`\`\``;
      const d = await api('/api/code', { language, code, stdin: $('codeStdin').value });
      reply = [
        `## نتيجة تنفيذ ${d.language} ${d.version}`,
        d.compile?.stderr ? `\n**أخطاء الترجمة:**\n\`\`\`\n${d.compile.stderr}\n\`\`\`` : '',
        `\n**stdout:**\n\`\`\`\n${d.stdout || '(فارغ)'}\n\`\`\``,
        `\n**stderr:**\n\`\`\`\n${d.stderr || '(فارغ)'}\n\`\`\``,
        `\n- رمز الخروج: ${d.code ?? 'غير معروف'}${d.signal ? ` · إشارة: ${d.signal}` : ''}`,
        `- ${d.note}`,
      ].join('\n');
    } else if (activeTool === 'github') {
      const repo = $('toolRepo').value.trim();
      if (!repo) throw new Error('اكتب owner/repo أولًا');
      userLabel = `قراءة GitHub: ${repo}`;
      const d = await api('/api/github', { repo });
      const lines = [
        `## ${d.repo.fullName}`, '',
        d.repo.description || 'لا وصف.',
        `- الرابط: ${d.repo.url}`,
        `- اللغة: ${d.repo.language || 'غير مذكورة'} · النجوم: ${d.repo.stars} · Forks: ${d.repo.forks} · الفرع: ${d.repo.defaultBranch} · الرخصة: ${d.repo.license || 'غير مذكورة'}`,
        '', `**شجرة الملفات (${d.tree.length}${d.treeTruncated ? '، مقتطعة' : ''}):**`,
        '```', ...d.tree.slice(0, 200).map((t) => `${t.type === 'tree' ? '📁' : '📄'} ${t.path}`), '```',
        '', `**Issues مفتوحة معروضة (${d.issues.length}):**`,
        ...(d.issues.length ? d.issues.map((i) => `- #${i.number} ${i.title} — ${i.url}`) : ['- لا issues مفتوحة معروضة.']),
      ];
      if (d.readme) lines.push('', '**README (مقتطف):**', '', d.readme);
      if (d.errors.length) lines.push('', '**أجزاء فشلت صراحة:**', ...d.errors.map((e) => `- ${e}`));
      lines.push('', `- ${d.note}`);
      reply = lines.join('\n');
    } else if (activeTool === 'task' && $('taskTemplate').value === 'deep') {
      const goal = $('taskGoal').value.trim();
      if (!goal) throw new Error('اكتب سؤال البحث العميق أولًا');
      const query = $('taskQuery').value.trim() || goal;
      const urls = [$('taskUrl').value.trim(), ...$('deepUrls').value.split(/\n+/).map((x) => x.trim())].filter(Boolean).slice(0, 3);
      userLabel = `بحث عميق موثق: ${query}`;
      const d = await api('/api/deep-research', byokPayload({ query, urls, agentTemplate: 'researcher' }));
      lastTask = d;
      $('exportTaskMdBtn').disabled = false;
      $('exportTaskJsonBtn').disabled = false;
      reply = d.finalMarkdown;
    } else if (activeTool === 'task') {
      const goal = $('taskGoal').value.trim();
      if (!goal) throw new Error('اكتب هدف المهمة أولًا');
      const query = $('taskQuery').value.trim() || goal;
      const steps = [];
      if ($('taskAcademic').checked) steps.push({ type: 'academic', query });
      if ($('taskWeb').checked) steps.push({ type: 'web', query });
      if ($('taskRead').checked) steps.push({ type: 'read', url: $('taskUrl').value.trim() });
      if ($('taskCode').checked) steps.push({ type: 'code', language: $('taskCodeLang').value, code: $('taskCodeText').value });
      if ($('taskGithub').checked) steps.push({ type: 'github', repo: $('taskRepo').value.trim() });
      if (!steps.length) throw new Error('اختر خطوة أداة واحدة على الأقل');
      userLabel = `مهمة متعددة الخطوات: ${goal}`;
      const { provider, model } = settings();
      const d = await api('/api/task', {
        goal, steps, provider, model,
        responseMode: settings().responseMode, agentTemplate: settings().agentTemplate,
        apiKey: getSessionKey(),
        profile: localStorage.getItem(LS_PROFILE) || '',
      });
      lastTask = d;
      $('exportTaskMdBtn').disabled = false;
      $('exportTaskJsonBtn').disabled = false;
      reply = d.finalMarkdown;
    } else if (activeTool === 'translate') {
      const text = $('translateText').value.trim();
      if (!text) throw new Error('اكتب النص اللي عايز تترجمه الأول.');
      const [from, to] = $('translateDir').value.split('-');
      const mode = $('translateMode').value;
      userLabel = `ترجمة (${from === 'ar' ? 'عربي لإنجليزي' : 'إنجليزي لعربي مصري'}):\n${text}`;
      const { provider, model } = settings();
      const d = await api('/api/media/translate', {
        text, from, to, mode, provider, model,
        apiKey: getSessionKey(),
        profile: localStorage.getItem(LS_PROFILE) || '',
      });
      reply = `## الترجمة\n\n${d.translation}\n\n- ${d.note}`;
    } else if (activeTool === 'ghwrite') {
      const action = $('ghAction').value;
      const dryRun = $('ghDryRun').checked;
      const confirmWrite = $('ghConfirm').checked;
      if (!dryRun && !confirmWrite) throw new Error('للكتابة الحقيقية: ألغِ dry-run وفعّل تأكيد التنفيذ الصريح لهذه العملية.');
      if (!dryRun && !window.confirm('سيتم تنفيذ كتابة حقيقية على GitHub الآن. متأكد؟')) {
        throw new Error('أُلغيت الكتابة الحقيقية قبل الإرسال. لم يُنفذ شيء.');
      }
      const payload = {
        action, repo: $('ghRepo').value.trim(), dryRun, confirm: confirmWrite,
        branch: $('ghBranch').value.trim(), head: $('ghBranch').value.trim(),
        ref: $('ghBranch').value.trim() || $('ghBase').value.trim(),
        base: $('ghBase').value.trim() || 'main',
        path: $('ghPath').value.trim(), content: $('ghContent').value,
        body: $('ghContent').value, message: $('ghMessage').value.trim(),
        title: $('ghMessage').value.trim(),
        issueNumber: Number($('ghIssue').value) || undefined,
        workflow: $('ghWorkflow').value.trim(),
      };
      userLabel = `GitHub كتابة (${action}) ${dryRun ? '— dry-run معاينة' : '— تنفيذ مؤكد'}: ${payload.repo}`;
      const d = await api('/api/github/write', payload);
      reply = [
        `## ${d.dryRun ? 'معاينة dry-run — لم تُنفذ كتابة' : 'نُفذت الكتابة على GitHub'}`,
        '', `- ${d.summary}`, `- ${d.message}`, '',
        '**الطلبات:**',
        '```json', JSON.stringify(d.requests, null, 2), '```',
        ...(d.result ? ['', '**النتيجة:**', '```json', JSON.stringify(d.result, null, 2), '```'] : []),
      ].join('\n');
      $('ghConfirm').checked = false; // confirmation is per-operation
    }
    addMessage('user', userLabel);
    const toolSources = extractLinks(reply);
    addMessage('assistant', reply, {
      sources: toolSources,
      verified: toolSources.length > 0,
      sourceStatus: toolSources.length ? 'verified' : 'unverified-no-search',
      followUps: localFollowUps(userLabel, reply),
    });
  } catch (e) {
    addMessage('assistant', `## فشلت الأداة\n\n${e.message}`);
  } finally {
    btn.disabled = false; btn.textContent = 'تنفيذ الأداة';
  }
}

/* ---------------- Files ---------------- */
function clearAttachment() {
  pendingAttachment = null;
  $('attachmentInfo').classList.add('hidden');
  $('attachmentInfo').textContent = '';
  $('imagePreview').classList.add('hidden');
  $('imagePreview').innerHTML = '';
  $('fileInput').value = '';
}
async function handleFile(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  const info = $('attachmentInfo');
  try {
    if (file.type.startsWith('audio/') || file.type.startsWith('video/')) {
      const isAudio = file.type.startsWith('audio/');
      setTool('media');
      const target = isAudio ? $('mediaAudioInput') : $('mediaVideoInput');
      try {
        const dt = new DataTransfer();
        dt.items.add(file);
        target.files = dt.files;
        target.dispatchEvent(new Event('change'));
      } catch {
        info.textContent = isAudio
          ? 'افتح تبويب «صور وصوت وفيديو» واختار ملف الصوت من هناك.'
          : 'افتح تبويب «صور وصوت وفيديو» واختار الفيديو من هناك.';
      }
      info.textContent = isAudio
        ? `ملف الصوت جاهز في تبويب الوسائط: ${file.name}. دوس «فرّغ الصوت لنص».`
        : `الفيديو جاهز في تبويب الوسائط: ${file.name}. دوس «خد لقطات وحلّلها».`;
      document.querySelector('.tools').scrollIntoView({ behavior: 'smooth' });
    } else if (file.type.startsWith('image/')) {
      if (file.size > 4 * 1024 * 1024) throw new Error('الصورة أكبر من 4MB. اختار صورة أصغر.');
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
        throw new Error('نوع الصورة ده مش بيتحلل هنا. المدعوم للتحليل: PNG أو JPEG أو WebP.');
      }
      pendingAttachment = {
        name: file.name, image: true, mimeType: file.type,
        dataBase64: await fileToBase64(file),
      };
      const img = document.createElement('img');
      img.alt = `معاينة ${file.name}`;
      img.src = URL.createObjectURL(file);
      $('imagePreview').innerHTML = '';
      $('imagePreview').appendChild(img);
      $('imagePreview').classList.remove('hidden');
      info.textContent = `صورة جاهزة: ${file.name}. اكتب سؤالك ودوس إرسال، وهنحلّلها بمفتاحك. لو عايز النص اللي فيها اكتب: اقرأ النص.`;
    } else if (/\.(pdf|docx|xlsx|pptx)$/i.test(file.name)) {
      if (file.size > 6 * 1024 * 1024) throw new Error('ملف PDF/Office أكبر من 6MB');
      info.textContent = `جارٍ استخراج نص ${file.name}…`;
      info.classList.remove('hidden');
      const buf = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (let i = 0; i < buf.length; i += 0x8000) {
        binary += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      }
      const d = await api('/api/files/extract', { name: file.name, dataBase64: btoa(binary) });
      const warn = (d.warnings || []).length ? `\n[تنبيهات الاستخراج: ${d.warnings.join(' ')}]` : '';
      pendingAttachment = {
        name: file.name,
        text: d.text ? `${d.text}${warn}` : `[لا نص مستخرج من ${file.name}]${warn}`,
      };
      info.textContent = `استُخرج ${d.chars} حرف من ${file.name} (${d.kind})${d.truncated ? '، وسيُرسل أول 60 ألف حرف' : ''}. ${(d.warnings || []).join(' ')}`;
    } else {
      if (file.size > 512 * 1024) throw new Error('الملف النصي أكبر من 512KB');
      const allowed = /\.(txt|md|csv|json|xml)$/i.test(file.name)
        || ['text/plain', 'text/markdown', 'text/csv', 'application/json', 'application/xml', 'text/xml'].includes(file.type);
      if (!allowed) throw new Error('نوع غير مدعوم. المدعوم: txt وmd وcsv وjson وxml وPDF وDOCX وXLSX وPPTX وصور وصوت وفيديو.');
      const text = await file.text();
      pendingAttachment = { name: file.name, text: text.slice(0, 60000) };
      info.textContent = `ملف نصي جاهز للإرسال مع رسالتك: ${file.name} (${text.length} حرف${text.length > 60000 ? '، سيُرسل أول 60 ألف حرف' : ''})`;
    }
    info.classList.remove('hidden');
  } catch (e) {
    clearAttachment();
    alert(e.message);
  }
}

/* ---------------- Export ---------------- */
function download(name, content, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function exportChat(format) {
  const chat = activeChat();
  if (!chat) { alert('لا محادثة نشطة للتصدير.'); return; }
  const stamp = new Date().toISOString().slice(0, 10);
  if (format === 'json') {
    download(`chat-${stamp}.json`, JSON.stringify(chat, null, 2), 'application/json;charset=utf-8');
  } else {
    const md = [`# ${chat.title}`, '', `تاريخ الإنشاء: ${chat.createdAt}`, '',
      ...chat.messages.flatMap((m) => [`## ${m.role === 'user' ? 'أنت' : 'الوكيل'}`, '', m.content, ''])].join('\n');
    download(`chat-${stamp}.md`, md, 'text/markdown;charset=utf-8');
  }
}


async function exportOffice(format) {
  const chat = activeChat();
  if (!chat || !chat.messages.length) { alert('لا محادثة نشطة بها رسائل للتصدير.'); return; }
  const content = chat.messages.map((m) => `## ${m.role === 'user' ? 'أنت' : 'الوكيل'}\n\n${m.content}`).join('\n\n');
  const rows = [['الدور', 'المحتوى', 'الوقت'],
    ...chat.messages.map((m) => [m.role === 'user' ? 'أنت' : 'الوكيل', m.content, m.at || ''])];
  try {
    const res = await fetch('/api/files/export', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format, title: chat.title, content, rows }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `خطأ HTTP ${res.status}`);
    }
    const blob = await res.blob();
    const stamp = new Date().toISOString().slice(0, 10);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `chat-${stamp}.${format}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch (e) { alert(`تعذر التصدير: ${e.message}`); }
}
function exportTaskLog(format) {
  if (!lastTask) { alert('لا سجل مهمة بعد. نفّذ مهمة متعددة الخطوات أولًا.'); return; }
  const stamp = new Date().toISOString().slice(0, 10);
  if (format === 'json') download(`task-${stamp}.json`, JSON.stringify(lastTask, null, 2), 'application/json;charset=utf-8');
  else download(`task-${stamp}.md`, lastTask.finalMarkdown, 'text/markdown;charset=utf-8');
}

/* ---------------- Settings ---------------- */
function refreshModelSuggestions() {
  const provider = $('providerSelect').value;
  const list = $('modelSuggestions');
  list.innerHTML = '';
  (MODEL_DEFAULTS[provider] || []).forEach((m) => {
    const opt = document.createElement('option');
    opt.value = m;
    list.appendChild(opt);
  });
}
function savedUiSettings() {
  try { return JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}'); } catch { return {}; }
}
function applyAppearance() {
  const saved = savedUiSettings();
  const theme = ['auto', 'light', 'dark'].includes(saved.theme) ? saved.theme : 'auto';
  const savedFont = ['0.95', '1', '1.12', '1.25'].includes(String(saved.fontScale)) ? String(saved.fontScale) : '1';
  const easyMode = Boolean(saved.easyMode ?? account.user?.easyMode);
  const fontScale = easyMode && Number(savedFont) < 1.25 ? '1.25' : savedFont;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.setProperty('--font-scale', fontScale);
  document.body.classList.toggle('easy-mode', easyMode);
  if ($('themeSelect')) $('themeSelect').value = theme;
  if ($('fontSizeSelect')) $('fontSizeSelect').value = savedFont;
  if ($('easyModeToggle')) $('easyModeToggle').checked = easyMode;
  if ($('easyModeBtn')) {
    $('easyModeBtn').setAttribute('aria-pressed', String(easyMode));
    $('easyModeBtn').textContent = easyMode ? 'الوضع السهل شغال ✓' : 'الوضع السهل';
  }
}
async function setEasyMode(enabled) {
  localStorage.setItem(LS_SETTINGS, JSON.stringify({ ...savedUiSettings(), easyMode: Boolean(enabled) }));
  applyAppearance();
  if (account.user) {
    const data = await api('/api/account/profile', { easyMode: Boolean(enabled) }, 'PATCH');
    account.user = data.user;
  }
}
function openSettings() {
  const { provider, model } = settings();
  $('providerSelect').value = provider;
  refreshModelSuggestions();
  $('modelInput').value = model;
  $('apiKeyInput').value = getSessionKey();
  const cfg = settings();
  $('responseModeSelect').value = cfg.responseMode;
  $('agentTemplateSelect').value = cfg.agentTemplate;
  $('easyModeToggle').checked = Boolean(cfg.easyMode);
  $('streamingToggle').checked = cfg.streaming !== false;
  $('crossMemoryToggle').checked = cfg.crossMemory !== false;
  $('voiceModeToggle').checked = cfg.voiceMode;
  $('fallbackProviderSelect').value = cfg.fallbackProvider || '';
  $('fallbackModelInput').value = cfg.fallbackModel || '';
  $('fallbackKeyInput').value = cfg.fallbackProvider ? getSessionKey(cfg.fallbackProvider) : '';
  $('profileInput').value = account.user?.profile ?? localStorage.getItem(LS_PROFILE) ?? '';
  populateVoices();
  applyAppearance();
  $('languageSelect').value = account.user?.language || 'ar-EG';
  $('settingsDialog').showModal();
}
async function saveSettings() {
  const provider = $('providerSelect').value;
  const model = $('modelInput').value.trim() || MODEL_DEFAULTS[provider][0];
  const fallbackProvider = $('fallbackProviderSelect').value;
  const fallbackModel = fallbackProvider
    ? ($('fallbackModelInput').value.trim() || MODEL_DEFAULTS[fallbackProvider][0]) : '';
  if (fallbackProvider && fallbackProvider === provider) {
    alert('الشركة البديلة لازم تكون مختلفة عن الأساسية. اختار شركة تانية أو سيبها «مفيش بديلة».');
    return;
  }
  localStorage.setItem(LS_SETTINGS, JSON.stringify({
    ...savedUiSettings(), provider, model,
    responseMode: $('responseModeSelect').value,
    agentTemplate: $('agentTemplateSelect').value,
    easyMode: $('easyModeToggle').checked,
    streaming: $('streamingToggle').checked,
    crossMemory: $('crossMemoryToggle').checked,
    voiceMode: $('voiceModeToggle').checked,
    fallbackProvider, fallbackModel,
    theme: $('themeSelect').value, fontScale: $('fontSizeSelect').value,
  }));
  applyAppearance();
  setSessionKey(provider, $('apiKeyInput').value.trim());
  if (fallbackProvider) setSessionKey(fallbackProvider, $('fallbackKeyInput').value.trim());
  localStorage.setItem(LS_PROFILE, $('profileInput').value.slice(0, 4000));
  if (account.user) {
    try {
      const data = await api('/api/account/profile', {
        profile: $('profileInput').value.slice(0, 4000),
        language: $('languageSelect').value,
        provider, model,
        responseMode: $('responseModeSelect').value,
        agentTemplate: $('agentTemplateSelect').value,
        easyMode: $('easyModeToggle').checked,
        crossMemoryEnabled: $('crossMemoryToggle').checked,
        fallbackProvider: fallbackProvider || null,
        fallbackModel: fallbackModel || null,
      }, 'PATCH');
      account.user = data.user;
    } catch (e) { alert(e.message); return; }
  }
  updateModeBadge();
  $('settingsDialog').close();
}


/* ---------------- Beginner wizard (3 simple steps) ---------------- */
const PROVIDER_KEY_LINKS = {
  gemini: 'https://aistudio.google.com/apikey',
  groq: 'https://console.groq.com/keys',
  mistral: 'https://console.mistral.ai/api-keys',
  openrouter: 'https://openrouter.ai/keys',
  together: 'https://api.together.ai/settings/api-keys',
};
const LS_WIZARD_HIDDEN = 'arabic-agent.wizardHidden.v1';
function refreshWizard() {
  const provider = $('wizardProvider').value;
  $('wizardModel').textContent = MODEL_DEFAULTS[provider][0];
  $('wizardKeyLink').href = PROVIDER_KEY_LINKS[provider];
}
function saveWizardKey() {
  const provider = $('wizardProvider').value;
  const key = $('wizardKey').value.trim();
  if (!key) { $('wizardStatus').textContent = 'الصق المفتاح الأول، وبعدين دوس احفظ.'; return false; }
  localStorage.setItem(LS_SETTINGS, JSON.stringify({ ...savedUiSettings(), provider, model: MODEL_DEFAULTS[provider][0] }));
  setSessionKey(provider, key);
  $('wizardKey').value = '';
  $('wizardStatus').textContent = 'تمام، المفتاح اتحفظ في جلسة متصفحك بس. دلوقتي جرّب رسالة من خطوة ٣.';
  updateModeBadge();
  return true;
}
function initWizard() {
  const { provider } = settings();
  $('wizardProvider').value = provider;
  refreshWizard();
  $('wizard').classList.add('hidden');
  $('wizardProvider').addEventListener('change', refreshWizard);
  $('wizardSaveBtn').addEventListener('click', saveWizardKey);
  $('wizardTryBtn').addEventListener('click', () => {
    if (!getSessionKey($('wizardProvider').value) && !saveWizardKey()) return;
    $('messageInput').value = 'قولّي أهلًا في سطر واحد بالمصري.';
    $('composer').requestSubmit();
  });
  $('wizardHideBtn').addEventListener('click', () => {
    $('wizard').classList.add('hidden');
    localStorage.setItem(LS_WIZARD_HIDDEN, '1');
  });
  $('wizardShowBtn').addEventListener('click', () => {
    closeMore();
    $('wizard').classList.remove('hidden');
    localStorage.removeItem(LS_WIZARD_HIDDEN);
    $('wizard').scrollIntoView({ behavior: 'smooth' });
  });
}


/* ---------------- Account, projects, memory (phase 3) ---------------- */
function accountStatus(text) { $('accountStatus').textContent = text; }

function renderProjectOptions() {
  const filter = $('projectFilter');
  const assign = $('chatProject');
  const filterValue = filter.value;
  filter.innerHTML = '<option value="">كل المحادثات</option>';
  assign.innerHTML = '<option value="">من غير مشروع</option>';
  for (const project of projects) {
    const a = document.createElement('option');
    a.value = project.id;
    a.textContent = `${project.name} (${project.conversationCount})`;
    filter.appendChild(a);
    const b = document.createElement('option');
    b.value = project.id;
    b.textContent = project.name;
    assign.appendChild(b);
  }
  filter.value = projects.some((p) => p.id === filterValue) ? filterValue : '';
  const chat = activeChat();
  assign.value = chat?.projectId || '';
  const fileProject = $('projectFileProject');
  if (fileProject) {
    const current = fileProject.value;
    fileProject.innerHTML = '';
    for (const project of projects) {
      const opt = document.createElement('option');
      opt.value = project.id; opt.textContent = project.name;
      fileProject.appendChild(opt);
    }
    fileProject.value = projects.some((p) => p.id === current) ? current : (projects[0]?.id || '');
  }
  assign.disabled = !account.user || !chat?.serverId;
  filter.disabled = !account.user;
}

function renderProjects() {
  renderProjectOptions();
  const list = $('projectList');
  list.innerHTML = '';
  if (!projects.length) {
    const li = document.createElement('li');
    li.textContent = 'لسه مفيش مشاريع. اعمل أول مشروع فوق.';
    list.appendChild(li);
    return;
  }
  for (const project of projects) {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.textContent = project.name;
    const small = document.createElement('small');
    small.textContent = `${project.conversationCount} محادثة${project.description ? ` · ${project.description}` : ''}`;
    span.appendChild(small);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn danger';
    del.textContent = 'امسح المشروع';
    del.addEventListener('click', async () => {
      if (!confirm(`مسح مشروع «${project.name}»؟ محادثاته هتفضل موجودة من غير مشروع.`)) return;
      try {
        await api(`/api/projects/${encodeURIComponent(project.id)}`, {}, 'DELETE');
        await loadAccountData();
        accountStatus('المشروع اتمسح، ومحادثاته لسه موجودة.');
      } catch (e) { accountStatus(e.message); }
    });
    li.append(span, del);
    list.appendChild(li);
  }
}

function renderMemories() {
  const list = $('memoryList');
  list.innerHTML = '';
  if (!memories.length) {
    const li = document.createElement('li');
    li.textContent = 'لسه ما طلبتش مني أفتكر حاجة.';
    list.appendChild(li);
    return;
  }
  for (const memory of memories) {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.textContent = memory.text;
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn danger';
    del.textContent = 'انسى دي';
    del.addEventListener('click', async () => {
      try {
        await api(`/api/memories/${encodeURIComponent(memory.id)}`, {}, 'DELETE');
        memories = memories.filter((m) => m.id !== memory.id);
        renderMemories();
        accountStatus('نسيتها خلاص.');
      } catch (e) { accountStatus(e.message); }
    });
    li.append(span, del);
    list.appendChild(li);
  }
}

function renderReminders() {
  const list = $('reminderList');
  if (!list) return;
  list.innerHTML = '';
  if (!account.user) return;
  if (!reminders.length) {
    const li = document.createElement('li');
    li.textContent = 'لسه مفيش تذكيرات.';
    list.appendChild(li);
    return;
  }
  for (const reminder of reminders) {
    const li = document.createElement('li');
    const span = document.createElement('span');
    const when = new Date(reminder.dueAt).toLocaleString('ar-EG');
    const repeat = reminder.repeat === 'daily' ? ' · كل يوم' : reminder.repeat === 'weekly' ? ' · كل أسبوع' : '';
    const kind = reminder.kind === 'daily-summary'
      ? ` · ملخص يومي${reminder.topic ? `: ${reminder.topic}` : ''}${reminder.location ? ` · طقس ${reminder.location}` : ''}` : '';
    span.textContent = `${reminder.status === 'done' ? '✅' : '⏰'} ${reminder.title} — ${when}${repeat}${kind}`;
    li.appendChild(span);
    if (reminder.kind === 'daily-summary') {
      const make = document.createElement('button');
      make.type = 'button'; make.className = 'btn secondary'; make.textContent = 'اعمل الملخص دلوقتي';
      make.addEventListener('click', () => runDailySummary({ reminderId: reminder.id }));
      li.appendChild(make);
    }
    if (reminder.status !== 'done') {
      const done = document.createElement('button');
      done.type = 'button'; done.className = 'btn secondary'; done.textContent = 'خلصته';
      done.addEventListener('click', async () => {
        try {
          const data = await api(`/api/reminders/${encodeURIComponent(reminder.id)}/complete`, {});
          reminders = reminders.map((r) => (r.id === reminder.id ? data.reminder : r));
          notifiedReminders.delete(reminder.id);
          renderReminders();
          accountStatus(reminder.repeat === 'none' ? 'تمام، التذكير خلص.' : 'تمام، هنفكّرك في المعاد الجاي.');
        } catch (e) { accountStatus(e.message); }
      });
      li.appendChild(done);
    }
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'btn danger'; del.textContent = 'امسح';
    del.addEventListener('click', async () => {
      try {
        await api(`/api/reminders/${encodeURIComponent(reminder.id)}`, {}, 'DELETE');
        reminders = reminders.filter((r) => r.id !== reminder.id);
        renderReminders();
      } catch (e) { accountStatus(e.message); }
    });
    li.appendChild(del);
    list.appendChild(li);
  }
}
function checkDueReminders() {
  if (!account.user) return;
  const now = Date.now();
  for (const reminder of reminders) {
    if (reminder.status !== 'pending') continue;
    const due = new Date(reminder.dueAt).getTime();
    if (due > now || notifiedReminders.has(reminder.id)) continue;
    notifiedReminders.add(reminder.id);
    const isDaily = reminder.kind === 'daily-summary';
    const text = isDaily
      ? `🗞️ ملخصك اليومي جاهز يتعمل: ${reminder.topic || reminder.title}. افتح حسابي ودوس «اعمل الملخص دلوقتي». مش هنعمله لوحده عشان ما نستهلكش مفتاحك من غير ما تطلب.`
      : `⏰ تذكير: ${reminder.title}`;
    accountStatus(text);
    if ('Notification' in window && Notification.permission === 'granted') {
      try { new Notification(isDaily ? 'خادمي — ملخص يومي' : 'خادمي — تذكير', { body: isDaily ? 'دوس اعمل الملخص دلوقتي من حسابي' : reminder.title }); } catch {}
    }
  }
}
setInterval(checkDueReminders, 30000);
function renderProjectFiles() {
  const list = $('projectFileList');
  if (!list) return;
  list.innerHTML = '';
  if (!account.user) return;
  if (!projectFiles.length) {
    const li = document.createElement('li');
    li.textContent = 'لسه مفيش ملفات محفوظة في مشاريعك.';
    list.appendChild(li);
    return;
  }
  for (const file of projectFiles) {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.textContent = `📄 ${file.name} (${file.chars} حرف)`;
    const use = document.createElement('button');
    use.type = 'button'; use.className = 'btn secondary';
    use.textContent = selectedProjectFileIds.includes(file.id) ? 'مستخدم في المحادثة ✓' : 'استخدمه في المحادثة';
    use.addEventListener('click', () => {
      if (selectedProjectFileIds.includes(file.id)) {
        selectedProjectFileIds = selectedProjectFileIds.filter((id) => id !== file.id);
        accountStatus('شلت الملف من سياق المحادثة.');
      } else {
        selectedProjectFileIds = [...selectedProjectFileIds.slice(-2), file.id];
        accountStatus('تمام، الملف هيتبعت سياق مع رسالتك الجاية. اقفل حسابي واكتب سؤالك ودوس إرسال.');
      }
      renderProjectFiles();
    });
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'btn danger'; del.textContent = 'امسح';
    del.addEventListener('click', async () => {
      try {
        await api(`/api/project-files/${encodeURIComponent(file.id)}`, {}, 'DELETE');
        projectFiles = projectFiles.filter((f) => f.id !== file.id);
        selectedProjectFileIds = selectedProjectFileIds.filter((id) => id !== file.id);
        renderProjectFiles();
      } catch (e) { accountStatus(e.message); }
    });
    li.append(span, use, del);
    list.appendChild(li);
  }
}
const AUTH_ERROR_MESSAGES = {
  'google-not-configured': 'الدخول بحساب جوجل مش مفعّل على خادمي ده لسه. تقدر تبدأ كزائر، أو تدخل بالبريد وكلمة السر من زر «حسابي».',
  'google-cancelled': 'دخول جوجل اتلغى. تقدر تجرّب تاني أو تبدأ كزائر.',
  'google-email-exists': 'في حساب خادمي بنفس بريد جوجل ده وله كلمة سر. ادخل بكلمة السر الأول من «المزيد» ثم «حسابي»، وبعدين اربط حساب جوجل من جوه حسابك.',
  'google-email-unverified': 'بريد حساب جوجل ده مش موثّق، فمش هنقدر ندخّلك بيه. وثّق بريدك عند جوجل الأول أو ابدأ كزائر.',
  'google-failed': 'دخول جوجل ما كملش. جرّب تاني، أو ابدأ كزائر.',
  'login-first': 'ادخل حسابك الأول، وبعدين اربط حساب جوجل من «المزيد» ثم «حسابي».',
  'too-many': 'محاولات دخول كتير. استنى شوية وجرّب تاني.',
};
function renderWelcome() {
  const welcome = $('welcome');
  if (!welcome) return;
  // 1.5.0: open straight into the chat (guest or saved account).
  // Sign-in lives in المزيد → حسابي, only when needed.
  const showWelcome = false;
  welcome.classList.toggle('hidden', !showWelcome);
  document.body.classList.toggle('welcome-open', showWelcome);
  const googleReady = Boolean(account.googleEnabled);
  for (const id of ['googleLoginBtn', 'googleLoginBtn2', 'googleLinkBtn']) {
    const btn = $(id);
    if (btn) btn.classList.toggle('disabled', !googleReady);
  }
  const hint = googleReady ? '' : 'دخول جوجل لسه مش مفعّل هنا. ابدأ كزائر.';
  if ($('googleHint')) {
    $('googleHint').textContent = hint;
    $('googleHint').classList.toggle('hidden', !hint);
  }
  if ($('googleHint2')) $('googleHint2').textContent = hint;
}
function renderAccount() {
  const loggedIn = Boolean(account.user);
  renderWelcome();
  $('guestView').classList.toggle('hidden', loggedIn);
  $('userView').classList.toggle('hidden', !loggedIn);
  $('resetHint').textContent = account.resetEnabled
    ? 'اكتب بريدك وهنبعت رابط تغيير كلمة السر. الرابط صالح لمدة ساعة واحدة.'
    : 'استعادة كلمة السر بالبريد مش مفعلة على الخادم ده لسه. صاحب النشر لازم يضبط خدمة بريد الأول.';
  if (loggedIn) {
    const u = account.user;
    $('whoAmI').textContent = `انت داخل بحساب ${u.email}`;
    $('accName').value = u.displayName || '';
    $('accProfile').value = u.profile || '';
    $('accLanguage').value = u.language || 'ar-EG';
    $('accProvider').value = u.provider || 'gemini';
    $('accModel').value = u.model || MODEL_DEFAULTS[u.provider || 'gemini'][0];
    $('savedKeyHint').textContent = u.hasSavedKey
      ? `في مفتاح محفوظ مشفر لشركة ${u.savedKeyProvider}. مش هيظهر هنا تاني. لو حفظت مفتاح جديد هيبدل القديم.`
      : account.encryptedKeyStorageEnabled
        ? 'لسه مفيش مفتاح محفوظ على الخادم. الصق مفتاحك ودوس احفظه مشفر، أو خليه في جلسة متصفحك بس من الإعدادات.'
        : 'حفظ المفتاح على الخادم مش مفعّل (صاحب النشر ما ضبطش KHADIMI_SECRET). مفتاحك يقعد في جلسة متصفحك بس من الإعدادات أو معالج البداية.';
    $('saveKeyBtn').disabled = !account.encryptedKeyStorageEnabled;
    $('savedFallbackHint').textContent = u.hasSavedFallbackKey
      ? `في مفتاح بديل محفوظ مشفر لشركة ${u.fallbackProvider || ''}. مش هيظهر هنا تاني.`
      : 'لسه مفيش مفتاح بديل محفوظ على الخادم. تقدر تخليه في جلسة متصفحك من الإعدادات، أو تحفظه هنا مشفر.';
    $('storageHint').textContent = 'انت داخل بحسابك: محادثاتك ومشاريعك وذاكرتك على الخادم ومعزولة عن غيرك.';
    $('googleLinkHint').textContent = u.googleLinked
      ? 'حساب جوجل مربوط بحسابك. بعد كده تقدر تدخل بضغطة واحدة من زر «الدخول بحساب جوجل».'
      : 'اربط حساب جوجل عشان بعد كده تدخل بضغطة واحدة من غير كلمة سر.';
    $('googleLinkBtn').classList.toggle('hidden', Boolean(u.googleLinked));
    const googleOnly = u.hasPassword === false;
    $('deletePasswordField').classList.toggle('hidden', googleOnly);
    $('deleteEmailField').classList.toggle('hidden', !googleOnly);
  } else {
    $('storageHint').textContent = 'انت دلوقتي زائر: محادثاتك على الجهاز ده بس. اعمل حساب من زر «حسابي» عشان محادثاتك وذاكرتك ومشاريعك تتحفظ على الخادم ومعزولة عن غيرك.';
  }
  renderProjects();
  renderMemories();
  renderReminders();
  renderProjectFiles();
  updateModeBadge();
}

async function loadServerChats(projectId = '') {
  const data = await apiGet(projectId
    ? `/api/conversations?projectId=${encodeURIComponent(projectId)}`
    : '/api/conversations');
  chats = data.conversations.map((c) => ({ ...c, serverId: c.id }));
  activeId = chats[0]?.id || null;
  if (!chats.length) {
    const created = await api('/api/conversations', { title: 'محادثة جديدة', projectId: projectId || null });
    const chat = { ...created.conversation, serverId: created.conversation.id };
    chats = [chat];
    activeId = chat.id;
  }
}

async function loadAccountData() {
  const [projectData, memoryData, reminderData, fileData, jobData] = await Promise.all([
    apiGet('/api/projects'),
    apiGet('/api/memories'),
    apiGet('/api/reminders'),
    apiGet('/api/project-files'),
    apiGet('/api/jobs').catch(() => ({ jobs: [] })),
  ]);
  backgroundJobs = jobData.jobs || [];
  renderBackgroundJobs();
  projects = projectData.projects;
  memories = memoryData.memories;
  reminders = reminderData.reminders;
  projectFiles = fileData.files;
  checkDueReminders();
  await loadServerChats($('projectFilter').value || '');
  renderAccount();
  render();
}

function restoreGuestChats() {
  projects = [];
  memories = [];
  reminders = [];
  backgroundJobs = [];
  projectFiles = [];
  selectedProjectFileIds = [];
  chats = loadChats();
  activeId = chats[0]?.id || null;
  if (!chats.length) {
    chats = [{ id: `c-${Date.now()}`, title: 'محادثة جديدة', createdAt: new Date().toISOString(), messages: [] }];
    activeId = chats[0].id;
  }
  renderAccount();
  render();
}

async function afterAuth(data, message) {
  account = {
    user: data.user,
    csrfToken: data.csrfToken,
    resetEnabled: data.resetEnabled,
    encryptedKeyStorageEnabled: data.encryptedKeyStorageEnabled,
    googleEnabled: Boolean(data.googleEnabled),
  };
  // Apply the account's provider/model/language locally too.
  localStorage.setItem(LS_SETTINGS, JSON.stringify({ ...savedUiSettings(), provider: data.user.provider, model: data.user.model, responseMode: data.user.responseMode, agentTemplate: data.user.agentTemplate || 'general', easyMode: Boolean(data.user.easyMode), fallbackProvider: data.user.fallbackProvider || '', fallbackModel: data.user.fallbackModel || '' }));
  applyAppearance();
  localStorage.setItem(LS_PROFILE, data.user.profile || '');
  await loadAccountData();
  accountStatus(message);
}

async function initAccount() {
  const params = new URLSearchParams(location.search);
  const resetToken = params.get('resetToken');
  try {
    const data = await apiGet('/api/auth/me');
    account = {
      user: data.user,
      csrfToken: data.csrfToken,
      resetEnabled: data.resetEnabled,
      encryptedKeyStorageEnabled: data.encryptedKeyStorageEnabled,
      googleEnabled: Boolean(data.googleEnabled),
      serverProviders: Array.isArray(data.serverProviders) ? data.serverProviders : [],
    };
    applyPersonalMode();
    if (account.user) {
      localStorage.setItem(LS_SETTINGS, JSON.stringify({ ...savedUiSettings(), agentTemplate: account.user.agentTemplate || 'general', easyMode: Boolean(account.user.easyMode) }));
      applyAppearance();
      await loadAccountData();
    } else renderAccount();
  } catch {
    renderAccount();
  }
  if (resetToken) {
    $('resetToken').value = resetToken;
    history.replaceState(null, '', location.pathname);
    $('accountDialog').showModal();
    accountStatus('وصلت من رابط تغيير كلمة السر. اكتب كلمة سر جديدة ودوس «غيّر كلمة السر».');
  }
  const authError = params.get('authError');
  if (authError || params.get('googleLogin') || params.get('googleLinked')) {
    history.replaceState(null, '', location.pathname);
    const banner = $('authBanner');
    if (banner) {
      banner.textContent = authError
        ? (AUTH_ERROR_MESSAGES[authError] || AUTH_ERROR_MESSAGES['google-failed'])
        : params.get('googleLinked')
          ? 'حساب جوجل اتربط بحسابك. بعد كده ادخل بضغطة واحدة.'
          : 'أهلًا بيك، انت داخل بحساب جوجل. ابدأ اتكلم على طول.';
      if (authError) {
        renderAccount();
        $('accountDialog').showModal();
        accountStatus(banner.textContent);
      }
    }
  }
}

function initAccountUi() {
  $('guestStartBtn')?.addEventListener('click', () => {
    localStorage.setItem(LS_GUEST_STARTED, '1');
    renderWelcome();
    $('messageInput').focus();
    $('composer').scrollIntoView({ behavior: 'smooth', block: 'end' });
  });
  $('accountBtn').addEventListener('click', () => { closeMore(); renderAccount(); $('accountDialog').showModal(); });
  $('accountCloseBtn').addEventListener('click', () => $('accountDialog').close());
  $('registerBtn').addEventListener('click', async () => {
    try {
      const data = await api('/api/auth/register', {
        displayName: $('regName').value.trim(),
        email: $('regEmail').value.trim(),
        password: $('regPassword').value,
      });
      $('regPassword').value = '';
      await afterAuth(data, 'حسابك اتعمل وانت داخل دلوقتي. محادثاتك الجاية هتتحفظ في حسابك.');
    } catch (e) { accountStatus(e.message); }
  });
  $('loginBtn').addEventListener('click', async () => {
    try {
      const data = await api('/api/auth/login', {
        email: $('loginEmail').value.trim(),
        password: $('loginPassword').value,
      });
      $('loginPassword').value = '';
      await afterAuth(data, 'أهلًا بيك تاني. جبت محادثاتك ومشاريعك وذاكرتك.');
    } catch (e) { accountStatus(e.message); }
  });
  $('forgotBtn').addEventListener('click', async () => {
    try {
      const data = await api('/api/auth/forgot', { email: $('forgotEmail').value.trim() });
      accountStatus(data.message);
      if (data.devToken) $('resetToken').value = data.devToken;
    } catch (e) { accountStatus(e.message); }
  });
  $('resetBtn').addEventListener('click', async () => {
    try {
      const data = await api('/api/auth/reset', {
        token: $('resetToken').value.trim(),
        password: $('resetPassword').value,
      });
      $('resetToken').value = '';
      $('resetPassword').value = '';
      accountStatus(data.message);
    } catch (e) { accountStatus(e.message); }
  });
  $('saveProfileBtn').addEventListener('click', async () => {
    try {
      const data = await api('/api/account/profile', {
        displayName: $('accName').value.trim(),
        profile: $('accProfile').value,
        language: $('accLanguage').value,
        provider: $('accProvider').value,
        model: $('accModel').value.trim(),
      }, 'PATCH');
      account.user = data.user;
      localStorage.setItem(LS_SETTINGS, JSON.stringify({ ...savedUiSettings(), provider: data.user.provider, model: data.user.model }));
      localStorage.setItem(LS_PROFILE, data.user.profile || '');
      renderAccount();
      accountStatus('معلوماتك اتحفظت في حسابك.');
    } catch (e) { accountStatus(e.message); }
  });
  $('accProvider').addEventListener('change', () => {
    $('accModel').value = MODEL_DEFAULTS[$('accProvider').value][0];
  });
  $('saveKeyBtn').addEventListener('click', async () => {
    try {
      const data = await api('/api/account/api-key', {
        provider: $('accProvider').value,
        apiKey: $('accApiKey').value.trim(),
      });
      $('accApiKey').value = '';
      account.user.hasSavedKey = true;
      account.user.savedKeyProvider = data.savedKeyProvider;
      renderAccount();
      accountStatus(data.message);
    } catch (e) { accountStatus(e.message); }
  });
  $('deleteKeyBtn').addEventListener('click', async () => {
    try {
      const data = await api('/api/account/api-key', {}, 'DELETE');
      account.user.hasSavedKey = false;
      account.user.savedKeyProvider = null;
      renderAccount();
      accountStatus(data.message);
    } catch (e) { accountStatus(e.message); }
  });
  $('saveFallbackKeyBtn').addEventListener('click', async () => {
    try {
      const cfg = settings();
      if (!cfg.fallbackProvider) throw new Error('اختار الشركة البديلة من الإعدادات واحفظ الأول.');
      const data = await api('/api/account/api-key', {
        provider: cfg.fallbackProvider, slot: 'fallback',
        apiKey: $('accFallbackKey').value.trim(),
      });
      $('accFallbackKey').value = '';
      account.user.hasSavedFallbackKey = true;
      account.user.fallbackProvider = cfg.fallbackProvider;
      renderAccount();
      accountStatus(data.message);
    } catch (e) { accountStatus(e.message); }
  });
  $('deleteFallbackKeyBtn').addEventListener('click', async () => {
    try {
      const data = await api('/api/account/api-key', { slot: 'fallback' }, 'DELETE');
      account.user.hasSavedFallbackKey = false;
      renderAccount();
      accountStatus(data.message);
    } catch (e) { accountStatus(e.message); }
  });
  $('reminderNotifyBtn').addEventListener('click', async () => {
    if (!('Notification' in window)) { accountStatus('المتصفح ده مش بيدعم إشعارات. التنبيه هيظهر جوه خادمي بس.'); return; }
    const permission = await Notification.requestPermission();
    accountStatus(permission === 'granted'
      ? 'تمام، هنبعت إشعار متصفح لما التذكير يستحق وخادمي مفتوح.'
      : 'ما اديتش إذن الإشعارات. التنبيه هيظهر جوه خادمي بس.');
  });
  $('createReminderBtn').addEventListener('click', async () => {
    try {
      const dueValue = $('reminderDue').value;
      if (!dueValue) throw new Error('اختار تاريخ ووقت التذكير الأول.');
      const data = await api('/api/reminders', {
        title: $('reminderTitle').value.trim(),
        kind: $('reminderKind').value,
        topic: $('reminderTopic').value.trim(),
        location: $('reminderLocation').value.trim(),
        note: $('reminderNote').value.trim(),
        dueAt: new Date(dueValue).toISOString(),
        repeat: $('reminderRepeat').value,
      });
      $('reminderTitle').value = '';
      $('reminderTopic').value = '';
      $('reminderLocation').value = '';
      $('reminderNote').value = '';
      reminders.push(data.reminder);
      reminders.sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));
      renderReminders();
      accountStatus(data.reminder.kind === 'daily-summary' ? 'الملخص اليومي اتجدول. لما ييجي وقته هنفكّرك، وانت تدوس «اعمل الملخص دلوقتي» عشان ما نستهلكش مفتاحك لوحدنا.' : 'التذكير اتعمل. هنفكّرك جوه خادمي لما ييجي وقته.');
    } catch (e) { accountStatus(e.message); }
  });
  $('saveProjectFileBtn').addEventListener('click', async () => {
    try {
      if (!$('projectFileProject').value) throw new Error('اعمل مشروع الأول، وبعدين احفظ الملف فيه.');
      const data = await api('/api/project-files', {
        projectId: $('projectFileProject').value,
        name: $('projectFileName').value.trim(),
        content: $('projectFileContent').value,
        mimeType: 'text/plain',
      });
      $('projectFileName').value = '';
      $('projectFileContent').value = '';
      projectFiles.unshift(data.file);
      renderProjectFiles();
      accountStatus('نص الملف اتحفظ في مشروعك. تقدر تستخدمه في المحادثة من الزر اللي جنبه.');
    } catch (e) { accountStatus(e.message); }
  });
  let projectFileTimer = null;
  $('projectFileSearch').addEventListener('input', () => {
    clearTimeout(projectFileTimer);
    projectFileTimer = setTimeout(() => searchProjectKnowledge(), 350);
  });
  $('projectKnowledgeSearchBtn').addEventListener('click', () => searchProjectKnowledge());
  $('dailySummaryNowBtn').addEventListener('click', () => runDailySummary({
    topic: $('reminderTopic').value.trim(),
    location: $('reminderLocation').value.trim(),
    tasks: $('reminderNote').value.trim(),
  }));
  $('dailySummaryBackgroundBtn').addEventListener('click', async () => {
    try {
      await startBackgroundJob('daily-summary', byokPayload({
        topic: $('reminderTopic').value.trim(),
        location: $('reminderLocation').value.trim(),
        tasks: $('reminderNote').value.trim(),
        agentTemplate: 'planner',
      }), `ملخص يومي: ${$('reminderTopic').value.trim() || 'عام'}`);
    } catch (e) { accountStatus(e.message); }
  });
  $('deleteAllMemoriesBtn').addEventListener('click', async () => {
    if (!window.confirm('تمسح كل ذاكرتك المحفوظة في خادمي؟ المحادثات نفسها مش هتتمسح، وتقدر تقفل التذكر عبر المحادثات من الإعدادات.')) return;
    try {
      const data = await api('/api/memories/delete-all', {});
      memories = [];
      renderMemories();
      accountStatus(`اتمسحت ${data.deleted} معلومة من ذاكرتك المحفوظة.`);
    } catch (e) { accountStatus(e.message); }
  });
  $('createProjectBtn').addEventListener('click', async () => {
    try {
      await api('/api/projects', { name: $('projectName').value.trim() });
      $('projectName').value = '';
      const data = await apiGet('/api/projects');
      projects = data.projects;
      renderProjects();
      accountStatus('المشروع اتعمل. تقدر تحط محادثاتك فيه من القائمة اللي على الشمال.');
    } catch (e) { accountStatus(e.message); }
  });
  $('addMemoryBtn').addEventListener('click', async () => {
    try {
      const data = await api('/api/memories', { text: $('memoryText').value.trim() });
      $('memoryText').value = '';
      memories.unshift(data.memory);
      renderMemories();
      accountStatus('تمام، هفتكر دي في كل رسالة.');
    } catch (e) { accountStatus(e.message); }
  });
  let memoryTimer = null;
  $('memorySearch').addEventListener('input', () => {
    clearTimeout(memoryTimer);
    memoryTimer = setTimeout(async () => {
      try {
        const data = await apiGet(`/api/memories?q=${encodeURIComponent($('memorySearch').value.trim())}`);
        memories = data.memories;
        renderMemories();
      } catch (e) { accountStatus(e.message); }
    }, 300);
  });
  $('savePersonalCodeBtn').addEventListener('click', async () => {
    try {
      const data = await api('/api/account/personal-code', {
        code: $('personalCode').value,
        password: $('personalCodePassword').value,
      });
      $('personalCode').value = '';
      $('personalCodePassword').value = '';
      account.user.hasPersonalCode = data.hasPersonalCode;
      accountStatus(data.message);
    } catch (e) { accountStatus(e.message); }
  });
  $('verifyPersonalCodeBtn').addEventListener('click', async () => {
    try {
      const data = await api('/api/account/personal-code/verify', { code: $('personalCode').value });
      accountStatus(data.message);
    } catch (e) { accountStatus(e.message); }
  });
  $('exportAccountBtn').addEventListener('click', async () => {
    try {
      const res = await fetch('/api/account/export', { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`خطأ HTTP ${res.status}`);
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'khadimi-data.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      accountStatus('بياناتك نزلت في ملف JSON. المفتاح وكلمات السر مش فيه أبدًا.');
    } catch (e) { accountStatus(e.message); }
  });
  $('logoutBtn').addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', {});
      account = { user: null, csrfToken: null, resetEnabled: account.resetEnabled, encryptedKeyStorageEnabled: account.encryptedKeyStorageEnabled, googleEnabled: account.googleEnabled, serverProviders: account.serverProviders };
      restoreGuestChats();
      accountStatus('خرجت من حسابك. انت دلوقتي زائر على الجهاز ده.');
    } catch (e) { accountStatus(e.message); }
  });
  $('deleteAccountBtn').addEventListener('click', async () => {
    try {
      const data = await api('/api/account/delete', {
        password: $('deletePassword').value,
        emailConfirm: $('deleteEmailConfirm').value.trim(),
        confirm: $('deleteConfirm').checked,
      });
      account = { user: null, csrfToken: null, resetEnabled: account.resetEnabled, encryptedKeyStorageEnabled: account.encryptedKeyStorageEnabled, googleEnabled: account.googleEnabled, serverProviders: account.serverProviders };
      restoreGuestChats();
      accountStatus(data.message);
    } catch (e) { accountStatus(e.message); }
  });
  $('projectFilter').addEventListener('change', async () => {
    if (!account.user) return;
    try {
      await loadServerChats($('projectFilter').value || '');
      renderProjectOptions();
      render();
    } catch (e) { alert(e.message); }
  });
  $('chatProject').addEventListener('change', async () => {
    const chat = activeChat();
    if (!account.user || !chat?.serverId) return;
    try {
      const data = await api(`/api/conversations/${encodeURIComponent(chat.serverId)}`, {
        projectId: $('chatProject').value || null,
      }, 'PATCH');
      chat.projectId = data.conversation.projectId;
      const projectData = await apiGet('/api/projects');
      projects = projectData.projects;
      renderProjects();
    } catch (e) { alert(e.message); }
  });
}


/* ---------------- Khadimi 1.1.0 actions ---------------- */
async function compareModels() {
  const chat = activeChat();
  const typed = $('messageInput').value.trim();
  const lastUser = [...(chat?.messages || [])].reverse().find((m) => m.role === 'user')?.content || '';
  const question = typed || lastUser;
  if (!question) { alert('اكتب سؤالك في مكان الكتابة الأول، وبعدين دوس «قارن بين موديلين».'); $('messageInput').focus(); return; }
  if (!window.confirm('هنبعت نفس السؤال لشركتك الأساسية والبديلة مع بعض بمفاتيحك، وده هيستهلك من حد الشركتين. أكمل؟')) return;
  const btn = $('compareBtn');
  btn.disabled = true; btn.textContent = 'جارٍ المقارنة…';
  try {
    const data = await api('/api/compare-models', byokPayload({ question }));
    $('compareWarning').textContent = data.warning;
    $('comparePrimaryTitle').textContent = `الأساسية: ${data.primary.provider} · ${data.primary.model}`;
    $('compareFallbackTitle').textContent = `البديلة: ${data.fallback.provider} · ${data.fallback.model}`;
    $('comparePrimaryBody').innerHTML = renderMarkdown(data.primary.ok ? data.primary.reply : `## ما نفعش الرد\n\n${data.primary.error}`);
    $('compareFallbackBody').innerHTML = renderMarkdown(data.fallback.ok ? data.fallback.reply : `## ما نفعش الرد\n\n${data.fallback.error}`);
    $('comparePanel').classList.remove('hidden');
    addMessage('user', `قارن بين موديلين في السؤال ده:\n${question}`);
    addMessage('assistant', [
      '## مقارنة بين موديلين',
      '',
      `- ${data.warning}`,
      '',
      `### الأساسية: ${data.primary.provider} · ${data.primary.model}`,
      data.primary.ok ? data.primary.reply : `ما نفعش الرد: ${data.primary.error}`,
      '',
      `### البديلة: ${data.fallback.provider} · ${data.fallback.model}`,
      data.fallback.ok ? data.fallback.reply : `ما نفعش الرد: ${data.fallback.error}`,
    ].join('\n'));
    $('comparePanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    addMessage('assistant', `## ما عرفناش نقارن بين موديلين\n\n${e.message}`);
  } finally {
    btn.disabled = false; btn.textContent = 'قارن بين موديلين';
  }
}
async function reviewLatestReply() {
  const chat = activeChat();
  const messages = chat?.messages || [];
  const assistantIndex = messages.map((m) => m.role).lastIndexOf('assistant');
  if (assistantIndex < 0) { alert('مفيش رد سابق نراجعه. ابعت سؤال وخد رد الأول، وبعدين دوس «راجع الرد».'); return; }
  const reply = messages[assistantIndex].content;
  const question = [...messages.slice(0, assistantIndex)].reverse().find((m) => m.role === 'user')?.content || '';
  const btn = $('reviewBtn');
  btn.disabled = true; btn.textContent = 'جارٍ مراجعة الرد…';
  try {
    const data = await api('/api/review-reply', byokPayload({ question, reply }));
    addMessage('assistant', `## مراجعة آخر رد\n\n${data.review}\n\n- ${data.note}${data.fallbackNote ? `\n- ${data.fallbackNote}` : ''}`);
  } catch (e) {
    addMessage('assistant', `## ما عرفناش نراجع الرد\n\n${e.message}`);
  } finally {
    btn.disabled = false; btn.textContent = 'راجع الرد';
  }
}
async function runDailySummary({ reminderId = '', topic = '', location = '', tasks = '' } = {}) {
  try {
    accountStatus('جارٍ عمل ملخصك اليومي من موضوعك ومهامك ومصادر البحث المتاحة…');
    const data = await api('/api/daily-summary', byokPayload({
      reminderId: reminderId || undefined,
      topic, location, tasks,
      agentTemplate: 'planner',
    }));
    if ($('accountDialog').open) $('accountDialog').close();
    addMessage('user', `اعمل ملخصي اليومي${topic ? ` عن: ${topic}` : ''}${location ? `، والطقس في ${location}` : ''}`);
    addMessage('assistant', data.markdown, {
      sources: data.sources || [], verified: (data.sources || []).length > 0,
      sourceStatus: (data.sources || []).length ? 'verified' : 'unverified-no-search',
      followUps: data.followUps || [],
    });
  } catch (e) {
    accountStatus(e.message);
    addMessage('assistant', `## ما عرفناش نعمل الملخص اليومي\n\n${e.message}`);
  }
}
async function searchProjectKnowledge() {
  const list = $('projectKnowledgeResults');
  const q = $('projectFileSearch').value.trim();
  list.innerHTML = '';
  if (!q) return;
  if (!account.user) { accountStatus('سجّل دخولك الأول عشان تدور في ملفات مشاريعك.'); return; }
  try {
    const data = await apiGet(`/api/project-files/search?q=${encodeURIComponent(q)}`);
    if (!data.results.length) {
      const li = document.createElement('li');
      li.textContent = 'ما لقيناش ملف قريب من كلمات البحث في مشاريعك. جرّب كلمات من نص الملف نفسه.';
      list.appendChild(li);
      return;
    }
    for (const result of data.results) {
      const li = document.createElement('li');
      const span = document.createElement('span');
      const title = document.createElement('strong');
      title.textContent = `📄 ${result.name}`;
      const meta = document.createElement('small');
      meta.textContent = `المشروع: ${result.projectName || 'مشروعك'} · درجة الصلة: ${result.score} · كلمات لقيناها: ${result.matchedTerms.join('، ')}`;
      const snippet = document.createElement('small');
      snippet.textContent = result.snippet;
      span.append(title, meta, snippet);
      const use = document.createElement('button');
      use.type = 'button'; use.className = 'btn secondary';
      use.textContent = selectedProjectFileIds.includes(result.id) ? 'مستخدم في المحادثة ✓' : 'استخدمه في المحادثة';
      use.addEventListener('click', () => {
        if (selectedProjectFileIds.includes(result.id)) {
          selectedProjectFileIds = selectedProjectFileIds.filter((id) => id !== result.id);
          accountStatus('شلت الملف من سياق المحادثة.');
        } else {
          selectedProjectFileIds = [...selectedProjectFileIds.slice(-2), result.id];
          accountStatus('تمام، الملف هيتبعت سياق مع رسالتك الجاية. اقفل حسابي واكتب سؤالك ودوس إرسال.');
        }
        renderProjectFiles();
        searchProjectKnowledge();
      });
      li.append(span, use);
      list.appendChild(li);
    }
    accountStatus(data.note);
  } catch (e) { accountStatus(e.message); }
}


/* ---------------- Background jobs + data analysis ---------------- */
function jobStatusLabel(status) {
  return {
    queued: 'مستنية في الطابور', running: 'شغالة في الخلفية', done: 'خلصت',
    failed: 'وقفت بخطأ', cancelled: 'اتلغت',
  }[status] || status;
}
function renderBackgroundJobs() {
  const list = $('backgroundJobsList');
  if (!list) return;
  list.innerHTML = '';
  if (!account.user) {
    const li = document.createElement('li');
    li.textContent = 'سجّل دخولك عشان تشغّل مهام طويلة في الخلفية وتتابع حالتها.';
    list.appendChild(li);
    return;
  }
  if (!backgroundJobs.length) {
    const li = document.createElement('li');
    li.textContent = 'لسه مفيش مهام خلفية.';
    list.appendChild(li);
    return;
  }
  for (const job of backgroundJobs) {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.textContent = `${job.status === 'done' ? '✅' : job.status === 'failed' ? '⚠️' : job.status === 'cancelled' ? '⏹' : '⏳'} ${job.title} — ${jobStatusLabel(job.status)}${job.progress ? ` · ${job.progress}` : ''}${job.error ? ` · ${job.error}` : ''}`;
    li.appendChild(span);
    if (job.status === 'done') {
      const open = document.createElement('button');
      open.type = 'button'; open.className = 'btn secondary'; open.textContent = 'افتح النتيجة';
      open.addEventListener('click', () => openBackgroundJob(job.id));
      li.appendChild(open);
    }
    if (['queued', 'running'].includes(job.status)) {
      const cancel = document.createElement('button');
      cancel.type = 'button'; cancel.className = 'btn danger'; cancel.textContent = 'إلغاء';
      cancel.addEventListener('click', async () => {
        try {
          const data = await api(`/api/jobs/${encodeURIComponent(job.id)}/cancel`, {});
          backgroundJobs = backgroundJobs.map((j) => j.id === job.id ? data.job : j);
          renderBackgroundJobs();
        } catch (e) { alert(e.message); }
      });
      li.appendChild(cancel);
    }
    list.appendChild(li);
  }
}
async function loadBackgroundJobs({ notify = false } = {}) {
  if (!account.user) { renderBackgroundJobs(); return; }
  const before = new Map(backgroundJobs.map((j) => [j.id, j.status]));
  const data = await apiGet('/api/jobs');
  backgroundJobs = data.jobs || [];
  renderBackgroundJobs();
  if (!notify) return;
  for (const job of backgroundJobs) {
    const previous = before.get(job.id);
    if (!previous || previous === job.status || notifiedJobs.has(job.id)) continue;
    if (!['done', 'failed', 'cancelled'].includes(job.status)) continue;
    notifiedJobs.add(job.id);
    const text = job.status === 'done'
      ? `✅ مهمة الخلفية خلصت: ${job.title}. افتح تبويب المهمة ودوس «افتح النتيجة».`
      : `⚠️ مهمة الخلفية ${jobStatusLabel(job.status)}: ${job.title}${job.error ? ` — ${job.error}` : ''}`;
    $('storageHint').textContent = text;
    if ('Notification' in window && Notification.permission === 'granted') {
      try { new Notification('خادمي — مهمة خلفية', { body: text }); } catch {}
    }
  }
}
setInterval(() => { loadBackgroundJobs({ notify: true }).catch(() => {}); }, 5000);
async function openBackgroundJob(jobId) {
  try {
    const data = await apiGet(`/api/jobs/${encodeURIComponent(jobId)}`);
    const result = data.job.result || {};
    const markdown = result.finalMarkdown || result.markdown
      || `\`\`\`json\n${JSON.stringify(result, null, 2)}\n\`\`\``;
    addMessage('assistant', `## نتيجة مهمة الخلفية: ${data.job.title}\n\n${markdown}`, {
      sources: result.sources || extractLinks(markdown),
      verified: (result.sources || []).length > 0,
      sourceStatus: (result.sources || []).length ? 'verified' : 'unverified-no-search',
      followUps: result.followUps || localFollowUps(data.job.title, markdown),
    });
    document.querySelector('.messages')?.scrollIntoView({ behavior: 'smooth' });
  } catch (e) { alert(e.message); }
}
async function startBackgroundJob(kind, payload, title) {
  if (!account.user) throw new Error('سجّل دخولك الأول عشان تشغّل مهمة في الخلفية وتتابعها في حسابك.');
  const data = await api('/api/jobs', { kind, title, ...payload });
  backgroundJobs.unshift(data.job);
  renderBackgroundJobs();
  alert(data.note);
  loadBackgroundJobs().catch(() => {});
  return data.job;
}
function taskPayloadFromUi() {
  const goal = $('taskGoal').value.trim();
  if (!goal) throw new Error('اكتب هدف المهمة أو سؤال البحث العميق الأول.');
  if ($('taskTemplate').value === 'deep') {
    const query = $('taskQuery').value.trim() || goal;
    const urls = [$('taskUrl').value.trim(), ...$('deepUrls').value.split(/\n+/).map((x) => x.trim())]
      .filter(Boolean).slice(0, 3);
    return {
      kind: 'deep-research', title: `بحث عميق موثق: ${query}`,
      payload: byokPayload({ query, urls, agentTemplate: 'researcher' }),
    };
  }
  const query = $('taskQuery').value.trim() || goal;
  const steps = [];
  if ($('taskAcademic').checked) steps.push({ type: 'academic', query });
  if ($('taskWeb').checked) steps.push({ type: 'web', query });
  if ($('taskRead').checked) steps.push({ type: 'read', url: $('taskUrl').value.trim() });
  if ($('taskCode').checked) steps.push({ type: 'code', language: $('taskCodeLang').value, code: $('taskCodeText').value });
  if ($('taskGithub').checked) steps.push({ type: 'github', repo: $('taskRepo').value.trim() });
  if (!steps.length) throw new Error('اختار خطوة أداة واحدة على الأقل.');
  return {
    kind: 'task', title: goal,
    payload: byokPayload({ goal, steps }),
  };
}
async function analyzeDataFromUi() {
  const file = $('dataFileInput').files?.[0];
  const box = $('dataAnalysisResult');
  if (!file) { alert('اختار ملف CSV أو XLSX الأول.'); return; }
  if (file.size > 6 * 1024 * 1024) { alert('الملف أكبر من 6MB. قسّمه وحاول تاني.'); return; }
  const isXlsx = /\.xlsx$/i.test(file.name);
  const btn = $('analyzeDataBtn');
  btn.disabled = true; btn.textContent = 'جارٍ التحليل…';
  try {
    const payload = {
      name: file.name,
      format: isXlsx ? 'xlsx' : 'csv',
      chartType: $('dataChartType').value,
      ...(isXlsx ? { dataBase64: await fileToBase64(file) } : { text: await file.text() }),
    };
    const data = await api('/api/data/analyze', payload);
    lastChartSvg = data.chart?.svg || '';
    $('downloadChartBtn').disabled = !lastChartSvg;
    box.innerHTML = '';
    const title = document.createElement('h3');
    title.textContent = `تحليل ${data.name}: ${data.rows} صف`;
    box.appendChild(title);
    const list = document.createElement('ul');
    for (const insight of data.insights || []) {
      const li = document.createElement('li');
      li.textContent = insight;
      list.appendChild(li);
    }
    box.appendChild(list);
    const table = document.createElement('table');
    table.className = 'data-table';
    const head = document.createElement('tr');
    for (const text of ['العمود', 'النوع', 'العدد', 'الناقص', 'المتوسط/الأكتر تكرارًا', 'الوسيط/الفريد']) {
      const th = document.createElement('th'); th.textContent = text; head.appendChild(th);
    }
    table.appendChild(head);
    for (const column of data.columns) {
      const tr = document.createElement('tr');
      const cells = [
        column.name,
        column.type === 'numeric' ? 'رقمي' : 'تصنيفي',
        column.count,
        column.missing,
        column.type === 'numeric' ? column.mean : (column.top?.[0] ? `${column.top[0].value} (${column.top[0].count})` : '—'),
        column.type === 'numeric' ? column.median : column.unique,
      ];
      for (const value of cells) {
        const td = document.createElement('td'); td.textContent = String(value ?? '—'); tr.appendChild(td);
      }
      table.appendChild(tr);
    }
    box.appendChild(table);
    if (data.correlation) {
      const p = document.createElement('p');
      p.className = 'hint';
      p.textContent = `الارتباط بين «${data.correlation.columns[0]}» و«${data.correlation.columns[1]}»: ${data.correlation.value ?? 'غير محسوب'} (${data.correlation.pairs} صف). ${data.correlation.note}`;
      box.appendChild(p);
    }
    if (lastChartSvg) {
      const chart = document.createElement('div');
      chart.innerHTML = lastChartSvg;
      box.appendChild(chart);
    }
    const note = document.createElement('p');
    note.className = 'hint';
    note.textContent = data.note;
    box.appendChild(note);
    addMessage('assistant', `## تحليل بيانات: ${data.name}\n\n${(data.insights || []).map((x) => `- ${x}`).join('\n')}\n\n- ${data.note}`, {
      sources: [], sourceStatus: 'unverified-no-search',
      followUps: localFollowUps('تحليل بيانات', (data.insights || []).join('\n')),
    });
  } catch (e) {
    box.textContent = e.message;
  } finally {
    btn.disabled = false; btn.textContent = 'حلّل البيانات وارسم';
  }
}

/* ---------------- Phase 5: quick tools, templates, shortcuts ---------------- */
function initQuickTools() {
  const tools = window.KhadimiQuickTools;
  if (!tools) return;
  const fillUnits = () => {
    const category = $('unitCategory').value;
    const entries = Object.entries(tools.UNITS[category].units);
    for (const select of [$('unitFrom'), $('unitTo')]) {
      select.innerHTML = '';
      for (const [value, [label]] of entries) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        select.appendChild(option);
      }
    }
    $('unitFrom').selectedIndex = 0;
    $('unitTo').selectedIndex = Math.min(1, entries.length - 1);
  };
  fillUnits();
  $('unitCategory').addEventListener('change', fillUnits);
  $('calcBtn').addEventListener('click', () => {
    try { $('calcResult').textContent = `النتيجة: ${tools.calculate($('calcInput').value).toLocaleString('ar-EG')}`; }
    catch (e) { $('calcResult').textContent = e.message; }
  });
  $('calcInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('calcBtn').click(); }
  });
  $('unitBtn').addEventListener('click', () => {
    try {
      const category = $('unitCategory').value;
      const from = $('unitFrom').value;
      const to = $('unitTo').value;
      const result = tools.convertUnit(category, $('unitValue').value, from, to);
      $('unitResult').textContent = `النتيجة: ${result.toLocaleString('ar-EG')} ${tools.UNITS[category].units[to][0]}`;
    } catch (e) { $('unitResult').textContent = e.message; }
  });
  $('wordCountBtn').addEventListener('click', () => {
    const stats = tools.textStats($('wordCountInput').value);
    $('wordCountResult').textContent = `الكلمات: ${stats.words} · الحروف: ${stats.characters} · الحروف من غير مسافات: ${stats.charactersNoSpaces} · الجمل: ${stats.sentences} · وقت قراءة تقريبي: ${stats.readingMinutes} دقيقة`;
  });
  $('passwordBtn').addEventListener('click', () => {
    $('passwordResult').value = tools.generatePassword($('passwordLength').value, $('passwordSymbols').checked);
  });
  $('passwordCopyBtn').addEventListener('click', () => {
    if (!$('passwordResult').value) { alert('دوس «اعمل كلمة سر» الأول.'); return; }
    copyText($('passwordResult').value, $('passwordCopyBtn'));
  });
}
const TASK_TEMPLATES = {
  deep: { goal: 'ابحث بحثًا عميقًا موثقًا عن: ', academic: true, web: true, read: true, code: false, github: false },
  study: { goal: 'ابحث عن الموضوع ده من مصادر موثقة، واشرحه لي ببساطة وبأمثلة، وبعدين اعمل لي أسئلة مراجعة: ', academic: true, web: true, read: false, code: false, github: false },
  work: { goal: 'رتّب لي خطة شغل عملية خطوة خطوة للهدف ده، مع أولويات ومخاطر وبدائل: ', academic: false, web: true, read: false, code: false, github: false },
  compare: { goal: 'قارن بين الاختيارات دي من مصادر موثقة: السعر والجودة والعيوب، وقول لي أنسب اختيار وليه: ', academic: false, web: true, read: false, code: false, github: false },
  travel: { goal: 'خطط لي رحلة بسيطة بميزانية تقريبية وأماكن ومواصلات ونصايح عملية: ', academic: false, web: true, read: false, code: false, github: false },
  money: { goal: 'ساعدني أرتّب مصاريفي وميزانيتي، وابحث عن أسعار أو معلومات لازمة لو احتجت: ', academic: false, web: true, read: false, code: false, github: false },
  code: { goal: 'اشرح لي الكود أو الخطأ ده ببساطة، وجرّب مثال صغير لو ينفع، وقول لي الإصلاح خطوة خطوة: ', academic: false, web: false, read: false, code: true, github: false },
};
function initTaskTemplates() {
  $('taskTemplate').addEventListener('change', () => {
    const template = TASK_TEMPLATES[$('taskTemplate').value];
    if (!template) return;
    $('taskGoal').value = template.goal;
    $('taskAcademic').checked = template.academic;
    $('taskWeb').checked = template.web;
    $('taskRead').checked = template.read;
    $('taskCode').checked = template.code;
    $('taskGithub').checked = template.github;
    $('taskGoal').focus();
  });
}

/* ---------------- Wire up ---------------- */
$('newChatBtn').addEventListener('click', newChat);
let searchTimer = null;
$('searchChats').addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = $('searchChats').value.trim();
  if (!account.user) { $('chatSearchResults').innerHTML = ''; renderChatList(); return; }
  if (!q) { $('chatSearchResults').innerHTML = ''; return; }
  searchTimer = setTimeout(async () => {
    try {
      const projectId = $('projectFilter').value || '';
      const data = await apiGet(`/api/conversations/search?q=${encodeURIComponent(q)}&projectId=${encodeURIComponent(projectId)}`);
      const list = $('chatSearchResults');
      list.innerHTML = '';
      if (!data.results.length) {
        const li = document.createElement('li');
        li.textContent = 'ما لقيناش محادثة قديمة قريبة من كلمات البحث.';
        list.appendChild(li);
        return;
      }
      for (const result of data.results) {
        const li = document.createElement('li');
        const span = document.createElement('span');
        const title = document.createElement('strong');
        title.textContent = result.title;
        const meta = document.createElement('small');
        meta.textContent = `${result.projectName ? `المشروع: ${result.projectName} · ` : ''}${result.messageCount} رسالة · درجة الصلة: ${result.score}`;
        const snippet = document.createElement('small');
        snippet.textContent = result.snippet;
        span.append(title, meta, snippet);
        const open = document.createElement('button');
        open.type = 'button'; open.className = 'btn secondary'; open.textContent = 'افتح المحادثة';
        open.addEventListener('click', async () => {
          try {
            const loaded = await apiGet(`/api/conversations/${encodeURIComponent(result.conversationId)}`);
            const chat = { ...loaded.conversation, serverId: loaded.conversation.id };
            chats = [chat, ...chats.filter((c) => c.id !== chat.id)];
            activeId = chat.id;
            $('sidebar').classList.remove('open');
            render(); restoreDraft(); closeSidebar();
          } catch (e) { alert(e.message); }
        });
        li.append(span, open);
        list.appendChild(li);
      }
    } catch (e) { alert(e.message); }
  }, 300);
});
$('composer').addEventListener('submit', sendMessage);
$('toolForm').addEventListener('submit', runTool);
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => setTool(t.dataset.tool)));
$('fileInput').addEventListener('change', handleFile);
$('exportMdBtn').addEventListener('click', () => exportChat('md'));
$('exportJsonBtn').addEventListener('click', () => exportChat('json'));
$('printBtn').addEventListener('click', () => window.print());
$('exportDocxBtn').addEventListener('click', () => exportOffice('docx'));
$('exportXlsxBtn').addEventListener('click', () => exportOffice('xlsx'));
$('exportPptxBtn').addEventListener('click', () => exportOffice('pptx'));
$('exportCsvBtn').addEventListener('click', () => exportOffice('csv'));
$('exportTaskMdBtn').addEventListener('click', () => exportTaskLog('md'));
$('exportTaskJsonBtn').addEventListener('click', () => exportTaskLog('json'));
$('deleteChatBtn').addEventListener('click', async () => {
  const chat = activeChat();
  if (!chat) return;
  if (!confirm(`حذف «${chat.title}» نهائيًا${account.user ? ' من حسابك' : ' من هذا المتصفح'}؟`)) return;
  if (account.user && chat.serverId) {
    try { await api(`/api/conversations/${encodeURIComponent(chat.serverId)}`, {}, 'DELETE'); }
    catch (e) { alert(e.message); return; }
  }
  chats = chats.filter((c) => c.id !== chat.id);
  activeId = chats[0]?.id || null;
  saveChats(); render();
});
$('settingsBtn').addEventListener('click', () => { closeMore(); openSettings(); });
$('easyModeBtn').addEventListener('click', async () => {
  closeMore();
  try { await setEasyMode(!settings().easyMode); }
  catch (e) { alert(e.message); }
});
$('compareBtn').addEventListener('click', () => { closeMore(); compareModels(); });
$('reviewBtn').addEventListener('click', () => { closeMore(); reviewLatestReply(); });
$('compareCloseBtn').addEventListener('click', () => $('comparePanel').classList.add('hidden'));
$('stopStreamBtn').addEventListener('click', () => streamController?.abort());
document.querySelectorAll('.prompt-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    $('messageInput').value = chip.dataset.prompt || '';
    $('messageInput').focus();
    updateComposerReady();
    $('composer').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
});
$('sidebarCreateProjectBtn').addEventListener('click', async () => {
  if (!account.user) { alert('سجّل دخولك الأول عشان تعمل مشاريع منفصلة لكل موضوع في حسابك.'); return; }
  try {
    await api('/api/projects', { name: $('sidebarProjectName').value.trim() });
    $('sidebarProjectName').value = '';
    const data = await apiGet('/api/projects');
    projects = data.projects;
    renderProjects();
    alert('المشروع اتعمل. اختاره من قائمة المشروع فوق عشان تشوف محادثاته لوحدها.');
  } catch (e) { alert(e.message); }
});
$('backgroundTaskBtn').addEventListener('click', async () => {
  try {
    const job = taskPayloadFromUi();
    await startBackgroundJob(job.kind, job.payload, job.title);
  } catch (e) { alert(e.message); }
});
$('refreshJobsBtn').addEventListener('click', () => loadBackgroundJobs({ notify: true }).catch((e) => alert(e.message)));
$('analyzeDataBtn').addEventListener('click', analyzeDataFromUi);
$('downloadChartBtn').addEventListener('click', () => {
  if (lastChartSvg) download('khadimi-chart.svg', lastChartSvg, 'image/svg+xml;charset=utf-8');
});
$('deepResearchChip').addEventListener('click', () => {
  showTools();
  setTool('task');
  $('taskTemplate').value = 'deep';
  $('taskTemplate').dispatchEvent(new Event('change'));
  document.querySelector('.tools').scrollIntoView({ behavior: 'smooth' });
});
$('dailySummaryChip').addEventListener('click', () => {
  if (account.user) { renderAccount(); $('accountDialog').showModal(); accountStatus('اختار «ملخص يومي» واكتب الموضوع والمكان ومهامك، وبعدين جدوله أو دوس «اعمل الملخص دلوقتي».'); }
  else runDailySummary({});
});
$('saveSettingsBtn').addEventListener('click', saveSettings);
$('clearKeyBtn').addEventListener('click', () => {
  setSessionKey($('providerSelect').value, '');
  $('apiKeyInput').value = '';
  updateModeBadge();
});
$('providerSelect').addEventListener('change', () => {
  refreshModelSuggestions();
  const provider = $('providerSelect').value;
  const cfg = settings();
  $('modelInput').value = provider === cfg.provider ? cfg.model : MODEL_DEFAULTS[provider][0];
  $('apiKeyInput').value = getSessionKey(provider);
});
$('menuBtn').addEventListener('click', () => ($('sidebar').classList.contains('open') ? closeSidebar() : openSidebar()));
$('sidebarCloseBtn')?.addEventListener('click', closeSidebar);
$('sidebarBackdrop')?.addEventListener('click', closeSidebar);
function closeMore() { const d = $('moreDialog'); if (d?.open) d.close(); }
$('moreBtn')?.addEventListener('click', () => $('moreDialog')?.showModal());
$('moreCloseBtn')?.addEventListener('click', closeMore);
$('moreNewChatBtn')?.addEventListener('click', () => { closeMore(); newChat(); });
$('moreToolsBtn')?.addEventListener('click', () => {
  closeMore();
  const section = $('toolsSection');
  const show = section.classList.contains('hidden');
  section.classList.toggle('hidden', !show);
  if (show) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
});
$('morePromptsBtn')?.addEventListener('click', () => {
  closeMore();
  const section = $('promptLibrary');
  const show = section.classList.contains('hidden');
  section.classList.toggle('hidden', !show);
  if (show) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
});
$('modelSwitch')?.addEventListener('change', (event) => {
  const [provider, ...rest] = String(event.target.value).split('|');
  switchModel(provider, rest.join('|'));
});
renderModelSwitch();
$('messageInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('composer').requestSubmit();
});
document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    $('sidebar').classList.add('open');
    $('searchChats').focus();
  } else if (mod && e.shiftKey && e.key.toLowerCase() === 'n') {
    e.preventDefault();
    newChat();
  } else if (e.key === 'Escape') {
    closeSidebar();
  }
});
$('themeSelect').addEventListener('change', () => {
  localStorage.setItem(LS_SETTINGS, JSON.stringify({ ...savedUiSettings(), theme: $('themeSelect').value }));
  applyAppearance();
});
$('fontSizeSelect').addEventListener('change', () => {
  localStorage.setItem(LS_SETTINGS, JSON.stringify({ ...savedUiSettings(), fontScale: $('fontSizeSelect').value }));
  applyAppearance();
});

if (!chats.length) {
  chats = [{ id: `c-${Date.now()}`, title: 'محادثة جديدة', createdAt: new Date().toISOString(), messages: [] }];
  activeId = chats[0].id;
  saveChats();
}
setTool('academic');
applyAppearance();
initQuickTools();
initTaskTemplates();
initWizard();
initAccountUi();
render();
initAccount();
restoreDraft();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

/* PWA install: use the browser prompt when offered; otherwise explain the
 * one manual step in simple words. Installing needs the public HTTPS link. */
let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  for (const id of ['installBtn', 'welcomeInstallBtn']) {
    if ($(id)) $(id).textContent = 'ثبّت خادمي على موبايلك';
  }
});
window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  for (const id of ['installBtn', 'welcomeInstallBtn']) {
    if ($(id)) $(id).textContent = 'خادمي متثبت ✓';
  }
});
if (window.matchMedia('(display-mode: standalone)').matches) {
  for (const id of ['installBtn', 'welcomeInstallBtn']) $(id)?.classList.add('hidden');
}
async function installApp() {
  if (window.matchMedia('(display-mode: standalone)').matches) {
    alert('خادمي مفتوح دلوقتي كتطبيق متثبت على جهازك. تمام كده.');
    return;
  }
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice.catch(() => null);
    deferredInstallPrompt = null;
    return;
  }
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  alert(isIos
    ? 'عشان تثبّت خادمي على آيفون:\n1) دوس زر المشاركة تحت في Safari.\n2) اختار «إضافة إلى الشاشة الرئيسية».\n3) دوس «إضافة».\nلازم تكون فاتح لينك خادمي العام الآمن (HTTPS).'
    : 'عشان تثبّت خادمي:\n1) دوس النقط اللي فوق في المتصفح.\n2) اختار «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».\n3) دوس «تثبيت».\nلازم تكون فاتح لينك خادمي العام الآمن (HTTPS).');
}
for (const id of ['installBtn', 'welcomeInstallBtn']) {
  $(id)?.addEventListener('click', installApp);
}

/* ---------------- Phase 4: media, sources, record bar, TTS ---------------- */
async function fileToBase64(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < buf.length; i += 0x8000) {
    binary += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}
function blobToBase64(blob) { return fileToBase64(blob); }
function keyForProvider(providerId) {
  // Keys are stored per provider in this session, so a key is only ever
  // sent to its own provider. The server may also use an encrypted saved
  // key for that provider.
  return getSessionKey(providerId);
}
function updateComposerReady() {
  const input = $('messageInput');
  const ready = Boolean(input.value.trim() || pendingAttachment);
  const recording = document.body.classList.contains('recording');
  $('sendBtn').classList.toggle('ready', ready);
  $('sendBtn').classList.toggle('hidden', !ready || recording);
  $('recordBtn').classList.toggle('hidden', ready && !recording);
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
}
function openSidebar(focusSearch = false) {
  $('sidebar').classList.add('open');
  $('sidebarBackdrop')?.classList.remove('hidden');
  if (focusSearch) setTimeout(() => $('searchChats').focus(), 60);
}
function closeSidebar() {
  $('sidebar').classList.remove('open');
  $('sidebarBackdrop')?.classList.add('hidden');
}
function populateVoices() {
  const select = $('voiceSelect');
  if (!select || !('speechSynthesis' in window)) return;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}'); } catch {}
  const voices = speechSynthesis.getVoices();
  select.innerHTML = '<option value="">الصوت الافتراضي في متصفحك</option>';
  voices.forEach((v) => {
    const opt = document.createElement('option');
    opt.value = v.voiceURI;
    opt.textContent = `${v.name} (${v.lang})`;
    select.appendChild(opt);
  });
  select.value = saved.voiceURI || '';
  $('voiceRate').value = saved.voiceRate || 1;
  updateVoiceRateLabel();
}
function updateVoiceRateLabel() {
  const rate = Number($('voiceRate').value) || 1;
  $('voiceRateLabel').textContent = rate < 0.9 ? 'بطيئة' : rate > 1.1 ? 'سريعة' : 'عادية';
}
async function withButton(btn, busyText, fn) {
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = busyText;
  try { return await fn(); }
  finally { btn.disabled = false; btn.textContent = old; }
}
function mediaError(title, e) {
  addMessage('assistant', `## ${title}\n\n${e.message}`);
}

/* Image analysis / OCR */
let mediaImageFile = null;
$('mediaImageInput').addEventListener('change', (event) => {
  mediaImageFile = event.target.files?.[0] || null;
  const box = $('mediaImagePreview');
  box.innerHTML = '';
  if (!mediaImageFile) { box.classList.add('hidden'); return; }
  const img = document.createElement('img');
  img.alt = `معاينة ${mediaImageFile.name}`;
  img.src = URL.createObjectURL(mediaImageFile);
  box.appendChild(img);
  box.classList.remove('hidden');
});
$('analyzeImageBtn').addEventListener('click', async (event) => {
  try {
    if (!mediaImageFile) throw new Error('اختار صورة الأول من زر اختيار الصورة.');
    if (mediaImageFile.size > 4 * 1024 * 1024) throw new Error('الصورة أكبر من 4MB. اختار صورة أصغر.');
    const question = $('mediaImageQuestion').value.trim()
      || ($('mediaImageMode').value === 'ocr' ? 'اقرأ النص اللي في الصورة' : 'اشرح الصورة ببساطة');
    const mode = $('mediaImageMode').value;
    addMessage('user', `🖼 ${mediaImageFile.name}\n${question}`);
    const d = await withButton(event.currentTarget, 'جارٍ تحليل الصورة…', async () => {
      const { provider, model } = settings();
      return api('/api/media/image', {
        provider, model, mode, question,
        apiKey: getSessionKey(),
        images: [{
          name: mediaImageFile.name, mimeType: mediaImageFile.type,
          dataBase64: await fileToBase64(mediaImageFile),
        }],
      });
    });
    addMessage('assistant', `## ${mode === 'ocr' ? 'النص اللي في الصورة' : 'تحليل الصورة'}\n\n${d.reply}\n\n- ${d.note}`);
  } catch (e) { mediaError('ما عرفناش نحلّل الصورة', e); }
});

/* Image generation */
$('generateImageBtn').addEventListener('click', async (event) => {
  try {
    const prompt = $('imageGenPrompt').value.trim();
    if (!prompt) throw new Error('اكتب وصف الصورة اللي عايز ترسمها الأول.');
    const provider = $('imageGenProvider').value;
    addMessage('user', `🎨 ارسم صورة: ${prompt}`);
    const d = await withButton(event.currentTarget, 'جارٍ رسم الصورة…', () => api('/api/media/generate-image', {
      provider,
      imageModel: $('imageGenModel').value.trim(),
      apiKey: keyForProvider(provider),
      prompt,
    }));
    const box = $('generatedImageBox');
    box.innerHTML = '';
    const img = document.createElement('img');
    img.alt = `صورة مرسومة: ${prompt}`;
    img.src = d.dataBase64 ? `data:${d.mimeType};base64,${d.dataBase64}` : d.imageUrl;
    box.appendChild(img);
    const actions = document.createElement('div');
    actions.className = 'generated-actions';
    const downloadLink = document.createElement('a');
    downloadLink.className = 'btn secondary';
    downloadLink.textContent = 'نزّل الصورة';
    downloadLink.href = img.src;
    downloadLink.download = 'khadimi-image.png';
    downloadLink.target = '_blank';
    downloadLink.rel = 'noopener noreferrer';
    actions.appendChild(downloadLink);
    box.appendChild(actions);
    box.classList.remove('hidden');
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    addMessage('assistant', `## الصورة اترسمت\n\nشوفها فوق في تبويب الوسائط، وتقدر تنزّلها من زر «نزّل الصورة».\n\n- ${d.note}\n- ${d.warning}`);
  } catch (e) { mediaError('ما عرفناش نرسم الصورة', e); }
});

/* Audio file transcription */
let mediaAudioFile = null;
let mediaAudioDuration = null;
$('mediaAudioInput').addEventListener('change', (event) => {
  mediaAudioFile = event.target.files?.[0] || null;
  mediaAudioDuration = null;
  const player = $('mediaAudioPreview');
  if (!mediaAudioFile) { player.classList.add('hidden'); player.removeAttribute('src'); return; }
  player.src = URL.createObjectURL(mediaAudioFile);
  player.classList.remove('hidden');
  player.onloadedmetadata = () => { mediaAudioDuration = player.duration; };
});
async function transcribeBlob(blob, { name, durationSeconds, language }) {
  return api('/api/media/transcribe', {
    apiKey: keyForProvider('groq'),
    audioModel: 'whisper-large-v3-turbo',
    language: language || 'ar',
    audio: {
      name,
      mimeType: blob.type || 'audio/webm',
      durationSeconds: durationSeconds ?? undefined,
      dataBase64: await blobToBase64(blob),
    },
  });
}
$('transcribeAudioBtn').addEventListener('click', async (event) => {
  try {
    if (!mediaAudioFile) throw new Error('اختار ملف صوت الأول، أو سجّل من الميكروفون تحت.');
    if (mediaAudioFile.size > 10 * 1024 * 1024) throw new Error('ملف الصوت أكبر من 10MB. اختار ملف أصغر أو قسّمه.');
    addMessage('user', `🎙 فرّغ الصوت ده لنص: ${mediaAudioFile.name}`);
    const d = await withButton(event.currentTarget, 'جارٍ تفريغ الصوت…', () => transcribeBlob(mediaAudioFile, {
      name: mediaAudioFile.name,
      durationSeconds: mediaAudioDuration,
      language: $('mediaAudioLang').value,
    }));
    addMessage('assistant', `## نص الصوت\n\n${d.text}\n\n- ${d.note}`);
  } catch (e) { mediaError('ما عرفناش نفرّغ الصوت', e); }
});

/* Video frames */
let mediaVideoFile = null;
$('mediaVideoInput').addEventListener('change', (event) => {
  mediaVideoFile = event.target.files?.[0] || null;
  const player = $('mediaVideoPreview');
  $('mediaVideoThumbs').innerHTML = '';
  if (!mediaVideoFile) {
    player.classList.add('hidden');
    $('mediaVideoInfo').textContent = '';
    return;
  }
  player.src = URL.createObjectURL(mediaVideoFile);
  player.classList.remove('hidden');
  player.onloadedmetadata = () => {
    const mins = Math.floor(player.duration / 60);
    const secs = Math.round(player.duration % 60);
    $('mediaVideoInfo').textContent = `مدة الفيديو: ${mins} دقيقة و${secs} ثانية. الفيديو نفسه مش بيتبعت؛ هناخد لقطات منه هنا في متصفحك ونبعت اللقطات بس للتحليل بمفتاحك.`;
  };
});
async function extractVideoFrames(count) {
  const player = $('mediaVideoPreview');
  if (!mediaVideoFile || !player.duration) throw new Error('اختار فيديو واستنى يتحمّل الأول.');
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 768 / (player.videoWidth || 768));
  canvas.width = Math.max(2, Math.round((player.videoWidth || 640) * scale));
  canvas.height = Math.max(2, Math.round((player.videoHeight || 360) * scale));
  const ctx = canvas.getContext('2d');
  const frames = [];
  const wasPaused = player.paused;
  player.pause();
  for (let i = 0; i < count; i++) {
    const at = player.duration * ((i + 0.5) / count);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('الفيديو أخد وقت طويل في تجهيز لقطة. جرّب فيديو أقصر.')), 15000);
      player.onseeked = () => { clearTimeout(timer); resolve(); };
      player.currentTime = Math.min(at, Math.max(0, player.duration - 0.05));
    });
    ctx.drawImage(player, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
    frames.push({
      name: `لقطة ${i + 1} عند ${Math.round(at)} ثانية`,
      mimeType: 'image/jpeg',
      dataBase64: dataUrl.split(',')[1],
      preview: dataUrl,
      atSeconds: Math.round(at),
    });
  }
  if (!wasPaused) player.play().catch(() => {});
  return frames;
}
$('analyzeVideoBtn').addEventListener('click', async (event) => {
  try {
    if (!mediaVideoFile) throw new Error('اختار فيديو الأول.');
    const count = Number($('mediaVideoFrames').value) || 5;
    const question = $('mediaVideoQuestion').value.trim() || 'إيه اللي بيحصل في اللقطات دي بالترتيب؟';
    addMessage('user', `🎬 حلّل لقطات من الفيديو: ${mediaVideoFile.name}\n${question}`);
    const d = await withButton(event.currentTarget, 'جارٍ أخذ اللقطات وتحليلها…', async () => {
      const frames = await extractVideoFrames(count);
      const strip = $('mediaVideoThumbs');
      strip.innerHTML = '';
      frames.forEach((f) => {
        const img = document.createElement('img');
        img.src = f.preview;
        img.alt = f.name;
        strip.appendChild(img);
      });
      const { provider, model } = settings();
      return api('/api/media/image', {
        provider, model, mode: 'describe',
        question: `${question}\nدي ${frames.length} لقطات من فيديو بالترتيب الزمني (${frames.map((f) => f.name).join('، ')}). اشرح اللي بيحصل واذكر رقم اللقطة، وقول صراحة إن ده من لقطات ثابتة مش الفيديو كله.`,
        apiKey: getSessionKey(),
        images: frames.map(({ name, mimeType, dataBase64 }) => ({ name, mimeType, dataBase64 })),
      });
    });
    addMessage('assistant', `## تحليل لقطات الفيديو\n\n${d.reply}\n\n- ده تحليل لقطات ثابتة، مش فهم للفيديو كله ولا لصوته.\n- ${d.note}`);
  } catch (e) { mediaError('ما عرفناش نحلّل الفيديو', e); }
});

/* Religious sources + classical explanation */
function formatSourceLinks(links) {
  if (!links?.length) return '';
  return ['', '**روابط من المصادر نفسها:**',
    ...links.map((l) => `- ${l.title}: ${l.url}${l.note ? `\n  ${l.note}` : ''}`)].join('\n');
}
$('quranBtn').addEventListener('click', async (event) => {
  try {
    const query = $('quranQuery').value.trim();
    if (!query) throw new Error('اكتب رقم آية زي 2:255، أو رقم سورة، أو كلمة للبحث.');
    addMessage('user', `قرآن وتفسير: ${query}`);
    const d = await withButton(event.currentTarget, 'جارٍ البحث…',
      () => api('/api/sources/quran', { query, tafsirKey: $('quranTafsir').value }));
    const lines = ['## القرآن والتفسير — Quran.com', ''];
    if (d.message) lines.push(d.message, '');
    (d.results || []).forEach((r) => {
      lines.push(`**${r.chapterName || `سورة ${r.chapter}`}${r.verseKey ? ` — الآية ${r.verseKey}` : ''}**`, '', r.text, '', `- المصدر: ${r.source}`, `- الرابط: ${r.url}`);
      if (r.note) lines.push(`- ${r.note}`);
      (r.tafsirs || []).forEach((t) => {
        lines.push('', `**${t.label}:**`, '', t.text, '', `- رابط الآية والتفسير: ${t.url}`);
      });
      lines.push('');
    });
    if (d.errors?.length) lines.push('**حاجات ما كملتش صراحة:**', ...d.errors.map((e) => `- ${e}`), '');
    lines.push(formatSourceLinks(d.links));
    addMessage('assistant', lines.join('\n'));
  } catch (e) { mediaError('ما عرفناش نجيب من Quran.com', e); }
});
$('sunnahBtn').addEventListener('click', async (event) => {
  try {
    const collection = $('sunnahCollection').value;
    const hadithNumber = $('sunnahNumber').value.trim();
    if (!hadithNumber) throw new Error('اكتب رقم الحديث الأول.');
    addMessage('user', `حديث: ${collection} ${hadithNumber}`);
    const d = await withButton(event.currentTarget, 'جارٍ البحث…',
      () => api('/api/sources/sunnah', { collection, hadithNumber, query: `${collection} ${hadithNumber}` }));
    const lines = ['## الحديث — Sunnah.com', ''];
    if (d.message) lines.push(d.message, '');
    (d.results || []).forEach((r) => {
      lines.push(`**${r.collection} — حديث رقم ${r.hadithNumber}**`, '');
      if (r.chapter) lines.push(`الباب: ${r.chapter}`, '');
      lines.push(r.text, '');
      if (r.grade) lines.push(`- الدرجة كما في المصدر: ${r.grade}`);
      lines.push(`- المصدر: ${r.source}`, `- الرابط: ${r.url}`, '');
    });
    lines.push(formatSourceLinks(d.links));
    addMessage('assistant', lines.join('\n'));
  } catch (e) { mediaError('ما عرفناش نجيب من Sunnah.com', e); }
});
$('explainBtn').addEventListener('click', async (event) => {
  try {
    const text = $('explainText').value.trim();
    if (!text) throw new Error('الصق النص الفصيح اللي عايز شرحه الأول.');
    addMessage('user', `اشرح النص ده بالمصري البسيط:\n\n${text}`);
    const { provider, model } = settings();
    const d = await withButton(event.currentTarget, 'جارٍ الشرح…', () => api('/api/sources/explain', {
      text,
      sourceLabel: $('explainSource').value.trim(),
      sourceUrl: $('explainUrl').value.trim(),
      provider, model,
      apiKey: getSessionKey(),
      profile: localStorage.getItem(LS_PROFILE) || '',
    }));
    addMessage('assistant', d.explained
      ? `## الشرح بالمصري البسيط\n\n${d.explanation}\n\n- ${d.message}${d.sourceUrl ? `\n- رابط المصدر: ${d.sourceUrl}` : ''}`
      : `## النص ومصدره\n\n${d.text}\n\n- ${d.message}`);
  } catch (e) { mediaError('ما عرفناش نشرح النص', e); }
});

/* Big record button next to the writing box (Khadimi identity).
 * Stop / listen / send / cancel. On transcription failure the record
 * stays in the panel so it is never lost. Browser speech recognition,
 * when available, listens live as a fallback transcript. */
const recordState = {
  recorder: null, stream: null, chunks: [], blob: null, url: '',
  startedAt: 0, timer: null, recognition: null, liveTranscript: '',
};
function setRecordUi(state, message) {
  $('recordPanel').classList.toggle('hidden', state === 'idle');
  $('recordBtn').classList.toggle('recording', state === 'recording');
  $('recordBtn').textContent = state === 'recording' ? '⏹' : '🎙';
  $('recordBtn').setAttribute('aria-label', state === 'recording' ? 'إيقاف الريكورد' : 'سجّل ريكورد بصوتك');
  document.body.classList.toggle('recording', state === 'recording');
  updateComposerReady();
  $('recordStopBtn').classList.toggle('hidden', state !== 'recording');
  $('recordSendBtn').classList.toggle('hidden', state !== 'ready');
  $('recordCancelBtn').classList.toggle('hidden', state === 'idle');
  if (message) $('recordStatus').textContent = message;
}
function stopRecordTracks() {
  recordState.stream?.getTracks().forEach((t) => t.stop());
  recordState.stream = null;
  clearInterval(recordState.timer);
  try { recordState.recognition?.stop(); } catch {}
  recordState.recognition = null;
}
function clearRecord(message) {
  stopRecordTracks();
  recordState.recorder = null;
  recordState.chunks = [];
  recordState.blob = null;
  recordState.liveTranscript = '';
  if (recordState.url) URL.revokeObjectURL(recordState.url);
  recordState.url = '';
  const preview = $('recordPreview');
  preview.classList.add('hidden');
  preview.removeAttribute('src');
  setRecordUi('idle', message || 'دوس الميكروفون عشان تسجّل.');
}
async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    setRecordUi('ready',
      'المتصفح ده مش بيدعم التسجيل من هنا. ارفع ملف صوت من زر المشبك، أو جرّب متصفح تاني.');
    $('recordSendBtn').classList.add('hidden');
    return;
  }
  setRecordUi('ready', 'هنطلب إذن الميكروفون دلوقتي. لو ظهر سؤال، دوس «سماح» عشان نعرف نسجّل صوتك.');
  $('recordSendBtn').classList.add('hidden');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    setRecordUi('ready',
      e.name === 'NotAllowedError'
        ? 'الميكروفون مقفول أو الإذن اترفض. افتح إعدادات الموقع في متصفحك واسمح بالميكروفون، وبعدين دوس ريكورد تاني. أو ارفع ملف صوت من زر المشبك.'
        : `ما عرفناش نفتح الميكروفون (${e.message}). اتأكد إن في مايك شغال، أو ارفع ملف صوت من زر المشبك.`);
    $('recordSendBtn').classList.add('hidden');
    return;
  }
  recordState.stream = stream;
  recordState.chunks = [];
  recordState.blob = null;
  recordState.liveTranscript = '';
  const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
    .find((m) => MediaRecorder.isTypeSupported(m)) || '';
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  recordState.recorder = recorder;
  recorder.ondataavailable = (event) => { if (event.data.size) recordState.chunks.push(event.data); };
  recorder.onstop = () => {
    const blob = new Blob(recordState.chunks, { type: recorder.mimeType || 'audio/webm' });
    recordState.blob = blob;
    recordState.durationSeconds = Math.max(1, Math.round((Date.now() - recordState.startedAt) / 1000));
    if (recordState.url) URL.revokeObjectURL(recordState.url);
    recordState.url = URL.createObjectURL(blob);
    const preview = $('recordPreview');
    preview.src = recordState.url;
    preview.classList.remove('hidden');
    stopRecordTracks();
    setRecordUi('ready',
      `الريكورد جاهز (${recordState.durationSeconds} ثانية). اسمعه من مشغّل الصوت، وبعدين دوس «إرسال الريكورد» أو «إلغاء».`);
  };
  // Live browser transcription fallback, only if the browser offers it.
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (Recognition) {
    try {
      const recognition = new Recognition();
      recognition.lang = 'ar-EG';
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.onresult = (event) => {
        let text = '';
        for (const result of event.results) text += result[0].transcript;
        recordState.liveTranscript = text.trim();
      };
      recognition.onerror = () => {};
      recognition.start();
      recordState.recognition = recognition;
    } catch { recordState.recognition = null; }
  }
  recordState.startedAt = Date.now();
  recorder.start(250);
  setRecordUi('recording', 'بيسجّل دلوقتي… اتكلم براحتك، ولما تخلص دوس «إيقاف».');
  recordState.timer = setInterval(() => {
    const secs = Math.round((Date.now() - recordState.startedAt) / 1000);
    $('recordStatus').textContent = `بيسجّل دلوقتي… ${secs} ثانية. لما تخلص دوس «إيقاف».`;
    if (secs >= 600) stopRecording();
  }, 500);
}
function stopRecording() {
  if (recordState.recorder && recordState.recorder.state !== 'inactive') {
    recordState.recorder.stop();
  }
}
async function sendChatText(text) {
  addMessage('user', text);
  const chat = activeChat();
  const data = await api('/api/chat', chatPayload(
    chat.messages.slice(-30).map((m) => ({ role: m.role, content: m.content })),
  ));
  addMessage('assistant', data.reply);
  showFallbackNote(data);
  return data;
}
async function sendRecording() {
  if (!recordState.blob) {
    setRecordUi('ready', 'مفيش ريكورد جاهز للإرسال. دوس الميكروفون وسجّل الأول.');
    $('recordSendBtn').classList.add('hidden');
    return;
  }
  const blob = recordState.blob;
  const durationSeconds = recordState.durationSeconds;
  const liveTranscript = recordState.liveTranscript;
  await withButton($('recordSendBtn'), 'جارٍ تفريغ الريكورد…', async () => {
    let transcript = '';
    let note = '';
    try {
      const d = await transcribeBlob(blob, {
        name: 'record', durationSeconds, language: 'ar',
      });
      transcript = d.text;
      note = d.note;
    } catch (groqError) {
      if (liveTranscript) {
        transcript = liveTranscript;
        note = `التفريغ ده من متصفحك نفسه لأن تفريغ Groq ما كملش (${groqError.message}). راجع النص لأنه ممكن يغلط.`;
      } else {
        // Keep the record in the panel: never lose it on failure.
        setRecordUi('ready',
          `ما عرفناش نفرّغ الريكورد: ${groqError.message} الريكورد لسه موجود هنا، اسمعه وحاول تاني أو دوس إلغاء.`);
        return;
      }
    }
    clearRecord('الريكورد اتبعت واتفرّغ. دوس الميكروفون لو عايز تسجّل تاني.');
    $('recordPanel').classList.remove('hidden');
    $('recordStatus').textContent = `نص الريكورد: ${transcript}`;
    try {
      const voiceData = await sendChatText(`🎙 ريكورد بصوتي، وده نصه:\n${transcript}`);
      if (settings().voiceMode && voiceData?.reply) speakText(voiceData.reply);
      if (note) addMessage('assistant', `- ملحوظة التفريغ: ${note}`);
    } catch (e) {
      addMessage('user', `🎙 ريكورد بصوتي، وده نصه:\n${transcript}`);
      addMessage('assistant', `## وصلني نص الريكورد بس الرد ما كملش\n\n${e.message}\n\nالنص محفوظ في المحادثة فوق ومش ضايع.`);
    }
  });
}
$('recordBtn').addEventListener('click', () => {
  if (recordState.recorder && recordState.recorder.state === 'recording') stopRecording();
  else startRecording();
});
$('recordStopBtn').addEventListener('click', stopRecording);
$('recordSendBtn').addEventListener('click', sendRecording);
$('recordCancelBtn').addEventListener('click', () => {
  if (recordState.recorder && recordState.recorder.state === 'recording') {
    recordState.recorder.onstop = () => clearRecord('اتلغى الريكورد. دوس الميكروفون لو عايز تسجّل من تاني.');
    recordState.recorder.stop();
    stopRecordTracks();
  } else {
    clearRecord('اتلغى الريكورد. دوس الميكروفون لو عايز تسجّل من تاني.');
  }
});

/* Composer ready state + TTS controls */
$('messageInput').addEventListener('input', () => { saveDraft(); updateComposerReady(); });
$('fileInput').addEventListener('change', () => setTimeout(updateComposerReady, 300));
$('voiceRate').addEventListener('input', updateVoiceRateLabel);
$('voiceTryBtn').addEventListener('click', () => speakText('أهلًا يا مصطفى، ده صوت خادمي وهو بيقرأ لك.'));
$('stopSpeechBtn')?.addEventListener('click', () => { try { speechSynthesis.cancel(); } catch {} });
if ('speechSynthesis' in window) {
  speechSynthesis.onvoiceschanged = populateVoices;
  populateVoices();
}
updateComposerReady();

// اقتراحات بداية عامة: تملأ مكان الكتابة أو تفتح الأداة، والمستخدم يراجع قبل الإرسال.
document.querySelectorAll('#suggestions .chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    if (chip.dataset.toolTarget) {
      showTools();
      setTool(chip.dataset.toolTarget);
      document.querySelector('.tools')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    const input = $('messageInput');
    input.value = chip.dataset.prompt || '';
    updateComposerReady();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  });
});
