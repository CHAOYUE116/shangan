// 个人调试服务。忽略代理头，主机、实际监听端口和调用来源都必须匹配本机。
// 如需共享，请在受控环境另行部署带身份验证的服务，勿透传此端口。
import fs from 'node:fs';
import path from 'node:path';
import {timingSafeEqual} from 'node:crypto';

export const HOST='127.0.0.1';
export function serviceAccess(password) {
  if (password && (password.length<16 || !/^[!-~]+$/.test(password))) throw Error('SHANGAN_LOCAL_PASSWORD 需至少 16 个可打印 ASCII 字符，不能含空格');
  const basic=password ? Buffer.from('Basic '+Buffer.from('shangan:'+password).toString('base64')) : null;
  return function check(req) {
    const {host='',origin,referer,authorization='', 'sec-fetch-site':site}=req.headers;
    const port=req.socket.localPort;
    if(req.socket.remoteAddress!==HOST || !port)return 403;
    const suffix=port===80?'':':'+port;
    if(![HOST+suffix,'localhost'+suffix].includes(host.toLowerCase()))return 403;
    const expected='http://'+host.toLowerCase();
    if(origin!==undefined && origin!==expected)return 403;
    if(site!==undefined && !['none','same-origin'].includes(site))return 403;
    if(referer!==undefined) {
      try { if(new URL(referer).origin!==expected)return 403; } catch {return 403;}
    }
    if(basic){
      const provided=Buffer.from(authorization);
      if(provided.length!==basic.length || !timingSafeEqual(basic,provided))return 401;
    }
    return 200;
  };
}

export function localPath(target) {
  if(typeof target!=='string'||!target.startsWith('/')||target.startsWith('//')||target.includes('\\'))throw Error('无效路径');
  const url = new URL(target, 'http://localhost');
  const pathname=decodeURIComponent(url.pathname);
  if(/[\0-\x1f\\:]/.test(pathname) || pathname.split('/').some(s=>s && (s[0]==='.' || /[. ]$/.test(s))))throw Error('无效路径');
  return {url,pathname};
}

export function publicFile(dir,pathname){
  const root=fs.realpathSync(dir);
  const inside=file=>{
    const rel=path.relative(root,file);
    return !path.isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+path.sep);
  };
  let file=path.resolve(root,'.'+pathname);
  if(!inside(file))return null;
  if(fs.existsSync(file) && fs.statSync(file).isDirectory())file=path.join(file,'index.html');
  if(!fs.existsSync(file)) {
    if(path.extname(file))return null;
    file=path.join(root,'index.html');
  }
  const real=fs.realpathSync(file);
  if(!inside(real) || /\.(?:db(?:-(?:wal|shm|journal))?|sqlite3?|jks|keystore|log|bak)$/i.test(real) || !fs.statSync(real).isFile())return null;
  return real;
}

// 整个请求合并后只解码一次，避免中文落在 TCP 分片边界时被替换。按实际字节数限制分块上传。
export async function readText(req,limit=32*1024*1024){
  const tooLarge=()=>{
    req.resume();
    throw Object.assign(new Error('请求内容超过限制'),{status:413});
  };
  if(Number(req.headers['content-length'])>limit)tooLarge();
  const chunks=[];
  let size=0;
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    size+=chunk.length;
    if(size>limit)tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks,size).toString('utf8');
}
