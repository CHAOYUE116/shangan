import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {applyVersions,versionPlan,verifyVersions,sourceVersion} from './tools/lib/project-version.mjs';
import {apkPath,inspectPackage,compiledProfiles} from './tools/lib/apk-audit.mjs';
import {createHash} from 'node:crypto';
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

test('正式包必须核对本变体的 ART 文件，不从其他变体借用摘要',t=>{
  const tmp=fs.realpathSync(os.tmpdir());
  const dir=fs.mkdtempSync(path.join(tmp,'shangan-profile-'));
  t.after(()=>{
    if(path.dirname(dir)===tmp && fs.realpathSync(dir)===dir && path.basename(dir).startsWith('shangan-profile-'))
      fs.rmSync(dir,{recursive:true,force:true});
  });
  const core=path.join(dir,'kaogong-shuati');
  const prod=()=>compiledProfiles(core,'prod','release');
  assert.deepEqual(compiledProfiles(core,'prod','debug'),[]);
  assert.throws(prod,/baseline\.prof/);
  const write=(folder,name,bytes)=>{
    const d=path.join(dir,'app-shangan/android/app/build/intermediates',folder,'prodRelease');
    fs.mkdirSync(d,{recursive:true});
    fs.writeFileSync(path.join(d,name),bytes);
    return {name:'assets/dexopt/'+name,sha256:createHash('sha256').update(bytes).digest('hex')};
  };
  const profile=write('binary_art_profile','baseline.prof','profile');
  write('binary_art_profile_metadata','baseline.profm','');
  assert.throws(prod,/baseline\.profm/);
  const meta=write('binary_art_profile_metadata','baseline.profm','metadata');
  assert.deepEqual(prod(),[profile,meta]);
  assert.throws(()=>compiledProfiles(core,'lab','release'),/labRelease/);
  assert.throws(()=>compiledProfiles(core,'../prod','release'));
});

test('两个仓库七个文件统一更新，备份版本漂移可检出，遇到写入失败会恢复',()=>{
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
    const backup=path.join(core,'public/backup.js');
    const previous="export const APP_VERSION = '1.0.1';\r\n";
    set(backup,previous);
    assert.deepEqual(verifyVersions(core),current);
    assert.throws(()=>versionPlan(core,{...target,versionCode:301}));
    assert.throws(()=>versionPlan(core,{...target,version:"1.'2"}));
    const plan=versionPlan(core,target);
    assert.equal(plan.jobs.length,7);
    assert.deepEqual(verifyVersions(core),current);
    assert.throws(()=>applyVersions(plan,(a,b)=>{
      if(b===gradle)throw Error('只读');
      fs.renameSync(a,b);
    }),/只读/);
    assert.deepEqual(verifyVersions(core),current);
    for(const job of plan.jobs) assert.equal(fs.readFileSync(job.file,'utf8'),job.before);
    applyVersions(plan);
    assert.deepEqual(verifyVersions(core),target);
    assert.equal(fs.readFileSync(backup,'utf8'),"export const APP_VERSION = '1.0.2';\r\n");
    set(backup,previous);
    assert.throws(()=>verifyVersions(core,{coreOnly:true}),/public\/backup\.js/);
    const repair=versionPlan(core,target);
    assert.deepEqual(repair.jobs.map(j=>j.relative),['public/backup.js']);
    applyVersions(repair);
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
