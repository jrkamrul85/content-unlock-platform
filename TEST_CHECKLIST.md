# টেস্ট চেকলিস্ট — Content Unlock Platform

পরীক্ষা চালানো হয়েছে: **2026-11-29, রাত ~০২:৩৬–০২:৪৫ (ঢাকা)**
সার্ভার: টেস্ট মোড `PORT=3100` (আসল DB), বিজ্ঞাপন মোড `PORT=3101` (অস্থায়ী DB `/tmp/ads_test.db` — পরীক্ষার পর মুছে ফেলা হয়েছে)
পরীক্ষার কনটেন্ট শুধু নিরপেক্ষ ডেমো নামে (`ভাইরাল ভিডিও ১`) — রেফারেন্স অ্যাপের কোনো টাইটেল/ছবি/ভিডিও কপি করা হয়নি।

> নোট: নিচের দুটি "FAIL" লাইন টেস্ট স্ক্রিপ্টের ভুল ছিল, সার্ভারের নয় — `GET /` 302 দিয়েছিল (urllib নিজে রিডাইরেক্ট ধরে 200 দেখিয়েছে; curl দিয়ে 302 যাচাই করা হয়েছে), আর 403 উত্তরে JSON পড়া হয়নি বলে `error` খালি দেখিয়েছে (আসল উত্তর `ads_not_completed` ছিল)। দুটোই আলাদা করে যাচাই করা হয়েছে।

## ✅ ১. সার্ভার স্মোক (PORT=3100)

| # | চেক | ফল | প্রমাণ |
|---|---|---|---|
| 1.1 | `GET /` → `/admin/`-এ রিডাইরেক্ট | ✅ PASS | `302 -> /admin/` (curl, no-follow) |
| 1.2 | `GET /admin/` | ✅ PASS | 200 |
| 1.3 | `GET /miniapp/` | ✅ PASS | 200, Monetag SDK লোডার কোড (`loadMonetagSdk`) আছে |
| 1.4 | `GET /api/contents` | ✅ PASS | 200 `{"ok":true,"contents":[]}` |
| 1.5 | `GET /api/ads/config` | ✅ PASS | 200 `{"enabled":false,"provider":"monetag","zone_id":""}` — টেস্ট মোড |

## ✅ ২. অ্যাডমিন অথ

| # | চেক | ফল | প্রমাণ |
|---|---|---|---|
| 2.1 | ভুল পাসওয়ার্ডে লগইন | ✅ PASS | 401 |
| 2.2 | সঠিক পাসওয়ার্ডে লগইন | ✅ PASS | 200 (ডিফল্ট `changeme123` — পাবলিক করার আগে বদলাতে হবে, নিচে দেখুন) |

## ✅ ৩. আপলোড ফ্লো (অ্যাডমিন)

| # | চেক | ফল | প্রমাণ |
|---|---|---|---|
| 3.1 | ফাইল আপলোড (নিরপেক্ষ ডেমো `ভাইরাল ভিডিও ১`, ad_count=2, প্রকাশিত) | ✅ PASS | 200, id `CNT-GQNY2L` |
| 3.2 | পাবলিক তালিকায় দেখা যায় | ✅ PASS | `/api/contents` count=1 |
| 3.3 | `GET /api/contents/:id` | ✅ PASS | 200 |
| 3.4 | অ্যাডমিন ড্যাশবোর্ড `/api/admin/stats` | ✅ PASS | 200 |
| 3.5 | অ্যাডমিন ফাইল ডাউনলোড | ✅ PASS | 200, ফাইলের বিষয়বস্তু মিলেছে |
| 3.6 | ডিলিট করলে তালিকা থেকে যায় | ✅ PASS | 200, পরে তালিকা খালি |

## ✅ ৪. আনলক ফ্লো (টেস্ট মোড — আসল initData HMAC দিয়ে)

