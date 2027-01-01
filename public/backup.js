/**
 * public/backup.js — 数据备份与迁移（App 本地模式）
 *
 * 覆盖三类场景：误删/重装恢复、换手机迁移、升级前留档。
 * 设计说明见项目根「备份方案」：
 *   - 只备份用户数据（records/favorites/notes/custom_banks/skills/agents/prefs）
 *   - 不备份题库、AI 解析缓存、图形题缓存（可重建）
 *   - AI api_key 默认脱敏，用户勾选后才加密迁移
 *   - 自动备份写应用私有目录（Directory.Data），保留最近 4 份
 *
 * 本文件同时导出纯函数（merge/validate/checksum）供 node --test 单测。
 */
'use strict';

import { DEFAULT_VERSION as STORE_VERSION } from './idb-store.js';
import { profilePrefs } from './lib/study-profile.js';
import { bytesToBase64, base64ToBytes, encryptBackup, decryptBackup, protectLocalConfig, readLocalConfig } from './lib/backup-crypto.js';
export { bytesToBase64 } from './lib/backup-crypto.js';

export const FORMAT = 'kaogong-backup';
export const FORMAT_VERSION = 2;
export const APP_VERSION = '1.0.5';

const TABLES = {
  records: ['records','records'], favorites: ['favorites','favorites'], notes: ['notes','notes'],
  essays: ['essays','essays'], customBatches: ['custom_batches','batches'], customQuestions: ['custom_questions','questions'],
};
const PREF_KEYS = ['theme', 'custom_practice_cfg', 'sg_review_v1', 'sg_session_v1', 'sg_lookup_session_v1', 'sg_writing_drafts_v1', 'sg_last_subject', 'sg_profile', 'sg_browse_v1',
  'sg_exam_history_v1', 'sg_diag_v1', 'sg_diag_skipped', 'sg_plan_v1', 'sg_settings_v1', 'sg_pol_read_v1',
  'sg_theta_v1', 'sg_last', 'sg_last_round_rate', 'sg_review_spread_v1', 'sg_review_backfilled'];
const PREF_PREFIXES = ['custom_bank_mode:', 'custom_bank_count:'];
const AUTO_KEEP = 4;
const AUTO_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
const AUTO_ENABLED_KEY = 'backup_auto_enabled';
const AUTO_LAST_KEY = 'backup_auto_last';
const AUTO_SIG_KEY = 'backup_auto_sig';
const AUTO_DIR = 'backups';
const PRE_IMPORT_NAME = 'pre-import-latest.json';
const AGENTS_KEY = 'ai_agents_v1';

const memorySnapshots = new WeakMap(); // 仅供没有 IndexedDB 的测试适配器使用

// ---------- 基础工具 ----------

function capPlugin(name) {
  return (typeof window !== 'undefined' && window.Capacitor && window.Capacitor.Plugins)
    ? window.Capacitor.Plugins[name] : null;
}

function getStore() {
  return (typeof window !== 'undefined' && window.__LOCAL_STORE__) || null;
}

function pad2(n) { return String(n).padStart(2, '0'); }

/** 文件名时间戳：20261107-1930 */
export function stamp(d = new Date()) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
}

