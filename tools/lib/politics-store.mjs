import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {validatePolitics,mergePolitics} from '../../public/lib/politics.js';

export function savePolitics(target,candidate){
  const prior=fs.existsSync(target)?JSON.parse(fs.readFileSync(target,'utf8')):null;
  const data=mergePolitics(prior,validatePolitics(candidate,{strict:true}));
  validatePolitics(data,{strict:true});
  if(data.items.length<6)throw Error('有效时政不足六篇');
  if(prior && JSON.stringify(prior.items)===JSON.stringify(data.items))return false;
  fs.mkdirSync(path.dirname(target),{recursive:true});
  const staging=target+'.'+randomUUID()+'.tmp';
  try{
    fs.writeFileSync(staging,JSON.stringify(data,null,1)+'\n',{flag:'wx'});
    validatePolitics(JSON.parse(fs.readFileSync(staging,'utf8')),{strict:true});
    fs.renameSync(staging,target);
  }finally{
    if(fs.existsSync(staging))fs.unlinkSync(staging);
  }
  return true;
}
