'use strict';

const { chromium } = require('playwright');
const crypto = require('crypto');
const fs = require('fs');

const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const CHAT_ID = process.env.TELEGRAM_CHAT_ID || '';
const TARGET_URL = process.env.TARGET_URL || 'https://example.com';
const INSTRUCTION = (process.env.INSTRUCTION || '').trim();
const SEND_IMAGE = String(process.env.SEND_IMAGE || '').toLowerCase() === 'true';
const WATCH = String(process.env.WATCH || '').toLowerCase() === 'true';
const INTERVAL = Math.max(30, parseInt(process.env.INTERVAL || '300', 10) || 300);
const MAX_CHECKS = Math.max(1, parseInt(process.env.MAX_CHECKS || '6', 10) || 6);
const SHOT = 'screenshot.png';

if (!TOKEN || !CHAT_ID) {
  console.error('Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID secret.');
  process.exit(1);
}

const api = (method) => `https://api.telegram.org/bot${TOKEN}/${method}`;

async function getChat() {
  const res = await fetch(`${api('getChat')}?chat_id=${encodeURIComponent(CHAT_ID)}`);
  const data = await res.json();
  console.log('getChat ok=' + data.ok);
  if (data.ok) {
    const c = data.result || {};
    console.log('chat id=' + c.id + ' type=' + c.type + ' name=' + [c.first_name, c.last_name].filter(Boolean).join(' ') + ' username=' + (c.username || '-'));
  } else {
    console.log('getChat error: ' + JSON.stringify(data));
  }
  return data;
}

function captionFor(title, url, lines) {
  const parts = ['📸 لقطة جديدة من الصفحة'];
  parts.push('العنوان: ' + (title || '(بدون عنوان)'));
  parts.push('الرابط: ' + url);
  if (INSTRUCTION) parts.push('التعليمات: ' + INSTRUCTION);
  parts.push('الوقت: ' + new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC');
  if (lines.length) parts.push('', 'أول الأسطر:', lines.join('\n'));
  let caption = parts.join('\n');
  if (caption.length > 1000) caption = caption.slice(0, 997) + '...';
  return caption;
}

async function sendPhoto(caption) {
  const form = new FormData();
  form.append('chat_id', CHAT_ID);
  form.append('caption', caption);
  const buf = fs.readFileSync(SHOT);
  form.append('photo', new Blob([buf], { type: 'image/png' }), 'screenshot.png');
  const res = await fetch(api('sendPhoto'), { method: 'POST', body: form });
  const data = await res.json();
  if (!data.ok) {
    console.log('sendPhoto error: ' + JSON.stringify(data));
    throw new Error('Telegram sendPhoto failed');
  }
  console.log('sendPhoto ok message_id=' + data.result.message_id + ' chat=' + data.result.chat.id);
  return data.result;
}

function summaryFor(title, url, lines) {
  const body = lines.join(' ').replace(/\s+/g, ' ').trim();
  const short = body.length > 400 ? body.slice(0, 397) + '...' : body;
  const parts = ['📄 ملخص الصفحة'];
  parts.push('العنوان: ' + (title || '(بدون عنوان)'));
  parts.push('الرابط: ' + url);
  if (INSTRUCTION) parts.push('التعليمات: ' + INSTRUCTION);
  if (short) parts.push('', short);
  return parts.join('\n');
}

async function sendMessage(text) {
  const form = new FormData();
  form.append('chat_id', CHAT_ID);
  form.append('text', text);
  form.append('disable_web_page_preview', 'true');
  const res = await fetch(api('sendMessage'), { method: 'POST', body: form });
  const data = await res.json();
  if (!data.ok) {
    console.log('sendMessage error: ' + JSON.stringify(data));
    throw new Error('Telegram sendMessage failed');
  }
  console.log('sendMessage ok message_id=' + data.result.message_id + ' chat=' + data.result.chat.id);
  return data.result;
}

async function deliver(title, lines) {
  if (SEND_IMAGE) {
    await sendPhoto(captionFor(title, TARGET_URL, lines));
  } else {
    await sendMessage(summaryFor(title, TARGET_URL, lines));
  }
}

async function capture(page) {
  await page.goto(TARGET_URL, { waitUntil: 'load', timeout: 60000 }).catch(async (e) => {
    console.log('goto load timed out, retrying with domcontentloaded: ' + e.message);
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  });
  await page.waitForTimeout(2000);
  const title = await page.title();
  const text = await page.evaluate(() => (document.body ? document.body.innerText : ''));
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 6);
  if (SEND_IMAGE) await page.screenshot({ path: SHOT, fullPage: true });
  const hash = crypto.createHash('sha256').update(title + '\u0000' + text).digest('hex');
  console.log('captured title="' + title + '" lines=' + lines.length + ' hash=' + hash.slice(0, 12));
  return { title, lines, hash };
}

(async () => {
  console.log('run for ' + TARGET_URL + (WATCH ? ' (watch mode)' : '') + ' send_image=' + SEND_IMAGE);
  const chat = await getChat();
  if (!chat.ok) {
    console.error('Chat id does not resolve for this bot; not sending anything.');
    process.exit(1);
  }

  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ar' });
  const page = await context.newPage();

  try {
    const first = await capture(page);
    await deliver(first.title, first.lines);

    if (WATCH) {
      let lastHash = first.hash;
      for (let i = 2; i <= MAX_CHECKS; i++) {
        console.log('watch: waiting ' + INTERVAL + 's before check ' + i + '/' + MAX_CHECKS);
        await page.waitForTimeout(INTERVAL * 1000);
        const next = await capture(page);
        if (next.hash !== lastHash) {
          lastHash = next.hash;
          await deliver(next.title, next.lines);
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
