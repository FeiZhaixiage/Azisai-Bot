import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const DATA_DIR = resolve(process.env.AZISAI_DATA_DIR || join(ROOT, 'data'));
export const BOTS_DIR = join(DATA_DIR, 'bots');
export const VERSION: string = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;

export function readJson<T>(file: string): T | null {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch (err) {
    // 不能当作「不存在」处理，否则会用空配置覆盖用户数据
    throw new Error(`配置文件损坏，无法解析: ${file}（${(err as Error).message}）`);
  }
}

/** 先写临时文件再改名，避免中途退出留下半个文件；内容含密钥，仅本人可读写。 */
export function writeJson(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, file);
}
