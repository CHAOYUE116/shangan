// 带凭据的请求必须使用用户选择的服务地址。HTTP 仅供本机开发，App 仍遵循平台网络策略。
const localNames=new Set(['localhost','127.0.0.1','[::1]']);
export function serviceUrl(raw,{allowLocal=false,query=false}={}) {
  const value=String(raw||'').trim();
  if(!/^https?:\/\/[^/]/i.test(value) || /[\\\s]/.test(value) || value.length>2048) return null;
  try {
    const url=new URL(value);
    if(url.username||url.password||url.hash||(!query&&url.search))return null;
    if(url.protocol!=='https:' && !(allowLocal&&url.protocol==='http:'&&localNames.has(url.hostname)))return null;
    return url;
  }catch{return null;}
}
export const aiUrl=value=>serviceUrl(value,{allowLocal:true});
export const urlMessage='请填写 HTTPS 服务地址，勿在地址里附带账号、密钥或查询参数';
export function validateAgent(current,fields){
  if(!fields || typeof fields!=='object' || Array.isArray(fields))return '配置格式无效';
  const old=aiUrl(current.base_url);
  const next=fields.base_url===undefined?old:aiUrl(fields.base_url);
  const key=String(fields.api_key||'').trim();
  const entered=key && key!=='sk-****' && key!=='****';
  if(!next && (entered || fields.base_url || current.api_key))return urlMessage;
  if(current.api_key && next && next.origin!==old?.origin && !entered)return '更换服务地址后请重新填写对应的 API Key，原密钥不会转发';
  return '';
}

// 识图模型不能借用其他主机的密钥。
export function visionAgent(image,text={}){
  if(image?.api_key && image.base_url)return image;
  if(!image?.base_url || aiUrl(image.base_url)?.origin===aiUrl(text.base_url)?.origin){
    return {...text,model:image?.model||text.model};
  }
  return {};
}
