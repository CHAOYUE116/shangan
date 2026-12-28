/* 实验室（测试版专用）：自学习引擎原型 v2
 *
 * 这个文件只做一件事：拿你本机的作答记录，让几种「预测你会不会答对」的算法
 * 同台比一次，看谁更准。准不准用 AUC 衡量（0.5 = 跟抛硬币一样，1 = 全对）。
 *
 * 四条模型（从简单到复杂，一层层加东西）：
 *   A 只看强弱      p = sigmoid(θ_kp)                  —— 「这个考点你做得好不好」
 *   B 加题型难度    p = sigmoid(θ_kp − b_题型)          —— 多选难一点、判断简单一点
 *   C 加蒙对概率    p = c + (1−c)·sigmoid(θ_kp − b)     —— 四选一瞎蒙也有 25%
 *   D 加遗忘        C 的基础上，按「多久没碰这个考点」给能力加不确定度
 *   基线            p = 该考点截至当时的历史正确率（现在 App 用的就是这种朴素判断）
 *
 * 刻意不用的东西：题库里那个 difficulty 字段。查过了，粉笔接口根本不下发每题难度，
 * 我们库里那些 5 是整卷数据集的默认值（单选 53%、判断 86% 都是 5），没有信息量。
 * 所以难度只能靠「题型 + 模块」的先验，加上你自己的作答结果来学。
 */
