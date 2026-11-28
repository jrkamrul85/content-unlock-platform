/**
 * lib/telegram-auth.js — Telegram WebApp initData যাচাই (HMAC-SHA256)
 * ডক: https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 *
 * নিয়ম:
 *  - data_check_string = initData-র hash বাদে বাকি সব key=value, key দিয়ে সাজিয়ে, \n দিয়ে জোড়া
 *  - secret_key = HMAC_SHA256(botToken, "WebAppData")
 *  - hash = HMAC_SHA256(data_check_string, secret_key) — initData-র hash-এর সাথে মিলতে হবে
 *  - auth_date ২৪ ঘণ্টার বেশি পুরনো হলে বাতিল
 */
const crypto = require('crypto');

function parseInitData(initData) {
  const params = new URLSearchParams(initData);
  const out = {};
  for (const [k, v] of params.entries()) out[k] = v;
  if (out.user) { try { out.user = JSON.parse(out.user); } catch { /* ignore */ } }
  return out;
}

function verifyInitData(initData, botToken) {
  if (!initData) return { ok: false, reason: 'no_init_data' };
  if (!botToken) return { ok: false, reason: 'no_bot_token', devMode: true };

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return { ok: false, reason: 'no_hash' };
  params.delete('hash');

  const pairs = [];
  for (const [k, v] of params.entries()) pairs.push(`${k}=${v}`);
  pairs.sort();
  const dataCheckString = pairs.join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const calcHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  let match = false;
  try {
    match = crypto.timingSafeEqual(Buffer.from(calcHash, 'hex'), Buffer.from(hash, 'hex'));
  } catch { match = false; }
  if (!match) return { ok: false, reason: 'bad_signature' };

  const data = parseInitData(initData);
  const authDate = parseInt(data.auth_date || '0', 10);
  if (authDate && Date.now() / 1000 - authDate > 24 * 3600) {
    return { ok: false, reason: 'auth_date_expired' };
  }
  return { ok: true, user: data.user || null, data };
}

module.exports = { verifyInitData, parseInitData };
