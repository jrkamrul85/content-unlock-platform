/**
 * backend/db.js — SQLite ডাটাবেস (Node.js বিল্ট-ইন node:sqlite, কোনো পেইড সার্ভিস নয়)
 * সব টেবিল এখানে এক জায়গায় তৈরি হয় — সার্ভার ও ডেলিভারি বট দুজনেই এই ফাইল ব্যবহার করে।
 */
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

const DB_PATH = process.env.DATABASE_PATH || path.join(__dirname, '..', 'data', 'platform.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS contents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  category TEXT DEFAULT 'general',
  thumbnail_path TEXT,
  file_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_size INTEGER DEFAULT 0,
  file_type TEXT DEFAULT '',
  ad_count INTEGER DEFAULT 3,
  is_published INTEGER DEFAULT 0,
  is_featured INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  telegram_id INTEGER PRIMARY KEY,
  username TEXT,
  first_name TEXT,
  credit INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS unlocks (
  id TEXT PRIMARY KEY,
  content_id TEXT NOT NULL REFERENCES contents(id) ON DELETE CASCADE,
  telegram_id INTEGER NOT NULL REFERENCES users(telegram_id),
  status TEXT DEFAULT 'pending',
  unlocked_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(content_id, telegram_id)
);

CREATE TABLE IF NOT EXISTS deliveries (
  id TEXT PRIMARY KEY,
  unlock_id TEXT REFERENCES unlocks(id) ON DELETE CASCADE,
  content_id TEXT NOT NULL REFERENCES contents(id) ON DELETE CASCADE,
  telegram_id INTEGER NOT NULL REFERENCES users(telegram_id),
  status TEXT DEFAULT 'pending',
  attempts INTEGER DEFAULT 0,
  last_error TEXT,
  next_attempt_at TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS referrals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  referrer_telegram_id INTEGER NOT NULL REFERENCES users(telegram_id),
  referred_telegram_id INTEGER NOT NULL REFERENCES users(telegram_id),
  credit INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(referred_telegram_id)
);

CREATE TABLE IF NOT EXISTS ad_views (
  ymid TEXT PRIMARY KEY,
  telegram_id INTEGER NOT NULL,
  content_id TEXT NOT NULL,
  event_type TEXT DEFAULT 'impression',
  reward_event_type TEXT DEFAULT 'non_valued',
  zone_id TEXT DEFAULT '',
  sub_zone_id TEXT DEFAULT '',
  request_var TEXT DEFAULT '',
  estimated_price TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS favorites (
  telegram_id INTEGER NOT NULL,
  content_id TEXT NOT NULL REFERENCES contents(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (telegram_id, content_id)
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  level TEXT DEFAULT 'info',
  message TEXT NOT NULL,
  meta TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
`);

// পুরনো ডাটাবেসে নতুন কলাম/টেবিল যোগ করা (মাইগ্রেশন — পুরনো ডেটা নষ্ট হয় না)
function addColumn(table, column, def) {
  try {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
    if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
  } catch (e) { console.error('migration failed:', table, column, e.message); }
}
addColumn('contents', 'is_featured', 'INTEGER DEFAULT 0');
addColumn('contents', 'views', 'INTEGER DEFAULT 0');
addColumn('users', 'credit', 'INTEGER DEFAULT 0');

db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('referral_credit_per_referral', '1')").run();

function getSetting(key, fallback) {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  return row ? row.value : fallback;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
}
function getReferralCredit() {
  return Math.max(0, parseInt(getSetting('referral_credit_per_referral', '1'), 10) || 0);
}

/**
 * রেফারেল নথিভুক্ত করা — একজন নতুন ইউজার শুধু একবারই কারো রেফারেল হিসেবে গোনা হয়।
 * নিজেকে রেফার করলে বা আগেই রেফার হয়ে থাকলে ক্রেডিট দেওয়া হয় না।
 * ফেরত: { ok, credited, reason }
 */
function recordReferral(referrerId, referredId) {
  const referrer = parseInt(referrerId, 10);
  const referred = parseInt(referredId, 10);
  if (!referrer || !referred) return { ok: false, credited: false, reason: 'invalid_ids' };
  if (referrer === referred) return { ok: false, credited: false, reason: 'self_referral' };
  const exists = db.prepare('SELECT id FROM referrals WHERE referred_telegram_id=?').get(referred);
  if (exists) return { ok: false, credited: false, reason: 'already_referred' };
  const referrerRow = db.prepare('SELECT telegram_id FROM users WHERE telegram_id=?').get(referrer);
  if (!referrerRow) return { ok: false, credited: false, reason: 'referrer_not_found' };
  const credit = getReferralCredit();
  db.prepare('INSERT INTO referrals (referrer_telegram_id, referred_telegram_id, credit) VALUES (?, ?, ?)')
    .run(referrer, referred, credit);
  db.prepare('UPDATE users SET credit = credit + ? WHERE telegram_id=?').run(credit, referrer);
  log('info', 'referral_credited', { referrer_telegram_id: referrer, referred_telegram_id: referred, credit });
  return { ok: true, credited: true, credit };
}

function log(level, message, meta) {
  try {
    db.prepare('INSERT INTO logs (level, message, meta) VALUES (?, ?, ?)')
      .run(level, message, meta ? JSON.stringify(meta) : null);
  } catch (e) { console.error('log write failed:', e.message); }
  const stamp = new Date().toISOString();
  console.log(`[${stamp}] [${level}] ${message}`, meta ? JSON.stringify(meta) : '');
}

function genId(prefix) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return `${prefix}-${s}`;
}

module.exports = { db, log, genId, getSetting, setSetting, getReferralCredit, recordReferral };
