/**
 * bot/group-import.js — টেলিগ্রাম গ্রুপ / চ্যানেল থেকে কনটেন্ট অটো-ইমপোর্ট
 *
 * ব্যবহারের পদ্ধতি (প্রধান আপলোড পথ — বড় ফাইল চ্যাটে পাঠিয়ে আপলোড হবে না):
 *  1. ডেলিভারি বটকে (বা আলাদা অ্যাডমিন বটকে) আপনার টেলিগ্রাম গ্রুপ/চ্যানেলে অ্যাডমিন হিসেবে যুক্ত করুন।
 *  2. .env-এ GROUP_CHAT_ID বসান (গ্রুপ/চ্যানেলের আইডি, যেমন -1001234567890 — @getmyid_bot দিয়ে পাবেন)
 *     এবং ADMIN_TELEGRAM_IDS-এ আপনার টেলিগ্রাম আইডি বসান (কমা দিয়ে আলাদা করে একাধিক দেওয়া যায়)।
 *     চ্যানেলের ক্ষেত্রে ADMIN_TELEGRAM_IDS খালি রাখলেও চলে — চ্যানেলে শুধু অ্যাডমিনরাই পোস্ট করতে পারে।
 *  3. গ্রুপে/চ্যানেলে ফাইল পাঠান, ক্যাপশনে শিরোনাম লিখুন (নিচে ফরম্যাট দেখুন)।
 *  4. বট ফাইলটি ডাউনলোড করে uploads/files/-এ রাখবে, ডাটাবেসে খসড়া (অপ্রকাশিত) হিসেবে
 *     যোগ করবে — অ্যাডমিন প্যানেল থেকে যাচাই করে প্রকাশ করবেন।
 *
 * ক্যাপশন ফরম্যাট (উদাহরণ):
 *   ভাইরাল ভিডিও ১
 *   ক্যাটাগরি: Bangladesh
 *   বিজ্ঞাপন: 3
 *   ফিচারড: হ্যাঁ
 *   এটা এই ফাইলটার বিবরণ।
 * — প্রথম লাইন = শিরোনাম; "ক্যাটাগরি:", "বিজ্ঞাপন:", "ফিচারড:" লাইনগুলো ঐচ্ছিক;
 *   বাকি লাইন = বিবরণ। #Bangladesh হ্যাশট্যাগ থাকলে সেটাও ক্যাটাগরি হিসেবে ধরা হয়।
 *   কিছু না লিখলে শিরোনাম = ফাইলের নাম, ক্যাটাগরি = general, বিজ্ঞাপন = 3, খসড়া।
 *
 * অবস্থা: কাঠামো ও ক্যাপশন পার্সার তৈরি। আসল ইমপোর্ট (টেলিগ্রাম থেকে ফাইল
 * ডাউনলোড) পরীক্ষা করতে বট টোকেন লাগবে — টোকেন ছাড়া পরীক্ষা করা যাবে না।
 * ডেলিভারি বটে যুক্ত আছে — bot/delivery-bot.js startGroupImport(bot) কল করে।
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');

const { db, log, genId } = require('../backend/db');

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const GROUP_CHAT_ID = process.env.GROUP_CHAT_ID || '';
const ADMIN_IDS = (process.env.ADMIN_TELEGRAM_IDS || '').split(',').map(s => parseInt(s.trim(), 10)).filter(Boolean);
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads');
const FILES_DIR = path.join(UPLOAD_DIR, 'files');
const THUMBS_DIR = path.join(UPLOAD_DIR, 'thumbnails');

/**
 * ক্যাপশন থেকে শিরোনাম/বিবরণ/ক্যাটাগরি/বিজ্ঞাপন সংখ্যা/ফিচারড বের করা।
 * টোকেন ছাড়াও পরীক্ষা করা যায় — বিশুদ্ধ ফাংশন।
 */
