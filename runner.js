'use strict';

const { chromium } = require('playwright');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const CHAT_ID = process.env.TELEGRAM_CHAT_ID || '';
const TARGET_URL = process.env.TARGET_URL || 'https://example.com';
const INSTRUCTION = (process.env.INSTRUCTION || '').trim();
const TASK = (process.env.TASK || 'summarise').trim().toLowerCase();
const SEND_IMAGE = String(process.env.SEND_IMAGE || '').toLowerCase() === 'true';
const SESSION_NAME = (process.env.SESSION_NAME || '').trim();
const SESSION_STATE = (process.env.SESSION_STATE || '').trim();
const WATCH = String(process.env.WATCH || '').toLowerCase() === 'true';
const INTERVAL = Math.max(30, parseInt(process.env.INTERVAL || '300', 10) || 300);
const MAX_CHECKS = Math.max(1, parseInt(process.env.MAX_CHECKS || '6', 10) || 6);
const DRY_RUN = String(process.env.DRY_RUN || '').toLowerCase() === 'true';
const BROWSER_CHANNEL = (process.env.BROWSER_CHANNEL || '').trim();
const SHOT = 'screenshot.png';
const DOWNLOAD_DIR = 'downloads';
const MAX_MESSAGE = 3900;
const MAX_TEXT = 2500;

const TASK_NAMES = [
  'summarise', 'extract_links', 'extract_table', 'extract_text', 'screenshot',
  'check_price', 'search_in_site', 'fill_form', 'click_sequence', 'wait_and_read', 'download_file',
];

let TASK_ARGS = {};
try {
  const raw = (process.env.TASK_ARGS || '').trim();
  if (raw) TASK_ARGS = JSON.parse(raw);
} catch (e) {
  console.log('task_args is not valid JSON, ignoring: ' + e.message);
  TASK_ARGS = {};
}

if (!TOKEN || !CHAT_ID) {
  console.error('Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID secret.');
  process.exit(1);
}

/* ------------------------------------------------------------------ */
/* secret masking: nothing that looks like a key ever leaves the runner */
/* ------------------------------------------------------------------ */

const SECRET_PATTERNS = [
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b[A-Fa-f0-9]{40,}\b/g,
  /\b[A-Za-z0-9+/]{44,}={0,2}\b/g,
];

function maskValue(v) {
  if (!v || v.length < 10) return '****';
  return v.slice(0, 4) + '…' + v.slice(-4);
}

function maskSecrets(text) {
  if (!text) return { text: '', count: 0 };
  let out = String(text);
  let count = 0;
  // key: value / key=value pairs keep the label and mask only the value
  out = out.replace(/((?:api[_-]?key|apikey|token|secret|password|passwd|authorization|bearer|private[_-]?key|access[_-]?key|client[_-]?secret|مفتاح|كلمة المرور)\s*[:=]\s*["']?)([^\s"',;()]{8,})/gi, (m, label, value) => {
    if (value.includes('…') || value.includes('محجوب')) return m;
    count += 1;
    return label + maskValue(value) + ' (محجوب)';
  });
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (m) => {
      if (m.includes('…') || m.includes('محجوب')) return m;
      count += 1;
      return maskValue(m) + ' (محجوب)';
    });
  }
  return { text: out, count };
}

function log(msg) {
  console.log(maskSecrets(String(msg)).text);
}

/* ------------------------------------------------------------------ */
/* telegram                                                            */
/* ------------------------------------------------------------------ */

const api = (method) => `https://api.telegram.org/bot${TOKEN}/${method}`;

async function tgPost(method, form) {
  if (DRY_RUN) {
    console.log('[dry-run] ' + method + ': ' + JSON.stringify(form.get ? Object.fromEntries([...form.entries()].filter(([k]) => k !== 'photo' && k !== 'document')) : {}));
    return { ok: true, result: { message_id: 0, chat: { id: CHAT_ID } } };
  }
  const res = await fetch(api(method), { method: 'POST', body: form });
  return res.json();
}

