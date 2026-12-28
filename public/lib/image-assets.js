// 只认题库中已有的公式键和图片文件名。网络地址、缓存与构建清单共用一个规范。
const filename=/^[a-f0-9]{9,40}\.(?:png|jpe?g|gif|webp|jfif)$/i;
const allowed=new Set(['fb.fenbike.cn','fb.fbstatic.cn']);
export function pictureReference(source) {
  const raw=String(source||'').trim().replace(/&amp;/g,'&');
  if (!raw || raw.length>2048 || /[\\\s<>]/.test(raw)) return null;
  const bare=raw.split('?')[0];
  if (!filename.test(bare) && !/^(?:https?:)?\/\//i.test(raw)) return null;
  let url;
  try{url=new URL(raw,'https://fb.fenbike.cn/api/tarzan/images/');}catch{return null;}
  if(!['http:','https:'].includes(url.protocol) || !allowed.has(url.hostname) || url.username || url.password || url.port || url.hash)return null;
  url.protocol='https:';
  if(url.pathname==='/api/planet/accessories/formulas'){
    const id=url.searchParams.get('latex');
    if(!id || !/^[a-zA-Z0-9_-]{1,1024}$/.test(id))return null;
    url.search='?latex='+id;
    return {name:'f:'+id,id,href:url.href,kind:'formula'};
  }
  const id=url.pathname.split('/').pop();
  if(!filename.test(id) || url.pathname!=='/api/tarzan/images/'+id) return null;
  for(const [k,v] of url.searchParams) if(!['width','height'].includes(k) || !/^\d{1,5}$/.test(v)) return null;
  return {name:'i:'+id,id,href:url.href,kind:'image'};
}
export function assetPath(name,index) {
  const tag=index?.files?.[name];
  return /^[a-f0-9]{64}\.(?:jpg|png|gif|webp)$/.test(tag||'') ? './app-assets/figures/'+tag : null;
}

// 按最近使用顺序淘汰。限制项数和总字符数，避免长时间练习后持续保留数百 MB 的 data URL。
export function createImageResolver(index={},nativeImages) {
  const cache=new Map();
  let size=0;
  function dataURL(key) {
    if(cache.has(key)){
      const value=cache.get(key);
      cache.delete(key);cache.set(key,value);
      return value;
    }
    const rec=nativeImages.formula(key);
    if(!rec?.blob?.length || !/^image\/(png|gif|jpe?g|webp)$/i.test(rec.mime||''))return '';
    let bin='';
    for(let i=0;i<rec.blob.length;i+=32768)bin+=String.fromCharCode(...rec.blob.subarray(i,i+32768));
    const result='data:'+rec.mime+';base64,'+btoa(bin);
    cache.set(key,result);size+=result.length;
    while(cache.size>128||size>8*1024*1024) {
      const oldest=cache.keys().next().value;
      size-=cache.get(oldest).length;cache.delete(oldest);
    }
    return result;
  }
  function unavailable(img){
    const message=document.createElement('span');
    message.className='img-placeholder';
    message.textContent='图片暂不可用';
    message.setAttribute('role','img');
    img.replaceWith(message);
  }
  function resolve(img,fromMarkup=false) {
    const src=img.getAttribute('src')||'';
    if(/^data:image\/(png|gif|jpe?g|webp);base64,/i.test(src))return;
    if(index.symbols?.[src]==='≈') {img.replaceWith(document.createTextNode('≈'));return;}
    const ref=pictureReference(src);
    if(!ref) {
      if(fromMarkup && !/^\/formula\/[a-zA-Z0-9_-]+$/.test(src) &&
         !/^\.\/app-assets\/figures\/[a-f0-9]{64}\.(png|jpg|gif|webp)$/.test(src)) unavailable(img);
      return;
    }
    const local=assetPath(ref.name,index);
    const key=index.alias?.[ref.name]||(ref.kind==='formula'?ref.id:null);
    let url=local;
    if(!url && key) {
      if(nativeImages) {
        try{url=dataURL(key);}catch{url='';}
      } else url='/formula/'+encodeURIComponent(key);
    }
    if (!url && ref.kind==='image' && !nativeImages)url='/tarzan-img/'+ref.id;
    if(!url){unavailable(img);return;}
    img.dataset.questionImage='1';
    img.setAttribute('src',url);
  }
  return {resolve,unavailable,usage:()=>({entries:cache.size,chars:size})};
}

// 在惰性模板内按题库的实际排版重建属性。题面不能创建导航、表单提交、原生操作按钮或任意网络请求。
const tags=new Set('p div br span b strong i em u s sub sup mark ul ol li h1 h2 h3 h4 h5 h6 img input table thead tbody tfoot tr th td blockquote pre code hr'.split(' '));
const blocked='script,style,template,svg,math,iframe,object,embed,link,meta,base,audio,video,source,track,noscript,canvas,textarea,button,select';
export function questionHtml(value,resolver){
  const template=document.createElement('template');
  template.innerHTML=String(value||'');
  const body=template.content;
  for(const item of body.querySelectorAll(blocked))item.remove();
  for(const el of [...body.querySelectorAll('*')].reverse()){
    const tag=el.localName;
    if(el.namespaceURI!=='http://www.w3.org/1999/xhtml'){el.remove();continue;}
    if(!tags.has(tag)){el.replaceWith(...el.childNodes);continue;}
    const keep=[];
    for(const name of ['width','height','rowspan','colspan','size','start']){
      const v=el.getAttribute(name);
      if(v && /^\d{1,4}$/.test(v))keep.push([name,v]);
    }
    const align=el.getAttribute('align');
    if(/^(left|center|right|justify)$/.test(align||''))keep.push(['align',align]);
    if(el.classList.contains('ud'))keep.push(['class','ud']);
    if(tag==='input'){
      keep.push(['type','text'],['maxlength','500'],['autocomplete','off'],['placeholder',(el.getAttribute('placeholder')||'').slice(0,128)]);
    }
    if(tag==='img'){
      keep.push(['src',el.getAttribute('src')||el.getAttribute('_src')||''],['alt',el.getAttribute('alt')||'题目图片']);
    }
    const style=el.style;
    const layout=[];
    for(const name of ['width','height','color','background-color','text-align','vertical-align']){
      const v=style.getPropertyValue(name);
      if(v && /^(?:\d{1,4}(?:\.\d+)?(?:px|em|rem|%)?|rgba?\([0-9., %]+\)|#[0-9a-f]{3,8}|[a-z-]{1,20})$/i.test(v))layout.push([name,v]);
    }
    for(const a of [...el.attributes])el.removeAttributeNode(a);
    for(const [name,v] of keep)el.setAttribute(name,v);
    for(const [name,v] of layout)el.style.setProperty(name,v);
    if(tag==='img')resolver.resolve(el,true);
  }
  return template.innerHTML;
}
