/**
 * public/idb-store.mjs — IndexedDB 记录存储适配器（阶段 3 交付）
 *
 * 实现 local-api.mjs 定义的存储适配器接口，供浏览器/WebView 使用：
 *   store.getAll(kind)                        → Promise<row[]>
 *   store.put(kind, row)                      → Promise<void>（无 id 自动生成；同 key 覆盖 = 更新）
 *   store.deleteBy(kind, key, value)          → Promise<void>（游标匹配删除）
 *   store.clear(kind)                         → Promise<void>（清空一个 store，测试/重置用）
 *   store.close()                             → Promise<void>（关闭连接，测试用）
 *
 * kind ∈ 'records' | 'favorites'（单用户，无 user_id 列）
 * - records  ：以自动生成 id 为 key 存储（addRecord 去重更新依赖 id 定位）
 * - favorites：以 question_id 为 key 存储（一题一收藏，天然覆盖更新）
 *
 * 与 server 版差异：stats 不落库，由 local-api.mjs aggregateStats 实时聚合。
 * 数据库版本升级：新增 objectStore 或改结构时 version+1，onupgradeneeded 增量建表。
 */
'use strict';

import {alreadySaved} from './lib/records.js';
const DEFAULT_DB = 'kaogong-app';
export const DEFAULT_VERSION = 6; // 仅增表、加索引，保留 v1–5 中的全部行
const JOURNAL = 'import_journal';
const STORES = ['records', 'favorites', 'custom_batches', 'custom_questions', 'notes', 'essays'];

function newId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 数字自增 id（custom_batches / custom_questions 用，与服务端 AUTOINCREMENT 语义一致） */
async function nextNumericId(getAll, kind) {
  const rows = await getAll(kind);
  return rows.reduce((m, r) => Math.max(m, Number(r && r.id) || 0), 0) + 1;
}

/**
 * @param {object} [opts]
 * @param {string} [opts.dbName]   IndexedDB 数据库名（默认 kaogong-app）
 * @param {number} [opts.version]  数据库版本（默认 1）
 */