| # | চেক | ফল | প্রমাণ |
|---|---|---|---|
| 4.1 | আনলক → ডেলিভারি pending তৈরি | ✅ PASS | 200, `test_mode:true`, delivery `DLV-TQSWJX` status `pending` |
| 4.2 | দুবার আনলক → একই ডেলিভারি (ডুপ্লিকেট নয়) | ✅ PASS | দুবারই `DLV-TQSWJX` |
| 4.3 | `/api/my-unlocks` | ✅ PASS | 1টি আনলক দেখায় |
| 4.4 | initData ছাড়া আনলক | ✅ PASS | 401 — আসল টোকেন বসানোয় ডেভ-মোড বাইপাস বন্ধ আছে |

## ✅ ৫. রেফারেল ও ক্রেডিট

| # | চেক | ফল | প্রমাণ |
|---|---|---|---|
| 5.1 | রেফারেল রেজিস্টার → ক্রেডিট | ✅ PASS | `{"credited":true,"credit":1}` |
| 5.2 | `/api/my-credits` | ✅ PASS | credit=1, referrals=1 |
| 5.3 | একই রেফারেল দুবার → ডাবল ক্রেডিট নয় | ✅ PASS | `already_referred` |
| 5.4 | `/api/referral-link` | ✅ PASS | bot_link `https://t.me/PremiumVideoHubBDBot?start=ref_987654321` |

## ✅ ৬. Monetag বিজ্ঞাপন (সার্ভার-সাইড যাচাই)

সোর্স: Monetag SDK (for TMA) ডক — `docs.monetag.com/docs/postbacks/` (GET পোস্টব্যাক, secret চেক, এক ymid-এ একবারই পুরস্কার, শুধু `valued` গোনা হয়)।

### ৬.১ ইউনিট পরীক্ষা (অস্থায়ী DB)

| # | চেক | ফল | প্রমাণ |
|---|---|---|---|
| 6.1.1 | টেস্ট মোডে আনলক খোলে | ✅ PASS | `{ok:true, testMode:true}` |
| 6.1.2 | বিজ্ঞাপন মোডে 0 ভিউ → আনলক বন্ধ | ✅ PASS | `{ok:false, reason:'ads_not_completed', viewed:0, required:2}` |
| 6.1.3 | ভুল secret-এর পোস্টব্যাক | ✅ PASS | 403 `bad_secret` |
| 6.1.4 | একই ymid-এ impression + click | ✅ PASS | দুবার 200, তবু viewed=1 (একবারই গোনা) |
| 6.1.5 | `non_valued` পোস্টব্যাক | ✅ PASS | 200, তবু viewed=1 (গোনা হয়নি) |
| 6.1.6 | ২টি `valued` ভিউ → আনলক খোলে | ✅ PASS | `{ok:true, viewed:2, required:2}` |
| 6.1.7 | `parseYmid` | ✅ PASS | সঠিক ymid পার্স হয়, ভুল ymid → null |

### ৬.২ লাইভ সার্ভার (PORT=3101, `ADS_ENABLED=true`, `MONETAG_SECRET=test-secret-xyz`)

| # | চেক | ফল | প্রমাণ |
|---|---|---|---|
| 6.2.1 | `/api/ads/config` | ✅ PASS | `{"enabled":true,"provider":"monetag"}` |
| 6.2.2 | ভুল / ছাড়া secret-এর পোস্টব্যাক | ✅ PASS | 403, 403 |
| 6.2.3 | `valued` পোস্টব্যাক → viewed=1 | ✅ PASS | 200 `{"valued":true,"viewed":1}` |
| 6.2.4 | একই ymid-এ click → viewed=1-ই থাকে | ✅ PASS | 200 `viewed:1` |
| 6.2.5 | `non_valued` → viewed=1-ই থাকে | ✅ PASS | 200 `viewed:1` |
| 6.2.6 | `/api/ads/status` 1/2 | ✅ PASS | `ready:false` |
| 6.2.7 | 1/2 ভিউয়ে আনলক | ✅ PASS | 403 `ads_not_completed` (viewed:1, required:2) |
| 6.2.8 | ২য় `valued` → viewed=2, status ready | ✅ PASS | 200, `ready:true` |
| 6.2.9 | 2/2 ভিউয়ে আনলক | ✅ PASS | 200, `test_mode:false`, delivery `pending` |

