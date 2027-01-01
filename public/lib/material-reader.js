// 引用中的 ID 不是材料序号。只在呈现层移除内部标记，不改题库、指纹、作答和题号。
const ref = /\[materialid\]/i;
const refs = /\[materialid\]\s*\d+\s*\[\/materialid\](?:(?:\s|<\/?(?:b|strong|span|em)\b[^>]*>|(?:给定)?(?:材料|资料)|[-–—~～至到、和及与，,])*\[materialid\]\s*\d+\s*\[\/materialid\])*/gi;
function displayText(value) {
  const s=String(value??'');
  if (!ref.test(s)) return s;
  // 相邻标记的分隔符可能被富文本标签包住。搜索和回顾接口还会在标记中间截断。
  return s.replace(refs,(_,offset,str)=>{
    const left=str.slice(Math.max(0,offset-60),offset).replace(/<[^>]*>/g,'').trim();
    return /(?:材料|资料|信息|案例|文本|内容|背景|图表|原文)[“"「『]?$/u.test(left) ? '' : '所给材料';
  }).replace(/\[materialid\]\s*\d*(?:\[\/?[a-z]*)?$/i,'')
    .replace(/(材料|资料)（\1）/g,'$1')
    .replace(/[“「『][”」』]/g,'');
}
function hasReference(q) { return ref.test(q?.contentHtml)||ref.test(q?.content); }

function createMaterialReader({esc,safeHtml,api}) {
  const cache=new Map(), pending=new WeakSet();
  // 一份原卷可以供多道题共用。只缓存有界的已解析结果，不把临时请求失败当作永久缺失。
  async function paperBlocks(id) {
    if (!Number.isSafeInteger(id) || id<=0) return [];
    if (cache.has(id)) return cache.get(id);
    const rows=await api('/api/materials?paperId='+id);
    if (!Array.isArray(rows)) throw Error('试卷材料格式异常');
    const valid=rows.filter(r=>typeof r?.text==='string'&&r.text.trim());
    cache.set(id,valid);
    if (cache.size>12) cache.delete(cache.keys().next().value);
    return valid;
  }
  function panel(html,labels=[],paper=false) {
    const n=html.replace(/<[^>]+>/g,'').trim().length;
    const tall=n>420||labels.length>1;
    const size=n ? n+' 字' : /<img\b/i.test(html)?'图表':'';
    const title=paper?'同卷材料':'给定材料';
    const jumps=labels.length<2?'':`<div class="material-tabs" role="group" aria-label="定位到材料">
      ${labels.map((label,i)=>`<button type="button" data-material-part="${i}" aria-pressed="false">${esc(label)}</button>`).join('')}</div>`;
    return `<div class="q-material${tall?' tall':''}${paper?' paper-source':''}">
      <div class="q-material-head">${title}<span class="q-material-meta">${size}</span>
        ${tall?'<button type="button" data-material-toggle aria-expanded="false" aria-label="展开材料">展开</button>':''}</div>
      ${paper?'<p class="material-context">以下为本卷可用的原文，具体引用范围尚未核实。</p>':''}${jumps}
      <div class="q-material-body"${tall?' tabindex="0" role="region" aria-label="'+title+'，可滚动阅读"':''}>${html}</div>
    </div>`;
  }
  function render(q) {
    if (!q) return '';
    if (q.material) {
      // 已经由原页面做过图片和标签白名单过滤。只标注原文中真实存在的独立标题。
      const labels=[];
      const text=safeHtml(displayText(q.material));
      const html=text.replace(/(^|<p>|<br\s*\/?>|\n)(\s*)((?:给定)?(?:材料|资料)\s*[一二三四五六七八九十百零〇\d]+)(?=\s*(?:<br\s*\/?>|<\/p>|\n|$))/gi,
        (_,start,space,label)=>`${start}${space}<b class="material-anchor" data-part="${labels.push(label)-1}">${label}</b>`);
      if (html.replace(/<[^>]*>/g,'').trim() || /<img\b/i.test(html)) return panel(html,labels);
    }
    if (!hasReference(q)) return '';
    const id=Number(q.paperId)||0;
    return `<div data-material-paper="${id}" aria-live="polite" class="material-slot">正在查找同卷材料…</div>`;
  }
  async function hydrate(slot) {
    if (!slot.isConnected || pending.has(slot)) return;
    pending.add(slot);
    try {
      const rows=await paperBlocks(Number(slot.dataset.materialPaper));
      if (!slot.isConnected) return;
      if (rows.length) {
        const titles=rows.map(r=>displayText(r.title||'原文'));
        const html=rows.map((r,i)=>`<section class="paper-passage" data-part="${i}"><b>${esc(titles[i])}</b><p>${esc(displayText(r.text))}</p></section>`).join('');
        slot.innerHTML=panel(html,titles,true);
      } else {
        const regular=slot.closest('#p-body') && slot.dataset.canSkip==='yes';
        slot.innerHTML=`<div class="material-missing" data-material-missing><b>暂未找到对应材料</b>
          <p>本题需要原文。${regular?'可以先换一题，跳过不计错，原有作答会保留。':'请先核对题目来源，或通过纠错反馈。'}</p>
          ${regular?'<button type="button" class="btn btn-ghost btn-block" data-act="material-next">换一题</button>':''}</div>`;
      }
    } catch {
      if (slot.isConnected) slot.innerHTML='<button class="btn btn-ghost btn-block" data-reload-material>材料加载失败，点此重试</button>';
    } finally {pending.delete(slot)}
  }
  function mount(root,canSkip=false) {
    for(const slot of root.querySelectorAll('[data-material-paper]')){
      slot.dataset.canSkip=canSkip?'yes':'no';
      hydrate(slot);
    }
  }
  function jump(button) {
    const card=button.closest('.q-material'),body=card.querySelector('.q-material-body');
    const n=Number(button.dataset.materialPart);
    if(!Number.isSafeInteger(n))return;
    const target=body.querySelector('[data-part="'+n+'"]');
    if(!target)return;
    for(const b of card.querySelectorAll('[data-material-part]'))b.setAttribute('aria-pressed',String(b===button));
    if(card.classList.contains('expanded'))target.scrollIntoView({block:'start'});
    else body.scrollTop+=target.getBoundingClientRect().top-body.getBoundingClientRect().top-9;
  }
  return {render,mount,hydrate,jump};
}

export { displayText, hasReference, createMaterialReader };