async function getChat() {
  if (DRY_RUN) { console.log('[dry-run] skipping getChat'); return { ok: true }; }
  const res = await fetch(`${api('getChat')}?chat_id=${encodeURIComponent(CHAT_ID)}`);
  const data = await res.json();
  console.log('getChat ok=' + data.ok);
  if (data.ok) {
    const c = data.result || {};
    console.log('chat type=' + c.type + ' name=' + [c.first_name, c.last_name].filter(Boolean).join(' ') + ' username=' + (c.username || '-'));
  } else {
    console.log('getChat error: ' + JSON.stringify(data));
  }
  return data;
}

async function sendMessage(text) {
  const { text: safe, count } = maskSecrets(text);
  let body = safe.length > MAX_MESSAGE ? safe.slice(0, MAX_MESSAGE - 3) + '...' : safe;
  if (count) body += '\n\n🔒 تم حجب ' + count + ' قيمة تبدو مفتاحًا أو توكنًا ولم تُرسل.';
  const form = new FormData();
  form.append('chat_id', CHAT_ID);
  form.append('text', body);
  form.append('disable_web_page_preview', 'true');
  const data = await tgPost('sendMessage', form);
  if (!data.ok) {
    console.log('sendMessage error: ' + JSON.stringify(data));
    throw new Error('Telegram sendMessage failed');
  }
  console.log('sendMessage ok message_id=' + data.result.message_id);
  return data.result;
}

async function sendPhoto(caption) {
  const { text, count } = maskSecrets(caption);
  let body = text.length > 1000 ? text.slice(0, 997) + '...' : text;
  if (count) body += '\n🔒 تم حجب ' + count + ' قيمة.';
  const form = new FormData();
  form.append('chat_id', CHAT_ID);
  form.append('caption', body);
  const buf = fs.readFileSync(SHOT);
  form.append('photo', new Blob([buf], { type: 'image/png' }), 'screenshot.png');
  const data = await tgPost('sendPhoto', form);
  if (!data.ok) {
    console.log('sendPhoto error: ' + JSON.stringify(data));
    throw new Error('Telegram sendPhoto failed');
  }
  console.log('sendPhoto ok message_id=' + data.result.message_id);
  return data.result;
}

async function sendDocument(filePath, caption) {
  const { text, count } = maskSecrets(caption);
  let body = text.length > 1000 ? text.slice(0, 997) + '...' : text;
  if (count) body += '\n🔒 تم حجب ' + count + ' قيمة.';
  const form = new FormData();
  form.append('chat_id', CHAT_ID);
  form.append('caption', body);
  const buf = fs.readFileSync(filePath);
  form.append('document', new Blob([buf], { type: 'application/octet-stream' }), path.basename(filePath));
  const data = await tgPost('sendDocument', form);
  if (!data.ok) {
    console.log('sendDocument error: ' + JSON.stringify(data));
    throw new Error('Telegram sendDocument failed');
  }
  console.log('sendDocument ok message_id=' + data.result.message_id);
  return data.result;
}

/* ------------------------------------------------------------------ */
/* page helpers                                                        */
/* ------------------------------------------------------------------ */

function looksLikeLoginWall(url, text, hasPasswordField) {
  if (/\/(login|signin|sign-in|auth|session|sso)(\/|\?|$)/i.test(url)) return true;
  if (/accounts\.google\.com|login\.microsoftonline|okta\.com|auth0\.com/i.test(url)) return true;
  if (!hasPasswordField) return false;
  const t = (text || '').slice(0, 4000);
  const phrases = [/sign in to continue/i, /please (sign|log) in/i, /log in to continue/i, /تسجيل الدخول/, /سجّل الدخول/, /الجلسة (انتهت|منتهية)/];
  if (phrases.some((re) => re.test(t))) return true;
  return (text || '').trim().length < 1500;
}

async function pageText(page) {
  return page.evaluate(() => (document.body ? document.body.innerText : ''));
}

async function elementText(page, selector) {
  if (!selector) return pageText(page);
  const loc = page.locator(selector).first();
  if ((await loc.count()) === 0) return '';
  return loc.innerText().catch(() => '');
}

