"""نسخة واتساب الاحتياطية المشفّرة من جوال المحل ⇒ رسائل JSONL، لـ device-sync.mjs.

  python wa_backup.py decrypt <in.crypt15> <out.db>
  python wa_backup.py extract <msgstore.db> <out.jsonl> [--since-ms N]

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


if __name__ == "__main__":
    if len(sys.argv) >= 4 and sys.argv[1] == "decrypt":
        decrypt(sys.argv[2], sys.argv[3])
    elif len(sys.argv) >= 4 and sys.argv[1] == "extract":
        since = int(sys.argv[sys.argv.index("--since-ms") + 1]) if "--since-ms" in sys.argv else 0
        extract(sys.argv[2], sys.argv[3], since)
    else:
        print(__doc__)
        sys.exit(1)
