#!/usr/bin/env node
/**
 * 用华图官方字段重算「模块（chapter）」：
 *   卷级 data.paper.moduleTrees（level=1，按 qcount 累计 → 题序 → 模块）
 *   题级 pointList[0].pointsName[0]（拿不到 moduleTrees 时的兜底）
 *
 * 用法：
 *   node tools/remap-huatu-modules.mjs --dry                 # 只看分布，不写库
 *   node tools/remap-huatu-modules.mjs --apply               # 写 chapter / category / papers.chapters
 *   node tools/remap-huatu-modules.mjs --apply --delete-de   # 顺带删 D/E 类卷（教育/医学）
 *   node tools/remap-huatu-modules.mjs --apply --limit 20    # 只处理前 N 套
 */
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";

const arg = (k, d = "") => {
  const i = process.argv.indexOf("--" + k);
  return i >= 0 ? (process.argv[i + 1] ?? "true") : d;
};
const has = (k) => process.argv.includes("--" + k);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DB = path.resolve(arg("db", path.join(ROOT, "app-assets/tiku_app.db")));
const APPLY = has("apply");
const DELETE_DE = has("delete-de");
const LIMIT = Number(arg("limit", "0"));

const TOKEN_PATH = [
  path.join(ROOT, "research/huatu-token.txt"),
  path.resolve(ROOT, "../research/huatu-token.txt"),
].find((p) => fs.existsSync(p));
if (!TOKEN_PATH) throw new Error("找不到 huatu-token.txt");
const TOKEN = fs.readFileSync(TOKEN_PATH, "utf8").trim();
const BASE = "https://ns.huatu.com";
const H = { token: TOKEN, terminal: "3", "Content-Type": "application/x-www-form-urlencoded" };

