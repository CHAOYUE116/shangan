#!/usr/bin/env node
/**
 * 把华图题按「粉笔一二级」重新落位。
 *
 * 输入：tiku_app.db 里 questions.source='huatu' 的题
 *       + huatu_points.points（本次补抓）/ huatu.db 的 points（历史扫描）
 * 规则：
 *   - 一级：粉笔职测 6 个（政治理论 / 常识判断 / 言语理解与表达 / 数量关系 / 判断推理 / 资料分析）
 *   - 二级：见 P2MAP；华图「公基常识」并入「常识判断」，「社工知识」并入「管理常识」
 *   - 资料分析：粉笔二级是材料形态（文字资料 / 统计表 / 统计图 / 综合资料），
 *               有材料→按图数量与措辞判定；无材料→文字资料
 *
 * 用法：node tools/remap-huatu-sub.mjs --dry | --apply [--limit N]
 */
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
const LIMIT = Number(arg("limit", 0)) || 0;
const DB = String(arg("db", join(ROOT, "app-assets", "tiku_app.db")));

const P1ONLY = {
  "言语理解与表达": ["言语理解与表达", "片段阅读"],
  "判断推理": ["判断推理", "逻辑判断"],
  "数量关系": ["数量关系", "数学运算"],
  "常识判断": ["常识判断", "其他"],
  "公基常识": ["常识判断", "其他"],
  "政治理论": ["政治理论", "时事政治"],
};

const P2MAP = {
  逻辑填空: ["言语理解与表达", "逻辑填空"],
  片段阅读: ["言语理解与表达", "片段阅读"],
  语句表达: ["言语理解与表达", "语句表达"],
  篇章阅读: ["言语理解与表达", "篇章阅读"],
  逻辑判断: ["判断推理", "逻辑判断"],
  类比推理: ["判断推理", "类比推理"],
  定义判断: ["判断推理", "定义判断"],
  图形推理: ["判断推理", "图形推理"],
  科学推理: ["判断推理", "科学推理"],
  事件排序: ["判断推理", "事件排序"],
  数学运算: ["数量关系", "数学运算"],
  数字推理: ["数量关系", "数字推理"],
  政治: ["政治理论", "时事政治"],
  时政: ["政治理论", "时事政治"],
  哲学: ["政治理论", "马克思主义"],
  中共党史: ["政治理论", "毛中特"],
  党章党史: ["政治理论", "毛中特"],
  法律: ["常识判断", "法律常识"],
  科技: ["常识判断", "科技常识"],
  人文: ["常识判断", "人文常识"],
  历史: ["常识判断", "人文常识"],
  经济: ["常识判断", "经济常识"],
  管理: ["常识判断", "管理常识"],
  管理1: ["常识判断", "管理常识"],
  管理公文: ["常识判断", "管理常识"],
  "管理公文（旧）": ["常识判断", "管理常识"],
  社工知识: ["常识判断", "管理常识"],
  地理: ["常识判断", "地理国情"],
  公文: ["常识判断", "公文写作与处理"],
  教育常识: ["常识判断", "其他"],
};

const db = new DatabaseSync(DB);
db.exec("ATTACH DATABASE '" + join(ROOT, "app-assets", "huatu.db").replace(/'/g, "''") + "' AS h");

const rows = db
  .prepare(
    `SELECT q.questionId AS id, q.paperId, q.material, q.contentHtml, q.analysis, q.analysisHtml,
            COALESCE((SELECT p.points FROM huatu_points p WHERE p.id=q.questionId),
                     (SELECT x.points FROM h.huatu_questions x WHERE CAST(x.id AS INTEGER)=q.questionId), '') AS points
     FROM questions q WHERE q.source='huatu' ${LIMIT ? "LIMIT " + LIMIT : ""}`,
  )
  .all();
console.log("华图题:", rows.length, "APPLY=", APPLY);

const imgCount = (s) => (String(s || "").match(/<img\b/gi) || []).length;
/** 资料分析按材料形态分 */
function zlfxSub(r) {
  const mat = String(r.material || "").trim();
  const imgs = imgCount(mat) + imgCount(r.contentHtml);
  const kw = String(r.analysis || "") + " " + String(r.contentHtml || "");
  if (!mat) return imgs ? "统计图" : "文字资料";
  if (imgs >= 2) return "综合资料";
  if (imgs === 1) {
    if (/折线|柱状|条形|饼图|扇形|趋势图|图中可知|由图/.test(kw) && !/表中|表格|统计表/.test(kw)) return "统计图";
    return "统计表";
  }
  return "文字资料";
}

const dist = new Map();
const plan = [];
for (const r of rows) {
  const seg = String(r.points || "").split("/").filter(Boolean);
  const p1 = seg[0] || "";
  const p2 = seg[1] || "";
  let cat, sub;
  if (p1 === "资料分析") {
    cat = "资料分析";
    sub = zlfxSub(r);
  } else if (P2MAP[p2]) {
    [cat, sub] = P2MAP[p2];
  } else if (P1ONLY[p1]) {
    [cat, sub] = P1ONLY[p1];
  } else {
    cat = "常识判断";
    sub = "其他";
  }
  const k = cat + " · " + sub;
  dist.set(k, (dist.get(k) || 0) + 1);
  plan.push([r.id, cat, sub]);
}

console.log("\n落位分布：");
let total = 0;
for (const [k, v] of [...dist.entries()].sort((a, b) => b[1] - a[1])) {
  total += v;
  console.log(String(v).padStart(6), k);
}
console.log("合计", total);

if (!APPLY) {
  console.log("\n（dry-run，未写库）");
  process.exit(0);
}

const upd = db.prepare("UPDATE question_categories SET category=?, sub=? WHERE question_id=?");
const ins = db.prepare("INSERT OR IGNORE INTO question_categories(question_id, subject, category, sub) SELECT ?, subjectName, ?, ? FROM papers WHERE id=?");
let n = 0;
db.exec("BEGIN");
for (const [id, cat, sub] of plan) {
  const r = upd.run(cat, sub, id);
  if (r.changes === 0) {
    db.prepare(
      "INSERT OR IGNORE INTO question_categories(question_id, subject, category, sub) SELECT ?, subjectName, ?, ? FROM papers p JOIN questions q ON q.paperId=p.id WHERE q.questionId=? LIMIT 1",
    ).run(id, cat, sub, id);
  }
  n++;
  if (n % 5000 === 0) console.log("  写库", n);
}
db.exec("COMMIT");
const chk = db.prepare("PRAGMA integrity_check").get();
console.log("已写", n, "· integrity:", Object.values(chk)[0]);