export function createIdbStore(opts = {}) {
  const dbName = opts.dbName || DEFAULT_DB;
  const version = opts.version || DEFAULT_VERSION;
  let dbPromise = null;
  let history=null, releaseHistory;
  let closed = false;

  function open() {
    if (dbPromise) return dbPromise;
    if (!(typeof indexedDB !== 'undefined' && indexedDB.open)) {
      return Promise.reject(new Error('当前环境不支持 IndexedDB'));
    }
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName, version);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(JOURNAL)) db.createObjectStore(JOURNAL);
        for (const s of STORES) {
          if (!db.objectStoreNames.contains(s)) db.createObjectStore(s); // 无 keyPath，显式 key
        }
        const records = req.transaction.objectStore('records');
        if (!records.indexNames.contains('question_paper_day')) records.createIndex('question_paper_day',['question_id','paper_id','local_day']);
        for (const field of ['question_id','created_at','attempt_id','paper_id','local_day']) {
          if (!records.indexNames.contains(field)) records.createIndex(field, field);
        }
      };
      req.onsuccess = () => {
        req.result.onversionchange = () => { req.result.close(); dbPromise = null; };
        resolve(req.result);
      };
      req.onerror = () => reject(req.error || new Error(`打开 IndexedDB ${dbName} 失败`));
      req.onblocked = () => reject(new Error(`IndexedDB ${dbName} 被其他连接阻塞`));
    });
    return dbPromise;
  }

  /** 在单个事务内操作 objectStore，返回事务完成后的结果 */
  async function tx(kind, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      let t;
      try {
        const mutating = mode === 'readwrite' && kind !== JOURNAL;
        t = db.transaction(mutating ? [kind, JOURNAL] : kind, mode);
        if (mutating) t.objectStore(JOURNAL).put(newId(), 'revision');
      } catch (e) {
        reject(e);
        return;
      }
      const s = t.objectStore(kind);
      let fnResult;
      try {
        fnResult = fn(s);
      } catch (e) {
        t.abort();
        reject(e);
        return;
      }
      t.oncomplete = () => resolve(fnResult);
      t.onerror = () => { /* 等待 abort 才允许外部恢复 */ };
      t.onabort = () => reject(t.error || new Error('事务中止'));
    });
  }

  /** 取行 key：records/essays 用 id（缺失自动生成），favorites/notes 用 question_id，custom_* 用数字自增 id */
  function rowKey(kind, row) {
    if (kind === 'records' || kind === 'essays') {
      if (row.id == null) row.id = newId();
      return row.id;
    }
    if (kind === 'favorites' || kind === 'notes') {
      if (row.question_id == null) throw new Error(`${kind} 行缺少 question_id`);
      return String(row.question_id);
    }
    if (kind === 'custom_batches' || kind === 'custom_questions') {
      if (row.id == null) throw new Error(`${kind} 行缺少 id（应先分配数字自增 id）`);
      return Number(row.id);
    }
    throw new Error(`未知存储 kind: ${kind}`);
  }

  /** 内部：读取某 store 全部行（getAll 方法与 nextId 共用） */
  async function readAll(kind) {
    if (!STORES.includes(kind)) throw new Error(`未知存储 kind: ${kind}`);
    const rows = await tx(kind, 'readonly', (s) => {
      const out = [];
      return new Promise((resolve) => {
        if(typeof s.getAll==='function') {
          const request=s.getAll();
          request.onsuccess=()=>resolve(request.result);
          return;
        }
        const req = s.openCursor();
        req.onsuccess = () => {
          const cur = req.result;
          if (cur) { out.push(cur.value); cur.continue(); }
          else resolve(out);
        };
      });
    });
    return rows;
  }

  // 事务中只排队 IndexedDB 请求。摘要、技能库与 localStorage 在事务外处理。
  async function journalRead(key) {
    let req;
    await tx(JOURNAL, 'readonly', (store) => { req = store.get(key); });
    return req.result;
  }

  async function journalWrite(kinds, execute) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction([JOURNAL, ...kinds], 'readwrite');
      const journal = t.objectStore(JOURNAL);
      const pending = journal.get('pending');
      const revision = journal.get('revision');
      let failure;
      t.oncomplete = () => resolve();
      t.onabort = () => reject(failure || t.error || new Error('导入事务中止'));
      revision.onsuccess = () => {
        try { execute(t, journal, pending.result, revision.result); }
        catch (e) { failure = e; try { t.abort(); } catch { /* 浏览器已中止 */ } }
      };
    });
  }

  return {
    journalRead,
    // 仅供统计和列表只读使用。导入、手动归档、别的页面写入都会改变 revision。
    // 合并同一屏的并行读取，短时间内复用快照，空闲后释放。导出始终重新读库。
    async recordSnapshot() {
      const revision=await journalRead('revision');
      if(!history || history.revision!==revision) {
        const state=history={revision};
        state.promise=readAll('records').then(rows=>state.rows=rows,error=>{
          if(history===state)history=null;
          throw error;
        });
      }
      clearTimeout(releaseHistory);
      releaseHistory=setTimeout(()=>{history=null;},30000);
      return history.promise;
    },
    // 追加、去重与版本号在同一个读写事务中。回调只排 IDB 请求，中途不等待 UI 或桥接 I/O。
    async appendRecords(rows) {
      if (!rows.length) return [];
      const db=await open();
      return new Promise((resolve,reject)=>{
        const t=db.transaction(['records',JOURNAL],'readwrite');
        const records=t.objectStore('records'),journal=t.objectStore(JOURNAL);
        let failure;
        const inserted=[];
        const prior=journal.get('revision'),next=newId();
        t.oncomplete=()=>{
          if(inserted.length && history?.rows && history.revision===prior.result) {
            history.rows.push(...inserted);
            history.revision=next;
          }
          resolve(inserted);
        };
        t.onabort=()=>reject(failure||t.error||Error('作答事务中止'));
        const pending=journal.getKey('pending');
        const counter=journal.get('event_order');
        const reads=rows.map(row=>{
          if(row.attempt_id) return [records.index('attempt_id').get(row.attempt_id),records.get(row.id)];
          const idx=records.index('question_id');
          const requests=[idx.getAll(row.question_id)];
          if(typeof row.question_id==='number') requests.push(idx.getAll(String(row.question_id)));
          return requests;
        });
        reads[reads.length-1].slice(-1)[0].onsuccess=()=>{
          try {
            if(pending.result)throw Error('正在恢复数据，完成后请重试');
            let order=Number(counter.result)||0;
            for(const [i,row] of rows.entries()) {
              const previous=reads[i].flatMap(r=>[r.result].flat()).filter(Boolean);
              if(alreadySaved(row,previous.concat(inserted)))continue;
              const value={...row,id:row.id??newId(),event_order:++order};
              records.add(value,value.id);
              inserted.push(value);
            }
            if(inserted.length) {
              journal.put(order,'event_order');
              journal.put(next,'revision');
            }
          }catch(e){failure=e;try{t.abort();}catch{}}
        };
      });
    },
    async getBackupKey(create) {
      const existing = await journalRead('config-key');
      if (existing) return existing;
      if (!create) throw new Error('本机恢复密钥不可用');
      const key = await crypto.subtle.generateKey({ name:'AES-GCM', length:256 }, false, ['encrypt','decrypt']);
      await tx(JOURNAL, 'readwrite', store => { store.add(key, 'config-key'); });
      return journalRead('config-key');
    },
    async prepareImport(entry) {
      await journalWrite([], (_, journal, pending, revision) => {
        if (pending) throw new Error('已有未结束的导入，请重新打开应用完成恢复');
        if (entry.revision !== revision) throw new Error('准备导入期间数据已变化，请重新预览');
        journal.add(entry, 'pending');
      });
    },
    async cancelImport(token) {
      await journalWrite([], (_, journal, pending) => {
        if (pending?.token !== token) throw new Error('导入标识不匹配');
        journal.delete('pending');
      });
    },
    async commitImport(token, tables, replace, undo) {
      const jobs = Object.entries(tables).map(([kind, rows]) => {
        if (!STORES.includes(kind) || !Array.isArray(rows)) throw new Error('导入表错误 ' + kind);
        const seen = new Set();
        return [kind, rows.map((row) => {
          const value = { ...row };
          const key = rowKey(kind, value);
          if (replace && seen.has(key)) throw new Error('备份中主键重复 ' + kind);
          seen.add(key);
          return {key, value};
        })];
      });
      await journalWrite(jobs.map(([kind]) => kind), (t, journal, pending, revision) => {
        if (!pending || pending.token !== token) throw new Error('找不到本次导入的恢复点');
        if (pending.revision !== revision) throw new Error('导入期间有其他写入，已取消导入');
        for (const [kind, rows] of jobs) {
          const target = t.objectStore(kind);
          if (replace) target.clear();
          for (const { key, value } of rows) target.put(value, key);
        }
        journal.put(undo ? null : pending.snapshot, 'undo');
        journal.delete('pending');
        journal.put(newId(), 'revision');
      });
    },
    async getAll(kind) {
      return readAll(kind);
    },

    async put(kind, row) {
      if (!STORES.includes(kind)) throw new Error(`未知存储 kind: ${kind}`);
      // 先求值 rowKey（records 会在 row 上补 id），再拷贝存储，保证值内含 id
      const key = rowKey(kind, row);
      await tx(kind, 'readwrite', (s) => {
        s.put({ ...row }, key);
      });
    },

    /**
     * 单事务批量写入（导入备份用；逐条 put 会为每行建一个事务，上万条时明显卡顿）。
     * 行内缺少 key 时按 put() 同规则补齐（records 会自动补 id）。
     * @returns {Promise<number>} 实际写入行数
     */
    async putMany(kind, rows) {
      if (!STORES.includes(kind)) throw new Error(`未知存储 kind: ${kind}`);
      if (!Array.isArray(rows) || rows.length === 0) return 0;
      const prepared = rows.map((row) => {
        const value = { ...row };
        return { key: rowKey(kind, value), value };
      });
      await tx(kind, 'readwrite', (s) => {
        for (const p of prepared) s.put(p.value, p.key);
      });
      return prepared.length;
    },

    /** 分配数字自增 id（custom_batches / custom_questions） */
    async nextId(kind) {
      if (!STORES.includes(kind)) throw new Error(`未知存储 kind: ${kind}`);
      const rows = await readAll(kind);
      return rows.reduce((m, r) => Math.max(m, Number(r && r.id) || 0), 0) + 1;
    },

    async deleteBy(kind, key, value) {
      if (!STORES.includes(kind)) throw new Error(`未知存储 kind: ${kind}`);
      if (value == null) return; // 防御：空值不匹配任何行
      await tx(kind, 'readwrite', (s) => {
        return new Promise((resolve) => {
          // 记录以 id 为 key：直接用 key 删除（O(1)）
          if (key === 'id') {
            s.delete(value);
            resolve();
            return;
          }
          // 其余字段：游标匹配删除
          const req = s.openCursor();
          req.onsuccess = () => {
            const cur = req.result;
            if (!cur) { resolve(); return; }
            if (cur.value && cur.value[key] === value) cur.delete();
            cur.continue();
          };
        });
      });
    },

    async clear(kind) {
      if (!STORES.includes(kind)) throw new Error(`未知存储 kind: ${kind}`);
      await tx(kind, 'readwrite', (s) => { s.clear(); });
    },

    async close() {
      clearTimeout(releaseHistory);history=null;
      if (dbPromise) {
        const db = await dbPromise.catch(() => null);
        if (db) db.close();
      }
      dbPromise = null;
      closed = true;
    },
  };
}

// 非 module 环境（file:// 调试 / 内联测试）全局挂载
if (typeof globalThis !== 'undefined' && !globalThis.createIdbStore) {
  globalThis.createIdbStore = createIdbStore;
}
