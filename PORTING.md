# PORTING CONTRACT — Python (Flask/SQLite) → Cloudflare Worker (JS/D1)

Goal: behave EXACTLY like the Python app in `/home/claude/socialloop/app/*.py` (same JSON shapes, same SQL, same logic,
same defaults, same Bangla/English strings, same edge cases). The existing browser front-end (`public/static/**`) is unchanged
and calls `/api/...`, so response shapes must match byte-for-byte in meaning. Translate line by line; do not "improve".

## Layout (ES modules, plain JS, NO npm packages, only Web APIs + node:async_hooks)
```
src/lib/{db,runtime,security,http,storage,tz,util}.js   <- already written; READ THEM FIRST (small)
src/{ai,catalog,channels,engine,notify,push,scheduler}.js   <- same names as app/*.py
src/routes/{auth,api,admin,hooks,settings,sites,push}.js    <- Flask blueprints -> route() calls
src/index.js   (imports every routes/*.js and scheduler.js)  <- already written
```
Each Python module → JS module with the SAME exported function names (snake_case kept!) so other modules can call
e.g. `engine.schedule_idle(...)`. Export every top-level function that another Python module (or a route) uses. Internal
helpers keep their names too (leading underscore ok).

## Rules
1. **Everything that touches the DB / network / crypto is async → always `await`.** A forgotten `await` is the #1 bug.
   `db.q(sql,[args])` → array of objects; `db.one` → object|null; `db.run` → lastrowid; `db.exec` → {changes,last_row_id};
   `db.batch([[sql,args],..])`. Args are ARRAYS (Python tuples). `db.jl/jd/now/get_setting/set_setting/log/deep_merge` as in Python
   (`get_setting`, `set_setting`, `log` are async; `jl`,`jd`,`now`,`deep_merge` sync).
   `security.*`: `enc/dec/hash_pw/check_pw/plan_info/expire_if_needed/user_public` async; `token()`, `owner_id(u)`, `has_perm(u,p)`, `rate_limit()` sync.
2. **Python truthiness ≠ JS.** `[]`, `{}` are truthy in JS. Use `truthy()` from util.js where Python tested an object/list/str, and
   `x == null` for `is None`. `dict.get(k, d)` → `obj?.[k] ?? d` (careful: `0`/`""` stay valid). `or` defaults: use `||` only when Python's falsy rules match.
3. **No threads/sleep.** `threading.Thread(target=f).start()` → `background(f())` (runtime.js, uses ctx.waitUntil). `time.sleep(s)` → `await sleep(s*1000)`.
   Long waits (>25 s) are NOT possible inside a request: use a `jobs` row (kind/run_at) — the Cron tick (scheduler.tick) runs due jobs every minute.
4. **HTTP out:** `requests.get/post(url, ..., timeout=t)` → `fetchT(url, {method, headers, body}, t)`; JSON body: `JSON.stringify`, header content-type. Multipart: `FormData` + `Blob`.
   Keep the same Graph API URLs/fields. Errors: replicate `ChannelError`/`AIError`/`PlanLocked` classes (export them, extend Error).
5. **Request handling:** blueprint routes → `route(method, "/api/x/<int:id>", async (c) => {...}, {auth: "perm"|true|"admin", paid: true})`.
   Python decorators map: `@auth("orders")`→`{auth:"orders"}`, `@auth()`→`{auth:true}`, `@admin_required`→`{auth:"admin"}`, `@paid_required`→`paid:true`.
   Handler gets `c`: `c.body()` (async, parsed JSON or {}), `c.args.get(name, default)`, `c.params`, `c.user`, `c.owner` (=O()), `c.ip`, `c.env`,
   `c.form()` (FormData), `c.bytes()`, `c.json(obj,status)`, `c.err(msg,code)`, `c.redirect(url)`, `c.setCookie/login/logout`.
   Return: a plain object (→ JSON 200), `[obj, status]`, or a `Response`. `jsonify(error=..),code` → `c.err(msg, code)`.
   Helper functions that used Flask's global `request` must take `c` as first parameter (e.g. `page_args(c,...)`, `date_range(c, owner)`).
   Non-route code (engine/ai/channels/notify/push/scheduler) has no request: it only gets ids/rows as in Python.
6. **Time zones:** use `src/lib/tz.js` (`localParts, localToTs, dayStart, startOfDay, fmt`). `engine.tz_of(owner)` returns an IANA string (not ZoneInfo).
   Python datetime arithmetic → compute via `localToTs`. Keep the semantics (weekday: Monday=0).
7. **Regex:** JS needs the `u` flag for Bengali/Unicode; Python `\w`,`\b` are Unicode-aware, JS's are ASCII — replace with explicit classes
   (`[\p{L}\p{N}_]` with `u`) when the text can be Bengali. `re.I` → `i`. Test every ported regex on a Bengali sample.
