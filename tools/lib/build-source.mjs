import path from 'node:path';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {verifyVersions} from './project-version.mjs';
import {expectedAssets,verifyApk} from './apk-audit.mjs';
import {sha256} from './asset-files.mjs';
import {validateManifest} from './release-manifest.mjs';

export function repositoryState(dir){
  const real=fs.realpathSync(dir);
  const git=(...args)=>execFileSync('git',['--no-optional-locks','-c','safe.directory='+real.replaceAll('\\','/'),'-C',real,...args],
    {encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trimEnd();
  if(fs.realpathSync(git('rev-parse','--show-toplevel'))!==real)throw Error('需要单独的仓库 '+path.basename(dir));
  const commit=git('rev-parse','--verify','HEAD');
  if(!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(commit))throw Error('无效的提交记录');
  return {commit,dirty:Boolean(git('status','--porcelain=v1','--untracked-files=normal','-z'))};
}

// 只记录构建输入的摘要，不收集用户配置、签名文件、机器路径或 Git 文件名列表。
export function summarizeInputs(dir,includes){
  const files=[];
  function visit(name){
    const file=path.join(dir,name);
    const stat=fs.lstatSync(file);
    if(stat.isSymbolicLink())throw Error('构建输入不能是链接 '+name);
    if(stat.isDirectory()){
      for(const entry of fs.readdirSync(file))if(!entry.startsWith('.'))visit(name+'/'+entry);
    }else if(stat.isFile())files.push(name);
    else throw Error('未知文件类型 '+name);
  }
  for(const name of includes)visit(name);
  const h=createHash('sha256');
  for(const file of files.sort())h.update(sha256(path.join(dir,file))+'\t'+file+'\n');
  return {files:files.length,sha256:h.digest('hex')};
}

export function buildSource(root,apks=[]){
  const shell=path.resolve(root,'../app-shangan');
  const manifest=validateManifest(JSON.parse(fs.readFileSync(path.join(root,'release/manifest.json'),'utf8')));
  const source=verifyVersions(root,{manifest});
  const core=repositoryState(root),android=repositoryState(shell);
  const coreInputs=summarizeInputs(root,['package.json','package-lock.json','tools/lib','tools/build-apk.mjs','tools/VerifyApk.java','tools/sync-webapp.mjs']);
  const nativeInputs=summarizeInputs(shell,['package.json','package-lock.json','android/build.gradle','android/app/build.gradle',
    'android/variables.gradle','android/settings.gradle','android/gradle/wrapper/gradle-wrapper.properties',
    'android/app/src/main/AndroidManifest.xml','android/app/src/main/java','android/app/src/main/res']);
  const plan=expectedAssets(root);
  const {count,targets,sha256:assetHash,questionBank,images}=plan;
  const packages=apks.map(({file,variant,kind})=>verifyApk(root,file,{variant,kind,assets:plan}));
  const [dbVersion,rows,categories]=fs.readFileSync(path.join(root,'app-assets/db-version.txt'),'utf8').trim().split(/\s+/);
  if(!dbVersion || !(+rows>0) || !(+categories>0))throw Error('题库元数据缺失');
  if(manifest.tiku.dbVersion===dbVersion && (manifest.tiku.full.sha256!==questionBank ||
    manifest.tiku.rows!==+rows || manifest.tiku.categories!==+categories))throw Error('同一题库版本的内容不一致');
  if(core.commit!==repositoryState(root).commit || android.commit!==repositoryState(shell).commit)
    throw Error('记录过程中仓库提交发生变化，请重新核验');
  return {schema:1,createdAt:new Date().toISOString(),source,core:{...core,inputs:coreInputs},android:{...android,inputs:nativeInputs},
    database:{dbVersion,rows:+rows,categories:+categories,questionBank,images},
    assets:{count,targets,sha256:assetHash},packages};
}
