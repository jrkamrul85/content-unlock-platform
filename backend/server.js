/**
 * backend/server.js — Admin Website + Backend API + Telegram Mini App হোস্ট
 *
 * চালানো: npm install && npm start  (পোর্ট: env PORT, ডিফল্ট 3000)
 *
 * নিরাপত্তা:
 *  - বট টোকেন কখনো ফ্রন্টএন্ডে যায় না; initData যাচাই সার্ভারেই হয়
 *  - আসল ফাইল সরাসরি পাবলিক লিংকে নয় — শুধু অ্যাডমিন ডাউনলোড ও ডেলিভারি বট
 *  - /api/admin/* — লগইন ছাড়া ঢোকা যাবে না
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const express = require('express');
const session = require('express-session');
const multer = require('multer');
const fs = require('fs');
const path = require('path');

const { db, log, genId, getSetting, setSetting, getReferralCredit, recordReferral } = require('./db');
const { verifyInitData } = require('../lib/telegram-auth');
const { verifyAdCompletion, recordMonetagPostback, countVerifiedAds, adsEnabled } = require('./ads/verify');
const { seedContents } = require('./seed');
const { startDeliveryBot, getDeliveryBotStatus } = require('../bot/delivery-bot');

const app = express();
const PORT = parseInt(process.env.PORT || '3000', 10);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'changeme123';
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads');
const FILES_DIR = path.join(UPLOAD_DIR, 'files');
const THUMBS_DIR = path.join(UPLOAD_DIR, 'thumbnails');
fs.mkdirSync(FILES_DIR, { recursive: true });
fs.mkdirSync(THUMBS_DIR, { recursive: true });

const MAX_FILE_SIZE = 2 * 1024 * 1024 * 1024; // 2GB — সব ফাইল টাইপ সাপোর্ট

// স্টার্টআপ সিড: Render ফ্রি প্ল্যানে রিডিপ্লয়ে DB মুছে যায় — seed/-এর বেস
// ১২টা ভিডিও না থাকলে এখান থেকে ফিরিয়ে আনা হয় (ডাবল হয় না)।
try {
  const seedResult = seedContents({
    seedDir: path.join(__dirname, '..', 'seed'),
    filesDir: FILES_DIR,
    thumbsDir: THUMBS_DIR,
  });
  if (seedResult.seeded > 0) console.log(`[seed] ${seedResult.seeded}টি বেস কনটেন্ট ফিরিয়ে আনা হয়েছে।`);
} catch (e) {
  console.error('[seed] ব্যর্থ, সার্ভার তবু চলবে:', e.message);
}

if (ADMIN_PASSWORD === 'changeme123') {
  console.warn('[সতর্কতা] ADMIN_PASSWORD এখনো ডিফল্ট (changeme123) — .env-এ বদলে নিন।');
}
if (!process.env.TELEGRAM_MINIAPP_BOT_TOKEN) {
  console.warn('[সতর্কতা] TELEGRAM_MINIAPP_BOT_TOKEN নেই — মিনি অ্যাপ ডেভ/টেস্ট মোডে চলবে, initData যাচাই হবে না।');
}

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'content-unlock-dev-secret-change-me',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', maxAge: 12 * 60 * 60 * 1000 },
}));

// ---------- হেল্পার ----------
function publicContent(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    category: row.category,
    thumbnail_url: row.thumbnail_path ? `/thumbnails/${path.basename(row.thumbnail_path)}` : null,
    file_name: row.file_name,
    file_size: row.file_size,
    file_type: row.file_type,
    ad_count: row.ad_count,
    views: row.views || 0,
    is_published: !!row.is_published,
    is_featured: !!row.is_featured,
    created_at: row.created_at,
  };
}
function requireAdmin(req, res, next) {
  if (req.session && req.session.isAdmin) return next();
  return res.status(401).json({ ok: false, error: 'unauthorized' });
}
// মিনি অ্যাপ থেকে আসা ইউজার শনাক্ত করা: প্রথমে initData যাচাই, না হলে টেস্ট মোড
function resolveTelegramUser(req) {
  const initData = req.body.initData || req.headers['x-telegram-init-data'] || '';
  const verified = verifyInitData(initData, process.env.TELEGRAM_MINIAPP_BOT_TOKEN);
  if (verified.ok && verified.user) {
    return { telegram_id: verified.user.id, username: verified.user.username || null, first_name: verified.user.first_name || null, verified: true };
  }
  // টেস্ট মোড (বট টোকেন না থাকলে): হেডার/বডি থেকে telegram_id নেওয়া যায় — প্রোডাকশনে টোকেন বসালেই এটা বন্ধ
  const testId = parseInt(req.body.telegram_id || req.headers['x-telegram-id'] || '', 10);
  if (testId && !process.env.TELEGRAM_MINIAPP_BOT_TOKEN) {
    log('warn', 'dev_mode_unlock', { telegram_id: testId, reason: verified.reason });
    return { telegram_id: testId, username: req.body.username || null, first_name: req.body.first_name || null, verified: false, devMode: true };
  }
  return { error: verified.reason || 'telegram_auth_failed' };
}
function upsertUser(u) {
  db.prepare(`INSERT INTO users (telegram_id, username, first_name) VALUES (?, ?, ?)
    ON CONFLICT(telegram_id) DO UPDATE SET username=excluded.username, first_name=excluded.first_name`)
    .run(u.telegram_id, u.username, u.first_name);
}

// ---------- স্ট্যাটিক ----------
app.get('/', (req, res) => res.redirect('/admin/'));
app.use('/admin', express.static(path.join(__dirname, '..', 'public', 'admin')));
app.use('/miniapp', express.static(path.join(__dirname, '..', 'public', 'miniapp')));
app.use('/thumbnails', express.static(THUMBS_DIR));

// ---------- হেলথ চেক (Render লগ ছাড়াই বট চলছে কিনা দেখা যায়) ----------
app.get('/api/health', (req, res) => {
  const botStatus = getDeliveryBotStatus();
  res.json({
    ok: true,
    uptime_seconds: Math.floor(process.uptime()),
    ads_enabled: adsEnabled(),
    delivery_bot: botStatus,
  });
});

// ---------- পাবলিক API: কনটেন্ট ব্রাউজ ----------
app.get('/api/contents', (req, res) => {
  const q = (req.query.q || '').trim();
  const cat = (req.query.category || '').trim();
  const sort = (req.query.sort || '').trim();
  let rows;
  // সর্টিং: popular = ভিউ বেশি আগে; new = নতুন আগে; ডিফল্ট = ফিচারড আগে
  const order = sort === 'popular' ? 'ORDER BY views DESC, created_at DESC'
    : sort === 'new' ? 'ORDER BY created_at DESC'
    : 'ORDER BY is_featured DESC, created_at DESC';
  if (q && cat) rows = db.prepare(`SELECT * FROM contents WHERE is_published=1 AND category=? AND (title LIKE ? OR description LIKE ?) ${order}`).all(cat, `%${q}%`, `%${q}%`);
  else if (q) rows = db.prepare(`SELECT * FROM contents WHERE is_published=1 AND (title LIKE ? OR description LIKE ?) ${order}`).all(`%${q}%`, `%${q}%`);
  else if (cat) rows = db.prepare(`SELECT * FROM contents WHERE is_published=1 AND category=? ${order}`).all(cat);
  else rows = db.prepare(`SELECT * FROM contents WHERE is_published=1 ${order}`).all();
  res.json({ ok: true, contents: rows.map(publicContent) });
});
app.get('/api/contents/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM contents WHERE id=? AND is_published=1').get(req.params.id);
  if (!row) return res.status(404).json({ ok: false, error: 'not_found' });
  // ডিটেইল খুললেই আসল ভিউ +১ (ভুয়া ভিউ আর নয়)
  db.prepare('UPDATE contents SET views = COALESCE(views, 0) + 1 WHERE id=?').run(req.params.id);
  row.views = (row.views || 0) + 1;
  res.json({ ok: true, content: publicContent(row) });
});
// প্রিভিউ স্ট্রিম — ডিটেইল শিটের ভিডিও প্লেয়ার / ছবি প্রিভিউয়ের জন্য।
// শুধু প্রকাশিত কনটেন্ট, Range সাপোর্ট (ভিডিও সিক করতে লাগে)।
// নোট: প্রিভিউয়ের জন্য ফাইলের বাইট স্ট্রিম হয় — প্লেয়ারে ১৫ সেকেন্ডের
// সফট ক্যাপ আছে (মিনি অ্যাপ), কিন্তু URL জানা থাকলে পুরো বাইট নেওয়া যায়;
// পুরো ফাইল লক রাখতে হলে পরে ছোট প্রিভিউ ক্লিপ বানাতে হবে (ffmpeg লাগবে)।
app.get('/api/preview/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM contents WHERE id=? AND is_published=1').get(req.params.id);
  if (!row || !row.file_path || !fs.existsSync(row.file_path)) return res.status(404).json({ ok: false, error: 'not_found' });
  const size = fs.statSync(row.file_path).size;
  // file_type আপলোডের সময় অনেক ক্ষেত্রে application/octet-stream হয় —
  // এক্সটেনশন দিয়ে আসল MIME ঠিক করা হয়, নইলে ব্রাউজার ভিডিও চালায় না।
  const ext = (row.file_name || '').split('.').pop().toLowerCase();
  const mimeByExt = { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf' };
  const type = mimeByExt[ext] || row.file_type || 'application/octet-stream';
  const range = req.headers.range;
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', type);
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    const start = m && m[1] ? parseInt(m[1], 10) : 0;
    const end = m && m[2] ? Math.min(parseInt(m[2], 10), size - 1) : size - 1;
    if (start >= size || end < start) return res.status(416).setHeader('Content-Range', `bytes */${size}`).end();
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    res.setHeader('Content-Length', end - start + 1);
    fs.createReadStream(row.file_path, { start, end }).pipe(res);
  } else {
    res.setHeader('Content-Length', size);
    fs.createReadStream(row.file_path).pipe(res);
  }
});
app.get('/api/categories', (req, res) => {
  const rows = db.prepare("SELECT category, COUNT(*) n FROM contents WHERE is_published=1 AND category != '' GROUP BY category ORDER BY category").all();
  res.json({ ok: true, categories: rows.map(r => r.category), counts: Object.fromEntries(rows.map(r => [r.category, r.n])) });
});

// ---------- রেফারেল ও ক্রেডিট ----------
// ইনভাইট লিংক: ?start=ref_<telegram_id> আকারে (বটের ডিপ লিংক) + মিনি অ্যাপ লিংক
app.get('/api/referral-link', (req, res) => {
  const tid = parseInt(req.query.telegram_id || '', 10);
  if (!tid) return res.status(400).json({ ok: false, error: 'telegram_id_required' });
  const botUser = (process.env.TELEGRAM_MINIAPP_BOT_USERNAME || '').replace(/^@/, '');
  const botLink = botUser ? `https://t.me/${botUser}?start=ref_${tid}` : null;
  const miniappLink = `${req.protocol}://${req.get('host')}/miniapp?ref=${tid}`;
  res.json({ ok: true, telegram_id: tid, bot_link: botLink, miniapp_link: miniappLink, credit_per_referral: getReferralCredit() });
});
// নতুন ইউজার রেফারেল লিংক দিয়ে এলে নথিভুক্ত করা (একজন শুধু একবার গোনা হয়)
app.post('/api/referral/register', (req, res) => {
  const referrerId = parseInt(req.body.referrer_id || req.body.ref || '', 10);
  const user = resolveTelegramUser(req);
  if (user.error) return res.status(401).json({ ok: false, error: user.error });
  upsertUser(user);
  const result = recordReferral(referrerId, user.telegram_id);
  res.json({ ok: true, ...result });
});
app.get('/api/my-credits', (req, res) => {
  const tid = parseInt(req.query.telegram_id || '', 10);
  if (!tid) return res.status(400).json({ ok: false, error: 'telegram_id_required' });
  const row = db.prepare('SELECT credit FROM users WHERE telegram_id=?').get(tid);
  const refCount = db.prepare('SELECT COUNT(*) n FROM referrals WHERE referrer_telegram_id=?').get(tid).n;
  res.json({ ok: true, telegram_id: tid, credit: row ? row.credit : 0, referrals: refCount, credit_per_referral: getReferralCredit() });
});