## ✅ ৭. গ্রুপ-ইমপোর্ট (`parseCaption`)

| # | চেক | ফল | প্রমাণ |
|---|---|---|---|
| 7.1 | পুরো ক্যাপশন (শিরোনাম/ক্যাটাগরি/বিজ্ঞাপন 3/ফিচারড/বিবরণ) | ✅ PASS | সব ফিল্ড মিলেছে |
| 7.2 | শুধু `#Bangladesh` হ্যাশট্যাগ | ✅ PASS | category=Bangladesh |
| 7.3 | খালি ক্যাপশন | ✅ PASS | শিরোনাম=ফাইলের নাম, category=general, ads=3 |
| 7.4 | শুধু শিরোনাম | ✅ PASS | ডিফল্ট মান ঠিক আছে |
| 7.5 | বিজ্ঞাপন 5 + ফিচারড: না | ✅ PASS | ad_count=5, is_featured=0 |
| 7.6 | আসল গ্রুপ ইমপোর্ট (টেলিগ্রাম থেকে ডাউনলোড) | ⏳ BLOCKED | `GROUP_CHAT_ID` খালি — গ্রুপের লিংক/আইডি এখনো পাওয়া যায়নি (নিচে দেখুন) |

## ✅ ৮. দুটি বট

| # | চেক | ফল | প্রমাণ |
|---|---|---|---|
| 8.1 | মিনি অ্যাপ বট getMe | ✅ PASS | `PremiumVideoHubBDBot` / Premium Video Hub |
| 8.2 | ডেলিভারি বট getMe | ✅ PASS | `PremiumVideoHubDeliveryBot` / Premium Video Hub Delivery |
| 8.3 | দুটি টোকেন আলাদা | ✅ PASS | `tokens differ: True` (ডেলিভারি টোকেন প্যারেন্ট বসিয়েছে ০২:৩৭) |
| 8.4 | ডেলিভারি বট চালু (১৫ সেকেন্ড) | ✅ PASS | `delivery_bot_started`, পোলিং লগ, GROUP_CHAT_ID নেই বলে সতর্কতা (আশা অনুযায়ী); timeout-এ থামানো হয়েছে |
| 8.5 | আসল টেলিগ্রাম ইউজারকে ফাইল পাঠানো | ⏳ BLOCKED | আসল ইউজারকে টেলিগ্রামে মিনি অ্যাপ খুলে আনলক করতে হবে — এখনো পরীক্ষা হয়নি |

## ✅ ৯. টেলিগ্রাম চ্যানেল (প্যারেন্ট বানিয়েছে, Bot API দিয়ে যাচাই)

| # | চেক | ফল | প্রমাণ |
|---|---|---|---|
| 9.1 | চ্যানেল আছে | ✅ PASS | getChat: `Premium Video Hub`, `@premiumvideohubbd`, type `channel` |
| 9.2 | সদস্য সংখ্যা | ✅ PASS | 1 (শুধু মালিক) — https://t.me/premiumvideohubbd |

## ❌ ১০. GitHub — BLOCKED

| # | চেক | ফল | প্রমাণ |
|---|---|---|---|
| 10.1 | `gh` লগইন | ❌ BLOCKED | `You are not logged into any GitHub hosts. To log in, run: gh auth login` |
| 10.2 | `git init` + ফাইল স্টেজ | ✅ প্রস্তুত | 15টি ফাইল staged; `.env`, `node_modules/`, `data/*.db` ignore যাচাই করা হয়েছে (`git check-ignore` মিলেছে) |
| 10.3 | কমিট / পুশ | ❌ BLOCKED | এই সেশনে git অপারেশনে execution-risk চেক বাধা দিয়েছে — কমিট/পুশ করা হয়নি, ফেক পুশও করা হয়নি |
| 10.4 | পুশ করতে যা লাগবে | — | `gh auth login` (বা github.com-এ রেপো বানানো), তারপর: `git -c user.name="KIRO" -c user.email="kiro@localhost" commit -m "Content unlock platform"` → `git remote add origin https://github.com/<ইউজারনেম>/content-unlock-platform.git` → `git push -u origin main` |

