// 使用本机 Android Build Tools 和 JDK 17。核对 APK 实际条目，避免混入旧前端、旧库或运行时文件。
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {assetPlan,syncAssets} from './asset-plan.mjs';
import {sha256} from './asset-files.mjs';
import {verifyVersions} from './project-version.mjs';

const win=process.platform==='win32';
const home=process.env.JAVA_HOME || (win && fs.existsSync('D:/dev/jdk17/bin/java.exe')?'D:/dev/jdk17':'');
const java=home ? path.join(home,'bin',win?'java.exe':'java') : 'java';
const read=name=>JSON.parse(fs.readFileSync(name,'utf8'));
const run=(program,args,input)=>execFileSync(program,args,{
  encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','pipe'],input,maxBuffer:8*1024*1024,
});
const android=root=>path.resolve(root,'../app-shangan/android');
function buildTools(root) {
  const properties=path.join(android(root),'local.properties');
  const local=fs.existsSync(properties) ? fs.readFileSync(properties,'utf8')
    .match(/^sdk\.dir\s*=\s*(.+)$/m)?.[1].trim().replace(/\\([\\: ])/g,'$1') : '';
  const sdk=process.env.ANDROID_SDK_ROOT || process.env.ANDROID_HOME || local || (win ? 'D:/dev/android':'');
  if(!sdk || !fs.existsSync(path.join(sdk,'build-tools')))throw Error('请设置 ANDROID_HOME');
  const dir=path.join(sdk,'build-tools');
  for(const name of fs.readdirSync(dir).filter(n=>/^\d+\.\d+\.\d+$/.test(n)).sort((a,b)=>b.localeCompare(a,'en',{numeric:true}))) {
    const aapt=path.join(dir,name,win?'aapt.exe':'aapt');
    const signer=path.join(dir,name,'lib','apksigner.jar');
    if(fs.existsSync(aapt) && fs.existsSync(signer))return {aapt,signer};
  }
  throw Error('需要含 aapt 与 apksigner 的 Android Build Tools');
}

export function apkPath(root,variant='prod',kind='release') {
  if(!['prod','lab'].includes(variant) || !['debug','release'].includes(kind)) throw Error('无效构建类型');
  return path.join(android(root),'app/build/outputs/apk',variant,kind,'app-'+variant+'-'+kind+'.apk');
}

export function inspectPackage(badging,version,variant,kind) {
  const id=badging.match(/^package: name='([^']+)'/m)?.[1];
  const code=Number(badging.match(/^package: .*?versionCode='(\d+)'/m)?.[1]);
  const name=badging.match(/^package: .*?versionName='([^']+)'/m)?.[1];
  const debug=/^application-debuggable\b/m.test(badging);
  if(id!==('com.kaogong.shangan'+(variant==='lab'?'.lab':'')) || code!==version.versionCode ||
      name!==version.version+(variant==='lab'?'-lab':'') || debug!==(kind==='debug')) throw Error('包名、版本或调试标记与预期不符');
  return {id,version:name,versionCode:code,debug};
}

export function expectedAssets(root) {
  const jobs=assetPlan(root);
  const stats=syncAssets(jobs,{check:true});
  const base=path.join(android(root),'app/src/main/assets');
  const list=new Map();
  for(const {dst} of jobs){
    const rel=path.relative(base,dst).replaceAll('\\','/');
    if(rel.startsWith('..') || path.isAbsolute(rel)) continue;
    list.set('assets/'+rel,sha256(dst));
  }
  const plugins=path.join(base,'capacitor.plugins.json');
  const expected=Object.keys(read(path.join(android(root),'../package.json')).dependencies)
    .filter(k=>k.startsWith('@capacitor/') && !['@capacitor/core','@capacitor/android'].includes(k)).sort();
  if(JSON.stringify(read(plugins).map(p=>p.pkg).sort())!==JSON.stringify(expected))throw Error('请重新同步 Capacitor 插件');
  list.set('assets/capacitor.plugins.json',sha256(plugins));
  const bridge=path.join(android(root),'../node_modules/@capacitor/android/capacitor/src/main/assets/native-bridge.js');
  if(!fs.existsSync(bridge))throw Error('请在 app-shangan 中按锁文件运行 npm ci');
  list.set('assets/native-bridge.js',sha256(bridge));
  const rows=[...list].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([file,hash])=>hash+'\t'+file).join('\n')+'\n';
  return {rows,count:list.size,targets:stats.total,sha256:createHash('sha256').update(rows).digest('hex'),
    questionBank:list.get('assets/tiku_app.db'),images:list.get('assets/images.db')};
}

// AGP 8.2 在正式包中额外生成两份 ART 文件。按变体核对编译输出，
// 不从待验 APK 反推摘要，也不放行整个 assets/dexopt 目录。
export function compiledProfiles(root,variant,kind) {
  apkPath(root,variant,kind);
  if(kind==='debug')return [];
  const dir=path.join(android(root),'app/build/intermediates');
  const items=[['binary_art_profile','baseline.prof'],['binary_art_profile_metadata','baseline.profm']];
  return items.map(([folder,file])=>{
    const source=path.join(dir,folder,variant+'Release',file);
    const stat=fs.lstatSync(source,{throwIfNoEntry:false});
    if(!stat?.isFile() || !stat.size)throw Error('缺少本次正式构建的 '+variant+'Release/'+file+'，请重新构建该变体');
    return {name:'assets/dexopt/'+file,sha256:sha256(source)};
  });
}

export function checkZip(file,rows) {
  const source=fileURLToPath(new URL('../VerifyApk.java',import.meta.url));
  const result=run(java,['-Xmx96m','-Dfile.encoding=UTF-8',source,path.resolve(file)],rows).trim();
  if(!/^\d+ \d+$/.test(result))throw Error('APK 校验没有返回结果');
  const [verified,bytes]=result.split(' ').map(Number);
  return {verified,bytes};
}

export function verifyApk(root,file,{variant='prod',kind='release',assets}={}) {
  apkPath(root,variant,kind);
  const current=verifyVersions(root);
  const {aapt,signer}=buildTools(root);
  file=path.resolve(file);
  const before=fs.statSync(file);
  const pkg=inspectPackage(run(aapt,['dump','badging',file]),current,variant,kind);
  const signed=run(java,['-Xmx256m','-jar',signer,'verify','--print-certs',file]);
  const signerSHA256=signed.match(/Signer #1 certificate SHA-256 digest:\s*([a-f0-9]{64})/i)?.[1];
  if(!signerSHA256 || (kind==='release' && /CN=Android Debug(?:,|$)/im.test(signed)))throw Error('签名类型或证书信息无效');
  const cert=process.env.SHANGAN_RELEASE_CERT_SHA256?.replaceAll(':','').toLowerCase();
  if(kind==='release' && cert && signerSHA256.toLowerCase()!==cert)throw Error('APK 证书指纹与指定的发布证书不符');
  const plan=assets || expectedAssets(root);
  const profiles=compiledProfiles(root,variant,kind);
  const rows=plan.rows+profiles.map(p=>p.sha256+'\t'+p.name+'\n').join('');
  const contents=checkZip(file,rows);
  const digest=sha256(file);
  const after=fs.statSync(file);
  if(before.size!==after.size || before.mtimeMs!==after.mtimeMs || contents.verified!==plan.count+profiles.length)throw Error('校验期间安装包发生变化');
  return {...pkg,variant,kind,signerSHA256,sha256:digest,size:after.size,assetsSHA256:plan.sha256,profiles,...contents};
}