// ---------- Monetag বিজ্ঞাপন ----------
// পাবলিক কনফিগ — সিক্রেট কখনো ফ্রন্টএন্ডে যায় না, শুধু zone id যায় (SDK লোড করতে)।
app.get('/api/ads/config', (req, res) => {
  res.json({ ok: true, enabled: adsEnabled(), provider: 'monetag', zone_id: process.env.MONETAG_ZONE_ID || '' });
});
// ইউজার + কনটেন্টের যাচাই করা বিজ্ঞাপন কয়টা হয়েছে (মিনি অ্যাপ পোল করে)
app.get('/api/ads/status', (req, res) => {
  const tid = parseInt(req.query.telegram_id || '', 10);
  const contentId = String(req.query.content_id || '');
  if (!tid || !contentId) return res.status(400).json({ ok: false, error: 'telegram_id_and_content_id_required' });
  const content = db.prepare('SELECT ad_count FROM contents WHERE id=?').get(contentId);
  if (!content) return res.status(404).json({ ok: false, error: 'content_not_found' });
  // টেস্ট মোডে পোস্টব্যাক নেই — তখন সরাসরি ready
  const viewed = adsEnabled() ? countVerifiedAds(tid, contentId) : content.ad_count;
  res.json({ ok: true, telegram_id: tid, content_id: contentId, required: content.ad_count, viewed, ready: viewed >= content.ad_count, test_mode: !adsEnabled() });
});
// Monetag সার্ভার থেকে পোস্টব্যাক (GET — Monetag ডক অনুযায়ী; POST-ও নেওয়া হয়)
// পোস্টব্যাক URL Monetag SSP-তে এভাবে বসাতে হয় (secret শুধু সেখানে, কোডে নয়):
//   https://<ডোমেইন>/api/ads/callback?secret=<MONETAG_SECRET>&ymid={ymid}&event_type={event_type}
//   &reward_event_type={reward_event_type}&zone_id={zone_id}&sub_zone_id={sub_zone_id}
//   &request_var={request_var}&telegram_id={telegram_id}&estimated_price={estimated_price}
function adsCallbackHandler(req, res) {
  const q = { ...req.query, ...req.body };
  const result = recordMonetagPostback(q);
  if (!result.ok) return res.status(result.status || 400).json({ ok: false, error: result.error });
  // 2xx না দিলে Monetag ~৩৮ ঘণ্টা রিট্রাই করে — তাই সফল হলে 200 ফেরত দিতেই হবে।
  return res.status(200).json({ ok: true, valued: result.valued, viewed: result.viewed });
}
app.get('/api/ads/callback', adsCallbackHandler);
app.post('/api/ads/callback', adsCallbackHandler);

