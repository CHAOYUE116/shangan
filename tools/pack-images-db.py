#!/usr/bin/env python
"""压缩 app-assets/images.db 里的图片（华图原图为 PNG，体积大）。
策略：宽 > 720 或体积 > 40KB 的一律转 JPEG q60、最长边 720；小图原样保留。
用法：python tools/pack-images-db.py [--db path] [--apply]
"""
import io
import os
import sqlite3
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, "app-assets", "images.db")
if "--db" in sys.argv:
    DB = sys.argv[sys.argv.index("--db") + 1]
APPLY = "--apply" in sys.argv

from PIL import Image

con = sqlite3.connect(DB)
con.execute("PRAGMA busy_timeout=120000")
cur = con.cursor()
rows = cur.execute("SELECT key, mime, blob FROM images").fetchall()
print(f"rows={len(rows)} apply={APPLY}")

before = sum(len(r[2]) for r in rows)
after = 0
changed = 0
for key, mime, blob in rows:
    if not blob:
        continue
    keep = blob
    try:
        im = Image.open(io.BytesIO(blob))
        w, h = im.size
        need = (w > 720 or h > 720 or len(blob) > 40000) and not (w <= 200 and h <= 200 and len(blob) < 15000)
        if need:
            im = im.convert("RGBA")
            bg = Image.new("RGB", im.size, (255, 255, 255))
            bg.paste(im, mask=im.split()[-1])
            im = bg
            scale = min(1.0, 720 / max(im.size))
            if scale < 1.0:
                im = im.resize((max(1, int(im.size[0] * scale)), max(1, int(im.size[1] * scale))), Image.LANCZOS)
            buf = io.BytesIO()
            im.save(buf, "JPEG", quality=60, optimize=True, progressive=True)
            data = buf.getvalue()
            if len(data) < len(blob):
                keep = data
                if APPLY:
                    cur.execute("UPDATE images SET mime=?, blob=? WHERE key=?", ("image/jpeg", keep, key))
                changed += 1
    except Exception:
        pass
    after += len(keep)

print(f"压缩 {changed} 张；{before/1048576:.0f} MB → {after/1048576:.0f} MB")
if APPLY:
    con.commit()
    cur.execute("VACUUM")
    con.commit()
    print("VACUUM done")
con.close()
