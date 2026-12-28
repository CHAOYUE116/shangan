import assert from 'node:assert/strict';
import {withApp} from './tools/tests/with-app.mjs';

await withApp(async({page})=>{
 const result=await page.evaluate(()=>{
    const root=document.createElement('div');
    root.innerHTML=safeHtml('<div id="ignored"><p style="color:#ab1200;position:fixed" data-act="sample"><u>说明</u><b>重音</b></p>'+
      '<input type="text" size="4" placeholder="词语" name="unused" autofocus>'+
      '<a href="https://docs.invalid/guide">材料</a><button>按钮</button>'+
      '<img alt="缺图" src="https://other.invalid/icon.png"><i>尾注</i></div>');
    const box=root.querySelector('input');
    return {
      text:root.textContent,color:root.querySelector('p').style.color,layout:root.querySelector('p').style.position,
      active:root.querySelectorAll('[id],[data-act],[name],[autofocus],button,a,img').length,
      input:[box.type,box.size,box.placeholder],placeholder:!!root.querySelector('.img-placeholder'),
      policy:!!document.querySelector('meta[http-equiv="Content-Security-Policy"]'),
    };
 });
 assert.deepEqual(result,{text:'说明重音材料图片暂不可用尾注',color:'rgb(171, 18, 0)',layout:'',active:0,
   input:['text',4,'词语'],placeholder:true,policy:true});
 console.log('✓ 题面排版、下划线、颜色、填空输入、缺图提示和交互隔离');
});