// ---------- আনলক + ডেলিভারি তৈরি ----------
// টেস্ট মোড (ADS_ENABLED=false বা MONETAG_SECRET নেই): সরাসরি আনলক হয়।
// বিজ্ঞাপন মোড: /api/ads/callback-এর যাচাই করা বিজ্ঞাপন সংখ্যা ad_count পূর্ণ
// না হলে আনলক খুলবে না — ফ্রন্টএন্ডের কথা কখনো ভরসা করা হয় না।
app.post('/api/unlock', (req, res) => {
  const { content_id } = req.body;
  if (!content_id) return res.status(400).json({ ok: false, error: 'content_id_required' });
  const content = db.prepare('SELECT * FROM contents WHERE id=? AND is_published=1').get(content_id);
  if (!content) return res.status(404).json({ ok: false, error: 'content_not_found' });

  const user = resolveTelegramUser(req);
  if (user.error) return res.status(401).json({ ok: false, error: user.error });

  const adCheck = verifyAdCompletion({ telegramId: user.telegram_id, contentId: content_id, adCount: content.ad_count });
  if (!adCheck.ok) return res.status(403).json({ ok: false, error: 'ads_not_completed', reason: adCheck.reason, required: adCheck.required, viewed: adCheck.viewed });

  upsertUser(user);
  const existing = db.prepare('SELECT * FROM unlocks WHERE content_id=? AND telegram_id=?').get(content_id, user.telegram_id);
  let unlock;
  if (existing && existing.status === 'unlocked') {
    unlock = existing;
  } else {
    const unlockId = genId('UNL');
    db.prepare("INSERT INTO unlocks (id, content_id, telegram_id, status, unlocked_at) VALUES (?, ?, ?, 'unlocked', datetime('now'))")
      .run(unlockId, content_id, user.telegram_id);
    unlock = db.prepare('SELECT * FROM unlocks WHERE id=?').get(unlockId);
  }
  const existingDel = db.prepare("SELECT * FROM deliveries WHERE unlock_id=? AND status IN ('pending','processing','success')").get(unlock.id);
  let delivery = existingDel;
  if (!delivery) {
    const delId = genId('DLV');
    db.prepare('INSERT INTO deliveries (id, unlock_id, content_id, telegram_id, status) VALUES (?, ?, ?, ?, \'pending\')')
      .run(delId, unlock.id, content_id, user.telegram_id);
    delivery = db.prepare('SELECT * FROM deliveries WHERE id=?').get(delId);
  }
  log('info', 'content_unlocked', { content_id, telegram_id: user.telegram_id, delivery_id: delivery.id, test_mode: !!adCheck.testMode });
  res.json({ ok: true, test_mode: !!adCheck.testMode, unlock: { id: unlock.id, status: unlock.status }, delivery: { id: delivery.id, status: delivery.status }, note: adCheck.testMode ? 'টেস্ট মোড: বিজ্ঞাপন ছাড়া আনলক হয়েছে। Monetag চালু করতে .env-এ MONETAG_SECRET + MONETAG_ZONE_ID বসিয়ে ADS_ENABLED=true করুন।' : undefined });
});

