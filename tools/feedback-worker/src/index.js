// 只接受写入，不提供通过 URL 读取内容的接口。运维人员通过具备权限的 KV 控制台处理。
import {minimal} from '../../../public/lib/feedback.js';

const ttl=30*24*3600;
export default {
  async fetch(req,env) {
    const origin=req.headers.get('origin');
    const local=env.ALLOW_ORIGIN || 'https://localhost';
    const json=(status,ok=false)=>new Response(JSON.stringify({ok}),{status,headers:{
      'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
      'Access-Control-Allow-Origin':local,'Access-Control-Allow-Methods':'POST, OPTIONS',
      'Access-Control-Allow-Headers':'Content-Type','Vary':'Origin',
    }});
    const url=new URL(req.url);
    if(url.pathname==='/health' && req.method==='GET')return json(env.FEEDBACK?200:503,!!env.FEEDBACK);
    if(url.protocol!=='https:'||url.pathname!=='/report'||url.search)return json(404);
    if(local==='*'||(origin && origin!==local))return json(403);
    if(req.method==='OPTIONS')return json(200,true);
    if(req.method!=='POST')return json(405);
    if(!env.FEEDBACK?.put)return json(503);
    if(!/^application\/json(?:;|$)/i.test(req.headers.get('content-type')||''))return json(415);
    const limit=8192;
    if(Number(req.headers.get('content-length'))>limit)return json(413);
    if(!req.body)return json(400);
    let item;
    try{
      const reader=req.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
      let bytes=0,text='';
      while(true){
        const next=await reader.read();
        if(next.done)break;
        bytes+=next.value.byteLength;
        if(bytes>limit){await reader.cancel();return json(413);}
        text+=decoder.decode(next.value,{stream:true});
      }
      const input=JSON.parse(text+decoder.decode());
      if(Object.keys(input).some(k=>!['questionId','paperId','reasons','note','expect'].includes(k)))return json(400);
      item=minimal(input,true);
    } catch {return json(400);}
    try{
      await env.FEEDBACK.put('report-'+crypto.randomUUID(),JSON.stringify({...item,received:new Date().toISOString()}),{expirationTtl:ttl});
      return json(201,true);
    }catch{return json(503);}
  }
};