function clip(text, n) {
  const t = String(text || '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > n ? t.slice(0, n - 3) + '...' : t;
}

function stamp() {
  return new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

/* ------------------------------------------------------------------ */
/* tasks                                                               */
/* ------------------------------------------------------------------ */

async function runTask(page, name, args) {
  switch (name) {
    case 'summarise': {
      const title = await page.title();
      const text = await pageText(page);
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 8);
      return { body: lines.join('\n'), title };
    }

    case 'extract_text': {
      const text = await elementText(page, args.selector);
      return { body: clip(text, MAX_TEXT) || '(لا يوجد نص في العنصر المحدد)', title: await page.title() };
    }

    case 'extract_links': {
      const limit = Math.min(parseInt(args.limit || 40, 10) || 40, 100);
      const items = await page.evaluate((lim) => {
        const out = [];
        const seen = new Set();
        for (const a of document.querySelectorAll('a[href]')) {
          const href = a.href;
          if (!href || href.startsWith('javascript:')) continue;
          if (seen.has(href)) continue;
          seen.add(href);
          const text = (a.innerText || a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 90);
          out.push(text ? text + ' — ' + href : href);
          if (out.length >= lim) break;
        }
        return out;
      }, limit);
      return { body: items.length ? items.join('\n') : '(لا توجد روابط)', title: await page.title() };
    }

    case 'extract_table': {
      const index = parseInt(args.index || 0, 10) || 0;
      const rows = await page.evaluate((idx) => {
        const tables = Array.from(document.querySelectorAll('table'));
        const t = tables[idx];
        if (!t) return null;
        return Array.from(t.querySelectorAll('tr')).slice(0, 60).map((tr) =>
          Array.from(tr.querySelectorAll('th,td')).map((c) => (c.innerText || '').replace(/\s+/g, ' ').trim()).join(' | ')
        ).filter(Boolean);
      }, index);
      if (!rows) return { body: '(لا يوجد جدول رقم ' + index + ' في الصفحة)', title: await page.title() };
      return { body: clip(rows.join('\n'), MAX_TEXT), title: await page.title() };
    }

    case 'check_price': {
      const text = await elementText(page, args.selector);
      const re = /(?:(?:SAR|USD|EUR|TRY|AED|EGP)\s?\d[\d.,]*|[$€£¥₺]\s?\d[\d.,]*|\d[\d.,]*\s?(?:SAR|USD|EUR|TRY|AED|EGP|ر\.?س|ريال|درهم|دولار|يورو|ليرة))/g;
      const found = Array.from(new Set((text.match(re) || []).map((s) => s.replace(/\s+/g, ' ').trim()))).slice(0, 20);
      return {
        body: found.length ? found.join('\n') : '(لم أجد أسعارًا في هذه الصفحة)',
        title: await page.title(),
      };
    }

    case 'search_in_site': {
      const q = String(args.query || '').trim();
      if (!q) return { body: '(search_in_site يحتاج {"query":"..."})', title: await page.title() };
      const sel = args.input_selector || 'input[type="search"], input[name="q"], input[name="query"], input[name="s"], input[type="text"]';
      const input = page.locator(sel).first();
      if ((await input.count()) === 0) return { body: '(لم أجد حقل بحث في الصفحة)', title: await page.title() };
      await input.fill(q);
      if (args.submit_selector) {
        await page.locator(args.submit_selector).first().click();
      } else {
        await input.press('Enter');
      }
      await page.waitForTimeout(parseInt(args.wait_ms || 4000, 10) || 4000);
      const text = await pageText(page);
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 12);
      return { body: 'بحث عن: ' + q + '\n\n' + lines.join('\n'), title: await page.title() };
    }

    case 'fill_form': {
      const fields = Array.isArray(args.fields) ? args.fields : [];
      if (!fields.length) return { body: '(fill_form يحتاج {"fields":[{"selector":"...","value":"..."}]})', title: await page.title() };
      const done = [];
      for (const f of fields) {
        if (!f || !f.selector) continue;
        const loc = page.locator(f.selector).first();
        if ((await loc.count()) === 0) { done.push('لم أجد: ' + f.selector); continue; }
        await loc.fill(String(f.value == null ? '' : f.value));
        done.push('تم التعبئة: ' + f.selector);
      }
      if (args.submit_selector) {
        await page.locator(args.submit_selector).first().click();
        done.push('تم الضغط على: ' + args.submit_selector);
        await page.waitForTimeout(parseInt(args.wait_ms || 4000, 10) || 4000);
      }
      const text = await pageText(page);
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 8);
      return { body: done.join('\n') + '\n\nبعد التنفيذ:\n' + lines.join('\n'), title: await page.title() };
    }

    case 'click_sequence': {
      const selectors = Array.isArray(args.selectors) ? args.selectors : [];
      if (!selectors.length) return { body: '(click_sequence يحتاج {"selectors":["...","..."]})', title: await page.title() };
      const done = [];
      for (const s of selectors) {
        const loc = page.locator(s).first();
        if ((await loc.count()) === 0) { done.push('لم أجد: ' + s); continue; }
        await loc.click();
        done.push('تم الضغط: ' + s);
        await page.waitForTimeout(parseInt(args.wait_ms || 1500, 10) || 1500);
      }
      const text = await pageText(page);
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 8);
      return { body: done.join('\n') + '\n\nبعد التنفيذ:\n' + lines.join('\n'), title: await page.title() };
    }

    case 'wait_and_read': {
      const sel = args.selector;
      if (!sel) return { body: '(wait_and_read يحتاج {"selector":"..."})', title: await page.title() };
      try {
        await page.waitForSelector(sel, { timeout: parseInt(args.timeout_ms || 30000, 10) || 30000 });
      } catch (e) {
        return { body: '(انتهت المدة ولم يظهر العنصر: ' + sel + ')', title: await page.title() };
      }
      const text = await elementText(page, sel);
      return { body: clip(text, MAX_TEXT) || '(العنصر ظهر لكنه فارغ)', title: await page.title() };
    }

    case 'screenshot': {
      await page.screenshot({ path: SHOT, fullPage: true });
      const text = await pageText(page);
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 5);
      return { body: lines.join('\n'), title: await page.title(), image: true };
    }

    case 'download_file': {
      fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
      const sel = args.selector || 'a[href]';
      const loc = page.locator(sel).first();
      if ((await loc.count()) === 0) return { body: '(لم أجد رابطًا للتنزيل: ' + sel + ')', title: await page.title() };
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: parseInt(args.timeout_ms || 45000, 10) || 45000 }),
        loc.click(),
      ]);
      const name = (download.suggestedFilename() || 'download.bin').replace(/[^\w.\-]+/g, '_');
      const target = path.join(DOWNLOAD_DIR, name);
      await download.saveAs(target);
      const buf = fs.readFileSync(target);
      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      const size = buf.length;
      const isText = /\.(txt|csv|json|md|log|xml|html?|ya?ml)$/i.test(name) || (size < 200000 && !buf.includes(0));
      let preview = '';
      if (isText) {
        const txt = buf.toString('utf8', 0, Math.min(size, 4000));
        preview = clip(txt, 800);
      }
      const secretHit = isText && maskSecrets(preview).count > 0;
      const body = ['تم تنزيل: ' + name, 'الحجم: ' + size + ' بايت', 'sha256: ' + sha.slice(0, 16) + '…']
        .concat(preview && !secretHit ? ['', preview] : [])
        .join('\n');
      if (!secretHit && size <= 20 * 1024 * 1024) {
        return { body, title: await page.title(), document: target };
      }
      return { body: body + (secretHit ? '\n\n🔒 الملف يحتوي ما يبدو مفتاحًا، لم أرسله.' : ''), title: await page.title() };
    }

    default:
      return { body: '(مهمة غير معروفة: ' + name + ')\nالمهام المتاحة: ' + TASK_NAMES.join(', '), title: await page.title() };
  }
}

