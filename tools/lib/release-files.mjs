import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {compareVersion,validateManifest} from './release-manifest.mjs';
import {verifyApk} from './apk-audit.mjs';
import {sha256} from './asset-files.mjs';

export const repo='CHAOYUE116/shangan';
export function validTag(tag){
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(tag || '') || tag.includes('..'))throw Error('需要有效的发布标签');
  return tag;
}
export const downloadBase=tag=>'https://github.com/'+repo+'/releases/download/'+validTag(tag)+'/';
export function readManifest(file){
  return validateManifest(JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')));
}
export function atomicText(file,text,before){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const tmp=file+'.'+randomUUID()+'.tmp';
  try{
    fs.writeFileSync(tmp,text,{flag:'wx'});
    if(before!==undefined && (fs.existsSync(file)?fs.readFileSync(file,'utf8'):null)!==before)throw Error('检测到并发修改 '+file);
    fs.renameSync(tmp,file);
  }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
}
export function withApplication(manifest,apk,tag,note){
  const m=structuredClone(validateManifest(manifest));
  const {version,versionCode,sha256:hash,size}=apk;
  if(apk.variant!=='prod' || apk.kind!=='release' || apk.debug || apk.id!=='com.kaogong.shangan')
    throw Error('仅允许已核对的 prod 正式包');
  if(m.app && (m.app.versionCode>versionCode || compareVersion(m.app.version,version)>0 ||
    m.app.versionCode===versionCode && (m.app.version!==version || m.app.sha256!==hash)))
    throw Error('已有版本的安装包不同，必须递增 versionCode');
  const name='shangan-'+version+'-release.apk',url=downloadBase(tag)+name;
  m.app={version,versionCode,code:versionCode,sha256:hash,size,name,url,
    sources:[{name:'gh-proxy',url:'https://gh-proxy.com/'+url},{name:'github',url}],
    note:note || (m.app?.sha256===hash && m.app?.note) || '上岸 '+version};
  m.note=m.app.note;
  m.publishedAt=new Date().toISOString();
  return validateManifest(m);
}

// 只允许上传清单列出的文件，先验完整个批次。清单必须最后成功，避免指向尚未上传的文件。
export function releaseFiles(root,dir,names,tag,{verify=verifyApk}={}){
  const base=downloadBase(tag);
  if(!names.length || new Set(names).size!==names.length)throw Error('需要明确且无重复的资产清单');
  const manifestFile=path.resolve(dir,'manifest.json');
  const m=readManifest(manifestFile);
  const entries=[m.tiku.full,...m.tiku.delta,m.images,m.app].filter(Boolean);
  const plan=[];
  for(const name of names){
    if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name) || name.includes('..'))throw Error('文件名不合法');
    const file=path.resolve(dir,name);
    if(!fs.lstatSync(file).isFile())throw Error('资产不是普通文件 '+name);
    const size=fs.statSync(file).size;
    const hash=sha256(file);
    if(name!=='manifest.json'){
      const record=entries.find(r=>r.name===name && [r.url,...(r.sources||[]).map(s=>s.url)].includes(base+name));
      if(!record || size!==record.size || hash!==(record.gz?record.gzSha256:record.sha256))throw Error('标签、大小或摘要与发布清单不符 '+name);
      if(record===m.app){
        const apk=verify(root,file);
        if(apk.version!==m.app.version || apk.versionCode!==m.app.versionCode || apk.sha256!==hash)
          throw Error('实际安装包与发布清单不符');
      }
    }
    plan.push({file,name,size,hash});
  }
  return plan.sort((a,b)=>Number(a.name==='manifest.json')-Number(b.name==='manifest.json'));
}

// 所有压缩包回读完毕后才替换本地发布目录，清单最后切换。只回滚本次写入。
export function commitArchives(dir,entries,replace=fs.renameSync){
  const done=[];
  try{
    for(const {name,temp,hash} of entries){
      if(path.dirname(temp)!==dir || !['images.db.gz','tiku_app.db.gz','manifest.json'].includes(name))throw Error('无效的打包目标');
      const file=path.join(dir,name);
      if(!fs.lstatSync(temp).isFile() || sha256(temp)!==hash)throw Error('候选文件已变化 '+name);
      const old=fs.existsSync(file)?file+'.'+randomUUID()+'.previous':null;
      if(old){
        if(!fs.lstatSync(file).isFile())throw Error('目标必须是普通文件 '+name);
        replace(file,old);
      }
      const job={file,old,hash,installed:false};
      done.push(job);
      replace(temp,file);
      job.installed=true;
    }
  }catch(error){
    const keep=[];
    for(const job of done.reverse()){
      try{
        if(job.installed && fs.existsSync(job.file)){
          if(sha256(job.file)!==job.hash)throw Error('目标已变化');
          fs.unlinkSync(job.file);
        }
        if(job.old){
          if(fs.existsSync(job.file))throw Error('目标已变化');
          fs.renameSync(job.old,job.file);
        }
      }catch{keep.push(job.old||job.file);}
    }
    if(keep.length)throw new Error('目标正被使用，请保留并核对 '+keep.join('、'),{cause:error});
    throw error;
  }
  for(const job of done)if(job.old)fs.unlinkSync(job.old);
}
