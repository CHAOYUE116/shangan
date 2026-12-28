// 题型、展示选项与答案解析在 Web、离线和 HTTP 判分之间共用。
// 同一个来源代码 type=5 同时用于判断和主观题，必须先读题型文本。
function list(value) {
  if (Array.isArray(value)) return value;
  try { const parsed = JSON.parse(value || '[]'); return Array.isArray(parsed) ? parsed : []; }
  catch { return []; }
}
const validIndex = v => (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v))) && Number.isSafeInteger(+v) && +v >= 0;
const subjective = q => /主观|写作|作文|简答|论述/.test(q.questionType || '');

export function optionsOf(q) {
  if (subjective(q)) return [];
  const options = list(q.options);
  if (options.length) return options;
  if (String(q.type) === '5' || /^(judge|判断题)$/.test(q.questionType || '')
      || (validIndex(q.answerIndex) && /^[01]$/.test(String(q.answer ?? '').trim()))) return ['正确','错误'];
  return [];
}

function parsedAnswer(q, opts) {
  if (!opts.length) return [];
  const text = String(q.answer ?? '').trim();
  let indices;
  if (/^(NaN|null|undefined)$/i.test(text)) return [];
  if (text.startsWith('[')) {
    try {
      indices = JSON.parse(text);
      if (Array.isArray(indices) && indices.length===1 && Array.isArray(indices[0])) indices = indices[0];
    } catch { return []; }
  } else if (text.includes(',')) {
    if (!/^\d+(\s*,\s*\d+)+$/.test(text)) return [];
    indices = text.split(',').map(v=>v.trim());
  } else if (/^[A-H]+$/i.test(text)) {
    // 部分判断题的 answerIndex 是布尔值 1，卷面 A=正确。字母答案直接对应可见选项。
    indices = Array.from(text.toUpperCase(), ch=>ch.charCodeAt(0)-65);
  } else if (validIndex(q.answerIndex)) {
    indices = [q.answerIndex];
  } else if (/^\d+$/.test(text)) {
    indices = [text];
  }
  if (!Array.isArray(indices) || !indices.length || indices.some(i => !validIndex(i) || +i >= opts.length)) return [];
  const normalized = indices.map(Number);
  return new Set(normalized).size === normalized.length ? normalized : [];
}

export function questionKind(q) {
  const opts = optionsOf(q);
  if (!opts.length) return 'subjective';
  if (String(q.type)==='5' || /^(judge|判断题)$/.test(q.questionType || '') ||
      (opts.length===2 && /^(正确|对|√)$/.test(opts[0]) && /^(错误|错|×)$/.test(opts[1]))) return 'judge';
  if (String(q.type)==='3' || /不定项/.test(q.questionType || '')) return 'variable';
  if (String(q.type)==='2' || parsedAnswer(q,opts).length>1) return 'multi';
  return 'single';
}

export const isMultiOf = q => ['multi','variable'].includes(questionKind(q));
export function isGradable(q) {
  return parsedAnswer(q,optionsOf(q)).length > 0;
}
export function checkAnswer(q, selected) {
  const opts = optionsOf(q);
  const correct = parsedAnswer(q,opts);
  const input = Array.isArray(selected) ? selected : selected == null ? [] : [selected];
  const sel = input.filter(validIndex).map(Number);
  const ok = !correct.length ? null :
    input.length === sel.length && sel.length === correct.length && correct.every(i => sel.includes(i));
  const result = { ok, correct, selected:sel, correctText:correct.map(i => opts[i]) };
  if (ok == null) result.reason = opts.length ? '答案缺失或与选项不符' : '主观题';
  return result;
}

// 仅解释已有判分。空答案可能来自背题、未答或旧档缺失，不能据此推断漏选。
export function selectedIndices(value, count) {
  if (typeof value === 'string') {
    value=value.trim();
    if (value.startsWith('[')) value=list(value);
    else if (/^\d+(\s*,\s*\d+)+$/.test(value)) value=value.split(',').map(v=>v.trim());
  }
  const input = Array.isArray(value) ? value : [value];
  return [...new Set(input.filter(validIndex).map(Number).filter(i => i < count))].sort((a,b)=>a-b);
}

export function choiceFeedback(fb, count, multi) {
  const correct = selectedIndices(fb?.correct,count);
  const selected = selectedIndices(fb?.selected,count);
  const graded = fb?.ok != null && correct.length > 0;
  const missed = graded && multi && selected.length ? correct.filter(i=>!selected.includes(i)) : [];
  const extra = graded ? selected.filter(i=>!correct.includes(i)) : [];
  const options = Array.from({length:count},(_,i)=>{
    const picked = selected.includes(i);
    if (missed.includes(i)) return {cls:'missed',label:'漏选',picked};
    if (correct.includes(i)) return {cls:'correct',label:picked ? '选对' : '正确答案',picked};
    if (extra.includes(i)) return {cls:'wrong',label:'错选',picked};
    return {cls:'',label:picked ? '你的选择' : '',picked};
  });
  return {selected,correct,missed,extra,options};
}
