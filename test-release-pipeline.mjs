import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {sha256} from './tools/lib/asset-files.mjs';
import {dbVersion,writeDbVersion} from './tools/lib/db-version.mjs';
import {stageAnalysis,nextDatabaseVersion} from './tools/lib/analysis-candidate.mjs';
import {summarizeInputs} from './tools/lib/build-source.mjs';

import {assetPlan,syncAssets} from './tools/lib/asset-plan.mjs';

test('只检出源码也能检查公共资源，完整构建仍要求本机题图和技能',t=>{
  const jobs=assetPlan(root,{webOnly:true,withAssets:false});
  const paths=jobs.map(row=>path.relative(root,row.src).split(path.sep).join('/'));
  assert.ok(paths.includes('public/next/image-index.json'));
  assert.ok(paths.includes('public/next/app.js'));
  assert.ok(!paths.some(p=>p.includes('app-assets/')));
  // 用只包含索引的副本检查默认路径，不碰项目的资源或同步目录。
  const dir=path.join(fixture(t),'core');
  for(const p of ['public/lib','public/next','release','app-assets'])fs.mkdirSync(path.join(dir,p),{recursive:true});
  for(const p of ['public/next/image-index.json','public/next/qc-counts.json','release/politics.json'])
    fs.copyFileSync(path.join(root,p),path.join(dir,p));
  const {version}=JSON.parse(fs.readFileSync(path.join(dir,'public/next/image-index.json')));
  fs.writeFileSync(path.join(dir,'app-assets/db-version.txt'),version+' 1 1');
  fs.writeFileSync(path.join(dir,'app-assets/report.json'),JSON.stringify({schema:2,version,rows:{questions:1,question_categories:1}}));
  const full=assetPlan(dir,{webOnly:true});
  for(const part of ['figures','skill-']){
    const local=full.filter(row=>row.src.includes(path.sep+part));
    assert.ok(local.length);
    assert.throws(()=>syncAssets(local,{check:true}),/缺少同步源/);
  }
});

const root=fileURLToPath(new URL('.',import.meta.url));
const v='0.5.60-20261117-2140';
function fixture(t){
  const base=fs.realpathSync(os.tmpdir());
  const dir=fs.mkdtempSync(path.join(base,'shangan-pipeline-'));
  t.after(()=>{
    if(path.dirname(dir)===base && path.basename(dir).startsWith('shangan-pipeline-') && fs.realpathSync(dir)===dir)
      fs.rmSync(dir,{recursive:true,force:true});
  });
  return dir;
}
function sql(file,text,query=false){
  const db=new DatabaseSync(file,{readOnly:query});
  try{return query?db.prepare(text).all():db.exec(text);}
  finally{db.close();}
}
const one=(file,query)=>Object.values(sql(file,query,true)[0])[0];
const count=file=>one(file,'SELECT COUNT(*) FROM questions');

test('题库标记拒绝过期日期、倒退版本、缺表、空库及未合并的日志，只读模式保留原文',t=>{
  const dir=fixture(t);
  const file=path.join(dir,'tiku_app.db'),out=path.join(dir,'db-version.txt');
  sql(file,'CREATE TABLE questions(id PRIMARY KEY)');
  assert.throws(()=>writeDbVersion(dir,{version:v}));
  assert.throws(()=>dbVersion('0.5.60-20260229-1230'));
  assert.throws(()=>dbVersion('0.5.60-20261228-2400'));
  assert.equal(nextDatabaseVersion(v,new Date(2026,11,28,8,5)),'0.5.61-20261228-0805');
  sql(file,'CREATE TABLE question_categories(id); INSERT INTO questions VALUES(15)');
  assert.throws(()=>writeDbVersion(dir,{version:v}),/缺少/);
  sql(file,'INSERT INTO question_categories VALUES(1)');
  assert.equal(writeDbVersion(dir,{version:v}),v+' 1 1');
  const h=sha256(out);
  assert.throws(()=>writeDbVersion(dir,{version:'0.5.9-20261228-1223'}),/倒退/);
  sql(file,'INSERT INTO questions VALUES(16)');
  assert.throws(()=>writeDbVersion(dir,{check:true}),/不符/);
  fs.writeFileSync(file+'-wal','x');
  assert.throws(()=>writeDbVersion(dir),/未合并/);
  assert.equal(sha256(out),h);
  fs.unlinkSync(file+'-wal');
  assert.equal(writeDbVersion(dir),v+' 2 1');
  assert.equal(writeDbVersion(dir,{check:true}),v+' 2 1');
});