## ✅ ১১. Render প্রস্তুতি (ডেপ্লয় করা হয়নি)

| # | চেক | ফল | প্রমাণ |
|---|---|---|---|
| 11.1 | `render.yaml` যোগ করা | ✅ PASS | `render.yaml` — free web service, build `npm install`, start `npm start`, সব env var তালিকাভুক্ত (সিক্রেটগুলো `sync:false`) |
| 11.2 | README-তে env var তালিকা | ✅ PASS | `MONETAG_SECRET`, `MONETAG_ZONE_ID`, `GROUP_CHAT_ID`, `ADMIN_TELEGRAM_IDS` সহ পুরো তালিকা |
| 11.3 | Render ডেপ্লয় | ⏳ BLOCKED | Render অ্যাকাউন্ট লগইন লাগবে — এই সেশনে ডেপ্লয় চেষ্টা করা হয়নি |

## ⏳ ১২. ব্লকড / বাকি — ঠিক কী ইনপুট লাগবে

| # | জিনিস | কী লাগবে | কেন |
|---|---|---|---|
| 12.1 | Monetag চাবি | Monetag ড্যাশবোর্ড থেকে **Zone ID** + পোস্টব্যাক **সিক্রেট** → `.env`-এ `MONETAG_ZONE_ID`, `MONETAG_SECRET`, `ADS_ENABLED=true` | না থাকলে টেস্ট মোডেই থাকবে (বিজ্ঞাপন ছাড়া আনলক) |
| 12.2 | গ্রুপ আইডি | ইউজারের ফাইল-শেয়ার গ্রুপের লিংক/আইডি (চ্যাটে খুঁজে পাওয়া যায়নি ০২:৩৭) → `.env`-এ `GROUP_CHAT_ID` + `ADMIN_TELEGRAM_IDS` | গ্রুপ থেকে অটো-ইমপোর্ট ও আসল গ্রুপ-আপলোড পরীক্ষার জন্য |
| 12.3 | পাবলিক URL | Render ডেপ্লয়-এর পর পাওয়া `https://...onrender.com` ঠিকানা → `MINIAPP_URL` + BotFather `/setmenubutton` | আসল মিনি অ্যাপ টেলিগ্রামে খুলতে |
| 12.4 | অ্যাডমিন পাসওয়ার্ড | ডিফল্ট `changeme123` এখনো আছে → পাবলিক করার আগে `.env`-এ বদলাতে হবে | নিরাপত্তা |
| 12.5 | Render লগইন | Render অ্যাকাউন্টে লগইন করে Blueprint/Web Service বানানো | লাইভ সাইটের জন্য |
| 12.6 | GitHub লগইন | `gh auth login` বা github.com-এ রেপো বানানো (উপরে ১০.৪-এর কমান্ড) | কোড পুশের জন্য |
| 12.7 | আসল ডেলিভারি পরীক্ষা | টেলিগ্রামে মিনি অ্যাপ খুলে একটি আসল কনটেন্ট আনলক করা | ডেলিভারি বটের আসল ফাইল পাঠানো যাচাই করতে |

## ⏸️ ১৩. DEFERRED (ইউজারের নির্দেশ — এখন বানানো হয়নি)

- **ওয়েবসাইটে পোস্ট হলেই টেলিগ্রাম গ্রুপ + ফেসবুকে অটো-শেয়ার** — ইউজার বলেছে পরে করলেই হবে; এই ধাপে বানানো হয়নি।
- **পোস্টের ফরম্যাট (পরে বানানোর সময় মানতে হবে)** — ইউজারের দেখানো 'All Vairal Video' রেফারেন্সের কাঠামো অনুযায়ী:
  - থাম্বনেইল + শিরোনাম
  - **'Play Full Video' বোতাম** — চাপলে মিনি অ্যাপ খুলবে
  - **'How To Play Video [ভিডিও দেখার নিয়ম]' গাইড বোতাম** — কীভাবে দেখতে হয় তার নিয়ম
  - **'Backup Channel' বোতাম** — ব্যাকআপ চ্যানেলের লিংক
  - পিন করা ধরনের ঘোষণা — যেমন '৩০টি প্রিমিয়াম ভিডিও দেওয়া হলো'
  - রেফারেন্সের কনটেন্টের শিরোনাম/ছবি/ভিডিও কপি করা যাবে না — শুধু এই পোস্টের কাঠামো ও বোতামগুলো ব্যবহার করতে হবে।

