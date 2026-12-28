#!/usr/bin/env node
// 在临时副本上核对发布用的两个库，避免 SQLite 在源目录创建 -wal 和 -shm。
// 默认只报告差异。--apply 仅更新 app-assets/report.json，不修改数据库。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {sha256,checkSnapshot} from './lib/asset-files.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const src=path.join(root,'app-assets');
const [version,expectedQ,expectedC]=fs.readFileSync(path.join(src,'db-version.txt'),'utf8').trim().split(/\s+/);
const files={},rows={},verification={},images={};
const out=path.join(root,'out');
fs.mkdirSync(out,{recursive:true});
const tmp=fs.mkdtempSync(path.join(out,'inspect-assets-'));
try{
  for(const name of ['tiku_app.db','images.db']){
    const file=path.join(src,name),copy=path.join(tmp,name);
    checkSnapshot(file);
    fs.copyFileSync(file,copy);
    const bytes=fs.statSync(copy).size,hash=sha256(copy);
    if(hash!==sha256(file))throw Error(name+' 在读取时发生变化');
    checkSnapshot(file);
    files[name]={bytes,mb:Number((bytes/1048576).toFixed(2)),sha256:hash};
    const db=new DatabaseSync(copy,{readOnly:true});
    try{
      db.exec('PRAGMA query_only=ON; PRAGMA temp_store=MEMORY;');
      if(db.prepare('PRAGMA quick_check(1)').get().quick_check!=='ok')throw Error(name+' 完整性异常');
      if(name==='tiku_app.db'){
        for(const t of ['papers','questions','question_categories','q_materials','q_material_map','materials','question_keypoints']){
          rows[t]=db.prepare('SELECT COUNT(*) AS n FROM '+t).get().n;
        }
        if(rows.questions!==Number(expectedQ)||rows.question_categories!==Number(expectedC))throw Error('实际行数和版本标记不一致');
        rows.uniqueQuestionIds=db.prepare('SELECT COUNT(DISTINCT questionId) n FROM questions').get().n;
        verification.subjects=db.prepare('SELECT DISTINCT subjectName FROM papers ORDER BY subjectName').all().map(r=>r.subjectName);
      }else{
        images.entries=db.prepare('SELECT COUNT(*) AS n FROM images').get().n;
        images.bytes=db.prepare('SELECT SUM(length(blob)) AS n FROM images').get().n;
        if(!images.entries||!images.bytes)throw Error('图片库为空');
      }
    }finally{db.close();}
  }
  verification.quickCheck='ok';
  const report={schema:2,version,files,rows,images,verification,totalMb:Number(Object.values(files).reduce((n,f)=>n+f.mb,0).toFixed(2))};
  const dest=path.join(src,'report.json');
  const data=JSON.stringify(report,null,2)+'\n';
  if(fs.existsSync(dest)&&fs.readFileSync(dest,'utf8')===data)console.log('题库报告与实体文件一致');
  else if(process.argv.includes('--apply')){
    const file=path.join(tmp,'report.json');
    fs.writeFileSync(file,data);
    fs.renameSync(file,dest);
    console.log('已更新题库报告');
  }else{
    console.log('题库报告需要更新，可核对后加 --apply');
    process.exitCode=1;
  }
  console.log(version,rows.questions,'题目行',rows.uniqueQuestionIds,'题号',rows.question_categories,'分类行',images.entries,'图片');
}finally{
  // 只清理由本次 mkdtemp 建立的临时文件。
  for(const f of fs.readdirSync(tmp))if(/^(?:images|tiku_app)\.db(?:-shm|-wal|-journal)?$|^report\.json$/.test(f))fs.unlinkSync(path.join(tmp,f));
  fs.rmdirSync(tmp);
}
