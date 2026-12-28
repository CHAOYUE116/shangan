// 每次发送前都显示最终字段和接收方。退出、重启、重新联网都不会自动发送。
import {minimal,describe,prepare,submit,drafts,REASONS,INBOX} from './feedback.js';

export function createFeedback({sheet,closeSheet,toast,esc}){
  const store=drafts(localStorage);
  let sending=false;
  function show(title,body){
    sheet(`<div class="sheet-head"><b>${esc(title)}</b><button class="sheet-close" aria-label="关闭">✕</button></div>${body}`);
    return document.querySelector('#sheet .sheet');
  }
  const message=e=>e?.name==='QuotaExceededError'?'本机空间不足，请先复制保存':e?.message||'无法更新草稿，已保留原数据';
  function copy(payload){
    try{
      const text=describe(minimal(payload,true));
      if(!navigator.clipboard?.writeText)throw Error('不能访问剪贴板');
      navigator.clipboard.writeText(text).then(()=>toast('已复制纠错文字'),()=>toast('复制失败，请手动选择文字'));
    }catch(e){toast(message(e));}
  }
  function save(payload,ref){
    try{store.save(ref,payload);closeSheet();toast('已保存到「我的 · 纠错草稿」，不会自动发送');}
    catch(e){toast(message(e));}
  }
  function edit(input,ref=null){
    let item;
    try{item=minimal(input,true);}catch(e){toast(message(e));return;}
    const chips=Object.entries(REASONS).map(([key,label])=>
      `<button class="fb-chip ${item.reasons.includes(key)?'on':''}" data-fb="${key}" aria-pressed="${item.reasons.includes(key)}">${label}</button>`).join('');
    const root=show('题目纠错',`
      <div class="card-sub">题号 ${item.questionId}${item.paperId?' · 卷号 '+item.paperId:''}。不会附带题干、选项和作答记录。</div>
      <div class="fb-chips" style="margin:14px 0">${chips}</div>
      <div class="card-sub">${INBOX?'说明会在预览确认后交给指定的接收方，请勿填写个人信息。':'公开反馈只发送题号、卷号和问题类型。以下两栏仅供本机保存或复制。'}</div>
      <input class="field" id="correction-expect" maxlength="60" placeholder="建议答案或分类（选填）" value="${esc(item.expect)}" style="margin-top:10px">
      <textarea class="field" id="correction-text" rows="3" maxlength="500" placeholder="补充说明（选填）" style="margin-top:8px">${esc(item.note)}</textarea>
      <button class="btn btn-primary btn-block" id="fb-preview">预览将发送的内容</button>
      <div style="display:flex;gap:6px;margin-top:8px">
        <button class="btn" id="fb-save">存草稿</button><button class="btn" id="fb-copy">复制文字</button>
        <button class="btn" id="fb-list">草稿箱</button></div>`);
    const get=()=>({...item,reasons:[...root.querySelectorAll('.fb-chip.on')].map(el=>el.dataset.fb),
      note:root.querySelector('#correction-text').value.trim(),expect:root.querySelector('#correction-expect').value.trim()});
    for(const chip of root.querySelectorAll('.fb-chip'))chip.onclick=()=>{
      chip.setAttribute('aria-pressed',String(chip.classList.toggle('on')));
    };
    root.querySelector('#fb-save').onclick=()=>save(get(),ref);
    root.querySelector('#fb-copy').onclick=()=>copy(get());
    root.querySelector('#fb-list').onclick=()=>list(get(),ref);
    root.querySelector('#fb-preview').onclick=()=>preview(get(),ref);
  }
  function preview(input,ref){
    let plan;
    try{plan=prepare(input);}catch(e){toast(message(e));return;}
    const localOnly=!plan.private && !!(input.note||input.expect);
    const root=show('确认纠错内容',`
      <div class="card-sub">接收方　${esc(plan.target)}</div>
      <div class="card-sub" style="margin-top:10px">${plan.private?'详细内容将发送至指定接收端，请勿包含个人信息。':'这是公开频道。其他人可能查看、保存或转发以下内容。'}</div>
      <div id="fb-message" style="white-space:pre-wrap;overflow-wrap:anywhere;margin:16px 0;line-height:1.7">${esc(describe(plan.item))}</div>
      ${localOnly?'<p class="card-sub">建议和说明不会发送。要保留文字，请先返回并存草稿或复制。</p>':''}
      <button class="btn btn-primary btn-block" id="fb-confirm">${plan.private?'确认发送':'确认公开发送'}</button>
      <button class="btn btn-block" id="fb-edit">返回修改</button>
      <button class="btn btn-block" id="fb-save">仅存为本机草稿</button>
      <div class="card-sub" id="fb-status" role="status"></div>`);
    const send=root.querySelector('#fb-confirm');
    root.querySelector('#fb-edit').onclick=()=>edit(input,ref);
    root.querySelector('#fb-save').onclick=()=>save(input,ref);
    send.onclick=async()=>{
      if(sending){toast('还有一条纠错正在发送');return;}
      sending=true;
      const controls=root.querySelectorAll('.btn');
      for(const el of controls)el.disabled=true;
      send.textContent='正在发送…';
      try{
        await submit(plan,window.Capacitor?.Plugins?.CapacitorHttp);
        let status='接收方已确认收到纠错';
        if(ref){
          if(localOnly)status='已发送公开部分，含说明的本机草稿仍保留';
          else try{store.remove(ref);}catch{status='已发送，未清除草稿，请勿重复发送';}
        }
        if(root.isConnected)closeSheet();
        toast(status);
      }catch{
        if(root.isConnected) {
          for(const el of controls)el.disabled=false;
          send.textContent=plan.private?'再次发送':'再次公开发送';
          root.querySelector('#fb-status').textContent='未收到发送确认，不会自动重试。可存草稿或返回复制。';
        }else toast('未收到发送确认，不会自动重试');
      }finally{sending=false;}
    };
  }
  function list(previous,ref){
    let rows;
    try{rows=store.list();}catch{toast('草稿读取失败，原数据未改动');return;}
    const items=rows.map(({row,index})=>`
      <div style="margin:14px 0"><b>题号 ${esc(row?.questionId||'未知')}</b>
        <p class="card-sub" style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(String(row?.note||row?.expect||'').slice(0,96))}</p>
        <button class="btn" data-review="${index}">查看或修改</button>
        <button class="btn" data-drop="${index}">取消排队并删除</button></div>`).join('');
    const root=show('纠错草稿',`<p class="card-sub">仅保存在本机。旧版排队内容已暂停，需你逐条预览并确认。</p>
      ${items||'<div style="padding:24px 0">还没有草稿</div>'}
      ${previous?'<button class="btn btn-block" id="fb-return">返回本次编辑</button>':''}`);
    for(const button of root.querySelectorAll('[data-review]'))button.onclick=()=>{
      const row=rows[Number(button.dataset.review)];
      edit(row.row,row);
    };
    for(const button of root.querySelectorAll('[data-drop]'))button.onclick=()=>{
      if(!confirm('确认删除这条本机草稿？'))return;
      try{store.remove(rows[Number(button.dataset.drop)]);list(previous,ref);}catch(e){toast(message(e));}
    };
    if(previous)root.querySelector('#fb-return').onclick=()=>edit(previous,ref);
  }
  return {edit,list};
}
