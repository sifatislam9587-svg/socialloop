// Provider-agnostic AI client: OpenAI-compatible, Gemini and Anthropic (port of app/ai.py).
// generate(owner, system, turns, opts) — opts = {kind, customer_id, json_mode, max_tokens, cred} (Python kwargs).
import * as db from "./lib/db.js";
import * as security from "./lib/security.js";
import { fetchT, env, sleep } from "./lib/runtime.js";
import { b64 as _b64, mimeExt, truthy } from "./lib/util.js";
import { PROVIDERS, HELPERS, capabilities, is_chat_model } from "./catalog.js";
import * as channels from "./channels.js";

const TIMEOUT = 28; // Python uses 90 s; Workers background work is cut off ~30 s after the request, so fail cleanly before that

export class AIError extends Error { constructor(m) { super(m); this.name = "AIError"; } }
export class PlanLocked extends AIError { constructor(m) { super(m); this.name = "PlanLocked"; } }

/** POST JSON with one quick retry; network trouble becomes AIError. -> {status, text, json()} (python requests.Response) */
async function _post(url, { headers = {}, json = null, timeout = TIMEOUT } = {}) {
  let last = null;
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetchT(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(json) }, timeout);
      return _wrap(r);
    } catch (e) { last = e; }
  }
  throw new AIError("AI service did not answer in time (" + ((last && last.name) || "Error") + "). Check internet or try again.");
}
async function _wrap(r) {
  const text = await r.text();
  return { status: r.status, text, json() { return JSON.parse(text); } };
}
async function _get(url, headers, timeout) { return _wrap(await fetchT(url, { method: "GET", headers }, timeout)); }

// ---------------------------------------------------------------- credentials
/** Several API keys can be stored in one encrypted value, one per line. */
export function split_keys(raw) {
  const out = [];
  for (const k of String(raw || "").split(/[\s,;]+/)) if (k && !out.includes(k)) out.push(k);
  return out;
}

export function merge_keys(old_raw, new_raw, replace = false) {
  const keys = replace ? [] : split_keys(old_raw);
  for (const k of split_keys(new_raw)) if (!keys.includes(k)) keys.push(k);
  return keys.join("\n");
}

export const tails = (raw) => split_keys(raw).map((k) => "…" + k.slice(-4));

export async function platform_ai() {
  const s = (await db.get_setting(0, "platform_ai", {})) || {};
  const raw = await security.dec(s.key_enc ?? "");
  const ks = split_keys(raw);
  return { provider: s.provider ?? null, key: ks.length ? ks[0] : "", keys: ks, model: s.model ?? null };
}

/** -> {provider,key,keys,model,source} or throws AIError / PlanLocked. */
export async function resolve(owner) {
  const pi = await security.plan_info(owner);
  if (!pi.is_paid) throw new PlanLocked("AI automation is locked on the Free plan");
  if (pi.key_mode === "platform") {
    const p = await platform_ai();
    if (!(p.provider && p.key && p.model)) throw new AIError("Platform AI key is not configured by the admin yet");
    return { provider: p.provider, key: p.key, keys: p.keys, model: p.model, source: "platform" };
  }
  const c = await db.one("SELECT * FROM ai_connections WHERE owner_id=? AND is_active=1 ORDER BY id DESC LIMIT 1", [owner]);
  if (!c) throw new AIError("No AI model connected. Go to Connect → AI models");
  const ks = split_keys(await security.dec(c.key_enc));
  return { provider: c.provider, key: ks.length ? ks[0] : "", keys: ks, model: c.model, source: "own" };
}

/** Find an OpenAI/Groq key usable for Whisper transcription. -> [provider, key] | null */
async function _transcribe_creds(owner, cred) {
  if (cred.provider === "openai" || cred.provider === "groq") return [cred.provider, cred.key];
  const pi = await security.plan_info(owner);
  if (pi.key_mode === "platform") {
    const p = await platform_ai();
    if ((p.provider === "openai" || p.provider === "groq") && p.key) return [p.provider, p.key];
    return null;
  }
  for (const prov of ["openai", "groq"]) {
    const c = await db.one("SELECT key_enc FROM ai_connections WHERE owner_id=? AND provider=? ORDER BY id DESC", [owner, prov]);
    if (c) return [prov, await security.dec(c.key_enc)];
  }
  return null;
}

