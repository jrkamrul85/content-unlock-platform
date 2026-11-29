/**
 * bot/delivery-bot.js — টেলিগ্রাম ফাইল ডেলিভারি বট
 *
 * দুইভাবে চলে:
 *  1. আলাদা প্রসেস: npm run bot
 *  2. ওয়েব সার্ভারের ভেতরে: backend/server.js থেকে startDeliveryBot() ডাকা হয়
 *     (Render ফ্রি প্ল্যানে শুধু একটাই Web Service চলে, তাই বট সার্ভারের
 *     সাথেই চালাতে হয় — না হলে লাইভে ডেলিভারি চিরকাল pending থাকে।)
 *
 * ডাটাবেসে pending ডেলিভারি দেখে টেলিগ্রাম বট এপিআই দিয়ে ফাইল পাঠায়।
 * স্ট্যাটাস: pending → processing → success / failed
 * ব্যর্থ হলে সর্বোচ্চ ৩ বার রিট্রাই — এক্সপোনেনশিয়াল ব্যাকঅফ (১০ সেকেন্ড, ৪০ সেকেন্ড, ১৬০ সেকেন্ড)
 *
 * টোকেন env TELEGRAM_BOT_TOKEN থেকে আসে — কোডে হার্ডকোড নয়, ফ্রন্টএন্ডে কখনো নয়।
 * টোকেন না থাকলে বট চালু হবে না (false ফেরত দেয়), কিন্তু সার্ভার চলবে।
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const TelegramBot = require('node-telegram-bot-api');
const { db, log } = require('../backend/db');

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const MAX_ATTEMPTS = 3;
const BACKOFF_BASE_MS = 10 * 1000; // ১০ সেকেন্ড, তারপর ৪০, তারপর ১৬০
const POLL_MS = 10 * 1000;
const MINIAPP_URL = process.env.MINIAPP_URL || '';

// হেলথ রিপোর্টের জন্য স্ট্যাটাস (সার্ভারের /api/health এন্ডপয়েন্টে দেখা যায়)
const status = {
  enabled: !!TOKEN,
  started: false,
  startedAt: null,
  lastTickAt: null,
  lastTickError: null,
  pollingErrors: 0,
};
let bot = null;
let tickTimer = null;

function getDeliveryBotStatus() {
  return { ...status };
}

async function processOne(delivery) {
  db.prepare("UPDATE deliveries SET status='processing', attempts=attempts+1 WHERE id=?").run(delivery.id);
  const content = db.prepare('SELECT * FROM contents WHERE id=?').get(delivery.content_id);
  if (!content) {
    db.prepare("UPDATE deliveries SET status='failed', last_error=? WHERE id=?").run('content_not_found', delivery.id);
    log('error', 'delivery_failed', { id: delivery.id, error: 'content_not_found' });
    return;
  }
  if (!fs.existsSync(content.file_path)) {
    db.prepare("UPDATE deliveries SET status='failed', last_error=? WHERE id=?").run('file_missing_on_disk', delivery.id);
    log('error', 'delivery_failed', { id: delivery.id, error: 'file_missing_on_disk' });
    return;
  }
  try {
    await bot.sendDocument(delivery.telegram_id, content.file_path, {
      caption: `✅ ${content.title}\n📄 ${content.file_name}`,
    }, { filename: content.file_name, contentType: content.file_type || undefined });
    db.prepare("UPDATE deliveries SET status='success', last_error=NULL WHERE id=?").run(delivery.id);
    log('info', 'delivery_success', { id: delivery.id, content_id: delivery.content_id, telegram_id: delivery.telegram_id });
  } catch (e) {
    const attempts = delivery.attempts + 1;
    const errMsg = (e && e.message ? e.message : 'unknown_error').slice(0, 500);
    if (attempts >= MAX_ATTEMPTS) {
      db.prepare("UPDATE deliveries SET status='failed', last_error=? WHERE id=?").run(errMsg, delivery.id);
      log('error', 'delivery_failed', { id: delivery.id, attempts, error: errMsg });
    } else {
      const delayMs = BACKOFF_BASE_MS * Math.pow(4, attempts - 1); // 10s, 40s, 160s
      const next = new Date(Date.now() + delayMs).toISOString();
      db.prepare("UPDATE deliveries SET status='pending', last_error=?, next_attempt_at=? WHERE id=?").run(errMsg, next, delivery.id);
      log('warn', 'delivery_retry_scheduled', { id: delivery.id, attempts, next_attempt_at: next, error: errMsg });
    }
  }
}

async function tick() {
  status.lastTickAt = new Date().toISOString();
  try {
    const due = db.prepare(`SELECT * FROM deliveries WHERE status='pending' AND attempts < ?
      AND (next_attempt_at IS NULL OR next_attempt_at <= datetime('now')) ORDER BY created_at ASC LIMIT 5`).all(MAX_ATTEMPTS);
    for (const d of due) await processOne(d);
    status.lastTickError = null;
  } catch (e) {
    status.lastTickError = e.message;
    log('error', 'delivery_tick_failed', { message: e.message });
  }
}

/**
 * /start <payload> — ডিপ লিংক দিয়ে আসা ইউজারকে সাথে সাথে ফাইল পাঠানো।
 * payload = ডেলিভারি আইডি (যেমন DLV-ABC123) — মিনি অ্যাপের "Start Bot"
 * বোতামের লিংক https://t.me/<delivery_bot>?start=<delivery_id> থেকে আসে
 * (রেফারেন্স অ্যাপের ?start=ref_ ডিপ লিংকের মতো)।
 * শুধু ডেলিভারির মালিককেই পাঠানো হয়; ভুল/অন্যের payload হলে কিছু করা হয় না।
 * attempts রিসেট করে processOne() ডাকা হয় — বটের ৩-বার রিট্রাই (backoff)
 * ভাঙে না, পাঠাতে না পারলে সেটা আবার নিজে রিট্রাই করবে।
 */