(function () {
  'use strict';
  const escapeText = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // 只有实验版才启用实验室：原生桥直接告诉我们当前 flavors（prod / lab），
  // 拿不到桥时退回 URL 参数 ?flavor=lab。正式版也打包了这个文件，但会在这里直接退出，
  // 所以正式版的菜单里不会出现「实验室」，能力引擎也不会接进每日任务。
  const nativeFlavor = (() => {
    try { return (window.NativeDB && window.NativeDB.flavor && window.NativeDB.flavor()) || ''; } catch (e) { return ''; }
  })();
  const IS_LAB = nativeFlavor === 'lab' || /(?:^|[?&])flavor=lab(?:&|$|=)/.test(location.search);
  window.__LAB__ = IS_LAB;
  // 0.7 起：能力引擎在正式版也启用（每日任务/出题难度都要用它），只有「实验室」面板仍是 lab 专用
  window.__ENGINE_ON__ = true;

  // __LOCAL_API_PROMISE__ 是个 Promise（resolve 出 (path, opts) => Promise 的函数），不是函数本身
  const getApi = async () => {
    const p = window.__LOCAL_API_PROMISE__;
    if (!p) return (path, opts) => fetch(path, opts).then((r) => r.json());
    return typeof p === 'function' ? p : await p;
  };
  const api = async (path, opts) => (await getApi())(path, opts);

  const sig = (x) => 1 / (1 + Math.exp(-x));

  /* 参数来自 tools/lab-sim.mjs 的扫描（24 个模拟学生 × 1500 条作答，参数各扫 5–6 档）：
     K 0.35→0.5 都差不多，取 0.4；难度权重 0.5–0.8 略好于 1.0，取 0.7；忘了衰减项基本没用。 */
  const K_GAIN = 0.4;
  const B_SCALE = 0.7;

  /* 题型先验：不是数据标出来的，是常识 + 题库结构定的
     判断只有对错两档、不用算，最简单；多选要凑齐，最难 */
  function typePrior(type) {
    const t = String(type);
    if (t === '5') return -0.5;   // 判断题
    if (t === '2') return 0.7;    // 多选题
    if (t === '3') return 0.9;    // 不定项
    return 0;                     // 单选
  }
  /* 模块先验：数量关系/资料分析对多数人更难，政治理论更熟 */
  function chapterPrior(chapter) {
    const c = String(chapter || '');
    if (/数量关系/.test(c)) return 0.6;
    if (/资料分析/.test(c)) return 0.4;
    if (/判断推理/.test(c)) return 0.2;
    if (/常识判断/.test(c)) return -0.2;
    if (/政治理论|公共基础/.test(c)) return -0.3;
    return 0;
  }
  /* 蒙对概率 c：按选项数算，单选 4 项 → 0.25，判断 → 0.5 */
  function guessOf(type, optionCount) {
    const t = String(type);
    if (t === '5') return 0.5;
    const n = Number(optionCount) || 4;
    if (n < 2) return 0;
    return 1 / n;
  }

  async function loadMeta(ids) {
    const out = new Map();
    const db = window.NativeDB;
    if (db && db.all) {
      for (let i = 0; i < ids.length; i += 300) {
        const chunk = ids.slice(i, i + 300);
        const q = chunk.map((x) => `'${String(x).replace(/'/g, "''")}'`).join(',');
        let rows = [];
        try {
          rows = await db.all(`SELECT questionId, chapter, type, options FROM questions WHERE questionId IN (${q})`, '[]');
          if (typeof rows === 'string') rows = JSON.parse(rows);
          if (rows && rows.rows) rows = rows.rows;
        } catch { rows = []; }
        for (const r of rows || []) {
          let oc = 0;
          try { oc = JSON.parse(r.options || '[]').length; } catch { oc = 0; }
          out.set(String(r.questionId), { chapter: r.chapter, type: r.type, optionCount: oc });
        }
      }
    }
    return out;
  }

  async function loadKp(ids) {
    const map = new Map();
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      try {
        const d = await api('/api/kp?ids=' + encodeURIComponent(chunk.join(',')));
        for (const [k, v] of Object.entries(d || {})) if (v) map.set(String(k), v);
      } catch { /* 没有考点就用模块兜底 */ }
    }
    return map;
  }

  function auc(pairs) {
    const pos = pairs.filter((p) => p.y === 1).map((p) => p.p);
    const neg = pairs.filter((p) => p.y === 0).map((p) => p.p);
    if (!pos.length || !neg.length) return null;
    let win = 0;
    for (const a of pos) for (const b of neg) win += a > b ? 1 : a === b ? 0.5 : 0;
    return win / (pos.length * neg.length);
  }

  const parseTime = (s) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(s || ''));
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() : 0;
  };

  /* 跑一次四模型对比：按时间正序，前 70% 训练、后 30% 在线评估 */
  async function run() {
    const recs = await api('/api/records/recent?limit=4000');
    const list = (Array.isArray(recs) ? recs : recs.list || []).slice().reverse();
    if (!list.length) return { events: 0 };

    const ids = [...new Set(list.map((r) => String(r.questionId)))];
    const [meta, kpMap] = await Promise.all([loadMeta(ids), loadKp(ids)]);

    const events = list.map((r) => {
      const m = meta.get(String(r.questionId)) || {};
      const kp = kpMap.get(String(r.questionId)) || m.chapter || r.chapter || '未分类';
      const type = m.type ?? r.type;
      return {
        kp,
        b: B_SCALE * (typePrior(type) + chapterPrior(m.chapter || r.chapter)),
        c: guessOf(type, m.optionCount),
        y: r.correct ? 1 : 0,
        ts: parseTime(r.time),
      };
    });

    const cut = Math.floor(events.length * 0.7);
    // 每个考点一份状态：能力 θ、不确定度 rd、作答数 n、答对数 ok、最近一次时间
    const S = new Map();
    const st = (kp) => {
      let s = S.get(kp);
      if (!s) { s = { t: 0, rd: 1.2, n: 0, ok: 0, last: 0 }; S.set(kp, s); }
      return s;
    };
    const out = { A: [], B: [], C: [], D: [], base: [] };

    events.forEach((e, i) => {
      const s = st(e.kp);
      const ageing = e.ts && s.last ? Math.min(2.5, 0.05 * Math.sqrt(Math.max(0, (e.ts - s.last) / 86400000)) * 3) : 0;
      const pA = sig(s.t);
      const pB = sig(s.t - e.b);
      const pC = e.c + (1 - e.c) * sig(s.t - e.b);
      const pD = e.c + (1 - e.c) * sig(s.t - e.b + ageing);
      if (i >= cut) {
        out.A.push({ p: pA, y: e.y });
        out.B.push({ p: pB, y: e.y });
        out.C.push({ p: pC, y: e.y });
        out.D.push({ p: pD, y: e.y });
        out.base.push({ p: (s.ok + 0.5) / (s.n + 1), y: e.y });
      }
      // 训练：答完这道题就更新（部署时也是这个顺序）
      const K = K_GAIN * (s.rd / (s.rd + 0.5));
      s.t += K * (e.y - sig(s.t - e.b));   // 用带难度的残差更新，θ 才是「能力」而不是「正确率」
      s.rd = Math.max(0.18, s.rd * 0.985);
      s.n += 1;
      if (e.y) s.ok += 1;
      s.last = e.ts || s.last;
    });

    const rows = [...S.entries()]
      .map(([kp, s]) => ({ kp, theta: s.t, n: s.n, acc: s.n ? s.ok / s.n : 0 }))
      .sort((a, b) => a.theta - b.theta);

    return {
      events: events.length,
      trainN: cut,
      testN: events.length - cut,
      kps: rows.length,
      auc: { A: auc(out.A), B: auc(out.B), C: auc(out.C), D: auc(out.D), base: auc(out.base) },
      rows,
    };
  }

  const fmt = (v) => (v == null ? '—' : v.toFixed(3));
  const pct = (v) => (v == null ? '—' : (v > 0 ? '+' : '') + (v * 100).toFixed(1) + 'pt');

  function panel() {
    const host = document.createElement('div');
    host.id = 'lab-panel';
    host.innerHTML = `
      <style>
        #lab-panel{position:fixed;inset:0;z-index:9000;background:var(--bg,#F5F6F8);display:flex;flex-direction:column}
        .lab-bar{display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid var(--line,#E8EBF0);background:var(--card,#fff);font-size:15px;color:var(--text,#1B1F27)}
        .lab-back{border:0;background:transparent;font-size:24px;line-height:1;padding:0 4px;color:inherit}
        .lab-tag{font-size:11px;padding:2px 8px;border-radius:999px;background:rgba(224,163,46,.14);color:#B87B14}
        .lab-body{padding:16px;overflow:auto;flex:1}
        .lab-lead{font-size:12.5px;line-height:1.65;color:var(--muted,#8A90A0);margin:0 0 14px}
        .lab-actions{display:flex;gap:10px;margin-bottom:16px}
        .lab-btn{flex:1;border:0;border-radius:12px;padding:12px;font-size:14.5px;font-weight:600;color:#fff;background:var(--brand,#2F5BEA)}
        .lab-btn[disabled]{opacity:.6}
        .lab-card{background:var(--card,#fff);border:1px solid var(--line,#E8EBF0);border-radius:14px;padding:14px;margin-bottom:12px}
        .lab-num{font-size:30px;font-weight:750;letter-spacing:-.5px;color:var(--text,#1B1F27)}
        .lab-lab{font-size:12px;color:var(--muted,#8A90A0);margin-top:2px}
        .lab-h{font-size:13px;font-weight:700;margin:16px 0 8px;color:var(--text,#1B1F27)}
        .lab-tbl{width:100%;border-collapse:collapse;font-size:12.5px}
        .lab-tbl th,.lab-tbl td{padding:8px 6px;text-align:left;border-bottom:1px solid var(--line,#EDEFF3)}
        .lab-tbl th{font-weight:600;color:var(--muted,#8A90A0);font-size:11.5px}
        .lab-tbl td b{font-variant-numeric:tabular-nums;font-size:14px}
        .lab-tbl tr.win td{background:rgba(27,138,75,.07)}
        .up{color:#1B8A4B}.down{color:#C0392B}
        .lab-row{display:flex;align-items:center;gap:8px;background:var(--card,#fff);padding:10px 12px;font-size:13px}
        .lab-list{display:flex;flex-direction:column;gap:1px;background:var(--line,#E8EBF0);border-radius:12px;overflow:hidden;margin-bottom:14px}
        .lab-kp{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text,#1B1F27)}
        .lab-m{color:var(--muted,#8A90A0);font-size:12px;font-variant-numeric:tabular-nums}
      </style>
      <div class="lab-bar">
        <button class="lab-back" id="lab-close">‹</button>
        <b>实验室 · 自学习引擎</b>
        <span class="lab-tag">测试版</span>
      </div>
      <div class="lab-body" id="lab-body">
        <div class="lab-lead">拿你自己的作答记录做考试：前 70% 当「已学过的历史」，后 30% 让每个模型去猜「你会不会答对」，猜得准不准用 AUC 打分（0.5 = 抛硬币，1 = 全对）。</div>
        <div class="lab-actions">
          <button class="lab-btn" id="lab-run">开始对比</button>
        </div>
        <div id="lab-eng"></div>
        <div id="lab-out"></div>
      </div>`;
    document.body.appendChild(host);
    host.querySelector('#lab-close').onclick = () => host.remove();
    const engHost = host.querySelector('#lab-eng');
    const paintEng = () => { engHost.innerHTML = engineBlock(); const rb = engHost.querySelector('#lab-rebuild'); if (rb) rb.onclick = async () => { rb.disabled = true; rb.textContent = '回放中…'; try { await rebuild(); } catch (e) { /* ignore */ } paintEng(); }; };
    paintEng();
    host.querySelector('#lab-run').onclick = async () => {
      const out = host.querySelector('#lab-out');
      const btn = host.querySelector('#lab-run');
      btn.disabled = true;
      btn.textContent = '跑数中…';
      out.innerHTML = '<div class="lab-lead">正在读作答记录与考点…</div>';
      try {
        const r = await run();
        if (!r.events) {
          out.innerHTML = '<div class="lab-lead">还没有作答记录，先去做几道题再看。</div>';
          btn.disabled = false;
          btn.textContent = '开始对比';
          return;
        }
        const a = r.auc;
        const best = Math.max(...['A', 'B', 'C', 'D'].map((k) => a[k] ?? -1));
        const line = (key, name, note) => `
          <tr class="${a[key] === best ? 'win' : ''}">
            <td>${name}<div class="lab-lab">${note}</div></td>
            <td><b>${fmt(a[key])}</b></td>
            <td class="${(a[key] ?? 0) - (a.base ?? 0) > 0 ? 'up' : (a[key] == null ? '' : 'down')}">${pct(a[key] == null || a.base == null ? null : a[key] - a.base)}</td>
          </tr>`;
        out.innerHTML = `
          <div class="lab-card">
            <div class="lab-num">${r.events}</div>
            <div class="lab-lab">条作答 · ${r.kps} 个考点 · 训练 ${r.trainN} / 测试 ${r.testN}</div>
          </div>
          <div class="lab-h">谁猜得更准</div>
          <table class="lab-tbl">
            <tr><th>模型</th><th>AUC</th><th>比基线</th></tr>
            ${line('base', '基线（考点历史正确率）', '现在 App 用的朴素办法')}
            ${line('A', 'A · 只看强弱', '只按考点估你的水平')}
            ${line('B', 'B · 加题型难度', '多选难、判断易')}
            ${line('C', 'C · 加蒙对概率', '四选一有 25% 靠蒙')}
            ${line('D', 'D · 加遗忘', '久没练的考点算更不确定')}
          </table>
          <div class="lab-h">最该补的章节（按能力估计升序）</div>
          <div class="lab-list">
            ${r.rows.slice(0, 12).map((x) => `<div class="lab-row"><span class="lab-kp">${x.kp}</span><span class="lab-m">θ ${x.theta.toFixed(2)}</span><span class="lab-m">${Math.round(x.acc * 100)}% · ${x.n} 题</span></div>`).join('')}
          </div>
          <div class="lab-lead">绿底那行是这批数据里最准的。样本小的时候 AUC 会抖，测试集里正例少于 5 个就不太可信；这份结果只写在本机。</div>`;
        btn.disabled = false;
        btn.textContent = '再跑一次';
      } catch (e) {
        out.innerHTML = `<div class="lab-lead">跑失败了：${e && e.message ? e.message : e}</div>`;
        btn.disabled = false;
        btn.textContent = '重试';
      }
    };
    return host;
  }

  /* 面板顶部那块「当前能力账本」：直接读长期状态，不跑回测 */
  function engineBlock() {
    const st = { kps: Object.keys(ENG.kp).length, ev: Object.values(ENG.kp).reduce((a, x) => a + (x.n || 0), 0), built: ENG.built };
    const top = Object.entries(ENG.kp)
      .filter(([, v]) => v && v.n)
      .sort((a, b) => a[1].t - b[1].t)
      .slice(0, 6)
      .map(([kp, v]) => `<div class="lab-row"><span class="lab-kp">${labelOf(v.sub, v.ch) || kp}</span><span class="lab-m">θ ${v.t.toFixed(2)}</span><span class="lab-m">${v.n} 题</span></div>`)
      .join('');
    return `
      <div class="lab-h">当前能力账本（每日任务用的就是它）</div>
      <div class="lab-card">
        <div class="lab-num">${st.kps}<span style="font-size:13px;font-weight:600"> 个章节</span></div>
        <div class="lab-lab">${st.ev} 次作答 · ${st.built ? '已完成历史回放' : '还没回放历史'}</div>
      </div>
      ${top ? `<div class="lab-list">${top}</div>` : '<div class="lab-lead">还没有能力数据：做几道题或点下面「重建账本」。</div>'}
      ${evalBlock()}
      <div class="lab-actions"><button class="lab-btn" id="lab-rebuild" style="background:var(--card,#fff);color:var(--brand,#2F5BEA);border:1px solid var(--line,#E8EBF0)">重建账本（回放历史作答）</button></div>`;
  }

  /* 评测口径（#3）：跟 AUC 不一样 —— 这两个数回答的是「出给你的题合不合手」 */
  function evalBlock() {
    if (!window.__ENGINE2__ || !window.__ENGINE2__.ready()) return '';
    const e = window.__ENGINE2__.stats().eval;
    if (!e || !e.n) return '';
    const pct = (x) => (x == null ? '—' : Math.round(x * 100) + '%');
    const nxt = (window.__ENGINE2__.pick && window.__ENGINE2__.pick(null, 3)) || [];
    return `
      <div class="lab-h">出题质量（这两个数才是「有没有用」）</div>
      <div class="lab-list">
        <div class="lab-row"><span>ZPD 命中率</span><em>${pct(e.zpdHit)}</em></div>
        <div class="lab-row"><span>错题转化率</span><em>${pct(e.conversion)}</em></div>
        <div class="lab-row"><span>平均预测正确率</span><em>${pct(e.avgP)}（目标 ${pct(e.target)}）</em></div>
      </div>
      ${nxt.length ? `<div class="lab-lead">下一批会优先给你练：${nxt.map((k) => escapeText(k)).join('、')}</div>` : ''}`;
  }

  if (IS_LAB) {
    window.__LAB_OPEN__ = () => {
      const old = document.getElementById('lab-panel');
      if (old) { old.remove(); return; }
      panel();
    };
  }

  /* ================= 引擎 v2：把模型 C 落成日常可用的一本账 =================
   * 和上面「跑一次对比」不同的是，这份状态是长期存的（localStorage sg_theta_v1）：
   * 每答完一题就地更新「那个考点的能力分」，下次抽题直接问它。
   * 只有实验版会用（app.js 里靠 window.__LAB__ 门控），正式版不接。
   */
  const ENG_KEY = 'sg_theta_v1';
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

  function loadEng() {
    try {
      const j = JSON.parse(localStorage.getItem(ENG_KEY) || 'null');
      if (j && j.kp && typeof j.kp === 'object') return { v: 2, built: !!j.built, kp: j.kp, q: j.q || {}, m: j.m || null };
    } catch { /* 坏了重建 */ }
    return { v: 2, built: false, kp: {}, q: {} };
  }
  let ENG = loadEng();
  let saveTimer = 0;
  function saveEng() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = 0;
      try { localStorage.setItem(ENG_KEY, JSON.stringify(ENG)); } catch { /* 满了就算了 */ }
    }, 400);
  }

  /** 能力账本的账目粒度：科目 + 章节（模块）。考点太细（中位 1 题/考点），估不出 θ。 */
  /** 「公务员·行测|判断推理」→「行测 · 判断推理」：账本按章节记，显示别带管道符 */
  function labelOf(sub, ch) {
    const short = String(sub || '').replace(/^公务员·/, '').replace(/^事业编·/, '');
    return short && ch ? short + ' · ' + ch : (ch || short || '');
  }
  function bucketOf(it) {
    const sub = it.sub || '';
    const ch = it.chapter || it.name || '';
    return `${sub}|${ch}`;
  }
  /* ---------- 每题难度：题目级 b 的在线估计 ----------
   * 调研结论是「9.8 万题 / 单用户 500 条 → 题目级难度在数学上估不出来」，
   * 那是要求每题几十次作答的经典 IRT 口径。这里不估绝对难度，只估「这道题对这个人
   * 比同类题偏难多少」：以章节先验为起点，用残差做收缩更新（每题单独累计次数），
   * 一次作答只挪一点点；见过的题多了才敢让它接近观测值。
   */
  const B_LR = 0.35;      // 初始学习率
  const B_SHRINK = 8;     // 见过 8 次之后学习率减半
  function qPriorB(it) {
    return B_SCALE * (typePrior(it.type) + chapterPrior(it.chapter));
  }
  function qbOf(it) {
    const id = it.qid == null ? null : String(it.qid);
    if (!id) return null;
    let q = ENG.q[id];
    if (!q) { q = ENG.q[id] = { b: qPriorB(it), n: 0 }; }
    return { id, q };
  }
  /** 这道题的难度估计（没记录过就用章节/题型先验） */
  function bEstimate(it) {
    const got = qbOf(it);
    return got ? got.q.b : qPriorB(it);
  }

  function stOf(kp) {
    let s = ENG.kp[kp];
    if (!s) s = ENG.kp[kp] = { t: 0, rd: 1.2, n: 0, ok: 0, last: 0, b: null, c: null, pw: 0 };
    return s;
  }

  /* 一道题喂进去：kp 考点名、sub 科目、chapter 模块、type 题型、optionCount 选项数、y 对错 */
  function feedOne(it) {
    if (!it || (!it.kp && !it.chapter)) return;
    const s = stOf(bucketOf(it));
    const got = qbOf(it);
    const b = got ? got.q.b : qPriorB(it);
    const c = guessOf(it.type, it.optionCount);
    // 这个考点「做到过的题」的平均难度/平均蒙对率：用来算「下次给你出这个考点，你大概能做对多少」
    s.b = s.b == null ? b : 0.7 * s.b + 0.3 * b;
    s.c = s.c == null ? c : 0.7 * s.c + 0.3 * c;
    const p = c + (1 - c) * sig(s.t - b);
    // 【评测口径】ZPD 命中 + 错题转化：都在更新之前记，才对得上「当时模型认为的难度」
    if (!ENG.m) ENG.m = { n: 0, zpd: 0, convHit: 0, convTrial: 0, sumP: 0 };
    ENG.m.n += 1;
    ENG.m.sumP += p;
    if (p >= 0.6 && p <= 0.9) ENG.m.zpd += 1;
    if (it.y) {
      if (s.pw > 0) { ENG.m.convHit += 1; ENG.m.convTrial += 1; s.pw = 0; }
    } else {
      if (s.pw > 0) ENG.m.convTrial += 1;   // 之前错过，这次还是错
      s.pw = (s.pw || 0) + 1;
    }
    const K = K_GAIN * (s.rd / (s.rd + 0.5));
    // 用带难度的残差更新，θ 才是「能力」而不是「正确率」
    s.t = clamp(s.t + K * (it.y - p) / Math.max(0.35, 1 - c), -4, 4);
    // 同一次作答也给「这道题」记一笔：模型高估了你（p 大而你错）→ 这题比同类的难 → b 上抬
    if (got) {
      const lr = B_LR / (1 + got.q.n / B_SHRINK);
      got.q.b = clamp(got.q.b + lr * (p - it.y), -2.5, 2.5);
      got.q.n += 1;
    }
    s.rd = Math.max(0.18, s.rd * 0.985);
    s.n = (s.n || 0) + 1;
    if (it.y) s.ok = (s.ok || 0) + 1;
    if (it.sub) s.sub = it.sub;
    if (it.chapter) s.ch = it.chapter;
    if (it.kp) s.kp = it.kp;
    if (it.ts) s.last = Math.max(s.last || 0, it.ts);
  }

  function recordAnswered(list) {
    if (!Array.isArray(list) || !list.length) return 0;
    for (const it of list) feedOne(it);
    ENG.built = true;
    saveEng();
    return list.length;
  }

  /* 老用户第一次升级：把历史作答按时间正序回放一遍，得到初始能力账本 */
  async function rebuild() {
    const recs = await api('/api/records/recent?limit=4000');
    const list = (Array.isArray(recs) ? recs : recs.list || []).slice().reverse();
    ENG.kp = {};
    ENG.q = {};
    ENG.m = { n: 0, zpd: 0, convHit: 0, convTrial: 0, sumP: 0 };
    if (list.length) {
      const ids = [...new Set(list.map((r) => String(r.questionId)))];
      const [meta, kpMap] = await Promise.all([loadMeta(ids), loadKp(ids)]);
      for (const r of list) {
        const m = meta.get(String(r.questionId)) || {};
        const kp = kpMap.get(String(r.questionId)) || m.chapter || r.chapter;
        if (!kp) continue;
        feedOne({
          kp, sub: r.subject || '', chapter: m.chapter || r.chapter, type: m.type ?? r.type,
          optionCount: m.optionCount, y: r.correct ? 1 : 0, ts: parseTime(r.time), qid: r.questionId,
        });
      }
    }
    ENG.built = true;
    saveEng();
    return list.length;
  }

  let ensuring = null;
  function ensure() {
    if (ENG.built) return Promise.resolve(false);
    if (!ensuring) ensuring = rebuild().catch(() => 0).finally(() => (ensuring = null));
    return ensuring;
  }

  const ready = () => !!(ENG.built && Object.keys(ENG.kp).length);
  // 预期正确率（含蒙对率与题型难度）：出题挑难度档要用它，不是裸 sigmoid(θ)
  /** 对「具体一道题」的预期正确率：章节 θ + 这道题的难度 */
  const predict = (it) => {
    if (!it) return null;
    const s = ENG.kp[bucketOf(it)];
    if (!s || !s.n) return null;
    const c = guessOf(it.type, it.optionCount);
    return c + (1 - c) * sig(s.t - bEstimate(it));
  };

  const ability = (kp) => {
    const s = ENG.kp[kp];
    if (!s) return null;
    const b = s.b || 0;
    const c = s.c == null ? 0.25 : s.c;
    return c + (1 - c) * sig(s.t - b);
  };

  /* 某科目下按能力升序的「章节（模块）」列表；p 是含蒙对率的预期正确率。
     账目粒度是章节：6204 个考点中位只有 1 道题，按考点估 θ 等于给每道题配一个能力值。 */
  function weakList(subject, limit = 40) {
    const out = [];
    for (const [key, s] of Object.entries(ENG.kp)) {
      if (!s || !s.n) continue;
      if (subject && s.sub && s.sub !== subject) continue;
      const b = s.b || 0;
      const c = s.c == null ? 0.25 : s.c;
      const p = c + (1 - c) * sig(s.t - b);
      out.push({ name: s.ch, label: labelOf(s.sub, s.ch) || s.ch, rate: p, n: s.n, ok: s.ok || 0, theta: s.t, sub: s.sub, chapter: s.ch, src: 'engine' });
    }
    out.sort((a, b) => a.theta - b.theta || b.n - a.n);
    return out.slice(0, limit);
  }

  /* ---------- 选题：ZPD（目标正确率 0.75）+ Thompson 探索 ----------
   * tools/lab-policy.mjs 的对照实验结论：
   *   按最弱正确率挑（现状）覆盖 32/75 个考点；按 θ 最低挑 +1.2%；
   *   纯随机反而 +9.8%；ZPD(0.75) + 15% 探索 +14.0%（0.70/0.80 分别是 +13.3%/+13.7%，很平）。
   * 所以目标是「你大概能做对 3/4」的考点，另外 15% 的题强制去没练过的考点，避免越练越窄。
   */
  const ZPD_TARGET = 0.75;
  const EXPLORE = 0.15;
  const rnd = () => Math.random();
  const rndn = () => { // 标准正态
    const u = Math.max(1e-9, rnd());
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
  };
  /** 返回按「离目标正确率最近」排好序的考点；subject 为空就不限科目 */
  function pick(subject, limit = 3, opts = {}) {
    const target = opts.target || ZPD_TARGET;
    const all = Object.entries(ENG.kp)
      .filter(([, s]) => s && s.sub && (!subject || s.sub === subject));
    const unseen = all.filter(([, s]) => !s.n).map(([kp]) => kp);
    const scored = all
      .filter(([, s]) => s.n > 0)
      .map(([kp, s]) => {
        const b = s.b || 0;
        const c = s.c == null ? 0.25 : s.c;
        // Thompson：θ 按不确定度抽一次，等于给「还没把握的考点」一点机会
        const tSample = s.t + rndn() * Math.min(1.5, s.rd);
        const p = c + (1 - c) * sig(tSample - b);
        return { name: s.ch, label: labelOf(s.sub, s.ch) || s.ch, p, gap: Math.abs(p - target), theta: s.t, n: s.n, sub: s.sub, chapter: s.ch };
      })
      .sort((a, b) => a.gap - b.gap);

    const out = [];
    // 15% 的位子留给「还没练过的考点」：只在真有未练考点时占 1 个位子（抽题是按考点成批的）
    if (unseen.length && rnd() < (opts.explore == null ? EXPLORE : opts.explore) * 3) {
      out.push(unseen[Math.floor(rnd() * unseen.length)]);
    }
    for (const x of scored) {
      if (out.length >= limit) break;
      if (!out.includes(x.name)) out.push(x.name);
    }
    return out;
  }

  /** 评测口径（#3）：ZPD 命中率 + 错题转化率，均由历史作答回放/增量累计 */
  function evalStats() {
    const m = ENG.m || { n: 0, zpd: 0, convHit: 0, convTrial: 0, sumP: 0 };
    return {
      n: m.n,
      zpdHit: m.n ? m.zpd / m.n : null,             // 出给你的题里，预测正确率落在 60%~90% 的比例
      conversion: m.convTrial ? m.convHit / m.convTrial : null, // 错过的考点，下次做对它 的比例
      avgP: m.n ? m.sumP / m.n : null,              // 平均预测正确率（太低=太难，太高=太水）
      target: ZPD_TARGET,
    };
  }

  function stats() {
    const n = Object.keys(ENG.kp).length;
    const ev = Object.values(ENG.kp).reduce((s, x) => s + (x.n || 0), 0);
    const qn = Object.values(ENG.q || {}).filter((x) => x.n > 0).length;
    return { kps: n, qs: qn, events: ev, built: ENG.built, eval: evalStats() };
  }

  window.__ENGINE2__ = { ready, ensure, rebuild, recordAnswered, weakList, pick, evalStats, ability, predict, bEstimate, stats, KEY: ENG_KEY, ZPD_TARGET };
})();