function fmtTime(ms) {
  if (!ms) return '—';
  const d = new Date(typeof ms === 'string' && isNaN(Number(ms)) ? ms : Number(ms));
  if (isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export async function sha256Hex(text) {
  if (!(globalThis.crypto && globalThis.crypto.subtle)) {
    throw new Error('当前环境不支持 SHA-256 校验');
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function gzipBytes(bytes) {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch { return null; }
}

async function gunzipBytes(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new Error('当前环境不支持 gzip 解压');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function downloadBytes(bytes, filename) {
  const blob = new Blob([bytes], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ---------- 数据采集 ----------

function loadAgentsRaw() {
  try {
    const raw = JSON.parse(localStorage.getItem(AGENTS_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}

/** 智能体配置：默认把 api_key 置空并标记 has_key，勾选后才加密迁移 */
function exportAgents(includeKeys) {
  const raw = loadAgentsRaw();
  return Object.keys(raw).map((id) => {
    const a = { ...raw[id], id: raw[id].id ?? id };
    const key = String(a.api_key || '');
    if (!includeKeys && key) {
      a.api_key = '';
      a._has_key = true;
    } else {
      a._has_key = !!key;
    }
    return a;
  });
}

function exportPrefs() {
  const out = {};
  for (const k of PREF_KEYS) {
    const v = localStorage.getItem(k);
    if (v != null) out[k] = v;
  }
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k) continue;
    if (PREF_PREFIXES.some((p) => k.startsWith(p))) {
      const v = localStorage.getItem(k);
      if (v != null) out[k] = v;
    }
  }
  return profilePrefs(out);
}

/**
 * 采集用户数据。
 * @param {object} store IndexedDB 适配器（window.__LOCAL_STORE__）
 * @param {{includeImages?:boolean, includeKeys?:boolean}} [opts]
 */
export async function collectData(store, opts = {}) {
  const includeImages = opts.includeImages !== false;
  const includeKeys = opts.includeKeys === true;
  const records = await store.getAll('records');
  const essays = await store.getAll('essays');
  const favorites = await store.getAll('favorites');
  const notes = await store.getAll('notes');
  const customBatches = await store.getAll('custom_batches');
  let customQuestions = await store.getAll('custom_questions');
  if (!includeImages) customQuestions = customQuestions.map((q) => ({ ...q, images: [] }));

  const skills = typeof indexedDB === 'undefined' ? [] : await (await import('./ai-local.js')).exportUserSkills();
  return {
    records,
    essays,
    favorites,
    notes,
    customBatches,
    customQuestions,
    skills,
    agents: exportAgents(includeKeys),
    prefs: exportPrefs(),
  };
}

export function countImages(customQuestions) {
  let n = 0;
  for (const q of customQuestions || []) {
    if (Array.isArray(q.images)) n += q.images.length;
  }
  return n;
}

export function makeCounts(data) {
  return {
    records: (data.records || []).length,
    essays: (data.essays || []).length,
    favorites: (data.favorites || []).length,
    notes: (data.notes || []).length,
    customBatches: (data.customBatches || []).length,
    customQuestions: (data.customQuestions || []).length,
    skills: (data.skills || []).length,
    agents: (data.agents || []).length,
    images: countImages(data.customQuestions),
  };
}

/** 用已采集的数据组装完整备份对象（含校验值）；UI 部分导出与全量导出共用 */
export async function buildPayloadFromData(data, opts = {}) {
  if (data.prefs) data = { ...data, prefs: profilePrefs(data.prefs) };
  if (opts.includeKeys !== true && Array.isArray(data.agents) && data.agents.some(a => a?.api_key)) {
    data = { ...data, agents: data.agents.map(a => a?.api_key ? { ...a, api_key:'', _has_key:true } : a) };
  }
  const checksum = await sha256Hex(JSON.stringify(data));
  return {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    appVersion: APP_VERSION,
    dbVersion: globalThis.NativeDB?.getDbVersion?.() || null,
    storeVersion: STORE_VERSION,
    sections: Object.keys(data),

    device: typeof navigator !== 'undefined' ? (navigator.userAgent || '') : '',
    options: {
      includeImages: opts.includeImages !== false,
      includeKeys: opts.includeKeys === true,
    },
    counts: makeCounts(data),
    checksum,
    data,
  };
}

/** 组装完整备份对象（含校验值） */
export async function buildPayload(store, opts = {}) {
  return buildPayloadFromData(await collectData(store, opts), opts);
}

// ---------- 校验 ----------

export async function validatePayload(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('备份文件内容为空或格式错误');
  if (payload.format !== FORMAT) throw new Error('这不是上岸的备份文件');
  const ver = Number(payload.formatVersion);
  if (!Number.isSafeInteger(ver) || ver < 1) throw new Error('备份文件版本号无效');
  if (ver > FORMAT_VERSION) throw new Error(`备份版本 ${ver} 高于当前 App 支持的 ${FORMAT_VERSION}，请先升级 App`);
  if (!payload.data || typeof payload.data !== 'object' || Array.isArray(payload.data)) throw new Error('备份文件缺少 data 字段');
  for (const k of [...Object.keys(TABLES), 'skills', 'agents']) {
    if (payload.data[k] != null && !Array.isArray(payload.data[k])) throw new Error(`data.${k} 不是数组`);
  }
  if (payload.data.prefs != null && (typeof payload.data.prefs !== 'object' || Array.isArray(payload.data.prefs))) throw new Error('data.prefs 格式错误');
  if (!payload.checksum) throw new Error('备份文件缺少校验值，无法确认完整性');
  const actual = await sha256Hex(JSON.stringify(payload.data));
  if (actual !== payload.checksum) throw new Error('校验失败：备份文件可能已损坏或被修改');
  return true;
}

// ---------- 合并计划 ----------

import { buildPlan } from './lib/backup-plan.js';
export { buildPlan, questionHash, recordKey } from './lib/backup-plan.js';

export async function planImport(store, data, mode = 'merge') {
  const current = mode === 'replace' ? {} : await collectData(store, { includeImages: true });
  return buildPlan(current, data.prefs ? { ...data, prefs:profilePrefs(data.prefs,true) } : data, mode);
}

// ---------- 导入执行 ----------

async function readPreImportSnapshot(store = getStore()) {
  if (store?.journalRead) {
    const current = await store.journalRead('undo');
    if (current !== undefined) return current;
  } else if (memorySnapshots.has(store)) return memorySnapshots.get(store);
  // 只读兼容旧版设备的导入前快照，新的恢复点不再写入明文文件。
  const FS = capPlugin('Filesystem');
  if (FS) {
    for (const name of [PRE_IMPORT_NAME, PRE_IMPORT_NAME + '.gz']) {
      try {
        const isGz = name.endsWith('.gz');
        const r = await FS.readFile({
          path: `${AUTO_DIR}/${name}`,
          directory: 'DATA',
          ...(isGz ? {} : { encoding: 'utf8' }),
        });
        if (!r || !r.data) continue;
        const text = isGz
          ? new TextDecoder().decode(await gunzipBytes(base64ToBytes(String(r.data))))
          : String(r.data);
        return JSON.parse(text);
      } catch { /* 试下一个 */ }
    }
  }
  return null;
}

export async function hasUndoSnapshot(store = getStore()) {
  return !!(await readPreImportSnapshot(store));
}

const allowedPref = key => PREF_KEYS.includes(key) || PREF_PREFIXES.some(prefix => key.startsWith(prefix));
const owns = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function validateRows(data, mode) {
  if (!['replace','merge'].includes(mode)) throw new Error('未知导入方式');
  const keys = Object.keys(data);
  if (!keys.some(k => k in TABLES || ['skills','agents','prefs'].includes(k))) throw new Error('备份没有可导入的数据');
  for (const name of [...Object.keys(TABLES), 'skills', 'agents']) {
    if (owns(data,name) && !Array.isArray(data[name])) throw new Error('数据分区无效 ' + name);
    const seen = new Set();
    for (const row of data[name] || []) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('损坏的数据行 ' + name);
      const qid = row.question_id;
      if (['records','notes','favorites'].includes(name) && (qid == null || !['number','string'].includes(typeof qid) || String(qid).trim() === '')) throw new Error('缺少题号 ' + name);
      if (name === 'skills' && (typeof row.name !== 'string' || !row.name.trim())) throw new Error('技能缺少名称');
      if (name === 'agents' && (!/^[\w.-]+$/.test(String(row.id)) || row.id == null || ['constructor','__proto__','prototype'].includes(String(row.id)))) throw new Error('智能体编号异常');
      if (name.startsWith('custom') && (!Number.isSafeInteger(+row.id) || +row.id < 1)) throw new Error('自定义编号错误');
      const key = ['notes','favorites'].includes(name) ? qid : name === 'skills' ? row.name : row.id;
      if (key != null && seen.has(String(key))) throw new Error('备份有重复编号 ' + name);
      if (key != null) seen.add(String(key));
    }
  }
  if (owns(data, 'customBatches') !== owns(data, 'customQuestions')) throw new Error('自定义题库分区不完整');
  const batches = new Set((data.customBatches || []).map(row => Number(row.id)));
  if (data.customQuestions?.some(row => !batches.has(+row.batch_id))) throw new Error('自定义题缺少所属批次');
}

// 独立于主库的两处存储。恢复时先去掉本次新增的键以释放空间，再逐项还原。
function restorePrefs(prefs) {
  prefs = profilePrefs(prefs,true);
  for (const key of Object.keys(exportPrefs())) if (!owns(prefs,key)) localStorage.removeItem(key);
  for (const [key,value] of Object.entries(prefs)) if (allowedPref(key) && localStorage.getItem(key) !== String(value)) localStorage.setItem(key, String(value));
}

function restoreAgents(value) {
  if (value == null) localStorage.removeItem(AGENTS_KEY);
  else if (value !== localStorage.getItem(AGENTS_KEY)) localStorage.setItem(AGENTS_KEY,value);
}

async function applyExternal(plan, data, replace, opts) {
  if (owns(data,'skills') && typeof indexedDB !== 'undefined') {
    const mod = await import('./ai-local.js');
    await mod.importUserSkills(plan.skills.rows, { replace });
  }
  if (opts.undo && opts.rawAgents !== undefined) restoreAgents(opts.rawAgents);
  else if (owns(data, 'agents')) {
    const old = loadAgentsRaw();
    const next = Object.assign(Object.create(null), replace ? {} : old);
    if (!replace && opts.allowKeys) {
      for (const agent of data.agents) {
        const prev = old[agent.id];
        if (prev && !prev.api_key && agent.api_key && prev.base_url === agent.base_url) {
          next[agent.id] = { ...prev, api_key: agent.api_key };
        }
      }
    }
    for (const agent of plan.agents.rows) {
      const { _has_key, ...value } = agent;
      const prev = old[agent.id];
      if (!opts.allowKeys) value.api_key = '';
      if (!value.api_key && prev?.api_key && !opts.undo) {
        // 脱敏包不能把本机凭据交给一个不同的接口。
        if (prev.base_url !== value.base_url) { next[agent.id] = prev; continue; }
        value.api_key = prev.api_key;
      }
      next[agent.id] = value;
    }
    if (!opts.allowKeys) for (const [id, value] of Object.entries(old)) {
      if (value?.api_key && !owns(next,id)) next[id] = value;
    }
    restoreAgents(JSON.stringify(next));
  }
  if (data.prefs) {
    const prefs = Object.fromEntries(plan.prefs.rows.filter(([k]) => allowedPref(k)));
    if (replace && opts.completePrefs) restorePrefs(prefs);
    else for (const [k,v] of Object.entries(prefs)) localStorage.setItem(k, String(v));
  }
}

async function rollbackExternal(store, entry) {
  const { snapshot } = entry;
  await validatePayload(snapshot);
  const originalConfig = entry.agents ? await readLocalConfig(store, snapshot.rawAgents) : null;
  if (entry.prefs || entry.agents) {
    if (entry.agents) restoreAgents(null);
    if (entry.prefs) restorePrefs(snapshot.data.prefs);
    if (entry.agents) restoreAgents(originalConfig);
  }
  if (entry.skills && typeof indexedDB !== 'undefined') {
    await (await import('./ai-local.js')).importUserSkills(snapshot.data.skills, { replace: true });
  }
}

// Web Locks 只保护跨页面的导入和启动恢复，普通作答并发由 revision 检测。
let busy = false;
async function withImportLock(task) {
  if (busy) throw new Error('正在导入，请稍候');
  busy = true;
  try {
    if (globalThis.navigator?.locks?.request) return await navigator.locks.request('shangan-backup', task);
    return await task();
  } finally { busy = false; }
}

async function rollbackPending(store) {
  const pending = await store.journalRead?.('pending');
  if (!pending) return false;
  await rollbackExternal(store, pending);
  await store.cancelImport(pending.token);
  return true;
}

export function recoverInterruptedImport(store) {
  return withImportLock(() => rollbackPending(store));
}

// 不支持事务的内存适配器也要能在故障注入后恢复原行。正式 WebView 始终走 commitImport。
async function applyMemoryTables(store, tables, replace, previous) {
  try {
    for (const [kind,rows] of Object.entries(tables)) {
      if (replace) await store.clear(kind);
      if (rows.length) await store.putMany(kind,rows);
    }
  } catch (error) {
    for (const [section,[kind]] of Object.entries(TABLES)) {
      if (!owns(tables,kind)) continue;
      await store.clear(kind);
      for (const row of previous[section] || []) await store.put(kind,row);
    }
    throw error;
  }
}

async function applyLocked(store, payload, mode, opts) {
  await validatePayload(payload);
  // 旧版勾选部分导出时会用 [] 代替未勾选的分区，不能据此清空本机对应表。
  const data = { ...payload.data };
  if (data.prefs) data.prefs = profilePrefs(data.prefs,true);
  const replace = mode === 'replace';
  if (replace && Number(payload.formatVersion) === 1 && !opts.undo) {
    for (const [key, value] of Object.entries(data)) {
      if (Array.isArray(value) && !value.length && !['customQuestions','customBatches'].includes(key)) delete data[key];
    }
    if (!data.customBatches?.length && !data.customQuestions?.length) { delete data.customBatches; delete data.customQuestions; }
  }
  if (!opts.undo) validateRows(data, mode);
  await rollbackPending(store);
  const revision = await store.journalRead?.('revision');
  const current = await collectData(store, { includeImages: true, includeKeys: false });
  if (replace && !opts.undo && owns(data,'customQuestions') && ['records','notes','favorites','essays'].some(key =>
    !owns(data,key) && current[key].some(row => /^custom-/.test(row.question_id)))) {
    throw new Error('本机有依赖现有自定义题的记录，请选择合并或使用完整备份');
  }
  const plan = buildPlan(current, data, mode);
  const tables = {};
  for (const [section,[kind,key]] of Object.entries(TABLES)) {
    if (owns(data,section)) tables[kind] = plan[key].rows;
  }
  const snapshot = await buildPayloadFromData(current);
  const rawAgents = localStorage.getItem(AGENTS_KEY);
  snapshot.rawAgents = await protectLocalConfig(store, rawAgents);
  const entry = {
    snapshot, revision, token: crypto.randomUUID?.() || stamp() + Math.random(),
    skills: owns(data,'skills'), prefs: owns(data,'prefs'), agents: owns(data,'agents'),
  };
  if (store.commitImport) await store.prepareImport(entry);
  try {
    if (store.commitImport) {
      const saved = await store.journalRead('pending');
      if (saved?.token !== entry.token || saved.snapshot.checksum !== snapshot.checksum) throw new Error('恢复点校验失败');
      await validatePayload(saved.snapshot);
      if (await readLocalConfig(store, saved.snapshot.rawAgents) !== rawAgents) throw new Error('恢复点配置校验失败');
    }
    await applyExternal(plan,data,replace,{ ...opts, completePrefs: payload.formatVersion >= 2 });
    if (store.commitImport) await store.commitImport(entry.token, tables, replace, opts.undo);
    else {
      await applyMemoryTables(store,tables,replace,current);
      memorySnapshots.set(store,opts.undo ? null : snapshot);
    }
  } catch (error) {
    try {
      await rollbackExternal(store, entry);
      if (store.commitImport) await store.cancelImport(entry.token);
    } catch (recovery) {
      throw new Error('未提交导入，恢复点已保留，请重新打开应用重试。' + recovery.message);
    }
    throw error;
  }
  return {
    records: plan.records.add, essays: plan.essays.add, favorites: plan.favorites.add,
    notes: plan.notes.add + plan.notes.update, customBatches: plan.batches.add,
    customQuestions: plan.questions.add, skills: plan.skills.add,
    skipped: Object.values(plan).reduce((sum, item) => sum + item.skip, 0),
  };
}

export function applyImport(store, payload, mode = 'merge', opts = {}) {
  return withImportLock(() => applyLocked(store, payload, mode, { allowKeys: opts.allowKeys === true }));
}

export function undoLastImport(store) {
  return withImportLock(async () => {
    await rollbackPending(store);
    const snap = await readPreImportSnapshot(store);
    if (!snap) throw new Error('没有可撤销的导入记录');
    await applyLocked(store, snap, 'replace', { undo:true, allowKeys:true, rawAgents:await readLocalConfig(store, snap.rawAgents) });
    return true;
  });
}

/** 由用户显式输入密码，不回显、不写入存储。 */
export function requestBackupPassword(creating) {
  return new Promise((resolve, reject) => {
    const layer = document.createElement('div');
    layer.setAttribute('role','dialog');
    layer.setAttribute('aria-modal','true');
    layer.style.cssText = 'position:fixed;inset:0;z-index:2147483646;background:#0008;display:grid;place-items:center;padding:22px';
    const form = document.createElement('form');
    form.style.cssText = 'background:var(--card,#fff);color:var(--text,#20242c);padding:20px;border-radius:18px;width:min(360px,100%);box-sizing:border-box';
    const heading = document.createElement('strong');
    heading.textContent = creating ? '为备份文件设置密码' : '请输入备份密码';
    const hint = document.createElement('p');
    hint.textContent = creating ? '至少 10 个字符。请单独保存密码，忘记密码将无法导入此文件。' : '解密成功后可先预览，不会直接覆盖本机数据。';
    form.append(heading, hint);
    const input = (label) => {
      const node = document.createElement('input');
      node.type = 'password'; node.placeholder = label; node.required = true;
      node.setAttribute('aria-label',label);
      node.autocomplete = creating ? 'new-password' : 'current-password';
      node.style.cssText = 'display:block;font-size:16px;width:100%;padding:12px 8px;margin-bottom:10px;box-sizing:border-box;border:1px solid #aaa;border-radius:8px';
      form.appendChild(node); return node;
    };
    const pass = input('备份密码');
    const again = creating ? input('再输入一次') : null;
    const send = document.createElement('button');
    send.type = 'submit'; send.className = 'btn btn-primary'; send.textContent = creating ? '加密导出' : '解密预览';
    const cancel = document.createElement('button');
    cancel.type = 'button'; cancel.className = 'btn btn-ghost'; cancel.textContent = '取消';
    const dismiss = () => { pass.value = ''; if (again) again.value = ''; layer.remove(); };
    cancel.onclick = () => { dismiss(); reject(new Error('已取消')); };
    layer.onkeydown = (event) => { if (event.key === 'Escape') cancel.click(); };
    form.onsubmit = (event) => {
      event.preventDefault();
      if (pass.value.length < 10) { hint.textContent = '备份密码至少需要 10 个字符'; return; }
      if (again && pass.value !== again.value) { hint.textContent = '两次密码不一致，请重新输入'; return; }
      const value = pass.value;
      dismiss(); resolve(value);
    };
    form.append(send,cancel); layer.appendChild(form); document.body.appendChild(layer); pass.focus();
  });
}

// 未选的分区不出现在 data 中，明确导出空分区时才写 []。
export async function selectedPayload(store, opts = {}) {
  const includeKeys = opts.includeKeys === true;
  const data = await collectData(store, { ...opts, includeKeys });
  if (opts.includeRecords === false) {
    for (const key of ['records','essays','favorites','notes','prefs']) delete data[key];
  }
  if (opts.includeCustom === false) {
    delete data.customBatches; delete data.customQuestions;
    if (['records','essays','favorites','notes'].some(section => data[section]?.some(row => /^custom-/.test(row.question_id)))
       || Object.values(data.prefs || {}).some(value => /"custom-\d+"/.test(String(value)))) {
      throw new Error('所选记录关联了自定义题，请同时勾选自定义题库，避免导入后题号错位');
    }
  }
  if (opts.includeSkills === false) delete data.skills;
  if (opts.includeKeys !== true && opts.includeConfig === false) delete data.agents;
  return buildPayloadFromData(data, { ...opts, includeKeys });
}

/** 导出并分享/下载。只有加密文件允许携带密钥。 */
export async function exportBackup(store, opts = {}) {
  const password = opts.includeKeys ? (opts.password || await requestBackupPassword(true)) : null;
  const payload = await selectedPayload(store, opts);
  const protectedFile = opts.includeKeys ? await encryptBackup(payload,password) : payload;
  let bytes = new TextEncoder().encode(JSON.stringify(protectedFile));
  let filename = 'kaogong-backup-' + stamp() + '-' + Date.now() + (opts.includeKeys ? '.encrypted' : '') + '.json';
  if (bytes.length > 8 * 1024 * 1024) {
    const gz = await gzipBytes(bytes);
    if (gz) { bytes = gz; filename += '.gz'; }
  }

  const FS = capPlugin('Filesystem');
  const Share = capPlugin('Share');
  const result = { filename, bytes: bytes.length, counts: payload.counts, shared: false, downloaded: false };

  if (FS) {
    const path = `exports/${filename}`;
    await FS.mkdir({ path: 'exports', directory: 'CACHE', recursive: true }).catch(() => {});
    await FS.writeFile({ path, data: bytesToBase64(bytes), directory: 'CACHE' });
    const uriRes = await FS.getUri({ path, directory: 'CACHE' });
    result.uri = uriRes && uriRes.uri;
    if (Share && result.uri) {
      // files 走 FileProvider（Android 上 url=file:// 往往只当文本分享，附件必须用 files）
      await Share.share({ title: '考公刷题备份', files: [result.uri], dialogTitle: '保存或分享备份文件' });
      result.shared = true;
    }
  } else {
    downloadBytes(bytes, filename);
    result.downloaded = true;
  }
  return result;
}

/** 读取用户选择的备份文件（支持 .json 与 .json.gz） */
export async function readBackupFile(file, password = () => requestBackupPassword(false)) {
  if (!file) throw new Error('未选择文件');
  let bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = await gunzipBytes(bytes);
  let payload;
  try {
    payload = JSON.parse(new TextDecoder('utf-8').decode(bytes));
  } catch {
    throw new Error('文件不是有效的 JSON（可能已损坏）');
  }
  payload = await decryptBackup(payload, password);
  await validatePayload(payload);
  return payload;
}

export function confirmKeys(payload) {
  return !!payload.data.agents?.some(agent => agent?.api_key) &&
    confirm('文件包含 AI 密钥。仅在确认文件来自本人时迁移密钥。取消后仍会导入其他已选数据。');
}

export function pickBackupFile() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    // 不按扩展名/MIME 过滤：部分安卓文件选择器会把 .json 当成未知类型直接隐藏；
    // 安全性由 readBackupFile() 的 format/version/checksum 校验保证。
    input.accept = '*/*';
    input.style.display = 'none';
    input.onchange = () => {
      const f = input.files && input.files[0];
      input.remove();
      resolve(f || null);
    };
    document.body.appendChild(input);
    input.click();
  });
}

// ---------- 自动备份 ----------

const inFlight = new WeakMap();

export function autoBackupEnabled() {
  return localStorage.getItem(AUTO_ENABLED_KEY) !== '0';
}

export function setAutoBackupEnabled(on) {
  localStorage.setItem(AUTO_ENABLED_KEY, on ? '1' : '0');
}

export function lastAutoBackupTime() {
  return Number(localStorage.getItem(AUTO_LAST_KEY) || 0);
}

async function pruneAutoBackups(FS) {
  try {
    const r = await FS.readdir({ path: AUTO_DIR, directory: 'DATA' });
    const files = (r.files || [])
      .map((f) => (typeof f === 'string' ? f : f.name))
      .filter((n) => /^auto-.*\.json(\.gz)?$/.test(n))
      .sort()
      .reverse();
    for (const name of files.slice(AUTO_KEEP)) {
      await FS.deleteFile({ path: `${AUTO_DIR}/${name}`, directory: 'DATA' }).catch(() => {});
    }
  } catch { /* 目录不存在时忽略 */ }
}

/**
 * 启动后调用：满足「已开启 + 距上次 ≥7 天 + 数据有变化」时写一份自动备份。
 * 应用私有目录可扛误删/崩溃/覆盖安装，但卸载会被系统清除 —— 所以仍需定期手动导出。
 */
export async function maybeAutoBackup(store, opts = {}) {
  if (!store || !capPlugin('Filesystem') || busy) return null;
  if (inFlight.has(store)) return inFlight.get(store);
  const work = runAutoBackup(store,opts);
  inFlight.set(store,work);
  try { return await work; } finally { inFlight.delete(store); }
}

async function runAutoBackup(store, opts) {
  const force = !!opts.force;
  if (!force && !autoBackupEnabled()) return null;
  const last = lastAutoBackupTime();
  if (!force && last && Date.now() - last < AUTO_INTERVAL_MS) return null;

  const revision = await store.journalRead?.('revision');
  const payload = await buildPayload(store, { includeImages:true, includeKeys:false });
  const sig = payload.checksum;
  if (!force && sig === localStorage.getItem(AUTO_SIG_KEY)) return null;
  if (!Object.values(payload.counts).some(Number) && !Object.keys(payload.data.prefs).length) return null;
  if (busy || revision !== await store.journalRead?.('revision')) return null;
  const text = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(text);
  let data = text;
  const stem = AUTO_DIR + '/auto-' + stamp() + '-' + Date.now();
  let name = stem + '.json';
  if (bytes.length > 6 * 1024 * 1024) {
    const gz = await gzipBytes(bytes);
    if (gz) { data = bytesToBase64(gz); name = stem + '.json.gz'; }
  }

  const FS = capPlugin('Filesystem');
  if (!FS) return null; // 浏览器模式不写自动备份（无法静默落盘）
  await FS.mkdir({ path: AUTO_DIR, directory: 'DATA', recursive: true }).catch(() => {});
  await FS.writeFile({ path: name, data, directory: 'DATA', ...(name.endsWith('.gz') ? {} : { encoding: 'utf8' }) });
  const readBack = await readAutoBackup(name.slice(AUTO_DIR.length + 1));
  if (readBack.checksum !== sig) throw new Error('回读备份与原数据不一致');
  await pruneAutoBackups(FS);
  localStorage.setItem(AUTO_LAST_KEY, String(Date.now()));
  localStorage.setItem(AUTO_SIG_KEY, sig);
  return { name, bytes: bytes.length };
}

export async function listAutoBackups() {
  const FS = capPlugin('Filesystem');
  if (!FS) return [];
  try {
    const r = await FS.readdir({ path: AUTO_DIR, directory: 'DATA' });
    return (r.files || [])
      .map((f) => (typeof f === 'string' ? f : f.name))
      .filter((n) => /^auto-.*\.json(\.gz)?$/.test(n))
      .sort()
      .reverse();
  } catch { return []; }
}

export async function readAutoBackup(name) {
  if (!/^auto-[\d-]+\.json(\.gz)?$/.test(name)) throw new Error('备份文件名无效');
  const FS = capPlugin('Filesystem');
  if (!FS) throw new Error('当前环境不支持读取自动备份');
  const isGz = name.endsWith('.gz');
  const r = await FS.readFile({
    path: `${AUTO_DIR}/${name}`,
    directory: 'DATA',
    ...(isGz ? {} : { encoding: 'utf8' }),
  });
  const text = isGz
    ? new TextDecoder().decode(await gunzipBytes(base64ToBytes(String(r.data))))
    : String(r.data || '');
  const payload = JSON.parse(text);
  await validatePayload(payload);
  return payload;
}

// ---------- 页面 ----------

function badge(n, cls = '') {
  return `<span class="tag ${cls}" style="margin-left:6px">${n}</span>`;
}

/**
 * 渲染「数据与备份」页。
 * @param {object} ctx {view, el, ico, esc, toast}
 */
export async function renderBackupPage(ctx) {
  const { view, el, ico, esc, toast } = ctx;
  const store = getStore();
  if (!store) {
    view.innerHTML = `<div class="empty"><span class="empty-ico">${ico('alert', 40)}</span>数据备份仅支持 App 本地模式<br>请从手机 App 打开此页面</div>`;
    return;
  }

  view.innerHTML = '<div class="spinner"></div>';
  let data;
  try {
    data = await collectData(store, { includeImages: true, includeKeys: false });
  } catch (e) {
    view.innerHTML = `<div class="empty">读取本地数据失败：${esc(e.message)}</div>`;
    return;
  }
  const wrong = data.records.filter((r) => r.is_correct === 0).length;
  const imageCount = countImages(data.customQuestions);
  const autoLast = lastAutoBackupTime();
  const undoReady = await hasUndoSnapshot();

  view.innerHTML = '';

  // 数据概览
  const card = el('div', 'card', `
    <h3>${ico('chart', 16)} 当前数据</h3>
    <div class="li-sub">做题记录 ${badge(data.records.length)} · 错题 ${badge(wrong)}</div>
    <div class="li-sub">收藏 ${badge(data.favorites.length)} · 笔记 ${badge(data.notes.length)}</div>
    <div class="li-sub">自定义题库 ${badge(data.customBatches.length)} 批 / ${badge(data.customQuestions.length)} 题${imageCount ? ` · 图片 ${imageCount} 张` : ''}</div>
    <div class="li-sub">技能库 ${badge(data.skills.length)} 个 · AI 智能体 ${badge(data.agents.length)} 个</div>
    <div style="display:flex;gap:8px;margin-top:14px">
      <button class="btn btn-primary" id="bk-export" style="flex:1">${ico('save', 15)} 导出备份</button>
      <button class="btn btn-ghost" id="bk-import" style="flex:1">${ico('folder', 15)} 导入备份</button>
    </div>
    <div class="li-tip" style="margin-top:10px">${ico('lightbulb', 13)} 备份包含错题/收藏/笔记/自定义题库/技能/AI 配置；不包含题库本身和图片缓存</div>
  `);
  view.appendChild(card);

  // 自动备份
  const autoOn = autoBackupEnabled();
  const autoCard = el('div', 'card', `
    <h3>${ico('history', 16)} 自动备份</h3>
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin:6px 0 4px">
      <div>
        <div style="font-size:14px;font-weight:600">每周自动备份</div>
        <div class="li-sub" style="margin:2px 0 0">上次：${fmtTime(autoLast)}</div>
      </div>
      <label class="switch" style="display:inline-flex;align-items:center;gap:8px;flex:0 0 auto">
        <input type="checkbox" id="bk-auto-toggle" ${autoOn ? 'checked' : ''}>
      </label>
    </div>
    <div class="li-tip">${ico('alert', 13)} 自动备份存在应用私有目录：能恢复误删和覆盖安装，但<b>卸载 App 会被清除</b>。换机/卸载前请手动导出到网盘或微信。</div>
    <div style="display:flex;gap:8px;margin-top:12px">
      <button class="btn btn-ghost" id="bk-auto-now" style="flex:1">${ico('refresh', 15)} 立即备份</button>
      <button class="btn btn-ghost" id="bk-auto-restore" style="flex:1">${ico('history', 15)} 从备份恢复</button>
    </div>
    ${undoReady ? `<button class="btn btn-ghost btn-block" id="bk-undo" style="margin-top:8px;color:var(--red)">${ico('repeat', 15)} 撤销上次导入</button>` : ''}
  `);
  view.appendChild(autoCard);

  // ---- 导出 ----
  const exportSheet = () => {
    const overlay = el('div', 'sheet-overlay');
    overlay.innerHTML = `
      <div class="sheet">
        <div class="sheet-head"><b>${ico('save', 16)} 导出备份</b><button class="sheet-close">✕</button></div>
        <div class="cfg-group">选择导出内容</div>
        <label style="display:flex;align-items:center;gap:10px;padding:10px 0"><input type="checkbox" id="bk-opt-records" checked> 做题记录、错题、收藏、笔记</label>
        <label style="display:flex;align-items:center;gap:10px;padding:10px 0"><input type="checkbox" id="bk-opt-custom" checked> 自定义题库（含题目图片）</label>
        <label style="display:flex;align-items:center;gap:10px;padding:10px 0"><input type="checkbox" id="bk-opt-skills" checked> 技能库</label>
        <label style="display:flex;align-items:center;gap:10px;padding:10px 0"><input type="checkbox" id="bk-opt-keys"> 包含 AI API Key（需要设置文件密码）</label>
        <div class="li-tip" style="margin:6px 0 12px">${ico('alert', 13)} 备份文件可能包含你的作答与笔记，请只发给自己</div>
        <button class="btn btn-primary btn-block" id="bk-export-go">${ico('save', 15)} 生成并分享</button>
      </div>`;
    view.appendChild(overlay);
    overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
    overlay.querySelector('#bk-export-go').onclick = async (ev) => {
      const btn = ev.currentTarget;
      const includeRecords = overlay.querySelector('#bk-opt-records').checked;
      const includeCustom = overlay.querySelector('#bk-opt-custom').checked;
      const includeSkills = overlay.querySelector('#bk-opt-skills').checked;
      const includeKeys = overlay.querySelector('#bk-opt-keys').checked;
      if (!includeRecords && !includeCustom && !includeSkills) { toast('至少选择一项内容'); return; }
      btn.disabled = true;
      btn.textContent = '正在生成…';
      try {
        const result = await exportBackup(store,{includeKeys,includeRecords,includeCustom,includeSkills});
        toast(result.downloaded ? '备份已开始下载' : '已生成 ' + result.filename);
        overlay.remove();
      } catch (e) {
        toast('导出失败：' + e.message);
        btn.disabled = false;
        btn.textContent = '生成并分享';
      }
    };
  };

  // ---- 导入预览 ----
  const openPreview = async (payload, filename, mode = 'merge') => {
    const plan = await planImport(store, payload.data, mode);
    const overlay = el('div', 'sheet-overlay');
    overlay.innerHTML = `
      <div class="sheet">
        <div class="sheet-head"><b>${ico('folder', 16)} 导入预览</b><button class="sheet-close">✕</button></div>
        <div class="li-sub" style="margin-bottom:4px">${esc(filename || '备份文件')}</div>
        <div class="li-sub">导出时间：${esc(fmtTime(payload.exportedAt))} · 版本 ${esc(payload.appVersion || '—')}</div>
        <div style="margin:12px 0 4px;font-weight:700">将导入</div>
        <div class="li-sub">记录 +${plan.records.add}${plan.records.skip ? ` · 已存在 ${plan.records.skip}` : ''}</div>
        <div class="li-sub">收藏 +${plan.favorites.add}${plan.favorites.skip ? ` · 已存在 ${plan.favorites.skip}` : ''}</div>
        <div class="li-sub">笔记 +${plan.notes.add}${plan.notes.update ? ` · 更新 ${plan.notes.update}` : ''}${plan.notes.skip ? ` · 跳过 ${plan.notes.skip}` : ''}</div>
        <div class="li-sub">自定义题库 +${plan.batches.add} 批 / +${plan.questions.add} 题${plan.questions.skip ? ` · 跳过 ${plan.questions.skip}` : ''}</div>
        <div class="li-sub">技能 +${plan.skills.add}${plan.skills.skip ? ` · 已存在 ${plan.skills.skip}` : ''}</div>
        <div class="li-tip" style="margin:10px 0 12px">${ico('alert', 13)} 导入前会自动保存一份当前数据快照，可在本页撤销</div>
        <div style="display:flex;gap:8px">
          <button class="btn btn-primary" id="bk-do-merge" style="flex:1">合并导入</button>
          <button class="btn btn-ghost" id="bk-do-replace" style="flex:1;color:var(--red)">覆盖本地</button>
        </div>
      </div>`;
    view.appendChild(overlay);
    overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };

    const run = async (btn, mode2) => {
      if (mode2 === 'replace' && !confirm('将用文件中包含的分区替换本机对应数据，确定继续？')) return;
      btn.disabled = true;
      btn.textContent = '正在导入…';
      try {
        const r = await applyImport(store, payload, mode2, { allowKeys:confirmKeys(payload) });
        overlay.remove();
        toast(`导入完成：记录 ${r.records} / 收藏 ${r.favorites} / 笔记 ${r.notes} / 自定义题 ${r.customQuestions}`);
        setTimeout(() => location.reload(), 1200);
      } catch (e) {
        toast('导入失败：' + e.message);
        btn.disabled = false;
        btn.textContent = mode2 === 'replace' ? '覆盖本地' : '合并导入';
      }
    };
    overlay.querySelector('#bk-do-merge').onclick = (e) => run(e.currentTarget, 'merge');
    overlay.querySelector('#bk-do-replace').onclick = (e) => run(e.currentTarget, 'replace');
  };

  // ---- 选择文件 ----
  const startImport = async () => {
    let file;
    try { file = await pickBackupFile(); } catch { return; }
    if (!file) return;
    try {
      const payload = await readBackupFile(file);
      await openPreview(payload, file.name, 'merge');
    } catch (e) {
      toast(e.message);
    }
  };

  // ---- 从自动备份恢复 ----
  const openAutoList = async () => {
    const files = await listAutoBackups();
    const overlay = el('div', 'sheet-overlay');
    overlay.innerHTML = `
      <div class="sheet">
        <div class="sheet-head"><b>${ico('history', 16)} 自动备份</b><button class="sheet-close">✕</button></div>
        <div id="bk-auto-list"></div>
      </div>`;
    view.appendChild(overlay);
    overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
    const listEl = overlay.querySelector('#bk-auto-list');
    if (!files.length) {
      listEl.innerHTML = '<div class="empty" style="padding:24px 0">还没有自动备份</div>';
      return;
    }
    for (const name of files) {
      const row = el('div', 'list-item', `
        <div class="li-main">
          <div class="li-title">${esc(name.replace('auto-', '').replace(/\.json(\.gz)?$/, ''))}</div>
          <div class="li-sub">${name.endsWith('.gz') ? '压缩备份' : '备份文件'}</div>
        </div>
      `);
      row.style.cursor = 'pointer';
      row.onclick = async () => {
        try {
          const payload = await readAutoBackup(name);
          overlay.remove();
          await openPreview(payload, name, 'merge');
        } catch (e) { toast('读取失败：' + e.message); }
      };
      listEl.appendChild(row);
    }
  };

  // ---- 事件绑定 ----
  view.querySelector('#bk-export').onclick = exportSheet;
  view.querySelector('#bk-import').onclick = startImport;
  view.querySelector('#bk-auto-toggle').onchange = (e) => {
    setAutoBackupEnabled(e.target.checked);
    toast(e.target.checked ? '已开启每周自动备份' : '已关闭自动备份');
  };
  view.querySelector('#bk-auto-now').onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '正在备份…';
    try {
      const r = await maybeAutoBackup(store, { force: true });
      toast(r ? '自动备份完成' : '当前环境不支持自动备份');
    } catch (e2) {
      toast('备份失败：' + e2.message);
    }
    btn.disabled = false;
    btn.textContent = '立即备份';
  };
  view.querySelector('#bk-auto-restore').onclick = openAutoList;
  const undoBtn = view.querySelector('#bk-undo');
  if (undoBtn) {
    undoBtn.onclick = async () => {
      if (!confirm('撤销上次导入？当前数据会被替换为导入前的快照。')) return;
      undoBtn.disabled = true;
      try {
        await undoLastImport(store);
        toast('已撤销，正在刷新…');
        setTimeout(() => location.reload(), 1000);
      } catch (e) {
        toast(e.message);
        undoBtn.disabled = false;
      }
    };
  }
}