export async function transcribe(owner, cred, audio_bytes, mime = "audio/ogg", creds = null) {
  const t = creds || (await _transcribe_creds(owner, cred));
  if (!t) return null;
  const [prov, key] = t;
  const base = PROVIDERS[prov].base;
  let model = prov === "openai" ? "whisper-1" : "whisper-large-v3-turbo";
  const e = env() || {};
  if (e.OPENAI_TRANSCRIBE_MODEL && prov === "openai") model = e.OPENAI_TRANSCRIBE_MODEL;
  let ext = mimeExt(mime.split(";")[0]);
  ext = ext === ".bin" ? ".ogg" : ext;
  const fd = new FormData();
  fd.append("file", new Blob([audio_bytes], { type: mime }), "audio" + ext);
  fd.append("model", model);
  const r = await _wrap(await fetchT(base + "/audio/transcriptions", { method: "POST", headers: { Authorization: "Bearer " + key }, body: fd }, TIMEOUT));
  if (r.status >= 300) throw new AIError("Transcription failed: " + r.text.slice(0, 200));
  await db.run("INSERT INTO ai_usage(owner_id,provider,model,source,kind,created_at) VALUES(?,?,?,?,?,?)",
    [owner, prov, model, cred.source, "transcribe", db.now()]);
  return r.json().text ?? "";
}

// ---------------------------------------------------------------- media helpers
const KIND_CAP = { image: "image", audio: "audio", video: "video" };

export async function media_settings(owner) { return db.get_setting(owner, "media"); }

/** Credentials of a *different* model that can read `kind` of media for us (or null). */
export async function helper_cred(owner, kind) {
  const pref = (await media_settings(owner))[kind] ?? "auto";
  if (pref === "off") return null;
  const pi = await security.plan_info(owner);
  const conns = [];
  if (pi.key_mode === "platform") {
    const p = await platform_ai();
    if (p.provider && p.key) conns.push({ provider: p.provider, key: p.key, model: p.model, source: "platform", id: 0 });
  } else {
    const rows = await db.q("SELECT * FROM ai_connections WHERE owner_id=? ORDER BY is_active DESC, id DESC", [owner]);
    rows.sort((a, b) => (String(a.id) === String(pref) ? 0 : 1) - (String(b.id) === String(pref) ? 0 : 1));
    for (const r of rows) conns.push({ provider: r.provider, key: await security.dec(r.key_enc), model: r.model, source: "own", id: r.id });
  }
  for (const c of conns) {
    const mid = (HELPERS[c.provider] || {})[kind];
    if (mid) return { ...c, model: mid };
  }
  return null;
}

export function can_read(cred, kind) { return !!capabilities(cred.provider, cred.model)[KIND_CAP[kind]]; }

async function _ask(owner, cred, prompt, media, customer_id = null) {
  const [text] = await generate(owner, "You are a precise media-reading assistant for an online shop. Output plain text only.",
    [{ role: "user", text: prompt, media }], { kind: "media", customer_id, max_tokens: 700, cred });
  return (text || "").trim();
}

const IMG_PROMPT = "Describe this image sent by a shop customer, in 2-5 short sentences. Mention the product/item, colours, any readable text, " +
  "prices, and if it is a payment screenshot give the amount, method and transaction ID. Reply in English.";
const AUD_PROMPT = "Transcribe this voice message from a customer exactly as spoken (it may be Bangla, English or mixed). " +
  "Output only the transcript, no commentary.";
const VID_PROMPT = "Describe what happens in this short video sent by a shop customer in 2-5 short sentences, and write down anything spoken.";

/** ffmpeg is not available on Workers. */
export function _ffmpeg() { return false; }

/** -> [frames, audio] — needs ffmpeg, which Workers do not have: same result as Python without ffmpeg. */
async function _video_parts(data, mime) { return [[], null]; }