/* ------------------------------------------------------------------ */
/* session                                                             */
/* ------------------------------------------------------------------ */

function loadStorageState() {
  if (!SESSION_STATE) {
    if (SESSION_NAME) console.log('session secret "' + SESSION_NAME + '" is empty or missing');
    return null;
  }
  try {
    const json = Buffer.from(SESSION_STATE, 'base64').toString('utf8');
    const state = JSON.parse(json);
    console.log('session loaded from ' + (SESSION_NAME || 'SESSION_STATE') + ': cookies=' + ((state.cookies || []).length) + ' origins=' + ((state.origins || []).length));
    return state;
  } catch (e) {
    console.log('session secret could not be parsed as base64 storageState JSON: ' + e.message);
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* main                                                                */
/* ------------------------------------------------------------------ */

function headerFor(task, title) {
  const parts = ['🤖 المهمة: ' + task];
  if (title) parts.push('العنوان: ' + title);
  parts.push('الرابط: ' + TARGET_URL);
  if (INSTRUCTION) parts.push('التعليمات: ' + INSTRUCTION);
  parts.push('الوقت: ' + stamp());
  return parts.join('\n');
}

async function deliver(result, task, page) {
  const head = headerFor(task, result.title);
  const body = head + '\n\n' + (result.body || '');
  if (result.document) {
    await sendDocument(result.document, body);
  } else if (result.image || SEND_IMAGE) {
    if (!result.image && page) await page.screenshot({ path: SHOT, fullPage: true });
    await sendPhoto(body);
  } else {
    await sendMessage(body);
  }
  return crypto.createHash('sha256').update(body).digest('hex');
}

(async () => {
  console.log('run task=' + TASK + ' url=' + TARGET_URL + ' send_image=' + SEND_IMAGE + (WATCH ? ' watch' : '') + (DRY_RUN ? ' dry-run' : ''));
  if (!TASK_NAMES.includes(TASK)) {
    await sendMessage('🤖 مهمة غير معروفة: ' + TASK + '\nالمهام المتاحة: ' + TASK_NAMES.join(', '));
    process.exit(1);
  }

  const chat = await getChat();
  if (!chat.ok) {
    console.error('Chat id does not resolve for this bot; not sending anything.');
    process.exit(1);
  }

  const storageState = loadStorageState();
  const browser = await chromium.launch({ args: ['--no-sandbox'], ...(BROWSER_CHANNEL ? { channel: BROWSER_CHANNEL } : {}) });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'ar',
    ...(storageState ? { storageState } : {}),
  });
  const page = await context.newPage();

  try {
    await page.goto(TARGET_URL, { waitUntil: 'load', timeout: 60000 }).catch(async (e) => {
      console.log('goto load timed out, retrying with domcontentloaded: ' + e.message);
      await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    });
    await page.waitForTimeout(2000);

    const hasPassword = await page.evaluate(() => {
      const els = Array.from(document.querySelectorAll('input[type="password"]'));
      return els.some((e) => {
        const r = e.getBoundingClientRect();
        const st = getComputedStyle(e);
        return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
      });
    });
    const text = await pageText(page);
    if (looksLikeLoginWall(page.url(), text, hasPassword)) {
      const why = storageState
        ? 'الجلسة انتهت أو انتهت صلاحيتها، والصفحة تطلب تسجيل الدخول من جديد.'
        : 'الصفحة تطلب تسجيل الدخول ولا توجد جلسة محفوظة لهذا الموقع.';
      await sendMessage('🔒 الجلسة انتهت\n' + why + '\n\nالرابط: ' + page.url() +
        '\n\nلن أحاول تجاوز تسجيل الدخول. أضف أو جدّد الـ secret ' + (SESSION_NAME || 'SESSION_<SITE>') + ' ثم أعد التشغيل.');
      console.log('login wall detected, stopping');
      await browser.close();
      process.exit(1);
    }

    const first = await runTask(page, TASK, TASK_ARGS);
    let lastHash = await deliver(first, TASK, page);
    console.log('delivered');

    if (WATCH) {
      for (let i = 2; i <= MAX_CHECKS; i++) {
        console.log('watch: waiting ' + INTERVAL + 's before check ' + i + '/' + MAX_CHECKS);
        await page.waitForTimeout(INTERVAL * 1000);
        await page.reload({ waitUntil: 'load', timeout: 60000 }).catch(() => {});
        await page.waitForTimeout(1500);
        const next = await runTask(page, TASK, TASK_ARGS);
        const nextHash = crypto.createHash('sha256').update(headerFor(TASK, next.title) + '\n\n' + (next.body || '')).digest('hex');
        if (nextHash !== lastHash) {
          lastHash = nextHash;
          await deliver(next, TASK, page);
          console.log('watch: change detected, sent update');
        } else {
          console.log('watch: no change');
        }
      }
    }
  } finally {
    await browser.close();
  }
  console.log('done');
})().catch((e) => {
  console.error('runner failed: ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
