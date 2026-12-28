import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {apkPath} from './apk-audit.mjs';
import {buildSource} from './build-source.mjs';
import {atomicCopy} from './asset-files.mjs';
import {verifyVersions,versionPlan,applyVersions} from './project-version.mjs';
import {releaseFiles,withApplication,validTag,readManifest,atomicText,repo} from './release-files.mjs';
import {githubTransport,uploadRelease} from './release-upload.mjs';
import {validateManifest} from './release-manifest.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const cli=(...args)=>execFileSync(process.execPath,args,{cwd:root,stdio:'inherit',windowsHide:true});
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true}).trim();
const relative='release/manifest.json';
const repoFile=path.join(root,relative);

export function appPlan(dir,m,opts,standalone){
  const source=verifyVersions(dir,{manifest:m});
  if(standalone && (!opts.tag || !opts.apk))throw Error('请指定已有正式 APK 和标签 --apk 与 --tag');
  if(!standalone && (!opts.version || !opts.code))throw Error('请指定 --version 与 --code');
  if(opts.code!==undefined && !/^[1-9]\d*$/.test(opts.code))throw Error('无效的版本代码');
  const version=opts.version??source.version,versionCode=Number(opts.code??source.versionCode);
  const tag=validTag(opts.tag??'tiku-'+m.tiku.dbVersion);
  const plan=versionPlan(dir,{version,versionCode});
  const reuse=standalone || Boolean(opts['skip-build'] || opts.apk);
  if(reuse && plan.jobs.length)throw Error('复用安装包不能同时更改源码版本');
  return {plan,reuse,tag,version,versionCode};
}

function assertBranch(){
  if(git('branch','--show-current')!=='main')throw Error('只允许在 main 推送发布清单');
  if(git('diff','--cached','--name-only','--',relative))throw Error('发布清单已有暂存修改');
  const remote=git('remote','get-url','--push','origin').replace(/\.git$/,'').toLowerCase();
  if(!['https://github.com/','git@github.com:','ssh://git@github.com/'].some(prefix=>remote===prefix+repo.toLowerCase()))
    throw Error('origin 与指定发布仓库不符');
}
function pushManifest(proxy,tag){
  assertBranch();
  if(git('diff','--name-only','--',relative))git('commit','--only','-m','release: '+tag,'--',relative);
  execFileSync('git',['-c','http.proxy='+proxy,'push','origin','main'],{cwd:root,stdio:'inherit',windowsHide:true});
}
async function poll(m,proxy){
  for(let i=0;i<20;i++){
    if(i)await delay(20000);
    try{
      const args=['-q','--fail','--silent','--max-time','15','--proxy',proxy,
        'https://raw.githubusercontent.com/'+repo+'/main/'+relative+'?t='+Date.now()];
      if(process.platform==='win32')args.push('--ssl-no-revoke');
      const out=execFileSync(process.platform==='win32'?'curl.exe':'curl',args,{encoding:'utf8',windowsHide:true});
      const live=validateManifest(JSON.parse(out));
      if(live.app.sha256===m.app.sha256 && live.app.url===m.app.url && live.app.versionCode===m.app.versionCode &&
        live.tiku.full.sha256===m.tiku.full.sha256)return;
    }catch{}
  }
  throw Error('未能确认线上清单已刷新，请核对远端');
}

export async function publishApplication(standalone){
  const str={type:'string'},flag={type:'boolean'};
  const {values:o}=parseArgs({options:{version:str,code:str,tag:str,note:str,name:str,dir:str,apk:str,
    'body-file':str,body:str,proxy:str,dry:flag,'no-push':flag,'no-upload':flag,'no-poll':flag,'skip-build':flag,prune:flag}});
  const before=fs.readFileSync(repoFile,'utf8');
  const manifest=readManifest(repoFile);
  const {plan,reuse,tag,version,versionCode}=appPlan(root,manifest,o,standalone);
  const apk=o.apk?path.resolve(o.apk):apkPath(root);
  const body=o['body-file']?fs.readFileSync(o['body-file'],'utf8'):o.body;
  const proxy=o.proxy??'http://127.0.0.1:18926';
  console.log('App',version,versionCode,tag,reuse?'校验现有正式包':'同步并构建 prodRelease');
  console.log('版本文件计划',plan.jobs.map(job=>job.relative));
  if(o.dry && !reuse)return;
  const upload=!o.dry && !o['no-upload'],push=upload && !o['no-push'];
  if(push)assertBranch();
  const send=upload?githubTransport(process.env.GH_TOKEN,proxy):null;
  if(!reuse){
    applyVersions(plan);
    cli('tools/sync-webapp.mjs');
    cli('tools/build-apk.mjs','--variant','prod');
  }
  const proof=buildSource(root,[{file:apk,variant:'prod',kind:'release'}]);
  const pkg=proof.packages[0];
  const updated=withApplication(manifest,pkg,tag,o.note);
  if(o.dry){console.log('正式包已核验',pkg.sha256);return;}
  const dir=path.resolve(o.dir || path.join(root,'out','release-'+version+'-'+Date.now()));
  fs.mkdirSync(dir,{recursive:true});
  if(!fs.lstatSync(dir).isDirectory() || fs.readdirSync(dir).length)throw Error('请使用独立的空暂存目录');
  const text=JSON.stringify(updated,null,2)+'\n';
  const name=updated.app.name;
  atomicCopy(apk,path.join(dir,name),pkg.sha256);
  atomicText(path.join(dir,'build-source.json'),JSON.stringify(proof,null,2)+'\n',null);
  atomicText(path.join(dir,'manifest.json'),text,null);
  console.log('已核对并暂存',dir);
  if(!upload)return;
  if(fs.readFileSync(repoFile,'utf8')!==before)throw Error('发布清单已变化，请重新核对');
  const files=releaseFiles(root,dir,standalone?[name]:[name,'manifest.json'],tag,{verify:()=>pkg});
  uploadRelease({tag,files,body,name:o.name,prune:o.prune},send);
  atomicText(repoFile,text,before);
  if(push){
    pushManifest(proxy,tag);
    if(!o['no-poll'])await poll(updated,proxy);
  }
}