/** Turn media the chat model can't read into text using a helper model. Returns text or null. */
export async function describe(owner, main_cred, kind, mime, data, customer_id = null) {
  mime = sniff_mime(mime, data, kind);
  try {
    if (kind === "image") {
      const h = await helper_cred(owner, "image");
      return h ? await _ask(owner, h, IMG_PROMPT, [["image", mime, data]], customer_id) : null;
    }
    if (kind === "audio") {
      const h = await helper_cred(owner, "audio");
      if (h && HELPERS[h.provider].audio === "whisper") return (await transcribe(owner, main_cred, data, mime, [h.provider, h.key])) || null;
      if (h) return (await _ask(owner, h, AUD_PROMPT, [["audio", mime, data]], customer_id)) || null;
      return (await transcribe(owner, main_cred, data, mime)) || null;
    }
    if (kind === "video") {
      const h = await helper_cred(owner, "video");
      if (h && data.length < 18 * 1024 * 1024) return await _ask(owner, h, VID_PROMPT, [["video", mime, data]], customer_id);
      const [frames, audio] = await _video_parts(data, mime);
      const out = [];
      const hi = await helper_cred(owner, "image");
      if (frames.length && hi) out.push(await _ask(owner, hi, "These are frames from a short video sent by a shop customer. " + VID_PROMPT, frames.map((f) => ["image", "image/jpeg", f]), customer_id));
      if (audio) {
        const tr = await describe(owner, main_cred, "audio", "audio/mpeg", audio, customer_id);
        if (tr) out.push("Spoken: " + tr);
      }
      return out.join(" ") || null;
    }
  } catch (e) {
    return null;
  }
  return null;
}

/** Before the main model answers: read media it cannot read natively and store a text note on the message. */
export async function annotate_media(owner, cust, pend) {
  const cred = await resolve(owner);
  for (const m of pend) {
    const k = m.type;
    if (!(k in KIND_CAP) || m.ai_note || !m.media_path) continue;
    if (can_read(cred, k)) continue;
    const f = await channels.media_file(m.media_path);
    if (!f) continue;
    const note = await describe(owner, cred, k, m.media_mime || "application/octet-stream", f.bytes, cust.id);
    if (note) {
      await db.run("UPDATE messages SET ai_note=? WHERE id=?", [note.slice(0, 1500), m.id]);
      m.ai_note = note.slice(0, 1500);
    }
  }
}

// ---------------------------------------------------------------- generation
/** turns: [{role:'user'|'assistant', text, media:[[kind,mime,bytes]]}] */
export async function generate(owner, system, turns, opts = {}) {
  if (typeof opts === "string") opts = { kind: opts };
  const { kind = "reply", customer_id = null, json_mode = false, max_tokens = 900 } = opts;
  const cred = opts.cred || (await resolve(owner));
  const caps = capabilities(cred.provider, cred.model);
  turns = await _prepare_media(owner, cred, caps, turns);
  const kindname = PROVIDERS[cred.provider].kind;
  const keys = truthy(cred.keys) ? cred.keys : [cred.key];
  const now = Date.now() / 1000;
  let last_err = null, text = null, tin, tout;
  let ready = keys.filter((k) => (_cool.get(k) || 0) <= now);
  if (!ready.length) ready = keys.slice(0, 1);
  for (const k of ready) {
    const c2 = { ...cred, key: k };
    try {
      const call = () => (kindname === "gemini" ? _gemini(c2, system, turns, json_mode, max_tokens)
        : kindname === "anthropic" ? _anthropic(c2, system, turns, max_tokens) : _openai(c2, system, turns, json_mode, max_tokens));
      // provider overloaded (503 "high demand" etc.): wait a little and try again, up to 3 times in total
      for (let attempt = 0; ; attempt++) {
        try { [text, tin, tout] = await call(); break; }
        catch (e) {
          const m = String((e && e.message) || "").toLowerCase();
          if (attempt >= 2 || !(e instanceof AIError) || !/error (500|502|503|504)|unavailable|high demand|overloaded/.test(m)) throw e;
          await sleep(attempt === 0 ? 2000 : 4000);
        }
      }
      break;
    } catch (e) {
      if (!(e instanceof AIError)) throw e;
      last_err = e;
      const wait = _cooldown(String(e.message));
      if (!wait || keys.length === 1) throw e;
      _cool.set(k, Date.now() / 1000 + wait);
      await db.log(owner, "warn", "ai", `AI key …${k.slice(-4)} paused for ${wait}s (${String(e.message).slice(0, 90)}) — trying the next key`);
    }
  }
  if (text === null) throw last_err || new AIError("No AI key available");
  await db.run("INSERT INTO ai_usage(owner_id,customer_id,provider,model,source,tokens_in,tokens_out,kind,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
    [owner, customer_id, cred.provider, cred.model, cred.source, tin, tout, kind, db.now()]);
  return [text, { tokens_in: tin, tokens_out: tout, provider: cred.provider, model: cred.model }];
}