// ইউজারের নিজের ডেলিভারি আবার পাঠানো — মিনি অ্যাপের "আবার পাঠান" বোতাম
// (ডেলিভারি বট স্টার্ট করার পর)। শুধু নিজের ডেলিভারি, মালিকানা যাচাই করে;
// অ্যাডমিন রিট্রাইয়ের মতোই attempts রিসেট হয় — বটের ৩-বার রিট্রাই (backoff)
// ভাঙে না, সেটা আলাদা লুপে চলতে থাকে।
app.post('/api/deliveries/:id/retry', (req, res) => {
  const row = db.prepare('SELECT * FROM deliveries WHERE id=?').get(req.params.id);
  if (!row) return res.status(404).json({ ok: false, error: 'not_found' });
  const user = resolveTelegramUser(req);
  if (user.error) return res.status(401).json({ ok: false, error: user.error });
  if (row.telegram_id !== user.telegram_id) return res.status(403).json({ ok: false, error: 'not_your_delivery' });
  db.prepare("UPDATE deliveries SET status='pending', attempts=0, last_error=NULL, next_attempt_at=NULL WHERE id=?").run(req.params.id);
  log('info', 'delivery_retry_user', { id: req.params.id, telegram_id: user.telegram_id });
  res.json({ ok: true, delivery: { id: row.id, status: 'pending' } });
});