async function retry(fn, tries = 4, label = "") {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (i === tries - 1) break;
      const wait = 1200 * (i + 1);
      console.log(`  网络错误(${label}) ${String((e && e.message) || e).slice(0, 60)} · ${wait}ms 后重试`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw last;
}
async function post(url, body) {
  return retry(async () => {
    const r = await fetch(url, { method: "POST", headers: H, body, signal: AbortSignal.timeout(30000) });
    const t = await r.text();
    try {
      return JSON.parse(t);
    } catch {
      return { code: -1, msg: t.slice(0, 120) };
    }
  }, 4, "practice");
}

/** 把华图的模块名归一成我们的模块；判不出来的一律当 D/E 类 */
function normModule(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  // 学科/专业类（D 类教师、E 类医疗）优先判掉
  if (/教育|教学|幼教|心理学|心理|临床|护理|药学|医学|医技|中医|口腔|公共卫生|预防医学|D类|E类/.test(s)) return "DE:" + s;
  if (/言语|阅读|填空|句段排序|语句|篇章|病句|成语/.test(s)) return "言语理解与表达";
  if (/图形|类比|定义|逻辑|推理|论证|削弱|加强|前提|翻译/.test(s)) return "判断推理";
  if (/资料|统计|图表/.test(s)) return "资料分析";
  if (/数量|数学|数字|计算|工程|行程|排列组合|概率|几何|容斥|最值/.test(s)) return "数量关系";
  if (/政治理论|政治/.test(s)) return "政治理论";
  if (/常识|公共基础|公基|百科知识|百科/.test(s)) return "常识判断";
  if (/文稿校对|校对|改错/.test(s)) return "言语理解与表达";
  if (/数理能力|数理/.test(s)) return "数量关系";
  if (/材料分析|材料题/.test(s)) return "资料分析";
  // 事业单位 B/C 类特有题型
  if (/规则解读|计划编排|公文实务|综合分析|策略制定|策略选择|实验设计|科技实务|科技文献/.test(s)) return "综合能力";
  // 只剩「判断题/单项选择题」这种纯题型名 → 归常识判断（不再当 D/E）
  return "常识判断";
}

function rangesFrom(paper) {
  const trees = Array.isArray(paper.moduleTrees) ? paper.moduleTrees.filter((t) => Number(t.level || 1) === 1) : [];
  const qs = Array.isArray(paper.questions) ? paper.questions : [];
  const out = new Map(); // questionId -> module
  if (!trees.length) return { map: out, mods: [] };
  let idx = 0;
  const mods = [];
  // 若 qcount 之和与题数对不上，按比例扩展最后一段（宁可多一点也别漏）
  for (const t of trees) {
    const n = Number(t.qcount) || 0;
    const name = normModule(t.name);
    mods.push({ name, raw: t.name, n });
    for (let i = 0; i < n && idx < qs.length; i++, idx++) out.set(Number(qs[idx]), name);
  }
  while (idx < qs.length) {
    out.set(Number(qs[idx]), mods.length ? mods[mods.length - 1].name : "DE:未标注");
    idx++;
  }
  return { map: out, mods };
}

function pointListModules(db) {
  // 题级兜底：huatu.db 的 points（斜杠路径）
  const out = new Map();
  try {
    const rows = db.prepare("SELECT id, points FROM huatu_questions WHERE points IS NOT NULL AND points <> ''").all();
    for (const r of rows) {
      const first = String(r.points).split("/")[0];
      const m = normModule(first);
      if (m) out.set(Number(r.id), m);
    }
  } catch {}
  return out;
}

async function main() {
  const db = new DatabaseSync(DB);
  db.exec("PRAGMA journal_mode=WAL");
  const huatu = new DatabaseSync(path.join(ROOT, "app-assets/huatu.db"), { readOnly: true });
  const plMap = pointListModules(huatu);

  const pairs = db
    .prepare("SELECT huatu_id, our_id, questions FROM huatu_paper_map ORDER BY our_id")
    .all();
  const todo = LIMIT ? pairs.slice(0, LIMIT) : pairs;
  console.log(`待重算卷数：${todo.length}（huatu_paper_map 共 ${pairs.length}）  模式：${APPLY ? "写库" : "dry-run"}`);

  const stat = new Map(); // chapter -> count
  const de = []; // {ourId, huatuId, name, mods}
  const updQ = db.prepare("UPDATE questions SET chapter=? WHERE questionId=?");
  const updC = db.prepare("UPDATE question_categories SET category=? WHERE question_id=?");
  const updP = db.prepare("UPDATE papers SET chapters=? WHERE id=?");
  const paperName = db.prepare("SELECT name FROM papers WHERE id=?");

  let done = 0;
  for (const pr of todo) {
    let paper = null;
    try {
      const j = await post(`${BASE}/p/v1/practices/papers?id=${pr.huatu_id}&mode=1`, `id=${pr.huatu_id}&mode=1`);
      paper = j && j.data && j.data.paper;
    } catch (e) {
      console.log(`  跳过 ${pr.huatu_id}：${String(e.message || e).slice(0, 60)}`);
    }

    let perQ; // questionId -> module
    let mods = [];
    if (paper && Array.isArray(paper.questions) && paper.questions.length) {
      const r = rangesFrom(paper);
      perQ = r.map;
      mods = r.mods;
    } else {
      perQ = new Map();
    }

    // 用 pointList 兜底 + 收集
    const rows = db.prepare("SELECT questionId FROM questions WHERE paperId=?").all(pr.our_id);
    const pairsArr = [];
    for (const r of rows) {
      const qid = Number(r.questionId);
      let mod = perQ.get(qid) || plMap.get(qid) || "DE:未标注";
      pairsArr.push([mod, qid]);
      stat.set(mod, (stat.get(mod) || 0) + 1);
    }

    const isDe = pairsArr.filter(([m]) => String(m).startsWith("DE:")).length > pairsArr.length / 2;
    if (isDe) de.push({ ourId: pr.our_id, huatuId: pr.huatu_id, name: paperName.get(pr.our_id)?.name || "", n: pairsArr.length });

    if (APPLY) {
      db.exec("BEGIN");
      try {
        for (const [mod, qid] of pairsArr) {
          const clean = String(mod).startsWith("DE:") ? "常识判断" : mod; // D/E 稍后整卷删，先给个合法值
          updQ.run(clean, qid);
          updC.run(clean, qid);
        }
        const byMod = new Map();
        for (const [mod] of pairsArr) {
          const clean = String(mod).startsWith("DE:") ? "未分类" : mod;
          byMod.set(clean, (byMod.get(clean) || 0) + 1);
        }
        const chapters = JSON.stringify([...byMod.entries()].map(([name, questionCount]) => ({ name, questionCount })));
        updP.run(chapters, pr.our_id);
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        console.log(`  写库失败 ${pr.our_id}：${String(e.message || e).slice(0, 80)}`);
      }
    }
    done++;
    if (done % 20 === 0) console.log(`  已处理 ${done}/${todo.length}`);
  }

  console.log("\n=== 重算后模块分布 ===");
  const six = ["政治理论", "常识判断", "言语理解与表达", "数量关系", "判断推理", "资料分析"];
  const list = [...stat.entries()].sort((a, b) => b[1] - a[1]);
  let sixSum = 0;
  for (const [k, v] of list) {
    const mark = six.includes(k) ? "★" : " ";
    if (six.includes(k)) sixSum += v;
    console.log(`${mark} ${String(v).padStart(7)}  ${k}`);
  }
  console.log(`\n六模块合计：${sixSum}`);
  console.log(`疑似 D/E 类卷：${de.length} 套（${de.reduce((s, x) => s + x.n, 0)} 题）`);
  for (const d of de.slice(0, 15)) console.log(`  - ${d.ourId} ${d.name.slice(0, 46)} (${d.n} 题)`);

  if (DELETE_DE && de.length) {
    const bak = path.join(ROOT, "app-assets/tmp-before-remap.db");
    if (!fs.existsSync(bak)) {
      console.log(`\n先关闭 WAL 再复制备份 → ${bak}`);
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      fs.copyFileSync(DB, bak);
    }
    let dp = 0,
      dq = 0;
    db.exec("BEGIN");
    try {
      for (const d of de) {
        const ids = db.prepare("SELECT questionId FROM questions WHERE paperId=?").all(d.ourId).map((r) => Number(r.questionId));
        for (const qid of ids) {
          db.prepare("DELETE FROM question_categories WHERE question_id=?").run(qid);
          db.prepare("DELETE FROM question_keypoints WHERE questionId=?").run(qid);
          db.prepare("DELETE FROM question_keypoints_ext WHERE questionId=?").run(qid);
          db.prepare("DELETE FROM question_meta WHERE questionId=?").run(qid);
          db.prepare("DELETE FROM questions WHERE questionId=?").run(qid);
          dq++;
        }
        db.prepare("DELETE FROM huatu_paper_map WHERE our_id=?").run(d.ourId);
        db.prepare("DELETE FROM papers WHERE id=?").run(d.ourId);
        dp++;
      }
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      console.log("删除失败：" + e.message);
    }
    console.log(`\n已删除 D/E 类卷 ${dp} 套 / ${dq} 题（备份 ${path.basename(bak)}）`);
    console.log(db.prepare("PRAGMA integrity_check").get());
  }

  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  huatu.close();
}

await main();
