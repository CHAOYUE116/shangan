// 不联网。浏览器真实解码图片包，包含仅凭文件头检查不会发现的损坏图片。
import {chromium} from 'playwright-core';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {digest,raster} from './tools/lib/fetch-figure.mjs';
const root=path.dirname(fileURLToPath(import.meta.url));
const media=path.join(root,'public/next/app-assets/figures');
const opt=name=>process.argv.find(v=>v.startsWith('--'+name+'='))?.split('=').slice(1).join('=');
const browser=await chromium.launch(process.env.SHANGAN_BROWSER ? {executablePath:process.env.SHANGAN_BROWSER,headless:true}:{channel:'msedge',headless:true});
const page=await browser.newPage();
await page.context().setOffline(true);
const errors=[];
let all=0,bytes=0,batch=[],size=0;
async function drain(){
  if(!batch.length)return;
  const bad=await page.evaluate(async group=>{
    const failed=[];
    for(let i=0;i<group.length;i+=12){
      await Promise.all(group.slice(i,i+12).map(async ([name,data])=>{
        try{
          const text=atob(data);
          const raw=new Uint8Array(text.length);
          for(let j=0;j<text.length;j++)raw[j]=text.charCodeAt(j);
          const pic=await createImageBitmap(new Blob([raw]));
          if(!pic.width || !pic.height)failed.push(name);
          pic.close();
        }catch{failed.push(name);}
      }));
    }
    return failed;
  },batch);
  errors.push(...bad);batch=[];size=0;
}
async function check(name,buf) {
  all++;bytes+=buf.length;
  if(!raster(buf)){errors.push(name);return;}
  batch.push([name,buf.toString('base64')]);size+=buf.length;
  if(batch.length>=320||size>=1.5*1024*1024)await drain();
  if(all%20000===0)console.log('解码',all,'异常',errors.length);
}
try{
  if(!process.argv.includes('--extra-only')){
    const db=new DatabaseSync(path.join(root,'app-assets/images.db'),{readOnly:true});
    db.exec('PRAGMA query_only=ON');
    for(const r of db.prepare('SELECT key,blob FROM images').iterate())await check(r.key,Buffer.from(r.blob||[]));
    db.close();
    await drain();
    console.log('图片库',all,bytes);
  }
  if(!process.argv.includes('--db-only')){
    const index=JSON.parse(fs.readFileSync(path.join(root,'public/next/image-index.json'),'utf8'));
    const list=[...new Set(Object.values(index.files))];
    for(const filename of list) {
      if(!/^[a-f0-9]{64}\.(png|jpg|gif|webp)$/.test(filename))throw Error('图片路径无效');
      const buf=fs.readFileSync(path.join(media,filename));
      if(digest(buf)+'.'+raster(buf)!==filename)throw Error('散列或格式不符');
      await check(filename,buf);
    }
    await drain();
    console.log('补充图片',list.length);
  }
  console.log({all,bytes,invalid:errors.length});
  if(opt('report'))fs.writeFileSync(opt('report'),JSON.stringify({all,bytes,errors}));
  if(errors.length)process.exitCode=1;
}finally{await browser.close()}
