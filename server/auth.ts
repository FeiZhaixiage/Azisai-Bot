import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { DATA_DIR, readJson, writeJson } from './store.ts';

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, len: number) => Promise<Buffer>;
const FILE = join(DATA_DIR, 'auth.json');
export const SESSION_TTL = 7 * 24 * 3600 * 1000;
export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 128;

interface AuthFile {
  salt: string;
  hash: string;
  /** 会话签名密钥，修改密码时重新生成，使旧会话全部失效 */
  sessionSecret: string;
}

export class PasswordError extends Error {}

// 每次都读文件：命令行改密后，运行中的服务无需重启即可生效
const load = () => readJson<AuthFile>(FILE);

export const isInitialized = () => load() !== null;

export function safeEqual(a: string, b: string) {
  const key = randomBytes(32);
  const digest = (s: string) => createHmac('sha256', key).update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}

export async function setPassword(password: string, { firstOnly = false } = {}) {
  if (password.length < MIN_PASSWORD) throw new PasswordError(`密码至少需要 ${MIN_PASSWORD} 个字符`);
  if (password.length > MAX_PASSWORD) throw new PasswordError(`密码不能超过 ${MAX_PASSWORD} 个字符`);
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 64);
  // 在异步哈希之后检查，防止两个并发的初始化请求互相覆盖
  if (firstOnly && isInitialized()) throw new PasswordError('平台已完成初始化');
  writeJson(FILE, {
    salt: salt.toString('hex'),
    hash: hash.toString('hex'),
    sessionSecret: randomBytes(32).toString('hex'),
  } satisfies AuthFile);
}

export async function checkPassword(password: string) {
  const auth = load();
  if (!auth || password.length > MAX_PASSWORD) return false;
  const hash = await scryptAsync(password, Buffer.from(auth.salt, 'hex'), 64);
  return timingSafeEqual(hash, Buffer.from(auth.hash, 'hex'));
}

const sign = (secret: string, value: string) => createHmac('sha256', secret).update(value).digest('base64url');

export function createSession() {
  const auth = load();
  if (!auth) throw new PasswordError('平台尚未初始化');
  const value = `${Date.now() + SESSION_TTL}.${randomBytes(12).toString('base64url')}`;
  return `${value}.${sign(auth.sessionSecret, value)}`;
}

export function verifySession(session: string | undefined) {
  const auth = load();
  if (!auth || !session) return false;
  const cut = session.lastIndexOf('.');
  if (cut < 0) return false;
  const value = session.slice(0, cut);
  return safeEqual(session.slice(cut + 1), sign(auth.sessionSecret, value)) && Number(value.split('.')[0]) > Date.now();
}

/** 登录限速：同一来源连续失败 5 次后锁定 1 分钟 */
export class LoginLimiter {
  #fails = new Map<string, { count: number; until: number }>();

  retryAfter(ip: string) {
    const rec = this.#fails.get(ip);
    if (!rec) return 0;
    if (rec.until <= Date.now()) {
      this.#fails.delete(ip);
      return 0;
    }
    return rec.count >= 5 ? Math.ceil((rec.until - Date.now()) / 1000) : 0;
  }
  fail(ip: string) {
    const now = Date.now();
    for (const [key, rec] of this.#fails) if (rec.until <= now) this.#fails.delete(key);
    this.#fails.set(ip, { count: (this.#fails.get(ip)?.count ?? 0) + 1, until: now + 60_000 });
  }
  reset(ip: string) {
    this.#fails.delete(ip);
  }
}
