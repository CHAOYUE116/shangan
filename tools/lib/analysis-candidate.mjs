import path from 'node:path';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {checkSnapshot,sha256,atomicCopy} from './asset-files.mjs';
import {dbVersion,writeDbVersion} from './db-version.mjs';

export function nextDatabaseVersion(current,now=new Date()){
  const [major,minor,patch]=dbVersion(current).split('-')[0].split('.').map(Number);
  const pad=n=>String(n).padStart(2,'0');
  const day=now.getFullYear()+pad(now.getMonth()+1)+pad(now.getDate());
  return dbVersion([major,minor,patch+1].join('.')+'-'+day+'-'+pad(now.getHours())+pad(now.getMinutes()),current);
}

// 移动端还有增补题、坏题标记和扩展表。不能从早期的桌面源库重建后覆盖。
// 从当前成品生成独立副本，仅迁入可以逐列确认身份、且目标尚无解析的题目。
export function stageAnalysis(root,{now=new Date()}={}){
  const live=path.join(root,'app-assets');
  const original=path.join(live,'tiku_app.db'),images=path.join(live,'images.db');
  const [from]=writeDbVersion(live,{check:true}).split(' ');
  const to=nextDatabaseVersion(from,now);
  const report=JSON.parse(fs.readFileSync(path.join(live,'report.json'),'utf8'));
  if(report.schema!==2 || report.version!==from)throw Error('请先核对当前资产报告');
  for(const file of [original,images]){
    checkSnapshot(file);
    if(!fs.lstatSync(file).isFile() || sha256(file)!==report.files[path.basename(file)].sha256)
      throw Error('资产与已验证的当前版本不符');
  }
  const source=path.join(root,'tiku.db');
  if(!fs.lstatSync(source).isFile())throw Error('找不到本项目的源题库');
  const base=path.join(root,'out');
  fs.mkdirSync(base,{recursive:true});
  if(!fs.lstatSync(base).isDirectory())throw Error('候选目录不能经过链接');
  const dir=fs.mkdtempSync(path.join(base,'analysis-'+to+'-'));
  const file=path.join(dir,'tiku_app.db');
  atomicCopy(original,file,report.files['tiku_app.db'].sha256);
  const db=new DatabaseSync(file);
  let changed=0,skipped=0,src;
  try {
    src=new DatabaseSync(source,{readOnly:true});
    src.exec('BEGIN');
    db.exec('PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE');
    const fields=['questionId','paperId','type','content','contentHtml','material','options','answer','answerIndex'];
    const cols=fields.join(',');
    const old=src.prepare('SELECT '+cols+',analysis FROM questions WHERE id=?');
    const empty="COALESCE(q_bad,0)=0 AND trim(coalesce(analysis,''))='' AND trim(coalesce(analysisHtml,''))=''";
    const current=db.prepare('SELECT id,'+cols+' FROM questions WHERE id>? AND '+empty+' ORDER BY id LIMIT 256');
    const patch=db.prepare('UPDATE questions SET analysis=? WHERE id=? AND '+empty);
    let last=Number.MIN_SAFE_INTEGER;
    while(true){
      const batch=current.all(last);
      if(!batch.length)break;
      for(const row of batch){
        last=row.id;
        const entry=old.get(row.id);
        if(!entry || !String(entry.analysis||'').trim() || !String(row.content||'').trim() || fields.some(key=>row[key]!==entry[key])){
          skipped++;
          continue;
        }
        changed+=patch.run(entry.analysis,row.id).changes;
      }
    }
    db.exec('COMMIT');
    if(db.prepare('PRAGMA quick_check(1)').get().quick_check!=='ok')throw Error('候选题库自检失败');
  }finally{src?.close();db.close();}
  if(!changed){
    fs.unlinkSync(file);
    fs.rmdirSync(dir);
    return {changed,skipped,from};
  }
  atomicCopy(images,path.join(dir,'images.db'),report.files['images.db'].sha256);
  const marker=writeDbVersion(dir,{version:to});
  if(sha256(original)!==report.files['tiku_app.db'].sha256)throw Error('生成期间基准库被改动');
  return {dir,file,original,changed,skipped,from,to,marker,baseSha256:report.files['tiku_app.db'].sha256};
}