async function deliverByPayload(chatId, payload) {
  if (!bot) return { ok: false, error: 'bot_not_started' };
  if (!/^DLV-[A-Z0-9]{6}$/.test(payload)) return { ok: false, error: 'bad_payload' };
  const delivery = db.prepare('SELECT * FROM deliveries WHERE id=?').get(payload);
  if (!delivery) return { ok: false, error: 'delivery_not_found' };
  if (delivery.telegram_id !== chatId) return { ok: false, error: 'not_your_delivery' };
  if (delivery.status === 'success') return { ok: true, already: true };
  db.prepare("UPDATE deliveries SET status='pending', attempts=0, last_error=NULL, next_attempt_at=NULL WHERE id=?").run(delivery.id);
  log('info', 'delivery_start_payload', { id: delivery.id, telegram_id: chatId });
  await processOne(db.prepare('SELECT * FROM deliveries WHERE id=?').get(delivery.id));
  const after = db.prepare('SELECT * FROM deliveries WHERE id=?').get(delivery.id);
  if (after.status !== 'success') {
    bot.sendMessage(chatId, '⚠️ ফাইল পাঠানো যায়নি — মিনি অ্যাপ থেকে আবার চেষ্টা করুন।').catch(() => {});
    return { ok: false, error: after.last_error || 'send_failed', status: after.status };
  }
  return { ok: true };
}
function startDeliveryBot() {
  if (status.started) return true;
  if (!TOKEN) {
    console.log('[ডেলিভারি বট] TELEGRAM_BOT_TOKEN নেই — বট চালু হচ্ছে না।');
    console.log('[ডেলিভারি বট] README দেখে BotFather থেকে ডেলিভারি বট বানিয়ে .env-এ টোকেন বসান, তারপর সার্ভার রিস্টার্ট করুন।');
    console.log('[ডেলিভারি বট] সার্ভার টোকেন ছাড়াও চলবে — আনলক হলে ডেলিভারি pending থাকবে।');
    return false;
  }

  bot = new TelegramBot(TOKEN, { polling: true });
  // পোলিং এরর (ভুল টোকেন, নেটওয়ার্ক, 409 কনফ্লিক্ট) সার্ভার প্রসেসকে
  // মারতে পারবে না — শুধু লগ হবে, লুপ চলতে থাকবে।
  bot.on('polling_error', (e) => {
    status.pollingErrors += 1;
    log('warn', 'delivery_polling_error', { message: e && e.message ? e.message : 'polling_error' });
  });
  bot.on('error', (e) => {
    log('warn', 'delivery_bot_error', { message: e && e.message ? e.message : 'bot_error' });
  });
  log('info', 'delivery_bot_started');

  // গ্রুপ থেকে অটো-ইমপোর্ট চালু করা — GROUP_CHAT_ID না থাকলে শুধু সতর্কতা দিয়ে চলবে, বট থামবে না।
  try {
    const { startGroupImport } = require('./group-import');
    startGroupImport(bot);
  } catch (e) { log('warn', 'group_import_start_failed', { message: e.message }); }

  bot.onText(/\/start(?:\s+(\S+))?/, (msg, match) => {
    const chatId = msg.chat.id;
    try {
      db.prepare(`INSERT INTO users (telegram_id, username, first_name) VALUES (?, ?, ?)
        ON CONFLICT(telegram_id) DO UPDATE SET username=excluded.username, first_name=excluded.first_name`)
        .run(chatId, msg.from.username || null, msg.from.first_name || null);
    } catch (e) { log('error', 'bot_user_register_failed', { message: e.message }); }
    const opts = MINIAPP_URL
      ? { reply_markup: { inline_keyboard: [[{ text: '📂 ফাইল দেখুন', web_app: { url: MINIAPP_URL } }]] } }
      : {};
    bot.sendMessage(chatId, 'স্বাগতম! ফাইল পেতে মিনি অ্যাপ থেকে কনটেন্ট বেছে নিন, বিজ্ঞাপন দেখে আনলক করুন — আনলক হলে এই বটই ফাইল পাঠিয়ে দেবে।', opts)
      .catch(e => log('error', 'bot_start_reply_failed', { message: e.message }));
    // ডিপ লিংক payload থাকলে (মিনি অ্যাপের Start Bot বোতাম): ওই ডেলিভারির
    // ফাইল সাথে সাথে পাঠানোর চেষ্টা — আগের /start রিপ্লাই আগের মতোই যায়।
    const payload = match && match[1] ? match[1].trim() : '';
    if (payload) deliverByPayload(chatId, payload).catch(e => log('error', 'delivery_start_payload_failed', { message: e.message }));
  });

  tickTimer = setInterval(tick, POLL_MS);
  tick();
  status.started = true;
  status.startedAt = new Date().toISOString();
  console.log('[ডেলিভারি বট] চলছে — প্রতি ১০ সেকেন্ডে pending ডেলিভারি দেখছে।');
  return true;
}

function stopDeliveryBot() {
  if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
  if (bot) { try { bot.stopPolling(); } catch { /* ignore */ } bot = null; }
  status.started = false;
}

// সরাসরি চালালে (npm run bot): আলাদা প্রসেস হিসেবে বট চালু হবে।
if (require.main === module) {
  startDeliveryBot();
}

module.exports = { startDeliveryBot, stopDeliveryBot, getDeliveryBotStatus, deliverByPayload };
