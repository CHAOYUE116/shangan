// 练习偏好与试答共用一份设置，示例不调用答题、笔记或进度 API。
const toggles = [
  ['instant','instant','点选即判题','单选题点选后直接看解析','选好后点「确认答案」'],
  ['auto-next','autoNext','答对自动下一题','答对后停留 1.2 秒，答错会停在解析页','手动翻题，方便写笔记'],
  ['recite','recite','背题模式','直接看答案和解析','先作答，再看解析'],
];
function rows(settings) {
  return toggles.map(([attr,key,label,on,off])=>{
    const disabled=settings.recite && key!=='recite';
    const active=!!settings[key];
    return `<button type="button" class="opt-row setting-row" data-${attr} role="switch"
      aria-label="${label}" aria-describedby="option-${attr}" aria-checked="${active}" ${disabled?'disabled':''}>
      <span class="opt-label">${label}<span class="opt-hint" id="option-${attr}">${disabled?'退出背题后恢复原设置':active?on:off}</span></span>
      <span class="switch ${active?'on':''}" aria-hidden="true"><i></i></span>
    </button>`;
  }).join('')+`<button class="btn btn-primary btn-block practice-sample" data-act="try-settings">${settings.recite?'试试背题模式':'试答 '+examples.length+' 题'}</button>
    <div class="sample-caption">模拟作答，不计入学习记录</div>`;
}
function change(button, settings) {
  const [,key,label]=toggles.find(([attr])=>button.hasAttribute('data-'+attr));
  settings[key]=!settings[key];
  return label+(settings[key]?'已开启':'已关闭');
}

const examples=[
  {stem:'小禾用 30 分钟读完 18 页。保持这个速度，50 分钟能读几页？',options:['24 页','30 页','36 页'],right:1,why:'每分钟读 0.6 页，50 分钟能读 30 页。'},
  {stem:'一本 90 页的书读了三分之一，还剩多少页？',options:['30 页','45 页','60 页'],right:2,why:'读了 30 页，还剩 60 页。'},
];
function trySettings(settings, sheet, close) {
  const {instant,autoNext,recite}=settings;
  sheet('<div class="sheet-head"><b>试答 · 不计入学习记录</b><button class="sheet-close" aria-label="返回设置">✕</button></div><div id="practice-sample"></div>');
  const box=document.getElementById('practice-sample');
  let i=0,selected=null,checked=false,timer;
  function render() {
    const q=examples[i], shown=recite || checked;
    const mode=recite?'背题模式':instant?'点选即判题':'选好后再确认';
    box.innerHTML=`<div class="sample-mode">第 ${i+1} / ${examples.length} 题 · ${mode}</div>
      <div class="q-stem">${q.stem}</div>
      ${q.options.map((option,j)=>`<button type="button" class="option ${j===selected?'selected':''} ${shown&&q.right===j?'correct':''}" data-sample-option="${j}" aria-pressed="${j===selected}" ${shown?'disabled':''}><span class="key">${'ABC'[j]}</span><span class="txt">${option}</span></button>`).join('')}
      ${shown?`<div class="sample-analysis" role="status"><b>${recite||selected!==q.right?'参考答案 '+('ABC'[q.right]):'答对了'}</b><p>${q.why}</p></div>`:''}
      <div class="sample-footer"><button class="btn btn-ghost" data-sample-back>返回设置</button>
        ${shown?`<button class="btn btn-primary" data-sample-next>${i===0?'下一题':'完成试答'}</button>`:
          instant?'<span class="instant-hint">点选即判题</span>':`<button class="btn btn-primary" data-sample-confirm ${selected===null?'disabled':''}>确认答案</button>`}
      </div>`;
  }
  function next() {
    clearTimeout(timer);
    if (!box.isConnected) return;
    if (i===examples.length-1) {close();return;}
    i++; selected=null; checked=false; render();
  }
  box.addEventListener('click',event=>{
    const b=event.target.closest('button');
    if (!b||b.disabled) return;
    if (b.hasAttribute('data-sample-back')) {clearTimeout(timer);close();return;}
    if (b.hasAttribute('data-sample-next')) return next();
    if (b.hasAttribute('data-sample-option')) {
      selected=Number(b.dataset.sampleOption);
      checked=instant;
    } else if (b.hasAttribute('data-sample-confirm') && selected!==null) checked=true;
    else return;
    render();
    if (checked && autoNext && selected===examples[i].right && i<examples.length-1) {
      timer=setTimeout(()=>{if (!document.hidden) next();},1200);
    }
  });
  render();
}

export { rows, change, trySettings };

