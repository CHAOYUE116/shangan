// SQLite 使用与 IndexedDB 相同的重试判断，整卷要么全部记入，要么全部回滚。
import {alreadySaved} from '../public/lib/records.js';

function transaction(db,work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result=work();
    db.exec('COMMIT');
    return result;
  } catch(error) {
    if(db.isTransaction)db.exec('ROLLBACK');
    throw error;
  }
}
function parse(value) {
  if(typeof value!=='string')return value;
  try{return JSON.parse(value);}catch{return value;}
}
export function createSqliteRecords(db) {
  transaction(db,()=>{
    db.exec('CREATE TABLE IF NOT EXISTS essay_reviews (id INTEGER PRIMARY KEY, entry TEXT NOT NULL)');
    const columns=new Set(db.prepare('PRAGMA table_info(practice_records)').all().map(r=>r.name));
    for(const [name,kind] of [['attempt_id','TEXT'],['fix_days','INTEGER'],['difficulty','REAL'],['local_day','TEXT']]){
      if(!columns.has(name))db.exec('ALTER TABLE practice_records ADD COLUMN '+name+' '+kind);
    }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_record_attempt ON practice_records(attempt_id) WHERE attempt_id IS NOT NULL');
    db.exec('CREATE INDEX IF NOT EXISTS idx_record_question_day ON practice_records(question_id,paper_id,local_day)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_record_paper ON practice_records(paper_id,question_id)');
  });
  const byAttempt=db.prepare('SELECT * FROM practice_records WHERE attempt_id=?');
  const byQuestion=db.prepare('SELECT * FROM practice_records WHERE question_id=? ORDER BY id');
  const insert=db.prepare('INSERT INTO practice_records (question_id,paper_id,subject,chapter,question_type,selected,is_correct,cost_ms,difficulty,group_key,sub_key,attempt_id,fix_days,local_day) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  return {
    put(kind, row) {
      if (kind !== 'essays') throw Error('不支持的记录类型');
      return db.prepare('INSERT INTO essay_reviews(entry) VALUES(?)').run(JSON.stringify(row)).lastInsertRowid;
    },
    getAll(kind){
      if (kind === 'essays') return db.prepare('SELECT id, entry FROM essay_reviews ORDER BY id DESC').all()
        .map(r => ({...JSON.parse(r.entry), id:r.id}));
      if(kind==='records')return db.prepare('SELECT * FROM practice_records ORDER BY id').all().map(r=>({...r,selected:parse(r.selected),created_at:Date.parse(String(r.created_at).replace(' ','T'))||Number(r.created_at)||0}));
      if(kind==='custom_questions')return db.prepare('SELECT id,prompt,images FROM custom_questions').all().map(r=>({...r,images:parse(r.images)}));
      throw Error('不支持的记录类型');
    },
    appendRecords(rows) {
      return transaction(db,()=>{
        const added=[];
        for(const r of rows) {
          const previous=r.attempt_id?byAttempt.all(r.attempt_id):byQuestion.all(r.question_id);
          if (alreadySaved(r,previous))continue;
          const result=insert.run(r.question_id,r.paper_id,r.subject,r.chapter,r.question_type??0,
            JSON.stringify(r.selected),r.is_correct,r.cost_ms||0,r.difficulty,r.group_key,r.sub_key,r.attempt_id??null,r.fix_days,r.local_day);
          added.push({...r,id:result.lastInsertRowid});
        }
        return added;
      });
    },
    putMany(kind,rows){
      if(kind!=='records' || rows.some(r=>r.archived!==1))throw Error('只允许隐藏错题');
      const set=db.prepare('UPDATE practice_records SET archived=1 WHERE id=? AND is_correct=0');
      transaction(db,()=>{for(const row of rows)set.run(row.id);});
    }
  };
}