test('回填先备份，再做事务。故障回滚，重复题干和已有解析保持原状',t=>{
  const dir=fixture(t),project=path.join(dir,'core'),tools=path.join(project,'tools');
  const inputs=path.join(dir,'research/fenbi-solutions/demo');
  fs.mkdirSync(inputs,{recursive:true});fs.mkdirSync(tools,{recursive:true});
  const tool='tools/backfill-from-api.mjs';
  fs.copyFileSync(path.join(root,tool),path.join(project,tool));
  const db=path.join(project,'tiku.db');
  sql(db,"CREATE TABLE questions(id INTEGER PRIMARY KEY,paperId,questionId,content,analysis);"+
    "CREATE TRIGGER stop BEFORE UPDATE ON questions WHEN NEW.id=2 BEGIN SELECT RAISE(ABORT,'write test');END;");
  const d=new DatabaseSync(db);
  const data=[1,2,3,4,4].map((n,index)=>{
    const content='用于区分同卷题目的完整模拟题干第'+n+'题';
    d.prepare('INSERT INTO questions VALUES(?,7,?,?,?)').run(index+1,10+index,content,n===3?'人工解析':'');
    return {content,solution:'解析'+n};
  });
  d.close();
  fs.writeFileSync(path.join(inputs,'7.json'),JSON.stringify({paperId:7,solutions:data}));
  const run=(...args)=>spawnSync(process.execPath,[tool,...args],{cwd:project,encoding:'utf8'});
  const list=()=>fs.readdirSync(project).filter(f=>f.includes('.bak-'));
  const values=file=>sql(file,'SELECT analysis FROM questions ORDER BY id',true).map(x=>x.analysis);
  const before=values(db);
  assert.equal(run().status,0);assert.deepEqual(list(),[]);
  const bad=run('--apply');
  assert.notEqual(bad.status,0);assert.match(bad.stderr,/write test/);
  assert.deepEqual(values(db),before);
  assert.equal(list().length,1);
  assert.deepEqual(values(path.join(project,list()[0])),before);
  sql(db,'DROP TRIGGER stop');
  const good=run('--apply');
  assert.equal(good.status,0,good.stderr);
  assert.deepEqual(values(db),['解析1','解析2','人工解析','','']);
  assert.equal(run('--apply').status,0);assert.equal(list().length,2);
});

test('候选保留附加表和屏蔽标记，不串卷、不串答案、不重复回填，跨过分页边界',t=>{
  const dir=fixture(t),assets=path.join(dir,'app-assets');
  fs.mkdirSync(assets);
  const src=path.join(dir,'tiku.db'),target=path.join(assets,'tiku_app.db'),im=path.join(assets,'images.db');
  sql(target,"CREATE TABLE questions(id INTEGER PRIMARY KEY,questionId,paperId,type,content,contentHtml,material,options,answer,answerIndex,analysis,analysisHtml,q_bad);"+
    "WITH RECURSIVE nums(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM nums WHERE x<283) "+
    "INSERT INTO questions SELECT x,11,7,1,'题干',NULL,NULL,'选项','A',0,'','',0 FROM nums;"+
    "CREATE TABLE question_categories(id);INSERT INTO question_categories VALUES(10);"+
    "CREATE TABLE extra(data);INSERT INTO extra VALUES('保留');");
  fs.copyFileSync(target,src);
  sql(src,"UPDATE questions SET analysis='参考';UPDATE questions SET answer='B' WHERE id=2;UPDATE questions SET paperId=17 WHERE id=3;");
  sql(target,"UPDATE questions SET q_bad=1 WHERE id=1;UPDATE questions SET analysisHtml='详情' WHERE id=4;"+
    "UPDATE questions SET analysis='人工' WHERE id=5;UPDATE questions SET content='另一题' WHERE id=6;");
  sql(im,'CREATE TABLE images(key,blob)');
  writeDbVersion(assets,{version:v});
  const files={'tiku_app.db':{sha256:sha256(target)},'images.db':{sha256:sha256(im)}};
  fs.writeFileSync(path.join(assets,'report.json'),JSON.stringify({schema:2,version:v,files}));
  const baseline=summarizeInputs(dir,['app-assets','tiku.db']);
  const staged=stageAnalysis(dir);
  assert.equal(staged.changed,277);
  assert.equal(count(staged.file),283);
  assert.equal(one(staged.file,'SELECT data FROM extra'),'保留');
  assert.equal(one(staged.file,'SELECT q_bad FROM questions WHERE id=1'),1);
  assert.equal(one(staged.file,"SELECT COUNT(*) FROM questions WHERE id<=6 AND analysis='参考'"),0);
  assert.equal(one(staged.file,"SELECT analysis FROM questions WHERE id=5"),'人工');
  assert.equal(one(staged.file,"SELECT analysis FROM questions WHERE id=283"),'参考');
  assert.equal(sha256(path.join(staged.dir,'images.db')),sha256(im));
  assert.deepEqual(summarizeInputs(dir,['tiku.db','app-assets']),baseline);
  fs.appendFileSync(im,'x');
  assert.throws(()=>stageAnalysis(dir),/不符/);
});

test('旧源库打包工具不能删除或替换现有成品',t=>{
  const dir=fixture(t),dest=path.join(dir,'tiku_app.db');
  fs.writeFileSync(dest,'原有内容');
  const run=args=>spawnSync(process.execPath,['build-app-assets.mjs',...args],{cwd:root,encoding:'utf8'});
  const bad=run(['app-assets','--skip-download']);
  assert.notEqual(bad.status,0);assert.match(bad.stderr,/不能覆盖 app-assets/);
  const nonempty=run([dir,'--apply','--skip-download']);
  assert.notEqual(nonempty.status,0);assert.match(nonempty.stderr,/非空/);
  assert.equal(fs.readFileSync(dest,'utf8'),'原有内容');
});