const _cool = new Map();

/** Seconds to rest an API key after this error (0 = the error is not about the key, do not rotate). */
export function _cooldown(msg) {
  const m = msg.toLowerCase();
  if (/error (401|403)|api key not valid|api_key_invalid|invalid api key|permission_denied|incorrect api key/.test(m)) return 3600;
  if (m.includes("error 429") || m.includes("quota") || m.includes("rate limit") || m.includes("resource_exhausted"))
    return /per ?day|daily|perday/.test(m) ? 3600 : 90;
  if (/error (500|502|503|504)|unavailable|high demand|overloaded|did not answer in time/.test(m)) return 20;
  return 0;
}

/** Providers reject application/octet-stream — detect the real type from the file's first bytes. */
export function sniff_mime(mime, data, kind = null) {
  const m = (mime || "").split(";")[0].trim().toLowerCase();
  if (m && m !== "application/octet-stream" && m !== "binary/octet-stream" && m.includes("/")) return m;
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data || []);
  let h = "";
  for (let i = 0; i < Math.min(16, u8.length); i++) h += String.fromCharCode(u8[i]);
  const s = (a, b) => h.slice(a, b);
  if (s(0, 3) === "\xff\xd8\xff") return "image/jpeg";
  if (s(0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (s(0, 4) === "GIF8") return "image/gif";
  if (s(0, 4) === "RIFF" && s(8, 12) === "WEBP") return "image/webp";
  if (s(0, 4) === "RIFF" && s(8, 12) === "WAVE") return "audio/wav";
  if (s(4, 8) === "ftyp") return kind !== "audio" ? "video/mp4" : "audio/mp4";
  if (s(0, 4) === "OggS") return "audio/ogg";
  if (s(0, 3) === "ID3" || s(0, 2) === "\xff\xfb" || s(0, 2) === "\xff\xf3") return "audio/mpeg";
  if (s(0, 4) === "\x1aE\xdf\xa3") return kind === "video" ? "video/webm" : "audio/webm";
  if (s(0, 4) === "%PDF") return "application/pdf";
  return { image: "image/jpeg", audio: "audio/ogg", video: "video/mp4" }[kind] || "application/octet-stream";
}

/** Downgrade media the model can't natively read into text (transcription / notes). */
async function _prepare_media(owner, cred, caps, turns) {
  const out = [];
  for (const t of turns) {
    let text = t.text || "";
    const media = [];
    for (let [kind, mime, data] of (t.media || [])) {
      mime = sniff_mime(mime, data, kind);
      if (kind === "image" && caps.image) media.push([kind, mime, data]);
      else if (kind === "audio" && caps.audio) media.push([kind, mime, data]);
      else if (kind === "video" && caps.video && data.length < 18 * 1024 * 1024) media.push([kind, mime, data]);
      else if (kind === "audio") {
        const tr = await describe(owner, cred, "audio", mime, data);
        text += tr ? `\n[Voice message transcript]: ${tr}` : "\n[Customer sent a voice message that could not be understood — ask them politely to type it.]";
      } else if (kind === "image") {
        const ds = await describe(owner, cred, "image", mime, data);
        text += ds ? `\n[Image sent by customer — description]: ${ds}` : "\n[Customer sent an image this model cannot see — ask them to describe it.]";
      } else if (kind === "video") {
        const ds = await describe(owner, cred, "video", mime, data);
        text += ds ? `\n[Video sent by customer — description]: ${ds}` : "\n[Customer sent a video this model cannot watch — ask them to describe it in text.]";
      }
    }
    out.push({ role: t.role, text: text.trim(), media });
  }
  return out;
}

async function _openai(cred, system, turns, json_mode, max_tokens) {
  const base = PROVIDERS[cred.provider].base;
  const msgs = [{ role: "system", content: system }];
  for (const t of turns) {
    if (t.media.length) {
      const parts = [{ type: "text", text: t.text || "(media)" }];
      for (const [kind, mime, data] of t.media) {
        if (kind === "image") parts.push({ type: "image_url", image_url: { url: `data:${mime};base64,${_b64(data)}` } });
        else if (kind === "audio") {
          const fmt = mime.includes("mpeg") || mime.includes("mp3") ? "mp3" : "wav";
          parts.push({ type: "input_audio", input_audio: { data: _b64(data), format: fmt } });
        }
      }
      msgs.push({ role: t.role, content: parts });
    } else msgs.push({ role: t.role, content: t.text || "(empty)" });
  }
  const body = { model: cred.model, messages: msgs };
  const mname = cred.model;
  if (/^(o\d|gpt-5)/.test(mname)) body.max_completion_tokens = Math.max(max_tokens, 2500);
  else { body.max_tokens = max_tokens; body.temperature = 0.5; }
  if (json_mode && ["openai", "xai", "deepseek", "mistral", "groq"].includes(cred.provider) && !/^(o1|deepseek-reasoner)/.test(mname))
    body.response_format = { type: "json_object" };
  const hdr = { Authorization: "Bearer " + cred.key };
  let r = await _post(base + "/chat/completions", { headers: hdr, json: body });
  if (r.status === 400 && r.text.includes("json_validate_failed") && "response_format" in body) {
    delete body.response_format; // this model cannot do JSON mode: ask again as plain text, the reply is salvaged later
    r = await _post(base + "/chat/completions", { headers: hdr, json: body });
  }
  if (r.status >= 300) throw new AIError(`${cred.provider} error ${r.status}: ${r.text.slice(0, 300)}`);
  const j = r.json();
  const u = j.usage || {};
  return [j.choices[0].message.content || "", u.prompt_tokens ?? 0, u.completion_tokens ?? 0];
}

async function _gemini(cred, system, turns, json_mode, max_tokens) {
  const contents = [];
  for (const t of turns) {
    let parts = [];
    if (t.text) parts.push({ text: t.text });
    for (const [kind, mime, data] of t.media) parts.push({ inline_data: { mime_type: mime.split(";")[0], data: _b64(data) } });
    if (!parts.length) parts = [{ text: "(empty)" }];
    contents.push({ role: t.role === "user" ? "user" : "model", parts });
  }
  const body = { systemInstruction: { parts: [{ text: system }] }, contents,
    generationConfig: { temperature: 0.5, maxOutputTokens: Math.max(max_tokens, 1500) } };
  if (json_mode) body.generationConfig.responseMimeType = "application/json";
  const url = `${PROVIDERS.gemini.base}/models/${cred.model}:generateContent`;
  const r = await _post(url, { headers: { "x-goog-api-key": cred.key }, json: body });
  if (r.status >= 300) throw new AIError(`gemini error ${r.status}: ${r.text.slice(0, 300)}`);
  const j = r.json();
  const cands = j.candidates || [];
  if (!cands.length) throw new AIError("Gemini returned no answer: " + JSON.stringify(j.promptFeedback ?? {}).slice(0, 200));
  const text = ((cands[0].content || {}).parts || []).map((p) => p.text ?? "").join("");
  const u = j.usageMetadata || {};
  return [text, u.promptTokenCount ?? 0, u.candidatesTokenCount ?? 0];
}

async function _anthropic(cred, system, turns, max_tokens) {
  const msgs = [];
  for (const t of turns) {
    const blocks = [];
    for (const [kind, mime, data] of t.media)
      if (kind === "image") blocks.push({ type: "image", source: { type: "base64", media_type: mime.split(";")[0], data: _b64(data) } });
    blocks.push({ type: "text", text: t.text || "(empty)" });
    if (msgs.length && msgs[msgs.length - 1].role === t.role) msgs[msgs.length - 1].content.push(...blocks);
    else msgs.push({ role: t.role, content: blocks });
  }
  if (msgs.length && msgs[0].role !== "user") msgs.unshift({ role: "user", content: [{ type: "text", text: "(conversation start)" }] });
  const body = { model: cred.model, max_tokens, system, messages: msgs };
  const r = await _post(PROVIDERS.anthropic.base + "/messages", { headers: { "x-api-key": cred.key, "anthropic-version": "2023-06-01" }, json: body });
  if (r.status >= 300) throw new AIError(`anthropic error ${r.status}: ${r.text.slice(0, 300)}`);
  const j = r.json();
  const text = (j.content || []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
  const u = j.usage || {};
  return [text, u.input_tokens ?? 0, u.output_tokens ?? 0];
}

// ---------------------------------------------------------------- utilities
/** Tolerant JSON extraction from a model answer. */
export function extract_json(text) {
  if (!text) return null;
  let t = text.trim();
  t = t.replace(/^```(?:json)?|```$/gm, "").trim();
  try { return JSON.parse(t); } catch { /* fall through */ }
  const s = t.indexOf("{"), e = t.lastIndexOf("}");
  if (s !== -1 && e > s) {
    try { return JSON.parse(t.slice(s, e + 1)); } catch { return null; }
  }
  return null;
}

/** Model output was not valid JSON (often cut off): pull out just the reply text, never raw JSON. */
export function salvage_reply(text) {
  const t = (text || "").trim();
  const m = /"reply"\s*:\s*"((?:[^"\\]|\\[\s\S])*)/.exec(t);
  if (m) {
    const raw = m[1];
    try { return JSON.parse('"' + raw + '"'); } catch { return raw.replace(/\\n/g, "\n").replace(/\\"/g, '"'); }
  }
  if (t.startsWith("{") || t.startsWith("```") || t.includes('"send_product_images"')) return "";
  return t;
}

export function clean_reply(r) {
  r = r || "";
  if (typeof r !== "string") r = String(r);
  r = r.replace(/[*#`]+/g, ""); // no markdown
  return r.replace(/\n{3,}/g, "\n\n").trim();
}

/** Lightweight validity check used by 'Test connection'. -> [ok, message] */
export async function test_key(provider, key, model = null) {
  const p = PROVIDERS[provider];
  try {
    let r;
    if (p.kind === "gemini") r = await _get(p.base + "/models?pageSize=1", { "x-goog-api-key": key }, 20);
    else if (p.kind === "anthropic") r = await _get(p.base + "/models?limit=1", { "x-api-key": key, "anthropic-version": "2023-06-01" }, 20);
    else r = await _get(p.base + "/models", { Authorization: "Bearer " + key }, 20);
    if (r.status < 300) return [true, "Key is valid"];
    return [false, `${r.status}: ${r.text.slice(0, 160)}`];
  } catch (e) {
    return [false, String((e && e.message) || e).slice(0, 160)];
  }
}

export async function live_models(provider, key) {
  const p = PROVIDERS[provider];
  try {
    let ids;
    if (p.kind === "gemini") {
      const r = await _get(p.base + "/models?pageSize=200", { "x-goog-api-key": key }, 25);
      ids = (r.json().models || []).filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
        .map((m) => { const i = m.name.indexOf("/"); if (i < 0) throw new Error("bad model name"); return m.name.slice(i + 1); });
    } else if (p.kind === "anthropic") {
      const r = await _get(p.base + "/models?limit=100", { "x-api-key": key, "anthropic-version": "2023-06-01" }, 25);
      ids = (r.json().data || []).map((m) => m.id);
    } else {
      const r = await _get(p.base + "/models", { Authorization: "Bearer " + key }, 25);
      ids = (r.json().data || []).map((m) => m.id);
    }
    const out = [];
    for (const i of [...ids].sort()) {
      if (!is_chat_model(i)) continue;
      const c = capabilities(provider, i);
      out.push({ id: i, label: c.label, text: 1, image: c.image, audio: c.audio, video: c.video, year: c.year });
    }
    return out;
  } catch (e) {
    throw new AIError(String((e && e.message) || e).slice(0, 200));
  }
}
