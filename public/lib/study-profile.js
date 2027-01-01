// 引导页临时字段不属于备考档案。模型和密钥只从专用 AI 配置迁移。
// 只去掉明确的冗余字段，保留各版本的学习设置与自定义扩展。
const transient = ['aiKey', 'ai_key', 'apiKey', 'api_key', 'aiGw', 'aiBase', 'aiModel'];
export function studyProfile(profile) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return null;
  if (!transient.some(key => Object.prototype.hasOwnProperty.call(profile, key))) return profile;
  const clean = { ...profile };
  for (const key of transient) delete clean[key];
  return clean;
}

export function profileText(value) {
  let parsed;
  try { parsed = typeof value === 'string' ? JSON.parse(value) : value; }
  catch { return null; }
  const clean = studyProfile(parsed);
  if (!clean) return null;
  return clean === parsed && typeof value === 'string' ? value : JSON.stringify(clean);
}

// 先核验原文件，再过滤旧版档案。导入遇到无法解析的档案时不能把本机档案清空。
export function profilePrefs(prefs, importing = false) {
  if (!prefs || !Object.prototype.hasOwnProperty.call(prefs,'sg_profile')) return prefs;
  const value = profileText(prefs.sg_profile);
  if (value === null) {
    if (importing) throw Error('备份中的备考档案无法读取，未导入。请核对原文件。');
    const clean = { ...prefs };
    delete clean.sg_profile;
    return clean;
  }
  return value === prefs.sg_profile ? prefs : { ...prefs, sg_profile: value };
}

// 用设备所在时区的本地年月日计算相差的自然日，避免 UTC 和夏令时造成的一天误差。
export function examDays(iso, now = new Date()) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const date = new Date(iso+'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== iso) return null;
  const today = Date.UTC(now.getFullYear(),now.getMonth(),now.getDate());
  return (date.getTime()-today)/86400000;
}