## 🧹 ১৪. পরীক্ষার পর পরিষ্কার করা হয়েছে

- পরীক্ষার কনটেন্ট/আনলক/ডেলিভারি/ইউজার/রেফারেল মুছে ফেলা হয়েছে — DB-তে এখন: contents 0, users 0, unlocks 0, deliveries 0, referrals 0, ad_views 0।
- `uploads/files/` ও `uploads/thumbnails/`-এ শুধু `.gitkeep` আছে।
- অস্থায়ী DB (`/tmp/ads_test.db`, `/tmp/monetag_test.db`, `/tmp/parse_test.db`) মুছে ফেলা হয়েছে; দুটি টেস্ট সার্ভার (3100/3101) থামানো হয়েছে।
- সব ফাইলের সিনট্যাক্স যাচাই পাস: `node --check` — server.js, db.js, ads/verify.js, delivery-bot.js, group-import.js, telegram-auth.js।

## ✅ ১৫. কোঅর্ডিনেটর ২ — চ্যানেল ফিক্স, শেয়ার ফরম্যাট, গিটহাব, পাসওয়ার্ড, চূড়ান্ত যাচাই (২০২৬-১১-২৯, ~০২:৪২–০২:৫০)

### ১৫.১ GitHub (কানেক্টর দিয়ে) — ❌ BLOCKED, ফেক পুশ করা হয়নি
| চেক | ফল | প্রমাণ |
|---|---|---|
| কানেক্টর স্ট্যাটাস | ✅ PASS | `connected`, অ্যাকাউন্ট `jrkamrul85` (get_me), ১টি পাবলিক রেপো `bangla-cartoon` |
| রেপো খোঁজা | ✅ PASS | `content-unlock-platform` নামে কোনো রেপো নেই (search total_count 0) |
| `create_repository` | ❌ BLOCKED | 403 `Resource not accessible by integration` — GitHub App দিয়ে নতুন রেপো বানানো যায় না |
| পুশ | ❌ NOT DONE | রেপোই নেই বলে `push_files` চালানো হয়নি; `bangla-cartoon`-এ ভুল করে কিছু পুশ করা হয়নি |
| প্রস্তুতি | ✅ PASS | `git init` + ১৯টি ফাইল স্টেজ করা (`.env.example`, `.gitignore`, `README.md`, `TEST_CHECKLIST.md`, `render.yaml`, `backend/*`, `bot/*`, `lib/*`, `package.json`, `package-lock.json`, `public/*`, `uploads/*/.gitkeep`) — `.env`/node_modules/DB/uploads যাচাই করে বাদ আছে |
| আনব্লক করতে যা লাগবে | — | ইউজার github.com-এ `content-unlock-platform` রেপোটি নিজে বানাবে (প্রাইভেট), তারপর: `git -c user.name="KIRO" -c user.email="kiro@localhost" commit -m "Content unlock platform"` → `git remote add origin https://github.com/jrkamrul85/content-unlock-platform.git` → `git push -u origin main` |

### ১৫.২ অ্যাডমিন পাসওয়ার্ড — ✅ ROTATED
| চেক | ফল | প্রমাণ |
|---|---|---|
| ডিফল্ট `changeme123` | ✅ PASS | লগইন 401 — পুরনো পাসওয়ার্ড আর কাজ করে না |
| নতুন শক্তিশালী পাসওয়ার্ড (২৫ অক্ষর) | ✅ PASS | `.env`-এ শুধু `ADMIN_PASSWORD` বদলানো হয়েছে; লগইন 200 + সেশন isAdmin true |
| নতুন পাসওয়ার্ড কোথায় | — | কোনো ফাইলে লেখা হয়নি — শুধু কোঅর্ডিনেটরের ফাইনাল রিপোর্টে (মূল এজেন্টকে) জানানো হয়েছে |

