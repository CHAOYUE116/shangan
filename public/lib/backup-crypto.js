// 仅在用户选择迁移密钥时加密整个导出文件。本机撤销点使用独立、不可导出的设备内密钥。
const ENVELOPE = 'kaogong-backup-encrypted';
const ITERATIONS = 600000;
const encoder = new TextEncoder();

export function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
  return btoa(bin);
}
export function base64ToBytes(text) {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function passwordKey(password, salt) {
  if (!globalThis.crypto?.subtle) throw new Error('当前设备不支持加密迁移');
  if (typeof password !== 'string' || password.length < 10) throw new Error('备份密码至少需要 10 个字符');
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {name:'PBKDF2', salt, iterations:ITERATIONS, hash:'SHA-256'}, material,
    {name:'AES-GCM', length:256}, false, ['encrypt','decrypt']
  );
}

async function seal(key, text, purpose) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    {name:'AES-GCM', iv, additionalData:encoder.encode(purpose)}, key, encoder.encode(text)
  );
  return {iv:bytesToBase64(iv), data:bytesToBase64(new Uint8Array(ciphertext))};
}

async function unseal(key, value, purpose) {
  const iv = base64ToBytes(value.iv);
  if (iv.length !== 12) throw new Error('备份文件格式异常');
  const plain = await crypto.subtle.decrypt(
    {name:'AES-GCM', iv, additionalData:encoder.encode(purpose)}, key, base64ToBytes(value.data)
  );
  return new TextDecoder().decode(plain);
}

export async function encryptBackup(payload, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await passwordKey(password, salt);
  return {
    format:ENVELOPE, formatVersion:1, kdf:'PBKDF2-SHA256', iterations:ITERATIONS,
    cipher:'AES-256-GCM', salt:bytesToBase64(salt),
    ...await seal(key, JSON.stringify(payload), ENVELOPE+'-1'),
  };
}

export async function decryptBackup(file, password) {
  if (file?.format !== ENVELOPE) return file;
  if (file.formatVersion !== 1 || file.iterations !== ITERATIONS || file.kdf !== 'PBKDF2-SHA256'
      || file.cipher !== 'AES-256-GCM' || typeof file.salt !== 'string' || file.salt.length !== 24) {
    throw new Error('不支持的加密备份格式');
  }
  const salt = base64ToBytes(file.salt);
  if (salt.length !== 16) throw new Error('备份文件格式异常');
  const key = await passwordKey(typeof password === 'function' ? await password() : password, salt);
  try { return JSON.parse(await unseal(key,file,ENVELOPE+'-1')); }
  catch { throw new Error('备份密码错误或文件损坏，未导入数据'); }
}

export async function protectLocalConfig(store, raw) {
  if (raw == null || !store.getBackupKey) return raw;
  return seal(await store.getBackupKey(true),raw,'shangan-local-undo');
}
export async function readLocalConfig(store, value) {
  if (value == null || typeof value === 'string') return value;
  return unseal(await store.getBackupKey(false),value,'shangan-local-undo');
}
