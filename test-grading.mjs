import assert from 'node:assert/strict';
import { checkAnswer,questionKind,optionsOf,isGradable,choiceFeedback,selectedIndices } from './public/lib/grading.js';
import { archiveExam } from './public/lib/practice-state.js';
const sample={type:1,options:['一','二','三','四']};
for(const answer of ['0,2','[0,2]','[[0,2]]','AC']){
  const q={...sample,type:2,answer};
  assert.equal(checkAnswer(q,[2,0]).ok,true);
  assert.equal(checkAnswer(q,[2,2]).ok,false);
  assert.equal(checkAnswer(q,[]).ok,false);
}
for (const answer of ['[','NaN','7','E','1,7','0,,1','[null]','[0,0]','[1.2]','[]']) {
  const q={...sample,answer,answerIndex:-1};
  assert.equal(checkAnswer(q,[0]).ok,null,answer);
}
assert.equal(checkAnswer({...sample,answer:'0'}, [0,1]).ok,false);
assert.equal(questionKind({...sample,type:3,answer:'1'}),'variable');
assert.equal(questionKind({...sample,type:3,answer:'0,1'}),'variable');
const judge={type:5,questionType:'判断题',options:['正确','错误'],answerIndex:1,answer:'A'};
assert.equal(checkAnswer(judge,0).ok,true);
assert.equal(checkAnswer({...judge,options:'',answer:'B'},1).ok,true);
assert.equal(checkAnswer({...judge,questionType:'主观题'},0).ok,null);
assert.deepEqual(optionsOf({...judge,questionType:'主观题'}),[]);
assert.equal(isGradable({type:5,answerIndex:-1,answer:''}),false);
const archive=archiveExam({qs:[judge,sample,sample],answers:{0:{feedback:{ok:true}},1:{feedback:{ok:null}},2:{feedback:{ok:false}}}},1,30,[]);
assert.equal(archive.total,2);
assert.equal(archive.unscored,1);
console.log('✓ 判分边界、判断题字母与数字冲突、主观题和模考分母');

const multiChoice = {...sample,type:2,answer:'0,1'};
const explain = selection => choiceFeedback(checkAnswer(multiChoice,selection),4,true);
assert.deepEqual(explain([0]).options.map(o=>o.label),['选对','漏选','','']);
assert.deepEqual(explain([0,2]).extra,[2]);
assert.deepEqual(explain([0,2]).missed,[1]);
assert.deepEqual(explain([1,0]).missed,[]);
assert.deepEqual(explain([]).options.map(o=>o.label),['正确答案','正确答案','','']);
assert.equal(choiceFeedback({ok:null,selected:[2],correct:[]},4,true).options[2].label,'你的选择');
assert.deepEqual(choiceFeedback({ok:false,correct:[0],selected:1},4,false).missed,[]);
assert.deepEqual(selectedIndices('[0,2,2,null,-1,4]',4),[0,2]);
assert.deepEqual(selectedIndices(0,4),[0]);
assert.deepEqual(selectedIndices('2, 0',4),[0,2]);
assert.deepEqual(selectedIndices(undefined,4),[]);