8. **Numbers/JSON:** `round()` → `pyround` (banker's). Python `int(x)` truncs; `float`. `json.dumps(..., ensure_ascii=False)` = `JSON.stringify`.
9. **Files:** no filesystem. Media bytes via `src/lib/storage.js` (`put/get/del/delPrefix`), keys exactly like Python (`m/<owner>/<name><ext>`, URL `/media/<key>`).
   `ffmpeg`/subprocess is NOT available: wherever Python shells out, skip gracefully (return the original) and report `ffmpeg: false` in status endpoints.
   `socket`/DNS checks → `safe_public_url` in util.js. `csv` → `csv_response` in util.js. `secrets.token_urlsafe(n)` → `urlsafeToken(n)`. `hashlib`/`hmac`/`base64` → WebCrypto (`crypto.subtle`).
10. **Web push** (push.js): VAPID ES256 + RFC 8291 aes128gcm with WebCrypto (ECDH P-256, HKDF, AES-GCM, ECDSA P-256) instead of `cryptography`. Same key storage (setting owner 0 "vapid").
11. Do NOT change the DB schema (`schema.sql`, generated from Python's final schema). If you truly need a table, tell the lead.
12. Strings shown to users/AI prompts: copy verbatim (including Bangla).
13. Keep comments short. No new features. When Python behaviour is odd, replicate it.

## How to test (no wrangler, no network installs)
* `node --check file.js` for syntax; `node --input-type=module -e "import('./src/index.js')"` must import without throwing.
* Dev server on Node with a D1 stand-in: `node tools/dev.mjs --db .dev-demo.db --port 8787 --cron 0` (a converted copy of demo data; login demo@socialloop.app / demo1234, admin admin@socialloop.app / admin12345 may not exist in the demo DB).
  Copy `.dev-demo.db` to your own file (e.g. `cp .dev-demo.db .dev-<yourname>.db`) and use your own port so agents don't collide.
* **Reference server** (the real Python app, same demo data) runs on `http://localhost:5000` — compare responses: same login, same GET endpoints, then diff the JSON
  (e.g. `curl -c jar -H 'X-SL: 1' -H 'content-type: application/json' -d '{"email":"demo@socialloop.app","password":"demo1234"}' localhost:5000/api/auth/login`).
  Never POST destructive calls to the reference server's shared DB beyond reading; for write endpoints test only against your own JS copy and reason from the Python source.
* Outgoing network (Meta/Gemini) is unavailable; test those paths by stubbing `globalThis.fetch` in a throwaway test script under `tools/test-<name>.mjs`.
* Write a short `tools/test-<module>.mjs` for your module that exercises the main paths (kept in repo).

## Deliver
When done reply with: files written, anything NOT ported (and why), exported-name differences, known risks. Be honest about gaps.

## Cloudflare limits to design around (Workers FREE plan; paid plan relaxes them)
* **10 ms CPU per request / cron run, 50 subrequests (fetch + D1 queries) per invocation, `waitUntil` ≤ 30 s after response.**
  Waiting for network (Gemini/Meta/D1) is NOT CPU, but JSON/regex/loops/crypto are. So: keep hot paths lean —
  (a) no N+1 query loops: fetch with one SQL (`WHERE id IN (...)`, JOIN, `GROUP BY`) or `db.batch`; aim for ≤ 30 D1 queries per webhook/reply/route;
  (b) where Python aggregated big result sets in a loop (dashboard stats etc.) prefer SQL `SUM/COUNT/GROUP BY` returning the same numbers; if you must loop, keep it linear and cheap;
  (c) never load unbounded rows (LIMIT) unless Python did; (d) do not re-parse the same JSON repeatedly.
* A job runner invocation therefore processes few jobs: the Cron tick runs ≤ 5 due jobs, and each extra job is chained in `background()` only when cheap.
* Job kinds in the `jobs` table: `reply`, `idle`, `promised`, `post_order`, `revive`, `campaign` (campaign = NEW: one job per campaign step; payload `{"campaign_id":N}`;
  each run sends a small batch (≈8 customers, same pacing/skips as Python `_run_campaign`) then, if customers remain, inserts the next `campaign` job for ~now+5s). 
* `scheduler.js` exports: `tick()` (cron: expire plans, cleanup, heartbeat setting owner 0 `{"t": now}`, claim+run due jobs), `run_due(limit=3)` (claim+run due jobs now),
  `kick(run_at)` (if run_at is within ~25 s: `background(sleep until run_at, then run_due())`; otherwise nothing — cron will pick it up).
  `engine` MUST call `scheduler.kick(run_at)` right after inserting a `reply` job so that typing-delay replies still go out within seconds.
