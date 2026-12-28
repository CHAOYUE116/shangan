// 发布前和回归测试共用。清单只提供到目标版本的直达增量，其他旧版本走全量。
const integer = n => Number.isSafeInteger(n) && n > 0;
const hash = s => typeof s === 'string' && /^[a-f0-9]{64}$/i.test(s);
const version = v => typeof v === 'string' && /^\d+(?:\.\d+){1,3}(?:-\d{8}-\d{4})?$/.test(v);

export function compareVersion(a, b) {
  const parse = s => String(s || '').split(/[^0-9]+/).map(Number);
  const x = parse(a), y = parse(b);
  for (let i=0; i<Math.max(x.length,y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return Math.sign(d);
  }
  return 0;
}
function check(condition, message) {
  if (!condition) throw Error('更新清单不完整，' + message);
}
function artifact(f, key, gzip) {
  check(f && f.url, key + '.url 缺失');
  const urls = [f.url, ...(f.mirrors || []), ...(f.sources || []).map(s=>s.url)];
  for (const value of urls) {
    const u = new URL(value);
    check(u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash &&
      u.pathname.endsWith(gzip ? '.gz' : '.apk') && (!f.name || u.pathname.endsWith('/' + f.name)), key + ' 下载地址不可用');
  }
  check(integer(f.size) && hash(f.sha256), key + ' 的大小或原文摘要无效');
  if (gzip) {
    check(f.gz === true && integer(f.rawSize) && hash(f.gzSha256) && f.gzSha256 !== f.sha256, key + ' 的压缩信息无效');
    check(!f.rawSha256 || f.rawSha256 === f.sha256, key + ' 原文摘要不一致');
    check(!f.gzSize || f.gzSize === f.size, key + ' 压缩大小不一致');
  }
}
export function updateRoute(m, from) {
  if (compareVersion(m.tiku.dbVersion, from) <= 0) return null;
  return (m.tiku.delta || []).find(d => d.from === from && d.to === m.tiku.dbVersion) || m.tiku.full;
}
export function validateManifest(m) {
  const t = m?.tiku;
  check(m?.schema === 1 && version(t?.dbVersion), '版本标识无效');
  check(integer(t.questions) && integer(t.rows) && t.rows >= t.questions && integer(t.categories), '缺少关键表行数');
  artifact(t.full, 'tiku.full', true);
  check(Array.isArray(t.delta), '增量列表格式不对');
  const from = new Set();
  for (const d of t.delta) {
    check(version(d.from) && d.to === t.dbVersion && compareVersion(d.from, d.to) < 0, '增量起止版本错误');
    check(!from.has(d.from), '增量起点重复');
    from.add(d.from);
    artifact(d, 'delta ' + d.from, true);
    check(updateRoute(m, d.from) === d, '增量不可达');
  }
  if (m.images) artifact(m.images, 'images', true);
  if (m.app) {
    check(typeof m.app.version==='string' && /^\d+\.\d+\.\d+$/.test(m.app.version) && integer(m.app.versionCode) && (m.app.code == null || m.app.code === m.app.versionCode), 'App 版本号不一致');
    artifact(m.app, 'app', false);
  }
  return m;
}
