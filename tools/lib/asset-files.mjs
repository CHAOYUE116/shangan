import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

// 数据库接近 1 GB。同步和检查均按固定大小分段读取。
export function sha256(file){
  const hash=createHash('sha256');
  const buffer=Buffer.allocUnsafe(1024*1024),fd=fs.openSync(file,'r');
  try{let n;while((n=fs.readSync(fd,buffer,0,buffer.length,null)))hash.update(buffer.subarray(0,n));}
  finally{fs.closeSync(fd);}
  return hash.digest('hex');
}
export function checkSnapshot(file){
  for(const suffix of ['-wal','-journal']){
    if(fs.existsSync(file+suffix)&&fs.statSync(file+suffix).size>0)throw Error('存在尚未合并的事务日志，请先导出静态题库 '+file);
  }
}
export function atomicCopy(src,dst,expected){
  const tmp=dst+'.'+randomUUID()+'.tmp';
  fs.mkdirSync(path.dirname(dst),{recursive:true});
  try{
    fs.copyFileSync(src,tmp,fs.constants.COPYFILE_EXCL);
    if(sha256(tmp)!==expected)throw Error('文件复制校验失败 '+dst);
    fs.renameSync(tmp,dst);
  }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
}
