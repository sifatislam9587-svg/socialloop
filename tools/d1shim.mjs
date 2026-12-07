// Local stand-in for a Cloudflare D1 binding, built on node:sqlite. Used only by the dev server & tests.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";

export function openD1(file, schemaFile) {
  const fresh = !fs.existsSync(file) || fs.statSync(file).size === 0;
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=OFF;");
  if (fresh && schemaFile) db.exec(fs.readFileSync(schemaFile, "utf8"));
  const fix = (a) => a.map((v) => (Array.isArray(v) ? Uint8Array.from(v) : v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : v));
  const out = (row) => { if (!row) return row; const o = {}; for (const k of Object.keys(row)) { const v = row[k]; o[k] = typeof v === "bigint" ? Number(v) : v instanceof Uint8Array ? Array.from(v) : v; } return o; };
  class Stmt {
    constructor(sql, args = []) { this.sql = sql; this.args = args; }
    bind(...a) { return new Stmt(this.sql, a); }
    async all() { const s = db.prepare(this.sql); return { results: s.all(...fix(this.args)).map(out), success: true, meta: {} }; }
    async first(col) { const r = out(db.prepare(this.sql).get(...fix(this.args))); return r ? (col ? r[col] : r) : null; }
    async run() { const r = db.prepare(this.sql).run(...fix(this.args)); return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; }
    async raw() { return db.prepare(this.sql).all(...fix(this.args)).map((r) => Object.values(out(r))); }
  }
  return {
    prepare: (sql) => new Stmt(sql),
    async batch(stmts) { const res = []; db.exec("BEGIN"); try { for (const s of stmts) res.push(await s.run()); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; } return res; },
    async exec(sql) { db.exec(sql); return { count: 1 }; },
    _raw: db,
  };
}