import {readManifest,releaseFiles,withApplication,validTag} from './tools/lib/release-files.mjs';
import {uploadRelease,githubTransport} from './tools/lib/release-upload.mjs';
const manifest=readManifest(path.join(root,'release/manifest.json'));

test('App 清单保留题库和图片版本，拒绝旧版本、调试包、错误标签和错误摘要',t=>{
  const dir=fixture(t);
  const name='shangan-9.0.1-release.apk',target=path.join(dir,name);
  fs.writeFileSync(target,'abc');
  const apk={variant:'prod',kind:'release',id:'com.kaogong.shangan',debug:false,version:'9.0.1',
    versionCode:manifest.app.versionCode+1,sha256:sha256(target),size:3};
  const m=withApplication(manifest,apk,'v9.0','测试');
  assert.deepEqual(m.tiku,manifest.tiku);
  assert.deepEqual(m.images,manifest.images);
  assert.equal(m.app.code,m.app.versionCode);
  assert.equal(m.app.name,name);
  assert.throws(()=>withApplication(manifest,{...apk,debug:true},'v9.0'));
  assert.throws(()=>withApplication(manifest,{...apk,versionCode:manifest.app.versionCode},'v9.0'));
  assert.throws(()=>validTag('../v9'));
  assert.throws(()=>githubTransport('invalid\nheader',''));
  fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(m));
  const plan=(tag='v9.0')=>releaseFiles(root,dir,['manifest.json',name],tag,{verify:()=>apk});
  assert.deepEqual(plan().map(x=>x.name),[name,'manifest.json']);
  assert.throws(()=>plan('v9.1'));
  fs.writeFileSync(target,'xyz');
  assert.throws(()=>plan(),/摘要/);
  assert.throws(()=>releaseFiles(root,dir,['../secret'],'v9.0'));
});

test('模拟重复上传、摘要错误和改名失败，旧包不被提前删除或错换',t=>{
  const dir=fixture(t),file=path.join(dir,'manifest.json');
  fs.writeFileSync(file,'{}');
  const row={file,name:'manifest.json',size:2,hash:sha256(file)};
  const release={tag:'v9.0',files:[row]};
  function setup(mode){
    const old={name:row.name,id:11,state:'uploaded',size:2,digest:mode==='same'?'sha256:'+row.hash:'sha256:old'};
    const remote=new Map([[old.id,old]]);
    const history=[];
    function send(method,url,{body}={}){
      history.push([method,url]);
      if(method==='GET')return url.startsWith('/tags/')?{tag_name:'v9.0',id:12}:[...remote.values()];
      if(method==='POST'){
        const fresh={...old,id:15,name:url.split('=')[1],digest:'sha256:'+(mode==='invalid'?'invalid':row.hash)};
        remote.set(15,fresh);
        return fresh;
      }
      const id=Number(url.split('/').pop());
      if(method==='PATCH'){
        if(mode==='interrupt' && id===15)throw Error('模拟中断');
        const updated={...remote.get(id),...body};
        remote.set(id,updated);return updated;
      }
      if(method==='DELETE'){remote.delete(id);return null;}
      throw Error('意外的操作');
    }
    return {remote,history,send};
  }
  for(const mode of ['invalid','interrupt','same','ok']){
    const {remote,history,send}=setup(mode);
    if(mode==='invalid' || mode==='interrupt')assert.throws(()=>uploadRelease(release,send));
    else uploadRelease(release,send);
    if(mode==='ok'){
      assert.equal(remote.get(15).name,row.name);
      assert.equal(remote.size,1);
    }else{
      assert.equal(remote.get(11).name,row.name);
      assert(!history.some(([method])=>method==='DELETE'));
      if(mode==='same')assert(history.every(([method])=>method==='GET'));
    }
  }
});

import {commitArchives} from './tools/lib/release-files.mjs';
test('生成清单失败时，已更换的两个压缩包均还原，旧清单可用',t=>{
  const dir=fixture(t);
  function entries(){
    return ['tiku_app.db.gz','images.db.gz','manifest.json'].map(name=>{
      const file=path.join(dir,name),temp=file+'.tmp';
      fs.writeFileSync(file,'old-'+name);
      fs.writeFileSync(temp,'new-'+name);
      return {name,temp,hash:sha256(temp)};
    });
  }
  const set=entries();
  assert.throws(()=>commitArchives(dir,set,(from,to)=>{
    if(from===set[2].temp)throw Error('磁盘写入失败');
    fs.renameSync(from,to);
  }),/写入失败/);
  const check=prefix=>set.forEach(({name})=>assert.equal(fs.readFileSync(path.join(dir,name),'utf8'),prefix+name));
  check('old-');
  commitArchives(dir,entries());
  check('new-');
  assert.equal(fs.readdirSync(dir).length,3);
});
