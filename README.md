# Social Loop — Cloudflare Workers + D1 ভার্সন

আপনার পাইথন অ্যাপের পুরো লজিক এখানে JavaScript-এ (Cloudflare Workers + D1) লেখা। ল্যাপটপ বন্ধ থাকলেও ২৪ ঘণ্টা চলবে। ব্যাকগ্রাউন্ড কাজ (দেরিতে রিপ্লাই, ফলো-আপ, ক্যাম্পেইন) প্রতি মিনিটে Cron দিয়ে চলে।

## ১. একবারের সেটআপ (Windows, PowerShell / CMD)

Node.js (১৮+) ইনস্টল থাকতে হবে। ZIP এক্সট্র্যাক্ট করে ফোল্ডারে ঢুকুন:

```
cd social-loop-cloudflare
npm install
npx wrangler login
```

## ২. ডাটাবেস (D1) বানান

```
npx wrangler d1 create social-loop-db
```
আউটপুটে `database_id = "xxxxxxxx-...."` পাবেন। ওটা কপি করে `wrangler.toml` ফাইলে
`database_id = "PASTE-YOUR-D1-DATABASE-ID-HERE"` এর জায়গায় বসান।

তারপর টেবিল তৈরি:
```
npm run db:init
```

## ৩. সিক্রেট সেট করুন

```
npx wrangler secret put SECRET_KEY
npx wrangler secret put ADMIN_PASSWORD
```
- `SECRET_KEY`: **পুরনো অ্যাপের `data\secret.key` ফাইলের ভেতরের লেখা হুবহু পেস্ট করুন।** তাহলে সেভ করা Meta টোকেন / AI key আবার ডিক্রিপ্ট হবে। নতুন শুরু করলে যেকোনো লম্বা র‍্যান্ডম লেখা দিন (পরে বদলাবেন না)।
- `ADMIN_PASSWORD`: সুপার অ্যাডমিনের পাসওয়ার্ড (ইমেইল `wrangler.toml`-এর `ADMIN_EMAIL`)।

## ৪. পুরনো ডাটা আনতে চাইলে (ঐচ্ছিক)

```
python tools\export_sqlite_to_d1.py --db D:\social-loop\socialloop\data\socialloop.db --password "TempPass123" --out d1-data.sql
npx wrangler d1 execute social-loop-db --remote --file=d1-data.sql
```
- পুরনো পাসওয়ার্ড হ্যাশ Cloudflare-এ চেক করা যায় না, তাই **সবার পাসওয়ার্ড `TempPass123` (যেটা দিলেন)** হয়ে যাবে। লগইন করে বদলে নিবেন।
- পুরনো আপলোড করা ছবি/ভয়েস কপি হয় না। প্রোডাক্টের ছবি আবার আপলোড করুন (বা URL ব্যবহার করুন)।
- নতুন শুরু করলে এই ধাপ বাদ দিন।

## ৫. ডিপ্লয়

```
npx wrangler deploy
```
শেষে `https://social-loop.<আপনার-নাম>.workers.dev` লিংক পাবেন — এটাই আপনার স্থায়ী লিংক (ngrok লাগবে না)।

## ৬. Meta ওয়েবহুক

- Admin প্যানেল (`/admin`) → Platform settings → **Public URL** এ ওই workers.dev লিংক বসান (শেষে `/` ছাড়া)।
- Meta ডেভেলপার কনসোলে Callback URL: `https://<লিংক>/webhook/meta`, Verify token: Admin → Platform settings-এ যেটা দেখাচ্ছে।
- App ID / App Secret ও AI key Admin প্যানেল থেকেই দিন।

## ৭. R2 (ঐচ্ছিক, বেশি মিডিয়ার জন্য)
ডিফল্টে ছবি/ভয়েস D1-এর ভেতরেই থাকে (ছোট ব্যবহারে ঠিক আছে)। বেশি হলে Cloudflare-এ R2 চালু করে `npx wrangler r2 bucket create social-loop-media` দিন, তারপর `wrangler.toml`-এ R2 অংশের `#` তুলে আবার ডিপ্লয় করুন।

## ফ্রি প্ল্যানের সীমা (জানা দরকার)
- প্রতি রিকোয়েস্ট/Cron রানে মাত্র ১০ms CPU। লগইন বা AI-রিপ্লাই কখনো "exceeded CPU" এরর দিলে `wrangler.toml`-এর `[vars]` এ `PBKDF2_ITER = "10000"` দিন। বেশি ব্যবহার হলে Workers Paid ($5/মাস) নিলে এই সীমা প্রায় উঠে যায়।
- প্রতি রানে ৫০টা বাইরের/ডাটাবেস কল সীমা — তাই ক্যাম্পেইন একবারে ৫ জনকে পাঠায় (`CAMPAIGN_CHUNK` ভ্যারিয়েবলে বদলানো যায়), বড় ক্যাম্পেইন ধীরে ধীরে শেষ হবে।
- D1 ফ্রি: ৫ GB স্টোরেজ, দিনে ৫০ লাখ রিড / ১ লাখ রাইট।

## এই ভার্সনে যা নেই / আলাদা
- ইমেইল (SMTP) অ্যালার্ট নেই — পুশ নোটিফিকেশন ও Telegram কাজ করে।
- ffmpeg নেই — ভয়েস/ভিডিও কনভার্ট হয় না (যেমন আছে তেমন পাঠায়)।
- "আপটাইম" স্ট্যাটাস প্রতি মিনিটে আপডেট হয়।

## লোকাল টেস্ট (ঐচ্ছিক)
`node tools/dev.mjs --port 8787` (Node 22+) — ডেমো লগইন: demo@socialloop.app / demo1234 (`.dev-demo.db` ZIP-এ নেই; `export_sqlite_to_d1.py --sqlite-out dev.db` দিয়ে বানান)।
