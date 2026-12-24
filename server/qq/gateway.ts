import WebSocket from 'ws';
import type { LogLevel, Payload } from '../types.ts';
import { ApiError, CredentialError, type OpenApi } from './api.ts';

/** 官方错误码中明确不可重试的关闭码 */
const FATAL: Record<number, string> = {
  4001: '无效的 opcode',
  4002: '无效的 payload',
  4010: '无效的 shard',
  4011: '需要处理的频道过多，请合理分片',
  4012: '无效的 version',
  4013: '无效的 intent',
  4014: '订阅了没有权限的事件，请在机器人配置中取消对应的事件订阅',
  4914: '机器人已下架，只允许连接沙箱环境',
  4915: '机器人已封禁，请申请解封后再连接',
};
/** 会话失效，只能重新 identify */
const mustIdentify = (code: number) => code === 4006 || code === 4007 || (code >= 4900 && code <= 4913);

export interface GatewayHandlers {
  onState(state: 'connecting' | 'online' | 'error', message: string): void;
  onDispatch(payload: Payload): void;
  onLog(level: LogLevel, message: string, data?: unknown): void;
}

class Shard {
  online = false;
  #gw: Gateway;
  #index: number;
  #ws: WebSocket | null = null;
  #timer: NodeJS.Timeout | undefined;
  #beat: NodeJS.Timeout | undefined;
  #session = '';
  #seq: number | null = null;
  #acked = true;
  #retries = 0;
  #stopped = false;

  constructor(gw: Gateway, index: number) {
    this.#gw = gw;
    this.#index = index;
  }