// ইউজারের আনলক ইতিহাস (মিনি অ্যাপ)
app.get('/api/my-unlocks', (req, res) => {
  const tid = parseInt(req.query.telegram_id || '', 10);
  if (!tid) return res.status(400).json({ ok: false, error: 'telegram_id_required' });
  const rows = db.prepare(`SELECT u.*, c.title, c.file_name, d.id AS delivery_id, d.status AS delivery_status, d.last_error AS delivery_error
    FROM unlocks u JOIN contents c ON c.id=u.content_id
    LEFT JOIN deliveries d ON d.unlock_id=u.id WHERE u.telegram_id=? ORDER BY u.created_at DESC`).all(tid);
  res.json({ ok: true, unlocks: rows });
});

// ---------- পছন্দ (favorites) ----------
// টগল: পছন্দ করা থাকলে তুলে নেয়, না থাকলে যোগ করে।
app.post('/api/favorites', (req, res) => {
  const contentId = String(req.body.content_id || '');
  if (!contentId) return res.status(400).json({ ok: false, error: 'content_id_required' });
  const content = db.prepare('SELECT id FROM contents WHERE id=? AND is_published=1').get(contentId);
  if (!content) return res.status(404).json({ ok: false, error: 'content_not_found' });
  const user = resolveTelegramUser(req);
  if (user.error) return res.status(401).json({ ok: false, error: user.error });
  upsertUser(user);
  const exists = db.prepare('SELECT 1 FROM favorites WHERE telegram_id=? AND content_id=?').get(user.telegram_id, contentId);
  if (exists) {
    db.prepare('DELETE FROM favorites WHERE telegram_id=? AND content_id=?').run(user.telegram_id, contentId);
    return res.json({ ok: true, favorited: false, content_id: contentId });
  }
  db.prepare('INSERT INTO favorites (telegram_id, content_id) VALUES (?, ?)').run(user.telegram_id, contentId);
  res.json({ ok: true, favorited: true, content_id: contentId });
});
app.get('/api/favorites', (req, res) => {
  const tid = parseInt(req.query.telegram_id || '', 10);
  if (!tid) return res.status(400).json({ ok: false, error: 'telegram_id_required' });
  const rows = db.prepare(`SELECT c.* FROM favorites f JOIN contents c ON c.id=f.content_id
    WHERE f.telegram_id=? AND c.is_published=1 ORDER BY f.created_at DESC`).all(tid);
  res.json({ ok: true, favorites: rows.map(publicContent) });
});

