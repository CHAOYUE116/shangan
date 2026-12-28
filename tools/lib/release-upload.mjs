import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {repo,validTag} from './release-files.mjs';
import {sha256} from './asset-files.mjs';

// curl 从标准输入接收认证信息。令牌不能出现在进程命令行或失败日志中。
export function githubTransport(token,proxy){
  if(!token || !/^[A-Za-z0-9_.-]+$/.test(token))throw Error('请设置 GH_TOKEN');
  return (method,endpoint,{body,file,allow404=false}={})=>{
    if((endpoint!=='' && !endpoint.startsWith('/')) || endpoint.includes('..'))throw Error('无效 API 地址');
    const win=process.platform==='win32';
    const domain=file?'uploads.github.com':'api.github.com';
    const args=['-q','--silent','--show-error','--config','-','--connect-timeout','20','--max-time',file?'1800':'120',
      '--write-out','\n%{http_code}','-X',method,'-H','Accept: application/vnd.github+json',
      'https://'+domain+'/repos/'+repo+'/releases'+endpoint];
    if(win)args.push('--ssl-no-revoke');
    if(proxy)args.push('--proxy',proxy);
    let config='header = '+JSON.stringify('Authorization: Bearer '+token)+'\n';
    if(file)args.push('--upload-file',file,'-H','Content-Type: application/octet-stream');
    if(body){
      args.push('-H','Content-Type: application/json');
      config+='data-binary = '+JSON.stringify(JSON.stringify(body))+'\n';
    }
    const r=spawnSync(win?'curl.exe':'curl',args,{encoding:'utf8',windowsHide:true,input:config,maxBuffer:16*1024*1024});
    if(r.status!==0)throw Error('发布请求失败，请检查网络和 GitHub 代理设置');
    const raw=r.stdout.trimEnd(),pos=raw.lastIndexOf('\n');
    const status=Number(raw.slice(pos+1)),value=raw.slice(0,pos).trim();
    if(allow404 && status===404)return null;
    if(!(status>=200 && status<300))throw Error('GitHub 返回 HTTP '+status+'，已停止发布');
    if(!value)return null;
    try{return JSON.parse(value);}catch{throw Error('无法识别 GitHub 返回的结果');}
  };
}

const validAsset=(a,row)=>a?.state==='uploaded' && a.size===row.size &&
  a.digest==='sha256:'+row.hash && Number.isSafeInteger(a.id);

// 发布清单放在最后。重传同名文件时先以临时名上传并校验摘要，切换失败恢复旧文件名。
export function uploadRelease({tag,name,body,files,prune=false},request){
  validTag(tag);
  if(prune && !files.some(row=>row.name.endsWith('.apk')))throw Error('未上传 APK，不能清理');
  let release=request('GET','/tags/'+encodeURIComponent(tag),{allow404:true});
  if(!release)release=request('POST','',{body:{tag_name:tag,name:name||tag,body:body||'',draft:false,prerelease:false}});
  const id=release?.id;
  if(!Number.isSafeInteger(id) || release.tag_name!==tag)throw Error('无法确认发布目标');
  const existing=new Map();
  for(let page=1;;page++){
    const list=request('GET','/'+id+'/assets?per_page=100&page='+page);
    if(!Array.isArray(list))throw Error('无法确认历史资产');
    for(const a of list)existing.set(a.name,a);
    if(list.length<100)break;
  }
  const rename=(asset,next)=>{
    const result=request('PATCH','/assets/'+asset.id,{body:{name:next}});
    if(result?.id!==asset.id || result?.name!==next)throw Error('无法确认资产改名结果');
  };
  for(const row of files){
    if(sha256(row.file)!==row.hash)throw Error('上传前文件被修改 '+row.name);
    const prior=existing.get(row.name);
    if(validAsset(prior,row)){console.log('远端内容一致',row.name);continue;}
    const hint=randomUUID();
    const target=prior?'next-'+hint+'-'+row.name:row.name;
    const fresh=request('POST','/'+id+'/assets?name='+encodeURIComponent(target),{file:row.file});
    if(!validAsset(fresh,row) || fresh.name!==target)throw Error('上传结果与本地文件不一致，保留已有资产 '+row.name);
    if(prior){
      rename(prior,'previous-'+hint+'-'+row.name);
      try{rename(fresh,row.name);}
      catch(error){
        try{rename(prior,row.name);}catch{throw new Error('请检查 GitHub 临时资产 '+hint+'，旧资源仍然保留',{cause:error});}
        throw error;
      }
      request('DELETE','/assets/'+prior.id);
    }
    console.log('已验证上传',row.name,row.size);
  }
  if(body || name){
    const update={};
    if(body)update.body=body;
    if(name)update.name=name;
    if(request('PATCH','/'+id,{body:update})?.id!==id)throw Error('更新发布说明失败');
  }
  if(prune){
    const keep=new Set(files.map(f=>f.name));
    for(const old of existing.values())if(!keep.has(old.name) && /^(?:shangan-[\d.]+|app(?:-prod)?)-release\.apk$/.test(old.name))
      request('DELETE','/assets/'+old.id);
  }
  return id;
}
