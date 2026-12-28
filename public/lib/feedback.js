// 收件地址随应用打包，不能被在线配置或旧版缓存静默改写。
// 部署带访问控制的私有 Worker 后，维护者可填入固定的 HTTPS /report 地址再打包。
import {serviceUrl} from './endpoints.js';
export const INBOX='';
export const TOPIC='shangan-fb-9d41k7';
export const REASONS=Object.freeze({
  material:'材料缺失',image:'图片缺失或打不开',option:'选项缺失或错位',answer:'答案错误',
  analysis:'解析错误',category:'分类不对',typo:'题干错别字',dup:'重复题',stale:'题目过时',other:'其他',
});
const digits=v=>/^[1-9]\d{0,15}$/.test(String(v))?String(v):'';
const line=(value,n)=>typeof value==='string'?value.trim().slice(0,n):'';
export function minimal(input,details=false){
  const questionId=digits(input?.questionId);
  if(!questionId)throw Error('此题没有可供反馈的公共题号');
  const paperId=digits(input.paperId);
  const reasons=Array.isArray(input.reasons)?[...new Set(input.reasons.filter(v=>
    typeof v==='string' && Object.prototype.hasOwnProperty.call(REASONS,v)))]:[];
  const item={questionId,...(paperId?{paperId}:{}),reasons};
  if(details){
    const note=line(input.note,500),expect=line(input.expect,60);
    if(note)item.note=note;
    if(expect)item.expect=expect;
  }
  return item;
}
export function describe(item){
  return ['题号 '+item.questionId,item.paperId?'卷号 '+item.paperId:'',
    '问题 '+(item.reasons.map(k=>REASONS[k]).join('、')||'未指定'),
    item.expect?'建议 '+item.expect:'',item.note?'说明 '+item.note:''].filter(Boolean).join('\n');
}

export function prepare(input,inbox=INBOX){
  const item=minimal(input,!!inbox);
  if(inbox){
    const target=serviceUrl(inbox);
    if(!target || target.pathname!=='/report' || target.hostname==='ntfy.sh')throw Error('私有纠错接收端配置有误');
    return {private:true,url:target.href,target:target.host,item,body:item};
  }
  return {private:false,url:'https://ntfy.sh',target:'ntfy.sh / '+TOPIC,item,
    body:{topic:TOPIC,title:'纠错 '+item.questionId,message:JSON.stringify(item)}};
}
export async function submit(plan,nativeHttp){
  let result;
  const headers={'Content-Type':'application/json'};
  if(nativeHttp?.request){
    const r=await nativeHttp.request({url:plan.url,method:'POST',headers,data:plan.body,
      disableRedirects:true,connectTimeout:6000,readTimeout:12000});
    if(r.status<200 || r.status>=300)throw Error('接收端未确认');
    result=typeof r.data==='string'?JSON.parse(r.data):r.data;
  }else{
    const timer=new AbortController(),id=setTimeout(()=>timer.abort(),12000);
    try{
      const r=await fetch(plan.url,{method:'POST',headers,body:JSON.stringify(plan.body),
        signal:timer.signal,redirect:'error',credentials:'omit',referrerPolicy:'no-referrer'});
      if(!r.ok)throw Error('接收端未确认');
      result=await r.json();
    }finally{clearTimeout(id);}
  }
  if(plan.private ? result?.ok!==true : !(result?.id&&result.topic===TOPIC))throw Error('接收端未确认');
}

// 草稿保留旧存储键。读取不写回，取消、编辑和提交前都检查原记录，避免误删相邻草稿。
export function drafts(storage){
  const key='sg_fb_q';
  function read(){
    const rows=JSON.parse(storage.getItem(key)||'[]');
    if(!Array.isArray(rows))throw Error('草稿格式异常，保留原数据');
    return rows;
  }
  function change(ref,next){
    const rows=read();
    if(ref){
      if(!Number.isInteger(ref.index)||ref.index<0||ref.index>=rows.length||
          JSON.stringify(rows[ref.index])!==ref.original)throw Error('草稿已变化，请重新打开');
      if(next)rows[ref.index]=next;
      else rows.splice(ref.index,1);
    }else if(next){
      if(rows.length>=50)throw Error('已有 50 条草稿，请先处理一条');
      rows.push(next);
    }
    storage.setItem(key,JSON.stringify(rows));
  }
  return {
    list:()=>read().map((row,index)=>({index,original:JSON.stringify(row),row})),
    save:(ref,item)=>change(ref,minimal(item,true)),
    remove:ref=>{if(ref)change(ref,null);},
  };
}
