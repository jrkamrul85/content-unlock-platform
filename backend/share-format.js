/**
 * backend/share-format.js — গ্রুপ/চ্যানেলে পোস্টের ফরম্যাট ('All Vairal Video' ধাঁচে)
 *
 * শুধু বিশুদ্ধ ফাংশন — কোনো টোকেন, নেটওয়ার্ক কল বা ডাটাবেস নেই।
 * লাইভ অটো-পোস্টিং এখানে যুক্ত নয় (ব্যবহারকারীর নির্দেশে পরে হবে);
 * ভবিষ্যতের অটো-শেয়ার কোড এই মডিউল থেকেই মেসেজ বানাবে।
 *
 * পোস্টের কাঠামো:
 *  - থাম্বনেইল (ছবি) + শিরোনাম — ছবি পাঠানোর সময় এই টেক্সট ক্যাপশন হিসেবে যায়
 *  - '▶️ Play Full Video 🔥' — মিনি অ্যাপ খোলে (web_app বোতাম)
 *  - '💡 How To Play Video [ভিডিও দেখার নিয়ম]' — গাইড (callback, বট পরে ধাপ জানাবে)
 *  - '🎬 Backup Channel 🔒' — ব্যাকআপ চ্যানেলের লিংক
 *  - পিন করা ঘোষণা: '{n}টি প্রিমিয়াম ভিডিও দেওয়া হলো'
 */

const DEFAULT_BACKUP_CHANNEL_URL = 'https://t.me/premiumvideohubbd';

// ইউজার-দেখা লেখায় বাংলা সংখ্যা (যেমন ৩, ৩০) — রেফারেন্স UI-এর মতো।
const BN_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
function toBnDigits(n) {
  return String(n).replace(/[0-9]/g, (d) => BN_DIGITS[Number(d)]);
}

/**
 * একটি কনটেন্টের শেয়ার টেক্সট বানানো।
 * @param {object} content - { title, category, ad_count, description? }
 * @returns {string}
 */
function buildShareText(content) {
  const c = content || {};
  const title = String(c.title || 'নামহীন ভিডিও').trim() || 'নামহীন ভিডিও';
  const category = String(c.category || 'general').trim() || 'general';
  const adCount = Number.isFinite(Number(c.ad_count)) ? Math.max(0, Number(c.ad_count)) : 3;
  const lines = [`🎬 ${title}`, '', `📂 ক্যাটাগরি: ${category}`, `🔒 ${toBnDigits(adCount)}টি বিজ্ঞাপন দেখে আনলক করুন`];
  return lines.join('\n');
}

/**
 * শেয়ার পোস্টের ইনলাইন কীবোর্ড বানানো।
 * @param {object} opts - { miniappUrl, channelUrl? }
 * @returns {{inline_keyboard: Array}}
 */
function buildShareKeyboard(opts) {
  const o = opts || {};
  const miniappUrl = String(o.miniappUrl || '').trim();
  const channelUrl = String(o.channelUrl || DEFAULT_BACKUP_CHANNEL_URL).trim();
  const keyboard = [];
  if (miniappUrl) {
    keyboard.push([{ text: '▶️ Play Full Video 🔥', web_app: { url: miniappUrl } }]);
  }
  keyboard.push([{ text: '💡 How To Play Video [ভিডিও দেখার নিয়ম]', callback_data: 'how_to_play' }]);
  keyboard.push([{ text: '🎬 Backup Channel 🔒', url: channelUrl }]);
  return { inline_keyboard: keyboard };
}

/**
 * পিন করা ঘোষণার টেক্সট বানানো (যেমন: ৩০টি প্রিমিয়াম ভিডিও দেওয়া হলো)।
 * @param {number} count - নতুন কনটেন্টের সংখ্যা
 * @returns {string}
 */
function buildAnnouncement(count) {
  const n = Number.isFinite(Number(count)) && Number(count) > 0 ? Math.floor(Number(count)) : 0;
  return `🎬 ${toBnDigits(n)}টি প্রিমিয়াম ভিডিও দেওয়া হলো 🔥\nসবাই দ্রুত দেখে আসুন`;
}

/**
 * একটি কনটেন্টের সম্পূর্ণ শেয়ার পোস্ট (টেক্সট + কীবোর্ড) বানানো।
 * @param {object} content - { id?, title, category, ad_count, description? }
 * @param {object} opts - { miniappUrl, channelUrl? }
 * @returns {{ text: string, reply_markup: object }}
 */
function buildSharePost(content, opts) {
  return {
    text: buildShareText(content),
    reply_markup: buildShareKeyboard(opts),
  };
}

module.exports = {
  DEFAULT_BACKUP_CHANNEL_URL,
  toBnDigits,
  buildShareText,
  buildShareKeyboard,
  buildAnnouncement,
  buildSharePost,
};
