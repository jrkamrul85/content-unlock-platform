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
 * - seed ফাইল দুইভাবে থাকতে পারে: সরাসরি .mp4/.jpg (raw কপি) অথবা
 *   .b64 (base64 টেক্সট — গিটহাবের snapshot-push বাইনারি নেয় না বলে)।
 *   .b64 হলে ডিকোড করে আসল বাইনারি লেখা হয়।
 * - সিড ব্যর্থ হলেও সার্ভার থামবে না — শুধু লগে লেখা থাকবে।
 */
const fs = require('fs');
const path = require('path');
const { db, log, genId } = require('./db');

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
    // একই টাইটেল থাকলে আর বানাবে না — ডাবল হবে না
    const exists = db.prepare('SELECT id FROM contents WHERE title=?').get(e.title);
    if (exists) { result.skipped++; continue; }

    const storedFile = e.stored_file || e.file;
    const storedThumb = e.stored_thumbnail || e.thumbnail;
    const srcFile = path.join(seedDir, 'files', storedFile);
    if (!fs.existsSync(srcFile)) {
      log('warn', 'seed_file_missing', { title: e.title, file: storedFile });
      result.missing++;
      continue;
    }
    const destFile = path.join(filesDir, e.file);
    try {
      if (storedFile.endsWith('.b64')) {
        fs.writeFileSync(destFile, Buffer.from(fs.readFileSync(srcFile, 'utf8'), 'base64'));
      } else {
        fs.copyFileSync(srcFile, destFile);
      }
    } catch (err) {
      log('error', 'seed_copy_failed', { title: e.title, message: err.message });
      result.missing++;
      continue;
    }

    let destThumb = null;
    if (e.thumbnail) {
      const srcThumb = path.join(seedDir, 'thumbnails', storedThumb);
      destThumb = path.join(thumbsDir, e.thumbnail);
      try {
        if (storedThumb && fs.existsSync(srcThumb)) {
          if (storedThumb.endsWith('.b64')) {
            fs.writeFileSync(destThumb, Buffer.from(fs.readFileSync(srcThumb, 'utf8'), 'base64'));
          } else {
            fs.copyFileSync(srcThumb, destThumb);
          }
        } else {
          destThumb = null;
        }
      } catch (err) {
        log('warn', 'seed_thumb_failed', { title: e.title, message: err.message });
        destThumb = null;
      }
    }

    const id = genId('CNT');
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
