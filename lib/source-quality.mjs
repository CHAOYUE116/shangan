// HTTP 端原始题库没有 q_bad，且部分行没有答案。只读参考当前项目配套的离线库。
// 仅完全相同的同卷题目可回填缺失字段，不改变主库和已有答案。
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import {isGradable} from '../public/lib/grading.js';

export function withQualityReference(reader, path) {
  if (!fs.existsSync(path)) return reader;
  let reference;
  try {
    reference=new DatabaseSync(path,{readOnly:true});
    reference.exec('PRAGMA query_only=ON');
    const blockedIds=new Set(reference.prepare('SELECT questionId FROM questions WHERE q_bad=1').all().map(row=>row.questionId));
    // 只让精确题号参与索引选择，避免旧库选择 q_bad=0 全范围扫描。
    const lookup=reference.prepare('SELECT type,content,options,answer,answerIndex,material,questionType FROM questions WHERE questionId=? AND paperId+0=? AND coalesce(q_bad,0)=0 LIMIT 1');
    return {
      ...reader, blockedIds,
      resolveRow(q) {
        if (!q) return q;
        if (blockedIds.has(q.questionId)) return {...q,q_bad:1};
        if (![2,3].includes(q.type) || String(q.answer ?? '').trim() || (q.answerIndex!=null && q.answerIndex>=0)) return q;
        const row=lookup.get(q.questionId,q.paperId);
        if (!row || row.type!==q.type || row.content!==q.content || row.options!==q.options || !isGradable(row)) return q;
        if (q.material && row.material && q.material!==row.material) return q;
        return {...q,answer:row.answer,answerIndex:row.answerIndex,answerSource:'packaged'};
      },
      closeReference() { reference.close(); },
    };
  } catch (error) {
    reference?.close();
    throw new Error('配套离线题库不可读，请检查 app-assets/tiku_app.db。'+error.message);
  }
}
