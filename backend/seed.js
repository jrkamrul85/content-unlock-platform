/**
 * backend/seed.js — স্টার্টআপে বেস কনটেন্ট সিড করা
 *
 * সমস্যা: Render ফ্রি প্ল্যানের ডিস্ক ephemeral — প্রত্যেক রিডিপ্লয়ে
 * data/platform.db ও uploads/ মুছে যায়, ফলে লাইভের ১২টা ভিডিও হারিয়ে যেত।
 * সমাধান: ১২টা বেস ভিডিও + থাম্বনেইল + মেটাডেটা রেপোর seed/ ফোল্ডারে থাকে
 * (git-এ কমিট করা)। সার্ভার স্টার্টে seed.json-এর যে টাইটেল ডাটাবেসে নেই,
 * সেটা seed/ থেকে uploads/-এ কপি করে DB রো বানিয়ে নেয়।
 *
 * - টাইটেল দিয়ে ডিডুপ: আগে থেকে থাকা কনটেন্ট আবার বানানো হয় না, তাই
 *   আংশিক ডিপ্লয়েও পরের ডিপ্লয় বাকিগুলো টপ-আপ করে দেয়।
 * - আইডি স্থায়ী (deterministic): seed.json-এর প্রতিটা এন্ট্রির ফিক্সড `id`
 *   (CNT-SEED-01 … CNT-SEED-12) ব্যবহার করা হয় — র‍্যান্ডম genId নয়।
 *   আগে র‍্যান্ডম আইডি প্রত্যেক রিডিপ্লয়ে বদলে যেত বলে মিনি অ্যাপের ক্যাশে
 *   থাকা পুরনো আইডি দিয়ে আনলক করলে `content_not_found` আসত। এখন আইডি
 *   আর কখনো বদলাবে না; `id` না থাকলে শুধু ফলব্যাক হিসেবে genId ব্যবহৃত হয়।
 * - seed ফাইল দুইভাবে থাকতে পারে: সরাসরি .mp4/.jpg (raw কপি) অথবা
 *   .b64 (base64 টেক্সট — গিটহাবের snapshot-push বাইনারি নেয় না বলে)।
 *   .b64 হলে ডিকোড করে আসল বাইনারি লেখা হয়। একটা বড় ফাইল একাধিক
 *   .b64 পার্টে ভাগ করা থাকলে (stored_file অ্যারে) পার্টগুলো জোড়া দিয়ে
 *   ডিকোড করা হয় — MCP রিকোয়েস্টের সাইজ সীমার (413) কারণে এটা দরকার।
 * - সিড ব্যর্থ হলেও সার্ভার থামবে না — শুধু লগে লেখা থাকবে।
 */
const fs = require('fs');
const path = require('path');
const { db, log, genId } = require('./db');

// seed/ থেকে একটা ফাইল ফিরিয়ে আনা: stored স্ট্রিং বা পার্টের অ্যারে হতে পারে;
// .b64 হলে base64 ডিকোড, নইলে raw কপি। কোনো পার্ট না থাকলে false।
function restoreStoredFile(seedDir, subdir, stored, destPath) {
  const parts = Array.isArray(stored) ? stored : [stored];
  if (!parts.length) return false;
  const bufs = [];
  for (const part of parts) {
    const src = path.join(seedDir, subdir, part);
    if (!fs.existsSync(src)) return false;
    if (part.includes('.b64')) bufs.push(Buffer.from(fs.readFileSync(src, 'utf8'), 'base64'));
    else bufs.push(fs.readFileSync(src));
  }
  fs.writeFileSync(destPath, Buffer.concat(bufs));
  return true;
}

function seedContents({ seedDir, filesDir, thumbsDir }) {
  const result = { seeded: 0, skipped: 0, missing: 0 };
  const manifestPath = path.join(seedDir, 'seed.json');
  if (!fs.existsSync(manifestPath)) return result;
  let entries;
  try {
    entries = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    log('error', 'seed_manifest_invalid', { message: e.message });
    return { ...result, error: 'seed_manifest_invalid' };
  }
  if (!Array.isArray(entries)) return { ...result, error: 'seed_manifest_not_array' };
  fs.mkdirSync(filesDir, { recursive: true });
  fs.mkdirSync(thumbsDir, { recursive: true });

  for (const e of entries) {
    if (!e || !e.title || !e.file) { result.skipped++; continue; }
    // স্থায়ী আইডি: seed.json-এর ফিক্সড id (CNT-SEED-NN); না থাকলে ফলব্যাক genId
    const seedId = typeof e.id === 'string' && /^CNT-SEED-\d{2}$/.test(e.id) ? e.id : null;
    const id = seedId || genId('CNT');
    // একই আইডি বা একই টাইটেল থাকলে আর বানাবে না — ডাবল হবে না
    const exists = db.prepare('SELECT id FROM contents WHERE id=? OR title=?').get(id, e.title);
    if (exists) { result.skipped++; continue; }

    const storedFile = e.stored_file || e.file;
    const storedThumb = e.stored_thumbnail || e.thumbnail;
    const destFile = path.join(filesDir, e.file);
    try {
      if (!restoreStoredFile(seedDir, 'files', storedFile, destFile)) {
        log('warn', 'seed_file_missing', { title: e.title, file: storedFile });
        result.missing++;
        continue;
      }
    } catch (err) {
      log('error', 'seed_copy_failed', { title: e.title, message: err.message });
      result.missing++;
      continue;
    }

    let destThumb = null;
    if (e.thumbnail) {
      destThumb = path.join(thumbsDir, e.thumbnail);
      try {
        if (!restoreStoredFile(seedDir, 'thumbnails', storedThumb, destThumb)) destThumb = null;
      } catch (err) {
        log('warn', 'seed_thumb_failed', { title: e.title, message: err.message });
        destThumb = null;
      }
    }

    const size = fs.statSync(destFile).size;
    db.prepare(`INSERT INTO contents
      (id, title, description, category, thumbnail_path, file_path, file_name, file_size, file_type, ad_count, is_published, is_featured)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, e.title, e.description || '', e.category || 'general',
        destThumb, destFile, e.file_name || e.file, e.file_size || size,
        e.file_type || '', e.ad_count == null ? 3 : e.ad_count,
        e.is_published ? 1 : 0, e.is_featured ? 1 : 0);
    result.seeded++;
  }
  if (result.seeded > 0) log('info', 'seed_completed', result);
  return result;
}

module.exports = { seedContents };