  get #tag() {
    return this.#gw.shardCount > 1 ? `[分片 ${this.#index}] ` : '';
  }

  connect() {
    if (this.#stopped) return;
    const ws = new WebSocket(this.#gw.url, { handshakeTimeout: 15_000 });
    this.#ws = ws;
    ws.on('message', (raw) => {
      let payload: Payload;
      try {
        payload = JSON.parse(String(raw));
      } catch {
        this.#gw.handlers.onLog('warn', `${this.#tag}收到无法解析的网关数据`);
        return;
      }
      this.#receive(ws, payload).catch((err) => {
        this.#gw.handlers.onLog('warn', `${this.#tag}${(err as Error).message}`);
        ws.terminate();
      });
    });
    ws.on('error', (err) => this.#gw.handlers.onLog('warn', `${this.#tag}网关连接异常：${err.message}`));
    ws.on('close', (code, reason) => this.#closed(ws, code, String(reason)));
  }

  stop() {
    this.#stopped = true;
    this.online = false;
    clearTimeout(this.#timer);
    clearInterval(this.#beat);
    this.#ws?.close(1000);
    // 对端不响应关闭握手时强制断开
    const ws = this.#ws;
    if (ws) setTimeout(() => ws.terminate(), 2000).unref();
  }

  async #receive(ws: WebSocket, p: Payload) {
    if (this.#stopped || ws !== this.#ws) return;
    if (typeof p.s === 'number') this.#seq = p.s;
    switch (p.op) {
      case 10: {
        this.#startHeartbeat(ws, p.d?.heartbeat_interval ?? 45_000);
        const token = `QQBot ${await this.#gw.api.token()}`;
        if (this.#stopped || ws.readyState !== WebSocket.OPEN) return;
        if (this.#session) {
          ws.send(JSON.stringify({ op: 6, d: { token, session_id: this.#session, seq: this.#seq ?? 0 } }));
        } else {
          ws.send(
            JSON.stringify({ op: 2, d: { token, intents: this.#gw.intents, shard: [this.#index, this.#gw.shardCount], properties: {} } }),
          );
        }
        return;
      }
      case 11:
        this.#acked = true;
        return;
      case 1:
        ws.send(JSON.stringify({ op: 1, d: this.#seq }));
        return;
      case 7:
        this.#gw.handlers.onLog('info', `${this.#tag}网关要求重新连接`);
        ws.close(4000);
        return;
      case 9:
        this.#gw.handlers.onLog('warn', `${this.#tag}会话无效，将重新鉴权`);
        this.#session = '';
        this.#seq = null;
        this.#gw.api.invalidate();
        ws.close(4000);
        return;
      case 0:
        if (p.t === 'READY') {
          this.#session = p.d?.session_id ?? '';
          this.#up('网关鉴权成功');
        } else if (p.t === 'RESUMED') {
          this.#up('会话已恢复');
        } else {
          this.#gw.handlers.onDispatch(p);
        }
    }
  }

  #up(message: string) {
    this.online = true;
    this.#retries = 0;
    this.#gw.handlers.onLog('info', this.#tag + message);
    this.#gw.sync();
  }

  #startHeartbeat(ws: WebSocket, interval: number) {
    clearInterval(this.#beat);
    this.#acked = true;
    this.#beat = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (!this.#acked) {
        this.#gw.handlers.onLog('warn', `${this.#tag}心跳超时，重新连接`);
        ws.terminate();
        return;
      }
      this.#acked = false;
      ws.send(JSON.stringify({ op: 1, d: this.#seq }));
    }, interval);
  }

  #closed(ws: WebSocket, code: number, reason: string) {
    if (ws !== this.#ws) return;
    clearInterval(this.#beat);
    this.online = false;
    if (this.#stopped) return;
    if (FATAL[code]) {
      this.#gw.fail(`${this.#tag}${FATAL[code]}（${code}）`);
      return;
    }
    if (mustIdentify(code)) {
      this.#session = '';
      this.#seq = null;
    }
    const delay = backoff(this.#retries++);
    this.#gw.handlers.onLog(
      'warn',
      `${this.#tag}网关连接断开（${code}${reason ? ` ${reason}` : ''}），${(delay / 1000).toFixed(1)} 秒后重连`,
    );
    this.#gw.handlers.onState('connecting', '连接断开，正在重连');
    this.#timer = setTimeout(() => this.connect(), delay);
  }
}

/** 指数退避加随机抖动，上限 60 秒 */
export const backoff = (n: number) => Math.min(1000 * 2 ** Math.min(n, 6), 60_000) * (0.75 + Math.random() * 0.5);

export class Gateway {
  url = '';
  shardCount = 1;
  readonly api: OpenApi;
  readonly intents: number;
  readonly handlers: GatewayHandlers;
  #shards: Shard[] = [];
  #timers = new Set<NodeJS.Timeout>();
  #stopped = false;
  #retries = 0;

  constructor(api: OpenApi, intents: number, handlers: GatewayHandlers) {
    this.api = api;
    this.intents = intents;
    this.handlers = handlers;
  }

  async start() {
    if (this.#stopped) return;
    this.handlers.onState('connecting', '正在连接官方网关');
    try {
      const res = await this.api.call({ method: 'GET', path: '/gateway/bot' });
      if (this.#stopped) return;
      const info = res.data as any;
      if (!res.ok || !info?.url) throw new ApiError(`获取网关地址失败：${info?.message ?? `HTTP ${res.status}`}`);
      const limit = info.session_start_limit;
      if (limit?.remaining === 0) throw new ApiError('今日可用的网关连接次数已用完');
      this.url = info.url;
      this.shardCount = Math.max(1, Number(info.shards) || 1);
      this.#retries = 0;
      const gap = Math.ceil(5000 / Math.max(1, limit?.max_concurrency ?? 1));
      for (let i = 0; i < this.shardCount; i++) {
        const shard = new Shard(this, i);
        this.#shards.push(shard);
        this.#later(() => shard.connect(), i * gap);
      }
    } catch (err) {
      if (this.#stopped) return;
      const message = (err as Error).message;
      if (err instanceof CredentialError) return this.fail(message);
      const delay = backoff(this.#retries++ + 1);
      this.handlers.onLog('error', `${message}，${Math.round(delay / 1000)} 秒后重试`);
      this.handlers.onState('error', message);
      this.#later(() => void this.start(), delay);
    }
  }

  #later(fn: () => void, ms: number) {
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      fn();
    }, ms);
    this.#timers.add(timer);
  }

  sync() {
    if (this.#shards.every((s) => s.online)) this.handlers.onState('online', '已连接');
  }

  /** 不可恢复的错误：停止全部连接，等待用户修正配置 */
  fail(message: string) {
    this.stop();
    this.handlers.onLog('error', message);
    this.handlers.onState('error', message);
  }

  stop() {
    this.#stopped = true;
    for (const t of this.#timers) clearTimeout(t);
    this.#timers.clear();
    for (const s of this.#shards) s.stop();
    this.#shards = [];
  }
}
