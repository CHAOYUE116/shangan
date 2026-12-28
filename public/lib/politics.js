// 打包、日常更新和 App 共用同一份校验规则。按文章编号合并，旧快照不能抹掉已有练习。
const text=value=>typeof value==='string'&&!!value.trim();
export function validatePolitics(data,{strict=false}={}){
  if(!data || !Array.isArray(data.items) || !data.items.length ||
      data.items.length>2000 || (data.count!=null&&data.count!==data.items.length))throw Error('时政条数无效');
  const unique=new Set();
  for(const row of data.items){
    const id=String(row?.id||'');
    if(!/^\d{1,19}$/.test(id) || unique.has(id))throw Error('时政编号缺失或重复');
    unique.add(id);
    if(!text(row.title) || !text(row.text) || row.text.length>100000)throw Error('时政正文缺失或超出限制');
    if(strict && (row.text.length<300 || /最新评论|打卡|下载粉笔App|用户[0-9A-Za-z]{4,}/.test(row.text)))throw Error('时政正文过短或夹带评论');
    if(!/^\d{4}-\d{2}-\d{2}$/.test(row.date) || !Number.isFinite(Date.parse(row.date)) ||
      new Date(row.date).toISOString().slice(0,10)!==row.date)throw Error('时政日期无效');
    if(row.practice!=null&&!Array.isArray(row.practice))throw Error('时政练习格式无效');
    const numbers=new Set();
    for(const q of row.practice||[]){
      if(!q||!text(q.stem)||!Array.isArray(q.options)||q.options.length<2 || q.options.length>8||!q.options.every(text)||
          !/^[A-H]$/.test(q.answer)||typeof q.answer!=='string'||q.answer.charCodeAt(0)-65>=q.options.length)throw Error('时政选项或答案异常');
      if(q.no!=null){
        if(!/^\d{1,4}$/.test(String(q.no))||numbers.has(String(q.no)))throw Error('时政练习编号异常');
        numbers.add(String(q.no));
      }
    }
  }
  return data;
}
export function mergePolitics(...sets) {
  const sources=sets.filter(Boolean).map(data=>validatePolitics(data)).sort((a,b)=>(Date.parse(a.updatedAt)||0)-(Date.parse(b.updatedAt)||0));
  if(!sources.length)throw Error('时政数据未就绪');
  const map=new Map();
  for(const data of sources)for(const x of data.items){
    const key=String(x.id);
    const before=map.get(key);
    if(!before?.practice?.length || x.practice?.length)map.set(key,x);
  }
  const items=[...map.values()].sort((a,b)=>b.date.localeCompare(a.date)||String(b.id).localeCompare(String(a.id)));
  return {...sources[sources.length-1],schema:2,count:items.length,items};
}