// ---------- অ্যাডমিন অথ ----------
app.post('/api/admin/login', (req, res) => {
  if (req.body.password && req.body.password === ADMIN_PASSWORD) {
    req.session.isAdmin = true;
    log('info', 'admin_login');
    return res.json({ ok: true });
  }
  log('warn', 'admin_login_failed');
  return res.status(401).json({ ok: false, error: 'wrong_password' });
});
app.post('/api/admin/logout', (req, res) => { req.session.destroy(() => res.json({ ok: true })); });
app.get('/api/admin/me', (req, res) => res.json({ ok: true, isAdmin: !!req.session.isAdmin }));

// ---------- অ্যাডমিন API ----------
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, file.fieldname === 'thumbnail' ? THUMBS_DIR : FILES_DIR),
    filename: (req, file, cb) => cb(null, Date.now() + '-' + Math.round(Math.random() * 1e9) + path.extname(file.originalname)),
  }),
  limits: { fileSize: MAX_FILE_SIZE },
});

app.get('/api/admin/stats', requireAdmin, (req, res) => {
  const c = (sql) => db.prepare(sql).get()['n'];
  res.json({ ok: true, stats: {
    contents: c('SELECT COUNT(*) n FROM contents'),
    published: c('SELECT COUNT(*) n FROM contents WHERE is_published=1'),
    users: c('SELECT COUNT(*) n FROM users'),
    unlocks: c("SELECT COUNT(*) n FROM unlocks WHERE status='unlocked'"),
    deliveries_pending: c("SELECT COUNT(*) n FROM deliveries WHERE status IN ('pending','processing')"),
    deliveries_success: c("SELECT COUNT(*) n FROM deliveries WHERE status='success'"),
    deliveries_failed: c("SELECT COUNT(*) n FROM deliveries WHERE status='failed'"),
    referrals: c('SELECT COUNT(*) n FROM referrals'),
    credits_given: c('SELECT COALESCE(SUM(credit),0) n FROM referrals'),
  }});
});

app.get('/api/admin/contents', requireAdmin, (req, res) => {
  const rows = db.prepare('SELECT * FROM contents ORDER BY created_at DESC').all();
  res.json({ ok: true, contents: rows.map(r => ({ ...publicContent(r), file_path: undefined, is_published: !!r.is_published })) });
});

