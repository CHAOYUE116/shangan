import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {compareVersion} from './release-manifest.mjs';
import {checkSnapshot} from './asset-files.mjs';

export function dbVersion(value,previous){
  const match=/^(\d+)\.(\d+)\.(\d+)-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(value || '');
  if(!match || match.slice(1,4).some(n=>!Number.isSafeInteger(+n) || String(+n)!==n))
    throw Error('题库版本应为 主.次.修订-YYYYMMDD-HHmm');
  const [year,month,day,hour,minute]=match.slice(4).map(Number);
  const d=new Date(Date.UTC(year,month-1,day,hour,minute));
  if(d.getUTCFullYear()!==year || d.getUTCMonth()+1!==month || d.getUTCDate()!==day || hour>23 || minute>59)
    throw Error('题库版本中的日期或时间无效');
  if(previous && compareVersion(value,previous)<0)throw Error('题库版本不能倒退');
  return value;
}

export function writeDbVersion(dir,{version,check=false}={}){
  if(!fs.lstatSync(dir).isDirectory())throw Error('需要独立的 app-assets 目录');
  const file=path.resolve(dir,'tiku_app.db'),out=path.resolve(dir,'db-version.txt');
  if(!fs.lstatSync(file).isFile() || (fs.existsSync(out) && !fs.lstatSync(out).isFile()))throw Error('资源必须为普通文件');
  const read=()=>fs.existsSync(out)?fs.readFileSync(out,'utf8'):null;
  const before=read();
  const prev=before?.trim().split(/\s+/)[0];
  const next=dbVersion(version || prev,prev);
  checkSnapshot(file);
  const src=fs.statSync(file);
  const db=new DatabaseSync(file,{readOnly:true});
  let rows,categories;
  try{
    rows=db.prepare('SELECT COUNT(1) n FROM questions').get().n;
    categories=db.prepare('SELECT COUNT(1) n FROM question_categories').get().n;
  }finally{db.close();}
  if(!rows || !categories)throw Error('缺少题目或分类');
  const line=[next,rows,categories].join(' ');
  if(before?.trim()===line)return line;
  if(check)throw Error('db-version.txt 与题库版本或行数不符');
  const tmp=out+'.'+randomUUID()+'.tmp';
  try{
    fs.writeFileSync(tmp,line,{flag:'wx'});
    checkSnapshot(file);
    const end=fs.statSync(file);
    if(src.size!==end.size || src.mtimeMs!==end.mtimeMs || before!==read())throw Error('题库或版本标记已变化');
    fs.renameSync(tmp,out);
  }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
  return line;
}
