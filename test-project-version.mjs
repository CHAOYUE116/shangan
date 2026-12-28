import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {applyVersions,versionPlan,verifyVersions,sourceVersion} from './tools/lib/project-version.mjs';
import {apkPath,inspectPackage} from './tools/lib/apk-audit.mjs';
import {syncAssets} from './tools/lib/asset-plan.mjs';

const root=fileURLToPath(new URL('.',import.meta.url));
test('核心版本号和已发布的版本关系正确',()=>{
  assert.deepEqual(verifyVersions(root,{coreOnly:true,manifest:JSON.parse(fs.readFileSync('release/manifest.json'))}),sourceVersion(root));
});

test('调试包、实验版和错误版本不能作为正式版发布',()=>{
  const info="package: name='com.kaogong.shangan' versionCode='301' versionName='1.0.1'\n";
  const version={version:'1.0.1',versionCode:301};
  assert.equal(inspectPackage(info,version,'prod','release').debug,false);
  assert.throws(()=>inspectPackage(info+'application-debuggable\n',version,'prod','release'));
  assert.throws(()=>inspectPackage(info,{...version,versionCode:302},'prod','release'));
  assert.throws(()=>inspectPackage(info.replace('.shangan','.shangan.lab'),version,'prod','release'));
  assert.throws(()=>apkPath(root,'../lab','release'));
  assert(apkPath(root,'lab','debug').endsWith('app-lab-debug.apk'));
});

test('两个仓库六个文件统一更新，途中特定文件不可写时恢复先前文件',()=>{
  const tmp=fs.realpathSync(os.tmpdir());
  const dir=fs.mkdtempSync(path.join(tmp,'shangan-version-'));
  try {
    const core=path.join(dir,'kaogong-shuati'),shell=path.join(dir,'app-shangan');
    fs.mkdirSync(path.join(core,'public/next'),{recursive:true});
    fs.mkdirSync(path.join(shell,'android/app'),{recursive:true});
    const set=(file,text)=>fs.writeFileSync(file,typeof text==='string'?text:JSON.stringify(text,null,2));
    const current={version:'1.0.1',versionCode:301};
    const target={version:'1.0.2',versionCode:302};
    for(const dest of [core,shell]){
      set(path.join(dest,'package.json'),{version:current.version,shangan:{versionCode:301}});
      set(path.join(dest,'package-lock.json'),{version:current.version,packages:{'':{version:current.version},foo:{version:'1.0.1'}}});
    }
    const gradle=path.join(shell,'android/app/build.gradle');
    set(gradle,'    versionCode 301\r\n    versionName "1.0.1"\r\n');
    set(path.join(core,'public/next/app.js'),"const APP_VERSION = '1.0.1';\n");
    assert.deepEqual(verifyVersions(core),current);
    assert.throws(()=>versionPlan(core,{...target,versionCode:301}));
    assert.throws(()=>versionPlan(core,{...target,version:"1.'2"}));
    const plan=versionPlan(core,target);
    assert.equal(plan.jobs.length,6);
    assert.deepEqual(verifyVersions(core),current);
    assert.throws(()=>applyVersions(plan,(a,b)=>{
      if(b===gradle)throw Error('只读');
      fs.renameSync(a,b);
    }),/只读/);
    assert.deepEqual(verifyVersions(core),current);
    for(const job of plan.jobs) assert.equal(fs.readFileSync(job.file,'utf8'),job.before);
    applyVersions(plan);
    assert.deepEqual(verifyVersions(core),target);
    assert.equal(JSON.parse(fs.readFileSync(path.join(shell,'package-lock.json'))).packages.foo.version,'1.0.1');
    assert.equal(versionPlan(core,target).jobs.length,0);
    assert.throws(()=>versionPlan(core,current));
    set(gradle,'versionCode 302\nversionCode 302\nversionName "1.0.2"\n');
    assert.throws(()=>versionPlan(core,target),/唯一/);
    const src=path.join(core,'capacitor.config.json'),dst=path.join(shell,'capacitor.config.json');
    set(src,{android:{allowMixedContent:false}});
    set(dst,'{"android":{"allowMixedContent":false}}\n');
    assert.equal(syncAssets([{src,dst}],{check:true}).changes,0);
    set(dst,{android:{allowMixedContent:true}});
    assert.throws(()=>syncAssets([{src,dst}],{check:true}),/不一致/);
    assert.equal(syncAssets([{src,dst}]).changes,1);
    assert.equal(syncAssets([{src,dst}],{check:true}).changes,0);
  }finally{
    if(path.dirname(dir)===tmp && fs.realpathSync(dir)===dir && path.basename(dir).startsWith('shangan-version-'))
      fs.rmSync(dir,{recursive:true,force:true});
  }
});
