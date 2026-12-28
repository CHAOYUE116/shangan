// 固定小库只包含合成题。它同时供 HTTP、纯查询层和新版 WebView 入口使用。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {assetPlan} from '../lib/asset-plan.mjs';
import {sha256} from '../lib/asset-files.mjs';

const source=fileURLToPath(new URL('../../',import.meta.url));
const subject='公务员·行测';
const now=new Date().getFullYear();

function seed(file) {
  const db=new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE papers(id INTEGER PRIMARY KEY,subjectName TEXT,category TEXT,name TEXT,questionCount INTEGER,difficulty REAL,chapters TEXT)");
    db.exec("CREATE TABLE questions(id INTEGER PRIMARY KEY,questionId INTEGER,paperId INTEGER,chapter TEXT,type INTEGER,questionType TEXT,content TEXT,contentHtml TEXT,options TEXT,optionsHtml TEXT,answer TEXT,answerIndex INTEGER,difficulty INTEGER,analysis TEXT,analysisHtml TEXT,material TEXT,q_bad INTEGER DEFAULT 0)");
    db.exec("CREATE TABLE question_keypoints(questionId INTEGER,kpName TEXT,rank INTEGER DEFAULT 0,PRIMARY KEY(questionId,kpName))");
    db.exec("CREATE TABLE question_deep(questionId INTEGER PRIMARY KEY,kadian TEXT,ask_model TEXT,reasoning TEXT,fastest TEXT,pitfalls TEXT,mother TEXT)");
    db.exec("CREATE TABLE materials(paperId INTEGER,title TEXT,idx INTEGER,text TEXT)");
    db.exec("CREATE TABLE question_categories(question_id INTEGER,subject TEXT,category TEXT,sub TEXT,updated_at TEXT,PRIMARY KEY(question_id,subject))");
    db.exec("CREATE TABLE q_materials(material_id INTEGER,subject TEXT,content TEXT,updated_at TEXT)");
    db.exec("CREATE TABLE q_material_map(question_id INTEGER,subject TEXT,material_id INTEGER)");
    const paper=db.prepare('INSERT INTO papers VALUES(?,?,?,?,?,3,?)');
    paper.run(11,subject,'联考','甲省'+now+'年测试卷',90,'[]');
    paper.run(12,subject,'联考',(now-12)+'年乙省测试卷',3,'[]');
    paper.run(13,subject,'模拟题',now+'年测试模拟卷',2,'[]');
    paper.run(14,subject,'练习','无年份测试卷',1,'[]');
    const insert=db.prepare("INSERT INTO questions(questionId,paperId,chapter,type,questionType,content,options,answer,answerIndex,difficulty,analysis,q_bad) VALUES(?,?,?,?,?,?,?,?,?,3,'合成题解析',?)");
    for(let id=1;id<=25;id++) {
      const paperId=id<=18 || id===21 || id===22 ? 11 : id<=20 ? 12 : id<=24 ? 13 : 14;
      const group=id<=3?'资料分析':'数量关系';
      const choices=JSON.stringify(['甲项','乙项','丙项','丁项']);
      const multi=id===7;
      insert.run(id,paperId,group,multi ? 2 : 1,multi ? '多选题' : '单选题','测试题 '+id,choices,
        id===22 ? '' : multi ? '0,2' : String(id%4),id===22 || multi ? -1 : id%4,id===21?1:0);
      if(id===4) insert.run(id,12,group,1,'单选题','同题号乙卷',choices,'3',3,0);
      if(id!==25) db.prepare('INSERT INTO question_categories VALUES(?,?,?,?,NULL)').run(id,subject,group,id<=3?'文字资料':'数学运算');
      db.prepare('INSERT INTO question_keypoints(questionId,kpName) VALUES(?,?)').run(id,'测试考点');
      if(id<=3) db.prepare('INSERT INTO q_material_map VALUES(?,?,?)').run(id,subject,10);
    }
    db.prepare("INSERT INTO q_materials VALUES(10,?,'前三题共用材料',NULL)").run(subject);
  } finally {db.close();}
}

export async function withFixture(run) {
  const tmp=fs.realpathSync(os.tmpdir());
  const bank=fs.mkdtempSync(path.join(tmp,'shangan-ci-'));
  try {
    const root=path.join(bank,'public');
    const assets=path.join(bank,'app-assets');
    fs.mkdirSync(assets);
    const file=path.join(bank,'tiku.db');
    seed(file);
    fs.copyFileSync(file,path.join(bank,'tiku-index.db'));
    fs.copyFileSync(file,path.join(assets,'tiku_app.db'));
    fs.writeFileSync(path.join(assets,'db-version.txt'),'fixture-v1');
    const images=new DatabaseSync(path.join(assets,'images.db'));
    images.exec('CREATE TABLE images(key TEXT PRIMARY KEY,mime TEXT,blob BLOB)');
    images.close();
    // 将当前的正式入口映射到临时目录。校验打包来源，不改写 webapp 或项目库。
    const target=path.resolve(source,'../webapp');
    for(const {src,dst,expected} of assetPlan(source,{webOnly:true,withAssets:false})){
      const rel=path.relative(target,dst);
      if(rel.startsWith('..') || path.isAbsolute(rel))continue;
      if(!fs.statSync(src).isFile())throw Error('缺少资源 '+rel);
      if(expected && sha256(src)!==expected)throw Error('资源校验失败 '+rel);
      const out=path.join(root,rel);
      fs.mkdirSync(path.dirname(out),{recursive:true});
      fs.copyFileSync(src,out);
    }
    await run({bank,assets,root,subject});
  } finally {
    if(path.dirname(bank)!==tmp || !path.basename(bank).startsWith('shangan-ci-') || fs.realpathSync(bank)!==bank)
      throw Error('拒绝清理非测试目录');
    fs.rmSync(bank,{recursive:true,force:true,maxRetries:3,retryDelay:100});
  }
}
