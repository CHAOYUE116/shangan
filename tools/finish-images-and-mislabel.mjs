#!/usr/bin/env node
/**
 * 收尾清理：
 *  1) 把仍指向外链（pandora / tiku.huatu）的题图下载进 images.db，src 改写成 formulas?latex=h<sha1>
 *  2) 把「资料分析」里明显是数量关系的题（无材料 + 数量类措辞）搬到「数量关系」
 *
 * 用法：node tools/finish-images-and-mislabel.mjs --dry | --apply
 */
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const arg = (k, d) => {
  const i = process.argv.indexOf("--" + k);
  if (i < 0) return d;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : true;
};
const APPLY = !!arg("apply", false);
const DB = String(arg("db", join(ROOT, "app-assets", "tiku_app.db")));

const db = new DatabaseSync(DB);
const img = new DatabaseSync(join(ROOT, "app-assets", "images.db"));
const hasKey = img.prepare("SELECT 1 FROM images WHERE key=? LIMIT 1");
const putKey = img.prepare("INSERT OR REPLACE INTO images(key,mime,blob) VALUES (?,?,?)");

const IMG = /<img[^>]+src=["'](https?:\/\/(?!fb\.fenbike\.cn)[^"']+)["']/gi;

// ---------- 1) 外链图内联 ----------
const rows = db
  .prepare(
    `SELECT questionId id, contentHtml ch, material m, analysisHtml ah
     FROM questions
     WHERE contentHtml LIKE '%http%' OR material LIKE '%http%' OR analysisHtml LIKE '%http%'`,
  )
  .all();

let fixedRows = 0;
let addedImg = 0;
let failImg = 0;
const upd = db.prepare(
  "UPDATE questions SET contentHtml=?, material=?, analysisHtml=? WHERE questionId=?",
);
for (const r of rows) {
  const ch = String(r.ch || "");
  const m = String(r.m || "");
  const ah = String(r.ah || "");
  const all = ch + m + ah;
  const urls = [...new Set([...all.matchAll(IMG)].map((x) => x[1]))];
  if (!urls.length) continue;
  const map = new Map();
  for (const u of urls) {
    const key = "h" + crypto.createHash("sha1").update(u).digest("hex").slice(0, 23);
    if (!hasKey.get(key)) {
      try {
        const res = await fetch(u, { signal: AbortSignal.timeout(25000) });
        if (!res.ok) throw new Error("HTTP " + res.status);
        putKey.run(key, res.headers.get("content-type") || "image/png", Buffer.from(await res.arrayBuffer()));
        addedImg++;
      } catch {
        failImg++;
        continue;
      }
    }
    map.set(u, `https://fb.fenbike.cn/api/planet/accessories/formulas?latex=${key}`);
  }
  let nch = ch;
  let nm = m;
  let nah = ah;
  for (const [u, v] of map) {
    nch = nch.split(u).join(v);
    nm = nm.split(u).join(v);
    nah = nah.split(u).join(v);
  }
  if (APPLY) upd.run(nch, nm, nah, r.id);
  fixedRows++;
  if (fixedRows % 50 === 0) console.log("  图", fixedRows, "行 · 新图", addedImg);
}
console.log(`1) 改图 ${fixedRows} 行 · 新图 ${addedImg} · 失败 ${failImg}`);

// ---------- 2) 资料分析里的数量题 ----------
const NUM = /工程|行程|速度|年龄|浓度|利润|排列|概率|几何|体积|合作|整除|余数|容斥|最值|植树|鸡兔|甲、乙|乙、丙/;
const DATA = /20\d\d年|同比|环比|增长|比重|占比|百分点|统计|调查|抽样|亿|万亿|万吨|万人|％|%/;
const cand = db
  .prepare(
    `SELECT questionId id, COALESCE(content,'') c FROM questions
     WHERE chapter='资料分析' AND COALESCE(TRIM(material),'')='' AND COALESCE(q_bad,0)=0`,
  )
  .all();
const move = cand.filter((r) => !DATA.test(r.c) && NUM.test(r.c)).map((r) => r.id);
console.log("2) 待搬到数量关系:", move.length);
if (APPLY) {
  db.exec("BEGIN");
  const u1 = db.prepare("UPDATE questions SET chapter='数量关系' WHERE questionId=?");
  const u2 = db.prepare("UPDATE question_categories SET category='数量关系' WHERE question_id=?");
  for (const id of move) {
    u1.run(id);
    u2.run(id);
  }
  db.exec("COMMIT");
  console.log("   已搬", move.length, "· integrity:", Object.values(db.prepare("PRAGMA integrity_check").get())[0]);
}
if (!APPLY) console.log("（dry-run）");