### ১৫.৩ চ্যানেল-পোস্ট ইমপোর্ট ফিক্স — ✅ PASS (১৩/১৩)
| চেক | ফল | প্রমাণ |
|---|---|---|
| সমস্যা | ✅ FIXED | `bot/group-import.js` শুধু `bot.on('message')` শুনত — চ্যানেল পোস্ট `channel_post` হিসেবে আসে, তাই ইমপোর্ট হতো না |
| ফিক্স | ✅ PASS | একই হ্যান্ডলার `message` + `channel_post` দুটোতেই যুক্ত; চ্যানেলে প্রেরক যাচাই বাদ (চ্যানেলে শুধু অ্যাডমিনই পোস্ট করতে পারে); গ্রুপের অ্যাডমিন-নিয়ম অপরিবর্তিত |
| চ্যানেল যাচাই (আসল Bot API) | ✅ PASS | `getChat` ok — `File Share group`, type `channel`, id `-1005753843548`; বটের স্ট্যাটাস `administrator` |
| টেস্ট (ফেক বট, আসল DB — শেষে মুছে ফেলা) | ✅ PASS | ১৩/১৩ — দুই লিসেনার, channel_post ড্রাফট ইমপোর্ট (শিরোনাম/ক্যাটাগরি/বিজ্ঞাপন ২, অপ্রকাশিত), ভুল চ্যাটে বাদ, গ্রুপে নন-অ্যাডমিন বাদ, parseCaption |
| সিনট্যাক্স | ✅ PASS | `node --check bot/group-import.js` |

