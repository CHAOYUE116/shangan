// npm test 自动选择可用的本地数据。CI 必跑固定小库，发版检查遇到缺库直接失败。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {startTestServer} from './tests/with-server.mjs';
import {checkSnapshot,sha256} from './lib/asset-files.mjs';

const cwd=fileURLToPath(new URL('../',import.meta.url));
const mode=process.argv[2]||'auto';
if(!['ci','auto','local','release'].includes(mode))throw Error('未知测试模式 '+mode);
const snapshot=JSON.parse(fs.readFileSync(new URL('./tests/bank-snapshot.json',import.meta.url)));
const required=Object.keys(snapshot.sha256).concat(['app-assets/images.db','app-assets/db-version.txt']);
const missing=required.filter(p=>!fs.existsSync(path.resolve(cwd,p)));
const local=mode==='auto' ? !missing.length : mode!=='ci';
const release=mode==='release';
if(local && missing.length)throw Error('缺少本地库 '+missing.join('、'));
if(mode==='auto' && missing.length) console.log('当前运行无私有数据的测试。完整本地测试还需 '+missing.join('、'));

function node(...args) {
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,args,{cwd,stdio:'inherit',env:{...process.env,AI_CONFIG_DB:':memory:'}});
    child.once('error',reject);
    child.once('exit',(code,signal)=>code===0 ? resolve() : reject(Error(args[0]+' 失败 '+(signal||code))));
  });
}

const basic=['backup','backup-browser','contract','crop-math','custom-parser','dev-service','feedback','grading','interface',
  'local-fixes','local-handler','native-engine','politics','project-version','records','release-delta','release-manifest','release-pipeline','user-skills'];
const actual=['custom-practice','custom-practice-e2e','custom-bank-group','local-api','local-queries','local-ai',
  'organize','random-practice-count','chapters','catalog','question-identity','draw'];
const names=basic.concat(local ? actual : []);
const tests=names.map(name=>'test-'+name+'.mjs');
const appTests=fs.readdirSync(cwd).filter(f=>/^test-app-[a-z-]+\.mjs$/.test(f)).sort();
const known=new Set([...tests,...actual.map(name=>'test-'+name+'.mjs'),...appTests,'test-figures.mjs']);
for(const f of fs.readdirSync(cwd)) if(/^test-.*\.mjs$/.test(f) && !known.has(f))throw Error('请为新测试选择执行阶段 '+f);
console.log('检查模式',mode,'测试文件',tests.length,'本地库',local);
if(release) {
  for(const [file,hash] of Object.entries(snapshot.sha256)){
    const src=path.resolve(cwd,file);
    checkSnapshot(src);
    if(sha256(src)!==hash.toLowerCase())throw Error('请核对题库版本和只读快照 '+file);
  }
  await node('tools/bump-version.mjs','--check');
  await node('tools/write-db-version.mjs','--check');
  await node('tools/sync-webapp.mjs','--check');
  await node('tools/report-assets.mjs','--check');
}
await node('tools/ci.mjs',...release ? [] : ['--fast']);
await node('node_modules/eslint/bin/eslint.js','--config','tools/eslint.config.mjs',
  'public/next/*.js','public/local-bootstrap.js','public/lib','public/local-handler.js','public/local-api.js',
  'public/backup.js','public/ai-local.js','public/idb-store.js','public/sqljs-engine.js','public/crop-math.js');
// Chromium 独立运行，数据库测试并发上限 3，避免多个 WebView 测试争用浏览器资源。
const browser=new Set(['test-backup-browser.mjs','test-contract.mjs','test-interface.mjs','test-custom-practice-e2e.mjs']);
await node('--test','--test-concurrency=3','--test-timeout=180000',...tests.filter(t=>!browser.has(t)));
for(const test of tests.filter(t=>browser.has(t))) await node(test);
if(release) {
  await node('test-local-queries.mjs','--with-server');
  const service=await startTestServer();
  try {
    for(const test of ['question-identity','draw']) await node('test-'+test+'.mjs','--server='+service.base);
  }finally{await service.close();}
  for(const test of appTests){
    console.log('开始',test);
    await node(test,...test==='test-app-figures.mjs' ? ['--full'] : []);
  }
  await node('test-figures.mjs');
}
console.log('完成',mode,'基础与数据测试文件',tests.length,'Android 页面测试文件',release?appTests.length:0);