app.post('/api/admin/contents', requireAdmin, upload.fields([{ name: 'file', maxCount: 1 }, { name: 'thumbnail', maxCount: 1 }]), (req, res) => {
  const file = req.files && req.files.file && req.files.file[0];
  if (!file) return res.status(400).json({ ok: false, error: 'file_required' });
  const thumb = req.files && req.files.thumbnail && req.files.thumbnail[0];
  const id = genId('CNT');
  const adCount = Math.max(0, parseInt(req.body.ad_count || '3', 10) || 3);
  const isFeatured = req.body.is_featured === '1' || req.body.is_featured === 'true' || req.body.is_featured === 'on' ? 1 : 0;
  db.prepare(`INSERT INTO contents (id, title, description, category, thumbnail_path, file_path, file_name, file_size, file_type, ad_count, is_published, is_featured)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, (req.body.title || file.originalname).trim(), (req.body.description || '').trim(),
      (req.body.category || 'general').trim(), thumb ? thumb.path : null, file.path,
      file.originalname, file.size, file.mimetype || path.extname(file.originalname),
      adCount, req.body.is_published === '1' || req.body.is_published === 'true' ? 1 : 0, isFeatured);
  log('info', 'content_uploaded', { id, file_name: file.originalname, file_size: file.size });
  res.json({ ok: true, content: publicContent(db.prepare('SELECT * FROM contents WHERE id=?').get(id)) });
});

app.patch('/api/admin/contents/:id', requireAdmin, (req, res) => {
  const row = db.prepare('SELECT * FROM contents WHERE id=?').get(req.params.id);
  if (!row) return res.status(404).json({ ok: false, error: 'not_found' });
  const sets = [], vals = [];
  for (const f of ['title', 'description', 'category']) if (req.body[f] !== undefined) { sets.push(`${f}=?`); vals.push(String(req.body[f]).trim()); }
  if (req.body.ad_count !== undefined) { sets.push('ad_count=?'); vals.push(Math.max(0, parseInt(req.body.ad_count, 10) || 0)); }
  if (req.body.is_published !== undefined) { sets.push('is_published=?'); vals.push(req.body.is_published ? 1 : 0); }
  if (req.body.is_featured !== undefined) { sets.push('is_featured=?'); vals.push(req.body.is_featured ? 1 : 0); }
  if (!sets.length) return res.json({ ok: true, content: publicContent(row) });
  db.prepare(`UPDATE contents SET ${sets.join(', ')} WHERE id=?`).run(...vals, req.params.id);
  log('info', 'content_updated', { id: req.params.id });
  res.json({ ok: true, content: publicContent(db.prepare('SELECT * FROM contents WHERE id=?').get(req.params.id)) });
});

app.delete('/api/admin/contents/:id', requireAdmin, (req, res) => {
  const row = db.prepare('SELECT * FROM contents WHERE id=?').get(req.params.id);
  if (!row) return res.status(404).json({ ok: false, error: 'not_found' });
  for (const p of [row.file_path, row.thumbnail_path]) { try { if (p) fs.unlinkSync(p); } catch { /* already gone */ } }
  db.prepare('DELETE FROM contents WHERE id=?').run(req.params.id);
  log('info', 'content_deleted', { id: req.params.id });
  res.json({ ok: true });
});

// অ্যাডমিনের নিজের ডাউনলোড (ফাইল পাবলিক নয়)
app.get('/api/admin/files/:id/download', requireAdmin, (req, res) => {
  const row = db.prepare('SELECT * FROM contents WHERE id=?').get(req.params.id);
  if (!row || !fs.existsSync(row.file_path)) return res.status(404).json({ ok: false, error: 'not_found' });
  res.download(row.file_path, row.file_name);
});

app.get('/api/admin/deliveries', requireAdmin, (req, res) => {
  const rows = db.prepare(`SELECT d.*, c.title, c.file_name FROM deliveries d
    JOIN contents c ON c.id=d.content_id ORDER BY d.created_at DESC LIMIT 200`).all();
  res.json({ ok: true, deliveries: rows });
});
app.post('/api/admin/deliveries/:id/retry', requireAdmin, (req, res) => {
  const row = db.prepare('SELECT * FROM deliveries WHERE id=?').get(req.params.id);
  if (!row) return res.status(404).json({ ok: false, error: 'not_found' });
  db.prepare("UPDATE deliveries SET status='pending', attempts=0, last_error=NULL, next_attempt_at=NULL WHERE id=?").run(req.params.id);
  log('info', 'delivery_retry', { id: req.params.id });
  res.json({ ok: true });
});
app.get('/api/admin/logs', requireAdmin, (req, res) => {
  const rows = db.prepare('SELECT * FROM logs ORDER BY id DESC LIMIT 200').all();
  res.json({ ok: true, logs: rows });
});
app.get('/api/admin/users', requireAdmin, (req, res) => {
  const rows = db.prepare(`SELECT u.*, (SELECT COUNT(*) FROM unlocks WHERE telegram_id=u.telegram_id) AS unlock_count
    FROM users u ORDER BY created_at DESC LIMIT 200`).all();
  res.json({ ok: true, users: rows });
});
app.get('/api/admin/unlocks', requireAdmin, (req, res) => {
  const rows = db.prepare(`SELECT u.*, c.title, c.file_name, d.status AS delivery_status
    FROM unlocks u JOIN contents c ON c.id=u.content_id
    LEFT JOIN deliveries d ON d.unlock_id=u.id ORDER BY u.created_at DESC LIMIT 200`).all();
  res.json({ ok: true, unlocks: rows });
});

// ---------- অ্যাডমিন সেটিংস ও রেফারেল ----------
app.get('/api/admin/settings', requireAdmin, (req, res) => {
  res.json({ ok: true, settings: { referral_credit_per_referral: getReferralCredit() } });
});
app.patch('/api/admin/settings', requireAdmin, (req, res) => {
  if (req.body.referral_credit_per_referral !== undefined) {
    const v = Math.max(0, parseInt(req.body.referral_credit_per_referral, 10) || 0);
    setSetting('referral_credit_per_referral', v);
    log('info', 'settings_updated', { referral_credit_per_referral: v });
  }
  res.json({ ok: true, settings: { referral_credit_per_referral: getReferralCredit() } });
});
app.get('/api/admin/referrals', requireAdmin, (req, res) => {
  const rows = db.prepare(`SELECT r.*, u1.username AS referrer_username, u2.username AS referred_username
    FROM referrals r
    LEFT JOIN users u1 ON u1.telegram_id=r.referrer_telegram_id
    LEFT JOIN users u2 ON u2.telegram_id=r.referred_telegram_id
    ORDER BY r.created_at DESC LIMIT 200`).all();
  res.json({ ok: true, referrals: rows });
});

// ---------- এরর হ্যান্ডলার ----------
app.use((err, req, res, next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ ok: false, error: 'file_too_large_2gb_max' });
  log('error', 'server_error', { message: err && err.message });
  res.status(500).json({ ok: false, error: 'server_error' });
});

app.listen(PORT, () => {
  log('info', 'server_started', { port: PORT, ads_enabled: adsEnabled() });
  console.log(`\nContent Unlock Platform চলছে: http://localhost:${PORT}`);
  console.log(`  অ্যাডমিন: http://localhost:${PORT}/admin/`);
  console.log(`  মিনি অ্যাপ: http://localhost:${PORT}/miniapp/\n`);
  // ডেলিভারি বট একই প্রসেসে চালু করা (Render ফ্রি প্ল্যানে আলাদা
  // ওয়ার্কার চলে না — বট না চললে ডেলিভারি চিরকাল pending থাকে)।
  // টোকেন না থাকলে startDeliveryBot() শুধু false ফেরত দেয়, সার্ভার চলতে থাকে।
  try {
    startDeliveryBot();
  } catch (e) {
    log('error', 'delivery_bot_start_failed', { message: e.message });
    console.error('[ডেলিভারি বট] চালু হয়নি, সার্ভার তবু চলবে:', e.message);
  }
});