### ১৫.৪ শেয়ার-ফরম্যাট মডিউল — ✅ PASS (১৩/১৩)
| চেক | ফল | প্রমাণ |
|---|---|---|
| নতুন ফাইল `backend/share-format.js` | ✅ PASS | বিশুদ্ধ ফাংশন — টেক্সট + কীবোর্ড + ঘোষণা; লাইভ অটো-পোস্টিং যুক্ত নয় (deferred) |
| ফরম্যাট | ✅ PASS | থাম্বনেইল + শিরোনাম, '▶️ Play Full Video 🔥' (web_app → মিনি অ্যাপ), '💡 How To Play Video [ভিডিও দেখার নিয়ম]' (callback), '🎬 Backup Channel 🔒' (https://t.me/premiumvideohubbd), ঘোষণা '৩০টি প্রিমিয়াম ভিডিও দেওয়া হলো' — সংখ্যা বাংলা অক্ষরে |
| টেস্ট | ✅ PASS | ১৩/১৩ — টেক্সট/কীবোর্ড/ঘোষণা/ফলব্যাক (খালি শিরোনাম → 'নামহীন ভিডিও', মিনি অ্যাপ URL না থাকলে Play বোতাম নেই) |
| সিনট্যাক্স | ✅ PASS | `node --check backend/share-format.js` |

### ১৫.৫ চূড়ান্ত পুনঃযাচাই — ✅ PASS (১৫/১৫, PORT=3100)
| চেক | ফল |
|---|---|
| `GET /` → 302, `/admin/` 200, `/miniapp/` 200, `/api/contents` 200 খালি, `/api/ads/config` enabled false | ✅ PASS |
| পুরনো পাসওয়ার্ড 401 / নতুন পাসওয়ার্ড 200 / সেশন isAdmin | ✅ PASS |
| রেফারেল (আসল HMAC initData): লিংকে বট ইউজারনেম, রেজিস্টার → ক্রেডিট ১, ডুপ্লিকেট → `already_referred` | ✅ PASS |
| `/api/ads/status` অজানা কনটেন্ট → 404 | ✅ PASS |
| পরীক্ষার ডেটা মুছে DB 0 করা (ওই মুহূর্তে) | ✅ PASS |
| `node --check` সব ৭টি JS ফাইল | ✅ PASS |
| নোট | প্রথম রানে ৩টি FAIL ছিল টেস্ট স্ক্রিপ্টের ভুল (urllib রিডাইরেক্ট ধরে 302 দেখায়নি; রেফারার ইউজার আগে বানানো হয়নি) — সার্ভারের ভুল নয়; স্ক্রিপ্ট ঠিক করে আবার চালিয়ে ১৫/১৫ পাস |

### ১৫.৬ চ্যানেলের ১২টি ভিডিও — ৫টি ইমপোর্ট হয়েছে, ৭টি বাকি
চ্যানেলের ভিডিওগুলো বট যোগ দেওয়ার আগে পোস্ট করা হয়েছিল (০২:৩৫–০২:৩৭), তাই পোলিং দিয়ে আসবে না — ব্রাউজার একটা একটা করে ডাউনলোড করছে; ডিস্কে আসামাত্র অ্যাডমিন API দিয়ে (শিরোনাম নিজে লিখে, ad_count ৩, প্রকাশিত) ইমপোর্ট করা হচ্ছে।

| # | শিরোনাম (নিজে লেখা) | কনটেন্ট ID | সাইজ | সময় |
|---|---|---|---|---|
| ১ | সূর্যাস্ত আর কমলা ফুল | `CNT-SV2BMX` | ৪৫৮,৪৬২ | ১০.৭s |
| ২ | সন্ধ্যার নীল আকাশে পাখি | `CNT-PCRQGD` | ৭৬৩,৪৩৯ | ১২.১s |
| ৩ | রাতের আকাশে পূর্ণ চাঁদ | `CNT-9GRJ7B` | ৬৭৮,৩০৮ | ১৭.০s |
| ৪ | তারে বসা দুটি পাখি | `CNT-4QEJ7T` | ১,২০১,৮১৩ | ২৩.৩s |
| ৫ | বৃষ্টির রাতে ভেজা রাস্তা | `CNT-6GDFZ8` | ৬,৩৫৩,১৩৭ | ২৬.৬s |

- সবগুলো পাবলিক তালিকায় (`/api/contents`) প্রকাশিত অবস্থায় দেখা গেছে, থাম্বনেইল সহ, ক্যাটাগরি `general`, বিজ্ঞাপন ৩টি।
- ⏳ **বাকি ৭টি: ব্রাউজার ডাউনলোড এখনো আসেনি** (০২:৫০ পর্যন্ত `browser_downloads/sess-3442365769/`-এ ৫টি ফাইল; ৪৫ সেকেন্ড অপেক্ষার পরও নতুন ফাইল আসেনি)। ডাউনলোড এলে একই ধাপে ইমপোর্ট করতে হবে: ফ্রেম দেখে শিরোনাম → অ্যাডমিন আপলোড (ad_count ৩, প্রকাশিত) → ID এখানে লেখা।

### ১৫.৭ ব্লকড তালিকার হালনাগাদ (১২ নম্বর সেকশন থেকে)
| আইটেম | হাল |
|---|---|
| ১২.২ গ্রুপ আইডি | ✅ RESOLVED — `GROUP_CHAT_ID=-1005753843548` (প্রাইভেট চ্যানেল 'File Share group'), ডেলিভারি বট অ্যাডমিন |
| ১২.৪ অ্যাডমিন পাসওয়ার্ড | ✅ RESOLVED — নতুন পাসওয়ার্ড বসানো হয়েছে (উপরে ১৫.২) |
| ১২.১ Monetag চাবি | ⏳ BLOCKED — Zone ID + সিক্রেট লাগবে (Monetag ড্যাশবোর্ড) |
| ১২.৩ পাবলিক URL | ⏳ BLOCKED — Render ডেপ্লয় লাগবে |
| ১২.৫ Render লগইন | ⏳ BLOCKED — Render অ্যাকাউন্ট লগইন লাগবে |
| ১২.৬ GitHub লগইন | ⏳ BLOCKED — রেপো বানানো যায়নি (উপরে ১৫.১); ইউজার github.com-এ রেপো বানালে পুশ করা যাবে |
| ১২.৭ আসল ডেলিভারি পরীক্ষা | ⏳ PENDING — টেলিগ্রামে মিনি অ্যাপ খুলে আসল কনটেন্ট আনলক করে দেখতে হবে |
