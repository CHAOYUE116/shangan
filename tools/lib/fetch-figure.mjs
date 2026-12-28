import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pictureReference} from '../../public/lib/image-assets.js';
const maxBytes=5*1024*1024;
export const digest=data=>createHash('sha256').update(data).digest('hex');
export function raster(bytes) {
  if(!bytes || bytes.length<20 || bytes.length>maxBytes)return '';
  const start=bytes.subarray(0,12).toString('hex');
  if(start.startsWith('89504e470d0a1a0a'))return 'png';
  if(start.startsWith('ffd8ff'))return 'jpg';
  if(/^47494638(37|39)61/.test(start))return 'gif';
  if(/^52494646.{8}57454250/.test(start))return 'webp';
  return '';
}
export async function fetchFigure(href,folder) {
  const ref=pictureReference(href);
  if(!ref || ref.href!==href)throw Error('地址不在图片白名单中');
  const file=path.join(folder,digest(ref.name)+'.img');
  if(fs.existsSync(file)&&raster(fs.readFileSync(file)))return 'cached';
  const response=await fetch(href,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{Accept:'image/png,image/jpeg,image/gif,image/webp'}});
  if(!response.ok || !/^image\/(png|jpeg|jpg|gif|webp)\b/i.test(response.headers.get('content-type')||'') || Number(response.headers.get('content-length'))>maxBytes){
    await response.body?.cancel();
    return 'HTTP-'+response.status;
  }
  let size=0;
  const chunks=[];
  for await (const chunk of response.body){
    size+=chunk.byteLength;
    if(size>maxBytes)throw Error('超过图片大小限制');
    chunks.push(chunk);
  }
  const bytes=Buffer.concat(chunks);
  if(!raster(bytes))return 'invalid';
  fs.writeFileSync(file,bytes,{flag:'wx'});
  return 'ok';
}
export async function downloadMissing(list,folder) {
  fs.mkdirSync(folder,{recursive:true});
  let next=0,done=0,stop=false,fails=0;
  const results={};
  // 最多 3 路，不带 Cookie，不跟随跳转。遇到限流、禁止访问或连续故障立刻暂停。
  async function worker(){
    while(!stop && next<list.length){
      const href=list[next++];
      let result;
      try{result=await fetchFigure(href,folder);}
      catch(e){result=e.cause?.code||e.name||'error';}
      results[result]=(results[result]||0)+1;
      done++;
      if(result==='ok' || result==='cached')fails=0;else fails++;
      if(['HTTP-403','HTTP-429','HTTP-401'].includes(result) || fails>=10)stop=true;
      if(done%200===0)console.log(done,results);
      if(result!=='cached')await new Promise(resolve=>setTimeout(resolve,250));
    }
  }
  await Promise.all([worker(),worker(),worker()]);
  console.log({planned:list.length,done,results,stop});
  if(stop)process.exitCode=1;
}
