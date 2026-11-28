/**
 * backend/ads/verify.js — Monetag বিজ্ঞাপন দেখা শেষ হয়েছে কিনা, সার্ভার-সাইড যাচাই
 *
 * সোর্স: Monetag SDK (for TMA) ডক — https://docs.monetag.com/docs/postbacks/
 *  - মিনি অ্যাপে SDK: <script src="//libtl.com/sdk.js" data-zone="<ZONE>" data-sdk="show_<ZONE>">
 *  - show_<ZONE>({ ymid, requestVar }) — Promise; বিজ্ঞাপন দেখা শেষে রিজলভ হয়।
 *  - Monetag নিজের সার্ভার থেকে GET পোস্টব্যাক পাঠায় আমাদের /api/ads/callback-এ:
 *      ?secret=<MONETAG_SECRET>&ymid={ymid}&event_type={event_type}
 *      &reward_event_type={reward_event_type}&zone_id={zone_id}
 *      &sub_zone_id={sub_zone_id}&request_var={request_var}
 *      &telegram_id={telegram_id}&estimated_price={estimated_price}
 *  - reward_event_type 'valued' হলে তবেই গোনা হয় (non_valued = পেমেন্ট নেই / ফ্রড)।
 *  - একই বিজ্ঞাপনের impression + click একই ymid নিয়ে আসে, আর ব্যর্থ হলে Monetag
 *    ~৩৮ ঘণ্টা রিট্রাই করে — তাই এক ymid-এ একবারই পুরস্কার (ad_views.ymid PRIMARY KEY)।
 *  - ফ্রন্টএন্ডের Promise রিজলভ হওয়া কখনো পুরস্কারের ভিত্তি নয় — শুধু পোস্টব্যাকই
 *    গোনে, নইলে ইউজার ডিভাইস থেকে ফেক completion করা যেত।
 *
 * চালু হওয়ার শর্ত: .env-এ ADS_ENABLED=true AND MONETAG_SECRET বসানো থাকতে হবে।
 * দুটির একটিও না থাকলে টেস্ট মোড — আনলক সরাসরি খোলে (ডেমো/পরীক্ষার জন্য)।
 * MONETAG_SECRET / Zone ID শুধু Monetag ড্যাশবোর্ড থেকে আসে — এখানে কিছু বানানো নেই।
 */
const crypto = require('crypto');
const { db, log } = require('../db');

function adsEnabled() {
  return String(process.env.ADS_ENABLED || 'false').toLowerCase() === 'true'
    && Boolean(process.env.MONETAG_SECRET);
}

function countVerifiedAds(telegramId, contentId) {
  try {
    const row = db.prepare(
      "SELECT COUNT(*) n FROM ad_views WHERE telegram_id=? AND content_id=? AND reward_event_type='valued'"
    ).get(telegramId, contentId);
    return row ? row.n : 0;
  } catch (e) {
    return 0;
  }
}

/**
 * আনলক খোলা যাবে কিনা — /api/unlock থেকে ডাকা হয়।
 * টেস্ট মোডে সবসময় ok; বিজ্ঞাপন মোডে যাচাই করা বিজ্ঞাপন সংখ্যা >= ad_count হতে হবে।
 */
function verifyAdCompletion({ telegramId, contentId, adCount }) {
  if (!adsEnabled()) {
    return { ok: true, testMode: true, reason: 'ads_disabled_test_mode' };
  }
  const required = Math.max(0, parseInt(adCount, 10) || 0);
  const viewed = countVerifiedAds(telegramId, contentId);
  if (viewed >= required) return { ok: true, viewed, required };
  return { ok: false, reason: 'ads_not_completed', viewed, required };
}

// ymid ফরম্যাট (মিনি অ্যাপ বানায়): <telegramId>_<contentId>_<index>_<random>
// শুধু অক্ষর/সংখ্যা/-/_. — Monetag ymid URL-এনকোড ছাড়া বসায় বলে এটাই নিয়ম।
function parseYmid(ymid) {
  if (!ymid || typeof ymid !== 'string') return null;
  const parts = ymid.split('_');
  if (parts.length < 4) return null;
  const telegramId = parseInt(parts[0], 10);
  const contentId = parts[1];
  if (!telegramId || !contentId) return null;
  return { telegramId, contentId };
}

/**
 * Monetag পোস্টব্যাক নথিভুক্ত করা — /api/ads/callback থেকে ডাকা হয়।
 * ফেরত: { ok, status, valued?, viewed?, error? }
 */
function recordMonetagPostback(q) {
  const secret = process.env.MONETAG_SECRET || '';
  if (!secret) {
    return { ok: false, status: 503, error: 'monetag_not_configured' };
  }
  // secret ছাড়া / ভুল secret-এর অনুরোধ Monetag থেকে আসেনি — ফেক completion বন্ধ।
  const provided = Buffer.from(String(q.secret || ''));
  const expected = Buffer.from(secret);
  const match = provided.length === expected.length && crypto.timingSafeEqual(provided, expected);
  if (!match) {
    log('warn', 'monetag_postback_bad_secret', {});
    return { ok: false, status: 403, error: 'bad_secret' };
  }
  const ymid = String(q.ymid || '').trim();
  if (!ymid) return { ok: false, status: 400, error: 'ymid_required' };
  const parsed = parseYmid(ymid);
  const telegramId = parseInt(q.telegram_id || '', 10) || (parsed ? parsed.telegramId : 0);
  const contentId = parsed ? parsed.contentId : '';
  if (!telegramId || !contentId) return { ok: false, status: 400, error: 'ymid_unparseable' };

  const reward = q.reward_event_type === 'valued' ? 'valued' : 'non_valued';
  const eventType = q.event_type === 'click' ? 'click' : 'impression';
  try {
    // এক ymid = এক বিজ্ঞাপন-দেখা। একই ymid আবার এলে (click / রিট্রাই) নতুন
    // সারি নয়; শুধু non_valued → valued-এ উন্নীত হয় (দুবার পুরস্কার নয়)।
    db.prepare(`INSERT INTO ad_views (ymid, telegram_id, content_id, event_type, reward_event_type, zone_id, sub_zone_id, request_var, estimated_price)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(ymid) DO UPDATE SET
        reward_event_type = CASE WHEN excluded.reward_event_type='valued' THEN 'valued' ELSE ad_views.reward_event_type END,
        event_type = excluded.event_type,
        estimated_price = COALESCE(NULLIF(excluded.estimated_price, ''), ad_views.estimated_price)`)
      .run(ymid, telegramId, contentId, eventType, reward,
        String(q.zone_id || ''), String(q.sub_zone_id || ''),
        String(q.request_var || ''), String(q.estimated_price || ''));
  } catch (e) {
    log('error', 'monetag_postback_db_failed', { message: e.message });
    return { ok: false, status: 500, error: 'db_error' };
  }
  const viewed = countVerifiedAds(telegramId, contentId);
  log('info', 'monetag_postback', { ymid, telegram_id: telegramId, content_id: contentId, event_type: eventType, reward_event_type: reward, viewed });
  return { ok: true, status: 200, valued: reward === 'valued', viewed };
}

module.exports = { verifyAdCompletion, recordMonetagPostback, countVerifiedAds, adsEnabled, parseYmid };
