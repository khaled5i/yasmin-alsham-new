"""نسخة واتساب الاحتياطية المشفّرة من جوال المحل ⇒ رسائل JSONL، لـ device-sync.mjs.

  python wa_backup.py decrypt <in.crypt15> <out.db>
  python wa_backup.py extract <msgstore.db> <out.jsonl> [--since-ms N]
  python wa_backup.py merge <msgstore.db> <increment.db>    ← يطبّق ملف تزايدي مفكوك على النسخة الكاملة المفكوكة
  python wa_backup.py inspect <db>                          ← الجداول وعدد صفوف كل جدول (للفحص)

المفتاح (64 خانة hex) يُقرأ من C:\\Users\\khale\\Documents\\whatsapp-backup\\key.txt ولا يُطبع أبدًا،
ولا يخرج من كمبيوتر المالك. يحتاج wa-crypt-tools (pip install --user wa-crypt-tools).
"""
import json
import re
import sqlite3
import sys
from pathlib import Path

KEY_FILE = Path(r"C:\Users\khale\Documents\whatsapp-backup\key.txt")
TYPES = {0: "text", 1: "image", 2: "audio", 3: "video", 4: "contacts", 5: "location", 9: "document",
         13: "image", 20: "sticker", 42: "image", 43: "video"}


def decrypt(src: str, out: str) -> None:
    raw = KEY_FILE.read_text(encoding="utf-8-sig")
    key = re.sub(r"[^0-9a-fA-F]", "", raw).lower()
    if len(key) != 64:
        print(json.dumps({"error": f"key has {len(key)} hex characters, expected 64"}))
        sys.exit(2)
    from wa_crypt_tools import wadecrypt  # noqa: E402

    sys.argv = ["wadecrypt", key, src, out]
    wadecrypt.main()
    size = Path(out).stat().st_size if Path(out).exists() else 0
    print(json.dumps({"decrypted": out, "size": size}))
    if size == 0:
        sys.exit(3)


def extract(db_path: str, out_path: str, since_ms: int) -> None:
    c = sqlite3.connect(db_path)
    max_ts = c.execute("select max(timestamp) from message where timestamp > 0").fetchone()[0] or 0
    rows = c.execute("""
      select coalesce(pj.user, j.user) as phone, m.from_me, m.key_id, m.timestamp, m.message_type, m.text_data,
             q.key_id as quoted_key, q.from_me as quoted_from_me, mm.file_path, mm.media_duration
      from message m
      join chat ch on ch._id = m.chat_row_id
      join jid j on j._id = ch.jid_row_id
      left join jid_map jm on jm.lid_row_id = j._id
      left join jid pj on pj._id = jm.jid_row_id
      left join message_quoted q on q.message_row_id = m._id
      left join message_media mm on mm.message_row_id = m._id
      where j.server in ('s.whatsapp.net', 'lid') and m.timestamp > ? and m.key_id is not null
        and m.message_type in (%s)
      order by m.timestamp
    """ % ",".join(str(t) for t in TYPES), (since_ms,))
    n = 0
    with open(out_path, "w", encoding="utf-8") as out:
        for phone, from_me, key_id, ts, mtype, text, qkey, qme, file_path, duration in rows:
            if not phone or not phone.isdigit():
                continue
            item = {"phone": phone, "from_me": int(from_me), "key_id": key_id, "ts": ts, "type": TYPES[mtype],
                    "text": text, "quoted_key": qkey, "quoted_from_me": qme}
            if file_path:
                item["file"] = file_path.replace("\\", "/").rsplit("/", 1)[-1]
            if duration:
                item["duration"] = int(duration)
            out.write(json.dumps(item, ensure_ascii=False) + "\n")
            n += 1
    print(json.dumps({"extracted": n, "max_ts": max_ts}))


SKIP_TABLES = ("sqlite_", "android_metadata")


def tables(c, schema="main"):
    return {name: sql or "" for name, sql in c.execute(
        f"select name, sql from {schema}.sqlite_master where type = 'table'")
        if not name.startswith(SKIP_TABLES)}


def merge(base_path: str, inc_path: str) -> None:
    """واتساب صار يكتب كل ليلة msgstore-increment-<n>: قاعدة صغيرة بنفس الجداول، فيها صفوف اليوم بس.
    نطبّقها على النسخة الكاملة بـ INSERT OR REPLACE على الأعمدة المشتركة، جدول جدول، بالترتيب."""
    c = sqlite3.connect(base_path)
    c.execute("attach database ? as inc", (inc_path,))
    base, inc = tables(c), tables(c, "inc")
    merged, skipped, failed = {}, [], {}
    c.execute("begin")
    for name, sql in inc.items():
        count = c.execute(f'select count(*) from inc."{name}"').fetchone()[0]
        if not count:
            continue
        if name not in base or "virtual table" in base[name].lower():
            skipped.append(f"{name}:{count}")
            continue
        base_cols = [r[1] for r in c.execute(f'pragma main.table_info("{name}")')]
        inc_cols = {r[1] for r in c.execute(f'pragma inc.table_info("{name}")')}
        cols = ",".join(f'"{col}"' for col in base_cols if col in inc_cols)
        try:
            c.execute("savepoint t")
            c.execute(f'insert or replace into main."{name}" ({cols}) select {cols} from inc."{name}"')
            c.execute("release t")
            merged[name] = count
        except sqlite3.Error as error:
            c.execute("rollback to t")
            c.execute("release t")
            failed[name] = str(error)[:160]
    c.commit()
    c.execute("detach database inc")
    max_ts = c.execute("select max(timestamp) from message where timestamp > 0").fetchone()[0] or 0
    print(json.dumps({"merged": merged, "skipped": skipped, "failed": failed, "max_ts": max_ts}, ensure_ascii=False))


def inspect(db_path: str) -> None:
    c = sqlite3.connect(db_path)
    counts = {name: c.execute(f'select count(*) from "{name}"').fetchone()[0] for name in tables(c)}
    print(json.dumps({"tables": {k: v for k, v in counts.items() if v}, "empty": len([v for v in counts.values() if not v])},
                     ensure_ascii=False))


if __name__ == "__main__":
    if len(sys.argv) >= 4 and sys.argv[1] == "decrypt":
        decrypt(sys.argv[2], sys.argv[3])
    elif len(sys.argv) >= 4 and sys.argv[1] == "extract":
        since = int(sys.argv[sys.argv.index("--since-ms") + 1]) if "--since-ms" in sys.argv else 0
        extract(sys.argv[2], sys.argv[3], since)
    elif len(sys.argv) >= 4 and sys.argv[1] == "merge":
        merge(sys.argv[2], sys.argv[3])
    elif len(sys.argv) >= 3 and sys.argv[1] == "inspect":
        inspect(sys.argv[2])
    else:
        print(__doc__)
        sys.exit(1)
