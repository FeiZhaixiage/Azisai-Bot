import { EventEmitter } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { LogEntry, LogLevel, LogSource } from './types.ts';

const RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const RECENT = 300;

export const dayOf = (time: number) => {
  const d = new Date(time);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** 单个机器人的日志：内存保留最近若干条，磁盘按天分文件。 */
export class BotLogger {
  level: LogLevel;
  retentionDays: number;
  recent: LogEntry[] = [];
  #dir: string;
  #seq = 0;
  #day = '';
  #bus = new EventEmitter().setMaxListeners(0);

  constructor(dir: string, level: LogLevel, retentionDays: number) {
    this.#dir = dir;
    this.level = level;
    this.retentionDays = retentionDays;
  }

  write(level: LogLevel, source: LogSource, message: string, data?: unknown) {
    if (RANK[level] < RANK[this.level]) return;
    const time = Date.now();
    const entry: LogEntry = { id: ++this.#seq, time, level, source, message, ...(data === undefined ? {} : { data }) };
    this.recent.push(entry);
    if (this.recent.length > RECENT) this.recent.shift();
    try {
      const day = dayOf(time);
      if (day !== this.#day) {
        mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
        this.#day = day;
        this.prune();
      }
      appendFileSync(join(this.#dir, `${day}.jsonl`), JSON.stringify(entry) + '\n', { mode: 0o600 });
    } catch (err) {
      this.#day = '';
      console.error('写入日志失败:', (err as Error).message);
    }
    this.#bus.emit('entry', entry);
  }

  subscribe(fn: (entry: LogEntry) => void) {
    this.#bus.on('entry', fn);
    return () => void this.#bus.off('entry', fn);
  }

  days() {
    if (!existsSync(this.#dir)) return [];
    return readdirSync(this.#dir)
      .flatMap((f) => f.match(DAY_FILE)?.[1] ?? [])
      .sort()
      .reverse();
  }

  read(day: string, limit = 2000): LogEntry[] {
    if (!this.days().includes(day)) return [];
    const lines = readFileSync(join(this.#dir, `${day}.jsonl`), 'utf8').trimEnd().split('\n');
    return lines.slice(-limit).flatMap((line, i) => {
      try {
        // 重启后内存序号会归零，历史记录改用行号保证唯一
        return [{ ...(JSON.parse(line) as LogEntry), id: i }];
      } catch {
        return [];
      }
    });
  }

  clear() {
    for (const day of this.days()) rmSync(join(this.#dir, `${day}.jsonl`), { force: true });
    this.recent = [];
  }

  prune() {
    const oldest = dayOf(Date.now() - (this.retentionDays - 1) * 86_400_000);
    for (const day of this.days()) if (day < oldest) rmSync(join(this.#dir, `${day}.jsonl`), { force: true });
  }
}