function parseCaption(caption, fallbackName) {
  const out = {
    title: (fallbackName || 'নামহীন ফাইল').trim(),
    description: '',
    category: 'general',
    ad_count: 3,
    is_featured: 0,
  };
  if (!caption) return out;
  const lines = String(caption).split('\n').map(l => l.trim()).filter(Boolean);
  if (!lines.length) return out;
  out.title = lines[0];
  const descLines = [];
  for (const line of lines.slice(1)) {
    const m = line.match(/^(ক্যাটাগরি|category)\s*[:：]\s*(.+)$/i);
    if (m) { out.category = m[2].trim(); continue; }
    const a = line.match(/^(বিজ্ঞাপন|ads?)\s*[:：]\s*(\d+)/i);
    if (a) { out.ad_count = Math.max(0, parseInt(a[2], 10) || 3); continue; }
    const f = line.match(/^(ফিচারড|featured)\s*[:：]\s*(.+)$/i);
    if (f) { out.is_featured = /^(হ্যাঁ|হ্যা|yes|true|1)$/i.test(f[2].trim()) ? 1 : 0; continue; }
    const tag = line.match(/#([\p{L}\p{N}_]+)/u);
    if (tag && out.category === 'general') { out.category = tag[1]; continue; }
    descLines.push(line);
  }
  // শুধু হ্যাশট্যাগ থাকা লাইন থেকেও ক্যাটাগরি নেওয়া
  if (out.category === 'general') {
    const tag = String(caption).match(/#([\p{L}\p{N}_]+)/u);
    if (tag) out.category = tag[1];
  }
  out.description = descLines.join('\n');
  return out;
}

/**
 * গ্রুপে আসা ফাইল মেসেজ ইমপোর্ট করা।
 * @param {object} bot - node-telegram-bot-api বট ইনস্ট্যান্স
 * @param {object} msg - টেলিগ্রাম মেসেজ (document / video / audio / photo)
 * @returns {Promise<{ok, reason?, contentId?}>}
 */
async function importGroupMessage(bot, msg) {
  if (String(msg.chat.id) !== String(GROUP_CHAT_ID)) {
    return { ok: false, reason: 'not_configured_group' };
  }
  const isChannel = msg.chat && msg.chat.type === 'channel';
  const senderId = msg.from && msg.from.id;
  // চ্যানেলে শুধু অ্যাডমিনরাই পোস্ট করতে পারে, তাই চ্যানেল পোস্টে আলাদা প্রেরক যাচাই লাগে না।
  if (!isChannel) {
    if (ADMIN_IDS.length && !ADMIN_IDS.includes(senderId)) {
      return { ok: false, reason: 'sender_not_admin' };
    }
    // শুধু অ্যাডমিন হলে — টেলিগ্রাম থেকে যাচাই (ADMIN_TELEGRAM_IDS খালি থাকলে)
    if (!ADMIN_IDS.length) {
      try {
        const member = await bot.getChatMember(msg.chat.id, senderId);
        if (!['administrator', 'creator'].includes(member.status)) {
          return { ok: false, reason: 'sender_not_admin' };
        }
      } catch (e) {
        log('warn', 'group_import_admin_check_failed', { message: e.message });
      }
    }
  }
  const fileObj = msg.document || msg.video || msg.audio || msg.photo?.slice(-1)[0];
  if (!fileObj) return { ok: false, reason: 'no_file_in_message' };
  const fileName = msg.document?.file_name || msg.video?.file_name || msg.audio?.file_name
    || `group-file-${msg.message_id}`;
  const meta = parseCaption(msg.caption, fileName);
  try {
    fs.mkdirSync(FILES_DIR, { recursive: true });
    fs.mkdirSync(THUMBS_DIR, { recursive: true });
    const localPath = path.join(FILES_DIR, `${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(fileName)}`);
    const fileLink = await bot.getFileLink(fileObj.file_id);
    const res = await fetch(fileLink);
    if (!res.ok) throw new Error(`telegram_file_download_failed_${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(localPath, buf);
    const id = genId('CNT');
    db.prepare(`INSERT INTO contents (id, title, description, category, thumbnail_path, file_path, file_name, file_size, file_type, ad_count, is_published, is_featured)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`)
      .run(id, meta.title, meta.description, meta.category, null, localPath,
        fileName, buf.length, msg.document?.mime_type || msg.video?.mime_type || '',
        meta.ad_count, meta.is_featured);
    log('info', 'group_import_done', { id, title: meta.title, telegram_id: senderId });
    return { ok: true, contentId: id };
  } catch (e) {
    log('error', 'group_import_failed', { message: e.message, telegram_id: senderId });
    return { ok: false, reason: e.message };
  }
}

/**
 * বটে গ্রুপ-ইমপোর্ট হ্যান্ডলার যুক্ত করা — ডেলিভারি বট (bot/delivery-bot.js) থেকে ডাকা হয়।
 */
function startGroupImport(bot) {
  if (!TOKEN) {
    console.log('[গ্রুপ ইমপোর্ট] TELEGRAM_BOT_TOKEN নেই — গ্রুপ ইমপোর্ট চালু হচ্ছে না।');
    return false;
  }
  if (!GROUP_CHAT_ID) {
    console.log('[গ্রুপ ইমপোর্ট] GROUP_CHAT_ID নেই — .env-এ গ্রুপের আইডি বসান।');
    return false;
  }
  async function handleIncoming(msg) {
    if (!msg.chat || msg.chat.type === 'private') return;
    if (!(msg.document || msg.video || msg.audio || msg.photo)) return;
    const result = await importGroupMessage(bot, msg);
    if (result.ok) {
      bot.sendMessage(msg.chat.id, `✅ ফাইলটি প্ল্যাটফর্মে খসড়া হিসেবে যোগ হয়েছে (${result.contentId}) — অ্যাডমিন প্যানেল থেকে প্রকাশ করুন।`, { reply_to_message_id: msg.message_id }).catch(() => {});
    } else if (result.reason === 'sender_not_admin') {
      bot.sendMessage(msg.chat.id, '⛔ শুধু গ্রুপ অ্যাডমিনের ফাইল ইমপোর্ট হয়।', { reply_to_message_id: msg.message_id }).catch(() => {});
    }
  }
  // গ্রুপ মেসেজ 'message' হিসেবে আসে, চ্যানেল পোস্ট 'channel_post' হিসেবে —
  // দুটোই একই পথে ইমপোর্ট হয় (চ্যানেল পোস্টে প্রেরক যাচাই লাগে না)।
  bot.on('message', handleIncoming);
  bot.on('channel_post', handleIncoming);
  log('info', 'group_import_started', { group_chat_id: GROUP_CHAT_ID });
  return true;
}

// সরাসরি চালালে: টোকেন/গ্রুপ আইডি আছে কিনা জানিয়ে থামবে (আসল ইমপোর্ট বটের মাধ্যমে চলে)।
if (require.main === module) {
  if (!TOKEN) console.log('[গ্রুপ ইমপোর্ট] TELEGRAM_BOT_TOKEN নেই — টোকেন ছাড়া আসল ইমপোর্ট পরীক্ষা করা যাবে না।');
  else if (!GROUP_CHAT_ID) console.log('[গ্রুপ ইমপোর্ট] GROUP_CHAT_ID নেই — .env-এ গ্রুপের আইডি বসান।');
  else console.log('[গ্রুপ ইমপোর্ট] প্রস্তুত — ডেলিভারি বটের সাথে চালান (bot/delivery-bot.js-এ startGroupImport যুক্ত করুন)।');
}

module.exports = { parseCaption, importGroupMessage, startGroupImport };
