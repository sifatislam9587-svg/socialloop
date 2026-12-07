"""Convert your existing Social Loop SQLite database (data/socialloop.db) into files for the Cloudflare build.

  python tools/export_sqlite_to_d1.py --db D:\\social-loop\\socialloop\\data\\socialloop.db --password "NewTempPass123"

Creates  d1-data.sql  (import into D1 with:  npx wrangler d1 execute social-loop-db --remote --file=d1-data.sql)
Optional --sqlite-out dev.db  writes a ready SQLite file for the local dev server instead.

Passwords: the old app used a hash format that Cloudflare Workers cannot verify, so every user gets the temporary
password given with --password (they can change it after logging in).  Old uploaded media is NOT copied (see README).
"""
import argparse, base64, hashlib, os, sqlite3, sys

ITER = 20000


def pbk(pw):
    salt = os.urandom(16)
    h = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt, ITER)
    return f"pbk${ITER}${base64.urlsafe_b64encode(salt).decode()}${base64.urlsafe_b64encode(h).decode()}"


def lit(v):
    if v is None: return "NULL"
    if isinstance(v, (int, float)): return repr(v)
    if isinstance(v, bytes): return "X'" + v.hex() + "'"
    return "'" + str(v).replace("'", "''") + "'"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True); ap.add_argument("--password", required=True)
    ap.add_argument("--out", default="d1-data.sql"); ap.add_argument("--sqlite-out")
    ap.add_argument("--schema", default=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "schema.sql"))
    a = ap.parse_args()
    src = sqlite3.connect(f"file:{a.db}?mode=ro", uri=True)
    tables = [r[0] for r in src.execute("select name from sqlite_master where type='table' and name not like 'sqlite_%' and name!='media_blobs'")]
    dst_cols = {}
    if a.sqlite_out:
        if os.path.exists(a.sqlite_out): os.remove(a.sqlite_out)
        d = sqlite3.connect(a.sqlite_out); d.executescript(open(a.schema, encoding="utf8").read())
        for t in tables:
            dst_cols[t] = [r[1] for r in d.execute(f"pragma table_info({t})")]
    else:
        d = sqlite3.connect(":memory:"); d.executescript(open(a.schema, encoding="utf8").read())
        for t in tables:
            dst_cols[t] = [r[1] for r in d.execute(f"pragma table_info({t})")]
    out = open(a.out, "w", encoding="utf8") if not a.sqlite_out else None
    n = 0
    for t in tables:
        if t not in dst_cols or not dst_cols[t]: continue
        scols = [r[1] for r in src.execute(f"pragma table_info({t})")]
        cols = [c for c in dst_cols[t] if c in scols]
        for row in src.execute(f"select {','.join(cols)} from {t}"):
            row = list(row)
            if t == "users" and "pw_hash" in cols: row[cols.index("pw_hash")] = pbk(a.password)
            if t == "jobs" and "status" in cols and row[cols.index("status")] == "running": row[cols.index("status")] = "pending"
            if a.sqlite_out:
                d.execute(f"insert into {t}({','.join(cols)}) values({','.join('?'*len(cols))})", row)
            else:
                out.write(f"INSERT INTO {t}({','.join(cols)}) VALUES({','.join(lit(v) for v in row)});\n")
            n += 1
    if a.sqlite_out: d.commit()
    print(f"{n} rows exported from {len(tables)} tables ->", a.sqlite_out or a.out)


if __name__ == "__main__":
    main()
